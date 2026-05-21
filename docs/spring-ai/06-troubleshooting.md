---
title: 常见错误与排查
description: Spring AI 入门阶段常见的 API Key、模型名、网络、依赖、Function Calling、RAG 和 Prompt 问题。
date: 2026-05-21
tags:
  - Spring AI
  - 排查
category: SpringAI 教程
---

# 常见错误与排查

这一页记录 Spring AI 入门时最常见的问题。排查顺序建议固定下来：先看配置，再看网络，再看依赖版本，最后再看 Prompt 和模型能力。

```text
API Key -> base-url -> model -> dependency -> network -> prompt -> token/context
```

## API Key 没有配置

现象：

```text
401 Unauthorized
```

检查：

```bash
echo $OPENAI_API_KEY
```

Windows PowerShell：

```powershell
$env:OPENAI_API_KEY
```

Spring Boot 配置推荐写法：

```yaml
spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
```

不要把真实 Key 直接提交到 Git 仓库。

## API Key 配置了但仍然 401

可能原因：

- Key 写错。
- Key 已过期或被禁用。
- 使用了错误服务商的 Key。
- `base-url` 指向了另一个服务。
- 代理服务要求额外 Header。

可以临时打印当前配置来源，但不要打印完整 Key：

```java
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
class ConfigCheckController {

    @Value("${spring.ai.openai.api-key:}")
    private String apiKey;

    @Value("${spring.ai.openai.base-url:}")
    private String baseUrl;

    @GetMapping("/debug/ai-config")
    String config() {
        String maskedKey = apiKey.length() > 8
            ? apiKey.substring(0, 4) + "****" + apiKey.substring(apiKey.length() - 4)
            : "not-set";

        return "baseUrl=" + baseUrl + ", apiKey=" + maskedKey;
    }
}
```

这个接口只适合本地临时排查，不要放到生产环境。

## 模型名不正确

现象：

```text
model not found
```

检查 `application.yml`：

```yaml
spring:
  ai:
    openai:
      chat:
        options:
          model: gpt-4o-mini
```

如果使用 OpenAI 兼容服务，模型名必须以服务商文档为准。

常见误区：

- 把页面展示名当成 API 模型名。
- Chat 模型和 Embedding 模型混用。
- 兼容服务不支持 `gpt-4o-mini`，但配置里照抄了 OpenAI 示例。

建议把模型名做成环境变量：

```yaml
spring:
  ai:
    openai:
      chat:
        options:
          model: ${OPENAI_MODEL:gpt-4o-mini}
```

## base-url 不正确

现象：

```text
Connection refused
404 Not Found
```

检查：

- `base-url` 是否写到了服务根地址。
- 代理或网关是否能访问。
- 服务商是否要求特殊路径。

用 curl 测试网络连通性：

```bash
curl -I https://api.openai.com
```

如果你使用的是兼容服务：

```bash
curl -I https://你的服务地址
```

注意：有些服务的 `base-url` 要写到网关根路径，有些要写到 `/v1`。以服务商文档为准。

## 依赖版本冲突

现象：

```text
NoSuchMethodError
ClassNotFoundException
```

建议：

- 使用 Spring AI BOM 管理版本。
- 不要手动混用多个 Spring AI 版本。
- Spring Boot、Spring AI、Java 版本要匹配。

检查依赖树：

```bash
mvn dependency:tree
```

只看 Spring AI：

```bash
mvn dependency:tree -Dincludes=org.springframework.ai
```

推荐写法是只在 BOM 中指定 Spring AI 版本，具体依赖不写版本：

```xml
<dependencyManagement>
    <dependencies>
        <dependency>
            <groupId>org.springframework.ai</groupId>
            <artifactId>spring-ai-bom</artifactId>
            <version>1.1.6</version>
            <type>pom</type>
            <scope>import</scope>
        </dependency>
    </dependencies>
</dependencyManagement>
```

## ChatClient.Builder 注入失败

现象：

```text
No qualifying bean of type 'org.springframework.ai.chat.client.ChatClient$Builder'
```

常见原因：

- 没有添加模型 starter，例如 `spring-ai-starter-model-openai`。
- `application.yml` 缺少必要配置。
- 自动配置被排除了。
- 当前包名不在 Spring Boot 扫描范围内。

检查启动类位置：

```text
com.llcode.springai
  SpringAiDemoApplication.java
  controller/
  service/
```

Controller 和 Service 应该在启动类所在包或子包下。

## EmbeddingModel 注入失败

RAG 示例中如果出现：

```text
No qualifying bean of type 'org.springframework.ai.embedding.EmbeddingModel'
```

通常是没有配置 embedding 模型，或没有添加对应模型 starter。

配置示例：

```yaml
spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      embedding:
        options:
          model: text-embedding-3-small
```

依赖示例：

```xml
<dependency>
    <groupId>org.springframework.ai</groupId>
    <artifactId>spring-ai-starter-model-openai</artifactId>
</dependency>
```

## RAG 检索不到内容

现象：

- `/ai/search` 返回空列表。
- `/ai/rag` 回答“资料中没有找到相关信息”。
- 模型回答和知识库内容无关。

排查顺序：

1. 确认 `vectorStore.add(documents)` 确实执行。
2. 降低 `similarityThreshold`，例如从 `0.8` 调到 `0.5`。
3. 增加 `topK`，例如从 `3` 调到 `5`。
4. 检查用户问题是否和文档语义接近。
5. 检查 embedding 模型是否配置正确。

示例：

```java
SearchRequest request = SearchRequest.builder()
    .query(question)
    .topK(5)
    .similarityThreshold(0.4)
    .build();
```

如果阈值太高，很多相关内容也会被过滤掉。

## 回答质量不稳定

可以从三点排查：

- Prompt 是否明确角色、范围和输出格式。
- 是否给了足够上下文。
- temperature 是否过高。

建议把严肃问答的 temperature 调低：

```yaml
spring:
  ai:
    openai:
      chat:
        options:
          temperature: 0.3
```

或者单次调用设置：

```java
import org.springframework.ai.openai.OpenAiChatOptions;

String answer = chatClient.prompt()
    .user("请解释 Spring AI 的 RAG 流程")
    .options(OpenAiChatOptions.builder()
        .temperature(0.3)
        .build())
    .call()
    .content();
```

## 输出没有按 JSON 格式返回

如果你希望返回对象，不要只靠自然语言提醒“请返回 JSON”。更推荐使用 `.entity()`：

```java
public record ErrorAnalysis(
    String summary,
    String possibleCause,
    String solution
) {
}
```

```java
ErrorAnalysis result = chatClient.prompt()
    .system("你是 Spring Boot 错误分析助手。")
    .user("分析这个错误：NoSuchMethodError")
    .call()
    .entity(ErrorAnalysis.class);
```

如果模型仍然输出异常，通常是：

- 模型太弱，不擅长结构化输出。
- Prompt 没有说明字段含义。
- 返回对象字段过多或层级过深。
- 用户输入太长，干扰了输出格式。

## 请求超时

现象：

```text
Read timed out
Connection timed out
```

可以先确认：

- 本机能访问模型服务。
- 代理配置正确。
- 模型服务没有限流或维护。
- Prompt 不要一次塞入过长文本。

对于长文本任务，建议先缩短输入，确认链路正常后再逐步增加上下文。

## 查看 Spring AI 调用日志

可以临时打开日志：

```yaml
logging:
  level:
    org.springframework.ai: DEBUG
    org.springframework.ai.chat.client.advisor: DEBUG
```

如果使用 `SimpleLoggerAdvisor`，可以看到 ChatClient 调用过程：

```java
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.SimpleLoggerAdvisor;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
class ChatClientConfig {

    @Bean
    ChatClient chatClient(ChatClient.Builder builder) {
        return builder
            .defaultAdvisors(new SimpleLoggerAdvisor())
            .build();
    }
}
```

注意：调试日志可能包含用户输入和模型输出，生产环境要谨慎开启。

## 最小可用排查接口

可以准备一个专门的本地排查接口：

```java
package com.llcode.springai;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
class AiSmokeTestController {

    private final ChatClient chatClient;

    AiSmokeTestController(ChatClient.Builder builder) {
        this.chatClient = builder.build();
    }

    @GetMapping("/ai/smoke-test")
    String smokeTest() {
        return chatClient.prompt()
            .user("只回答 Spring AI OK")
            .call()
            .content();
    }
}
```

请求：

```bash
curl http://localhost:8080/ai/smoke-test
```

如果这个接口能通，再去排查复杂 Prompt、RAG 或业务接口。

## 排查清单

每次遇到问题，按这个清单走：

- `OPENAI_API_KEY` 是否存在。
- `base-url` 是否正确。
- `model` 是否是服务商支持的 Chat 模型。
- embedding 模型是否单独配置。
- Maven 依赖是否只使用一个 Spring AI 版本。
- Controller 是否在启动类扫描范围内。
- Function Calling 工具是否通过 `.tools(...)` 或 `.defaultTools(...)` 暴露。
- `@Tool` 和 `@ToolParam` 描述是否清楚。
- RAG 文档是否已经写入 VectorStore。
- `topK` 和 `similarityThreshold` 是否过严。
- 是否开启了足够日志，但没有泄露敏感信息。
