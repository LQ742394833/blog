---
title: AI Agent 工具执行账本入门：把模型“想执行”变成可审计、可重放的业务命令
description: 面向 Java 与 Spring Boot 初学者，讲清如何用命令账本、Transactional Outbox 与消费者幂等性，将 Agent 工具调用安全地接入跨服务写操作。
date: 2026-11-14
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - Transactional Outbox
  - Kafka
category: Agent 架构与编排
domain: agent-architecture
level: L3-进阶
articleType: deep-dive
---

# AI Agent 工具执行账本入门：把模型“想执行”变成可审计、可重放的业务命令

客服 Agent 判断“应给客户补发一张优惠券”，随后调用 `grantCoupon` 工具。若应用直接把这次 Tool Calling 转成一次 HTTP 请求，数据库提交、消息发送、进程重启和下游重试之间就会出现许多无法解释的空窗。

更可靠的思路是：**模型提出的是候选意图；应用完成授权和业务校验后，把它原子地登记为命令账本与待投递事件；独立执行器再投递，消费者用稳定命令号幂等地落地。**

本文面向有 Java / Spring Boot 基础、刚开始做 Agent 工程的读者，聚焦“有副作用工具怎样可靠进入跨服务业务链路”。它不承诺网络世界的“绝对只执行一次”，而是建立一条能审计、能重放、能对账的路径。

## 一、背景：Tool Calling 成功，不等于业务已经完成

Spring AI 的工具调用流程中，模型先输出工具调用请求，框架再把请求分派给匹配的工具执行逻辑。也就是说，模型决定的是“希望调用什么”，并不能替代业务系统的授权、库存校验、审批或事务提交。

如果把模型请求直接变成远程写操作，常见故障窗口包括：

```text
模型决定发券
  -> 本地更新订单
  -> 向消息系统发送命令
  -> 应用进程在数据库提交前或提交后崩溃
  -> 消息漏发、重复发，或无法说明业务到底走到哪一步
```

仅用一个 `@Transactional` 包住数据库更新和 HTTP / Kafka 发送也不能解决问题：远程系统不参与本地数据库事务；提交顺序不同，都会留下不一致窗口。

因此，先把两个事实分开：

| 事实 | 应由谁确认 |
| --- | --- |
| 模型提出了一次工具意图 | Agent 编排层 |
| 该意图是否被允许转换为业务命令 | 应用策略、权限与业务规则 |
| 命令是否已可靠进入待投递队列 | 本地数据库事务 |
| 命令是否被下游真正生效 | 消费者 / 下游业务系统 |

## 二、小白先理解三个关键概念

### 1. 命令账本不是普通日志

命令账本（Command Ledger）记录一次 Agent 工具意图怎样变成受控业务命令。它至少应能追溯：哪次运行、哪个工具调用、由哪条策略批准、生成了什么 `commandId`、目前处于什么状态。

它的作用是回答“这件事为什么能执行、执行到哪里了”，而不是把完整 Prompt、鉴权头或原始工具结果全部存下来。

### 2. Outbox 不是消息队列

Transactional Outbox 是数据库中的“待投递记录”。关键规则是：**业务状态、命令账本和 Outbox 必须在同一个本地事务中写入。**

事务提交后，即使进程立刻崩溃，待投递记录仍在数据库中；轮询投递器或 CDC 组件可以稍后继续发布。Outbox 解决的是“本地提交成功但消息忘了发”的问题，并不自动保证消息只会发一次。

### 3. 消费者幂等才是最后一道门

投递器可能在“消息已发出”与“标记已发布”之间崩溃，恢复后会再发一次。因此消费者必须把 `commandId` 当成稳定去重依据，在自己的业务事务内记录已处理命令或依靠业务唯一约束。

这也是为什么不能把 Kafka 在特定读写链路中的事务语义，外推为“付款、邮件、第三方 HTTP 接口也天然恰好执行一次”。跨出 Kafka 或数据库后，仍需下游的幂等契约、查询能力或对账流程。

## 三、适用场景与不适用场景

### 适用场景

- Agent 创建订单、冻结库存、发券、发消息、创建工单等跨服务写操作；
- 工具执行可异步完成，需要展示“已受理”与“已完成”的区别；
- 需要保留审批、策略版本、操作人和最终结果的审计证据；
- 应用可能重启、消息会重放，或需要人工对账；
- 同一 Agent 运行可能因恢复或并发而再次处理同一工具调用。

### 不适用或不应强行套用的场景

- 纯查询工具；重复查询最多带来成本，不会改变业务状态；
- 一个本地事务即可完整完成且无需跨服务传播的小操作；
- 必须在当前 HTTP 响应中拿到第三方不可撤销结果、且第三方不支持幂等或查询的场景。此时 Outbox 不能凭空补出结果确认能力，应先与供应方约定幂等、查询、补偿或人工对账；
- 一次性 Demo。先把工具的权限和参数边界做对，别为了展示架构引入整套消息基础设施。

## 四、推荐状态：把“已受理”和“已完成”分开

对于异步命令，工具返回 `ACCEPTED` 表示命令已安全写入本地账本与 Outbox，**不表示下游已经完成**。

```text
CANDIDATE
  -> ACCEPTED
  -> DISPATCHING
  -> COMPLETED
  -> REJECTED
  -> OUTCOME_UNKNOWN
```

`OUTCOME_UNKNOWN` 适用于下游执行结果无法确认的情况。不要把它悄悄改写成“失败，可以重试”；应以原 `commandId` 查询或对账，必要时进入人工处理。

| 状态 | 可对用户或模型说的事实 |
| --- | --- |
| `CANDIDATE` | 模型提出意图，尚未通过业务门禁 |
| `ACCEPTED` | 命令已受理，等待异步执行 |
| `DISPATCHING` | 正在投递或下游处理，结果未定 |
| `COMPLETED` | 已取得明确业务结果引用 |
| `REJECTED` | 被权限、审批或业务规则明确拒绝 |
| `OUTCOME_UNKNOWN` | 不能确认结果，正在或等待对账 |

## 五、数据模型：账本、Outbox、消费者去重各司其职

下表是概念模型，不是可以直接执行的建表脚本；字段长度必须按你的数据库表结构和业务标识上限确定。

| 数据 | 关键字段 | 职责 |
| --- | --- | --- |
| `agent_command_ledger` | `command_id`、`agent_run_id`、`tool_call_id`、`policy_version`、`request_hash`、`status` | 证明模型意图如何被批准为业务命令 |
| `agent_command_outbox` | `event_id`、`command_id`、`aggregate_id`、`event_type`、`payload`、`published_at` | 保存已提交、尚待投递的事件 |
| `processed_command` | `consumer_name`、`command_id`、`result_ref` | 证明特定消费者已经对该命令生效 |

建议至少建立以下约束：

- `agent_run_id + tool_call_id` 唯一，避免同一个模型工具调用反复转换为不同命令；
- `command_id` 在账本、Outbox、消息键与消费者去重记录中保持不变；
- 同一 `commandId` 携带的规范化请求摘要必须一致；若内容不同，应尽早拒绝，不能静默复用旧结果；
- `payload` 不保存 API Key、Cookie、完整身份证号等敏感信息；能传业务引用就不传完整原文。

## 六、Spring Boot 落地：事务内只写本地确定性事实

下面以“已审批的补偿发券”举例。模型生成的客户号和券类型仍然必须通过业务校验；`commandId`、当前租户和策略版本则由可信服务端构造，而不是让模型填写。

```java
package com.llcoding.blog.ai.command;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Agent 业务命令登记服务。
 *
 * <p>负责把已经通过权限、审批和业务校验的工具意图，原子地登记为命令账本、
 * 本地业务状态和待投递事件；核心协作对象是账本仓储、业务仓储与 Outbox 仓储。</p>
 */
@Service
public class AgentCommandSubmissionService {

    private final CommandLedgerRepository commandLedgerRepository;
    private final CouponReservationRepository couponReservationRepository;
    private final CommandOutboxRepository commandOutboxRepository;

    /**
     * 创建命令登记服务。
     *
     * @param commandLedgerRepository 命令账本仓储
     * @param couponReservationRepository 优惠券预留业务仓储
     * @param commandOutboxRepository 待投递事件仓储
     */
    public AgentCommandSubmissionService(
        CommandLedgerRepository commandLedgerRepository,
        CouponReservationRepository couponReservationRepository,
        CommandOutboxRepository commandOutboxRepository
    ) {
        this.commandLedgerRepository = commandLedgerRepository;
        this.couponReservationRepository = couponReservationRepository;
        this.commandOutboxRepository = commandOutboxRepository;
    }

    /**
     * 将已批准的 Agent 工具意图登记为可异步执行的业务命令。
     *
     * @param request 可信应用层构造的命令提交请求，包含稳定命令号与已校验业务参数
     * @return 已受理命令的稳定标识，调用方可据此查询最终处理结果
     * @throws IllegalStateException 同一命令号对应不同业务意图时抛出
     */
    @Transactional
    public AcceptedCommand submitApprovedCommand(ApprovedCommandRequest request) {
        CommandLedger existingCommand = commandLedgerRepository.findByCommandId(request.commandId());
        if (existingCommand != null) {
            // MAIN: 重复提交只能返回同一业务命令，参数变化必须显式失败，不能折叠为一次操作。
            if (!existingCommand.requestHash().equals(request.requestHash())) {
                throw new IllegalStateException("命令号对应的业务意图不一致：" + request.commandId());
            }
            return new AcceptedCommand(existingCommand.commandId(), existingCommand.status());
        }

        commandLedgerRepository.insert(
            request.commandId(),
            request.agentRunId(),
            request.toolCallId(),
            request.policyVersion(),
            request.requestHash(),
            CommandStatus.ACCEPTED
        );

        // MAIN: 本地业务预留、命令账本和 Outbox 同事务提交，远程调用不进入此事务。
        couponReservationRepository.reserve(
            request.tenantId(),
            request.customerId(),
            request.couponCode(),
            request.commandId()
        );

        commandOutboxRepository.insert(
            request.commandId(),
            "coupon.grant.requested",
            request.customerId(),
            request.eventPayload()
        );

        return new AcceptedCommand(request.commandId(), CommandStatus.ACCEPTED);
    }
}
```

这段代码刻意不在事务中调用 HTTP、发 Kafka 消息或发送邮件。那些操作可能阻塞、超时或已经产生外部副作用；把它们放在数据库事务中，只会放大锁持有时间与不确定性。

`requestHash` 应对规范化后的、非敏感业务参数计算。示例的仓储接口与实体都是项目侧设计，不是 Spring AI 自动提供的表或 API。

## 七、投递器与消费者：允许重试，但不允许重复生效

投递器可以通过轮询 Outbox，也可以使用数据库 CDC。两者是不同实现路线：前者部署简单，后者需要相应的数据库日志与运维能力；应依据现有数据库、延迟目标和故障演练选择，不能在没有验证时断言某种方案必然更可靠。

无论如何，投递器都应将 `commandId` 带入消息键和载荷：

```java
/**
 * 补偿命令消费者。
 *
 * <p>负责在本地事务内登记已处理命令并落地业务效果；核心协作对象是消费者去重仓储
 * 与优惠券发放服务。</p>
 */
@Service
public class CouponCommandConsumer {

    private final ProcessedCommandRepository processedCommandRepository;
    private final CouponGrantService couponGrantService;

    /**
     * 处理一次补偿发券命令。
     *
     * @param command 待执行的补偿命令，其中 commandId 是全链路稳定标识
     * @return 当前命令对应的业务结果引用
     */
    @Transactional
    public String consume(CouponGrantCommand command) {
        ProcessedCommand processedCommand = processedCommandRepository.findByCommandId(
            "coupon-grant",
            command.commandId()
        );
        if (processedCommand != null) {
            // MAIN: 消息重复到达时返回既有结果，禁止再次发券。
            return processedCommand.resultReference();
        }

        String couponId = couponGrantService.grant(
            command.customerId(),
            command.couponCode(),
            command.commandId()
        );
        processedCommandRepository.insert("coupon-grant", command.commandId(), couponId);
        return couponId;
    }
}
```

生产系统中，`find` 后 `insert` 仍需配合数据库唯一约束处理竞争；不能只依赖内存判断。若优惠券服务本身又是远程系统，也应把相同 `commandId` 作为它的幂等键，并保留按该标识查询结果的能力。

## 八、Spring AI 工具层应返回什么

Spring AI 支持由应用控制工具调用执行；对于高风险工具，建议先执行权限、审批和参数校验，再调用上述命令登记服务。模型看到的结果应是受控状态，而不是虚假的“已完成”。

```java
/**
 * 面向 Agent 的补偿发券工具。
 *
 * <p>负责将模型提出的业务参数交给可信应用层校验和登记，工具返回“已受理”状态，
 * 不把异步下游完成误报为即时成功。</p>
 */
@Component
public class CouponAgentTools {

    private final AgentCommandFacade agentCommandFacade;

    /**
     * 创建补偿发券工具。
     *
     * @param agentCommandFacade 命令校验与登记门面
     */
    public CouponAgentTools(AgentCommandFacade agentCommandFacade) {
        this.agentCommandFacade = agentCommandFacade;
    }

    /**
     * 提交补偿发券申请。
     *
     * @param request 模型生成的客户与券类型参数
     * @param toolContext 服务端注入的租户、用户和运行上下文
     * @return 已受理命令号与当前受理状态
     */
    @Tool(description = "提交补偿发券申请；返回已受理状态不代表优惠券已经到账")
    public AcceptedCommand submitCouponGrant(CouponGrantRequest request, ToolContext toolContext) {
        // MAIN: 可信上下文、审批和策略校验由应用层负责，模型不能自行指定 commandId。
        return agentCommandFacade.submit(request, toolContext);
    }
}
```

`ACCEPTED(commandId)` 让模型可以告知用户“申请已受理，可稍后查询”；只有消费者拿到明确结果并更新账本后，才能返回 `COMPLETED(resultRef)`。如果下游状态尚不明确，就返回 `OUTCOME_UNKNOWN(commandId)` 并启动查询或对账，而不是诱导模型重复提交。

## 九、常见坑

### 1. 用 `@TransactionalEventListener(AFTER_COMMIT)` 直接发消息

它能把本地监听器绑定到提交后阶段，但数据库提交与真正发送之间仍可能发生进程崩溃，导致漏发。它不能替代持久化 Outbox。

### 2. 看到 `publishedAt` 就认定不会重复

发布消息与更新 `publishedAt` 并非一个原子动作。投递器可能已经成功发布却未来得及标记，重启后重复发布是正常的故障恢复路径；消费者必须承受它。

### 3. 把 `ACCEPTED` 文案写成“发券成功”

受理只证明本地命令已提交，不证明消息已送达、下游已执行或用户已经收到结果。状态文案和前端展示必须与真实阶段一致。

### 4. 把完整 Prompt 和隐私原文放进账本

账本需要审计，但不是数据倾倒处。保存工具名、策略版本、参数摘要、命令 ID 和结果引用通常更安全；敏感原文应按数据分级另行治理。

### 5. 以为 Kafka 恰好一次能覆盖第三方 HTTP

Kafka 的事务能力有明确边界。付款、邮件、SaaS API 等外部副作用仍需要供应方幂等键、状态查询、补偿与人工对账设计。

## 十、实践建议

1. 先为所有有副作用的 Agent 工具定义稳定 `commandId`，并让它跨重试、投递和对账保持不变；
2. 以一次本地事务写入业务状态、命令账本和 Outbox，事务内不做远程调用；
3. 为 `agentRunId + toolCallId`、`commandId` 和消费者处理记录建立数据库唯一约束；
4. 明确区分 `ACCEPTED`、`COMPLETED` 与 `OUTCOME_UNKNOWN`，不要把排队受理伪装成执行成功；
5. 演练四类故障：提交前宕机、提交后未投递、投递后未标记、消费者业务提交后未确认；
6. 对高风险命令同时记录审批标识、策略版本和操作人上下文，但不要把模型可控字段当作授权凭据；
7. 接入第三方之前，先核实对方当前文档中的幂等键格式、保留期和结果查询语义。

## 十一、总结

把 Agent Tool Calling 直接等同于业务执行，会把模型的不确定性、网络的不可靠性和分布式重试一起交给业务系统承担。

更可控的边界是：

- 模型提出候选意图，应用负责授权、校验与命令生成；
- 账本说明命令从何而来、由谁批准、当前到哪一步；
- Outbox 保障本地业务提交后仍有可恢复的投递待办；
- 投递可以至少一次，但消费者必须让同一 `commandId` 最多产生一次有效业务效果；
- 对外只报告已经确认的事实，结果未知就查询、对账或人工接管。

先把“模型想做什么”转换为可验证的业务命令，再把命令交给可靠投递链路，Agent 才能真正进入企业写操作场景。

## 参考资料

- [Spring AI：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI：ChatModel Tool Calling](https://docs.spring.io/spring-ai/reference/2.1/api/tools/chatmodel-tool-calling.html)
- [Spring Framework：Transaction-bound Events](https://docs.spring.io/spring-framework/reference/data-access/transaction/event.html)
- [Spring Framework：TransactionalEventListener Javadoc](https://docs.spring.io/spring-framework/docs/current/javadoc-api/org/springframework/transaction/event/TransactionalEventListener.html)
- [Transactional Outbox Pattern](https://microservices.io/patterns/data/transactional-outbox)
- [Debezium：Outbox Event Router](https://debezium.io/documentation/reference/transformations/outbox-event-router.html)
- [Apache Kafka：Message Delivery Semantics](https://kafka.apache.org/documentation/#semantics)
