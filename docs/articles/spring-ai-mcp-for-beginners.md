---
title: Spring AI MCP 入门：让你的 Java AI 应用安全接入外部工具
description: 面向 Java 与 Spring Boot 初学者，系统讲清 MCP 是什么、它和 Function Calling 的关系、Spring AI 中如何接入 MCP Server，以及工程落地时的边界与常见坑。
date: 2026-05-26
tags:
  - Spring AI
  - MCP
  - Spring Boot
  - AI 工程化
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L1-入门
articleType: guide
---

# Spring AI MCP 入门：让你的 Java AI 应用安全接入外部工具

很多 Java 开发者第一次做 AI 应用时，通常会先把模型接起来，让它能聊天、能总结、能生成文本。再往前走一步，很快就会遇到一个更实际的问题：

**如果我希望模型去“使用外部能力”，比如查数据库、读文档、调用内部接口、操作本地工具，该怎么做，才不会把系统做得又乱又危险？**

这正是 MCP 进入主流工程视野的原因。

MCP 全称是 Model Context Protocol。你可以先把它理解成一种“让模型和外部工具、资源、提示模板建立标准连接”的协议层。它不是某一家模型厂商独有的私有能力，而是试图把“模型如何接工具”这件事标准化。

本文会尽量用 Java / Spring Boot 小白能听懂的方式，讲清下面几件事：

- MCP 到底解决什么问题。
- 它和普通 Function Calling 是什么关系。
- 什么场景适合用，什么场景不适合硬上。
- Spring AI 里怎么把 MCP Server 接进来。
- 线上工程里最容易踩哪些坑。

如果你已经会写基本的 `ChatClient` 调用，这篇文章可以帮助你把 AI 应用从“只会聊天”推进到“能连接真实外部能力”。

## 背景与问题

先看一个典型需求：

你想做一个面向公司内部研发团队的 AI 助手，它需要回答这些问题：

- “帮我查一下今天测试环境最后一次发布记录。”
- “读取 `README` 和接口文档后，给我总结一下这个服务怎么启动。”
- “把这个工单内容分类，再调用内部工单 API 创建记录。”

如果没有统一的工具接入方式，团队通常会走向下面几种做法：

1. 在 prompt 里硬编码一堆“如果遇到某类问题就调用某个函数”的描述。
2. 每接一个新系统，就自己封装一套工具描述格式。
3. 不同模型、不同网关、不同 Agent 框架各用一套工具协议。

这样做短期能跑，长期会出现几个明显问题：

- 工具定义不统一，迁移成本高。
- 一个项目里很难同时接 IDE 工具、本地脚本、知识库服务、企业内部 API。
- 模型能看到哪些资源、能调用哪些动作，边界越来越难管理。
- 工具接多了以后，排查问题会非常痛苦。

MCP 的价值就在这里：**它试图把“模型连接外部世界”的接口标准化。**

根据 MCP 官方文档，MCP 不只是“工具调用协议”，还包含了工具（Tools）、资源（Resources）和提示模板（Prompts）等概念。也就是说，它的目标不是只解决“能不能调函数”，而是更系统地解决“模型如何获取上下文和动作能力”。

## 先分清：MCP 和 Function Calling 不是一回事

这是初学者最容易混淆的点。

| 概念 | 主要解决的问题 | 更像什么 |
| --- | --- | --- |
| Function Calling / Tool Calling | 让模型决定是否调用某个函数 | 模型会不会“干活” |
| MCP | 让工具、资源、提示模板以标准协议暴露给客户端 | 这些能力怎么“接进来” |

换句话说：

- `Function Calling` 更关注“模型如何触发调用”。
- `MCP` 更关注“外部能力如何以标准方式提供给模型系统”。

两者不是对立关系，很多时候反而是上下游关系。

在 Spring AI 里，一个常见落地方式是：

1. 通过 MCP Client 连接一个或多个 MCP Server。
2. 把这些 MCP 工具转成 Spring AI 可用的工具回调。
3. 再交给模型在对话过程中选择是否调用。

所以你可以把它理解成：

**MCP 负责“接入标准化”，Function Calling 负责“调用决策”。**

## 适合小白理解的核心概念

### 1. MCP Client 和 MCP Server

这是最基础的角色关系。

- `MCP Server`：把某些工具、资源或提示模板暴露出来。
- `MCP Client`：连接这些 Server，并把它们带给上层 AI 应用。

对于 Spring Boot 开发者来说，通常你的应用会扮演 `MCP Client`。

比如：

- 你的 Java 服务是客户端。
- 文件系统工具服务、Git 工具服务、数据库查询服务、企业内部知识服务是服务器。

Spring AI 当前官方文档也把重点放在了 MCP Client 场景，也就是“如何在 Spring 应用中消费 MCP Server 提供的能力”。

### 2. Tools、Resources、Prompts

MCP 官方把能力分成几类，其中最值得初学者先理解的是这三种：

- `Tools`：可执行动作，比如搜索、读文件、调接口、执行查询。
- `Resources`：可被读取的上下文材料，比如文档、文件、配置、数据。
- `Prompts`：可复用的提示模板。

这三者放在一起看，你会更容易理解 MCP 的野心：

它不是只想让模型“能调用函数”，而是想把“动作、上下文、提示模板”都变成可标准连接的部件。

### 3. Transport

MCP Client 和 Server 之间还要通过某种传输方式通信。

Spring AI 当前参考文档里重点支持的 MCP Client 传输方式包括：

- `stdio`：通过标准输入输出和本地进程通信。
- 基于 HTTP 的流式传输方式，例如 `SSE`。

初学时可以这样理解：

- `stdio` 更适合本机拉起工具进程，本地开发体验直接。
- `SSE/HTTP` 更适合远程部署的 MCP Server，方便网络化接入。

具体该用哪一种，不是“谁更高级”，而是取决于你的部署形态。

## 适用场景与不适用场景

### 适合使用 MCP 的场景

- 一个 AI 应用要接多个外部工具，且希望统一管理。
- 工具来源复杂，既有本地工具，也有远程服务。
- 希望减少对单一 Agent 框架或单一模型厂商工具协议的绑定。
- 团队准备把“工具接入”做成长期可扩展能力，而不是一次性 Demo。
- 你希望未来能复用同一批工具到不同 AI 客户端或不同应用里。

### 不适合一上来就硬上 MCP 的场景

- 你只有 1 个非常简单的内部函数，例如“查天气”。
- 当前只是验证一个单模型 Demo，还没有多工具扩展需求。
- 团队对 AI 工具调用、权限控制、调用审计还完全没有设计。
- 你真正需要的是 RAG 检索，而不是工具协议。

一句话总结：

**如果你只是做一个小型单功能调用，直接用 Spring AI 普通工具回调通常更简单；如果你准备让工具体系长期扩展，MCP 更值得早一点纳入设计。**

## Spring AI 里的 MCP 落地思路

Spring AI 当前官方参考文档已经提供了 MCP Client 相关能力。对 Java 开发者来说，推荐先理解一条最小链路：

```text
ChatClient -> MCP Client -> MCP Server -> 外部工具/资源
```

更具体一点，可以把它想成：

```text
用户请求 -> Spring Boot Controller -> ChatClient
         -> MCP 工具回调提供器
         -> 模型决定是否调用工具
         -> MCP Server 执行
         -> 结果返回模型
         -> 模型整理最终答案
```

这条链路比“手写几十个本地函数定义”更有工程组织性，因为工具的暴露方式、描述方式和连接方式都更可控。

## 一个适合初学者的最小落地方案

下面的示例重点不是做出完整生产系统，而是帮助你建立正确的 Spring AI 接入思路。

### 依赖示例

以 Maven 为例，可以先引入 Chat Model 和 MCP Client 相关 starter。实际 artifact 名称和可选模块应以你使用时的 Spring AI 官方文档为准：

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-mcp-client</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
</dependencies>
```

这里要特别提醒一点：

Spring AI 和 MCP 都还在持续演进，starter 名称、配置键、可选传输模块在不同版本里可能会调整。写项目时不要凭印象抄旧文章，应该回到你当前版本对应的官方参考文档确认。

### 方案一：通过 `stdio` 连接本地 MCP Server

`stdio` 方案适合本地开发、单机实验，或者某些需要由应用直接拉起的工具进程。

配置示意如下：

```yaml
spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      chat:
        options:
          model: gpt-4.1-mini
    mcp:
      client:
        stdio:
          connections:
            filesystem:
              command: npx
              args:
                - -y
                - "@modelcontextprotocol/server-filesystem"
                - D:/workspace/llcode-ws/Blog
```

这段配置表达的意思是：

- Spring AI 作为 MCP Client；
- 通过 `stdio` 拉起一个本地 MCP Server；
- 这个 Server 暴露的是文件系统能力；
- 模型后续可在受控范围内访问指定目录。

注意，这里的 NPM 包名和启动参数属于“容易变化的信息”。如果你真的要接某个具体 MCP Server，请以该 Server 当前官方说明为准。

### 方案二：通过远程流式方式连接 MCP Server

如果你的 MCP Server 是独立部署的，更常见的是通过 HTTP 流式方式连接。配置示意如下：

```yaml
spring:
  ai:
    mcp:
      client:
        sse:
          connections:
            company-docs:
              url: http://mcp-server.internal:8081
```

这种方案更适合：

- 多个应用共享同一个 MCP Server。
- 工具服务要独立扩缩容。
- 不希望业务应用本地直接启动工具进程。

如果你在企业网络里落地，远程方式通常比 `stdio` 更符合统一运维思路。

### 把 MCP 工具接给 `ChatClient`

Spring AI 当前文档提供了把 MCP 能力转换成工具回调的方式。下面给一个偏“概念正确”的 Java 示例：

```java
package com.llcode.blog.mcp;

import java.util.List;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.SimpleLoggerAdvisor;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.mcp.SyncMcpToolCallbackProvider;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class AiMcpConfig {

    @Bean
    ChatClient chatClient(ChatModel chatModel,
                          List<SyncMcpToolCallbackProvider> toolProviders) {
        return ChatClient.builder(chatModel)
            .defaultAdvisors(new SimpleLoggerAdvisor())
            .defaultTools(toolProviders.toArray())
            .build();
    }
}
```

上面这段代码的核心意思不是“API 细节必须一字不差”，而是帮你建立正确认知：

1. 先由 Spring AI 管理 MCP 连接。
2. 再把 MCP 工具暴露成 Spring AI 可调用的工具能力。
3. 最后再让 `ChatClient` 在对话中使用这些工具。

如果你发现当前版本中的类名、包名或装配方式和示例略有不同，请优先以你项目所用版本的官方参考文档为准。

### Controller 示例

```java
package com.llcode.blog.mcp;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class McpAssistantController {

    private final ChatClient chatClient;

    public McpAssistantController(ChatClient chatClient) {
        this.chatClient = chatClient;
    }

    @GetMapping("/ai/mcp/ask")
    public String ask(@RequestParam String question) {
        return chatClient.prompt()
            .system("""
                你是一个面向 Java 开发团队的工程助手。
                只有在确实需要外部工具时才调用工具。
                无法确认的信息要明确说明不确定，不要编造不存在的文件、接口或结果。
                """)
            .user(question)
            .call()
            .content();
    }
}
```

这个写法的重点在于系统提示词里的边界约束：

- 不要每次都滥用工具。
- 不确定就说明不确定。
- 不要把工具没有返回的内容编造成事实。

这类约束在 MCP 场景里非常重要，因为你接入的已经不是“纯文本生成”，而是“模型可能真的去动外部能力”。

## 工程落地思路

### 1. 从“小而硬”的工具开始

初学时不要一口气接十几个 MCP Server。更稳妥的推进顺序是：

1. 先接一个用途明确、风险较低的工具。
2. 先验证工具描述是否清晰、结果是否稳定。
3. 再逐步增加资源读取、远程服务和更多工具。

例如，最适合入门的工具往往是：

- 只读文件查询。
- 文档检索。
- 只读数据库查询。
- 只读工单搜索。

而不建议一开始就上：

- 删除文件。
- 修改生产数据。
- 自动执行部署脚本。
- 能跨多个系统写入的复合工具。

### 2. 先做只读，再做写操作

这是 MCP 工程化里非常关键的一条原则。

因为一旦模型有机会执行写操作，就会立刻带来这些问题：

- 权限怎么控？
- 参数怎么校验？
- 失败怎么回滚？
- 审计怎么留痕？
- 谁来承担误调用风险？

对于大多数 Java 团队，正确路径通常是：

```text
只读工具 -> 低风险写工具 -> 人工确认后执行 -> 高风险操作永不直连
```

### 3. 把“工具可见范围”当成安全边界

MCP 让工具接入更容易，但也意味着暴露范围更需要约束。

比如文件系统 MCP Server，如果你把整个磁盘都暴露给模型，那不是“方便”，而是明显的安全设计失误。

更稳妥的做法是：

- 限制目录白名单。
- 限制只读范围。
- 对远程 MCP Server 做鉴权。
- 不同环境使用不同连接配置。
- 把高危工具隔离到单独 Server。

### 4. 工具返回结构要稳定

很多初学者会把重点放在“模型会不会调用工具”，却忽略了更关键的一点：**工具返回的数据结构稳不稳定。**

如果工具今天返回：

```json
{ "status": "ok", "data": "..." }
```

明天又变成：

```json
{ "success": true, "result": "..." }
```

那模型上层提示词、下游解析逻辑和排查成本都会一起变差。

不管你是不是用 MCP，工具结果都应该尽量：

- 字段命名稳定。
- 失败结构统一。
- 错误信息可观测。
- 不要把业务异常藏在模糊文本里。

### 5. 给工具调用留日志和审计线索

线上排查时，你至少要知道：

- 本次请求用了哪个模型。
- 模型是否触发了工具调用。
- 调了哪个 MCP Server。
- 调了哪个工具。
- 工具输入参数是什么。
- 工具返回成功还是失败。
- 最终回复是否引用了工具结果。

Spring AI 当前文档中提供了工具调用与可观测性相关能力，但不同版本的细节会变化。你至少应结合应用日志、请求 ID、会话 ID 和链路追踪做基础留痕。

## 常见坑

### 1. 把 MCP 当成“万能 Agent 框架”

MCP 很重要，但它不是“有了它就自动拥有完整 Agent 能力”。

它主要解决的是标准化连接问题，不会自动帮你完成：

- 复杂任务规划。
- 多步决策可靠性。
- 权限审批流。
- 业务补偿机制。

所以，不要把协议层能力误解成完整应用能力。

### 2. 工具接进来就默认可信

这是非常危险的误区。

模型会不会乱用工具是一回事，工具本身是否可信、是否越权是另一回事。即使模型层已经做了限制，工具层仍然要：

- 校验参数。
- 做权限判断。
- 控制超时。
- 限制副作用。

不要把安全责任全部推给 prompt。

### 3. 用 MCP 解决本该用 RAG 解决的问题

如果你的需求只是“从大量文档中找相关内容再回答”，很多时候优先考虑 RAG。

MCP 更适合：

- 连接真实工具。
- 读取明确资源。
- 统一外部能力协议。

如果只是为了“查知识”，未必需要先引入 MCP。

### 4. 过早绑定某个 Demo Server

网络上有很多演示性质的 MCP Server，拿来学习可以，但别直接照搬到生产方案里。

你至少要核对：

- 是否有人维护。
- 是否有权限控制能力。
- 是否适合企业环境。
- 是否支持你当前运行方式。
- 是否有稳定版本说明。

### 5. 文章和代码示例过时

MCP 生态变化很快，Spring AI 的 MCP 支持也在持续演进。

因此，任何涉及下面内容的信息，都不要只信旧教程：

- starter 名称。
- 配置前缀。
- 传输方式名称。
- 某个示例 MCP Server 的包名和启动方式。
- 某个类的精确包路径。

遇到这类信息，回官方文档核对一次，成本远小于后面排错。

## 实践建议

如果你准备在 Spring Boot 项目里认真落地 MCP，我建议按这个顺序推进：

1. 先用普通 `ChatClient` 跑通不带工具的问答。
2. 再接一个只读、低风险的 MCP Server。
3. 确认工具调用日志、超时和错误处理是可见的。
4. 再决定是走 `stdio` 本地进程，还是走远程流式连接。
5. 最后再评估是否要把更多企业内部能力抽成 MCP Server。

对 Java 团队来说，最重要的不是“尽快让模型能调用很多东西”，而是：

**把工具边界、权限边界、观测边界先定清楚。**

这样你后面无论接 RAG、Agent 还是企业系统，系统都会更稳。

## 总结

MCP 的核心价值，不是让 AI 应用看起来更时髦，而是让“模型连接外部工具和资源”这件事更标准、更可扩展。

你只要先抓住这几个点，就不会太容易走偏：

- MCP 解决的是标准化接入，不等于替代 Function Calling。
- Spring AI 更适合把你的 Spring Boot 应用当作 MCP Client 来消费外部能力。
- 入门时优先接只读、低风险工具，不要一开始就放开高危写操作。
- 任何涉及 starter、配置键、MCP Server 包名的细节，都要以当前官方文档为准。
- 真正的工程难点不在“能不能接上”，而在“权限、安全、审计、稳定性”。

如果你已经会写第一个 `ChatClient` 示例，那么下一步非常值得学习的能力之一，就是 MCP。它会让你的 AI 应用更接近真实工程，而不只是一个会说话的 Demo。

## 参考资料

- [Spring AI Reference: MCP](https://docs.spring.io/spring-ai/reference/api/mcp/)
- [Spring AI Reference: Tools](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference: Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Model Context Protocol Documentation](https://modelcontextprotocol.io/docs/getting-started/intro)
- [Model Context Protocol Specification](https://modelcontextprotocol.io/specification/2025-06-18)
