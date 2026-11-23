# AI 模型请求合并（Singleflight）一手资料调研

调研日期：2026-11-24

## 结论摘要

“请求合并”处理的是**同一个进程节点内，同一个业务键在同一时刻发生并发未命中**的问题：第一个请求创建在途计算，后续同键请求等待并复用同一个完成结果。它与两类常被混淆的能力不同：

- **结果缓存**：复用已经完成的结果，作用时间可以跨越当前并发窗口；
- **供应商 Prompt Caching**：复用相同提示词前缀的模型侧中间计算，仍会为每个请求生成新的输出；
- **请求合并 / Singleflight**：复用尚未完成的同一次应用侧调用，目标是避免并发击穿和重复计费。

对 AI 应用而言，最安全的第一版不是“所有 ChatClient 调用都合并”，而是只合并**无工具副作用、输入已规范化、权限域一致、输出允许共享**的确定性或近确定性任务，例如分类、抽取、固定版本知识摘要和离线评测。

## 1. Spring Cache `sync=true` 的真实语义

Spring Framework 官方参考文档说明：默认缓存抽象不会锁定并发未命中，同一个值可能被重复计算；`@Cacheable(sync = true)` 会提示底层缓存提供者在值计算期间锁定该缓存项，使同键只有一个线程计算，其他线程等待结果。

需要准确写清以下限制：

1. 这是对缓存提供者的**提示**，实际同步语义取决于提供者；Spring 核心自带的 `CacheManager` 支持该能力。
2. `sync = true` 不支持 `unless`，只能指定一个缓存，也不能与其他缓存操作组合。
3. 它是“读取或计算并写入”的组合回调；初始缓存访问失败时，不存在普通 `sync=false` 模式下那种独立的后续 `put` 尝试。
4. 对 `CompletableFuture`、`Mono`、`Flux`，Spring Framework 支持缓存异步结果；要让 `CompletableFuture` 式同步缓存工作，缓存实现必须支持异步检索。`CaffeineCacheManager` 需要启用 `setAsyncCacheMode(true)`。
5. 对反应式返回值使用 `sync=true` 时，由缓存本身订阅 Publisher，调用者的 Reactor `Context` 不会传播到该计算；任何会影响结果的租户、权限、语言等上下文都应成为显式方法参数并进入缓存键。
6. `Flux` 的缓存语义是收集完整序列为 `List` 后缓存，不是让多名 SSE 订阅者实时共享同一条逐块流。

因此，`@Cacheable(sync=true)` 可以作为“结果缓存 + 并发未命中合并”的简洁方案，但不等于只在在途窗口合并。如果业务不允许在请求完成后继续复用结果，应改用显式的短生命周期在途表，完成后立即移除。

## 2. Caffeine `AsyncCache` 的请求合并基础

Caffeine 官方 Population 文档建议使用 `cache.get(key, mappingFunction)` 原子地计算并插入缺失值。`AsyncCache` 返回 `CompletableFuture`，默认在执行器上计算，也可以通过 `Caffeine.executor(...)` 指定专用执行器。

Caffeine 官方 FAQ 进一步解释：异步缓存会立即把 `CompletableFuture` 放入哈希表，后续同键调用取得已经存在、可能仍在执行中的 Future；这正是防止缓存击穿的关键机制。同步缓存的单键 `get` 也可借助 `ConcurrentHashMap` 的原子计算避免同键重复加载，但长耗时模型调用更适合使用异步缓存，避免让映射计算长期占用哈希桶锁。

工程含义：

- `AsyncCache<RequestKey, AiResult>` 的在途值是 `CompletableFuture<AiResult>`；
- 同键请求共享同一个 Future，但每个调用者自己的 HTTP 超时不应取消这个共享 Future，否则一个调用者断开会影响所有等待者；
- 加载失败会让共同等待者看到同一异常。若不希望失败被后续请求复用，需要确认缓存实现的失败清理语义，或在完成回调中有条件移除；
- 必须设置 `maximumSize`、过期时间和专用执行器，避免在途键无限增长或占满公共线程池；
- 跨 JVM 节点不会自动合并。分布式合并需要额外协调，但分布式锁持有期间执行长模型调用会引入租约、故障恢复和结果发布问题，不能把本地 Singleflight 代码原样搬到 Redis 锁上。

## 3. Spring AI 接入边界

Spring AI 官方 Chat Model API 区分阻塞 `call(Prompt)` 与返回 `Flux<ChatResponse>` 的 `stream(Prompt)`。`Prompt` 包含消息以及模型选项；模型、温度、最大输出 Token、Top P 等选项都会影响输出，应成为请求键的一部分。`ChatClient` 还可能叠加系统提示词、Advisor、记忆和工具，因此不能只对用户原始问题做哈希。

建议用于合并的请求键至少包含：

- 租户或允许共享结果的权限域；
- 任务类型和规范化后的业务输入；
- 系统提示词/模板版本；
- 模型提供商、模型名和关键生成参数；
- 输出 Schema 版本；
- RAG 索引版本、过滤条件和知识快照版本；
- Advisor/安全策略版本；
- 语言、时区等确实会改变结果的上下文。

不要把 API Key、Cookie、完整原文或个人敏感信息直接拼进可观测标签或日志；键可以使用带版本前缀的规范化摘要，但哈希不能弥补权限域遗漏。

### 工具调用为什么默认禁用合并

Spring AI 官方 Tool Calling 文档显示，模型响应可能触发 `ToolCallingManager.executeToolCalls(...)`，工具执行后再把结果放回对话继续调用模型。也就是说，一次 ChatClient 请求可能包含写数据库、发消息、支付等副作用。两个表面相同的用户请求不能自然地共享同一次业务副作用，也不能依赖模型文本判断幂等。

只有当整条调用链均为只读、相同权限域、相同数据快照，并且业务明确允许共享结果时，才考虑合并。写工具应使用业务幂等键、命令账本或审批流程处理，而不是靠模型请求合并。

### 流式响应为什么不能直接套用普通缓存

Spring AI 的 `stream(Prompt)` 返回冷式处理链中的 `Flux<ChatResponse>`。工具调用流还需要聚合每轮分块后才能判断是否继续执行工具。直接缓存一个 `Flux` 或让多个 SSE 客户端共享同一订阅，必须自行定义：迟到订阅者是否重放、慢消费者是否拖累上游、断连是否取消上游、每个订阅者的权限与审计如何记录。Spring Cache 对 `Flux` 的官方缓存适配是收集完整 `List` 后供后续调用复用，并不是实时广播协议。

小白文章应建议：第一版只对阻塞式、无副作用任务做请求合并；流式任务先不合并，除非已经实现有界重放、独立背压和订阅者隔离。

## 4. OpenAI Prompt Caching 不能替代 Singleflight

OpenAI 官方 Prompt Caching 文档明确说明：该机制复用相同提示词前缀的 KV 状态，减少输入处理成本和首 Token 延迟，但模型仍为每个请求生成新的输出；相同请求不保证得到相同结果。缓存输入 Token 仍计入速率限制。

因此：

- Prompt Caching 优化的是“每次都调用模型时，如何少做相同前缀计算”；
- Singleflight 优化的是“相同并发请求是否只调用一次模型”；
- 结果缓存优化的是“完成后的结果是否还能继续复用”。

三者可以叠加，但指标必须分开：供应商 `cached_tokens` 命中率、应用侧在途合并命中率、结果缓存命中率不能混成一个“缓存命中率”。也不应声称 OpenAI 的提示缓存会自动把并发请求合成一次响应。

## 5. 推荐实现骨架

显式 Caffeine 异步缓存适合控制在途生命周期。文章示例可以采用以下结构（示意代码，依赖版本应以项目实际 BOM 为准）：

```java
private final AsyncCache<AiRequestKey, AiAnswer> inFlightRequests = Caffeine.newBuilder()
        .maximumSize(2_000)
        .expireAfterWrite(Duration.ofMinutes(2))
        .executor(aiExecutor)
        .buildAsync();

public CompletableFuture<AiAnswer> classify(AiRequest request) {
    AiRequestKey key = new AiRequestKey(
            request.getTenantId(),
            request.getNormalizedText(),
            request.getPromptVersion(),
            request.getModel(),
            request.getTemperature(),
            request.getOutputSchemaVersion()
    );

    return inFlightRequests.get(key, ignored -> callModel(request))
            .whenComplete((result, error) -> inFlightRequests.synchronous().invalidate(key));
}
```

上例表达“只合并在途请求”，完成即移除。实际实现应谨慎处理完成回调与新一轮加载的竞态：优先使用缓存提供者支持的条件移除能力，避免旧 Future 完成时误删已经替换的新 Future。若业务允许短期结果复用，则不要完成即移除，改为设置经过评测的短 TTL。

## 6. 不适用场景清单

- Prompt、模型参数或输出随机性本来就要求每次独立采样；
- 带对话记忆，且 conversation/session 版本不同；
- 租户、用户、角色、文档 ACL 或数据隔离范围不同；
- 会调用写工具、发送通知、扣费、下单或其他有副作用操作；
- RAG 查询依赖实时数据，而键中没有数据版本；
- 每个调用者需要独立审计、计费、取消或超时语义；
- 流式 SSE/WebSocket 尚未设计重放、背压和断连语义；
- 请求内容包含不可安全规范化的敏感数据；
- 多节点部署却误以为本地缓存能完成全局合并。

## 7. 建议观测指标

- `ai_singleflight_leader_total`：真正发起模型调用的主请求数；
- `ai_singleflight_joiner_total`：加入既有在途调用的请求数；
- `ai_singleflight_inflight`：当前在途键数量；
- `ai_singleflight_wait_seconds`：跟随者等待时长；
- `ai_singleflight_shared_failure_total`：一次失败影响多个等待者的次数；
- `ai_singleflight_key_cardinality`：键基数趋势，只记录受控维度，不记录原文；
- 模型实际调用次数、输入/输出 Token 与合并前基线的差异。

上线判断不能只看“省了多少调用”，还应关注 P95/P99 等待时长、共享失败放大、跨租户键碰撞测试和取消隔离测试。

## 参考资料（一手来源）

1. Spring Framework，《Declarative Annotation-based Caching》：https://docs.spring.io/spring-framework/reference/integration/cache/annotations.html
2. Spring Framework Javadoc，`Cacheable#sync`：https://docs.spring.io/spring-framework/docs/7.0.10/javadoc-api/org/springframework/cache/annotation/Cacheable.html
3. Caffeine 官方 Wiki，《Population》：https://github.com/ben-manes/caffeine/wiki/Population
4. Caffeine 官方 Wiki，《FAQ》：https://github.com/ben-manes/caffeine/wiki/Faq
5. Spring AI，《Chat Model API》：https://docs.spring.io/spring-ai/reference/api/chatmodel.html
6. Spring AI，《Chat Client API》：https://docs.spring.io/spring-ai/reference/api/chatclient.html
7. Spring AI，《ChatModel Tool Calling》：https://docs.spring.io/spring-ai/reference/api/tools/chatmodel-tool-calling.html
8. OpenAI API，《Prompt caching》：https://developers.openai.com/api/docs/guides/prompt-caching

## 写作时必须保留的不确定性说明

- Spring Cache 的同步行为最终依赖实际缓存提供者，不能将某个实现的锁粒度写成整个抽象的保证。
- Spring AI、OpenAI 和 Caffeine 的具体 API 会演进；文章应注明示例按写作时官方文档核对，并建议读者以项目锁定版本的 Javadoc/BOM 为准。
- 供应商 Prompt Caching 的支持模型、计费和保留期变化较快；文章不应固化具体价格或承诺命中率，只解释能力边界并链接官方最新文档。
