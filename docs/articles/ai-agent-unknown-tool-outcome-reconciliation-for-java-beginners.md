---
title: AI Agent 工具调用结果未知入门：超时后别立刻重试，先查清操作到底有没有成功
description: 面向 Java 与 Spring Boot 初学者，讲清有副作用工具超时后的 UNKNOWN 状态、稳定幂等键、对账恢复与人工接管边界，并给出 Spring AI 2.0.2 落地示例。
date: 2026-11-07
tags:
  - AI Agent
  - Spring AI
  - Tool Calling
  - 幂等
  - 对账
  - Java
category: 工具调用与执行边界
domain: tool-calling-execution
level: L3-进阶
articleType: deep-dive
---

# AI Agent 工具调用结果未知入门：超时后别立刻重试，先查清操作到底有没有成功

一个客服 Agent 调用“发放优惠券”工具，等待 3 秒后收到读取超时。模型看到工具报错，马上又调用一次。几分钟后用户发现账户里多了两张券。

真正的问题不是超时时间太短，而是应用把“没有收到响应”误判成了“业务没有执行”。远程请求超时时，可能是请求没有到达，也可能是下游仍在执行，还可能是业务已经成功、只是响应丢了。调用方此时掌握的事实只有一个：**结果暂时无法确认。**

本文以 Spring AI 2.0.2 稳定版为基线，讲清如何把这种不确定性建模为 `UNKNOWN`，再通过状态查询或业务对账恢复确定结果。Spring AI 负责编排模型的工具调用，但不会自动为远程业务提供幂等、跨系统事务或对账能力，这些边界仍由应用负责。

## 一、背景：为什么 Agent 会放大盲目重试

普通后端代码的重试通常写在固定策略里，而 Agent 还多了一层模型决策：工具返回“调用失败”后，模型可能换个参数、重新调用，甚至连续尝试多次。

对天气查询、文档搜索这类只读工具，重复调用主要浪费成本；对付款、退款、扣库存、发券、发邮件、创建工单等有副作用工具，重复调用会改变真实业务状态。

假设一次远程调用的时间线如下：

```text
10:00:00.000  Agent 请求发放优惠券
10:00:00.050  下游收到请求并开始处理
10:00:02.800  下游成功创建优惠券实例
10:00:03.000  调用方读取超时，没有收到成功响应
10:00:03.100  Agent 把它当成失败，再次调用发券工具
```

第一次调用其实已经成功。第二次调用若使用新的业务请求号，下游完全有理由再发一张券。

因此，有副作用工具不能只返回“成功 / 失败”两个状态。应用必须能表达第三种事实：**我现在不知道结果。**

## 二、小白先理解五个概念

### 1. 传输结果不等于业务结果

`SocketTimeoutException` 描述的是调用方等待超时，不是优惠券发放失败。HTTP 状态码、连接异常和进程崩溃首先属于传输或执行过程的观测；业务是否成功，要以目标系统的业务记录为准。

| 调用方观测 | 能否确定业务结果 | 建议状态 |
| --- | --- | --- |
| 收到明确成功响应 | 能 | `SUCCEEDED` |
| 收到明确且不可重试的业务拒绝 | 能 | `FAILED` |
| 能证明请求尚未发出 | 通常能 | `NOT_STARTED` 或保持待执行 |
| 读取超时、连接中断、进程崩溃 | 不能 | `UNKNOWN` |
| 已开始查询或异步核对 | 暂时不能 | `RECONCILING` |

不要把“HTTP 500 一定未执行”或“读取超时一定可以重试”写成通用规则。不同下游的执行顺序、错误契约和幂等行为都可能不同。

### 2. 幂等键代表一次业务意图

幂等键不是“一次 HTTP 请求的随机编号”，而是“一次业务意图的稳定身份”。同一笔发券意图无论请求多少次，都应携带同一个 `operationId`。

```text
同一业务意图：给客户 C100 发放券 NEW_USER_20
稳定操作号：op_20261107_8f31...
```

如果每次重试都生成新操作号，下游看到的是多个不同业务意图，幂等保护自然失效。

### 3. 结果未知是一等业务状态

`UNKNOWN` 不能只存在于日志中。它需要进入操作表、状态机、监控和运营后台，因为这笔操作既不能宣布成功，也不能安全地重新执行。

### 4. 对账是用事实消除不确定性

对账不是“再执行一次”，而是拿原 `operationId` 去询问下游：这笔操作是否存在、当前状态是什么、最终结果引用是什么。

最理想的下游契约同时提供：

- 使用业务请求号创建操作；
- 按同一业务请求号查询状态；
- 成功后返回稳定的结果 ID；
- 相同请求号但参数不同则明确拒绝。

### 5. exactly-once 不是合适承诺

网络、进程和重试框架很难保证底层代码只执行一次。更现实的工程目标是：

> 同一业务意图最多产生一次有效副作用，并且调用方最终能够恢复出一个确定结果。

Temporal 官方文档也说明了类似边界：Activity 可能已经完成，但 Worker 在报告完成结果前崩溃，于是 Activity 被再次执行。因此产生写入的 Activity 仍需具备幂等性。

## 三、适用场景与不适用场景

### 适合建设结果未知与对账机制

- 付款、退款、订单创建、库存扣减；
- 发券、发送邮件或短信、创建外部工单；
- 下游存在异步处理、Webhook 或最终一致性；
- 模型可能在工具循环里重复请求同一操作；
- 业务要求审计、告警或人工接管。

### 不必过度设计

- 纯查询且天然无副作用的工具；
- 能在一个本地数据库事务内完成并完整回滚的操作；
- 不连接真实业务系统的一次性演示；
- 下游已经提供成熟的同步幂等结果查询，应用只需复用其契约。

即使不建设完整对账平台，有副作用工具也应至少保留稳定操作号和显式 `UNKNOWN` 状态。

## 四、最小状态机：UNKNOWN 期间禁止再次创建操作

```text
PENDING -> EXECUTING -> SUCCEEDED
                   \-> FAILED
                   \-> UNKNOWN -> RECONCILING -> SUCCEEDED
                                               \-> FAILED
                                               \-> MANUAL_REVIEW
```

状态流转需要遵守四条约束：

1. `UNKNOWN` 期间，Agent 不得使用新操作号再次调用同一有副作用工具；
2. 对账必须使用原 `operationId`，查询的是原操作，不是创建新操作；
3. 只有确认原操作未产生副作用后，业务策略才可以决定是否创建新尝试；
4. 高风险操作超过业务允许的确认窗口后进入 `MANUAL_REVIEW`，不能静默标记为失败。

## 五、数据模型：不要只保存一个“见过的 key”

操作记录至少要回答：谁发起了什么意图、参数是否一致、执行到了哪一步、最终结果在哪里。

```sql
CREATE TABLE ai_tool_operation (
    operation_id VARCHAR(64) PRIMARY KEY,
    tenant_id VARCHAR(64) NOT NULL,
    tool_name VARCHAR(100) NOT NULL,
    business_key VARCHAR(128) NOT NULL,
    request_hash VARCHAR(64) NOT NULL,
    status VARCHAR(32) NOT NULL,
    result_reference VARCHAR(128),
    unknown_reason VARCHAR(255),
    reconcile_attempts INT NOT NULL DEFAULT 0,
    next_reconcile_time TIMESTAMP,
    created_time TIMESTAMP NOT NULL,
    updated_time TIMESTAMP NOT NULL
);
```

这里的 `request_hash` 用于约束“同一个操作号只能对应同一组规范化参数”。如果操作号相同但客户或券码发生变化，应用应尽早拒绝，而不是把两个意图错误折叠。

幂等记录的保留时间必须覆盖最大重试窗口、消息延迟和对账窗口。具体时长属于业务决策，不能照搬其他系统的默认值。

## 六、Spring AI：控制字段不要交给模型生成

模型适合填写客户、券种等业务参数，但 `operationId`、租户和操作人属于可信控制上下文。Spring AI 的 `ToolContext` 可以由应用把这些数据直接传给工具，而且它们不会作为模型生成的工具参数发送给模型。

```java
/**
 * 优惠券发放工具。
 *
 * <p>该工具负责把模型提出的发券意图转换为可追踪的业务操作，
 * 并在远程结果无法确认时返回显式的结果未知状态。</p>
 */
@Component
public class CouponTools {

    private final CouponOperationService couponOperationService;

    public CouponTools(CouponOperationService couponOperationService) {
        this.couponOperationService = couponOperationService;
    }

    /**
     * 发放优惠券。
     *
     * @param request 模型填写的发券业务参数
     * @param toolContext 应用注入的操作号、租户和操作人上下文
     * @return 确定的业务结果，或等待对账的结果未知状态
     */
    @Tool(description = "为指定客户发放优惠券；结果未知时不得再次调用")
    public CouponToolResult grantCoupon(CouponGrantRequest request,
                                        ToolContext toolContext) {
        String operationId = (String) toolContext.getContext().get("operationId");
        String tenantId = (String) toolContext.getContext().get("tenantId");

        // MAIN: 操作号由可信应用生成，并在执行、重试和对账期间保持不变。
        return couponOperationService.execute(operationId, tenantId, request);
    }
}
```

调用 ChatClient 时，由应用构造控制上下文：

```java
String operationId = UUID.randomUUID().toString();

String answer = chatClient.prompt()
        .user(userMessage)
        .toolContext(Map.of(
                "operationId", operationId,
                "tenantId", currentTenantId,
                "operatorId", currentOperatorId))
        .tools(couponTools)
        .call()
        .content();
```

真实系统中，不能每次页面重试都无条件生成新的 `operationId`。操作号应绑定一次已经确认的业务意图，并由请求入口或任务编排层持久化。

## 七、业务主流程：超时进入 UNKNOWN，不吞异常也不伪造失败

工具结果使用结构化状态，而不是返回“好像失败了，请重试”这样的模糊文本：

```java
/**
 * 工具对上层公开的执行结果。
 *
 * @param operationId 业务操作号
 * @param status 当前业务状态
 * @param resultReference 成功后的稳定结果引用
 * @param message 面向上层编排的状态说明
 */
public record CouponToolResult(String operationId,
                               ToolOperationStatus status,
                               String resultReference,
                               String message) {
}

public enum ToolOperationStatus {
    SUCCEEDED,
    FAILED,
    UNKNOWN,
    RECONCILING,
    MANUAL_REVIEW
}
```

主流程保持线性：先登记意图，再调用下游，最后按能够证明的事实更新状态。

```java
/**
 * 执行可对账的优惠券发放操作。
 *
 * @param operationId 本次业务意图的唯一操作号
 * @param tenantId 当前认证租户
 * @param request 发券业务参数
 * @return 工具执行结果；远程结果不明确时返回 UNKNOWN
 */
public CouponToolResult execute(String operationId,
                                String tenantId,
                                CouponGrantRequest request) {
    CouponOperation operation = operationRepository.createIfAbsent(
            operationId,
            tenantId,
            request.customerId(),
            request.couponCode());

    // MAIN: 已结束的操作直接返回持久化结果，禁止重复产生远程副作用。
    if (operation.isFinished()) {
        return operation.toToolResult();
    }

    try {
        CouponRemoteResult remoteResult = couponClient.grant(
                operationId,
                request.customerId(),
                request.couponCode());
        operationRepository.confirmSuccess(
                operationId,
                remoteResult.couponInstanceId());
        return new CouponToolResult(
                operationId,
                ToolOperationStatus.SUCCEEDED,
                remoteResult.couponInstanceId(),
                "优惠券已发放");
    } catch (SocketTimeoutException ex) {
        // MAIN: 读取超时无法证明下游未执行，必须保留结果未知状态并启动对账。
        operationRepository.markUnknown(
                operationId,
                ex.getClass().getSimpleName());
        return new CouponToolResult(
                operationId,
                ToolOperationStatus.UNKNOWN,
                null,
                "发放结果正在确认，请勿重复提交");
    }
}
```

这里没有用宽泛的 `catch (Exception)` 吞掉所有错误。参数错误、认证失败、明确业务拒绝和读取超时的业务含义不同，必须按下游契约分类。

另一个重要边界是：本地 `@Transactional` 不能包住远程 HTTP 副作用。数据库回滚不会收回已经发出的优惠券。操作登记与远程调用之间的可靠衔接，需要结合真实系统选择 Outbox、消息队列或工作流引擎，不能靠一个注解伪装跨系统原子性。

## 八、对账任务：查询原操作，不是重放原操作

对账任务只扫描到期的 `UNKNOWN` 记录，并用原操作号查询下游：

```java
/**
 * 对账结果未知的优惠券操作。
 *
 * <p>该任务只查询原操作状态，不重新发起发券请求。</p>
 */
@Component
public class CouponReconciliationJob {

    private final CouponOperationRepository operationRepository;
    private final CouponClient couponClient;

    public CouponReconciliationJob(CouponOperationRepository operationRepository,
                                   CouponClient couponClient) {
        this.operationRepository = operationRepository;
        this.couponClient = couponClient;
    }

    /**
     * 执行一批到期对账任务。
     */
    @Scheduled(fixedDelayString = "${coupon.reconciliation.fixed-delay}")
    public void reconcile() {
        List<CouponOperation> operations = operationRepository.lockDueUnknownOperations();

        for (CouponOperation operation : operations) {
            operationRepository.markReconciling(operation.getOperationId());

            // MAIN: 使用原操作号查询原业务事实，绝不生成新键重新发券。
            CouponQueryResult queryResult = couponClient.queryByOperationId(
                    operation.getOperationId());

            if (queryResult.succeeded()) {
                operationRepository.confirmSuccess(
                        operation.getOperationId(),
                        queryResult.couponInstanceId());
            } else if (queryResult.definitivelyNotExecuted()) {
                operationRepository.confirmFailure(
                        operation.getOperationId(),
                        queryResult.reason());
            } else {
                operationRepository.scheduleNextReconciliation(
                        operation.getOperationId());
            }
        }
    }
}
```

示例省略了分页、并发抢占和租约字段，生产实现需要避免多个节点重复领取同一批记录。对账间隔、最大次数和人工接管阈值必须根据业务风险与下游 SLA 确定，不存在适用于所有系统的固定数字。

如果下游没有“按业务请求号查询”接口，可以考虑消费业务事件、核对 Webhook、查询结果对象或进入人工处理。若没有任何事实来源，就不能把猜测包装成确定结果。

## 九、异常、重试与模型循环的边界

Spring AI 会把工具异常交给 `ToolExecutionExceptionProcessor`。这个扩展点可以决定把错误信息返回模型还是重新抛出，但它不能根据一个网络异常推断远程业务一定没有执行。

推荐按以下边界处理：

| 情况 | 是否允许自动重试原调用 | 处理方式 |
| --- | --- | --- |
| 本地参数校验失败 | 否 | 明确失败，修正输入后形成新意图 |
| 能证明请求未发送 | 可按策略 | 保持同一操作号与相同参数 |
| 下游明确返回可重试且承诺幂等 | 可按契约 | 同一操作号，退避并限制次数 |
| 读取超时或连接中断 | 默认不可直接判定 | 进入 `UNKNOWN` 并对账 |
| 对账确认原操作未执行 | 可由业务策略决定 | 明确结束原尝试后再处理 |

不要把 `UNKNOWN` 伪装成普通工具错误交给模型自由处理。模型既没有下游事实，也不应获得绕过幂等与人工接管策略的权力。上层编排看到 `UNKNOWN` 后，应暂停该业务分支，并向用户返回“正在确认”及可查询的操作号。

## 十、常见坑

### 1. 超时后换新幂等键重试

新键代表新业务意图，下游再次执行是合理行为。正确做法是保留原操作号并先查询。

### 2. 只在调用方做幂等缓存

如果真正产生副作用的系统不识别操作号，调用方在写入本地结果前崩溃，恢复后仍可能重复执行。幂等边界应尽量下沉到副作用发生处。

### 3. 同一个操作号允许参数变化

这会把不同业务意图错误折叠。应绑定工具名、租户、业务主体与规范化参数摘要，不一致就尽早失败。

### 4. 把 HTTP 状态码直接当业务事实

是否已执行取决于下游契约。Stripe API v1 对幂等请求有明确的结果保存规则，但这不是所有 API 的通用标准。

### 5. 幂等记录过早过期

旧请求在记录清理后再次出现，会被当作新操作。清理策略必须覆盖消息延迟、客户端重试和对账窗口。

### 6. 用本地事务宣称跨系统原子性

数据库事务无法回滚外部 HTTP 请求。需要明确操作状态、可靠消息或工作流恢复机制。

### 7. 只统计异常数，不统计未知状态年龄

异常发生过多少次不如“有多少笔操作长时间无法确认”重要。后者直接对应业务与运营风险。

### 8. 所有 UNKNOWN 都自动补偿

补偿也是有副作用的业务动作。没有明确的逆操作契约、权限和审计时，不应让 Agent 自行决定补偿。

## 十一、实践建议：先把恢复闭环跑通

### 1. 上线前做四类故障演练

- 请求发送前连接失败；
- 下游执行中调用方超时；
- 下游成功但响应丢失；
- 本地保存成功结果前进程崩溃。

演练目标不是观察有没有异常日志，而是验证系统能否最终收敛到唯一、可解释的业务结果。

### 2. 建立可运营指标

建议至少监控：

- `tool_operation_unknown_total`：进入结果未知的操作数；
- `tool_operation_unknown_age`：最老未知操作的持续时间；
- `tool_reconciliation_latency`：从未知到确认的耗时；
- `tool_operation_manual_review_total`：进入人工接管的数量；
- `tool_duplicate_effect_blocked_total`：被幂等机制拦截的重复副作用数。

Spring AI 的 Tool Calling Observation 可以记录工具调用耗时和异常，但业务操作号、未知状态年龄与对账结果仍需要应用自己的业务指标。记录参数和结果时还要注意敏感数据与高基数标签风险。

### 3. 给用户一个稳定查询入口

用户看到“正在确认”后，应能使用操作号查询进度，而不是反复点击提交。前端按钮禁用只能减少误操作，不能替代后端幂等。

### 4. 高风险动作设置人工边界

付款、退款等操作长时间无法确认时，应暂停后续 Agent 步骤并通知人工。人工界面需要展示原始意图、参数摘要、调用时间线、对账证据和允许执行的动作。

## 十二、总结

远程工具超时不是失败事实，而是调用方暂时失去了对业务结果的确定认知。对有副作用的 AI Agent 工具，安全主线应该是：

1. 应用为一次业务意图生成稳定 `operationId`；
2. 下游按同一操作号实现幂等，并拒绝相同键对应不同参数；
3. 明确成功进入 `SUCCEEDED`，明确拒绝进入 `FAILED`；
4. 读取超时、断线等不确定情况进入 `UNKNOWN`；
5. 暂停模型自动重试，通过原操作号查询或对账；
6. 无法及时确认的高风险操作进入人工接管。

不要追求一句含糊的“失败自动重试”，也不要轻易承诺 exactly-once。更可靠的目标是：**同一业务意图只产生一次有效副作用，并能通过证据恢复出确定结果。**

## 参考资料

- [Spring AI 2.0.2 Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference：Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
- [AWS Builders' Library：Timeouts, retries, and backoff with jitter](https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter)
- [Stripe API：Idempotent requests](https://docs.stripe.com/api/idempotent_requests)
- [Stripe：Advanced error handling](https://docs.stripe.com/error-low-level)
- [Temporal Documentation：Activity Definition](https://docs.temporal.io/activity-definition)
- [Temporal Documentation：Retry Policies](https://docs.temporal.io/encyclopedia/retry-policies)
