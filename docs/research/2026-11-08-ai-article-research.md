# 2026-11-08 AI 技术文章调研：Spring AI RAG 相似度阈值校准

## 推荐选题

**推荐标题：**《Spring AI RAG 相似度阈值校准入门：别把示例里的 0.8 当成通用答案》

**建议文件名：** `spring-ai-rag-similarity-threshold-calibration-for-beginners.md`

这个主题适合有 Java / Spring Boot 基础但 AI 经验较少的读者。现有文章已经覆盖 RAG 入门、检索评测、重排、混合检索、拒答门禁、去重和上下文压缩，但尚未单独解释 `similarityThreshold` 的含义、分数口径及如何用标注数据校准阈值。

## 一手资料核验结论

### 1. Spring AI 的稳定版本边界

- Spring 官方版本页在本次调研时将 Spring AI `2.0.2` 标为稳定版；`2.1.0-RC2` 属于预览版。因此文章示例应以 `2.0.2` API 为基线，不依赖 2.1 预览能力。
- Spring AI 2.0.x 官方入门文档说明其对应 Spring Boot 4.0.x / 4.1.x。文章如果给出完整依赖，应明确这一版本边界，避免读者直接套到旧 Boot 项目。

来源：

- https://docs.spring.io/spring-ai/reference/spring-projects.html
- https://docs.spring.io/spring-ai/reference/getting-started.html

### 2. `SearchRequest` 中阈值的官方语义

- `SearchRequest.Builder.similarityThreshold(double)` 接受 `[0, 1]` 范围内的值。
- 官方 Javadoc 将其定义为响应过滤下界：只返回相似度分数大于或等于阈值的文档。
- `0.0` 表示接受所有相似度结果，也就是关闭阈值过滤；`1.0` 表示要求精确匹配。
- Spring AI 2.0.2 Javadoc 特别写明：阈值过滤是客户端侧后处理，而非服务端过滤。文章应提醒读者：阈值不一定减少向量数据库已经执行的候选检索成本；不同 `VectorStore` 实现仍需核对实际行为。
- 默认 `topK` 是 4，默认阈值是 `0.0`。`topK` 控制最多拿多少候选，阈值控制哪些候选有资格留下，两者不是同一个旋钮。

来源：

- https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/vectorstore/SearchRequest.Builder.html
- https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/vectorstore/SearchRequest.html
- https://docs.spring.io/spring-ai/reference/api/vectordbs.html

### 3. Spring AI 的 RAG 接入位置

- `QuestionAnswerAdvisor` 可以通过 `SearchRequest.builder().similarityThreshold(...).topK(...).build()` 配置阈值和候选数。
- 模块化 RAG 流程可通过 `VectorStoreDocumentRetriever.builder().similarityThreshold(...).topK(...).vectorStore(...).build()` 配置。
- 官方文档说明 `RetrievalAugmentationAdvisor` 默认不允许检索上下文为空；空上下文时会指示模型不要回答。可以显式配置 `allowEmptyContext(true)`，但这会改变拒答边界，文章不应把它当作默认推荐。
- `Document.getScore()` 返回检索阶段设置的相关性分数，可能为 `null`。校准采样代码必须显式处理 `null`，但不应伪造默认分数。

来源：

- https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html
- https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/rag/retrieval/search/VectorStoreDocumentRetriever.html
- https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/document/Document.html

### 4. 为什么示例中的 `0.7` 或 `0.8` 不能直接当生产阈值

- Spring AI 文档中的 `0.7`、`0.8`、`0.50`、`0.73` 都是 API 示例，不是官方发布的通用质量标准。
- 分数分布受 embedding 模型、文本切分方式、语料领域、查询长度、距离度量、向量库实现及索引参数影响。任一项变化后，旧阈值都需要重新验证。
- Spring AI 对外抽象为“越接近 1 越相似”的分数，但底层数据库可能原生返回距离或相似度。例如 pgvector 的 `<=>` 返回余弦距离，而余弦相似度需要 `1 - cosine distance`；不能把数据库原始距离与 Spring AI `Document.score` 混为一谈。
- Qdrant 官方说明，一个 collection 的向量使用指定距离度量；Cosine 模式会在上传时归一化，并以归一化向量的点积实现。度量的选择取决于 encoder 的训练方式。这进一步说明跨模型、跨度量照搬阈值缺乏依据。

来源：

- https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html
- https://github.com/pgvector/pgvector
- https://qdrant.tech/documentation/manage-data/collections/

### 5. 可观测性边界

- Spring AI 官方可观测性文档列出了 `db.vector.query.similarity_threshold`、`db.vector.query.top_k`、`db.search.similarity_metric` 等向量检索属性，可用于记录线上实际阈值、Top-K 和度量。
- 向量查询内容和返回文档可能包含敏感数据，官方默认不导出响应内容；开启 `spring.ai.vectorstore.observations.log-query-response` 会有泄露风险。文章应建议记录分数、命中 ID、模型/索引版本等最小必要字段，不直接记录全文。

来源：

- https://docs.spring.io/spring-ai/reference/2.1/observability/index.html

注意：该链接属于 2.1 文档。观测字段可作为当前官方方向参考，但文章若以 2.0.2 为基线，应核对 2.0.2 对应页面或明确标注版本差异，不把 2.1 字段写成 2.0.2 的确定承诺。

## 建议文章主线

1. 从常见误区切入：复制官方示例的 `0.8` 后，可能出现“什么都搜不到”或“低质量片段仍被放进 Prompt”。
2. 用小白能理解的方式区分：
   - 距离：通常越小越近；
   - 相似度：通常越大越相似；
   - Spring AI 的 `similarityThreshold`：面向统一相似度语义的过滤下界。
3. 解释 `topK` 与阈值的组合：先取候选，再按阈值过滤时，可能少于 K 条甚至 0 条。
4. 建立最小校准集：每条查询标记相关文档 ID，另准备明确无答案的问题。
5. 先用 `similarityThresholdAll()` 或 `0.0` 收集候选分数分布，再离线遍历候选阈值。
6. 用业务代价选阈值：
   - 阈值低：召回更高，但噪声和幻觉风险上升；
   - 阈值高：精度更高，但可能漏掉可回答问题；
   - 高风险知识库更偏向精度和拒答，探索型搜索可偏向召回。
7. 阈值通过配置或版本化策略发布，绑定 embedding 模型、切分版本、向量库、距离度量和评测集版本。
8. 线上监控空召回率、低分命中率、引用正确率、用户纠错率；模型或索引变更后重新校准。

## 建议 Java / Spring AI 示例

### 生产检索配置

```java
SearchRequest searchRequest = SearchRequest.builder()
        .query(question)
        .topK(8)
        .similarityThreshold(0.72)
        .filterExpression("tenantId == '" + tenantId + "'")
        .build();

List<Document> documents = vectorStore.similaritySearch(searchRequest);
```

文章中必须说明 `0.72` 只是演示“校准后配置的阈值”，不是推荐通用值；生产代码应从经审核的配置读取。若展示租户过滤，宜用 `FilterExpressionBuilder` 避免字符串拼接，以上仅用于说明配置结构。

### 校准采样

```java
SearchRequest sampleRequest = SearchRequest.builder()
        .query(question)
        .topK(20)
        .similarityThresholdAll()
        .build();

List<Document> candidates = vectorStore.similaritySearch(sampleRequest);
for (Document candidate : candidates) {
    Double score = candidate.getScore();
    if (score == null) {
        throw new IllegalStateException("当前向量库实现未返回相关性分数");
    }
    // 将 queryId、documentId、score 与人工相关性标签写入离线评测结果。
}
```

这里应遵循当前项目偏好：分数缺失时尽早失败，不用 `0.0` 兜底掩盖实现差异。

### 阈值遍历的建议伪代码

对 `0.00` 到 `1.00` 的候选阈值逐个计算：

- 相关片段通过比例（召回侧）；
- 通过片段中相关片段占比（精度侧）；
- 无答案问题仍返回片段的比例（误放行率）；
- 空召回率；
- 最终端到端答案有依据率。

不要只用单个 F1 分数决定上线值。业务上“把错误证据送给模型”和“让系统拒答”通常代价不同，应先明确错误成本。

## 适用场景与不适用场景

### 适用

- 企业知识库问答需要控制低相关证据进入 Prompt。
- 系统需要在“回答”和“拒答”之间建立可测试门槛。
- embedding 模型、切分策略、向量库或距离度量即将迁移，需要比较新旧分数分布。
- 多租户或多知识域的分数分布明显不同，需要按域校准。

### 不适用

- 关键词精确匹配、编号查询、主键查询等确定性检索不应硬套向量阈值。
- 阈值不能替代租户/权限元数据过滤；权限过滤必须先保证候选范围正确。
- 阈值不能替代重排、引用验证或最终答案评测。
- 数据集极小且没有代表性查询标签时，不应声称已经得到可靠阈值。

## 常见坑

1. 把 Spring AI 示例数字当作生产推荐值。
2. 把 pgvector 原始余弦距离当成相似度，比较方向写反。
3. 只看正样本，不准备无答案问题，导致系统几乎从不拒答。
4. 先设高阈值再采样，低分段已被过滤，无法观察完整分布。
5. 只调阈值，不固定 embedding 模型、切分版本、距离度量和索引版本。
6. 把 `topK` 误认为“至少返回 K 条”；阈值过滤后结果可以少于 K 条。
7. 记录完整查询和文档正文来调试，造成隐私或业务资料泄露。
8. 用一个全局阈值覆盖差异很大的知识域，但没有分域评测依据。

## 建议引用的主要资料

1. Spring AI Vector Databases： https://docs.spring.io/spring-ai/reference/api/vectordbs.html
2. Spring AI SearchRequest.Builder 2.0.2 Javadoc： https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/vectorstore/SearchRequest.Builder.html
3. Spring AI RAG： https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html
4. Spring AI Document 2.0.2 Javadoc： https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/document/Document.html
5. Spring AI PgVector： https://docs.spring.io/spring-ai/reference/api/vectordbs/pgvector.html
6. pgvector 官方仓库： https://github.com/pgvector/pgvector
7. Qdrant Collections / Distance： https://qdrant.tech/documentation/manage-data/collections/
8. Spring AI 版本状态： https://docs.spring.io/spring-ai/reference/spring-projects.html

## 写作时必须保留的不确定性说明

- 不宣称存在适用于所有 embedding 模型、语料和向量库的“最佳阈值”。
- 不把某个向量库的原始分数范围推广到所有实现。
- 不把 Spring AI 2.1 预览文档中的观测字段无条件归属于 2.0.2。
- 若文章未对具体 `VectorStore` 源码或集成测试做验证，只能说 Spring AI API 的契约语义，不能断言所有实现都在数据库服务端执行阈值过滤。
