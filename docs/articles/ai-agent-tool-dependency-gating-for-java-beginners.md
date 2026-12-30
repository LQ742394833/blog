---
title: AI Agent 工具依赖门禁入门：别让模型在前置条件未满足时乱序调用
description: 用显式依赖拓扑和前置条件门禁约束 Agent 工具执行顺序，让每一步调用都有可验证的输入事实。
date: 2026-08-19
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - 工作流编排
category: 工具调用与执行边界
domain: tool-calling-execution
level: L3-进阶
articleType: deep-dive
---

# AI Agent 工具依赖门禁入门：别让模型在前置条件未满足时乱序调用

Agent 经常需要完成“先查询订单，再确认库存，最后创建补发单”这类多步任务。模型虽然能提出工具调用，但它并不知道每个工具的业务前置条件是否已经满足。若执行器只按模型返回顺序调用，就可能出现库存查询没有订单版本、补发单没有审批结果，甚至在失败后重复补救。

本文用一个 Java / Spring Boot 示例说明：把工具之间的依赖关系和前置条件变成后端可执行的门禁。模型负责提出候选动作，编排器负责判断动作现在能不能执行。

## 一、什么是工具依赖

工具依赖不是“参数类型能不能反序列化”，而是“业务事实是否已经产生”。例如：

| 工具 | 必须先具备的事实 | 典型输出 |
| --- | --- | --- |
| `getOrder` | 用户身份与订单号 | 订单快照、版本号 |
| `checkInventory` | 订单快照中的商品与数量 | 可用库存快照 |
| `createReplacement` | 订单快照、库存快照、审批结果 | 补发单号 |

参数校验只能说明字段格式正确；依赖门禁还要验证这些字段来自本次运行中可信的上游结果，并且没有过期。

## 二、为什么不能只相信模型顺序

模型可能因为上下文截断、工具错误或并行规划而跳过步骤。把顺序写在提示词里只能降低概率，不能形成业务约束。推荐将一次运行拆成三层：

1. **规划层**：模型给出候选工具和参数。
2. **门禁层**：后端根据依赖图、运行状态和事实版本判断是否允许执行。
3. **执行层**：通过 Spring AI Tool Calling 调用工具，并把结构化结果写回运行状态。

门禁拒绝时不要伪造工具成功结果，应返回明确的 `PRECONDITION_NOT_MET`，让编排器重新规划或结束运行。

## 三、用 Java 表达最小依赖门禁

下面的示例省略持久化细节，重点展示门禁位置。实际项目中，`facts` 应保存到运行状态或检查点中，而不是只放在当前线程内。

```java
/**
 * Agent 工具依赖门禁，负责判断候选动作是否具备业务前置事实。
 */
public final class ToolDependencyGate {

    /**
     * 检查工具调用前置条件。
     *
     * @param toolName 候选工具名称
     * @param facts 本次运行已确认的业务事实
     * @return 允许执行或拒绝原因
     */
    public GateDecision check(String toolName, AgentFacts facts) {
        if ("getOrder".equals(toolName)) {
            return facts.hasIdentity() && facts.hasOrderId()
                    ? GateDecision.allow()
                    : GateDecision.reject("缺少用户身份或订单号");
        }
        if ("checkInventory".equals(toolName)) {
            return facts.hasFreshOrderSnapshot()
                    ? GateDecision.allow()
                    : GateDecision.reject("必须先取得本次运行的有效订单快照");
        }
        if ("createReplacement".equals(toolName)) {
            return facts.hasFreshOrderSnapshot()
                    && facts.hasFreshInventorySnapshot()
                    && facts.hasApproval()
                    ? GateDecision.allow()
                    : GateDecision.reject("订单、库存和审批事实尚未全部满足");
        }
        return GateDecision.reject("工具未登记依赖规则");
    }
}
```

`ToolDependencyGate` 不负责调用模型，也不负责执行工具。它只做确定性判断，因此可以单元测试、审计和复用。工具注册表可以进一步记录依赖关系，例如 `createReplacement` 依赖 `getOrder`、`checkInventory` 和 `approveReplacement` 的成功事实。

## 四、在 Spring AI 调用链中放在哪里

使用 Spring AI 的 `ChatClient` 或工具调用时，门禁应放在真正执行工具的边界，而不是只放在提示词生成阶段：

```java
/**
 * 统一的工具执行入口，在调用具体 Tool 之前执行依赖门禁。
 */
public ToolResult execute(String runId, ToolCall call) {
    AgentFacts facts = runStateRepository.loadFacts(runId);
    GateDecision decision = dependencyGate.check(call.name(), facts);
    if (!decision.allowed()) {
        return ToolResult.error("PRECONDITION_NOT_MET", decision.reason());
    }

    ToolResult result = toolRegistry.invoke(call);
    runStateRepository.recordToolResult(runId, call.name(), result);
    return result;
}
```

执行成功后只记录经过工具确认的事实。模型在文本中说“库存已确认”不能直接让 `hasFreshInventorySnapshot()` 返回真；事实必须来自工具结果，并绑定 `runId`、读取时间和版本号。

## 五、适用与不适用场景

适合使用依赖门禁的场景：

- 多个工具存在明确的先后关系或数据依赖。
- 工具会产生副作用，乱序调用可能创建错误业务记录。
- 需要审计“为什么这一步当时被允许执行”。

不适合强行建图的场景：

- 每一步都只是独立的只读搜索，没有业务前置事实。
- 依赖关系完全由用户实时输入决定，固定注册表反而增加维护成本。
- 业务本身允许并行且不存在共享事实，此时应使用并发治理而不是串行门禁。

## 六、常见坑

### 1. 把参数非空当成前置条件满足

`orderSnapshot` 字段非空，不代表它来自本次运行。应保存事实来源、版本和时间，并在门禁中检查新鲜度。

### 2. 门禁只在 Planner 阶段执行

Planner 到 Executor 之间可能发生重试、人工恢复或并发运行。最终工具入口必须再次检查，避免绕过门禁。

### 3. 用异常吞掉拒绝原因

前置条件未满足是可预期的业务结果，不应记录成未知系统异常。使用结构化错误码，让上层决定补齐事实、重新规划还是停止。

### 4. 把整个依赖图塞进 Prompt

提示词可以帮助模型理解流程，但不能代替后端规则。图谱和门禁应由代码或配置维护，Prompt 只提供面向模型的简化说明。

## 七、实践建议

1. 为每个有副作用的工具登记前置事实、成功事实和失效条件。
2. 让门禁输出稳定错误码与缺失事实列表，便于模型和监控系统处理。
3. 在测试中覆盖乱序调用、事实过期、重复恢复和未知工具四类情况。
4. 将门禁决策写入 Agent 轨迹，记录规则版本，便于回放和审计。
5. 先从三到五个核心工具建立小图，不要一开始就做覆盖全系统的通用工作流引擎。

## 总结

工具调用顺序是模型的建议，不是业务事实。依赖门禁把“现在能不能调用”交给后端确定性判断：模型负责提出动作，门禁负责验证前置条件，工具负责产生可信事实。这样既保留 Agent 的灵活规划能力，又避免乱序调用把不完整状态写入业务系统。

## 参考资料

- [Spring AI Tool Calling 官方文档](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI ChatClient 官方文档](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Anthropic：Building effective agents](https://www.anthropic.com/research/building-effective-agents)
- [OpenTelemetry GenAI 语义约定](https://opentelemetry.io/docs/specs/semconv/gen-ai/)
