---
title: AI Agent 运行去重入门：别让一次用户请求启动两条任务
description: 面向 Java 和 Spring Boot 初学者，介绍如何在重试、重复点击和多实例部署下保证一次 Agent 运行只被启动一次。
date: 2026-08-21
tags:
  - AI Agent
  - LLM
  - Spring AI
  - 并发控制
  - 幂等
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI Agent 运行去重入门：别让一次用户请求启动两条任务

用户点击一次“生成报告”，浏览器可能因为网络超时重试；消息队列也可能重复投递；服务部署多个实例时，两台机器还可能同时接收同一个请求。如果每次请求都直接启动 Agent，结果可能是重复扣费、重复发邮件，甚至两条任务同时修改同一条业务数据。

这篇文章讨论的是“运行启动层”的去重：在 Agent 真正调用模型和工具前，先判断同一个业务请求是否已经启动。它与工具内部的幂等键不同，前者负责避免重复创建运行，后者负责处理单个工具重试。

## 先理解三个标识

| 标识 | 作用 | 是否可由客户端随意生成 |
| --- | --- | --- |
| `requestId` | 标识一次业务请求，重试时保持不变 | 可以，但服务端应校验格式和归属 |
| `runId` | 标识服务端创建的 Agent 运行 | 不可以，由服务端生成 |
| `toolIdempotencyKey` | 标识某个有副作用的工具动作 | 由服务端根据运行和步骤生成 |

去重的核心唯一键通常是“租户 + 用户 + 业务动作 + `requestId`”。不要只用用户 ID，否则用户无法同时发起两个不同报告任务；也不要只用时间戳，因为重试时会变化。

## 适用与不适用场景

适合异步 Agent、消息驱动 Agent、会产生写操作或高模型费用的任务。对于纯文本、无副作用且允许重复生成的即时问答，可以不做持久化去重，只保留请求级限流。

## 数据库约束优先于本地锁

本地 `synchronized` 或 `ConcurrentHashMap` 只能保护单个 JVM。多实例部署时，必须把“创建运行”放到共享数据库，并用唯一索引作为最终裁决：

```sql
CREATE TABLE agent_run (
    id BIGINT PRIMARY KEY,
    tenant_id VARCHAR(64) NOT NULL,
    user_id VARCHAR(64) NOT NULL,
    action VARCHAR(64) NOT NULL,
    request_id VARCHAR(128) NOT NULL,
    status VARCHAR(32) NOT NULL,
    created_at TIMESTAMP NOT NULL,
    UNIQUE KEY uk_agent_run_request (tenant_id, user_id, action, request_id)
);
```

实际字段长度应以项目数据库定义为准；示例只展示约束关系。唯一索引不是性能优化，而是跨实例并发下的正确性边界。

## Spring Boot 中的启动流程

先尝试插入运行记录，插入成功的一方负责投递 Agent；遇到唯一键冲突时，读取已存在记录并返回原来的 `runId`：

```java
@Transactional
public AgentRun accepted(String tenantId, String userId, String requestId) {
    AgentRun run = new AgentRun(tenantId, userId, "generate-report", requestId, "ACCEPTED");
    try {
        runRepository.insert(run);
        outboxRepository.save(new AgentRunOutbox(run.getId()));
        return run;
    } catch (DuplicateKeyException ex) {
        return runRepository.findRequired(tenantId, userId, "generate-report", requestId);
    }
}
```

这里用事务内 Outbox 记录待投递事件，避免“运行已落库但服务在发送消息前崩溃”。真正的 Agent 消费者仍需依据 `runId` 检查状态，只有从 `ACCEPTED` 成功抢占到 `RUNNING` 的消费者才能继续执行：

```sql
UPDATE agent_run
SET status = 'RUNNING'
WHERE id = ? AND status = 'ACCEPTED';
```

受影响行数为 1 才表示抢占成功；为 0 时说明其他消费者已经处理，当前消息应安全结束。

## 状态和返回语义

建议至少区分 `ACCEPTED`、`RUNNING`、`SUCCEEDED`、`FAILED`、`CANCELLED`。重复请求不应重新启动模型，而应返回原运行状态：运行中返回查询地址，成功返回已有结果，失败则根据业务规则决定是否允许用新的 `requestId` 重试。

## 常见坑

- **先发消息再写运行记录**：并发消息可能各自启动一条 Agent。
- **只在 Controller 做去重**：其他入口（定时任务、消费端、内部 RPC）仍可绕过。
- **重复请求直接返回空响应**：客户端无法知道原任务在哪里，应返回稳定的 `runId` 和状态。
- **唯一键冲突后盲目重试插入**：冲突意味着已有事实，应查询并返回，而不是无限重试。
- **运行去重后忽略工具幂等**：任务可能因消费者崩溃重放，副作用工具仍需自己的幂等键。
- **没有清理策略**：`requestId` 记录应按业务保留周期归档，否则表会持续膨胀。

## 实践建议

先为每个可重试入口定义 `requestId` 传播规则，再建立数据库唯一约束和 Outbox。压测至少覆盖同一请求的并发提交、消息重复投递、消费者崩溃恢复和多实例部署。监控重复命中率、唯一键冲突率、从接受到运行的延迟，并把“重复请求复用已有运行”作为正常指标，而不是异常日志。

## 小结

Agent 的幂等不能只靠模型“记住自己做过什么”。在启动层，用业务范围内稳定的 `requestId`、共享数据库唯一约束、Outbox 和状态抢占，才能让重复点击、网络重试和消息重投都汇聚到同一个 `runId`。之后再在工具层补充副作用幂等键，形成从“运行创建”到“工具执行”的完整去重链路。

## 参考资料

- [Spring Framework 声明式事务官方文档](https://docs.spring.io/spring-framework/reference/data-access/transaction/declarative.html)
- [Spring Batch：防止作业重复启动](https://docs.spring.io/spring-batch/reference/job/running.html)
- [microservices.io：Transactional Outbox](https://microservices.io/patterns/data/transactional-outbox.html)
- [Stripe：Idempotent requests](https://docs.stripe.com/api/idempotent_requests)
