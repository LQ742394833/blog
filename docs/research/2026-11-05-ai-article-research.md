# 2026-11-05 AI 技术文章调研：用 RRF 融合关键词与向量检索

## 推荐主题

《Spring AI RRF 检索融合入门：不用比较两路分数，也能合并关键词与向量排序》

这个主题与站内已有的“混合检索”“查询改写”“重排”“HyDE”“GraphRAG”文章相邻但不重复：已有文章解释为什么要同时做关键词检索和向量检索，本篇聚焦两路结果返回后如何进行可解释、低成本的排序融合。

## 为什么适合当前读者

- Java / Spring Boot 初学者容易把 BM25、全文检索分数与向量相似度直接相加，但两类分数含义和尺度并不一致。
- RRF 只使用每个结果在各自列表中的名次，不要求原始分数可比，算法短小，适合先在应用层用 Java 实现。
- Spring AI 2.0.2 的 `VectorStoreRetriever` / `VectorStore` 可以返回向量检索结果；关键词检索可以继续使用项目已有的 PostgreSQL、Elasticsearch 或 OpenSearch 查询，两路结果以稳定文档 ID 汇合。
- RRF 是经典信息检索算法，不依赖预览版 AI API；文章可以使用 Spring AI 2.0.2 稳定 API，并明确检索引擎原生 RRF 的版本差异。

## 已核对的关键事实

### 1. RRF 的定义与原始证据

RRF 由 Cormack、Clarke 与 Büttcher 在 SIGIR 2009 论文中提出。对文档 `d`，它把文档在多个排序列表中的倒数名次相加：

```text
RRF(d) = Σ 1 / (k + rank_r(d))
```

其中 `rank_r(d)` 从 1 开始；文档未出现在某一路结果中时，该路不贡献分数。原论文的试验把 `k` 固定为 60，并说明该选择来自先导试验；这不是对所有业务都必然最优的定律，工程中仍应使用自己的标注集验证。

原论文将 RRF 定位为无需训练样本的无监督融合基线，并在当时的 TREC / LETOR 实验中优于多种单独排序和若干融合方法。文章可以引用这一历史结果，但不能把它扩写成“RRF 在任何现代数据集上都一定最好”。

### 2. 为什么不能直接相加原始分数

OpenSearch 官方文档明确指出：BM25 分数与向量相似度衡量的是不同量、处于不同尺度，而 RRF 使用名次，因此不需要让原始分数彼此可比。Elastic 官方文档也把 RRF 定义为合并具有不同相关性指标的多个结果集的方法。

应向读者强调：RRF 丢弃了原始分数的差距信息。如果某一路第一名远高于第二名，这个“断层”不会被保留。因此，当分数差值本身很重要且已完成可靠校准时，归一化加权可能更合适。

### 3. `k` 与候选窗口不是一回事

- RRF 公式中的 `k`（OpenSearch 称 `rank_constant`，Elastic 也使用 `rank_constant`）控制低名次文档对最终结果的影响。
- 每一路先取多少候选是另一个参数。Elastic 使用 `rank_window_size` 表示每个子检索器参与融合的窗口，窗口越大通常计算与传输成本越高。
- Azure 官方文档也特别说明，RRF 常量 `k` 与向量 KNN 中控制最近邻数量的 `k` 完全不同。

文章中的 Java 示例应使用不同变量名，例如 `rankConstant`、`candidateLimit`、`finalTopK`，避免初学者混淆。

### 4. Spring AI 侧的稳定 API 边界

Spring AI 官方参考文档当前列出 2.0.2 为稳定版、2.1.0-RC1 为预览版。2.0.2 的 `VectorStoreRetriever` 是只读函数式接口，暴露 `similaritySearch(SearchRequest)`；`SearchRequest` 支持 `query`、`topK`、`similarityThreshold` 和元数据过滤。

Spring AI 的通用 `VectorStoreRetriever` 文档没有承诺跨所有向量库提供统一的关键词检索或统一 RRF 接口。因此文章不应虚构 `RrfAdvisor`、`RrfRetriever` 等不存在的通用 API。可落地的稳定方案是：

1. 用 `VectorStoreRetriever.similaritySearch(...)` 获取语义结果。
2. 用业务已有的全文检索客户端 / Repository 获取关键词结果。
3. 在应用层按稳定文档 ID 去重并计算 RRF。
4. 截取最终 `topK` 后交给 ChatClient / RAG 生成环节。

如果底层选择 OpenSearch、Elasticsearch 或 Azure AI Search，也可以使用各自原生 RRF，但具体配置与最低版本属于供应商能力，不应描述成 Spring AI 统一能力。

### 5. 检索引擎的版本与能力边界

- OpenSearch 官方文档标明 RRF 在 2.19 引入；它通过基于排名的 `score-ranker-processor` 融合混合查询结果，并支持可选权重。
- Elasticsearch 官方 RRF retriever 要求至少两个子 retriever，默认 `rank_constant` 为 60；`rank_window_size` 决定每个子结果集参与融合的大小。该能力的可用性和许可应以部署版本的官方文档为准。
- Azure AI Search 在混合查询和并行多向量查询中使用 RRF；官方文档说明其结果分数是新的融合分数，不应把它当成原始 BM25 或向量相似度。
- PostgreSQL 官方提供 `ts_rank` / `ts_rank_cd` 计算全文检索相关度，并明确相关度具有应用特定性。文章可把 PostgreSQL 全文检索作为关键词侧示例，但不要把 `ts_rank` 说成 BM25。

### 6. 正确的应用层实现约束

- 两路结果必须使用同一稳定业务文档 ID 合并，不能使用列表位置、对象地址或不稳定的切片文本作为键。
- 对重复文档，每一路最多贡献一次名次；如果同一文档在单路出现多次，应先按业务规则去重。
- 排名从 1 开始；从 0 开始会改变公式含义。
- 最终排序分数相同时必须设置稳定次级排序，例如按最佳单路名次、文档 ID，避免每次返回顺序漂移。
- 关键词与向量检索必须使用相同的租户、权限、版本和状态过滤条件；先各自越权召回再在融合后过滤，会造成侧信道与候选污染。
- RRF 分数只用于同一次融合查询内排序，不适合跨查询比较，也不宜直接设固定“相关性阈值”。OpenSearch 官方文档明确警告，RRF 分数受查询子句数和 `rank_constant` 影响。
- 候选窗口不能只取最终需要的条数。若最终需要 5 条，可先让两路各取例如 20 条，再融合取 5 条；具体数值必须通过 Recall@K、MRR、nDCG 等离线评测确定，不应写成通用固定值。

## 建议文章结构

1. 背景：关键词能精确命中产品号，向量检索能理解同义表达，但两路分数不能直接相加。
2. 小白概念：排序列表、名次、倒数排名、融合分数；用 4 个文档手算一次 RRF。
3. 适用场景：企业知识库、术语与自然语言并存、缺少训练数据的混合检索。
4. 不适用场景：只有一路检索、需要保留分数断层、已有成熟学习排序模型、候选缺乏稳定 ID。
5. 工程流程：同条件并行召回 → 单路去重 → RRF 合并 → 截取 Top-K → 可选模型重排 → 生成回答。
6. Java / Spring AI 示例：`VectorStoreRetriever` 负责向量召回，`KeywordSearchRepository` 负责关键词召回，一个主流程方法直接完成融合；避免为了形式拆成大量一次性辅助方法。
7. 安全与一致性：租户、ACL、索引版本过滤必须在两路召回阶段一致执行。
8. 评测与调参：比较向量单路、关键词单路、RRF，记录 Recall@K、MRR、nDCG、延迟与空结果率。
9. 常见坑：把 RRF 常量与 Top-K 混淆、使用 0 基排名、直接比较融合分数、只取过小候选集、切片 ID 不稳定。
10. 总结：RRF 是易落地的无监督基线，不是免评测的“万能最优算法”。

## Java 示例设计提示

建议在文章中定义简单结果类型（名称可按项目风格调整）：

```java
public record RetrievalCandidate(String documentId, Document document) {
}

public record FusedDocument(Document document, double rrfScore, int bestRank) {
}
```

主流程可使用 `LinkedHashMap<String, ...>` 保存稳定文档 ID、文档对象、累计分数和最佳名次，依次遍历关键词列表与向量列表，并按 `1.0 / (rankConstant + rank)` 累加。示例应显式展示：

- `rank = index + 1`；
- 每路先按 `documentId` 去重；
- 最终按 `rrfScore` 降序、`bestRank` 升序、`documentId` 升序；
- 两路使用完全一致的租户 / 知识库 / 发布版本过滤条件；
- `rankConstant = 60` 只是经典起点，最终需基于评测集决定。

不建议在示例中声称 `Document.getScore()` 可在所有 Spring AI 向量库中稳定获得并参与融合；RRF 的价值正是无需依赖跨检索器可比的原始分数。

## 参考资料（一手来源）

1. Cormack, Clarke, Büttcher，SIGIR 2009 原始论文：[Reciprocal Rank Fusion outperforms Condorcet and Individual Rank Learning Methods](https://doi.org/10.1145/1571941.1572114)
2. University of Waterloo 作者版本 PDF：[Reciprocal Rank Fusion outperforms Condorcet and Individual Rank Learning Methods](https://cormack.uwaterloo.ca/cormack/cormacksigir09-rrf.pdf)
3. Spring AI 官方参考文档：[Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
4. Spring AI 官方版本索引：[Spring Projects / Spring AI versions](https://docs.spring.io/spring-ai/reference/spring-projects.html)
5. Spring AI 官方 GitHub Releases：[spring-projects/spring-ai releases](https://github.com/spring-projects/spring-ai/releases)
6. OpenSearch 官方文档：[Reciprocal rank fusion](https://docs.opensearch.org/latest/vector-search/ai-search/hybrid-search/rrf/)
7. OpenSearch 官方文档：[Hybrid search](https://docs.opensearch.org/latest/vector-search/ai-search/hybrid-search/)
8. Elasticsearch 官方文档：[Reciprocal rank fusion](https://www.elastic.co/docs/reference/elasticsearch/rest-apis/reciprocal-rank-fusion)
9. Microsoft Azure AI Search 官方文档：[Hybrid Search Scoring (RRF)](https://learn.microsoft.com/en-us/azure/search/hybrid-search-ranking)
10. PostgreSQL 官方文档：[Controlling Text Search / Ranking Search Results](https://www.postgresql.org/docs/current/textsearch-controls.html#TEXTSEARCH-RANKING)

## 写作时需要避免的过度结论

- 不说“RRF 一定比加权归一化或模型重排效果好”。
- 不说“60 是所有业务的最佳参数”。
- 不把 OpenSearch / Elasticsearch / Azure 的原生能力归为 Spring AI 通用 API。
- 不把 PostgreSQL `ts_rank` 称为 BM25。
- 不把 RRF 分数当作绝对相关性概率或跨查询质量指标。
- 不把原论文 2009 年实验结果直接等价为当前企业语料上的保证。
