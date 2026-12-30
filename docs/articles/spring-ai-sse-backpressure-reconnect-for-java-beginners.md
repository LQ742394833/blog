---
title: Spring AI 流式响应工程化入门：SSE 背压、心跳与断线重连
description: 面向 Java 和 Spring Boot 初学者，讲清 Spring AI 流式输出如何通过 SSE 稳定交付，并处理背压、心跳、取消、断线重连与重复消息。
date: 2026-07-28
tags:
  - Spring AI
  - SSE
  - WebFlux
  - 背压
  - AI 工程化
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L2-实战
articleType: practice
---

# Spring AI 流式响应工程化入门：SSE 背压、心跳与断线重连

很多 AI Demo 只需要把 `Flux<String>` 返回给浏览器，就能看到“边生成边显示”。一旦进入真实业务，问题会迅速出现：客户端切到后台后消费变慢，模型仍在产生 token；代理层长时间没有数据就关闭连接；用户刷新页面后，前面已经生成的内容重复出现。

本文不重复介绍 `ChatClient.stream()` 的基础用法，而是把重点放在交付链路的工程化：如何让 Spring AI 产生的流在 SSE 中可取消、可观测、可恢复，并且不把一次回答错误地执行两遍。

## 一、先建立完整链路

```text
模型服务 -> Spring AI ChatClient -> Reactor Flux -> SSE 编码 -> 浏览器/EventSource
```

这里有三个容易混淆的概念：

| 概念 | 负责什么 | 典型风险 |
| --- | --- | --- |
| 模型流 | 按 token 或片段返回生成结果 | 上游超时、限流、模型错误 |
| Reactor Flux | 在 JVM 内传递异步数据 | 消费速度不一致、取消信号丢失 |
| SSE | 通过 `text/event-stream` 向浏览器单向推送事件 | 代理超时、断线、重复消费 |

SSE 只解决“服务器如何持续推送”，不会自动解决重试、消息确认或业务幂等。把这三层分开，排查问题时才能判断到底是模型、应用还是网络出了问题。

## 二、什么时候适合，什么时候不适合

适合 SSE 的场景是单向输出，例如 AI 聊天回答、文档处理进度、长任务日志。浏览器原生 `EventSource` 会持续接收事件，接入成本低。

不适合 SSE 的场景包括双向高频协作、需要客户端持续上传音频、或者必须严格按消息确认的交易流程。此时应评估 WebSocket、WebTransport 或专门的消息队列，而不是强行把 SSE 当作通用实时协议。

## 三、一个可取消的 Spring Boot 接口

Spring AI 的 `stream()` 返回 Reactor 类型。控制器直接返回 `Flux<ServerSentEvent<String>>`，订阅建立时开始请求模型，客户端断开时通过取消信号终止后续处理。

```java
/**
 * AI 流式问答接口，负责把模型输出转换为 SSE 事件。
 */
@RestController
@RequestMapping("/api/chat")
public class ChatStreamController {

    private final ChatClient chatClient;

    public ChatStreamController(ChatClient.Builder builder) {
        this.chatClient = builder.build();
    }

    /**
     * 按片段返回回答，并在结束时发送 done 事件。
     *
     * @param question 用户问题
     * @return SSE 事件流；客户端断开后 Reactor 会向上游传播取消信号
     */
    @GetMapping(value = "/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public Flux<ServerSentEvent<String>> stream(@RequestParam String question) {
        Flux<ServerSentEvent<String>> content = chatClient.prompt()
            .user(question)
            .stream()
            .content()
            .map(text -> ServerSentEvent.builder(text).event("token").build());

        return content
            .concatWithValues(ServerSentEvent.<String>builder().event("done").data("{}").build())
            .doOnCancel(() -> log.info("客户端取消 AI 流式请求"));
    }
}
```

> 示例展示核心思路，生产代码还应注入日志对象，并给每次请求绑定业务会话 ID。心跳可以在网关或独立的 SSE 编码层加入，但不要为了加入心跳而再次订阅模型流。

## 四、背压：不要让慢客户端拖垮服务

背压（backpressure）指下游消费速度低于上游生产速度时，系统如何控制数据量。AI token 通常不会瞬间产生几百万条，但并发上升后，未消费的数据仍会占用连接和内存。

建议遵循三条原则：

1. **限制单次输出**：在提示词和模型参数中设置合理的最大输出 token，避免无限生成。
2. **小批量合并**：前端不需要每个 token 都刷新，可以使用 `bufferTimeout` 将几十毫秒内的片段合并后再发事件。
3. **让取消真正传到上游**：不要在服务端把流完整收集到 `List` 后再返回，否则客户端断开也无法停止模型调用。

```java
Flux<String> batched = chatClient.prompt()
    .user(question)
    .stream()
    .content()
    .bufferTimeout(16, Duration.ofMillis(80))
    .filter(batch -> !batch.isEmpty())
    .map(batch -> String.join("", batch));
```

合并窗口不是越大越好：窗口越大，吞吐越高但首字延迟越高。应通过指标同时观察首 token 延迟、事件数量和连接内存。

## 五、断线重连与重复消息

浏览器 `EventSource` 断线后可能自动重连，但它只能重新发起 HTTP 请求，不能替你恢复业务上下文。可靠做法是：

- 为回答生成一个 `requestId`，每个事件带递增 `sequence`。
- 服务端短期保存已发送片段，重连请求携带 `Last-Event-ID` 或自定义序号。
- 服务端从下一个序号继续推送；如果缓存已过期，明确返回“需要重新生成”，不要静默拼接错误答案。
- 模型调用和持久化要有幂等键，重连不能再次扣费或重复写入最终消息。

```java
ServerSentEvent<String> event = ServerSentEvent.builder(chunk)
    .id(requestId + ":" + sequence)
    .event("token")
    .build();
```

如果业务不要求断点续传，可以关闭浏览器自动重连，改为由前端展示“连接已断开，请重试”按钮。对初学者而言，明确失败通常比自动重复执行更安全。

## 六、常见坑

### 1. 代理缓冲导致“看起来不是流式”

Nginx、网关或 CDN 可能缓冲响应。确认响应头为 `Content-Type: text/event-stream`，并按部署组件文档关闭该路径的缓冲；不要只在本地浏览器验证。

### 2. 用 `doOnComplete` 保存答案却遗漏异常

流可能以错误结束，`doOnComplete` 不会执行。持久化最终答案应同时处理成功、异常和取消三种终态，并记录 `requestId`。

### 3. 心跳被当成业务文本

心跳应使用独立的 `ping` 事件或 SSE comment，前端不要把它追加到回答内容中。

### 4. 把重连当成重试模型请求

网络重连与模型重试是两件事。模型请求已经产生部分输出时，盲目重试会得到两份答案；必须先确认幂等策略和是否支持断点续传。

## 七、落地检查清单

- 记录请求 ID、模型名、首 token 延迟、总耗时、输出 token 数和结束原因。
- 为单请求和全局并发设置上限，超过上限时快速失败。
- 对用户取消、网关超时、模型 429、模型 5xx 分别统计。
- 在浏览器切后台、移动网络切换、代理超时和客户端刷新场景下做真实测试。
- 对敏感提示词和输出内容脱敏后再写日志。

## 八、总结

Spring AI 的流式 API 让 Java 应用可以快速获得“边生成边显示”的体验，但生产可用性取决于传输层和业务层设计。先用 SSE 完成单向推送，再补齐背压、心跳、取消、断线策略和幂等记录，才能避免慢客户端拖垮服务，也避免重连后重复执行模型请求。

## 参考资料

1. [Spring AI ChatClient 官方文档](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
2. [Spring AI 流式 ChatClient 参考](https://docs.spring.io/spring-ai/reference/api/chat/streaming.html)
3. [Spring Framework Server-Sent Events 文档](https://docs.spring.io/spring-framework/reference/web/webmvc/mvc-ann-async.html#mvc-ann-async-http-streaming)
4. [WHATWG Server-sent events 规范](https://html.spec.whatwg.org/multipage/server%20sent%20events.html)
