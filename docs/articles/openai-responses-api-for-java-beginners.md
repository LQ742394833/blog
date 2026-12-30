---
title: OpenAI Responses API 入门：为什么 2026 年做新的 Java AI 接口，不该再从 Chat Completions 开始
description: 面向有 Java 和 Spring Boot 基础、但 AI 经验较少的读者，系统讲清 OpenAI Responses API 的定位、与 Chat Completions 的区别、在 Spring Boot 中的接入方式、工程落地边界与常见误区。
date: 2026-06-22
tags:
  - OpenAI
  - Responses API
  - Spring Boot
  - Java
  - AI 工程化
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L1-入门
articleType: guide
---

# OpenAI Responses API 入门：为什么 2026 年做新的 Java AI 接口，不该再从 Chat Completions 开始

如果你这两年一直在看 Java 圈的大模型接入文章，最常见的起手式大概率还是：

1. 组一段 `messages`。
2. 调一次 Chat Completions。
3. 拿回一段文本。

这个方式并没有“错”，因为 OpenAI 官方文档明确说明，**Chat Completions 仍然受支持**。  
但如果你现在是 2026 年做一个新的 AI 应用，尤其是准备做多轮对话、工具调用、内置检索、多模态输入或者更像 Agent 的工作流，继续把 Chat Completions 当作默认起点，就容易从第一天开始把架构搭在旧抽象上。

OpenAI 官方的最新文档已经把方向说得很明确：

- **Responses API 是新的核心 API 原语。**
- **对于新项目，推荐优先使用 Responses API。**

这篇文章不追求把所有新名词一次讲完，而是重点帮你建立一个适合 Java / Spring Boot 初学者的工程认知：

1. Responses API 到底比 Chat Completions 多了什么。
2. 为什么它更适合新的 AI 应用。
3. Spring AI 当前的支持边界在哪里。
4. 在 Spring Boot 项目里，应该怎么接、怎么分层、怎么避坑。

## 背景与问题

很多后端同学第一次做 AI 接口时，往往会把它当成“更聪明的文本接口”：

```text
用户问题 -> 拼 Prompt -> 调模型 -> 返回答案
```

这个理解只覆盖了最基础的单轮文本生成。  
但真实业务很快就会往下走：

- 用户会继续追问，要求保留上下文；
- 系统要查网页、查文件、调用函数；
- 任务可能执行较久，不适合一直同步阻塞；
- 你希望把一次 AI 调用拆成多轮、有状态、可追踪的过程。

这时你会发现，传统 `messages + choices[0].message.content` 这种心智越来越吃力。  
原因不是它完全不能用，而是它表达能力开始落后于新需求。

OpenAI 官方在迁移文档里把 Responses API 定义为：

- 统一接口；
- 适合构建 agent-like 应用；
- 原生支持工具、多轮状态、多模态输入。

如果你继续把 AI 能力都塞进 Chat Completions 的旧接口抽象里，常见问题会越来越明显：

- 多轮状态管理越来越别扭；
- 工具调用链路不好组织；
- 内置工具能力接得不自然；
- 后续切到更复杂能力时改造成本更高。

## 先把核心概念讲清楚

## 1. Responses API 不是“又一个新名字”，而是新的主入口

OpenAI 官方 API Overview 现在把接口面清楚分成几类，其中 **Responses** 被定位为：

- 直接模型请求；
- 工具使用；
- 图像、文本等输入；
- 有状态交互。

迁移文档也明确写到：**虽然 Chat Completions 仍然支持，但新项目推荐使用 Responses API。**

对 Java 开发者来说，这句话的工程含义很重要：

> 如果你是在设计一个新的 AI 接入层，默认应该先思考 Responses API 是否更适合，而不是继续把 Chat Completions 当作唯一入口。

## 2. Responses 的输入输出不再只围绕 `message`

OpenAI 官方迁移文档指出：

- Chat Completions 的核心输入输出单元是 `message`；
- Responses API 使用的是更通用的 `items`；
- 一个 item 可以是普通消息，也可以是函数调用、函数结果等其他类型。

这意味着 Responses 更接近“模型执行过程”的真实结构，而不是把很多不同含义都揉进一个 message 对象里。

对于初学者，先记住这个结论就够了：

- 如果你只做最简单文本问答，两个接口都能用。
- 如果你要进入工具调用、内置搜索、状态化交互，Responses 的抽象更顺手。

## 3. Responses 原生支持有状态交互，但要分清两种状态

这是最容易混淆的部分。

官方文档里至少有两套常见做法：

| 方式 | 怎么理解 | 更适合什么场景 |
| --- | --- | --- |
| `previous_response_id` | 把上一轮响应作为下一轮上下文链起来 | 线性多轮对话、单链路追问 |
| `conversation` | 把输入输出 item 挂到一个 conversation 下 | 更长期、可独立管理的会话 |

另外，官方文档还说明：

- `store: true` 可用于保持状态；
- Responses 默认会存储生成结果，可后续检索；
- 即使使用 `previous_response_id`，前面链路里的输入 token 仍会按输入计费。

这里最重要的认知是：

**“有状态”不等于“免费复用上下文”。**

很多初学者容易误以为用了 `previous_response_id`，后续轮次就不再计算前文成本。官方迁移文档明确说明，这个理解不成立。

## 4. Responses 把工具能力放到了主路径里

OpenAI 官方工具文档列出的能力包括：

- web search
- file search
- function calling
- remote MCP
- tool search

而迁移文档还强调，Responses API 是一个“agentic loop”，一次请求里可以完成多次工具调用。

这对 Java 团队的价值在于：

- 以前你要自己在应用层手搓很多“模型判断 -> 调工具 -> 回填上下文 -> 再调模型”的循环；
- 现在很多能力在 API 设计上已经直接围绕这个场景展开。

当然，这不意味着你应该一上来就把所有内置工具全开。后面会专门讲成本和治理边界。

## 5. Spring AI 当前对 Responses API 仍有边界

这篇文章最值得你记住的一条避坑信息就在这里。

根据当前 Spring AI 官方 OpenAI Chat 文档：

> 要访问 OpenAI 官方模型的实际 reasoning text，需要使用 Responses API，而这个单独的 endpoint 当前还不被该客户端支持。

也就是说，**Spring AI 当前的 OpenAI Chat 客户端并不是 Responses API 的完整封装入口。**

这不是 Spring AI “不能用”，而是你要明确它的当前边界：

- 如果你做的是常规 Chat Completions 风格接入，Spring AI 仍然很好用。
- 如果你要使用 Responses API 的新特性，尤其是它的状态、工具和新接口语义，就不要假设 Spring AI 已经帮你全包好了。

这也是本文建议的核心出发点：

**在 Spring Boot 项目里，把 Responses API 当成一个独立的 AI 网关能力来接，而不是强行塞进旧抽象。**

## 适用场景与不适用场景

## 适合优先考虑 Responses API 的场景

- 新建的多轮对话应用；
- 准备做工具调用、Web Search、File Search 的项目；
- 需要图文混合输入；
- 需要长任务异步执行；
- 希望后续继续向 Agent 工作流扩展的系统。

## 暂时不一定要急着切 Responses API 的场景

- 已上线并稳定运行的 Chat Completions 老系统；
- 只是单轮文案生成、摘要改写；
- 当前项目高度依赖 Spring AI 的现成抽象，且暂时不需要 Responses 的新增能力；
- 团队还没把最基础的提示词、评测、日志和成本治理做好。

一句话概括：

**Responses 更适合新的工程起点，但不是要求你把所有旧系统立刻重写。**

## 一个适合 Java 小白理解的落地架构

我更推荐下面这条链路：

```text
Controller
-> AI Application Service
-> OpenAI Gateway Service
-> Responses API
-> 业务侧结果对象
```

这里刻意没有直接让 Controller 去调 OpenAI，原因很简单：

- 模型调用细节变化快；
- SDK 和 API 表结构会演进；
- 你迟早要补日志、超时、重试、会话映射、成本治理。

把 Responses API 独立成一个网关层，会比把它散落在各个业务 Service 里更稳。

## 工程落地思路

## 第一步：把业务会话 ID 和 OpenAI 状态 ID 分开

真实项目里，不要直接把前端 `conversationId` 当成 OpenAI 的 `previous_response_id`。

这两个东西语义不同：

| 字段 | 作用 |
| --- | --- |
| 业务会话 ID | 你自己系统里的会话标识 |
| `previous_response_id` | OpenAI 返回的上一轮响应 ID |
| `conversation` | OpenAI 侧会话容器 ID |

更合理的做法通常是建立一张映射表，例如：

```text
business_conversation_id -> latest_response_id -> openai_conversation_id
```

这样你才能：

- 自己控制业务会话生命周期；
- 允许后续更换 AI 供应商；
- 不把外部平台 ID 直接暴露给前端。

## 第二步：先从最小文本问答接起，再逐步加状态

不要一上来就同时接：

- 多轮状态；
- web search；
- file search；
- function calling；
- background mode。

更稳妥的顺序通常是：

1. 先完成最小文本请求；
2. 再加 `previous_response_id` 跑通多轮；
3. 再补会话映射；
4. 最后再加工具和异步长任务。

## 第三步：把长任务和短任务分开设计

OpenAI 官方 Responses Create 文档明确提供了 `background` 参数，用于把响应放到后台运行。

这对 Java 后端很重要，因为并不是所有任务都适合同步 HTTP 请求里等结果：

- 长报告生成；
- 复杂多工具推理；
- 代码解释或较长资料整理。

所以不要默认所有 AI 调用都走同步阻塞链路。  
**短任务走同步，长任务走后台模式 + 轮询或回调**，通常更合理。

## 第四步：先做成本门禁，再开内置工具

官方价格页明确列出了工具相关费用，例如：

- Web Search 有按调用计费；
- File Search 有存储和调用成本；
- Code Interpreter / Hosted Shell 还有容器会话成本；
- 工具用到的 token 仍然会按模型费率计费。

因此，**内置工具不是“顺手打开就好”的免费增强项。**

正确顺序应该是：

1. 先明确哪个接口真的需要工具；
2. 再限制可用工具集合；
3. 补调用日志、预算与告警；
4. 最后才考虑默认开启。

## Spring Boot 代码示例

下面示例故意不依赖 Spring AI 的 OpenAI Chat 封装，而是直接按官方 Responses API 做一个更清晰的网关层。  
这样写的好处是：**你不会因为框架当前边界，把新接口能力误塞进旧抽象里。**

## 1. Maven 依赖

如果你只想先用 Spring 自己的 HTTP 客户端，也可以不接官方 Java SDK。下面这个最小组合就够了：

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
</dependencies>
```

如果你希望后续使用 OpenAI 官方 Java SDK，官方 GitHub README 当前给出的 Maven 依赖是：

```xml
<dependency>
    <groupId>com.openai</groupId>
    <artifactId>openai-java</artifactId>
    <version>4.41.0</version>
</dependency>
```

这里要注意两点：

- SDK 版本会变化，落地前请以官方仓库 README 为准；
- 如果你团队已经有统一的 HTTP 客户端治理规范，先直接调 REST API 也完全合理。

## 2. 配置一个专用 `RestClient`

```java
package com.llcoding.blog.responses;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.web.client.RestClient;

/**
 * OpenAI Responses API 客户端配置。
 * <p>
 * 该配置单独维护 OpenAI 的基础地址与鉴权头，避免把外部模型调用散落到各处业务代码里。
 * </p>
 */
@Configuration
public class OpenAiResponsesConfig {

    /**
     * 构建 OpenAI Responses API 的 RestClient。
     *
     * @param apiKey OpenAI API Key
     * @return 统一配置好的 HTTP 客户端
     */
    @Bean
    public RestClient openAiResponsesRestClient(@Value("${openai.api-key}") String apiKey) {
        return RestClient.builder()
            .baseUrl("https://api.openai.com/v1")
            .defaultHeader(HttpHeaders.AUTHORIZATION, "Bearer " + apiKey)
            .defaultHeader(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
            .build();
    }
}
```

## 3. 定义最小请求和响应对象

下面故意只保留本文演示需要的关键字段，避免一开始把官方完整 JSON 全部映射进来。

```java
package com.llcoding.blog.responses;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;

/**
 * Responses API 最小请求体。
 *
 * @param model 模型名称
 * @param input 用户输入
 * @param store 是否开启状态存储
 * @param previousResponseId 上一轮响应 ID
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record ResponsesRequest(
    String model,
    String input,
    Boolean store,
    @JsonProperty("previous_response_id")
    String previousResponseId
) {
}
```

```java
package com.llcoding.blog.responses;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;

/**
 * Responses API 最小响应体。
 * <p>
 * 这里只提取演示多轮文本问答最常用的字段；真实项目应根据实际返回结构再逐步补充。
 * </p>
 *
 * @param id 本次响应 ID
 * @param output 输出 item 列表
 */
@JsonIgnoreProperties(ignoreUnknown = true)
public record ResponsesResponse(
    String id,
    List<ResponseOutputItem> output
) {

    /**
     * 输出 item。
     *
     * @param type item 类型
     * @param content 文本内容列表
     */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record ResponseOutputItem(
        String type,
        List<ResponseContentItem> content
    ) {
    }

    /**
     * 文本内容片段。
     *
     * @param type 内容类型
     * @param text 文本内容
     */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record ResponseContentItem(
        String type,
        @JsonProperty("text")
        String text
    ) {
    }
}
```

## 4. 封装一个网关服务

```java
package com.llcoding.blog.responses;

import java.util.Objects;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Service;
import org.springframework.util.Assert;
import org.springframework.web.client.RestClient;

/**
 * OpenAI Responses API 网关服务。
 * <p>
 * 该服务统一负责向 OpenAI 发起请求、解析基础响应，并返回适合业务层消费的最小结果。
 * </p>
 */
@Service
public class OpenAiResponsesGatewayService {

    private static final Logger log = LoggerFactory.getLogger(OpenAiResponsesGatewayService.class);

    private final RestClient openAiResponsesRestClient;

    public OpenAiResponsesGatewayService(RestClient openAiResponsesRestClient) {
        this.openAiResponsesRestClient = openAiResponsesRestClient;
    }

    /**
     * 发起单轮或多轮问答请求。
     *
     * @param userInput 用户本轮输入
     * @param previousResponseId 上一轮响应 ID；首轮可为空
     * @return 统一的网关结果
     */
    public ResponsesGatewayResult createTextResponse(String userInput, String previousResponseId) {
        Assert.hasText(userInput, "userInput 不能为空");

        ResponsesRequest request = new ResponsesRequest(
            "gpt-5.5",
            userInput,
            Boolean.TRUE,
            previousResponseId
        );

        ResponseEntity<ResponsesResponse> responseEntity = openAiResponsesRestClient.post()
            .uri("/responses")
            .body(request)
            .retrieve()
            .toEntity(ResponsesResponse.class);

        String requestId = responseEntity.getHeaders().getFirst("x-request-id");
        ResponsesResponse body = Objects.requireNonNull(responseEntity.getBody(), "OpenAI 响应体不能为空");

        // MAIN: 真实项目中，这里应同时记录模型、业务会话 ID、耗时、工具调用情况和 requestId，便于后续排障
        log.info("OpenAI Responses 调用完成，requestId={}, responseId={}", requestId, body.id());

        return new ResponsesGatewayResult(
            body.id(),
            extractFirstText(body),
            requestId
        );
    }

    /**
     * 从响应中提取第一段文本输出。
     *
     * @param response Responses API 响应
     * @return 文本结果
     */
    private String extractFirstText(ResponsesResponse response) {
        return response.output().stream()
            .filter(item -> "message".equals(item.type()))
            .flatMap(item -> item.content().stream())
            .filter(content -> "output_text".equals(content.type()))
            .map(ResponsesResponse.ResponseContentItem::text)
            .filter(Objects::nonNull)
            .findFirst()
            .orElseThrow(() -> new IllegalStateException("未找到可用的文本输出"));
    }
}
```

```java
package com.llcoding.blog.responses;

/**
 * 网关层统一返回结果。
 *
 * @param responseId OpenAI 返回的本轮响应 ID
 * @param text 输出文本
 * @param requestId OpenAI 请求追踪 ID
 */
public record ResponsesGatewayResult(
    String responseId,
    String text,
    String requestId
) {
}
```

上面这段代码有三个非常关键的工程点：

1. `responseId` 单独返回，便于下一轮继续传 `previous_response_id`。
2. `x-request-id` 单独打日志，方便线上报错排查。
3. 外部接口细节都关在网关层里，业务层不用直接理解 OpenAI 全量 JSON。

## 5. 在业务服务里管理“上一轮响应 ID”

```java
package com.llcoding.blog.responses;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.stereotype.Service;
import org.springframework.util.Assert;

/**
 * AI 对话应用服务。
 * <p>
 * 该服务演示如何把业务会话 ID 映射到 OpenAI 的上一轮响应 ID。
 * </p>
 */
@Service
public class AiConversationService {

    /**
     * 示例内存映射。
     * <p>
     * 生产环境应落数据库或缓存，不要直接使用进程内 Map。
     * </p>
     */
    private final Map<String, String> latestResponseIdMap = new ConcurrentHashMap<>();

    private final OpenAiResponsesGatewayService openAiResponsesGatewayService;

    public AiConversationService(OpenAiResponsesGatewayService openAiResponsesGatewayService) {
        this.openAiResponsesGatewayService = openAiResponsesGatewayService;
    }

    /**
     * 处理多轮问答。
     *
     * @param businessConversationId 业务会话 ID
     * @param question 用户问题
     * @return 问答结果
     */
    public AskReply ask(String businessConversationId, String question) {
        Assert.hasText(businessConversationId, "businessConversationId 不能为空");
        Assert.hasText(question, "question 不能为空");

        String previousResponseId = latestResponseIdMap.get(businessConversationId);
        ResponsesGatewayResult gatewayResult = openAiResponsesGatewayService.createTextResponse(question, previousResponseId);

        latestResponseIdMap.put(businessConversationId, gatewayResult.responseId());
        return new AskReply(gatewayResult.text(), gatewayResult.requestId());
    }

    /**
     * 业务层问答返回对象。
     *
     * @param answer 模型回答
     * @param requestId OpenAI 请求追踪 ID
     */
    public record AskReply(String answer, String requestId) {
    }
}
```

这一步体现的核心思想是：

- 业务层只关心“这是哪个业务会话”；
- OpenAI 的 `responseId` 只是网关内部状态；
- 两者不要混成一个字段。

## 6. 暴露一个简单接口

```java
package com.llcoding.blog.responses;

import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/**
 * Responses API 示例控制器。
 */
@RestController
public class AiConversationController {

    private final AiConversationService aiConversationService;

    public AiConversationController(AiConversationService aiConversationService) {
        this.aiConversationService = aiConversationService;
    }

    /**
     * 提交一轮对话请求。
     *
     * @param request 请求体
     * @return 问答结果
     */
    @PostMapping("/ai/responses/chat")
    public AiConversationService.AskReply chat(@RequestBody AskRequest request) {
        return aiConversationService.ask(request.businessConversationId(), request.question());
    }

    /**
     * 请求体。
     *
     * @param businessConversationId 业务会话 ID
     * @param question 用户问题
     */
    public record AskRequest(String businessConversationId, String question) {
    }
}
```

## 如果你想用官方 Java SDK，该怎么理解

OpenAI 官方 Java SDK README 当前已经明确写到：

- 与模型交互的主要 API 是 Responses API；
- Chat Completions 是“previous standard”；
- SDK 支持 Responses 的 Structured Outputs 和 Function Calling；
- SDK 支持通过原始响应访问请求 ID；
- 默认超时是 10 分钟，可自定义。

这说明两件事：

1. 如果你的项目希望更贴近官方对象模型，可以用 SDK。
2. 如果你团队已经习惯 Spring 自己的 `RestClient` / `WebClient` 治理方式，直接调 `/v1/responses` 也没有问题。

我的建议是：

- **业务早期：** 用最小 DTO + `RestClient` 更容易看清协议。
- **能力变复杂后：** 再评估是否切到官方 SDK，减少手写协议对象。

## 常见坑

## 1. 以为 `previous_response_id` 会自动省掉历史输入成本

不会。  
官方迁移文档明确说明：即使使用 `previous_response_id`，链路里的前序输入 token 仍然会按输入 token 计费。

所以它解决的是：

- 状态管理；
- 交互连续性；
- 更自然的多轮上下文。

它**不等于**“历史上下文免费复用”。

## 2. 把 `store: true` 当成合规万能开关

也不要这样理解。

官方文档说明：

- `store` 决定是否为后续检索存储模型响应；
- 某些有 Zero Data Retention 要求的组织，不能按这种方式使用有状态能力；
- 对这类场景，官方还提供了与 encrypted reasoning 相关的做法。

所以是否能用 `store: true`，要和你公司的合规要求一起判断，不是“看到多轮好用就默认开”。

## 3. 看到内置工具很强，就全部默认打开

这通常会带来三类问题：

- 成本失控；
- 调用链变长；
- 结果可解释性下降。

尤其是 Web Search、File Search、Code Interpreter 这些能力，都已经在官方价格页单列了费用项。  
如果没有预算上限和日志，你很快就会不知道成本到底是模型本身贵，还是工具调用贵。

## 4. 强行要求 Spring AI 当前直接替你封装 Responses API 全能力

根据当前 Spring AI 官方文档，这个期待并不成立。  
如果你明明要的是 Responses 的能力，却还按旧的 OpenAI Chat 抽象去套，最后通常会出现：

- 能力接不全；
- 状态语义不清；
- 日志和调试点不够自然。

正确做法不是“等框架自动支持一切”，而是先把 AI 网关边界设计好。

## 5. 业务会话 ID、OpenAI `responseId`、OpenAI `conversation` 混着用

这是后面最容易造成脏数据和串会话的问题。

建议一开始就明确：

- 前端看到的是业务会话 ID；
- 网关层保存 OpenAI 的状态 ID；
- 数据库里有明确映射关系。

## 实践建议

## 建议一：先按“网关服务”思路接入

不要让每个业务模块都自己拼 `/v1/responses`。  
统一网关层之后，后面补：

- 重试；
- 超时；
- requestId 日志；
- 审计；
- 成本指标；

都会容易很多。

## 建议二：首版只做一个状态策略

不要同时上：

- `previous_response_id`
- `conversation`
- `store: true`
- `store: false + encrypted reasoning`

首版先选一种最符合你业务的策略。  
对绝大多数入门项目，我更建议先从 **`previous_response_id` 链式多轮** 开始，因为它更容易理解，也更容易观察。

## 建议三：长任务尽快和 `background` 模式分流

如果你已经开始遇到：

- 单次请求几十秒；
- 工具调用链很长；
- 需要轮询任务状态；

那就不要继续把它假装成普通同步接口。  
这类任务应该尽快拆到后台模式。

## 建议四：把“能不能用”改成“值不值得默认用”

尤其是内置工具和状态能力。  
很多功能不是不能用，而是：

- 是否值得为这个业务默认打开；
- 是否有预算上限；
- 是否有合规依据；
- 是否有排障路径。

这才是企业级项目要问的问题。

## 建议五：涉及价格、模型名、工具费率时，不要写死在代码和文章结论里

OpenAI 的模型、工具和价格页面都可能更新。  
本文只引用了当前官方价格页里“工具能力存在单独计费项”这一类稳定结论，具体单价请以你实际查看当天的官方页面为准。

## 总结

如果你今天要做一个新的 Java AI 接口，最应该先更新的，不是某个类库版本，而是你的接口心智：

- 不要再默认把 AI 接口理解成“单轮字符串进、字符串出”。
- Responses API 已经是 OpenAI 官方推荐的新项目主入口。
- 它更适合多轮状态、工具调用、多模态输入和更像 Agent 的工作流。
- Spring AI 当前对 Responses API 仍有边界，所以在 Spring Boot 中更合理的做法，是把它作为独立网关能力接入。
- 工程上真正要管好的，不只是“能不能调通”，而是状态、成本、日志、会话映射和合规边界。

如果你现在已经写通了最基础的 `ChatClient` Demo，下一步非常值得你补上的，不一定是更花哨的 Prompt，而是：

**认真区分旧接口思维和新接口思维，然后用一个清晰的网关层，把 Responses API 接成可治理的企业级能力。**

## 参考资料

- [OpenAI API Overview](https://developers.openai.com/api/reference/overview/)
- [OpenAI Responses API Overview](https://developers.openai.com/api/reference/responses/overview/)
- [OpenAI Migrate to the Responses API](https://developers.openai.com/api/docs/guides/migrate-to-responses)
- [OpenAI Responses Create API](https://developers.openai.com/api/reference/resources/responses/methods/create/)
- [OpenAI Using Tools Guide](https://developers.openai.com/api/docs/guides/tools)
- [OpenAI API Pricing](https://developers.openai.com/api/docs/pricing)
- [OpenAI Java SDK README](https://github.com/openai/openai-java)
- [Spring AI OpenAI Chat Reference](https://docs.spring.io/spring-ai/reference/api/chat/openai-chat.html)
