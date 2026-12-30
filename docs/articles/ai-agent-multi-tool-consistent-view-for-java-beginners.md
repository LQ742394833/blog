---
title: AI Agent 多工具一致性视图入门：订单、库存和支付都查对了，为什么结论仍可能是错的
description: 面向 Java 与 Spring Boot 初学者，讲清 Agent 汇总多个只读工具时的数据版本错位问题，以及如何用观察信封、快照令牌和确定性校验避免拼出不存在的业务状态。
date: 2026-11-23
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - 数据一致性
category: 工具调用与执行边界
domain: tool-calling-execution
level: L3-进阶
articleType: deep-dive
---

# AI Agent 多工具一致性视图入门：订单、库存和支付都查对了，为什么结论仍可能是错的

订单工具返回“已支付”，支付工具返回“退款处理中”，库存工具返回“已回库”。三个工具都没有查错，Agent 却回答“商品已回库，可以再次退款”。问题不在模型是否聪明，而在三个真实结果可能来自不同时间点，组合后形成了一个现实中从未同时成立的状态。

本文解决一个具体工程问题：**Spring Boot Agent 同时依赖多个只读工具时，怎样判断这些结果能否放在一起解释，并在状态尚未收敛时拒绝生成确定性结论。**

## 一、三个工具都没撒谎，结论为什么仍然错

以售后 Agent 判断订单能否退款为例：

1. 10:00:00，订单服务返回 `PAID`；
2. 10:00:01，退款流程启动，支付服务返回 `REFUND_PENDING`；
3. 10:00:02，库存读模型提前投影为 `RESTOCKED`；
4. Agent 把三项结果交给模型，请它判断下一步。

每次查询在自己的数据源中都可能正确，但它们并不一定描述同一个业务切面。工具按顺序调用，也不代表业务事件按这个顺序发生；响应到达得更晚，更不代表数据更新得更晚。

Spring AI 的 Tool Calling 负责让模型提出工具调用、由应用执行工具，再把结果放回后续模型上下文。这个循环不会自动让订单库、支付库和库存投影共享同一个快照。**跨工具的一致性仍是应用层和数据平台的责任。**

## 二、小白先理解四个核心概念

| 概念 | 回答的问题 | 常见载体 |
| --- | --- | --- |
| 资源版本 | 这一份资源是否已经变化 | 数据库版本号、ETag |
| 观察时间 | 这次结果对应哪个时间语义 | 查询开始时间、快照时间、业务生效时间 |
| 快照令牌 | 多个结果是否属于同一查询切面 | 事件水位、提交序号、平台快照 ID |
| 版本域 | 两个版本值能否直接比较 | 同一张表、同一事件流、同一资源表示 |

### 1. 相同数字不等于相同版本

订单的 `version=12` 和支付的 `version=12` 通常来自两个独立版本域，不能据此断言它们已经对齐。RFC 9110 中的 ETag 也是某个资源表示的验证器，不是跨服务的全局提交版本。

### 2. 一个 timestamp 还不够

`observedAt` 必须有明确语义：它究竟是数据库快照时间、SQL 开始时间、响应生成时间，还是业务状态生效时间？PostgreSQL 甚至明确区分事务开始时间、语句开始时间和实际时钟时间。只有时间值、没有时间语义，无法证明结果属于同一视图。

### 3. 时间接近不等于强一致

两个响应只差 100 毫秒，也可能分别读取了积压十分钟和刚刚更新的投影。时间窗口只能表达业务认可的弱一致性，不能替代事件水位或真正的快照能力。

## 三、适用场景与不适用场景

### 适合采用一致性视图校验

- 订单、支付、库存、物流的联合查询；
- Agent 汇总多个 CQRS 读模型并解释业务异常；
- 财务对账前，需要组合多个只读事实；
- 一个结论依赖多个微服务，但各服务投影延迟不同；
- 工具结果会驱动后续退款、取消、调拨等高风险建议。

### 不适合用弱一致性窗口解决

- 资金扣减、最终库存扣减等强一致写入；
- 法规或审计要求明确截止时点的报表；
- 来源不提供版本、时间或水位，却要求确定结论；
- 试图用一个跨模型调用和远程 HTTP 的长事务获得全局一致性。

一致性视图也不能替代写入并发控制。即使读取结果已经对齐，真正执行退款前仍要校验期望版本、权限、幂等键和领域不变量。

## 四、先让工具返回“观察信封”

不要只返回 `OrderDto`。工具结果还应携带服务端可信的来源、版本和观察语义。下面使用 Java 8 普通类，避免依赖更高版本的 `record`：

```java
import java.time.Instant;

/**
 * Agent 工具返回的业务观察信封。
 *
 * <p>适用于多个只读工具结果需要进行版本和时间一致性校验的场景。
 * 来源、版本与快照令牌必须由服务端生成，不能由模型填写。</p>
 *
 * @param <T> 工具返回的业务数据类型
 */
public final class Observation<T> {

    private final String source;
    private final String resourceId;
    private final String versionDomain;
    private final String resourceVersion;
    private final Instant observedAt;
    private final String timeSemantics;
    private final String snapshotToken;
    private final T data;

    /**
     * 创建一条带一致性元数据的业务观察。
     *
     * @param source 事实来源，例如 order-service
     * @param resourceId 资源标识
     * @param versionDomain 版本所属的可比较范围
     * @param resourceVersion 资源版本
     * @param observedAt 观察时间
     * @param timeSemantics 观察时间的明确语义
     * @param snapshotToken 跨来源共享的快照令牌，不支持时传入 null
     * @param data 完成当前任务所需的最小业务数据
     */
    public Observation(String source, String resourceId, String versionDomain,
            String resourceVersion, Instant observedAt, String timeSemantics,
            String snapshotToken, T data) {
        this.source = source;
        this.resourceId = resourceId;
        this.versionDomain = versionDomain;
        this.resourceVersion = resourceVersion;
        this.observedAt = observedAt;
        this.timeSemantics = timeSemantics;
        this.snapshotToken = snapshotToken;
        this.data = data;
    }

    public String getSource() { return source; }
    public String getResourceId() { return resourceId; }
    public String getVersionDomain() { return versionDomain; }
    public String getResourceVersion() { return resourceVersion; }
    public Instant getObservedAt() { return observedAt; }
    public String getTimeSemantics() { return timeSemantics; }
    public String getSnapshotToken() { return snapshotToken; }
    public T getData() { return data; }
}
```

这里的 `snapshotToken` 只有后端真正支持共同水位时才有意义。不要为了让字段“看起来完整”，拿请求 ID、当前时间或随机 UUID 冒充快照令牌。

## 五、三种工程落地路径

### 路径一：同库事务快照

如果多个事实都在同一数据库，并且能由一个聚合服务读取，可以在一个只读事务中建立数据库快照：

```java
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 在同一 PostgreSQL 事务快照中读取退款判断所需事实。
 *
 * @param orderId 订单标识
 * @return 同一数据库快照内的退款事实集合
 */
@Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
public RefundFacts loadRefundFacts(Long orderId) {
    Order order = orderRepository.findById(orderId)
            .orElseThrow(() -> new IllegalArgumentException("订单不存在"));
    Payment payment = paymentRepository.findByOrderId(orderId);
    Inventory inventory = inventoryRepository.findByOrderId(orderId);

    // MAIN：模型调用不应放进数据库事务，先完成确定性的同快照读取再结束事务。
    return new RefundFacts(order, payment, inventory);
}
```

PostgreSQL 的 `READ COMMITTED` 通常按语句建立视图，同一事务内连续查询仍可能看到不同提交状态；`REPEATABLE READ` 才会让事务内查询基于同一快照。这个结论不能直接套用到 MySQL、达梦等数据库，必须查对应数据库文档并实测。

还要注意两个边界：Spring 默认代理模式下的自调用不会经过事务拦截；一个本地事务管理器也不会让远程 HTTP 服务共享数据库快照。

### 路径二：服务端业务快照

多个服务如果共同支持 `asOf`、事件水位或快照令牌，编排层可以先取得令牌，再把它传给所有读取工具：

```text
snapshotToken = snapshotService.open("refund-check", orderId)

order     = orderTool.query(orderId, snapshotToken)
payment   = paymentTool.query(orderId, snapshotToken)
inventory = inventoryTool.query(orderId, snapshotToken)
```

任何来源无法满足该令牌时，都应返回明确失败或进入业务批准的降级路径，不能静默改成“查最新数据”。这种令牌属于应用或数据平台能力，不是 Spring AI 或 HTTP ETag 自动提供的功能。

### 路径三：受控弱一致性

现实中经常没有全局快照。此时可以收集版本和观察时间，执行确定性校验：

```java
/**
 * 多工具观察结果的一致性判定。
 */
public enum ConsistencyDecision {
    CONSISTENT,
    ACCEPTABLE_SKEW,
    INCONSISTENT,
    UNKNOWN
}
```

- `CONSISTENT`：所有来源都证明属于同一受支持快照；
- `ACCEPTABLE_SKEW`：只满足业务定义的弱一致性窗口，回答必须标注时间范围；
- `INCONSISTENT`：快照、水位或关键状态冲突，禁止确定性作答；
- `UNKNOWN`：元数据不足，不能声称一致。

弱一致性窗口不能凭经验写死成“5 秒”。它应来自业务风险、线上投影延迟分布和数据用途，并作为可审查的业务配置管理。

## 六、在模型调用前完成确定性校验

模型适合解释通过校验的事实，不适合自己比较时间戳后猜“应该差不多”。编排流程应是：

```text
用户问题
  → 调用多个只读工具
  → Java 校验版本、水位、时间语义与关键状态
      ├─ CONSISTENT：把已验证事实交给模型解释
      ├─ ACCEPTABLE_SKEW：带时间范围生成有限结论
      ├─ INCONSISTENT：重查或转人工
      └─ UNKNOWN：明确告知证据不足
```

例如，同一批结果都带有快照令牌时，应要求令牌完全一致；有来源不支持快照时，就不能把结果标为 `CONSISTENT`。如果采用时间窗口，还要先确认各来源的 `timeSemantics` 一致，并针对业务禁止组合进行校验。

检测到不一致后，不要自动挑“最新的一条”继续回答。最新响应可能携带最旧投影，最近时间也可能只是响应生成时间。正确动作只有重查、降低结论强度、等待收敛或转人工。

## 七、与两个相邻问题的边界

### 1. 与过期事实防护的区别

过期事实关注“读取之后、写入之前，数据是否又变了”；多工具一致性关注“多次读取在汇合时，是否本来就在描述同一个业务切面”。前者常用期望版本和条件写，后者需要快照、水位或受控弱一致性校验。

### 2. 与多 Agent 仲裁的区别

多 Agent 仲裁处理多个 Agent 候选结论的冲突；本文处理同一个 Agent 从多个业务工具读取事实时的版本错位。给结论投票，无法修复底层事实不一致。

## 八、常见坑

### 1. 把工具调用顺序当成事实顺序

调用顺序只代表编排顺序，不代表各数据源的事件发生和投影顺序。

### 2. 只返回业务字段

没有来源、版本和时间语义，应用就无法证明多个结果可以组合。

### 3. 比较不同版本域的数字

不同服务的 `version=12` 没有天然可比性。必须同时知道版本域。

### 4. 用 `@Transactional` 包住远程工具

本地事务注解不能把多个数据库和 HTTP 服务变成分布式快照，还会让模型与网络等待占用事务资源。

### 5. 让模型判断是否一致

Prompt 中写“请谨慎比较时间”无法替代可测试的 Java 规则。模型只能消费校验后的事实。

### 6. 不一致时返回默认结论

用“最新结果”兜底会把系统不确定性伪装成业务确定性。应让问题尽早暴露。

### 7. 读取一致后直接执行写操作

写入前仍要重新检查版本、授权、幂等和领域约束，防止观察完成后的并发变化。

## 九、测试与可观测建议

测试至少覆盖：

1. 所有来源具有相同快照令牌；
2. 观察时间在业务窗口内和窗口外；
3. 某个来源缺少版本或时间语义；
4. 数字相同但版本域不同；
5. 关键业务状态组合互相冲突；
6. 两次读取之间插入并发更新；
7. 重查后收敛与持续不收敛两种结果。

生产环境建议记录：

- `agent.consistency.consistent`：一致视图次数；
- `agent.consistency.inconsistent`：不一致次数及低基数原因码；
- `agent.consistency.unknown`：元数据不足次数；
- `agent.consistency.requery`：重新查询次数；
- 各来源观察时间偏差和投影水位差。

日志中不要记录完整订单、支付信息和工具返回值。资源标识应按敏感等级脱敏，指标标签只使用来源名、决定类型和原因码等低基数字段。

## 十、实践清单

1. 画出一个业务结论依赖的全部工具和数据源；
2. 为每个工具定义来源、资源版本、版本域和观察时间语义；
3. 能同库聚合时，使用经过验证的只读事务快照；
4. 有平台快照能力时，让所有工具共同消费真实快照令牌；
5. 只能弱一致时，由业务定义允许偏差和禁止状态组合；
6. 在模型调用前用确定性代码输出一致性决定；
7. 对不一致和未知结果执行重查、拒答或人工处理；
8. 不把模型调用和远程工具放进长数据库事务；
9. 写操作前重新校验期望版本、权限、幂等和领域不变量；
10. 用并发更新和投影延迟测试最坏情况。

## 十一、总结

多工具 Agent 的危险不只是假数据。更隐蔽的错误是：**每个事实都是真的，但它们不属于同一个现实切面。**

工程上应把工具结果从裸业务数据升级为带来源、版本和时间语义的观察信封，优先使用同库事务快照或真实业务快照；只能弱一致时，由 Java 代码执行明确、可测试的校验。模型负责解释已经验证的事实，不能负责发明一致性。

## 参考资料

- [Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI ChatModel Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools/chatmodel-tool-calling.html)
- [RFC 9110：Validator Fields](https://www.rfc-editor.org/rfc/rfc9110.html#name-validator-fields)
- [RFC 9110：ETag](https://www.rfc-editor.org/rfc/rfc9110.html#name-etag)
- [RFC 9110：If-Match](https://www.rfc-editor.org/rfc/rfc9110.html#name-if-match)
- [PostgreSQL 18：Transaction Isolation](https://www.postgresql.org/docs/18/transaction-iso.html)
- [PostgreSQL：SET TRANSACTION](https://www.postgresql.org/docs/current/sql-set-transaction.html)
- [PostgreSQL 18：Date/Time Functions](https://www.postgresql.org/docs/18/functions-datetime.html#FUNCTIONS-DATETIME-CURRENT)
- [Spring Framework：Using @Transactional](https://docs.spring.io/spring-framework/reference/data-access/transaction/declarative/annotations.html)
