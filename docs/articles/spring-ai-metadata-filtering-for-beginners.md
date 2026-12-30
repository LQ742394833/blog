---
title: Spring AI Metadata Filter 入门：RAG 不是只做相似度检索，还要先把范围查对
description: 面向有 Java 和 Spring Boot 基础、但 AI 工程经验较少的读者，系统讲清 Spring AI 元数据过滤的作用、适用边界、代码写法、常见坑与工程实践。
date: 2026-07-06
tags:
  - Spring AI
  - RAG
  - Metadata Filter
  - Java
  - Spring Boot
category: RAG 与知识库检索
domain: rag-retrieval
level: L1-入门
articleType: guide
---

# Spring AI Metadata Filter 入门：RAG 不是只做相似度检索，还要先把范围查对

很多刚接触 RAG 的 Java 团队，一开始都会把注意力放在两个词上：

- Embedding
- 向量相似度检索

这当然没错，但真实项目里，RAG 答得不稳，常常不是因为“没检索到相似内容”，而是因为：

- 检到了别的租户的数据
- 检到了过期制度
- 检到了错误产品线的知识库
- 检到了测试环境留下的脏文档
- 检到了本来不该让当前用户看到的资料

也就是说，问题不只是“像不像”，还包括“该不该进候选集”。

这正是 **Metadata Filter（元数据过滤）** 的价值所在。

Spring AI 官方文档一直把它作为 `VectorStore` 的可移植能力之一：你不仅可以做相似度检索，还可以像写 SQL `where` 条件一样，对文档元数据做过滤，再把结果交给模型使用。

本文会重点讲清楚：

- 它到底解决什么问题
- 为什么对 Java / Spring Boot 的企业应用特别重要
- 什么场景应该用，什么场景不要滥用
- 在 Spring AI 里怎么写
- 和 `topK`、`similarityThreshold` 的关系是什么
- 常见坑和工程建议有哪些

## 背景与问题

先看一个最常见的 RAG 检索写法：

```java
List<Document> documents = vectorStore.similaritySearch(
        SearchRequest.builder()
                .query("合同审批超时后怎么处理")
                .topK(5)
                .build());
```

这段代码能跑，也能查出“相似”文档。  
但它有一个默认前提：

> 向量库里所有文档，都是当前问题“可以参与检索”的候选集。

这个前提在 Demo 里通常成立，在企业项目里却经常不成立。

例如一个知识库系统，文档可能天然带着这些业务维度：

- `tenantId`
- `department`
- `docType`
- `publishStatus`
- `effectiveFrom`
- `effectiveTo`
- `productLine`
- `securityLevel`

如果你在检索前不先按这些维度收缩范围，RAG 很容易出现两类问题：

### 1. 答案看起来挺像，但业务上不该被看到

这是最危险的一类。  
因为它不是“检索没命中”，而是“检索命中了不该命中的内容”。

例如：

- A 租户查到了 B 租户文档
- 华东区员工查到了总部内部制度
- 普通员工查到了仅管理员可见的运维预案

### 2. 检索结果混杂，导致模型总结失真

就算没有越权，如果候选文档里混进：

- 历史版本
- 草稿版本
- 测试文档
- 其他业务线资料

模型也很可能“认真读错资料”，最后给出一段看起来通顺、实际上不可靠的回答。

所以对企业 RAG 来说，真正正确的顺序往往是：

1. 先按业务元数据过滤候选范围
2. 再在这个范围内做向量相似度检索
3. 最后把结果交给大模型生成答案

## 先把核心概念讲清楚

## 什么是元数据过滤

向量库里的一个 `Document`，通常不只有正文，还会带一组元数据。

例如：

```java
Document document = new Document(
        "合同审批超过 3 个工作日未处理时，系统会自动升级提醒。",
        Map.of(
                "tenantId", "tenant-a",
                "docType", "process",
                "publishStatus", "published",
                "productLine", "oa",
                "year", 2026));
```

这里的正文会被拿去做 Embedding，参与相似度检索；  
而 `tenantId`、`docType`、`publishStatus`、`year` 这些键值对，就是元数据。

**元数据过滤**，就是在检索时先要求：

> 只有满足这些元数据条件的文档，才允许进入相似度比较阶段。

这有点像数据库查询里的：

```sql
WHERE tenant_id = 'tenant-a'
  AND publish_status = 'published'
  AND product_line = 'oa'
```

只是这里过滤的对象不是关系表记录，而是向量库中的文档元数据。

## 它和相似度检索是什么关系

很多初学者容易把两者混成一个概念。

可以这样理解：

- **相似度检索**解决“内容像不像”
- **元数据过滤**解决“这份文档有没有资格进入候选集”

两者不是替代关系，而是互补关系。

如果只做相似度，不做过滤，就容易把业务边界打穿。  
如果只做过滤，不做相似度，那又退化成了普通条件查询，失去了语义检索的价值。

## Spring AI 里怎么表示过滤条件

Spring AI 官方文档提供了两种方式：

1. 字符串表达式
2. `Filter.Expression` DSL

字符串表达式更像轻量版 SQL 条件，适合快速上手；  
DSL 更适合 Java 工程里做动态拼装、减少手写字符串错误。

官方文档给出的典型字符串示例包括：

- `country == 'BG'`
- `genre == 'drama' && year >= 2020`
- `genre in ['comedy', 'documentary', 'drama']`

这说明 Spring AI 并不是只支持简单等值过滤，而是支持：

- 等于、不等于
- 大于、大于等于、小于、小于等于
- `in`、`not`
- `is null`、`is not null`

但需要注意，官方文档同时明确提醒：**`IS NULL` 和 `IS NOT NULL` 并不是所有向量库实现都支持。**

## 为什么它对 Java / Spring Boot 团队特别重要

Java 后端团队做 AI 项目，通常不是只想做一个“能聊几句”的演示页面，而是要把 AI 接进：

- 内部知识库问答
- 客服助手
- 工单分流
- 规章制度检索
- 合同或标书辅助审查
- 多租户 SaaS 场景

这些场景都天然带着业务约束。

换句话说，Java 团队在 RAG 项目里，真正要治理的不只是“召回率”，还包括：

- 数据隔离
- 权限边界
- 内容时效
- 版本有效性
- 业务线范围

而元数据过滤，就是把这些“业务边界”前置到检索层。

这件事越早做，系统越稳。  
如果你等到模型生成完答案，再在后面补一层“是不是答错范围了”的兜底判断，成本会更高，而且很难彻底补救。

## 适用场景与不适用场景

## 适合使用的场景

### 1. 多租户知识库

只要一个向量库里同时放了多个租户的数据，就应该优先考虑按 `tenantId` 过滤。

### 2. 有发布状态和版本状态的文档库

例如只允许检索：

- 已发布
- 未归档
- 当前生效

而不是把草稿和旧版本一起送进候选集。

### 3. 一个系统里有多个业务域

例如：

- OA
- CRM
- 财务
- 供应链

如果一个问题只该在 OA 文档里检索，就不应该让 CRM 文档一起参与向量召回。

### 4. 需要按角色、部门或区域做边界控制

这是很多企业应用最真实的需求。  
即使今天不做严格权限过滤，至少也应该把“公开资料”和“内部资料”分开。

## 不适合滥用的场景

### 1. Demo 阶段只有几十篇公开文档

如果你就是一个完全公开的小型演示知识库，没有租户、权限、状态、时效这些维度，那没必要为了“显得专业”硬塞一堆过滤条件。

### 2. 元数据设计本身还没想清楚

如果你连文档到底要打哪些标签都没定，就先别急着写复杂过滤表达式。  
先把元数据模型设计稳定下来，否则后面会频繁返工。

### 3. 试图用过滤代替召回优化

过滤能缩小范围，但不能代替：

- 更好的切片策略
- 更合适的 Embedding 模型
- 更合理的 `topK`
- 重排或 rerank

如果检索质量差的根因是切片烂、向量质量差，那过滤并不能救场。

## 工程落地思路

建议按下面的顺序做，而不是一上来就写一长串表达式。

## 第一步：先设计好文档元数据模型

先回答几个业务问题：

1. 哪些字段决定数据隔离边界
2. 哪些字段决定文档是否可见
3. 哪些字段决定文档是否过期
4. 哪些字段只用于分析，不该参与检索过滤

一个实用的经验是：

> 优先把“检索前必须收口”的字段做成元数据，而不是把一切都塞进去。

对很多企业 RAG 项目，第一批最值得落地的元数据通常只有这几类：

- 租户
- 业务线
- 文档类型
- 发布状态
- 生效时间

## 第二步：写入文档时就把元数据补齐

不要等到检索时才发现没有标签可用。  
元数据过滤是否可用，前提是你在入库时已经把元数据写对了。

例如：

```java
package com.llcoding.blog.ai.service;

import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.Map;

/**
 * 知识文档入库服务。
 * <p>
 * 负责将业务文档及其关键元数据写入向量库，
 * 让后续检索不仅能做相似度匹配，还能做业务范围过滤。
 * </p>
 */
@Service
public class KnowledgeIngestionService {

    private final VectorStore vectorStore;

    public KnowledgeIngestionService(VectorStore vectorStore) {
        this.vectorStore = vectorStore;
    }

    /**
     * 写入一篇合同审批制度文档。
     *
     * @param tenantId 租户标识
     */
    public void saveApprovalRule(String tenantId) {
        Document document = new Document(
                "合同审批超过 3 个工作日未处理时，系统会自动升级提醒直属主管。",
                Map.of(
                        "tenantId", tenantId,
                        "docType", "process",
                        "publishStatus", "published",
                        "productLine", "oa",
                        "year", 2026
                )
        );

        // MAIN: 检索过滤是否可靠，前提是入库阶段就把关键元数据写完整。
        this.vectorStore.add(List.of(document));
    }
}
```

## 第三步：检索时把过滤放进 `SearchRequest`

最直接的写法是字符串表达式：

```java
package com.llcoding.blog.ai.service;

import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.SearchRequest;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.stereotype.Service;

import java.util.List;

/**
 * 知识检索服务。
 * <p>
 * 负责在正确的业务范围内执行向量检索，避免无关或越界文档进入候选集。
 * </p>
 */
@Service
public class KnowledgeSearchService {

    private final VectorStore vectorStore;

    public KnowledgeSearchService(VectorStore vectorStore) {
        this.vectorStore = vectorStore;
    }

    /**
     * 按租户和业务线检索知识文档。
     *
     * @param tenantId 当前租户
     * @param question 用户问题
     * @return 检索到的候选文档
     */
    public List<Document> search(String tenantId, String question) {
        return this.vectorStore.similaritySearch(
                SearchRequest.builder()
                        .query(question)
                        .topK(6)
                        .similarityThreshold(0.75d)
                        // MAIN: 先按业务范围过滤，再做语义相似度检索。
                        .filterExpression("tenantId == '" + tenantId + "' && publishStatus == 'published' && productLine == 'oa'")
                        .build()
        );
    }
}
```

从官方文档可知，`SearchRequest` 里几个关键参数的职责分别是：

- `query`：用户问题
- `topK`：最多返回多少条候选结果
- `similarityThreshold`：相似度阈值，范围是 `0` 到 `1`
- `filterExpression`：元数据过滤条件

这几个参数应该一起调，而不是只盯着某一个。

## 第四步：复杂动态条件优先用 DSL

上面的字符串示例便于理解，但在真实项目里，如果过滤条件需要动态拼装，DSL 通常更稳。

```java
package com.llcoding.blog.ai.service;

import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.SearchRequest;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.ai.vectorstore.filter.FilterExpressionBuilder;
import org.springframework.stereotype.Service;

import java.util.List;

/**
 * 带动态过滤条件的知识检索服务。
 */
@Service
public class DynamicKnowledgeSearchService {

    private final VectorStore vectorStore;

    public DynamicKnowledgeSearchService(VectorStore vectorStore) {
        this.vectorStore = vectorStore;
    }

    /**
     * 执行动态检索。
     *
     * @param tenantId 当前租户
     * @param question 用户问题
     * @param year 文档年份下限
     * @return 检索结果
     */
    public List<Document> search(String tenantId, String question, int year) {
        FilterExpressionBuilder builder = new FilterExpressionBuilder();

        return this.vectorStore.similaritySearch(
                SearchRequest.builder()
                        .query(question)
                        .topK(6)
                        .similarityThreshold(0.75d)
                        .filterExpression(
                                builder.and(
                                        builder.eq("tenantId", tenantId),
                                        builder.eq("publishStatus", "published"),
                                        builder.eq("productLine", "oa"),
                                        builder.gte("year", year)
                                ).build()
                        )
                        .build()
        );
    }
}
```

这种写法的好处是：

- 更适合程序化拼接条件
- 少一些引号和转义错误
- 更容易按条件分支动态组合

如果你的条件比较复杂，或者要和用户权限、组织范围、数据域配置联动，建议优先用 DSL。

## 在 RAG Advisor 里怎么用

如果你不是手动先检索文档再拼 Prompt，而是使用 Spring AI 官方提供的 `QuestionAnswerAdvisor`，也可以直接传入带过滤条件的 `SearchRequest`。

```java
package com.llcoding.blog.ai.config;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.rag.advisor.QuestionAnswerAdvisor;
import org.springframework.ai.vectorstore.SearchRequest;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * RAG 聊天客户端配置。
 * <p>
 * 负责为通用问答链路配置默认的知识检索策略。
 * </p>
 */
@Configuration
public class RagChatClientConfig {

    /**
     * 创建带 RAG 顾问的聊天客户端。
     *
     * @param chatModel 聊天模型
     * @param vectorStore 向量库
     * @return 聊天客户端
     */
    @Bean
    public ChatClient ragChatClient(ChatModel chatModel, VectorStore vectorStore) {
        QuestionAnswerAdvisor advisor = QuestionAnswerAdvisor.builder(vectorStore)
                .searchRequest(SearchRequest.builder()
                        .topK(6)
                        .similarityThreshold(0.75d)
                        .filterExpression("publishStatus == 'published' && productLine == 'oa'")
                        .build())
                .build();

        return ChatClient.builder(chatModel)
                .defaultAdvisors(advisor)
                .build();
    }
}
```

Spring AI 官方 RAG 文档还提到一个很实用的点：  
你可以通过 `QuestionAnswerAdvisor.FILTER_EXPRESSION` 在运行时动态覆盖过滤条件。

这特别适合：

- 当前用户所属租户不同
- 当前页面切换了业务线
- 同一套问答接口要按场景切换知识范围

## 配置示例

如果你用的是 PGvector，至少要先把向量库 Starter 和必要配置补齐。根据 Spring AI 官方 PGvector 文档，`initialize-schema` 默认是 `false`，需要显式开启。

```yaml
spring:
  datasource:
    url: jdbc:postgresql://localhost:5432/llcoding_ai
    username: postgres
    password: postgres
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      embedding:
        options:
          model: text-embedding-3-small
    vectorstore:
      pgvector:
        initialize-schema: true
        dimensions: 1536
        schema-name: public
        table-name: vector_store
```

这里有两个容易忽略的点：

1. `initialize-schema` 默认不是自动初始化
2. `dimensions` 如果手工指定，就要和当前 `EmbeddingModel` 维度一致

## 常见坑

## 1. 以为有 RAG 就天然有数据隔离

不是。

RAG 只负责“检索并补充上下文”，不会自动理解你的租户、权限和业务边界。  
如果你没有显式加过滤条件，默认就是“全库范围内找相似内容”。

## 2. 把所有业务规则都塞进过滤表达式

过滤适合做**检索前收口**，不适合承载整个权限系统。  
例如一些特别复杂的组织层级授权，最好先在业务层算出允许范围，再把结果折算成相对清晰的过滤条件。

不要把表达式写成一个难以维护的“权限脚本引擎”。

## 3. 只写过滤，不调 `topK` 和阈值

过滤不是万能开关。  
如果你把范围收得很窄，但：

- `topK` 太小
- `similarityThreshold` 太高

那么还是可能查不到足够候选文档。

尤其当知识库规模不大时，阈值过高经常会把本来能用的资料也筛掉。

## 4. 误以为所有向量库都完整支持同一套过滤语义

Spring AI 提供的是**可移植的过滤 API**，这是很大的工程价值。  
但官方文档也明确给了边界：

- 某些能力并非所有实现都支持
- 有些向量库同时支持自己的原生过滤表达式

例如 Milvus 文档就说明了：如果你同时设置了原生 `nativeExpression` 和通用 `filterExpression`，会以前者为准。

这意味着：

> 可移植 API 很适合做通用工程基线，但你仍然要验证当前向量库实现的实际行为。

## 5. 忘了在入库阶段统一元数据类型

例如同一个 `year` 字段：

- 有的文档写成数字 `2026`
- 有的文档写成字符串 `"2026"`

那后面做 `>=` 这类比较时，就容易出现语义不一致或实现兼容问题。

对企业项目来说，元数据建模必须尽早标准化。

## 实践建议

## 1. 把元数据过滤当成企业 RAG 的基础能力，而不是高级可选项

只要你的知识库不是完全公开、完全单一的数据集，就应该尽早考虑过滤设计。

## 2. 第一优先级先做“范围正确”，再追求“答案华丽”

对企业问答来说：

- 答得一般但范围正确
- 比答得流畅却引用错文档

更可接受。

## 3. 先从 3 到 5 个关键元数据字段开始

不建议第一天就建几十个过滤字段。  
先抓住最有价值的几个：

- 租户
- 状态
- 业务线
- 文档类型
- 生效年份或版本

## 4. 字符串表达式适合静态规则，DSL 适合动态规则

如果条件基本固定，字符串写起来更直接。  
如果要按用户上下文、接口参数、权限范围动态组合，DSL 更稳、更适合维护。

## 5. 用集成测试验证过滤是否真的生效

不要只看“代码写上去了”。  
至少要验证：

- 不同租户是否真的互相隔离
- 草稿文档是否真的不会被召回
- 过期文档是否真的被排除
- 更换向量库实现后过滤语义是否仍然一致

## 总结

Spring AI 的 Metadata Filter，本质上是在告诉你：

> RAG 不是把所有文档都丢进向量库后，直接按相似度“盲搜”。

真正能落地到企业系统的 RAG，通常都要先回答这个问题：

> 当前这个用户、这个场景、这个业务问题，哪些文档有资格参与检索？

如果这个问题没答清楚，后面的 Embedding、重排、Prompt 优化，很容易都建立在错误候选集上。

一句话总结：

> **相似度负责找“像”的内容，元数据过滤负责先把“不该进来”的内容挡在门外。**

对有 Java / Spring Boot 基础、刚开始做 AI 工程的同学来说，这是比“换一个更强模型”更早该掌握的一步。

## 参考资料

- [Spring AI 官方文档：Introduction](https://docs.spring.io/spring-ai/reference/index.html)
- [Spring AI 官方文档：Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Spring AI 官方文档：Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [Spring AI 官方文档：PGvector](https://docs.spring.io/spring-ai/reference/api/vectordbs/pgvector.html)
- [Spring AI 官方文档：Milvus](https://docs.spring.io/spring-ai/reference/api/vectordbs/milvus.html)
