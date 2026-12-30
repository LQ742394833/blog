---
title: Spring AI MCP 安全入门：别把文件系统和数据库工具直接裸露给模型
description: 面向有 Java 和 Spring Boot 基础、但 AI 工程经验较少的读者，系统讲清 Spring AI MCP 安全能力的边界、OAuth2 接入方式、stdio 风险以及工程落地时的最小权限原则。
date: 2026-07-15
tags:
  - Spring AI
  - MCP
  - 安全
  - Spring Boot
  - AI 工程化
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L2-实战
articleType: practice
---

# Spring AI MCP 安全入门：别把文件系统和数据库工具直接裸露给模型

很多 Java 团队开始接入 MCP 之后，第一阶段通常关注的是“能不能连上工具”：

- 能不能把文件系统接进来
- 能不能让模型查数据库
- 能不能让内部工单系统变成 MCP Server

但一旦工具真的接进生产链路，问题很快就会从“会不会调工具”变成“敢不敢让它调工具”：

- 模型能看到哪些工具
- 谁可以调用这些工具
- token 泄露后影响范围有多大
- 本地 `stdio` 工具到底是不是在执行不受控命令
- MCP Client 和 MCP Server 之间的 OAuth2 到底该怎么设计

如果这些边界没有先想清楚，MCP 不会让系统更强，反而会把原本藏在应用里的风险直接暴露给模型调用链。

截至 **2026-07-15**，Spring AI 官方参考文档已经提供了 MCP Client、MCP Server 以及单独的 **MCP Security** 文档；同时，MCP 官方文档也已经单独整理出安全最佳实践，重点强调最小权限、用户确认、工具输入输出校验和 `stdio` 运行时隔离。本文就站在 Java / Spring Boot 初学者视角，把这件事讲清楚。

需要先提醒一句：

> Spring AI 官方 `MCP Security` 页面当前明确标注为 **work in progress**，而且说明它来自社区项目 `spring-ai-community/mcp-security`，后续 API 和文档都可能继续变化。涉及依赖坐标、配置键和类名时，落地前一定要再核对你项目当前使用的版本。

## 背景与问题

先看一个常见但危险的起步方式：

1. Spring Boot 应用接入 `spring-ai-starter-mcp-client`
2. 通过 `stdio` 拉起一个文件系统 MCP Server
3. 再连一个远程数据库查询 MCP Server
4. 然后把所有工具一次性挂给 `ChatClient`

这样做能很快看到效果，但也会立刻带来几个现实风险。

### 1. 模型不是只会“读资料”，它是在连接真实能力

MCP 接入的不是普通文档，而是：

- 本地文件系统
- 远程 API
- 数据库查询能力
- 企业内部服务

这意味着一旦权限边界过宽，问题不再是“回答错了”，而是“真实数据被拿走了”或者“高风险工具被调用了”。

### 2. `stdio` 本地工具本质上就是在本机启动进程

MCP 官方安全文档专门把 **Local MCP Server Compromise** 单列出来，原因很直接：

- 本地 MCP Server 可能来自第三方包
- 它运行在客户端同一台机器上
- 如果缺少沙箱和显式确认，恶意命令可能直接借启动流程执行

很多初学者只把 `stdio` 看成“本地开发更方便”，却忽略了它本质上是“把外部进程挂进 AI 工具链”。

### 3. token 权限如果一次性给太大，泄露后的影响会非常夸张

MCP 官方安全最佳实践文档明确提醒，不要在一开始就申请类似 `files:*`、`db:*`、`admin:*` 这种大而全的 scope。  
原因不是教条，而是非常现实：

- token 一旦泄露，攻击面会直接扩大
- 审计日志会变得模糊，看不出一次调用的真实意图
- 后续很难只撤销某一类权限

### 4. 工具安全不能只靠 Prompt

MCP 官方规范对工具侧给出的要求也很明确：  
Server 端必须校验工具输入、做访问控制、做限流，并清洗工具输出；Client 端应该在敏感操作前要求用户确认、给出工具输入可视化、验证工具结果、设置超时并保留审计日志。

这说明一个事实：

> Prompt 可以帮助模型“少犯错”，但不能替代真正的安全控制。

## 先把核心概念讲清楚

## 1. MCP 安全不是单点能力，而是一整条链路

对 Spring Boot 团队来说，更容易理解的方式是把它拆成四层：

| 层次 | 需要关注什么 |
| --- | --- |
| MCP Client 层 | 连接谁、用什么 transport、带什么 token |
| MCP Server 层 | 允许暴露哪些工具、资源、提示模板 |
| 授权层 | OAuth2 / API Key 如何签发、如何校验、scope 如何收缩 |
| 应用治理层 | 超时、审计、日志、人工确认、环境隔离 |

只盯着某一层都会出问题。  
例如，只做 OAuth2 但不限制工具集合，风险仍然很大；只限制工具集合但不管 token scope，依然可能越权。

## 2. Spring AI MCP Client 和 MCP Security 不是同一个模块

这两个概念很容易混。

Spring AI 官方 `MCP Client Boot Starter` 文档说明：

- `spring-ai-starter-mcp-client` 支持 `STDIO`、`SSE`、`Streamable-HTTP` 和 `Stateless Streamable-HTTP`
- 生产环境更推荐 `spring-ai-starter-mcp-client-webflux`
- 开启工具回调后，注册到各个 MCP Client 的工具会以 `ToolCallbackProvider` 形式提供给上层

而 `MCP Security` 文档讲的是：

- 如何给 Spring AI MCP Server 加 OAuth2 Resource Server 或 API Key 认证
- 如何给 Spring AI MCP Client 增加 OAuth2 Client 能力
- 如何做更细粒度的授权

简单说：

- `mcp-client` 解决“怎么连”
- `mcp-security` 解决“谁能连、拿什么权限连”

## 3. Spring AI MCP Security 当前的边界是什么

截至 **2026-07-15**，Spring AI 官方 `MCP Security` 参考页明确写了几件很重要的事：

- 文档仍在持续演进
- 这是社区驱动项目，不是 Spring AI 主项目内建模块
- `MCP Client Security` 当前只支持 `McpSyncClient`
- MCP Server 端支持 OAuth2 Resource Server，也支持 API Key
- 已废弃的 SSE transport 不在安全模块支持范围内，服务端侧建议使用 `Streamable HTTP` 或 `stateless` 模式

这直接影响工程选型：  
如果你准备做带认证的 MCP Client，而你的客户端是完全 reactive 的异步链路，那么就不能想当然地假设安全模块已经全覆盖。

## 4. 最小权限不是一句口号，而是 MCP 的核心约束

MCP 官方安全最佳实践在 **Scope Minimization** 一节中给出的建议非常明确：

- 初始 scope 只申请低风险、低权限的发现和只读能力
- 真正需要高权限操作时再做逐步提升
- Server 应给出精确 scope challenge，而不是一上来返回完整权限目录

对 Java 团队来说，可以把这理解成熟悉的后端安全原则：

> 不要给一个“以后也许会用到”的超大权限令牌，而要让权限跟当前业务动作绑定。

## 什么时候需要重点做，什么时候别过度设计

## 更需要认真做 MCP 安全设计的场景

### 1. 你接的是本地文件系统、命令执行、数据库一类高风险工具

这类工具一旦边界做错，损失通常不是“回答不准确”，而是：

- 敏感文件外泄
- 本地命令误执行
- 内网数据被带出

### 2. 你准备让多个用户共享同一套 MCP 工具能力

只要进入多用户场景，就会立刻涉及：

- 用户身份透传
- 用户级 scope
- 审计日志归属
- 谁发起了哪次工具调用

### 3. 你准备接远程 MCP Server

远程服务意味着更多信任边界：

- 对方服务是否可信
- OAuth2 issuer 是否可信
- token audience 是否正确
- 是否存在 SSRF 风险

MCP 官方安全文档明确把 OAuth 元数据发现和 SSRF 列为需要重点防范的攻击面。

## 暂时不必把安全体系做得过于复杂的场景

### 1. 你当前只是本地 Demo，且只接一个只读玩具工具

例如本地天气查询、只读示例文档检索。  
这类场景仍然要有最基本的目录白名单和超时控制，但暂时不必一上来就把完整授权服务器体系全铺开。

### 2. 你还没把工具职责梳理清楚

如果你现在连：

- 哪些工具该暴露
- 哪些工具必须只读
- 哪些工具只能人工审批

都还没想清楚，那先做工具治理，收益通常比先堆安全配置更大。

## 工程落地思路

对 Java / Spring Boot 团队，我更建议按下面顺序落地。

## 1. 先缩小工具暴露面

不要先讨论 token，再把 30 个工具无差别挂给模型。  
更稳妥的方式是先按领域拆分：

- 文件读取工具
- 文档检索工具
- 工单只读工具
- 数据库查询工具

然后明确每一类工具的边界：

- 是否只读
- 是否需要用户上下文
- 是否允许自动调用
- 是否需要二次确认

## 2. 再决定 transport

Spring AI MCP Client 官方文档当前同时支持 `stdio`、`SSE`、`Streamable-HTTP` 和 `Stateless Streamable-HTTP`。  
但从安全视角看，它们不是等价的。

### `stdio` 更适合什么

- 本地开发
- 受控单机环境
- 需要直接拉起本地进程

### `stdio` 最大的问题是什么

- 启动命令本身可能有风险
- 进程权限往往继承客户端权限
- 本地文件和网络访问面更大

### 远程 `Streamable-HTTP` 更适合什么

- 企业内部集中部署
- 统一鉴权和运维
- 多应用共享同一组 MCP 服务

如果你是在团队环境里做正式工程，通常应该优先评估远程受控服务，而不是长期依赖本地 `stdio` 直连高风险能力。

## 3. 对只读和写操作分层

最常见的错误之一，就是把“能查”和“能改”混在一套权限里。

建议至少分成三层：

| 层级 | 建议策略 |
| --- | --- |
| 低风险发现 / 只读 | 可以作为初始 scope |
| 中风险业务写操作 | 需要更窄 scope，且应结合用户身份 |
| 高风险操作 | 默认不自动开放，必须显式审批或根本不暴露给模型 |

这件事不要寄希望于提示词，而要落在服务端授权和工具注册边界上。

## 4. 对工具调用做“先可见，再可控”

很多团队一上来想做“绝对安全”，结果迟迟无法上线。  
更现实的路径是：

1. 先让工具调用对日志可见
2. 再让工具入参和结果对审计可见
3. 再对高风险调用加确认、限流和权限拆分

因为连“发生了什么”都看不见时，谈不上安全治理。

## 代码与配置示例

下面示例重点说明三个事情：

1. Spring Boot 如何接入受控的 MCP Client
2. 如何把 MCP 工具接给 `ChatClient`
3. 如何在服务端和客户端两侧补上最基本的安全边界

## 1. MCP Client 基础依赖

根据 Spring AI 官方 `MCP Client Boot Starter` 文档，标准 Starter 可先这样引入：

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

如果你准备在生产环境使用远程 `SSE` 或 `Streamable-HTTP`，Spring AI 官方文档当前更推荐评估 `spring-ai-starter-mcp-client-webflux`。

## 2. 先给客户端配置最小暴露面

下面示例故意只展示一个受控目录，并且把 request timeout 显式写出来：

```yaml
spring:
  ai:
    mcp:
      client:
        enabled: true
        name: llcoding-mcp-client
        version: 1.0.0
        type: SYNC
        request-timeout: 15s
        stdio:
          root-change-notification: false
          connections:
            docs-files:
              command: npx
              args:
                - -y
                - "@modelcontextprotocol/server-filesystem"
                - D:/workspace/llcode-ws/Blog/docs
```

这里要注意几点：

- 只暴露 `docs` 目录，而不是整个工作区或整个磁盘
- 明确写超时，避免工具调用长期挂死
- 只在本地或受控环境使用 `stdio`

如果你改成远程方式，配置更适合长成这样：

```yaml
spring:
  ai:
    mcp:
      client:
        enabled: true
        type: SYNC
        request-timeout: 15s
        streamable-http:
          connections:
            kb-server:
              url: https://mcp.example.com
              endpoint: /mcp
```

这种方式更便于把认证、限流和网络边界集中收口到服务端。

## 3. 把 MCP 工具显式接入 `ChatClient`

Spring AI 官方文档说明，当工具回调启用时，所有注册到 MCP Client 的工具会以 `SyncMcpToolCallbackProvider` 提供出来。

```java
package com.llcoding.blog.ai;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.mcp.SyncMcpToolCallbackProvider;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * MCP 客户端聊天配置。
 * <p>
 * 负责把受控 MCP 工具接入 ChatClient，并通过系统提示词限制模型滥用工具。
 * </p>
 */
@Configuration
public class McpChatClientConfig {

    /**
     * 创建默认聊天客户端。
     *
     * @param chatModel Spring AI 聊天模型
     * @param toolCallbackProvider MCP 工具回调提供器
     * @return 默认聊天客户端
     */
    @Bean
    public ChatClient chatClient(ChatModel chatModel, SyncMcpToolCallbackProvider toolCallbackProvider) {
        return ChatClient.builder(chatModel)
                // MAIN: 只注册已经过边界审查的 MCP 工具，不把未经筛选的本地能力直接暴露给模型。
                .defaultTools(toolCallbackProvider.getToolCallbacks())
                .defaultSystem("""
                        你是企业内部知识助手。
                        只有在回答问题必须依赖外部工具时才允许调用工具。
                        涉及敏感数据、写操作或超出知识库范围的请求，必须明确说明限制，不能自行扩展权限。
                        工具未返回的信息不得编造。
                        """)
                .build();
    }
}
```

这段代码的关键不在于“把工具接进来”，而在于：

- 只接已经审过边界的工具
- 系统提示词继续约束模型行为
- 不把“工具存在”误解成“工具就该默认被调用”

## 4. 服务端侧给 MCP Server 加 OAuth2 保护

如果你自己在 Spring Boot 里暴露 MCP Server，Spring AI 官方 `MCP Security` 文档当前给出的方向是：  
使用 `mcp-server-security`，并通过 Spring Security 标准配置把它做成 OAuth2 Resource Server。

```xml
<dependencies>
    <dependency>
        <groupId>org.springaicommunity</groupId>
        <artifactId>mcp-server-security</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-security</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-oauth2-resource-server</artifactId>
    </dependency>
</dependencies>
```

```java
package com.llcoding.blog.mcp.security;

import org.springaicommunity.mcp.security.server.configurer.McpServerOAuth2Configurer;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.web.SecurityFilterChain;

/**
 * MCP 服务端安全配置。
 * <p>
 * 负责要求所有 MCP 请求先通过 OAuth2 认证，再进入工具暴露层。
 * </p>
 */
@Configuration
public class McpServerSecurityConfig {

    /**
     * MCP 服务端安全过滤链。
     *
     * @param http HttpSecurity
     * @param issuerUri OAuth2 Issuer 地址
     * @return 安全过滤链
     * @throws Exception 安全配置异常
     */
    @Bean
    public SecurityFilterChain securityFilterChain(
            HttpSecurity http,
            @Value("${spring.security.oauth2.resourceserver.jwt.issuer-uri}") String issuerUri) throws Exception {
        return http
                // MAIN: 先强制所有 MCP 请求完成认证，再讨论工具是否可用。
                .authorizeHttpRequests(auth -> auth.anyRequest().authenticated())
                .with(McpServerOAuth2Configurer.mcpServerOAuth2(), configurer -> {
                    configurer.authorizationServer(issuerUri);
                    configurer.validateAudiences(true);
                })
                .build();
    }
}
```

这段示例对应的是一个很重要的安全判断：

> 不要让 MCP Server 只做“有接口就能调”，而是先把它当成受保护资源。

## 5. 工具级别继续做权限收口

即使服务端已经完成认证，工具级别仍然要继续限制。  
Spring AI 官方文档示例里也展示了把 `@PreAuthorize` 放到 `@McpTool` 方法上的思路。

```java
package com.llcoding.blog.mcp.tools;

import org.springframework.ai.mcp.server.autoconfigure.annotation.McpTool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.stereotype.Service;

/**
 * 工单查询 MCP 工具。
 * <p>
 * 只提供只读查询能力，避免把写操作和查询操作混在同一个工具上。
 * </p>
 */
@Service
public class TicketQueryMcpTool {

    /**
     * 根据工单编号查询工单摘要。
     *
     * @param ticketNo 工单编号
     * @return 工单摘要
     */
    @McpTool(name = "queryTicketSummary", description = "根据工单编号查询工单处理摘要，只返回只读信息")
    @PreAuthorize("hasAuthority('SCOPE_mcp:ticket.read')")
    public String queryTicketSummary(
            @ToolParam(description = "工单编号，例如 T202607150001") String ticketNo) {
        return "工单 " + ticketNo + " 当前状态：处理中，最近更新时间：2026-07-15 09:30";
    }
}
```

这里的重点是：

- 查询工具和写工具分离
- scope 按业务能力拆开
- 工具本身不要“顺便支持”修改动作

## 6. 客户端 OAuth2 方案怎么选

Spring AI 官方 `MCP Security` 文档当前给客户端列了三种 OAuth2 流程：

| 流程 | 更适合什么场景 |
| --- | --- |
| Authorization Code | 每次 MCP 请求都处在真实用户上下文里 |
| Client Credentials | 纯机器到机器的后台服务 |
| Hybrid | 启动阶段要做初始化 / 工具发现，但真正执行工具时又需要用户级权限 |

这个划分对 Java 团队很有用，因为很多 Spring Boot 项目都正好卡在中间态：

- 应用启动时会自动做 `initialize` 和 `tools/list`
- 但真正工具调用又和具体用户请求绑定

这就是为什么官方文档明确提到：  
如果你是通过 Spring Boot 配置属性自动装配 MCP Client，**Hybrid Flow** 往往更值得优先评估。

## 常见坑

## 1. 把 `stdio` 当成“只是本地调试方式”

这会低估风险。  
MCP 官方安全文档明确建议：

- 启动前展示完整命令
- 对危险命令模式发出警告
- 采用沙箱或容器隔离
- 让用户知道进程与客户端拥有相同权限

如果你把第三方 `stdio` Server 接进来，却既不审命令也不做隔离，本质上是在给本机执行链路开口子。

## 2. 一上来就申请全量 scope

比如：

- `files:*`
- `db:*`
- `admin:*`

这类设计短期看似省事，长期会让：

- token 泄露影响面过大
- 审计记录过于模糊
- 权限收缩很难做

## 3. 只做认证，不做工具级授权

很多人会误以为“能验证 JWT”就等于安全。  
其实认证只是确认“你是谁”，并没有回答“你能调哪个工具、能调到什么程度”。

如果工具级别不继续做约束，那么：

- 一个普通用户也可能看到本不该看到的工具
- 一个低风险 token 也可能触发高风险操作

## 4. 让模型自动拥有写操作能力

这是最常见也最危险的误区之一。  
即便技术上做得到，也不代表业务上应该默认开放。

更稳妥的方式通常是：

- 默认先只读
- 写操作单独拆工具
- 高风险写操作需要显式审批
- 关键写操作永远保留服务端二次校验

## 5. 忽略工具结果校验

MCP 官方工具规范明确建议客户端在把结果交回 LLM 前做验证。  
不要因为工具返回“看起来像成功文本”，就默认：

- 结果一定完整
- 格式一定稳定
- 内容一定可信

对关键业务，至少要做：

- 失败结果识别
- 超时识别
- 结构校验
- 审计落日志

## 实践建议

## 建议一：先把风险最高的能力拆出来

例如：

- 文件系统访问
- 数据库查询
- 命令执行
- 外部写操作

不要把它们和普通只读业务工具混成一个“全能助手工具箱”。

## 建议二：生产环境优先考虑远程受控 MCP Server

如果工具需要长期运行、多人共享、统一鉴权或集中运维，通常更适合：

- 用远程 `Streamable-HTTP` 部署
- 在服务端统一做 OAuth2、日志、限流和审计

而不是让每个应用实例各自拉起一堆本地 `stdio` 进程。

## 建议三：把 scope 设计成可渐进提升

先给低风险读取权限，真正需要高权限操作时再提升。  
这比“一次性申请所有未来可能用到的权限”更符合 MCP 官方安全建议，也更符合企业内控思路。

## 建议四：让日志能回答四个问题

至少要能看清：

1. 哪个用户或哪个系统身份发起了调用
2. 调用了哪个 MCP Server 和哪个工具
3. 传入了什么关键参数
4. 调用结果成功、失败还是超时

如果这四个问题回答不出来，就说明工具链路还不算真正可治理。

## 建议五：把“不能做什么”写进设计，而不是只写“能做什么”

例如：

- 不允许访问工作区外目录
- 不允许模型直接执行删除类操作
- 不允许把生产库管理工具暴露给通用问答助手

很多安全事故，恰恰不是因为系统“不会做”，而是因为系统“没有明确禁止”。

## 总结

Spring AI MCP 安全真正要解决的，不是“如何多加几行安全配置”，而是：

> 当模型接触真实工具和真实数据时，系统还能不能保持最小权限、可审计、可收缩。

如果你是 Java / Spring Boot 开发者，可以先抓住这几个关键判断：

- `mcp-client` 解决连接问题，`mcp-security` 解决认证授权问题
- `stdio` 方便，但它本质上是本机进程执行面，必须比普通 HTTP 调用更谨慎
- OAuth2 认证只是起点，工具级授权和 scope 收缩才是核心
- 高风险工具默认不要直接暴露给模型
- 生产落地前，优先把日志、超时、白名单和只读边界先补齐

一句话总结：

> **MCP 让模型更容易接触外部能力，而安全设计决定这些能力会不会反过来伤到你的系统。**

## 参考资料

- [Spring AI 官方文档：MCP Client Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html)
- [Spring AI 官方文档：MCP Security](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-security.html)
- [Spring AI 官方文档：MCP 概览](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-overview.html)
- [Model Context Protocol 官方文档：Security Best Practices](https://modelcontextprotocol.io/docs/tutorials/security/security_best_practices)
- [Model Context Protocol 官方规范：Tools Security Considerations](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)
