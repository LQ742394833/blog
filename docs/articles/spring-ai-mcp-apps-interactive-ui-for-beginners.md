---
title: Spring AI + MCP Apps 入门：别让 Agent 只吐纯文本，用 ui:// 资源与 MetaProvider 在聊天窗口里嵌出安全可交互的业务界面
description: 面向有 Java 与 Spring Boot 基础的开发者，系统拆解 MCP Apps（io.modelcontextprotocol/ui）的 ui:// 资源、_meta.ui.resourceUri、沙箱 iframe 与 postMessage 双向通信机制，并基于 Spring AI 2.x 的 @McpTool、@McpResource 与 MetaProvider 给出可落地的 Spring Boot 订单退款核对工作台示例与安全避坑指南。
date: 2026-12-20
tags:
  - AI Agent
  - LLM
  - Spring AI
  - MCP
  - MCP Apps
  - Spring Boot
  - Tool Calling
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L2-实战
articleType: practice
---

# Spring AI + MCP Apps 入门：别让 Agent 只吐纯文本，用 `ui://` 资源与 `MetaProvider` 在聊天窗口里嵌出安全可交互的业务界面

很多 Java 开发者把 Spring Boot 接入 **MCP Server（Model Context Protocol）** 后，很快就会遇到一个很真实的体验瓶颈：

当用户让 AI 助手“帮我查一下最近 5 笔可退款订单，并选两笔部分退款”时，你的 `@McpTool` 明明已经把完整的订单、商品行、实付金额和可退上限全查出来了——但模型只能把它们拼成一大段 Markdown 表格吐进聊天框。紧接着，用户不得不再打字回复：

> “第一笔退第 2 个商品 88.5 元，第三笔退第 1 个商品 120 元，原因选‘尺码不合适’……”

这种**“用纯文本打字代替点按钮和勾选项”**的交互不仅低效，还极易因为模型复述错金额、错位商品 ID 而引发业务事故。

如果你已经了解过本博客的 [Spring AI + AG-UI 协议入门](/articles/spring-ai-ag-ui-protocol-for-java-beginners)，可能会想：“是不是必须自己开发一套前端聊天应用，再用 AG-UI 才能有交互卡片？”

**并不一定。** 如果你的工具主要运行在 **Claude Desktop、VS Code、ChatGPT、Goose** 这类现成的 MCP 宿主客户端（MCP Host）里，你根本没有控制宿主前端源码的权限。此时真正对症的开放标准，是 MCP 官方 UI 扩展规范——**MCP Apps（扩展标识 `io.modelcontextprotocol/ui`，源自 SEP-1865 提案）**，而 **Spring AI 2.x** 已经内置了支持它的核心注解与元数据能力。

> **版本与边界说明**：本文依据截至 **2026 年 12 月** 可核对的 Spring 官方博客《Blending Chat with Rich UIs with Spring AI and MCP Apps》（2026 年 3 月）、Spring AI MCP Annotations 官方参考文档（`docs.spring.io/spring-ai/reference`）以及 MCP 官方 `ext-apps` 规范（`modelcontextprotocol/ext-apps`）编写。
> 1. **Spring AI 基线**：Spring AI 从 `2.0.0-M3` 起通过 `org.springframework.ai.mcp.annotation` 与 `org.springframework.ai.mcp.annotation.context.MetaProvider` 支持 MCP Apps 所需的元数据声明；当前（2026 年 12 月）推荐使用 Spring AI `2.0.x` / `2.1.x`（Java 21+、Spring Boot 4.x 基线）。不同小版本中 MCP Server Starter 细分坐标（如 `spring-ai-starter-mcp-server-webmvc` / `webflux` / `spring-ai-starter-mcp-server`）可能随 BOM 调整，请以实际引入的 BOM 文档为准。
> 2. **宿主支持差异**：MCP Apps 属于协商式扩展，不同 MCP 客户端（如 Claude、ChatGPT、VS Code、Goose、MCP Jam 等）对 CSP 指令、iframe 尺寸或部分前端 SDK 方法的支持程度存在差异；若宿主不支持，系统会自动退回纯文本工具结果。
> 3. **元数据兼容键**：现代规范推荐在工具 `_meta` 中声明 `_meta.ui.resourceUri`；极少数早期客户端可能仍识别旧键 `_meta["ui/resourceUri"]`，文中会一并说明。下文 `RefundOrderMcpApp`、`RefundService` 为贴合企业 Java 场景的示例类。

---

## 一、背景与问题：为什么“能调工具的聊天框”还是不够用？

假设你在为电商客服团队搭建一套基于 MCP 的**售后退款助手**。以前没有交互式 UI 时，一笔稍微复杂的多商品退货单在聊天窗口里往往要走成下面这样：

```text
用户：“帮我处理订单 ORD-20261220-08 的退款。”
  -> 模型调 Tool 查询订单，吐出 400 字 Markdown 商品明细
用户：“只退第二个和第三个，第二个退 50，第三个全退。”
  -> 模型口头复述金额，再问一遍“原因是什么？确认提交吗？”
用户：“7天无理由，确认。”
  -> 模型终于拼出参数去调提交工具……（结果把商品 ID 抄串了一行）
```

在纯文本对话里完成“多选、滑块改金额、查看实时图表、确认提交”，存在三个绕不开的工程缺陷：

| 痛点 | 纯文本对话的真实困境 | MCP Apps 的工程解法 |
| --- | --- | --- |
| **高密度信息难阅读** | 多维报表、商品 SKU 明细、审批轨迹硬塞成 Markdown 表格，手机和窄屏直接折行错乱 | 由 Spring Boot 服务端直接提供 **`ui://` HTML 微应用**，在对话流内嵌表格、状态标签和图表 |
| **多参数输入容易抄错** | 用户靠自然语言描述“第 2 行退 50”，模型转成 JSON 参数时仍可能发生幻觉或错位 | 用户直接在沙箱 `iframe` 的勾选框与数字输入框里点选，前端直接通过 `callServerTool` 传结构化参数 |
| **中间过程白烧 Token** | 用户点开详情、切换筛选条件、翻页查看记录，每次都要经过大模型重新生成一轮文字 | 视图内的局部交互由微应用直连 MCP Server 工具（`visibility: ["app"]`），**不惊动大模型**，只在必要时通过 `updateModelContext` 同步摘要 |

更重要的是：**你不需要为了做一个交互面板就从零重写一套网页聊天系统。** 你的 Java 团队只需要在现有的 Spring AI MCP Server 里多暴露一个 UI 资源，所有兼容 MCP Apps 的 AI 客户端都能直接渲染它。

---

## 二、核心概念：面向 Java 开发者的 MCP Apps 四大基石

用 Java 后端最熟悉的架构来类比，MCP Apps 并不是什么神秘的黑魔法，它只围绕四个清晰的协议零件展开。

### 1. `ui://` 资源与 `text/html;profile=mcp-app`

在传统的 Web 开发中，浏览器通过 `https://...` 访问 HTML 页面；而在 MCP 协议里，MCP Server 和宿主之间往往走本地 stdio 或受控 HTTP 通道，宿主需要明确区分“普通文档资源”和“可渲染为交互界面的微应用”。

因此 MCP Apps 约定：
- **专用 URI Scheme**：界面资源使用 **`ui://`** 开头，例如 `ui://refund/order-review.html`。
- **专用 MIME 类型**：资源必须声明为 **`text/html;profile=mcp-app`**。只有看到这个 Profile，兼容 MCP Apps 的宿主才会把它当作沙箱交互界面渲染，而不是当成一段普通 HTML 源码文本丢给模型去读。

### 2. `_meta.ui.resourceUri` 与工具可见性 `visibility`

一个 MCP Server 里可能既有纯文本工具，也有带界面的工具。宿主怎么知道“调用某个工具后要顺便把哪个界面渲染出来”？答案就在工具声明的 `_meta` 元数据里：

```json
{
  "name": "open-refund-workbench",
  "description": "查询订单可退明细并展示交互式退款核对面板",
  "_meta": {
    "ui": {
      "resourceUri": "ui://refund/order-review.html",
      "visibility": ["model", "app"]
    }
  }
}
```

这里有一个非常关键、Java 开发者最容易忽略的字段——**`visibility`**：

| `visibility` 取值 | 模型在 `tools/list` 里能否看到？ | 沙箱 UI 内能否通过 `callServerTool` 调用？ | 典型用途 |
| --- | --- | --- | --- |
| `["model", "app"]`（默认） | **能看到**，模型可主动调用 | **能调用** | 打开工作台、查询订单详情等入口工具 |
| `["app"]` | **看不到**（宿主必须对模型隐藏） | **能调用** | 界面内的翻页查询、草稿保存、点击“确认提交退款”按钮 |
| `["model"]` | **能看到** | 不能从 UI 主动调用 | 仅供模型后台调用的普通 MCP 工具 |

**为什么 `visibility: ["app"]` 很实用？**
因为你往往不希望大模型在聊天里“自作主张”直接调用 `submit-refund` 提交退款，而是希望：**模型只负责调用 `open-refund-workbench` 把核对面板推到用户面前，必须由真人在面板里点击“确认退款”按钮，再由 UI 触发 `submit-refund`。** 把提交工具标为 `visibility: ["app"]`，就能从工具目录层面阻止模型绕过界面自行乱点。

### 3. 沙箱 `iframe` + `postMessage` JSON-RPC 双向通信

安全是 MCP Apps 设计的重中之重。宿主绝不会把第三方 MCP Server 返回的 HTML 直接贴进自己的主页面 DOM 里（否则一段恶意 JS 就能偷走宿主的登录 Cookie 或监听用户的其他对话）。

MCP Apps 的真实运行隔离模型如下：
1. **沙箱 `iframe` 隔离**：宿主通过 `resources/read` 拿到 `ui://...` 的 HTML 内容后，把它放进一个严格受限的 **沙箱 `iframe`** 中渲染，并按服务端声明的 CSP（Content Security Policy）限制可加载的脚本域名和外链请求域名。
2. **`postMessage` 桥接 JSON-RPC**：微应用内部引入官方前端 SDK **`@modelcontextprotocol/ext-apps`**（核心类 `App`），通过浏览器的 `postMessage` 与宿主通信，底层依然遵循 JSON-RPC 2.0 协议。
3. **四条核心生命周期方法**：
   - `app.ontoolinput`：宿主把模型本次传给工具的入参推送给界面；
   - `app.ontoolresult`：后端 `@McpTool` 执行完毕返回结果后，宿主把结果（包括结构化数据）推给界面直接渲染；
   - `app.callServerTool(...)`：用户在界面里点按钮后，界面请求宿主转发一次后端 `@McpTool` 调用；
   - `app.updateModelContext(...)`：界面把用户当前勾选或修改后的最新状态摘要写回宿主上下文（**每次调用会覆盖上一次设置的上下文**，不会立刻触发模型回复，但下一轮用户继续聊天时模型能立刻看到最新状态）。

### 4. 能力协商与优雅降级（Progressive Enhancement）

如果用户使用的是一款还不支持 `io.modelcontextprotocol/ui` 扩展的纯命令行 MCP 客户端，你的服务端会崩溃吗？

**不会。** 因为 UI 资源只是工具声明上的 `_meta` 附加元数据：
- **支持 MCP Apps 的宿主**：识别 `_meta.ui.resourceUri`，在聊天框里渲染 `ui://` 界面，同时把 `@McpTool` 返回的文本摘要作为工具结果喂给模型；
- **不支持 MCP Apps 的宿主**：直接忽略 `_meta.ui`，把 `@McpTool` 返回的纯文本或结构化 JSON 照常交给模型总结回复。

这意味着你的 `@McpTool` 返回值永远不要只写一句无意义的 `"OK"`，而应该同时提供给模型看的清晰摘要，保证在无 UI 宿主下依然可用。

---

## 三、适用场景与不适用场景（以及与 AG-UI、MCP Elicitation 的边界）

在决定引入 MCP Apps 之前，先把它和另外两个经常被混淆的概念对比清楚：

| 对比维度 | MCP Apps（`io.modelcontextprotocol/ui`） | AG-UI 协议 | MCP Elicitation |
| --- | --- | --- | --- |
| **解决的问题** | 让 **MCP Server** 把自定义微应用嵌进**第三方或通用 MCP 宿主**的对话流里 | 打通**你自研 Agent 后端**与**你自研前端应用**之间的标准事件流 | MCP Server 向宿主弹出**轻量原生表单**向用户补问少量字段 |
| **前端由谁掌控** | MCP Server 提供 HTML/JS，宿主负责沙箱 `iframe` 托管 | 团队完全掌控自己的 React/Vue 主应用 | 宿主用自己的原生表单组件渲染 JSON Schema |
| **UI 自由度** | 高（图表、地图、多选核对表、局部按钮联动均可） | 极高（整站级页面、右侧工作区、全局路由全可控） | 低（仅限文本、数字、布尔、枚举等基础表单控件） |
| **典型场景** | 跨 Claude/VS Code/ChatGPT 复用的工单核对面板、数据看板、SQL 结果浏览器 | 企业自建全栈 AI Copilot 平台 | 工具缺少参数时临时弹窗让用户补个日期或确认项 |

### 适用场景
- 你正在用 Spring AI 开发企业 **MCP Server**，希望一套后端能力同时服务于 Claude Desktop、VS Code、ChatGPT 或自研支持 MCP Apps 的宿主；
- 业务需要**高密度可视化展示或精确交互**（例如：多行订单勾选退款、排班日历选择、工单状态看板、配置对比确认）；
- 界面内存在高频轻量操作（筛选、排序、分页、草稿预览），不希望每次点击都消耗一轮 LLM 推理。

### 不适用场景
- **纯文本就能说清的简单查询**：查个天气、查一条物流状态，直接返回结构化文本即可，强行嵌 `iframe` 反而增加首屏加载成本；
- **需要控制整个浏览器大页面或强耦合全局导航**：如果你在做一整套自研 SaaS 工作台，更适合把 [AG-UI 协议](/articles/spring-ai-ag-ui-protocol-for-java-beginners) 作为前后端通信标准，而不是把整个系统塞进对话流里的小 `iframe`；
- **需要用户输入密码、API Key、支付密码等机密凭据**：任何高敏感凭据都不应由模型转述，也不建议放进普通可交互微应用让模型上下文接触，应走独立的宿主安全认证或受控 OAuth / 敏感表单通道。

---

## 四、工程落地思路：把界面与服务拆成四层边界

在一个规范的 Spring Boot + Spring AI MCP Server 项目里，建议按下面四层拆分职责：

```text
┌───────────────────────────────────────────────────────────────────────┐
│  MCP Host（Claude Desktop / VS Code / 自研 MCP 宿主）                 │
│   ├─ 1. 能力协商：向 Server 声明支持 io.modelcontextprotocol/ui       │
│   ├─ 2. 调度工具：模型调用 open-refund-workbench（携带订单号）         │
│   └─ 3. 托管沙箱：拉取 ui://refund/order-review.html 渲染于 iframe    │
└──────────────▲─────────────────────────────────────▲──────────────────┘
               │ MCP (tools/call, resources/read)    │ JSON-RPC / postMessage
               │                                     ▼
┌──────────────┴───────────────────────┐   ┌────────────────────────────┐
│  Spring Boot MCP Server (Java 21+)   │   │ 沙箱 iframe 前端微应用     │
│  ├─ @McpResource (ui://...)          │   │ (@modelcontextprotocol/    │
│  │   └─ MetaProvider: 声明 CSP 域名  │   │  ext-apps App SDK)         │
│  ├─ @McpTool (visibility=model,app)  │   │  ├─ ontoolresult 渲染明细  │
│  │   └─ 返回摘要文本 + 结构化状态    │   │  ├─ updateModelContext 同步│
│  └─ @McpTool (visibility=app)        │   │  └─ callServerTool 提单    │
│      └─ 服务端强制鉴权 + 幂等 + 落库 │   └────────────────────────────┘
└──────────────────────────────────────┘
```

有三条工程底线必须一开始就定死：
1. **静态 HTML 模板里绝不硬编码敏感信息或临时 Token**：`ui://` 资源是按 URI 公开读取的视图外壳，业务数据应当在工具调用后通过 `ontoolresult` 或经鉴权的 `callServerTool` 动态传入。
2. **UI 提交的工具依然要过完整的服务端权限与业务校验**：千万不要以为把提交工具标成 `visibility: ["app"]` 就绝对安全——任何请求到达 Spring Boot `@McpTool` 时，都必须重新核验当前认证用户是否有权操作该订单、退款金额是否超过可退余额、幂等键是否重复。
3. **工具返回值同时照顾“人（UI）”和“模型（文本）”**：模型看不到 `iframe` 里的 DOM，它只能看到 `@McpTool` 返回的文本/结构化内容，以及 UI 主动调用 `updateModelContext` 写回的摘要。

---

## 五、代码示例：Spring Boot + Spring AI 2.x 实现“订单退款核对面板”

下面我们用 Java 21 + Spring Boot 4.x + Spring AI 2.x 实现一个可直接参考的最小工程闭环：**模型查出订单后弹出交互式退款核对面板，用户在面板里勾选商品并确认提交退款**。

### 1. Maven 依赖与配置

请确保项目已引入对应的 Spring AI `2.0.x` 或 `2.1.x` BOM（以实际锁定版本为准），并添加 MCP Server Starter：

```xml
<dependencies>
    <!-- Spring AI MCP Server Starter（WebMVC 或 WebFlux 二选一，以当前 BOM 文档为准） -->
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-mcp-server-webmvc</artifactId>
    </dependency>
</dependencies>
```

在 `application.yml` 中启用 MCP Server 与注解扫描（具体配置前缀请对照你使用的 Spring AI 2.x 版本参考文档）：

```yaml
spring:
  application:
    name: refund-mcp-apps-server
  ai:
    mcp:
      server:
        name: refund-workbench-server
        version: 1.0.0
        type: SYNC
        annotation-scanner:
          enabled: true
```

### 2. 用 `@McpResource` 与 `MetaProvider` 暴露 `ui://` 界面资源

先创建一个专门提供 UI 资源和 CSP 元数据的 Spring Bean。注意两个核心细节：
- `mimeType` 必须设置为 `text/html;profile=mcp-app`；
- 通过 `metaProvider` 声明允许加载的外部资源域名（`csp.resourceDomains`）或允许连接的域名（`csp.connectDomains`）。如果把前端 JS 打包成单文件内联进 HTML，则可以尽量保持 CSP 域白名单为空或最小化。

```java
package com.example.refund.mcp;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import org.springframework.ai.mcp.annotation.McpResource;
import org.springframework.ai.mcp.annotation.context.MetaProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.Resource;
import org.springframework.stereotype.Component;

/**
 * 提供订单退款核对面板的 MCP UI 资源。
 */
@Component
public class RefundUiResources {

    public static final String REFUND_UI_URI = "ui://refund/order-review.html";

    @Value("classpath:/mcp-apps/refund-review.html")
    private Resource refundReviewHtml;

    @McpResource(
            uri = REFUND_UI_URI,
            name = "订单退款核对工作台",
            description = "在聊天窗口中渲染可勾选商品、修改退款金额并确认提交的交互面板",
            mimeType = "text/html;profile=mcp-app",
            metaProvider = RefundUiCspMetaProvider.class
    )
    public String getRefundReviewUi() throws IOException {
        return refundReviewHtml.getContentAsString(StandardCharsets.UTF_8);
    }

    /**
     * 为沙箱 iframe 声明最小必要的 Content Security Policy 元数据。
     */
    public static final class RefundUiCspMetaProvider implements MetaProvider {
        @Override
        public Map<String, Object> getMeta() {
            return Map.of(
                    "ui", Map.of(
                            "csp", Map.of(
                                    // 仅放行必须的静态脚本 CDN；若已内联构建产物，可留空列表
                                    "resourceDomains", List.of("https://esm.sh"),
                                    "connectDomains", List.of()
                            )
                    )
            );
        }
    }
}
```

### 3. 用 `@McpTool` 绑定 `ui://` 资源并拆分 `model` / `app` 可见性

接下来定义两个工具：
1. `open-refund-workbench`：默认对模型与界面均可见（`["model", "app"]`），通过 `metaProvider` 绑定 `ui://refund/order-review.html`。它从认证上下文获取当前用户，返回结构化订单明细供 UI 渲染，同时返回清晰文本摘要兼容纯文本宿主。
2. `submit-refund-selection`：设置 `visibility: ["app"]`，对模型隐藏，仅允许已渲染出来的沙箱 UI 在用户点击确认按钮后调用，并在服务端执行权限、余额、幂等键校验。

```java
package com.example.refund.mcp;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import org.springframework.ai.mcp.annotation.McpTool;
import org.springframework.ai.mcp.annotation.McpToolParam;
import org.springframework.ai.mcp.annotation.context.MetaProvider;
import org.springframework.stereotype.Component;

/**
 * 订单退款核对与提交 MCP 工具集。
 */
@Component
public class RefundWorkbenchTools {

    private final RefundDomainService refundDomainService;

    public RefundWorkbenchTools(RefundDomainService refundDomainService) {
        this.refundDomainService = refundDomainService;
    }

    /**
     * 模型入口工具：拉取可退明细并唤醒交互面板。
     */
    @McpTool(
            name = "open-refund-workbench",
            title = "打开订单退款核对面板",
            description = "根据订单号查询当前用户有权处理的商品与可退金额明细，并展示交互式退款核对界面",
            metaProvider = WorkbenchUiMetaProvider.class
    )
    public RefundWorkbenchPayload openRefundWorkbench(
            @McpToolParam(description = "业务订单号，例如 ORD-20261220-08", required = true)
            String orderNo) {
        // 重要：认证用户与租户必须从服务端 SecurityContext / MCP 鉴权上下文读取，不能信任入参传来的 userId
        return refundDomainService.loadAuthorizedWorkbench(orderNo);
    }

    /**
     * 仅允许沙箱 UI 调用的提交工具：对模型不可见，避免模型绕过人工勾选直接发钱。
     */
    @McpTool(
            name = "submit-refund-selection",
            title = "提交确认后的退款申请",
            description = "仅限退款核对面板提交用户确认勾选后的退款明细与幂等键",
            metaProvider = AppOnlyVisibilityMetaProvider.class
    )
    public RefundSubmitResult submitRefundSelection(
            @McpToolParam(description = "业务订单号", required = true) String orderNo,
            @McpToolParam(description = "选中的订单行 ID", required = true) String itemId,
            @McpToolParam(description = "申请退款金额", required = true) BigDecimal amount,
            @McpToolParam(description = "客户端生成的单次提交幂等键", required = true) String idempotencyKey) {
        // 重要：服务端必须再次复核订单归属、状态机、可退上限与幂等键
        return refundDomainService.submitRefund(orderNo, itemId, amount, idempotencyKey);
    }

    public static final class WorkbenchUiMetaProvider implements MetaProvider {
        @Override
        public Map<String, Object> getMeta() {
            return Map.of(
                    "ui", Map.of(
                            "resourceUri", RefundUiResources.REFUND_UI_URI,
                            "visibility", List.of("model", "app")
                    )
            );
        }
    }

    public static final class AppOnlyVisibilityMetaProvider implements MetaProvider {
        @Override
        public Map<String, Object> getMeta() {
            return Map.of(
                    "ui", Map.of(
                            "visibility", List.of("app")
                    )
            );
        }
    }

    public record RefundItemView(
            String itemId,
            String skuName,
            BigDecimal maxRefundableAmount,
            boolean eligible) {
    }

    public record RefundWorkbenchPayload(
            String orderNo,
            String summaryForModel,
            List<RefundItemView> items) {
    }

    public record RefundSubmitResult(
            String refundId,
            String status,
            String message) {
    }
}
```

> **提示**：对于上面 `WorkbenchUiMetaProvider`，如果你的目标客户环境里混用了仍识别早期规范的旧版宿主，可以查阅目标宿主文档确认是否需要额外补充旧格式兼容键（如 `_meta["ui/resourceUri"]`）；在遵循新版 MCP Apps 规范的宿主中，使用 `_meta.ui.resourceUri` 即可。另外，请留意 Spring AI `@McpTool` 返回自定义 DTO 时的序列化表现——默认会把返回值序列化为 JSON 文本放入工具结果；如果前端需要更稳定的结构化字段，建议保证 DTO 字段名清晰并在前端做好兼容解析。

### 4. 沙箱微应用前端示例（`resources/mcp-apps/refund-review.html`）

前端页面可以非常轻量。通过 `@modelcontextprotocol/ext-apps` 提供的 `App` 类，连接宿主后监听 `ontoolresult`，并在用户点击“确认退款”时调用 `app.callServerTool` 与 `app.updateModelContext`：

```html
<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>订单退款核对工作台</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 12px; color: #1f2937; }
    .card { border: 1px solid #e5e7eb; border-radius: 8px; padding: 12px; }
    .row { display: flex; justify-content: space-between; align-items: center; padding: 8px 0; border-bottom: 1px dashed #e5e7eb; }
    button { background: #2563eb; color: #fff; border: 0; border-radius: 6px; padding: 6px 12px; cursor: pointer; }
    button:disabled { background: #9ca3af; cursor: not-allowed; }
    #status { margin-top: 10px; font-size: 13px; color: #059669; }
  </style>
</head>
<body>
  <div class="card">
    <h3 id="title">正在加载订单明细...</h3>
    <div id="items"></div>
    <div id="status"></div>
  </div>

  <script type="module">
    import { App } from "https://esm.sh/@modelcontextprotocol/ext-apps";

    const app = new App({ name: "refund-workbench-ui", version: "1.0.0" });
    const titleEl = document.getElementById("title");
    const itemsEl = document.getElementById("items");
    const statusEl = document.getElementById("status");

    // 1. 接收后端 open-refund-workbench 的工具返回结果
    app.ontoolresult = (result) => {
      const payload = parseToolPayload(result);
      if (!payload) {
        titleEl.textContent = "未获取到可解析的订单数据";
        return;
      }

      titleEl.textContent = `订单 ${payload.orderNo} 可退商品明细`;
      itemsEl.innerHTML = "";

      for (const item of payload.items ?? []) {
        const row = document.createElement("div");
        row.className = "row";

        const label = document.createElement("span");
        label.textContent = `${item.skuName}（最多可退 ¥${item.maxRefundableAmount}）`;

        const btn = document.createElement("button");
        btn.textContent = item.eligible ? "确认退此项" : "不可退";
        btn.disabled = !item.eligible;

        btn.onclick = async () => {
          btn.disabled = true;
          statusEl.textContent = "正在提交退款申请...";
          try {
            // 2. 通过宿主调用 visibility=["app"] 的提交工具
            const submitRes = await app.callServerTool({
              name: "submit-refund-selection",
              arguments: {
                orderNo: payload.orderNo,
                itemId: item.itemId,
                amount: item.maxRefundableAmount,
                idempotencyKey: crypto.randomUUID()
              }
            });
            const submitData = parseToolPayload(submitRes);
            statusEl.textContent = submitData?.message ?? "退款申请已提交";

            // 3. 把最新处理状态同步给模型上下文，方便下一轮继续追问
            await app.updateModelContext({
              content: [{
                type: "text",
                text: `用户已在退款核对面板提交订单 ${payload.orderNo} 的商品 ${item.skuName}（${item.itemId}）退款，状态：${submitData?.status ?? "SUBMITTED"}。`
              }]
            });
          } catch (err) {
            btn.disabled = false;
            statusEl.textContent = "提交失败，请重试或联系客服";
          }
        };

        row.append(label, btn);
        itemsEl.appendChild(row);
      }
    };

    function parseToolPayload(result) {
      if (result?.structuredContent) return result.structuredContent;
      const textBlock = result?.content?.find((c) => c.type === "text");
      if (!textBlock?.text) return null;
      try { return JSON.parse(textBlock.text); } catch { return null; }
    }

    // 4. 建立与宿主的 postMessage 握手连接
    await app.connect();
  </script>
</body>
</html>
```

上面这段前端代码刻意只使用纯 DOM API（`createElement` + `textContent`），避免 `innerHTML` 拼接动态字段带来的 XSS 风险。实际生产构建时，建议用 Vite 等工具把 `@modelcontextprotocol/ext-apps` 与静态资源直接打包进单一内联 HTML 文件，这样连外部 CDN 域名都可以从 CSP 白名单里拿掉，进一步降低外链依赖和断网故障率。

---

## 六、常见坑与安全边界

刚开始在 Spring AI 中落地 MCP Apps 时，下面六个问题最容易踩中：

### 1. 漏掉 `mimeType = "text/html;profile=mcp-app"`
只写了 `uri = "ui://..."`，却没写 `mimeType` 或写成了普通的 `text/html`。很多宿主不会把它识别为 MCP App，而是当成普通静态文本资源处理，导致界面根本渲染不出来。

### 2. 被宿主默认 CSP 拦截，界面一片空白
沙箱 `iframe` 默认处于严格锁死状态：外部脚本、字体、图标和 `fetch()` 请求默认都会被浏览器 CSP 拦住。如果必须引用外部 CDN 或静态域，务必通过 `MetaProvider` 在资源的 `_meta.ui.csp.resourceDomains` / `connectDomains` 中显式放行，并尽量把 JS/CSS 打包内联。

### 3. 以为 `visibility: ["app"]` 就能代替服务端鉴权
`visibility` 只是告诉遵守规范的宿主“别把这个工具列给大模型看”。但任何一个恶意客户端或越权调用者，依然可以直接通过 MCP 协议发起 `tools/call`。服务端必须在 `@McpTool` 内部执行身份认证、租户隔离、状态机流转、金额上限检查和幂等键去重。

### 4. 在前端拼字符串 `innerHTML` 引发 XSS
工具返回的数据里常常包含用户填写的收货备注、商品名称或客服留言。哪怕跑在沙箱 `iframe` 里，直接用 `innerHTML` 拼接这些字段也可能导致微应用自身被脚本注入、篡改按钮提交金额。始终坚持使用 `textContent` 或前端框架的安全模板绑定。

### 5. 只顾着画 UI，工具返回只剩 `"done"`
如果不支持 MCP Apps 的宿主（或纯语音/CLI 客户端）调用了你的 `open-refund-workbench`，模型拿到一个空洞的 `"done"` 就完全不知道发生了什么。工具返回值必须包含结构化状态或给模型看的文本摘要，保证优雅降级。

### 6. 误解 `updateModelContext` 的覆盖语义与调用时机
`app.updateModelContext(...)` 的作用是“安静地更新模型下一轮可见的上下文”，它**每次调用都会覆盖前一次通过 `updateModelContext` 写入的内容**，且**不会**像发送消息那样立刻触发大模型回复。如果界面上有多个独立组件分别调用它，必须统一汇总成一份完整状态后再写入，否则后一次调用会把前一次的状态覆盖掉。

---

## 七、实践建议

如果你想把 MCP Apps 稳妥地引入团队的 Java / Spring AI 项目，建议按以下顺序推进：

1. **先选对场景再动手**：优先挑“纯文字说不清、但表单/勾选能 10 秒解决”的高频场景（如多行审批、工单筛选、数据核对），不要把所有查询工具都包一层 HTML。
2. **用内联单文件打包替代外部 CDN**：生产环境尽量使用打包工具将前端脚本内联到 classpath HTML 资源中，减少 CSP 白名单维护和离线环境报错。
3. **坚持 `model` 与 `app` 工具职责分离**：读数据、唤醒面板的工具给 `["model", "app"]`；真正产生写副作用、改数据库状态的提交按钮工具设成 `["app"]`，并叠加后端人工确认与幂等键。
4. **在宿主模拟器与真实客户端双端验证**：在研发阶段先用官方兼容测试工具（如 MCP Inspector / MCP Jam 或目标客户端测试环境）检查 `_meta`、CSP 控制台报错与 `ontoolresult` 解析，再验证纯文本降级路径。
5. **把前端视图与 Spring 业务服务解耦**：`@McpResource` 和 `@McpTool` 只做协议适配与输入校验，核心业务规则依然沉淀在标准 Spring `@Service` 中，方便单元测试与后续协议演进。

---

## 八、总结

**MCP Apps** 补齐了 MCP 协议生态里最后一块关键拼图——它让 Spring Boot 构建的 MCP Server 不再只能向对话流吐出冷冰冰的纯文本或大段 JSON，而是能以**标准 `ui://` 资源 + 沙箱 `iframe` + JSON-RPC `postMessage`** 的安全方式，直接把交互式微应用嵌入主流 AI 宿主客户端中。

对于 Java / Spring AI 开发者而言，落地门槛其实很低：用 `@McpResource` 托管内联 HTML 视图，用 `MetaProvider` 声明 `text/html;profile=mcp-app`、CSP 与 `_meta.ui.resourceUri`，再结合 `visibility` 隔离“模型入口工具”与“人工按钮提交工具”，就能在不自研整套聊天前端的前提下，做出既好用又守住安全边界的 Agent 交互体验。

---

## 参考资料

- [Spring 官方博客：Blending Chat with Rich UIs with Spring AI and MCP Apps](https://spring.io/blog/2026/03/18/blending-chat-with-rich-uis-with-spring-ai-mcp-apps)
- [Spring AI 官方文档：MCP Annotations Overview](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-annotations-overview.html)
- [Spring AI 官方文档：MCP Server Annotations（含 `@McpTool`、`@McpResource` 与 `MetaProvider`）](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-annotations-server.html)
- [Model Context Protocol 官方扩展仓库：`modelcontextprotocol/ext-apps`（MCP Apps 规范与 JS SDK）](https://github.com/modelcontextprotocol/ext-apps)
- [Model Context Protocol 官方网站](https://modelcontextprotocol.io/)
