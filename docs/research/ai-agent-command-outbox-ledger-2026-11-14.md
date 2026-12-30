# AI Agent 工具命令执行账本与 Outbox 调研

调研日期：2026-11-14

候选文章主题：**AI Agent 工具执行账本入门：把模型“想执行”变成可审计、可重放的业务命令**。

## 结论摘要

对会创建订单、发券、发消息或触发审批的 Agent 工具，不能把模型返回的 tool call 直接等同于已经完成的业务动作。模型给出的只是一次候选命令；应用应在可信边界完成授权、参数校验、版本校验和业务决策，并在**同一数据库事务**内写入业务状态与一条不可变的命令账本（outbox）。独立投递器再把已提交的账本记录发布给消息系统或下游执行器。

这套设计解决的重点不是“请求重试时复用同一个幂等键”本身，而是把“模型决策”“本地业务提交”“异步投递”“下游生效”分成能审计、能观测、能对账的阶段。它仍不能魔法般保证外部世界只发生一次：消息中继可能重复发布，消费者必须以命令 ID 做幂等落地。

## 1. 一手资料中的可确认事实

### 1.1 模型工具调用与真实执行是两个阶段

Spring AI 当前文档把 `ToolCallback` 定义为同时携带工具定义与执行逻辑的接口；模型先返回工具调用请求，框架再分派到匹配工具。官方也提供关闭自动工具循环的方式：关闭后，应用自行识别 `ChatResponse` 中的工具调用并通过 `ToolCallingManager` 执行。这说明业务系统可以、也应当在实际执行前插入审批、策略和持久化边界，而不是让模型输出越过业务控制面。

来源：[Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)，[Spring AI ChatModel Tool Calling](https://docs.spring.io/spring-ai/reference/2.1/api/tools/chatmodel-tool-calling.html)。

### 1.2 Spring 事务事件不等于可靠跨进程投递

Spring 的 `@TransactionalEventListener` 默认绑定在 `AFTER_COMMIT` 阶段；没有活动事务时默认不执行。当前 Javadoc 同时警告：在 `AFTER_COMMIT` 等完成阶段，事务资源可能仍可访问，但对该资源的后续改动不会被提交。因此它适合把本地监听器绑定到提交结果，却不能单独消除“数据库已提交、进程在发送消息前崩溃”的空窗。

来源：[Spring 事务绑定事件参考](https://docs.spring.io/spring-framework/reference/data-access/transaction/event.html)，[`TransactionalEventListener` Javadoc](https://docs.spring.io/spring-framework/docs/current/javadoc-api/org/springframework/transaction/event/TransactionalEventListener.html)。

### 1.3 Transactional Outbox 的事实边界

Transactional Outbox 模式要求服务在更新业务实体的同一数据库事务中保存待发送消息，再由独立进程投递。模式资料明确指出：中继可能在发布后、记录发布状态前崩溃，从而重复发布；消费者要通过已处理消息 ID 等方式保持幂等。Debezium 的 Outbox Event Router 可捕获 outbox 表变化并转换路由事件，它建议连接器只捕获 outbox 表，并指出多表场景需要相同结构。

来源：[Transactional Outbox](https://microservices.io/patterns/data/transactional-outbox)，[Debezium Outbox Event Router](https://debezium.io/documentation/reference/transformations/outbox-event-router.html)。

### 1.4 Kafka 的“恰好一次”不能外推到任意外部副作用

Kafka 设计文档指出，消费者在处理完成、保存消费位置前崩溃时，恢复后会再次收到已处理的消息，这是至少一次语义；常见做法是以主键使更新幂等。Kafka 的事务生产者和 `read_committed` 消费者可以对“读取、处理、写回 Kafka topic”的链路提供恰好一次语义。该限定不能自动覆盖数据库、HTTP 付款或发邮件等 Kafka 之外的副作用。

来源：[Apache Kafka Design — Message Delivery Semantics](https://kafka.apache.org/documentation/#semantics)。

## 2. 面向 Agent 的工程推导

以下是基于上述资料的工程推导，不是某个框架自动提供的能力。

1. **模型调用记录与业务命令分离。** 保存 `agentRunId`、模型工具调用 ID、受控工具名、规范化参数摘要、策略版本和操作者上下文；应用根据它们生成 `commandId`。`commandId` 是业务投递和消费者去重的主键，不能直接信任模型任意生成的 ID。
2. **事务内只做本地确定性写入。** 在一个 `@Transactional` 服务方法中完成业务前置校验、业务状态变更、`agent_command_ledger` 插入和 `agent_command_outbox` 插入；远程 HTTP、Kafka 发送、邮件发送必须位于事务外，由投递器或消费者执行。
3. **账本与 outbox 角色不同。** 账本回答“这个 Agent 意图被谁批准、何时转换为哪个业务命令、现在处于什么阶段”；outbox 回答“哪一条已提交的命令尚待投递”。小系统可同表保存，但语义字段不能混淆。
4. **至少一次投递配合消费者幂等。** 投递器以 `commandId` 作为消息键；消费者用唯一约束或已处理命令表声明“已生效”。若消费者已完成业务事务但在确认消息前崩溃，重复消息应查询并返回既有结果，而不是再写一次。
5. **向模型返回的是受控状态。** 工具结果可返回 `ACCEPTED(commandId)`、`COMPLETED(resultRef)`、`REJECTED(reasonCode)` 或 `OUTCOME_UNKNOWN(commandId)`；不要在消息刚入队时伪称外部动作已经完成。

## 3. 建议的最小数据契约

| 数据 | 关键字段 | 目的 |
| --- | --- | --- |
| `agent_command_ledger` | `command_id`、`agent_run_id`、`tool_call_id`、`policy_version`、`request_hash`、`status`、`result_ref` | 审计模型意图如何成为受控命令，以及最终结果 |
| `agent_command_outbox` | `event_id`、`command_id`、`aggregate_id`、`event_type`、`payload`、`created_at`、`published_at` | 在本地提交与异步投递之间保存可靠待办 |
| `processed_command` | `consumer_name`、`command_id`、`processed_at`、`result_ref` | 消费者在自身业务事务中的去重证据 |

约束建议：`agent_run_id + tool_call_id` 唯一，阻止同一模型调用被重复转换；`command_id` 全链路稳定；`request_hash` 只记录规范化后的非敏感摘要；`payload` 不放凭据或原始隐私数据。

## 4. 文章可采用的 Spring Boot 示例边界

建议正文使用一个 `submitApprovedCommand` 服务方法演示：

```java
/**
 * 将已通过策略与业务校验的 Agent 工具意图原子地登记为业务命令和待投递事件。
 * 远程执行不在本事务中进行，避免“业务已提交但网络调用结果未知”。
 *
 * @param request 由可信应用层构造的命令提交请求
 * @return 已接受命令的稳定标识，供后续查询与对账
 */
@Transactional
public AcceptedCommand submitApprovedCommand(ApprovedCommandRequest request) {
    commandLedgerRepository.insert(request.commandId(), request.agentRunId(),
            request.toolCallId(), request.requestHash(), CommandStatus.ACCEPTED);
    businessRepository.reserveInventory(request.skuId(), request.quantity());
    outboxRepository.insert(request.commandId(), "inventory.reserve",
            request.aggregateId(), request.payload());
    return new AcceptedCommand(request.commandId());
}
```

示例应明确这是结构示意：真实字段长度要先以项目数据库表结构为准；`payload` 需要版本字段；投递器的“已发布”更新不应成为消费者幂等性的唯一依据。

## 5. 适用、不适用与常见误区

适用：跨服务写操作、可异步完成的高风险命令、需要审计/人工接管的 Agent 工具、可能因进程重启或消息重放而重复投递的链路。

不适用：必须在用户 HTTP 响应内得到第三方不可撤销结果且没有可查询状态的接口；这类场景仍需供应方幂等 API、同步确认、补偿或人工对账。纯查询工具通常无需 outbox。

常见误区：

- 在 `@Transactional` 内直接发 HTTP 或 Kafka 后再提交数据库；回滚和宕机窗口仍会造成不一致。
- 只用 `@TransactionalEventListener(AFTER_COMMIT)` 发消息；提交后进程崩溃仍可能漏发。
- 给 outbox 加了 `published_at` 就认为不会重复；发布成功与标记成功不是原子动作。
- 把 Kafka topic 内的恰好一次承诺写成“支付系统也恰好扣一次”；外部副作用必须单独实现业务幂等或对账。
- 将原始模型参数、认证头或完整工具结果写入账本和 trace；账本应可审计但也必须最小化敏感数据。

## 6. 正文中必须标注的不确定性

- Debezium、数据库 CDC、Kafka 事务和 Spring AI 的具体版本、部署拓扑与许可证会变化；文章引用其能力边界，不承诺某个版本可直接套用。
- Polling publisher 与 CDC 是不同投递实现，选择取决于数据库、运维能力、延迟目标和故障演练结果；不能依据本文直接认定某一种“必然更可靠”。
- 外部供应商是否接受 `commandId` 作为幂等键、其保留时间及查询语义，必须以该供应商当前官方文档和实际演练为准。

## 参考资料

1. [Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
2. [Spring AI ChatModel Tool Calling](https://docs.spring.io/spring-ai/reference/2.1/api/tools/chatmodel-tool-calling.html)
3. [Spring Framework Transaction-bound Events](https://docs.spring.io/spring-framework/reference/data-access/transaction/event.html)
4. [`TransactionalEventListener` Javadoc](https://docs.spring.io/spring-framework/docs/current/javadoc-api/org/springframework/transaction/event/TransactionalEventListener.html)
5. [Transactional Outbox Pattern](https://microservices.io/patterns/data/transactional-outbox)
6. [Debezium Outbox Event Router](https://debezium.io/documentation/reference/transformations/outbox-event-router.html)
7. [Apache Kafka Message Delivery Semantics](https://kafka.apache.org/documentation/#semantics)
