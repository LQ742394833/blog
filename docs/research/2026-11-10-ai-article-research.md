# 2026-11-10 AI 技术文章调研：Spring AI RAG 元数据增强

## 推荐主题

**推荐标题：**《Spring AI RAG 元数据增强入门：给切片补上关键词和上下文，再决定它怎样参与检索》

这个主题与近期已经发布的查询分解、相似度阈值、上下文压缩、RRF、HyDE、父子分块和索引版本治理不重复。它聚焦知识入库阶段的 `DocumentTransformer`，适合已经理解“切片—向量化—检索”主流程、但尚不了解元数据作用边界的 Java / Spring Boot 初学者。

## 一手资料结论

### 1. Spring AI 2.0.2 是当前稳定基线

- Spring AI 官方项目版本页将 `2.0.2` 列为 Stable，将 `2.1.0-RC2` 列为 Preview。
- 因此文章代码应以 2.0.2 的包名 `org.springframework.ai.model.transformer` 为基线；可以在版本提示中说明 2.1 已把 `KeywordMetadataEnricher` 和 `SummaryMetadataEnricher` 移到 `org.springframework.ai.chat.transformer`，但不应把 2.1 RC API 写成稳定能力。

来源：

- https://docs.spring.io/spring-ai/reference/spring-projects.html
- https://docs.spring.io/spring-ai/reference/2.1/upgrade-notes.html

### 2. 元数据增强位于 ETL 的 Transform 阶段

- 官方 ETL 文档把流程拆为 `DocumentReader`、`DocumentTransformer` 和 `DocumentWriter`。
- `Document` 同时包含文本、元数据以及可选媒体；因此关键词、摘要、来源、章节和业务版本等信息可以随切片一起进入后续存储流程。
- 推荐文章使用“读取 → 切分 → 补业务元数据 → AI 元数据增强 → 校验 → 写入 VectorStore”的线性流程讲解。

来源：

- https://docs.spring.io/spring-ai/reference/api/etl-pipeline.html
- https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/document/Document.Builder.html

### 3. KeywordMetadataEnricher 的确定行为

- `KeywordMetadataEnricher` 使用 `ChatModel` 从文档正文提取关键词。
- 2.0.2 的结果写入 `excerpt_keywords` 元数据键，值为逗号分隔字符串。
- Builder 可以指定 `keywordCount`，也可以传自定义 `PromptTemplate`；设置自定义模板时，`keywordCount` 不再决定模板行为。
- 关键词数必须大于等于 1；每个文档都要调用生成模型，因此必须计入费用、吞吐和失败重试设计。

来源：

- https://docs.spring.io/spring-ai/reference/api/etl-pipeline.html#_keywordmetadataenricher
- https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/model/transformer/KeywordMetadataEnricher.html
- https://docs.spring.io/spring-ai/docs/current/api/constant-values.html

### 4. SummaryMetadataEnricher 的确定行为

- `SummaryMetadataEnricher` 同样使用 `ChatModel`，可生成当前、前一、后一片段摘要。
- 对应的元数据键是 `section_summary`、`prev_section_summary`、`next_section_summary`。
- `PREVIOUS` / `CURRENT` / `NEXT` 是显式枚举；首尾切片不存在的相邻摘要不会凭空生成。
- 它适合帮助保留章节连续性，但前提是输入列表仍保持同一文档内的正确顺序；跨文档混排会把错误邻居写入元数据。

来源：

- https://docs.spring.io/spring-ai/reference/api/etl-pipeline.html#_summarymetadataenricher
- https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/model/transformer/SummaryMetadataEnricher.html
- https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/model/transformer/SummaryMetadataEnricher.SummaryType.html

### 5. 最重要的边界：写进 metadata 不等于一定改善向量召回

- Spring AI 官方向量库文档明确说明，写入向量库时，文档**文本内容**被转换为向量；metadata 主要用于保存附加信息和执行过滤表达式。
- `SearchRequest.filterExpression` 仅作用于 `Document` 的元数据键值。
- 因此不能笼统宣称“增加 `excerpt_keywords` 就会自动提升向量相似度”。是否把 metadata 拼入 embedding 输入取决于具体向量库/EmbeddingModel 的内容格式和 `MetadataMode` 配置；Spring AI 默认的 `TokenCountBatchingStrategy` 文档还明确指出其默认使用 `MetadataMode.NONE`。
- 文章应把三种用途分开：
  1. **过滤与治理元数据**：租户、权限、版本、来源等确定性字段；
  2. **展示与引用元数据**：标题、页码、链接、章节；
  3. **检索语义增强文本**：若确需让关键词/摘要参与 embedding，应显式构造用于向量化的文本，并通过离线评测验证，而不是假设任意 VectorStore 会自动采用 metadata。

来源：

- https://docs.spring.io/spring-ai/reference/api/vectordbs.html
- https://docs.spring.io/spring-ai/reference/api/vectordbs.html#_searchrequest_builder
- https://docs.spring.io/spring-ai/reference/api/vectordbs.html#_batching_strategy

## 建议文章结构

1. 背景：切片太短会丢标题、章节和上下文，裸正文难以治理。
2. 核心概念：正文、metadata、embedding 输入、过滤条件是四个不同概念。
3. 两个官方增强器：关键词与相邻摘要的输入输出。
4. 适用场景：企业术语补充、章节连续性、检索后展示、过滤治理。
5. 不适用场景：权限字段由模型生成、把模型摘要当事实、默认认为 metadata 会参与 embedding。
6. Spring Boot 代码：稳定版 2.0.2 的导入包；保持每个源文档内的切片顺序。
7. 工程流程：批量、限流、缓存、失败即暴露、版本绑定、重建索引。
8. 评测：对照裸切片与显式语义增强文本，比较 Recall@K / MRR / nDCG，同时检查权限过滤零泄漏。
9. 常见坑：跨文档相邻摘要、重复增强、成本失控、生成关键词漂移、包名混用。
10. 总结与参考资料。

## 推荐代码边界

- 示例使用 Spring AI 2.0.2：
  - `org.springframework.ai.model.transformer.KeywordMetadataEnricher`
  - `org.springframework.ai.model.transformer.SummaryMetadataEnricher`
- 业务确定性字段（`tenantId`、`documentVersion`、`sourceUri`、`acl`）必须来自可信业务系统，不能让 ChatModel 生成。
- 不添加静默回退：增强失败应中止该批次或明确记录失败状态，不能把半增强数据冒充完整索引。
- 如果示例把关键词/摘要拼进待向量化正文，必须保留原始正文和稳定来源字段，并说明这是应用层显式设计，不是框架自动行为。

## 建议引用清单

1. Spring AI Versions：https://docs.spring.io/spring-ai/reference/spring-projects.html
2. Spring AI ETL Pipeline：https://docs.spring.io/spring-ai/reference/api/etl-pipeline.html
3. Spring AI Vector Databases：https://docs.spring.io/spring-ai/reference/api/vectordbs.html
4. KeywordMetadataEnricher API：https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/model/transformer/KeywordMetadataEnricher.html
5. SummaryMetadataEnricher API：https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/model/transformer/SummaryMetadataEnricher.html
6. Spring AI 2.1 Upgrade Notes：https://docs.spring.io/spring-ai/reference/2.1/upgrade-notes.html
