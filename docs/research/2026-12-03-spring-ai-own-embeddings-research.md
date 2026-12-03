# Spring AI 2.1 自带向量调研笔记

## 推荐选题

**推荐标题：**《Spring AI 2.1 自带向量入门：已有 Embedding 时，别再让 VectorStore 重算一遍》

**建议文件名：**`spring-ai-own-embeddings-for-beginners.md`

**主题价值：**仓库现有文章仍保留“通用 `VectorStore` 不支持直接写入预计算向量”的旧版本结论。Spring AI 2.1.0 已新增统一的 `upsert(List<EmbeddedDocument>)` 与 `similaritySearch(float[], SearchRequest)`，适合单独写一篇版本演进与工程落地文章。

## 去重检查

- 已用 `rg` 检索 `docs/articles` 中的标题与正文。
- 仓库有 Embedding 基础、批处理缓存、模型迁移、多语言 RAG、量化等文章，但没有独立介绍 Spring AI 2.1 自带向量 API 的文章。
- `spring-ai-embedding-batch-cache-for-beginners.md` 提到旧版本下需要使用向量库原生写入能力，本文可明确标注这是 2.1.0 之前的历史限制，而不是批评旧文。

## 版本与 API 事实

### 1. 稳定版本

- Spring AI `2.1.0` 已于 2026-11-20 发布 GA，并在 GitHub Releases 中标记为 Latest。
- `EmbeddedDocument`、`VectorStore.upsert(...)` 和带 `float[]` 的相似度查询均标注 `Since: 2.1.0`。
- 文章应以 2.1.0 GA 为基线，不引用 2.1.1-SNAPSHOT 独有接口。

### 2. 写入入口

```java
Document document = Document.builder()
        .id(stableDocumentId)
        .text(chunkText)
        .metadata("tenantId", tenantId)
        .metadata("embeddingModel", embeddingModelName)
        .build();

float[] embedding = externalEmbeddingPipeline.embed(chunkText);

vectorStore.upsert(List.of(new EmbeddedDocument(document, embedding)));
```

`EmbeddedDocument` 把一个 `Document` 与调用方已计算的 `float[]` 向量配对。`upsert` 不会调用 VectorStore 自己配置的 `EmbeddingModel`，而是按原样持久化调用方提供的向量。

`EmbeddedDocument` 在构造时拒绝以下输入：

- `Document` 为 `null`；
- 向量为 `null` 或空数组；
- 向量含 `NaN`、正无穷或负无穷。

其向量数组在构造和访问时都会防御性复制，交付后不能通过原数组修改对象内部的向量。

### 3. 查询入口

```java
float[] queryEmbedding = externalEmbeddingPipeline.embed(question);

SearchRequest request = SearchRequest.builder()
        .topK(5)
        .similarityThreshold(0.7)
        .filterExpression("tenantId == 'acme'")
        .build();

List<Document> documents = vectorStore.similaritySearch(queryEmbedding, request);
```

`similaritySearch(float[], SearchRequest)` 直接使用调用方提供的查询向量，不会调用 VectorStore 自带的 EmbeddingModel。`SearchRequest` 仍负责 `topK`、相似度阈值和元数据过滤；即使设置了 query text，该文本也会被忽略。

### 4. 与 `add` 的区别

| 维度 | `add(List<Document>)` | `upsert(List<EmbeddedDocument>)` |
| --- | --- | --- |
| 向量来源 | VectorStore 配置的 EmbeddingModel | 调用方提供 |
| 重复 ID | 行为由具体向量库决定 | 明确定义为按 ID 替换 |
| 适合场景 | 普通文本即时入库 | 批量 API、离线流水线、迁移、多模态向量 |
| 模型调用 | 会发生 | 不发生 |

`upsert` 的 replace-by-id 语义使稳定 ID 的入库任务可以安全重跑，不会因为同一输入产生重复行。

### 5. 失败不是事务承诺

一次 `upsert` 中某个条目失败时方法会抛异常，但底层可能已写入部分条目。API 不保证整个 List 原子提交。工程实现应：

1. 使用由业务主键与切片版本确定的稳定 ID；
2. 将整批结果视为未知，而不是假设全部回滚；
3. 修复原因后重试整批，依赖 replace-by-id 收敛；
4. 对大批量任务分块，并记录批次状态和失败原因。

这与仓库现有“未知结果对账”主题相似，但本文聚焦 VectorStore 2.1 API 的具体写入契约。

## 支持范围

Spring AI 2.1 GA 官方参考文档列出的支持实现共有 11 个：

- pgvector
- Redis
- Elasticsearch
- Qdrant
- OpenSearch
- Chroma
- MariaDB
- MongoDB Atlas
- Typesense
- Neo4j
- Couchbase

两个新方法都是 opt-in 默认方法。未实现它们的 VectorStore 会抛出 `UnsupportedOperationException`，因此不能只凭接口存在就断言所有向量库都支持。自定义 `AbstractObservationVectorStore` 实现需要实现 `doUpsert` / `doSimilaritySearch(float[], SearchRequest)`，并分别声明 `supportsUpsert()` / `supportsQueryEmbeddingSearch()`。

## 工程边界

### 1. 同维度不等于同语义空间

框架能校验空数组、非有限数以及已知的索引维度，却无法判断两组同维度向量是否来自兼容模型。文档向量和查询向量必须来自可比较的同一模型、版本与任务设置。否则请求可能正常返回，但结果没有语义意义。

建议在元数据或索引版本中保存：

- 模型供应商与模型名；
- 模型版本或发布标识；
- 向量维度；
- 文档/查询任务类型或 input type；
- 归一化策略；
- 入库流水线版本。

模型切换时建立新索引或新版本分区，不要让新查询向量与旧文档向量混用。

### 2. 多模态不是随便混用向量

图片向量与文本查询向量只有在模型明确支持跨模态对齐时才可比较。官方示例使用同一个 `VertexAiMultimodalEmbeddingModel` 嵌入商品图片与查询文本。不能把任意图像模型输出与任意文本 Embedding 拼到同一索引。

向量库通常持久化 ID、文本、元数据与向量，不能持久化 Spring AI `Document` 中的原始媒体。官方示例把图片放在外部对象存储，将 URL 放入 `DocumentMetadata.CONTENT_REF`，并用空文本构造可持久化的引用 Document；Spring AI 不会替应用下载该图片。

### 3. 维度与索引配置

写入前应确保向量维度与索引一致。例如官方示例的 1408 维向量需为 pgvector 配置 `spring.ai.vectorstore.pgvector.dimensions=1408`，或在 builder 中设置 dimensions。已有表的 vector 列宽度也必须兼容。

Spring AI 会在能获知索引维度时先校验整批向量，维度不匹配则阻止写入。若无法获知维度，多数实现会把校验交给数据库。Redis 可能接受错误维度但导致文档无法检索，因此 Spring AI 在无法确定 Redis 预期维度时会提前抛异常。

### 4. 适用与不适用场景

适用：

- 使用供应商离线 Batch API 计算向量；
- 其他团队统一维护 Embedding 流水线；
- 从旧系统迁移已有向量；
- 对图片、音频或视频片段生成多模态向量；
- 需要独立控制查询向量的模型与参数；
- 避免重复计算已有向量。

不适用：

- 普通文本且 VectorStore 自带模型已满足需求；
- 无法证明查询与文档向量属于同一空间；
- 目标 VectorStore 尚未 opt-in 支持；
- 业务只想“省一次模型调用”，但无法治理向量版本与重建流程。

## 建议文章结构

1. 从离线 Batch 已有向量却被 `add()` 重算的问题切入。
2. 解释 Embedding、向量空间与 VectorStore 的职责边界。
3. 对比 `add`、`upsert` 和两种 similaritySearch。
4. 给出 Spring Boot 文本离线入库示例。
5. 给出图片向量 + 文本查询的多模态示意，明确模型兼容前提。
6. 讲清稳定 ID、部分写入、整批重试和版本元数据。
7. 列出支持矩阵、维度校验与 `UnsupportedOperationException`。
8. 给出上线检查清单与总结。

## 一手资料

1. [Spring AI 2.1.0 GA 发布公告](https://spring.io/blog/2026/11/20/spring-ai-2-1-0-GA-available-now/)
2. [Using Your Own Embeddings in Spring AI 2.1](https://spring.io/blog/2026/10/28/spring-ai-upsert-own-embeddings/)
3. [Spring AI Vector Databases 官方参考文档](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
4. [Spring AI 2.1.0 `EmbeddedDocument` Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/vectorstore/EmbeddedDocument.html)
5. [Spring AI 2.1.0 `VectorStore` Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/vectorstore/VectorStore.html)
6. [Spring AI 2.1.0 `VectorStoreRetriever` Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/vectorstore/VectorStoreRetriever.html)
7. [Spring AI v2.1.0 GitHub Release](https://github.com/spring-projects/spring-ai/releases/tag/v2.1.0)

## 写作时需避免的错误

- 不要继续写“通用 VectorStore 无法写预计算向量”；该结论只适用于 2.1.0 以前。
- 不要说所有 VectorStore 都支持新 API；默认方法可能抛 `UnsupportedOperationException`。
- 不要把一次 List upsert 描述成数据库事务；底层可能部分写入。
- 不要认为维度一致就代表向量兼容；框架无法检测语义空间不一致。
- 不要把多模态能力归功于向量库；跨模态可比性由 Embedding 模型提供。
- 不要声称 `upsert` 会持久化原始图片或音频；向量库保存的是引用 Document、元数据和向量。
