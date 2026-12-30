---
title: AI Agent 工具舱壁隔离入门：别让一个慢工具占满整个应用线程
description: 面向 Java 与 Spring Boot 初学者，讲清 AI Agent 工具调用中的舱壁模式、有界线程池、快速拒绝、超时协同与监控落地。
date: 2026-10-31
tags:
  - AI Agent
  - Tool Calling
  - Spring AI
  - Resilience4j
  - Java
category: 工具调用与执行边界
domain: tool-calling-execution
level: L3-进阶
articleType: deep-dive
---

# AI Agent 工具舱壁隔离入门：别让一个慢工具占满整个应用线程

一个 AI Agent 往往会同时接入订单查询、网页搜索、文件解析和报表生成等工具。它们看起来都只是 Java 方法，但背后的资源特征完全不同：订单查询占数据库连接，网页搜索等待外部网络，文件解析消耗 CPU 和内存，报表生成可能持续几十秒。

如果这些工具共用 Web 请求线程或同一个无界线程池，一个下游变慢就可能把线程、队列和连接池一起占满。此时不只是这个工具失败，连原本健康的普通接口和其他工具也会排队。这类故障要用**舱壁隔离（Bulkhead）**限制影响范围。

本文面向有 Java / Spring Boot 基础、刚接触 AI 工程化的读者，讲清舱壁解决什么问题、怎样为工具划分资源池，以及它为什么不能替代超时、限流和熔断。

> 版本说明：本文以 Spring AI 2.0.2 官方文档描述的 Tool Calling 架构为基线。Spring AI 负责工具定义、分派和调用循环，但工具内部如何隔离线程、连接及下游资源，仍由应用负责。示例使用 JDK 标准并发 API 表达核心思路，不依赖特定 Resilience4j 版本。

## 一、背景：工具调用为什么更容易放大资源竞争

普通 REST 接口通常对应一条相对固定的调用路径，而 Agent 的路径由模型动态决定。一次用户请求可能出现：

1. 模型先调用订单查询；
2. 根据结果并行调用物流与退款规则工具；
3. 某个结果不完整，模型再次调用搜索工具；
4. 最后再请求模型汇总答案。

Spring AI 的 `ToolCallingAdvisor` 会把模型请求的工具交给 `ToolCallingManager` 执行，并把结果放回对话，直到模型不再请求工具。工具循环很方便，但也意味着一次入口请求可能触发多次甚至并行的下游调用。

假设网页搜索平均 800 毫秒，故障时需要 30 秒才返回。若 100 个 Agent 请求同时选择它，而且工具直接占用服务线程，那么这些线程会长期等待。之后进入的订单查询即使只需 50 毫秒，也可能因为没有可用线程而超时。

问题不在于“搜索工具太慢”这么简单，而在于：**慢工具与健康能力共享了同一份有限资源。**

## 二、小白先理解：什么是舱壁模式

轮船会把船体分成多个水密舱。某个舱进水时，隔板阻止水淹没整艘船。软件中的舱壁模式也是同样的思路：

- 给某类调用设置独立的并发上限；
- 必要时为它配置独立线程池和有限队列；
- 容量耗尽后立即拒绝，而不是无限排队；
- 让故障尽量停留在该工具内部。

Resilience4j 官方提供两种 Bulkhead 实现：

| 实现 | 核心机制 | 适合场景 | 主要边界 |
| --- | --- | --- | --- |
| `SemaphoreBulkhead` | 信号量限制同时进入的调用数 | 已有合适线程模型，只需限制并发 | 调用仍在当前线程执行，不能隔离线程占用 |
| `FixedThreadPoolBulkhead` | 固定线程池 + 有界队列 | 阻塞式远程调用，需要独立执行资源 | 需要明确线程数、队列长度和拒绝策略 |

舱壁的目标不是让失败消失，而是让系统在局部过载时**有边界地失败**。

## 三、舱壁、超时、限流和熔断有什么区别

这四个概念经常被混在一起：

| 机制 | 回答的问题 | 典型控制对象 |
| --- | --- | --- |
| 舱壁 | 这个依赖最多能占用我多少并发资源 | 并发许可、线程、队列 |
| 超时 | 单次调用最多允许等多久 | 响应时间、任务截止时间 |
| 限流 | 单位时间最多接受多少请求 | QPS、令牌、租户配额 |
| 熔断 | 依赖持续失败时是否暂时停止尝试 | 失败率、慢调用率、半开探测 |

它们应协同使用。例如：搜索工具最多允许 8 个并发调用，单次最多等待 3 秒；若过去一段时间持续超时，再由熔断器暂时阻止新调用。仅有超时并不能限制同一时刻已经堆积了多少任务，仅有熔断也不能保证故障被识别前不会占满线程。

## 四、适用场景与不适用场景

### 适用场景

- Agent 同时暴露多个资源特征差异明显的工具；
- 某个工具调用第三方 HTTP 服务，延迟和可用性不可控；
- 文件解析、代码执行或报表生成会大量消耗 CPU、内存或线程；
- 多租户共享 Agent 服务，需要限制单类任务的故障半径；
- 工具可能被模型在一轮中重复或并行调用。

### 不适用场景

- 只有一个低并发、纯内存且耗时稳定的简单工具；
- 想用舱壁替代下游超时：进入线程池的任务仍可能永久阻塞；
- 想用线程池隔离解决数据库连接耗尽：数据库连接池也必须单独定容；
- 工具执行的是不可安全中止的写操作，却希望靠超时自动撤销它；
- 还没有测量工具延迟与并发量，就随意为每个方法创建一个线程池。

## 五、先按资源类型划分工具舱壁

不要机械地“一个工具一个线程池”。更实用的划分依据是资源与故障域：

```text
Agent 请求
├── 数据库查询舱壁：订单、库存、客户资料
├── 外部 HTTP 舱壁：搜索、天气、物流
├── CPU 任务舱壁：文档解析、图片处理
└── 高成本任务入口：报表、批量分析（转异步任务）
```

同一舱壁内的工具应具有相近资源特征，并且你愿意让它们共享容量。高成本、长时间任务通常不应该一直占用在线 Agent 调用链，而应提交到异步任务系统，再通过任务状态查询或事件通知完成后续流程。

## 六、Spring Boot 工程落地示例

下面用独立、有界的 `ThreadPoolExecutor` 隔离外部搜索工具。示例直接展示主流程，没有额外抽取一次性包装方法。

### 1. 配置有界执行器

```java
/**
 * AI 工具执行器配置。
 *
 * <p>适用于阻塞式外部 HTTP 工具。核心协作对象包括工具服务、
 * 下游 HTTP 客户端和应用关闭生命周期。</p>
 */
@Configuration
public class AiToolExecutorConfiguration {

    /**
     * 创建外部搜索工具专用执行器。
     *
     * @return 固定线程数、有限队列且支持快速拒绝的执行器
     */
    @Bean(destroyMethod = "shutdown")
    public ExecutorService externalSearchToolExecutor() {
        // MAIN：线程数限制并发占用，有限队列限制等待任务数量。
        return new ThreadPoolExecutor(
                8,
                8,
                0L,
                TimeUnit.MILLISECONDS,
                new ArrayBlockingQueue<>(16),
                new ThreadPoolExecutor.AbortPolicy());
    }
}
```

这里选择 `AbortPolicy`，容量耗尽时抛出 `RejectedExecutionException`。这比无界队列更诚实：系统已经没有能力及时处理新搜索，应该快速返回明确的“工具繁忙”，而不是让请求在队列中等待到上游超时。

线程数 `8` 和队列长度 `16` 只是示例，不是通用答案。真实值应根据以下数据确定：

- 下游允许的并发连接数和 QPS；
- 工具延迟分位数，而不只是平均值；
- 应用实例数与扩容上限；
- HTTP 连接池、数据库连接池等下游容量；
- 可接受的排队时间和拒绝比例。

### 2. 在 Spring AI 工具中执行隔离

```java
/**
 * 外部知识搜索工具。
 *
 * <p>向模型提供受控的实时资料检索能力，并通过专用执行器限制慢搜索
 * 对其他工具和普通 Web 请求的影响。</p>
 */
@Component
public class ExternalSearchTools {

    private final ExecutorService externalSearchToolExecutor;
    private final SearchClient searchClient;

    public ExternalSearchTools(
            @Qualifier("externalSearchToolExecutor") ExecutorService externalSearchToolExecutor,
            SearchClient searchClient) {
        this.externalSearchToolExecutor = externalSearchToolExecutor;
        this.searchClient = searchClient;
    }

    /**
     * 查询外部知识源。
     *
     * @param keyword 用户问题中需要检索的关键词
     * @return 可交给模型继续总结的搜索结果
     */
    @Tool(description = "查询外部知识源；仅在本地知识不足且问题需要实时资料时使用")
    public SearchResult search(String keyword) {
        try {
            Future<SearchResult> future = externalSearchToolExecutor.submit(
                    () -> searchClient.search(keyword));

            // MAIN：舱壁限制并发，超时限制单次占用时间，两者职责不同。
            return future.get(3, TimeUnit.SECONDS);
        } catch (RejectedExecutionException exception) {
            throw new ToolCapacityExceededException("外部搜索工具繁忙，请稍后重试", exception);
        } catch (TimeoutException exception) {
            throw new ToolExecutionTimeoutException("外部搜索工具执行超时", exception);
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
            throw new ToolExecutionInterruptedException("外部搜索工具执行被中断", exception);
        } catch (ExecutionException exception) {
            throw new ToolExecutionFailedException("外部搜索工具执行失败", exception.getCause());
        }
    }
}
```

示例强调边界，不代表只调用 `Future.cancel(true)` 就一定能停止底层 HTTP 请求。真正的超时必须同时配置在 HTTP 客户端，包括连接、读取和整体调用截止时间；底层库若不响应线程中断，任务仍可能继续占用舱壁线程。

Spring AI 官方文档还指出，`@Tool` 方法不支持把 `CompletableFuture`、`Future`、`Mono` 或 `Flux` 直接作为模型可序列化的参数或返回值。因此，即使内部使用异步执行器，工具对模型暴露的契约仍应返回明确的业务结果。

### 3. 不要把内部异常原样交给模型

容量耗尽是系统状态，不是模型通过“换一个关键词”就一定能修复的业务错误。应由应用把异常映射为稳定、最小化的工具错误契约，例如：

```json
{
  "status": "TEMPORARILY_UNAVAILABLE",
  "message": "外部搜索工具当前繁忙",
  "retryable": true
}
```

不要把线程池大小、内部类名、下游地址或完整堆栈交给模型。是否允许模型重试，还要同时受工具调用次数、整轮截止时间和重试退避约束，不能让“可重试”变成无限循环。

## 七、信号量舱壁什么时候更合适

如果调用已经运行在受控线程模型中，只需要限制某个下游的并发数，可以使用信号量：

```java
private final Semaphore inventoryPermits = new Semaphore(12);

/**
 * 查询库存并限制同时访问库存服务的调用数。
 *
 * @param sku 商品编码
 * @return 当前库存结果
 */
@Tool(description = "查询指定商品的实时库存")
public InventoryResult queryInventory(String sku) {
    if (!inventoryPermits.tryAcquire()) {
        throw new ToolCapacityExceededException("库存查询工具繁忙");
    }

    try {
        return inventoryClient.query(sku);
    } finally {
        // MAIN：无论成功或异常都必须释放许可，避免容量永久泄漏。
        inventoryPermits.release();
    }
}
```

信号量不会把调用切换到另一组线程，所以它能限制同时访问下游的数量，却不能保护当前调用线程不被慢依赖占住。选择时要先明确你要隔离的是“并发许可”还是“执行线程”。

## 八、队列为什么必须有界

无界队列会把过载从“立即拒绝”改成“越来越晚地失败”：

1. 请求进入速度持续高于处理速度；
2. 队列不断增长；
3. 等待时间超过 Agent 或 HTTP 总超时；
4. 即使调用方已经放弃，队列中的旧任务仍可能执行；
5. 内存、线程和下游连接继续被消耗。

有界队列让容量可计算。一个固定线程池的最大在途任务可粗略理解为：

```text
最大在途任务数 = 正在执行的线程数 + 队列容量
```

但这不是吞吐量公式。吞吐仍取决于任务耗时、下游容量和实例数量。队列越大也不代表越可靠，它只是允许更多请求等待。

## 九、必须监控哪些指标

Spring AI 会为工具调用记录 `spring.ai.tool` Observation，包括工具名、执行时长和追踪上下文。工具参数与结果默认不导出，因为可能包含敏感信息。

在此基础上，舱壁至少还应观测：

| 指标 | 用途 |
| --- | --- |
| 活跃线程数 / 已用许可数 | 判断并发容量是否经常打满 |
| 队列长度 | 判断是否持续积压 |
| 拒绝次数与拒绝率 | 识别局部过载及容量不足 |
| 排队时间 | 区分“下游慢”与“进执行器前已经等很久” |
| 工具执行 P50 / P95 / P99 | 依据长尾延迟设置超时和容量 |
| 超时、取消、下游错误数 | 判断失败来源 |
| 按工具、租户和实例的调用量 | 发现热点与不公平占用 |

工具名适合作为低基数标签；用户问题、搜索关键词和完整参数不应作为指标标签，否则会造成高基数并泄露内容。

## 十、常见坑

### 1. 所有工具共用一个线程池

这只是把 Web 线程竞争搬到了另一个共享池，慢搜索仍能拖住订单查询。

### 2. 使用无界队列

流量高峰时不会立即报错，但等待时间和内存会持续增长，最终形成更难恢复的故障。

### 3. 队列满后使用 `CallerRunsPolicy`

该策略会让提交任务的线程自己执行。在 Agent 服务中，这可能把慢工具重新推回 Web 请求线程或工具循环线程，削弱隔离效果。除非已验证这正是需要的背压语义，否则更适合快速拒绝。

### 4. 只设 `Future.get` 超时

调用方停止等待不等于底层网络请求已经终止。HTTP 客户端和下游操作必须有自己的截止时间。

### 5. 工具拒绝后让模型立即无限重试

容量已满时，立即重试通常只会制造更多压力。应结合退避、整轮预算、最大工具调用次数，必要时直接结束本轮并提示用户稍后再试。

### 6. 线程池容量大于下游容量

如果数据库连接池只有 20 个连接，把数据库工具舱壁设为 100 只会让更多线程等待连接。舱壁必须与最紧缺的下游资源一起定容。

### 7. 为每个小工具创建线程池

线程池本身也消耗内存和调度资源。应按故障域和资源特征分组，不要为了形式上的隔离过度拆分。

### 8. 把拒绝当成系统 Bug 隐藏

主动拒绝是过载保护的一部分。应记录可观测事件、返回稳定错误，并让容量问题尽早暴露，不能吞掉异常后返回空结果。

## 十一、实践建议

1. 先盘点每个工具使用的线程、连接池、CPU、内存和下游配额；
2. 按资源特征与故障域分组，不要默认所有工具共享执行资源；
3. 对阻塞式慢工具使用固定线程数和有限队列，容量满时快速拒绝；
4. 同时配置客户端超时、整轮 Agent 截止时间和工具调用次数上限；
5. 用压测验证线程数、队列长度、连接池和下游限额是否匹配；
6. 对长任务采用异步任务模式，不要长期占用在线工具调用链；
7. 通过拒绝率、排队时间和长尾延迟调参，而不是只看平均响应时间；
8. 将容量异常转换成稳定的工具结果或受控异常，不暴露内部实现细节。

## 十二、总结

AI Agent 的工具调用路径是动态的：模型可能重复调用、并行调用，也可能在下游变慢时继续尝试。只要多个工具共享同一批线程、队列或连接，一个局部故障就可能扩散成整站不可用。

舱壁模式通过独立并发许可、固定线程池和有限队列限制故障半径。工程上的关键不是“加一个线程池”，而是明确资源边界：**谁可以占用多少容量，最多等待多久，容量满时怎样拒绝，以及如何证明隔离真的有效。**

## 参考资料

- [Spring AI 官方文档：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI 官方文档：Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
- [Resilience4j 官方文档：Bulkhead](https://resilience4j.readme.io/docs/bulkhead)
- [Oracle Java 21 API：ThreadPoolExecutor](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/concurrent/ThreadPoolExecutor.html)
