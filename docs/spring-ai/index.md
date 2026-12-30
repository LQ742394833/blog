---
title: SpringAI 菜鸟教程
description: 面向初学者的 Spring AI 入门专题，从环境准备到 ChatClient、Prompt 模板和 RAG 基础。
date: 2026-05-21
tags:
  - Spring AI
  - Java
  - AI 应用
category: SpringAI 教程
column: SpringAI 知识技术专栏
section: 菜鸟教程
breadcrumb:
  - 技术专栏
  - SpringAI 知识技术专栏
  - 菜鸟教程
---

# SpringAI 菜鸟教程

这个专题面向刚开始接触 Spring AI 的 Java 开发者。它不假设你已经熟悉大模型工程，只要求你会写 Spring Boot 接口、会读 Maven 配置，并能准备一个 OpenAI 或 OpenAI 兼容服务的 API Key。

教程目标不是堆概念，而是按一条可运行路线推进：

```text
理解 Spring AI 定位
  -> 搭建 Spring Boot 项目
  -> 跑通 ChatClient 问答接口
  -> 选择和使用多模态模型
  -> 理解向量模型和语义相似度
  -> 学会提示词工程和结构化输出
  -> 让模型通过 Function Calling 调用业务方法
  -> 使用 VectorStore + Advisor 做 RAG 增强检索
  -> 排查配置、模型、依赖和检索问题
```

## 阅读路径

1. [Spring AI 是什么](/spring-ai/01-intro)：先理解 Spring AI 解决什么问题，以及 ChatModel、ChatClient、Advisor、VectorStore 的关系。
2. [Spring Boot 项目搭建](/spring-ai/02-quick-start)：从 Spring Initializr、Maven、BOM、`application.yml` 到第一个连通性接口。
3. [第一个 ChatClient 示例](/spring-ai/03-chat-client)：用 GET、POST、Service 分层、结构化输出、流式输出掌握最常用调用方式。
4. [多模态模型选择和使用](/spring-ai/04-multimodal-models)：学习文本 + 图片输入、模型选择、文件上传和典型场景。
5. [向量模型的使用](/spring-ai/05-embedding-models)：理解 Embedding、语义相似度、批量向量化和向量模型配置。
6. [提示词工程](/spring-ai/04-prompt-template)：学习 system/user 分工、模板变量、结构化返回、JSON 冲突处理和安全边界。
7. [Function Calling](/spring-ai/05-function-calling)：让模型按需调用 Java 方法，完成查库存、算价格、查订单等业务动作。
8. [RAG 增强检索](/spring-ai/05-rag-basic)：把私有文档写入向量库，使用 `QuestionAnswerAdvisor` 做知识库问答。
9. [常见错误与排查](/spring-ai/06-troubleshooting)：按 API Key、base-url、模型名、依赖、RAG 检索、Prompt 质量逐层排查。

## 多级专栏入口

本教程已归入 `SpringAI 知识技术专栏`：

- [SpringAI 知识技术专栏](/columns/spring-ai/)
- [AI学习 分类](/columns/spring-ai/ai-learning/)
- [AI学习路线：从概念到应用](/columns/spring-ai/ai-learning/ai-learning-roadmap)

## 学习阶段建议

### 第一阶段：先跑通

只做三件事：

- 创建 Spring Boot 项目。
- 配好 OpenAI 或 OpenAI 兼容模型。
- 调通 `/ai/health` 和 `/ai/chat`。

这一阶段不要急着做 RAG、工具调用和复杂 Prompt。先确认模型服务、网络、依赖版本没有问题。

### 第二阶段：把输出变稳定

重点学习：

- `system` 和 `user` 消息如何分工。
- Prompt 模板变量怎么写。
- 如何让模型返回 Java 对象。
- temperature、模型选择和输出格式如何影响稳定性。

这一阶段的目标是：同样的问题多次调用，输出结构不要飘得太厉害。

### 第三阶段：理解更多模型能力

这一阶段先学习多模态模型和向量模型。

多模态模型解决“模型能看图、理解图片内容”的问题，例如截图分析、票据识别、图片说明、界面走查。

向量模型解决“把文本变成可计算的语义向量”的问题，是语义搜索、相似推荐、聚类和 RAG 的基础。

### 第四阶段：让模型连接业务系统

重点学习 Function Calling。模型本身不会查你的数据库，也不会知道实时库存、订单状态、优惠规则。Function Calling 的作用是让模型“决定何时调用工具”，Java 方法负责真正执行。

适合练习的工具：

- 查询商品库存。
- 计算订单优惠。
- 查询课程信息。
- 查询用户积分。
- 返回当前服务器时间。

### 第五阶段：接入私有知识库

重点学习 RAG。把 Markdown、PDF、产品文档、接口文档切分成片段，写入向量数据库。用户提问时先检索相关片段，再把片段交给模型回答。

这一阶段先用 `SimpleVectorStore` 验证流程，后续再换成 PgVector、Milvus、Qdrant、Elasticsearch、Redis 等生产级方案。

## 学完能做什么

- 在 Spring Boot 项目中接入大模型。
- 使用 `ChatClient` 发送用户问题并获取回答。
- 返回字符串、结构化对象、流式文本和包含元数据的响应。
- 使用多模态模型分析图片。
- 使用向量模型计算语义相似度。
- 用系统提示词和 Prompt 模板控制输出风格。
- 用 Function Calling 让模型调用 Java 业务方法。
- 理解 `VectorStore`、`Document`、`QuestionAnswerAdvisor` 在 RAG 中的位置。
- 排查 API Key、模型名、网络和依赖版本问题。

## 示例项目约定

后续代码默认使用：

- Java 17+
- Spring Boot 3.4.x 或 3.5.x
- Spring AI 1.1.6
- Maven
- OpenAI 或 OpenAI 兼容接口

包名示例统一使用：

```text
com.llcode.springai
```

你可以换成自己的包名，只要 Controller、Service 和启动类在同一个 Spring Boot 扫描范围内即可。

## 学完之后去哪里（进阶延伸）

跑通以上 01 → 09 基础主线后，可以按业务方向直接进入 [技术文章库](/articles/) 对应的 L2 实战与 L3 进阶专题：

- **深入知识库检索**：[RAG 与知识库检索（40 篇）](/articles/?domain=rag-retrieval)（混合检索、重排、GraphRAG、权限隔离与评测）
- **构建多步任务智能体**：[Agent 架构与编排（50 篇）](/articles/?domain=agent-architecture)（LangGraph4j、Koog、Temporal/Restate、持久化记忆）
- **连接外部系统与协议**：[MCP 与 A2A 协议生态（39 篇）](/articles/?domain=mcp-a2a-protocols) · [工具调用与执行边界（36 篇）](/articles/?domain=tool-calling-execution)
- **面向生产上线**：[安全、权限与合规治理（33 篇）](/articles/?domain=security-governance) · [可观测性、评测与生产运维（46 篇）](/articles/?domain=observability-eval-ops)

## 官方资料

- [Spring AI Reference](https://docs.spring.io/spring-ai/reference/)
- [ChatClient API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [OpenAI Chat](https://docs.spring.io/spring-ai/reference/api/chat/openai-chat.html)
- [Multimodality API](https://docs.spring.io/spring-ai/reference/api/multimodality.html)
- [Embeddings Model API](https://docs.spring.io/spring-ai/reference/api/embeddings.html)
- [OpenAI Embeddings](https://docs.spring.io/spring-ai/reference/api/embeddings/openai-embeddings.html)
- [Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
