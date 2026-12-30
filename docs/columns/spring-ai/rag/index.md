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

<!-- AUTO-ARTICLES:START -->

## 专栏收录文章（共 40 篇）

> 本清单由 `npm run docs:sync` 根据文章 Frontmatter 自动按深度分级生成，无需手工维护。

### L1-入门（7 篇）

- [Spring AI 2.1 自带向量入门](/articles/spring-ai-own-embeddings-for-beginners) `概念入门` · 2026-12-03
- [Spring AI 文本切分入门](/articles/spring-ai-text-splitting-for-beginners) `概念入门` · 2026-07-07
- [Spring AI Metadata Filter 入门](/articles/spring-ai-metadata-filtering-for-beginners) `概念入门` · 2026-07-06
- [Spring AI ETL 文档摄入管道入门](/articles/spring-ai-etl-pipeline-for-beginners) `概念入门` · 2026-07-01
- [OpenAI File Search 入门](/articles/openai-file-search-for-java-beginners) `概念入门` · 2026-06-24
- [Spring AI Embedding 与 PGvector 入门](/articles/spring-ai-embedding-pgvector-for-beginners) `概念入门` · 2026-06-10
- [Spring AI RAG 入门](/articles/spring-ai-rag-for-beginners) `概念入门` · 2026-06-01

### L2-实战（26 篇）

- [Spring AI + Docling 文档解析入门](/articles/spring-ai-docling-document-parsing-for-beginners) `工程实战` · 2026-12-15
- [Spring AI 多语言 RAG 入门](/articles/spring-ai-multilingual-rag-for-beginners) `工程实战` · 2026-11-23
- [Spring AI RAG 元数据增强入门](/articles/spring-ai-rag-metadata-enrichment-for-beginners) `工程实战` · 2026-11-10
- [Spring AI RAG 查询分解入门](/articles/spring-ai-rag-query-decomposition-for-beginners) `工程实战` · 2026-11-09
- [Spring AI RAG 相似度阈值校准入门](/articles/spring-ai-rag-similarity-threshold-calibration-for-beginners) `工程实战` · 2026-11-08
- [Spring AI RAG 上下文压缩入门](/articles/spring-ai-rag-contextual-compression-for-beginners) `工程实战` · 2026-11-06
- [Spring AI RRF 检索融合入门](/articles/spring-ai-rrf-retrieval-fusion-for-beginners) `工程实战` · 2026-11-05
- [Spring AI HyDE 检索入门](/articles/spring-ai-hyde-retrieval-for-beginners) `工程实战` · 2026-11-02
- [Spring AI 父子分块检索入门](/articles/spring-ai-parent-child-retrieval-for-beginners) `工程实战` · 2026-10-20
- [Spring AI 查询路由入门](/articles/spring-ai-query-routing-for-beginners) `工程实战` · 2026-10-19
- [Spring AI 长上下文选型入门](/articles/spring-ai-long-context-vs-rag-for-beginners) `选型对比` · 2026-10-13
- [Spring AI 多模态 RAG 入门](/articles/spring-ai-multimodal-rag-for-beginners) `工程实战` · 2026-10-12
- [Spring AI Agentic RAG 入门](/articles/spring-ai-agentic-rag-for-beginners) `工程实战` · 2026-10-10
- [Spring AI RAG 生成质量评测入门](/articles/spring-ai-rag-generation-evaluation-for-beginners) `工程实战` · 2026-09-14
- [Spring AI 向量数据库选型实战](/articles/spring-ai-vector-store-comparison-pgvector-milvus-qdrant-weaviate-for-beginners) `选型对比` · 2026-09-12
- [Spring AI RAG 检索结果去重入门](/articles/spring-ai-rag-result-deduplication-diversity-for-beginners) `工程实战` · 2026-09-10
- [Spring AI + Testcontainers 向量检索集成测试入门](/articles/spring-ai-pgvector-testcontainers-integration-testing-for-beginners) `工程实战` · 2026-09-09
- [Spring AI Embedding 批量生成与缓存入门](/articles/spring-ai-embedding-batch-cache-for-beginners) `工程实战` · 2026-08-28
- [Spring AI RAG 检索评测入门](/articles/spring-ai-rag-retrieval-evaluation-for-beginners) `工程实战` · 2026-08-27
- [Spring AI RAG 拒答与证据门禁入门](/articles/spring-ai-rag-abstention-evidence-gate-for-beginners) `工程实战` · 2026-08-19
- [Spring AI RAG 引用溯源入门](/articles/spring-ai-rag-citations-for-beginners) `工程实战` · 2026-07-27
- [Spring AI RAG 增量更新入门](/articles/spring-ai-rag-incremental-indexing-for-beginners) `工程实战` · 2026-07-25
- [Spring AI 查询改写与多查询扩展入门](/articles/spring-ai-query-rewrite-and-expansion-for-beginners) `工程实战` · 2026-07-22
- [Spring AI 混合检索入门](/articles/spring-ai-hybrid-search-for-beginners) `工程实战` · 2026-07-21
- [Spring AI RAG 重排入门](/articles/spring-ai-rag-reranking-for-beginners) `工程实战` · 2026-07-04
- [Spring AI 高级 RAG 优化入门](/articles/spring-ai-advanced-rag-for-beginners) `工程实战` · 2026-06-17

### L3-进阶（7 篇）

- [Spring AI RAG 检索延迟预算入门](/articles/spring-ai-rag-retrieval-latency-budget-for-beginners) `进阶治理` · 2026-11-11
- [Spring AI GraphRAG 入门](/articles/spring-ai-graphrag-for-beginners) `进阶治理` · 2026-11-03
- [Spring AI RAG 索引版本治理入门](/articles/spring-ai-rag-index-versioning-for-beginners) `进阶治理` · 2026-11-01
- [Spring AI Embedding 量化降本入门](/articles/spring-ai-embedding-quantization-for-beginners) `进阶治理` · 2026-10-11
- [Spring AI RAG 文档摄入隔离入门](/articles/spring-ai-rag-ingestion-quarantine-for-beginners) `进阶治理` · 2026-08-12
- [Spring AI Embedding 模型迁移入门](/articles/spring-ai-embedding-model-migration-for-beginners) `进阶治理` · 2026-08-10
- [Spring AI RAG 删除一致性入门](/articles/spring-ai-rag-deletion-consistency-for-beginners) `进阶治理` · 2026-08-10

<!-- AUTO-ARTICLES:END -->
