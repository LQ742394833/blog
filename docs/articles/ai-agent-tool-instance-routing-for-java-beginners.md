---
title: AI Agent 工具实例路由入门：主备下游别让模型选，交给 Java 执行层
description: 面向 Java 与 Spring Boot 初学者，讲清同一 Agent 工具背后的主备、多区域与多实例路由，以及只读故障转移和写操作结果未知的边界。
date: 2026-12-01
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - Spring Cloud LoadBalancer
  - Resilience4j
category: 工具调用与执行边界
domain: tool-calling-execution
level: L3-进阶
articleType: deep-dive
---

# AI Agent 工具实例路由入门：主备下游别让模型选，交给 Java 执行层

订单 Agent 需要查询订单。后端同时有华北主实例、华北只读副本和华东灾备实例，于是团队给模型注册了三个工具：

```text
queryOrderPrimary
queryOrderReplica
queryOrderDisasterRecovery
```

这看似给了模型更多选择，实际上把实时健康状态、数据区域、复制延迟和故障切换规则都交给了一个不掌握基础设施事实的决策者。模型可能在主实例健康时选择旧副本，也可能把华北租户请求发往华东。

更可靠的设计是：**模型只看到稳定的业务工具 `queryOrder`，具体调用哪个实例由 Java 执行层依据可信上下文、业务一致性和实时健康状态确定。**

> 版本与边界说明：本文依据 2026-12-01 可访问的 Spring AI、Spring Cloud LoadBalancer 与 Resilience4j 官方资料。框架提供工具契约、实例选择、健康筛选和熔断等基础能力；文中的工具风险分级、强约束失败关闭、结果未知对账与路由审计属于应用侧工程设计，不是框架自动提供的 Agent 功能。

## 一、背景：模型应该选择能力，不应该选择机器

Spring AI 的 `ToolDefinition` 是模型能看到的工具契约，核心包括工具名称、描述和输入 Schema。模型据此决定“是否调用、调用哪个工具、参数填什么”。真正执行时，Spring AI 再把调用分发到对应的 `ToolCallback`。

因此，应先区分两种“选择”：

| 选择对象 | 典型问题 | 应由谁决定 |
| --- | --- | --- |
| 业务能力 | 查询订单，还是创建退款 | 模型在受控工具集合中选择 |
| 物理实例 | 主库、副本、哪个区域、哪个节点 | Java 执行层确定性路由 |

`queryOrder` 与 `createRefund` 业务语义不同，可以作为两个工具。`queryOrderPrimary` 与 `queryOrderReplica` 只是同一能力的不同部署位置，不应让模型通过工具名猜测。

原因很直接：

- 实例健康会实时变化，Prompt 里的状态很快过期；
- 租户、数据区域和一致性等级属于服务端可信约束；
- 模型不知道副本是否已经追平；
- 工具越相似，模型越容易选错；
- 部署拓扑变化会迫使工具目录和 Prompt 一起变化。

把实例选择收回执行层后，模型工具目录保持稳定，运维也可以在不修改 Prompt 的情况下扩容、迁移或切换实例。

## 二、小白先理解四个核心概念

### 1. 业务工具

业务工具描述 Agent 可以完成的动作，例如：

```text
queryOrder(orderId)
createRefund(orderId, amount, reason)
```

工具名称和参数应该表达业务语义，而不是机房、主备或实例编号。

### 2. 候选实例

候选实例是同一业务能力背后的真实服务节点。Spring Cloud LoadBalancer 使用 `ServiceInstanceListSupplier` 提供候选集合，再由负载均衡器选择一个实例。

候选集合不是“注册中心里所有存活地址”的简单复制。业务还可能要求：

- 只能访问当前租户专属集群；
- 数据不能离开指定区域；
- 强一致查询必须走权威实例；
- 当前 Agent Run 需要保持实例或版本亲和。

### 3. 健康与一致性不是一回事

健康检查成功，只能说明端点当前可以响应。它不能证明：

- 副本已经同步到最新数据；
- 该实例属于当前租户；
- 上一次写请求没有成功；
- 这个实例满足数据驻留要求。

Resilience4j CircuitBreaker 也一样。它能根据失败率和慢调用率进入 `OPEN`、`HALF_OPEN` 等状态，帮助系统避开持续故障的后端，但不会替业务判断数据是否等价。

### 4. 故障转移与重试

故障转移是改选另一个实例，重试是再次执行请求。两者结合时风险更大：第一次调用可能已经成功，只是响应丢失；如果立刻在备实例再执行一次，就可能产生重复退款、重复发信或重复发布。

所以“有备实例”不等于“任何失败都能切过去再试”。

## 三、适用场景与不适用场景

### 适合使用实例路由

- 一个 Agent 工具背后有多个同语义服务实例；
- 系统按区域、租户或数据一致性选择下游；
- 工具目录需要保持稳定，部署拓扑会独立变化；
- 只读工具需要受控故障转移；
- 团队需要记录每次调用实际落到哪个实例。

### 不适合藏在实例路由中

- 两个下游的业务语义不同，例如“查实时订单”和“查历史归档”；
- 权限、参数或结果契约不同；
- 用户必须明确选择数据源；
- 两个能力产生的副作用不同。

这些情况应该定义不同业务工具，让模型在清晰契约中选择，而不是用负载均衡掩盖差异。

## 四、工程主线：稳定工具，确定性路由

推荐的执行链路如下：

```text
模型选择 queryOrder
  -> Spring AI 解析工具参数
  -> 工具执行层读取服务端 ToolContext
  -> 按租户、区域、一致性筛选候选实例
  -> 排除不健康或熔断打开的实例
  -> 生成 routeDecisionId 并选择实例
  -> 调用下游
  -> 按失败阶段决定返回、换实例或进入结果未知对账
```

这里有两个关键边界：

1. 模型只负责表达业务意图；
2. 路由依据必须来自服务端可信状态，不能信任模型生成的租户或区域。

### 1. 用一个稳定工具承接业务能力

下面示例只展示工具与路由的职责边界：

```java
import org.springframework.ai.tool.ToolCallback;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.ai.tool.execution.ToolContext;
import org.springframework.stereotype.Component;

/**
 * 订单查询工具。
 *
 * <p>职责是向模型暴露稳定的订单查询能力，并把具体实例选择交给订单实例路由器。
 * 适用于同一查询能力背后存在多区域、主从或多实例部署的场景。</p>
 */
@Component
public class OrderTools {

    private final OrderInstanceRouter orderInstanceRouter;
    private final OrderServiceClient orderServiceClient;

    public OrderTools(OrderInstanceRouter orderInstanceRouter,
                      OrderServiceClient orderServiceClient) {
        this.orderInstanceRouter = orderInstanceRouter;
        this.orderServiceClient = orderServiceClient;
    }

    /**
     * 查询指定订单。
     *
     * @param orderId 订单标识，由用户问题或业务上下文提供
     * @param toolContext Spring AI 传入的服务端可信上下文
     * @return 当前路由约束下查询到的订单信息
     */
    @Tool(description = "查询指定订单的当前状态、金额与履约信息")
    public OrderView queryOrder(
            @ToolParam(description = "需要查询的订单标识") String orderId,
            ToolContext toolContext) {
        // MAIN：租户、区域和一致性等级来自服务端上下文，不接受模型自行填写。
        TrustedRouteContext routeContext = TrustedRouteContext.from(toolContext);
        RouteDecision routeDecision = orderInstanceRouter.selectForQuery(routeContext);
        return orderServiceClient.query(routeDecision, orderId);
    }
}
```

示例中的 `OrderInstanceRouter` 具有明确业务语义：为订单查询选择实例。没有为了“形式完整”再拆出大量只调用一次的辅助方法。

### 2. 用 `ToolContext` 传递可信路由信息

Spring AI 官方文档说明，`ToolContext` 中的数据不会发送给模型，而是直接交给工具执行逻辑。调用 Agent 时，可以由认证信息和业务配置组装：

```java
String answer = chatClient.prompt()
        .user(userQuestion)
        .tools(orderTools)
        .toolContext(Map.of(
                "tenantId", authenticatedTenantId,
                "region", tenantDataRegion,
                "consistencyLevel", "STRONG",
                "runId", runId))
        .call()
        .content();
```

不要把 `tenantId`、`region` 做成工具参数再让模型填写。即使 Schema 限制了格式，也不能证明值来自可信身份系统。

### 3. 先执行强约束筛选，再做负载均衡

路由次序不能颠倒：

```text
全部注册实例
  -> 租户边界
  -> 数据区域
  -> 一致性等级
  -> 健康与熔断状态
  -> 负载均衡算法
```

Spring Cloud LoadBalancer 提供区域偏好、健康检查和 hint 等能力，但官方默认实现中有一个容易忽略的边界：某些区域或 hint 筛选器在找不到匹配实例时，会回退到全部候选实例。

对“优先同区域、实在没有可以跨区”的软偏好，这种行为可能合理；对数据驻留、租户专属集群和强一致读等硬约束，它却会越过业务边界。

因此应明确区分：

| 约束类型 | 无匹配实例时的行为 |
| --- | --- |
| 区域偏好 | 可按已批准规则回退 |
| 数据驻留 | 失败关闭，不跨区 |
| 租户专属集群 | 失败关闭，不进入共享或其他租户实例 |
| 强一致查询 | 失败关闭，不自动改读副本 |

强约束没有匹配实例时，应抛出明确的路由异常，让问题暴露，而不是为了“流程继续”随便选择一个节点。

## 五、只读工具怎样受控切换

订单查询、库存查看等只读工具看起来容易切换，但仍要满足前提：

1. 备选实例符合租户和区域约束；
2. 业务允许读副本；
3. 已定义可接受的数据陈旧窗口；
4. 失败类型适合重试；
5. 仍在本次 Run 的截止时间和重试预算内。

例如连接建立前失败，通常可以改选另一个合规实例。参数校验失败、订单不存在等确定性结果，则不应换实例碰运气。

如果查询结果会驱动后续写操作，还要携带业务版本：

```json
{
  "orderId": "A100",
  "status": "PAID",
  "version": 27,
  "observedAt": "2026-12-01T02:10:00Z"
}
```

后续退款前再次校验 `version = 27`，避免 Agent 用旧副本观察到的状态执行新写入。

## 六、写工具为什么不能无条件切换

退款工具调用超时，可以立即换备实例再调用吗？答案取决于失败发生在哪个阶段。

| 失败类型 | 含义 | 建议行为 |
| --- | --- | --- |
| 调用前失败 | 请求尚未发送到下游 | 可在预算内重新路由 |
| 明确业务拒绝 | 下游明确返回无权限、状态不允许等 | 返回拒绝，不换实例绕过 |
| 结果未知 | 请求可能已执行，但响应丢失 | 禁止直接重放，先对账 |

结果未知是最危险的情况。它不能被当成普通失败，更不能因为 CircuitBreaker 打开就自动切到备实例。

写工具要支持安全接管，至少需要其中一种业务协议：

- 跨实例共享的幂等键；
- 可查询操作状态的权威账本；
- 明确的主备切换与 fencing token；
- 可验证的补偿流程。

例如退款请求使用稳定 `operationId`：

```text
operationId = runId + toolCallId + businessAction
```

超时后先按 `operationId` 查询权威状态。只有确认未执行，才允许重新路由；若仍无法确认，应将运行置为 `OUTCOME_UNKNOWN` 并进入对账，而不是静默返回默认结果。

## 七、CircuitBreaker 与 LoadBalancer 各管什么

两者经常一起使用，但职责不同：

| 组件 | 主要职责 | 不能替代的业务判断 |
| --- | --- | --- |
| Spring Cloud LoadBalancer | 获取、筛选并选择服务实例 | 租户授权、写操作幂等、数据是否最新 |
| Resilience4j CircuitBreaker | 根据失败率和慢调用率阻止继续调用故障后端 | 并发隔离、数据一致性、结果未知判断 |

Resilience4j 官方文档明确指出，CircuitBreaker 不限制并发数量。若需要防止慢工具占满线程或连接池，应另外使用 Bulkhead、线程池或连接池上限，不能把熔断器当作并发控制器。

推荐的判断顺序是：

1. 先用可信业务约束筛选实例；
2. 再排除不健康或熔断打开的实例；
3. 对剩余实例执行负载均衡；
4. 调用完成后按真实结果更新观测；
5. 是否重试由工具风险和失败阶段决定。

## 八、路由决策必须可观测

只记录工具名不够。排查“为什么读到了旧数据”时，还要知道实际选择了哪个实例。

建议为每次路由生成 `routeDecisionId`，并关联：

```text
runId
toolCallId
toolName
routeDecisionId
serviceId
instanceId
region
consistencyLevel
routeReason
outcome
```

其中租户标识应按项目日志规范处理，工具参数和结果默认不要完整写入日志。Spring AI 的工具观测默认也不会无条件导出参数和结果，因为其中可能包含敏感数据。

至少建立这些指标：

- 各实例调用量、失败率和慢调用率；
- 无合规实例的路由拒绝次数；
- 只读故障转移次数；
- 写操作 `OUTCOME_UNKNOWN` 次数；
- 跨区回退次数，以及是否符合批准规则；
- 路由后读到旧版本的业务校验失败次数。

## 九、常见坑

### 1. 把主备实例注册成两个工具

模型被迫理解部署拓扑，相似描述还会增加误选概率。应该只暴露稳定业务能力。

### 2. 信任模型填写的区域

模型参数不是授权依据。区域、租户和一致性要求应来自认证主体、租户配置或业务记录。

### 3. 健康检查通过就认为数据等价

端点可用不代表副本追平。需要业务版本、复制水位或权威读规则。

### 4. 区域没有实例就回退全部节点

对软偏好可以，对数据驻留和租户隔离不可以。强约束必须失败关闭。

### 5. 熔断后自动重试所有写操作

熔断器不知道第一次写是否成功。超时应先进入结果未知判断和对账。

### 6. 把 CircuitBreaker 当并发限制

它控制是否允许调用，不负责限制同时执行数量。并发隔离要用专门的 Bulkhead 或资源池。

### 7. 只记录 serviceId，不记录 instanceId

这样无法回答具体节点、区域和版本是否导致问题，也无法验证路由策略是否生效。

## 十、建议的测试矩阵

上线前至少验证：

1. 模型只收到一个稳定的 `queryOrder` 定义，不包含实例名；
2. 当前租户只能选择其允许的实例；
3. 强区域约束无匹配节点时明确失败，不跨区回退；
4. 强一致查询不会路由到只读副本；
5. 熔断打开的实例不会被选择；
6. 只读调用只在允许的失败类型和预算内换实例；
7. 参数错误、权限拒绝和业务拒绝不会触发换实例；
8. 写调用超时进入 `OUTCOME_UNKNOWN`，不会立即在备实例重放；
9. 使用共享幂等键重试时返回同一业务结果；
10. 日志能通过 `runId`、`toolCallId` 和 `routeDecisionId` 还原路由过程。

## 十一、实践建议

1. 先把工具名改成稳定业务能力名，不在名称中暴露主备和区域；
2. 用 `ToolContext` 传递服务端计算的租户、区域和一致性约束；
3. 把强约束筛选放在负载均衡之前，无匹配时直接失败；
4. 将“实例健康”和“数据一致性”分开建模；
5. 只为明确允许读副本的查询开启受控故障转移；
6. 写工具按调用前失败、明确拒绝、结果未知分类处理；
7. 没有幂等和对账协议时，不对结果未知写操作换实例重试；
8. 给每次路由生成决策标识，记录低敏、可关联的实例信息；
9. 用区域缺失、熔断打开、副本延迟和响应丢失做故障演练；
10. 不把框架默认回退行为直接当成业务安全策略。

## 十二、总结

AI Agent 工具实例路由的核心，不是让模型学会识别 `primary` 和 `backup`，而是把两类决策放回正确位置：

- 模型选择“要做什么业务动作”；
- Java 执行层决定“在哪个合规实例执行”。

Spring AI 提供稳定的工具定义和 `ToolContext`，Spring Cloud LoadBalancer 提供实例筛选与选择能力，Resilience4j CircuitBreaker 帮助避开持续故障的后端。但租户边界、数据区域、读写一致性、幂等和结果未知仍必须由业务系统确定性保证。

最值得记住的一句话是：**负载均衡解决的是去哪里调用，业务协议才决定能不能换地方再调用一次。**

## 参考资料

- [Spring AI：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring Cloud Commons：Spring Cloud LoadBalancer](https://docs.spring.io/spring-cloud-commons/reference/spring-cloud-commons/loadbalancer.html)
- [Resilience4j：CircuitBreaker](https://resilience4j.readme.io/docs/circuitbreaker)
