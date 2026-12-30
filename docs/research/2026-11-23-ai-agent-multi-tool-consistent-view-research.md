# AI Agent 多工具一致性视图调研笔记

## 一、选题结论

建议文章题目：**《AI Agent 多工具一致性视图入门：订单、库存和支付都查对了，为什么结论仍可能是错的》**。

文章解决的工程问题是：Agent 为回答一个业务问题，先后调用订单、库存、支付等只读工具。每个工具单独返回的事实都可能正确，但它们来自不同时间点、不同数据版本或不同系统，组合后却可能形成一个现实中从未同时成立的状态。

本文应聚焦“多个只读观察如何形成可解释、可验证的一致性视图”，与已有文章保持以下边界：

- 不重复“过期事实防护”：后者主要处理读取后到写入前发生并发修改，本文处理多个读取结果在汇合时彼此不对齐。
- 不重复“多 Agent 结果仲裁”：后者处理多个 Agent 的候选结论冲突，本文处理同一个 Agent 从多个业务工具读取事实时的版本与时间语义。
- 不把分布式一致性包装成框架开箱能力：Spring AI 负责工具调用循环，业务快照、版本水位和一致性校验仍由应用及数据系统实现。

## 二、一手资料事实

### 1. Spring AI 的工具结果会进入下一轮模型上下文，但业务一致性由应用负责

Spring AI 官方 Tool Calling 文档说明：模型可以请求工具调用并给出参数，真正执行工具并把结果返回模型的是应用程序。当前文档中的 `ToolCallingAdvisor` 会把工具结果追加到会话历史，再把更新后的历史发回模型；循环持续到模型不再请求工具。工具结果默认通过 Jackson 转为模型可接收的字符串，也可以自定义 `ToolCallResultConverter`。

来源：

- [Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI ChatModel Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools/chatmodel-tool-calling.html)

可确认的边界：Spring AI 提供工具注册、解析、执行和循环机制，但官方文档没有宣称会自动把多个工具查询绑定到同一业务快照，也没有替应用校验不同结果的版本关系。

### 2. HTTP ETag 是单个资源表示的验证器，不是跨系统全局版本

RFC 9110 将 ETag 定义为所选资源表示的实体标签，可用于区分同一资源随时间或内容协商产生的多个表示。`If-Match` 使用强比较验证当前表示；条件不成立时，服务端不得执行请求，通常可以返回 `412 Precondition Failed`。

来源：

- [RFC 9110：Validator Fields](https://www.rfc-editor.org/rfc/rfc9110.html#name-validator-fields)
- [RFC 9110：ETag](https://www.rfc-editor.org/rfc/rfc9110.html#name-etag)
- [RFC 9110：If-Match](https://www.rfc-editor.org/rfc/rfc9110.html#name-if-match)

可确认的边界：ETag 能表达某个 HTTP 资源表示的版本，不能天然证明订单服务的 ETag 与库存服务的 ETag 属于同一个全局提交点。跨服务对齐需要业务侧共同的水位、事件位置、快照令牌或明确的弱一致性声明。

### 3. 数据库隔离级别决定同一事务内多次读取看见什么

PostgreSQL 官方文档说明：

- `READ COMMITTED` 下，每条语句只能看到该语句开始前已经提交的数据，因此同一事务内连续两次查询可能看到不同提交状态。
- `REPEATABLE READ` 下，事务内所有语句看到的是第一条非事务控制语句开始时建立的快照；并发事务随后提交的变化不会进入该事务的视图。
- `SERIALIZABLE` 还会检测无法对应某种串行执行顺序的读写模式，并可能以 `serialization_failure` 终止其中一个事务。

来源：

- [PostgreSQL 18 Transaction Isolation](https://www.postgresql.org/docs/18/transaction-iso.html)
- [PostgreSQL SET TRANSACTION](https://www.postgresql.org/docs/current/sql-set-transaction.html)

可确认的边界：同一数据库、同一事务管理器内可以利用隔离级别建立数据库快照语义；多个微服务、多个数据库或 HTTP 工具不会因为外层 Java 方法加了 `@Transactional` 就自动共享该快照。

### 4. “观察时间”也有不同语义，不能只返回一个模糊的 timestamp

PostgreSQL 官方文档区分：

- `transaction_timestamp()` / `CURRENT_TIMESTAMP`：事务开始时间；
- `statement_timestamp()`：当前语句开始时间；
- `clock_timestamp()`：函数实际调用时的当前时间，同一条语句内也会变化。

来源：

- [PostgreSQL Date/Time Functions](https://www.postgresql.org/docs/18/functions-datetime.html#FUNCTIONS-DATETIME-CURRENT)

可确认的边界：工具结果中的 `observedAt` 必须说明它是业务数据的生效时间、数据库快照时间、查询开始时间还是响应生成时间。仅有时间戳而没有语义，不能证明结果属于同一视图。

### 5. Spring 事务注解存在代理和资源边界

Spring Framework 官方文档说明，`@Transactional` 是事务元数据，需要对应运行时基础设施启用；默认代理模式只拦截经过代理的外部调用，自调用不会触发新的事务拦截。隔离级别默认是底层数据存储的默认值。

来源：

- [Spring Framework：Using @Transactional](https://docs.spring.io/spring-framework/reference/data-access/transaction/declarative/annotations.html)

可确认的边界：文章可以用同库 `REPEATABLE_READ` 示例说明一致性读取，但必须提示代理调用、底层数据库隔离语义以及事务管理器范围。不能写成“给 Agent 编排方法加一个注解即可让所有工具一致”。

## 三、工程推导

以下内容是基于上述机制做出的应用侧设计，不是 Spring AI 的开箱能力。

### 1. 为每个工具结果返回统一的观察信封

建议最小字段：

```java
public record Observation<T>(
        String source,
        String resourceId,
        String resourceVersion,
        Instant observedAt,
        String snapshotToken,
        T data
) {
}
```

字段语义：

| 字段 | 用途 | 注意事项 |
| --- | --- | --- |
| `source` | 标识订单、库存、支付等事实来源 | 不能用模型生成值，应由服务端写入 |
| `resourceVersion` | 资源级版本，例如数据库版本号或 ETag | 只能比较同一版本域内的值 |
| `observedAt` | 描述观察时间 | 必须定义时间来源与时钟语义 |
| `snapshotToken` | 标识同一查询批次或业务快照 | 只有后端真正支持时才返回，禁止伪造 |
| `data` | 业务载荷 | 只返回完成任务所需字段 |

### 2. 按能力选择三种一致性策略

1. **同库事务快照**：订单、库存、支付都在同一数据库且可由一个服务查询时，在一个只读事务内聚合读取；按业务风险选择并验证隔离级别。
2. **服务端业务快照**：多个服务共同支持 `asOf`、事件水位或快照令牌时，由编排层先取得令牌，再将其传给所有读取工具；任一工具无法满足令牌则整体失败或明确降级。
3. **受控弱一致性**：没有全局快照能力时，收集资源版本和观察时间，检查最大时间偏差与关键状态组合；超过业务阈值就重查、拒答或交给人工，不能静默拼接。

### 3. 对模型隐藏一致性判断权

模型适合解释已经通过校验的事实，不适合自己比较时间戳后决定“应该差不多”。建议由确定性的 Java 校验器输出：

- `CONSISTENT`：所有结果属于同一受支持快照；
- `ACCEPTABLE_SKEW`：仅满足业务定义的弱一致性窗口，回答必须带时间范围；
- `INCONSISTENT`：版本、快照令牌或关键状态冲突，禁止生成确定性业务结论；
- `UNKNOWN`：来源没有提供足够元数据，不能声称一致。

### 4. 不要把时间接近误当成业务一致

`observedAt` 相差 100 毫秒不代表两个系统处理了同一业务事件；时钟漂移、消息积压、异步投影延迟都会破坏这种推断。时间窗口只能作为业务认可的弱一致性策略，不能替代版本或水位。

### 5. 提交动作前仍需重新校验

即使只读 fan-in 已经形成一致视图，后续如果要执行退款、取消订单或库存调整，仍需在写入端使用期望版本、幂等键、权限和领域不变量重新校验。本文的一致性视图不能替代已有“过期事实防护”和写入并发控制。

## 四、适用与不适用场景

### 适用

- 订单、支付、库存、物流联合查询；
- 财务对账前的多来源事实汇总；
- Agent 基于多个只读工具生成运营判断或异常解释；
- 多个 CQRS 读模型存在不同投影延迟的系统。

### 不适合依靠弱一致性窗口

- 资金扣减、库存最终扣减等强一致写入；
- 法规或审计要求明确截止时点的报表；
- 来源没有版本、时间或水位元数据，却要求给出确定性结论；
- 通过一个超长分布式事务包住模型推理和网络调用。

## 五、示例设计建议

文章可采用“售后机器人判断订单是否可退款”场景：

1. 订单工具返回 `PAID` 与订单版本；
2. 支付工具返回 `REFUND_PENDING` 与支付事件水位；
3. 库存工具返回 `RESTOCKED`，但投影时间比其他来源晚；
4. 三个值分别都是真实值，但若不检查水位和时间语义，模型可能错误回答“可以再次退款”；
5. Java 编排层先校验观察信封，再决定把事实交给模型、重新查询还是返回“当前状态尚未收敛”。

代码建议包含：

- 带完整中文 Javadoc 的 `Observation<T>`；
- `ConsistencyDecision` 枚举；
- 一个线性表达的 `validate` 核心方法，不为简单逻辑拆分一次性辅助函数；
- 同库 `@Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)` 示例及边界说明；
- 跨服务弱一致性示例，阈值明确标记为业务配置，不给出通用默认值。

## 六、常见错误

1. 认为工具调用顺序等于事实发生顺序。
2. 只返回业务数据，不返回来源、版本和观察时间。
3. 把各服务互不相关的 `version=12` 当作同一全局版本。
4. 看到时间戳接近就宣称强一致。
5. 用 `@Transactional` 包住远程 HTTP 工具，误以为获得分布式快照。
6. 让模型自己判断版本是否兼容，并在 Prompt 中写“请谨慎”。
7. 检测到不一致后仍用最近结果兜底，向用户输出确定性结论。
8. 只检查读取一致性，执行副作用前不再校验。

## 七、测试与可观测建议

- 单元测试覆盖同快照、时间窗口内、超窗、缺版本、不同版本域和未知时间语义。
- 集成测试在两次工具读取之间插入并发更新，验证 `READ COMMITTED` 与 `REPEATABLE READ` 的差异。
- 契约测试确认每个工具稳定返回 `source`、版本语义和时间语义。
- 指标记录 `consistent_total`、`inconsistent_total`、`unknown_total`、重查次数和各来源观察偏差；标签只使用低基数的来源名与原因码。
- 日志记录资源标识时按业务敏感级别脱敏，不把完整工具结果写入日志。

## 八、需要明确的不确定性

- Spring AI API 仍在演进，文章代码应以项目实际依赖版本核对；当前官方文档展示的是当前参考线，不能把未来或预览能力写成所有版本都可用。
- PostgreSQL 的隔离语义不能直接推广到 MySQL、达梦或其他数据库；文章若使用 PostgreSQL 示例，应明确数据库限定，其他数据库需查对应官方文档并实测。
- “可接受时间偏差”没有通用数值，必须由业务风险、投影延迟分布和数据用途决定。
- 全局快照令牌属于应用或数据平台设计，Spring AI 与 HTTP ETag 都不会自动提供跨服务全局一致性。

## 九、建议文章结构

1. 背景：三个工具都没撒谎，结论为什么仍然错；
2. 核心概念：资源版本、观察时间、快照令牌、强一致与受控弱一致；
3. 与过期观测、多 Agent 仲裁的区别；
4. 适用与不适用场景；
5. 三种落地路径；
6. Java / Spring Boot / Spring AI 示例；
7. 常见坑；
8. 测试、可观测与实践建议；
9. 总结与参考资料。
