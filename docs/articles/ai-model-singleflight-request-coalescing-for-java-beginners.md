---
title: AI 模型请求合并入门：并发请求都一样时，别让每个线程都调用一次模型
description: 面向 Java 与 Spring Boot 初学者，讲清 Singleflight、结果缓存与 Prompt Caching 的区别，并用 Caffeine 合并无副作用的在途模型请求。
date: 2026-11-24
tags:
  - AI 工程化
  - Spring Boot
  - Caffeine
  - Singleflight
  - 成本优化
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI 模型请求合并入门：并发请求都一样时，别让每个线程都调用一次模型

假设商品详情页刚刚上线了“AI 卖点摘要”。缓存尚未建立时，100 个用户同时打开同一个商品，应用可能同时向模型发送 100 次内容完全相同的请求。

这些调用不仅重复消耗 Token，还会占用连接、线程和模型配额。更麻烦的是，缓存通常要等第一份结果返回后才能命中，最需要保护系统的那几秒恰好没有保护。

这类问题可以用 **请求合并（Request Coalescing，也常称 Singleflight）** 解决：第一个请求负责真正调用模型，后续相同请求加入同一个在途任务，共享它最终的结果。

本文只讨论一个安全边界明确的版本：**阻塞式、无工具副作用、允许共享结果的 AI 任务**。带写工具的 Agent、实时流式对话和权限域不同的请求，不能直接套用。

## 一、背景：普通缓存为什么还会被击穿

普通缓存的流程通常是：

1. 查询缓存；
2. 未命中时调用模型；
3. 模型返回后写入缓存。

如果模型需要 3 秒才返回，那么这 3 秒内到达的并发请求都会看到“未命中”，继而各自调用模型。这就是并发未命中导致的缓存击穿。

Singleflight 在第 2 步增加了一张“在途请求表”：

| 请求 | 相同业务键的状态 | 处理方式 |
| --- | --- | --- |
| 第一个请求 | 不存在在途任务 | 创建任务，成为主请求 |
| 后续并发请求 | 已存在在途任务 | 等待同一个 Future |
| 任务完成后 | 在途任务移除 | 下一批请求可以重新计算 |

它控制的是“同一时刻谁来计算”，不是简单延长缓存时间。

## 二、小白先分清三种容易混淆的机制

| 机制 | 复用什么 | 是否还会发起模型请求 | 主要目标 |
| --- | --- | --- | --- |
| 结果缓存 | 已经完成的业务结果 | 命中时不会 | 降低一段时间内的重复计算 |
| Singleflight | 尚未完成的同一次调用 | 一组并发请求只发起一次 | 防止并发击穿 |
| 供应商 Prompt Caching | 相同提示词前缀的模型侧中间计算 | 每个请求仍会生成输出 | 降低输入处理成本与首 Token 延迟 |

以 OpenAI Prompt Caching 为例，官方文档说明它会复用相同提示词前缀的处理结果，但每个 API 请求仍会独立生成输出，相同输入也不保证得到相同答案。因此它不能替代应用侧请求合并。

三者可以叠加，但指标必须分开。把它们都叫作“缓存命中”会让成本分析失真。

## 三、适用场景与不适用场景

### 1. 适合使用

- 商品描述分类、标签抽取等无副作用任务；
- 同一文档、同一版本的固定摘要；
- 输入、Prompt、模型参数和输出 Schema 都可版本化的任务；
- 相同租户或明确允许共享结果的权限域；
- 离线评测、批处理中的重复样本。

### 2. 不适合直接使用

- 模型会调用下单、扣费、发消息、写数据库等工具；
- 业务要求每次独立采样，温度等参数刻意制造差异；
- 带会话记忆，但会话版本没有进入请求键；
- 不同租户、角色、文档 ACL 或数据范围的请求；
- RAG 依赖实时数据，却没有可靠的数据快照版本；
- 每个调用者必须拥有独立的取消、计费或审计结果；
- SSE 或 WebSocket 尚未定义重放、背压和断连语义。

Spring AI 的工具调用可能在一次模型循环中执行外部操作。两个问题文本相同，不代表两个业务命令可以合并。写操作应依赖业务幂等键、审批和命令账本，而不是 Singleflight。

## 四、请求键决定了系统是否安全

最危险的实现是只拿用户问题做键：

```text
sha256(userQuestion)
```

同一句“总结我的订单”在不同用户、不同租户和不同数据版本下，答案显然不能共享。一个可用的请求键至少应覆盖所有会改变结果的因素：

- 租户或允许共享结果的权限域；
- 任务类型与规范化后的业务输入；
- 系统提示词或模板版本；
- 模型提供商、模型名、温度、最大输出 Token 等参数；
- 输出 Schema 版本；
- RAG 索引版本、过滤条件和知识快照版本；
- Advisor、安全策略和语言版本。

可以对规范化后的键材料计算摘要，但哈希只是减少键长度，**不能补救遗漏的权限维度**。日志和监控也不要记录完整原文、API Key、Cookie 或个人敏感信息。

## 五、工程落地：用 Caffeine 共享在途 Future

Caffeine 官方文档建议使用 `cache.get(key, mappingFunction)` 原子地填充缺失值。异步缓存会把 `CompletableFuture` 放入缓存；后续同键调用拿到同一个 Future，因此适合承载耗时较长的模型调用。

下面示例只合并仍在执行的请求，完成后立即移除，不把结果继续缓存。

```java
/**
 * AI 摘要请求合并服务。
 *
 * <p>适用于无工具副作用、权限域一致且允许共享结果的阻塞式摘要任务，
 * 核心协作对象是 Spring AI ChatModel 与 Caffeine AsyncCache。</p>
 */
@Service
public class AiSummarySingleflightService {

    private final ChatModel chatModel;
    private final AsyncCache<SummaryRequestKey, SummaryResult> inFlightRequests;

    public AiSummarySingleflightService(ChatModel chatModel,
            @Qualifier("aiModelExecutor") Executor aiModelExecutor) {
        this.chatModel = chatModel;
        this.inFlightRequests = Caffeine.newBuilder()
                .maximumSize(2_000)
                .expireAfterWrite(Duration.ofMinutes(2))
                .executor(aiModelExecutor)
                .buildAsync();
    }

    /**
     * 合并相同权限域、相同内容版本和相同模型配置下的并发摘要请求。
     *
     * @param request 已完成业务校验的摘要请求
     * @return 可供同键并发调用者共同等待的摘要结果
     */
    public CompletableFuture<SummaryResult> summarize(SummaryRequest request) {
        SummaryRequestKey key = new SummaryRequestKey(
                request.tenantId(),
                request.documentId(),
                request.documentVersion(),
                request.promptVersion(),
                request.modelName(),
                request.temperature(),
                request.outputSchemaVersion());

        // MAIN：同键请求原子地取得同一个在途 Future，只有首个请求执行模型调用。
        CompletableFuture<SummaryResult> sharedFuture = inFlightRequests.get(
                key,
                (ignored, executor) -> callModel(request, executor));

        // 仅合并在途请求，任务成功或失败后都不继续复用结果。
        sharedFuture.whenComplete((result, error) ->
                inFlightRequests.synchronous().asMap().remove(key, sharedFuture));
        return sharedFuture;
    }

    /**
     * 执行一次真实的模型摘要请求。
     *
     * @param request 摘要请求
     * @param executor Caffeine 为本次异步加载提供的专用执行器
     * @return 模型摘要结果
     */
    private CompletableFuture<SummaryResult> callModel(SummaryRequest request, Executor executor) {
        return CompletableFuture.supplyAsync(() -> {
            Prompt prompt = new Prompt(
                    "请基于以下已审核内容生成简洁摘要：\n" + request.content(),
                    OpenAiChatOptions.builder()
                            .model(request.modelName())
                            .temperature(request.temperature())
                            .build());
            ChatResponse response = chatModel.call(prompt);
            return new SummaryResult(response.getResult().getOutput().getText());
        }, executor);
    }
}
```

示例中的条件移除很重要：旧 Future 完成时，只在缓存里仍是它自身的情况下才删除，避免误删后来创建的新任务。实际项目还应把 `supplyAsync` 使用的执行器显式注入，不能把慢模型调用无边界地丢进公共线程池。

示例省略了依赖版本，因为 Caffeine 与 Spring AI 的具体 API 会随项目 BOM 演进，应以项目锁定版本的 Javadoc 为准。

## 六、Spring `@Cacheable(sync = true)` 能不能用

Spring Framework 官方文档说明，默认缓存抽象不会锁定并发未命中；`@Cacheable(sync = true)` 会提示缓存提供者让同键只有一个线程计算，其他线程等待。

```java
/**
 * 生成允许短期复用的固定版本摘要。
 *
 * @param tenantId 租户标识，参与缓存隔离
 * @param documentId 文档标识
 * @param documentVersion 文档版本
 * @return 固定版本摘要
 */
@Cacheable(
        cacheNames = "aiDocumentSummary",
        key = "#tenantId + ':' + #documentId + ':' + #documentVersion",
        sync = true)
public SummaryResult summarize(String tenantId, String documentId, long documentVersion) {
    return doSummarize(tenantId, documentId, documentVersion);
}
```

这种写法适合“请求合并之后还允许短期复用结果”的场景，但要理解它的边界：

- `sync=true` 是对缓存提供者的提示，实际能力依赖具体实现；
- 只能指定一个缓存，不能与其他缓存操作组合，也不支持 `unless`；
- 对响应式返回值，缓存的是最终异步结果，不等于向多个 SSE 客户端实时广播；
- 影响结果的租户、语言和权限上下文必须成为显式参数并进入键；
- 只想合并在途请求、不想复用完成结果时，显式在途表更清晰。

## 七、超时、取消与失败应该怎样处理

共享 Future 会让多个调用者看到同一结果，也会让它们看到同一个失败。因此必须明确三条规则。

### 1. 调用者超时不等于共享任务取消

某个 HTTP 客户端等不及了，不应直接取消共享 Future，否则其他仍愿意等待的请求也会失败。调用者应在自己的等待边界上超时，共享任务由统一的模型调用截止时间控制。

### 2. 失败不要长期缓存

一次模型超时若被长期复用，会把瞬时故障变成持续故障。只做在途合并时，任务完成后无论成功失败都移除；使用结果缓存时，应核对缓存实现对异常 Future 的处理语义。

### 3. 共享失败会放大影响

一次上游失败可能同时唤醒几十个等待者。应用应记录加入者数量，并在返回错误时使用稳定的业务错误契约，而不是把供应商异常原样暴露给所有调用者。

## 八、流式响应为什么要单独设计

Spring AI 的 `stream(Prompt)` 返回 `Flux<ChatResponse>`。直接缓存或共享一个 `Flux`，会立即遇到这些问题：

- 后加入的订阅者从哪里开始接收，是否重放早期分块；
- 慢消费者是否拖累模型上游和其他订阅者；
- 一个客户端断开时，能否取消共同上游；
- 每个订阅者怎样独立做权限检查、审计和计费；
- 工具调用分块怎样聚合并继续下一轮。

Spring Cache 对 `Flux` 的支持是收集完整序列后缓存，并不是一个现成的实时广播协议。对小白项目，建议先只合并阻塞式任务；流式共享应等到系统具备有界重放、独立背压和订阅者隔离后再做。

## 九、常见坑

### 1. 只用问题文本作为键

这会造成跨租户、跨权限或跨版本共享结果，是数据隔离问题，不只是缓存问题。

### 2. 把 Singleflight 当成业务幂等

Singleflight 只减少并发重复计算，不能证明写操作只执行一次。进程重启、节点切换或在途任务结束后，调用仍可能再次发生。

### 3. 让跟随者取消共享 Future

一个用户关闭页面，不应让所有等待同一结果的用户一起失败。

### 4. 忘记限制在途键数量

如果每个请求键都不同，请求合并不会产生收益，却会持续占用内存。必须设置最大容量、超时和专用执行器。

### 5. 误以为本地缓存能跨节点合并

每个 JVM 都有自己的在途表。多节点部署最多把 N 次调用降到每个节点一次。分布式锁还涉及租约、主节点崩溃和结果发布，不能简单包一层 Redis 锁就认为完成了全局 Singleflight。

### 6. 只看节省调用次数

如果请求键错误或共享失败频繁，调用次数下降反而可能掩盖事故。节省成本必须与隔离正确性、等待时延和失败影响一起评估。

## 十、实践建议与观测指标

建议按以下顺序上线：

1. 先选择一个无副作用、输入版本明确的分类或摘要任务；
2. 建立完整请求键，并用测试证明不同租户、权限和版本不会碰撞；
3. 第一版只合并阻塞式在途请求，完成即移除；
4. 为模型调用设置独立执行器、容量和绝对截止时间；
5. 验证调用者超时不会取消共享任务；
6. 根据真实重复率，再决定是否增加短 TTL 结果缓存；
7. 流式任务和写工具保持禁用，除非另有完整协议。

至少记录以下指标：

- 真正发起模型调用的主请求数；
- 加入已有 Future 的跟随请求数；
- 当前在途键数量和键基数趋势；
- 跟随者等待时长；
- 一次失败影响多个等待者的次数；
- 合并前后的模型调用数与 Token 消耗。

指标标签只记录受控的任务类型、模型和版本，不记录原始 Prompt 或用户内容。

## 十一、总结

Singleflight 解决的不是“怎样缓存更久”，而是“同一个结果正在计算时，怎样避免所有并发请求重复计算”。

对 Java / Spring Boot AI 应用，最稳妥的起点是：用完整业务键隔离租户和版本，用 Caffeine `AsyncCache` 共享无副作用任务的在途 Future，完成后条件移除；如果业务允许短期复用结果，再评估 `@Cacheable(sync=true)`。

最后记住三条边界：Prompt Caching 仍会逐请求生成输出；本地 Singleflight 不能跨 JVM；带写工具和复杂流式语义的 Agent 默认不要合并。

## 参考资料

- [Spring Framework：Declarative Annotation-based Caching](https://docs.spring.io/spring-framework/reference/integration/cache/annotations.html)
- [Spring Framework Javadoc：Cacheable#sync](https://docs.spring.io/spring-framework/docs/7.0.10/javadoc-api/org/springframework/cache/annotation/Cacheable.html)
- [Caffeine 官方 Wiki：Population](https://github.com/ben-manes/caffeine/wiki/Population)
- [Caffeine 官方 Wiki：FAQ](https://github.com/ben-manes/caffeine/wiki/Faq)
- [Spring AI：Chat Model API](https://docs.spring.io/spring-ai/reference/api/chatmodel.html)
- [Spring AI：Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI：ChatModel Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools/chatmodel-tool-calling.html)
- [OpenAI API：Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)
