---
title: RAG 增强检索
description: SpringAI 知识技术专栏下的 RAG 分类，整理文档切分、向量化、VectorStore、QuestionAnswerAdvisor 和知识库问答。
date: 2026-05-21
tags:
  - RAG
  - VectorStore
  - Spring AI
category: SpringAI 知识技术专栏/专题深化/RAG 增强检索
---

# RAG 增强检索

RAG 的目标不是让模型“记住所有知识”，而是让模型在回答前先检索相关资料，再基于资料回答。它是企业知识库问答、文档助手、制度问答、产品手册问答最常见的技术路线。

它承接 `SpringAI 菜鸟教程` 中的入门章节：

- [向量模型的使用](/spring-ai/05-embedding-models)
- [RAG 增强检索](/spring-ai/05-rag-basic)

## 和菜鸟教程的关系

- 菜鸟教程：先讲 Embedding、SimpleVectorStore、QuestionAnswerAdvisor 和最小知识库问答。
- RAG 增强检索分类：继续沉淀文档入库、切分策略、向量库选型、召回评估、权限过滤和生产知识库架构。

## RAG 的基本链路

```text
文档
  -> 清洗
  -> 切分
  -> 向量化
  -> 存入 VectorStore

用户问题
  -> 向量化
  -> 检索相关片段
  -> 拼入 Prompt
  -> Chat Model 生成回答
```

RAG 的质量通常取决于检索，不只取决于模型。

## 文档入库示例

```java
List<Document> documents = List.of(
    new Document("""
        LLCode 博客使用 VitePress 构建，内容使用 Markdown 维护。
        """, Map.of("source", "blog", "type", "site")),
    new Document("""
        SpringAI 菜鸟教程包含 ChatClient、Prompt、Function Calling 和 RAG。
        """, Map.of("source", "course", "type", "spring-ai"))
);

vectorStore.add(documents);
```

文档必须带 metadata，后面做过滤、权限、版本控制都会用到。

## 检索示例

```java
SearchRequest request = SearchRequest.builder()
    .query("LLCode 博客用什么工具构建？")
    .topK(3)
    .similarityThreshold(0.5)
    .build();

List<Document> results = vectorStore.similaritySearch(request);
```

`topK` 和 `similarityThreshold` 需要根据真实数据调整：

- `topK` 太小：可能漏掉关键资料。
- `topK` 太大：上下文变长，模型容易被干扰。
- 阈值太高：检索不到。
- 阈值太低：无关内容混进来。

## QuestionAnswerAdvisor 示例

```java
QuestionAnswerAdvisor advisor = QuestionAnswerAdvisor.builder(vectorStore)
    .searchRequest(SearchRequest.builder()
        .topK(3)
        .similarityThreshold(0.5)
        .build())
    .build();

String answer = chatClient.prompt()
    .system("""
        你是知识库问答助手。
        请只基于检索到的资料回答。
        如果资料中没有答案，请回答“资料中没有找到相关信息”。
        """)
    .advisors(advisor)
    .user(question)
    .call()
    .content();
```

## 文档切分策略

切分是 RAG 的核心工程问题。

建议：

- 每个片段只表达一个主题。
- 片段不要太长，避免混入多个主题。
- 片段不要太短，避免语义不完整。
- 保留标题、层级、来源、版本。
- 表格、代码、FAQ 可以单独处理。

一个实用的片段结构：

```text
标题：Spring AI ChatClient
来源：spring-ai/03-chat-client.md
段落：ChatClient 是 Spring AI 里最常用的聊天调用入口...
```

## 权限过滤

企业知识库经常涉及权限：

- 不同部门看到不同文档。
- 未发布文档不能被检索。
- 用户只能检索自己租户的数据。

metadata 示例：

```java
Map.of(
    "tenantId", "t-001",
    "department", "rd",
    "published", true,
    "version", "2026-05"
)
```

检索时按 metadata 过滤，不能只靠 Prompt 限制。

## RAG 评估

至少评估两件事：

- 检索是否命中正确片段。
- 回答是否忠实于片段。

建议准备测试集：

```text
问题：LLCode 博客如何部署？
期望命中文档：deploy-and-maintenance.md
期望答案要点：VitePress、Gitee、Cloudflare Pages
```

如果检索错了，换再强的 Chat Model 也可能答错。

## 常见误区

- 整篇文档直接向量化，不做切分。
- metadata 缺失，后面无法过滤。
- 只调 Prompt，不评估检索质量。
- 相似度阈值照抄，不用真实问题调试。
- 用户权限只写在 Prompt 里。
- 文档更新后没有重新入库。

## 后续深化选题

- Spring AI 实现知识库问答。
- PgVector + Spring AI 搭建企业知识库。
- RAG 文档切分策略。
- RAG 常见问题：检索不到、答非所问、上下文太长。
- 企业 RAG 的权限过滤和版本管理。
