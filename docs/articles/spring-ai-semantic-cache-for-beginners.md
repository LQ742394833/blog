---
title: Spring AI 语义缓存入门：问题只换个说法，为什么还要再付一次模型费
description: 面向 Java 与 Spring Boot 开发者，讲清语义缓存与 Prompt Caching 的本质区别、相似度阈值的取舍，以及如何用 Spring AI 的 VectorStore 写一个可落地的语义缓存 Advisor。
date: 2026-09-17
tags:
  - Spring AI
  - 语义缓存
  - Prompt Caching
  - 成本优化
  - Java
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L2-实战
articleType: practice
---

# Spring AI 语义缓存入门：问题只换个说法，为什么还要再付一次模型费

你的客服 AI 上线三个月后，后台数据显示一个尴尬的事实：大量用户在问"怎么退货""退货流程是什么""我不想要这个商品了，如何退钱"——三个不同的问法，同一个答案。每一次，应用都老老实实调用了一次大模型，付了三次钱，让用户等了三次。

上一篇文章[《Spring AI 缓存分层入门》](/articles/spring-ai-cache-layering-for-beginners)已经指出：Prompt Caching、语义缓存和业务结果缓存是三层不同的缓存，不能混成一层。本文展开其中最特别的一层——**语义缓存（Semantic Cache）**：它是三层里唯一需要"用向量相似度判断能不能命中"的缓存，也是唯一一层的命中意味着"完全跳过模型调用"的缓存。全文以 Spring AI 2.0.x 为背景，讲清它的原理、与 Prompt Caching 的本质区别、阈值的取舍，最后给出一个可直接改造使用的 Advisor 实现。

## 一、背景与问题：两种缓存，省的是两笔不同的钱

先建立一个核心认知：**Prompt Caching 省的是输入 token 的计算成本，语义缓存省的是整个模型调用的成本。**

### Prompt Caching 的边界

Prompt Caching（[上一讲的 OpenAI 实现见这里](/articles/openai-prompt-caching-for-java-beginners)）的机制是：模型服务商把提示词前缀的计算结果（KV 缓存）临时存起来，下次请求的前缀完全一致时，直接复用这些计算，输入 token 按折扣计价。以 Azure OpenAI 官方文档（2026-08 更新）为例，它有几个关键约束：

- 命中的前提是前缀**逐字节完全一致**，最小 1024 token——差一个字符，前缀缓存就全部失效；
- 缓存通常在 5-10 分钟不活跃后清除，最多保留一小时（扩展保留策略下可达 24 小时）；
- 只折扣输入 token，**输出 token 全价**——而对话类应用的输出 token 往往是大头。

所以 Prompt Caching 的适用面很窄：它擅长处理"系统提示词 + 知识库文档 + 历史对话"这种重复前缀很长的场景，但对"用户换了种问法的同一个问题"完全无能为力——用户输入在提示词末尾，一个字都不一样，前缀缓存根本不会命中。

### 语义缓存补的正是这个缺口

语义缓存的思路完全不同：把历史问题连同模型答案一起存进向量库；新问题来了，先把它向量化，在向量库里找相似的历史问题；如果相似度足够高，就**直接返回历史答案，这一次模型调用完全不发生**。输入、输出的钱都省了，延迟从秒级降到毫秒级。

两种缓存的对比：

| 维度 | Prompt Caching | 语义缓存 |
| :--- | :--- | :--- |
| 缓存什么 | 提示词前缀的中间计算状态 | 完整的问答对 |
| 命中条件 | 前缀逐字节一致（≥1024 token） | 向量相似度超过阈值 |
| 谁来提供 | 模型服务商，开箱即用 | 应用自己搭建 |
| 省什么 | 输入 token 的计算费（折扣价） | 整次调用：输入 + 输出 + 延迟 |
| 出错表现 | 无（不影响输出内容） | 可能返回过时或不对题的答案 |

最后一行是关键，也是语义缓存的全部工程难度所在：**Prompt Caching 命中了也不会错，语义缓存命中了可能会错**。它是拿"答案质量"换"成本和延迟"，所以必须谨慎设计。

### 一个值得知道的参照：GPTCache 的现状

提到语义缓存绕不开 GPTCache——Zilliz 2023 年开源的经典项目，完整实现了"Embedding 生成 → 向量检索 → 相似度评估 → 缓存存取"这条链路。但它 README 里有一句重要的现状说明：由于大模型 API 变化太快，项目**已停止为新 API 和新模型添加适配**，建议使用者改用其通用 get/set API 自己组装。这个信号对技术选型很有价值：与其引入一个适配层不再演进的重框架，不如理解原理后用 Spring AI 已有的能力自己搭——本文正是这个思路。

## 二、核心概念：语义缓存是怎么"判断两个问题意思一样"的

### 1. 从精确匹配到语义匹配

传统缓存的键是精确的：URL、SQL、`question.hashCode()`。语义缓存把"键匹配"换成了"语义匹配"，整条链路分四步：

```text
新问题到达
  │
  ▼
① Embedding：把问题转成向量（一次 Embedding 调用，成本约为模型调用的千分之一）
  │
  ▼
② 向量检索：在缓存库里找最相似的历史问题（Top-K）
  │
  ▼
③ 阈值判断：最高相似度 ≥ 阈值？
  │            ├── 否 → 正常调用模型 → 把问答对写入缓存 → 返回
  │            └── 是 → 直接返回缓存答案（跳过模型调用）
  ▼
```

### 2. 阈值：整套机制里最重要的一个数字

"相似度 ≥ 阈值就算同一个问题"——这个阈值决定了系统的行为：

- **阈值太高**（如 0.98）：几乎只有一字不差才命中，命中率极低，白付了 Embedding 的钱；
- **阈值太低**（如 0.75）："怎么开发 Spring AI 应用"和"怎么学习 Spring AI"可能被判定为同一个问题，但答案侧重点完全不同——用户拿到的是**不对题的答案**，而且毫无察觉；
- **没有万能值**：合适的阈值取决于 Embedding 模型的相似度分布、业务问题的同义改写密度、答案对措辞的敏感程度。

因此阈值不是配置出来的一次性决定，而是**调参调出来的运营决策**：上线前用真实的同义问句对（如"退货流程"vs"如何退货"应为同义、"退货流程"vs"换货流程"应不同）做标注验证，观察误命中和漏命中，再逐步收紧或放宽。这点在后文实践建议里展开。

### 3. 为什么"语义相同的两个问题"≠"语义相同的两个答案"

这是语义缓存最容易被低估的陷阱。两个问题相似，不代表它们需要的答案相同：

- "Java 怎么读取文件？"和"Java 怎么读取大文件？"——相似度可能高达 0.92，但后者需要讲缓冲流和分块读取，前者不用；
- "这个函数怎么用？"和"这个函数为什么报错？"——向量可能非常接近，答案却南辕北辙。

教训是：**语义缓存适合"答案收敛"的问题域**（FAQ、标准操作流程、事实性问答），不适合"答案发散"的问题域（开放讨论、代码生成、需要结合用户上下文的个性化回答）。这直接决定了适用场景的边界，下一节展开。

## 三、适用场景与不适用场景

**适合上语义缓存：**

- **FAQ 与客服问答**：问题高度重复、答案标准收敛，是语义缓存的黄金场景；
- **内部知识助手**：员工反复问制度、流程类问题，答案由制度文档决定，变化低频；
- **高并发公共问答接口**：热点问题集中，省下的调用量直接反映在账单上；
- **批量处理任务**：离线批量处理相似度高的问题集合（如工单分类），命中即省钱。

**不适合：**

- **个性化回答**：答案依赖用户身份、权限、历史行为。同一个问题"我的订单在哪"，不同用户的答案完全不同——这类场景若要缓存，缓存键必须携带用户维度（见下文元数据隔离）；
- **时效敏感问题**：库存、价格、汇率、天气。昨天的缓存答案今天就是错的；
- **答案发散的生成类任务**：代码生成、文案写作、开放分析。不存在"标准答案"，缓存命中反而抹杀了模型本可给出的更优解；
- **命中率注定低的低频场景**：如果每个问题天然只被问一次，缓存只会增加 Embedding 成本和存储成本，没有任何收益。

一个简单的前置判断：先从日志里统计"语义重复问题占比"。如果 TOP 100 高频问题覆盖了 30% 以上的请求量，语义缓存大概率划算；如果问题分布长尾且发散，先放弃这个方案。

## 四、工程落地：用 Spring AI 写一个语义缓存 Advisor

Spring AI 没有内置语义缓存组件，但这恰恰不需要新框架：向量存取用现成的 `VectorStore` 接口（本地开发用 PGvector，与项目[已有的向量库实践](/articles/spring-ai-embedding-pgvector-for-beginners)无缝衔接），拦截逻辑用 Advisor 机制挂在调用链最前端。整体思路：

- **命中时**：Advisor 直接返回缓存答案，不再向后调用模型；
- **未命中时**：放行后续链路，拿到最终答案后异步写入缓存；
- **异步写入**的原因：写向量库涉及 Embedding 计算，同步做会拖慢未命中路径的响应时间。

### 1. 缓存记录结构

```java
/**
 * 语义缓存的一条记录：问题文本、模型答案和一组业务维度标签。
 * dimensions 用于缓存隔离，避免不同租户或不同答案域的问题互相误命中。
 */
public record SemanticCacheEntry(
        String id,
        String question,
        String answer,
        String answerModel,     // 生成答案时使用的模型，便于失效与审计
        Instant createdAt,
        Map<String, String> dimensions) {  // 例如 tenant=acme、scene=refund-faq
}
```

`dimensions` 直接对应 `VectorStore` 的元数据过滤能力——这是防止"张冠李戴"的第一道闸门，比调阈值更可靠。

### 2. 核心实现：语义缓存 Advisor

```java
/**
 * 语义缓存 Advisor：挂在 Advisor 链最前端（最小 order 值），
 * 在请求进入模型前先查语义缓存，命中则短路返回，未命中则放行并异步回填。
 */
public class SemanticCacheAdvisor implements CallAdvisor {

    private static final Logger log = LoggerFactory.getLogger(SemanticCacheAdvisor.class);

    private final VectorStore cacheStore;
    private final SemanticCacheWriter cacheWriter;
    private final double similarityThreshold;

    public SemanticCacheAdvisor(VectorStore cacheStore,
            SemanticCacheWriter cacheWriter, double similarityThreshold) {
        this.cacheStore = cacheStore;
        this.cacheWriter = cacheWriter;
        this.similarityThreshold = similarityThreshold;
    }

    @Override
    public String getName() {
        return "SemanticCacheAdvisor";
    }

    /** MAIN：order 取最小值，保证语义缓存先于记忆、RAG 等一切 Advisor 执行 */
    @Override
    public int getOrder() {
        return Ordered.HIGHEST_PRECEDENCE + 100;
    }

    /**
     * MAIN：命中缓存则短路返回，未命中则放行链路并在响应阶段异步回填缓存。
     * 关键业务约束：缓存查询必须携带业务维度过滤，禁止跨租户/跨场景命中。
     */
    @Override
    public ChatResponse adviseCall(ChatClientRequest request, CallAdvisorChain chain) {
        String userQuestion = request.prompt().getUserMessageText();
        String scene = (String) request.context().getOrDefault("cacheScene", "default");

        // 第一步：查语义缓存。元数据过滤 + 相似度阈值双重约束，防止误命中
        List<Document> hits = cacheStore.similaritySearch(SearchRequest.builder()
                .query(userQuestion)
                .topK(1)
                .similarityThreshold(similarityThreshold)
                .filterExpression("scene == '" + scene + "'")
                .build());

        if (!hits.isEmpty()) {
            Document best = hits.get(0);
            log.info("语义缓存命中：scene={}，相似问题=[{}]", scene, best.getMetadata().get("question"));
            // 短路：直接把缓存答案包装成 ChatResponse 返回，不再调用模型
            return ChatResponse.builder()
                    .generations(List.of(new Generation(
                            new AssistantMessage((String) best.getMetadata().get("answer")))))
                    .build();
        }

        // 第二步：未命中，放行后续链路（最终会调用模型）
        ChatResponse response = chain.nextCall(request, chain);

        // 第三步：异步回填缓存，避免向量库写入拖慢本次响应
        String answer = response.getResults().get(0).getOutput().getText();
        cacheWriter.writeAsync(new SemanticCacheEntry(
                UUID.randomUUID().toString(), userQuestion, answer,
                "default", Instant.now(), Map.of("scene", scene)));
        return response;
    }
}
```

回填逻辑比较直接，写入前做一次去重检查（相似的历史问题已存在时不重复写入）：

```java
/**
 * 语义缓存写入器：把新的问答对写入向量库，已有高度相似条目时跳过，控制缓存膨胀。
 */
@Component
public class SemanticCacheWriter {

    private final VectorStore cacheStore;

    public SemanticCacheWriter(VectorStore cacheStore) {
        this.cacheStore = cacheStore;
    }

    /**
     * 异步写入问答对。关键业务约束：已存在相似度 ≥ 0.95 的条目时跳过写入，
     * 避免同一问题的大量改写把缓存库撑爆。
     */
    public void writeAsync(SemanticCacheEntry entry) {
        CompletableFuture.runAsync(() -> {
            List<Document> dup = cacheStore.similaritySearch(SearchRequest.builder()
                    .query(entry.question())
                    .topK(1)
                    .similarityThreshold(0.95)
                    .filterExpression("scene == '" + entry.dimensions().get("scene") + "'")
                    .build());
            if (!dup.isEmpty()) {
                return; // 已有几乎相同的缓存条目，不再写入
            }
            Document doc = Document.builder()
                    .text(entry.question())   // 向量化的是"问题"，因为匹配的是问题
                    .metadata("answer", entry.answer())
                    .metadata("question", entry.question())
                    .metadata("answerModel", entry.answerModel())
                    .metadata("createdAt", entry.createdAt().toString())
                    .metadata("scene", entry.dimensions().get("scene"))
                    .build();
            cacheStore.add(List.of(doc));
        });
    }
}
```

### 3. 装配使用

```java
@Bean
public ChatClient chatClient(ChatClient.Builder builder,
        VectorStore cacheStore, SemanticCacheWriter cacheWriter) {
    return builder
            .defaultAdvisors(new SemanticCacheAdvisor(cacheStore, cacheWriter, 0.92))
            .build();
}
```

配置绑定上，阈值和场景开关建议做成配置项，方便灰度调整：

```yaml
mcp:
  semantic-cache:
    enabled: true
    similarity-threshold: 0.92   # 起步值，须按业务标注数据校准
```

需要说明的不确定点：Spring AI 未提供官方语义缓存 Advisor，上文是基于 `CallAdvisor`、`VectorStore`、`SearchRequest.builder()`（2.x 当前写法，旧版 `withTopK` 链式 API 已移除）等官方稳定 API 的组合实现，API 形态以所用版本的参考文档为准；`ChatResponse.builder()` 的具体构造细节不同版本略有差异，落地时以编译器和官方文档为准。

## 五、常见坑

1. **把语义缓存当成和 Prompt Caching 二选一**。两者作用于不同环节，正确姿势是叠加使用：语义缓存兜住重复问题，Prompt Caching 兜住未命中请求的长前缀。
2. **只调阈值，不做标注验证**。阈值拍脑袋定一个 0.9，上线后既不知道误命中率也不知道漏命中率。正确做法是先攒一批真实的同义问句对做标注，用数据说话。
3. **缓存键没有业务维度隔离**。退货场景和发票场景的问题可能语义相近（"怎么退货"vs"退货发票怎么开"），不加 `scene` 维度过滤就会跨场景误命中。租户隔离同理——这是安全问题，不是优化问题。
4. **缓存永不失效**。产品政策改了，缓存里还是旧口径的答案，用户投诉后才发现。答案类缓存必须有 TTL 或主动失效机制（答案变更时按元数据批量删除对应场景的缓存条目）。
5. **对个性化问题使用全局缓存**。"我的订单状态"这类问题命中了别人的缓存，轻则答非所问，重则**泄露其他用户的数据**。个性化场景要么不缓存，要么把用户维度加进过滤条件。
6. **把命中日志当成质量证据**。命中率 40% 听起来很美，但如果没有对命中样本做人工抽检，你不知道这 40% 里有多少是"看似相关实则答偏"的假命中。参考[《Spring AI RAG 生成质量评测入门》](/articles/spring-ai-rag-generation-evaluation-for-beginners)的思路，把命中样本定期抽样评测。

## 六、实践建议

- **先量化再动手**：从请求日志统计语义重复问题的占比和分布，确认有足够命中率空间再上马；顺手算一笔账——预计命中次数 ×（输入 + 输出 token 费用）vs Embedding 与存储成本。
- **阈值从紧到松**：起步设 0.92~0.95（宁可少命中，不可答错题），用标注集验证后再逐步放宽；不同场景允许不同的阈值。
- **必须做缓存隔离**：`scene`、`tenant` 等维度作为 metadata 写入，查询时用 `filterExpression` 强制过滤，从结构上杜绝跨域误命中。
- **失效机制与缓存同期设计**：答案口径变更时能一键清空对应场景的缓存；给每条缓存记录 TTL，默认不超过业务答案的平均变更周期。
- **监控三个指标**：命中率、命中延迟、命中质量抽样评分。前两个看收益，第三个看风险，缺一不可。
- **把语义缓存放进整体成本策略**：它只解决"重复问题"这一类成本，Token 预算治理（见[《Token 预算治理入门》](/articles/spring-ai-token-budgeting-for-beginners)）和模型路由（见[《多模型路由入门》](/articles/spring-ai-model-routing-for-beginners)）解决的是另外两类，组合起来才是完整的成本方案。

## 七、小结

- 语义缓存用"向量相似度"判断新问题和历史问题是否同一个意思，命中则完全跳过模型调用——这是它和 Prompt Caching 的本质区别：后者只折扣输入计算，且要求前缀逐字节一致。
- 它适合答案收敛的高频重复场景（FAQ、知识助手），不适合个性化、时效敏感和答案发散的场景。
- 工程上不需要引入新框架：Spring AI 的 `VectorStore` + Advisor 机制即可实现，核心是"元数据维度隔离 + 相似度阈值 + 异步回填 + 主动失效"四件事。
- 最重要的认知：Prompt Caching 命中了不会错，语义缓存命中了可能会错——所以它的阈值、隔离、失效和抽检必须当成质量工程来做，而不是当成一个性能开关。

## 参考资料

- [Spring AI 官方文档：Vector Stores（SearchRequest 当前写法）](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Spring AI 官方文档：ChatClient（Advisor 链与执行时机）](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI 官方文档：ChatModel（ChatResponse 与 Usage 结构）](https://docs.spring.io/spring-ai/reference/api/chatmodel.html)
- [GPTCache（Zilliz 开源语义缓存，已停止新增 API 适配）](https://github.com/zilliztech/GPTCache)
- [Azure OpenAI Prompt Caching 官方说明（前缀一致性与缓存保留策略）](https://learn.microsoft.com/en-us/azure/ai-services/openai/how-to/prompt-caching)
- 本站关联文章：[缓存分层入门](/articles/spring-ai-cache-layering-for-beginners)、[OpenAI Prompt Caching 入门](/articles/openai-prompt-caching-for-java-beginners)、[Embedding 与 PGvector 入门](/articles/spring-ai-embedding-pgvector-for-beginners)
