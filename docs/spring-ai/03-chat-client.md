---
title: 第一个 ChatClient 示例
description: 使用 Spring AI ChatClient 写一个最小可用的 AI 问答接口。
date: 2026-05-21
tags:
  - Spring AI
  - ChatClient
category: SpringAI 教程
---

# 第一个 ChatClient 示例

ChatClient 是 Spring AI 里最常用的聊天调用入口。它的写法类似 Spring 里的 `WebClient`、`RestClient`：先构造请求，再调用模型，最后决定如何读取响应。

完成上一节的 Spring Boot 项目搭建后，这一节的目标是把“模型调用”封装成一个稳定的后端接口。后续提示词工程、Function Calling 和 RAG 都会基于 ChatClient 展开。

最小调用链是：

```java
chatClient.prompt()
    .user("你的问题")
    .call()
    .content();
```

这一节从最小 Controller 开始，再补充 Service 分层、请求对象、结构化输出和流式响应。

## Controller 示例

```java
package com.example.demo;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
class AiController {

    private final ChatClient chatClient;

    AiController(ChatClient.Builder builder) {
        this.chatClient = builder.build();
    }

    @GetMapping("/ai")
    String chat(@RequestParam(defaultValue = "请用一句话介绍 Spring AI") String message) {
        return this.chatClient.prompt()
            .user(message)
            .call()
            .content();
    }
}
```

## 调用接口

```bash
curl "http://localhost:8080/ai?message=Spring%20AI%20适合做什么"
```

## 关键链路

```text
HTTP 请求 -> Controller -> ChatClient -> 模型服务 -> 返回文本
```

## 加入 Service 分层

真实项目中，不建议把所有逻辑都写在 Controller。更常见的写法是 Controller 负责 HTTP，Service 负责 AI 调用。

```java
package com.llcode.springai.service;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.stereotype.Service;

@Service
public class AiChatService {

    private final ChatClient chatClient;

    public AiChatService(ChatClient.Builder builder) {
        this.chatClient = builder
            .defaultSystem("你是 LLCode 博客的技术教程助手，回答要准确、简洁、偏实战。")
            .build();
    }

    public String chat(String message) {
        return chatClient.prompt()
            .user(message)
            .call()
            .content();
    }
}
```

Controller：

```java
package com.llcode.springai.controller;

import com.llcode.springai.service.AiChatService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class AiChatController {

    private final AiChatService aiChatService;

    public AiChatController(AiChatService aiChatService) {
        this.aiChatService = aiChatService;
    }

    @GetMapping("/ai/chat")
    public String chat(@RequestParam String message) {
        return aiChatService.chat(message);
    }
}
```

请求：

```bash
curl "http://localhost:8080/ai/chat?message=请解释Spring%20AI的ChatClient"
```

## 使用 POST 请求

如果问题比较长，建议用 POST JSON。

DTO：

```java
package com.llcode.springai.dto;

public record ChatRequest(String message) {
}
```

```java
package com.llcode.springai.dto;

public record ChatResponse(String answer) {
}
```

Controller：

```java
package com.llcode.springai.controller;

import com.llcode.springai.dto.ChatRequest;
import com.llcode.springai.dto.ChatResponse;
import com.llcode.springai.service.AiChatService;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class AiChatPostController {

    private final AiChatService aiChatService;

    public AiChatPostController(AiChatService aiChatService) {
        this.aiChatService = aiChatService;
    }

    @PostMapping("/ai/chat")
    public ChatResponse chat(@RequestBody ChatRequest request) {
        String answer = aiChatService.chat(request.message());
        return new ChatResponse(answer);
    }
}
```

请求：

```bash
curl -X POST "http://localhost:8080/ai/chat" ^
  -H "Content-Type: application/json" ^
  -d "{\"message\":\"请用三点说明 Spring AI 的价值\"}"
```

Linux 或 macOS：

```bash
curl -X POST "http://localhost:8080/ai/chat" \
  -H "Content-Type: application/json" \
  -d '{"message":"请用三点说明 Spring AI 的价值"}'
```

## 设置默认系统提示词

如果你希望所有回答都保持固定身份，可以在构造时加入默认系统提示词：

```java
AiController(ChatClient.Builder builder) {
    this.chatClient = builder
        .defaultSystem("你是 LLCode 博客的技术教程助手，回答要简洁、准确、偏实战。")
        .build();
}
```

默认系统提示词适合放全局角色，例如：

- 你是谁
- 回答使用什么语言
- 回答长短
- 是否优先给代码
- 遇到不确定信息时如何处理

## 单次调用覆盖系统提示词

有些接口需要特殊角色，可以在单次调用里加 `.system()`：

```java
public String explainError(String errorMessage) {
    return chatClient.prompt()
        .system("""
            你是一个 Spring Boot 故障排查助手。
            请按照“现象、原因、解决步骤”的结构回答。
            不要编造不存在的配置项。
            """)
        .user(errorMessage)
        .call()
        .content();
}
```

## 读取完整响应

`.content()` 只拿最终文本。调试时可以读取完整响应：

```java
import org.springframework.ai.chat.client.ChatClientResponse;

public String chatWithMetadata(String message) {
    ChatClientResponse response = chatClient.prompt()
        .user(message)
        .call()
        .chatClientResponse();

    return response.chatResponse().getResult().getOutput().getText();
}
```

完整响应里通常能拿到模型返回、使用情况、元数据等信息。不同模型服务返回的元数据可能不完全一样。

## 返回结构化对象

Spring AI 可以让模型结果映射成 Java 对象。比如让模型生成一份学习计划：

```java
package com.llcode.springai.dto;

import java.util.List;

public record StudyPlan(
    String title,
    String level,
    List<String> steps
) {
}
```

Service：

```java
public StudyPlan createStudyPlan(String topic) {
    return chatClient.prompt()
        .system("你是 Java 学习路线规划助手，请返回结构化结果。")
        .user(user -> user
            .text("请为主题 {topic} 生成一份入门学习计划")
            .param("topic", topic))
        .call()
        .entity(StudyPlan.class);
}
```

Controller：

```java
@GetMapping("/ai/study-plan")
public StudyPlan studyPlan(@RequestParam String topic) {
    return aiChatService.createStudyPlan(topic);
}
```

请求：

```bash
curl "http://localhost:8080/ai/study-plan?topic=Spring%20AI"
```

结构化输出适合：

- 生成分类结果
- 抽取字段
- 生成表单草稿
- 让模型返回固定 JSON 结构

## 流式输出

聊天类产品通常希望模型边生成边返回。可以使用 `.stream()`：

```java
import reactor.core.publisher.Flux;

public Flux<String> stream(String message) {
    return chatClient.prompt()
        .user(message)
        .stream()
        .content();
}
```

Controller：

```java
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import reactor.core.publisher.Flux;

@GetMapping(value = "/ai/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
public Flux<String> stream(@RequestParam String message) {
    return aiChatService.stream(message);
}
```

浏览器或支持 SSE 的客户端可以逐段接收模型输出。

## 给单次调用设置模型参数

可以针对某一次调用设置模型参数，例如温度：

```java
import org.springframework.ai.openai.OpenAiChatOptions;

public String creativeTitle(String topic) {
    return chatClient.prompt()
        .user("请为主题“" + topic + "”生成 5 个技术文章标题")
        .options(OpenAiChatOptions.builder()
            .temperature(0.9)
            .build())
        .call()
        .content();
}
```

一般建议：

- 教程、排错、知识问答：temperature 低一些，例如 `0.2` 到 `0.5`。
- 标题、文案、创意生成：temperature 高一些，例如 `0.7` 到 `1.0`。

## 小结

这一节你已经用到了 ChatClient 的几个核心能力：

- `.user()` 发送用户问题。
- `.system()` 或 `.defaultSystem()` 设置角色和规则。
- `.call().content()` 返回普通文本。
- `.call().entity()` 返回结构化对象。
- `.stream().content()` 返回流式文本。
- `.options()` 为单次调用设置模型参数。

下一节进入多模态模型，重点解决“除了文本，如何让模型理解图片输入”的问题。
