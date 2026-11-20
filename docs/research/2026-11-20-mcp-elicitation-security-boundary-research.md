# MCP Elicitation 安全边界研究

## 研究目标

为文章《Spring AI MCP Elicitation 入门：需要用户补信息时，别让密码穿过 Agent》核对协议事实与 Spring AI 接入边界。文章面向有 Java / Spring Boot 基础、刚接触 Agent 的读者，解决一个具体问题：MCP 工具执行中需要用户补充信息时，哪些内容可以在客户端表单中收集，哪些内容必须转到可信网页完成，以及客户端如何保留用户知情与拒绝权。

## 选题避重说明

- 现有《AI Agent 澄清门禁入门》讨论的是业务参数不完整时，Agent 应先澄清再执行，重点是业务歧义与确定性门禁。
- 现有《AI Agent MCP 集成入门》讨论多 MCP 服务器连接、失败策略、工具命名与会话边界。
- 现有 MCP 安全、身份委托和工具元数据投毒文章分别关注服务器暴露面、下游身份与工具描述可信度。
- 本选题聚焦 MCP 协议的 `elicitation/create` 交互、安全数据通道选择、用户界面责任以及 `accept`、`decline`、`cancel` 三态处理，不重复上述主题。

## 已确认的官方事实

### 1. Elicitation 是服务器经客户端向用户补充取数的标准交互

MCP `2025-11-25` 规范将 Elicitation 定义为服务器在交互过程中经客户端向用户请求额外信息的机制。它支持两种模式：

- `form`：通过 MCP 客户端收集结构化数据，数据会暴露给客户端；
- `url`：让用户跳转外部 URL 完成交互，除 URL 本身外，提交的数据不经过 MCP 客户端。

客户端必须在初始化时声明支持的 Elicitation 能力；服务器不得发送客户端未声明支持的模式。

来源：

- [MCP 2025-11-25：Elicitation](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation)

### 2. 密码、API Key、访问令牌、支付凭据不得走 Form 模式

规范明确规定，服务器不得使用 Form 模式请求密码、API Key、Access Token、支付凭据等能够授权访问或交易的敏感信息；此类交互必须使用 URL 模式。姓名、邮箱、用户名等一般资料并非一概禁止，但仍应允许用户审阅和拒绝。

客户端在界面上必须做到：

- 明确显示是哪个服务器在请求信息；
- 提供清晰的拒绝与取消选项；
- Form 模式允许用户发送前审阅和修改；
- URL 模式清晰展示目标域名或主机，并在导航前取得用户同意。

来源：

- [MCP 2025-11-25：Elicitation 的用户交互与安全要求](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation#user-interaction-model)

### 3. Form 模式只支持受限 JSON Schema

Form 请求携带 `requestedSchema`。规范将其限制为扁平对象和原始类型属性，字符串支持 `minLength`、`maxLength`、`pattern` 以及 `email`、`uri`、`date`、`date-time` 等格式；数字支持上下界；还支持布尔值与受限枚举。复杂嵌套对象和一般对象数组并不在该子集中。

该 Schema 可以帮助客户端生成表单、在发送前校验输入并提供输入提示，但 Schema 校验只证明数据结构合规，不等于用户身份、权限和业务语义已经通过验证。

来源：

- [MCP 2025-11-25：Requested Schema](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation#requested-schema)

### 4. Elicitation 响应不是简单布尔值

规范定义三种响应动作：

- `accept`：用户明确提交；Form 模式下携带符合 Schema 的 `content`；
- `decline`：用户明确拒绝；
- `cancel`：用户关闭、跳出或因页面失败等原因未明确表态。

服务器应分别处理三种结果。`cancel` 不能被当成 `accept`，也不应被静默改写为默认值继续执行。

来源：

- [MCP 2025-11-25：Response Actions](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation#response-actions)

### 5. URL 模式用于敏感信息或第三方授权，但不代替 MCP 自身鉴权

URL 模式在 `2025-11-25` 版本中引入，适用于认证、支付和其他不应经过 MCP 客户端的敏感交互。规范特别区分：

- MCP Client 到 MCP Server 的鉴权应使用 MCP Authorization；
- MCP Server 为访问第三方资源而让用户授权，可使用 URL Elicitation；
- 第三方凭据不得穿过 MCP Client，服务器也不得把 Client 的凭据直接透传给第三方服务。

规范指出，URL 模式可以让敏感凭据避开 LLM 上下文、MCP Client 和中间服务器，从而减少客户端日志等泄漏面。

来源：

- [MCP 2025-11-25：URL Mode Elicitation](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation#url-mode-elicitation-requests)
- [MCP 2025-11-25：URL Mode for Sensitive Data and OAuth](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation#url-mode-elicitation-for-sensitive-data)

### 6. Elicitation 状态不能只绑定 MCP Session ID

实际 Elicitation 往往需要服务器记住用户资料是否已补齐、第三方授权是否完成等状态。规范要求这类状态安全地关联到具体用户，不能只绑定 Session ID；远程服务器应尽可能从 MCP Authorization 获得的凭据中识别用户，例如使用令牌的 `sub`。

来源：

- [MCP 2025-11-25：Elicitation Statefulness](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation#statefulness)

### 7. Spring AI 提供客户端 Elicitation 处理入口，但应用仍负责交互策略

Spring AI 的 MCP 注解模块提供仅用于客户端的 `@McpElicitation`。同步处理方法返回 `ElicitResult`，异步处理方法返回 `Mono<ElicitResult>`，`clients` 属性用于限定处理器关联的 MCP 客户端。

Spring AI MCP Client Boot Starter 的自动配置客户端是应用级单例；在旧式有状态协议中，同一客户端会被所有应用请求共享。官方文档明确提醒，采样和 Elicitation 等服务器发起的交互位于共享流上，不自带每用户归属，因此需要用户级归属时不能把共享 MCP Session 当作用户边界。

来源：

- [Spring AI API：McpElicitation](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/mcp/annotation/McpElicitation.html)
- [Spring AI：MCP Client Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html)

## 可用于文章的工程推导

以下内容是基于规范约束得出的应用侧实现建议，不应写成 Spring AI 已自动提供的框架能力：

1. **先按数据敏感度选通道，再渲染界面**：业务字段如工单标题、期望日期可走 Form；密码、Token、API Key、银行卡或支付授权一律走 URL。不要让模型自行判断敏感度，应由应用端字段策略或允许清单决定。
2. **Elicitation Handler 不能自动替用户接受**：`@McpElicitation` 处理器应把请求转交真实用户界面，并等待明确结果；不能由 LLM 生成表单答案，也不能把默认值视为用户同意。
3. **服务端仍需二次验证**：客户端按 JSON Schema 校验只能改善交互体验，MCP Server 在执行业务前仍应按数据库长度、业务范围、权限与当前事实重新校验。
4. **把来源身份放在界面首位**：展示连接名、服务器名称、请求目的和 Form 字段；URL 模式还应展示规范化后的目标域名。未经允许不要自动打开链接。
5. **严格区分三态**：`decline` 表示明确拒绝，流程通常应终止或提供无敏感权限的替代路径；`cancel` 表示未完成，可保持待处理或稍后重试，但不能继续高风险动作。
6. **URL 必须经过应用侧策略**：协议要求展示域名和获得同意，但生产客户端还应限制 `https`、可信域名、重定向跳转和本地/内网地址，避免恶意 MCP Server 把 Elicitation 变成钓鱼或 SSRF 入口。
7. **多用户 Spring Boot 应用要保留用户关联**：共享旧式 MCP Client Bean 无法天然把服务器发起的 Elicitation 映射到具体 Web 用户；需要按用户/租户隔离客户端生命周期，或使用能够在每次请求中保留身份边界的现代无状态连接与应用级关联机制。

## 版本与不确定性说明

- 本笔记以 MCP `2025-11-25` Elicitation 规范为主要协议基线；该页面明确标注 URL 模式属于该版本新增能力，后续修订可能变化。
- Spring AI 当前官方文档已经出现 MCP `2026-07-28` Modern 连接内容。Modern 协议将服务器取数改造成多轮往返结果，而不是旧式会话内服务器主动请求。若文章给出可直接编译的 API 示例，必须锁定项目实际 Spring AI 与 MCP Java SDK 版本，不能混用 Legacy 与 Modern 类型。
- `@McpElicitation` 的官方 Javadoc 示例只证明注解处理入口与返回类型，不代表其示例包含生产级 UI、身份关联、敏感字段策略或 URL 安全校验。

## 建议文章结构

1. 场景：工单 MCP 工具缺少联系邮箱，另一个工具却要求 API Key；两者不能走同一输入通道。
2. 核心概念：Elicitation、Form 与 URL 两种模式、三态响应。
3. 适用与不适用：动态补充业务字段适用；普通对话澄清、无 UI 的批处理、让模型代填敏感凭据不适用。
4. Spring Boot 落地：`@McpElicitation` 处理入口、可信 UI 网关、字段策略、用户关联、结果回传。
5. 示例：Java 处理器骨架与 Form/URL 策略判断，明确示例需按实际依赖版本调整。
6. 常见坑：自动接受、敏感信息走 Form、忽略 `decline/cancel`、只做前端 Schema 校验、共享会话串用户、自动打开未知 URL。
7. 实践清单与总结。
