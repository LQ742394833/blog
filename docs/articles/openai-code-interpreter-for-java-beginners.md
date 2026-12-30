---
title: OpenAI Code Interpreter 入门：让 Java / Spring Boot 应用真正会跑 Python 处理文件
description: 面向有 Java 和 Spring Boot 基础、但刚接触 AI 工程的读者，系统讲清 OpenAI Code Interpreter 的定位、与 Function Calling 和 File Search 的区别、适用边界、成本结构，以及在 Spring Boot 中如何以 Responses API 落地文件分析与报表生成能力。
date: 2026-07-17
tags:
  - OpenAI
  - Code Interpreter
  - Responses API
  - Spring Boot
  - Java
category: 工具调用与执行边界
domain: tool-calling-execution
level: L1-入门
articleType: guide
---

# OpenAI Code Interpreter 入门：让 Java / Spring Boot 应用真正会跑 Python 处理文件

很多 Java 团队刚开始做 AI 时，最先接入的往往是“文本问答”或“函数调用”。

但项目一旦往前走，很快就会遇到另一类需求：

- 上传一个 Excel，让系统自动清洗、统计并生成图表
- 上传一批 CSV，让系统做异常值分析
- 给模型一份 PDF 或表格，让它先算、先画、再解释
- 希望模型不仅“会说”，还要“会动手处理数据”

这时，单纯靠提示词通常不够，单纯靠 Function Calling 也不一定顺手。因为你真正需要的，不是让模型“返回一段像结果的文字”，而是让它在一个受控环境里先运行代码，再把结果给你。

截至 **2026 年 7 月 17 日**，OpenAI 官方文档说明，**Code Interpreter** 是 Responses API 的内建工具之一，模型可以在沙箱容器中运行 Python，用来处理文件、生成图表、做数据计算和迭代调试。对于 Java / Spring Boot 团队来说，这意味着你可以把“临时数据处理能力”作为一种标准 AI 工具接入，而不必一上来就自己维护一整套 Python 微服务。

这篇文章重点讲清下面几件事：

1. Code Interpreter 到底解决什么问题
2. 它和 Function Calling、File Search 分别适合什么场景
3. 什么时候该用，什么时候不该用
4. 在 Spring Boot 中如何通过 Responses API 落地
5. 文件、容器、成本和过期机制有哪些常见坑

## 背景与问题

先看一个很典型的业务场景。

你有一个 Spring Boot 系统，用户上传销售日报 Excel，系统需要自动完成：

| 步骤 | 传统做法 |
| --- | --- |
| 读取文件 | Java 自己解析 Excel |
| 数据清洗 | 手写规则 |
| 统计分析 | 自己写聚合逻辑 |
| 图表生成 | 接第三方图表库或额外服务 |
| 文字解读 | 再调用大模型生成说明 |

这条链路不是不能做，而是容易出现两个问题：

1. **工程链路被拆得很碎**
2. **很多任务本质上是一次性的“临时计算”或“临时报表生成”**

如果你为了这些临时任务单独维护 Python 服务、队列、脚本仓库、依赖环境和文件传输链路，成本通常比你想象的大。

这就是 Code Interpreter 的工程价值：

> 它不是让模型直接“猜”结果，而是给模型一个受控的 Python 运行环境，让模型先处理文件、运行代码、生成结果，再把结果返回给你。

## 先把核心概念讲清楚

## 1. Code Interpreter 是什么

根据 OpenAI 官方文档，Code Interpreter 是 Responses API 的内建工具，模型可以在一个**沙箱容器**里运行 Python。

它适合做的事情包括：

- 处理不同格式的文件
- 生成带图表的数据文件
- 通过“写代码 -> 运行 -> 修正 -> 再运行”的方式解决问题
- 对图片做裁剪、缩放、旋转等辅助处理

对初学者来说，可以先把它理解成：

```text
大模型负责理解任务
+ Code Interpreter 负责真正执行 Python 代码
+ 容器负责隔离运行环境和临时文件
```

它的重点不是“会 Python”这件事本身，而是：

- 模型可以自己决定怎么写一小段分析代码
- 代码真的会运行
- 运行结果和生成的文件可以回传给应用

## 2. 它和 Function Calling 不是一回事

很多人第一次看到 Code Interpreter，会误以为它只是“另一个工具调用”。

从接口形态看，确实都属于工具能力；但从工程语义看，它和 Function Calling 解决的问题不同：

| 能力 | 更像什么 | 适合做什么 |
| --- | --- | --- |
| Function Calling | 调你的业务系统能力 | 查订单、下发审批、写数据库、调内部接口 |
| Code Interpreter | 调一个临时 Python 计算环境 | 算数据、清洗文件、生成图表、导出结果 |
| File Search | 调托管检索能力 | 基于资料检索、引用片段、做知识问答 |

可以记住一句最实用的话：

> **Function Calling 是让模型调用你的系统；Code Interpreter 是让模型在沙箱里自己干活；File Search 是让模型从资料库里找内容。**

## 3. 它和 File Search 的边界

这也是初学者最容易混淆的地方。

如果用户上传了一份 PDF 或 Excel，很多人会下意识问：到底该走 File Search，还是 Code Interpreter？

一个简单判断方法是：

- **你要“找内容、找片段、做问答”**：优先看 File Search
- **你要“算数据、改格式、画图、导出新文件”**：优先看 Code Interpreter

比如：

| 场景 | 更合适的方案 |
| --- | --- |
| 让系统回答“这份制度里关于请假审批的规定是什么” | File Search |
| 让系统统计这份销售表按地区的月度增长率，并输出图表 | Code Interpreter |
| 让系统从 100 份文档中找与“合同违约责任”最相关的片段 | File Search |
| 让系统把上传的 CSV 清洗后导出一份标准化结果文件 | Code Interpreter |

当然，真实项目里两者也可能组合使用：先检索资料，再把检索结果交给 Code Interpreter 做进一步计算。但对初学者来说，先把这条分界线分清就够用了。

## 适用场景与不适用场景

## 更适合使用 Code Interpreter 的场景

### 1. 文件分析和临时报表

例如：

- 上传 Excel，自动汇总并输出图表
- 上传 CSV，做异常值检测
- 上传日志片段，按时间窗口聚合统计

这类任务的共同点是：**需要真实计算，而不是纯文本生成**。

### 2. 结果需要产出新文件

OpenAI 官方文档说明，Code Interpreter 生成的文件可以通过容器文件接口下载。

这对下面这些需求很有价值：

- 生成清洗后的 CSV
- 生成带图表的 PNG
- 生成分析后的 Excel
- 生成 Markdown / PDF 辅助材料

### 3. 逻辑变化快，但不值得做专门服务

很多 BI 辅助、运营分析、数据核对类需求，规则经常变化。如果每个需求都让后端团队写一条固定报表逻辑，维护成本并不低。

这类场景可以把 Code Interpreter 看成“受控的临时计算层”。

## 不太适合使用 Code Interpreter 的场景

### 1. 核心交易主链路

例如：

- 支付下单
- 库存扣减
- 审批落库
- 生产核心风控决策

原因很简单：这类任务要求**强确定性、强可审计、强 SLA**，不应该把核心业务判定建立在“模型现场写代码”的机制上。

### 2. 只是查资料，不需要计算

如果你只是想让模型基于文档回答问题，File Search 往往更直接，也更符合“检索增强”的思路。

### 3. 高频、低价值、对成本极其敏感的短请求

截至 **2026 年 7 月 17 日**，OpenAI 官方定价页显示，Code Interpreter 按**每个容器每 20 分钟会话**计费，且不同内存档位价格不同；与此同时，工具里消耗的 token 仍按所选模型费率计费。

所以如果你的任务只是“把一句话改写一下”，或者“从数据库查一个状态”，那就不值得动用 Code Interpreter。

## 一个适合小白理解的选型表

| 你的真实诉求 | 更优先考虑什么 |
| --- | --- |
| 查业务数据、调用内部接口 | Function Calling |
| 基于资料库问答 | File Search |
| 处理 Excel / CSV / 图表 / 临时计算 | Code Interpreter |
| 长时间、多步骤、跨工具协作 | Responses API 下的工具编排 |

## 工程落地思路

对于 Java / Spring Boot 项目，我更建议把 Code Interpreter 作为**独立网关能力**接入，而不是直接散落在 Controller 里。

一个更稳妥的分层通常是：

```text
Controller
-> 应用服务
-> OpenAI 网关服务
-> Responses API + Code Interpreter
-> 文件回收 / 结果落库 / 审计日志
```

这样做有几个好处：

- 便于统一处理超时、日志和重试
- 便于记录容器 ID、响应 ID、生成文件 ID
- 便于后续替换模型或调整工具策略
- 便于把“业务文件”和“AI 临时文件”分开治理

这里有一个很关键的工程判断：

> 结合 OpenAI Responses API 工具文档和 Spring AI 当前工具文档来看，可以推断：**如果你要用的是 OpenAI 内建 Code Interpreter，更稳妥的做法通常是直接封装 Responses API；如果你要暴露的是你自己的 Java 业务能力，则优先用 Spring AI 的工具调用抽象。**

这不是说 Spring AI 不能参与，而是说两类工具的职责边界不同。

## Spring Boot 代码示例

下面给一个贴近真实工程的最小示例，重点演示：

1. 如何上传业务文件到 OpenAI Files
2. 如何通过 Responses API 启用 Code Interpreter
3. 如何让模型生成分析结果
4. 如何提取生成文件引用，便于后续下载

## 1. Maven 依赖

如果你准备直接用 Spring 自己的 HTTP 客户端接 Responses API，最小依赖可以先这样：

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
    <dependency>
        <groupId>com.fasterxml.jackson.core</groupId>
        <artifactId>jackson-databind</artifactId>
    </dependency>
</dependencies>
```

## 2. 配置 OpenAI RestClient

```java
package com.llcoding.blog.codeinterpreter;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.web.client.RestClient;

/**
 * OpenAI Responses API 客户端配置。
 * <p>
 * 职责：
 * 1. 统一维护 OpenAI 基础地址与鉴权头；
 * 2. 供 Code Interpreter 相关网关服务复用；
 * 3. 避免业务代码重复拼接 HTTP 请求细节。
 * </p>
 */
@Configuration
public class OpenAiResponsesConfig {

    /**
     * 创建统一的 OpenAI RestClient。
     *
     * @param apiKey OpenAI API Key
     * @return 统一配置后的 RestClient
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

## 3. 封装文件上传和分析网关

```java
package com.llcoding.blog.codeinterpreter;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Service;
import org.springframework.util.Assert;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;
import org.springframework.web.client.RestClient;

/**
 * OpenAI Code Interpreter 网关服务。
 * <p>
 * MAIN: 该服务统一负责文件上传、Responses API 调用、
 * 容器文件引用提取和最小结果整理，避免业务层直接感知 OpenAI 细节。
 * </p>
 */
@Service
public class OpenAiCodeInterpreterGatewayService {

    private final RestClient openAiRestClient;

    public OpenAiCodeInterpreterGatewayService(RestClient openAiRestClient) {
        this.openAiRestClient = openAiRestClient;
    }

    /**
     * 上传业务文件并返回 OpenAI 文件 ID。
     *
     * @param filename 原始文件名
     * @param bytes 文件二进制内容
     * @return OpenAI 文件 ID
     */
    public String uploadFile(String filename, byte[] bytes) {
        Assert.hasText(filename, "filename 不能为空");
        Assert.notEmpty(bytes, "bytes 不能为空");

        MultiValueMap<String, Object> body = new LinkedMultiValueMap<>();
        body.add("purpose", "user_data");
        body.add("file", new NamedByteArrayResource(filename, bytes));

        UploadFileResponse response = this.openAiRestClient.post()
            .uri("/files")
            .contentType(MediaType.MULTIPART_FORM_DATA)
            .body(body)
            .retrieve()
            .body(UploadFileResponse.class);

        return Objects.requireNonNull(response, "上传文件响应不能为空").id();
    }

    /**
     * 使用 Code Interpreter 分析已上传文件。
     *
     * @param fileId OpenAI 文件 ID
     * @param userQuestion 用户任务描述
     * @return 分析结果
     */
    public AnalysisResult analyzeFile(String fileId, String userQuestion) {
        Assert.hasText(fileId, "fileId 不能为空");
        Assert.hasText(userQuestion, "userQuestion 不能为空");

        ResponsesRequest request = new ResponsesRequest(
            "gpt-5.6",
            List.of(new ToolDefinition("code_interpreter", new AutoContainer("auto", "1g", List.of(fileId)))),
            "required",
            "你是一名企业数据分析助手。请优先使用 python 工具读取文件、完成计算，并给出结论。",
            List.of(Map.of("role", "user", "content", userQuestion))
        );

        ResponsesResponse response = this.openAiRestClient.post()
            .uri("/responses")
            .body(request)
            .retrieve()
            .body(ResponsesResponse.class);

        ResponsesResponse result = Objects.requireNonNull(response, "Responses API 响应不能为空");
        return new AnalysisResult(
            result.id(),
            extractOutputText(result),
            extractGeneratedFiles(result)
        );
    }

    /**
     * 提取最终文本结果。
     *
     * @param response Responses API 响应
     * @return 模型输出文本
     */
    private String extractOutputText(ResponsesResponse response) {
        return response.output().stream()
            .filter(item -> "message".equals(item.type()))
            .flatMap(item -> item.content().stream())
            .filter(content -> "output_text".equals(content.type()))
            .map(ResponsesResponse.ResponseContent::text)
            .filter(Objects::nonNull)
            .findFirst()
            .orElseThrow(() -> new IllegalStateException("未找到可用的文本输出"));
    }

    /**
     * 提取模型生成的容器文件引用。
     *
     * @param response Responses API 响应
     * @return 文件引用列表
     */
    private List<GeneratedFileRef> extractGeneratedFiles(ResponsesResponse response) {
        return response.output().stream()
            .filter(item -> "message".equals(item.type()))
            .flatMap(item -> item.content().stream())
            .filter(content -> content.annotations() != null)
            .flatMap(content -> content.annotations().stream())
            .filter(annotation -> "container_file_citation".equals(annotation.type()))
            .map(annotation -> new GeneratedFileRef(
                annotation.containerId(),
                annotation.fileId(),
                annotation.filename()
            ))
            .toList();
    }

    /**
     * Multipart 文件资源实现。
     */
    private static final class NamedByteArrayResource extends ByteArrayResource {

        private final String filename;

        private NamedByteArrayResource(String filename, byte[] byteArray) {
            super(byteArray);
            this.filename = filename;
        }

        @Override
        public String getFilename() {
            return this.filename;
        }
    }

    /**
     * 文件上传响应。
     *
     * @param id 文件 ID
     */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record UploadFileResponse(String id) {
    }

    /**
     * Responses API 请求体。
     *
     * @param model 模型名称
     * @param tools 工具定义
     * @param toolChoice 工具调用策略
     * @param instructions 系统说明
     * @param input 用户输入
     */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record ResponsesRequest(
        String model,
        List<ToolDefinition> tools,
        @JsonProperty("tool_choice")
        String toolChoice,
        String instructions,
        List<Map<String, Object>> input
    ) {
    }

    /**
     * 工具定义。
     *
     * @param type 工具类型
     * @param container 容器配置
     */
    public record ToolDefinition(
        String type,
        AutoContainer container
    ) {
    }

    /**
     * 自动容器配置。
     *
     * @param type 固定为 auto
     * @param memoryLimit 容器内存档位
     * @param fileIds 输入文件 ID 列表
     */
    public record AutoContainer(
        String type,
        @JsonProperty("memory_limit")
        String memoryLimit,
        @JsonProperty("file_ids")
        List<String> fileIds
    ) {
    }

    /**
     * Responses API 最小响应体。
     *
     * @param id 响应 ID
     * @param output 输出项
     */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record ResponsesResponse(
        String id,
        List<ResponseOutputItem> output
    ) {

        /**
         * 输出项。
         *
         * @param type 输出类型
         * @param content 内容列表
         */
        @JsonIgnoreProperties(ignoreUnknown = true)
        public record ResponseOutputItem(
            String type,
            List<ResponseContent> content
        ) {
        }

        /**
         * 文本内容项。
         *
         * @param type 内容类型
         * @param text 文本内容
         * @param annotations 注解列表
         */
        @JsonIgnoreProperties(ignoreUnknown = true)
        public record ResponseContent(
            String type,
            String text,
            List<ContentAnnotation> annotations
        ) {
        }

        /**
         * 内容注解。
         *
         * @param type 注解类型
         * @param containerId 容器 ID
         * @param fileId 文件 ID
         * @param filename 文件名
         */
        @JsonIgnoreProperties(ignoreUnknown = true)
        public record ContentAnnotation(
            String type,
            @JsonProperty("container_id")
            String containerId,
            @JsonProperty("file_id")
            String fileId,
            String filename
        ) {
        }
    }

    /**
     * 生成文件引用。
     *
     * @param containerId 容器 ID
     * @param fileId 文件 ID
     * @param filename 文件名
     */
    public record GeneratedFileRef(
        String containerId,
        String fileId,
        String filename
    ) {
    }

    /**
     * 分析结果。
     *
     * @param responseId 响应 ID
     * @param summary 文本总结
     * @param generatedFiles 生成文件列表
     */
    public record AnalysisResult(
        String responseId,
        String summary,
        List<GeneratedFileRef> generatedFiles
    ) {
    }
}
```

## 4. 应用服务示例

```java
package com.llcoding.blog.codeinterpreter;

import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;

/**
 * 销售报表分析应用服务。
 * <p>
 * MAIN: 该服务演示如何把业务文件上传和 Code Interpreter 分析串起来，
 * 并把 OpenAI 的技术细节隔离在网关层之外。
 * </p>
 */
@Service
public class SalesReportAnalysisService {

    private final OpenAiCodeInterpreterGatewayService gatewayService;

    public SalesReportAnalysisService(OpenAiCodeInterpreterGatewayService gatewayService) {
        this.gatewayService = gatewayService;
    }

    /**
     * 分析销售日报。
     *
     * @param file 用户上传的销售文件
     * @return 分析结果
     * @throws Exception 文件读取失败时直接抛出异常，避免静默吞错
     */
    public OpenAiCodeInterpreterGatewayService.AnalysisResult analyze(MultipartFile file) throws Exception {
        String fileId = this.gatewayService.uploadFile(file.getOriginalFilename(), file.getBytes());

        // MAIN: 这里明确要求先用 python 工具做汇总和图表，再输出业务结论，避免模型只做空泛解释。
        String question = """
            请先使用 python 工具读取文件，完成以下任务：
            1. 按地区统计销售额总和；
            2. 计算每个地区的平均客单价；
            3. 找出销售额最高和最低的地区；
            4. 生成一张柱状图；
            5. 最后用中文给出面向业务人员的结论。
            """;

        return this.gatewayService.analyzeFile(fileId, question);
    }
}
```

这个示例里最关键的不是语法，而是三个工程原则：

1. **业务文件先上传，再把文件 ID 交给工具**
2. **提示词里明确要求“先用 python 工具处理，再输出结论”**
3. **把 OpenAI 响应 ID、容器文件引用和最终文本一起收集回来**

## 常见坑

## 1. 把 Code Interpreter 当成“更高级的聊天模型”

这会直接导致成本和延迟失控。

Code Interpreter 应该被看作一种**有额外会话成本的执行工具**，而不是默认开启的聊天增强项。只有当任务真的需要“跑代码”时，才值得开启。

## 2. 忽略容器过期机制

截至 **2026 年 7 月 17 日**，OpenAI 官方文档说明：

- 容器默认是临时的
- 容器如果 **20 分钟未使用就会过期**
- 过期后，容器中的数据会被丢弃，且不可恢复

这意味着你不能把容器当成长期文件仓库。正确做法是：

- 业务原始文件保存在你自己的对象存储或文件系统
- 生成结果如果还要继续使用，尽快下载并保存回你自己的系统

## 3. 以为上传给 Responses 的文件会自动永久保存

不会。

OpenAI 文档建议把容器视为**短生命周期的临时执行环境**。所以不要把合规留存、长期归档、审计追踪这类责任交给容器。

## 4. 不区分“检索问题”和“计算问题”

如果你真正要解决的是“从知识库中找答案”，那优先方案通常仍然是 File Search 或自建 RAG。

Code Interpreter 更适合“给定文件，先算再说”，而不是“从大规模资料里找依据”。

## 5. 对生成文件不做回收和审计

真实项目里，建议至少记录：

- 业务请求 ID
- OpenAI response ID
- 使用的模型名
- 是否启用了 Code Interpreter
- 容器文件 ID
- 生成文件名
- 分析耗时

否则一旦用户问“这张图是怎么来的”，你会很难追溯。

## 实践建议

### 1. 从“离线分析”场景起步

入门阶段最合适的通常不是在线聊天，而是：

- Excel 报表分析
- CSV 清洗
- 日志聚合
- 简单图片辅助处理

因为这些任务边界清晰，也更容易判断效果是否靠谱。

### 2. 默认使用较小内存档位试点

官方文档显示容器支持 `1g`、`4g`、`16g`、`64g` 档位。

如果你处理的是普通表格，建议先从较小档位试点，不要一上来就开大档位。因为档位越高，工具会话成本越高。

### 3. 把“生成文件下载”做成固定后处理步骤

如果你允许模型产出图表、清洗结果或中间文件，就应该在应用层补上：

- 文件下载
- 文件命名
- 文件落存储
- 文件与业务单据绑定

否则结果只停留在临时容器里，工程价值会打折扣。

### 4. 把它放在“辅助决策”而不是“最终裁决”

Code Interpreter 很适合：

- 辅助分析
- 生成初稿
- 产出中间报表
- 给人工审核提供依据

但不适合直接做资金、合规、审批这类最终决定。

### 5. 涉及价格、模型名、工具支持范围时，以上线当天官方文档为准

这类信息变化比较快。本文提到的价格、模型示例、工具能力边界，均以 **2026 年 7 月 17 日** 查阅到的 OpenAI 官方文档为依据；后续如果你正式上线，请再次核对官方定价页和工具文档。

## 总结

如果你是 Java / Spring Boot 开发者，可以把 OpenAI Code Interpreter 理解为：

> **不是让模型更会说，而是让模型在受控沙箱里先算、先处理文件、先产出结果，再把结果交给你的系统。**

它最适合解决的，不是普通聊天，而是：

- 文件分析
- 临时报表
- 图表生成
- 数据清洗
- 需要真实计算的 AI 辅助任务

真正的工程关键，不在于“会不会调这个接口”，而在于你有没有把下面这些边界想清楚：

- 什么时候需要真实计算，什么时候只是资料问答
- 什么时候该用 Function Calling，什么时候该用 Code Interpreter
- 生成文件如何下载和归档
- 容器过期如何处理
- 会话成本如何治理

如果你已经写过最基础的 Chat 接口 Demo，那么下一步很值得尝试的，不一定是更复杂的 Agent，而是先把 **“上传一个文件 -> 让模型用 python 工具处理 -> 回收结果文件”** 这条链路跑通。

这会让你对“AI 工具不是只会返回文本，而是真的能执行工作”这件事，建立非常直观的工程认知。

## 参考资料

- [OpenAI Code Interpreter 官方指南](https://developers.openai.com/api/docs/guides/tools-code-interpreter)
- [OpenAI Using Tools 官方指南](https://developers.openai.com/api/docs/guides/tools)
- [OpenAI Responses API 迁移指南](https://developers.openai.com/api/docs/guides/migrate-to-responses)
- [OpenAI 官方定价页](https://developers.openai.com/api/docs/pricing)
- [Spring AI OpenAI Chat 官方文档](https://docs.spring.io/spring-ai/reference/api/chat/openai-chat.html)
- [Spring AI Tool Calling 官方文档](https://docs.spring.io/spring-ai/reference/api/tools.html)
