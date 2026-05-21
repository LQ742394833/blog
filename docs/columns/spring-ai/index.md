---
title: SpringAI 知识技术专栏
description: SpringAI 知识技术专栏入口，按 AI学习、项目实战等分类组织文章。
date: 2026-05-21
tags:
  - Spring AI
  - 技术专栏
category: SpringAI 知识技术专栏
---

# SpringAI 知识技术专栏

这个专栏用于系统整理 Spring AI 和 AI 应用开发相关内容。原来的 [SpringAI 菜鸟教程](/spring-ai/) 已归入本专栏，作为适合从零开始顺序阅读的教程分类。

## 内容组织方式

### 菜鸟教程：从零到一

按学习路径写，适合从零开始顺序阅读。这里会覆盖 Spring Boot 项目搭建、ChatClient、多模态模型、向量模型、Prompt、Function Calling、RAG 和常见排查。

[进入 SpringAI 菜鸟教程](/spring-ai/)

### 专题深化：按知识点沉淀

当菜鸟教程中的某个主题需要继续展开时，放到专题深化分类中。例如：

- `Prompt 工程` 会承接菜鸟教程里的提示词工程章节。
- `Function Calling` 会承接菜鸟教程里的工具调用章节。
- `RAG 增强检索` 会承接菜鸟教程里的 RAG 入门章节。
- `模型能力` 会承接多模态模型和向量模型章节。
- `大模型本地搭建` 和 `本地大模型微调` 适合在理解 Agent 与工程化场景后继续学习，用于沉淀本地模型部署、训练、评估和服务化经验。

## 分类

### AI学习

记录 AI 基础概念、学习路线、模型能力、提示词工程和技术选型。

[进入 AI学习](/columns/spring-ai/ai-learning/)

### 模型能力

记录 Chat 模型、多模态模型、向量模型、模型选型、成本和效果评估。

[进入 模型能力](/columns/spring-ai/model-capabilities/)

### Prompt 工程

记录 System Prompt、User Prompt、PromptTemplate、Few-shot、输出格式约束和 Prompt 注入防护。

[进入 Prompt 工程](/columns/spring-ai/prompt-engineering/)

### Function Calling

记录 `@Tool`、`@ToolParam`、工具权限、幂等性和业务接口调用设计。

[进入 Function Calling](/columns/spring-ai/function-calling/)

### RAG 增强检索

记录 Embedding、文档切分、VectorStore、QuestionAnswerAdvisor 和知识库问答实践。

[进入 RAG 增强检索](/columns/spring-ai/rag/)

### Agent 开发

记录 Agent Loop、Planning、Tool Use、Memory、多步骤任务和多 Agent 协作。

[进入 Agent 开发](/columns/spring-ai/agent-development/)

### 大模型本地搭建

记录 Ollama、llama.cpp、vLLM、本地推理服务、硬件评估和 Spring AI 接入方式。

[进入 大模型本地搭建](/columns/spring-ai/local-llm-deployment/)

### 本地大模型微调

记录数据集准备、SFT、LoRA / QLoRA、PEFT、评估、合并权重和部署注意事项。

[进入 本地大模型微调](/columns/spring-ai/local-llm-finetuning/)

### 企业级工程化

记录模型适配、缓存、限流、监控、安全、成本治理和微服务化设计。

[进入 企业级工程化](/columns/spring-ai/enterprise-engineering/)

### 项目实战

记录 Spring Boot + Spring AI 的真实项目实践、接口设计、部署和排查。

[进入 项目实战](/columns/spring-ai/project-practice/)

## 内容层级示例

```text
SpringAI 知识技术专栏
  -> 菜鸟教程
    -> 第一个 ChatClient 示例
  -> 专题深化
    -> 模型能力
    -> Prompt 工程
    -> Function Calling
    -> RAG 增强检索
    -> Agent 开发
    -> 大模型本地搭建
    -> 本地大模型微调
  -> AI学习
    -> AI学习路线：从概念到应用
```
