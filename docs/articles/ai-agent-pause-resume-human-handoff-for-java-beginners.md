---
title: AI Agent 暂停与恢复入门：把人工接管变成显式状态
description: 用可持久化状态、恢复令牌和人工决策记录，设计可审计的 Agent 暂停与恢复流程。
date: 2026-09-02
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Human-in-the-loop
category: Agent 架构与编排
domain: agent-architecture
level: L2-实战
articleType: practice
---

# AI Agent 暂停与恢复入门：把人工接管变成显式状态

## 背景与问题

Agent 遇到高风险写操作、缺少业务信息或外部系统长时间未响应时，最安全的动作往往不是继续调用工具，而是暂停并等待人处理。很多 Java 服务却把暂停实现成“线程 sleep”或把上下文放在内存里，重启、扩容后任务就丢失，恢复时还可能重复执行已经提交的动作。

本文以 Spring Boot 为背景，设计一个可持久化、可审计、可过期的暂停/恢复协议。

## 先建立三个核心概念

1. **暂停不是等待线程**：暂停应提交一条运行状态，让工作线程立即释放。
2. **恢复是新命令**：人工点击“继续”时，服务端根据恢复令牌加载快照并校验版本，而不是把前端传来的整段提示词当事实。
3. **人工决定与 Agent 观察分离**：批准、驳回、补充信息都要记录为不可变事件，不能覆盖原始工具结果。

LangGraph 的官方文档将 interrupt 描述为暂停图执行、持久化状态并等待恢复；这个思想同样适用于 Spring AI 自建编排器。Spring AI 的 Tool Calling 链路则由模型提出工具调用、`ToolCallingManager` 执行工具并继续循环，因此暂停点应放在工具执行前的确定性闸门。

## 适用与不适用场景

适合：付款、发邮件、发布配置等需要人工确认的写操作；等待审批或异步回调；需要用户补充字段后再规划的任务。

不适合：纯聊天问答、几十毫秒内可完成的只读查询、可以由同步接口明确返回的校验错误。为这些场景引入持久化状态机只会增加延迟和运维成本。

## 状态机设计

建议至少包含 `RUNNING`、`PAUSED`、`RESUMING`、`COMPLETED`、`FAILED`、`EXPIRED` 六种状态。状态迁移必须由数据库条件更新保证，避免两个恢复请求同时放行。

```java
/** Agent 运行状态；状态迁移由编排器和数据库条件更新共同约束。 */
public enum AgentRunStatus {
    RUNNING, PAUSED, RESUMING, COMPLETED, FAILED, EXPIRED
}
```

暂停记录至少保存：`runId`、`status`、`stateVersion`、`resumeTokenHash`、`pauseReason`、`pendingAction`、`expiresAt`。令牌只保存哈希，恢复接口接收原始令牌后做摘要比对。

## Spring Boot 中的恢复闸门

```java
/**
 * 在恢复前校验状态、令牌和快照版本，成功后只允许一个请求进入 RESUMING。
 */
@Transactional
public AgentRun resume(String runId, String resumeToken, long expectedVersion,
                       HumanDecision decision) {
    AgentRun run = repository.findByRunIdForUpdate(runId);
    if (run.getStatus() != AgentRunStatus.PAUSED) {
        throw new IllegalStateException("当前任务不可恢复");
    }
    if (run.getExpiresAt().isBefore(Instant.now())) {
        run.markExpired();
        repository.save(run);
        throw new IllegalStateException("恢复窗口已过期");
    }
    if (!tokenHasher.matches(resumeToken, run.getResumeTokenHash())) {
        throw new AccessDeniedException("恢复令牌无效");
    }
    if (run.getStateVersion() != expectedVersion) {
        throw new OptimisticLockingFailureException("任务状态已变化");
    }
    run.recordHumanDecision(decision);
    run.setStatus(AgentRunStatus.RESUMING);
    run.incrementStateVersion();
    return repository.save(run);
}
```

恢复事务只负责“抢占恢复权”和记录决定，不要在数据库事务里直接调用模型或远程工具。提交后由队列消费者加载快照继续执行；每个有副作用的工具仍需使用稳定幂等键。

## 事件与审计

为每次暂停、恢复、过期和人工决定写追加式事件，例如 `RUN_PAUSED`、`HUMAN_APPROVED`、`RUN_RESUMED`。事件中记录操作者、时间、状态版本、待执行动作摘要和策略版本，避免记录完整敏感 Prompt。这样既能回答“谁批准了什么”，也能在故障后重建状态。

## 常见坑

- 把 `PAUSED` 做成内存 Future：实例重启后无法恢复。
- 恢复接口接受前端完整上下文：攻击者可篡改工具参数或租户信息。
- 不设置过期时间：几个月前的审批可能驱动今天的写操作。
- 恢复后从头跑完整 Agent：应从检查点继续，并重新验证待执行动作。
- 只记录最终结果：缺少暂停和人工决定事件，审计无法证明授权链路。

## 实践建议

先为单个高风险工具实现 `PAUSED → RESUMING` 闭环，再扩展到异步回调。为状态版本、令牌哈希、过期时间建立数据库索引；为重复恢复、过期恢复、并发恢复和实例重启编写集成测试。指标至少包括暂停率、平均人工等待时长、过期率和恢复后失败率。

## 总结

可靠的 Agent 暂停/恢复，本质是一个带权限和版本控制的持久化工作流：线程可以结束，状态不能丢；人工决定必须可追溯；恢复必须重新校验事实、令牌和动作。把这些边界放在确定性代码里，模型就只负责提出计划，而不会偷偷越过人工接管点。

## 参考资料

- [Spring AI Tool Calling 官方文档](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [LangGraph Interrupts（Human-in-the-loop）](https://langchain-ai.github.io/langgraph/how-tos/human_in_the_loop/breakpoints/)
- [OWASP Securing Agentic Applications Guide](https://genai.owasp.org/download/49059/)
