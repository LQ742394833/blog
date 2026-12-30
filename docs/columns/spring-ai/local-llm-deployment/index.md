---
title: 大模型本地搭建
description: SpringAI 知识技术专栏下的大模型本地搭建分类，整理 Ollama、llama.cpp、vLLM、本地推理服务和 Spring Boot 接入。
date: 2026-05-21
tags:
  - 本地大模型
  - Ollama
  - llama.cpp
  - vLLM
  - Spring AI
category: SpringAI 知识技术专栏/专题深化/大模型本地搭建
---

# 大模型本地搭建

大模型本地搭建的目标不是“替代所有云模型”，而是在合适场景下把模型运行在自己的机器、服务器或内网环境中，获得更好的数据控制、低延迟访问和离线可用能力。

它适合放在 `专题深化` 中学习，因为你需要先理解 Chat Model、Embedding Model、Prompt、RAG 的基本作用，再判断本地模型适合放在哪个环节。

## 什么时候需要本地模型

适合本地部署的场景：

- 数据不方便发送到第三方模型服务。
- 内网系统需要离线运行。
- 高频、低复杂度任务希望降低调用成本。
- 需要控制模型版本和运行环境。
- 做 AI 应用原型验证和私有化演示。

不适合一开始就本地部署的场景：

- 需要最强通用推理能力。
- 没有 GPU 资源，却希望跑大参数模型。
- 团队还没跑通基本 AI 应用链路。
- 对稳定性和效果有严格 SLA，但缺少运维能力。

## 常见本地部署方案

| 方案 | 特点 | 适合场景 |
| --- | --- | --- |
| Ollama | 安装简单，模型管理方便，适合快速上手 | 个人学习、本地开发、原型验证 |
| llama.cpp | 轻量、支持 GGUF、CPU/GPU 都能跑 | 低资源环境、边缘设备 |
| vLLM | 高吞吐推理服务，适合服务化部署 | GPU 服务器、并发推理 |
| LM Studio | 图形界面友好 | 本地体验和模型测试 |

入门建议优先选择 Ollama。它启动快、命令简单，也支持 OpenAI 兼容接口，方便和 Spring AI 连接。

## Ollama 快速开始

安装 Ollama 后，拉取模型：

```bash
ollama pull qwen2.5:7b
```

运行模型：

```bash
ollama run qwen2.5:7b
```

查看本地模型：

```bash
ollama list
```

启动后，Ollama 默认服务地址通常是：

```text
http://localhost:11434
```

## Spring AI 接入 Ollama

Spring AI 官方提供 Ollama Chat Model 支持。依赖示例：

```xml
<dependency>
    <groupId>org.springframework.ai</groupId>
    <artifactId>spring-ai-starter-model-ollama</artifactId>
</dependency>
```

配置：

```yaml
spring:
  ai:
    ollama:
      base-url: http://localhost:11434
      chat:
        options:
          model: qwen2.5:7b
          temperature: 0.3
```

Controller 写法和云模型基本一致：

```java
@RestController
class LocalModelController {

    private final ChatClient chatClient;

    LocalModelController(ChatClient.Builder builder) {
        this.chatClient = builder
            .defaultSystem("你是运行在本地模型上的 Java 技术助手。")
            .build();
    }

    @GetMapping("/ai/local/chat")
    String chat(@RequestParam String message) {
        return chatClient.prompt()
            .user(message)
            .call()
            .content();
    }
}
```

## 通过 OpenAI 兼容接口接入

Ollama 也提供 OpenAI 兼容 API。这样可以复用已有 OpenAI 风格配置：

```yaml
spring:
  ai:
    openai:
      api-key: local-key
      base-url: http://localhost:11434/v1
      chat:
        options:
          model: qwen2.5:7b
```

这种方式适合已经使用 OpenAI starter 的项目做快速切换。生产环境仍建议明确区分本地模型和云模型配置。

## 硬件评估

本地模型能不能跑，主要看：

- 模型参数量。
- 量化格式。
- 显存 / 内存。
- 上下文长度。
- 并发数。
- 响应时间要求。

经验上：

- 7B 量级模型适合个人电脑和入门服务器验证。
- 14B / 32B 需要更高显存或更强量化策略。
- 并发服务建议使用专门推理框架，例如 vLLM。

不要只看“能启动”，还要看回答速度和并发稳定性。

## 本地模型和 RAG

本地模型常见搭配：

```text
本地 Chat Model
  + 本地 Embedding Model
  + 本地 VectorStore
  -> 内网知识库问答
```

优势是数据链路更可控。挑战是模型能力、检索质量和硬件成本都要自己负责。

## 常见误区

- 以为本地模型一定更便宜，忽略机器和运维成本。
- 只看模型参数量，不看量化和推理速度。
- 把本地模型当成云端强模型的完全替代。
- 没有评测集，无法判断模型是否适合业务。
- 本地服务没有鉴权，内网任何人都能调用。

## 后续深化选题

- Ollama 本地部署大模型入门。
- Spring AI 接入本地 Ollama 模型。
- 本地模型和云模型如何做路由选择。
- llama.cpp 和 GGUF 模型格式入门。
- vLLM 部署推理服务的工程实践。
- 本地 RAG 知识库搭建路线。

## 参考资料

- [Spring AI Ollama Chat](https://docs.spring.io/spring-ai/reference/api/chat/ollama-chat.html)
- [Ollama Documentation](https://docs.ollama.com/)
- [Ollama OpenAI Compatibility](https://docs.ollama.com/openai)

<!-- AUTO-ARTICLES:START -->

## 专栏收录文章（共 4 篇）

> 本清单由 `npm run docs:sync` 根据文章 Frontmatter 自动按深度分级生成，无需手工维护。

### L1-入门（3 篇）

- [Spring AI + Docker Model Runner 入门](/articles/spring-ai-docker-model-runner-for-beginners) `概念入门` · 2026-07-27
- [Spring AI 对接 OpenAI 兼容模型服务入门](/articles/spring-ai-openai-compatible-services-for-beginners) `概念入门` · 2026-07-11
- [Spring AI + Ollama 入门](/articles/spring-ai-ollama-for-beginners) `概念入门` · 2026-06-04

### L2-实战（1 篇）

- [Spring AI + DeepSeek 工程化入门](/articles/spring-ai-deepseek-engineering-for-beginners) `工程实战` · 2026-12-23

<!-- AUTO-ARTICLES:END -->
