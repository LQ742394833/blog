---
title: Spring AI 2.1 自带向量入门：已有 Embedding 时，别再让 VectorStore 重算一遍
description: 面向 Java 初学者讲清 Spring AI 2.1 的 EmbeddedDocument、预计算向量写入与查询，以及稳定 ID、模型版本和失败重试等工程边界。
date: 2026-12-03
tags:
  - Spring AI
  - Embedding
  - VectorStore
  - RAG
  - Java
category: RAG 与知识库检索
domain: rag-retrieval
level: L1-入门
articleType: guide
---

# Spring AI 2.1 自带向量入门：已有 Embedding 时，别再让 VectorStore 重算一遍

你的离线任务已经用批量接口算好了几十万条向量，迁移程序也能从旧系统读出原向量。结果写入 Spring AI `VectorStore` 时，应用又调用一次 `EmbeddingModel`——时间和费用都花了两遍。

Spring AI 2.1.0 为这个问题提供了统一入口：用 `EmbeddedDocument` 携带已经算好的向量，通过 `VectorStore.upsert(...)` 写入；查询时也可以把预先生成的查询向量交给 `similaritySearch(float[], SearchRequest)`。这两个入口都不会再次调用 `VectorStore` 配置的 `EmbeddingModel`。

不过，“能直接写向量”并不等于“把任意 `float[]` 塞进去就行”。真正难的部分是保证文档向量和查询向量属于同一个语义空间，并把模型版本、稳定 ID、失败重试和索引维度治理好。

## 一、背景：为什么已有向量还会被重算

常规的 Spring AI 入库流程很简单：

```java
vectorStore.add(documents);
```

`add` 接收的是 `Document`。向量库需要先调用自己配置的 `EmbeddingModel`，把文本变成向量，再保存文档、元数据和向量。这很适合在线、小批量、由一个应用完整负责的知识库。

但企业项目经常已经在别处完成了向量计算：

- 使用模型供应商的离线 Batch API 降低大批量计算成本；
- 由统一的数据平台负责切片、脱敏和 Embedding；
- 从旧向量库迁移已有数据，不希望重新计算；
- 图片、音频等内容由专门的多模态模型生成向量；
- 查询向量需要使用与文档入库完全相同的自定义参数。

在 Spring AI 2.1.0 之前，通用 `VectorStore` 没有统一的预计算向量入口，应用通常只能调用具体向量库的原生客户端。2.1.0 新 API 解决的是这层接口缺口，但不会替你解决向量治理问题。

## 二、小白先理解三个概念

### 1. Embedding 是什么

Embedding 是一组浮点数，用来表示文本、图片或其他内容的语义特征。语义相近的内容，在同一向量空间中的距离通常也更近。

例如，下列数组只是示意：

```text
“如何重置密码” -> [0.12, -0.31, 0.88, ...]
“忘记密码怎么办” -> [0.10, -0.29, 0.84, ...]
```

真实模型常会输出数百或数千维向量。维度相同只是存储前提，不代表两个向量一定可比较。

### 2. 向量空间为什么必须一致

向量的每个数字没有脱离模型后的通用含义。同样是 1024 维，模型 A 与模型 B 的坐标系也可能完全不同；同一个模型使用不同任务类型、输入类型或归一化策略时，也可能产生不兼容的结果。

因此，下面这个组合即使能成功查询，结果也没有可靠的语义意义：

```text
文档向量：模型 A 生成
查询向量：模型 B 生成
共同点：都恰好是 1024 维
```

Spring AI 可以检查数组为空、包含 `NaN`、包含无穷值或已知维度不匹配，却无法判断“同维度但不同语义空间”。这必须由业务系统治理。

### 3. VectorStore 负责什么

`VectorStore` 统一了文档写入、相似度查询和元数据过滤。2.1.0 之后，它支持两条路径：

| 路径 | 向量由谁生成 | 典型入口 |
| --- | --- | --- |
| 普通路径 | `VectorStore` 配置的 `EmbeddingModel` | `add(List<Document>)`、`similaritySearch(SearchRequest)` |
| 自带向量路径 | 调用方提前生成 | `upsert(List<EmbeddedDocument>)`、`similaritySearch(float[], SearchRequest)` |

自带向量路径是“绕过重复计算”，不是“绕过数据质量和权限规则”。

## 三、适用场景与不适用场景

### 适合使用

- 已通过离线或批量任务获得文档向量；
- 迁移旧系统中的向量，并且能确认模型与参数；
- Embedding 流水线由独立团队或平台统一维护；
- 使用同一个跨模态模型生成图片向量和文本查询向量；
- 希望独立控制查询向量生成过程，同时保留 Spring AI 的过滤与检索抽象。

### 不适合使用

- 普通文本实时入库，现有 `EmbeddingModel` 已满足要求；
- 不知道历史向量由什么模型和参数生成；
- 只确认了维度相同，无法证明语义空间兼容；
- 目标 `VectorStore` 实现尚未支持新 API；
- 没有索引版本、重建流程和失败重试机制，只想少调用一次模型。

如果无法证明向量兼容，重新计算通常比把错误数据静默混入索引更安全。

## 四、工程落地：写入调用方已有的向量

下面以“外部 Embedding 流水线已经返回向量”为例。示例中的 `ExternalEmbeddingPipeline` 是业务接口，用于突出 Spring AI 侧的调用方式。

```java
import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.EmbeddedDocument;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.stereotype.Service;

import java.util.List;

/**
 * 知识切片向量入库服务。
 *
 * <p>适用于向量已由外部批量流水线生成的场景，核心协作对象是业务向量流水线与 Spring AI VectorStore。</p>
 */
@Service
public class KnowledgeEmbeddingImportService {

    private final VectorStore vectorStore;
    private final ExternalEmbeddingPipeline externalEmbeddingPipeline;

    public KnowledgeEmbeddingImportService(VectorStore vectorStore,
            ExternalEmbeddingPipeline externalEmbeddingPipeline) {
        this.vectorStore = vectorStore;
        this.externalEmbeddingPipeline = externalEmbeddingPipeline;
    }

    /**
     * 将指定知识切片及其预计算向量写入向量库。
     *
     * @param articleId 文章业务主键
     * @param chunkNo 切片序号
     * @param content 切片正文
     * @param tenantId 租户标识
     */
    public void upsertChunk(Long articleId, int chunkNo, String content, String tenantId) {
        // MAIN 稳定 ID 同时绑定业务主键、切片序号与流水线版本，保证任务重跑时替换原记录。
        String pipelineVersion = "knowledge-v3";
        String documentId = articleId + ":" + chunkNo + ":" + pipelineVersion;

        float[] embedding = externalEmbeddingPipeline.embedDocument(content);

        Document document = Document.builder()
                .id(documentId)
                .text(content)
                .metadata("tenantId", tenantId)
                .metadata("embeddingProvider", "example-provider")
                .metadata("embeddingModel", "example-embedding-model")
                .metadata("embeddingDimension", embedding.length)
                .metadata("pipelineVersion", pipelineVersion)
                .build();

        // MAIN upsert 直接保存已有向量，不会再次调用 VectorStore 配置的 EmbeddingModel。
        vectorStore.upsert(List.of(new EmbeddedDocument(document, embedding)));
    }
}
```

`EmbeddedDocument` 会校验 `Document` 和向量不为空，并拒绝 `NaN`、正无穷或负无穷等无效值。它还会防御性复制数组，调用方后续修改原数组不会改变对象内部数据。

### 为什么 ID 要稳定

`upsert` 的核心语义是“相同 ID 则替换”。如果每次重跑都生成随机 UUID，同一切片会变成多条记录，重试无法收敛。

稳定 ID 应由真正决定内容版本的业务字段组成，例如：

```text
articleId + chunkNo + pipelineVersion
```

当切片规则或 Embedding 模型发生变化时，提升 `pipelineVersion`，写入新索引或新版本分区；验证通过后再切换查询流量。不要让新查询向量与旧文档向量长期混在同一个逻辑索引中。

## 五、使用已有查询向量检索

文档由外部流水线生成向量后，查询也必须进入兼容的向量空间：

```java
import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.SearchRequest;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.stereotype.Service;

import java.util.List;

/**
 * 知识库向量检索服务。
 *
 * <p>负责生成与文档索引兼容的查询向量，并执行租户隔离后的相似度检索。</p>
 */
@Service
public class KnowledgeVectorSearchService {

    private final VectorStore vectorStore;
    private final ExternalEmbeddingPipeline externalEmbeddingPipeline;

    public KnowledgeVectorSearchService(VectorStore vectorStore,
            ExternalEmbeddingPipeline externalEmbeddingPipeline) {
        this.vectorStore = vectorStore;
        this.externalEmbeddingPipeline = externalEmbeddingPipeline;
    }

    /**
     * 在指定租户的知识库中检索相似切片。
     *
     * @param question 用户问题
     * @param tenantId 当前租户标识
     * @return 按相似度排序的知识切片
     */
    public List<Document> search(String question, String tenantId) {
        float[] queryEmbedding = externalEmbeddingPipeline.embedQuery(question);

        SearchRequest request = SearchRequest.builder()
                .topK(5)
                .similarityThreshold(0.70)
                .filterExpression("tenantId == '" + tenantId + "'")
                .build();

        // MAIN 直接以调用方提供的查询向量检索，不触发 VectorStore 内置模型计算。
        return vectorStore.similaritySearch(queryEmbedding, request);
    }
}
```

这里仍然可以使用 `topK`、相似度阈值和元数据过滤。示例为突出 API 主线而直接拼接过滤表达式；真实项目应复用当前向量库支持的参数化过滤构造方式，并保证 `tenantId` 来自服务端认证上下文，而不是直接相信请求参数。

阈值 `0.70` 也只是示例。不同模型、距离度量和数据集的分数分布不同，应使用真实正负样本校准，不要复制一个“通用阈值”。

## 六、配置索引维度，而不是等数据库报错

调用方提供的向量维度必须与目标索引一致。以 pgvector 为例，若模型输出 1408 维向量，可以明确配置：

```yaml
spring:
  ai:
    vectorstore:
      pgvector:
        dimensions: 1408
```

已有表中的 `vector` 列维度也必须兼容。Spring AI 在能够获知预期维度时会提前校验整批数据；无法获知时，校验可能由数据库完成。维度错误不应通过截断、补零或默认值掩盖，因为那会改变向量含义。

## 七、批量 upsert 失败后，不能假设全部回滚

`upsert(List<EmbeddedDocument>)` 表示一批写入，但接口没有承诺底层一定使用单个数据库事务。某条数据失败时，方法会抛异常，前面的部分记录却可能已经成功。

正确的工程思路是：

1. 用稳定 ID 让同一批次可以安全重跑；
2. 将异常批次标记为“结果未知”，不要直接记录为“全部失败”；
3. 修复错误后重试整批，让相同 ID 的记录收敛到目标版本；
4. 大任务分块处理，记录批次号、流水线版本、开始时间和失败原因；
5. 对关键迁移任务增加写入后抽样查询或数量对账。

不要为“让流程继续”而吞掉异常，也不要在捕获异常后伪造成功结果。部分写入是需要显式治理的状态。

## 八、并不是所有 VectorStore 都自动支持

两个新方法是 `VectorStore` 上的可选能力。未实现的向量库会抛出 `UnsupportedOperationException`，因此不能仅凭项目已升级到 2.1.0 就判断可用。

Spring AI 2.1 GA 文档列出的支持实现包括：

- pgvector、Redis、Elasticsearch、Qdrant、OpenSearch；
- Chroma、MariaDB、MongoDB Atlas、Typesense；
- Neo4j、Couchbase。

具体支持状态仍应以项目锁定版本的官方文档和集成测试为准。自定义 `VectorStore` 实现还需要显式实现对应能力；升级依赖不会自动补齐自定义代码。

建议在启动后的健康检查或独立合约测试中验证目标实现，而不是等第一批生产数据写入时才发现不支持。不要用一条真实业务数据做破坏性“探测”。

## 九、多模态场景：可比性来自模型，不来自向量库

自带向量 API 也适合多模态数据，但要区分两件事：

- `VectorStore` 负责保存和检索浮点向量；
- 多模态 Embedding 模型负责把图片和文本映射到可比较的空间。

只有模型明确支持跨模态对齐时，才可以用文本查询图片向量。任意图像模型的输出与任意文本模型的输出，即便维度相同，也不能混用。

向量库通常不会替应用保存原始图片或音频。更稳妥的做法是：

1. 原始媒体存入对象存储；
2. `Document` 元数据保存受控的对象引用；
3. 向量库保存业务 ID、元数据和向量；
4. 检索命中后，由有权限的业务服务解析引用并访问媒体。

不要把长期有效的签名 URL、访问令牌或对象存储密钥写入元数据。

## 十、常见坑

### 1. 只比较维度，不比较模型版本

同维度向量也可能来自不同空间。至少记录供应商、模型名、模型版本、任务类型、归一化策略和流水线版本。

### 2. 文档用 document 模式，查询也误用 document 模式

部分模型区分 document 与 query 输入类型。必须遵循所用模型的官方说明，保证两类输入处于设计好的可比较空间。

### 3. 随机 ID 导致重试后重复数据

用业务主键、切片位置和流水线版本构造稳定 ID，让 `upsert` 真正实现替换。

### 4. 把一批 upsert 当成原子事务

接口不保证整批原子性。异常后按“结果未知”处理，依赖稳定 ID 重试和对账收敛。

### 5. 认为升级依赖后所有向量库都支持

新方法是可选能力。上线前核对目标实现和确切版本，并运行最小合约测试。

### 6. 把多模态能力归功于向量数据库

数据库只比较数字。图片与文本能否互相检索，取决于生成向量的模型是否提供跨模态对齐。

### 7. 用默认值修复维度不一致

截断、补零或静默换模型会制造难以发现的检索错误。维度或模型版本不一致时应立即失败，并进入重建流程。

## 十一、实践建议

上线前至少完成以下检查：

- 锁定 Spring AI 2.1.0 或后续经过验证的稳定版本；
- 确认目标 `VectorStore` 明确支持自带向量写入和查询；
- 用测试数据验证写入、替换、过滤和查询行为；
- 文档向量与查询向量绑定同一套模型契约；
- 在元数据或索引版本中记录模型与流水线信息；
- 配置并校验索引维度，拒绝非有限数；
- 使用稳定文档 ID，设计批次重试与对账；
- 模型升级时建立新索引或版本分区，完成评测后切流；
- 监控写入数量、失败批次、查询空结果率和检索质量；
- 不在日志中输出完整向量、敏感正文或租户数据。

## 十二、总结

Spring AI 2.1.0 的 `EmbeddedDocument`、`VectorStore.upsert(...)` 和带 `float[]` 的 `similaritySearch(...)`，让离线批量计算、旧系统迁移和多模态向量可以继续使用统一的 `VectorStore` 抽象，而不必再次调用内置 `EmbeddingModel`。

真正值得记住的不是方法名，而是四条边界：

1. 维度相同不代表语义空间相同；
2. 稳定 ID 是批量任务重试收敛的基础；
3. 一批 `upsert` 不等于事务原子提交；
4. 新 API 是可选能力，必须核对具体向量库实现。

当模型契约、索引版本和失败恢复都能被追踪时，“自带向量”才是节省重复计算的工程能力，而不是把不可解释的浮点数组搬进生产库。

## 参考资料

- [Spring AI 2.1.0 GA 发布公告](https://spring.io/blog/2026/11/20/spring-ai-2-1-0-GA-available-now/)
- [Using Your Own Embeddings in Spring AI 2.1](https://spring.io/blog/2026/10/28/spring-ai-upsert-own-embeddings/)
- [Spring AI Vector Databases 官方参考文档](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Spring AI `EmbeddedDocument` Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/vectorstore/EmbeddedDocument.html)
- [Spring AI `VectorStore` Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/vectorstore/VectorStore.html)
- [Spring AI `VectorStoreRetriever` Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/vectorstore/VectorStoreRetriever.html)
- [Spring AI v2.1.0 GitHub Release](https://github.com/spring-projects/spring-ai/releases/tag/v2.1.0)
