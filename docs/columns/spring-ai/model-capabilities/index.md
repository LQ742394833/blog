---
title: 模型能力
description: SpringAI 知识技术专栏下的模型能力分类，整理 Chat 模型、多模态模型、向量模型和模型选型。
date: 2026-05-21
tags:
  - 模型能力
  - 多模态
  - Embedding
  - Spring AI
category: SpringAI 知识技术专栏/专题深化/模型能力
---

# 模型能力

模型能力是学习 AI 应用开发的第一层地基。很多问题不是代码写错，而是模型类型选错：想做知识库问答却只用 Chat Model，想做语义搜索却没有 Embedding Model，想分析截图却选了不支持视觉输入的模型。

这一分类用于沉淀不同模型能力的选型和使用经验。它承接 `SpringAI 菜鸟教程` 中的入门章节：

- [主流大模型综合对比：能力、场景、接受度与性价比](/columns/spring-ai/model-capabilities/mainstream-llm-comparison)
- [多模态模型选择和使用](/spring-ai/04-multimodal-models)
- [向量模型的使用](/spring-ai/05-embedding-models)

## 和菜鸟教程的关系

- 菜鸟教程：先讲能跑通的最小示例。
- 模型能力：继续深入模型选型、成本、效果评估、适用场景和生产注意事项。

## 三类模型先分清

| 类型 | 主要输入 | 主要输出 | 适合场景 |
| --- | --- | --- | --- |
| Chat Model | 文本、Prompt、上下文 | 文本、结构化对象、流式内容 | 问答、摘要、改写、代码解释 |
| Multimodal Model | 文本 + 图片等媒体 | 通常是文本 | 截图分析、票据识别、图片说明 |
| Embedding Model | 文本片段 | 向量数组 | 语义搜索、相似推荐、RAG 检索 |

一个典型 AI 应用往往会同时使用多种模型：

```text
用户问题
  -> Embedding Model 检索相关资料
  -> Chat Model 基于资料生成回答
  -> 必要时 Multimodal Model 分析图片证据
```

## 模型选型的工程指标

不要只按“哪个模型更聪明”选型。企业应用还要看：

- 成本：输入、输出、图片、向量化是否分别计费。
- 延迟：接口平均响应时间和 P95 / P99。
- 上下文窗口：能放多少历史消息、检索资料和工具结果。
- 稳定性：是否容易输出格式漂移。
- 兼容性：是否支持 OpenAI 兼容 API、流式输出、工具调用、JSON 输出。
- 数据边界：是否允许发送业务数据到第三方平台。
- 替换成本：换模型后 Prompt、向量、评测集是否要重做。

## Spring AI 配置示例

Chat 模型配置：

```yaml
spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      base-url: ${OPENAI_BASE_URL:https://api.openai.com}
      chat:
        options:
          model: ${OPENAI_CHAT_MODEL:gpt-4o-mini}
          temperature: 0.3
```

Embedding 模型配置：

```yaml
spring:
  ai:
    openai:
      embedding:
        options:
          model: ${OPENAI_EMBEDDING_MODEL:text-embedding-3-small}
```

如果模型服务商支持 OpenAI 兼容接口，可以通过环境变量切换，不要把模型名写死在代码里。

## Chat 模型示例

```java
String answer = chatClient.prompt()
    .system("你是 Java 技术助手，回答要简洁并包含示例。")
    .user("Spring AI 的 ChatClient 有什么作用？")
    .call()
    .content();
```

适合 Chat 模型的任务：

- 解释一段技术概念。
- 总结一篇文章。
- 把自然语言转成结构化对象。
- 生成代码草稿。
- 基于 RAG 检索结果组织回答。

## 多模态模型示例

```java
String result = chatClient.prompt()
    .user(user -> user
        .text("请分析这张系统报错截图，提取错误信息和排查建议。")
        .media(MimeTypeUtils.IMAGE_PNG, new ClassPathResource("images/error.png")))
    .call()
    .content();
```

适合多模态模型的任务：

- 系统报错截图分析。
- UI 页面走查。
- 产品图描述。
- 票据字段初步提取。

注意：多模态输出不等于强确定性的 OCR。涉及财务、法律、证件识别时，要加人工确认或专业 OCR 交叉校验。

## 向量模型示例

```java
float[] left = embeddingModel.embed("Spring AI RAG 入门");
float[] right = embeddingModel.embed("如何做 Java 知识库问答");

double score = cosineSimilarity(left, right);
```

向量模型最重要的作用不是“回答问题”，而是判断文本语义是否相近。RAG、相似文章推荐、语义搜索都依赖它。

## 常见误区

- 用 Chat Model 做语义搜索，结果不可控且成本高。
- 换 Embedding Model 后不重新向量化旧文档。
- 只看模型效果，不看成本和延迟。
- 用不支持视觉的模型处理图片。
- 认为模型越大越适合所有场景。

## 后续深化选题

- Chat 模型、多模态模型、向量模型如何选型。
- OpenAI 兼容模型接入策略。
- 多模态模型在截图分析中的实践。
- 向量模型替换为什么需要重新向量化。
- AI 模型调用成本如何评估。

<!-- AUTO-ARTICLES:START -->

## 专栏收录文章（共 34 篇）

> 本清单由 `npm run docs:sync` 根据文章 Frontmatter 自动按深度分级生成，无需手工维护。

### L1-入门（22 篇）

- [Spring AI 2.1 模型结束原因入门](/articles/spring-ai-finish-reason-governance-for-beginners) `概念入门` · 2026-12-04
- [Spring AI 2.1 DecisionModel 入门](/articles/spring-ai-decision-model-for-beginners) `概念入门` · 2026-11-19
- [Spring AI 2.1 Message Parts 入门](/articles/spring-ai-message-parts-for-beginners) `概念入门` · 2026-10-30
- [Spring AI + Docker Model Runner 入门](/articles/spring-ai-docker-model-runner-for-beginners) `概念入门` · 2026-07-27
- [OpenAI 推理模型入门](/articles/openai-reasoning-models-for-java-beginners) `概念入门` · 2026-07-18
- [Spring AI 2.0 升级入门](/articles/spring-ai-2-upgrade-for-beginners) `概念入门` · 2026-07-14
- [Spring AI 语音合成入门](/articles/spring-ai-text-to-speech-for-beginners) `概念入门` · 2026-07-13
- [OpenAI Conversation State 入门](/articles/openai-conversation-state-for-java-beginners) `概念入门` · 2026-07-12
- [Spring AI 对接 OpenAI 兼容模型服务入门](/articles/spring-ai-openai-compatible-services-for-beginners) `概念入门` · 2026-07-11
- [Spring AI 图像生成入门](/articles/spring-ai-image-generation-for-beginners) `概念入门` · 2026-07-09
- [Spring AI 音频转写入门](/articles/spring-ai-audio-transcription-for-beginners) `概念入门` · 2026-07-08
- [OpenAI Realtime API 入门](/articles/openai-realtime-api-for-java-beginners) `概念入门` · 2026-06-29
- [OpenAI Web Search 入门](/articles/openai-web-search-for-java-beginners) `概念入门` · 2026-06-28
- [OpenAI Background mode 入门](/articles/openai-background-mode-for-java-beginners) `概念入门` · 2026-06-23
- [OpenAI Responses API 入门](/articles/openai-responses-api-for-java-beginners) `概念入门` · 2026-06-22
- [Spring AI Prompt Engineering Patterns 入门](/articles/spring-ai-prompt-engineering-patterns-for-beginners) `概念入门` · 2026-06-15
- [Spring AI 上下文工程入门](/articles/spring-ai-context-engineering-for-beginners) `概念入门` · 2026-06-12
- [Spring AI 多模态入门](/articles/spring-ai-multimodal-for-beginners) `概念入门` · 2026-06-09
- [Spring AI ChatClient 流式输出入门](/articles/spring-ai-streaming-for-beginners) `概念入门` · 2026-06-08
- [Spring AI + Ollama 入门](/articles/spring-ai-ollama-for-beginners) `概念入门` · 2026-06-04
- [Spring AI Advisor 入门](/articles/spring-ai-advisors-for-beginners) `概念入门` · 2026-06-03
- [Spring AI 结构化输出入门](/articles/spring-ai-structured-output-for-beginners) `概念入门` · 2026-05-25

### L2-实战（10 篇）

- [Gemini Interactions API + Spring Boot 入门](/articles/gemini-interactions-api-spring-boot-for-java-beginners) `工程实战` · 2026-12-29
- [Spring AI + DeepSeek 工程化入门](/articles/spring-ai-deepseek-engineering-for-beginners) `工程实战` · 2026-12-23
- [Spring AI + Google GenAI 工程化入门](/articles/spring-ai-google-genai-gemini-engineering-for-beginners) `工程实战` · 2026-12-21
- [Spring AI 结构化输出自纠错入门](/articles/spring-ai-structured-output-validation-self-correction-for-beginners) `工程实战` · 2026-10-27
- [OpenAI Webhook + Spring Boot 入门](/articles/openai-webhooks-spring-boot-for-beginners) `工程实战` · 2026-10-12
- [Spring AI 多租户模型路由与配额隔离入门](/articles/spring-ai-multi-tenant-model-routing-quota-for-beginners) `工程实战` · 2026-08-23
- [Spring AI 流式响应工程化入门](/articles/spring-ai-sse-backpressure-reconnect-for-java-beginners) `工程实战` · 2026-07-28
- [Spring AI Provider-Native Structured Output 入门：别再只靠提示词赌 JSON 结果](/articles/spring-ai-provider-native-structured-output-for-beginners) `工程实战` · 2026-07-05
- [Spring AI Recursive Advisor 入门](/articles/spring-ai-recursive-advisors-for-beginners) `工程实战` · 2026-07-02
- [Spring AI 多模型路由入门](/articles/spring-ai-model-routing-for-beginners) `工程实战` · 2026-06-09

### L3-进阶（2 篇）

- [Spring AI vs LangChain4j 架构选型对比](/articles/spring-ai-vs-langchain4j-architecture-comparison) `选型对比` · 2026-12-31
- [Spring AI 结构化输出 Schema 演进入门](/articles/spring-ai-structured-output-schema-evolution-for-beginners) `进阶治理` · 2026-08-13

<!-- AUTO-ARTICLES:END -->
