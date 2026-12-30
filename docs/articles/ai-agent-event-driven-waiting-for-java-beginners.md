---
title: AI Agent 事件驱动等待入门：审批和异步任务没完成时，别让模型持续轮询
description: 用显式等待状态、关联令牌和事件驱动恢复处理人工审批与异步任务，避免 Agent 空转、重复调用和上下文浪费。
date: 2026-08-17
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - 工作流编排
category: Agent 架构与编排
domain: agent-architecture
level: L2-实战
articleType: practice
---

# AI Agent 事件驱动等待入门：审批和异步任务没完成时，别让模型持续轮询

当 Agent 提交人工审批、报表生成或批处理任务后，下一步通常不是“再问一次进度”，而是暂停运行，等待可信事件到达后再恢复。否则模型会在没有新事实的情况下反复调用查询工具，持续消耗 Token、连接和下游配额，还可能重复触发副作用。

本文以“采购 Agent 提交审批后等待审批结果”为场景，介绍如何在 Java / Spring Boot 中设计显式等待状态、一次性关联令牌、幂等事件接收和恢复前复核。重点不是引入某个特定工作流产品，而是先建立稳定的工程边界。

## 一、背景与问题：等待不是一种推理动作

采购 Agent 可能执行以下流程：

```text
读取采购需求 -> 生成采购申请 -> 提交审批 -> 等待审批结果 -> 创建采购单
```

最容易写出的实现，是让模型每隔几秒调用一次 `queryApprovalStatus`。这会带来几个问题：

- 审批可能持续数小时，Agent 轮次和 Token 很快耗尽。
- 多个运行同时轮询，会把审批系统的读流量成倍放大。
- 模型可能误解 `PENDING`，改写参数或重复提交审批。
- 服务重启后，内存中的等待循环和关联关系会丢失。
- 迟到、重复或伪造的回调可能恢复错误任务。

模型擅长根据新事实决定下一步，但“新事实尚未出现”并不需要推理。此时应由编排器保存状态并释放计算资源。

## 二、核心概念：把 Agent 运行与等待实例分开

事件驱动等待可以拆成四个对象：

| 对象 | 作用 | 可信来源 |
| --- | --- | --- |
| Agent 运行 | 保存目标、当前步骤和运行状态 | 编排器 |
| 等待实例 | 说明正在等待什么事件及截止时间 | 业务规则 |
| 关联令牌 | 把外部事件绑定到唯一等待实例 | 后端生成 |
| 恢复事件 | 携带审批结果或异步任务结果 | 已认证的外部系统 |

状态流转应由确定性代码控制：

```text
RUNNING
  -> WAITING_APPROVAL
  -> READY_TO_RESUME
  -> RUNNING
  -> COMPLETED

WAITING_APPROVAL
  -> TIMED_OUT / REJECTED / CANCELLED
```

Spring AI 的 Tool Calling 文档说明，模型提出工具调用请求，应用负责执行工具并把结果返回模型。因此，工具返回“等待审批”后，应用完全可以结束本轮模型循环；没有必要维持一个持续占用资源的对话请求。

### 等待和重试的区别

- **等待**：业务前置条件尚未发生，例如审批人还没有操作。
- **重试**：本来可以完成的技术调用因临时故障失败。
- **轮询**：主动查询状态，适合短时且受控的兼容场景，不应成为长等待的默认方案。

等待不是异常，也不应被记作失败重试次数。

## 三、适用场景与不适用场景

### 适合事件驱动等待

- 等待人工审批、补充资料、二次确认或高风险操作授权。
- 等待支付、物流、工单等外部系统回调。
- 等待报表、视频、批处理等耗时异步任务完成。
- 任务需要跨进程、跨重启或跨小时恢复。
- 大量 Agent 运行可能同时处于等待状态。

### 不适合过度建设

- 下游通常在几百毫秒内返回结果，直接同步调用更简单。
- 状态只能查询、无法推送事件，且等待时间很短，可以使用有上限的退避轮询。
- 纯内容生成没有外部状态变化，不需要业务等待实例。
- 用户正在当前 HTTP 请求中即时确认，普通交互表单即可完成，不必强行建设持久化工作流。

如果外部系统不支持回调，可以用独立调度器低频查询，再把状态变化转换成内部事件。轮询应发生在确定性基础设施层，而不是让 LLM 决定查询频率和次数。

## 四、工程落地：暂停模型循环，等待可信事件

### 1. 持久化等待状态

```java
/**
 * Agent 外部事件等待实例。
 *
 * <p>适用于人工审批和异步任务等待场景，核心协作对象为 Agent 编排器、
 * 外部事件接收器和恢复任务消费者。</p>
 */
@Entity
@Table(name = "agent_wait", uniqueConstraints = {
        @UniqueConstraint(name = "uk_agent_wait_token_hash", columnNames = "tokenHash")
})
public class AgentWait {

    @Id
    private Long id;

    private String runId;

    private String eventType;

    private String resourceId;

    private String tokenHash;

    private Instant expiresAt;

    @Enumerated(EnumType.STRING)
    private WaitStatus status;

    @Version
    private Long version;
}
```

数据库只保存令牌摘要，不保存可直接使用的明文令牌。`runId`、`resourceId` 和 `eventType` 都来自可信业务上下文，不能让模型在恢复时重新指定。

### 2. 工具提交审批后返回等待信号

```java
/**
 * 提交采购审批并创建等待实例。
 *
 * @param request 模型生成且已通过业务校验的采购申请
 * @param toolContext 由应用注入的可信运行上下文
 * @return 审批编号和确定性的等待指令
 */
@Tool(description = "提交采购审批。审批结果异步返回，调用后必须停止当前 Agent 轮次")
@Transactional
public ApprovalSubmission submitPurchaseApproval(
        PurchaseApprovalRequest request,
        ToolContext toolContext) {
    AgentRunContext runContext = (AgentRunContext) toolContext.getContext().get("agentRun");
    ApprovalOrder approvalOrder = approvalService.submit(
            runContext.tenantId(), runContext.runId(), request);

    String callbackToken = tokenGenerator.generateToken();
    AgentWait wait = new AgentWait(
            idGenerator.nextId(),
            runContext.runId(),
            "PURCHASE_APPROVAL_DECIDED",
            approvalOrder.getApprovalId(),
            digestService.sha256(callbackToken),
            Instant.now().plus(Duration.ofHours(24)),
            WaitStatus.WAITING);
    agentWaitRepository.save(wait);

    // MAIN：创建等待实例后结束当前模型循环，不让模型继续查询审批状态。
    agentRunRepository.markWaiting(runContext.runId(), wait.getId());
    approvalService.bindCallbackToken(approvalOrder.getApprovalId(), callbackToken);
    return new ApprovalSubmission(approvalOrder.getApprovalId(), "WAITING_EXTERNAL_EVENT");
}
```

示例省略了实体构造器和基础设施实现。生产环境还应把“业务提交成功”和“事件订阅建立成功”的一致性纳入事务或 Outbox 设计，不能通过吞异常假装流程已经进入等待。

### 3. 接收事件时做认证、绑定和幂等消费

```java
/**
 * 接收采购审批结果并唤醒对应 Agent 运行。
 *
 * @param callbackToken 一次性关联令牌
 * @param event 已完成来源认证和签名校验的审批事件
 */
@Transactional
public void receiveApprovalEvent(String callbackToken, ApprovalEvent event) {
    AgentWait wait = agentWaitRepository.getByTokenHashForUpdate(
            digestService.sha256(callbackToken));

    if (!wait.getResourceId().equals(event.approvalId())) {
        throw new IllegalArgumentException("审批事件与等待资源不匹配");
    }
    if (!wait.getEventType().equals("PURCHASE_APPROVAL_DECIDED")) {
        throw new IllegalStateException("审批事件类型与等待条件不匹配");
    }
    if (wait.getStatus() == WaitStatus.CONSUMED) {
        return;
    }
    if (Instant.now().isAfter(wait.getExpiresAt())) {
        throw new IllegalStateException("审批等待已过期");
    }

    // MAIN：先原子消费等待实例，再投递恢复事件，阻止重复回调唤醒多次。
    wait.consume(event.eventId(), event.decision());
    agentRunRepository.markReadyToResume(wait.getRunId());
    resumeEventRepository.save(new AgentResumeEvent(
            event.eventId(), wait.getRunId(), wait.getId()));
}
```

示例对重复的已消费事件做幂等返回，这是基于“同一可信事件重复投递”的明确业务语义；令牌错误、资源不匹配和过期事件则直接失败，不能静默忽略。

### 4. 恢复前重新读取业务事实

回调只表示“可以尝试恢复”，不应直接把模型上次的旧上下文重新发送出去：

```java
/**
 * 根据已消费的等待事件恢复 Agent 运行。
 *
 * @param resumeEvent 已持久化的恢复事件
 */
@Transactional
public void resumeAgent(AgentResumeEvent resumeEvent) {
    AgentRun run = agentRunRepository.getForUpdate(resumeEvent.getRunId());
    ApprovalSnapshot approval = approvalService.getCurrentSnapshot(run.getApprovalId());

    if (approval.getDecision() == ApprovalDecision.REJECTED) {
        run.reject("采购审批未通过");
        return;
    }
    if (approval.getDecision() != ApprovalDecision.APPROVED) {
        throw new IllegalStateException("审批当前状态不允许恢复采购执行");
    }

    // MAIN：使用最新审批事实构造新一轮输入，而不是原样重放旧模型上下文。
    run.resumeWithObservation(new ApprovalObservation(
            approval.getApprovalId(), approval.getDecision(), approval.getVersion()));
    agentRunRepository.save(run);
}
```

恢复任务最好通过队列异步执行。事件接收接口只完成验证、持久化和入队，避免外部系统因模型调用耗时而重复回调。

## 五、等待协议需要哪些字段

建议至少记录以下字段：

| 字段 | 用途 |
| --- | --- |
| `waitId` | 唯一标识等待实例 |
| `runId` | 绑定 Agent 运行 |
| `eventType` | 限定允许唤醒的事件类型 |
| `resourceId` | 绑定审批单或异步任务 |
| `tokenHash` | 校验不可猜测的一次性关联令牌 |
| `expiresAt` | 定义等待截止时间 |
| `status` | 区分等待、已消费、过期和取消 |
| `eventId` | 对外部事件做幂等去重 |
| `version` | 防止并发回调重复消费 |

Temporal Java 文档把 Signal、Update 和 Query 作为向运行中工作流传递消息的方式；AWS Step Functions 则提供携带任务令牌的回调模式。这些产品说明了同一个工程原则：长任务应保存执行状态，并由外部消息驱动继续运行，而不是占住一次同步请求持续等待。具体 API 和部署选型应以项目采用版本的官方文档为准。

## 六、超时、取消与迟到事件

每个等待实例都必须有截止时间，但超时策略要由业务定义：

- 审批超时：进入 `TIMED_OUT`，通知申请人或转人工处理。
- 用户取消：把等待实例置为 `CANCELLED`，后续回调不得恢复运行。
- 事件迟到：记录审计事实，但不能自动复活已终止任务。
- 需要继续处理：创建新的运行或新的等待实例，不复用旧令牌。

定时任务可以查询已过期的等待实例，但它只负责确定性状态流转，不调用模型“猜下一步”。若超时后需要生成解释文本，应先完成业务状态更新，再启动一个独立、受控的生成步骤。

## 七、常见坑

### 1. 让模型决定轮询间隔

模型不是调度器。频率、退避、最大次数和截止时间都应由基础设施配置。

### 2. 只用 `runId` 接收回调

可枚举标识不足以授权恢复。应使用不可猜测的一次性令牌，并同时校验事件类型与业务资源。

### 3. 收到回调就直接执行下一写操作

事件可能重复、迟到或与当前状态冲突。必须先原子消费等待实例，再重查业务事实。

### 4. 把整个 Prompt 和旧工具结果原样重放

旧观察可能已经过期。应从检查点恢复必要状态，并注入最新、最小的事实快照。

### 5. 在回调 HTTP 线程里同步调用模型

模型延迟会拖长回调响应，引发上游重投。回调入口应快速持久化，再交给恢复队列处理。

### 6. 忽略重复事件和并发消费

仅在 Java 代码中先查后改会存在竞态。应结合唯一约束、行锁或乐观锁保证同一等待实例只消费一次。

### 7. 把等待计入模型失败重试

等待是合法业务状态。把它当失败会污染告警、触发死信，甚至提前耗尽重试预算。

## 八、实践建议与验证清单

1. 工具返回等待信号后立即结束当前 Agent 轮次。
2. 持久化等待原因、资源、事件类型、截止时间和状态版本。
3. 使用不可猜测的一次性令牌，并在数据库中保存摘要。
4. 在入口完成来源认证、签名校验、资源绑定和事件去重。
5. 先持久化恢复事件，再异步启动新的 Agent 执行轮次。
6. 恢复前重查外部系统当前事实，不信任旧观察和单次回调正文。
7. 为过期、取消、拒绝和迟到事件定义确定性终态。

建议覆盖以下测试：

| 场景 | 预期结果 |
| --- | --- |
| 工具提交审批成功 | 运行进入等待并结束模型循环 |
| 同一事件重复投递 | 等待实例只消费一次，运行只恢复一次 |
| 令牌正确但审批编号不匹配 | 拒绝事件，不恢复运行 |
| 等待已取消后收到批准 | 记录迟到事实，不复活任务 |
| 回调显示批准但当前状态已撤销 | 以重查结果为准，阻止后续写操作 |
| 服务在等待期间重启 | 仍可通过持久化状态正确恢复 |
| 等待超过截止时间 | 进入明确超时状态，不触发模型轮询 |

## 九、总结

Agent 遇到人工审批或异步任务时，最重要的不是让模型“耐心一点”，而是让运行真正暂停。应用应把等待建模为持久化业务状态，用一次性关联令牌接收可信事件，原子消费后异步恢复，并在恢复前重新读取当前事实。

对 Java 团队而言，可以记住一条边界：模型负责在新事实出现后决策，编排器负责等待新事实出现。把等待从推理循环中移出去，才能同时控制成本、可靠性和安全风险。

## 参考资料

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Temporal Documentation：Workflow message passing - Java SDK](https://docs.temporal.io/develop/java/message-passing)
- [AWS Step Functions：Discover service integration patterns](https://docs.aws.amazon.com/step-functions/latest/dg/connect-to-resource.html)
