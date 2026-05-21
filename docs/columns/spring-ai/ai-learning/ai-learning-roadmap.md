---
title: AI学习路线：从概念到应用
description: 面向 Java 开发者的 AI 学习路线，从模型基础、Prompt、向量、Function Calling 到 RAG 应用。
date: 2026-05-21
tags:
  - AI学习
  - 学习路线
  - Spring AI
category: SpringAI 知识技术专栏/AI学习
---

# AI学习路线：从概念到应用

这篇文章属于：

```text
SpringAI 知识技术专栏 -> AI学习 -> AI学习路线：从概念到应用
```

目标读者是 Java 后端开发者。你不需要一开始就理解所有模型原理，但需要知道每种能力解决什么问题，以及在 Spring Boot 项目里怎么落地。

## 第一阶段：理解模型能力

先区分三类常见模型：

| 类型 | 作用 | 示例 |
| --- | --- | --- |
| Chat Model | 生成回答、总结、改写、结构化输出 | GPT-4o、GPT-4.1、DeepSeek、Qwen |
| Multimodal Model | 理解图片、截图、票据、设计稿 | GPT-4o、Gemini、LLaVA |
| Embedding Model | 把文本转成向量，做语义搜索 | text-embedding-3-small |

学习重点不是背模型名，而是理解它们的边界：

- Chat Model 负责回答。
- 多模态模型负责理解图片等非文本输入。
- 向量模型负责相似度计算和检索。

## 第二阶段：跑通 Spring Boot 接入

先搭一个最小 Spring Boot 项目：

```text
Spring Boot
  -> spring-ai-starter-model-openai
  -> application.yml
  -> ChatClient
  -> /ai/chat
```

推荐先完成：

- [Spring Boot 项目搭建](/spring-ai/02-quick-start)
- [第一个 ChatClient 示例](/spring-ai/03-chat-client)

这一步的目标是排除 API Key、base-url、模型名、依赖版本和网络问题。

## 第三阶段：学习提示词工程

模型能回答之后，下一步是让它稳定回答。

重点掌握：

- `system` 和 `user` 如何分工。
- 如何使用模板变量。
- 如何让模型返回结构化对象。
- 如何处理 JSON 和模板变量冲突。
- 如何减少 Prompt 注入风险。

参考：

- [提示词工程](/spring-ai/04-prompt-template)

## 第四阶段：学习 Function Calling

当问题需要实时业务数据时，不能只靠 Prompt。

例如：

```text
用户：我的订单现在是什么状态？
模型：需要调用订单查询工具
工具：queryOrderStatus(orderNo)
模型：根据工具结果回答用户
```

Function Calling 的重点是：

- 用 `@Tool` 暴露业务方法。
- 用 `@ToolParam` 描述参数。
- 通过 `.tools(...)` 按接口开放工具。
- 工具内部必须做权限校验。

参考：

- [Function Calling](/spring-ai/05-function-calling)

## 第五阶段：学习向量和 RAG

RAG 是知识库问答的核心路线：

```text
文档 -> 切分 -> 向量化 -> 存入 VectorStore
问题 -> 向量化 -> 检索相关文档 -> 交给 Chat Model 回答
```

建议先理解向量模型，再进入 RAG：

- [向量模型的使用](/spring-ai/05-embedding-models)
- [RAG 增强检索](/spring-ai/05-rag-basic)

## 第六阶段：做一个完整练习项目

可以做一个 `LLCode 博客问答助手`：

- 输入博客文章 Markdown。
- 切分文章段落。
- 写入向量库。
- 用户提问时检索相关文章片段。
- 使用 ChatClient 生成回答。
- 对“实时信息”使用 Function Calling。

这个项目能同时练到：

- Spring Boot 接口设计。
- ChatClient。
- Prompt 工程。
- Embedding。
- VectorStore。
- RAG。
- Function Calling。

## 小结

推荐学习顺序：

```text
模型能力认知
  -> Spring Boot 接入
  -> ChatClient
  -> 提示词工程
  -> Function Calling
  -> Embedding
  -> RAG
  -> 完整项目
```

按这个顺序学习，可以先获得能跑通的反馈，再逐步理解 AI 应用开发里的核心模块。

在本站中，`SpringAI 菜鸟教程` 负责提供从零开始的可运行路径；`专题深化` 负责继续展开 Prompt、Function Calling、RAG、Agent 和工程化这些独立知识点。
