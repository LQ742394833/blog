---
title: OpenAI Background mode 入门：让 Java AI 长任务不再阻塞接口
description: 面向有 Java 和 Spring Boot 基础、但 AI 工程经验较少的读者，系统讲清 OpenAI Background mode 的定位、适用边界、Spring Boot 落地方式、常见误区与工程实践建议。
date: 2026-06-23
tags:
  - OpenAI
  - Background mode
  - Spring Boot
  - Java
  - AI 工程化
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L1-入门
articleType: guide
---

# OpenAI Background mode 入门：让 Java AI 长任务不再阻塞接口

很多 Java 开发者第一次做 AI 接口时，习惯还是传统 Web 接口思路：

```text
浏览器或前端请求 -> Spring Boot Controller -> 调模型 -> 等结果 -> 一次性返回
```

这个思路在“简单问答”“短文本改写”“一句话总结”里通常没问题，但只要任务稍微复杂一点，问题就会立刻暴露出来：

- 模型推理时间变长，HTTP 请求容易超时。
- 中间还要调用工具、检索资料、生成长内容，请求链路更不稳定。
- 用户刷新页面、网络断开、网关超时之后，后端很难优雅处理。
- 你明明想做的是“提交任务并异步查看结果”，却还在用“同步阻塞直到完成”的方式硬扛。

截至 **2026 年 6 月 23 日**，OpenAI 官方文档已经把 **Responses API** 作为新项目推荐入口，而 **Background mode** 则是这个入口下专门解决“长任务异步执行”的能力。对于 Java / Spring Boot 初学者来说，它最重要的价值不是“又一个新参数”，而是帮助你把 AI 能力从“同步接口调用”升级成“可治理的异步任务”。

这篇文章会重点讲清：

1. Background mode 到底解决什么问题。
2. 它和普通同步调用、Batch API 分别是什么关系。
3. 什么场景适合用，什么场景不适合用。
4. 在 Spring Boot 里该怎么落地。
5. 常见坑和更稳妥的工程实践是什么。

## 背景与问题

先看一个常见业务场景。

你做了一个企业内部知识助手，接口功能是“根据需求文档、代码说明、测试约束，生成一份详细的技术方案”。如果只是简单 prompt，也许十几秒还能接受；但如果任务逐渐演变成下面这样：

- 需要多轮 reasoning；
- 需要使用内置工具或函数调用；
- 输出结果是一篇长文档；
- 用户还会在结果生成中途离开页面，稍后再回来查看；

这时候如果你还坚持走同步接口，就很容易出现下面这些现象：

| 问题 | 典型表现 |
| --- | --- |
| 请求超时 | 网关、反向代理、浏览器、移动网络任一层都可能先断开 |
| 资源占用高 | Tomcat 线程、连接池、日志链路长时间被占着 |
| 用户体验差 | 页面一直 loading，不知道任务是否还活着 |
| 可恢复性差 | 连接断了以后，不知道任务是否已经完成 |
| 系统设计别扭 | 本质是异步任务，却被包装成同步问答 |

所以这里真正需要修正的不是模型，而是**接口设计思路**：

> 当任务天然是“长时间执行、结果稍后获取”时，就不应该继续把它设计成一次同步 HTTP 调用。

## 先把核心概念讲清楚

## 1. Background mode 是什么

根据 OpenAI 官方 Background mode 文档，发起 Responses API 请求时可以设置 `background: true`，让任务在后台异步执行。你的服务端不需要一直保持连接，可以后续再通过响应 ID 轮询状态。

最重要的理解是：

- 它依然属于 **Responses API**；
- 它不是另外一套独立产品；
- 它解决的是**长任务异步执行**，不是“便宜版调用”；
- 它强调的是**任务生命周期管理**，不是只看最终文本。

对于后端工程师来说，可以把它理解成：

```text
同步调用：发请求 -> 当前连接里等结果
Background mode：发请求 -> 立即拿任务句柄 -> 稍后轮询或接 webhook 拿结果
```

## 2. 它和普通 Responses 调用有什么区别

普通 Responses 调用更像：

```text
请求发出 -> 当前 HTTP 连接等待 -> 直接返回 output
```

Background mode 更像：

```text
请求发出 -> 返回 responseId 和当前状态 -> 后续查询状态 -> 完成后再取结果
```

官方文档明确提到，轮询时应该持续检查状态；只要任务还处于 `queued` 或 `in_progress`，就继续等待。一旦离开这两个状态，就进入终态，可以根据最终状态决定是否读取结果、展示失败信息或结束流程。

这意味着你的 Spring Boot 服务不应再只返回一个字符串，而应该返回一组更完整的任务信息，例如：

- 业务任务 ID
- OpenAI response ID
- 当前任务状态
- 创建时间
- 最后更新时间
- 最终结果或错误摘要

## 3. 它和 Batch API 不是一回事

这点非常容易混淆。

很多新手一看到“异步”，就把 Background mode 和 Batch API 混在一起。实际上两者定位不同：

| 能力 | 更像什么 | 更适合什么 |
| --- | --- | --- |
| Background mode | 在线异步任务 | 用户发起后，稍后回来查看结果 |
| Batch API | 离线批处理 | 不要求实时返回、按批量低成本处理 |

如果你的任务是“用户现在点了按钮，希望几分钟后能看到结果”，优先考虑 Background mode。

如果你的任务是“每天夜里把 2 万条工单统一摘要，24 小时内完成都行”，那通常更像 Batch API。

## 4. 它不是零数据保留场景的通用答案

官方 Background mode 文档说明得很直接：为了支持轮询，Background mode 会把响应数据大约保存 **10 分钟**，因此它**不兼容 Zero Data Retention（ZDR）要求**。  
官方“Your data”文档也强调了这一点。

这意味着：

- 如果你的组织对 ZDR 有硬性要求，就不能把 Background mode 当成默认方案；
- 即使接口功能上能跑通，合规前提也可能不成立；
- 是否能用，先看公司数据治理规则，不是先看代码能不能写。

这也是 AI 工程里一个很典型的误区：

> 很多能力不是“能不能调通”的问题，而是“你的业务和合规边界是否允许这样调”。

## 适用场景与不适用场景

## 更适合使用 Background mode 的场景

- 长文档生成，例如技术方案、会议纪要、研究报告。
- 工具链较长的任务，例如搜索、检索、函数调用串起来的复杂流程。
- 用户允许“提交任务，稍后查看结果”的交互方式。
- 希望前端显示任务状态，而不是一直卡在一个加载转圈。
- 后端需要支持取消任务、失败重试、结果追踪。

## 不太适合使用 Background mode 的场景

- 一两秒内就能返回的普通问答。
- 简单润色、翻译、标题生成这类短平快任务。
- 对 Zero Data Retention 有严格要求的场景。
- 结果必须在当前页面立即展示、且不能接受异步查询的交互。
- 你当前连最基础的任务状态表、异常处理、日志追踪都还没有准备好。

一句话概括：

> **短任务优先同步，长任务优先异步。**

不要把所有 AI 调用都一股脑改成 Background mode，也不要把所有长任务都继续塞进同步接口里。

## 一个适合 Java 小白理解的工程落地思路

对于 Spring Boot 项目，我更推荐下面这条主线：

```text
前端提交生成请求
-> Controller 创建业务任务
-> 调用 OpenAI Responses API（background=true）
-> 落库保存任务状态和 responseId
-> 立即返回任务编号
-> 前端轮询任务查询接口
-> 后端查询 OpenAI 响应状态并同步结果
-> 前端展示完成结果或失败原因
```

这里有一个非常关键的设计点：

> **业务任务 ID 和 OpenAI response ID 必须分开。**

不要直接把 OpenAI 返回的 `resp_xxx` 当成你系统里的主任务 ID。更合理的做法是保留两层标识：

| 字段 | 含义 |
| --- | --- |
| `taskId` | 你自己系统里的业务任务主键 |
| `openaiResponseId` | OpenAI 返回的响应 ID |

这样做的好处是：

- 前端不会直接依赖外部平台 ID；
- 后续更换模型平台或做多供应商路由时更灵活；
- 业务审计、权限控制、租户隔离都更自然；
- 取消任务、补偿任务、重试任务时更容易管控。

## Spring Boot 代码示例

下面示例重点演示“最小可理解链路”，故意不引入过多框架包装。这样你能先把协议语义和工程分层看清楚。

## 1. 请求和状态对象

```java
package com.llcoding.blog.backgroundmode;

import java.time.LocalDateTime;

/**
 * AI 后台任务状态枚举。
 * <p>
 * 该枚举用于统一表达系统内部的任务状态，避免把外部平台状态直接散落到业务层。
 * </p>
 */
public enum AiTaskStatus {

    /**
     * 任务已创建，但尚未提交到模型平台。
     */
    CREATED,

    /**
     * 任务已提交，等待平台排队或执行。
     */
    RUNNING,

    /**
     * 任务已成功完成。
     */
    SUCCEEDED,

    /**
     * 任务执行失败。
     */
    FAILED,

    /**
     * 任务已被取消。
     */
    CANCELED
}
```

```java
package com.llcoding.blog.backgroundmode;

import java.time.LocalDateTime;

/**
 * AI 后台任务实体。
 * <p>
 * 该对象演示业务侧应保存的最小关键字段，真实项目中通常会映射到数据库表。
 * </p>
 */
public class AiBackgroundTask {

    /**
     * 业务任务 ID。
     */
    private String taskId;

    /**
     * OpenAI 返回的 Response ID。
     */
    private String openAiResponseId;

    /**
     * 系统内部任务状态。
     */
    private AiTaskStatus status;

    /**
     * 用户原始请求内容。
     */
    private String prompt;

    /**
     * 最终结果文本。
     */
    private String resultText;

    /**
     * 错误摘要。
     */
    private String errorMessage;

    /**
     * 创建时间。
     */
    private LocalDateTime createdTime;

    /**
     * 最后更新时间。
     */
    private LocalDateTime updatedTime;

    // 省略 getter/setter
}
```

## 2. OpenAI 网关请求对象

```java
package com.llcoding.blog.backgroundmode;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;

/**
 * OpenAI Responses API 最小请求体。
 *
 * @param model 模型名称
 * @param input 用户输入
 * @param background 是否启用后台模式
 * @param store 是否允许平台保存状态
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record OpenAiResponseCreateRequest(
    String model,
    String input,
    Boolean background,
    Boolean store
) {
}
```

```java
package com.llcoding.blog.backgroundmode;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;

/**
 * OpenAI Responses API 最小响应体。
 * <p>
 * 这里只保留后台任务管理所需的关键字段，避免新手一开始映射整份复杂响应。
 * </p>
 *
 * @param id Response ID
 * @param status 平台任务状态
 * @param output 输出项列表
 */
@JsonIgnoreProperties(ignoreUnknown = true)
public record OpenAiResponseData(
    String id,
    String status,
    List<OutputItem> output
) {

    /**
     * 输出项。
     *
     * @param type 输出项类型
     * @param content 输出内容列表
     */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record OutputItem(
        String type,
        List<ContentItem> content
    ) {
    }

    /**
     * 文本内容项。
     *
     * @param type 内容类型
     * @param text 文本值
     */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record ContentItem(
        String type,
        @JsonProperty("text")
        String text
    ) {
    }
}
```

## 3. 配置一个专门的 RestClient

Spring Framework 官方文档说明，`RestClient` 是同步 HTTP 客户端，支持 fluent API、基础地址、默认请求头、拦截器等配置。  
对于“提交后台任务”和“轮询任务状态”这种标准 REST 交互，它非常适合做一个独立 AI 网关。

```java
package com.llcoding.blog.backgroundmode;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.web.client.RestClient;

/**
 * OpenAI 网关客户端配置。
 * <p>
 * 该配置统一维护 OpenAI 访问地址与鉴权头，避免业务层重复拼装外部请求。
 * </p>
 */
@Configuration
public class OpenAiClientConfig {

    /**
     * 构建 OpenAI RestClient。
     *
     * @param apiKey OpenAI API Key
     * @return 线程安全的 RestClient 实例
     */
    @Bean
    public RestClient openAiRestClient(@Value("${openai.api-key}") String apiKey) {
        return RestClient.builder()
            .baseUrl("https://api.openai.com/v1")
            .defaultHeader(HttpHeaders.AUTHORIZATION, "Bearer " + apiKey)
            .defaultHeader(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
            .build();
    }
}
```

## 4. 封装一个 OpenAI 网关服务

```java
package com.llcoding.blog.backgroundmode;

import java.util.Objects;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.util.Assert;
import org.springframework.web.client.RestClient;

/**
 * OpenAI Responses API 网关服务。
 * <p>
 * 该服务负责提交后台任务、查询任务状态和取消任务，统一隔离外部平台协议细节。
 * </p>
 */
@Service
public class OpenAiBackgroundGatewayService {

    private static final Logger log = LoggerFactory.getLogger(OpenAiBackgroundGatewayService.class);

    private final RestClient openAiRestClient;

    public OpenAiBackgroundGatewayService(RestClient openAiRestClient) {
        this.openAiRestClient = openAiRestClient;
    }

    /**
     * 提交后台任务。
     *
     * @param userInput 用户输入内容
     * @return OpenAI 返回的响应对象
     */
    public OpenAiResponseData createBackgroundResponse(String userInput) {
        Assert.hasText(userInput, "userInput 不能为空");

        OpenAiResponseCreateRequest request = new OpenAiResponseCreateRequest(
            "gpt-5.5",
            userInput,
            Boolean.TRUE,
            Boolean.TRUE
        );

        OpenAiResponseData response = openAiRestClient.post()
            .uri("/responses")
            .body(request)
            .retrieve()
            .body(OpenAiResponseData.class);

        OpenAiResponseData body = Objects.requireNonNull(response, "OpenAI 响应体不能为空");
        log.info("提交 OpenAI 后台任务成功，responseId={}, status={}", body.id(), body.status());
        return body;
    }

    /**
     * 查询后台任务状态。
     *
     * @param responseId OpenAI Response ID
     * @return 最新响应对象
     */
    public OpenAiResponseData retrieveResponse(String responseId) {
        Assert.hasText(responseId, "responseId 不能为空");

        OpenAiResponseData response = openAiRestClient.get()
            .uri("/responses/{responseId}", responseId)
            .retrieve()
            .body(OpenAiResponseData.class);

        return Objects.requireNonNull(response, "OpenAI 响应体不能为空");
    }

    /**
     * 取消后台任务。
     *
     * @param responseId OpenAI Response ID
     * @return 取消后的响应对象
     */
    public OpenAiResponseData cancelResponse(String responseId) {
        Assert.hasText(responseId, "responseId 不能为空");

        OpenAiResponseData response = openAiRestClient.post()
            .uri("/responses/{responseId}/cancel", responseId)
            .retrieve()
            .body(OpenAiResponseData.class);

        return Objects.requireNonNull(response, "OpenAI 响应体不能为空");
    }
}
```

## 5. 在业务服务里管理任务状态

```java
package com.llcoding.blog.backgroundmode;

import cn.hutool.core.util.IdUtil;
import java.time.LocalDateTime;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.stereotype.Service;
import org.springframework.util.Assert;

/**
 * AI 后台任务应用服务。
 * <p>
 * 该服务负责维护业务任务和 OpenAI Response 的映射关系。
 * </p>
 */
@Service
public class AiBackgroundTaskService {

    /**
     * 示例内存存储。
     * <p>
     * 生产环境应落数据库或缓存，不应只保留在当前进程内。
     * </p>
     */
    private final Map<String, AiBackgroundTask> taskStore = new ConcurrentHashMap<>();

    private final OpenAiBackgroundGatewayService openAiBackgroundGatewayService;

    public AiBackgroundTaskService(OpenAiBackgroundGatewayService openAiBackgroundGatewayService) {
        this.openAiBackgroundGatewayService = openAiBackgroundGatewayService;
    }

    /**
     * 创建后台 AI 任务。
     *
     * @param prompt 用户请求内容
     * @return 新创建的业务任务
     */
    public AiBackgroundTask createTask(String prompt) {
        Assert.hasText(prompt, "prompt 不能为空");

        OpenAiResponseData responseData = openAiBackgroundGatewayService.createBackgroundResponse(prompt);

        AiBackgroundTask task = new AiBackgroundTask();
        task.setTaskId(IdUtil.fastSimpleUUID());
        task.setOpenAiResponseId(responseData.id());
        task.setPrompt(prompt);
        task.setStatus(AiTaskStatus.RUNNING);
        task.setCreatedTime(LocalDateTime.now());
        task.setUpdatedTime(LocalDateTime.now());

        // MAIN: 这里的关键不是立即拿结果，而是先把业务任务和外部 responseId 建立映射。
        taskStore.put(task.getTaskId(), task);
        return task;
    }

    /**
     * 刷新任务状态。
     *
     * @param taskId 业务任务 ID
     * @return 刷新后的任务对象
     */
    public AiBackgroundTask refreshTask(String taskId) {
        Assert.hasText(taskId, "taskId 不能为空");

        AiBackgroundTask task = Objects.requireNonNull(taskStore.get(taskId), "任务不存在");
        OpenAiResponseData responseData = openAiBackgroundGatewayService.retrieveResponse(task.getOpenAiResponseId());

        task.setStatus(mapStatus(responseData.status()));
        task.setUpdatedTime(LocalDateTime.now());

        // MAIN: 只有在任务明确完成后才提取结果文本，避免业务层把“中间态”误当成“最终完成”。
        if (task.getStatus() == AiTaskStatus.SUCCEEDED) {
            task.setResultText(extractOutputText(responseData));
        }

        return task;
    }

    /**
     * 取消指定任务。
     *
     * @param taskId 业务任务 ID
     * @return 取消后的任务对象
     */
    public AiBackgroundTask cancelTask(String taskId) {
        Assert.hasText(taskId, "taskId 不能为空");

        AiBackgroundTask task = Objects.requireNonNull(taskStore.get(taskId), "任务不存在");
        openAiBackgroundGatewayService.cancelResponse(task.getOpenAiResponseId());
        task.setStatus(AiTaskStatus.CANCELED);
        task.setUpdatedTime(LocalDateTime.now());
        return task;
    }

    /**
     * 将 OpenAI 平台状态映射为内部状态。
     *
     * @param openAiStatus OpenAI 状态值
     * @return 系统内部状态
     */
    private AiTaskStatus mapStatus(String openAiStatus) {
        if ("completed".equals(openAiStatus)) {
            return AiTaskStatus.SUCCEEDED;
        }
        if ("queued".equals(openAiStatus) || "in_progress".equals(openAiStatus)) {
            return AiTaskStatus.RUNNING;
        }
        if ("cancelled".equals(openAiStatus)) {
            return AiTaskStatus.CANCELED;
        }
        return AiTaskStatus.FAILED;
    }

    /**
     * 提取最终输出文本。
     *
     * @param responseData OpenAI 响应对象
     * @return 结果文本
     */
    private String extractOutputText(OpenAiResponseData responseData) {
        return responseData.output().stream()
            .filter(item -> "message".equals(item.type()))
            .flatMap(item -> item.content().stream())
            .filter(content -> "output_text".equals(content.type()))
            .map(OpenAiResponseData.ContentItem::text)
            .filter(Objects::nonNull)
            .findFirst()
            .orElseThrow(() -> new IllegalStateException("未找到可用输出文本"));
    }
}
```

## 6. 对外暴露任务接口

```java
package com.llcoding.blog.backgroundmode;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/**
 * AI 后台任务控制器。
 * <p>
 * 该控制器演示“提交任务、查询任务、取消任务”三类基础接口。
 * </p>
 */
@RestController
public class AiBackgroundTaskController {

    private final AiBackgroundTaskService aiBackgroundTaskService;

    public AiBackgroundTaskController(AiBackgroundTaskService aiBackgroundTaskService) {
        this.aiBackgroundTaskService = aiBackgroundTaskService;
    }

    /**
     * 提交后台生成任务。
     *
     * @param request 请求体
     * @return 任务对象
     */
    @PostMapping("/ai/tasks")
    public AiBackgroundTask createTask(@RequestBody CreateTaskRequest request) {
        return aiBackgroundTaskService.createTask(request.prompt());
    }

    /**
     * 查询任务最新状态。
     *
     * @param taskId 业务任务 ID
     * @return 最新任务对象
     */
    @GetMapping("/ai/tasks/{taskId}")
    public AiBackgroundTask getTask(@PathVariable String taskId) {
        return aiBackgroundTaskService.refreshTask(taskId);
    }

    /**
     * 取消指定任务。
     *
     * @param taskId 业务任务 ID
     * @return 更新后的任务对象
     */
    @PostMapping("/ai/tasks/{taskId}/cancel")
    public AiBackgroundTask cancelTask(@PathVariable String taskId) {
        return aiBackgroundTaskService.cancelTask(taskId);
    }

    /**
     * 提交任务请求体。
     *
     * @param prompt 用户输入内容
     */
    public record CreateTaskRequest(String prompt) {
    }
}
```

上面这套写法的核心价值，不是“代码最短”，而是它把真正重要的工程边界先立住了：

- 业务任务和外部平台 ID 分离；
- 提交任务、查询状态、取消任务职责分离；
- OpenAI 协议细节收口在网关层；
- 业务层表达的是任务生命周期，而不是一次同步文本调用。

## 工程落地时最容易踩的坑

## 1. 误以为用了 Background mode 就不需要自己的任务表

这是最常见的误区之一。

Background mode 给你的是平台侧 response 对象，不会替你完成你业务系统里的这些事：

- 谁发起了任务；
- 任务属于哪个租户；
- 任务和哪条业务数据关联；
- 用户是否有权限查看；
- 前端应该显示成“处理中”还是“失败待重试”。

所以业务任务表不是可选项，而是基本盘。

## 2. 把所有状态都直接透传给前端

平台状态是平台状态，业务状态是业务状态。

如果你把 OpenAI 返回值原封不动透给前端，后面很容易出现两个问题：

- 前端被迫理解外部平台语义；
- 以后平台状态字段变化时，你自己的 API 也跟着抖动。

更稳妥的做法是：

- 后端内部保存原始状态；
- 对外暴露你自己的业务状态枚举；
- 必要时再附加一个调试字段给内部管理界面查看。

## 3. 还在用“前端发起后一直等着”

这会把 Background mode 的价值基本抵消。

既然你已经把任务设计成异步，就应该顺着异步思路把交互也一起改掉，例如：

- 创建任务后立即返回任务编号；
- 前端轮询查询接口；
- 或者接入 webhook / 消息通知；
- 页面允许用户稍后回来继续查看。

如果前端依然卡在一个 120 秒的 loading 上，本质上还是同步思维。

## 4. 忽略取消能力

官方文档提供了取消接口，而且明确说明重复取消是幂等的。  
这对工程实践很重要，因为长任务很容易出现下面这些场景：

- 用户手动取消；
- 上游业务关闭；
- 前端重复点击；
- 后端超时补偿时需要结束旧任务。

如果你的系统没有取消能力，就会很容易留下大量“用户不要了，但模型还在跑”的悬空任务。

## 5. 没考虑 ZDR 和合规边界

这个坑前面已经提过，但值得再强调一次。

截至 **2026 年 6 月 23 日**，OpenAI 官方文档明确说明 Background mode 为了支持轮询，会临时保留响应数据，因此不适用于 Zero Data Retention 场景。  
如果你的文章、代码、方案里完全不提这件事，读者很容易误以为它只是一个纯技术选型问题。

实际上它首先是**合规边界问题**。

## 6. 过早把它和 Batch、Webhook、Streaming 全缠在一起

很多初学者一看到官方文档同时提到：

- Background mode
- Polling
- Webhooks
- Streaming background response

就想一次性全部接上。

这通常不是最优路径。

更稳妥的顺序通常是：

1. 先跑通后台任务提交。
2. 再跑通轮询查询。
3. 再补取消能力。
4. 最后根据业务量和交互形态决定是否接 webhook 或流式恢复。

对于 Java / Spring Boot 新手来说，**先把轮询链路做稳**，比一开始就把所有高级玩法都接进来更重要。

## 实践建议

如果你准备在真实 Spring Boot 项目里使用 Background mode，我建议至少做到下面这些事：

## 建议一：把 OpenAI 调用收口成独立网关层

不要让每个业务 Service 自己拼 `/v1/responses` 请求。

统一网关层之后，后面要补这些能力会简单很多：

- 超时控制
- requestId 记录
- 错误码映射
- 统一重试策略
- 统一日志脱敏
- 多模型或多供应商切换

## 建议二：数据库里先建好任务表，而不是先写花哨 prompt

对于长任务系统，任务管理结构往往比 prompt 技巧更先决定上线质量。

任务表至少应考虑这些字段：

| 字段 | 用途 |
| --- | --- |
| `task_id` | 业务主键 |
| `task_type` | 任务类型 |
| `status` | 业务状态 |
| `openai_response_id` | 平台响应 ID |
| `request_user_id` | 发起人 |
| `result_text` | 最终结果 |
| `error_message` | 失败摘要 |
| `created_time` / `updated_time` | 审计字段 |

## 建议三：短任务和长任务分流，不要全走 Background mode

如果一个请求天然就能在几秒内完成，直接同步返回通常更简单。

所以更合理的策略是：

- 即时问答走同步；
- 复杂长任务走异步；
- 不同接口按业务语义分别设计。

这比“为了架构统一，全部改成一种调用模式”更实际。

## 建议四：轮询接口做节流，不要让前端狂刷

如果前端每 500ms 查一次状态，用户一多就会给你自己的后端和外部平台都制造额外压力。

更稳妥的做法通常是：

- 前几次轮询间隔短一点，例如 2 秒；
- 后面逐渐拉长，例如 5 秒、10 秒；
- 达到超时阈值后停止轮询并提示用户稍后查看。

## 建议五：把“是否支持取消”当成正式设计项

不是所有任务都一定需要取消，但你至少应该明确设计结论：

- 支持取消还是不支持取消；
- 用户取消后是否允许重新发起；
- 取消后是否保留已生成部分；
- 取消操作是否要记录审计日志。

不要等到产品上线后，用户问“为什么这个任务停不下来”，你才回头补。

## 建议六：对模型名、价格、能力边界保持“查文档再下结论”

AI 接口变化很快，模型名称、价格、工具支持范围、状态字段和推荐实践都可能调整。  
这篇文章里的结论刻意把重点放在**工程模式**上，而不是把某个模型版本写成长期不变的常识。

尤其是这些信息：

- 推荐模型
- 单价
- 工具支持列表
- 具体能力上限

真正落地前都应该再看一遍官方文档当天的内容。

## 总结

如果你是 Java / Spring Boot 开发者，Background mode 最值得你学会的，不是一个 `background: true` 参数，而是背后的工程意识：

- AI 长任务不该继续硬塞进同步接口；
- 异步任务一定要有业务任务表和状态管理；
- 业务 ID 与外部 response ID 要分离；
- 取消、轮询、结果追踪都属于正式能力，不是补丁；
- 合规边界，尤其是 ZDR，要先于代码实现做判断。

把这件事想清楚之后，你就不会再把“AI 长任务”理解成“一个更慢一点的 HTTP 请求”，而会开始把它当成**一个需要生命周期治理的后台任务系统**。

这一步，对很多刚入门 AI 工程的 Java 团队来说，比继续堆更多 prompt 技巧更重要。

## 参考资料

- [OpenAI Background mode](https://developers.openai.com/api/docs/guides/background)
- [OpenAI Responses API Overview](https://developers.openai.com/api/reference/responses/overview/)
- [OpenAI Migrate to the Responses API](https://developers.openai.com/api/docs/guides/migrate-to-responses)
- [OpenAI Data controls / Your data](https://developers.openai.com/api/docs/guides/your-data)
- [OpenAI Webhooks Guide](https://developers.openai.com/api/docs/guides/webhooks)
- [Spring Framework Reference: REST Clients](https://docs.spring.io/spring-framework/reference/integration/rest-clients.html)
