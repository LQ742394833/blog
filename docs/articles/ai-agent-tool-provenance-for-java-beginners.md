---
title: AI Agent 工具结果溯源入门：别让一次查询变成未经验证的事实
description: 面向 Java 与 Spring Boot 初学者，讲清如何为 Agent 工具结果记录来源、时间、版本和校验状态，让后续推理与写操作有可复核依据。
date: 2026-08-12
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - 可观测性
category: 工具调用与执行边界
domain: tool-calling-execution
level: L2-实战
articleType: practice
---

# AI Agent 工具结果溯源入门：别让一次查询变成未经验证的事实

Agent 调用订单、库存或知识库工具后，模型会把返回值当作下一步推理的上下文。问题在于，`stock=3` 只是一个数，不代表它来自哪个仓库、何时读取、对应哪个数据版本，也不代表它仍然可以驱动写操作。缺少这些信息，Agent 很容易把过期观察当成事实。

本文用“查询库存并创建预留单”的 Java / Spring Boot 场景，介绍一套应用层的工具结果溯源协议：工具返回业务数据的同时返回来源、读取时间、版本和校验状态；执行器在进入高风险动作前重新验证。Spring AI 的工具调用负责连接模型和 Java 方法，溯源字段与校验规则仍应由业务代码掌握。

## 背景与问题

典型流程如下：

1. Agent 调用 `queryInventory`，得到可用库存。
2. 模型据此决定调用 `reserveInventory`。
3. 另一个请求在两步之间扣减库存。
4. 如果没有版本或时间信息，预留工具无法判断输入是否仍然可信。

日志可以告诉我们“调用发生过”，但不能自动证明“这份数据当时代表什么”。溯源记录要回答四个问题：谁产生了结果、从哪里产生、何时产生、结果经过了什么校验。

## 先理解：溯源不是复制整份响应

可以把工具结果看成两层：

| 层次 | 内容 | 作用 |
| --- | --- | --- |
| 业务载荷 | 库存数量、订单状态等 | 供模型和业务规则计算 |
| 溯源元数据 | `source`、`observedAt`、`version`、`validation` | 判断能否继续推理或写入 |

`source` 应使用稳定的数据源标识，而不是把数据库连接串塞给模型；`version` 可以是数据库行版本、ETag 或业务快照号；`validation` 表示后端是否完成格式、权限和业务校验。模型可以读取这些字段，但不能自行伪造它们。

## 适用与不适用场景

适合：

- 查询结果会驱动退款、下单、改库存等写操作；
- 数据来自多个系统，存在延迟或缓存；
- 需要向用户解释“依据来自哪里”，并支持事后复核。

不适合：

- 纯闲聊或一次性文本生成；
- 结果本身没有稳定来源、也不会影响业务决策的草稿任务。

溯源不能替代权限校验、事务或并发控制。它只提供“观察证据”，最终写入仍需在目标系统中重新检查。

## 工程落地：让工具返回可验证快照

下面的记录类是应用层协议，不是 Spring AI 内置类型。使用 `Instant` 和不可变字段，避免序列化后丢失时间含义。

```java
/**
 * Agent 工具观察结果，描述业务载荷及其可复核来源。
 * 该对象只由后端工具实现创建，模型不得自行填写溯源字段。
 */
public record ToolObservation<T>(
        T data,
        String source,
        Instant observedAt,
        String version,
        String validation
) {
}
```

工具方法在读取数据库时同时生成快照号：

```java
/**
 * 查询指定 SKU 的可用库存，并返回带版本的观察结果。
 * @param sku 商品编码
 * @param warehouseId 仓库标识
 * @return 库存数量及其来源、读取时间和行版本
 */
@Tool(description = "查询指定仓库的可用库存，只读操作")
public ToolObservation<Integer> queryInventory(String sku, Long warehouseId) {
    Inventory inventory = inventoryRepository.findSnapshot(sku, warehouseId);
    return new ToolObservation<>(
            inventory.availableQuantity(),
            "inventory-db:" + warehouseId,
            Instant.now(),
            String.valueOf(inventory.version()),
            "BACKEND_VALIDATED"
    );
}
```

预留工具不要信任模型转发的数量和版本，先按快照号做条件更新：

```java
/**
 * 依据最新快照创建库存预留。
 * @param request 预留请求，包含 SKU、数量和观察版本
 * @return 预留单号
 */
@Transactional
public String reserveInventory(ReserveRequest request) {
    int updated = inventoryRepository.reserveIfVersionMatches(
            request.sku(), request.warehouseId(), request.quantity(), request.version());
    if (updated != 1) {
        throw new StaleObservationException("库存观察已过期，请重新查询");
    }
    return reservationRepository.create(request);
}
```

在 Spring AI 中，工具注册和调用方式会随版本变化，应以当前项目依赖对应的官方文档为准。无论使用 `@Tool` 还是 `Function` 注册，关键边界都一样：模型只提出调用，后端负责生成溯源并在写入前复核。

## 常见坑

### 把时间戳当成并发锁

`observedAt` 只能提示新鲜度，不能阻止并发修改。真正的并发保护应使用数据库版本号、ETag 或条件更新。

### 只记录链路 ID，不记录业务来源

Trace ID 便于定位请求，却不能说明数据来自哪个仓库快照。两者应同时记录，并避免把完整敏感响应写入日志。

### 让模型生成 version 或 validation

这些字段属于可信边界。模型输出的“已验证”只是文本，必须由工具执行器或业务服务重新计算。

### 用一套 TTL 覆盖所有工具

库存、汇率、配置和天气的可接受延迟不同。TTL 应按业务风险配置；高风险写操作还应强制重新读取。

## 实践建议

1. 先为高风险工具定义最小溯源字段：来源、读取时间、版本、校验状态。
2. 在工具结果中保留稳定的 `observationId`，日志只关联 ID 和摘要，原始敏感数据放受控存储。
3. 将“过期观察”作为确定性业务错误返回，交给编排器决定重新查询或请求人工确认。
4. 在评估集里加入并发修改、跨租户来源错误和旧版本写入案例，检查 Agent 是否会拒绝继续。

## 小结

工具调用解决“Agent 能不能执行动作”，工具结果溯源解决“Agent 凭什么相信观察”。把业务载荷和可信元数据一起返回，并在写操作前用版本条件重新验证，才能把一次模型推理变成可审计、可复核的工程流程。

## 参考资料

- [Spring AI Tool Calling 官方文档](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [W3C PROV 溯源模型概览](https://www.w3.org/TR/prov-overview/)
- [OpenTelemetry GenAI Agent 语义约定](https://opentelemetry.io/docs/specs/semconv/gen-ai/gen-ai-agent-spans/)
