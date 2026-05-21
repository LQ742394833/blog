---
title: RAG 入门
description: 理解 RAG 的基本流程，以及它在 Spring AI 应用中的位置。
date: 2026-05-21
tags:
  - Spring AI
  - RAG
  - 向量数据库
category: SpringAI 教程
---

# RAG 入门

RAG 的全称是 Retrieval-Augmented Generation，意思是检索增强生成。它不是让模型凭记忆回答，而是先查资料，再基于资料生成答案。

前面的 Function Calling 更适合查询实时业务数据，例如订单、库存、价格。RAG 更适合处理文档知识，例如教程、产品手册、FAQ、接口规范。

在企业项目里，RAG 是最常见的 AI 应用形态之一。原因很简单：大模型本身不知道你的内部文档、接口规范、业务制度、产品手册，也不一定知道最新信息。RAG 把这些“外部知识”检索出来，作为上下文交给模型。

## 为什么需要 RAG

大模型有几个天然限制：

- 不知道你的私有业务文档。
- 可能回答过时信息。
- 可能编造看似合理的内容。

RAG 的目标是把回答限制在可检索资料范围内。

## RAG 和普通聊天的区别

普通聊天：

```text
用户问题 -> 大模型 -> 回答
```

RAG：

```text
用户问题 -> 检索相关文档 -> 把文档塞进 Prompt -> 大模型 -> 基于文档回答
```

核心区别是：模型回答前多了一步“查资料”。

## 基本流程

```text
文档 -> 切分 -> Embedding -> 存入向量数据库
用户问题 -> Embedding -> 检索相关片段 -> 拼入 Prompt -> 模型回答
```

## 一个最小场景

假设你有一份公司产品手册，可以这样设计：

1. 把手册按章节切成小段。
2. 对每段文本生成向量。
3. 用户提问时，检索最相关的 3 到 5 段。
4. 把检索结果作为上下文发给模型。
5. 要求模型只基于上下文回答。

## 需要添加的依赖

RAG 示例需要向量存储和 Advisor。为了演示方便，先用内存级的 `SimpleVectorStore`。它只适合测试和示例，不适合生产。

```xml
<dependency>
    <groupId>org.springframework.ai</groupId>
    <artifactId>spring-ai-vector-store</artifactId>
</dependency>

<dependency>
    <groupId>org.springframework.ai</groupId>
    <artifactId>spring-ai-advisors-vector-store</artifactId>
</dependency>
```

如果使用 OpenAI Embedding，还需要在配置里指定 embedding 模型：

```yaml
spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      embedding:
        options:
          model: text-embedding-3-small
```

注册 `SimpleVectorStore`：

```java
package com.llcode.springai.rag;

import org.springframework.ai.embedding.EmbeddingModel;
import org.springframework.ai.vectorstore.SimpleVectorStore;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class VectorStoreConfig {

    @Bean
    VectorStore vectorStore(EmbeddingModel embeddingModel) {
        return SimpleVectorStore.builder(embeddingModel).build();
    }
}
```

## 准备演示文档

创建一个简单的知识库初始化器：

```java
package com.llcode.springai.rag;

import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.boot.CommandLineRunner;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;

@Component
public class KnowledgeBaseInitializer implements CommandLineRunner {

    private final VectorStore vectorStore;

    public KnowledgeBaseInitializer(VectorStore vectorStore) {
        this.vectorStore = vectorStore;
    }

    @Override
    public void run(String... args) {
        List<Document> documents = List.of(
            new Document("""
                LLCode博客 是一个个人技术教程站，主要分享 Java、Spring AI、
                AI 应用工程化、静态博客部署和开发效率工具。
                """, Map.of("type", "site", "source", "about")),
            new Document("""
                LLCode博客 使用 VitePress 构建，文章使用 Markdown 编写，
                图片统一放在 docs/public/images 目录。
                """, Map.of("type", "site", "source", "maintenance")),
            new Document("""
                SpringAI 菜鸟教程的目标是帮助 Java 开发者从零接入大模型，
                学习 ChatClient、Prompt 模板和 RAG 基础。
                """, Map.of("type", "course", "source", "spring-ai"))
        );

        vectorStore.add(documents);
    }
}
```

启动应用时，这几段文本会被向量化并写入 `VectorStore`。

## 手动相似度检索

在接入模型回答前，先验证检索是否有效：

```java
package com.llcode.springai.rag;

import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.SearchRequest;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

@RestController
public class SearchController {

    private final VectorStore vectorStore;

    public SearchController(VectorStore vectorStore) {
        this.vectorStore = vectorStore;
    }

    @GetMapping("/ai/search")
    public List<String> search(@RequestParam String question) {
        SearchRequest request = SearchRequest.builder()
            .query(question)
            .topK(3)
            .similarityThreshold(0.5)
            .build();

        return vectorStore.similaritySearch(request)
            .stream()
            .map(Document::getText)
            .toList();
    }
}
```

请求：

```bash
curl "http://localhost:8080/ai/search?question=LLCode博客使用什么工具构建"
```

如果能返回包含 `VitePress` 的文档片段，说明向量写入和检索已经工作。

## 使用 QuestionAnswerAdvisor

`QuestionAnswerAdvisor` 可以在 ChatClient 调用时自动完成：

```text
用户问题 -> 向量检索 -> 把检索结果追加到上下文 -> 调用模型
```

Service：

```java
package com.llcode.springai.rag;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.vectorstore.QuestionAnswerAdvisor;
import org.springframework.ai.vectorstore.SearchRequest;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.stereotype.Service;

@Service
public class RagService {

    private final ChatClient chatClient;

    public RagService(ChatClient.Builder builder, VectorStore vectorStore) {
        QuestionAnswerAdvisor advisor = QuestionAnswerAdvisor.builder(vectorStore)
            .searchRequest(SearchRequest.builder()
                .topK(3)
                .similarityThreshold(0.5)
                .build())
            .build();

        this.chatClient = builder
            .defaultSystem("""
                你是 LLCode 博客的知识库问答助手。
                请优先根据检索到的资料回答。
                如果资料中没有答案，请明确说“资料中没有找到相关信息”。
                """)
            .defaultAdvisors(advisor)
            .build();
    }

    public String ask(String question) {
        return chatClient.prompt()
            .user(question)
            .call()
            .content();
    }
}
```

Controller：

```java
package com.llcode.springai.rag;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class RagController {

    private final RagService ragService;

    public RagController(RagService ragService) {
        this.ragService = ragService;
    }

    @GetMapping("/ai/rag")
    public String rag(@RequestParam String question) {
        return ragService.ask(question);
    }
}
```

请求：

```bash
curl "http://localhost:8080/ai/rag?question=LLCode博客主要分享什么内容"
```

## 按元数据过滤

文档可以带 metadata。比如上面的文档里有：

```java
Map.of("type", "course", "source", "spring-ai")
```

如果你希望只查询某一类文档，可以在调用时增加过滤条件：

```java
import org.springframework.ai.chat.client.advisor.vectorstore.QuestionAnswerAdvisor;

public String askCourseOnly(String question) {
    return chatClient.prompt()
        .user(question)
        .advisors(advisor -> advisor
            .param(QuestionAnswerAdvisor.FILTER_EXPRESSION, "type == 'course'"))
        .call()
        .content();
}
```

这适合做：

- 只查某个产品线的文档。
- 只查某个版本的文档。
- 只查已审核发布的内容。
- 按用户权限限制可检索范围。

## Prompt 示例

RAG 的 Prompt 一般要明确“只基于资料回答”：

```text
你是产品文档问答助手。
请只根据检索到的资料回答问题。
如果资料中没有答案，请回答“资料中没有找到相关信息”。

问题：
{question}
```

## 入门建议

第一版不要急着接复杂向量库，可以先用少量 Markdown 文档和内存向量库验证流程。确认问答效果后，再替换成持久化向量数据库。

## 生产环境要注意什么

- `SimpleVectorStore` 只适合演示和测试，生产建议使用 PgVector、Milvus、Qdrant、Elasticsearch、Redis、OpenSearch 等持久化方案。
- 文档切分很重要，段落太长会浪费上下文，段落太短会丢失语义。
- metadata 要提前设计好，例如 `source`、`type`、`version`、`tenantId`、`published`。
- 检索结果要设置 `topK` 和 `similarityThreshold`，避免塞入太多无关内容。
- 对回答加约束：资料没有答案时不要编造。
- 对敏感知识库要做权限过滤，不能只依赖 Prompt。

## 小结

RAG 的关键不是“让模型更聪明”，而是“让模型在回答前拿到正确资料”。

入门阶段建议按这个顺序做：

1. 手动准备几段 `Document`。
2. 写入 `VectorStore`。
3. 先用 `similaritySearch()` 验证检索。
4. 再接入 `QuestionAnswerAdvisor`。
5. 最后替换成真实文档和生产向量库。
