---
title: Spring AI Embedding 与 PGvector 入门：让你的 Java 应用先学会相似度检索，再谈复杂 RAG
description: 面向有 Java 和 Spring Boot 基础、但 AI 经验不多的开发者，系统讲清楚 Embedding、向量检索与 PGvector 的核心概念、适用边界、Spring AI 落地方式、常见坑与实践建议。
date: 2026-06-10
tags:
  - Spring AI
  - Embedding
  - PGvector
  - Spring Boot
  - AI 工程化
category: RAG 与知识库检索
domain: rag-retrieval
level: L1-入门
articleType: guide
---

# Spring AI Embedding 与 PGvector 入门：让你的 Java 应用先学会相似度检索，再谈复杂 RAG

很多 Java 开发者第一次接触 AI 时，最容易先跑通的是“聊天”能力：传一段文本，拿一段回答。这个阶段很有成就感，但项目一旦进入真实业务，很快就会遇到另一个问题：

- 用户问的内容明明和知识库有关，模型却答得像“凭感觉”；
- 同一个概念换个说法，关键词检索就找不到；
- 文档很多，但系统不知道哪几段内容最值得先读；
- 做 RAG 时，大家都在讨论“检索增强”，却不知道检索这一步到底靠什么完成。

这时你会反复听到两个词：`Embedding` 和“向量数据库”。

如果你把它们理解成“AI 版索引”，方向不算错，但还不够。它们真正解决的问题是：

> 让程序不只按“字面一样”找内容，还能按“语义接近”找内容。

本文不追求把整套 RAG 架构一次讲完，而是先把最基础、也最容易被说糊涂的一层讲清楚：

- 什么是 Embedding，它和聊天模型是什么关系；
- 什么是向量检索，为什么 PGvector 这种方案会常被拿来做入门；
- Spring AI 里应该怎么组织 EmbeddingModel 与 VectorStore；
- 什么场景适合做相似度检索，什么场景不适合硬上；
- 代码应该怎么写，哪些坑最容易踩。

## 背景与问题

先看一个典型场景。

你有一个 Spring Boot 后台系统，接了一个“企业知识问答”接口。你把用户问题直接丢给大模型：

```text
用户提问 -> ChatClient -> 大模型 -> 返回回答
```

这个链路能跑，但有两个现实问题。

### 问题一：模型不知道你的内部资料

如果资料没有随着请求一起传给模型，模型只能依赖它训练时见过的公开知识，或者直接根据上下文“猜”。这也是很多人第一次做企业 AI 问答时最常见的误区：

- 以为接上模型，就天然“懂公司文档”；
- 以为上传几篇 PDF，系统就会自动变成知识库；
- 以为模型回答得流畅，就代表回答有依据。

### 问题二：关键词检索不稳定

很多系统第一版会先用数据库 `LIKE`、全文检索，或者 ElasticSearch 做关键词匹配。它们没有问题，但有一类查询天然不好处理：

| 用户说法 | 文档原文 | 关键词检索常见问题 |
| --- | --- | --- |
| “怎么限制接口被刷” | “接口限流策略说明” | 用词不同，可能搜不到 |
| “用户登录老是掉线” | “会话过期与令牌刷新” | 业务表达不一致 |
| “怎么做资料引用问答” | “检索增强生成实践” | 近义表达不命中 |

这里缺的不是“更多 SQL 技巧”，而是一种能把文本转换成语义表示的能力。这就是 Embedding 出场的地方。

## 先理解核心概念：Embedding、向量与相似度检索

### 1. 什么是 Embedding

Embedding 可以先用一句尽量朴素的话理解：

> 它是把一段文本转换成一串数字，让“语义接近”的内容在数学空间里也更接近。

例如：

- “如何给接口限流”
- “接口防刷怎么做”

它们字面不一样，但语义很接近。Embedding 模型会把它们转成两个向量，这两个向量在向量空间里的距离通常也会比较近。

注意，这里的 Embedding 模型和聊天模型不是一回事。

| 能力 | 主要职责 | 常见输入输出 |
| --- | --- | --- |
| Chat Model | 生成回答、推理、改写、总结 | 文本输入 -> 文本输出 |
| Embedding Model | 生成向量表示 | 文本输入 -> 数值向量 |

很多初学者容易把两者混在一起。实际上，RAG 里常见的工作方式通常是：

```text
文档 -> EmbeddingModel -> 向量入库
用户问题 -> EmbeddingModel -> 查询向量
查询向量 -> VectorStore 相似度检索 -> 找到相关片段
相关片段 + 用户问题 -> ChatClient -> 最终回答
```

也就是说，Embedding 更像“找资料”的基础能力，而不是“直接回答”的能力。

### 2. 什么是向量数据库

向量数据库并不神秘。你可以把它理解成：

> 专门用来存储向量，并按相似度做高效检索的存储层。

它通常至少要解决三件事：

- 存向量：把文本片段及其 Embedding 结果保存下来；
- 查相似：根据用户问题的向量，找出最接近的若干条；
- 带元数据过滤：例如只查某个租户、某个业务分类、某个知识来源。

Spring AI 把这一层统一抽象成了 `VectorStore`。

### 3. 为什么很多入门项目会选 PGvector

PGvector 是 PostgreSQL 的向量扩展。对 Java 团队来说，它很适合作为“先跑通第一版”的方案，原因通常有三个：

1. 很多团队本来就会用 PostgreSQL，运维和备份体系更熟。
2. 它不需要你为了试验向量检索，立刻引入一整套新的中间件。
3. Spring AI 官方直接提供了 PGvector 的向量存储集成。

但这不代表 PGvector 永远是最优解。它更像：

- 入门成本较低；
- 工程链路容易理解；
- 适合中小规模验证和不少正式场景；
- 当数据规模、召回要求、索引策略更复杂时，再评估专门的向量数据库也不迟。

### 4. 相似度检索到底在查什么

很多人第一次听到“向量检索”时，会误以为系统是在查“完全一样的句子”。其实查的是“语义邻近”。

例如你存了三段知识：

1. “Spring Boot 接口限流可以结合网关、令牌桶与用户维度策略实现。”
2. “PGvector 支持在 PostgreSQL 中存储向量并执行相似度搜索。”
3. “会话记忆适合保存多轮对话中的上下文状态。”

当用户问“怎么在数据库里做向量查询”时，系统更可能召回第 2 段，而不是只看有没有“向量查询”四个字逐字出现。

这也是它和普通关键词检索最关键的区别。

## 适用场景与不适用场景

### 适合用 Embedding + 向量检索的场景

- 企业知识问答：文档多、表达方式多样，但问题本质围绕已有资料。
- 相似问题推荐：例如工单归类、FAQ 相似问匹配、历史案例召回。
- 文档片段召回：先找最相关内容，再交给聊天模型生成答案。
- 标签建议与语义搜索：用户描述和标准术语不总是一致。

### 不适合硬上向量检索的场景

- 你的需求本质是精确过滤，例如按订单号、手机号、时间范围查数据。
- 数据量很小，而且字段非常结构化，用 SQL 就能稳定解决。
- 业务要求的是绝对精确匹配，而不是“语义接近即可”。
- 文档质量很差，分段混乱、元数据缺失、内容长期不更新。

一句话概括：

**向量检索擅长解决“怎么从很多文本里找语义最接近的资料”，不擅长替代精确查询和业务规则判断。**

## Spring AI 里应该怎么理解 EmbeddingModel 和 VectorStore

根据 Spring AI 当前官方文档，Embedding 生成由 `EmbeddingModel` 负责，向量检索由 `VectorStore` 负责，应用层通常再配合 `ChatClient` 形成完整问答链路。

对 Java / Spring Boot 团队来说，推荐先把职责分开看：

```text
文档导入服务
  -> 负责切分文档
  -> 负责写入 VectorStore

检索服务
  -> 负责按用户问题做 similarity search

问答服务
  -> 负责把检索结果拼进提示词
  -> 负责调用 ChatClient 生成最终回答
```

这样做的好处是：

- Embedding 入库和聊天回答解耦；
- 检索效果不好时，排查范围更清楚；
- 以后更换底层向量存储时，对业务层影响更小。

## 工程落地思路

下面给一个适合初学者理解的最小落地方案：

```text
业务文档
-> 按段切分
-> EmbeddingModel 生成向量
-> VectorStore 入库（PGvector）

用户提问
-> EmbeddingModel 生成查询向量
-> VectorStore 相似度检索
-> 取回最相关的若干文档片段
-> ChatClient 组织答案
```

### 第一步：准备依赖

下面示例强调的是结构，而不是把某个版本号写死。实际项目请以你当前使用的 Spring AI 官方 BOM 与 Starter 名称为准。

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-vector-store-pgvector</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-jdbc</artifactId>
    </dependency>
    <dependency>
        <groupId>org.postgresql</groupId>
        <artifactId>postgresql</artifactId>
    </dependency>
</dependencies>
```

这里要特别注意两点：

- Spring AI 的 Starter 命名、自动配置细节、属性名会随版本演进，必须回到当前官方文档核对。
- 底层 Embedding 模型的名字、默认维度和可配置项，也要以你实际使用的模型提供方文档为准。

### 第二步：准备配置

一个适合入门理解的配置思路如下：

```yaml
spring:
  datasource:
    url: jdbc:postgresql://localhost:5432/llcode_ai
    username: postgres
    password: your-password
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      embedding:
        options:
          model: text-embedding-3-small
    vectorstore:
      pgvector:
        initialize-schema: true
```

这里的重点不是把配置背下来，而是理解三个事实：

1. `EmbeddingModel` 和 `ChatModel` 可以不是同一个模型能力入口。
2. 向量表结构初始化策略要看 Spring AI 当前版本文档，不要凭旧博客照抄。
3. 真实项目里，数据库连接、API Key、模型名都应该通过环境变量或配置中心管理。

### 第三步：写一个文档入库服务

下面示例演示“把文本片段写入向量库”这件事应该如何组织。

```java
package com.llcoding.blog.ai.embedding;

import java.util.List;

import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.stereotype.Service;

/**
 * 知识文档入库服务。
 * <p>
 * 该服务负责把业务文档片段写入向量存储，便于后续做相似度检索。
 * 这里有意把“入库”和“问答”拆开，避免职责混杂。
 * </p>
 */
@Service
public class KnowledgeIngestionService {

    private final VectorStore vectorStore;

    /**
     * 构造知识文档入库服务。
     *
     * @param vectorStore Spring AI 提供的向量存储抽象
     */
    public KnowledgeIngestionService(VectorStore vectorStore) {
        this.vectorStore = vectorStore;
    }

    /**
     * 批量写入知识片段。
     *
     * @param chunks 已经完成切分的文档片段列表
     */
    public void ingest(List<KnowledgeChunk> chunks) {
        List<Document> documents = chunks.stream()
            .map(chunk -> new Document(
                chunk.content(),
                chunk.metadata()))
            .toList();

        // 向量生成通常由底层 EmbeddingModel 自动参与，不需要业务层手工拼接向量。
        vectorStore.add(documents);
    }
}
```

对应的数据对象可以很简单：

```java
package com.llcoding.blog.ai.embedding;

import java.util.Map;

/**
 * 知识片段对象。
 *
 * @param content 文档片段正文
 * @param metadata 片段元数据，例如来源、租户、分类、标题等
 */
public record KnowledgeChunk(String content, Map<String, Object> metadata) {
}
```

这个阶段最容易犯的错，是把整篇大文档原样丢进去，不做切分。这样通常会带来两个后果：

- 检索命中的是“大段混合信息”，不够聚焦；
- 后续塞给聊天模型的上下文太长，成本和噪声都会上升。

### 第四步：写一个检索服务

```java
package com.llcoding.blog.ai.embedding;

import java.util.List;

import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.SearchRequest;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.stereotype.Service;

/**
 * 知识检索服务。
 * <p>
 * 该服务负责根据用户问题执行相似度检索，并返回最相关的文档片段。
 * </p>
 */
@Service
public class KnowledgeRetrievalService {

    private final VectorStore vectorStore;

    /**
     * 构造知识检索服务。
     *
     * @param vectorStore Spring AI 提供的向量存储抽象
     */
    public KnowledgeRetrievalService(VectorStore vectorStore) {
        this.vectorStore = vectorStore;
    }

    /**
     * 检索与问题语义最相关的知识片段。
     *
     * @param question 用户问题
     * @return 相似度较高的文档片段列表
     */
    public List<Document> retrieve(String question) {
        SearchRequest request = SearchRequest.builder()
            .query(question)
            .topK(4)
            .similarityThreshold(0.75d)
            .build();

        return vectorStore.similaritySearch(request);
    }
}
```

这里最值得初学者注意的是两个参数：

- `topK`：取回几条最相近的结果，不是越多越好。
- `similarityThreshold`：相似度阈值，过低会引入噪声，过高又可能查不到结果。

这两个值没有放之四海而皆准的标准答案，必须结合你的文档质量、分段方式和实际问法调试。

### 第五步：把检索结果交给 ChatClient

```java
package com.llcoding.blog.ai.embedding;

import java.util.List;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.document.Document;
import org.springframework.stereotype.Service;

/**
 * 基于检索结果的问答服务。
 * <p>
 * 该服务负责先检索资料，再要求模型基于资料回答，
 * 而不是让模型脱离依据自由发挥。
 * </p>
 */
@Service
public class KnowledgeQaService {

    private final ChatClient chatClient;
    private final KnowledgeRetrievalService knowledgeRetrievalService;

    /**
     * 构造问答服务。
     *
     * @param chatClientBuilder Spring AI 提供的 ChatClient 构造器
     * @param knowledgeRetrievalService 知识检索服务
     */
    public KnowledgeQaService(ChatClient.Builder chatClientBuilder,
                              KnowledgeRetrievalService knowledgeRetrievalService) {
        this.chatClient = chatClientBuilder.build();
        this.knowledgeRetrievalService = knowledgeRetrievalService;
    }

    /**
     * 基于检索到的资料回答用户问题。
     *
     * @param question 用户问题
     * @return 问答结果
     */
    public String answer(String question) {
        List<Document> documents = knowledgeRetrievalService.retrieve(question);
        String context = documents.stream()
            .map(Document::getText)
            .reduce((left, right) -> left + "\n\n---\n\n" + right)
            .orElse("");

        return chatClient.prompt()
            .system("""
                你是一个面向 Java 和 Spring Boot 初学者的知识问答助手。
                你必须优先基于提供的资料回答问题。
                如果资料不足以支持结论，请明确说明“当前资料不足以确认”，不要把猜测写成确定答案。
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
}
```

这段代码最重要的不是 API 调用本身，而是一个工程原则：

**向量检索负责“找依据”，聊天模型负责“组织答案”，两者不要混成一个黑盒概念。**

## PGvector 落地时最容易踩的坑

### 1. 向量维度不一致

这是最常见、也最容易把人卡住的问题之一。

不同 Embedding 模型生成的向量维度可能不同。你一旦按某个维度建了表或索引，后面切换模型时就要确认维度是否兼容。否则常见结果是：

- 入库时报错；
- 查询时报错；
- 索引和已有数据不再匹配。

所以不要把“今天试验用的模型”直接默认成“以后永远用的模型”。

### 2. 文档不切分，直接整篇入库

这会让召回结果看起来“有点相关”，但真正给模型可用的信息密度不高。建议至少根据标题、段落、固定分隔符或语义边界做基础切分。

### 3. 元数据缺失，后面没法过滤

如果入库时不保存来源、业务线、租户、文档类型、更新时间等元数据，后面你想做这些事情会很痛苦：

- 只检索当前租户资料；
- 排除过期文档；
- 只查产品文档，不查运维手册；
- 给回答补充“答案来源”。

很多检索问题，根本不是 Embedding 模型不行，而是你的数据组织太粗。

### 4. 检索召回了，就以为答案一定正确

检索到相关片段，只代表“找到了可能相关的依据”，不代表模型一定正确理解了依据，更不代表业务结论一定可直接执行。

高风险场景里，仍然需要：

- 明确引用来源；
- 输出不确定性；
- 保留人工复核；
- 把最终执行业务规则留在程序里，而不是交给模型拍板。

### 5. 过早追求复杂索引调优

PGvector 支持不同索引与距离策略，但对很多刚起步的 Spring Boot 项目来说，第一阶段更重要的是先回答这些问题：

- 你的切分方式对不对？
- 你的文档是不是干净、最新、可过滤？
- 你的问题样本是否覆盖真实用户问法？
- `topK` 和阈值是否经过验证？

如果这些基础工作没做，再复杂的索引策略通常也救不了召回质量。

## 实践建议

如果你准备在 Spring Boot 项目里正式引入 Embedding 和向量检索，我建议按下面顺序推进：

1. 先挑一个“答案本来就在文档里”的场景，而不是一上来做全能 AI 助手。
2. 先把文档切分、元数据、入库流程做干净，再谈召回调优。
3. 先让检索结果可观察，例如记录命中了哪些片段、分数大概如何、是否命中过期内容。
4. 先把“资料不足时要明确说不知道”写进提示词，再谈回答体验优化。
5. 只有在 PGvector 已经出现明显瓶颈时，再评估是否迁移到更专门的向量数据库。

对 Java 团队来说，一个很务实的目标不是“马上做出最强 RAG”，而是先做到下面这句话：

> 用户问题进来后，系统能稳定召回几段最相关的内部资料，并明确基于这些资料回答。

做到这一步，你的 AI 应用就已经从“会聊天”进入“会查资料并尽量有依据地回答”了。

## 总结

Embedding、向量检索和 PGvector 并不是只属于“高级 AI 架构”的东西。对很多 Spring Boot 项目来说，它们恰恰是最适合尽早补上的基础能力，因为它们直接决定了系统能不能把“已有资料”真正利用起来。

你只要先抓住这几个关键点，就不容易走偏：

- Embedding 负责把文本变成可比较语义距离的向量；
- VectorStore 负责存储和检索这些向量；
- PGvector 适合很多 Java 团队先用 PostgreSQL 跑通第一版；
- 检索不是为了替代业务规则，而是为了给模型提供更可靠的依据；
- 召回质量往往先取决于文档切分、元数据和评估方式，而不只是模型名字。

如果你已经写过第一个 Spring AI `ChatClient` 示例，那么下一步非常值得补上的能力之一，就是把“只会直接问模型”升级成“先找资料，再回答问题”。而这一步的起点，通常就是理解 Embedding 和向量检索。

## 参考资料

- [Spring AI Reference 1.1.7: Embedding Models](https://docs.spring.io/spring-ai/reference/api/embeddings.html)
- [Spring AI Reference 1.1.7: Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Spring AI Reference 1.1.7: PGvector](https://docs.spring.io/spring-ai/reference/api/vectordbs/pgvector.html)
- [Spring AI Reference 1.1.7: Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [OpenAI Docs: Embeddings](https://platform.openai.com/docs/guides/embeddings)
- [pgvector Official Repository](https://github.com/pgvector/pgvector)
