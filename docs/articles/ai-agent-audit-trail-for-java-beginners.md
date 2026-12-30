---
title: AI Agent 审计日志入门：别把链路追踪当成业务证据
description: 面向 Java 与 Spring Boot 初学者，讲清 Agent 审计日志与普通日志、指标、链路追踪的区别，并用结构化事件记录模型决策、工具调用、审批和业务结果。
date: 2026-08-05
tags:
  - AI Agent
  - Spring AI
  - Spring Boot
  - 审计日志
  - 可观测性
  - AI 治理
category: 安全、权限与合规治理
domain: security-governance
level: L3-进阶
articleType: deep-dive
---

# AI Agent 审计日志入门：别把链路追踪当成业务证据

当 Agent 只负责回答问题时，一条错误答案通常还能由用户判断；当它开始查询订单、生成退款提案、等待审批并调用写工具时，团队迟早会面对更严格的问题：**谁让 Agent 做了什么，它依据了哪些事实，哪个确定性规则允许了动作，最终业务系统是否真的生效？**

普通应用日志和链路追踪能帮助开发者排查故障，却不天然等于业务审计记录。更可靠的做法是：把一次 Agent 运行拆成结构化审计事件，用稳定标识关联用户请求、模型回合、工具调用、审批决定和业务结果；只保存复核所需的最小信息，并由后端可信代码生成关键字段。

本文不会介绍某个名为“AgentAudit”的 Spring AI API，因为目前这不是 Spring AI 的内置抽象。本文给出的是可以放在 Spring AI 工具调用边界之外的应用层设计。

## 背景与问题：一次回答背后可能有多次动作

一个售后 Agent 的执行链可能是：

```text
用户申请退款
  -> 模型判断需要查询订单
  -> queryOrder(orderId)
  -> 模型生成退款提案
  -> 规则引擎核对额度
  -> 人工审批
  -> refundOrder(orderId, amount)
  -> 返回处理结果
```

如果系统只保留最终回答“退款已处理”，事后很难确认：

- 模型查询的是哪一笔订单、哪个数据版本；
- 退款金额来自工具结果、用户输入还是模型自行生成；
- 权限与额度规则是否真正执行；
- 审批人批准的是否就是最终提交的提案；
- 工具超时后，业务系统究竟失败了还是已经成功；
- 同一次重试是否重复产生了副作用。

把完整 Prompt、模型输出和工具 JSON 全部打印到日志也不是答案。它会扩大个人信息、密钥和业务数据的暴露面，而且自由文本难以稳定检索、统计和长期解释。

## 核心概念：四类记录各自解决什么问题

| 能力 | 主要问题 | 常见保存周期 | 能否直接充当业务审计证据 |
| --- | --- | --- | --- |
| 应用日志 | 程序发生了什么异常 | 较短 | 通常不能 |
| 指标 | 延迟、错误率、调用量是否异常 | 聚合保存 | 不能 |
| 链路追踪 | 一次请求经过哪些组件、耗时多久 | 较短或采样 | 通常不能 |
| 审计事件 | 谁基于什么依据批准并执行了什么动作 | 按业务与合规要求 | 设计正确时可以支持复核 |

OpenTelemetry 的生成式 AI 语义约定为模型调用和 Agent 操作提供了统一的 span、event 与属性命名方向，但官方仍将部分 GenAI 约定标为 Development 状态。它适合提升可观测数据的一致性，不应被误解为已经替你定义了业务审计制度。

审计记录至少应满足以下要求：

1. **可关联**：能够从一次业务请求追到相关模型回合、工具调用和审批记录。
2. **可解释**：记录确定性规则的结果、输入事实引用和最终动作，不只保存自然语言结论。
3. **可验证**：工具执行结果应包含业务系统返回的稳定标识，而不是只记“调用成功”。
4. **最小化**：只保存复核需要的字段，避免默认保存完整 Prompt、个人信息和工具响应。
5. **不可由模型伪造**：操作者身份、租户、权限结果、审批结果和业务回执必须来自可信后端。

## 适用场景与不适用场景

### 适合建设结构化审计轨迹

- Agent 会执行退款、改价、发消息、创建工单等有副作用的动作；
- 流程包含权限判断、确定性规则或人工审批；
- 多个 Agent 或工具共同完成一次业务任务；
- 需要处理用户申诉、安全事件或内部合规复核；
- 工具可能超时、重试或异步完成，需要确认最终业务结果。

### 不需要把所有内容都升级为长期审计

- 无账号、无业务写入的公开问答；
- 临时开发调试且不处理真实业务数据；
- 已有业务系统完整记录动作，AI 层只做不影响结果的文案润色；
- 指标统计、性能剖析等纯可观测性数据。

即使场景需要审计，也不代表所有模型输入输出都要长期保存。审计范围应由动作风险、数据分类、保存期限和访问职责共同决定。

## 先定义事件，而不是先决定打印什么日志

一次 Agent 运行可以使用以下事件类型：

| 事件类型 | 记录重点 |
| --- | --- |
| `RUN_STARTED` | 运行标识、请求主体、目标、策略版本 |
| `MODEL_DECISION_RECORDED` | 模型与提示模板版本、结构化决策摘要 |
| `TOOL_CALL_REQUESTED` | 工具名、参数摘要、依据引用、幂等键 |
| `POLICY_EVALUATED` | 规则版本、允许或拒绝、原因码 |
| `APPROVAL_DECIDED` | 提案版本、审批主体、决定和时间 |
| `TOOL_CALL_COMPLETED` | 业务回执、结果状态、错误码 |
| `RUN_COMPLETED` | 最终状态、停止原因、关联业务对象 |

事件应是追加式事实。工具先记为成功、后来发现实际结果未知时，不要覆盖旧事件，应追加 `TOOL_RESULT_RECONCILED` 说明对账后的结果。这样才能保留“系统当时知道什么”和“后来确认了什么”的差异。

## Java 落地：建立最小可用审计事件

下面使用 Java 8 兼容写法。为突出业务边界，示例省略 ORM 映射细节；生产环境应使用独立审计表或审计存储，并建立严格的写入与查询权限。

```java
import java.time.Instant;
import java.util.Collections;
import java.util.Map;

/**
 * Agent 审计事件。
 *
 * <p>用于记录一次 Agent 运行中的稳定业务事实，适用于工具调用、
 * 规则校验、人工审批和最终结果复核。关键身份字段必须由服务端生成，
 * 不允许直接采用模型输出或前端提交值。</p>
 */
public class AgentAuditEvent {

    /** 审计事件唯一标识。 */
    private final String eventId;

    /** 一次 Agent 运行的稳定标识。 */
    private final String runId;

    /** 关联链路追踪的标识，仅用于跨系统排查。 */
    private final String traceId;

    /** 事件类型，例如 TOOL_CALL_COMPLETED。 */
    private final String eventType;

    /** 服务端认证上下文中的操作者标识。 */
    private final String actorId;

    /** 当前租户标识，用于数据隔离。 */
    private final String tenantId;

    /** 事件发生时间，由服务端时钟写入。 */
    private final Instant occurredAt;

    /** 经过字段白名单和脱敏处理后的业务载荷。 */
    private final Map<String, String> attributes;

    /**
     * 创建不可变审计事件。
     *
     * @param eventId 事件唯一标识
     * @param runId Agent 运行标识
     * @param traceId 链路追踪标识
     * @param eventType 事件类型
     * @param actorId 服务端认证主体
     * @param tenantId 租户标识
     * @param occurredAt 服务端事件时间
     * @param attributes 已完成白名单过滤的业务属性
     */
    public AgentAuditEvent(String eventId,
                           String runId,
                           String traceId,
                           String eventType,
                           String actorId,
                           String tenantId,
                           Instant occurredAt,
                           Map<String, String> attributes) {
        this.eventId = eventId;
        this.runId = runId;
        this.traceId = traceId;
        this.eventType = eventType;
        this.actorId = actorId;
        this.tenantId = tenantId;
        this.occurredAt = occurredAt;
        this.attributes = Collections.unmodifiableMap(attributes);
    }

    /**
     * 获取事件唯一标识。
     *
     * @return 事件唯一标识
     */
    public String getEventId() {
        return eventId;
    }

    /**
     * 获取 Agent 运行标识。
     *
     * @return Agent 运行标识
     */
    public String getRunId() {
        return runId;
    }

    /**
     * 获取链路追踪标识。
     *
     * @return 链路追踪标识
     */
    public String getTraceId() {
        return traceId;
    }

    /**
     * 获取事件类型。
     *
     * @return 事件类型
     */
    public String getEventType() {
        return eventType;
    }

    /**
     * 获取服务端认证主体。
     *
     * @return 操作者标识
     */
    public String getActorId() {
        return actorId;
    }

    /**
     * 获取租户标识。
     *
     * @return 租户标识
     */
    public String getTenantId() {
        return tenantId;
    }

    /**
     * 获取事件发生时间。
     *
     * @return 服务端事件时间
     */
    public Instant getOccurredAt() {
        return occurredAt;
    }

    /**
     * 获取已脱敏的业务属性。
     *
     * @return 只读业务属性
     */
    public Map<String, String> getAttributes() {
        return attributes;
    }
}
```

`traceId` 用来连接现有可观测链路，`runId` 用来表示一次 Agent 业务运行。二者不要混为一谈：链路追踪可能采样、跨重试改变或提前过期，而业务运行标识需要稳定保存。

## 在工具边界记录请求与结果

Spring AI 官方工具调用模型中，模型提出工具调用请求，应用负责真正执行工具并把结果返回模型。这个应用边界正是记录权限结果、参数摘要、幂等键和业务回执的合适位置。

```java
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/**
 * 退款工具门面。
 *
 * <p>负责在调用退款领域服务前后写入审计事件，并保证模型不能提供
 * 认证主体、租户、审批结果等可信上下文字段。</p>
 */
public class RefundToolFacade {

    /** 退款领域服务。 */
    private final RefundService refundService;

    /** Agent 审计事件仓储。 */
    private final AgentAuditRepository auditRepository;

    /**
     * 创建退款工具门面。
     *
     * @param refundService 退款领域服务
     * @param auditRepository 审计事件仓储
     */
    public RefundToolFacade(RefundService refundService,
                            AgentAuditRepository auditRepository) {
        this.refundService = refundService;
        this.auditRepository = auditRepository;
    }

    /**
     * 执行已经通过审批的退款动作。
     *
     * @param command 模型生成并经过后端校验的退款命令
     * @param context 服务端构造的可信运行上下文
     * @return 退款业务回执
     */
    public RefundReceipt refund(RefundCommand command, TrustedAgentContext context) {
        Map<String, String> requestedAttributes = new HashMap<String, String>();
        requestedAttributes.put("toolName", "refundOrder");
        requestedAttributes.put("orderId", command.getOrderId());
        requestedAttributes.put("amount", command.getAmount().toPlainString());
        requestedAttributes.put("proposalId", context.getProposalId());
        requestedAttributes.put("idempotencyKey", context.getIdempotencyKey());

        // MAIN：审计中的身份、租户、审批提案和幂等键全部来自服务端可信上下文。
        auditRepository.append(new AgentAuditEvent(
                UUID.randomUUID().toString(),
                context.getRunId(),
                context.getTraceId(),
                "TOOL_CALL_REQUESTED",
                context.getActorId(),
                context.getTenantId(),
                Instant.now(),
                requestedAttributes));

        RefundReceipt receipt = refundService.refund(command, context.getIdempotencyKey());

        Map<String, String> completedAttributes = new HashMap<String, String>();
        completedAttributes.put("toolName", "refundOrder");
        completedAttributes.put("orderId", command.getOrderId());
        completedAttributes.put("businessReceiptId", receipt.getReceiptId());
        completedAttributes.put("businessStatus", receipt.getStatus());

        // MAIN：只有拿到领域服务的稳定回执后，才能记录工具业务完成事件。
        auditRepository.append(new AgentAuditEvent(
                UUID.randomUUID().toString(),
                context.getRunId(),
                context.getTraceId(),
                "TOOL_CALL_COMPLETED",
                context.getActorId(),
                context.getTenantId(),
                Instant.now(),
                completedAttributes));

        return receipt;
    }
}
```

示例故意不使用 `try-catch` 把异常改写成“未知但继续”。如果外部调用超时，应用不能确定退款是否生效，应记录失败或结果未知事件，并通过业务回执查询或对账流程确认；不能因为没有收到 HTTP 成功响应，就断言业务一定失败。

## 哪些内容该记，哪些不该记

### 建议记录

- 稳定的 `runId`、`eventId`、`traceId` 和业务对象标识；
- 模型供应方、模型标识、提示模板版本和策略版本；
- 工具名称、参数摘要、权限与规则结果；
- 提案版本、审批主体、审批决定和审批时间；
- 幂等键、业务回执标识、稳定错误码和最终状态；
- 对账、补偿、人工接管等后续事件。

### 默认不要记录

- API Key、访问令牌、Cookie、认证头和数据库连接信息；
- 完整身份证号、银行卡号、手机号等不必要个人信息；
- 未经过滤的完整 Prompt、模型响应、RAG 文档和工具 JSON；
- 仅由模型生成却冒充后端事实的“权限通过”“审批成功”；
- 无业务意义、每次都会变化的大段调试文本。

OWASP 日志安全指南明确建议对日志数据进行分类，并排除或脱敏访问令牌、密码、敏感个人信息等内容。Spring AI 可观测性文档也说明，Prompt、Completion 和工具参数等高基数字段默认不会导出，原因包括敏感性和数据量。不要为了审计绕过这些安全默认值。

## 存储与权限设计

最小可用方案可以从一张追加写入的审计事件表开始：

```sql
CREATE TABLE ai_agent_audit_event (
    event_id VARCHAR(64) PRIMARY KEY,
    run_id VARCHAR(64) NOT NULL,
    trace_id VARCHAR(64),
    event_type VARCHAR(64) NOT NULL,
    actor_id VARCHAR(64) NOT NULL,
    tenant_id VARCHAR(64) NOT NULL,
    occurred_at TIMESTAMP NOT NULL,
    attributes_json TEXT NOT NULL
);

CREATE INDEX idx_agent_audit_run_time
    ON ai_agent_audit_event (run_id, occurred_at);
```

这是结构示意，不是可直接套用的迁移脚本。字段长度、JSON 类型、分区策略、保留周期和索引必须按实际数据库与数据量设计。

生产环境还应考虑：

1. 业务服务只能追加事件，不能任意修改历史事件。
2. 审计查询接口按租户、角色和用途授权，敏感字段二次脱敏。
3. 删除与保留策略满足适用法律、合同和公司制度，不能宣称“永久保存”就是合规。
4. 高风险场景可使用独立账号、独立存储、对象锁定或哈希校验提升篡改可发现性。
5. 审计写入失败时，高风险写操作应明确失败，不能静默跳过审计继续执行。

单纯给每行计算哈希并不自动获得不可抵赖性：如果攻击者能同时修改记录和重算哈希，校验仍会通过。需要更强保证时，应结合密钥管理、外部时间戳、只写存储和职责分离进行威胁建模。

## 常见坑

### 1. 把 trace 当成唯一审计来源

Trace 可能被采样、过期或因重试产生多个链路。正确做法是让审计事件保存稳定 `runId`，再用 `traceId` 辅助排障。

### 2. 只记录模型的自然语言解释

模型可能遗漏事实或生成听起来合理的理由。审计应记录后端实际执行的规则编号、结果码、工具参数摘要和业务回执。

### 3. 让模型填写操作者和权限结果

模型输入是不可信数据。`actorId`、`tenantId`、角色、审批状态和规则结果必须由认证上下文、权限服务和业务服务提供。

### 4. 工具返回 200 就记业务成功

HTTP 成功不一定代表异步业务完成，超时也不一定代表业务失败。应记录领域回执与业务状态，并为未知结果安排查询或对账。

### 5. 为了复盘保存全部上下文

全量上下文会扩大泄露影响和存储成本。优先保存模板版本、内容摘要、证据引用和必要字段；只有明确业务依据时才保存原文，并单独控制访问与期限。

### 6. 审计事件可以随业务记录一起更新

审计轨迹应表达历史事实。纠正旧结论时追加新事件，不要覆盖原事件，让复核人员能够看到状态如何变化。

## 实践建议

1. 先挑一个高风险工具试点，例如退款或外部消息发送，不要一开始记录所有模型对话。
2. 为 `runId`、提案标识、幂等键和业务回执建立贯穿调用链的契约。
3. 用事件类型和稳定结果码表达事实，避免依赖自由文本搜索。
4. 在工具边界记录请求、确定性校验与业务结果，关键字段只取服务端可信上下文。
5. 建立字段白名单和脱敏规则，并测试日志中不会出现 Token 与敏感个人信息。
6. 分别制定可观测数据和审计数据的采样、权限与保留期限。
7. 演练模型超时、工具超时、重复提交、审批过期和审计存储失败，确认系统不会伪造成功。

## 总结

Agent 审计不是“多打一份日志”，而是把一次自动化决策拆成可关联、可解释、可验证的业务事实：

- 日志、指标和 Trace 用于观察系统，审计事件用于复核业务责任与结果；
- 用稳定 `runId` 关联模型、工具、规则、审批和业务回执；
- 关键身份与校验结果必须由可信后端生成，不能相信模型自述；
- 保存最小必要信息，不默认持久化完整 Prompt 和工具响应；
- 用追加事件表达历史变化，对未知结果进行查询或对账，不把异常伪装成确定结论。

当 Agent 获得真实业务权限后，团队需要的不只是“它现在能做什么”，还要能够准确回答“它当时为什么被允许这样做，以及业务系统最终发生了什么”。

## 参考资料

- [Spring AI Reference：Observability](https://docs.spring.io/spring-ai/reference/observability/)
- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [OpenTelemetry：Semantic conventions for generative AI systems](https://opentelemetry.io/docs/specs/semconv/gen-ai/)
- [OWASP Cheat Sheet Series：Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)
- [NIST：Artificial Intelligence Risk Management Framework: Generative Artificial Intelligence Profile](https://www.nist.gov/publications/artificial-intelligence-risk-management-framework-generative-artificial-intelligence)
