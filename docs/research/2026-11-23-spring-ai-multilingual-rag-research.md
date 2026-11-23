# Spring AI 多语言 RAG 调研：中文知识库遇到英文问题，别先假设向量模型都懂

调研时间：2026-11-23

## 推荐文章主题

《Spring AI 多语言 RAG 入门：中文知识库遇到英文问题，别先假设向量模型都懂》

目标读者是有 Java / Spring Boot 基础、正在搭建 RAG，但还没有系统处理跨语言检索的开发者。文章重点不是推荐某个模型，而是解释怎样验证“英文问题能否召回中文证据”，以及怎样在直接检索、查询翻译和按语言分库之间做工程选择。

## 为什么这个主题值得写

- 当前 `docs/articles/` 已覆盖混合检索、重排、查询改写、检索评测、阈值校准和 Embedding 模型迁移，但没有系统讲多语言与跨语言检索。
- 企业知识库常以中文为主，用户问题却可能包含英文产品名、错误码、缩写或完整英文句子。仅凭“模型支持多语言”的宣传语，无法判断特定领域与语言对上的召回质量。
- MMTEB 的研究结论强调：Embedding 质量会随任务、语言与领域变化，不能从一个总榜分数推导出当前业务一定有效。

## 已核对的核心事实

### 1. Spring AI 提供统一 Embedding 抽象，但不承诺跨语言质量

Spring AI `EmbeddingModel` 将文本转换为浮点向量，并提供 `embed(String)`、批量嵌入和 `dimensions()` 等能力。向量维度是 Embedding 模型的输出属性。该接口的目标是可移植性与简单性，不包含“自动识别语言”“自动翻译”或“保证跨语言对齐”的契约。

因此，文章可以可靠地写成：Spring AI 负责调用与检索管道，跨语言能力来自所选模型及其训练方式，最终必须由业务评测验证。

来源：

- [Spring AI Embeddings Model API](https://docs.spring.io/spring-ai/reference/api/embeddings.html)
- [Spring AI 2.0.2 EmbeddingModel API](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/embedding/EmbeddingModel.html)

### 2. 文档向量与查询向量必须位于兼容的同一向量空间

Spring AI Vector Database 官方文档明确说明：写入内容与查询时使用的编码器需要产生同一空间、同一宽度的向量。宽度不同通常会报错；宽度碰巧相同但空间不同则更危险，系统可能返回看似合理但实际上无意义的结果。

工程结论：

- 不能用模型 A 建中文索引，再直接用模型 B 编英文查询；
- 更换 Embedding 模型通常意味着建立新索引并重新嵌入，而不是只替换查询侧 Bean；
- 某些模型区分 `query` 与 `document` 输入类型，这两个设置属于同一模型定义的兼容编码方式，应遵循供应商说明；
- 多语言索引也需要记录 `embeddingModel`、模型版本、维度与索引版本，便于回滚和对比。

来源：

- [Spring AI Vector Databases：query embedding 与向量空间要求](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)

### 3. “支持多语言”是候选模型筛选条件，不是上线验收结论

Cohere 官方文档声明其当前 `embed-v5.0-pro` 支持 100 多种语言，并要求语义检索时分别使用 `search_query` 和 `search_document` 输入类型。Voyage 官方文档也建议检索场景分别指定 `query` 与 `document` 输入类型。

这些资料可用于说明：

- 不同供应商对查询与文档的编码约定不同；
- 选择模型时必须核对目标语言是否在官方支持范围内；
- 供应商能力描述只能帮助形成候选清单，不能替代业务数据评测；
- 模型名称、代际和支持语言会变化，正式文章中应标注“截至 2026-11-23”，避免把当前型号写成永久推荐。

来源：

- [Cohere Embeddings 官方文档](https://docs.cohere.com/v2/docs/embeddings)
- [Voyage AI Text Embeddings 官方文档](https://docs.voyageai.com/docs/embeddings)

### 4. 多语言总榜不能替代“语言对 + 领域 + 检索任务”评测

ICLR 2025 的 MMTEB 论文构建了大规模多语言 Embedding 基准，覆盖多种语言、任务和领域。论文与官方基准页都说明，Embedding 模型需要在多任务、多语言条件下评估；早期 MTEB 研究也发现没有一种方法在所有任务上占优。

对文章的直接启示：

- 不要只抄一个 MTEB/MMTEB 总分选型；
- 中文文档 + 英文查询、英文文档 + 中文查询、同语言查询应分组统计；
- 业务评测集至少要覆盖领域术语、英文缩写、数字/错误码、专有名词和不可回答问题；
- 检索指标优先使用 Recall@K、MRR、nDCG，并单独查看每个语言对，不能只看混合平均值。

来源：

- [MMTEB：ICLR 2025 官方论文页](https://proceedings.iclr.cc/paper_files/paper/2025/hash/fc0e3f908a2116ba529ad0a1530a3675-Abstract-Conference.html)
- [MTEB 官方可用基准说明](https://docs.mteb.org/overview/available_benchmarks/)
- [MTEB 原始论文](https://arxiv.org/abs/2210.07316)

## 建议的文章主线

### 背景与问题

用一个可复现的小场景开篇：知识库文档写着“订单支付后 30 分钟内可以申请取消”，用户问 `Can I cancel a paid order?`。普通关键词检索可能没有交集；多语言 Embedding 可能直接命中，也可能因领域、长文本或语言能力不足而失败。

需要向小白解释三件事：

1. 同语言语义检索：中文问题找中文文档；
2. 跨语言语义检索：英文问题直接找中文文档；
3. 查询翻译检索：先把英文问题翻成中文，再检索中文文档。

### 方案比较

| 方案 | 优点 | 主要风险 | 适合场景 |
| --- | --- | --- | --- |
| 多语言模型直接检索 | 链路短，无额外翻译请求 | 特定语言对或领域可能表现不足 | 目标语言明确且离线评测达标 |
| 查询翻译后检索 | 可复用成熟的单语言中文索引 | 翻译可能改变术语、否定和数字 | 直接跨语言检索明显不足 |
| 原查询 + 翻译查询双路召回 | 兼顾专有名词与中文语义 | 成本、去重与融合复杂度上升 | 高价值知识库，经评测证明有增益 |
| 按语言分索引 | 便于隔离与治理 | 跨语言文档重复、路由和同步复杂 | 各语言文档本身独立维护 |

不适用场景也要明确：只有中文用户和中文文档时，不要为了“未来可能国际化”提前引入翻译链路；涉及法律、医疗、高风险操作时，未经验证的自动翻译不能成为唯一证据通道。

## Java / Spring AI 示例可行性

可以只使用 Spring AI 2.0.2 的稳定 API，避免依赖预览能力：

```java
/**
 * 多语言检索对比服务：分别执行原始查询和业务确认后的翻译查询。
 */
@Service
public class MultilingualRetrievalService {

    private final VectorStoreRetriever vectorStoreRetriever;

    public MultilingualRetrievalService(VectorStoreRetriever vectorStoreRetriever) {
        this.vectorStoreRetriever = vectorStoreRetriever;
    }

    /**
     * 使用原始语言直接检索，作为跨语言能力的基线结果。
     *
     * @param question 用户原始问题
     * @return 最相近的知识库文档
     */
    public List<Document> retrieveDirectly(String question) {
        return vectorStoreRetriever.similaritySearch(SearchRequest.builder()
                .query(question)
                .topK(10)
                .build());
    }

    /**
     * 使用已完成术语保护的中文查询进行检索。
     *
     * @param translatedQuestion 翻译后的中文问题
     * @return 最相近的知识库文档
     */
    public List<Document> retrieveTranslated(String translatedQuestion) {
        return vectorStoreRetriever.similaritySearch(SearchRequest.builder()
                .query(translatedQuestion)
                .topK(10)
                .build());
    }
}
```

正文应明确：示例故意不自动调用翻译模型，以免把“怎样翻译、怎样保留术语”藏进一次性辅助方法。生产方案可把翻译作为独立、可评测步骤，并保留原问题、译文、翻译模型版本与术语表版本。

还可以给出一段不依赖模型 API 的评测伪代码/Java 结构：每条样本保存 `queryLanguage`、`documentLanguage`、`question`、`expectedDocumentIds`，对直接检索与翻译检索分别计算 Recall@K。这样文章与现有“检索评测”内容衔接，但聚焦语言切片。

## 建议强调的常见坑

1. **看到供应商写“multilingual”就直接上线。** 必须用当前语言对和业务语料验证。
2. **索引用一个模型，查询换另一个模型。** 维度一致也不代表向量空间兼容。
3. **把查询和文档都用错误输入类型编码。** 对区分 query/document 的模型，应遵循官方参数约定。
4. **只看总体 Recall@K。** 中英混合平均值会掩盖某个语言方向完全失效。
5. **翻译后丢掉原问题。** 产品名、错误码、类名和英文缩写可能在翻译中被改写，应保留原文并考虑双路召回。
6. **把语言过滤当作权限过滤。** `language == 'zh'` 只能缩小语料范围，租户、角色和文档权限仍需独立过滤。
7. **换模型不重建索引。** Embedding 空间变化需要新索引、重嵌入、灰度评测和切换。
8. **把生成答案流畅度当检索质量。** 模型可能凭自身知识补齐内容，检索评测必须直接检查预期文档是否进入 Top-K。

## 风险与版本不确定性

- Spring AI 官方在线参考页可能随 2.1.x 演进；文章的核心示例应以 2.0.2 稳定 API 为基线，并在发布时核对当前 Javadoc。
- Cohere、Voyage 等模型名称、支持语言、输入参数和代际会更新。正文不要写价格，不把单个供应商型号写成唯一推荐；若举例，标注核对日期并链接官方文档。
- 公开榜单数据集与企业私有语料分布不同，榜单只能用于候选筛选。
- 自动语言检测对短文本、产品名和中英混输可能不稳定；除非业务确实需要路由，否则不应为每个请求强制增加检测步骤。

## 推荐参考资料清单

1. [Spring AI Embeddings Model API](https://docs.spring.io/spring-ai/reference/api/embeddings.html)
2. [Spring AI Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
3. [Spring AI 2.0.2 EmbeddingModel Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/embedding/EmbeddingModel.html)
4. [Cohere Embeddings](https://docs.cohere.com/v2/docs/embeddings)
5. [Voyage AI Text Embeddings](https://docs.voyageai.com/docs/embeddings)
6. [MMTEB：ICLR 2025 官方论文页](https://proceedings.iclr.cc/paper_files/paper/2025/hash/fc0e3f908a2116ba529ad0a1530a3675-Abstract-Conference.html)
7. [MTEB 官方基准说明](https://docs.mteb.org/overview/available_benchmarks/)
8. [MTEB 原始论文](https://arxiv.org/abs/2210.07316)
