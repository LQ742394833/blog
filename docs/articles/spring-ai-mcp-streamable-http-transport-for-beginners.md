---
title: Spring AI MCP Streamable HTTP 入门：从 SSE 迁移到可持续的远程传输
description: 面向 Java 开发者解释 MCP Streamable HTTP 的工作方式、配置方法与安全边界，帮助 Spring Boot 应用平滑替换旧 SSE 连接。
date: 2026-09-02
tags:
  - Spring AI
  - MCP
  - Streamable HTTP
  - Java
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L2-实战
articleType: practice
---

# Spring AI MCP Streamable HTTP 入门：从 SSE 迁移到可持续的远程传输

如果 MCP 服务只运行在本机，STDIO 仍然简单可靠；一旦服务需要独立部署、被多个客户端访问，传输层就会影响连接复用、负载均衡和故障恢复。Spring AI 2.0 已将 SSE 服务端标记为弃用方向，推荐使用 Streamable HTTP。本文不讨论工具业务本身，而是把“消息如何到达服务端”讲清楚。

## 背景：传输层解决什么问题

MCP 的 JSON-RPC 消息需要一条承载通道。STDIO 依赖父进程，SSE 以长连接推送事件，Streamable HTTP 则使用普通 HTTP POST/GET，并在需要时用 SSE 流式返回多个服务端消息。这样服务端可以作为独立进程运行，也更容易接入网关、认证和水平扩展。

传输层不等于安全层。Spring AI 文档明确指出，HTTP 端点默认不会自动提供认证授权；暴露到局域网或公网前，必须在 Spring Security、API Gateway 等边界上完成身份和权限校验。

## 核心概念

| 方式 | 连接模型 | 适合场景 | 迁移提示 |
| --- | --- | --- | --- |
| STDIO | 子进程标准输入输出 | 本地开发、单客户端 | 不适合远程共享 |
| SSE | 长连接事件流 | 旧版远程 MCP | Spring AI 2.0 服务端已标记弃用 |
| Streamable HTTP | POST/GET，可选 SSE 流 | 独立部署、多客户端 | 新项目优先选择 |
| Stateless | 每次请求不保留会话 | 无状态微服务 | 需自行处理上下文与幂等 |

“可流式”不代表请求永远占用连接：客户端可以发 POST，服务端按响应类型返回单个 JSON 或事件流；GET 则用于接收服务端主动消息。网关应允许 `POST`、`GET` 和 MCP 所需的 `Content-Type`，并正确转发超时与 SSE 缓冲设置。

## 服务端配置示例

以 Spring Boot WebMVC 为例，依赖使用官方 MCP Server WebMVC Starter：

```xml
<dependency>
  <groupId>org.springframework.ai</groupId>
  <artifactId>spring-ai-starter-mcp-server-webmvc</artifactId>
</dependency>
```

启用 Streamable HTTP：

```yaml
spring:
  ai:
    mcp:
      server:
        protocol: STREAMABLE
        streamable-http:
          endpoint: /mcp
```

工具注册仍由应用代码负责。传输层只负责收发协议消息，不会替你判断当前用户是否能调用某个工具。建议在 `/mcp` 前配置认证，并在工具执行前再次做租户、资源和操作级授权。

## 客户端配置示例

标准客户端 Starter 可以同时管理多个连接，但同步与异步客户端类型不能混用：

```xml
<dependency>
  <groupId>org.springframework.ai</groupId>
  <artifactId>spring-ai-starter-mcp-client</artifactId>
</dependency>
```

```yaml
spring:
  ai:
    mcp:
      client:
        type: SYNC
        request-timeout: 20s
        streamable-http:
          connections:
            inventory:
              url: https://mcp.example.com
              endpoint: /mcp
```

生产环境也可选用 `spring-ai-starter-mcp-client-webflux`，其传输实现基于 WebClient。不要把 API 密钥硬编码进配置文件；使用环境变量或密钥管理系统，并通过 Spring Security MCP Client 支持 OAuth 2.0 的方案完成令牌获取与刷新。

## 从 SSE 迁移的工程步骤

1. **先盘点客户端和网关**：确认客户端 SDK 支持 Streamable HTTP，网关允许 POST/GET、长响应和正确的 `Accept` 头。
2. **并行部署端点**：短期保留 `/sse`，新增 `/mcp`，用指标比较连接成功率、首字节延迟和错误码。
3. **固定协议版本与超时**：把 MCP SDK、Spring AI 版本写入构建清单；请求超时、网关空闲超时和模型调用截止时间分别配置。
4. **验证会话与幂等**：网络重试可能重复发送请求。查询类工具应可安全重试，写操作必须使用业务幂等键。
5. **切换并下线 SSE**：当所有调用方完成迁移后再移除旧端点，并保留一段时间的兼容告警。

## 常见坑

- **只改了 Starter，没改网关**：反向代理缓冲 SSE、限制 POST 或过早断开空闲连接，表现为“本地正常、线上超时”。
- **把 Streamable HTTP 当成安全方案**：传输不提供授权，工具列表和调用权限仍需应用层控制。
- **混用同步和异步客户端**：Spring AI 客户端配置要求同一应用内保持一致类型。
- **无限重试写操作**：断线后客户端无法确定服务端是否已执行，必须设计幂等键和结果查询。
- **忽略无状态模式差异**：Stateless 不保存会话；需要上下文时应显式携带并验证，不能依赖上一次请求的内存状态。

## 实践建议

- 为每个 MCP 连接记录服务名、协议、SDK 版本、请求耗时和 JSON-RPC 错误码，避免只看 HTTP 200。
- 将传输健康检查与工具业务健康检查分开；连接可用不代表下游数据库可写。
- 在灰度期间限制工具集合和租户范围，观察重连次数、重复写入告警及 401/403 比例。
- 将 `/mcp` 视为高权限 API：最小化暴露工具，默认拒绝未知来源，并对工具参数做业务校验。

## 总结

Streamable HTTP 是 MCP 远程部署的传输演进，不是“换一个 URL”这么简单。迁移的关键是同时验证客户端能力、代理行为、超时、幂等和授权边界。Spring AI 2.0 项目应优先采用 `STREAMABLE`，并把安全、观测和渐进式下线纳入同一发布计划。

## 参考资料

- [Spring AI MCP Server Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-server-boot-starter-docs.html)
- [Spring AI MCP Client Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html)
- [Spring AI MCP Security](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-security.html)
- [Model Context Protocol Transports](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)
