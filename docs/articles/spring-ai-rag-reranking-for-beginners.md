---
title: Spring AI RAG 重排入门：检索命中了，为什么答案还是不靠谱
description: 面向有 Java 和 Spring Boot 基础、但 AI 经验较少的读者，循序渐进讲清 RAG 为什么不能只靠向量相似度排序，以及怎样用 Spring AI 的 DocumentPostProcessor 做最小可用的重排策略。
date: 2026-07-04
tags:
  - Spring AI
  - RAG
  - Re-ranking
  - Spring Boot
  - Java
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI RAG 重排入门：检索命中了，为什么答案还是不靠谱

很多 Java 团队第一次做 RAG，会先把链路搭成这样：

1. 文档切块并写入向量库；
2. 用户提问时做向量检索；
3. 取前 `topK` 个片段拼进 Prompt；
4. 让模型基于这些片段作答。

这个流程没有错，但一旦进入真实业务，经常会遇到一个很别扭的问题：

- 检索结果看起来“像是命中了”；
- 相关片段也确实被取回来了；
- 但模型最后给出的答案还是不够准，甚至答偏。

很多初学者这时会直觉地继续调：

- 换 embedding 模型；
- 调大 `topK`；
- 降低或提高相似度阈值；
- 把更多上下文一股脑塞给模型。

这些动作有时有效，但并不总能解决核心问题。  
因为问题可能不在“有没有检索到”，而在“**检索回来的片段顺序和最终给模型的上下文质量不够好**”。

截至 **2026 年 7 月 4 日**，Spring AI 官方 RAG 文档已经明确把 **Post-Retrieval** 作为模块化 RAG 的一部分，并提供 `DocumentPostProcessor` 接口，用于在检索之后、生成之前对文档做后处理。官方文档明确举例，这个接口可以用来做 **re-ranking、去重、去噪、压缩**。  
这意味着：如果你的 RAG 已经跑通，但回答质量总是差一口气，下一步未必是继续“堆更多片段”，而很可能是要开始做 **重排**。

本文就用偏工程落地的方式，讲清：

- 什么是 RAG 重排；
- 为什么只靠向量相似度常常不够；
- 什么场景值得上重排，什么场景暂时不用；
- 如何在 Spring Boot + Spring AI 里先做出一个最小可用方案；
- 常见误区和实践建议是什么。

## 背景与问题

### 为什么“检索命中”不等于“回答靠谱”

向量检索擅长做的，是根据 embedding 相似度找出“语义上可能相关”的片段。  
但真实业务里的“最该优先给模型看的内容”，不一定只由语义相似度决定。

例如下面几种情况就很常见：

| 场景 | 只靠向量相似度容易出现的问题 |
| --- | --- |
| 产品手册多版本并存 | 旧版本片段和新版本片段都命中，但旧文档排在前面 |
| FAQ + 操作文档混存 | 概念介绍比操作步骤更相似，却不如步骤文档可直接回答 |
| 文档切块较细 | 多个重复片段都进了前几名，真正关键的片段被挤到后面 |
| 长上下文问答 | 相关片段虽然在结果里，但位置靠后，模型更容易忽略 |

这背后反映的是一个核心事实：

> **向量检索解决的是“召回相关候选”，重排解决的是“谁更值得排在前面进入最终上下文”。**

如果没有这层意识，团队很容易陷入两个错误方向：

- 一味调大 `topK`，导致噪声越来越多；
- 一味更换模型，却没有先治理检索后的文档质量。

### 为什么 Java 团队特别容易忽略重排

因为很多 Java 工程师刚接触 RAG 时，第一阶段目标通常只是把链路跑通：

- `VectorStore` 能不能写进去；
- `QuestionAnswerAdvisor` 能不能取出来；
- 模型能不能基于资料回答。

这一步完成后，RAG 往往会给人一种“已经做完了”的错觉。  
但实际上，**能跑通和能稳定回答好，是两个阶段的问题**。

在企业知识库、内部制度问答、产品手册检索、FAQ 机器人这些场景里，RAG 的瓶颈经常不是“完全找不到”，而是：

- 找到了太多“差不多相关”的内容；
- 没有把真正最该回答的那几段放到最前面；
- 上下文里混入了重复、过时、泛化、噪声片段。

这正是重排要解决的地方。

## 先把核心概念讲清楚

## 什么是 Re-ranking

Re-ranking 可以先简单理解成：

> 在初步检索拿到一批候选文档之后，再按更贴近回答目标的规则，对这些候选文档重新排序。

这里的“重新排序”不一定非要用另一个大模型，也不一定非得上复杂算法。  
它可以有很多层次：

- 基于 metadata 的规则重排；
- 基于原始相似度的二次加权；
- 基于业务字段的优先级提升；
- 基于交叉编码器或更强模型的精排。

对于刚做 Spring AI RAG 的团队来说，**最重要的不是一开始就做最复杂的精排，而是先意识到“检索后还有一层文档治理空间”**。

## Spring AI 里的 `DocumentPostProcessor` 是什么

根据 Spring AI 官方文档，`DocumentPostProcessor` 属于 **Post-Retrieval** 模块，用于在检索之后对文档列表做处理。  
官方 API 文档把它定义为一个基于 `Query` 和 `List<Document>` 的后处理接口，适合处理：

- lost in the middle；
- 模型上下文长度限制；
- 噪声和冗余；
- 文档相关性重新排序。

这点很关键，因为它意味着在 Spring AI 的 RAG 设计里：

- Query Transformer 解决“怎么把问题改写得更适合检索”；
- Document Retriever 解决“先召回哪些候选文档”；
- DocumentPostProcessor 解决“召回后怎么整理、压缩、重排这些文档”；
- Query Augmenter 再把处理后的上下文送给模型。

也就是说，**重排在 Spring AI 里不是“硬塞进检索前”或“硬塞进 Prompt 后”，而是有明确位置的后处理阶段。**

## 它和调 `topK`、调阈值有什么区别

这三个动作经常被混在一起，但职责并不一样：

| 手段 | 主要解决什么问题 |
| --- | --- |
| 调 `topK` | 候选文档取多少 |
| 调相似度阈值 | 是否过滤掉明显不相关候选 |
| 重排 | 候选文档最终谁排前面、谁进入上下文、谁被裁掉 |

一个很实用的理解方式是：

- `topK` 决定“候选池大小”；
- 阈值决定“最低准入线”；
- 重排决定“最终优先级”。

如果你的问题是“相关文档能召回，但顺序不理想”，那单纯改 `topK` 往往治标不治本。

## 适用场景与不适用场景

## 适合优先上的场景

### 1. 同一知识域里有多版本、多来源资料

例如：

- 产品文档存在 2024 版、2025 版、2026 版；
- 同时混有 FAQ、操作手册、公告、制度说明；
- 检索时旧文档经常和新文档一起命中。

这类场景里，哪怕向量相似度接近，也往往应该优先：

- 最新版本；
- 更权威来源；
- 更接近“可执行步骤”的文档类型。

### 2. 候选片段很多，但上下文预算有限

如果你的生成模型上下文预算不高，或者你已经在做成本治理，就不可能无限把更多片段往里塞。  
这时最关键的不是“再加几个片段”，而是“先把最有用的片段排在前面”。

### 3. 已经发现明显噪声、重复片段或泛化片段

比如：

- 多个 chunk 内容高度重复；
- 同一文档的标题、摘要、正文片段一起命中；
- 很泛的介绍性段落总排在前面。

这种情况不做后处理，模型拿到的上下文很容易又长又散。

## 暂时不适合优先上的场景

### 1. 你的 RAG 还停留在“完全检索不到”

如果当前问题是：

- embedding 方案明显不对；
- 文档切块质量很差；
- 元数据没设计好；
- 检索结果几乎都不相关；

那优先级更高的是先把 **召回质量** 修正，而不是急着做重排。  
因为重排不是魔法，它不能把完全错误的候选变成正确答案。

### 2. 你的知识库很小、文档结构也非常单一

如果资料量不大，来源统一，且没有版本冲突、权威等级差异、重复片段问题，那么简单 RAG 可能已经够用。  
这类场景先保持简单，往往比过早增加复杂度更合适。

### 3. 你误以为重排能替代来源治理

如果旧文档本来就不该留在知识库里，或者无效资料本来就该在摄入阶段剔除，那不要把脏数据问题全部推给重排层。  
重排是优化，不是清理历史包袱的万能兜底。

## 工程落地思路

对有 Java / Spring Boot 基础、但 AI 经验不多的读者，我建议按下面顺序落地。

## 第一步：先确认问题是不是“排序问题”

不要一上来就写复杂算法，先抽样看失败案例：

1. 用户问题是什么；
2. 向量库返回了哪些候选文档；
3. 真正最该回答的问题片段有没有被召回；
4. 如果被召回了，它排在第几位；
5. 最终送给模型的上下文里，噪声和重复占了多少。

如果你发现：

- 正确片段经常在前 10 条里，但不在前 3 条；
- 旧版本经常压过新版本；
- 重复片段经常霸榜；

那这大概率就是重排问题。

## 第二步：先做规则型重排，而不是一开始就上复杂模型

对企业项目来说，第一版最稳妥的做法通常是 **规则型重排**：

- 优先最新版本；
- 优先权威来源；
- 同分时优先 FAQ / SOP / 操作步骤类文档；
- 对重复内容去重；
- 控制每个来源最多入选多少片段。

原因很现实：

- 成本低；
- 可解释；
- 容易调试；
- 更适合先建立团队认知。

而且很多业务场景里，真正影响回答质量的，并不是“模型不会判断相关性”，而是**系统没有把业务上更该优先的知识片段放在前面**。

## 第三步：把重排放在 Retrieval 之后、Augment 之前

这正是 Spring AI `DocumentPostProcessor` 的合适位置。

一个清晰的链路应该是：

1. 先检索候选文档；
2. 再做去重、过滤、重排；
3. 最后只把更干净、更聚焦的上下文交给模型。

这样做比在 Prompt 里临时让模型“自己判断哪段更重要”更可控，也更省 token。

## 第四步：把重排规则和业务元数据绑定起来

如果你希望真正把重排做出效果，就不要只依赖 `Document.getScore()`。  
更常见、也更有效的做法是把这些 metadata 带入排序：

- `documentType`
- `source`
- `version`
- `publishedAt`
- `department`
- `isOfficial`

没有这些字段，你就很难表达：

- 官方制度比论坛讨论更权威；
- 2026 版手册比 2024 版更应该优先；
- 操作步骤类文档比概念介绍更适合回答“怎么做”。

## 代码与配置示例

下面给一个贴近 Spring Boot 的最小示例，目标不是做复杂精排，而是先把 **“检索后做规则重排”** 这件事跑通。

## 1. Maven 依赖

根据 Spring AI 官方 RAG 文档，使用 `RetrievalAugmentationAdvisor` 需要引入 `spring-ai-rag`；如果你还需要向量库接入，则按实际使用的向量库继续添加对应 starter。

下面给一个常见组合：

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>

    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>

    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-rag</artifactId>
    </dependency>

    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-vector-store-pgvector</artifactId>
    </dependency>
</dependencies>
```

这里要注意两点：

- `spring-ai-rag` 负责模块化 RAG 能力本身；
- 向量库存储用什么，就按你的实际选型加对应依赖，不必机械照搬 `pgvector`。

## 2. 定义一个最小规则重排器

下面这个示例演示三个很常见的动作：

1. 优先保留更高原始相似度的候选；
2. 对官方来源做加权；
3. 对较新的版本做加权；
4. 最终只保留前 4 个片段给模型。

```java
package com.llcoding.blog.ai.rag;

import java.util.Comparator;
import java.util.List;
import java.util.Map;
import org.springframework.ai.document.Document;
import org.springframework.ai.rag.Query;
import org.springframework.ai.rag.postretrieval.document.DocumentPostProcessor;
import org.springframework.stereotype.Component;

/**
 * RAG 文档重排器。
 * <p>
 * 负责在向量检索完成后，根据原始相似度、来源权威性和版本新旧，对候选文档重新排序。
 * 该实现用于演示最小可用的规则型重排思路，适合在企业知识库项目早期先跑通。
 * </p>
 */
@Component
public class KnowledgeBaseRerankingPostProcessor implements DocumentPostProcessor {

    private static final int MAX_CONTEXT_DOCUMENTS = 4;

    /**
     * 对检索结果执行后处理。
     *
     * @param query 用户查询
     * @param documents 检索得到的候选文档
     * @return 重排并裁剪后的文档列表
     */
    @Override
    public List<Document> process(Query query, List<Document> documents) {
        return documents.stream()
                // MAIN: 这里先按业务规则计算新的排序分数，而不是直接相信向量检索的原始顺序。
                .map(this::rebuildDocumentWithBusinessScore)
                .sorted(Comparator.comparing(Document::getScore,
                        Comparator.nullsLast(Comparator.reverseOrder())))
                .limit(MAX_CONTEXT_DOCUMENTS)
                .toList();
    }

    /**
     * 根据业务规则重建文档分数。
     *
     * @param document 原始候选文档
     * @return 附带业务重排分数的新文档
     */
    private Document rebuildDocumentWithBusinessScore(Document document) {
        double vectorScore = document.getScore() == null ? 0D : document.getScore();
        Map<String, Object> metadata = document.getMetadata();

        double sourceWeight = "official".equals(metadata.get("source")) ? 0.15D : 0D;
        double recencyWeight = isLatestVersion(metadata.get("version")) ? 0.10D : 0D;
        double finalScore = vectorScore + sourceWeight + recencyWeight;

        return document.mutate()
                .score(finalScore)
                .build();
    }

    /**
     * 判断当前文档是否属于最新版本。
     *
     * @param version 文档版本号
     * @return 是否最新版本
     */
    private boolean isLatestVersion(Object version) {
        return "2026".equals(String.valueOf(version));
    }
}
```

这段代码最想传达的不是“2026 版一定永远优先”，而是：

- **重排分数可以是“向量相似度 + 业务权重”的组合结果**；
- `DocumentPostProcessor` 很适合承接这类后处理逻辑；
- 第一版完全可以先从简单、可解释的规则做起。

## 3. 把重排器接进 `RetrievalAugmentationAdvisor`

根据 Spring AI 官方文档，`RetrievalAugmentationAdvisor.Builder` 支持通过 `documentPostProcessors(...)` 注册后处理器。

```java
package com.llcoding.blog.ai.rag;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.rag.advisor.RetrievalAugmentationAdvisor;
import org.springframework.ai.rag.retrieval.search.VectorStoreDocumentRetriever;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * RAG 顾问配置。
 * <p>
 * 负责组装检索、重排和上下文增强链路。
 * </p>
 */
@Configuration
public class RagAdvisorConfiguration {

    /**
     * 创建带有文档重排能力的 RAG Advisor。
     *
     * @param vectorStore 向量库
     * @param rerankingPostProcessor 文档重排器
     * @return 可直接挂载到 ChatClient 的 Advisor
     */
    @Bean
    public RetrievalAugmentationAdvisor retrievalAugmentationAdvisor(
            VectorStore vectorStore,
            KnowledgeBaseRerankingPostProcessor rerankingPostProcessor) {
        return RetrievalAugmentationAdvisor.builder()
                .documentRetriever(VectorStoreDocumentRetriever.builder()
                        .vectorStore(vectorStore)
                        .similarityThreshold(0.50)
                        .build())
                // MAIN: 检索先负责召回候选，重排再负责整理优先级，避免把过多噪声直接塞给模型。
                .documentPostProcessors(rerankingPostProcessor)
                .build();
    }

    /**
     * 创建用于问答的 ChatClient。
     *
     * @param chatClientBuilder ChatClient 构建器
     * @return ChatClient
     */
    @Bean
    public ChatClient ragChatClient(ChatClient.Builder chatClientBuilder) {
        return chatClientBuilder.build();
    }
}
```

## 4. 在业务服务中使用

```java
package com.llcoding.blog.ai.rag;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.rag.advisor.RetrievalAugmentationAdvisor;
import org.springframework.stereotype.Service;

/**
 * 知识库问答服务。
 * <p>
 * 负责把用户问题交给 RAG 链路处理，并返回最终回答。
 * </p>
 */
@Service
public class KnowledgeBaseQaService {

    private final ChatClient ragChatClient;
    private final RetrievalAugmentationAdvisor retrievalAugmentationAdvisor;

    public KnowledgeBaseQaService(ChatClient ragChatClient,
                                  RetrievalAugmentationAdvisor retrievalAugmentationAdvisor) {
        this.ragChatClient = ragChatClient;
        this.retrievalAugmentationAdvisor = retrievalAugmentationAdvisor;
    }

    /**
     * 基于知识库回答问题。
     *
     * @param question 用户问题
     * @return 模型回答
     */
    public String ask(String question) {
        return this.ragChatClient.prompt()
                .advisors(this.retrievalAugmentationAdvisor)
                .user(question)
                .call()
                .content();
    }
}
```

这个例子体现的核心链路是：

1. 向量库先召回候选片段；
2. `KnowledgeBaseRerankingPostProcessor` 再做重排；
3. 处理后的文档才会进入最终上下文；
4. 模型看到的是更聚焦、更干净的资料集合。

## 还能继续怎么增强

当你已经验证规则型重排有收益后，可以继续往前走，但不要一次加太多层。

### 1. 先补去重

如果你的一个问题经常召回多个高度重复 chunk，可以先在 `DocumentPostProcessor` 里加：

- 按文档 ID 去重；
- 按标题 + 段落摘要去重；
- 每个来源最多保留 N 个片段。

### 2. 再补文档类型优先级

例如对“如何操作”类问题优先：

- SOP；
- FAQ；
- 操作步骤文档；

而不是先给模型一大堆概念介绍。

### 3. 最后再考虑更复杂的模型型精排

如果规则型重排已经不够，你可以再评估：

- 更细的业务打分；
- 额外模型做精排；
- 与 Query Rewrite、Multi Query 一起组合优化。

但在上这些能力之前，建议先确认你已经把：

- 元数据设计；
- 召回候选质量；
- 规则型重排；
- 去重与裁剪；

这些基础工作做好。

## 常见坑

## 1. 把重排当成“RAG 救命万能药”

重排很有用，但它不能替代：

- 文档清洗；
- 正确切块；
- 合理 metadata；
- 基础召回质量。

如果候选文档本来就错得很离谱，重排也只能在错误里排先后。

## 2. 只做重排，不做裁剪

有些团队会把文档重新排了序，但仍然把前 10 条、前 20 条全塞给模型。  
这样噪声只是“排序更好了一点”，却没有真正减少。

重排真正有价值的地方之一，就是帮助你更有信心地：

- 留下更少但更有用的上下文；
- 把 token 预算用在更关键的片段上。

## 3. 在没有业务 metadata 的情况下，幻想能排得很懂业务

如果文档里没有：

- 来源；
- 类型；
- 版本；
- 发布时间；

这些信息，重排就很难表达“哪类文档更权威、更新、更适合回答”。  
所以很多时候，重排效果的上限，其实取决于你前面摄入阶段的 metadata 设计。

## 4. 把权重写死后长期不回看

例如：

- 官方来源永远加 `0.15`；
- 最新版本永远加 `0.10`；

这种权重在第一版可以接受，但不要把它当永久真理。  
更合理的做法是结合失败案例持续回看，并通过日志或离线评测观察命中效果。

## 5. 还没确认问题出在排序，就过早上复杂精排

如果当前真正的问题是切块错误、检索阈值不合理、向量库数据脏，那先上更复杂的精排只会把系统变得更难调。

## 实践建议

## 建议一：先从“规则型重排 + 裁剪”开始

这通常是最容易落地、性价比也最高的一步。  
很多企业知识库并不需要一上来就引入昂贵的精排模型。

## 建议二：重排规则优先贴着业务真相写

比起抽象地追求“最智能排序”，更重要的是先把业务里真实存在的优先级表达出来，例如：

- 最新版优先；
- 官方来源优先；
- 操作类文档优先；
- 每个来源限制入选数量。

这类规则往往更直接提升回答质量。

## 建议三：让重排结果可观测

建议至少记录：

- 原始召回顺序；
- 重排后顺序；
- 被裁掉的文档；
- 最终进入上下文的文档 ID 和 metadata。

否则你很难知道问题到底出在：

- 检索没召回；
- 重排排错了；
- 模型生成阶段忽略了上下文。

## 建议四：把它当作 RAG 工程治理的一部分

重排不是孤立动作，它和这些能力通常要一起看：

- Query Rewrite；
- Multi Query；
- 元数据过滤；
- chunk 设计；
- token 预算治理；
- 评测与回归验证。

## 总结

很多 RAG 项目在“能检索”之后迟迟答不好，不一定是模型不够强，也不一定是向量库不行，而是中间少了一步：

> **把已经召回的候选文档，再按更贴近回答目标的方式整理一遍。**

Spring AI 已经在官方 RAG 架构里为这一步预留了明确位置，也就是 `DocumentPostProcessor`。  
这对 Java / Spring Boot 团队非常友好，因为你不需要一上来就把系统做成复杂实验平台，而是可以先从最小可用的规则型重排开始：

- 先确认问题是不是排序问题；
- 再引入 metadata 驱动的重排；
- 然后配合裁剪、去重和日志观察持续优化。

如果你已经把基础 RAG 跑通，但总觉得“资料明明搜到了，答案还是不稳”，那下一步非常值得你优先补上的，往往不是再多塞几个片段，而是：

**让检索后的上下文顺序，开始真正服务于回答质量。**

## 参考资料

- [Spring AI 官方文档：Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [Spring AI 官方 API：DocumentPostProcessor](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/rag/postretrieval/document/DocumentPostProcessor.html)
- [Spring AI 官方 API：Document](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/document/Document.html)
- [Spring AI 官方 API：Query](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/rag/Query.html)
- [Spring AI 官方 API：SearchRequest.Builder](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/vectorstore/SearchRequest.Builder.html)
- [Spring AI 官方文档：Upgrade Notes](https://docs.spring.io/spring-ai/reference/upgrade-notes.html)
- [Modular RAG: Transforming RAG Systems into LEGO-like Reconfigurable Frameworks](https://arxiv.org/abs/2407.21059)
