---
title: Spring AI 混合检索入门：别再只做向量召回，企业知识库还需要关键词命中
description: 面向有 Java 和 Spring Boot 基础、但 AI 经验较少的开发者，循序渐进讲清什么是混合检索、为什么只靠向量召回不够，以及如何用 Spring AI + PostgreSQL 全文检索 + pgvector 落地一个更实用的企业知识库问答。
date: 2026-07-21
tags:
  - Spring AI
  - Hybrid Search
  - RAG
  - PostgreSQL
  - pgvector
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI 混合检索入门：别再只做向量召回，企业知识库还需要关键词命中

很多 Java 团队第一次做 RAG 时，最容易形成一个误解：

> 只要接上向量库，检索质量自然就会上来。

Demo 阶段，这句话有时看起来成立；一到真实项目，它很快就会暴露问题。  
尤其是当用户问题里包含下面这些内容时：

- 错误码，例如 `ORDER_REFUND_409`
- 表名、字段名、类名、接口路径
- 版本号、配置项、开关名
- 产品 SKU、工单编号、规则编号

这类信息有一个共同特点：**语义相近不够，字面命中也很关键。**

向量检索擅长找“意思接近”的内容，但对精确术语、缩写、错误码、类名这类“必须命中原词”的问题，单靠向量召回经常不稳。  
这时就需要引入 **混合检索（Hybrid Search）**：把关键词检索和向量检索结合起来，再把结果融合后交给模型生成答案。

这篇文章不追求讲一套很炫的检索平台，而是聚焦一个更适合 Java / Spring Boot 初学者的目标：

- 先理解为什么“只做向量召回”不够
- 再理解什么是混合检索
- 最后用 Spring AI + PostgreSQL 全文检索 + pgvector 走通一个可落地的工程方案

## 背景与问题

先看一个典型企业场景。

你在 Spring Boot 项目里做了一个内部知识助手，知识来源包括：

- 接口接入文档
- 值班排障手册
- 退款和补偿 SOP
- 配置中心说明
- 历史故障复盘

用户提问时，问题可能是下面两类：

### 第一类：偏语义理解

```text
退款失败以后，系统一般会走什么补偿流程？
```

这类问题里，即使文档和用户提问措辞不完全一样，向量检索通常也能找到比较相关的内容。

### 第二类：偏精确命中

```text
ORDER_REFUND_409 这个错误码是什么意思？
refund_retry_job 是哪个补偿任务？
application-ai.yml 里哪个配置控制知识库检索条数？
```

这类问题经常要求：

- 命中原始术语
- 不要把相似但不相同的术语混进来
- 排名尽量稳定

如果你只做向量召回，常见现象是：

- 能找到“退款失败”相关文档，但漏掉精确错误码说明
- 能找到“补偿任务”相关内容，但把别的 job 也召回进来
- 能回答个大概意思，但无法稳定指出具体配置项或类名

这不是向量检索“没用”，而是**它解决的是语义相似问题，不是全部检索问题。**

## 先把核心概念讲清楚

## 什么是混合检索

混合检索可以先理解成一句很朴素的话：

> 同一个问题，同时走“关键词检索”和“向量检索”，再把两边结果合并排序。

它的目标不是推翻向量检索，而是补上它的短板。

一个非常好理解的对比是：

| 检索方式 | 更擅长什么 | 更容易在哪些地方失手 |
| --- | --- | --- |
| 关键词检索 | 错误码、类名、字段名、接口路径、配置项、版本号 | 用户换一种说法后可能匹配不到 |
| 向量检索 | 语义相近、近义表达、自然语言问答 | 精确术语、缩写、编号、拼写细节不稳定 |
| 混合检索 | 同时兼顾语义理解和精确命中 | 设计和调参更复杂，需要额外工程治理 |

所以混合检索不是“更高级的向量检索”，而是：

- 让关键词检索负责“别漏掉关键术语”
- 让向量检索负责“别错过语义相近内容”
- 再通过融合策略尽量把真正有用的片段排到前面

## 为什么不能只靠关键词检索

只靠关键词检索同样不够。

例如用户问：

```text
退款网关连续失败后怎么处理？
```

而文档里写的是：

```text
第三方退款通道多次失败后，系统会写入补偿任务并延迟重试。
```

两边没有完全一致的关键词，但业务含义其实很接近。  
这时向量检索就很有价值。

所以真实工程里常见的不是“关键词检索 VS 向量检索 二选一”，而是：

**二者各自负责一部分问题，再组合起来。**

## Spring AI 在这里扮演什么角色

Spring AI 的价值不是替你自动完成所有混合检索细节，而是帮你把 AI 应用的主流程搭起来，包括：

- 用 `ChatClient` 统一生成式调用
- 用 `VectorStore` 管理向量检索能力
- 用 Advisor 或应用层编排把检索结果送进模型上下文

但这里有一个很重要的边界要先说清楚：

> Spring AI 提供了统一的向量检索抽象，不代表所有底层检索引擎都天然提供统一的“混合检索 API”。

也就是说，混合检索通常有两种落地方式：

1. **底层检索引擎原生支持混合检索**  
   例如某些搜索引擎或云检索服务本身就支持关键词 + 向量联合查询。

2. **应用层自己组合**  
   例如关键词召回走 PostgreSQL 全文检索，向量召回走 Spring AI `VectorStore`，最后在 Spring Boot 服务层做融合。

对很多已经在用 PostgreSQL 的 Java 团队来说，第二种方式非常自然，也更容易先做出一个最小可用版本。

## 适用场景与不适用场景

## 适合优先考虑混合检索的场景

- 知识库里包含大量错误码、表名、字段名、配置项、类名、接口路径
- 文档既有自然语言说明，也有很多精确技术术语
- 你已经发现“向量召回能找个大概，但总差最后一步”
- 你希望在不更换整套架构的前提下提升召回质量
- 团队已经在使用 PostgreSQL，希望优先复用现有技术栈

## 不适合一上来就做混合检索的场景

- 你还没把最基础的单路 RAG 跑通
- 当前知识库规模很小，且大部分问题是自然语言解释类问题
- 你们真正缺的是文档治理，而不是检索算法
- 用户问的大多是实时业务数据，不是知识库内容

最后这一条尤其容易误判。

例如：

```text
订单 A20260721001 当前退款到哪一步了？
```

这类问题本质上是**实时状态查询**，更适合业务接口或 Tool Calling，不适合用知识库检索去“猜”。

## 一个适合小白理解的工程落地思路

如果你是第一次做混合检索，建议先用下面这条最小链路来理解：

```text
用户问题
-> PostgreSQL 全文检索召回一批文档
-> pgvector 相似度检索再召回一批文档
-> 应用层做融合排序
-> 取前 N 条片段拼成上下文
-> Spring AI ChatClient 基于上下文生成答案
```

这个方案的好处是职责清楚：

- PostgreSQL 全文检索负责字面命中
- pgvector 负责语义相似
- Spring Boot 服务层负责融合策略
- Spring AI `ChatClient` 负责最终答案生成

## 依赖与基础准备

下面给一个贴近 Spring Boot 的最小依赖示例。

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>

    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-advisors-vector-store</artifactId>
    </dependency>

    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-pgvector-store</artifactId>
    </dependency>

    <dependency>
        <groupId>org.postgresql</groupId>
        <artifactId>postgresql</artifactId>
        <scope>runtime</scope>
    </dependency>
</dependencies>
```

如果你的项目不是 OpenAI，也可以替换成别的 Spring AI 模型 Starter。  
这篇文章的重点不在模型供应商，而在检索链路本身。

## 数据表与索引思路

为了同时支持关键词检索和向量检索，你至少需要两类能力：

- 一列用于全文检索的 `tsvector`
- 一列用于向量检索的 embedding

下面给一个示意性 SQL：

```sql
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE kb_document (
    id BIGSERIAL PRIMARY KEY,
    title VARCHAR(200) NOT NULL,
    content TEXT NOT NULL,
    source VARCHAR(200) NOT NULL,
    topic VARCHAR(100) NOT NULL,
    content_tsv tsvector GENERATED ALWAYS AS (
        to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(content, ''))
    ) STORED
);

CREATE INDEX idx_kb_document_content_tsv
    ON kb_document USING GIN (content_tsv);
```

这里要注意两点：

1. 上面这段 SQL 只解决全文检索列和索引思路，向量列与向量索引通常由 Spring AI `PgVectorStore` 对应的表结构承担。
2. `simple` 文本搜索配置更适合保留很多技术术语原貌，但是否最适合你的数据，要以真实样本验证为准。

如果你的知识库主体是中文自然语言，PostgreSQL 原生全文检索未必就是最佳选择。  
这时更常见的做法是：

- 引入更适合中文检索的搜索引擎
- 或采用额外分词方案

这一点不要在 Demo 阶段忽略，否则后面很容易卡在中文词法效果上。

## 代码示例：应用层做混合检索

下面这套示例故意保持“工程上能理解、职责上清晰”的写法。

## 第一步：定义统一的检索结果对象

```java
package com.llcoding.blog.ai.hybrid;

/**
 * 混合检索候选结果。
 *
 * @param id 文档主键
 * @param content 文档内容片段
 * @param source 文档来源
 * @param keywordRank 关键词召回名次，未命中时为 null
 * @param vectorRank 向量召回名次，未命中时为 null
 */
public record HybridCandidate(
    Long id,
    String content,
    String source,
    Integer keywordRank,
    Integer vectorRank
) {
}
```

## 第二步：实现关键词召回

```java
package com.llcoding.blog.ai.hybrid;

import java.util.List;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

/**
 * PostgreSQL 全文检索召回器。
 *
 * <p>负责基于 tsvector 和 tsquery 做关键词命中召回。</p>
 */
@Component
public class PgKeywordRetriever {

    private final JdbcClient jdbcClient;

    /**
     * 构造关键词召回器。
     *
     * @param jdbcClient Spring JDBC 客户端
     */
    public PgKeywordRetriever(JdbcClient jdbcClient) {
        this.jdbcClient = jdbcClient;
    }

    /**
     * 根据用户问题执行全文检索。
     *
     * @param question 用户问题
     * @param limit 召回数量上限
     * @return 关键词召回结果
     */
    public List<HybridCandidate> search(String question, int limit) {
        return jdbcClient.sql("""
                SELECT id,
                       content,
                       source
                  FROM kb_document,
                       plainto_tsquery('simple', :question) AS query
                 WHERE content_tsv @@ query
              ORDER BY ts_rank_cd(content_tsv, query) DESC,
                       id DESC
                 LIMIT :limit
                """)
            .param("question", question)
            .param("limit", limit)
            .query((rs, rowNum) -> new HybridCandidate(
                rs.getLong("id"),
                rs.getString("content"),
                rs.getString("source"),
                rowNum + 1,
                null
            ))
            .list();
    }
}
```

这里的关键点不是 SQL 技巧本身，而是要理解：

- `@@` 负责匹配
- `ts_rank_cd` 负责排序
- 关键词召回结果里我们保留“名次”，后面做融合会用到

## 第三步：实现向量召回

```java
package com.llcoding.blog.ai.hybrid;

import java.util.ArrayList;
import java.util.List;

import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.SearchRequest;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.stereotype.Component;

/**
 * Spring AI 向量召回器。
 *
 * <p>负责调用 VectorStore 做语义相似检索。</p>
 */
@Component
public class SpringVectorRetriever {

    private final VectorStore vectorStore;

    /**
     * 构造向量召回器。
     *
     * @param vectorStore Spring AI 向量存储组件
     */
    public SpringVectorRetriever(VectorStore vectorStore) {
        this.vectorStore = vectorStore;
    }

    /**
     * 根据用户问题执行向量检索。
     *
     * @param question 用户问题
     * @param limit 召回数量上限
     * @return 向量召回结果
     */
    public List<HybridCandidate> search(String question, int limit) {
        List<Document> documents = vectorStore.similaritySearch(
            SearchRequest.builder()
                .query(question)
                .topK(limit)
                .build()
        );

        List<HybridCandidate> results = new ArrayList<>();
        for (int i = 0; i < documents.size(); i++) {
            Document document = documents.get(i);

            // MAIN：这里假设 metadata 中保存了原始文档主键和来源，便于后续去重与追踪来源。
            results.add(new HybridCandidate(
                Long.valueOf(document.getMetadata().get("documentId").toString()),
                document.getText(),
                document.getMetadata().get("source").toString(),
                null,
                i + 1
            ));
        }
        return results;
    }
}
```

这段代码里最值得记住的一点是：  
**向量库里最好保存原始文档 ID 和来源元数据。**

否则你后面很难做：

- 去重
- 结果追踪
- 来源展示
- 文档更新后的增量维护

## 第四步：在应用层做融合排序

这里给一个非常适合初学者理解的策略：**Reciprocal Rank Fusion（RRF）**。

它不要求你先把两路分数硬凑成同一量纲，而是直接按排名做融合。  
思路可以粗略理解为：

- 关键词排名越靠前，加分越多
- 向量排名越靠前，加分越多
- 两边都排得靠前的文档，最终更容易排到前面

```java
package com.llcoding.blog.ai.hybrid;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.springframework.stereotype.Service;

/**
 * 混合检索服务。
 *
 * <p>负责合并关键词召回和向量召回结果，并输出最终排序结果。</p>
 */
@Service
public class HybridRetrievalService {

    private static final int RRF_K = 60;

    private final PgKeywordRetriever pgKeywordRetriever;
    private final SpringVectorRetriever springVectorRetriever;

    /**
     * 构造混合检索服务。
     *
     * @param pgKeywordRetriever PostgreSQL 关键词召回器
     * @param springVectorRetriever Spring AI 向量召回器
     */
    public HybridRetrievalService(PgKeywordRetriever pgKeywordRetriever,
                                  SpringVectorRetriever springVectorRetriever) {
        this.pgKeywordRetriever = pgKeywordRetriever;
        this.springVectorRetriever = springVectorRetriever;
    }

    /**
     * 执行混合检索。
     *
     * @param question 用户问题
     * @param keywordLimit 关键词召回数量
     * @param vectorLimit 向量召回数量
     * @param finalLimit 最终返回数量
     * @return 融合后的候选片段
     */
    public List<HybridCandidate> search(String question, int keywordLimit, int vectorLimit, int finalLimit) {
        List<HybridCandidate> keywordResults = pgKeywordRetriever.search(question, keywordLimit);
        List<HybridCandidate> vectorResults = springVectorRetriever.search(question, vectorLimit);

        Map<Long, ScoredCandidate> mergedMap = new LinkedHashMap<>();
        mergeByRank(mergedMap, keywordResults, true);
        mergeByRank(mergedMap, vectorResults, false);

        return mergedMap.values().stream()
            .sorted(Comparator.comparingDouble(ScoredCandidate::score).reversed())
            .limit(finalLimit)
            .map(ScoredCandidate::candidate)
            .toList();
    }

    /**
     * 按排名把不同召回通道的结果写入融合集合。
     *
     * @param mergedMap 已合并结果
     * @param candidates 当前通道的召回结果
     * @param keywordChannel 是否为关键词通道
     */
    private void mergeByRank(Map<Long, ScoredCandidate> mergedMap,
                             List<HybridCandidate> candidates,
                             boolean keywordChannel) {
        for (HybridCandidate candidate : candidates) {
            double score = calculateRrfScore(keywordChannel ? candidate.keywordRank() : candidate.vectorRank());

            mergedMap.compute(candidate.id(), (id, existing) -> {
                if (existing == null) {
                    return new ScoredCandidate(candidate, score);
                }

                HybridCandidate mergedCandidate = new HybridCandidate(
                    candidate.id(),
                    chooseContent(existing.candidate().content(), candidate.content()),
                    chooseSource(existing.candidate().source(), candidate.source()),
                    chooseRank(existing.candidate().keywordRank(), candidate.keywordRank()),
                    chooseRank(existing.candidate().vectorRank(), candidate.vectorRank())
                );
                return new ScoredCandidate(mergedCandidate, existing.score() + score);
            });
        }
    }

    /**
     * 计算 RRF 分数。
     *
     * @param rank 当前通道中的排名
     * @return 当前排名对应的融合分值
     */
    private double calculateRrfScore(Integer rank) {
        if (rank == null) {
            throw new IllegalArgumentException("排名不能为空");
        }
        return 1.0d / (RRF_K + rank);
    }

    /**
     * 选择更适合作为最终上下文的内容。
     *
     * @param oldContent 旧内容
     * @param newContent 新内容
     * @return 最终使用的内容
     */
    private String chooseContent(String oldContent, String newContent) {
        return oldContent.length() >= newContent.length() ? oldContent : newContent;
    }

    /**
     * 选择来源字段。
     *
     * @param oldSource 旧来源
     * @param newSource 新来源
     * @return 最终来源
     */
    private String chooseSource(String oldSource, String newSource) {
        return oldSource != null ? oldSource : newSource;
    }

    /**
     * 选择当前保留的排名。
     *
     * @param oldRank 已有排名
     * @param newRank 新排名
     * @return 合并后排名
     */
    private Integer chooseRank(Integer oldRank, Integer newRank) {
        return oldRank != null ? oldRank : newRank;
    }

    /**
     * 带分值的候选结果。
     *
     * @param candidate 候选文档
     * @param score 融合得分
     */
    private record ScoredCandidate(HybridCandidate candidate, double score) {
    }
}
```

上面这段代码想表达的核心不是“RRF 是唯一正确答案”，而是：

- 初学者不要一上来就硬拼不同检索通道的原始分数
- 先用更稳定、更容易解释的排名融合方案
- 等你积累了真实样本，再决定是否换成更复杂的重排策略

## 第五步：把融合结果交给 Spring AI 生成答案

```java
package com.llcoding.blog.ai.hybrid;

import java.util.List;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.stereotype.Service;

/**
 * 基于混合检索的知识库问答服务。
 */
@Service
public class HybridRagService {

    private final ChatClient chatClient;
    private final HybridRetrievalService hybridRetrievalService;

    /**
     * 构造问答服务。
     *
     * @param chatClientBuilder ChatClient 构造器
     * @param hybridRetrievalService 混合检索服务
     */
    public HybridRagService(ChatClient.Builder chatClientBuilder,
                            HybridRetrievalService hybridRetrievalService) {
        this.chatClient = chatClientBuilder.build();
        this.hybridRetrievalService = hybridRetrievalService;
    }

    /**
     * 根据知识库内容回答问题。
     *
     * @param question 用户问题
     * @return 最终答案
     */
    public String answer(String question) {
        List<HybridCandidate> candidates = hybridRetrievalService.search(question, 8, 8, 5);

        String context = buildContext(candidates);

        return chatClient.prompt()
            .system("""
                你是企业内部知识助手。
                你必须优先依据给定资料回答问题。
                如果资料不足以支持确定结论，请明确说明“当前检索结果不足以确认”，不要自行编造。
                回答时优先给出结论，再补充依据来源。
                """)
            .user("""
                用户问题：
                %s

                检索到的参考资料：
                %s
                """.formatted(question, context))
            .call()
            .content();
    }

    /**
     * 把候选片段拼成模型可消费的上下文。
     *
     * @param candidates 检索候选片段
     * @return 格式化后的上下文文本
     */
    private String buildContext(List<HybridCandidate> candidates) {
        StringBuilder contextBuilder = new StringBuilder();
        for (int i = 0; i < candidates.size(); i++) {
            HybridCandidate candidate = candidates.get(i);

            // MAIN：保留来源信息，便于模型回答时引用依据，也方便人工排查错误召回。
            contextBuilder.append("资料").append(i + 1).append("（来源：")
                .append(candidate.source()).append("）\n")
                .append(candidate.content()).append("\n\n");
        }
        return contextBuilder.toString();
    }
}
```

这里有两个非常重要的工程意识：

1. **检索负责找资料，模型负责组织答案。**  
   不要把所有检索质量问题都甩给 Prompt。

2. **上下文里尽量保留来源。**  
   这样模型更容易做“基于资料回答”，你自己也更容易排查错误。

## 适用场景与不适用场景再落地一层

很多初学者看完示例后，还是会问一句：

> 那我是不是以后都该上混合检索？

答案是否定的。

### 适合的情况

- 问题里经常出现精确术语
- 文档中大量存在配置项、日志关键字、类名、错误码
- 你已经证明“只做向量召回”会漏关键内容

### 不适合的情况

- 只是做通用摘要、改写、润色
- 文档规模很小，单路向量召回已经稳定够用
- 当前最主要问题是文档脏乱旧，不是召回策略
- 你的问题大多依赖实时业务数据

一句话概括：

**混合检索是为了解决真实召回问题，不是为了让架构看起来更高级。**

## 常见坑

## 1. 把“向量相似”误当成“精确命中”

错误码、类名、字段名这类内容，经常恰恰需要原词命中。  
只做向量召回，很容易把“差不多”的内容排前面，却漏掉“真正要找的那条”。

## 2. 过早比较原始分数

关键词检索分数和向量检索分数通常不是同一量纲。  
一上来就直接相加，往往既不稳定，也很难解释。

对初学者更稳的做法是：

- 先比较排名
- 先用 RRF 这种简单融合方案
- 先让系统可观察、可调试

## 3. 忽略文档主键和来源元数据

如果向量库里不保留原始文档 ID 和来源，你后面会很难做：

- 去重
- 文档更新
- 错误定位
- 答案引用

这个坑在 Demo 阶段不明显，一到生产就会很痛。

## 4. 中文知识库直接照搬 PostgreSQL 原生全文检索

如果你的文档以中文自然语言为主，PostgreSQL 原生全文检索效果未必理想。  
这个问题不是 Spring AI 能替你自动解决的。

所以要尽早确认：

- 你的知识库主要是中文、英文，还是技术术语混合
- 当前检索引擎是否适合你的语言特征
- 是否需要额外分词或改用更合适的搜索引擎

## 5. 只调检索，不做样本评估

没有真实问答样本，很多调参都是“凭感觉”。  
你很难知道问题到底出在：

- 关键词召回太弱
- 向量召回太弱
- 融合排序不合理
- 上下文拼装太乱
- 模型没有按资料回答

所以即使是最小项目，也建议准备一批标准问题做回归验证。

## 实践建议

如果你准备在 Spring Boot 项目里逐步引入混合检索，我更建议按这个顺序推进：

1. 先跑通单路 RAG，确认基础链路没问题。
2. 选一类“精确术语很多”的知识库场景切入，例如错误码、配置项、排障手册。
3. 先做应用层混合检索，不要一上来就做复杂重排平台。
4. 先让结果可观测，至少记录关键词命中数量、向量命中数量、最终入模片段和来源。
5. 先用简单融合策略稳定上线，再考虑更复杂的重排器或供应商原生混合检索能力。

如果你已经在用 Spring AI 的 `QuestionAnswerAdvisor` 做基础 RAG，也完全可以把混合检索当成下一阶段增强：

- 基础阶段：先把向量召回跑通
- 增强阶段：引入关键词召回与融合
- 优化阶段：再考虑重排、元数据过滤、评估集和成本治理

这个演进顺序通常更符合企业项目节奏。

## 总结

Spring AI 混合检索的核心，不是“多接一个检索通道”这么简单，而是把一个很常见的现实问题说清楚：

> 企业知识库里，既有需要语义理解的内容，也有必须精确命中的术语。

所以你需要记住下面这几点：

- 向量检索擅长语义相似，但不是精确命中的万能解
- 关键词检索擅长术语命中，但不能替代语义理解
- 混合检索的价值，是把这两种能力组合起来
- Spring AI 很适合承接生成链路和向量检索链路，但混合检索常常仍需要你在应用层做编排
- 对 Java / Spring Boot 团队来说，`PostgreSQL 全文检索 + pgvector + Spring AI` 是一条很务实的起步路线

如果你已经把最基本的 RAG 跑通了，那么下一步最值得补上的能力之一，往往不是“更长的 Prompt”，而是：

**让系统既能听懂问题，也能找准术语。**

## 参考资料

- [Spring AI 官方文档：Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [Spring AI 官方文档：Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Spring AI 官方文档：PGvector](https://docs.spring.io/spring-ai/reference/api/vectordbs/pgvector.html)
- [PostgreSQL 官方文档：Full Text Search](https://www.postgresql.org/docs/current/textsearch.html)
- [PostgreSQL 官方文档：Text Search Functions and Operators](https://www.postgresql.org/docs/current/functions-textsearch.html)
- [pgvector 官方项目：Hybrid Search](https://github.com/pgvector/pgvector)
