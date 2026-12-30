---
title: Spring AI RRF 检索融合入门：不用比较两路分数，也能合并关键词与向量排序
description: 面向 Java 与 Spring Boot 初学者，讲清 RRF 为什么能融合不可直接比较的关键词与向量检索结果，并给出基于 Spring AI 2.0.2 的应用层实现与评测方法。
date: 2026-11-05
tags:
  - Spring AI
  - RRF
  - 混合检索
  - RAG
  - Java
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI RRF 检索融合入门：不用比较两路分数，也能合并关键词与向量排序

企业知识库通常需要同时使用关键词检索和向量检索：前者擅长错误码、类名和产品编号，后者擅长同义表达和自然语言问题。真正麻烦的不是“怎样查两次”，而是：**两路结果回来以后，怎样排成一张可信的列表？**

BM25、PostgreSQL 全文检索相关度和向量相似度的含义、范围并不相同。直接把它们相加，往往只是把两个不可比的数字硬凑在一起。RRF（Reciprocal Rank Fusion，倒数排名融合）提供了一个简单方案：忽略原始分数，只看文档在每一路结果中的名次。

本文使用 Spring AI 2.0.2 的稳定 API 演示应用层融合。RRF 不是 Spring AI 提供的统一检索器；关键词召回仍由项目已有的搜索组件负责，Spring AI 负责向量召回，两路结果由 Java 服务合并。

## 背景与问题：两路分数为什么不能直接相加

假设用户问：

```text
ORDER_REFUND_409 出现后，系统怎样补偿？
```

关键词检索可能把精确包含 `ORDER_REFUND_409` 的排障手册排在第一；向量检索则可能把“退款通道失败后的重试流程”排在第一。两份文档都可能有用，但它们返回的分数并不是同一种东西。

| 检索通道 | 分数通常表达什么 | 能否直接与另一通道比较 |
| --- | --- | --- |
| BM25 / 全文检索 | 词频、逆文档频率、字段长度等因素计算出的相关度 | 不能默认比较 |
| 向量检索 | 查询向量与文档向量的距离或相似度 | 不能默认比较 |

即使两个分数都落在 `0~1`，也不代表 `0.8` 具有相同含义。不同向量库的距离函数、分数转换方式也可能不同。

常见错误是：

```text
finalScore = 0.5 × keywordScore + 0.5 × vectorScore
```

这个公式只有在两路分数经过可靠校准、权重经过真实评测后才有意义。RRF 绕开了这个前提：**只要每一路能排出先后顺序，就可以融合。**

## 核心概念：RRF 到底怎么算

RRF 由 Cormack、Clarke 和 Büttcher 在 2009 年提出。对文档 `d`，其融合分数是：

```text
RRF(d) = Σ 1 / (rankConstant + rank(d))
```

- `rank(d)` 从 1 开始，表示文档在某一路结果中的名次；
- 文档没有出现在某一路时，该路不加分；
- `rankConstant` 用来减弱低名次差异的影响；
- 原论文使用 `60`，但它只是经典起点，不是所有业务的最佳答案。

### 手算一个小例子

假设关键词和向量检索各返回三条结果，`rankConstant = 60`：

| 文档 | 关键词名次 | 向量名次 | RRF 分数 |
| --- | ---: | ---: | ---: |
| A | 1 | 3 | `1/61 + 1/63 = 0.03226` |
| B | 2 | 1 | `1/62 + 1/61 = 0.03252` |
| C | 3 | 未命中 | `1/63 = 0.01587` |
| D | 未命中 | 2 | `1/62 = 0.01613` |

B 在两路都靠前，因此融合后排第一。C 和 D 只被一路召回，仍可以进入最终候选，但得分较低。

RRF 的优势很直观：

- 不要求两路原始分数具有相同尺度；
- 不需要训练样本就能作为一个可解释的基线；
- 两路都靠前的结果会自然得到更多分数；
- 算法很短，适合在 Spring Boot 应用层先落地。

代价也很明确：它丢弃了原始分数的“断层”。如果某一路第一名远高于第二名，RRF 只知道它们分别是第一、第二，不知道差距有多大。

## 适用场景与不适用场景

### 适合使用 RRF

- 企业知识库同时包含自然语言说明和错误码、类名、配置项等精确术语；
- 已经有关键词与向量两路召回，但分数无法可靠校准；
- 缺少足够的标注数据训练 Learning to Rank 模型；
- 希望先建立一个实现简单、可解释、容易回归测试的融合基线；
- 未来可能替换检索引擎，希望应用层融合不依赖某一种分数格式。

### 不适合优先使用 RRF

- 只有一路检索，根本没有需要融合的排序列表；
- 原始分数已经过业务校准，且分数差距本身非常重要；
- 团队已有成熟的学习排序或重排模型，并有持续维护的标注集；
- 两路结果没有稳定的业务文档 ID，无法可靠去重；
- 问题依赖实时业务状态，应调用业务工具而不是检索知识库。

RRF 也不是重排模型的替代品。常见组合是先用 RRF 把两路候选缩小，再对少量 Top-N 结果执行更昂贵的交叉编码器或大模型重排。

## 工程落地链路

一个清晰的落地流程如下：

```text
用户问题
  ├─ 关键词检索：带租户、权限、知识库版本过滤
  └─ 向量检索：带完全相同的业务过滤
          ↓
      各路按稳定文档 ID 去重
          ↓
      按名次计算并累加 RRF 分数
          ↓
      稳定排序并截取最终 Top-K
          ↓
      可选重排 → 交给 ChatClient 生成答案
```

这里最重要的不是公式，而是两条业务约束：

1. 两路必须使用同一套租户、权限、发布版本和有效状态过滤；
2. 两路必须共享稳定文档 ID，不能使用易变化的切片文本作为合并键。

先召回越权文档、融合完成后再过滤，会污染候选排名，还可能通过结果数量或时延形成侧信道。

## Java 与 Spring AI 代码示例

下面使用两个小型结果类型。`documentId` 是关键词索引与向量索引共同保存的业务标识。

```java
package com.llcoding.blog.ai.rrf;

import org.springframework.ai.document.Document;

/**
 * 单路检索返回的候选文档。
 *
 * @param documentId 稳定的业务文档标识
 * @param document Spring AI 文档对象
 */
public record RetrievalCandidate(String documentId, Document document) {
}
```

```java
package com.llcoding.blog.ai.rrf;

import org.springframework.ai.document.Document;

/**
 * RRF 融合后的文档结果。
 *
 * @param documentId 稳定的业务文档标识
 * @param document 最终使用的文档对象
 * @param rrfScore 本次查询内的 RRF 排序分数
 * @param bestRank 文档在所有单路结果中的最佳名次
 */
public record FusedDocument(
    String documentId,
    Document document,
    double rrfScore,
    int bestRank
) {
}
```

关键词侧可以是 Elasticsearch、OpenSearch 或项目已有的 Repository。接口只表达本文真正需要的业务能力：

```java
package com.llcoding.blog.ai.rrf;

import java.util.List;

/**
 * 知识库关键词检索仓库。
 *
 * <p>实现类必须在召回阶段应用租户、知识库和发布版本过滤。</p>
 */
public interface KeywordSearchRepository {

    /**
     * 执行关键词检索。
     *
     * @param query 用户查询
     * @param tenantId 租户标识
     * @param knowledgeBaseId 知识库标识
     * @param publishedVersion 当前发布版本
     * @param candidateLimit 单路候选数量
     * @return 已按关键词相关度降序排列的候选文档
     */
    List<RetrievalCandidate> search(
        String query,
        String tenantId,
        String knowledgeBaseId,
        long publishedVersion,
        int candidateLimit
    );
}
```

融合服务使用 Spring AI 2.0.2 的 `VectorStoreRetriever` 做向量召回。示例把融合主线直接写在一个方法里，避免为简单循环创建大量一次性辅助函数。

```java
package com.llcoding.blog.ai.rrf;

import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.springframework.ai.document.Document;
import org.springframework.ai.rag.retrieval.search.VectorStoreRetriever;
import org.springframework.ai.vectorstore.SearchRequest;
import org.springframework.stereotype.Service;

/**
 * 关键词与向量检索的 RRF 融合服务。
 *
 * <p>适用于两路分数不可直接比较、但共享稳定文档标识的知识库检索场景。</p>
 */
@Service
public class RrfRetrievalService {

    private static final int RANK_CONSTANT = 60;

    private final KeywordSearchRepository keywordSearchRepository;
    private final VectorStoreRetriever vectorStoreRetriever;

    /**
     * 构造 RRF 融合服务。
     *
     * @param keywordSearchRepository 关键词检索仓库
     * @param vectorStoreRetriever Spring AI 向量检索器
     */
    public RrfRetrievalService(
        KeywordSearchRepository keywordSearchRepository,
        VectorStoreRetriever vectorStoreRetriever
    ) {
        this.keywordSearchRepository = keywordSearchRepository;
        this.vectorStoreRetriever = vectorStoreRetriever;
    }

    /**
     * 执行两路召回并按 RRF 融合。
     *
     * @param query 用户查询
     * @param tenantId 租户标识
     * @param knowledgeBaseId 知识库标识
     * @param publishedVersion 当前发布版本
     * @param candidateLimit 每一路参与融合的候选数量
     * @param finalTopK 最终返回数量
     * @return 按 RRF 分数稳定排序后的文档
     */
    public List<FusedDocument> search(
        String query,
        String tenantId,
        String knowledgeBaseId,
        long publishedVersion,
        int candidateLimit,
        int finalTopK
    ) {
        List<RetrievalCandidate> keywordCandidates = keywordSearchRepository.search(
            query, tenantId, knowledgeBaseId, publishedVersion, candidateLimit
        );

        String filterExpression = "tenantId == '" + tenantId
            + "' && knowledgeBaseId == '" + knowledgeBaseId
            + "' && publishedVersion == " + publishedVersion;
        List<Document> vectorDocuments = vectorStoreRetriever.similaritySearch(
            SearchRequest.builder()
                .query(query)
                .topK(candidateLimit)
                .filterExpression(filterExpression)
                .build()
        );

        // MAIN：同一文档每一路只贡献一次名次，避免重复切片放大某一路权重。
        Map<String, MutableFusedDocument> fused = new LinkedHashMap<>();
        Set<String> keywordIds = new HashSet<>();
        for (int index = 0; index < keywordCandidates.size(); index++) {
            RetrievalCandidate candidate = keywordCandidates.get(index);
            if (!keywordIds.add(candidate.documentId())) {
                continue;
            }
            int rank = index + 1;
            MutableFusedDocument current = fused.computeIfAbsent(
                candidate.documentId(),
                id -> new MutableFusedDocument(id, candidate.document(), 0.0d, rank)
            );
            current.rrfScore += 1.0d / (RANK_CONSTANT + rank);
            current.bestRank = Math.min(current.bestRank, rank);
        }

        Set<String> vectorIds = new HashSet<>();
        for (int index = 0; index < vectorDocuments.size(); index++) {
            Document document = vectorDocuments.get(index);
            String documentId = document.getMetadata().get("documentId").toString();
            if (!vectorIds.add(documentId)) {
                continue;
            }
            int rank = index + 1;
            MutableFusedDocument current = fused.computeIfAbsent(
                documentId,
                id -> new MutableFusedDocument(id, document, 0.0d, rank)
            );
            current.rrfScore += 1.0d / (RANK_CONSTANT + rank);
            current.bestRank = Math.min(current.bestRank, rank);
        }

        // MAIN：同分时使用最佳单路名次和文档标识，保证重复查询的结果顺序稳定。
        return fused.values().stream()
            .sorted(Comparator
                .comparingDouble(MutableFusedDocument::rrfScore).reversed()
                .thenComparingInt(MutableFusedDocument::bestRank)
                .thenComparing(MutableFusedDocument::documentId))
            .limit(finalTopK)
            .map(item -> new FusedDocument(
                item.documentId,
                item.document,
                item.rrfScore,
                item.bestRank
            ))
            .toList();
    }

    /**
     * 融合过程中的可变累加对象。
     *
     * <p>仅在单次方法调用内使用，不跨请求共享。</p>
     */
    private static final class MutableFusedDocument {

        private final String documentId;
        private final Document document;
        private double rrfScore;
        private int bestRank;

        private MutableFusedDocument(
            String documentId,
            Document document,
            double rrfScore,
            int bestRank
        ) {
            this.documentId = documentId;
            this.document = document;
            this.rrfScore = rrfScore;
            this.bestRank = bestRank;
        }

        private String documentId() {
            return documentId;
        }

        private double rrfScore() {
            return rrfScore;
        }

        private int bestRank() {
            return bestRank;
        }
    }
}
```

示例中的过滤表达式是为了突出“两路过滤一致”的原则。真实项目不要直接拼接用户可控内容，应使用 Spring AI 的 `FilterExpressionBuilder` 或项目已有的安全查询构造方式。

另外，`candidateLimit`、`finalTopK` 和 `RANK_CONSTANT` 是三个不同参数：

- `candidateLimit`：每一路先取多少候选；
- `finalTopK`：融合后最终返回多少条；
- `RANK_CONSTANT`：公式中平滑名次影响的常量。

如果最终需要 5 条，不代表每一路也只取 5 条。候选窗口太小会让本可在融合后上升的文档根本没有参赛机会。

## 怎样把结果交给生成模型

融合结果可以拼接为带来源的上下文，再交给 `ChatClient`：

```java
List<FusedDocument> documents = rrfRetrievalService.search(
    question, tenantId, knowledgeBaseId, publishedVersion, 20, 5
);

String context = documents.stream()
    .map(item -> "来源：" + item.document().getMetadata().get("source")
        + "\n内容：" + item.document().getText())
    .collect(Collectors.joining("\n\n"));

String answer = chatClient.prompt()
    .system("必须依据检索资料回答；资料不足时明确说明无法确认。")
    .user("问题：%s\n\n检索资料：\n%s".formatted(question, context))
    .call()
    .content();
```

RRF 只负责候选排序，不负责判断答案是否忠于证据。生产系统仍应保留来源、建立拒答规则，并通过评测验证生成质量。

## 常见坑

### 1. 把名次从 0 开始

Java 列表下标从 0 开始，但 RRF 的名次从 1 开始。正确写法是 `rank = index + 1`。

### 2. 把 `60` 当成行业标准答案

原论文使用 60，Elastic 的默认 `rank_constant` 也为 60，但这不证明它适合你的语料。候选数量、检索通道数量和业务分布都会影响结果。

### 3. 混淆三个 K

RRF 常量、向量 KNN 的邻居数量、最终 Top-K 不是同一个参数。代码中应使用 `rankConstant`、`candidateLimit`、`finalTopK` 等明确名称。

### 4. 单路重复文档反复加分

如果同一业务文档因为多个重复切片在某一路出现多次，直接累计会人为放大该路权重。每一路应先按业务规则去重，再贡献一次名次。

### 5. 融合后才做权限过滤

权限、租户、索引版本过滤必须发生在每一路召回阶段。事后过滤不但可能泄露信息，也会让无权文档挤占候选窗口。

### 6. 把 RRF 分数当成相关性概率

RRF 分数受检索通道数量、候选窗口和 `rankConstant` 影响，只适合在同一次融合查询中排序。不要跨查询比较，也不要把固定阈值解释成“相关概率”。

### 7. 认为用了 RRF 就不需要评测

RRF 是无监督基线，不是免评测方案。原论文的历史实验结果不能直接保证它在你的企业语料上一定优于其他方法。

## 实践建议：用评测决定参数

至少准备一组带相关文档标注的真实问题，并对比四个方案：

1. 仅关键词检索；
2. 仅向量检索；
3. RRF 融合；
4. RRF 后再重排。

建议同时记录：

| 指标 | 观察目标 |
| --- | --- |
| Recall@K | 应该召回的文档有没有进入候选集 |
| MRR | 第一个正确结果出现得是否足够靠前 |
| nDCG@K | 多个相关结果的排序质量是否合理 |
| P95 延迟 | 两路并行召回与融合是否满足时延目标 |
| 空结果率 | 过滤条件或索引异常是否导致无候选 |
| 生成忠实度 | 最终回答是否真正依据召回证据 |

调参时一次只改变一个因素，例如候选窗口从 10 调到 20，或 `rankConstant` 从 60 调到 30。把参数、索引版本和评测集版本一起保存，否则很难复现“为什么线上变好了或变差了”。

如果使用 OpenSearch、Elasticsearch 或 Azure AI Search，也可以评估其原生 RRF。OpenSearch 文档标明 RRF 在 2.19 引入；其他产品的能力、配置和许可可能随版本变化，应以部署版本的官方文档为准。不要把供应商原生能力描述成 Spring AI 的统一 API。

## 总结

RRF 解决的是混合检索中一个很具体的问题：关键词分数和向量分数不可直接比较时，怎样把两张排序表合成一张。

需要记住的结论是：

- RRF 只依赖名次，不要求原始分数同尺度；
- 排名从 1 开始，经典常量 60 只是评测起点；
- 候选窗口、最终 Top-K 和 RRF 常量必须分开理解；
- 两路召回必须使用一致的权限、租户和版本过滤；
- 稳定文档 ID、单路去重和同分次级排序决定了工程结果是否可靠；
- RRF 是易落地的无监督基线，不是任何数据集上的万能最优算法。

对于已经跑通单路 RAG 的 Java 团队，RRF 是一个很合适的下一步：先用简单、可解释的融合建立可靠基线，再由真实评测决定是否引入分数校准、学习排序或模型重排。

## 参考资料

- [SIGIR 2009 原始论文：Reciprocal Rank Fusion outperforms Condorcet and Individual Rank Learning Methods](https://doi.org/10.1145/1571941.1572114)
- [University of Waterloo 作者版本 PDF：Reciprocal Rank Fusion](https://cormack.uwaterloo.ca/cormack/cormacksigir09-rrf.pdf)
- [Spring AI 官方文档：Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Spring AI 官方版本索引](https://docs.spring.io/spring-ai/reference/spring-projects.html)
- [Spring AI 官方 Releases](https://github.com/spring-projects/spring-ai/releases)
- [OpenSearch 官方文档：Reciprocal rank fusion](https://docs.opensearch.org/latest/vector-search/ai-search/hybrid-search/rrf/)
- [Elasticsearch 官方文档：Reciprocal rank fusion](https://www.elastic.co/docs/reference/elasticsearch/rest-apis/reciprocal-rank-fusion)
- [Azure AI Search 官方文档：Hybrid Search Scoring](https://learn.microsoft.com/en-us/azure/search/hybrid-search-ranking)
- [PostgreSQL 官方文档：Ranking Search Results](https://www.postgresql.org/docs/current/textsearch-controls.html#TEXTSEARCH-RANKING)
