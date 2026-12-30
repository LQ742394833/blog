---
title: Spring AI 结构化输出、Tool Calling 与 MCP 选型入门：别把三件事混成一件事
description: 面向有 Java / Spring Boot 基础、但 AI 工程经验较少的读者，系统讲清 Spring AI 中结构化输出、Tool Calling 和 MCP 的职责边界、适用场景、落地方式与常见误区。
date: 2026-07-23
tags:
  - Spring AI
  - Structured Output
  - Tool Calling
  - MCP
  - Spring Boot
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L2-实战
articleType: comparison
---

# Spring AI 结构化输出、Tool Calling 与 MCP 选型入门：别把三件事混成一件事

很多 Java 团队刚开始做 AI 功能时，常常把下面三类需求混在一起：

- 我只想让模型稳定输出 JSON，方便后端反序列化；
- 我想让模型决定什么时候去查订单、查库存、发起某个动作；
- 我已经有外部工具平台，想让模型通过统一协议接进去。

这三件事看起来都像“让模型更能干”，但它们解决的问题完全不同：

- **结构化输出**解决的是“输出长什么样”；
- **Tool Calling**解决的是“模型什么时候请求调用应用内工具”；
- **MCP**解决的是“工具和资源如何用标准协议接入”。

如果边界没分清，最常见的结果就是：

- 本来只需要 `entity()` 的地方，硬上工具调用，链路白白变复杂；
- 本来只是本地 Java 方法，过早包装成 MCP，增加运维和安全成本；
- 本来应该走工具调用的实时查询，却误以为“让模型输出一个 JSON 就够了”。

这篇文章不追求把概念讲得很炫，而是想帮你建立一个对初学者最有价值的判断框架：**先分清目标，再选能力，而不是先上最复杂的能力。**

## 背景与问题

以一个典型的 Spring Boot 智能客服接口为例，后端常见需求有三类：

| 业务需求 | 真正想解决的问题 | 更适合的能力 |
| --- | --- | --- |
| “把用户投诉整理成工单 JSON” | 输出格式稳定，便于程序消费 | 结构化输出 |
| “用户问订单状态时，先查订单系统再回答” | 让模型决定何时请求工具 | Tool Calling |
| “接入公司已有 MCP 搜索服务和文件服务” | 统一接入外部工具与资源 | MCP |

很多项目出问题，不是模型不够强，而是**能力选型和职责边界搞错了**。

截至 **2026 年 7 月 23 日**，Spring AI 官方稳定文档已经把这三块能力拆得很清楚：

- Structured Output 单独作为输出转换能力说明；
- Tool Calling 单独作为模型请求工具、应用执行工具的调用模式说明；
- MCP 单独作为标准化协议和 Boot Starter 集成说明。

这意味着它们在官方设计上本来就不是同一层东西。

## 先用一句话建立正确心智模型

可以先记住下面三句话：

### 1. 结构化输出

> 我想要模型按我指定的结构返回结果，但**不需要它访问外部世界**。

### 2. Tool Calling

> 我想让模型根据用户问题，**决定是否请求某个工具**，然后由我的应用执行这个工具。

### 3. MCP

> 我想把工具、资源、提示模板等能力，**通过统一协议**接入到模型应用里，而不是每个工具都手写一层私有适配。

## 官方文档给出的关键边界

先看几个非常关键的官方事实。

### 结构化输出不是工具调用

Spring AI Structured Output 文档明确说明：

- `StructuredOutputConverter` 是一种“尽力而为”的输出转换机制；
- 如果模型没有按要求返回结构化结果，仍然可能失败；
- `StructuredOutputConverter` **不用于 Tool Calling**，因为工具调用天然就带结构化参数。

这说明：**结构化输出的重点是“格式可靠”，不是“访问外部能力”。**

### Tool Calling 不是模型直接执行工具

Spring AI Tool Calling 文档明确说明：

- Tool calling 允许模型与一组 API / tools 交互；
- 但真正的工具调用逻辑由客户端应用负责；
- 模型只能“请求调用”和“给出参数”，**并不会直接获得这些 API 的真实访问权**。

这说明：**Tool Calling 的重点是“模型决策，应用执行”。**

### MCP 不是“更高级的 JSON 输出”

Spring AI MCP 文档把 MCP 定义为：

- 让模型与外部工具、资源通过统一协议交互；
- Spring AI 通过专门的 Boot Starters 支持客户端与服务端；
- 客户端 Starter 可以把已注册的 MCP Tools 暴露为 `ToolCallbackProvider`，再接入 `ChatClient`。

这说明：**MCP 的重点是“标准化工具接入协议”，而不是替代结构化输出。**

## 一张表看懂三者怎么选

| 对比项 | 结构化输出 | Tool Calling | MCP |
| --- | --- | --- | --- |
| 核心目标 | 让模型按指定结构返回结果 | 让模型决定何时请求工具 | 用标准协议接入外部工具 / 资源 |
| 模型是否访问外部系统 | 否 | 间接访问，由应用执行 | 通过 MCP Server 暴露能力 |
| 应用是否要执行工具 | 否 | 是 | 通常仍要在 MCP 边界内处理协议与安全 |
| 典型输出 | Java 对象 / JSON / List / Map | 工具调用请求 + 工具结果 + 最终回复 | 来自 MCP Server 的工具、资源、Prompt 能力 |
| 最适合的起点 | 报表、摘要、分类、字段抽取 | 查订单、查库存、发消息、发起动作 | 已有独立工具平台或跨团队能力中心 |
| 初学者复杂度 | 低 | 中 | 高 |

如果你只记一条经验：

> **先问自己：我现在缺的是“稳定结构”，还是“外部动作”，还是“标准化接入”？**

## 什么时候优先用结构化输出

### 适用场景

- 从自然语言中抽取工单字段、标签、优先级；
- 生成前端可直接渲染的卡片数据；
- 让模型输出后续流程可消费的 DTO；
- 生成评审结果、风险等级、改写建议等结构化结论。

### 不适用场景

- 需要实时查数据库、查第三方接口；
- 需要让模型决定是否发起某个动作；
- 需要统一接入一个已经独立存在的工具平台。

### 为什么它适合新手

因为它几乎不改变你熟悉的 Spring Boot 编程模型。你依然是在做：

1. 定义一个 Java 类型；
2. 调模型；
3. 反序列化成对象；
4. 再走普通业务逻辑。

### Spring AI 示例

```java
package com.llcoding.ai.demo;

import java.util.List;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.api.AdvisorParams;
import org.springframework.stereotype.Service;

/**
 * MAIN: 演示如何把投诉文本抽取成结构化工单对象。
 */
@Service
public class ComplaintExtractionService {

    private final ChatClient chatClient;

    public ComplaintExtractionService(ChatClient.Builder chatClientBuilder) {
        this.chatClient = chatClientBuilder.build();
    }

    /**
     * 从用户原始投诉文本中抽取工单字段。
     *
     * @param complaintText 用户投诉原文
     * @return 结构化工单对象
     */
    public ComplaintTicket extract(String complaintText) {
        return this.chatClient.prompt()
            // MAIN: 启用 provider-native structured output 时，模型会直接按 schema 输出。
            .advisors(AdvisorParams.ENABLE_NATIVE_STRUCTURED_OUTPUT)
            .user(u -> u.text("""
                你是客服工单整理助手。
                请从下面文本中提取主题、问题摘要、优先级以及建议标签。
                文本：{complaintText}
                """).param("complaintText", complaintText))
            .call()
            .entity(ComplaintTicket.class);
    }

    /**
     * 投诉工单结构。
     *
     * @param subject 工单主题
     * @param summary 问题摘要
     * @param priority 优先级，建议使用 low / medium / high
     * @param tags 标签列表
     */
    public record ComplaintTicket(String subject, String summary, String priority, List<String> tags) {
    }
}
```

### 落地提醒

- Spring AI 文档强调，默认的 `StructuredOutputConverter` 本质上仍然是“best effort”，不是百分之百保证；
- 如果你的模型或供应商支持原生结构化输出，可以优先启用；
- 即便启用了 native structured output，也仍然要对关键字段做业务校验，不要把模型输出当成数据库真相。

## 什么时候优先用 Tool Calling

### 适用场景

- 用户问“这个订单现在到哪一步了”，需要查订单服务；
- 用户问“今天还有没有库存”，需要查库存服务；
- 用户说“帮我预约明天下午回访”，需要调用内部预约接口；
- 你希望模型自己判断“要不要查”，而不是后端先写死所有分支。

### 不适用场景

- 只是想要固定 JSON 输出；
- 工具非常少且流程完全固定，其实普通 Java 代码直接调接口更清楚；
- 高风险写操作还没做审批与审计。

### Tool Calling 真正解决的是什么

它解决的是：

- 模型先理解用户意图；
- 模型决定是否请求某个工具；
- 应用执行工具；
- 再把工具结果交回模型整理成最终回复。

这是一条**多步链路**，不是一次普通文本生成。

### Spring AI 示例

```java
package com.llcoding.ai.demo;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.stereotype.Component;
import org.springframework.stereotype.Service;

/**
 * MAIN: 演示订单查询工具。
 */
@Component
public class OrderTools {

    /**
     * 根据订单号查询订单状态。
     *
     * @param orderNo 订单号
     * @return 订单状态摘要
     */
    @Tool(description = "根据订单号查询订单当前状态，仅用于只读查询")
    public String queryOrderStatus(@ToolParam(description = "订单号") String orderNo) {
        // MAIN: 真实项目中这里通常会调用订单服务或仓储层。
        return "订单 " + orderNo + " 当前状态：已出库，等待配送";
    }
}

/**
 * MAIN: 演示让模型在需要时自行请求工具。
 */
@Service
public class OrderAssistantService {

    private final ChatClient chatClient;
    private final OrderTools orderTools;

    public OrderAssistantService(ChatClient.Builder chatClientBuilder, OrderTools orderTools) {
        this.chatClient = chatClientBuilder.build();
        this.orderTools = orderTools;
    }

    /**
     * 回答用户关于订单的问题。
     *
     * @param question 用户问题
     * @return 助手回复
     */
    public String answer(String question) {
        return this.chatClient.prompt()
            .system("你是订单助手。只有在确实需要订单实时状态时才调用工具。")
            .user(question)
            .tools(this.orderTools)
            .call()
            .content();
    }
}
```

### 工程落地思路

对于 Java 团队，更稳的做法通常是：

1. 先从**只读工具**开始；
2. 先把工具描述写清楚，而不是一开始就追求很多工具；
3. 对写操作做风险分级、审批、日志与幂等设计；
4. 把“工具执行失败”与“模型回答失败”分开观测。

## 什么时候优先用 MCP

### 适用场景

- 你们已经有独立的工具服务，希望统一暴露给多个 AI 客户端；
- 工具不只是函数，还有资源、Prompt、能力协商等协议需求；
- 你不想在每个 Spring Boot 项目里都手写一套工具注册和适配层；
- 工具来自跨团队平台，已经有清晰的边界和维护者。

### 不适用场景

- 你只是有一两个本地 Java 方法；
- 团队还没准备好处理 MCP 的网络边界、认证、审批和安全治理；
- 只是 Demo 阶段，连工具描述和调用链都还没稳定。

### 为什么很多团队会过早上 MCP

因为 MCP 很新，也很热，看起来像“统一标准”。但对小团队来说，过早上 MCP 的代价是：

- 本来应用内直接 `@Tool` 就能搞定的能力，被拆成额外服务；
- 部署、认证、日志、审批、超时、协议兼容都要管；
- 问题定位从“一个 Spring Boot 服务”变成“客户端 + MCP Server + 模型”三段式。

所以更现实的建议是：

> **如果工具就在当前应用里，先用 Tool Calling；如果工具已经是独立能力中心，再考虑 MCP。**

### Spring AI 集成示例

先加依赖：

```xml
<dependency>
    <groupId>org.springframework.ai</groupId>
    <artifactId>spring-ai-starter-mcp-client</artifactId>
</dependency>
```

再配置 MCP 连接：

```yaml
spring:
  ai:
    mcp:
      client:
        enabled: true
        name: llcoding-order-assistant
        version: 1.0.0
        type: SYNC
        streamable-http:
          connections:
            order-mcp:
              url: http://localhost:8083
              endpoint: /mcp
```

然后把 MCP 提供出来的工具回调接入 `ChatClient`：

```java
package com.llcoding.ai.demo;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.tool.ToolCallback;
import org.springframework.ai.tool.ToolCallbackProvider;
import org.springframework.stereotype.Service;

/**
 * MAIN: 演示把 MCP Server 暴露的工具接入聊天客户端。
 */
@Service
public class McpOrderAssistantService {

    private final ChatClient chatClient;
    private final ToolCallbackProvider toolCallbackProvider;

    public McpOrderAssistantService(ChatClient.Builder chatClientBuilder,
                                    ToolCallbackProvider toolCallbackProvider) {
        this.chatClient = chatClientBuilder.build();
        this.toolCallbackProvider = toolCallbackProvider;
    }

    /**
     * 使用 MCP 工具回答用户问题。
     *
     * @param question 用户问题
     * @return 助手回复
     */
    public String answer(String question) {
        ToolCallback[] toolCallbacks = this.toolCallbackProvider.getToolCallbacks();
        return this.chatClient.prompt()
            .system("你是订单助手。优先使用 MCP 中暴露的只读工具回答问题。")
            .user(question)
            .toolCallbacks(toolCallbacks)
            .call()
            .content();
    }
}
```

### 这里真正的收益是什么

不是“模型更聪明了”，而是：

- 工具接入方式更统一；
- 多个客户端可复用同一套工具服务；
- 工具发现、资源访问、协议协商更标准化；
- 工具平台和业务应用的职责边界更清晰。

## 给小白的选型顺序

如果你现在刚从 Spring Boot 进入 AI 工程，推荐按下面顺序演进：

1. **先学结构化输出**
   先让模型稳定输出 DTO、列表、标签、摘要。
2. **再学 Tool Calling**
   等你确实要接订单、库存、知识库、审批流时，再引入工具调用。
3. **最后再学 MCP**
   等工具已经跨服务、跨团队、跨客户端复用时，再考虑协议统一。

这个顺序的好处是：**每一步都只增加一层复杂度**，不会一上来就把系统做成难以定位问题的黑盒。

## 常见坑

### 1. 把结构化输出当成“无副作用的万能工具”

误区是：让模型输出一个 `{"action":"queryOrder","orderNo":"A1001"}`，然后后端自己解析执行。

这样当然能跑，但这其实是在**手搓一版简化 Tool Calling**。问题是：

- 你要自己处理 schema、重试、日志和错误分支；
- 工具语义不清晰；
- 后面工具一多，很快会乱。

如果需求已经是“让模型决定何时请求动作”，那就直接用 Tool Calling。

### 2. 把 Tool Calling 当成“模型真的有系统权限”

模型没有数据库账号，也没有订单系统权限。真正执行动作的还是你的 Spring Boot 应用。

因此你必须自己负责：

- 认证鉴权；
- 参数校验；
- 超时与重试；
- 审批；
- 审计日志。

### 3. 把 MCP 当成“所有工具都必须迁过去”

并不是。MCP 更像企业级工具接入标准，不是每个项目都必须先上。

如果只是当前服务里一个查询方法，`@Tool` 通常已经足够。

### 4. 只看 Demo，忽略模型和版本差异

Spring AI 文档明确提到：

- 原生结构化输出能力依赖具体模型和供应商支持情况；
- MCP Starter 同时支持多种传输方式；
- 工具调用与 MCP 的可用能力要看具体模型、传输和服务配置。

所以不要把“某个 Demo 跑通”理解为“线上一定稳定”。

## 实践建议

### 建议一：先按“最小可行复杂度”选型

- 只是抽取字段：结构化输出；
- 只是应用内查询：Tool Calling；
- 已有独立工具中心：MCP。

### 建议二：对写操作默认更谨慎

无论是 Tool Calling 还是 MCP，只要涉及写操作，都建议至少补上：

- 人工审批或风险分级；
- 幂等键；
- 审计日志；
- 可回放的调用记录。

### 建议三：把“模型质量问题”和“工具系统问题”分开看

例如：

- 模型没按 schema 输出，是结构化输出质量问题；
- 模型没有选择正确工具，是工具描述或提示词问题；
- 工具超时、鉴权失败，是应用或 MCP 系统问题。

分层观测，比统一记成“AI 出错了”更有排查价值。

### 建议四：优先复用 Spring AI 已有能力

Spring AI 已经提供了：

- `entity()` 这类结构化输出入口；
- `@Tool` 与 ToolCallback 体系；
- MCP Client / Server Boot Starters。

先用官方能力跑通，再决定是否做更深的自定义封装，通常比一开始就自己抽一套“AI 中台接口”更稳。

## 总结

把这篇文章压缩成一句话：

> **结构化输出关注“结果结构”，Tool Calling 关注“工具决策与执行链路”，MCP 关注“工具接入协议标准化”。**

对 Java / Spring Boot 初学者来说，最容易走偏的不是 API 不会写，而是还没搞清楚问题类型，就先上了最复杂的方案。

所以更推荐的路线是：

- 先学会把模型输出稳定变成 Java 对象；
- 再学会让模型按需请求工具；
- 最后再在跨团队、跨系统场景下引入 MCP。

这样做，系统复杂度、排障成本和认知负担都会低很多。

## 参考资料

- [Spring AI Structured Output Converter](https://docs.spring.io/spring-ai/reference/api/structured-output-converter.html)
- [Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Model Context Protocol (MCP)](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-overview.html)
- [Spring AI MCP Client Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html)
- [OpenAI Function Calling Guide](https://developers.openai.com/api/docs/guides/function-calling)
- [OpenAI Structured Outputs Guide](https://developers.openai.com/api/docs/guides/structured-outputs)
- [OpenAI MCP and Connectors Guide](https://developers.openai.com/api/docs/guides/tools-connectors-mcp)
