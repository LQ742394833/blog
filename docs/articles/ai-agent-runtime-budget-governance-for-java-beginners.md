---
title: AI Agent 运行时预算治理入门：别让最后一次调用耗尽整条任务
description: 用统一的时间、Token、工具次数预算约束 Agent 运行，并在预算紧张时由编排器决定降级、收敛或停止。
date: 2026-08-18
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - 成本治理
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI Agent 运行时预算治理入门：别让最后一次调用耗尽整条任务

普通接口的预算通常只有一个超时时间。Agent 不一样：它会循环思考、调用工具、读取结果，再决定下一步。若只给 HTTP 请求设置一个总超时，模型可能在最后几秒发起一个昂贵的调用，最终既没有完成任务，也没有留下可解释的停止原因。

本文以“客服 Agent 查询订单并生成处理建议”为例，说明如何把时间、Token、模型调用次数和工具调用次数放进同一个运行时预算，由后端编排器在每一轮调用前做确定性决策。

## 一、先区分三类预算

预算不是“限制模型聪明程度”，而是限制一次运行可以消耗的资源。常见预算包括：

| 预算 | 约束对象 | 典型用途 |
| --- | --- | --- |
| 时间预算 | 从运行开始到截止时间的毫秒数 | 防止请求长期占用线程或工作流槽位 |
| Token 预算 | 输入和输出 Token 的累计量 | 控制费用与上下文膨胀 |
| 调用预算 | LLM 调用、工具调用或并发任务次数 | 防止循环和下游压力失控 |

三者不能互相替代。剩余时间充足，不代表还有 Token；Token 未超限，也不代表下游工具允许继续调用。因此应保存一份运行级预算快照，而不是让模型自行估算。

## 二、预算应该由谁决定

模型可以提出“还需要查一次物流”，但不能决定是否有权限消耗最后 20 秒或最后一千个 Token。推荐的边界是：

1. 入口根据业务等级创建预算。
2. 编排器在每次模型或工具调用前检查预算。
3. 适配器在调用完成后记录真实消耗。
4. 达到阈值时执行确定性策略，例如只生成摘要、切换便宜模型、等待人工处理或直接结束。

预算检查必须发生在调用之前，否则“拒绝调用”本身已经消耗了网络连接、线程和模型费用。

## 三、Java / Spring Boot 的最小实现

下面的对象只负责表达运行状态；Token 数量应使用模型供应商响应中的 usage 字段或 Spring AI 返回的元数据，不能根据字符串长度臆测。

```java
/** 一次 Agent 运行的资源预算与已用量。 */
public final class AgentBudget {

    private final long deadlineEpochMillis;
    private final long maxInputOutputTokens;
    private final int maxModelCalls;
    private final int maxToolCalls;
    private long usedTokens;
    private int modelCalls;
    private int toolCalls;

    public AgentBudget(long deadlineEpochMillis, long maxInputOutputTokens,
                       int maxModelCalls, int maxToolCalls) {
        this.deadlineEpochMillis = deadlineEpochMillis;
        this.maxInputOutputTokens = maxInputOutputTokens;
        this.maxModelCalls = maxModelCalls;
        this.maxToolCalls = maxToolCalls;
    }

    /** 在下一次调用前检查资源是否仍可消耗。 */
    public boolean canCallModel(long estimatedTokens, long now) {
        return now < deadlineEpochMillis
                && usedTokens + estimatedTokens <= maxInputOutputTokens
                && modelCalls < maxModelCalls;
    }

    /** 记录模型调用完成后的真实用量。 */
    public void recordModelCall(long actualTokens) {
        usedTokens += actualTokens;
        modelCalls++;
    }

    /** 在工具真正发出请求前占用一次工具配额。 */
    public boolean reserveToolCall(long now) {
        if (now >= deadlineEpochMillis || toolCalls >= maxToolCalls) {
            return false;
        }
        toolCalls++;
        return true;
    }
}
```

在 Spring AI 中，`ChatClient` 负责发起模型请求，工具执行器负责执行业务副作用。不要把预算判断写进提示词；应在这两层外围增加编排器闸门：

```java
/** 根据预算选择本轮动作，避免把最后资源交给不可控的模型决策。 */
public AgentAction nextAction(AgentBudget budget, AgentState state) {
    long now = System.currentTimeMillis();
    if (!budget.canCallModel(800, now)) {
        return state.hasEnoughFacts()
                ? AgentAction.FINAL_SUMMARY
                : AgentAction.MANUAL_REVIEW;
    }
    if (state.needsReadOnlyTool() && budget.reserveToolCall(now)) {
        return AgentAction.READ_ONLY_TOOL;
    }
    return AgentAction.MODEL;
}
```

示例中的 `800` 只是策略参数，不是通用安全值。生产环境应根据历史 P95 用量、模型上下文上限和业务等级配置，并在每次调用后用真实 usage 修正累计值。

## 四、预算紧张时应该如何降级

预算策略应当提前写成状态机，而不是临时拼接一条“请简短回答”的提示词：

| 状态 | 允许动作 | 禁止动作 |
| --- | --- | --- |
| 正常 | 读工具、模型规划、生成答案 | 无 |
| Token 紧张 | 复用已有事实、短摘要、低成本模型 | 再拉取大段文档 |
| 时间紧张 | 只执行只读工具或直接总结 | 新建长任务、写入外部系统 |
| 调用次数耗尽 | 输出当前事实与未完成步骤 | 继续让模型重试 |
| 预算耗尽 | 返回可恢复状态并记录停止原因 | 假装任务已完成 |

降级结果必须带上结构化的 `stopReason`，例如 `TOKEN_BUDGET_EXCEEDED` 或 `TOOL_CALL_BUDGET_EXCEEDED`。这样前端、监控和后续恢复流程才能区分“业务完成”和“资源不足”。

## 五、适用与不适用场景

适合在多轮 Tool Calling、长时间工作流、按租户计费的 Agent 中使用，尤其适合需要把成本和 SLA 绑定到单次运行的系统。

不适合把预算当成唯一的安全机制。它不能替代权限校验、参数校验、幂等键、熔断器或人工审批；预算只回答“还能不能消耗资源”，不回答“有没有资格执行动作”。

## 六、常见坑

### 1. 只统计模型输出 Token

输入上下文、工具结果和重试请求同样会产生费用。应以供应商返回的输入与输出 usage 为准，统一换算成项目内部的计量单位。

### 2. 并发调用同时通过检查

多个子任务可能读取到同一份剩余预算。预算扣减需要原子操作，或在工作流层先分配子预算；不能只依赖普通的 `if` 判断。

### 3. 把降级写成模型提示词

提示词只能建议模型简短回答，不能阻止工具调用。真正的停止和降级必须由后端状态机执行。

### 4. 没有为预算留安全余量

截止时间应扣除网络、序列化和落库开销；Token 预算也应预留最终摘要和审计事件的空间。

## 七、实践清单

- 为每次运行生成唯一 `runId`，保存预算上限、已用量和停止原因。
- 在模型调用与工具调用前各设置一个后端闸门。
- 记录估算值与真实 usage，告警只使用真实消耗。
- 用历史 P95 校准预算，按租户或业务等级配置，而不是写死在代码中。
- 对“预算耗尽”提供可恢复输出，明确列出已完成事实和未完成步骤。
- 将预算事件接入日志和指标，至少统计 `runId`、动作类型、剩余预算和 `stopReason`。

## 总结

Agent 的资源控制应该是编排器的确定性职责：入口创建预算，调用前检查，调用后按真实 usage 记账，预算紧张时按状态机降级。这样既能控制成本和延迟，也能让用户知道任务为什么停止，而不是看到一句没有依据的“已完成”。

## 参考资料

- [Spring AI Tool Calling 官方文档](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI ChatClient 官方文档](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Anthropic：Building effective agents](https://www.anthropic.com/research/building-effective-agents)
- [OpenTelemetry GenAI 语义约定](https://opentelemetry.io/docs/specs/semconv/gen-ai/)
