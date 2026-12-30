---
title: AI Agent 补偿事务入门：多步工具调用部分成功后，别假装一次回滚就够了
description: 面向 Java 开发者讲清 AI Agent 执行多步写操作时，如何用 Saga、补偿动作、幂等键和人工接管处理部分成功。
date: 2026-08-05
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - Saga
category: Agent 架构与编排
domain: agent-architecture
level: L3-进阶
articleType: deep-dive
---

# AI Agent 补偿事务入门：多步工具调用部分成功后，别假装一次回滚就够了

当 Agent 只查询数据时，失败通常意味着“没有拿到答案”；当 Agent 连续调用多个写工具时，失败却可能意味着“前两步已经生效，第三步没有完成”。这时不能让模型说一句“任务失败”就结束，更不能假设一个数据库事务可以回滚所有外部系统。

本文用“创建售后工单、冻结发货、发送通知”的场景，说明 Java / Spring Boot 应用如何把补偿事务放进 Agent 编排层。

## 背景与问题

假设用户要求：

> 订单商品破损，请停止发货、创建售后工单并通知客服。

Agent 生成并执行了三步：

```text
1. freezeShipment(orderId)       成功
2. createAfterSaleTicket(orderId) 成功
3. notifyCustomerService(ticketId) 失败
```

此时业务状态已经发生变化。直接重跑整个计划，可能重复创建工单；只重试通知，又可能在多次失败后让订单长期冻结；尝试回滚本地事务，也无法撤销已经提交到物流系统和工单系统的操作。

真正要解决的问题是：**哪些成功动作需要保留，哪些需要补偿，补偿失败后由谁接管，以及如何证明最终状态。**

## 核心概念：补偿不是数据库回滚

数据库事务强调 ACID，可以在同一个事务资源内回滚尚未提交的修改。Agent 工具调用经常跨数据库、HTTP 服务、消息系统和第三方平台，通常不存在一个覆盖所有参与者的全局事务。

Saga 模式把长事务拆成一组本地事务。某一步失败后，系统执行与已完成步骤对应的补偿动作。微软的补偿事务模式文档还特别指出：补偿动作不一定严格按原顺序倒序执行，也不一定能把系统恢复到“完全相同”的历史状态；它恢复的是业务可接受的一致状态。

| 概念 | 含义 | 示例 |
| --- | --- | --- |
| 正向动作 | 推进业务目标的工具调用 | 冻结发货 |
| 补偿动作 | 抵消已完成动作业务影响的显式操作 | 解除发货冻结 |
| 幂等键 | 让重复请求得到同一业务结果 | `runId + stepId` |
| 检查点 | 记录每一步是否已提交 | `TICKET_CREATED` |
| 人工接管 | 自动补偿无法安全完成时转人工 | 外部退款状态不明 |

关键区别是：`unfreezeShipment` 不是 `freezeShipment` 的技术回滚，而是一个新的、可审计的业务操作。它可能失败，也可能需要审批。

## 适用场景与不适用场景

### 适用场景

- Agent 会连续调用两个及以上具有副作用的工具。
- 工具跨服务或跨数据库，无法共享本地事务。
- 中间状态会影响库存、订单、工单、额度或通知等真实业务。
- 正向动作存在明确、合法、可审计的抵消动作。

### 不适用场景

- 纯查询、RAG 检索和只读分析，不需要补偿。
- 所有写操作都能在同一个数据库本地事务中一次提交，应优先使用普通事务。
- 动作不可逆，例如短信已发送、邮件已送达、外部文件已公开。此时只能追加纠正动作或人工处置，不能伪装成“恢复原状”。
- 业务要求强一致且不允许中间状态，应重新设计同步事务边界，而不是把一致性交给 Agent。

## 工程边界：模型提议，编排器决定

Spring AI 的 Tool Calling 能把模型生成的工具请求交给应用执行，再把工具结果返回模型。这个机制解决了“模型如何调用 Java 方法”，但不会自动替你完成跨工具事务一致性。

生产系统建议明确分工：

```text
LLM：选择受允许的业务动作，解释目标
  ↓
Agent 编排器：校验顺序、持久化状态、决定重试或补偿
  ↓
业务工具：执行单个本地事务，返回结构化结果
  ↓
补偿策略：根据已提交步骤执行确定性补偿
```

不要让模型临场编造补偿工具名，也不要把“是否补偿”完全交给提示词。补偿关系属于业务规则，应由代码或配置维护。

## Java 落地思路

### 1. 为步骤声明正向动作和补偿动作

```java
/**
 * Agent 业务步骤定义，描述正向动作及其确定性补偿动作。
 * 补偿工具为空表示该动作不可自动逆转，失败后必须进入人工处理。
 */
public record AgentStepDefinition(
        String stepType,
        String executeTool,
        String compensateTool) {
}
```

例如在应用启动时注册固定关系：

```java
Map<String, AgentStepDefinition> stepDefinitions = Map.of(
        "FREEZE_SHIPMENT", new AgentStepDefinition(
                "FREEZE_SHIPMENT", "freezeShipment", "unfreezeShipment"),
        "CREATE_TICKET", new AgentStepDefinition(
                "CREATE_TICKET", "createAfterSaleTicket", "closeAfterSaleTicket"),
        "NOTIFY_SERVICE", new AgentStepDefinition(
                "NOTIFY_SERVICE", "notifyCustomerService", null)
);
```

这里不让模型自由组合“任意工具 + 任意补偿”，因为解除冻结、关闭工单等动作往往带有前置条件和权限要求。

### 2. 持久化每一步的提交事实

```java
/**
 * Agent 步骤执行记录，用于恢复执行、去重和补偿审计。
 */
public record AgentStepRecord(
        String runId,
        String stepId,
        String stepType,
        String idempotencyKey,
        StepStatus status,
        String businessReference) {
}

public enum StepStatus {
    PENDING,
    SUCCEEDED,
    COMPENSATING,
    COMPENSATED,
    MANUAL_REVIEW
}
```

`businessReference` 保存工单号、冻结单号等后续补偿所需的业务标识。不要只保存模型看到的自然语言结果，否则恢复执行时无法可靠定位真实对象。

### 3. 正向工具必须支持幂等

```java
/**
 * 创建售后工单。同一幂等键重复提交时，返回首次创建的同一张工单。
 *
 * @param request 工单创建请求，包含订单号和编排器生成的幂等键
 * @return 已创建或已存在的工单标识
 */
@Tool(description = "为指定订单创建售后工单")
@Transactional
public TicketResult createAfterSaleTicket(CreateTicketRequest request) {
    Ticket existingTicket = ticketRepository.findByIdempotencyKey(request.idempotencyKey());
    if (existingTicket != null) {
        return new TicketResult(existingTicket.getId(), "EXISTING");
    }

    Ticket ticket = new Ticket(request.orderId(), request.idempotencyKey());
    ticketRepository.save(ticket);
    return new TicketResult(ticket.getId(), "CREATED");
}
```

数据库应为幂等键建立唯一约束。仅在代码中“先查再插”仍可能受到并发竞争影响；唯一约束才是最终防线。

### 4. 由编排器按已提交事实执行补偿

```java
/**
 * 对本次运行中已成功提交的步骤执行补偿。
 * 补偿顺序由业务依赖决定，不允许模型在运行时改写。
 *
 * @param runId Agent 运行标识
 */
public void compensate(String runId) {
    List<AgentStepRecord> committedSteps = stepRepository
            .findSucceededStepsForCompensation(runId);

    // MAIN 补偿依据是持久化的提交事实，而不是模型对历史消息的总结。
    for (AgentStepRecord step : committedSteps) {
        AgentStepDefinition definition = stepDefinitions.get(step.stepType());
        if (definition.compensateTool() == null) {
            stepRepository.markManualReview(runId, step.stepId());
            continue;
        }

        stepRepository.markCompensating(runId, step.stepId());
        toolExecutor.execute(
                definition.compensateTool(),
                step.businessReference(),
                step.idempotencyKey() + ":compensate"
        );
        stepRepository.markCompensated(runId, step.stepId());
    }
}
```

示例省略了仓储和工具执行器实现，但保留了关键业务边界：先记录状态，再调用补偿工具，补偿使用独立幂等键，最终状态由编排器持久化。

补偿顺序不能机械地理解成“永远倒序”。例如应先关闭售后工单还是先解除发货冻结，需要依据业务依赖和并发风险决定，并通过测试固定下来。

## 失败处理决策表

| 失败位置 | 推荐动作 | 原因 |
| --- | --- | --- |
| 正向动作尚未提交 | 重试当前步骤 | 没有已生效的业务结果 |
| 正向动作已提交但响应丢失 | 通过幂等键查询结果 | 避免重复创建资源 |
| 后续步骤失败且前置动作可逆 | 按业务顺序补偿 | 恢复可接受的一致状态 |
| 补偿工具临时失败 | 持久化 `COMPENSATING` 并重试 | 补偿也需要可恢复执行 |
| 动作不可逆或状态不明 | 标记 `MANUAL_REVIEW` | 自动继续可能扩大损失 |
| 用户主动取消 | 根据“取消政策”决定保留或补偿 | 取消不等于系统异常 |

## 常见坑

### 1. 把异常等同于“没有成功”

HTTP 超时只能证明调用方没有及时收到响应，不能证明服务端没有提交。应先通过幂等键或业务流水号查询事实，再决定重试或补偿。

### 2. 让 LLM 自己写补偿计划

模型可以解释失败并向用户说明影响，但补偿工具、执行顺序、权限和最大重试次数必须由确定性代码约束。

### 3. 补偿动作不幂等

编排器崩溃后可能重复执行补偿。`closeTicket`、`unfreezeShipment` 也要接受补偿幂等键，或者天然支持重复调用返回相同最终状态。

### 4. 认为补偿一定能恢复原状

通知已经发出、价格已经被外部系统读取、用户已经看到工单，这些事实无法抹除。补偿的目标是恢复业务可接受状态，同时保留审计轨迹。

### 5. 只记录整次 Agent 的成功或失败

如果没有步骤级状态、业务流水号和工具结果摘要，就无法判断该从哪里恢复，也无法安全执行补偿。

## 实践建议

1. 先梳理副作用工具清单，为每个工具标记“可重试、可补偿、不可逆、需审批”。
2. 幂等键由可信编排器生成，不让模型或用户直接指定。
3. 将步骤状态、业务引用和补偿结果持久化，聊天记录不能代替事务日志。
4. 对补偿流程做故障注入测试，包括超时、重复回调、进程重启和补偿再次失败。
5. 设置人工接管出口，并向操作人员展示已经成功、已经补偿和仍待处理的步骤。
6. 监控 `COMPENSATING` 停留时间、补偿失败次数和人工处理积压，而不只是 Agent 总成功率。

## 总结

多步 Agent 的难点不只是“怎样让模型继续调用工具”，而是部分成功后怎样守住业务一致性。可靠实现需要把模型限制在动作提议层，把提交事实、幂等、重试、补偿和人工接管放在确定性的 Java 编排层。

记住三个原则：**异常不代表未提交，补偿不等于回滚，聊天历史不等于事务日志。**

## 参考资料

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Microsoft Azure Architecture Center：Compensating Transaction pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/compensating-transaction)
- [AWS Prescriptive Guidance：Saga orchestration pattern](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/saga.html)
- [microservices.io：Saga pattern](https://microservices.io/patterns/data/saga.html)
