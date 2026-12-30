---
title: OpenAI Realtime API 入门：让 Java / Spring Boot 应用做出低延迟 AI 实时会话
description: 面向有 Java 和 Spring Boot 基础、但 AI 经验不多的读者，系统讲清 OpenAI Realtime API 的定位、和普通问答接口的区别、Java 后端如何通过 WebSocket 落地，以及实时语音场景里的常见坑。
date: 2026-06-29
tags:
  - OpenAI
  - Realtime API
  - Java
  - Spring Boot
  - WebSocket
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L1-入门
articleType: guide
---

# OpenAI Realtime API 入门：让 Java / Spring Boot 应用做出低延迟 AI 实时会话

很多 Java 团队第一次接入 AI 时，通常会先做一个标准的 HTTP 问答接口：

- 用户发一段文本
- 服务端调用模型
- 等模型完整返回
- 再把结果一次性响应给前端

这种方式适合大部分“请求一次，回答一次”的场景，但它不太适合下面这类需求：

- 做语音助手，希望边说边听、尽量低延迟
- 做实时字幕、实时翻译，希望输入和输出持续流动
- 做电话机器人、客服坐席辅助，希望会话是持续连接，不是一次次 HTTP 短请求
- 做多轮实时协作，希望服务端能持续接收事件、持续发回事件

这时就要认识 `Realtime API`。

截至 **2026-06-29**，OpenAI 官方文档将实时能力单独放在 Realtime 与 Audio 体系中，明确说明：**实时会话更适合“需要低延迟的 live audio”场景，而基于请求的音频 API 更适合文件、边界明确的请求和不需要实时会话的语音生成**。这也是我们理解 Realtime API 的第一原则：**它不是普通问答接口的“升级版”，而是另一类交互模型。**

本文会重点讲清 8 件事：

1. Realtime API 到底解决什么问题
2. 它和普通 Chat / Responses API、流式输出、WebRTC 的区别
3. 哪些场景适合，哪些场景不适合
4. Java / Spring Boot 后端如何以 WebSocket 方式接入
5. 一个小白也能看懂的事件模型是什么
6. 工程落地时要管住哪些配置、状态和成本
7. 实时语音场景有哪些常见坑
8. 团队上线前应该优先做哪些治理动作

## 背景与问题

很多人会把“流式输出”和“实时会话”混为一谈。

比如你已经做过这样的能力：

- 用 `Responses API` 或 `ChatClient` 发起文本问答
- 开启流式返回，让前端边收边显示

这已经比“等完整答案再返回”更自然，但它依然属于：

> **一次请求，生成一次结果。**

Realtime API 解决的是另一个问题：

> **保持一个持续连接，让客户端和模型之间通过事件不断交换输入、状态和输出。**

在这个模式下，你不再只是“发一条 prompt，收一段 answer”，而是在维护一个会话通道。这个通道里可以不断发生：

- 发送文本输入
- 发送音频分片
- 更新 session 配置
- 请求模型立即生成回复
- 接收文本增量
- 接收音频增量
- 接收函数调用事件
- 接收限流和状态事件

如果你是 Java / Spring Boot 开发者，可以先把它类比成：

| 你熟悉的后端概念 | Realtime API 里类似的东西 |
| --- | --- |
| REST 接口一次请求一次响应 | 普通文本生成接口 |
| SSE 流式输出 | 单次请求内的增量输出 |
| WebSocket 长连接会话 | Realtime API 的核心交互方式 |
| 会话状态机 | Realtime session / conversation / response 事件流 |

## 先把核心概念讲清楚

### 1. Realtime API 不是“更快的 Chat API”

它的价值不只是快，而是：

- 交互模型不同
- 会话生命周期不同
- 输入输出模态不同
- 工程治理重点也不同

普通问答接口更关注：

- prompt 怎么拼
- 输出怎么解析
- 单次延迟和单次成本

Realtime API 更关注：

- 长连接怎么维护
- 事件顺序怎么处理
- 音频分片怎么传
- 中断、重连、超时怎么处理
- 会话状态和并发怎么隔离

### 2. 事件驱动是它的核心

OpenAI 官方 Realtime Conversations 文档展示的典型事件包括：

- `session.update`
- `conversation.item.create`
- `input_audio_buffer.append`
- `input_audio_buffer.commit`
- `response.create`
- `response.audio.delta`
- `response.output_text.delta`
- `response.done`

小白可以这样理解：

| 事件 | 通俗解释 |
| --- | --- |
| `session.update` | 先告诉模型，这个会话接下来要怎么工作 |
| `conversation.item.create` | 往对话里塞一条用户消息，可以是文本，也可以是完整音频 |
| `input_audio_buffer.append` | 不断追加音频片段 |
| `input_audio_buffer.commit` | 告诉系统，这一轮音频输入先到这里 |
| `response.create` | 明确触发模型开始响应 |
| `response.audio.delta` | 模型正在一段段返回音频 |
| `response.output_text.delta` | 模型正在一段段返回文本 |
| `response.done` | 这一轮响应结束了 |

### 3. WebSocket 和 WebRTC 不要选错

这是工程上最容易踩坑的地方之一。

OpenAI 官方的 `Realtime API with WebSocket` 文档写得很明确：**WebSocket 很适合 server-to-server 场景；浏览器和移动端更推荐 WebRTC。** 同时官方 Realtime 文档也说明，浏览器或移动端如果要安全接入，通常需要使用临时凭据（ephemeral credentials）。

所以一个非常实用的判断是：

| 场景 | 更合适的连接方式 |
| --- | --- |
| Java / Spring Boot 后端直连 OpenAI | WebSocket |
| 浏览器里做语音对话 | WebRTC 优先 |
| 移动端做低延迟音频互动 | WebRTC 优先 |
| 服务端内部做文本或音频事件编排 | WebSocket |

不要因为项目里已经有 WebSocket，就让浏览器也直接拿正式 API Key 去连 OpenAI。这既不安全，也不是官方更推荐的前端接法。

## 适用场景与不适用场景

## 适用场景

### 1. 低延迟语音助手

例如：

- 页面里的实时 AI 语音助手
- 智能坐席辅助
- 电话语音机器人

这类场景要求“说一句，就能尽快听到回复”，比起请求式接口，Realtime API 更合适。

### 2. 实时翻译与实时转写

OpenAI 当前文档把 `gpt-realtime-translate` 和 `gpt-realtime-whisper` 也放在 Realtime / Audio 体系下，这说明它非常适合“持续输入、持续输出”的语音处理链路。

### 3. 事件式多轮会话

如果你的后端需要在一个持续会话里不断：

- 收用户文本
- 收语音片段
- 调工具
- 回文本或回音频

那么用事件流管理会比每次都重新发 HTTP 请求更自然。

## 不适用场景

### 1. 普通知识问答页面

如果只是：

- 输入一个问题
- 返回一段文字

那普通 `Responses API` 或 Spring AI 的常规文本调用通常更简单，治理成本也更低。

### 2. 文件转写或批量音频处理

OpenAI 官方文档明确区分了：**文件或边界明确的请求，更适合 request-based audio APIs，而不是 Realtime session。**

换句话说：

- 会议录音文件上传转写
- 批量音频处理
- 离线字幕生成

这类任务通常不需要长连接实时会话。

### 3. 团队还没有准备好维护状态机

Realtime API 的难点不在“发请求”，而在“持续维护连接和状态”。

如果团队当前还没有准备好处理：

- 长连接生命周期
- 事件乱序
- 前后端中断恢复
- 音频缓冲
- 成本与并发治理

那就不要为了“看起来高级”而强上实时架构。

## Java / Spring Boot 工程落地思路

对于 Java 后端，首版建议把职责分成四层：

```text
Controller / WebSocket 入口
-> Realtime Application Service（编排业务会话）
-> OpenAI Realtime Gateway（只负责和 OpenAI 交互）
-> Session Registry / Event Handler / DTO
```

这里最关键的原则是：

> **不要让业务代码直接到处拼接 Realtime 事件 JSON。**

否则后面你一旦要统一处理：

- 会话 ID
- 用户隔离
- 日志审计
- 错误恢复
- 工具调用
- 音频格式
- 指标监控

就会非常痛苦。

## 一个适合入门者的最小落地方案

如果你是第一次做 Realtime，我建议先做“文本实时会话”的最小版本，不要一开始就上浏览器采集麦克风音频。

先把下面这条链路跑通：

1. Java 服务端通过 WebSocket 连接 OpenAI Realtime API
2. 服务端建立 session
3. 发一条文本消息 `conversation.item.create`
4. 再发 `response.create`
5. 持续接收文本增量
6. 收到 `response.done` 后汇总结果

这条链路跑通后，再去扩展音频输入、音频输出、工具调用，成本最低。

## 代码示例

下面示例故意保持“入门可读性优先”，重点演示：

- Java 后端怎样建立 WebSocket 长连接
- 怎样发送 `session.update`
- 怎样发送文本消息和触发响应
- 怎样接收文本增量

示例使用 JDK 自带 `java.net.http.WebSocket`，这样不依赖额外第三方 WebSocket 客户端，适合作为原理级入门。真实项目里你也可以换成团队更熟悉的客户端方案。

### 1. Maven 依赖

如果你的 Spring Boot 项目本身已经能运行 Web 模块，这里不需要额外引入 OpenAI 专用 SDK。为了保持示例最小化，只展示一个常见的 Web Starter：

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
</dependencies>
```

### 2. 配置属性

```java
package com.llcoding.blog.realtime;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * OpenAI Realtime 配置属性。
 * <p>
 * 负责集中维护 Realtime 连接所需的模型名、鉴权信息和基础地址，
 * 避免业务代码散落硬编码配置。
 * </p>
 */
@ConfigurationProperties(prefix = "openai.realtime")
public class OpenAiRealtimeProperties {

    /**
     * OpenAI API Key。
     */
    private String apiKey;

    /**
     * Realtime 模型名称。
     */
    private String model = "gpt-realtime-2";

    public String getApiKey() {
        return apiKey;
    }

    public void setApiKey(String apiKey) {
        this.apiKey = apiKey;
    }

    public String getModel() {
        return model;
    }

    public void setModel(String model) {
        this.model = model;
    }
}
```

对应配置：

```yaml
openai:
  realtime:
    api-key: ${OPENAI_API_KEY}
    model: gpt-realtime-2
```

### 3. 建立 Realtime 网关

```java
package com.llcoding.blog.realtime;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.WebSocket;
import java.nio.ByteBuffer;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.util.Assert;

/**
 * OpenAI Realtime 网关。
 * <p>
 * 负责和 OpenAI Realtime API 建立 WebSocket 连接、发送客户端事件、
 * 接收服务端事件，并把底层协议细节与业务层隔离开。
 * </p>
 */
@Component
public class OpenAiRealtimeGateway {

    private static final Logger log = LoggerFactory.getLogger(OpenAiRealtimeGateway.class);

    private final OpenAiRealtimeProperties properties;
    private final ObjectMapper objectMapper;

    public OpenAiRealtimeGateway(OpenAiRealtimeProperties properties, ObjectMapper objectMapper) {
        this.properties = properties;
        this.objectMapper = objectMapper;
    }

    /**
     * 发起一次最小文本实时会话。
     * <p>
     * 该示例只演示最基础的事件链路：
     * 先更新 session，再写入用户文本消息，最后触发模型生成响应。
     * </p>
     *
     * @param userText 用户输入文本
     * @return 汇总后的文本结果
     * @throws Exception 连接异常、超时异常或协议处理异常
     */
    public String askText(String userText) throws Exception {
        Assert.hasText(userText, "userText 不能为空");

        CountDownLatch doneSignal = new CountDownLatch(1);
        StringBuilder answerBuilder = new StringBuilder();
        ConcurrentLinkedQueue<String> eventTypes = new ConcurrentLinkedQueue<>();

        WebSocket.Listener listener = new WebSocket.Listener() {

            @Override
            public void onOpen(WebSocket webSocket) {
                log.info("OpenAI Realtime WebSocket 已建立连接");
                WebSocket.Listener.super.onOpen(webSocket);
            }

            @Override
            public CompletionStage<?> onText(WebSocket webSocket, CharSequence data, boolean last) {
                try {
                    JsonNode event = objectMapper.readTree(data.toString());
                    String eventType = event.path("type").asText();
                    eventTypes.add(eventType);

                    // MAIN: 文本实时会话里最常用的就是持续接收文本增量，直到响应结束。
                    if ("response.output_text.delta".equals(eventType)) {
                        answerBuilder.append(event.path("delta").asText());
                    }

                    if ("response.done".equals(eventType)) {
                        doneSignal.countDown();
                    }
                } catch (Exception ex) {
                    log.error("解析 Realtime 服务端事件失败", ex);
                    doneSignal.countDown();
                }
                return WebSocket.Listener.super.onText(webSocket, data, last);
            }

            @Override
            public CompletionStage<?> onBinary(WebSocket webSocket, ByteBuffer data, boolean last) {
                return WebSocket.Listener.super.onBinary(webSocket, data, last);
            }

            @Override
            public void onError(WebSocket webSocket, Throwable error) {
                log.error("Realtime WebSocket 异常", error);
                doneSignal.countDown();
            }
        };

        HttpClient httpClient = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(10))
            .build();

        String realtimeUrl = "wss://api.openai.com/v1/realtime?model=" + properties.getModel();
        WebSocket webSocket = httpClient.newWebSocketBuilder()
            .header("Authorization", "Bearer " + properties.getApiKey())
            .buildAsync(URI.create(realtimeUrl), listener)
            .join();

        sendEvent(webSocket, Map.of(
            "type", "session.update",
            "session", Map.of(
                "type", "realtime",
                "model", properties.getModel(),
                "output_modalities", new String[] {"text"}
            )
        ));

        sendEvent(webSocket, Map.of(
            "type", "conversation.item.create",
            "item", Map.of(
                "type", "message",
                "role", "user",
                "content", new Object[] {
                    Map.of(
                        "type", "input_text",
                        "text", userText
                    )
                }
            )
        ));

        sendEvent(webSocket, Map.of(
            "type", "response.create",
            "response", Map.of(
                "output_modalities", new String[] {"text"}
            )
        ));

        boolean completed = doneSignal.await(30, TimeUnit.SECONDS);
        webSocket.sendClose(WebSocket.NORMAL_CLOSURE, "done").join();

        if (!completed) {
            throw new IllegalStateException("Realtime 会话等待超时，未在预期时间内收到 response.done");
        }

        log.info("Realtime 文本会话完成，事件序列={}", eventTypes);
        return answerBuilder.toString();
    }

    /**
     * 发送客户端事件。
     *
     * @param webSocket WebSocket 连接
     * @param event 事件对象
     * @throws Exception 序列化异常
     */
    private void sendEvent(WebSocket webSocket, Map<String, Object> event) throws Exception {
        String payload = objectMapper.writeValueAsString(event);
        CompletableFuture<WebSocket> future = webSocket.sendText(payload, true);
        future.join();
    }
}
```

### 4. 提供一个测试入口

```java
package com.llcoding.blog.realtime;

import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/**
 * Realtime 文本演示控制器。
 * <p>
 * 负责暴露一个最小测试入口，帮助开发阶段快速验证
 * Java 服务端到 OpenAI Realtime API 的连接链路是否正常。
 * </p>
 */
@RestController
public class RealtimeDemoController {

    private final OpenAiRealtimeGateway openAiRealtimeGateway;

    public RealtimeDemoController(OpenAiRealtimeGateway openAiRealtimeGateway) {
        this.openAiRealtimeGateway = openAiRealtimeGateway;
    }

    /**
     * 发起一次最小文本实时会话。
     *
     * @param request 请求体
     * @return 模型实时输出结果
     * @throws Exception Realtime 会话异常
     */
    @PostMapping("/ai/realtime/text")
    public String askText(@RequestBody AskRequest request) throws Exception {
        return openAiRealtimeGateway.askText(request.text());
    }

    /**
     * 最小文本请求体。
     *
     * @param text 用户输入内容
     */
    public record AskRequest(String text) {
    }
}
```

## 如果以后扩展到实时音频，要理解什么

当你从“文本实时会话”走向“语音实时会话”，最大的变化不是模型，而是输入输出链路。

OpenAI 官方文档给出的典型流程是：

1. `session.update` 设置音频格式、输出模态、语音参数
2. 多次发送 `input_audio_buffer.append`
3. 发送 `input_audio_buffer.commit`
4. 发送 `response.create`
5. 持续接收 `response.audio.delta`

这说明音频模式的关键不是“一次传完整文件”，而是“持续传片段、持续收片段”。

对于 Java 团队，建议把音频处理拆开：

- 前端或终端设备负责采集音频
- 中间层负责编码、分片、节流
- Java 后端负责会话控制、权限、审计、工具调用、业务编排

不要让首版项目一上来就把“采集、编码、传输、会话、播放、业务逻辑”全部塞进一个服务里。

## 常见坑

## 1. 把 Realtime 当成普通 HTTP 接口来写

比如很多人会下意识做成：

- 建连接
- 发一条消息
- 收到一点结果
- 马上关连接

这样虽然“能跑”，但没有发挥 Realtime 的核心价值。Realtime 更适合承载一个持续会话，而不是每次都重新建立连接。

## 2. 浏览器直接使用正式 API Key

这是明显的安全问题。

OpenAI 官方当前文档已经明确区分：

- 服务端直连可以用标准 API Key
- 浏览器 / 移动端更适合通过 WebRTC + 临时凭据接入

因此浏览器侧不要直接暴露正式密钥。

## 3. 忽视事件顺序和完成标志

Realtime 会收到很多事件，不是只有文本增量。

如果你只盯着 `response.output_text.delta`，却没有认真处理：

- `response.done`
- 错误事件
- 限流事件
- 工具调用事件

最终非常容易出现：

- 文本拼接不完整
- UI 提前结束
- 服务端状态未清理
- 一次会话串到下一次会话

## 4. 一开始就强上音频全链路

音频实时会话的复杂度比文本高很多，至少多了：

- 音频采集
- 编码格式
- 采样率
- 分片策略
- 网络抖动处理
- 播放缓冲
- VAD（语音活动检测）

OpenAI 官方示例里已经展示了 `turn_detection` 等配置。对于入门团队，建议先做文本实时链路，再扩展音频。

## 5. 忽略成本结构

截至 **2026-06-29**，OpenAI 官方 Pricing 页面显示：

- `gpt-realtime-2` 的 **Text Input** 为 `$4.00 / 1M tokens`
- `Cached input` 为 `$0.40 / 1M tokens`
- **Text Output** 为 `$24.00 / 1M tokens`
- **Audio Input** 为 `$32.00 / 1M tokens`
- **Audio Output** 为 `$64.00 / 1M tokens`

这几个数字未来可能变化，所以不要把价格硬编码进系统规则里，但它至少说明一件事：

> **实时音频比普通文本接口更需要做预算治理。**

## 工程实践建议

### 1. 首版只做文本实时会话

先验证：

- 长连接能否稳定建立
- 事件链路是否完整
- `response.done` 是否能稳定收齐
- 会话日志是否能追踪

等这条链路稳定后，再扩展音频。

### 2. 把 OpenAI 协议层和业务层隔开

建议专门做一个 `OpenAiRealtimeGateway`，业务层不要直接关心：

- 具体事件 JSON
- WebSocket 鉴权头
- 底层模型名
- 重连细节

这样后续如果模型、事件字段或路由策略变动，影响面最小。

### 3. 明确“一个连接服务谁”

不要让一个 Realtime 连接同时服务多个最终用户请求。比较稳妥的做法是：

- 一个最终用户会话
- 对应一个受控的 Realtime session
- 在服务端做清晰的 session registry

否则非常容易发生上下文串话。

### 4. 日志和监控不要只看业务成功率

至少补齐这些指标：

- 连接建立耗时
- 首包耗时
- 每轮响应完成耗时
- 连接异常数
- 主动关闭数
- 超时数
- 会话平均时长
- 每会话输入输出 token

### 5. 对语音场景提前做降级预案

比如：

- 网络抖动严重时切回文本
- 会话过长时主动结束并重建
- 浏览器端异常时改走普通文本问答

这里的“降级”不是为了掩盖错误，而是为了防止实时通道失败时整条业务链路不可用。

## 总结

对于 Java / Spring Boot 团队，OpenAI Realtime API 最值得重视的，不是“终于可以做语音助手了”，而是它带来了一个新的工程问题域：

- 你在维护长连接，而不是一次性请求
- 你在处理事件流，而不是单个 JSON 响应
- 你在管理实时会话，而不是简单的 prompt 调用
- 你需要关注状态、并发、音频、成本和恢复能力

如果你的场景本质上是：

- 低延迟语音会话
- 实时翻译
- 实时转写
- 持续交互式 AI 助手

那 Realtime API 很值得投入。

但如果你的需求只是普通文本问答、离线文件转写或者固定请求式调用，那普通 `Responses API` 往往更简单、更稳，也更容易上线。

一句话总结：

> **Realtime API 适合“持续会话”，不适合为了追新而替代所有 AI 接口。**

## 参考资料

- [OpenAI Realtime and audio Guide](https://developers.openai.com/api/docs/guides/realtime)
- [OpenAI Realtime API with WebSocket](https://developers.openai.com/api/docs/guides/realtime-websocket)
- [OpenAI Realtime conversations Guide](https://developers.openai.com/api/docs/guides/realtime-conversations)
- [OpenAI Pricing](https://developers.openai.com/api/docs/pricing)
- [Spring Framework WebSocket Reference](https://docs.spring.io/spring-framework/reference/web/websocket.html)
