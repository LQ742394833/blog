---
title: AI Agent 并行工具结果合并入门：别让返回先后顺序改变最终结论
description: 面向 Java / Spring Boot 开发者，讲清 Agent 并行调用多个工具时如何关联、排序、降级和审计结果。
date: 2026-10-18
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - CompletableFuture
category: 工具调用与执行边界
domain: tool-calling-execution
level: L3-进阶
articleType: deep-dive
---

# AI Agent 并行工具结果合并入门：别让返回先后顺序改变最终结论

当 Agent 需要同时查询订单、库存和物流时，把三个工具串行调用当然容易理解，但延迟会随着工具数量相加。于是很多实现会改成并行调用：谁先返回就先放进列表，全部完成后交给模型总结。

问题在于：**并行完成顺序不是业务顺序**。网络抖动、下游负载和重试都会改变返回先后。如果聚合代码把这个偶然顺序直接交给模型，最终答案可能因为一次延迟变化而不同；如果某个工具超时后仍被当成“没有数据”，模型还可能给出看似完整、实际缺证据的结论。

本文用一个“订单异常概览”场景，说明如何让并行工具结果具备稳定的关联键、确定性的排序、明确的部分失败语义和可审计的合并边界。

## 一、先理解 Agent 中的两层职责

Spring AI 官方文档把工具调用描述为一个循环：模型提出工具调用请求，应用找到并执行对应工具，再把工具结果交回模型。真正执行工具和控制执行边界的是应用，而不是模型本身。

因此，本文把流程拆成两层：

```text
模型决定需要哪些信息
  -> 应用生成固定的并行任务清单
  -> 应用并行执行工具
  -> 应用按业务规则合并结果
  -> 模型只消费结构化、带状态的观察结果
```

模型可以决定“查订单、库存和物流”，但不应该决定结果如何按网络完成时间排序，也不应该把超时误认为空结果。

## 二、什么时候适合并行，什么时候不要并行

### 适合并行

- 多个工具只读，并且互相没有前置依赖。
- 工具结果可以通过稳定的业务键关联，例如订单号、商品号或用户号。
- 业务可以接受“部分结果”或有清晰的失败处理策略。
- 需要降低总延迟，并且下游已经有独立的限流和容量保护。

### 不适合并行

- 后一个工具必须使用前一个工具刚提交的结果。
- 多个工具会写同一业务对象，且没有明确的锁、幂等或补偿设计。
- 结果缺少关联键，只能靠数组位置猜测对应关系。
- 任意一个缺失结果都会让结论不成立，却没有失败即终止的规则。

并行不是“把 `for` 换成 `CompletableFuture`”这么简单，它改变了完成顺序、异常传播和资源占用方式。

## 三、先定义稳定的结果契约

不要直接把三个工具的原始返回对象塞进 `List<Object>`。先为每个并行分支定义统一的观察结果：

```java
/**
 * 表示一次并行工具查询的结构化观察结果。
 *
 * <p>该对象保留业务关联键、来源工具和执行状态，防止调用完成顺序
 * 被误当成业务排序，也防止超时被错误解释为空数据。</p>
 */
public final class ToolObservation<T> {
    private final String orderId;
    private final String source;
    private final ObservationStatus status;
    private final T data;
    private final String errorCode;
    private final long completedAtEpochMilli;

    public ToolObservation(String orderId, String source, ObservationStatus status,
                           T data, String errorCode, long completedAtEpochMilli) {
        this.orderId = orderId;
        this.source = source;
        this.status = status;
        this.data = data;
        this.errorCode = errorCode;
        this.completedAtEpochMilli = completedAtEpochMilli;
    }

    public String getOrderId() { return orderId; }
    public String getSource() { return source; }
    public ObservationStatus getStatus() { return status; }
    public T getData() { return data; }
    public String getErrorCode() { return errorCode; }
    public long getCompletedAtEpochMilli() { return completedAtEpochMilli; }
}

/**
 * 工具观察结果的执行状态。
 */
public enum ObservationStatus {
    SUCCESS,
    TIMEOUT,
    FAILED,
    CANCELLED
}
```

这里有三个关键点：

1. `orderId` 是业务关联键，不能用列表下标代替。
2. `source` 说明数据来自哪个工具，便于审计和排查。
3. `status` 区分成功、超时和失败；缺失数据必须有原因，不能静默变成空对象。

`completedAtEpochMilli` 可以用于诊断，但不要拿它作为业务展示顺序。完成时间是运行事实，不是业务排序规则。

## 四、Java 中实现确定性并行合并

下面示例使用 Java 8 可用的 `CompletableFuture` 并行查询三个只读工具。超时应由 HTTP 客户端、RPC 客户端或工具服务自身设置，并转换成 `TIMEOUT` 观察结果；不要把具体客户端的超时 API 误当成 Spring AI 固定 API。示例中的工具服务是业务代码，Spring AI 版本升级时，工具注册和 Advisor 组合方式应以对应版本官方文档为准。

```java
/**
 * 负责并行收集订单概览所需的只读信息，并按固定规则形成模型可消费的观察结果。
 *
 * <p>该服务不负责让模型决定排序，也不把超时伪装成成功结果。</p>
 */
@Service
public class OrderOverviewCollector {

    private final OrderQueryService orderQueryService;
    private final InventoryQueryService inventoryQueryService;
    private final LogisticsQueryService logisticsQueryService;
    private final Executor agentToolExecutor;

    /**
     * 并行收集订单、库存和物流信息。
     *
     * @param orderId 待分析的订单号
     * @return 按固定来源顺序排列的观察结果；结果状态保留成功或失败原因
     */
    public List<ToolObservation<?>> collect(String orderId) {
        CompletableFuture<ToolObservation<?>> order = CompletableFuture
            .supplyAsync(() -> success(orderId, "order", orderQueryService.query(orderId)), agentToolExecutor)
            .exceptionally(error -> failure(orderId, "order", error));

        CompletableFuture<ToolObservation<?>> inventory = CompletableFuture
            .supplyAsync(() -> success(orderId, "inventory", inventoryQueryService.query(orderId)), agentToolExecutor)
            .exceptionally(error -> failure(orderId, "inventory", error));

        CompletableFuture<ToolObservation<?>> logistics = CompletableFuture
            .supplyAsync(() -> success(orderId, "logistics", logisticsQueryService.query(orderId)), agentToolExecutor)
            .exceptionally(error -> failure(orderId, "logistics", error));

        CompletableFuture.allOf(order, inventory, logistics).join();

        // MAIN：固定业务顺序合并，绝不按 CompletableFuture 的完成先后拼接结果。
        return Arrays.asList(order.join(), inventory.join(), logistics.join());
    }
}
```

示例中的 `List.of(order.join(), inventory.join(), logistics.join())` 表达了一个重要契约：订单、库存、物流的顺序由代码定义，而不是由线程调度决定。生产代码还应把工具超时、异常和取消接入统一的日志、指标和链路追踪。

## 五、部分失败不能直接等于“没有问题”

假设库存查询超时：

| 工具 | 状态 | 模型可以得出的结论 |
| --- | --- | --- |
| 订单 | SUCCESS | 可以使用订单状态 |
| 库存 | TIMEOUT | 不能声称库存充足或不足 |
| 物流 | SUCCESS | 可以使用物流状态 |

应用层应将这种结果序列化成带状态的结构，而不是：

```json
{
  "order": {"status": "PAID"},
  "inventory": {},
  "logistics": {"status": "DELIVERING"}
}
```

空对象会让模型很难区分“确实没有字段”和“工具根本没有返回”。更明确的结构应该类似：

```json
{
  "orderId": "O-1001",
  "observations": [
    {"source": "order", "status": "SUCCESS", "data": {"status": "PAID"}},
    {"source": "inventory", "status": "TIMEOUT", "errorCode": "TOOL_TIMEOUT"},
    {"source": "logistics", "status": "SUCCESS", "data": {"status": "DELIVERING"}}
  ],
  "completion": "PARTIAL"
}
```

然后在系统提示中明确要求：只根据 `SUCCESS` 数据陈述事实；遇到 `TIMEOUT` 或 `FAILED`，说明信息不可用，并决定是给出部分结论、重新规划，还是请求用户稍后重试。

## 六、与 Spring AI Tool Calling 的边界

Spring AI 提供工具定义、工具请求解析和工具执行相关抽象，`ChatClient` 或工具调用 Advisor 可以帮助应用驱动工具调用循环。但“多个工具是否并行”“并行结果如何关联”“部分失败是否允许继续”仍然属于应用的业务编排策略。

推荐把边界画成这样：

- **模型层**：提出需要哪些信息，或根据结构化观察结果继续规划。
- **编排层**：决定是否并行、设置超时、限制并发、固定合并顺序。
- **工具层**：执行单个业务查询，返回可识别的成功或失败结果。
- **业务验收层**：判断信息是否足够支持最终结论，必要时拒答或转人工。

不要因为模型一次返回了多个 tool call，就默认所有调用都可以安全并行。先由应用根据工具元数据和业务依赖图做准入判断。

## 七、常见坑

### 1. 使用返回时间排序

这会让同一个输入在不同网络条件下产生不同上下文顺序。除非业务本身就是时间线，否则应使用固定来源顺序或明确的业务排序字段。

### 2. 用 `allOf` 判断“全部成功”

`CompletableFuture.allOf` 只表示这些 Future 都完成，不表示每个工具都成功。成功与否必须读取每个观察结果的 `status`。

### 3. 用异常兜底返回空对象

空对象会掩盖工具失败。应返回显式失败状态，并让上层根据业务规则决定继续、重试或终止。

### 4. 没有限制并发数量

一次 Agent 运行可能触发多组并行工具。如果每个请求都无限扩张并发度，应用线程池和下游连接池会先被耗尽。需要在运行级、租户级和工具级设置并发上限。

### 5. 合并后不保留来源信息

把多个结果压扁成一段字符串后，后续很难知道哪句话来自哪个工具，也无法判断某个结论是否建立在失败数据上。至少保留来源、状态、时间和关联键。

## 八、实践建议

1. 先为每个并行分支定义业务关联键，再设计聚合对象。
2. 使用固定来源顺序或业务字段排序，禁止使用完成顺序作为隐式规则。
3. 将成功、超时、失败和取消分别建模，禁止静默转成空值。
4. 把“部分结果能否回答”写成确定性业务规则，不要完全交给模型猜。
5. 为每次并行批次记录运行号、订单号、工具名、状态、耗时和错误码。
6. 对合并器做重复执行测试：固定输入和固定工具结果时，输出顺序必须稳定。
7. 如果工具之间有写入依赖，回到串行状态机、事务边界或补偿流程，不要硬套并行模式。

## 总结

并行工具调用解决的是延迟问题，却引入了完成顺序、部分失败和资源竞争问题。可靠的 Agent 不会把“谁先返回”当成“谁更重要”，而是由应用层完成以下工作：

- 用业务键关联结果；
- 用固定规则确定顺序；
- 用显式状态表达失败和不完整；
- 在交给模型前完成可回答性判断；
- 为每个结果保留来源和审计信息。

这样，模型负责理解和规划，Java 编排层负责确定性，业务规则负责最终边界。Agent 的智能性可以有波动，但结果合并的契约不应该随网络抖动改变。

## 参考资料

- [Spring AI Tool Calling 官方文档](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI ToolCallingAdvisor 官方文档](https://docs.spring.io/spring-ai/reference/api/tools/tool-calling-advisor.html)
- [Java CompletableFuture 官方 API 文档](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/concurrent/CompletableFuture.html)
- [Java ExecutorService 官方 API 文档](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/concurrent/ExecutorService.html)
