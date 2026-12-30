---
title: Spring AI + Ollama 入门：让你的 Java 应用先跑通本地大模型
description: 面向有 Java / Spring Boot 基础但 AI 经验较少的读者，系统讲清楚 Spring AI 如何接入 Ollama、本地大模型适合解决什么问题、怎么做最小落地，以及工程实践中最常见的坑。
date: 2026-06-04
tags:
  - Spring AI
  - Ollama
  - Spring Boot
  - 本地大模型
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L1-入门
articleType: guide
---

# Spring AI + Ollama 入门：让你的 Java 应用先跑通本地大模型

很多 Java 开发者第一次做 AI 应用时，会先接云端模型接口，因为它上手快、效果也通常更稳定。但一旦进入企业内部场景，新的问题很快就会出现：

- 有些数据不方便直接发到公有云。
- 某些测试环境根本不能访问外网。
- 开发联调时频繁调用云模型，成本和等待时间都不低。
- 团队想先验证流程，暂时不想一开始就绑定某一家云厂商。

这时候，本地大模型就会变得很有吸引力。而在 Java / Spring Boot 技术栈里，`Spring AI + Ollama` 是目前比较适合新手入门的一条路线。

这篇文章不追求“参数调到最强”或者“模型榜单横评”，而是聚焦一个更实际的目标：

**让你先理解本地大模型为什么值得学，什么时候该用，什么时候不该用，以及如何在 Spring Boot 项目里把它稳定地跑起来。**

## 背景与问题

先看一个很常见的需求。

你要做一个内部知识助手，功能并不复杂：

- 根据需求文档生成开发任务拆解；
- 总结接口文档和错误日志；
- 对固定格式的业务文本做分类或抽取；
- 在本地开发环境里验证 Prompt、结构化输出、工具调用链路。

如果一上来就用云端模型，通常没有问题；但随着项目推进，你可能会遇到下面几类现实约束：

| 问题 | 典型表现 | 影响 |
| --- | --- | --- |
| 数据出域顾虑 | 文档、日志、工单不能直接发外部平台 | 合规评审难通过 |
| 开发联调成本 | 改一个 Prompt 就要走一次远程调用 | 调试效率低 |
| 网络依赖 | 测试环境、内网环境访问外网受限 | 演示和验证不稳定 |
| 厂商绑定 | 代码、配置、调用方式过度依赖某一家模型服务 | 后续替换成本高 |

本地大模型不是万能解，但它至少能解决一个关键问题：

**先把 AI 应用的基本工程链路掌握在自己手里。**

这里的“基本工程链路”包括：

- 模型如何接入；
- Prompt 如何组织；
- 响应如何落到业务接口；
- 结构化输出如何解析；
- 之后要不要接 RAG、Tool Calling、评测、可观测性。

如果这些链路你还没有跑通，那么先用本地模型把流程打通，往往比一开始就卷“最强模型”更重要。

## 先讲清楚：Ollama 是什么，Spring AI 又负责什么

很多初学者会把“本地大模型”“Ollama”“Spring AI”混成一个概念，先拆开理解会轻松很多。

### Ollama 是什么

Ollama 可以理解成一个**本地模型运行和管理层**。根据 Ollama 官方文档，它默认在本机提供 HTTP API，默认地址是 `http://localhost:11434/api`，你可以通过它调用聊天、生成向量、拉取模型等能力。

你可以先把它理解成：

- 它负责把模型下载到本机；
- 它负责把模型跑起来；
- 它暴露统一的本地 API 给你的程序调用。

所以，**Ollama 不是模型本身，而是模型运行平台。**

### Spring AI 是什么

Spring AI 则是 **Spring 生态里的 AI 应用接入层**。

对 Java 开发者来说，它的价值主要是：

- 用 Spring Boot 的方式管理模型接入；
- 提供统一的 `ChatModel`、`ChatClient`、`EmbeddingModel` 等抽象；
- 让你后续在切换模型提供方时，不必把业务代码全部重写；
- 能继续叠加结构化输出、RAG、Advisor、Tool Calling、观测能力。

一句话总结：

- `Ollama` 解决“模型怎么在本机跑起来”；
- `Spring AI` 解决“Java 应用怎么优雅地接进来”。

## 适合小白理解的核心概念

### 1. 本地模型不等于免费、也不等于一定更快

这是最容易误解的点。

更准确的说法应该是：

- **调用单次接口不再按云 API 计费**，但你仍然要承担机器资源成本；
- **不依赖外网调用**，但模型加载、推理速度受 CPU / GPU / 内存影响很大；
- **数据默认留在本机或内网**，但这不等于自动满足全部安全和审计要求；
- **适合开发、验证和部分内网场景**，但在复杂推理、长上下文、高并发下未必优于云模型。

所以你不要把本地模型理解成“更强”，而要理解成“控制权更高、试验成本更可控”。

### 2. 聊天模型和向量模型不是一回事

在 Spring AI 和 Ollama 里，这两个概念要分清。

| 类型 | 作用 | Spring AI 常见抽象 |
| --- | --- | --- |
| 聊天模型 | 负责对话、总结、改写、问答、生成文本 | `ChatModel` / `ChatClient` |
| 向量模型 | 负责把文本转成向量，用于检索和 RAG | `EmbeddingModel` |

Ollama 官方文档也区分了聊天与向量接口：

- 聊天能力走 `/api/chat`；
- 向量能力走 `/api/embed`；
- 向量通常用于语义检索、RAG，而不是直接给用户输出自然语言答案。

### 3. 模型“能跑”不代表“适合生产”

你至少要区分三种目标：

| 目标 | 重点 |
| --- | --- |
| 本地学习 | 跑通调用链路，理解基本概念 |
| 开发联调 | 验证 Prompt、接口、结构化输出、工具链路 |
| 生产使用 | 看吞吐、延迟、资源占用、稳定性、审计、安全边界 |

很多团队的问题是：把“本地实验成功”误当成“线上可用”。

所以，本地模型最稳妥的定位通常是：

**先把工程链路和产品原型跑通，再决定哪些场景继续留在本地，哪些切回云端。**

## 什么时候适合用，什么时候不适合用

### 适合使用的场景

- 你是 AI 初学者，想先在自己的机器上把 Spring AI 调用链路跑通。
- 你要在内网或离线环境里演示一个最小可用原型。
- 你要验证 Prompt、结构化输出、工具调用、RAG 之前的基础能力。
- 你处理的是中小规模内部文本任务，对“最强效果”要求没有那么极致。
- 你希望开发阶段先降低外部 API 成本和厂商绑定。

### 不太适合优先选本地模型的场景

- 你要做高并发在线服务，对吞吐和稳定性要求很高。
- 你要求非常强的复杂推理、多轮长上下文和高质量生成效果。
- 你的部署机器资源有限，只能给很少的 CPU / 内存 / 显存。
- 你团队还没有基本的模型观测、限流和回退机制。
- 你真正缺的不是“模型部署方式”，而是业务知识库、评测体系、Prompt 设计。

## Spring AI + Ollama 的工程落地思路

一个适合新手的最小落地路径通常是这样的：

```text
Spring Boot Controller
        ->
ChatClient / ChatModel
        ->
Spring AI Ollama Starter
        ->
Ollama 本地服务
        ->
本地模型
```

### 第一步：先确认依赖和职责边界

根据 Spring AI 官方文档，接入 Ollama 的 starter 依赖是：

```xml
<dependency>
    <groupId>org.springframework.ai</groupId>
    <artifactId>spring-ai-starter-model-ollama</artifactId>
</dependency>
```

### 第二步：先用最少配置跑通聊天能力

根据 Spring AI 当前官方参考文档，Ollama 默认基础地址前缀是 `spring.ai.ollama.base-url`，默认值对应本地 `http://localhost:11434`；聊天模型可通过 `spring.ai.ollama.chat.options.model` 指定。

```yaml
spring:
  ai:
    ollama:
      base-url: http://localhost:11434
      chat:
        options:
          model: llama3.2
          temperature: 0.3
          num-ctx: 4096
          keep_alive: 10m
```

### 第三步：业务代码先追求简单、可验证

```java
package com.llcoding.blog.ai.service;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.stereotype.Service;

/**
 * 本地模型问答服务。
 * 负责把外部输入转为对 Ollama 的最小聊天调用，
 * 适合在项目初期验证本地模型链路是否通畅。
 */
@Service
public class LocalAiAssistantService {

    private final ChatClient chatClient;

    /**
     * 构造本地模型问答服务。
     *
     * @param chatClientBuilder Spring AI 提供的 ChatClient 构建器
     */
    public LocalAiAssistantService(ChatClient.Builder chatClientBuilder) {
        this.chatClient = chatClientBuilder.build();
    }

    /**
     * 基于本地大模型生成回答。
     *
     * @param userMessage 用户输入内容
     * @return 模型生成的文本结果
     */
    public String generateAnswer(String userMessage) {
        return this.chatClient.prompt()
                .system("""
                        你是一个面向 Java 初学者的技术助手。
                        回答时优先给出清晰步骤，不要编造无法确认的事实。
                        """)
                .user(userMessage)
                .call()
                .content();
    }
}
```

```java
package com.llcoding.blog.ai.controller;

import com.llcoding.blog.ai.service.LocalAiAssistantService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 本地模型演示接口。
 * 用于本地开发阶段快速验证 Spring AI + Ollama 是否可正常工作。
 */
@RestController
public class LocalAiAssistantController {

    private final LocalAiAssistantService localAiAssistantService;

    /**
     * 注入本地模型服务。
     *
     * @param localAiAssistantService 本地模型问答服务
     */
    public LocalAiAssistantController(LocalAiAssistantService localAiAssistantService) {
        this.localAiAssistantService = localAiAssistantService;
    }

    /**
     * 调用本地模型生成回答。
     *
     * @param message 用户输入问题
     * @return 模型回答结果
     */
    @GetMapping("/api/ai/local-chat")
    public String localChat(@RequestParam("message") String message) {
        return this.localAiAssistantService.generateAnswer(message);
    }
}
```

### 第四步：再决定是否引入向量能力

Spring AI 官方文档中，Ollama 的向量模型配置前缀是 `spring.ai.ollama.embedding.options`。

```yaml
spring:
  ai:
    ollama:
      embedding:
        options:
          model: hf.co/mixedbread-ai/mxbai-embed-large-v1
```

但这里有一个新手特别容易踩的坑：**聊天模型和向量模型不要混用。**

Ollama 官方 embedding 文档也明确建议：**索引和查询应使用同一个 embedding 模型。**

## 一份更贴近实战的配置示例

```yaml
spring:
  ai:
    ollama:
      base-url: http://localhost:11434
      init:
        pull-model-strategy: never
      chat:
        options:
          model: qwen3:8b
          temperature: 0.2
          num-ctx: 4096
          keep_alive: 15m
      embedding:
        options:
          model: embeddinggemma

logging:
  level:
    org.springframework.ai: INFO
```

这里有几个工程上的考虑：

- `spring.ai.ollama.init.pull-model-strategy` 默认就是 `never`，适合先手工管理模型下载；
- `temperature` 不建议一开始设太高，很多企业任务需要稳定而不是创意；
- `num-ctx` 不是越大越好，上下文越大通常意味着更高资源消耗。

## 常见坑

### 1. 只装了 Ollama，没有提前拉模型

建议先手工执行 `ollama pull <模型名>`，并明确区分开发机、测试机、演示机分别需要哪些模型。

### 2. 把聊天模型拿去做 embedding

建议聊天和 embedding 分开选型，建索引与查询使用同一个 embedding 模型。

### 3. Prompt 太长，误以为是模型不行

建议控制系统提示词长度，不要把整篇大文档无脑塞进去，能先摘要就先摘要，能分段就分段。

### 4. 一上来就追求“完全本地化生产部署”

建议先完成单机最小闭环，再看是否值得投入更复杂的部署和优化。

### 5. 忽略回退方案

建议关键链路预留云模型或降级逻辑，把“是否允许使用本地模型”做成可配置开关。

## 给 Java / Spring Boot 初学者的实践建议

如果你是第一次做这类项目，我建议按这个顺序推进：

1. 先只接聊天模型，把 `ChatClient` 跑通。
2. 再验证几个典型业务 Prompt，例如摘要、分类、改写。
3. 然后再尝试结构化输出，而不是直接上 Agent。
4. 真有知识库需求时，再引入 embedding 和 RAG。
5. 最后补观测、评测、权限、安全、回退策略。

这个顺序的好处是：**每一步都能明确定位问题，不会把“模型效果问题”“Prompt 问题”“RAG 问题”“工具链路问题”混在一起。**

## 总结

如果你是有 Spring Boot 基础、但 AI 工程经验还不多的开发者，那么 `Spring AI + Ollama` 很适合作为本地大模型入门路线。

你真正要学会的，不只是“把模型跑起来”，而是下面这套判断框架：

- 本地模型解决的核心问题是什么；
- 它适合哪些业务，不适合哪些业务；
- 聊天模型和向量模型如何分工；
- Spring AI 在工程里提供了哪些稳定抽象；
- 如何先完成最小闭环，再逐步走向 RAG、结构化输出和更复杂的能力。

最后再强调一次：**本地大模型不是为了替代一切，而是为了先把 AI 应用的控制权、调试权和验证权拿回到你的工程里。**

## 参考资料

- [Spring AI 官方文档：Ollama Chat](https://docs.spring.io/spring-ai/reference/api/chat/ollama-chat.html)
- [Spring AI 官方文档：Ollama Embeddings](https://docs.spring.io/spring-ai/reference/api/embeddings/ollama-embeddings.html)
- [Ollama 官方文档：Quickstart](https://docs.ollama.com/quickstart)
- [Ollama 官方文档：API Introduction](https://docs.ollama.com/api/introduction)
- [Ollama 官方文档：Embeddings](https://docs.ollama.com/capabilities/embeddings)
- [Ollama 官方文档：Usage Metrics](https://docs.ollama.com/api/usage)
- [Ollama 官方文档：OpenAI Compatibility](https://docs.ollama.com/api/openai-compatibility)
- [Ollama 官方文档：Hardware Support](https://docs.ollama.com/gpu)
