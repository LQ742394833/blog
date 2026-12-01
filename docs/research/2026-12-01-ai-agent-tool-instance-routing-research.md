# AI Agent 工具实例路由研究

## 研究目标

为“AI Agent 工具实例路由”文章核对一手资料，并回答：当同一业务能力背后存在主备实例、多个区域或多个等价下游时，为什么模型只应看到稳定的业务工具，具体实例选择应由 Java 执行层根据可信上下文、健康状态与一致性要求完成。

## 主题边界

- 本文讨论“一个业务工具怎样路由到多个物理实例”，不讨论让模型在多个不同业务能力之间选工具。
- 本文不把 Spring Cloud LoadBalancer 的算法包装成 Agent 框架能力；Spring AI 负责模型可见的工具契约，实例筛选和调用属于应用执行层。
- 本文不承诺所有失败都能自动切换实例。只读调用与有副作用调用的失败语义不同，后者可能已经成功但响应丢失，不能仅凭超时就在另一实例重放。

## 已核实的官方事实

### 1. Spring AI 的模型可见工具契约是名称、描述与输入 Schema

Spring AI 官方文档说明，`ToolDefinition` 是模型看到的契约，包含 `name`、`description` 与 `inputSchema`；`ToolCallback` 同时承载该定义和实际执行逻辑。工具名在同一次提供给模型的工具集合中必须唯一，描述用于帮助模型判断何时调用，输入 Schema 用于生成参数。

这支持一个直接边界：`queryOrder` 应表达“查询订单”这一稳定业务能力，而 `queryOrderPrimary`、`queryOrderBackup`、`queryOrderEast` 若业务语义相同，只是不同部署实例，就不应被当成多个业务工具让模型选择。后一结论属于本文的工程推导，并非 Spring AI 强制规则。

Spring AI 还说明 `ToolContext` 可以把租户 ID、用户 ID、请求范围等不应暴露给模型的数据直接传给工具执行逻辑；这些数据不会发送给模型。该能力适合传递服务端计算出的租户、区域与一致性约束，但路由规则仍由应用自行实现。

来源：[Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)

### 2. Spring Cloud LoadBalancer 提供实例列表、算法与请求级筛选扩展点

Spring Cloud LoadBalancer 官方文档说明：它提供客户端负载均衡抽象，默认有轮询实现，也提供随机、权重、区域偏好、健康检查、同实例偏好、请求提示等能力。`ServiceInstanceListSupplier` 提供候选实例，`ReactiveLoadBalancer` 从中选择实例。

与本文最相关的事实：

- `ZonePreferenceServiceInstanceListSupplier` 可优先筛选同区域实例；如果区域为空或同区域没有实例，官方默认实现会返回全部实例。对数据驻留或强区域约束场景，这种默认回退可能不符合业务要求，应用应自定义“无匹配即失败”的筛选器。
- `HealthCheckServiceInstanceListSupplier` 会周期性检查实例，只返回健康实例；当没有健康实例时返回空列表。
- LoadBalancer 的 hint 会随 `Request` 传入并可用于筛选实例，但官方 `HintBasedServiceInstanceListSupplier` 在没有匹配实例时会退回全部候选实例。租户隔离、数据区域等强约束不能直接依赖这个默认回退语义。
- `LoadBalancerLifecycle` 提供调用前后回调；Micrometer 集成可记录成功、失败、丢弃以及实例相关标签，适合观测“选择了哪个实例、为什么失败”。

来源：[Spring Cloud LoadBalancer](https://docs.spring.io/spring-cloud-commons/reference/spring-cloud-commons/loadbalancer.html)

### 3. Resilience4j CircuitBreaker 判断的是后端可调用性，不是业务一致性

Resilience4j 官方文档说明，CircuitBreaker 有 `CLOSED`、`OPEN`、`HALF_OPEN` 等状态，通过滑动窗口统计失败率和慢调用率；打开时新调用会抛出 `CallNotPermittedException`，半开时只允许有限探测调用。文档也明确：CircuitBreaker 不限制并发数量，如需并发隔离应使用 Bulkhead。

因此，熔断器可以帮助执行层排除持续失败或过慢的实例，但它不能判断：

- 另一个实例是否拥有同一份最新数据；
- 上一次写调用是否已成功；
- 当前请求是否允许跨区域；
- 在另一实例重试是否会造成重复副作用。

这些判断属于业务协议，不能把“熔断打开”直接等价为“安全切换到备实例”。

来源：[Resilience4j CircuitBreaker](https://resilience4j.readme.io/docs/circuitbreaker)

### 4. Spring Cloud LoadBalancer 支持重试开关，但是否可重试仍需业务判断

Spring Cloud LoadBalancer 文档提供全局及客户端级重试配置，并能对不同客户端分别配置。官方能力说明“可以重试”，但不会替业务证明某个有副作用请求可安全重放。

因此，文章中应明确区分：

- 纯查询且允许读副本、接受定义好的陈旧窗口：可在连接失败、明确未发送等条件下受控换实例；
- 创建、扣款、发消息、发布等副作用操作：只有存在业务幂等键、权威状态查询或明确的故障接管协议时，才可能重试；超时和连接中断不能自动证明失败。

前一条“LoadBalancer 支持重试”是官方事实；上述读写分类与门禁是应用侧工程设计。

来源：[Spring Cloud LoadBalancer](https://docs.spring.io/spring-cloud-commons/reference/spring-cloud-commons/loadbalancer.html)

## 应用侧工程方案（不是框架固定要求）

### 1. 保持模型工具目录稳定

模型只看到业务能力：

```text
queryOrder(orderId)
createRefund(orderId, amount, reason)
```

模型不看到部署拓扑：

```text
queryOrderPrimary
queryOrderBackup
queryOrderEast
queryOrderWest
```

原因不是“模型永远不能选实例”，而是实例健康、租户归属、数据区域和复制一致性属于实时、可信的基础设施事实。把它们写进提示词会增加工具选择歧义，也会把服务端应强制执行的约束变成模型建议。

### 2. 执行路径建议

建议的确定性链路：

```text
模型选择业务工具
  -> 工具执行层读取服务端 ToolContext
  -> 按 tenantId / region / consistencyLevel 筛候选实例
  -> 排除熔断打开或不健康实例
  -> 选择实例并记录 routeDecisionId
  -> 执行调用
  -> 按工具风险与失败阶段决定返回、换实例或进入结果未知对账
```

`tenantId`、`region`、`consistencyLevel` 应来自认证信息、租户配置或业务记录，而不是信任模型参数。若强区域或主库约束没有匹配实例，应失败关闭，不要使用 Spring Cloud 默认的“无匹配则返回全部实例”作为兜底。

### 3. 路由策略应同时考虑业务语义与实例状态

| 维度 | 示例 | 约束 |
| --- | --- | --- |
| 工具风险 | `READ_ONLY`、`SIDE_EFFECT` | 决定是否允许换实例与重试 |
| 数据一致性 | `EVENTUAL`、`STRONG` | 强一致读通常只能走权威实例 |
| 数据区域 | `cn-north`、`eu-west` | 强驻留要求不得在无匹配时回退 |
| 租户归属 | 专属集群、共享集群 | 由服务端上下文计算，不接受模型伪造 |
| 健康状态 | 注册中心、主动健康检查、熔断状态 | 只说明可调用性，不证明数据等价 |
| 运行绑定 | `runId`、已选 `instanceId` | 多步流程可能需要同实例偏好或版本绑定 |

### 4. 只读故障转移也不是无条件的

仅当以下前提明确时，才建议只读工具自动换实例：

- 候选实例在租户与区域约束内；
- 业务允许读取副本，且定义了可接受的数据陈旧窗口；
- 失败分类适合重试，例如连接建立失败，而不是确定性的参数错误；
- 仍受 Run 级截止时间与重试预算约束；
- 路由决策和最终实例可观测。

若后续写操作依赖本次读取，还要携带数据版本、ETag 或业务版本号再次校验，避免用旧副本结果驱动新写入。

### 5. 有副作用工具的失败语义

建议将失败至少分成三类：

1. **调用前失败**：尚未向下游发送，可重新选实例；
2. **明确拒绝**：下游返回确定性业务拒绝，不应换实例绕过；
3. **结果未知**：请求可能已到达并执行，但响应丢失。此时禁止直接换实例重放，应以幂等键查询权威状态或进入对账。

如果业务没有跨实例共享的幂等记录、主备切换协议或权威状态查询，则“有备实例”不等于“可以安全故障转移”。

### 6. Java 示例的合适边界

文章可用一个 `OrderTools` 暴露稳定的 `queryOrder`，内部调用 `OrderInstanceRouter`：

- 从 `ToolContext` 读取可信租户和区域；
- 构造请求级路由约束；
- 让 `ServiceInstanceListSupplier` 或自定义过滤器给出候选实例；
- 排除 CircuitBreaker 为 `OPEN` 的实例；
- 无符合约束实例时抛出明确异常；
- 将 `serviceId`、`instanceId`、区域、路由原因写入低基数指标或结构化日志。

不要为展示“架构感”额外抽象大量一次性策略类。示例重点应是模型工具与实例路由的边界，以及读写失败语义。

## 常见误区

1. **把主备当两个工具**：模型被迫理解部署拓扑，工具描述重复且选择不可预测。
2. **把 `region` 放进模型参数并直接信任**：用户或模型可越过服务端数据边界。
3. **认为健康检查通过就数据等价**：健康只说明端点可用，不代表复制已追平。
4. **CircuitBreaker 打开就换实例重试写操作**：可能把一次结果未知扩大成重复写。
5. **使用 hint/zone 默认回退承载强约束**：官方默认实现可能在无匹配时返回全部实例，需要自定义失败关闭。
6. **把 CircuitBreaker 当并发限制**：官方明确它不限制并发，线程/并发隔离应另用 Bulkhead。

## 测试矩阵建议

1. 模型只收到一个稳定业务工具定义，不包含实例名；
2. 同租户、同区域、只读调用只选择符合约束的健康实例；
3. 强区域约束无匹配实例时失败，不跨区回退；
4. 强一致读不路由到只读副本；
5. CircuitBreaker 打开的实例不会被选择；
6. 只读调用在允许的失败类型下最多按预算换一次实例；
7. 参数校验失败不换实例；
8. 有副作用调用超时进入 `OUTCOME_UNKNOWN`，不自动换实例；
9. 共享幂等键存在时，重试仍返回同一业务结果；
10. 日志能关联 `runId`、`toolCallId`、`routeDecisionId` 和 `instanceId`，但不记录敏感参数。

## 适用与不适用场景

适合：一个业务工具背后有多实例、多区域、主从或专属租户集群；Agent 工具目录需要稳定；执行层能获得可信路由上下文。

不适合：多个下游其实具有不同业务语义、权限或结果契约。此时应暴露不同业务工具，让模型选择能力，而不是把差异藏进负载均衡。

## 建议文章标题

《AI Agent 工具实例路由入门：主备下游别让模型选，交给 Java 执行层》

## 文章主线建议

以订单查询 Agent 为场景：最初暴露 `queryOrderPrimary` 与 `queryOrderBackup`，模型偶尔选错区域、在主库健康时仍走旧副本。改造后只保留 `queryOrder`，Spring AI 负责稳定工具契约，Java 执行层结合可信 `ToolContext`、Spring Cloud LoadBalancer 和 Resilience4j 完成实例选择。最后重点解释为什么只读故障转移可以受控开启，而退款等副作用工具遇到超时必须进入结果未知对账，不能无条件换实例重试。
