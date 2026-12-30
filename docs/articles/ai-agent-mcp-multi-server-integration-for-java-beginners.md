---
title: AI Agent MCP 集成入门：把多个 MCP 服务器接进一个 Spring Boot 应用
description: 面向 Java 与 Spring Boot 开发者，讲清多 MCP 服务器集成的四个决策点——连接声明、失败策略、工具命名冲突与会话边界，以及为什么 MCP 会话不是每用户的。
date: 2026-11-03
tags:
  - AI Agent
  - LLM
  - MCP
  - Spring AI
  - Spring Boot
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L2-实战
articleType: practice
---

# AI Agent MCP 集成入门：把多个 MCP 服务器接进一个 Spring Boot 应用

应用要接三个 MCP 服务器：文档库、工单系统、内部搜索。上线第一天连出三件事：一个服务器没起来，整个应用启动失败；工单系统的一个工具和本地工具重名，调用结果互相顶；最隐蔽的是排查一周才发现——所有用户共享同一条 MCP 连接，某个用户触发的服务器端会话状态，串到了另一个用户的工具调用里。

本博客的 MCP 文章已经覆盖了协议特性（Sampling、Roots、Tasks、OAuth 2.1、Streamable HTTP）和安全原则（《Spring AI MCP 安全入门》），本文补上**集成视角**：当一个 Spring Boot 应用要同时接入多个 MCP 服务器时，有四个决策点必须想清楚。官方 Spring AI MCP Client Boot Starter 已经把多连接、自动工具暴露、命名去重做了大半，剩下的恰恰是需要你做决定的部分。本文所有框架行为均来自 Spring AI 官方文档，配置细节以所用版本文档为准。

## 核心概念一：连接清单怎么声明

Spring AI 的 Boot Starter 用"按传输类型分组的命名连接"声明多个服务器，每种类型下是一个 Map，键名即连接名：

```yaml
spring:
  ai:
    mcp:
      client:
        enabled: true
        name: llcoding-agent
        type: SYNC            # 或 ASYNC，两者不可混用
        request-timeout: 30s
        streamable-http:
          connections:
            doc-library:
              url: http://doc-mcp.internal:8081
            ticket-system:
              url: http://ticket-mcp.internal:8082
        stdio:
          connections:
            file-tools:
              command: "cmd.exe /c npx -y @example/file-mcp-server"
```

三个官方文档明确提醒的细节：

- **Windows 的 stdio 命令**：`npx`、`npm`、`python` 在 Windows 上是 `.cmd` 批处理文件，命令需要用 `cmd.exe /c` 包装——直接写 `npx` 会在进程启动时失败。
- **SSE 的 URL 拆分规则**：`url` 只放协议、主机、端口，路径与查询参数放进 `sse-endpoint`——混在一起会得到 404。
- **SYNC 与 ASYNC 不可混用**：同步客户端注入 `List<McpSyncClient>`，异步客户端注入 `List<McpAsyncClient>`，注解方法的注册也按类型各自忽略。生产部署官方推荐基于 WebClient 的 WebFlux 版 starter。

## 核心概念二：一个 MCP 挂了，应用怎么办

这是 starter 文档没有给出现成答案的部分——官方页面未定义连接失败时的 fail-fast / fail-soft 行为与对应配置项，**不要凭想象假设它有重试或降级配置**。工程上需要自己做决策：

| 时机 | 推荐策略 | 理由 |
| --- | --- | --- |
| 启动时某服务器连不上 | 不拖垮整体启动：记录失败、告警，应用以"缺该服务器工具集"的状态运行 | 文档库挂了不该让整个客服 Agent 无法启动 |
| 运行中连接断开 | 该服务器的工具调用显式失败（返回结构化错误给模型），并触发告警 | 静默吞掉会让模型拿着"隐形缺失的能力"编答案 |
| 依赖该服务器的核心功能 | 显式降级：告知用户该能力暂不可用 | 假装可用比明确不可用更糟 |

要点与《AI Agent 模型降级链入门》一致：**能力缺失要显式暴露，不静默兜底**。如果你的场景必须保证"关键服务器不可用则拒绝启动"，也可以选择 fail-fast——这是业务决策，前提是你确认了所用版本的实际行为（写一个启动失败用例验证，别靠猜）。

更复杂的生命周期需求（按需连接、按用户重建连接），官方指向的是程序化构建客户端的路径，Boot Starter 的自动装配只覆盖标准场景。

## 核心概念三：工具名冲突怎么处理

多个 MCP 服务器 + 本地 `@Tool` 方法，名字撞车是必然事件。Spring AI 的机制分两层：

- **MCP 连接之间**：默认的 `DefaultMcpToolNamePrefixGenerator` 自动去重——重复名会加上计数前缀（如 `alt_1_search`），非字母数字字符替换为下划线，长度上限 64。如果显式配置为不加前缀（`McpToolNamePrefixGenerator.noPrefix()`），多服务器下出现重复名会**直接抛 `IllegalStateException`**。
- **MCP 与本地工具之间**：前缀生成器**只处理 MCP 连接之间**的冲突，本地 `@Tool` 方法不在保护范围内——重名要靠自己的命名规范。

第三层是**暴露面控制**：不是发现到的工具都应该暴露给模型。`McpToolFilter` 可以按连接信息与工具属性过滤：

```java
package com.llcode.blog.agent.mcp;

import org.springframework.ai.mcp.McpToolFilter;
import org.springframework.stereotype.Component;

/**
 * MCP 工具暴露过滤器。
 *
 * <p>只把允许清单内的工具暴露给模型，核心协作对象是
 * MCP 客户端自动装配的工具发现流程。</p>
 */
@Component
public class AllowlistedMcpToolFilter implements McpToolFilter {

    /**
     * 按前缀白名单过滤工具。
     *
     * <p>业务约束：上下文中只能定义一个 McpToolFilter bean；
     * 多套过滤规则需合并为本类的复合实现。</p>
     */
    @Override
    public boolean test(org.springframework.ai.mcp.McpConnectionInfo info,
                        io.modelcontextprotocol.spec.McpSchema.Tool tool) {
        // MAIN：白名单按"服务器名 + 工具名前缀"组合判定，缩小暴露面。
        return switch (info.clientInfo().name()) {
            case "doc-library" -> tool.name().startsWith("search_");
            case "ticket-system" -> tool.name().startsWith("query_");
            default -> false;
        };
    }
}
```

三个值得注意的工程细节：

- **上下文里只能有一个 `McpToolFilter` bean**：多套规则要合并成复合实现，放两个 bean 会失败。
- **过滤是暴露面的最后防线**：真正的安全边界仍是《Spring AI MCP 安全入门》的原则——低权限账号、只读优先，过滤器让"没暴露"成为默认，而不是事后补救。
- **模型看到的是加了前缀的工具名**：提示词与文档里引用工具时要用前缀后的名字，别按原始名对账。

## 核心概念四：MCP 会话不是每用户的（最重要的一条）

官方文档用加粗级别的措辞提醒了这件事：**每个 MCP 服务器连接对应一个应用级单例客户端 bean，MCP 会话不是每用户边界**——`initialize` 和 `tools/list` 只在连接建立时执行一次，服务器端按会话保存的状态被**所有用户共享**。

推论直接而残酷：

- 如果某个 MCP 服务器的工具调用依赖服务器端会话状态（登录态、工作目录、临时上下文），用户 A 触发的状态变化会出现在用户 B 的调用里。
- 多租户系统不能直接用共享的单例客户端承载这类服务器——官方指出的路径是按 principal 程序化管理客户端生命周期（每个用户独立连接），或选择无状态设计的 MCP 服务器（本博客《MCP 2026 无状态架构入门》讨论过这个方向）。

这一条应该在选型阶段就问清楚："这个 MCP 服务器的工具有没有服务器端会话状态？"答案决定集成形态。

## 适用场景与不适用场景

### 适用场景

- 聚合多个能力后端：文档、工单、搜索各自是独立 MCP 服务器。
- 团队内共享自建 MCP 服务器：多应用复用同一批工具能力。
- 工具集相对稳定：连接与工具清单不需要按用户动态变化。

### 不适用场景

- 工具集需要按用户/租户动态变化：共享单例连接做不到，需要程序化构建（见会话边界）。
- 单一服务器、单一用户的简单场景：直接按单连接接入即可，本文的多连接决策是给"多"准备的。
- 服务器端有强会话状态且无法改造的多租户场景：先解决服务器的无状态化，再谈集成。

## 与相关机制的区别：MCP 系列文章的分工

| 文章 | 回答的问题 | 本文关系 |
| --- | --- | --- |
| Spring AI MCP 安全入门 | 暴露面与信任原则 | 过滤器是原则的落地 |
| MCP 2026 无状态架构 | 服务器端无状态设计 | 会话边界问题的根治方向 |
| MCP OAuth 2.1 授权 | 客户端凭据与令牌 | 连接的鉴权层 |
| AI Agent 工具目录缓存漂移 | 工具清单的缓存一致性 | 多服务器下工具集变动的放大效应 |
| **本文** | **多服务器接入一个应用的集成工程** | —— |

## 常见坑

### 1. 多租户共享单例 MCP 客户端

服务器端会话状态串用户，数据越权发生在 MCP 服务器内部，应用层完全无感。**修正方式**：集成前确认服务器的会话语义；有状态服务器按用户程序化构建连接，或改造为无状态。

### 2. 上线 noPrefix

省掉前缀图个工具名好看，两个服务器都有 `search` 工具时应用直接启动失败（`IllegalStateException`）。**修正方式**：保留默认前缀生成器；工具名对账按前缀后的名字。

### 3. 本地工具与 MCP 工具重名无保护

前缀只管 MCP 之间，本地 `@Tool` 的 `search` 与 MCP 的 `search` 撞名要自己发现。**修正方式**：本地工具用统一前缀（如 `local_`），或在过滤器中排除与 MCP 重名的本地工具并告警。

### 4. Windows 上 stdio 命令直接写 npx

`.cmd` 批处理不经包装无法作为子进程启动，连接在启动时静默失败。**修正方式**：`cmd.exe /c` 包装，或直接指向可执行文件路径。

### 5. SSE 连接 404

把路径塞进了 `url`，与 `sse-endpoint` 的拆分规则冲突。**修正方式**：`url` 只到主机端口，路径进 `sse-endpoint`。

### 6. 服务器失败被静默吞掉

启动失败没人知道，运行中断无告警，模型拿着缺失的能力硬答。**修正方式**：连接失败事件进日志与告警，工具调用失败返回结构化错误给模型。

## 实践建议

1. 集成前为每个 MCP 服务器回答三个问题：传输类型是什么、有没有服务器端会话状态、挂了能不能容忍。
2. 连接命名与服务器用途对齐，过滤器按"连接名 + 工具前缀"收窄暴露面。
3. 保留默认前缀生成器；在集成测试里断言解析出的最终工具名清单，防止改名静默破坏下游引用。
4. 本地工具与 MCP 工具的命名空间分开规划，重名检测进集成测试。
5. 用启动失败用例实测所用版本的连接失败行为，把结论写进部署文档，不靠文档沉默处猜。
6. 生产多服务器场景优先 WebFlux 版 starter，非阻塞实现更适合多连接并存。
7. 每个接入的 MCP 服务器过一遍《Spring AI MCP 安全入门》的暴露面检查，集成不是信任的传递。

## 总结

多 MCP 服务器集成的本质，是在自动装配之上做四个显式决策：连接怎么声明、失败怎么处理、冲突怎么去重、会话边界归谁。工程上要守住四条边界：

- 连接声明按官方规则：传输分组、Windows 包装、URL 拆分，细节都是启动失败的来源。
- 失败显式暴露：starter 没承诺降级，降级策略由你定义并实现，能力缺失不静默。
- 暴露面最小化：前缀解决冲突，过滤器解决"该不该给模型"，两者不是一回事。
- 会话边界先问清：MCP 会话是应用级的，多租户与有状态服务器组合前必须重新设计连接形态。

守住这条边界，MCP 生态的"即插即用"才能在你的 Spring Boot 应用里真正即插即用——而不是插上三个服务器，收获三个新的排障方向。

## 参考资料

- [Spring AI Reference：MCP Client Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html)
- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Model Context Protocol 官网](https://modelcontextprotocol.io)
