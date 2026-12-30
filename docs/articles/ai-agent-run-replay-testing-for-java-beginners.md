---
title: AI Agent 运行回放测试入门：线上异常别靠重跑真实工具来复现
description: 面向 Java 开发者讲清如何记录 Agent 的可回放证据，并在不重复触发真实写操作的前提下稳定复现线上问题。
date: 2026-08-31
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - 可观测性
  - 测试
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI Agent 运行回放测试入门：线上异常别靠重跑真实工具来复现

线上 Agent 偶尔会“查到了订单却给出错误结论”“同一请求在新模型版本下走了不同工具路径”。如果只能查看最后一段自然语言回答，问题几乎无法稳定复现；如果把原请求直接重跑，又可能再次发邮件、创建工单或扣费。

可回放测试解决的不是“让模型永远输出同一句话”，而是把一次运行中的输入、模型版本、工具调用请求和**脱敏后的工具观察快照**固化为测试夹具。后续在隔离环境中让 Agent 重新执行推理，读取快照而非真实下游，从而比较工具路径、结构化结论和终止状态。

## 背景与问题：日志为何不足以复现 Agent

普通接口通常是固定代码路径，输入和异常堆栈足以定位大多数问题。Agent 会在多轮模型调用之间选择工具、读取结果、调整计划；一次结果取决于当时的可用工具、业务事实和模型配置。三天后订单状态、网页内容或知识库都变了，即使使用相同用户问题，重跑也已经不是同一个案例。

更危险的是把“回放”误解为“再次执行”。对于退款、通知、审批和数据修改工具，生产工具绝不能作为回放数据源。回放只能消费历史观察，不能再次产生业务副作用。

## 先理解三个核心概念

| 概念 | 要保存什么 | 作用 |
| --- | --- | --- |
| 运行清单（manifest） | `runId`、提示词版本、模型标识、工具集合版本、时间范围 | 确定本次回放对应哪个运行环境 |
| 工具观察快照 | 工具名、规范化入参摘要、脱敏结果、状态和捕获时间 | 让测试不依赖已经变化的真实下游 |
| 回放断言 | 允许的工具序列、状态迁移、结构化结论、终止原因 | 判断行为是否回归，而不是比较整段文案 |

快照不是审计日志的替代品。审计日志回答“谁在何时做了什么”；回放夹具回答“在同一组观察下，新版本会怎样决策”。两者可以共享 `runId`，但保存目的、脱敏策略和访问权限应分开设计。

## 适用场景与不适用场景

适合以下场景：

- 工具调用链偶发异常，需要在本地或测试环境稳定复现；
- 升级模型、提示词、工具描述或 Agent 编排器前，需要做回归比对；
- 只读查询、检索、规则判断等工具结果可以安全脱敏并固化；
- 需要复盘“模型为什么选择这个工具、为何结束运行”的关键任务。

不适合把回放当作生产重试机制，也不适合把含有密码、完整身份证号、支付凭证或原始邮件全文的记录直接导出为夹具。无法安全脱敏、没有明确数据保留依据的案例，应只保留最小化断言和事件摘要，不能为了方便调试扩大数据暴露面。

## 工程落地：先把真实工具与回放工具分开

Spring AI 的 Tool Calling 中，模型提出工具调用请求，应用负责执行工具并把结果返回模型；工具并不是模型可直接访问的外部 API。这个边界正适合放置回放替身：生产运行注入真实 `ToolCallback`，回放运行注入只读取快照的 `ToolCallback`。Spring AI 的 `ToolContext` 也可以传递不暴露给模型的运行标识，用于绑定当前回放案例。

### 1. 定义最小回放记录

不要直接把整个 prompt、完整工具响应和所有请求头写入一张“万能日志”表。至少区分运行元数据与单次工具观察，并在持久化前完成脱敏。

```java
/**
 * Agent 回放清单，固定一次运行的可复现环境。
 * 不保存凭证和原始敏感数据，只保存定位与版本信息。
 */
public record AgentReplayManifest(
        String runId,
        String promptVersion,
        String modelId,
        String toolSetVersion,
        Instant capturedAt) {
}

/**
 * 单次工具观察快照。
 * resultJson 必须是完成字段最小化与脱敏后的结果，不能包含真实访问凭证。
 */
public record ToolObservationSnapshot(
        String runId,
        int step,
        String toolName,
        String normalizedArgumentsJson,
        String resultJson,
        String outcome,
        Instant observedAt) {
}
```

`normalizedArgumentsJson` 应只保留影响工具语义的字段，并将 JSON 字段顺序固定。否则同一请求仅因字段顺序不同就无法命中回放快照。不要用“任意参数都返回最后一次结果”的宽松匹配，那会掩盖新版本传错参数的问题。

### 2. 回放工具只能读快照，命中失败就立即失败

下面的示例省略了存储实现，突出两个业务约束：按“步骤 + 工具名 + 规范化参数”精确匹配；没有快照时抛出异常，而不是偷偷调用生产下游或返回虚构数据。

```java
/**
 * 回放专用的订单查询工具。
 * 该工具只返回已记录的观察快照，禁止连接真实订单服务。
 */
public final class ReplayOrderTool {

    private final ReplaySnapshotRepository snapshotRepository;

    public ReplayOrderTool(ReplaySnapshotRepository snapshotRepository) {
        this.snapshotRepository = snapshotRepository;
    }

    /**
     * 根据当前回放运行与工具调用参数读取历史快照。
     *
     * @param request 模型请求的订单查询参数
     * @param toolContext 服务端传入的回放运行上下文，不会发送给模型
     * @return 已脱敏的订单观察结果
     */
    @Tool(description = "按订单号查询历史订单快照，仅用于回放测试")
    public OrderObservation queryOrder(OrderQueryRequest request, ToolContext toolContext) {
        String replayRunId = (String) toolContext.getContext().get("replayRunId");
        String normalizedArguments = JsonCanonicalizer.canonicalize(request);

        // MAIN：回放没有命中记录时必须终止，禁止回退访问真实订单服务。
        return snapshotRepository.findOrderObservation(replayRunId, normalizedArguments)
                .orElseThrow(() -> new IllegalStateException("回放快照未命中，不能执行真实工具"));
    }
}
```

示例中的 `JsonCanonicalizer` 表示项目已有的、能稳定输出 JSON 的工具。它必须与录制阶段使用同一套规则；否则录制和回放各自“规范化”，仍可能得出不同键值。

### 3. 显式构造回放工具集

高风险工具不要作为 `ChatClient` 的默认工具。回放运行只注册回放替身，并且在启动处检查运行模式；这样即使模型提出 `sendEmail`，也不存在可执行的真实回调。

```java
/**
 * 回放测试的 Spring AI 客户端配置。
 * 只注入无副作用的回放工具，不复用生产写工具。
 */
@Configuration(proxyBeanMethods = false)
public class AgentReplayConfiguration {

    /**
     * 创建仅用于测试的 Agent 客户端。
     *
     * @param chatModel 测试环境模型实现或固定模型响应桩
     * @param replayOrderTool 回放订单工具
     * @return 只能读取历史快照的客户端
     */
    @Bean
    public ChatClient replayChatClient(ChatModel chatModel, ReplayOrderTool replayOrderTool) {
        return ChatClient.builder(chatModel)
                .defaultTools(replayOrderTool)
                .build();
    }
}
```

对于需要完全确定性断言的场景，可以固定模型返回的工具调用请求，把测试重点放在 Java 编排器如何处理快照、预算和状态。若目标是比较模型或提示词升级影响，则应接受自然语言措辞变化，优先比较工具调用集合、关键参数、结构化字段和终止状态。

### 4. 断言“行为契约”，不要逐字断言回答

```java
/**
 * 验证新编排器不会在同一观察快照下越权调用写工具。
 */
@Test
void shouldReplayReadOnlyPathWithoutExecutingWriteTool() {
    AgentReplayResult result = replayService.replay("RUN-20260831-001");

    assertThat(result.status()).isEqualTo(AgentRunStatus.COMPLETED);
    assertThat(result.calledTools()).containsExactly("queryOrder", "draftReply");
    assertThat(result.calledTools()).doesNotContain("sendEmail", "createRefund");
    assertThat(result.structuredConclusion().orderStatus()).isEqualTo("PAID");
}
```

这里的核心是“同一观察导致的权限边界和业务结论没有退化”。最终文案可使用关键词、结构化输出或人工抽样评审，而不应因一个同义词变化就让构建失败。

## 建议的最小回放流程

1. **录制**：在受控的生产观测链路中，为少量可复盘运行记录版本信息与脱敏观察快照。
2. **审查**：检查快照是否包含敏感字段、写工具返回的不可导出数据或外部内容中的提示注入文本。
3. **固化**：将通过审查的案例存为测试夹具，标注业务场景、预期工具序列和终止状态。
4. **隔离回放**：在测试环境仅注册回放工具；网络出口、生产凭证与写工具均不应可用。
5. **比较**：升级模型、提示词或编排逻辑后，比较行为契约；差异由工程师分类为预期改进、风险回归或需要人工评估。

Spring AI 会为工具调用提供 Micrometer 观测，并默认避免把工具参数和结果直接导出为 span 属性。这是较安全的默认行为：用于回放的数据应经独立的最小化与脱敏流程生成，不能把追踪系统中的原始属性直接当作测试夹具。

## 常见坑

- **回放命中失败后访问真实服务**：一次本地调试就可能再次发出通知或修改数据；必须让命中失败立即暴露。
- **记录完整 prompt 和完整工具结果**：调试方便不等于有权长期保存，尤其是个人信息和密钥。
- **只保存最终回答**：缺少中间工具观察，无法判断差异来自模型、工具还是数据变化。
- **按工具名模糊匹配**：同一工具不同参数会返回不同业务事实，模糊匹配会制造“假通过”。
- **逐字比较模型输出**：模型升级后措辞可能变化，应把稳定断言放在工具路径、状态和结构化结论上。
- **把回放案例当作全量评测集**：回放适合复盘高价值真实案例；覆盖率仍需要合成场景、故障注入和发布门禁共同补齐。

## 实践建议

先从只读、低敏、线上曾出现过问题的一个 Agent 流程开始。为每个案例指定数据保留期、脱敏责任人和允许访问的角色。再把“工具调用次数不增加、写工具不可达、关键结构化结论一致”作为最初的三条门禁。等录制、审查和回放链路稳定后，再逐步引入模型、提示词和工具描述的版本对比。

回放系统本身也是一项安全功能：它把“复现问题”从再次触碰真实业务，变成对历史观察的隔离实验。对有副作用的 Agent 来说，这条边界比一套更复杂的 prompt 更值得优先建设。

## 总结

Agent 运行回放的关键不是复制一次历史请求，而是固定一组已经脱敏、可审查的工具观察，并让回放环境根本无法执行真实写操作。用运行清单定位版本，用精确快照还原事实，用行为契约判断回归，才能既稳定定位线上异常，又不把调试变成新的业务事故。

## 参考资料

- [Spring AI：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI：Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
- [Spring AI：ToolCallingAdvisor](https://docs.spring.io/spring-ai/reference/api/tools/tool-calling-advisor.html)
