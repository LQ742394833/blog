---
title: Spring AI RAG 检索结果去重入门：别让同一份文档的相邻切片挤满 Top-K
description: 面向 Java 开发者讲清如何使用 Spring AI DocumentPostProcessor 对 RAG 检索结果做业务去重、来源配额与证据多样性治理。
date: 2026-09-10
tags:
  - Spring AI
  - RAG
  - 检索去重
  - DocumentPostProcessor
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI RAG 检索结果去重入门：别让同一份文档的相邻切片挤满 Top-K

向量检索返回了 10 个结果，却有 8 个来自同一份 PDF 的相邻段落。模型看似拿到了很多上下文，实际上只看到了一个来源的重复表述：其他可能提供限制条件、例外规则或更新版本的证据被挤出了窗口。

解决这个问题不能只把 `topK` 调大。更稳妥的做法是：**先召回足够多的候选结果，再按稳定业务身份去重和限制单一来源占比，最后把经过治理的证据交给模型。** Spring AI 的模块化 RAG 提供了 `DocumentPostProcessor` 扩展点，适合承载这类检索后处理逻辑。

## 背景：相似度高不等于信息增量高

RAG 通常会先把长文档切成多个片段，再分别生成向量。相邻片段往往共享标题、上下文重叠区和关键词，因此它们与同一个问题的相似度都可能很高。

假设用户询问“退款后优惠券是否返还”，检索结果可能是：

| 排名 | 来源 | 内容重点 |
| --- | --- | --- |
| 1 | 退款规则第 3 页 | 退款到账时间 |
| 2 | 退款规则第 3 页 | 退款到账时间的重叠文本 |
| 3 | 退款规则第 4 页 | 退款到账时间的延续说明 |
| 4 | 退款规则第 4 页 | 同一段的另一个切片 |
| 5 | 优惠券规则第 2 页 | 优惠券返还条件 |

如果只把前 4 条交给模型，真正回答问题的第 5 条反而进不了上下文。这不是“向量库没搜到”，而是**候选集缺少证据多样性**。

## 核心概念：区分三种“重复”

### 1. 文档身份重复

同一个向量记录被多查询扩展、混合检索或多个数据源重复返回。它们通常拥有相同的文档 ID，可以直接按 ID 保留排名最靠前的一条。

Spring AI 的 `ConcatenationDocumentJoiner` 用于合并多查询或多数据源结果，官方文档说明它遇到重复文档时保留首次出现项。不过，这里的“重复文档”不等于“来自同一业务文件的不同切片”。

### 2. 业务来源重复

多个切片的向量记录 ID 不同，但都属于同一份制度、工单或产品说明。应在摄入阶段写入稳定的 `sourceId`，检索后按来源设置配额，而不是依赖文件名或正文哈希临时猜测。

### 3. 语义近似重复

不同来源可能表达相同内容。它需要文本相似度、重排模型或最大边际相关性等更复杂策略。若没有评测数据，不要一上来就做模糊去重，否则可能误删措辞相近但约束不同的条款。

本文优先解决前两类确定性问题。

## 适用场景与不适用场景

适合增加去重与来源配额的场景包括：

- 文档切分配置了较大的重叠区；
- 使用 Multi-Query、混合检索或多个知识源合并候选集；
- 单份长文档经常占据绝大多数 Top-K；
- 模型上下文有限，希望每个片段都提供新的信息；
- 答案需要同时参考制度正文、FAQ 和业务公告。

不适合强制多样化的场景包括：

- 问题明确要求总结某一份指定文档；
- 完整答案必须依赖同一章节的多个连续片段；
- 法律、审计等场景要求保留条款上下文，不能只留一个切片；
- 候选集本来就很少，去重后可能没有足够证据。

因此，来源配额应由业务场景决定，不应写成所有查询共用的“万能值”。

## 工程落地思路：召回、治理、生成分三段

推荐的数据流如下：

1. `VectorStoreDocumentRetriever` 先召回比最终上下文更多的候选项；
2. 如有重排模型，先按问题相关性重新排序；
3. `DocumentPostProcessor` 按稳定文档 ID 去重，再限制每个 `sourceId` 的数量；
4. 截取最终上下文数量，交给 `ContextualQueryAugmenter`；
5. 记录候选数、去重后数量和来源覆盖数，用评测验证策略。

“先重排还是先去重”没有脱离成本的固定答案。确定性的同 ID 去重可以尽早执行；业务来源配额通常放在重排之后，避免先保留了相关性较低的片段。若重排服务按条计费，可先做同 ID 去重以减少调用量，再重排，最后做来源配额。

## 摄入阶段：先写入稳定元数据

检索后处理依赖摄入阶段建立的身份。建议至少保留：

| 元数据 | 含义 | 示例 |
| --- | --- | --- |
| `sourceId` | 业务来源的稳定主键 | `refund-policy-v7` |
| `chunkIndex` | 切片在来源中的顺序 | `12` |
| `version` | 来源版本 | `7` |
| `tenantId` | 数据隔离边界 | `tenant-a` |

`sourceId` 不应直接使用会变化的上传文件名。文档改名、重新上传或路径迁移后，文件名会让同一业务来源产生多个身份。更稳妥的是使用数据库主键或内容发布记录 ID。

## 代码示例：实现确定性的来源配额

下面的实现保留现有排序，并限制每个来源最多进入两个切片。它没有做模糊文本比较，也没有吞掉缺失元数据的问题：既然生产检索流程要求 `sourceId`，缺失就应尽早暴露摄入质量缺陷。

```java
package com.example.ai.rag;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.springframework.ai.document.Document;
import org.springframework.ai.rag.Query;
import org.springframework.ai.rag.postretrieval.document.DocumentPostProcessor;

/**
 * RAG 检索结果多样性处理器，按业务来源限制进入模型上下文的切片数量。
 *
 * <p>适用于文档摄入阶段已经写入稳定 sourceId 的知识库，通常在相关性重排之后执行。</p>
 */
public class SourceDiversityDocumentPostProcessor implements DocumentPostProcessor {

    private final int maxChunksPerSource;
    private final int maxDocuments;

    /**
     * 创建检索结果多样性处理器。
     *
     * @param maxChunksPerSource 单个业务来源最多保留的切片数
     * @param maxDocuments 最终交给模型的文档总数
     */
    public SourceDiversityDocumentPostProcessor(int maxChunksPerSource, int maxDocuments) {
        this.maxChunksPerSource = maxChunksPerSource;
        this.maxDocuments = maxDocuments;
    }

    /**
     * 按当前排序依次选择文档，并控制每个来源的切片配额。
     *
     * @param query 当前检索问题
     * @param documents 已按相关性排序的候选文档
     * @return 保持原有相对顺序且满足来源配额的文档列表
     */
    @Override
    public List<Document> process(Query query, List<Document> documents) {
        Map<String, Integer> sourceCounts = new HashMap<>();
        List<Document> selectedDocuments = new ArrayList<>();

        // MAIN：保留检索或重排后的顺序，只控制重复来源的占比。
        for (Document document : documents) {
            Object sourceIdValue = document.getMetadata().get("sourceId");
            if (!(sourceIdValue instanceof String sourceId) || sourceId.isBlank()) {
                throw new IllegalStateException("检索文档缺少有效的 sourceId：" + document.getId());
            }

            int sourceCount = sourceCounts.getOrDefault(sourceId, 0);
            if (sourceCount >= maxChunksPerSource) {
                continue;
            }

            selectedDocuments.add(document);
            sourceCounts.put(sourceId, sourceCount + 1);
            if (selectedDocuments.size() == maxDocuments) {
                break;
            }
        }

        return List.copyOf(selectedDocuments);
    }
}
```

这里没有为构造参数增加无业务依据的默认值。配置错误应在 Spring Bean 创建阶段被发现，而不是在检索时静默改成另一个策略。

## 接入 Spring AI 模块化 RAG

Spring AI 2.0.1 的 `RetrievalAugmentationAdvisor.Builder` 支持通过 `documentPostProcessors(...)` 注册后处理器。示例先召回 20 条，再把最多 8 条多样化结果交给生成阶段。

```java
package com.example.ai.rag;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.rag.advisor.RetrievalAugmentationAdvisor;
import org.springframework.ai.rag.retrieval.search.VectorStoreDocumentRetriever;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * 企业知识库 RAG 配置，组装向量召回与来源多样性处理器。
 */
@Configuration
public class KnowledgeRagConfiguration {

    /**
     * 创建知识库问答使用的模块化 RAG Advisor。
     *
     * @param vectorStore 向量存储
     * @return 包含召回与检索后处理规则的 Advisor
     */
    @Bean
    RetrievalAugmentationAdvisor knowledgeRetrievalAdvisor(VectorStore vectorStore) {
        SourceDiversityDocumentPostProcessor diversityProcessor =
                new SourceDiversityDocumentPostProcessor(2, 8);

        return RetrievalAugmentationAdvisor.builder()
                .documentRetriever(VectorStoreDocumentRetriever.builder()
                        .vectorStore(vectorStore)
                        .similarityThreshold(0.72D)
                        .topK(20)
                        .build())
                .documentPostProcessors(diversityProcessor)
                .build();
    }

    /**
     * 创建统一使用检索增强能力的聊天客户端。
     *
     * @param chatClientBuilder 聊天客户端构建器
     * @param knowledgeRetrievalAdvisor 知识库检索 Advisor
     * @return 知识库聊天客户端
     */
    @Bean
    ChatClient knowledgeChatClient(
            ChatClient.Builder chatClientBuilder,
            RetrievalAugmentationAdvisor knowledgeRetrievalAdvisor) {
        return chatClientBuilder.defaultAdvisors(knowledgeRetrievalAdvisor).build();
    }
}
```

`0.72`、`20`、`2` 和 `8` 只是展示参数之间的关系，不是可直接复制到生产的通用最优值。实际值必须通过自己的问题集、文档分布和模型上下文预算评测确定。

## 如何验证策略没有“去重过头”

不要只测试最终答案。至少记录并评测以下检索阶段指标：

- `retrieved_count`：原始候选数；
- `selected_count`：后处理后数量；
- `unique_source_count`：最终覆盖的来源数；
- `dropped_by_source_quota`：因来源配额被移除的数量；
- Recall@K、MRR 或 nDCG：关键证据是否仍在；
- 答案引用覆盖率：最终答案是否引用了需要的多个来源。

离线评测集应包含两类相反样本：一类需要多来源证据，另一类需要同一文档的连续多个片段。只有前一类变好、后一类不退化，才能说明配额策略合理。

## 常见坑

### 1. 用正文哈希代替业务身份

正文稍有空格、页眉或切片边界变化，哈希就不同；完全相同的模板段落又可能出现在不同制度中。哈希适合发现字节级重复，不能代替 `sourceId`。

### 2. 先截断 Top-K，再做多样化

如果向量库只返回 5 条，而前 5 条都来自同一来源，后处理器没有其他候选可选。应扩大候选召回数量，再缩减最终上下文。

### 3. 每个来源只留一条

这会破坏需要跨段理解的内容。对于长条款、表格解释或操作步骤，可以保留 2～3 个切片，或者识别连续 `chunkIndex` 后合并相邻片段。

### 4. 把去重当成重排

去重回答“是否重复”，重排回答“与问题有多相关”。两者职责不同。来源更多不代表答案更准确，最终仍需相关性排序和质量评测。

### 5. 忽略版本与权限过滤

来源配额不能修复版本混用或越权检索。租户、状态、有效期和文档版本应先通过 Metadata Filter 限定候选范围，再做后处理；不能为了凑够来源数量而放宽过滤条件。

### 6. 只记录最终上下文

如果线上答案退化，却没有保留候选数、淘汰原因和来源分布，就很难判断问题发生在召回、重排还是配额阶段。日志中应记录稳定 ID 和统计信息，不要直接输出敏感正文。

## 实践建议

- 摄入时为每个切片写入稳定 `sourceId`、`version` 和 `chunkIndex`；
- 将“候选 Top-K”和“最终上下文数量”拆成两个独立参数；
- 确定性同 ID 去重尽早做，来源配额通常在相关性重排之后做；
- 为不同问答类型配置不同策略，不要全站共用一个来源上限；
- 缺失关键元数据时直接暴露数据质量问题，不要退回文件名猜测；
- 用离线检索评测和答案引用评测共同决定参数；
- 依赖升级时以项目锁定版本的 Spring AI Javadoc 为准编译验证。

## 总结

RAG 的 Top-K 数量不是证据数量。同一来源的相邻切片可能拥有很高相似度，却几乎没有新的信息增量。

可靠的工程方案是：在摄入阶段建立稳定身份，检索阶段扩大候选集，重排后通过 `DocumentPostProcessor` 做确定性去重和来源配额，再用评测确认关键证据没有被误删。这样做不是追求“来源越多越好”，而是让有限上下文中的每一条证据都更有价值。

## 参考资料

- [Spring AI 2.0.1 Retrieval Augmented Generation 官方文档](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [Spring AI 2.0.1 DocumentPostProcessor Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/rag/postretrieval/document/DocumentPostProcessor.html)
- [Spring AI 2.0.1 RetrievalAugmentationAdvisor.Builder Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/rag/advisor/RetrievalAugmentationAdvisor.Builder.html)
- [Spring AI Vector Databases 官方文档](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
