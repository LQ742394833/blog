---
title: OpenAI Batch API 入门：让 Java AI 离线任务更便宜、更稳、更适合批量处理
description: 面向有 Java 和 Spring Boot 基础、但 AI 工程经验较少的读者，系统讲清 OpenAI Batch API 的定位、适用边界、Spring Boot 接入方式、常见坑和工程实践建议。
date: 2026-06-22
tags:
  - OpenAI
  - Batch API
  - Spring Boot
  - Java
  - 成本优化
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L1-入门
articleType: guide
---

# OpenAI Batch API 入门：让 Java AI 离线任务更便宜、更稳、更适合批量处理

很多 Java 团队刚接入 AI 时，第一反应通常是把所有请求都做成同步接口：

```text
前端提交任务 -> 后端立刻调模型 -> 当场返回结果
```

这种方式没有错，但它只适合“结果必须立刻返回”的场景。  
一旦业务变成下面这些类型，同步调用就会开始变得不划算：

- 夜间批量生成商品标题、摘要、标签
- 批量给历史工单做分类、打标、质检
- 一次性为几十万条知识库内容生成向量
- 批量做评测、数据清洗、内容审核

这类任务的共同点是：**量大、对实时性要求低、但对成本和吞吐很敏感**。

OpenAI 官方提供的 **Batch API**，就是专门解决这类问题的。根据官方文档，Batch API 适用于异步批处理任务，具备 **50% 更低成本**、**单独的更高限额池**，并提供 **24 小时完成窗口**。这意味着它不是“普通接口的替代品”，而是“低实时性 AI 任务”的更合适入口。

这篇文章会尽量用 Java / Spring Boot 初学者容易理解的方式，讲清楚：

1. Batch API 到底是什么，和普通同步调用有什么区别
2. 哪些业务适合它，哪些业务不适合它
3. 在 Spring Boot 中应该怎么设计上传、建批次、轮询和结果落库
4. 工程上最容易踩的坑是什么

## 背景与问题

很多团队明明做的是离线任务，却仍然沿用同步 AI 调用思路：

- 在 `for` 循环里一条一条调模型
- 遇到限流就重试
- 任务跑几个小时还在压线上接口
- 最后既贵、又慢、还不好排障

这类实现最大的问题不是“能不能跑”，而是**架构方向一开始就选错了**。

如果你的任务本质上是“今天提交，稍后统一收结果”，那你真正需要的不是更复杂的重试，而是更适合异步批处理的接口模型。

Batch API 的核心思路不是“立刻返回答案”，而是：

```text
把很多请求先写成 JSONL 文件
-> 上传文件
-> 创建 batch 任务
-> 后台异步执行
-> 轮询任务状态
-> 下载结果文件
-> 逐条回写业务系统
```

它更像消息队列或离线作业，而不像普通同步 HTTP 查询。

## 先把核心概念讲清楚

## 1. Batch API 是什么

根据 OpenAI 官方文档，Batch API 用于**异步执行一组 API 请求**。你需要先准备一个 JSONL 文件，文件里每一行都是一条待执行请求，然后把它提交给 OpenAI 统一处理。

它的重点不是“更快返回”，而是：

- 更适合大批量任务
- 成本比同步调用更低
- 限流压力和同步链路分开
- 可以把离线任务从在线接口里解耦出来

对 Java 工程师来说，可以把它理解成：

> 不是一次请求问一个问题，而是一次提交一批任务，稍后统一收结果。

## 2. Batch API 和普通同步调用的区别

| 维度 | 同步 Responses / Chat 调用 | Batch API |
| --- | --- | --- |
| 返回方式 | 立即返回 | 异步返回 |
| 适用任务 | 实时问答、在线助手 | 离线批处理 |
| 成本 | 常规价格 | 官方说明成本更低 |
| 吞吐 | 受同步限流影响更明显 | 官方说明使用单独的更高限额池 |
| 编程模型 | 单次请求单次响应 | 文件上传 + 建批次 + 轮询 + 下载结果 |
| 用户体验 | 适合前台实时交互 | 适合后台作业、任务中心 |

对初学者最重要的一句话是：

**Batch API 不是让你“更优雅地做同步调用”，而是让你把不需要实时返回的任务彻底改造成离线作业。**

## 3. Batch API 当前几个关键约束

这些约束属于容易变化但又很重要的信息，因此这里以官方文档为准：

| 项目 | 当前官方说明 |
| --- | --- |
| 完成窗口 | 当前只支持 `24h` |
| 输入格式 | 必须是 `JSONL` 文件 |
| 上传用途 | 文件上传时 `purpose` 必须是 `batch` |
| 单文件限制 | 最多 `50,000` 条请求，文件最大 `200 MB` |
| 支持端点 | 当前支持 `/v1/responses`、`/v1/chat/completions`、`/v1/embeddings` 等多个端点 |
| Embeddings 额外限制 | `/v1/embeddings` 批次总计最多 `50,000` 个 embedding 输入 |

这几个值未来都有可能变化，所以真正落地前请重新核对官方文档，不要把本文里的描述当成永久不变的常量。

## 适用场景与不适用场景

## 适合使用 Batch API 的场景

- 批量生成商品卖点、SEO 标题、摘要
- 批量为客服会话、评论、工单做分类或抽取
- 批量做向量化预处理
- 批量做 AI 评测、对账、审核
- 夜间或低峰时段的数据补算任务

这些场景通常都符合几个特点：

1. 不要求用户在当前页面立刻拿到结果
2. 请求量大，逐条同步调用很贵
3. 能接受任务稍后完成
4. 更关心总体成本、吞吐和稳定性

## 不适合使用 Batch API 的场景

- 聊天机器人实时问答
- 在线表单提交后必须立刻回显结果
- 需要流式输出的交互式页面
- 用户点击按钮后必须几秒内完成的场景

如果你的业务是“用户等着当前接口返回”，那就不要硬上 Batch API。  
它的设计目标本来就不是低延迟交互。

## 一个适合小白理解的工程落地思路

我更建议把 Batch API 设计成一条独立的后台任务链路，而不是塞进现有同步接口里：

```text
Controller
-> BatchTaskApplicationService
-> BatchRequestFileBuilder
-> OpenAiBatchGateway
-> TaskScheduler / Polling Job
-> ResultParser
-> 业务结果落库
```

这样分层的价值很明确：

- 业务系统只关心“这批任务是什么”
- OpenAI 网关层只关心“怎么上传、建批次、查状态、拿结果”
- 轮询和回写可以独立演进
- 后续换模型、换端点、换批次策略时，业务代码不会散得到处都是

## Batch 请求文件该怎么理解

Batch API 不是直接传一个数组，而是传一个 **JSONL** 文件。  
JSONL 的意思是：**每一行都是一个完整 JSON 对象**。

如果你要批量调用 `/v1/responses`，一行通常会长这样：

```json
{"custom_id":"order-1001","method":"POST","url":"/v1/responses","body":{"model":"gpt-4.1-mini","input":"请提取这段工单的主题，并输出一句中文摘要：XXX"}}
```

这里有几个关键字段：

| 字段 | 作用 |
| --- | --- |
| `custom_id` | 你自己定义的业务标识，后续用于把结果回写到正确记录 |
| `method` | 通常是 `POST` |
| `url` | 批量执行的目标端点 |
| `body` | 该条请求真实要发送的参数 |

其中 `custom_id` 非常重要。

**不要偷懒只用行号做映射。**  
因为批处理结果文件不应依赖“第几行就是第几条业务数据”这种脆弱假设。更稳妥的方式是：

```text
业务主键 / 批次内唯一键 -> custom_id -> 结果回写
```

## Spring Boot 代码示例

下面示例故意采用 **Spring Boot + RestClient** 的方式，而不是强绑定某个更高层封装。原因很简单：

- 协议结构更直观
- 更适合教学
- 便于你先理解 Batch API 的真实交互模型

## 1. Maven 依赖

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
</dependencies>
```

如果你的项目已经统一使用 `WebClient`，也完全可以改成响应式写法。本文重点是接口模型，不是强推某个 HTTP 客户端。

## 2. 配置 OpenAI 专用 RestClient

```java
package com.llcoding.blog.batch;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpHeaders;
import org.springframework.web.client.RestClient;

/**
 * OpenAI Batch API 的 HTTP 客户端配置。
 * <p>
 * 该配置统一维护 OpenAI 基础地址与鉴权头，
 * 避免在业务代码中分散拼接请求信息。
 * </p>
 */
@Configuration
public class OpenAiBatchConfig {

    /**
     * 构建 OpenAI 专用 RestClient。
     *
     * @param apiKey OpenAI API Key
     * @return 统一配置完成的 HTTP 客户端
     */
    @Bean
    public RestClient openAiRestClient(@Value("${openai.api-key}") String apiKey) {
        return RestClient.builder()
            .baseUrl("https://api.openai.com/v1")
            .defaultHeader(HttpHeaders.AUTHORIZATION, "Bearer " + apiKey)
            .build();
    }
}
```

## 3. 定义批次请求文件中的单行对象

```java
package com.llcoding.blog.batch;

import com.fasterxml.jackson.annotation.JsonInclude;

/**
 * Batch JSONL 单行请求对象。
 *
 * @param customId 业务侧自定义唯一标识，用于结果回写
 * @param method 请求方法
 * @param url 批量调用的目标端点
 * @param body 该条请求的真实参数体
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record BatchJsonlRequest(
    String customId,
    String method,
    String url,
    ResponsesBody body
) {

    /**
     * Responses API 的最小请求体。
     *
     * @param model 模型名称
     * @param input 用户输入
     */
    public record ResponsesBody(
        String model,
        String input
    ) {
    }
}
```

## 4. 构建 JSONL 文件

```java
package com.llcoding.blog.batch;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import org.springframework.stereotype.Component;

/**
 * Batch 输入文件构建器。
 * <p>
 * 负责把业务任务列表转换为 OpenAI Batch API 要求的 JSONL 文本。
 * </p>
 */
@Component
public class BatchRequestFileBuilder {

    private final ObjectMapper objectMapper;

    public BatchRequestFileBuilder(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper;
    }

    /**
     * 把任务列表转换为 JSONL 字符串。
     *
     * @param tasks 待处理任务列表
     * @return JSONL 文本
     */
    public String buildJsonl(List<AiBatchTask> tasks) {
        StringBuilder builder = new StringBuilder();
        for (AiBatchTask task : tasks) {
            BatchJsonlRequest request = new BatchJsonlRequest(
                task.taskId(),
                "POST",
                "/v1/responses",
                new BatchJsonlRequest.ResponsesBody(
                    "gpt-4.1-mini",
                    "请提取工单主题，并生成一句不超过 40 字的中文摘要：\n" + task.sourceText()
                )
            );

            // MAIN: 每个任务单独占一行，符合 JSONL 格式要求。
            builder.append(writeLine(request)).append('\n');
        }
        return builder.toString();
    }

    /**
     * 序列化单行 JSON。
     *
     * @param request 单条 Batch 请求
     * @return 单行 JSON 字符串
     */
    private String writeLine(BatchJsonlRequest request) {
        try {
            return objectMapper.writeValueAsString(request);
        } catch (JsonProcessingException exception) {
            throw new IllegalStateException("构建 Batch JSONL 失败", exception);
        }
    }
}
```

```java
package com.llcoding.blog.batch;

/**
 * 待批处理的业务任务。
 *
 * @param taskId 业务任务 ID
 * @param sourceText 原始待处理文本
 */
public record AiBatchTask(
    String taskId,
    String sourceText
) {
}
```

## 5. 上传文件并创建 batch

为了突出主流程，下面示例把上传文件和创建 batch 放在一个网关服务中。真实项目中，你也可以继续拆成 `FilesGateway` 和 `BatchesGateway`。

```java
package com.llcoding.blog.batch;

import java.nio.charset.StandardCharsets;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Service;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;
import org.springframework.web.client.RestClient;

/**
 * OpenAI Batch 网关服务。
 * <p>
 * 统一负责上传批处理文件、创建批次、查询状态与获取结果文件。
 * </p>
 */
@Service
public class OpenAiBatchGatewayService {

    private final RestClient openAiRestClient;

    public OpenAiBatchGatewayService(RestClient openAiRestClient) {
        this.openAiRestClient = openAiRestClient;
    }

    /**
     * 上传 Batch 输入文件。
     *
     * @param fileName 文件名
     * @param jsonlContent JSONL 文本内容
     * @return 文件 ID
     */
    public String uploadBatchFile(String fileName, String jsonlContent) {
        ByteArrayResource fileResource = new ByteArrayResource(jsonlContent.getBytes(StandardCharsets.UTF_8)) {
            @Override
            public String getFilename() {
                return fileName;
            }
        };

        MultiValueMap<String, Object> formData = new LinkedMultiValueMap<>();
        formData.add("purpose", "batch");
        formData.add("file", fileResource);

        FileUploadResponse response = openAiRestClient.post()
            .uri("/files")
            .contentType(MediaType.MULTIPART_FORM_DATA)
            .body(formData)
            .retrieve()
            .body(FileUploadResponse.class);

        if (response == null || response.id() == null) {
            throw new IllegalStateException("上传 Batch 文件失败，未返回 fileId");
        }
        return response.id();
    }

    /**
     * 创建 Batch 任务。
     *
     * @param inputFileId 上传后的文件 ID
     * @return 批次结果
     */
    public BatchCreateResponse createBatch(String inputFileId) {
        BatchCreateRequest request = new BatchCreateRequest(
            inputFileId,
            "/v1/responses",
            "24h"
        );

        BatchCreateResponse response = openAiRestClient.post()
            .uri("/batches")
            .body(request)
            .retrieve()
            .body(BatchCreateResponse.class);

        if (response == null || response.id() == null) {
            throw new IllegalStateException("创建 Batch 失败，未返回 batchId");
        }
        return response;
    }

    /**
     * 查询 Batch 状态。
     *
     * @param batchId 批次 ID
     * @return 批次状态
     */
    public BatchCreateResponse retrieveBatch(String batchId) {
        BatchCreateResponse response = openAiRestClient.get()
            .uri("/batches/{batchId}", batchId)
            .retrieve()
            .body(BatchCreateResponse.class);

        if (response == null) {
            throw new IllegalStateException("查询 Batch 状态失败");
        }
        return response;
    }
}
```

```java
package com.llcoding.blog.batch;

import com.fasterxml.jackson.annotation.JsonProperty;

/**
 * 上传文件响应。
 *
 * @param id 文件 ID
 */
public record FileUploadResponse(String id) {
}

/**
 * 创建 Batch 请求体。
 *
 * @param inputFileId 输入文件 ID
 * @param endpoint 批量执行目标端点
 * @param completionWindow 完成窗口，当前官方仅支持 24h
 */
public record BatchCreateRequest(
    @JsonProperty("input_file_id")
    String inputFileId,
    String endpoint,
    @JsonProperty("completion_window")
    String completionWindow
) {
}

/**
 * Batch 结果对象。
 *
 * @param id 批次 ID
 * @param status 批次状态
 * @param outputFileId 成功结果文件 ID
 * @param errorFileId 错误结果文件 ID
 */
public record BatchCreateResponse(
    String id,
    String status,
    @JsonProperty("output_file_id")
    String outputFileId,
    @JsonProperty("error_file_id")
    String errorFileId
) {
}
```

## 6. 业务层不要同步等结果，而要落任务状态

这是最关键的工程边界。

不要写成这种同步心态：

```text
提交 batch -> while 死循环查状态 -> 当前 HTTP 一直不返回
```

正确思路应该是：

1. 业务接口只负责创建批处理任务
2. 把 `batchId`、文件 ID、任务状态落库
3. 由定时任务或任务调度系统异步轮询
4. 完成后下载结果文件并回写业务数据

示例：

```java
package com.llcoding.blog.batch;

import java.time.LocalDateTime;
import java.util.List;
import org.springframework.stereotype.Service;

/**
 * AI 批处理应用服务。
 * <p>
 * 负责接收业务任务、构建 JSONL、提交 Batch，并把任务状态持久化。
 * </p>
 */
@Service
public class AiBatchApplicationService {

    private final BatchRequestFileBuilder batchRequestFileBuilder;
    private final OpenAiBatchGatewayService openAiBatchGatewayService;

    public AiBatchApplicationService(BatchRequestFileBuilder batchRequestFileBuilder,
                                     OpenAiBatchGatewayService openAiBatchGatewayService) {
        this.batchRequestFileBuilder = batchRequestFileBuilder;
        this.openAiBatchGatewayService = openAiBatchGatewayService;
    }

    /**
     * 提交一批离线 AI 任务。
     *
     * @param tasks 待提交任务
     * @return 批次提交结果
     */
    public SubmittedBatch submit(List<AiBatchTask> tasks) {
        String jsonl = batchRequestFileBuilder.buildJsonl(tasks);
        String inputFileId = openAiBatchGatewayService.uploadBatchFile(
            "ticket-summary-" + System.currentTimeMillis() + ".jsonl",
            jsonl
        );

        BatchCreateResponse batch = openAiBatchGatewayService.createBatch(inputFileId);

        // MAIN: 真实项目中，这里应把 batchId、inputFileId、任务数、提交时间、业务批次号统一落库。
        return new SubmittedBatch(
            batch.id(),
            inputFileId,
            batch.status(),
            LocalDateTime.now()
        );
    }

    /**
     * 批次提交结果。
     *
     * @param batchId 批次 ID
     * @param inputFileId 输入文件 ID
     * @param status 当前状态
     * @param submittedAt 提交时间
     */
    public record SubmittedBatch(
        String batchId,
        String inputFileId,
        String status,
        LocalDateTime submittedAt
    ) {
    }
}
```

## 7. 轮询与结果处理

Batch API 天然适合“任务中心”而不是“页面原地等待”。

比较常见的状态流转可以理解成：

```text
validating
-> in_progress
-> finalizing
-> completed
```

也可能出现：

- `failed`
- `expired`
- `cancelling`
- `cancelled`

这意味着你在工程上至少要补齐三件事：

1. 任务状态表
2. 定时轮询或调度器
3. 成功结果文件和错误结果文件的解析逻辑

其中错误结果文件也很重要。它不是可有可无的附件，而是排查哪条任务失败、为什么失败的关键证据。

## 常见坑

## 1. 误以为 Batch API 只是“更便宜的同步调用”

不是。

它真正改变的是**调用方式**，不是只改价格。  
如果你还用同步接口心态去接它，最后只会把代码写得更别扭。

## 2. 把实时业务硬改成 batch

如果用户要立刻看到结果，Batch API 通常不适合。  
你不能因为成本低，就把所有业务都迁过去。

## 3. 不保存 `custom_id`

这是最危险的实现问题之一。

如果结果回来后你无法稳定映射到原始业务记录，后面的回写、补偿、重跑都会非常麻烦。  
所以 `custom_id` 一开始就要按业务主键或明确唯一键设计。

## 4. 仍然在控制器里直接处理整条批链路

不要让 `Controller` 里既构建 JSONL、又上传文件、又创建批次、又轮询结果。  
这会导致后续维护非常痛苦。

Batch API 本质上是后台作业体系的一部分，应该按“任务提交”和“任务处理”两个阶段拆开。

## 5. 忽略文件生命周期

OpenAI 官方文件接口说明里提到，`purpose=batch` 的文件默认会过期。当前官方说明是**默认 30 天后过期**。  
这意味着：

- 结果文件不是永久存档
- 你不能把 OpenAI 文件系统当成自己业务系统的长期存储
- 需要在结果完成后尽快下载、解析并落库

## 6. 不做失败补偿

批量任务只要量一大，个别失败就是常态，不是例外。  
所以从第一版开始，就要考虑：

- 哪些任务可以整批重跑
- 哪些任务只重跑失败项
- 重跑时如何避免重复写入

## 实践建议

## 建议一：优先选低实时性、高重复量的业务切入

不要先拿在线聊天或首页智能助手试 Batch API。  
更适合的切入口通常是：

- 每日定时任务
- 历史数据补算
- 运营内容生成
- 向量化预处理

这些地方更容易体现成本收益。

## 建议二：让 batch 成为“任务系统”的一部分

更合理的设计通常是：

```text
业务单据
-> 生成 AI 批任务
-> 提交 OpenAI Batch
-> 状态轮询
-> 结果回写
-> 异常补偿
```

也就是说，**Batch API 应该接入你的任务中心、作业平台或调度体系**，而不是伪装成普通同步 HTTP 接口。

## 建议三：先从 `/v1/responses` 或 `/v1/embeddings` 这种边界清晰的端点开始

如果你要做批量摘要、分类、抽取，`/v1/responses` 往往更好理解。  
如果你要做知识库离线向量化，`/v1/embeddings` 更直接。

不要一开始就同时把很多复杂能力都塞进 batch 文件里，否则排障成本会明显上升。

## 建议四：把“输入模板”标准化

对于同一类批任务，最好统一：

- 使用哪个模型
- 输出格式是什么
- `custom_id` 规则是什么
- 单批大小怎么切分

这样做的价值在于：后续你可以更容易比较成本、成功率和结果质量。

## 建议五：不要把价格、支持端点和限制写死进长期文档结论里

Batch API 的价格、支持端点、限制项都属于可能变化的信息。  
本文引用的是 2026 年 6 月 22 日可查到的官方文档结论。真正实施前，请再次核对官方资料，尤其是：

- 支持的端点
- 文件大小和请求数限制
- 文件默认保留周期
- 价格与折扣策略

## 总结

如果你现在做的是 Java / Spring Boot AI 工程，并且业务里已经出现：

- 大量重复请求
- 对实时性要求不高
- 同步调用成本明显偏高
- 夜间批处理或补算需求

那么 Batch API 值得优先考虑。

它最有价值的地方不是“接口更高级”，而是它逼着你把 AI 任务从“同步调用思维”升级成“离线作业思维”：

- 输入先标准化
- 任务先落库
- 批次异步执行
- 状态独立轮询
- 结果统一回写

对大多数企业项目来说，这往往比继续在同步接口里做重试、排队和限流补丁更合理。

如果你前面已经做过普通 `ChatClient` 或 `Responses API` 接入，那么下一步非常值得补上的能力，不一定是更复杂的 Agent，而是：

**先把适合离线处理的 AI 任务，从同步链路里拆出来，用 Batch API 做成真正可治理、可降本的后台作业。**

## 参考资料

- [OpenAI Batch API 指南](https://developers.openai.com/api/docs/guides/batch)
- [OpenAI Batch Create API 参考](https://developers.openai.com/api/reference/resources/batches/methods/create/)
- [OpenAI Batch Retrieve API 参考](https://developers.openai.com/api/reference/resources/batches/methods/retrieve/)
- [OpenAI Files Create API 参考](https://developers.openai.com/api/reference/resources/files/methods/create/)
- [OpenAI Cost Optimization 指南](https://developers.openai.com/api/docs/guides/cost-optimization)
- [OpenAI Flex Processing 指南](https://developers.openai.com/api/docs/guides/flex-processing)
