---
title: Spring AI ChatClient 流式输出入门：让你的 Java AI 接口先实时返回，再谈复杂 Agent
description: 面向 Java 与 Spring Boot 初学者，系统讲清 Spring AI ChatClient 流式输出、SSE 接口设计、适用边界、常见坑与工程落地建议。
date: 2026-06-08
tags:
  - Spring AI
  - ChatClient
  - 流式输出
  - SSE
  - Spring Boot
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L1-入门
articleType: guide
---

# Spring AI ChatClient 流式输出入门：让你的 Java AI 接口先实时返回，再谈复杂 Agent

很多 Java 开发者第一次做 AI 接口时，会先写出一个“同步一次性返回”的版本。这个版本适合验证功能，但一旦进入真实业务，很快就会遇到三个问题：

- 用户要等很久才看到完整答案，体感像“卡住了”。
- 长回答一旦失败，前面已经生成的内容也拿不到。
- 前端很难做出像聊天助手那样边生成边显示的体验。

这就是流式输出要解决的问题。它不是“更高级的炫技”，而是 AI 接口从 Demo 走向可用产品时非常常见的一步。

本文面向有 Java / Spring Boot 基础、但 AI 工程经验还不多的读者，重点讲清下面几件事：

- Spring AI 的流式输出到底是什么。
- `ChatClient` 里同步调用和流式调用有什么区别。
- 为什么很多项目会配合 SSE 一起使用。
- 哪些场景适合流式输出，哪些场景不适合。
- 在 Spring Boot 项目里应该怎么落地，常见坑有哪些。

## 背景与问题

先看一个很典型的接口：

```java
String answer = chatClient.prompt()
    .user(question)
    .call()
    .content();
```

这个写法本身没有问题，适合：

- 后台管理里的短文本补全。
- 内部脚本或批处理任务。
- 本地快速验证模型能不能通。

但如果你的接口要直接服务前端聊天页面，问题就会出来：

1. 模型需要 10 秒，前端这 10 秒只能干等。
2. 如果网络在第 9 秒断掉，前 8 秒已经生成的内容用户也看不到。
3. 用户会误以为接口超时、后端卡死、模型不可用。

所以，很多聊天类 AI 应用并不是“等模型全写完再返回”，而是边生成边推给前端。

这时候就会进入一个常见链路：

```text
浏览器 -> SSE/流式 HTTP -> Spring Boot -> Spring AI ChatClient -> 模型服务
```

先理解这一点很重要：**流式输出的核心价值，不是让模型更聪明，而是让响应过程更可感知。**

## 先分清：流式输出不等于 WebSocket

初学者最容易混淆这两个概念。

| 方案 | 更像什么 | 典型用途 |
| --- | --- | --- |
| 同步 HTTP | 一次性把整份答案交回来 | 短请求、离线任务、后端内部调用 |
| SSE | 服务端持续往浏览器推文本片段 | AI 聊天、进度展示、实时日志 |
| WebSocket | 前后端双向长连接 | 高频互动、多人协作、复杂实时系统 |

对于“模型不断吐字，前端不断显示”的场景，SSE 往往已经够用，而且接入成本通常比 WebSocket 更低。

Spring Framework 官方文档也明确把 `text/event-stream` 作为 Server-Sent Events 的标准媒体类型，Spring MVC 对这类流式响应有直接支持。

所以很多 Java AI 项目第一步不会急着上 WebSocket，而是先把下面这件事做好：

**后端返回 `text/event-stream`，前端用 `EventSource` 或兼容方案持续接收模型输出。**

## Spring AI 里的核心概念

### 1. `call()` 是一次性返回

`ChatClient` 的同步调用方式你大概率已经见过：

```java
String answer = chatClient.prompt()
    .user("请用通俗语言解释什么是 RAG")
    .call()
    .content();
```

它的特点很直接：

- 后端拿到完整回答后再返回。
- 编程模型简单。
- 适合短回答和内部系统。

但它不适合“边生成边展示”。

### 2. `stream()` 是流式返回

根据 Spring AI 官方 `ChatClient` 参考文档，`stream()` 可以拿到异步流式结果，最常见的是：

```java
Flux<String> output = chatClient.prompt()
    .user("Tell me a joke")
    .stream()
    .content();
```

这说明两个关键点：

- `stream()` 走的是流式调用链，而不是同步调用链。
- `content()` 返回的是 `Flux<String>`，也就是一段一段吐出的文本片段。

如果你不只想拿纯文本，也可以流式获取 `ChatResponse`。这更适合你需要保留更多响应元信息的场景。

### 3. 流式输出本质上是“分片返回”

初学者可以先把它理解成：

- 同步调用：等全文生成完，再一次性返回。
- 流式调用：模型每生成一小段，就先返回一小段。

这并不意味着每一段都一定是完整句子。实际效果通常是：

- 有时按词返回；
- 有时按短语返回；
- 有时按几字符一批返回；
- 具体粒度和底层模型、网关、SDK 实现有关。

所以工程上不要假设“每次收到的字符串都恰好是一句话”。

### 4. `Flux<String>` 是后端接口层常见承载方式

如果你已经接触过 Reactor，可以把 `Flux<String>` 看成“持续到达的多个文本片段”。

对于 Java 后端开发来说，它解决的是：

- 如何把模型的分片结果继续向上游传递；
- 如何让 Controller 不必等到全量结果才写回响应。

即使你平时主要写 Spring MVC，也值得至少理解 `Flux` 这种返回形态，因为它在 AI 流式接口里很常见。

## 适用场景与不适用场景

### 适合流式输出的场景

- 聊天问答助手。
- 代码解释、文档总结、方案生成这类输出较长的接口。
- 希望用户尽快看到“模型已经开始回答”的前台页面。
- 需要把生成过程和前端交互体验做得更自然的应用。

### 不太适合优先上流式输出的场景

- 返回内容很短，几十到一两百字就结束。
- 后端真正关心的是最终结构化结果，而不是中间生成过程。
- 需要先统一校验、过滤、脱敏后才能返回给前端。
- 一次请求里还要穿插大量工具调用、人工审批或事务性动作。

一句话总结：

**如果你想优化“用户等待体验”，流式输出通常很值；如果你更关心“最终一次性交付的稳定结构”，同步返回可能更简单。**

## 一个适合小白理解的最小落地方案

建议你先用最小链路跑通：

```text
浏览器 -> GET /ai/stream -> Spring Boot Controller -> ChatClient.stream() -> Flux<String> -> SSE
```

先不要一上来就把会话记忆、RAG、Tool Calling、鉴权、审计、限流全部堆进去。先确认一件事：

**从模型吐字，到浏览器逐步显示，这条链路是不是通的。**

## 依赖与基础配置示例

下面示例仍然以最常见的 Spring Boot + Spring AI + OpenAI 风格配置来说明。真正落地时，请以你项目当前使用的 Spring AI 版本和具体模型供应商文档为准。

### Maven 依赖示例

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
</dependencies>
```

这里故意只保留最小依赖，方便你先把思路跑通。

### YAML 配置示例

```yaml
spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      chat:
        options:
          model: gpt-4.1-mini
          temperature: 0.7
```

这里要注意三点：

- 模型名会变化，不能照抄旧文章。
- 不同供应商即使兼容 OpenAI 风格接口，模型名也可能完全不同。
- 某些模型或网关支持同步调用，不代表一定支持你预期的流式行为。

如果你使用的是 OpenAI Chat 集成，Spring AI 当前官方文档还列出了 `spring.ai.openai.chat.options.stream-usage` 这样的流式专属配置项，用来在流式响应里附带整次请求的 token usage 信息。但这属于供应商相关能力，不是所有模型接入都统一支持。

## Controller 落地示例

下面给一个适合入门理解的示例。重点不是“花式封装”，而是先把接口形态写对。

```java
package com.llcoding.blog.ai.streaming;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import reactor.core.publisher.Flux;

/**
 * AI 流式输出控制器。
 *
 * <p>职责：对外提供基于 SSE 的 AI 文本流式接口，
 * 适合前端聊天页面或实时内容生成场景。</p>
 */
@RestController
public class StreamingChatController {

    private final ChatClient chatClient;

    public StreamingChatController(ChatClient.Builder chatClientBuilder) {
        this.chatClient = chatClientBuilder.build();
    }

    /**
     * 以 SSE 方式流式返回模型输出内容。
     *
     * @param message 用户输入的问题
     * @return 按片段持续输出的模型文本内容
     */
    @GetMapping(path = "/ai/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public Flux<String> stream(@RequestParam String message) {
        return chatClient.prompt()
            .system("""
                你是一个面向 Java 初学者的 AI 助手。
                回答要准确、易懂、分步骤说明。
                无法确认的信息必须明确说明不确定。
                """)
            .user(message)
            .stream()
            .content();
    }
}
```

这段代码里最关键的是两处：

1. `produces = MediaType.TEXT_EVENT_STREAM_VALUE`
2. `stream().content()`

第一处决定这是一个 SSE 风格的流式响应；第二处决定你拿到的是模型逐步吐出的文本流。

## 前端如何理解这个接口

如果前端是浏览器页面，常见思路是持续接收每段文本，然后不断拼接到消息框里。

一个极简示意：

```javascript
const eventSource = new EventSource("/ai/stream?message=" + encodeURIComponent("解释一下什么是向量数据库"));

let fullText = "";

eventSource.onmessage = (event) => {
  fullText += event.data;
  document.querySelector("#answer").textContent = fullText;
};

eventSource.onerror = () => {
  eventSource.close();
};
```

真实项目里通常不会长期直接用 `GET + queryString` 承载复杂 prompt，而会进一步处理：

- 参数鉴权；
- 会话 ID；
- 用户身份；
- 中断控制；
- 错误事件；
- 历史消息拼装。

但入门阶段先理解“后端不断推，前端不断拼”就够了。

## 如果你想拿更完整的响应对象

有些场景下你不只关心文本，还关心底层响应对象。Spring AI 官方 `ChatClient` 文档说明，流式接口除了 `content()`，也可以使用 `chatResponse()`。

这适合你后续要做：

- 更细粒度日志记录；
- 响应元信息分析；
- 对接特定供应商的扩展字段；
- 调试分片行为。

但对初学者来说，第一步仍然建议先从 `Flux<String>` 入手。因为它最容易直接映射到前端“边打字边显示”的需求。

## 工程落地时最重要的设计点

### 1. 先决定输出协议，再决定前端组件

很多项目一上来就纠结用哪个聊天 UI 组件，反而忽略了最关键的一层：后端接口协议。

你至少要先定清楚：

- 是返回纯文本 SSE，还是自定义事件结构；
- 是只传文本片段，还是连状态、traceId、错误码一起传；
- 前端收到结束信号后，如何收尾和落库；
- 断连后是否允许重试或续传。

如果协议先没定清楚，后面前后端会反复返工。

### 2. 别假设每个分片都“正好可展示”

流式分片非常容易出现这些情况：

- 半个单词；
- 一段 Markdown 代码块还没闭合；
- JSON 还没拼完；
- 标题和正文被拆在不同片段里。

所以：

- 如果只是文本聊天，前端可以边收边拼。
- 如果你要流式输出 JSON，复杂度会明显升高。
- 如果最终必须得到稳定结构化结果，通常要在后端或前端做聚合后再解析。

Spring AI 官方文档也明确提到，当前并没有直接提供“响应式 `stream()` 直接转 Java 实体”的便捷方法；需要先聚合响应，再用 Structured Output Converter 做转换。

### 3. Spring MVC 能流，但不等于完全非阻塞

这是很多 Java 初学者会忽略的重点。

Spring Framework 官方文档说明：

- Spring MVC 可以返回 `Flux` 这类多值流，并配合 `text/event-stream` 做流式响应。
- 但在 MVC 场景下，写入响应本身仍然是阻塞式的。
- Spring 会把这些阻塞写操作放到单独线程执行，避免阻塞上游流。

这意味着什么？

- 本地 Demo 往往没问题。
- 一旦并发上来，线程池配置就会开始影响吞吐和稳定性。
- 如果你准备长期承载大量流式请求，必须关注异步执行器配置。

也就是说，**“能跑通”不等于“适合上量”。**

### 4. 断连和超时要提前设计

流式接口不是一次性请求，断连概率比普通 JSON 接口更高。

你要提前想清楚：

- 浏览器主动关闭页面怎么办；
- 网关空闲超时怎么办；
- Nginx 或云负载均衡会不会把长连接切掉；
- 模型响应很慢时，前端如何提示“仍在生成”；
- 后端是否需要发心跳。

Spring Framework 官方文档在流式响应场景下也特别提醒，要定期发送数据，因为客户端断开通常只有在写响应失败时才会被发现。在 SSE 场景里，这种定期输出可以是业务数据，也可以是心跳事件。

### 5. 不要把所有逻辑都堆在 Controller

很多入门代码会把这些逻辑全堆在一个接口里：

- prompt 拼接；
- 会话上下文读取；
- 安全过滤；
- 审计日志；
- 响应流式输出；
- 异常处理。

短期能跑，长期会很难维护。

更稳妥的方式通常是拆层：

```text
Controller -> AI 应用服务 -> Prompt 组装 / Memory / RAG / Tool -> ChatClient
```

Controller 只负责协议层，AI 业务编排放到服务层，这样后面接会话记忆、RAG、限流和审计才不会乱。

## 常见坑

### 1. 以为流式输出就是“更快完成”

流式输出改善的是“更早看到结果”，不是一定“更快结束”。

总耗时可能和同步调用接近，甚至略高。它优化的是用户感知，而不是必然优化模型总计算时间。

### 2. 直接流式输出结构化 JSON

这是非常容易踩坑的点。

如果你要求模型输出：

```json
{
  "title": "...",
  "summary": "...",
  "keywords": ["..."]
}
```

那么在流式过程中，这个 JSON 在很长一段时间里都是不完整的。前端如果边收边解析，极容易报错。

更稳妥的做法通常有两种：

- 要么同步返回结构化结果；
- 要么流式显示文本，结束后再做聚合和解析。

### 3. 误把所有模型能力都当成“流式可用”

不同供应商、不同模型、不同网关，对流式能力支持程度并不完全一样。

例如 Spring AI 当前 OpenAI Chat 文档就明确写到，某些音频相关输出能力不支持 streaming。类似这类信息都属于易变化内容，不能靠印象写代码。

### 4. 忘记网关和代理层超时

本地直连模型服务可以流，不代表到了测试或生产环境还一定流得出来。

常见拦路点包括：

- API 网关超时；
- 反向代理缓存或缓冲；
- 负载均衡空闲连接限制；
- 浏览器或前端 SDK 的默认超时策略。

很多“后端代码没问题，但前端一直等到最后一刻才一起出来”的问题，本质上不是 Spring AI 问题，而是中间层把流给缓冲了。

### 5. 缺少取消、限流和审计

流式请求通常持续更久，占连接时间更长。如果没有基础治理，系统很容易被拖垮。

至少要考虑：

- 用户能不能中途停止生成；
- 单用户并发流式请求要不要限制；
- 是否要记录模型名、耗时、token、异常原因；
- 是否需要把敏感内容在输出前做审计。

## 实践建议

如果你准备在 Spring Boot 项目里认真落地，我建议按下面顺序推进：

1. 先用 `stream().content()` 跑通最小 SSE 接口。
2. 让前端可以稳定拼接文本、停止请求、处理错误。
3. 再补日志、traceId、耗时和 token 统计。
4. 再决定是否接入会话记忆、RAG、Tool Calling。
5. 最后再评估是否需要升级为更复杂的 WebSocket 或 Agent 编排。

对很多 Java 团队来说，真正的第一步不是“马上做 Agent”，而是：

**先把一个稳定、可观察、可取消的流式问答接口做好。**

这一步做好后，后面的很多 AI 工程能力才有可靠落点。

## 总结

Spring AI 的流式输出并不神秘，本质上就是把模型生成过程拆成多个片段持续返回。

你只要先抓住这几件事，理解就会清楚很多：

- `call()` 适合同步一次性返回，`stream()` 适合实时输出。
- `stream().content()` 最容易映射到前端聊天体验。
- SSE 往往是 Java AI 聊天接口的第一步，而不是一定先上 WebSocket。
- Spring MVC 虽然支持 `Flux + text/event-stream`，但写响应仍需关注线程池和断连。
- 流式输出适合文本逐步展示，不适合想当然地直接处理未完成的结构化结果。

如果你已经会写最基本的 `ChatClient` 示例，那么下一步很值得掌握的能力，就是流式输出。它会让你的 AI 接口从“能调用模型”更进一步，变成“用户真正愿意使用”的接口。

## 参考资料

- [Spring AI Reference: Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI Reference: OpenAI Chat](https://docs.spring.io/spring-ai/reference/api/chat/openai-chat.html)
- [Spring AI API Javadoc: ChatClient.StreamResponseSpec](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/chat/client/ChatClient.StreamResponseSpec.html)
- [Spring Framework Reference: Web on Servlet Stack - Reactive Types / SSE](https://docs.spring.io/spring-framework/docs/5.3.20/reference/pdf/web.pdf)
- [Spring Framework Javadoc: MediaType.TEXT_EVENT_STREAM](https://docs.spring.io/spring-framework/docs/current/javadoc-api/org/springframework/http/MediaType.html)
