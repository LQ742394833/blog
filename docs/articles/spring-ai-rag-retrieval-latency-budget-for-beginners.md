---
title: Spring AI RAG 检索延迟预算入门：向量库变慢时，别让模型绕过证据作答
description: 面向 Java 与 Spring Boot 初学者，讲清 RAG 检索截止时间、超时取消、安全拒答、资源隔离与可观测性设计。
date: 2026-11-11
tags:
  - Spring AI
  - RAG
  - 延迟预算
  - 超时治理
  - Java
category: RAG 与知识库检索
domain: rag-retrieval
level: L3-进阶
articleType: deep-dive
---

# Spring AI RAG 检索延迟预算入门：向量库变慢时，别让模型绕过证据作答

RAG 应用在本地测试时常常很快：查一次向量库，把文档塞进 Prompt，再调用模型。但到了生产环境，向量库可能因为连接池耗尽、索引膨胀、跨区域网络抖动或并发突增而变慢。

最危险的处理不是报超时，而是为了“保证接口可用”，在检索失败后直接调用模型。此时接口虽然返回了流畅答案，却已经从“基于企业知识回答”悄悄退化成“让模型凭自身记忆猜”。

本文建立一条更可靠的原则：**先为整条请求分配延迟预算，再为检索设置明确截止时间；证据型问题检索失败时，应返回可识别的暂时不可用状态，而不是静默绕过证据。**

> 版本说明：本文以 2026-11-11 官方稳定版 Spring AI 2.0.2 为基线。Spring AI 提供模块化 RAG、`VectorStore` 观测指标和空上下文拒答能力；跨阶段截止时间、线程池隔离与业务降级策略仍需要应用自行设计。Resilience4j 2.x 要求 Java 17，正好与 Spring AI 2.x 的运行基线一致。

## 一、背景：一次 RAG 请求到底花了多少时间

一次典型请求通常包含多个阶段：

```text
接收请求
  -> 查询改写（可选模型调用）
  -> 生成查询向量
  -> 向量库检索
  -> 重排或压缩（可选）
  -> 主模型生成答案
  -> 返回响应
```

假设接口的服务目标是 4 秒内返回，不能让每个阶段都各自使用 4 秒超时。否则查询改写耗时 3 秒后，检索仍可能再等待 4 秒，最后模型生成又等待 4 秒，所谓“4 秒接口”实际上可能运行十几秒。

正确做法是给整个请求一个绝对截止时间，再按当前剩余时间决定后续阶段还能用多久：

| 阶段 | 示例预算 | 超时后的处理 |
| --- | ---: | --- |
| 查询改写 | 500 ms | 使用原问题检索，前提是语义仍完整 |
| Embedding | 400 ms | 结束请求，不伪造查询向量 |
| 向量检索 | 800 ms | 结束证据型问答，返回暂时不可用 |
| 重排 | 500 ms | 可使用未重排候选，但必须满足最低证据门槛 |
| 答案生成 | 1 800 ms | 取消生成并返回明确超时 |

表中的数字只是说明预算关系，不是通用配置。真实值应来自本系统的延迟分布、服务目标和压测结果。

## 二、小白先分清四个概念

### 1. 超时

超时表示调用方不再愿意等待。它保护的是用户等待时间，但不必然终止下游工作。

### 2. 取消

取消是向正在执行的任务发出停止信号。Java `Future.cancel(true)` 会尝试中断执行线程，但数据库驱动、HTTP 客户端或底层 SDK 是否真正终止请求，要看它们是否支持并正确响应取消。

### 3. 截止时间

超时通常是“从现在起最多等 800 毫秒”；截止时间是“这条请求必须在 10:00:03.500 前结束”。绝对截止时间可以跨多个阶段传递，避免每层重新获得一份完整超时。

### 4. 降级

降级不是一律“返回默认答案”，而是根据业务契约选择能力较弱但仍然正确的路径。例如：

- 重排超时后使用原始检索结果；
- 查询改写超时后使用完整原问题；
- 向量检索超时后明确告知知识库暂时不可用；
- 与企业知识无关的闲聊，可以走不依赖检索的独立路由。

关键判断是：**降级路径还能不能满足当前问题的事实依据要求。**

## 三、适用场景与不适用场景

### 适合采用延迟预算

- 在线客服、知识助手等有明确响应时限的 RAG 接口；
- 查询改写、检索、重排和生成组成多阶段流水线；
- 多租户共享向量库，需要防止慢查询拖垮所有请求；
- 系统需要区分“没有相关文档”和“检索系统超时”；
- 已有 Micrometer、Prometheus 或 OpenTelemetry 观测体系。

### 不应这样处理

- 离线索引构建不应直接照搬在线问答的毫秒级预算；
- 法务、医疗、财务等高风险场景不应在检索失败后让模型自由作答；
- 不要把所有异常都转换成“未找到答案”，否则会掩盖基础设施故障；
- 不要仅在 Controller 外层设置超时，却让底层查询继续占用连接和线程；
- 不要照抄示例数值，预算必须由实际延迟分位数与服务目标推导。

## 四、先定义业务结果，而不是只抛一个 TimeoutException

检索结果至少要区分三种状态：

| 状态 | 含义 | 能否继续生成证据型答案 |
| --- | --- | --- |
| `FOUND` | 检索成功且有合格证据 | 可以 |
| `EMPTY` | 检索成功，但没有达到门槛的文档 | 应拒答 |
| `UNAVAILABLE` | 超时、连接失败或资源饱和 | 应返回暂时不可用 |

`EMPTY` 与 `UNAVAILABLE` 不能混为一谈。前者说明知识库里暂时找不到依据，后者说明系统没有完成查找。

```java
/**
 * RAG 检索状态。
 *
 * <p>用于区分“检索成功但无证据”和“检索基础设施不可用”，
 * 避免上层把系统故障误判为知识库没有答案。</p>
 */
public enum RetrievalStatus {
    FOUND,
    EMPTY,
    UNAVAILABLE
}

/**
 * RAG 检索结果。
 *
 * @param status    检索状态
 * @param documents 达到质量门槛的文档列表
 * @param reason    不可继续时的机器可识别原因
 */
public record RetrievalResult(
        RetrievalStatus status,
        List<Document> documents,
        String reason) {
}
```

对于前端，可以把 `UNAVAILABLE` 映射为明确的业务错误码，例如 `RAG_RETRIEVAL_TIMEOUT`，而不是伪装成一条正常的 AI 回复。

## 五、工程落地：把绝对截止时间传进检索服务

### 1. 请求入口计算截止时间

```java
/**
 * RAG 请求的时间上下文。
 *
 * <p>保存单调时钟下的绝对截止点，供查询改写、检索和生成阶段共享。</p>
 *
 * @param deadlineNanos 请求截止时的纳秒时间点
 */
public record RagDeadline(long deadlineNanos) {

    /**
     * 按当前时刻计算剩余预算。
     *
     * @return 大于零的剩余时长
     * @throws IllegalStateException 请求预算已经耗尽时抛出
     */
    public Duration remaining() {
        long remainingNanos = deadlineNanos - System.nanoTime();
        if (remainingNanos <= 0) {
            throw new IllegalStateException("RAG 请求延迟预算已耗尽");
        }
        return Duration.ofNanos(remainingNanos);
    }
}
```

这里使用 `System.nanoTime()` 计算经过时间，因为它适合测量时长，不受系统时间回拨影响。业务日志仍应记录墙上时钟时间，两者用途不同。

Controller 可以在认证、租户识别完成后创建本次请求的截止时间：

```java
RagDeadline deadline = new RagDeadline(
        System.nanoTime() + Duration.ofSeconds(4).toNanos());
```

### 2. 为检索阶段设置“剩余预算与阶段上限中的较小值”

```java
@Service
public class BudgetedDocumentRetriever {

    private static final Duration RETRIEVAL_STAGE_LIMIT = Duration.ofMillis(800);

    private final VectorStore vectorStore;
    private final ExecutorService retrievalExecutor;

    /**
     * 创建带独立执行资源的检索服务。
     *
     * @param vectorStore       Spring AI 向量存储
     * @param retrievalExecutor 有界的检索专用线程池
     */
    public BudgetedDocumentRetriever(
            VectorStore vectorStore,
            @Qualifier("retrievalExecutor") ExecutorService retrievalExecutor) {
        this.vectorStore = vectorStore;
        this.retrievalExecutor = retrievalExecutor;
    }

    /**
     * 在请求剩余预算内执行向量检索。
     *
     * @param question        用户原始问题
     * @param filterExpression 服务端生成的租户与权限过滤表达式
     * @param deadline        整条 RAG 请求共享的绝对截止时间
     * @return 区分成功、空结果与不可用的检索结果
     */
    public RetrievalResult retrieve(
            String question,
            String filterExpression,
            RagDeadline deadline) {

        Duration timeout = deadline.remaining().compareTo(RETRIEVAL_STAGE_LIMIT) < 0
                ? deadline.remaining()
                : RETRIEVAL_STAGE_LIMIT;

        SearchRequest request = SearchRequest.builder()
                .query(question)
                .topK(8)
                .similarityThreshold(0.72d)
                .filterExpression(filterExpression)
                .build();

        Future<List<Document>> future = retrievalExecutor.submit(
                () -> vectorStore.similaritySearch(request));

        try {
            List<Document> documents = future.get(timeout.toMillis(), TimeUnit.MILLISECONDS);
            if (documents.isEmpty()) {
                return new RetrievalResult(RetrievalStatus.EMPTY, List.of(), "NO_EVIDENCE");
            }
            return new RetrievalResult(RetrievalStatus.FOUND, documents, null);
        }
        catch (TimeoutException exception) {
            // MAIN：调用方停止等待后尝试中断任务，但仍需配置下游客户端或数据库查询超时。
            future.cancel(true);
            return new RetrievalResult(
                    RetrievalStatus.UNAVAILABLE,
                    List.of(),
                    "RETRIEVAL_TIMEOUT");
        }
        catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("RAG 检索线程被中断", exception);
        }
        catch (ExecutionException exception) {
            throw new IllegalStateException("RAG 检索执行失败", exception.getCause());
        }
    }
}
```

示例用 `Future.get(timeout)` 展示核心逻辑。生产实现也可以使用 Resilience4j `TimeLimiter`，它既支持 `Future`，也支持 `CompletionStage`，并可配置是否取消仍在运行的任务。

这里没有捕获所有异常并返回空列表。连接失败、鉴权错误和查询语法错误不是“没有证据”，应尽早暴露并进入错误监控。

### 3. 使用有界线程池隔离慢检索

```java
@Configuration
public class RagExecutorConfiguration {

    /**
     * 创建 RAG 检索专用线程池。
     *
     * <p>固定工作线程与有界队列共同限制并发；队列满时直接拒绝，
     * 避免慢向量查询无限堆积并占满应用内存。</p>
     *
     * @return 检索专用执行器
     */
    @Bean(name = "retrievalExecutor", destroyMethod = "shutdown")
    public ExecutorService retrievalExecutor() {
        return new ThreadPoolExecutor(
                8,
                8,
                0L,
                TimeUnit.MILLISECONDS,
                new ArrayBlockingQueue<>(32),
                new ThreadPoolExecutor.AbortPolicy());
    }
}
```

线程数和队列长度必须结合向量库连接池、实例数量、单查询耗时与压测确定。线程池有 8 个线程，但数据库连接池只有 4 个连接时，多出的线程只是在等待连接。

### 4. 只有找到证据才调用模型

```java
RetrievalResult retrieval = retriever.retrieve(question, tenantFilter, deadline);

if (retrieval.status() == RetrievalStatus.UNAVAILABLE) {
    throw new RagTemporarilyUnavailableException(retrieval.reason());
}
if (retrieval.status() == RetrievalStatus.EMPTY) {
    return "当前知识库中没有找到足够依据，我无法可靠回答这个问题。";
}

String context = retrieval.documents().stream()
        .map(Document::getText)
        .collect(Collectors.joining("\n\n---\n\n"));

return chatClient.prompt()
        .system("只能依据提供的知识库证据回答；证据不足时必须明确说明不知道。")
        .user(user -> user.text("问题：{question}\n\n知识库证据：\n{context}")
                .param("question", question)
                .param("context", context))
        .call()
        .content();
```

Spring AI 的 `RetrievalAugmentationAdvisor` 默认不允许空检索上下文，并会指示模型不要回答。这是很好的安全基线。但“空结果”和“检索超时”仍然是不同的运行状态，若业务需要不同错误码和告警，建议在进入生成阶段前显式建模。

## 六、外层超时为什么还不够

仅调用 `future.cancel(true)` 可能出现以下情况：

```text
用户请求已经返回超时
  └─ 检索线程收到中断信号
      └─ 底层 HTTP/数据库驱动没有终止查询
          └─ 连接仍被占用，慢请求继续运行
```

因此需要建立多层限制：

1. **入口截止时间**：控制用户请求总时长；
2. **阶段 TimeLimiter**：控制应用等待单个阶段的时长；
3. **HTTP 客户端读取超时**：限制访问远程向量服务的等待；
4. **数据库语句超时**：限制数据库实际执行时间；
5. **有界线程池与连接池**：限制同时占用的资源；
6. **向量库服务端限制**：在服务端终止超时查询。

具体配置项取决于 PGvector、Elasticsearch、Qdrant、Redis 或其他实现，不能假设 Spring AI 的统一 `VectorStore` API 会替所有驱动配置底层超时。

## 七、哪些阶段可以降级，哪些不可以

可以用一个简单问题判断：**去掉这个阶段后，答案的事实依据是否仍然成立？**

| 失败阶段 | 可考虑的降级 | 前提 |
| --- | --- | --- |
| 查询改写 | 用原问题检索 | 原问题自包含且没有歧义 |
| 多查询扩展 | 只执行主查询 | 主查询仍覆盖核心意图 |
| 重排 | 使用向量库原始排序 | 原始候选已通过权限与最低相关性门槛 |
| 上下文压缩 | 使用预算内的原始片段 | 不超过模型输入限制 |
| 向量检索 | 对证据型问题拒答 | 不能静默改走无证据生成 |
| 权限过滤 | 立即失败 | 绝不能绕过过滤继续检索 |

特别注意：重试也会消耗同一份截止时间。一次查询已经耗掉 750 毫秒，而检索阶段上限只有 800 毫秒时，不应机械地再重试两次。只有确认错误是短暂的、操作可安全重试，并且剩余预算足够时，重试才有意义。

## 八、可观测性：至少监控这五组信号

Spring AI 2.0.2 会为向量存储操作提供 Micrometer 指标，包括：

- `db_vector_client_operation_seconds_sum`：已完成向量库操作的累计耗时；
- `db_vector_client_operation_seconds_count`：已完成操作数量；
- `db_vector_client_operation_seconds_max`：抓取周期内的最大耗时；
- `db_vector_client_operation_active_count`：当前正在执行的操作数量；
- `db_operation_name=query`：用于筛选查询操作。

框架指标之外，还应增加业务指标：

| 指标 | 目的 |
| --- | --- |
| `rag_retrieval_timeout_total` | 观察检索超时次数与比例 |
| `rag_retrieval_rejected_total` | 观察线程池或舱壁拒绝 |
| `rag_retrieval_empty_total` | 区分真实空结果与系统故障 |
| `rag_deadline_remaining_ms` | 判断预算是否在前置阶段被耗尽 |
| `rag_degradation_total{stage=...}` | 观察每种降级是否异常增加 |

平均耗时不足以描述尾延迟。监控面板至少应查看 P50、P95、P99，并把超时率、活动查询数、连接池等待和拒绝数放在一起分析。

## 九、常见坑

### 1. 超时后返回空列表

这会把系统故障伪装成“知识库没有答案”，既误导用户，也让运维看不到真实问题。

### 2. 检索失败后直接移除 RAG Advisor

如果当前问题依赖企业知识，这等于让模型在没有证据时作答。应明确拒答或返回暂时不可用。

### 3. 每一层都重新设置完整超时

多个阶段串联后，总时长会远超接口服务目标。应传递绝对截止时间并不断计算剩余预算。

### 4. 无界队列吸收流量峰值

无界队列只会把“立即拒绝”变成“排队很久后超时”，同时增加内存压力。应使用有界队列并把拒绝作为容量信号。

### 5. 只配置 Java Future 超时

应用停止等待不代表底层查询已经停止。还要核对所用向量库客户端、HTTP 客户端与数据库的服务端超时能力。

### 6. 对权限过滤做降级

权限、租户和发布状态过滤是正确性边界，不是性能优化。过滤构建失败时必须终止请求，不能为了速度执行无过滤检索。

### 7. 在剩余预算不足时继续重试

重试次数不是目标，按时给出可信结果才是目标。每次重试前都应检查剩余预算和错误类型。

## 十、实践建议

1. 先定义端到端服务目标，再拆分阶段预算，不要从某个 SDK 默认超时反推接口目标；
2. 用压测数据确定 P95、P99 与并发容量，并覆盖索引增长、连接池紧张和跨网络抖动场景；
3. 明确区分 `FOUND`、`EMPTY`、`UNAVAILABLE`，让日志、指标、错误码和用户提示使用同一语义；
4. 为检索使用有界执行资源，并使线程池容量与向量库连接池、服务端并发能力匹配；
5. 同时配置应用等待超时与下游实际执行超时，验证取消后连接是否及时释放；
6. 对查询改写、重排等可选阶段定义显式降级条件，不允许临时在异常处理里随意跳过；
7. 用故障注入验证慢查询、连接拒绝、线程池饱和和模型超时，而不只测试正常路径；
8. 证据型问题在检索不可用时宁可明确失败，也不要生成看似合理但无法追溯的答案。

## 十一、总结

RAG 的延迟治理不是给 `similaritySearch` 随便套一个 800 毫秒超时，而是同时处理时间、资源和事实依据三条边界：

- 用绝对截止时间约束整条流水线；
- 用阶段上限、有界线程池和下游超时限制资源占用；
- 用 `FOUND`、`EMPTY`、`UNAVAILABLE` 区分业务语义；
- 只对不破坏正确性的阶段降级；
- 检索失败时不让模型静默绕过证据；
- 通过向量库指标、超时率和尾延迟持续校准预算。

对生产 RAG 来说，“按时失败且说清原因”往往比“迟到后编出一个答案”更可靠。

## 参考资料

- [Spring AI 2.0.2：Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [Spring AI 2.0.2：Observability](https://docs.spring.io/spring-ai/reference/observability/)
- [Spring AI 2.0.2：Vector Store API](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Resilience4j：TimeLimiter](https://resilience4j.readme.io/docs/timeout)
- [Resilience4j：Bulkhead](https://resilience4j.readme.io/docs/bulkhead)
- [Java SE：Future](https://docs.oracle.com/en/java/javase/17/docs/api/java.base/java/util/concurrent/Future.html)
