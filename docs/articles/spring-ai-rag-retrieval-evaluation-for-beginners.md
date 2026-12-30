---
title: Spring AI RAG 检索评测入门：用 Recall@K、MRR 和 nDCG 告别“感觉搜得还行”
description: 面向 Java / Spring Boot 初学者，讲清如何用黄金问题集和排序指标离线评测 RAG 检索质量，并建立可重复的回归门禁。
date: 2026-08-27
tags:
  - Spring AI
  - RAG
  - AI 评测
  - Spring Boot
  - Java
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI RAG 检索评测入门：用 Recall@K、MRR 和 nDCG 告别“感觉搜得还行”

一个 RAG 问答接口答错时，团队常把模型、Prompt、切片和向量库一起调整。改完随机问几道题，回答似乎顺了，就宣布优化有效。

问题是：最终答案同时受到检索和生成影响。模型可能凭自身知识答对，也可能在正确资料已经召回时仍然答偏。只看答案，无法判断检索器究竟有没有把正确资料放进前几名。

本文把生成阶段暂时拿开，专门回答一个更基础的问题：

> 给定一批有标准相关文档的问题，当前检索方案能否稳定找到它们，并把更有用的资料排在前面？

我们会用黄金数据集、`Recall@K`、`MRR` 和 `nDCG@K` 建立一套适合 Java / Spring Boot 团队的离线检索评测骨架。

## 背景与问题

一次典型 RAG 请求可以拆成两段：

1. **检索**：根据问题召回候选片段；
2. **生成**：把候选片段放进上下文，由模型组织答案。

如果只对最终答案做 LLM-as-a-Judge，下面两种情况可能被混在一起：

| 现象 | 真正可能出错的位置 |
| --- | --- |
| 正确资料没有进入前 K 条 | 切片、Embedding、过滤或召回策略 |
| 正确资料已在前 K 条，答案仍错误 | 上下文组织、Prompt 或生成模型 |

因此，检索评测应直接检查 `VectorStore` 或检索器返回的文档标识和顺序，不调用生成模型。这样定位更清楚，测试也更快、更便宜、更稳定。

## 核心概念

### 黄金数据集

检索评测样本至少包含一个真实问题和一个或多个相关文档的稳定业务标识，还可以记录相关性等级、样本来源与审核信息。

例如，问题“退款补偿任务多久重试一次”对应 `refund-policy-v3#retry`。这里存的是稳定的 `sourceId` 或业务段落 ID，不是向量库临时生成的记录 ID。

### `K` 表示只看前几条

生成阶段只能接收有限数量的片段，所以评测不会问“翻遍整个库最终能不能找到”，而会问“前 3 条或前 5 条能不能找到”。这就是指标名称里 `@K` 的含义。

### Recall@K：正确资料有没有被召回

```text
Recall@K = 前 K 条中命中的相关文档数 / 该问题全部相关文档数
```

某问题有 2 份相关资料，前 5 条命中 1 份，则 `Recall@5 = 0.5`。它适合判断候选池是否漏掉必要证据，但不关心正确资料排在第一还是第五。

### MRR：第一条正确资料出现得多靠前

MRR 是 Mean Reciprocal Rank，即所有问题“第一条相关结果排名倒数”的平均值：

- 第一名命中，得分 `1`；
- 第二名命中，得分 `1/2`；
- 第五名命中，得分 `1/5`；
- 前 K 条没有命中，得分 `0`。

MRR 适合“找到一份正确资料通常就够”的 FAQ 或定位型问答。它只看第一条相关结果，不评价后续相关结果的排序。

### nDCG@K：多份资料有等级时，排序是否合理

有些问题需要多份证据，而且相关程度不同。nDCG 会奖励“高相关资料排在前面”，并对靠后位置做折损，再除以理想排序的 DCG，将结果归一化到 `0` 到 `1`。

若标注只有“相关/不相关”，先用 Recall 和 MRR 通常足够。只有业务确实能稳定区分相关性等级时，再增加 nDCG；不要为了指标完整而伪造精细标签。

## 适用场景与不适用场景

### 适合使用

- 比较不同 Embedding 模型、切片大小或检索策略；
- 调整 `topK`、相似度阈值、Metadata Filter 或混合检索权重；
- 升级向量索引或迁移 Embedding 模型前做回归；
- 为 RAG 发布建立可量化门禁；
- 区分“没检索到”和“检索到了但没答好”。

### 不适合单独使用

- 评估最终回答是否忠于上下文；
- 判断答案语言是否清晰、完整；
- 验证工具调用或 Agent 流程是否正确；
- 在没有人工相关性标注时直接证明质量。

检索指标只评价候选资料，不评价模型最后写出的答案。生产质量仍需结合答案事实性评估、业务断言和人工抽检。

## 工程落地思路

建议按下面顺序建立第一版：

1. 从真实搜索日志和客服问题中抽取 30 到 100 个代表性问题；
2. 由懂业务的人标注相关 `sourceId`，争议样本先剔除或复核；
3. 固定知识库快照、Embedding 模型、切片规则和检索参数；
4. 直接调用检索器，保存前 K 条的 ID、分数和顺序；
5. 计算总体指标，并按问题类型、租户或文档类型分组；
6. 保存失败样本，修正后重新跑同一数据集；
7. 指标稳定后再设发布门槛，不要第一天凭经验拍一个阈值。

Spring AI 的 `VectorStore.similaritySearch(SearchRequest)` 可以作为最小评测入口。若生产链路使用 `DocumentRetriever`、混合检索或检索后处理器，评测必须调用同一条生产检索链路，否则测到的不是实际上线行为。

## Java 代码示例

下面用二元相关性演示 Recall@K 和 MRR。代码刻意保持线性，便于先看清评测主流程。

### 定义评测样本

```java
package com.llcoding.blog.ai.rag.evaluation;

import java.util.Set;

/**
 * RAG 检索评测样本。
 *
 * @param question 用户问题
 * @param relevantSourceIds 经业务审核确认的相关资料标识
 */
public record RetrievalEvaluationCase(
        String question,
        Set<String> relevantSourceIds) {
}
```

向量入库时，需要把稳定标识放进元数据：

```java
Document document = new Document(
        content,
        Map.of(
                "sourceId", "refund-policy-v3#retry",
                "documentType", "POLICY",
                "version", "3"
        )
);
```

### 计算单条样本指标

```java
package com.llcoding.blog.ai.rag.evaluation;

import java.util.HashSet;
import java.util.List;
import java.util.Set;

import org.springframework.ai.document.Document;

/**
 * 二元相关性的检索指标计算器。
 * <p>
 * 根据人工标注的相关资料集合，计算单个问题的 Recall@K 和倒数排名。
 * </p>
 */
public class RetrievalMetricCalculator {

    /**
     * 计算前 K 条结果的召回率。
     *
     * @param documents 检索结果，顺序即实际排名
     * @param relevantSourceIds 相关资料标识集合
     * @param topK 参与评测的结果数量
     * @return 当前问题的 Recall@K
     */
    public double recallAtK(List<Document> documents,
                            Set<String> relevantSourceIds,
                            int topK) {
        Set<String> hitSourceIds = new HashSet<>();
        for (Document document : documents.stream().limit(topK).toList()) {
            String sourceId = String.valueOf(document.getMetadata().get("sourceId"));
            if (relevantSourceIds.contains(sourceId)) {
                // MAIN: 同一来源的相邻切片只计一次，避免重复切片虚增召回结果。
                hitSourceIds.add(sourceId);
            }
        }
        return (double) hitSourceIds.size() / relevantSourceIds.size();
    }

    /**
     * 计算第一条相关资料的倒数排名。
     *
     * @param documents 检索结果，顺序即实际排名
     * @param relevantSourceIds 相关资料标识集合
     * @param topK 参与评测的结果数量
     * @return 第一条相关结果的倒数排名，未命中时返回 0
     */
    public double reciprocalRank(List<Document> documents,
                                 Set<String> relevantSourceIds,
                                 int topK) {
        List<Document> topDocuments = documents.stream().limit(topK).toList();
        for (int index = 0; index < topDocuments.size(); index++) {
            String sourceId = String.valueOf(
                    topDocuments.get(index).getMetadata().get("sourceId"));
            if (relevantSourceIds.contains(sourceId)) {
                return 1D / (index + 1);
            }
        }
        return 0D;
    }
}
```

这里没有对缺失 `sourceId` 做默认回填。评测数据和入库元数据属于明确契约，缺失时应让问题尽早暴露，而不是静默生成替代值。

### 运行 Spring AI 检索回归测试

```java
package com.llcoding.blog.ai.rag.evaluation;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;

import org.junit.jupiter.api.Test;
import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.SearchRequest;
import org.springframework.ai.vectorstore.VectorStore;

/**
 * RAG 检索质量回归测试。
 * <p>
 * 使用固定黄金数据集验证当前向量检索配置，防止切片、模型或参数变更造成静默退化。
 * </p>
 */
public class RagRetrievalRegressionTest {

    private static final int TOP_K = 5;

    private final VectorStore vectorStore;
    private final RetrievalMetricCalculator metricCalculator;
    private final List<RetrievalEvaluationCase> evaluationCases;

    /**
     * 创建检索质量回归测试。
     *
     * @param vectorStore 生产链路使用的向量存储
     * @param metricCalculator 检索指标计算器
     * @param evaluationCases 经业务审核的黄金评测样本
     */
    public RagRetrievalRegressionTest(VectorStore vectorStore,
                                      RetrievalMetricCalculator metricCalculator,
                                      List<RetrievalEvaluationCase> evaluationCases) {
        this.vectorStore = vectorStore;
        this.metricCalculator = metricCalculator;
        this.evaluationCases = evaluationCases;
    }

    /**
     * 验证检索方案没有低于已经建立的质量基线。
     */
    @Test
    void shouldMeetRetrievalQualityBaseline() {
        double recallTotal = 0D;
        double reciprocalRankTotal = 0D;

        for (RetrievalEvaluationCase evaluationCase : evaluationCases) {
            List<Document> documents = vectorStore.similaritySearch(
                    SearchRequest.builder()
                            .query(evaluationCase.question())
                            .topK(TOP_K)
                            .build()
            );

            // MAIN: 直接读取检索结果，不调用聊天模型，确保指标只反映检索阶段。
            recallTotal += metricCalculator.recallAtK(
                    documents, evaluationCase.relevantSourceIds(), TOP_K);
            reciprocalRankTotal += metricCalculator.reciprocalRank(
                    documents, evaluationCase.relevantSourceIds(), TOP_K);
        }

        double recallAtFive = recallTotal / evaluationCases.size();
        double meanReciprocalRank = reciprocalRankTotal / evaluationCases.size();

        assertThat(recallAtFive).isGreaterThanOrEqualTo(0.85D);
        assertThat(meanReciprocalRank).isGreaterThanOrEqualTo(0.75D);
    }
}
```

示例里的 `0.85` 和 `0.75` 只是演示断言形式，不是行业通用标准。真实门槛应来自当前生产基线、业务风险和可接受退化幅度，并对失败样本输出问题、期望资料和实际排名。

## 如何比较两套检索方案

不要只比较两个总体平均数。建议同时输出：

| 维度 | 要回答的问题 |
| --- | --- |
| 总体 Recall@K | 是否更少漏掉相关资料 |
| 总体 MRR | 第一条正确资料是否更靠前 |
| 分组指标 | 某类问题是否被总体平均值掩盖 |
| 单样本变化 | 哪些问题变好，哪些问题退化 |
| P95 检索耗时 | 质量提升是否带来不可接受延迟 |
| 返回片段数与字符数 | 是否把上下文成本一起推高 |

例如混合检索可能提升产品编号类问题，却让自然语言问题的排序退化。只有逐样本差异才能看出这种交换。

## 常见坑

### 用最终答案反推检索正确

模型可能依赖预训练知识答对，导致错误检索被掩盖。检索评测必须直接检查返回文档。

### 把切片 ID 当成相关性标识

重新切片后 ID 会变化，黄金数据集随即失效。应使用稳定的来源或业务段落标识，并明确是按来源级还是切片级评测。

### 黄金数据集和知识库一起静默变化

文档版本、索引快照和评测集必须可追溯。否则指标变化时无法判断是算法变了，还是数据变了。

### 只保留容易命中的问题

评测集应覆盖短问法、口语问法、编号查询、多条件问题、无答案问题和容易混淆的旧版本问题。只测标准标题会得到虚高结果。

### 把相似度分数跨实现直接比较

Spring AI 官方 VectorStore 文档提醒，不同向量库和相似度算法的分数范围并不统一。跨实现迁移时，应重点比较相同黄金集上的排序指标，而不是假设 `0.8` 在所有数据库中含义相同。

### 只看平均值

平均 Recall 上升，关键制度类问题仍可能全部退化。至少按业务域和风险等级分组，并为高风险样本设置单独的“必须命中”断言。

## 实践建议

1. 第一版先做二元相关性和 `Recall@K + MRR`，不要过早设计复杂评分体系。
2. 每个样本记录标注人、标注时间、知识库版本和争议说明。
3. 对无答案问题单独统计误召回，不要把“随便返回一段”当成功。
4. 将检索参数、Embedding 模型标识和索引版本写入评测报告。
5. 先建立基线并观察波动，再把阈值接入 CI 发布门禁。
6. 指标退化时先查看具体失败样本，不要只围绕总体数字调参。
7. 检索评测通过后，再运行答案相关性、事实性和业务规则评测。

## 总结

RAG 的质量不能只靠聊天窗口里的几次试问来判断。检索阶段需要一套独立、可重复的证据：黄金问题集定义什么叫相关，`Recall@K` 判断有没有找到，MRR 判断第一条正确资料是否足够靠前，nDCG 则用于评价带等级的多结果排序。

对 Spring Boot 团队，最务实的起点是固定一小批真实问题，给文档建立稳定 `sourceId`，直接调用生产检索链路计算指标。这样每次调整切片、Embedding、过滤和排序时，团队都能回答“哪些问题真的变好了”，而不再停留在“感觉搜得还行”。

## 参考资料

- [Spring AI 官方文档：Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [Spring AI 官方文档：Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Stanford《Introduction to Information Retrieval》：Evaluation of ranked retrieval results](https://nlp.stanford.edu/IR-book/html/htmledition/evaluation-of-ranked-retrieval-results-1.html)
- [Stanford《Introduction to Information Retrieval》：Evaluation in information retrieval](https://nlp.stanford.edu/IR-book/html/htmledition/evaluation-in-information-retrieval-1.html)
