---
title: Spring AI MCP Server 入门：把你的 Spring Boot 能力暴露给 AI 客户端
description: 面向有 Java 和 Spring Boot 基础、但 AI 工程经验较少的读者，系统讲清什么是 MCP Server，Spring AI 2.x 如何快速暴露 Tools、Resources、Prompts，以及工程落地时的安全边界与常见误区。
date: 2026-06-13
tags:
  - Spring AI
  - MCP
  - MCP Server
  - Spring Boot
  - AI 工程化
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L1-入门
articleType: guide
---

# Spring AI MCP Server 入门：把你的 Spring Boot 能力暴露给 AI 客户端

很多 Java 开发者已经知道，Spring AI 可以让自己的应用去调用大模型、接入 RAG、使用工具。

但当 AI 应用继续往前走一步，很快会遇到另一个更工程化的问题：

**如果我已经有一套成熟的 Spring Boot 服务，能不能把里面的能力标准化暴露出来，让不同的 AI 客户端按统一协议来接？**

这正是 MCP Server 更值得关注的地方。

如果你之前只站在“AI 应用消费工具”的视角理解 MCP，那么这篇文章要帮你切到另一边：**不是接别人的 MCP Server，而是把你自己的 Java 能力做成 MCP Server。**

本文会重点讲清：

- MCP Server 到底解决什么问题。
- 它和普通 REST API、Function Calling 是什么关系。
- Spring AI 2.x 如何在 Spring Boot 里快速暴露 Tool、Resource、Prompt。
- 什么场景适合做 MCP Server，什么场景不适合。
- 工程落地时最容易踩的坑和安全边界。

文章面向有 Java / Spring Boot 基础、但 AI 工程经验较少的读者。示例会尽量贴近你已经熟悉的后端开发思路。

## 背景与问题

先看一个典型场景。

你们团队已经有不少内部能力：

- 查询发布记录。
- 检索知识库文档。
- 读取项目配置。
- 查询某个业务对象的状态。
- 生成某类提示模板。

过去这些能力大多是这样被消费的：

- 前端页面调 REST API。
- 内部服务之间走 HTTP 或消息。
- 脚本工具直接调数据库或文件。

但到了 AI 应用时代，新的调用方变了：

- IDE 里的 AI 助手想读取你的项目规则。
- 团队内部 Agent 想调用你的发布查询能力。
- 一个统一的企业 AI 门户想接你的文档和工具。
- 不同模型客户端都想复用同一套能力，而不是每个客户端都单独写一遍工具适配。

如果还沿用“每个客户端自己适配一套私有函数协议”的方式，问题会很快暴露：

| 问题 | 表现 | 根因 |
| --- | --- | --- |
| 接入成本越来越高 | 每个 AI 客户端都要单独对接你的接口 | 缺少统一协议 |
| 能力定义不统一 | 有的暴露成函数，有的暴露成文档，有的直接塞 prompt | Tool、Resource、Prompt 没有统一建模 |
| 维护困难 | 新增一个能力，要改多处接入代码 | 服务提供方和消费方强耦合 |
| 安全边界模糊 | 客户端想看什么就拉什么 | 没有为 AI 消费场景设计暴露边界 |
| 可观测性不足 | 只知道接口被调了，不知道是哪个 AI 工具链在调用 | 缺少 AI 场景下的标准化语义 |

MCP Server 的价值就在这里：**把你的能力按 AI 客户端更容易理解和消费的方式标准化暴露出来。**

## 先讲清楚：MCP Server 不等于“再写一套 REST API”

这是初学者最容易误解的地方。

你当然可以继续用 REST API 解决很多问题，MCP 不是为了替代所有 HTTP 接口。

但对 AI 客户端来说，MCP 关心的是另一套能力表达：

| 方式 | 更适合什么调用方 | 关注重点 |
| --- | --- | --- |
| REST API | 前端、后端服务、批处理程序 | 路径、方法、状态码、DTO |
| Function Calling | 单个模型会不会触发某个函数 | 调用决策 |
| MCP Server | AI 客户端如何发现、读取、调用你的能力 | 标准化暴露 Tool / Resource / Prompt |

可以这样理解：

- REST API 更像传统系统接口。
- Function Calling 更像模型调用函数的行为机制。
- MCP Server 更像一层“给 AI 客户端看的能力协议层”。

所以，MCP Server 的重点不是“把所有业务逻辑重写一遍”，而是：

**把原本已经存在的业务能力，以更适合 AI 消费的方式重新组织和暴露。**

## 什么是 MCP Server

根据 Spring AI 官方文档和 MCP 官方文档，MCP Server 是通过标准协议向 AI 应用暴露能力的程序。Spring AI 的 MCP Server Boot Starter 可以在 Spring Boot 应用中自动配置这些能力，并支持工具、资源和提示模板等组件。

对初学者来说，先记住三类核心能力就够了。

### 1. Tools：让客户端能“做事”

Tool 是可执行动作，例如：

- 查询今日发布记录。
- 根据工单号读取工单摘要。
- 创建一条低风险草稿。
- 触发某个只读搜索。

MCP 官方文档强调，Tool 是由模型控制发现和调用的能力，但工程上应配合用户可见、审批和活动日志等机制做人类监督。

### 2. Resources：让客户端能“拿上下文”

Resource 更像是可读取的信息源，例如：

- `project://rules/code-review`
- `release://history/{serviceName}`
- `kb://article/{id}`

MCP 官方文档把 Resource 描述为给 AI 应用提供结构化上下文访问的方式，客户端可以自行决定把哪些资源内容送给模型。

这点非常重要，因为它意味着：

**不是所有信息都要直接塞给模型，很多时候应该先作为 Resource 暴露，再由客户端按需选择。**

### 3. Prompts：让客户端能复用提示模板

Prompt 能把一些高频提示模板做成标准化能力，例如：

- 代码评审提示模板。
- 发布复盘提示模板。
- 工单分类提示模板。

这类能力在多客户端协作时很有价值，因为它能避免每个 AI 工具各自维护一份不一致的提示词。

## Spring AI 2.x 现在能做到什么

截至 2026 年 6 月我查阅的 Spring AI 官方稳定文档，Spring AI 参考文档首页展示的稳定版本包括 `2.0.0`、`1.1.8` 和 `1.0.9`。其中 MCP Server Boot Starter 文档已经明确提供：

- Spring Boot 自动配置。
- Tool / Resource / Prompt 的自动注册。
- 注解方式开发。
- `STDIO`、`STREAMABLE`、`STATELESS` 等协议支持。
- `SYNC` 和 `ASYNC` 两种服务模型。

同时，Spring AI 2.0.0 文档还明确标注：`SSE` 传输已在 2.0.0 中被标记为过时，推荐优先使用 `STREAMABLE`。

这意味着，如果你现在新做一个面向网络客户端的 MCP Server，默认应优先考虑 `Streamable HTTP`，而不是继续把 `SSE` 当成首选。

## 适用场景与不适用场景

### 适合做 MCP Server 的场景

- 你已经有一套稳定的 Spring Boot 业务能力，希望提供给多个 AI 客户端复用。
- 你希望把“工具执行”和“上下文读取”分开建模。
- 你要面向 Codex、Claude Desktop、企业 AI 门户、内部 Agent 平台等多种客户端。
- 你希望服务提供方掌控暴露边界，而不是每个客户端都自己拼接数据。
- 你要长期维护这套能力，而不是一次性 Demo。

### 不适合一开始就做 MCP Server 的场景

- 只是单个项目内自用的一个简单本地函数。
- 当前只有一个 AI 调用方，而且不会扩展。
- 你连能力边界都还没想清楚，就急着“全部暴露给 AI”。
- 你的真实需求其实只是做文档问答，RAG 更合适。

一句话概括：

**MCP Server 更适合做“能力提供方标准化”，不适合为了追新而把所有后端接口都机械改造成 MCP。**

## 一个适合小白理解的设计思路

如果你要把一个 Spring Boot 服务做成 MCP Server，建议先按下面顺序思考：

1. 哪些能力适合作为 Tool。
2. 哪些信息更适合作为 Resource。
3. 哪些提示模板值得固化成 Prompt。
4. 哪些能力只能只读，哪些能力必须人工确认后才能执行。
5. 客户端最小需要看到什么，而不是“我后端有什么就都给出去”。

这一步比具体写代码更重要。

很多团队最大的问题不是不会写注解，而是**错误地暴露了能力边界**。

## 工程落地示例

下面做一个贴近企业内部研发场景的例子：把“发布记录查询”和“服务规范说明”暴露为 MCP 能力。

### 第一步：引入合适的 Starter

如果你要做一个基于 Spring MVC 的网络型 MCP Server，可以参考 Spring AI 官方文档中的 Starter：

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-mcp-server-webmvc</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
</dependencies>
```

如果你是本地进程直连场景，可以考虑 `spring-ai-starter-mcp-server` 做 `STDIO` 方式。  
如果你本身是响应式项目，则对应选择 `webflux` Starter。

这里不要死记 artifact 名字，应该以你当前 Spring AI 版本官方文档为准。

### 第二步：优先选对协议，而不是先堆功能

一个面向远程客户端的最小配置示意如下：

```yaml
spring:
  ai:
    mcp:
      server:
        protocol: STREAMABLE
        type: SYNC
        name: release-assistant-server
        version: 1.0.0
        instructions: 提供发布查询、服务规范读取和发布复盘提示模板。
        annotation-scanner:
          enabled: true
```

上面这段配置的重点是：

- 使用 `STREAMABLE`，符合 Spring AI 2.0.0 的推荐方向。
- 使用 `SYNC`，适合大多数已有的 Spring MVC 同步服务。
- 开启注解扫描，减少手工注册负担。

如果你的能力大量依赖非阻塞 IO、响应式链路，再考虑 `ASYNC`。

### 第三步：先暴露一个低风险 Tool

下面这个 Tool 示例只做“查询最近一次发布结果”，它是一个比较适合入门的只读能力。

```java
package com.llcoding.blog.ai.mcpserver;

import java.time.LocalDateTime;
import java.util.Map;

import org.springframework.ai.mcp.server.annotation.McpTool;
import org.springframework.ai.mcp.server.annotation.McpToolParam;
import org.springframework.stereotype.Component;

/**
 * 发布查询工具集。
 * <p>
 * 该组件负责向 MCP 客户端暴露只读发布查询能力，适合被 AI 助手按工具方式调用。
 * </p>
 */
@Component
public class ReleaseQueryTools {

    /**
     * 查询指定服务最近一次发布结果。
     *
     * @param serviceName 服务名称
     * @return 面向 AI 客户端的结构化发布结果
     */
    @McpTool(name = "queryLatestRelease", description = "查询指定服务最近一次发布记录")
    public Map<String, Object> queryLatestRelease(
        @McpToolParam(description = "服务名称，例如 user-service", required = true) String serviceName) {
        return Map.of(
            "serviceName", serviceName,
            "environment", "test",
            "version", "2026.06.13-01",
            "status", "SUCCESS",
            "finishedAt", LocalDateTime.now().minusMinutes(18).toString());
    }
}
```

这个例子想传达三个工程原则：

1. 入门时先做只读 Tool。
2. 返回结构尽量稳定，不要一会儿字符串、一会儿 JSON。
3. 描述信息要让 AI 客户端容易理解调用意图。

### 第四步：把“资料”做成 Resource，而不是强行做 Tool

不是所有内容都适合做 Tool。  
如果某个能力本质上是“让客户端读取信息”，通常更适合作为 Resource。

```java
package com.llcoding.blog.ai.mcpserver;

import org.springframework.ai.mcp.server.annotation.McpResource;
import org.springframework.stereotype.Component;

/**
 * 服务规范资源提供者。
 * <p>
 * 该组件向 MCP 客户端暴露服务规范说明，便于客户端按需读取后再决定是否送入模型上下文。
 * </p>
 */
@Component
public class ServiceRuleResources {

    /**
     * 读取指定服务的发布规则说明。
     *
     * @param serviceName 服务名称
     * @return 该服务对应的规则文本
     */
    @McpResource(uri = "release-rule://{serviceName}", name = "服务发布规范")
    public String releaseRule(String serviceName) {
        return """
            1. 生产发布前必须完成回归验证。
            2. 数据库变更脚本必须提前评审并验证幂等性。
            3. 高风险变更必须附带回滚说明。
            4. 若存在跨服务依赖变更，必须同步更新接口兼容性说明。
            """;
    }
}
```

把它做成 Resource 的好处是：

- 客户端可以先发现和读取它。
- 不一定每次都要送给模型。
- 更符合“上下文材料”而不是“动作执行”的语义。

### 第五步：把高频提示模板做成 Prompt

如果你的团队经常让 AI 做某一类固定分析，Prompt 也值得统一暴露。

```java
package com.llcoding.blog.ai.mcpserver;

import java.util.List;

import org.springframework.ai.chat.messages.UserMessage;
import org.springframework.ai.mcp.server.annotation.McpPrompt;
import org.springframework.stereotype.Component;

/**
 * 发布复盘提示模板提供者。
 * <p>
 * 该组件负责向 MCP 客户端提供统一的复盘提示模板，避免不同客户端各自维护不一致的提示词。
 * </p>
 */
@Component
public class ReleasePromptTemplates {

    /**
     * 生成发布复盘提示模板。
     *
     * @param serviceName 服务名称
     * @return 适合交给 AI 客户端继续补充上下文的消息模板
     */
    @McpPrompt(name = "release-retrospective", description = "生成发布复盘分析提示模板")
    public List<UserMessage> releaseRetrospectivePrompt(String serviceName) {
        return List.of(new UserMessage("""
            请基于发布记录、错误日志和回滚情况，对 %s 生成一份发布复盘。
            输出至少包含：变更摘要、影响范围、异常信号、根因线索、改进建议。
            如果资料不足，请明确指出缺失信息，不要自行补全事实。
            """.formatted(serviceName)));
    }
}
```

这里最关键的价值不是“少写一段 prompt”，而是：

**把团队共识沉淀成可复用的服务能力。**

## 什么时候选 SYNC，什么时候选 ASYNC

Spring AI 文档明确区分了同步和异步两类 MCP Server：

- `SYNC` 只注册同步 MCP 注解方法。
- `ASYNC` 只注册异步 MCP 注解方法。

对大多数已有 Spring Boot 项目来说，可以先这么判断：

| 场景 | 建议 |
| --- | --- |
| 你本来就是 Spring MVC，同步查询较多 | 先用 `SYNC` |
| 你已经大量采用 WebFlux、响应式数据库或异步 IO | 考虑 `ASYNC` |
| 只是做第一个 MCP Server 原型 | 优先 `SYNC`，先把能力边界跑通 |

不要为了“看起来高级”而硬上异步。  
你的第一优先级应该是：**对外暴露的能力语义清晰、边界可控、结果稳定。**

## 适用场景与不适用场景的再细化

### 更适合做 Tool 的情况

- 有明确输入参数。
- 会触发动作或查询。
- 客户端希望“调用它”而不是“阅读它”。

### 更适合做 Resource 的情况

- 本质上是资料读取。
- 客户端可能需要先发现、再按需取用。
- 这份内容本身就适合作为上下文来源。

### 更适合做 Prompt 的情况

- 某类分析或生成任务重复出现。
- 团队希望不同客户端共用同一套提示模板。
- 你希望把一些业务规则固化在模板里。

很多初学者会把所有能力都做成 Tool，这通常不是最优设计。

## 工程落地时的常见坑

### 1. 机械地把现有 REST 接口全部暴露成 MCP Tool

这几乎一定会出问题。

因为面向前端页面的接口设计，和面向 AI 客户端的能力设计，不是同一回事。

前者更关注页面流程，后者更关注：

- AI 是否容易理解描述。
- 参数是否足够明确。
- 返回结果是否足够稳定。
- 能否避免不必要的副作用。

### 2. 不区分“可读取上下文”和“可执行动作”

这是 Tool 和 Resource 最容易混淆的地方。

如果一个能力只是“读取某个规范文本”，却被你实现成 Tool，客户端就不容易按资源方式做缓存、筛选和选择性送模。

### 3. 一上来就开放写操作

这是最危险的坑。

例如：

- 创建工单。
- 修改发布状态。
- 执行脚本。
- 删除文件。

这些能力并不是不能做成 MCP Tool，而是不能在没有额外防护的前提下直接放开。

更稳妥的顺序应该是：

1. 先只读。
2. 再开放低风险写操作。
3. 必要时要求人工确认。
4. 高风险操作尽量不直接暴露给通用 AI 客户端。

### 4. 把敏感信息直接作为 Resource 暴露

很多人会误以为“客户端还没送给模型，所以问题不大”。

这其实不成立。

因为一旦被客户端发现和读取，这份信息就已经进入了暴露面。

所以 Resource 也必须按最小必要原则控制范围，例如：

- 不暴露完整配置文件，只暴露允许读取的片段。
- 不暴露数据库明文连接信息。
- 不暴露完整日志，只暴露脱敏后的摘要。

### 5. 过度依赖注解，忽略业务边界

Spring AI 用注解做 MCP Server 很方便，但“方便”不等于“可以不设计”。

真正决定质量的仍然是：

- 工具命名是否清晰。
- 参数是否可理解。
- 返回结构是否稳定。
- 权限和审计是否补齐。

注解只是实现手段，不是设计本身。

## 实践建议

如果你准备认真做第一个 Spring AI MCP Server，我建议按下面顺序推进：

1. 先选一个只读、低风险、业务价值明确的能力。
2. 明确它应该是 Tool、Resource 还是 Prompt。
3. 优先使用 `STREAMABLE` 作为新的网络传输方案。
4. 先用 `SYNC` 做出稳定原型，再考虑是否切到 `ASYNC`。
5. 给所有暴露能力补上清晰中文说明，确保客户端容易理解。
6. 对结果结构做收敛，避免字段反复变化。
7. 从第一天起就考虑权限、审计、脱敏和人工确认边界。

对 Java 团队来说，最重要的不是“尽快暴露很多能力”，而是：

**先把第一批能力做对，再逐步扩展。**

## 总结

如果你已经会写 Spring Boot 服务，也已经知道 Spring AI 能消费 MCP Server，那么下一步非常值得学习的能力，就是反过来把自己的能力做成 MCP Server。

你只要先抓住这几个关键点，就不会太容易走偏：

- MCP Server 不是 REST API 的简单翻版，而是面向 AI 客户端的能力暴露层。
- Tool、Resource、Prompt 要按语义拆分，不要全部混成 Tool。
- Spring AI 2.x 已经提供 Boot Starter 和注解方式，入门门槛并不高。
- 对新的网络型服务，优先关注 `STREAMABLE`，不要再默认把 `SSE` 当成首选。
- 真正难的不是写注解，而是能力边界、安全边界和返回结构设计。

如果你把这条路走通，后面无论是接企业知识、内部系统、IDE 助手还是多 Agent 协作，都会更顺。

## 参考资料

- [Spring AI Reference: MCP Server Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-server-boot-starter-docs.html)
- [Spring AI Reference: Model Context Protocol (MCP)](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-overview.html)
- [Spring AI Guide: Getting Started with Model Context Protocol (MCP)](https://docs.spring.io/spring-ai/reference/guides/getting-started-mcp.html)
- [Model Context Protocol: Understanding MCP Servers](https://modelcontextprotocol.io/docs/learn/server-concepts)
- [Model Context Protocol Specification: Transports](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)
