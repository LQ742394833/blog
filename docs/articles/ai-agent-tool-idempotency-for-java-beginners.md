---
title: AI Agent 工具幂等键入门：重试和断线重放时如何避免重复写入
description: 面向 Java 开发者说明 Agent 工具幂等键的设计、数据库约束、重试边界与 Spring Boot 落地方式。
date: 2026-08-07
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - 幂等性
category: 工具调用与执行边界
domain: tool-calling-execution
level: L2-实战
articleType: practice
---

# AI Agent 工具幂等键入门：重试和断线重放时如何避免重复写入

Agent 调用工具时，网络超时并不等于工具没有执行成功。若编排器直接重试“创建订单”或“扣减库存”，一次用户请求可能产生两条订单或两次扣款。本文用 Java / Spring Boot 的写入工具为例，建立一套可验证的幂等边界。

## 背景与问题

一次典型流程如下：模型生成工具调用，应用执行 HTTP 或数据库写入，再把结果返回给模型。故障可能发生在“写入已提交、响应未返回”的窗口。调用方看到超时后无法区分两种状态：

| 状态 | 是否允许直接重试 |
| --- | --- |
| 请求未到达工具服务 | 可以，但仍应带同一个幂等键 |
| 工具已成功，响应丢失 | 可以用同键查询并复用结果 |
| 工具执行中 | 应等待或查询状态 |
| 工具明确返回业务拒绝 | 不应自动重试 |

幂等的目标不是让所有错误都成功，而是让同一个业务意图被重复提交时，最终只产生一次可接受的业务效果。

## 核心概念

### 幂等键是什么

幂等键是由应用生成、贯穿一次业务意图的稳定标识，例如 `agentRunId + toolCallId`。同一工具调用的重试必须复用原键；重新规划出一个新的业务意图时才生成新键。

### 幂等记录保存什么

服务端至少要保存：键、请求摘要、处理状态（`PROCESSING`、`SUCCEEDED`、`FAILED`）、业务结果引用和过期时间。请求摘要用于防止调用方用同一键提交不同参数。

### 幂等不等于分布式锁

锁只解决并发进入临界区，不能覆盖“提交后响应丢失”的重放场景。幂等记录必须和业务写入处于同一事务，或通过可靠的状态机与唯一约束保证最终一致。

## 适用与不适用场景

适合为创建订单、发放优惠券、扣减余额、发送一次性通知等有副作用的工具增加幂等键。纯查询工具通常只需要缓存或超时控制，不必强行建立幂等表。

幂等键也不能替代补偿事务：跨系统操作已经部分成功时，仍需 Saga 或人工处理；它只保证“同一意图重放不会再次执行”。

## Spring Boot 落地示例

先在数据库建立唯一键。唯一约束是最后一道并发防线，不能只依赖 Java 内存中的 `ConcurrentHashMap`。

```sql
CREATE TABLE agent_tool_idempotency (
    idempotency_key VARCHAR(128) NOT NULL,
    request_hash CHAR(64) NOT NULL,
    status VARCHAR(16) NOT NULL,
    result_ref VARCHAR(128),
    updated_at TIMESTAMP NOT NULL,
    PRIMARY KEY (idempotency_key)
);
```

工具入参携带幂等键，长度应按数据库字段约束；生产项目还应在 DTO 上使用 Bean Validation。

```java
public record CreateOrderCommand(
        @NotBlank @Size(max = 128) String idempotencyKey,
        @NotBlank @Size(max = 64) String userId,
        @NotBlank @Size(max = 64) String skuId,
        @Positive int quantity) {
}
```

核心流程应先锁定幂等记录，再决定执行分支。下面的伪代码省略 Repository 细节，但保留了必须明确的业务状态：

```java
/**
 * 执行创建订单工具，确保同一业务意图最多产生一个订单。
 * @param command 包含幂等键和订单参数的命令
 * @return 已创建或已存在的订单引用
 */
@Transactional
public OrderResult createOrder(CreateOrderCommand command) {
    String hash = requestHasher.sha256(command.userId(), command.skuId(), command.quantity());
    IdempotencyRecord record = idempotencyRepository.findForUpdate(command.idempotencyKey());

    if (record != null) {
        if (!record.requestHash().equals(hash)) {
            throw new BusinessException("幂等键已被不同请求占用");
        }
        if (record.status() == Status.SUCCEEDED) {
            return orderRepository.findResult(record.resultRef());
        }
        if (record.status() == Status.PROCESSING) {
            throw new RetryableBusinessException("请求仍在处理中，请稍后查询");
        }
        throw new BusinessException("该幂等请求已失败，需人工确认后再发起新请求");
    }

    idempotencyRepository.insertProcessing(command.idempotencyKey(), hash);
    Order order = orderRepository.insert(command.userId(), command.skuId(), command.quantity());
    idempotencyRepository.markSucceeded(command.idempotencyKey(), order.getId());
    return new OrderResult(order.getId());
}
```

### Agent 编排层如何重试

工具调用失败时，编排器应把“可重试”与“结果未知”分开：

1. 网络超时：使用原幂等键查询工具状态，查询不到再重试原请求。
2. `4xx` 业务校验失败：修正参数或结束任务，不自动重试。
3. `5xx` 且服务明确未处理：指数退避重试，但键不能变化。
4. 达到预算仍为 `PROCESSING`：转入人工队列，不生成新键碰运气。

## 常见坑

- **每次重试都生成 UUID**：唯一键失去意义，重试变成新订单。
- **只在 Agent 网关去重**：绕过网关的任务、消息重放仍会重复写入。
- **状态先写成功、业务后提交**：两者不在同一事务时，可能留下“成功但没有订单”的假记录。
- **忽略参数摘要**：同一键被篡改参数后，服务端可能错误复用旧结果。
- **无限保留幂等记录**：表会持续膨胀；过期策略必须长于客户端最大重试窗口，并保留审计所需信息。
- **把幂等当作锁**：锁释放后仍可能发生响应丢失重放，必须返回可查询的结果引用。

## 实践建议

先为一个有明确副作用的工具建立状态机和唯一约束，再接入 Agent。监控至少包含幂等命中率、`PROCESSING` 超时数、参数冲突数和未知结果转人工数。日志中记录 `agentRunId`、`toolCallId`、幂等键摘要和业务结果引用，避免记录完整隐私参数。

## 总结

Agent 的重试策略必须建立在业务幂等之上。稳定的幂等键、请求摘要、数据库唯一约束、可查询状态和明确的未知结果分支，才能把“超时后再试一次”变成可控的工程动作。它解决的是重复执行问题；跨系统部分成功仍要结合补偿事务和人工接管。

## 参考资料

- [Spring AI Tool Calling 官方文档](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring Framework 声明式事务](https://docs.spring.io/spring-framework/reference/data-access/transaction/declarative.html)
- [Stripe Idempotent requests](https://docs.stripe.com/api/idempotent_requests)
- [Microsoft Azure Idempotent message processing](https://learn.microsoft.com/en-us/azure/architecture/patterns/competing-consumers)
