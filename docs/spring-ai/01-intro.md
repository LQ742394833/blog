---
title: Spring AI 是什么
description: 介绍 Spring AI 的定位、适用场景和核心概念。
date: 2026-05-21
tags:
  - Spring AI
  - 入门
category: SpringAI 教程
---

# Spring AI 是什么

Spring AI 是 Spring 生态里用于构建 AI 应用的项目。它把大模型调用、Prompt、Embedding、向量数据库、RAG、工具调用、可观测性等能力封装成 Spring 风格的 API。

如果你已经熟悉 Spring Boot，可以把 Spring AI 理解成“AI 应用开发的 Spring 抽象层”。它并不是一个大模型，也不是一个聊天机器人 UI，而是一组后端开发 API，让 Java 应用可以更稳定地接入不同模型服务。

## 适合解决什么问题

- 在 Java 后端里调用大模型。
- 给已有业务系统增加智能问答、摘要、分类、信息抽取。
- 使用企业内部文档做知识库问答。
- 统一管理模型配置、调用链路和可观测性。

典型场景包括：

- 技术文档问答：让用户基于公司文档、产品手册、代码规范提问。
- 工单辅助：对用户问题进行分类、总结、建议回复。
- 内容生成：生成文章大纲、摘要、标题、代码注释。
- 信息抽取：从自然语言中抽取字段，转换成结构化对象。
- 智能客服：结合会话记忆和知识库回答常见问题。

## 核心概念

- `ChatModel`：聊天模型抽象，负责真正调用模型服务。
- `ChatClient`：更常用的高级调用 API，写法接近 `WebClient` 和 `RestClient`。
- `Prompt`：发送给模型的指令、用户问题和上下文。
- `Message`：Prompt 的组成部分，常见有 system message 和 user message。
- `EmbeddingModel`：把文本转换成向量的模型。
- `VectorStore`：存储和检索向量化文档。
- `Advisor`：在 ChatClient 调用前后增强请求和响应，例如记忆、RAG、安全过滤。
- `RAG`：先检索相关资料，再让模型基于资料回答。

## 最小理解

如果你只想先跑起来，可以记住一条线：

```text
用户问题 -> ChatClient -> 大模型 API -> 文本回答
```

后面的 Prompt 模板和 RAG，都是在这条线的基础上增强上下文和输出质量。

## ChatClient 和 ChatModel 的区别

刚入门时最容易混淆的是 `ChatClient` 和 `ChatModel`。

`ChatModel` 更底层，代表一个具体聊天模型能力。比如 OpenAI、Azure OpenAI、Ollama、Anthropic 都可以提供不同实现。

`ChatClient` 是面向业务代码更友好的门面。它提供链式 API，可以很自然地组合：

- 系统提示词
- 用户输入
- 模板变量
- 模型参数
- Advisor
- 返回值类型

最常见的 Controller 不需要直接操作 `ChatModel`：

```java
@RestController
class DemoController {

    private final ChatClient chatClient;

    DemoController(ChatClient.Builder builder) {
        this.chatClient = builder.build();
    }

    @GetMapping("/ai/ping")
    String ping() {
        return chatClient.prompt()
            .user("请用一句话说明 Spring AI 的作用")
            .call()
            .content();
    }
}
```

## System Message 和 User Message

模型收到的不是一段普通字符串，而是一组消息。

```text
system: 你是一个 Java 技术教程助手，回答要准确、简洁、带示例。
user:   Spring AI 的 ChatClient 是什么？
```

`system` 通常定义角色、边界和输出要求；`user` 通常是用户真实问题。

在代码里可以这样写：

```java
String answer = chatClient.prompt()
    .system("你是 LLCode 博客的 Java 教程助手，回答要先给结论，再给示例。")
    .user("Spring AI 适合用来做什么？")
    .call()
    .content();
```

## Spring AI 的价值

直接用 HTTP Client 调大模型接口当然也可以，但随着项目变复杂，会遇到这些问题：

- 不同模型服务的请求参数不一致。
- Prompt 需要复用、模板化和版本管理。
- 需要记录 token、模型、耗时、异常。
- RAG 需要把检索结果自动塞进上下文。
- 多轮对话需要管理会话记忆。
- 不同模型之间可能需要切换或备用。

Spring AI 的价值就在于把这些重复工作沉淀成 Spring 抽象，让业务代码更关注“我要让 AI 帮我完成什么任务”。
