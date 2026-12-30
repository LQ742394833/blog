---
title: Spring AI 2.0 升级入门：从 1.x 迁到 2.0.x 前，先把 Boot 版本、Starter 改名和 OpenAI 边界看清楚
description: 面向有 Java 和 Spring Boot 基础、但 AI 工程经验较少的读者，系统讲清 Spring AI 2.0 升级前必须确认的版本前提、依赖变化、工具调用迁移、MCP 变化与常见误区。
date: 2026-07-14
tags:
  - Spring AI
  - Spring Boot
  - 升级迁移
  - Tool Calling
  - AI 工程化
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L1-入门
articleType: guide
---

# Spring AI 2.0 升级入门：从 1.x 迁到 2.0.x 前，先把 Boot 版本、Starter 改名和 OpenAI 边界看清楚

很多 Java 团队在看到 `Spring AI 2.0.0` 发布后，第一反应通常是：“把版本号一改，项目就能继续跑。”  
但真正动手升级时，往往很快就会发现事情没有这么简单：

- 你的项目还在 `Spring Boot 3.x`，而 Spring AI 2.0.x 官方文档已经明确写的是 `Spring Boot 4.0.x / 4.1.x`。
- 以前熟悉的 starter 名称、部分模块名称和包路径已经变了。
- 你原来还在用 `FunctionCallback`、`defaultFunctions()` 这套旧写法，升级后要切到 `ToolCallback` 语义。
- 你以为升到 2.0 后就自然能直接吃到 OpenAI 最新的 Responses API 全家桶，结果官方 OpenAI Chat 文档又明确提醒：这个客户端目前并不直接支持官方 OpenAI 的 Responses API 端点。

所以，这篇文章的重点不是“如何最快把版本号改上去”，而是先帮你把升级前最容易忽略的边界看清楚。

截至 **2026 年 7 月 14 日**，Spring AI 官方文档站点已经提供 `2.0.0`、`1.1.8`、`1.0.9` 三个稳定版本入口；其中 **Spring AI 2.0.x 支持 Spring Boot 4.0.x 和 4.1.x**。这意味着它不是一个适合所有现有项目“无脑平滑升级”的版本，而更像一次**带有平台基线变化的工程迁移**。

本文会重点讲清：

1. Spring AI 2.0 升级前到底要先确认什么。
2. 哪些变化只是“改个名字”，哪些变化会真正影响工程结构。
3. 什么项目适合现在升级，什么项目不适合。
4. 一个对 Java / Spring Boot 初学者更稳妥的迁移落地路径是什么。
5. 升级后最常见的坑有哪些。

## 背景与问题

很多团队第一次引入 Spring AI，通常都从一个最小 Demo 开始：

```text
Spring Boot 项目 -> 引入 Spring AI starter -> 配置 API Key -> 写 ChatClient -> 跑通回答
```

这个阶段的代码一般都比较轻，升级看起来也很简单。但当项目进入真实工程阶段后，Spring AI 往往已经不只是一个简单的 `chatClient.prompt().call().content()`：

- 你可能接了向量库。
- 你可能已经用了 tool calling。
- 你可能有自己的 MCP client 或 server。
- 你可能对接了 OpenAI 兼容模型、Ollama、Anthropic 或别的 provider。
- 你可能已经把日志、成本治理、评测链路、会话记忆一起接上了。

这时候，“升级 Spring AI”就不再只是一个库升级问题，而是会牵动下面几层：

| 层面 | 升级时会遇到什么 |
| --- | --- |
| 平台层 | Spring Boot 主版本是否匹配 |
| 依赖层 | starter、autoconfigure、BOM、模块名是否变化 |
| API 层 | `FunctionCallback`、`defaultFunctions()` 等旧 API 是否还在使用 |
| 能力层 | 你期待的新特性是否真的已被当前 Spring AI 抽象支持 |
| 工程层 | MCP、工具调用、会话记忆、观察指标是否受影响 |

所以，升级前最重要的一件事不是“先改代码”，而是先回答下面这个问题：

> 你这次是在做“小版本依赖更新”，还是在做“框架基线迁移”？

对 Spring AI 2.0 来说，很多项目更接近后者。

## 先把几个核心变化讲清楚

## 1. Spring AI 2.0.x 的前提是 Spring Boot 4

这是最先要确认的一点。

Spring AI 官方 Getting Started 页面明确说明：**Spring AI 2.0.x supports Spring Boot 4.0.x and 4.1.x**。  
这句话的含义不是“推荐搭配 Boot 4”，而是它的官方支持基线已经在这里。

对大多数现有企业项目来说，这会直接影响升级决策：

- 如果你的项目已经准备切到 `Spring Boot 4`，那可以一起评估 Spring AI 2.0。
- 如果你的项目还稳定跑在 `Spring Boot 3.x`，那就不要把 Spring AI 2.0 当成一个普通补丁升级。
- 如果你只是想接着维护现有 AI 功能，而没有 Boot 主版本升级计划，那么继续留在 `1.1.x` 往往更实际。

这也是本文最核心的一个判断标准：

> **先问 Boot，再问 Spring AI。**

不要倒过来。

## 2. Starter、Autoconfigure、模块命名已经系统性调整

Spring AI 的升级说明里明确给出了通用命名变化：

- Model starters：`spring-ai-{model}-spring-boot-starter` -> `spring-ai-starter-model-{model}`
- Vector store starters：`spring-ai-{store}-store-spring-boot-starter` -> `spring-ai-starter-vector-store-{store}`
- MCP starters：`spring-ai-mcp-{type}-spring-boot-starter` -> `spring-ai-starter-mcp-{type}`

这类变化看起来只是“名字换了”，但对工程实际影响很大，因为它会同时影响：

- `pom.xml` / `build.gradle`
- README 和内部接入文档
- 脚手架模板
- 公司内部 parent BOM 或依赖白名单

如果你们团队以前还显式引过老的 monolithic autoconfigure 工件，那么也要注意：官方文档说明，原来的单体自动配置工件已经不再提供，改成了按模型、向量库、MCP 等组件拆分的自动配置工件。

这背后的原因也值得理解：官方说明拆分自动配置是为了减少不同依赖库版本冲突带来的影响，例如 Google Protocol Buffers、Google RPC 等传递依赖冲突。

换句话说，这次调整不是单纯“为了好看”，而是有明显工程动机的。

## 3. Function Calling 的旧命名要正式迁到 Tool Calling

如果你的项目已经用了函数调用，这部分升级几乎绕不开。

Spring AI 官方迁移文档把几个关键变化写得很直接：

- `FunctionCallback` -> `ToolCallback`
- `FunctionCallingOptions` -> `ToolCallingChatOptions`
- `ChatClient.builder().defaultFunctions()` -> `ChatClient.builder().defaultTools()`
- `ChatClient.functions()` -> `ChatClient.tools()`

这里不要只把它理解成“换个类名”。更准确的理解是：

- Spring AI 正在全面对齐行业里更通行的 **Tool Calling** 术语。
- 你的业务代码、注释、团队内部概念也应该跟着收敛，不要一半叫 function，一半叫 tool。

对于新手来说，最容易踩的坑是：**以为项目能编译通过，就算迁移完成。**

实际上，即使旧 API 暂时还能工作，官方迁移指南已经明确建议尽快迁到新 API，而不是继续堆旧写法。

## 4. Tool Search Advisor 已经拆成独立模块与 starter

如果你之前用过动态工具发现，或者准备在工具很多时减少上下文冗余，这个变化要特别注意。

Spring AI 2.0 升级说明明确提到：

- `ToolSearchToolCallingAdvisor` 已迁移到独立模块。
- 新模块名是 `spring-ai-tool-search-advisor`。
- 同时新增了对应的 auto-configuration 和 starter：`spring-ai-starter-tool-search-advisor`。

并且，官方给出了启用属性：

```properties
spring.ai.chat.client.tool-search-advisor.enabled=true
spring.ai.chat.client.tool-search-advisor.tool-index-type=regex
```

这类变化会影响两个判断：

1. 你以前如果只是从旧模块里直接 import 类，现在升级后要同时改依赖和包路径。
2. 如果你用的是 Spring Boot 自动配置方式，那么 2.0 反而更容易把这类能力以 starter 方式接进来。

## 5. 升到 2.0，不等于 Spring AI 已经原生覆盖 OpenAI Responses API 的所有新玩法

这是这次文章最想提醒读者的一点。

很多人会把下面两件事自动画上等号：

- Spring AI 升到 2.0
- OpenAI 最新推荐的 Responses API 能力直接都能通过现有 Spring AI OpenAI Chat 客户端拿到

但截至 **2026 年 7 月 14 日**，Spring AI 官方 OpenAI Chat 文档明确写到：

- 如果要拿到官方 OpenAI reasoning 模型的真实 reasoning text，需要用 **OpenAI 的 Responses API**；
- 而这个 **Responses API 是一个单独端点，当前这个客户端并不支持**。

与此同时，OpenAI 官方“迁移到 Responses API”文档又明确强调：

- Responses API 是新的核心 API primitive；
- 新项目推荐优先使用 Responses API；
- 它承载了 web search、file search、code interpreter、remote MCP 等更多 agentic 能力。

这就形成了一个非常重要的工程边界：

> **Spring AI 2.0 的升级，不能自动替代你对 OpenAI 平台原生能力支持范围的核对。**

如果你的目标只是标准的 ChatModel、Embedding、Tool Calling、RAG、MCP 等 Spring AI 已抽象好的能力，Spring AI 2.0 很合适。  
但如果你的目标是“第一时间吃到 OpenAI Responses API 的某个最新内建能力”，那就要先确认当前 Spring AI 抽象是否已经覆盖；如果没有，就应该接受“局部直连官方 API”的现实，而不是假设升级框架就能自然获得。

## 6. 如果你用了 MCP，2.0 的变化不只是依赖改名

Spring AI 2.0 里的 MCP 变化也值得单独看。

官方 Upgrade Notes 至少提了几个要点：

- MCP Java SDK 升级到了 `2.0.0`。
- Server 端工具入参校验默认开启。
- `mcp-spring-webflux`、`mcp-spring-webmvc` 这两个 Spring transport 模块已经转移到 Spring AI 项目下。
- 使用 `@McpTool` 等注解时，相关依赖和包路径也有迁移。

其中最容易让生产环境“升级后突然出问题”的，是**工具入参校验默认开启**这件事。

它意味着：

- 以前一些“参数少传一点也能跑”的宽松调用，现在可能直接变成校验失败。
- 你的工具 JSON Schema、注解参数定义和客户端真实传参，要比以前更一致。

这类变化不是简单的“编译不过”，而是**运行时行为变化**。这比改依赖名更需要提前评估。

## 什么项目适合现在升级，什么项目不适合

## 更适合升级到 Spring AI 2.0 的场景

- 你的项目本来就要升级到 `Spring Boot 4`。
- 你准备统一清理旧的 `FunctionCallback` / `defaultFunctions()` 写法。
- 你希望接入 2.0 的 starter 体系和更新的 MCP 模块布局。
- 你愿意顺手整理依赖、注释、接入文档和样例代码，而不是只追求“先编译通过”。

## 暂时不适合立刻升级的场景

- 你的项目还停留在 `Spring Boot 3.x`，近期也没有升级计划。
- 你当前业务已经稳定上线，最重要目标是保守维护，而不是框架换代。
- 你依赖的某些内部组件、基础设施或安全中间件还没有 Boot 4 适配结论。
- 你误以为升级 Spring AI 2.0 就能直接获得 OpenAI Responses API 的全部新能力。

一句话总结：

> **如果 Boot 不动，先别急着动 Spring AI 2.0。**

## 一个更稳妥的工程落地思路

对大多数 Java 团队，我更建议按下面顺序升级，而不是直接全量改代码：

```text
先确认 Spring Boot 基线
-> 再切 Spring AI BOM 和 starter
-> 再迁移 Tool Calling API
-> 再验证 MCP / RAG / 观察指标等周边能力
-> 最后才评估是否需要局部直连 OpenAI Responses API
```

## 1. 先改依赖管理，不要先改业务代码

先把依赖坐标收口，最容易看清变化。

### Maven BOM 示例

```xml
<dependencyManagement>
    <dependencies>
        <dependency>
            <groupId>org.springframework.ai</groupId>
            <artifactId>spring-ai-bom</artifactId>
            <version>2.0.0</version>
            <type>pom</type>
            <scope>import</scope>
        </dependency>
    </dependencies>
</dependencyManagement>
```

### OpenAI starter 示例

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>
</dependencies>
```

如果你以前写的是老名字：

```xml
<artifactId>spring-ai-openai-spring-boot-starter</artifactId>
```

那就应该明确替换成新的 starter，而不是继续带着旧工件名去碰运气。

## 2. 再迁移 Tool Calling 代码

下面给一个最小可理解示例。

### 升级前

```java
ChatClient chatClient = ChatClient.builder(chatModel)
    .defaultFunctions("weatherByCity")
    .build();
```

### 升级后

```java
import org.springframework.ai.chat.client.ChatClient;

/**
 * 工具调用客户端配置示例。
 * <p>
 * 该示例演示升级后应优先使用 Tool Calling 语义，而不是继续沿用旧的 Function Calling 命名。
 * </p>
 */
public class ToolCallingClientConfig {

    /**
     * 创建默认携带工具定义的 ChatClient。
     *
     * @param chatClientBuilder Spring AI ChatClient 构建器
     * @return 可复用的 ChatClient
     */
    public ChatClient createChatClient(ChatClient.Builder chatClientBuilder) {
        // MAIN: 这里不再使用 defaultFunctions，而是切换到 defaultTools，统一语义边界。
        return chatClientBuilder
            .defaultTools("weatherByCity")
            .build();
    }
}
```

如果你之前还显式构造了 `FunctionCallback` 或 `FunctionCallingOptions`，也应该同步迁到 `ToolCallback` 和 `ToolCallingChatOptions`，不要只改一半。

## 3. 如果你需要 Tool Search Advisor，要把依赖和配置一起迁

### 依赖示例

```xml
<dependency>
    <groupId>org.springframework.ai</groupId>
    <artifactId>spring-ai-starter-tool-search-advisor</artifactId>
</dependency>
```

### 配置示例

```yaml
spring:
  ai:
    chat:
      client:
        tool-search-advisor:
          enabled: true
          tool-index-type: regex
```

如果你升级后只改了 Java import，但忘了加 starter 或忘了配置启用开关，就会出现“代码看起来没问题，但运行时并没有生效”的情况。

## 4. 如果你依赖 OpenAI Responses API 新能力，建议做“Spring AI + 原生网关”分层

这是很多团队升级后最值得采用的一个现实做法。

思路不是强行让所有能力都走一个抽象，而是明确分层：

- 常规对话、结构化输出、向量检索、通用 Tool Calling：优先继续走 Spring AI。
- 当前 Spring AI OpenAI Chat 抽象尚未直接覆盖的 OpenAI Responses API 新能力：通过独立网关层直连官方接口。

下面给一个贴近 Spring Boot 的最小网关示例：

```java
package com.llcoding.blog.upgrade;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.web.client.RestClient;

/**
 * OpenAI 原生 Responses API 网关配置。
 * <p>
 * 当某些最新能力尚未被 Spring AI OpenAI Chat 抽象直接覆盖时，可以通过独立网关层补齐。
 * </p>
 */
@Configuration
public class OpenAiResponsesGatewayConfig {

    /**
     * 创建 OpenAI 原生接口访问客户端。
     *
     * @param apiKey OpenAI API Key
     * @return RestClient 实例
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

这个示例真正想表达的不是“以后都别用 Spring AI”，而是：

> **框架抽象负责通用能力，原生网关负责追新能力。**

这样做通常比“为了统一而硬凑统一”更稳。

## 常见坑

## 1. 只看 Spring AI 版本，不看 Spring Boot 版本

这是最大也最常见的坑。

如果你的项目还在 `Spring Boot 3.x`，那 Spring AI 2.0 升级的第一步不是改 starter，而是先做平台级兼容评估。否则你后面碰到的问题，很多根本不在 AI 代码本身。

## 2. 只改依赖，不改代码语义

例如：

- 依赖换成了 2.0；
- 代码里还是 `defaultFunctions()`；
- 文档里还是“函数调用”；
- 团队内部仍然把 function 和 tool 混着说。

这种升级是“表面完成、实际上悬空”的典型。

## 3. 把“支持 OpenAI”误解成“支持 OpenAI 所有新端点与新能力”

Spring AI 的价值在于统一抽象，但统一抽象本身总会落后于某些平台原生新能力的发布时间。  
这不是缺点，而是抽象层天然存在的节奏差。

真正危险的地方在于：你如果不核对官方文档，就会把“Spring AI 支持 OpenAI”误解成“OpenAI 最新推荐的所有接口今天都能直接从 Spring AI 用到”。

这件事在 Responses API 上尤其容易踩坑。

## 4. 升级 MCP 后没意识到工具参数校验默认更严格

如果你用了 MCP server，升级后出现“以前能调、现在报错”的现象，不要第一时间怀疑模型。  
先检查：

- 工具 JSON Schema 是否准确；
- `@McpTool` 方法参数是否和调用侧一致；
- 客户端传参是否遗漏必填字段。

## 5. 把一次升级做成“大爆炸”

最不稳妥的做法通常是：

1. 同一天升级 Spring Boot。
2. 同一天升级 Spring AI。
3. 同一天改 tool calling。
4. 同一天改 MCP。
5. 同一天把 OpenAI 接口策略也一起换掉。

这样一旦出问题，你很难知道到底是哪一层出的错。

## 实践建议

如果你准备在真实项目里推进 Spring AI 2.0，我建议至少做到下面几件事：

## 建议一：先做一张升级清单，再动代码

最少要列清楚：

- 当前 Spring Boot 版本
- 当前 Spring AI 版本
- 是否使用 Tool Calling
- 是否使用 MCP
- 是否使用向量库
- 是否依赖 OpenAI 原生新能力

这张清单决定你是“小迁移”还是“大迁移”。

## 建议二：先让依赖变干净，再让业务代码变新

不要一上来就在业务层到处改 import。  
先收口 BOM、starter、autoconfigure，再迁 API，排障效率会高很多。

## 建议三：对“追新能力”保持分层思维

如果你真的要接 OpenAI Responses API、内建工具或某些最新 agentic 能力，就接受下面这个现实：

- Spring AI 负责你希望长期稳定维护的通用抽象；
- 原生网关负责你需要优先吃到的平台新特性。

这不是架构不统一，而是工程上更诚实。

## 建议四：升级后至少补一次端到端回归

不要只看“项目编译通过”。  
至少回归这些链路：

- 基础聊天
- Tool Calling
- RAG 检索
- 会话记忆
- MCP client / server
- 监控与日志

因为升级引发的问题，很多都在运行时而不是编译期。

## 建议五：不要为了赶版本把不确定信息写成确定结论

AI 生态变化很快，特别是：

- provider 能力支持范围
- 模型推荐列表
- Responses API 能力覆盖情况
- Spring AI 对平台原生能力的封装进度

这些内容真正落地前，最好都再看一遍当天的官方文档。

## 总结

Spring AI 2.0 值得关注，但它不是一个适合所有项目“顺手升一下”的版本。

如果你是 Java / Spring Boot 开发者，最应该先记住的不是某个类名变化，而是这几个判断：

- **先确认 Spring Boot 基线，再决定要不要上 Spring AI 2.0。**
- **依赖命名、Tool Calling 语义、MCP 行为都有真实变化，不只是改版本号。**
- **Spring AI 升级不等于 OpenAI 原生新能力自动全部可用。**
- **对通用能力走 Spring AI，对追新能力保留原生网关，是更现实的工程路线。**

把这些边界先看清楚，再做升级，你的 Spring AI 项目才更像一次可控迁移，而不是一次“编译通过就算赢”的冒险。

## 参考资料

- [Spring AI Getting Started](https://docs.spring.io/spring-ai/reference/getting-started.html)
- [Spring AI Upgrade Notes](https://docs.spring.io/spring-ai/reference/upgrade-notes.html)
- [Spring AI: Migrating from FunctionCallback to ToolCallback API](https://docs.spring.io/spring-ai/reference/api/tools-migration.html)
- [Spring AI OpenAI Chat Reference](https://docs.spring.io/spring-ai/reference/api/chat/openai-chat.html)
- [Spring AI Tool Calling Reference](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [OpenAI: Migrate to the Responses API](https://developers.openai.com/api/docs/guides/migrate-to-responses)
