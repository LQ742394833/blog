---
title: Java AI 应用工程路线
description: 面向 Java 工程师的 AI 应用工程学习路线，从基础认知、Spring AI、Prompt、Tool Calling、RAG 到 Agent 和企业级治理。
date: 2026-05-21
tags:
  - Java
  - AI 应用工程
  - Spring AI
category: SpringAI 知识技术专栏/AI学习
---

# Java AI 应用工程路线

这条路线面向 Java / Spring Boot 开发者。目标不是训练模型，而是把大模型能力可靠地集成到企业系统中。

## 阶段 1：AI 应用基础认知

知识点：

- Java 工程师的 AI 应用定位。
- 大模型、Chat Model、多模态模型、Embedding Model。
- Token、上下文窗口、temperature。
- Prompt、Function Calling、RAG、Agent 的区别。
- 为什么不需要先学模型训练。

建议文章：

- Java 工程师学习 AI 应用开发的正确路线。
- Chat Model、Embedding Model、多模态模型有什么区别。
- Prompt、RAG、Function Calling、Agent 一次讲清楚。

## 阶段 2：Spring Boot + Spring AI 快速上手

知识点：

- Spring AI 版本和依赖。
- OpenAI 兼容接口配置。
- DeepSeek / 通义千问 / OpenAI 兼容接入。
- `ChatClient`。
- Controller + Service 分层。
- 同步调用、流式输出。
- 结构化返回。

建议文章：

- [Spring Boot 项目搭建](/spring-ai/02-quick-start)
- [第一个 ChatClient 示例](/spring-ai/03-chat-client)
- Spring AI 接入 DeepSeek 或通义千问。
- 使用 SSE 实现 AI 流式输出。

## 阶段 3：Prompt 工程

知识点：

- System Prompt。
- User Prompt。
- PromptTemplate。
- Few-shot。
- Chain of Thought 的使用边界。
- 输出格式约束。
- 结构化对象返回。
- Prompt 注入风险。

建议文章：

- [提示词工程](/spring-ai/04-prompt-template)
- PromptTemplate 管理提示词。
- 如何让大模型稳定返回 JSON。
- Prompt 注入是什么，Java 后端如何防护。

## 阶段 4：Tool Calling / Function Calling

知识点：

- `@Tool`。
- `@ToolParam`。
- `.tools(...)`。
- `.defaultTools(...)`。
- 查询类工具。
- 写入类工具风险。
- 权限校验。
- 幂等性。
- 工具调用日志。

建议文章：

- [Function Calling](/spring-ai/05-function-calling)
- 让大模型调用 Java 方法查询订单。
- Function Calling 的安全边界。
- 查询类工具和写入类工具的设计差异。

## 阶段 5：Embedding 与向量检索

知识点：

- Embedding Model。
- 文本向量化。
- cosine similarity。
- 文档切分。
- metadata。
- 向量维度。
- 向量模型替换风险。
- VectorStore。

建议文章：

- [向量模型的使用](/spring-ai/05-embedding-models)
- 用 Spring AI 计算文本相似度。
- 文档切分策略：为什么不能整篇文章直接向量化。
- VectorStore 入门。

## 阶段 6：RAG 增强检索

知识点：

- RAG 基本流程。
- Document Loader。
- Text Splitter。
- Embedding。
- VectorStore。
- QuestionAnswerAdvisor。
- PgVector / Milvus / Qdrant。
- TopK、相似度阈值。
- 召回质量评估。
- RAG 幻觉控制。

建议文章：

- [RAG 增强检索](/spring-ai/05-rag-basic)
- Spring AI 实现知识库问答。
- PgVector + Spring AI 搭建企业知识库。
- RAG 常见问题：检索不到、答非所问、上下文太长。

## 阶段 7：AI Agent 架构

知识点：

- Agent Loop。
- Planning。
- Tool Use。
- Observation。
- Memory。
- 多步骤任务。
- 多工具编排。
- 任务终止条件。
- Agent 失败重试。

建议文章：

- AI Agent 是什么：和普通聊天机器人的区别。
- 用 Spring AI 实现一个简单 Agent Loop。
- Agent 如何选择工具。
- Agent 记忆机制和任务状态管理。

## 阶段 8：Multi-Agent 协作

知识点：

- Planner Agent。
- Executor Agent。
- Reviewer Agent。
- Research Agent。
- 多 Agent 消息传递。
- 协作终止条件。
- 成本控制。
- 结果一致性。

建议文章：

- Multi-Agent 是什么。
- 多智能体协作生成报告。
- Planner / Executor / Reviewer 模式。
- Multi-Agent 的成本和复杂度风险。

## 阶段 9：企业级工程化

知识点：

- AI 能力微服务化。
- 模型供应商适配器。
- API Key 管理。
- Redis 缓存。
- 限流。
- 熔断降级。
- 日志脱敏。
- Prompt 审计。
- Token 成本统计。
- Micrometer / Prometheus / Grafana 监控。
- 数据权限和合规。

建议文章：

- AI 应用如何做成企业级服务。
- Spring AI 多模型供应商适配设计。
- AI 接口如何做缓存、限流和降级。
- 大模型调用成本如何统计和优化。
- AI 应用安全清单：Key、Prompt、权限、日志。

## 小结

推荐主线：

```text
基础认知
  -> Spring AI 快速上手
  -> Prompt 工程
  -> Tool Calling
  -> Embedding
  -> RAG
  -> Agent
  -> 企业级工程化
```

对应到本站栏目：

- `菜鸟教程`：按顺序跑通基础能力。
- `AI学习`：理解概念、路线和选型。
- `专题深化`：把 Prompt、Function Calling、RAG、Agent、工程化等知识点拆成长期文章。
- `项目实战`：把多个能力组合成完整业务案例。
