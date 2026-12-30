---
title: Agentgateway + Spring AI MCP 网关入门：用协议级聚合与 CEL 权限控制管住企业工具调用
description: 面向有 Java 与 Spring Boot 基础的开发者，系统拆解 Linux Foundation 旗下开源 AI 网关 agentgateway 与 Spring AI 2.x MCP Server / Client 的工程联动：为什么传统 API 网关管不住 MCP、多服务 Tool Federation 聚合与命名隔离、JWT 鉴权与 CEL 工具级裁剪（tools/list 隐藏 + tools/call 拦截），以及 Spring AI 单例 MCP 会话的工程边界与避坑指南。
date: 2026-12-27
tags:
  - Agentgateway
  - Spring AI
  - MCP
  - Spring Boot
  - Java
  - RBAC
  - CEL
  - AI Gateway
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L2-实战
articleType: practice
---

# Agentgateway + Spring AI MCP 网关入门：用协议级聚合与 CEL 权限控制管住企业工具调用

当一个 Java 团队开始认真落地 **MCP（Model Context Protocol）** 后，往往很快就会从“我写好了一个 `@McpTool`”走进一个更现实的工程困局：

- **MCP Server 越拆越多，客户端配置炸了**：订单组写了一个 `order-mcp`、工单组写了一个 `ticket-mcp`、财务组又上了一个 `finance-mcp`。每个 AI 客户端（IDE、桌面助手、Spring AI 业务应用）都要配一堆地址和密钥；
- **不同服务里都有同名工具**：订单服务和工单服务都暴露了叫 `search` 或 `getDetail` 的工具，模型到底会调哪个全靠“玄学”；
- **传统的 Nginx / Spring Cloud Gateway 在 MCP 面前几乎“瞎了”**：因为 MCP 的 Streamable HTTP 走的是统一入口（比如 `POST /mcp`）+ JSON-RPC 消息体。网关只看 URL 和 HTTP Method，根本不知道这次请求是在看工具列表（`tools/list`），还是在调高危工具（`tools/call` 里的 `issueRefund`）；
- **安全边界只能靠各业务团队自己硬扛**：谁该看到哪些工具、谁不能调退款工具、OAuth2 受保护资源元数据怎么暴露、OpenTelemetry 审计日志怎么集中收口——如果全塞回每个 Spring Boot MCP Server 自己实现，重复造轮子不说，漏掉一个接口就是事故。

前一篇博客 [AI 网关入门：模型调用该不该收口成一层](/articles/ai-agent-model-gateway-for-java-beginners) 聊的是**面向大模型的网关（LLM Gateway，如 LiteLLM Proxy）**，它解决的是模型 Key、Token 预算和模型路由问题。而当你的系统开始连接越来越多的外部工具时，你需要的是另一块同样关键的基础设施：**面向 MCP 与 Agent 流量的网关——`agentgateway`**。

**`agentgateway`**（最初由 Solo.io 开源，现已捐赠给 **Linux Foundation 旗下的 Agentic AI Foundation [AAIF]**）是一个用 Rust 编写的高性能、AI 原生开源网关，专门用于代理、聚合与治理 **MCP Server、A2A（Agent-to-Agent）以及大模型推理流量**。

> **版本与边界说明**：本文依据截至 **2026 年 12 月** 可核对的 `agentgateway` 官方文档（`agentgateway.dev/docs`）、`github.com/agentgateway/agentgateway` 仓库以及 Spring AI `2.0 / 2.1` 官方 MCP 参考文档（`docs.spring.io/spring-ai/reference/api/mcp/`）编写：
> 1. **平台与版本基线**：Spring Boot 侧对标 **Spring AI `2.0+ / 2.1.x`**（已将 HTTP 默认传输重心转向 **Streamable HTTP**，并统一提供泛型 `McpClientCustomizer<T>`）；`agentgateway` 侧对标其 Standalone YAML 配置模式与 Docker 镜像 `cr.agentgateway.dev/agentgateway`。
> 2. **配置语法演进提示**：`agentgateway` 在近期版本中引入了更简洁的顶层 `mcp:` 模式（适合纯 MCP 场景）与 `gateways:` + `routes:` 路由模式（适合多协议与路径路由），部分早期文档中的 `binds:` / `listeners:` 顶层写法正逐步让位于新模式。实际部署时请结合所选镜像版本的 `--validate-only` 校验与官方 JSON Schema 核对字段。
> 3. **Spring AI 客户端会话边界**：Spring AI 自动配置的 MCP Client 默认是**应用级单例**，底层 MCP 会话及启动时的 `initialize` / `tools/list` 在调用方之间共享。若想把同一套 MCP 服务按“不同终端用户角色”做差异化工具裁剪，不能想当然地指望单一客户端连接按请求动态变脸，后文第五节会给出具体避坑方案。

---

## 一、背景与问题：为什么 Nginx 和 Spring Cloud Gateway 管不住 MCP Server？

先把这个问题类比成 Java 工程师最熟悉的场景。

在传统的 REST 微服务架构里，网关（Nginx、Kong、Spring Cloud Gateway）能很好地做权限拦截和路由，因为**语义就写在 URL 和 Method 里**：

- `GET /api/orders/1001` -> 只读查询，普通客服放行；
- `POST /api/finance/refund` -> 资金写操作，只放行 `FINANCE_ADMIN`。

但到了 MCP 协议下，规则变了。在推荐的 **Streamable HTTP** 传输方式下，客户端和 Spring Boot MCP Server 的所有交互都发往同一个端点（例如 `POST /mcp`），真正的动作藏在 **JSON-RPC 请求体** 里：

```json
// 动作 1：发现工具
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/list"
}

// 动作 2：调用高危退款工具
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": {
    "name": "issueRefund",
    "arguments": { "orderId": "ORD-1024", "amount": 500 }
  }
}
```

这就直接把传统 API 网关卡在了门外。我们把三类网关放到同一张表里对比一下，职责立刻清楚：

| 对比维度 | 传统 API 网关（Nginx / SCG） | LLM 模型网关（如 LiteLLM） | AI / MCP 协议网关（`agentgateway`） |
| --- | --- | --- | --- |
| **核心理解的协议** | HTTP 路径、Method、Header | OpenAI / Anthropic 等模型对话 API | **MCP（JSON-RPC / Streamable HTTP / SSE / stdio）、A2A 及 LLM API** |
| **权限控制粒度** | URL 前缀（`/api/admin/**`） | 虚拟 Key 可访问哪些模型与预算 | **精确到某个 MCP Target 下的某个 Tool（如 `finance_issueRefund`）** |
| **无权限时的表现** | 调接口时返回 `403 Forbidden` | 拒绝模型调用并返回配额/鉴权错误 | **在 `tools/list` 阶段直接裁剪隐藏该工具，并在 `tools/call` 阶段拦截越权调用** |
| **多服务聚合能力** | 各自挂不同前缀路径 | 多个模型池负载均衡与 Fallback | **Tool Federation：把多个 MCP Server 合并成 1 个 `/mcp` 端点并加前缀防重名** |
| **有状态会话与发现** | 无感知或仅做连接转发 | 通常是无状态单次请求 | 感知 MCP 会话、支持工具路由与 OAuth 受保护资源元数据暴露 |

简单说：**`agentgateway` 不是来替代业务微服务网关的，它是专门替你把散落各处的 Spring Boot MCP Server（以及本地 stdio 工具、外部 SaaS MCP 服务）收口成“可鉴权、可裁剪、可观测的一层入口”。**

---

## 二、核心概念：给 Java 开发者讲透 Agentgateway 的四块积木

如果你懂 Spring Security 的过滤器链和 Spring Cloud Gateway 的路由断言，下面四个概念只需要 5 分钟就能建立完整心智模型。

### 1. AI 原生数据面：一个轻量二进制 / 容器搞定协议解析

`agentgateway` 底层用 Rust 实现，没有沉重的 JVM 运行时开销。在项目形态上，它可以：

- **Standalone 单机 / Docker 模式运行**：一个 `config.yaml` 文件直接拉起，非常适合本地开发联调、中小团队生产单活/多副本部署；
- **Kubernetes Gateway API 模式运行**：如果你线上已经用了 K8s Gateway API，它也提供控制面与声明式资源把后端 MCP 服务接进来。

同时，它自带了一个本地管理与调试入口（默认端口 `15000`），内置简单的 Playground / 诊断视图，写完配置就能直接看聚合后的工具列表，不用每次都先启动前端和 LLM 才能验证。

### 2. Tool Federation（工具联邦）：多服务合一与自动命名空间

在微服务团队里，每个小组各自维护一个 Spring Boot MCP Server 是很自然的分工。但如果让 AI 客户端同时连 6 个端点，配置会非常难管。

`agentgateway` 的 **`targets`** 机制允许你把多个不同来源的后端聚合成**一个虚拟 MCP 端点**：

- 后端 A 可以是内网的 Spring Boot `order-mcp-server`（Streamable HTTP）；
- 后端 B 可以是财务组的 `finance-mcp-server`（Streamable HTTP 或 SSE）；
- 后端 C 甚至可以是跑在网关宿主机旁的某个命令行工具（`stdio`），或者现成的 OpenAPI 后端。

当网关把多个 `targets` 合并对外暴露时，它会**自动用 Target 名称做前缀隔离**（例如 `order` 目标下的 `queryOrder` 工具对外呈现为 `order_queryOrder`，`finance` 目标下的 `issueRefund` 对外呈现为 `finance_issueRefund`）。即使两个 Spring Boot 服务里都定义了 `@McpTool(name = "search")`，暴露给大模型时也不会撞车。

### 3. `mcpAuthentication` + `mcpAuthorization`（CEL）：先裁剪列表，再拦截调用

这是 `agentgateway` 最能体现“MCP 原生”设计的地方。

在传统的后端权限设计里，我们习惯“先把所有按钮都给前端，点的时候后端再返回 403”。但在 Agent 世界里，**把用户无权使用的工具塞进 `tools/list`，本身就是一种灾难**：

1. **浪费大量输入 Token**：50 个无权使用的工具 Schema 每次都发给模型，白白占上下文；
2. **诱发模型幻觉与无效重试**：模型看到有 `issueRefund` 工具，就会尝试构造参数去调，结果收到 403 后还可能反复重试或向用户胡乱解释。

`agentgateway` 把校验拆成两步：

1. **`mcpAuthentication`（连接期 / 入口 JWT 与 OAuth 校验）**：验证客户端带过来的 `Authorization: Bearer <JWT>`（校验 `issuer`、`audiences` 和 JWKS 公钥签名），还可以代为暴露符合 MCP OAuth 规范的 Protected Resource Metadata，省去每个 Spring Boot 应用重复实现 OAuth 资源适配的麻烦；
2. **`mcpAuthorization`（基于 CEL 的协议级规则引擎）**：拿到解析后的 `jwt.*` Claims 和当前 MCP 请求上下文（如 `mcp.tool.name`、`mcp.tool.target`），同时作用于两个关键阶段：
   - **`tools/list` 阶段**：动态过滤掉当前身份没有权限的工具，模型根本看不到它；
   - **`tools/call` 阶段**：防止调用方跳过 `tools/list` 直接伪造工具调用请求，未命中允许规则的调用会在网关层直接拦截，请求根本不会落到下游 Spring Boot 服务。

> **什么是 CEL？** CEL（Common Expression Language）是 Google 开源的一种轻量、非图灵完备、求值速度极快的安全表达式语言（Kubernetes 等云原生项目都在用）。在 Java 眼里，你可以把它理解成**写进 YAML 里的安全版 SpEL（Spring Expression Language）**——比如 `'mcp.tool.target == "order-tools" && has(jwt.roles) && "support" in jwt.roles'`。

### 4. 与 Spring AI 2.x 的职责边界

引入 `agentgateway` 后，整条链路的分工非常清晰：

```text
┌─────────────────────────────┐
│  AI 客户端 / 编排层          │  Claude Code / Cursor / Spring AI Orchestrator
│  (携带 Bearer JWT 访问网关)  │
└──────────────┬──────────────┘
               │ Streamable HTTP (/mcp)
               ▼
┌─────────────────────────────┐
│  agentgateway (:4000)       │  1. JWT 验签 (mcpAuthentication)
│  AI 原生协议网关             │  2. CEL 过滤 tools/list & 拦截 tools/call
│                             │  3. 多服务联邦聚合 (Tool Federation)
│                             │  4. 集中导出 OpenTelemetry / CORS / 限流
└──────┬───────────────┬──────┘
       │               │
       ▼               ▼
┌─────────────┐ ┌─────────────┐
│ Spring Boot │ │ Spring Boot │  专注 @McpTool 业务逻辑、下游数据校验
│ order-mcp   │ │ finance-mcp │  只允许内网/网关访问，不直接暴露给公网
│ (:8081)     │ │ (:8082)     │
└─────────────┘ └─────────────┘
```

注意一个工程原则：**网关负责集中身份认证、工具级可见性裁剪、多服务联邦与流量治理；Spring Boot 业务代码依然要守住核心的业务校验（比如订单归属校验、幂等防重和金额上限校验）**。网关是第一道防线，不是让你删掉后端防御代码的理由。

---

## 三、适用场景与不适用场景

并不是所有 Spring AI 项目都需要第一天就加一层 `agentgateway`。先把选型边界划清楚，避免过度设计：

### 适合引入 `agentgateway` 的场景

- **企业内同时维护 2 个及以上 MCP Server**：希望统一暴露在一个域名/端口下，用联邦命名空间解决工具重名，集中做 OAuth/JWT 验签与 OpenTelemetry 审计；
- **既要接 Java MCP Server，又要接本地/第三方异构 MCP**：例如同时接入自研 Spring Boot MCP（HTTP）、内部 Python MCP、以及部分第三方远程 SaaS MCP，由网关统一收口凭据（`backendAuth`）与 TLS；
- **不同角色需要看到不同的工具集**：例如客服只能看到查询工具，财务主管才能看到退款/打款工具，希望在网关层通过配置化的 CEL 规则实现 `tools/list` 动态裁剪；
- **同时给 IDE 客户端（如 Cursor / Claude Code）和自研应用供工具**：桌面或 Web 客户端需要标准化 OAuth 发现和 CORS 控制，集中由网关处理比改每个微服务更干净。

### 不建议急着上 `agentgateway` 的场景

- **单机 MVP 或只有 1 个 Spring Boot 应用内的 `@Tool`**：如果工具就在当前进程里、根本不需要跨服务共享给外部 MCP 客户端，直接用 Spring AI 本地 `@Tool` + `ToolContext` + 方法级权限控制即可（可参考 [Spring AI ToolContext 入门](/articles/spring-ai-tool-context-for-beginners)），多加一层代理纯属增加运维复杂度；
- **需要强业务库表关联的“行级数据权限”判断**：例如“虽然张三有权调 `refundOrder`，但只能退自己所在大区的订单，且本月累计退款不能超 5 万元”。这种需要查数据库上下文的规则，网关的 CEL（只看 JWT 和请求体字段）不适合硬扛，必须留在 Spring Boot 业务层或专门的策略引擎里；
- **追求极简调用链的内部纯后端批处理**：如果是固定后台定时任务跑单次工具调用、且完全在内网闭环，不需要额外维护网关配置与证书。

---

## 四、工程落地实战：Spring Boot MCP Server + Agentgateway + Spring AI Client

下面我们用一套完整的本地可理解骨架，走通“两个 Spring Boot MCP Server + `agentgateway` 聚合鉴权 + Spring AI 2.x 客户端接入”的全流程。

### 第 1 步：准备两个专注业务的 Spring Boot MCP Server

在 **Spring AI `2.0 / 2.1`** 中，HTTP 场景下不再推荐使用旧的 SSE 传输，官方明确建议通过 **`spring-ai-starter-mcp-server-webmvc`**（或 `webflux`）配合 **`spring.ai.mcp.server.protocol=STREAMABLE`** 启用 **Streamable HTTP** 传输（如果不显式指定，部分版本默认值仍可能停留在旧模式，详见 [Spring AI MCP Streamable HTTP 入门](/articles/spring-ai-mcp-streamable-http-transport-for-beginners)）。

以 **订单查询服务（`order-mcp`，端口 `8081`）** 为例：

**1. `pom.xml` 核心依赖（Spring AI 2.x）：**

```xml
<dependency>
    <groupId>org.springframework.ai</groupId>
    <artifactId>spring-ai-starter-mcp-server-webmvc</artifactId>
</dependency>
```

**2. `application.yml` 配置：**

```yaml
server:
  port: 8081
  # 生产环境建议只绑定内网地址或配合内网防火墙/mTLS，禁止公网直连
  address: 127.0.0.1

spring:
  application:
    name: order-mcp-server
  ai:
    mcp:
      server:
        name: order-mcp-server
        version: 1.0.0
        # 显式开启 Streamable HTTP 协议
        protocol: STREAMABLE
```

**3. 使用 `@McpTool` 暴露业务工具：**

```java
package com.example.ordermcp.tool;

import org.springaicommunity.mcp.annotation.McpTool;
import org.springaicommunity.mcp.annotation.McpToolParam;
import org.springframework.stereotype.Service;

@Service
public class OrderMcpTools {

    @McpTool(name = "queryOrder", description = "根据订单号查询订单基础状态与物流节点（只读）")
    public OrderSummary queryOrder(
            @McpToolParam(description = "订单编号，例如 ORD-20261201") String orderId) {
        // 实际项目中这里查数据库或调用内部订单中心
        return new OrderSummary(orderId, "SHIPPED", "已由杭州分拨中心发出");
    }

    public record OrderSummary(String orderId, String status, String trackingNote) {}
}
```

> **提示**：如果你使用的 Spring AI 2.x 小版本中 `@McpTool` 注解包路径随社区/核心模块演进有微调，请以当前引入的 `spring-ai-starter-mcp-server-webmvc` 源码中的实际包路径为准；用相同的结构再起一个 `8082` 端口的 `finance-mcp-server`，暴露高风险写工具 `@McpTool(name = "issueRefund", ...)`。

---

### 第 2 步：编写 `agentgateway` 的 `config.yaml`

`agentgateway` 提供了两种配置风格：

- **Simplified MCP 模式（顶层 `mcp:`）**：最简洁，当你只代理 MCP 流量且不需要复杂路径分发时用它；
- **Routing-Based 模式（`gateways:` + `routes:`）**：更适合企业生产，因为你可以把 `/mcp`、健康检查、A2A 或大模型代理路由统一拆开，也方便按路由挂接 CORS、JWT 与 CEL 策略。

下面给出一个适合 Java 团队上手的 **Routing-Based 完整示例**（`config.yaml`），把两个 Spring Boot MCP Server 聚合成 `/mcp`，并加上 JWT 验签与基于角色的工具级过滤：

```yaml
# yaml-language-server: $schema=https://agentgateway.dev/schema/config
config:
  # 本地管理与 Playground UI 端口
  adminAddr: 127.0.0.1:15000

gateways:
  default:
    port: 4000
    routes:
      - name: enterprise-mcp-gateway
        matches:
          - path:
              pathPrefix: /mcp
        policies:
          # 1. 若有 Web 调试台 / MCP Inspector 访问，需放行 MCP 协议关键头
          cors:
            allowOrigins:
              - "*"
            allowHeaders:
              - authorization
              - content-type
              - cache-control
              - mcp-protocol-version
              - mcp-session-id
            exposeHeaders:
              - mcp-session-id

          # 2. 入口 JWT / OAuth2 鉴权（连接期校验）
          mcpAuthentication:
            issuer: https://auth.example.com/realms/enterprise
            audiences:
              - https://mcp.example.com/mcp
            jwks:
              url: https://auth.example.com/realms/enterprise/protocol/openid-connect/certs
            resourceMetadata:
              resource: https://mcp.example.com/mcp
              scopesSupported:
                - mcp:read
                - mcp:finance
              bearerMethodsSupported:
                - header

          # 3. 基于 CEL 的工具级权限裁剪（同时作用于 tools/list 与 tools/call）
          mcpAuthorization:
            rules:
              # 规则 A：只要是已登录员工（有 jwt.sub 且角色含 support 或 finance），就允许看到并调用 order 下的工具
              - 'mcp.tool.target == "order" && has(jwt.sub) && has(jwt.roles) && ("support" in jwt.roles || "finance" in jwt.roles)'
              # 规则 B：finance 下的高风险工具（如 finance_issueRefund），仅限 finance_admin 角色可见与调用
              - 'mcp.tool.target == "finance" && has(jwt.sub) && has(jwt.roles) && "finance_admin" in jwt.roles'

        backends:
          - mcp:
              targets:
                # 聚合目标 1：订单 Spring Boot MCP Server（暴露后工具名自动变为 order_queryOrder）
                - name: order
                  mcp:
                    host: http://127.0.0.1:8081/mcp
                  policies:
                    requestHeaderModifier:
                      set:
                        - name: X-Internal-Gateway
                          value: "agentgateway"

                # 聚合目标 2：财务 Spring Boot MCP Server（暴露后工具名自动变为 finance_issueRefund）
                - name: finance
                  mcp:
                    host: http://127.0.0.1:8082/mcp
                  policies:
                    # 网关向特定上游注入内部服务凭证（无需让大模型或外部客户端接触上游密钥）
                    backendAuth:
                      apiKey:
                        value: "${env:FINANCE_MCP_INTERNAL_TOKEN}"
```

这段配置有三个非常值得 Java 工程师留意的细节：

1. **客户端根本不需要知道 `8081` 和 `8082`**：它只连 `http://localhost:4000/mcp`；
2. **工具命名自动隔离**：`order` 目标里的 `queryOrder` 对外是 `order_queryOrder`，`finance` 里的 `issueRefund` 对外是 `finance_issueRefund`。注意在写 CEL 规则时，**`mcp.tool.target` 匹配的是目标名（`"order"` / `"finance"`），而如果你要匹配具体单个工具，需核对实际暴露的工具名（或用 `mcp.tool.name`）**；
3. **内外凭据解耦**：前端/Agent 拿的是用户的 OIDC JWT；网关验签后，给下游 `finance` 服务附加的是内部通信密钥 `${env:FINANCE_MCP_INTERNAL_TOKEN}`（`backendAuth`），下游密钥永远不离开服务端。

> **小提示（本地无 OIDC 环境快速联调）**：如果你只是在自己电脑上先验证 Tool Federation（联邦聚合）和 `order` / `finance` 两个 Spring Boot 服务的联通性，可以先暂时删掉 `mcpAuthentication` 和 `mcpAuthorization` 两段，跑通后再对接本地 Keycloak 等 OIDC 服务。

---

### 第 3 步：校验配置并启动 `agentgateway`

在拉起服务前，先用 `--validate-only` 验证 YAML 语法和 CEL 表达式是否合法，避免运行时才发现拼写错误：

```bash
# 1. 本地二进制方式校验并启动
agentgateway --validate-only -f config.yaml
agentgateway -f config.yaml
```

如果你习惯用容器在本地或测试环境拉起（注意 Linux 容器访问宿主机上的 `8081`/`8082` 时，可改用 `--network host` 或将 `host` 改为 `host.docker.internal`）：

```bash
# 2. Docker 方式运行（映射代理端口 4000 与管理界面端口 15000）
export FINANCE_MCP_INTERNAL_TOKEN="dev-internal-secret"

docker run --rm \
  -e FINANCE_MCP_INTERNAL_TOKEN \
  -p 127.0.0.1:4000:4000 \
  -p 127.0.0.1:15000:15000 \
  -v "$(pwd)/config.yaml:/config.yaml" \
  cr.agentgateway.dev/agentgateway:latest \
  --file /config.yaml
```

启动成功后：

1. 先用浏览器打开管理与调试界面 `http://127.0.0.1:15000`（通常其内置 Playground UI 可用于查看已接入的 Targets、试发 `tools/list` 和单个工具调用，具体路径与版本界面结构以当前运行实例为准）；
2. 分别用携带 `"roles": ["support"]` 和 `"roles": ["finance_admin"]` 的测试 JWT 请求 `POST http://127.0.0.1:4000/mcp` 的 `tools/list`，你会直观看到：**客服 Token 下根本看不到 `finance_issueRefund`，只有财务管理员 Token 才能看到并调用它。**

---

### 第 4 步：在 Spring AI 2.x 应用中接入网关

现在轮到另一个 Spring Boot 应用（作为 AI 编排端 / MCP Client）通过 `agentgateway` 调用这些被聚合且受权限保护的工具。

**1. 引入 `spring-ai-starter-mcp-client`（或生产高并发推荐的 `spring-ai-starter-mcp-client-webflux`）：**

```xml
<dependency>
    <groupId>org.springframework.ai</groupId>
    <artifactId>spring-ai-starter-mcp-client</artifactId>
</dependency>
```

**2. 在 `application.yml` 中指向 `agentgateway` 统一入口：**

```yaml
spring:
  ai:
    mcp:
      client:
        enabled: true
        name: support-orchestrator-client
        toolcallback:
          enabled: true
        streamable-http:
          connections:
            enterprise-gateway:
              url: http://127.0.0.1:4000
              endpoint: /mcp
```

**3. 使用 Spring AI 2.x 的 `McpClientCustomizer` 注入认证头：**

在 Spring AI 2.0 之后，旧版的 `McpSyncClientCustomizer` / `McpAsyncClientCustomizer` 等独立接口已被废弃或移除，统一收口为泛型接口 **`McpClientCustomizer<T>`**。如果你想给 Streamable HTTP 客户端传输层统一挂载认证 Header 或定制连接，可以注册针对 `HttpClientStreamableHttpTransport.Builder`（或配合 `McpSyncHttpClientRequestCustomizer`）的 Bean：

```java
package com.example.orchestrator.config;

import io.modelcontextprotocol.client.transport.HttpClientStreamableHttpTransport;
import org.springframework.ai.mcp.customizer.McpClientCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class McpGatewayClientConfig {

    /**
     * Spring AI 2.x 统一通过泛型 McpClientCustomizer 定制传输层。
     * 注意：此处的 Token 在服务间静态凭证或按角色拆分连接时最为稳妥；
     * 若涉及按每次终端用户请求动态切换权限，请务必阅读下文“坑 1”。
     */
    @Bean
    public McpClientCustomizer<HttpClientStreamableHttpTransport.Builder> gatewayAuthCustomizer(
            GatewayTokenProvider tokenProvider) {
        return (connectionName, transportBuilder) -> {
            if ("enterprise-gateway".equals(connectionName)) {
                transportBuilder.customizeRequest(requestBuilder ->
                        requestBuilder.header("Authorization", "Bearer " + tokenProvider.getServiceToken())
                );
            }
        };
    }
}
```

> **版本细节提示**：底层 `HttpClientStreamableHttpTransport.Builder` 来自 MCP Java SDK（`io.modelcontextprotocol.client.transport`），不同次版本中请求定制方法名可能为 `customizeRequest(...)` 或通过 `McpSyncHttpClientRequestCustomizer`（如结合 Spring Security OAuth2 的 `OAuth2AuthorizationCodeSyncHttpRequestCustomizer`）接入，写代码时请利用 IDE 自动补全核对当前依赖的精确方法签名。

配置好后，在 `ChatClient` 里直接注入自动装配的 `ToolCallbackProvider`，模型就能自动看到经过网关过滤后的工具（如 `order_queryOrder`）：

```java
@Service
public class SupportAssistantService {

    private final ChatClient chatClient;

    public SupportAssistantService(ChatClient.Builder builder, ToolCallbackProvider toolCallbacks) {
        this.chatClient = builder
                .defaultToolCallbacks(toolCallbacks)
                .build();
    }

    public String handleTicket(String userQuestion) {
        return chatClient.prompt()
                .user(userQuestion)
                .call()
                .content();
    }
}
```

---

## 五、常见坑与排查清单（Java 开发者最容易踩的 5 个坑）

### 坑 1：把 Spring AI 单例 MCP Client 当成“每次请求都会按用户重算 `tools/list`”

**现象**：你在 Spring Boot 编排应用里用 `ThreadLocal` 或 `SecurityContextHolder` 往网关请求头里塞当前登录用户的 JWT，结果发现“普通客服张三和财务主管李四看到的工具永远一模一样，而且是谁先启动/谁先初始化就一直用谁的工具列表”。

**根因**：Spring AI 官方 MCP 文档明确提醒：**自动装配的 MCP Client 在 Spring 容器中是应用级单例（Singleton），底层 MCP 协议会话在所有调用方之间共享，`initialize` 握手和 `tools/list` 工具发现只在连接建立阶段发生一次**。虽然请求级 Customizer 可以把不同用户的 Token 挂到后续 `tools/call` HTTP 请求上（触发网关在 `tools/call` 阶段拦截越权），但它**不会让同一个单例连接在每次 HTTP 请求时自动重拉一遍 `tools/list` 并刷新 `ToolCallbackProvider`**。

**正确解法**：
- **如果是内部按角色区分的 AI 编排应用**：在 `application.yml` 里按角色/工作流身份拆出不同的命名连接（如 `connections.support-gateway` 和 `connections.finance-gateway`），各用对应服务凭证初始化，再按当前请求角色决定把哪组 `ToolCallback` 喂给 `ChatClient`；
- **如果是 IDE / 桌面端 / 浏览器原生多用户端直连**：让每个用户的客户端直接携带各自 OAuth JWT 连 `agentgateway`，每个用户各自建立独立 MCP 会话，网关在 `tools/list` 阶段就能完美按人裁剪；
- **无论如何，高危写操作必须在下游 Spring Boot 工具层做最终用户权限与业务归属校验**。

### 坑 2：Spring Boot MCP Server 忘了设 `protocol: STREAMABLE`

**现象**：按网上的旧例子只配了 `spring.ai.mcp.server.name`，接进 `agentgateway` 的 `mcp:` Target 后一直报连接协议或路径错误（例如还在找 `/sse`）。

**根因**：在 Spring AI 2.x 中，如果不显式配置 `spring.ai.mcp.server.protocol=STREAMABLE`，WebMVC/WebFlux Starter 可能仍按兼容旧协议的方式暴露端点，而网关的 `mcp:` 目标默认期望对端是 **Streamable HTTP**（或需显式改用 `sse:` 目标配置）。

**排查方法**：先确认 Spring Boot 启动日志里打印的 MCP 端点路径是否为 `/mcp`，再核对 `config.yaml` 中 `targets` 下的传输类型是 `mcp:`（Streamable HTTP）还是 `sse:`。

### 坑 3：开启多服务聚合后，Prompt 和 CEL 规则还在用“不带前缀的工具名”

**现象**：单测 `order-mcp-server` 时工具叫 `queryOrder`，接了 `agentgateway` 联邦后，代码里写死指定工具名或 CEL 写 `mcp.tool.name == "queryOrder"` 不生效。

**根因**：`agentgateway` 在多 Target 聚合时，为了防止不同 MCP Server 工具名冲突，会自动加上 `<target_name>_` 前缀（例如 `order_queryOrder`）。

**建议**：写 CEL 规则时，按服务模块授权优先用 `mcp.tool.target == "order"`；如果必须精确到单个工具，先通过 `:15000` UI 或发一次 `tools/list` 确认实际暴露出来的完整工具名再写规则。

### 坑 4：混用旧版 `binds:` 语法或 CEL 表达式未判空引发运行时报错

**现象**：从网上抄了一段包含 `binds:` 和 `listeners:` 的配置，和新版 `mcp:` 或 `gateways:` 混在一起导致启动校验失败；或者 JWT 里某个用户没有 `roles` 字段，导致 `"admin" in jwt.roles` 报错。

**建议**：
1. 新项目统一采用新版 `gateways:`/`routes:`（或极简 `mcp:`）结构，并在 YAML 首行保留 `# yaml-language-server: $schema=https://agentgateway.dev/schema/config` 让 IDE 帮你做字段校验；
2. 每次上线前在 CI 里跑一条 `agentgateway --validate-only -f config.yaml`；
3. 访问任何非必选 JWT Claim 前，养成加 **`has(jwt.roles)`** 的习惯。

### 坑 5：只给网关配了 JWT，却把后端 Spring Boot MCP Server 裸露在内网/公网

**现象**：网关层防得严严实实，但后端 `8081`、`8082` 端口没有任何拦截，内网其他服务或脚本绕过 `agentgateway` 直接 `POST http://10.0.1.15:8082/mcp` 就把退款调通了。

**建议**：参考前文配置，至少做到三选二：**（1）网络隔离**——Spring Boot MCP Server 仅监听内网/Loopback 或 K8s NetworkPolicy 只允许 `agentgateway` Pod 访问；**（2）上游凭证校验**——网关通过 `backendAuth` 附带内部签名/Token（或 mTLS），Spring Boot 侧用拦截器验明请求确实来自网关。

---

## 六、实践建议：Java 团队的渐进式落地路线

不需要一步到位上全套复杂组件，建议按下面四步演进：

1. **阶段 1（跑通标准协议）**：先把现有的 Spring Boot 工具全部迁到 `spring-ai-starter-mcp-server-webmvc` + `protocol=STREAMABLE`，确认工具描述清晰、入参边界明确。
2. **阶段 2（单机网关收口联邦）**：用 Docker 拉起 `agentgateway`，把 2~3 个 Spring Boot MCP Server 聚合到同一个 `/mcp` 端点，利用自动命名空间解决工具重名，并用 `:15000` UI 排查工具 Schema 质量。
3. **阶段 3（接通 JWT + CEL 最小权限）**：接入企业已有的 OIDC / Keycloak，用 `mcpAuthentication` + `mcpAuthorization` 把高风险写操作从普通角色的 `tools/list` 里彻底拿掉，并封死下游 Spring Boot 端口的直连通道。
4. **阶段 4（开启网关级可观测与护栏）**：在 `agentgateway` 层统一开启 OpenTelemetry（OTLP）链路与指标导出，并与 Spring Boot 业务层的 Trace 串联；同时按需叠加正则/内容审核 Guardrails 与速率限制（可结合 [Spring AI + Langfuse 工程化入门](/articles/spring-ai-langfuse-opentelemetry-observability-for-beginners) 一起看完整链路监控）。

---

## 七、总结

随着企业内部 AI 工具和 MCP Server 数量增长，**“工具怎么接、怎么管、谁能看见、出了事找谁审计”** 会迅速从业务代码问题变成平台基础设施问题。

把 **Spring AI 2.x（Streamable HTTP MCP Server / Client）** 与 **Linux Foundation 的 `agentgateway`** 结合起来，本质上是把“业务工具实现”和“协议层路由、联邦聚合、JWT 鉴权、CEL 工具级裁剪”彻底解耦：

- Spring Boot 继续做自己最擅长的事情：用 `@McpTool` 写干净、有事务和业务校验的 Java 工具；
- `agentgateway` 守在入口处，理解 MCP JSON-RPC 语义，在 `tools/list` 阶段就把无权工具藏起来、在 `tools/call` 阶段拦截越权请求，并把多组服务聚合成统一安全的企业工具平面。

---

## 参考资料

1. [Agentgateway 官方文档（Linux Foundation / AAIF）](https://agentgateway.dev/docs)
2. [Agentgateway GitHub 仓库（github.com/agentgateway/agentgateway）](https://github.com/agentgateway/agentgateway)
3. [Agentic AI Foundation（AAIF / Linux Foundation）官网](https://aaif.io)
4. [Spring AI 官方 MCP 参考文档（Client / Server / Streamable HTTP）](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-overview.html)
5. [Spring AI 2.0 / 2.1 MCP Client Customizer 与传输迁移参考](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html)
6. [Model Context Protocol（MCP）官方协议规范](https://modelcontextprotocol.io/specification/latest)
