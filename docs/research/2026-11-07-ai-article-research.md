# 2026-11-07 AI 技术文章调研：工具调用结果未知与对账恢复

## 一、推荐主题

推荐标题：

> 《AI Agent 工具调用结果未知入门：超时后别立刻重试，先查清操作到底有没有成功》

推荐文件名：

`ai-agent-unknown-tool-outcome-reconciliation-for-java-beginners.md`

这个主题适合有 Java / Spring Boot 基础、但刚接触 AI Agent 工程化的读者。它聚焦一个传统分布式系统问题在 Agent 工具调用中的新表现：模型请求“付款、发券、发邮件、创建工单”等有副作用操作后，调用方发生超时或断线。此时客户端只知道“没有收到结果”，不能据此断言“服务端没有执行”。

本站已经有工具幂等键、超时与取消、重试与退避、死信队列、可恢复执行、故障注入等文章，但尚未单独解释：

1. 为什么超时不是失败事实，而是调用方观测不完整；
2. 为什么幂等键只能降低重复副作用风险，不能替代状态查询与业务对账；
3. 为什么 Agent 不应在结果未知时自行判断“再调用一次”；
4. 如何把 `UNKNOWN` / `RECONCILING` 建成显式业务状态，并通过查询接口恢复确定结果；
5. 哪些场景可以自动重试，哪些场景必须暂停 Agent 并交给人工处理。

因此，本篇与已有文章互补，不是重复介绍“加一个幂等键”。

## 二、核心事实核验

### 1. 超时不代表远程副作用没有发生

AWS Builders' Library 明确指出，某些远程调用具有副作用，而超时或失败并不必然意味着副作用没有发生；如果重复副作用不可接受，API 应设计成可安全重试的幂等形式。它还指出，重试会增加故障服务的负载，因此需要退避，并用随机抖动避免大量客户端同时重试。

可用于正文的准确表述：

- “超时”首先描述调用方等待超过期限，不是服务端业务结果；
- 请求可能未到达、正在执行、已失败，或已成功但响应丢失；
- 对有副作用的工具，不能把所有超时统一映射成 `FAILED`；
- 只有明确的业务失败响应才能直接进入确定失败状态，网络超时通常应进入结果未知状态。

来源：

- [AWS Builders' Library：Timeouts, retries, and backoff with jitter](https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter)

### 2. 幂等键必须在重试之间保持稳定，服务端需要绑定原始参数

Stripe 官方 API 文档说明：创建或更新对象时可提供幂等键；连接错误后可以使用同一个键安全地重复请求。Stripe API v1 保存同一幂等键第一次开始执行后的状态码和响应体，后续相同键返回保存的结果；如果同一键复用时参数与原请求不一致，则返回错误，避免误用。官方还提醒，幂等键不应包含邮箱、个人标识等敏感信息。

可用于正文的工程约束：

- 幂等键代表“一次业务意图”，不能每次 HTTP 重试都生成新值；
- 同一幂等键必须绑定同一工具名、同一业务主体和同一规范化参数摘要；
- 幂等记录需要保存执行状态和结果引用，而不是只保存“见过这个 key”；
- 幂等键生命周期必须覆盖最大重试和对账窗口；过早清理会让旧请求再次产生副作用；
- 幂等键只能避免同一意图重复执行，无法让调用方自动获得已经丢失的结果，因此仍需要查询或对账接口。

来源：

- [Stripe API：Idempotent requests](https://docs.stripe.com/api/idempotent_requests)
- [Stripe：Advanced error handling / retry idempotent requests](https://docs.stripe.com/error-low-level#idempotency)

### 3. “最终只观察到一次完成”不等于“底层只执行一次”

Temporal 官方 Activity 文档给出了典型边界：Activity 已经完成，但 Worker 在把完成结果通知服务端之前崩溃，历史记录不会包含这次成功，Activity 随后会被重试。官方因此建议会产生写入的 Activity 具备幂等性。

Temporal 还明确区分：带重试策略的 Activity 可以被观察为完成一次，但底层可能执行多次，甚至部分完成多次。这个事实非常适合解释为什么博客正文不能宣称“做到 exactly once 调用”。

可用于正文的准确表述：

- 不承诺网络与进程层面的“只执行一次”；
- 工程目标是“同一业务意图最多产生一次有效副作用，并能恢复出一个确定结果”；
- 分布式执行框架、消息队列或重试组件不能替代下游业务幂等；
- 一个工具方法包含多个远程副作用时，重试会重跑整段逻辑，应该按可独立恢复的业务步骤划分边界，但不能机械拆成大量无语义小方法。

来源：

- [Temporal Documentation：Activity Definition - Idempotency](https://docs.temporal.io/activity-definition#idempotency)
- [Temporal Documentation：Retry Policies](https://docs.temporal.io/encyclopedia/retry-policies)

### 4. Spring AI 的工具执行责任在应用侧，框架异常处理不等于业务结果确认

Spring AI 2.0.2 官方文档说明：模型只提出工具调用请求，真正的工具执行由应用负责；`ToolCallingManager` 查找并执行 `ToolCallback`，然后把结果交回模型。`ToolContext` 可以把租户、用户、请求范围等不应由模型生成的数据直接传给工具，并且不会把这些数据发送给模型。

Spring AI 的工具异常会包装成 `ToolExecutionException`，再交给 `ToolExecutionExceptionProcessor`。处理器可以把错误文本返回模型，也可以重新抛出异常。这里必须强调一个业务边界：网络异常只能说明调用过程异常，处理器不能凭异常类型推断远程业务一定未执行。

可用于正文的 Spring AI 落地点：

- 用 `ToolContext` 传递由应用生成的 `operationId`、`tenantId`、`operatorId`，不要让模型生成或改写这些控制字段；
- 工具返回结构化结果，例如 `SUCCEEDED`、`FAILED`、`UNKNOWN`、`RECONCILING`，而不是只返回模糊字符串；
- 当远程调用超时且无法立即查证时，工具应返回或抛出可识别的“结果未知”，上层暂停自动工具循环；
- 不应把 `UNKNOWN` 描述成普通可重试错误喂给模型，否则模型可能再次调用工具；
- 对账接口应按应用生成的业务操作号查询，下游返回最终业务状态和稳定的结果引用。

来源：

- [Spring AI 2.0.2 Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI 2.0.2 Reference：Tool Calling Observability](https://docs.spring.io/spring-ai/reference/observability/index.html#_tool_calling)

## 三、版本边界

1. Spring AI 官方当前稳定参考文档显示为 **2.0.2**；文章的 Spring AI 示例应以 2.0.2 的 `@Tool`、`ToolContext`、`ToolExecutionExceptionProcessor` 和 `ToolCallingAdvisor` 语义为准。
2. 不依赖 Spring AI 2.1 预览能力，避免把预览 API 写成稳定能力。
3. Stripe 的幂等行为分 API v1 与 API v2。正文若引用“保存首次状态码和响应体，包括 500”必须明确这是 Stripe API v1 的具体行为，不能泛化成所有下游 API 都如此。
4. Temporal 是用于说明分布式执行语义的一手资料，不应写成实现本文方案的必选依赖。
5. AWS 文档描述通用超时、重试、退避原则，不应把其示例百分位或默认参数直接当作当前项目的固定配置。

## 四、建议的概念模型

### 1. 区分传输结果与业务结果

建议正文先用表格讲清：

| 调用方观测 | 能否确定业务结果 | 建议状态 |
| --- | --- | --- |
| 收到明确成功响应 | 能 | `SUCCEEDED` |
| 收到明确且不可重试的业务拒绝 | 能 | `FAILED` |
| 连接前失败，能证明请求未发出 | 通常能 | `NOT_STARTED` 或保持待执行 |
| 读取超时、连接中断、进程崩溃 | 不能 | `UNKNOWN` |
| 已启动状态查询或异步对账 | 暂时不能 | `RECONCILING` |
| 对账确认成功 | 能 | `SUCCEEDED` |
| 对账确认未执行或明确失败 | 能 | `FAILED`，再由策略决定是否发起新操作 |

不要把“HTTP 500 一定未执行”“SocketTimeout 一定可以直接重试”写成结论；这取决于下游契约。

### 2. 建议的最小状态机

```text
PENDING -> EXECUTING -> SUCCEEDED
                   \-> FAILED
                   \-> UNKNOWN -> RECONCILING -> SUCCEEDED
                                               \-> FAILED
                                               \-> MANUAL_REVIEW
```

关键约束：

- `UNKNOWN` 是一等业务状态，不是日志里的一条异常；
- `UNKNOWN` 期间禁止 Agent 再次创建新业务操作；
- 对账查询使用原 `operationId`，不能生成新幂等键；
- 只有确认原操作未产生副作用后，才允许按业务策略创建新的尝试；
- 无法在限定时间内确认的高风险操作进入 `MANUAL_REVIEW`，不能静默当作失败。

## 五、建议的 Java / Spring AI 示例骨架

文章正文可采用“发放优惠券”作为中风险示例，避免以真实支付代码误导读者。示例应体现：应用生成操作号、工具上下文传递、先登记意图、超时进入未知、对账恢复。

```java
/**
 * 优惠券发放工具。
 *
 * <p>该工具负责把模型提出的发券意图转换为可追踪的业务操作，
 * 并在远程结果无法确认时保留结果未知状态。</p>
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
     * @param request 模型可填写的业务参数
     * @param toolContext 应用侧注入的操作号、租户和操作人上下文
     * @return 可被上层识别的确定结果或结果未知状态
     */
    @Tool(description = "为指定客户发放指定优惠券；结果未知时不得再次调用")
    public CouponToolResult grantCoupon(CouponGrantRequest request, ToolContext toolContext) {
        String operationId = (String) toolContext.getContext().get("operationId");
        String tenantId = (String) toolContext.getContext().get("tenantId");

        // MAIN: 操作号由可信应用生成，并在所有重试与对账请求中保持不变。
        return couponOperationService.execute(operationId, tenantId, request);
    }
}
```

业务服务的主流程建议线性表达，不为形式完整拆出一批只调用一次的辅助方法：

```java
/**
 * 执行可对账的优惠券发放操作。
 *
 * @param operationId 本次业务意图的唯一操作号
 * @param tenantId 当前认证租户
 * @param request 发券业务参数
 * @return 工具执行状态；远程结果不明确时返回 UNKNOWN
 */
@Transactional
public CouponToolResult execute(String operationId,
                                String tenantId,
                                CouponGrantRequest request) {
    CouponOperation operation = operationRepository.createIfAbsent(
            operationId, tenantId, request.customerId(), request.couponCode());

    if (operation.isFinished()) {
        return operation.toToolResult();
    }

    try {
        CouponRemoteResult remoteResult = couponClient.grant(
                operationId, request.customerId(), request.couponCode());
        operation.confirmSuccess(remoteResult.couponInstanceId());
        return operation.toToolResult();
    } catch (SocketTimeoutException ex) {
        // MAIN: 读取超时无法证明下游未执行，必须进入结果未知并等待对账。
        operation.markUnknown(ex.getClass().getSimpleName());
        return CouponToolResult.unknown(operationId, "发放结果正在确认，请勿重复提交");
    }
}
```

示例边界提醒：本地数据库事务无法包住远程 HTTP 副作用。`createIfAbsent`、状态更新、下游调用之间仍需按真实系统选择本地事务、Outbox、工作流引擎或消息机制。正文不应伪装成一个 `@Transactional` 就能提供跨系统原子性。

## 六、工程落地建议

建议正文使用以下流程：

1. **登记业务意图**：应用生成 `operationId`，保存工具名、租户、业务主体、规范化参数摘要和 `PENDING` 状态。
2. **调用下游**：把同一个 `operationId` 作为下游支持的幂等键或业务请求号。
3. **分类结果**：明确成功进入 `SUCCEEDED`；明确业务拒绝进入 `FAILED`；传输不确定进入 `UNKNOWN`。
4. **停止自动推进**：高副作用工具返回 `UNKNOWN` 后，不再把它当成普通错误让模型自由重试。
5. **启动对账**：优先调用下游“按业务请求号查询”接口；没有查询能力时，使用账单、事件、Webhook 或人工核对。
6. **恢复最终状态**：确认成功则保存稳定结果引用；确认未执行或明确失败后，才依据策略决定是否新建尝试。
7. **观测与告警**：记录 `unknown_total`、`unknown_age`、`reconciliation_latency`、人工接管数和重复副作用拦截数。

## 七、适用与不适用场景

### 适合重点建设

- 付款、退款、发券、库存扣减、订单创建；
- 发送邮件、短信、外部工单等无法轻易撤销的操作；
- 模型可能在循环中重复请求同一个工具；
- 下游存在偶发超时、异步回调或最终一致性；
- 有审计、合规或人工接管要求。

### 不必过度设计

- 纯查询且天然无副作用的工具；
- 可完全从本地事务回滚的单库内部操作；
- 一次性演示项目且不会连接真实业务系统；
- 下游已经提供成熟的同步幂等结果查询，应用只需直接复用其契约。

即使不建设完整对账平台，也应至少保留稳定操作号和显式 `UNKNOWN` 状态，避免把不确定结果错误标成失败。

## 八、常见误区与风险

1. **超时后立即换一个幂等键重试**：新键表示新业务意图，下游会合理地再次执行。
2. **把 HTTP 状态码当业务事实**：是否执行要以目标 API 契约为准，不能跨服务泛化。
3. **只在调用方做幂等缓存**：如果副作用系统不识别操作号，调用方崩溃后仍可能重复执行。
4. **把 UNKNOWN 返回给模型让模型决定**：模型不掌握下游事实，也不应获得绕过恢复策略的权力。
5. **幂等记录过早过期**：旧请求在记录清理后重新出现，会被当作全新操作。
6. **同一个操作号允许参数变化**：会把两次不同业务意图错误折叠；应校验参数摘要并尽早失败。
7. **用本地事务包装远程调用就宣称原子性**：数据库事务不能回滚已经发生的外部副作用。
8. **只统计异常数，不统计未知状态年龄**：真正的运营风险是长期无法确认的业务操作。
9. **宣称 exactly once execution**：更准确的目标是幂等业务效果和可恢复的确定结果。
10. **所有 UNKNOWN 都自动补偿**：补偿本身也是有副作用的业务动作，必须有明确契约并可审计。

## 九、建议文章结构

1. 背景：Agent 为什么会放大“超时后盲目重试”；
2. 小白概念：传输状态、业务状态、幂等键、结果未知、对账；
3. 四种可能：请求未到、执行失败、仍在执行、成功但响应丢失；
4. 适用与不适用场景；
5. `UNKNOWN -> RECONCILING` 状态机；
6. Spring AI `@Tool` + `ToolContext` 示例；
7. Spring Boot 操作表、状态更新与对账任务思路；
8. 异常分类与重试边界；
9. 常见坑；
10. 观测、演练与实践建议；
11. 总结；
12. 参考资料。

## 十、写作时必须保留的不确定性

- 不同下游 API 的幂等语义、保留时间、并发规则和错误缓存策略不同，必须查其契约，不能用 Stripe 行为代替通用标准。
- 客户端能否证明“请求未发出”取决于网络栈和调用阶段，若证据不足就应按未知处理。
- 自动对账间隔、最大等待时间和人工接管阈值属于业务决策，不能在文章中给出伪通用默认值。
- Spring AI 负责工具调用编排，不为工具连接的业务系统自动提供 exactly-once、跨系统事务或对账能力。
- 本文示例用于说明状态与边界，不构成支付、金融或合规系统的完整实现。

## 十一、主要参考资料

- [Spring AI 2.0.2 Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI 2.0.2 Reference：Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
- [AWS Builders' Library：Timeouts, retries, and backoff with jitter](https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter)
- [Stripe API：Idempotent requests](https://docs.stripe.com/api/idempotent_requests)
- [Stripe：Advanced error handling](https://docs.stripe.com/error-low-level)
- [Temporal Documentation：Activity Definition](https://docs.temporal.io/activity-definition)
- [Temporal Documentation：Retry Policies](https://docs.temporal.io/encyclopedia/retry-policies)
