# 2026-11-09 AI 技术文章调研：Spring AI RAG 查询分解

## 推荐选题

**推荐标题：**《Spring AI RAG 查询分解入门：复杂问题别只做一次向量检索》

**建议文件名：** `spring-ai-rag-query-decomposition-for-beginners.md`

这个主题适合有 Java / Spring Boot 基础但 AI 经验较少的读者。现有文章已经覆盖查询改写与扩展、查询路由、HyDE、混合检索、RRF、重排和上下文压缩，但未发现以“把多跳问题拆成可独立检索的子问题”为主线的文章。查询分解与普通同义改写不同：前者追求覆盖原问题所需的不同证据面，后者通常追求用不同表述表达相近的信息需求。

## 一手资料核验结论

### 1. Spring AI 版本边界

- 本次调研时，Spring AI 官方参考文档将 `2.0.2` 列为 Stable，将 `2.1.0-RC2` 列为 Preview。
- 文章示例应以稳定版 `2.0.2` 为基线。查询分解不需要依赖 2.1 预览 API。
- Spring AI `2.0.2` 已提供模块化 RAG API，包括 `QueryExpander`、`MultiQueryExpander`、`DocumentRetriever`、`DocumentJoiner`、`DocumentPostProcessor` 和 `RetrievalAugmentationAdvisor`。

来源：

- https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html
- https://github.com/spring-projects/spring-ai/releases/tag/v2.0.2
- https://docs.spring.io/spring-ai/docs/current/api/allclasses-index.html

### 2. 为什么单次检索难以回答多跳问题

- ACL 2025 原始论文指出，多跳问题所需事实常分散在多个彼此独立的文档中。把整个复杂问题只编码一次，检索器可能返回一篇概览性文档，却遗漏回答比较、因果或关联问题所需的各个独立证据。
- 论文给出的典型模式是：先由 LLM 把复杂问题拆成较简单、聚焦事实的子问题；分别检索；合并并去重候选；再依据原始问题重排；最后只把最相关的证据交给生成模型。
- 论文的方法始终保留原始问题，与子问题一起检索，以降低分解错误导致基线召回完全丢失的风险。
- 论文在 MultiHop-RAG 与 HotpotQA 上报告了提升，但这些数字只适用于其数据集、模型与实验配置，文章不能把它们写成企业知识库的保证值。

来源：

- https://aclanthology.org/2025.acl-srw.32/
- https://aclanthology.org/2025.acl-srw.32.pdf
- https://github.com/Wecoreator/qd_rag

### 3. Spring AI 的 `MultiQueryExpander` 可承载查询分解

- Spring AI 2.0.2 官方 RAG 文档把 Query Expansion 定义为：把输入扩展为多个查询，用于改写不良查询，或把复杂问题拆成更简单的子查询。
- `MultiQueryExpander` 使用 LLM 产生多个语义多样的查询，`numberOfQueries(int)` 控制查询数，`promptTemplate(...)` 可自定义提示词。
- 默认情况下，它会把原始查询包含在扩展结果中；可以通过 `includeOriginal(false)` 关闭。查询分解场景建议保留默认值，因为原问题是防止约束丢失的重要基线。
- `MultiQueryExpander` 的默认定位同时包含“多视角改写”和“复杂问题拆分”。若文章要实现严格的查询分解，必须自定义提示词，要求每个子问题自包含、保留实体/时间/范围约束、只覆盖一个事实缺口，并明确不允许生成原问题之外的新目标。

来源：

- https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html
- https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/rag/preretrieval/query/expansion/MultiQueryExpander.html
- https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/rag/preretrieval/query/expansion/MultiQueryExpander.Builder.html

### 4. 模块化 RAG 的组合位置

- `RetrievalAugmentationAdvisor.Builder.queryExpander(QueryExpander)` 可直接接入扩展器；之后由 `DocumentRetriever` 对每个查询取回文档，再由 `DocumentJoiner` 合并结果。
- `VectorStoreDocumentRetriever` 支持 `topK`、相似度阈值和元数据过滤。权限、租户、文档状态等硬约束必须在每个子查询检索时生效，不能等候选合并后再补权限过滤。
- `ConcatenationDocumentJoiner` 可合并多个查询的结果；遇到重复文档保留第一次出现的项，文档原分数保持不变。不同子查询产生的相似度分数未必可直接横向比较，因此不能简单把所有结果按原始向量分数全局排序后称为“重排”。
- `DocumentPostProcessor` 是去重之后执行重排、降噪或上下文压缩的扩展点。ACL 论文以原问题对合并候选进行重排，目的是在扩大覆盖面的同时压回噪声。
- 官方 Javadoc 显示 `RetrievalAugmentationAdvisor.Builder` 还可注入 `TaskExecutor` 或 Reactor `Scheduler`。这说明框架允许控制多查询检索的执行资源，但文章不应在未核对具体执行语义时宣称一定并行或给出固定性能提升。

来源：

- https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/rag/advisor/RetrievalAugmentationAdvisor.Builder.html
- https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/rag/retrieval/search/DocumentRetriever.html
- https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html
- https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/rag/retrieval/join/ConcatenationDocumentJoiner.html

### 5. 查询改写、查询扩展与查询分解要区分

| 技术 | 目标 | 输出关系 | 典型问题 |
| --- | --- | --- | --- |
| 查询改写 | 去掉歧义、冗余，使查询更适合检索 | 新查询通常替代原查询 | “那个框架怎么配？”改成自包含问题 |
| 多查询扩展 | 从多个表述或视角提高召回 | 多个查询可以语义近似 | “Spring AI MCP”扩展出配置、传输、鉴权视角 |
| 查询分解 | 覆盖复杂问题所需的多个独立事实 | 子问题各自解决一个信息缺口 | 比较两个方案前，分别查成本、性能、限制 |

- Spring AI 的 `RewriteQueryTransformer` 返回单个 `Query`，适合改写含糊或冗长查询。
- `MultiQueryExpander` 返回 `List<Query>`，因此更适合作为分解的承载组件，但是否真的“分解”由提示词和输出质量决定，不能仅因返回多个查询就视为成功分解。

来源：

- https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/rag/preretrieval/query/transformation/RewriteQueryTransformer.html
- https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/rag/preretrieval/query/expansion/MultiQueryExpander.html

## 建议文章主线

1. 用“比较 A、B 两个方案在成本、能力和限制上的差异”说明单向量查询可能只命中概览页。
2. 解释多跳问题与查询分解：复杂问题不是语言更长，而是答案依赖多个独立证据。
3. 区分查询改写、多查询扩展与查询分解，避免把同义句生成误当作证据面拆分。
4. 展示流水线：复杂问题 → 子问题 → 每个子问题检索 → 权限内合并去重 → 以原问题重排 → 证据门禁 → 生成答案。
5. 用 Spring AI 2.0.2 的 `MultiQueryExpander` 自定义提示词，并接入 `RetrievalAugmentationAdvisor`。
6. 强调必须保留原查询、限制子问题数量、继承实体/时间/租户约束，并记录原问题与子问题的映射。
7. 对简单事实问题先走直接检索，不要无条件分解；否则会增加一次模型调用、多次向量检索和噪声。
8. 用多跳评测集验证：不仅看最终答案，还要看每个必需证据是否被召回。

## 建议 Java / Spring AI 示例

```java
PromptTemplate decompositionPrompt = new PromptTemplate("""
        你负责把复杂检索问题拆成可独立检索的子问题。
        要求：
        1. 每个子问题只覆盖一个事实缺口；
        2. 保留原问题中的实体、时间、范围和限定条件；
        3. 不添加原问题没有要求的新目标；
        4. 最多生成 4 个子问题。

        原问题：{query}
        """);

MultiQueryExpander queryExpander = MultiQueryExpander.builder()
        .chatClientBuilder(chatClientBuilder)
        .promptTemplate(decompositionPrompt)
        .numberOfQueries(4)
        .includeOriginal(true)
        .build();

Advisor ragAdvisor = RetrievalAugmentationAdvisor.builder()
        .queryExpander(queryExpander)
        .documentRetriever(VectorStoreDocumentRetriever.builder()
                .vectorStore(vectorStore)
                .topK(5)
                .similarityThreshold(0.72)
                .filterExpression(() -> new FilterExpressionBuilder()
                        .eq("tenantId", TenantContextHolder.getTenantId())
                        .build())
                .build())
        .build();
```

写作时需要进一步对照当前项目依赖中的 `PromptTemplate` 构造方式和模板变量名称。官方默认模板的输入变量及自定义模板契约应以 2.0.2 Javadoc/源码为准；若不能确认 `{query}` 是否是正确变量名，不要把上面的片段直接写成可复制运行的最终代码。最稳妥的文章示例可以展示 `MultiQueryExpander` 的标准构建方式，再通过文字或经过源码核对后的模板说明表达分解约束。

## 适用场景与不适用场景

### 适用

- 比较多个产品、供应商或版本，需要分别取回各自证据。
- 答案依赖多个文档中的事实，例如“先找负责人，再找其项目状态”。
- 用户问题同时包含多个明确维度，如成本、性能、合规限制。
- 已有向量索引无需改造，希望通过查询侧增强提高多跳召回。

### 不适用

- 主键、编号、精确名称查询，应优先使用确定性数据库或关键词检索。
- 简单单跳事实问答，无条件分解只会增加成本和延迟。
- 子问题之间存在强顺序依赖，后一个问题必须使用前一个答案时，静态一次性分解不足，应使用迭代检索或工作流状态机。
- 权限范围无法在每次子查询中强制执行时，不应启用多查询检索。
- 没有候选去重、重排或上下文预算时，盲目增加子查询会放大噪声。

## 常见坑

1. 把“生成四个同义句”当作查询分解，实际没有增加证据覆盖面。
2. 子问题遗漏时间、地区、租户或版本约束，检索到语义相关但业务错误的文档。
3. 不保留原始查询，分解失败后连基础召回也丢失。
4. 每个子问题都取较大的 Top-K，最终上下文爆炸，模型反而被噪声干扰。
5. 跨子问题直接比较向量相似度分数，不考虑查询不同导致分数不可比。
6. 只做拼接和去重，不以原问题重排或验证候选是否共同覆盖答案。
7. 将租户或权限过滤放到合并后，导致越权文档已经进入中间结果、日志或缓存。
8. 不限制分解数量和超时，单个用户问题扇出成大量模型与向量库请求。
9. 只评估最终回答，没有标注“回答必须具备的证据集合”，无法定位漏召回发生在哪个子问题。

## 建议评测方式

- 准备同时包含单跳问题和多跳问题的评测集，避免系统为少量复杂问题牺牲全部简单请求的成本。
- 为多跳问题标注必需证据集合，而不是只标一个答案字符串。
- 至少记录：分解成功率、子问题约束保留率、必需证据 Recall@K、合并后候选数、重排后证据覆盖率、最终答案有依据率、平均模型调用次数、向量检索次数与 P95 延迟。
- 做消融对比：直接检索、只做分解、只做重排、分解加重排。ACL 论文也采用组件拆分对比，能帮助判断收益来自哪一层。
- 上线建议先做复杂度路由，仅对多实体、多维比较或已知多跳模板启用分解，并设置最大子问题数、总候选数和总耗时预算。

## 建议引用的主要资料

1. Spring AI 2.0.2 RAG 官方文档：https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html
2. Spring AI `MultiQueryExpander` 2.0.2 Javadoc：https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/rag/preretrieval/query/expansion/MultiQueryExpander.html
3. Spring AI `RetrievalAugmentationAdvisor.Builder` 2.0.2 Javadoc：https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/rag/advisor/RetrievalAugmentationAdvisor.Builder.html
4. Spring AI Vector Databases 官方文档：https://docs.spring.io/spring-ai/reference/api/vectordbs.html
5. ACL 2025 Question Decomposition for Retrieval-Augmented Generation：https://aclanthology.org/2025.acl-srw.32/
6. 论文作者官方代码：https://github.com/Wecoreator/qd_rag
7. Spring AI 2.0.2 Release：https://github.com/spring-projects/spring-ai/releases/tag/v2.0.2

## 写作时必须保留的不确定性说明

- 不宣称查询分解对所有问题都有收益；简单问题上它通常增加成本和延迟，并可能引入语义漂移。
- 不把 ACL 论文的实验提升数字推广为企业私有知识库的预期收益。
- 不把 `MultiQueryExpander` 默认输出等同于严格的查询分解；需要自定义提示词并评测约束保留率。
- 不宣称多个子查询的检索一定并行；具体执行方式需以 Spring AI 2.0.2 实现与配置为准。
- 不给出未经业务数据校准的通用 `topK`、相似度阈值或子问题数量。
- 若未进一步核对 `PromptTemplate` 的输入变量契约，不发布声称可直接运行的自定义模板代码。
