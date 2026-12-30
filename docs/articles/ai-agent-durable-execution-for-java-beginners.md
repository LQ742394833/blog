---
title: AI Agent 可恢复执行入门：用状态机、检查点和幂等键避免任务重跑
description: 面向 Java 与 Spring Boot 开发者，讲清长任务 Agent 如何持久化状态、从检查点恢复，并避免重复调用有副作用的业务工具。
date: 2026-07-27
tags:
  - AI Agent
  - LLM
  - Spring Boot
  - 状态机
  - 幂等性
category: Agent 架构与编排
domain: agent-architecture
level: L3-进阶
articleType: deep-dive
---

# AI Agent 可恢复执行入门：用状态机、检查点和幂等键避免任务重跑

当 Agent 只做一次问答时，失败后重新请求通常没有大问题。但企业 Agent 往往会查询工单、检索制度、调用业务工具、等待人工审批，再生成处理结果。流程可能持续几十秒甚至数小时，中途还可能遇到超时、应用重启或人工长时间未处理。

真正的工程问题不是“如何再问模型一次”，而是：**怎样从确定的位置继续执行，并保证已经成功的写操作不会重复发生。**

本文以客服工单 Agent 为例，用 Spring Boot 开发者熟悉的状态机、数据库事务和幂等键，搭建一条可恢复的执行链路。

## 背景与问题：一次重试为什么可能造成事故

假设一个工单 Agent 依次执行以下步骤：

```text
读取工单
  -> 检索处理规范
  -> 生成处理计划
  -> 等待人工审批
  -> 调用补偿发放工具
  -> 写回工单结果
```

如果“补偿发放”已经成功，而应用在写回任务状态前宕机，简单地从头重跑可能再次发放补偿。模型记忆、聊天记录或一段更长的 Prompt 都无法从根本上解决这个问题，因为它们不能证明某个外部副作用是否已经发生。

因此，可恢复 Agent 至少要回答四个问题：

| 问题 | 工程机制 |
| --- | --- |
| 当前运行到哪里 | 显式状态机 |
| 每一步完成后保存什么 | 持久化检查点 |
| 重启后从哪里继续 | 基于运行 ID 加载状态 |
| 工具是否会重复生效 | 稳定幂等键与业务唯一约束 |

## 核心概念：先区分四种“状态”

### 1. 会话记忆

会话记忆保存用户和模型说过什么，适合维持多轮对话。它不等于任务执行状态，也不应该作为“退款是否成功”的事实来源。

### 2. Agent 运行状态

运行状态描述当前目标、所在节点、累计观察结果、等待原因和最终结果。它必须是结构化数据，不能只藏在自然语言消息里。

### 3. 检查点

检查点是某一步成功后持久化的运行快照。恢复时读取最近一个已提交的检查点，再决定下一步，而不是凭模型猜测上次执行到了哪里。

### 4. 幂等键

幂等键用于识别“同一次业务动作”。即使同一工具请求被提交两次，业务系统也只能产生一次效果。检查点负责恢复流程，幂等键负责约束副作用，两者不能互相替代。

## 适用场景与不适用场景

### 适合使用

- 包含多个模型调用和工具调用的长任务；
- 需要等待人工审批、定时器或外部回调；
- 涉及发消息、发放权益、修改订单等有副作用的工具；
- 需要展示进度、失败原因和审计轨迹；
- 应用重启后仍必须继续的后台任务。

### 暂时不适合使用

- 一次模型调用即可完成的内容改写或分类；
- 失败后允许整体重算，且没有外部写操作的短任务；
- 毫秒级高吞吐链路，持久化每个节点的成本大于恢复收益；
- 业务步骤尚未明确，却先引入复杂工作流框架的原型项目。

工程边界也要说清楚：可恢复执行不能保证模型结论正确，不能替代业务权限校验，也不能把不支持幂等的第三方接口自动变成幂等接口。

## 工程落地：把 Agent 设计成显式状态机

### 第一步：定义有限且可审计的节点

不要让模型自由生成任意“下一步方法名”。先由应用定义允许出现的节点：

```java
/**
 * 工单 Agent 的执行节点。
 * 每个枚举值代表一个可以持久化、恢复和审计的业务边界。
 */
public enum TicketAgentStep {
    LOAD_TICKET,
    RETRIEVE_POLICY,
    PLAN_ACTION,
    WAIT_APPROVAL,
    GRANT_COMPENSATION,
    WRITE_BACK,
    FINISHED
}
```

模型可以在 `PLAN_ACTION` 节点生成结构化计划，但能否进入发放节点，仍由应用根据审批状态和权限规则决定。

### 第二步：持久化最小运行状态

```java
/**
 * 工单 Agent 运行记录。
 * 保存恢复执行所需的最小事实，不把完整聊天记录当作工作流状态。
 */
public class TicketAgentRun {

    /** 运行实例唯一标识。 */
    private String runId;

    /** 当前处理的工单编号。 */
    private String ticketNo;

    /** 当前执行节点。 */
    private TicketAgentStep currentStep;

    /** 当前节点状态，例如 RUNNING、WAITING、FAILED、SUCCEEDED。 */
    private String status;

    /** 已确认的结构化处理计划 JSON。 */
    private String actionPlanJson;

    /** 最近一次失败原因，用于人工排查，不用于静默兜底。 */
    private String lastError;

    /** 乐观锁版本号，防止两个执行器同时推进同一次运行。 */
    private Long version;
}
```

生产表还应记录创建时间、更新时间、审批单号和关键工具结果。敏感 Prompt、工具参数和模型输出是否落库，需要按照数据分级与审计要求单独决定。

### 第三步：每次只推进一个节点

```java
/**
 * 推进一次工单 Agent 执行。
 *
 * @param runId Agent 运行标识
 */
@Transactional
public void advance(String runId) {
    TicketAgentRun run = ticketAgentRunRepository.findByRunIdForUpdate(runId)
        .orElseThrow(() -> new IllegalArgumentException("Agent 运行不存在：" + runId));

    // MAIN: 每次事务只确认一个状态迁移，避免长事务包住模型调用和外部工具调用。
    switch (run.getCurrentStep()) {
        case LOAD_TICKET -> loadTicket(run);
        case RETRIEVE_POLICY -> retrievePolicy(run);
        case PLAN_ACTION -> planAction(run);
        case WAIT_APPROVAL -> checkApproval(run);
        case GRANT_COMPENSATION -> grantCompensation(run);
        case WRITE_BACK -> writeBack(run);
        case FINISHED -> throw new IllegalStateException("Agent 运行已经结束：" + runId);
    }

    ticketAgentRunRepository.save(run);
}
```

示例强调的是状态迁移边界，而不是要求把耗时外部调用放进数据库事务。更稳妥的实现通常是：短事务抢占任务并标记节点正在执行，事务外调用模型或工具，再用另一个短事务提交结果。此时必须配合租约、超时回收和幂等键，避免多个执行器并发处理同一节点。

### 第四步：用稳定幂等键保护副作用

```java
/**
 * 执行补偿发放节点。
 *
 * @param run 当前 Agent 运行记录
 */
private void grantCompensation(TicketAgentRun run) {
    String idempotencyKey = run.getRunId() + ":GRANT_COMPENSATION";

    // MAIN: 幂等键由运行标识和业务节点共同确定，重试时不得重新随机生成。
    compensationService.grant(
        run.getTicketNo(),
        run.getActionPlanJson(),
        idempotencyKey
    );

    run.setCurrentStep(TicketAgentStep.WRITE_BACK);
    run.setStatus("RUNNING");
}
```

`compensationService` 必须在业务侧对 `idempotencyKey` 建立唯一约束，并保存第一次执行结果。只在 Agent 表里记录“我调用过了”仍然不够，因为外部调用成功与本地状态提交之间存在时间窗口。

如果第三方接口不支持幂等键，可在本地建立命令表，通过唯一键、状态机和对账任务控制发送；但这仍无法凭空获得严格的“恰好一次”语义，需要结合第三方查询能力和业务补偿策略设计。

### 第五步：恢复时只调度可执行状态

```java
/**
 * 恢复超时且允许继续的 Agent 运行。
 */
public void resumeExpiredRuns() {
    List<TicketAgentRun> runs = ticketAgentRunRepository.findExecutableExpiredRuns();

    for (TicketAgentRun run : runs) {
        // 等待人工审批的任务只能由审批事件唤醒，不能被定时任务越权推进。
        if (run.getCurrentStep() != TicketAgentStep.WAIT_APPROVAL) {
            agentExecutor.submit(run.getRunId());
        }
    }
}
```

恢复器不应把所有 `FAILED` 任务无条件重跑。参数错误、权限拒绝、工具不存在等确定性失败应直接暴露并进入人工处理；网络瞬断、限流等可重试失败才适合按明确策略恢复。

## 框架如何帮助，又不能替你做什么

LangGraph 的持久化设计使用线程标识组织检查点，可支持状态历史、人工介入和故障恢复。LangChain4j 的 Agentic 教程则提供顺序、循环、并行和条件工作流，并通过 Agentic Scope 在节点间共享状态；但其官方文档目前仍将 Agentic 模块标记为实验性，版本升级前必须核对当前 API 与发布说明。

Spring AI 官方 Tool Calling 文档强调：模型只请求工具调用，应用负责执行工具并把结果返回模型。这个边界正适合承载权限、幂等、审计和状态迁移。Spring AI 的可观测性能力可以记录 ChatClient、ChatModel 和工具调用的指标与追踪，但观测数据仍不能替代业务检查点表。

因此，框架选型可以降低编排成本，却不能替代以下业务设计：

- 哪些节点允许恢复；
- 哪些失败允许重试；
- 哪些工具需要审批；
- 幂等键如何生成并由谁保存；
- 并发执行器如何互斥；
- 状态和敏感数据保留多久。

## 常见坑

### 1. 把聊天记录当检查点

聊天记录只能说明模型看到了什么，不能证明外部系统发生了什么。恢复依据必须来自结构化任务状态和工具执行记录。

### 2. 每次重试生成新的幂等键

新键会被业务系统视为新请求，彻底失去去重意义。幂等键必须由稳定的运行 ID、节点和必要的业务维度确定。

### 3. 在一个数据库事务里跑完整 Agent

模型调用和人工审批可能很慢，长事务会长期占用连接和锁。应按节点提交短事务，把外部调用结果作为下一次状态迁移的输入。

### 4. 认为“至少一次调度”等于“恰好一次执行”

消息队列和定时器经常只能保证任务至少被投递一次。业务副作用是否只发生一次，仍取决于消费端幂等约束。

### 5. 失败后无条件从头开始

从头开始既浪费模型成本，也可能重复执行工具。应加载最近的有效检查点，并按失败类型决定继续、重试、补偿还是人工接管。

### 6. 只记录最终答案，不记录状态迁移

没有节点开始时间、结束时间、失败原因、工具调用标识和审批信息，就很难解释 Agent 为什么卡住或重复执行。

## 实践建议

1. 先选一个 3 到 5 步、业务边界清楚的 Agent 流程试点。
2. 把模型输出限制为结构化计划，状态迁移由 Java 代码决定。
3. 先为所有有副作用的工具建立幂等契约，再开启自动重试。
4. 为运行表增加乐观锁或租约，避免同一运行被并发推进。
5. 将“等待审批”设计为独立状态，由审批事件明确唤醒。
6. 分别统计节点耗时、模型调用次数、工具失败率、恢复次数和人工接管率。
7. 用故障注入验证：在工具成功后、状态提交前主动终止进程，确认恢复不会重复产生副作用。

## 总结

一个可以演示的 Agent Loop，只需要让模型不断决定下一步；一个可以上线的 Agent，则必须知道自己执行到哪里、失败后如何继续，以及工具重试会不会重复改变业务数据。

对 Java / Spring Boot 团队来说，稳妥的落地顺序是：

1. 用有限状态机表达允许的业务节点；
2. 在节点边界持久化检查点；
3. 用运行 ID 恢复同一次任务；
4. 用稳定幂等键保护所有副作用；
5. 用锁、租约、审计和可观测性补齐并发与排障能力。

先把这五件事做好，再选择 LangGraph、LangChain4j 或其他编排框架，框架才是在降低复杂度，而不是掩盖尚未定义的业务边界。

## 参考资料

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference：Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
- [LangGraph Documentation：Persistence](https://docs.langchain.com/oss/python/langgraph/persistence)
- [LangChain4j Documentation：Agents and Agentic AI](https://docs.langchain4j.dev/tutorials/agents/)
- [Microsoft Azure Architecture Center：Idempotent Message Processing](https://learn.microsoft.com/azure/architecture/reference-architectures/containers/aks-mission-critical/mission-critical-data-platform#idempotent-message-processing)
