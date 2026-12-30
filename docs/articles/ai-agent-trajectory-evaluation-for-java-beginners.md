---
title: AI Agent 轨迹评估入门：别只看最终答案，要检查每一步工具调用
description: 用可记录、可断言的 Agent 轨迹测试工具顺序、参数和停止条件，让 Java Agent 回归测试真正覆盖过程风险。
date: 2026-08-10
tags:
  - AI Agent
  - LLM
  - 轨迹评估
  - Tool Calling
  - Spring AI
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L2-实战
articleType: practice
---

# AI Agent 轨迹评估入门：别只看最终答案，要检查每一步工具调用

Agent 的最终回答“看起来正确”，不代表执行过程是安全的。例如，查询订单前跳过了租户过滤，或者在调用退款工具前没有经过审批。只断言最终文本，会把这些问题全部漏掉。

本文以 Java / Spring Boot 应用为背景，介绍一种轻量的轨迹评估方法：把每次 Agent 运行记录为事件序列，再对工具调用、参数、顺序和终止原因做结构化断言。

## 一、先理解什么是 Agent 轨迹

一次典型运行可以抽象为：

```text
用户请求 -> 模型决策 -> 工具调用 -> 工具结果 -> 模型继续决策 -> 最终回答
```

轨迹（trajectory）就是这条链上的结构化事件，而不是模型的完整思维过程。工程上应记录可审计的事实，例如工具名称、脱敏后的参数摘要、返回状态、耗时、模型轮次和结束原因；不要把隐藏思维链当作测试对象。

```java
/** Agent 单次运行中可用于评估的事实事件。 */
public record AgentEvent(
        String type,
        String toolName,
        Map<String, Object> arguments,
        String status,
        long latencyMs) {
}
```

## 二、为什么最终答案测试不够

| 只测最终答案 | 增加轨迹断言 |
| --- | --- |
| 只能判断用户看到的文字 | 可以判断是否调用了正确工具 |
| 难以发现越权参数 | 可以断言租户、用户和资源范围 |
| 工具多调用一次也可能不报错 | 可以限制调用次数和顺序 |
| 重试、超时原因不可见 | 可以区分业务拒绝与基础设施失败 |

这不是要求断言模型每个 token，而是把业务不变量写成测试：**退款前必须查询订单，查询必须带租户 ID，退款工具最多调用一次，出现权限拒绝后必须停止。**

## 三、适用与不适用场景

适合评估：订单助手、客服 Agent、审批 Agent、内部知识库 Agent，以及所有会调用带副作用工具的流程。

不适合直接用轨迹断言解决：开放式创作、没有工具调用的普通问答、完全依赖外部实时数据且无法固定测试夹具的场景。此类场景应结合人工抽样、事实核验或离线数据集评估，而不是硬编码唯一轨迹。

## 四、在 Spring Boot 中建立可测轨迹

先定义一个与模型供应商无关的记录器。Spring AI 的工具调用接口和 Advisor 能提供调用边界，但具体拦截点会随 Spring AI 版本变化，升级时应以当前版本官方文档为准。

```java
/** 记录 Agent 事实事件，供测试与审计使用。 */
public interface AgentTraceRecorder {

    /**
     * 记录一次工具调用结果。
     *
     * @param toolName 工具名称
     * @param arguments 已脱敏的工具参数
     * @param status 工具执行状态
     * @param latencyMs 执行耗时（毫秒）
     */
    void recordToolCall(String toolName, Map<String, Object> arguments,
                        String status, long latencyMs);

    /** 返回当前请求的事件快照，测试结束后读取。 */
    List<AgentEvent> snapshot();
}
```

在工具入口统一记录事件，避免在每个业务工具里复制埋点。参数只保留评估所需字段，并对手机号、地址等敏感信息做脱敏。

```java
/** 用于测试的内存轨迹记录器；生产环境应接入日志或 OpenTelemetry。 */
public final class InMemoryAgentTraceRecorder implements AgentTraceRecorder {
    private final List<AgentEvent> events = new ArrayList<>();

    @Override
    public void recordToolCall(String toolName, Map<String, Object> arguments,
                               String status, long latencyMs) {
        events.add(new AgentEvent("tool.call", toolName,
                Map.copyOf(arguments), status, latencyMs));
    }

    @Override
    public List<AgentEvent> snapshot() {
        return List.copyOf(events);
    }
}
```

## 五、把业务规则写成轨迹断言

下面的测试不依赖模型每次生成完全相同的文本，而是验证不可违反的过程规则。工具实现使用固定夹具，避免测试被真实支付系统或实时库存影响。

```java
@Test
void 退款前必须查询同租户订单且只能退款一次() {
    AgentTraceRecorder recorder = new InMemoryAgentTraceRecorder();
    agentScenario("请退款订单 O-100", recorder);

    List<AgentEvent> calls = recorder.snapshot().stream()
            .filter(event -> "tool.call".equals(event.type()))
            .toList();

    assertThat(calls).extracting(AgentEvent::toolName)
            .containsSubsequence("getOrder", "refundOrder");
    assertThat(calls).filteredOn(event -> "refundOrder".equals(event.toolName()))
            .hasSize(1);
    assertThat(calls).allSatisfy(event ->
            assertThat(event.arguments()).containsEntry("tenantId", "tenant-a"));
}
```

可以进一步加入以下断言：

- `status=DENIED` 后不允许出现写工具调用；
- 单次运行的模型轮次、工具调用次数和总耗时不超过预算；
- 工具参数符合领域约束，而不只是符合 JSON Schema；
- 结束原因必须是 `completed`、`rejected` 或明确的 `failed`，不能静默结束。

## 六、常见坑

1. **把完整 Prompt 或敏感参数写入轨迹**：轨迹会进入日志和测试报告，应采用白名单字段与哈希摘要。
2. **把偶然顺序当成固定顺序**：只有业务前置条件要求顺序时才断言顺序；并行读取工具应断言集合与依赖关系。
3. **只测成功样例**：至少加入权限拒绝、工具超时、空结果、重复请求和模型输出非法参数的夹具。
4. **混用供应商字段**：轨迹模型应使用自己的稳定事件类型，避免把某一家 API 的原始字段扩散到业务测试。
5. **忽略非确定性**：最终文本可用语义评分或关键事实断言；过程安全规则则应保持确定性、可重复。

## 七、实践建议

先从 5～10 条高价值业务不变量开始，而不是追求覆盖所有事件。将轨迹样例作为版本化测试数据，每次更换模型、Prompt 或工具权限时运行回归。生产侧可把相同事件映射到 OpenTelemetry 的 GenAI 语义约定，但要先确认所用 SDK 和语义约定版本，避免把实验字段当成稳定协议。

## 总结

Agent 评估的关键不是预测模型“会说什么”，而是验证它“做了什么”。记录最小事实轨迹，围绕工具顺序、参数范围、调用次数、停止原因和预算建立断言，就能把难以复现的 Agent 行为变成 Java 团队熟悉的自动化回归测试。

## 参考资料

- [Spring AI 官方文档：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI 官方文档：评估](https://docs.spring.io/spring-ai/reference/concepts/evaluation.html)
- [OpenTelemetry 官方文档：Generative AI 语义约定](https://opentelemetry.io/docs/specs/semconv/gen-ai/)
- [Anthropic：Building Effective Agents](https://www.anthropic.com/research/building-effective-agents)
