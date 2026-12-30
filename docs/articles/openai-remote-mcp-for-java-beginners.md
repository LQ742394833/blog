---
title: OpenAI Remote MCP 入门：让 Java AI 应用通过 Responses API 安全接入外部工具
description: 面向有 Java 和 Spring Boot 基础、但 AI 工程经验较少的读者，系统讲清 OpenAI Remote MCP 与 Connector 的区别、适用边界、Spring Boot 落地方式、审批流程和常见误区。
date: 2026-06-26
tags:
  - OpenAI
  - MCP
  - Spring Boot
  - Java
  - AI 工程化
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L2-实战
articleType: practice
---

# OpenAI Remote MCP 入门：让 Java AI 应用通过 Responses API 安全接入外部工具

很多 Java 团队刚开始做 AI 功能时，第一反应通常是：

- 先把聊天接口调通
- 再让模型输出结构化 JSON
- 接着加 RAG
- 最后再尝试让模型“会调用工具”

但一旦业务进入“真正能做事”的阶段，问题就会马上出现：

- 模型怎么查企业知识库以外的实时信息
- 模型怎么访问内部系统或第三方服务
- 工具调用权限该怎么管
- 外部工具是自己封装 Function Calling，还是接 MCP，还是直接上 Agent 框架

很多人这时会直接进入“自建一套工具协议”的路线，结果很快把项目搞复杂：

- 工具描述格式不统一
- 参数 Schema 到处散落
- 权限审批逻辑混在业务代码里
- 不同模型厂商的工具接法越来越难统一

截至 **2026 年 6 月 26 日**，OpenAI 官方已经把 **MCP and Connectors** 作为 Responses API 的正式工具能力进行文档化。它的核心价值不是“又多一个新名词”，而是：

> **把模型访问外部能力这件事，尽量收敛到更统一的协议和调用方式上。**

这篇文章会重点讲清：

1. Remote MCP、Connector、普通 Function Calling 到底是什么关系。
2. 什么场景适合用 OpenAI 的 `mcp` 工具，什么场景不适合。
3. Java / Spring Boot 项目怎么通过 Responses API 接入 Remote MCP。
4. 为什么审批、鉴权、网络边界会比“能不能调通”更重要。
5. 如果你是 Spring AI 用户，应该怎么理解它和 OpenAI Remote MCP 的边界。

## 背景与问题

先看一个常见的业务目标：

> 做一个“智能客服助手”，既能回答用户问题，又能在必要时查询工单系统、日历、网盘或企业内部知识服务。

如果只靠纯文本生成，模型最多只能“根据你给它的上下文回答”。  
一旦问题变成下面这些，单靠 Prompt 就不够了：

- “帮我查一下今天有没有会议。”
- “读取这个云盘目录里的周报并给我总结。”
- “查询当前工单系统里这个订单的处理进度。”
- “去内部服务里拿库存，再决定如何回复用户。”

这类需求的本质，不是“模型更会说话”，而是：

> **模型需要安全地接触外部工具。**

以前很多团队会手写一套 Function Calling 映射层，让模型返回一个“工具名 + 参数”，再由服务端自己执行。  
这种方案当然可以做，但问题也很明显：

| 问题 | 典型表现 |
| --- | --- |
| 协议不统一 | 每个项目都自己定义工具格式 |
| 扩展成本高 | 接一个新工具就要补一层适配 |
| 安全边界模糊 | 哪些数据可以发给工具、谁来审批，容易混乱 |
| 多系统接入麻烦 | 第三方工具和内部工具接法不一致 |

MCP 想解决的，就是“模型与工具之间的标准化接入问题”。

## 先把核心概念讲清楚

## 1. MCP 是什么

MCP 全称是 **Model Context Protocol**。  
你可以先把它理解成：

> **让模型、客户端和工具服务用同一种协议对话的一套约定。**

这套协议本身不是 OpenAI 发明的，但 OpenAI 和 Spring AI 都已经把它纳入正式文档与产品能力里。

对于 Java 初学者来说，先记住两个重点就够了：

- MCP 不是某个具体模型
- MCP 也不是“自动变聪明”的魔法

它更像是“工具接入标准件”。

## 2. Remote MCP Server 是什么

根据 OpenAI 官方 MCP 指南，**Remote MCP server** 可以是任何部署在公网、并实现了远程 MCP 协议的服务。  
OpenAI 在 Responses API 里通过内置的 `mcp` 工具类型来接它。

这意味着你不一定要把所有工具都写死在自己应用里。  
只要目标服务本身就是一个可访问的 MCP server，模型就可以通过统一方式去用它。

官方文档还特别提到：

- Remote MCP server 至少需要 `server_url`
- 有些服务还需要 OAuth `authorization`
- 如果你的 MCP server 在内网、私网或防火墙后面，可以使用 **Secure MCP Tunnel**

这几个点已经说明，Remote MCP 不是“本地函数回调”的简单替代，而是一个真正涉及网络边界与权限控制的集成能力。

## 3. Connector 是什么

OpenAI 官方文档把 **Connector** 描述为：

> OpenAI 维护的、针对常见服务的 MCP 包装层。

例如文档中列举的 Google Workspace、Dropbox 一类能力，本质上仍然是通过 `mcp` 工具接入，但不需要你自己再找一个第三方 Remote MCP server 地址去维护。

所以可以把两者理解成：

| 方式 | 适合怎么理解 |
| --- | --- |
| Remote MCP Server | 你指定一个 MCP 服务地址 |
| Connector | OpenAI 已经帮你封装好的 MCP 服务入口 |

它们底层接入方式相近，但维护责任不同。

## 4. 它和普通 Function Calling 的关系是什么

很多 Java 开发者最容易混淆的点在这里。

可以这样理解：

| 能力 | 你主要负责什么 |
| --- | --- |
| 普通 Function Calling | 你自己定义工具、执行工具、处理结果 |
| OpenAI `mcp` 工具 | 你负责接入 MCP 服务、鉴权、审批和业务边界 |

也就是说，MCP 没有让“工具调用”这个问题消失，而是把一部分协议标准化了。

如果你的工具非常少，而且都是自己应用内部的简单函数，普通 Function Calling 仍然很直接。  
但如果你要面对：

- 多个外部系统
- 多种传输方式
- 统一权限审批
- 长期可扩展的工具生态

那 MCP 通常会比“自己再造一套工具协议”更值得考虑。

## 5. Spring AI 和 OpenAI Remote MCP 是一回事吗

不是一回事，但它们相关。

截至 **2026 年 6 月 26 日**，Spring AI 官方文档已经明确提供了 MCP Client 与 MCP Server 的正式支持：

- `spring-ai-starter-mcp-client`
- `spring-ai-starter-mcp-client-webflux`
- `spring-ai-starter-mcp-server`

Spring AI 文档说明，MCP Client 支持 `STDIO`、`SSE`、`Streamable-HTTP` 和 `Stateless Streamable-HTTP` 等连接方式；生产环境更推荐使用 WebFlux 版的 SSE / Streamable HTTP 客户端。

所以这两套能力的边界可以这样理解：

| 方向 | 适用对象 |
| --- | --- |
| OpenAI Remote MCP | 让 OpenAI Responses API 通过 `mcp` 工具访问外部 MCP 服务 |
| Spring AI MCP Client | 让你的 Spring Boot 应用自己作为 MCP 客户端去连 MCP 服务 |
| Spring AI MCP Server | 让你的 Spring Boot 应用自己暴露 MCP 服务 |

简单说：

> **OpenAI Remote MCP 更偏“模型如何用工具”，Spring AI MCP 更偏“你的 Java 应用如何接入或暴露 MCP 协议”。**

## 适用场景与不适用场景

## 更适合使用 OpenAI Remote MCP 的场景

### 1. 你需要让模型安全访问外部系统

比如：

- 查询企业网盘
- 查询日历
- 访问某个内部 HTTP MCP 服务
- 读取某个已经 MCP 化的业务系统

如果这些服务已经天然是 MCP server，或者能较容易改造成 MCP server，那么 Remote MCP 的接入价值比较高。

### 2. 你希望工具接入协议更统一

如果团队未来会接多个系统，而你又不想每个系统都手写一套 Function Calling 适配层，那么 MCP 很适合作为统一协议层。

### 3. 你希望把“审批”和“数据出站”作为一等公民

OpenAI 官方文档明确说明：

- 默认情况下，在把数据共享给 connector 或 remote MCP server 之前，会请求审批
- 审批请求会以 `mcp_approval_request` 的形式出现在响应输出中

这意味着你可以把“哪些数据允许发给外部工具”做成显式流程，而不是静默地直接外发。

## 不太适合优先使用 OpenAI Remote MCP 的场景

### 1. 你的工具只是本地几个简单方法

如果你只是想让模型在本服务内调用几个非常简单的函数，例如：

- 计算折扣
- 转换日期格式
- 拼接内部枚举解释

那普通 Function Calling 往往更直接，没必要为了“看起来先进”就强行上 MCP。

### 2. 你的工具调用必须完全留在本地进程内

Remote MCP 本质上涉及远程服务访问。  
如果你的合规要求非常严格，或者某些工具根本不能离开本地受控进程，那么你要么：

- 继续使用本地 Function Calling
- 要么自己在内网里部署 MCP server，再结合 Secure MCP Tunnel 或 Spring AI MCP Client 方案评估

### 3. 你还没有想清楚审批和鉴权边界

如果项目当前只关心“先调通”，却没定义：

- 哪些数据能发给外部工具
- 哪些工具允许自动审批
- 哪些工具只能人工审批
- OAuth Token 由谁持有、何时失效

那此时直接接 Remote MCP，后面通常会返工。

## 一个适合 Java 小白理解的工程落地思路

如果你要在 Spring Boot 里落地 OpenAI Remote MCP，建议先把链路拆成四层：

```text
业务请求层
-> 接收用户问题

模型编排层
-> 选择模型
-> 定义 mcp 工具
-> 处理审批结果

工具边界层
-> 决定哪些外部 MCP 服务可用
-> 决定 require_approval 策略
-> 决定哪些字段允许外发

可观测与审计层
-> 记录审批请求
-> 记录工具调用结果
-> 记录失败原因和耗时
```

这个拆法最重要的目的，不是“架构图好看”，而是避免把下面这些逻辑全部揉进一个 Service：

- 构造 OpenAI 请求
- 组装 MCP 工具
- 审批响应回传
- 鉴权头处理
- 审计日志落库

## Spring Boot 代码示例

下面示例重点演示：

1. 用 `RestClient` 调用 Responses API
2. 通过 `tools.type = "mcp"` 接入 Remote MCP server
3. 处理 `mcp_approval_request`
4. 在代码层显式保留审批与审计位置

## 1. Maven 依赖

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

## 2. OpenAI 客户端配置

```java
package com.llcoding.blog.mcp;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.web.client.RestClient;

/**
 * OpenAI 客户端配置。
 * <p>
 * 负责统一维护 OpenAI 基础地址与认证头，避免业务代码重复拼接。
 * </p>
 */
@Configuration
public class OpenAiRemoteMcpConfig {

    /**
     * 创建 OpenAI RestClient。
     *
     * @param apiKey OpenAI API Key
     * @return 统一配置后的客户端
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

## 3. 发起带 MCP 工具的 Responses 请求

```java
package com.llcoding.blog.mcp;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Service;
import org.springframework.util.Assert;
import org.springframework.web.client.RestClient;

/**
 * Remote MCP 调用服务。
 * <p>
 * 该示例演示如何通过 Responses API 把外部 MCP 服务接入到 Java 应用中。
 * </p>
 */
@Service
public class RemoteMcpChatService {

    private final RestClient openAiRestClient;

    public RemoteMcpChatService(RestClient openAiRestClient) {
        this.openAiRestClient = openAiRestClient;
    }

    /**
     * 发起首次请求。
     * <p>
     * MAIN: 这里故意使用 requireApproval=always，
     * 是为了让审批流程显式暴露出来，避免一开始就把数据自动发给外部服务。
     * </p>
     *
     * @param userQuestion 用户问题
     * @return 模型响应
     */
    public ResponseResult askWithApproval(String userQuestion) {
        Assert.hasText(userQuestion, "userQuestion 不能为空");

        ResponseCreateRequest request = new ResponseCreateRequest(
            "gpt-5.5",
            userQuestion,
            List.of(new McpTool(
                "mcp",
                "internal-ticket-server",
                "企业工单查询服务，只允许查询工单状态和处理记录",
                "https://mcp.example.com/sse",
                "always",
                null
            )),
            null
        );

        ResponseResult response = openAiRestClient.post()
            .uri("/responses")
            .body(request)
            .retrieve()
            .body(ResponseResult.class);

        if (response == null) {
            throw new IllegalStateException("OpenAI 响应为空");
        }
        return response;
    }

    /**
     * 提交审批结果。
     *
     * @param previousResponseId 上一次响应 ID
     * @param approvalRequestId 审批请求 ID
     * @param approve 是否批准
     * @return 模型响应
     */
    public ResponseResult submitApproval(String previousResponseId, String approvalRequestId, boolean approve) {
        Assert.hasText(previousResponseId, "previousResponseId 不能为空");
        Assert.hasText(approvalRequestId, "approvalRequestId 不能为空");

        Map<String, Object> approvalItem = Map.of(
            "type", "mcp_approval_response",
            "approve", approve,
            "approval_request_id", approvalRequestId
        );

        ResponseCreateRequest request = new ResponseCreateRequest(
            "gpt-5.5",
            null,
            List.of(),
            previousResponseId,
            List.of(approvalItem)
        );

        ResponseResult response = openAiRestClient.post()
            .uri("/responses")
            .body(request)
            .retrieve()
            .body(ResponseResult.class);

        if (response == null) {
            throw new IllegalStateException("审批后的 OpenAI 响应为空");
        }
        return response;
    }

    /**
     * Responses API 请求体。
     *
     * @param model 模型名称
     * @param input 用户输入
     * @param tools 工具列表
     * @param previousResponseId 上一次响应 ID
     * @param inputItems 输入项列表
     */
    public record ResponseCreateRequest(
        String model,
        String input,
        List<McpTool> tools,
        @JsonProperty("previous_response_id")
        String previousResponseId,
        @JsonProperty("input")
        List<Map<String, Object>> inputItems
    ) {
        public ResponseCreateRequest(String model, String input, List<McpTool> tools, String previousResponseId) {
            this(model, input, tools, previousResponseId, null);
        }
    }

    /**
     * MCP 工具定义。
     *
     * @param type 工具类型，固定为 mcp
     * @param serverLabel 服务标签
     * @param serverDescription 服务说明
     * @param serverUrl MCP 服务地址
     * @param requireApproval 审批策略
     * @param authorization 访问令牌
     */
    public record McpTool(
        String type,
        @JsonProperty("server_label")
        String serverLabel,
        @JsonProperty("server_description")
        String serverDescription,
        @JsonProperty("server_url")
        String serverUrl,
        @JsonProperty("require_approval")
        String requireApproval,
        String authorization
    ) {
    }

    /**
     * 最小响应对象。
     *
     * @param id 响应 ID
     * @param output 输出项
     */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record ResponseResult(
        String id,
        List<OutputItem> output
    ) {
    }

    /**
     * 输出项对象。
     *
     * @param id 输出项 ID
     * @param type 输出项类型
     * @param name 工具名
     * @param arguments 工具参数
     * @param serverLabel 服务标签
     * @param error 失败信息
     */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record OutputItem(
        String id,
        String type,
        String name,
        String arguments,
        @JsonProperty("server_label")
        String serverLabel,
        Object error
    ) {
    }
}
```

上面这段代码要重点理解的，不是 Java record 的写法，而是这几个官方字段：

- `tools[].type = "mcp"`
- `server_url`
- `authorization`（按需）
- `require_approval`
- `previous_response_id`
- `mcp_approval_response`

这些字段都来自 OpenAI 官方 MCP 指南，而不是某个第三方博客约定。

## 4. 审批请求的识别与审计

根据 OpenAI 官方文档，当平台需要你确认是否允许把数据发给远程 MCP 服务时，会在响应输出中返回 `mcp_approval_request`。

因此在工程上建议至少做两件事：

```java
package com.llcoding.blog.mcp;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/**
 * MCP 审批审计日志组件。
 * <p>
 * 负责记录审批请求，便于后续做人工确认、审计留痕和问题排查。
 * </p>
 */
@Component
public class McpApprovalAuditLogger {

    private static final Logger log = LoggerFactory.getLogger(McpApprovalAuditLogger.class);

    /**
     * 记录审批请求。
     *
     * @param item MCP 审批输出项
     */
    public void logApproval(RemoteMcpChatService.OutputItem item) {
        if (item == null) {
            throw new IllegalStateException("审批输出项不能为空");
        }

        // MAIN: 这里至少要把审批 ID、服务标签和参数落日志，后续才能复盘到底发了什么数据出去。
        log.info("MCP approval request received: id={}, serverLabel={}, name={}, arguments={}",
            item.id(), item.serverLabel(), item.name(), item.arguments());
    }
}
```

如果你的工具只是只读、低风险、且数据边界已经非常清楚，才考虑把某些场景改成 `require_approval = "never"`。  
否则，一上来就全量自动审批，通常是新手最容易犯的错。

## 5. 如果你是自己维护 MCP 服务，Spring AI 可以负责服务端或客户端接入

如果你的目标不是直接使用第三方 Remote MCP server，而是：

- 自己用 Spring Boot 暴露 MCP 服务
- 或者你的 Java 应用要主动连接多个 MCP 服务

那么更适合看 Spring AI 的 MCP 文档。

Spring AI 官方文档已经明确说明：

- MCP Client Starter 支持 `STDIO`、`SSE`、`Streamable-HTTP` 和 `Stateless Streamable-HTTP`
- 生产环境更推荐 `spring-ai-starter-mcp-client-webflux`
- `spring.ai.mcp.client` 下有成体系的连接配置

例如一个很典型的配置片段会长这样：

```yaml
spring:
  ai:
    mcp:
      client:
        type: SYNC
        request-timeout: 20s
        streamable-http:
          connections:
            ticket-server:
              url: http://localhost:8080
              endpoint: /mcp
```

这段配置不是给 OpenAI Responses API 直接用的，而是给你的 Spring Boot 应用自己作为 MCP Client 使用的。  
它和前面的 Remote MCP 代码示例，解决的是相邻但不同层次的问题。

## 常见坑

## 1. 把 Remote MCP 当成“函数回调升级版”

Remote MCP 涉及的是远程服务访问、鉴权、审批、网络边界和审计。  
如果你把它理解成“就是换个名字的 Function Calling”，后面一定会漏掉安全设计。

## 2. 一上来就把 `require_approval` 设成 `never`

OpenAI 官方文档明确说明，默认是先请求审批，再共享数据。  
这其实已经在提醒你：

> **数据出站不是小事。**

对于涉及用户隐私、订单信息、内部知识、合同文本的场景，更应该先从显式审批开始。

## 3. 没有想清楚谁来持有 OAuth Token

官方文档说明 Remote MCP server 有时需要 `authorization`。  
这就会引出一系列工程问题：

- 是用户级 Token 还是应用级 Token
- Token 由前端带入，还是由后端换取
- Token 过期后怎么刷新
- 工具调用失败时，怎么区分是模型问题还是鉴权问题

这类问题如果不提前设计，后面基本都会返工。

## 4. 把高风险写操作直接交给自动工具调用

即便技术上能做到，也不代表工程上应该默认这么做。  
对于这类操作，通常至少要考虑：

- 人工审批
- 只读与写入分离
- 服务端二次校验
- 审计留痕

不要把“模型能调用工具”误解成“模型应该直接拥有业务操作权限”。

## 5. 混淆 OpenAI Connector 与 Spring AI MCP Client

这两个都叫 MCP，很容易让新人混淆。  
最简单的判断方式是：

- 如果你在发 OpenAI `/responses` 请求，那通常是在用 OpenAI 的 `mcp` 工具能力
- 如果你在写 `spring.ai.mcp.client.*` 配置，那通常是在让 Spring Boot 自己当 MCP Client

## 6. 忽略传输协议与部署边界

Spring AI 文档已经把 `STDIO`、`SSE`、`Streamable-HTTP` 等传输方式区分得很清楚。  
OpenAI Remote MCP 文档也明确区分了公网 Remote MCP 与需要 Secure MCP Tunnel 的场景。

所以部署前一定要先回答：

- 这是公网可达服务，还是内网服务
- 是否需要 Tunnel
- 是只读查询，还是会触发业务写入
- 是单租户，还是多租户共享工具

## 实践建议

## 建议一：先从只读工具开始

对 Java 团队来说，最稳妥的第一步通常不是“让模型直接改数据”，而是：

- 查询工单
- 读取知识库
- 拉取日历
- 获取库存快照

先把只读工具链路跑通，再逐步评估写操作工具。

## 建议二：把审批、鉴权、审计当成正式设计项

不要把审批逻辑写成一段临时 `if`，也不要把外部 Token 当作普通字符串到处传。

至少要提前明确：

- 哪些服务可被模型访问
- 哪些场景必须人工审批
- 审批记录存哪里
- 工具失败如何归因

## 建议三：区分“模型编排”和“工具实现”

模型负责“什么时候调用哪个工具”，  
你的后端负责“这个工具到底允不允许被调、能调到什么程度、结果如何审计”。

这两个职责不要混在一起。

## 建议四：对外部工具结果做最小信任

即便 MCP 工具成功返回了结果，也不要默认它一定完全正确。  
对于关键业务，仍然要保留：

- 参数校验
- 结果校验
- 写操作二次确认
- 异常分级处理

## 建议五：如果你要自建 MCP 服务，优先沿用 Spring AI 官方能力

既然 Spring AI 已经提供了 MCP Client / Server Starter，就没有必要再从零手写一套 Java 协议层。  
这不仅节省时间，也更有利于后期维护与对齐官方演进方向。

## 总结

如果你是 Java / Spring Boot 开发者，OpenAI Remote MCP 最值得你学会的，不是“多记几个请求字段”，而是背后的工程判断：

- 什么时候该继续用普通 Function Calling
- 什么时候该接入 MCP
- 什么样的工具必须经过审批
- 什么样的服务应该留在 Spring Boot 内部自己控制

你可以把它理解成一个很务实的分层思路：

- **模型能力层**：OpenAI Responses API 通过 `mcp` 工具访问外部能力
- **应用集成层**：Spring Boot 负责鉴权、审批、审计和业务边界
- **协议标准层**：MCP 负责尽量统一模型与工具之间的交互方式

很多 AI 工程项目真正的难点，从来不是“模型能不能说”，而是：

> **模型接触外部世界时，系统还能不能保持可控、可审计、可维护。**

这也是 Remote MCP 比“再写一个工具回调 Demo”更值得认真理解的地方。

## 参考资料

- [OpenAI MCP and Connectors Guide](https://developers.openai.com/api/docs/guides/tools-connectors-mcp)
- [OpenAI Responses API Guide](https://developers.openai.com/api/docs/guides/responses)
- [OpenAI Prompt Caching Guide](https://developers.openai.com/api/docs/guides/prompt-caching)
- [OpenAI Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/tools-connectors-mcp#secure-mcp-tunnel)
- [Spring AI MCP Client Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html)
- [Spring AI MCP Overview](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-overview.html)
- [Spring AI MCP Security](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-security.html)
