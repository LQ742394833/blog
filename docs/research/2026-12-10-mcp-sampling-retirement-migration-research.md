# 2026-12-10 AI Agent 技术文章调研：MCP Sampling 退场迁移

## 推荐选题

**推荐标题：**《MCP Sampling 退场迁移入门：从客户端代调用模型，改为 Server 直连模型》

**建议文件名：** `mcp-sampling-retirement-migration-for-java-beginners.md`

**目标读者：** 有 Java / Spring Boot 基础，已经使用或准备使用 Spring AI MCP，但不熟悉 MCP 2025-era 与 2026-07-28 modern 协议边界的开发者。

**工程问题：** 旧架构允许 MCP Server 通过 `sampling/createMessage` 借用客户端的模型与密钥。MCP 2026-07-28 已正式弃用 Sampling，Spring AI modern client 也明确不支持 Sampling。已有系统怎样识别依赖、维持 2025-era 短期兼容，并把模型调用职责迁到 MCP Server 自己管理的 Spring AI `ChatClient`，同时重新设计密钥、费用、模型策略、审计和超时边界。

## 与现有文章的差异

- 仓库已有《Spring AI MCP Sampling 入门》，介绍如何让 Server 借用 Client 模型；本选题讲这条路径为什么退场以及怎样迁移，结论方向相反。
- 仓库已有《MCP 2026 无会话架构入门》，主线是协议无会话和 `initialize` 迁移；本选题专门处理模型能力归属、兼容窗口和 Server 直连模型后的工程边界。
- 仓库已有 MCP 能力协商文章，但未覆盖 Sampling 从“可协商能力”变成“已弃用能力”后的迁移方案。

## 官方事实

### 1. MCP 2026-07-28 正式弃用 Sampling

- 2026-07-28 Changelog 将 Roots、Sampling、Logging 列为 Deprecated。
- 弃用功能仍在规范中并处于迁移窗口，但新实现不应采用。
- 官方给出的 Sampling 迁移方向不是新的 MCP 方法或扩展，而是让 Server 直接集成 LLM Provider API。

来源：

- https://modelcontextprotocol.io/specification/2026-07-28/changelog
- https://modelcontextprotocol.io/specification/2026-07-28/client/sampling
- https://modelcontextprotocol.io/docs/learn/architecture

### 2. SEP-2577 说明了弃用原因与兼容策略

- SEP-2577 状态为 Final，明确弃用 `sampling/createMessage`、`ClientCapabilities.sampling` 及相关类型。
- 官方列出的原因包括：实现复杂，需要人机审批、模型选择、安全控制和工具循环；客户端采用率低；Server 直连模型 API 可获得对模型、参数和流式输出的完整控制。
- Sampling 会扩大 Prompt Injection 与数据外泄攻击面；移除客户端代调用通道可减少该协议攻击面。
- 弃用期内线协议行为不变，类型和能力协商仍保留；遇到已弃用能力的实现仍应正确处理，并建议发出警告。
- 新实现只有在兼容旧对端时才应增加 Sampling 支持。

来源：

- https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/seps/2577-deprecate-roots-sampling-and-logging.md

### 3. 2025-era 与 2026-07-28 modern 是两种协议行为族

- 官方 SDK 文档把 `2024-10-07` 至 `2025-11-25` 归为 legacy/2025-era，把 `2026-07-28` 起归为 modern。
- 2025-era 使用 `initialize` 与会话，并可继续执行真正的 Server-to-Client Sampling 请求。
- 2026-07-28 modern 无 `initialize` 会话。弃用与协议时代是两个维度：规范在迁移窗口内仍保留 Sampling 类型，不等于所有 modern SDK/框架连接都实现 Sampling。
- 官方 2026-07-28 发布说明承诺至少十二个月的弃用窗口；SEP-2577 更精确地描述为：此版本发布后一年内发布的规范版本仍应包含这些弃用功能，而每个包含它们的版本按生命周期继续支持一年。未来移除仍需遵循特性生命周期。

来源：

- https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/protocol-versions.md
- https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/blog/content/posts/2026-07-28-spec-ga/index.md
- https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/seps/2577-deprecate-roots-sampling-and-logging.md

### 4. Spring AI modern client 明确不支持 Sampling

- Spring AI 2.1.0 官方文档显示，Streamable HTTP 连接可通过 `protocol: MODERN` 使用 MCP 2026-07-28；未指定时默认仍是 `LEGACY`。
- legacy 与 modern 连接可以在同一应用中并存，`SyncMcpToolCallbackProvider` 会汇总两者的工具。
- Spring AI 明确写明：`@McpSampling` 与 `@McpLogging` 方法不会为 modern connection 调用，启动时会记录警告；modern client 不支持 Sampling 和 Logging。
- 因此不能仅凭 2026-07-28 规范仍保留 Sampling 类型，就推断 Spring AI modern client 会继续处理 Sampling。

来源：

- https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html

### 5. Spring AI modern server 的 MRTR 不代表 Sampling 仍是推荐能力

- Spring AI modern server 文档把 Elicitation、Sampling、Roots 描述为可通过 MRTR 表达的客户端输入，并允许 `requiredCapabilities` 声明 Sampling。
- 同一文档与 MCP 规范同时指出 Sampling 已弃用。MRTR 解决的是 modern 无会话协议下的多轮输入传递方式，不改变 Sampling 的弃用状态。
- 文章必须避免把“规范或服务端类型仍能表示 Sampling”误写成“Spring AI modern client 支持它”或“新系统应继续使用它”。

来源：

- https://docs.spring.io/spring-ai/reference/api/mcp/mcp-modern-server-boot-starter-docs.html
- https://modelcontextprotocol.io/specification/2026-07-28/client/sampling

## 迁移目标架构

### 旧架构

```text
Agent Host / MCP Client
  ├─ 持有模型密钥
  ├─ 接收 sampling/createMessage
  └─ 代表 MCP Server 调模型
            ↑
       MCP Sampling
            ↑
MCP Server
  └─ 依赖客户端提供模型能力
```

### 新架构

```text
Agent Host / MCP Client
  └─ 调用 MCP tools/resources/prompts
            ↓
MCP Server（Spring Boot）
  ├─ 工具与业务权限边界
  ├─ Spring AI ChatClient
  ├─ Server 自己的模型路由与预算
  └─ Server 自己的 Provider 凭据或凭据代理
            ↓
      LLM Provider API
```

官方只规定“直接集成 LLM Provider API”这一迁移方向；采用 Spring AI `ChatClient` 是面向本项目读者的 Java 工程实现建议，不是 MCP 规范要求。

## 建议的迁移步骤

### 1. 做依赖盘点

- 搜索 `@McpSampling`、`spec.sampling(...)`、`sampling/createMessage`、`CreateMessageRequest`、`ClientCapabilities.sampling`。
- 记录哪些 Server 功能依赖客户端模型、使用的模型偏好、最大 Token、系统提示、工具循环和审批逻辑。
- 在真实运行中记录 Sampling 调用量和失败率，但不要记录完整 Prompt、模型结果或敏感上下文。

### 2. 把模型调用接口收回 Server

- 在 MCP Server 内注入 Spring AI `ChatClient` 或项目已有的模型网关。
- 将旧 `CreateMessageRequest` 中真正属于业务的输入转换为 Server 内部明确的请求对象，不要让 MCP 协议类型渗透业务层。
- Server 端明确模型、温度、Token 上限、超时、重试和可调用工具；不要机械复制客户端原有默认值。
- 核心业务不应根据“客户端是否支持 Sampling”选择不同语义。迁移期可双轨，但同一业务结果契约必须一致。

### 3. 重建凭据和费用边界

- Server 直连模型后，模型密钥从客户端转移到 Server 侧密钥管理系统或受控模型网关。
- 不把 Provider Token 放进 MCP 参数、`ToolContext`、日志或返回结果。
- 按租户、工具和业务动作建立额度、并发与 Token 预算；客户端原有费用归属不会自动迁移。

### 4. 重建安全门禁

- 原 Sampling 的客户端审批不能简单删除。如果 Server 内部模型可能继续调用写工具、访问敏感资源或产生外发内容，应在 Server 执行层重新建立工具白名单、权限校验和人工审批。
- 从 MCP Client 收到的工具参数、资源内容和用户文本仍是不可信输入；Server 直连模型不会自动消除 Prompt Injection。
- 模型输出仍不能直接作为授权结论或高风险写操作指令。

### 5. 双轨兼容并逐步退场

- 对尚未迁移的 2025-era 对端，可暂时保留 legacy connection 和 `@McpSampling`，但明确结束日期并记录弃用告警。
- 新接入默认走 modern connection 与 Server 直连模型，不再增加新的 Sampling 依赖。
- Spring AI 中 `protocol` 未配置时默认 `LEGACY`，迁移验证不能只看“代码升级成功”，必须检查实际连接协议。
- modern/legacy 可并存适合分批迁移，但不能把同一远端同时配置两份后无差别暴露，避免工具重名、重复调用和费用重复。

### 6. 删除旧通道

- 当调用量清零且所有对端切换后，删除 `@McpSampling`、Sampling handler、相关能力声明和客户端模型凭据。
- 更新威胁模型、成本看板、审计字段和故障手册。
- 通过契约测试证明 legacy Sampling 已不可达，modern 主路径仍能完成业务。

## Java / Spring AI 示例方向

文章可给出一个“工单摘要工具”的前后对比：

### 迁移前

- MCP Server 在处理工具时请求 `sampling/createMessage`；
- MCP Client 用 `@McpSampling` 调用本地 `ChatModel`；
- Server 无法完全控制实际模型、费用和客户端审批体验。

### 迁移后

```java
/**
 * 工单摘要 MCP 工具。
 *
 * <p>模型能力由服务端统一管理，不再依赖客户端 Sampling 能力。
 */
@Component
public class TicketSummaryTool {

    private final ChatClient chatClient;

    public TicketSummaryTool(ChatClient.Builder chatClientBuilder) {
        this.chatClient = chatClientBuilder.build();
    }

    /**
     * 根据已完成权限校验的工单正文生成摘要。
     *
     * @param ticketContent 工单正文
     * @return 工单摘要
     */
    @McpTool(name = "summarize_ticket", description = "生成工单摘要")
    public String summarizeTicket(
            @McpToolParam(description = "工单正文") String ticketContent) {
        return chatClient.prompt()
                .system("你是工单摘要助手，只提取已提供正文中的事实。")
                .user(ticketContent)
                .call()
                .content();
    }
}
```

示例应明确：

- 这是迁移结构演示，不代表可以把任意原文无条件发送给模型；
- 输入长度必须以真实数据库字段、模型上下文和业务边界为准，不能随意给默认长度；
- 生产实现还需在调用前做租户授权、数据最小化、预算校验和 Provider 超时；
- 依赖版本和具体注解包应按项目锁定的 Spring AI 2.1.x 文档核对。

## 适用场景

- 已使用 Spring AI MCP Sampling，需要升级 modern connection；
- MCP Server 的业务逻辑稳定依赖模型能力；
- 需要统一模型路由、费用、超时、内容治理与审计；
- 新建 MCP Server 正在选择模型能力放在 Client 还是 Server。

## 不适用场景与边界

- Server 实际不需要模型，只提供确定性工具：直接删除 Sampling 依赖，不要为了迁移而引入 `ChatClient`。
- 模型必须使用最终用户自带密钥：应先设计明确的凭据代理或用户授权模型网关，不能把用户密钥直接传给 MCP Server 工具参数。
- 仅想向用户补充问题或确认操作：使用 Elicitation/MRTR，而不是 Server 直连模型。
- 长时模型任务：还需结合 MCP Tasks 或应用任务系统，普通同步工具调用不解决持久化和恢复问题。

## 常见误区

1. **规范仍有 Sampling 类型，所以 modern client 一定支持。** Spring AI modern client 明确不支持 Sampling。
2. **弃用等于 2026-07-28 当天立即失效。** 规范提供至少十二个月迁移窗口，2025-era 仍可兼容；但新实现不应继续增加依赖。
3. **MRTR 是 Sampling 的新名字。** MRTR 是多轮输入传递模式；Sampling 本身仍处于弃用状态。
4. **把模型调用搬到 Server 就完成迁移。** 还必须迁移密钥、费用、模型策略、审批、安全、审计与故障处理。
5. **Server 直连模型后不再有 Prompt Injection。** 不可信输入和工具结果仍可能污染模型上下文。
6. **切换 `protocol: MODERN` 就结束。** 需要确认所有 Sampling 业务路径已替代；Spring AI 会对 modern connection 的 `@McpSampling` 发警告且不调用。
7. **兼容窗口可以无限延期。** 弃用窗口是迁移时间，不是长期架构承诺；未来规范版本可以在生命周期规则下移除功能。

## 建议文章结构

1. 背景：旧 Sampling 解决了什么问题；
2. 为什么退场：低采用率、复杂度、安全面和直接替代；
3. 三个容易混淆的概念：deprecated、legacy/modern、MRTR；
4. Spring AI modern client 的明确边界；
5. 迁移目标架构；
6. 六步迁移流程；
7. Java/Spring AI 前后对比；
8. 凭据、费用、审批和安全重建；
9. 兼容窗口与回滚；
10. 常见坑、实践清单和总结。

## 版本与不确定性说明

- 本研究依据 2026-12-10 可访问的 MCP 2026-07-28 规范、SEP-2577 和 Spring AI 2.1.0 官方参考文档。
- “至少十二个月”是规范生命周期下的最低迁移窗口，不应在文章中写成某个未经官方确认的固定删除日期。
- Spring AI modern client 当前明确不支持 Sampling；后续版本行为可能变化，落地前必须核对项目锁定版本文档。
- Spring AI modern server 文档仍能表达 Sampling MRTR 请求，不代表该能力重新成为推荐方案。文章必须以 SEP-2577 的迁移方向为准。

## 主要参考资料

1. MCP 2026-07-28 Changelog：
   https://modelcontextprotocol.io/specification/2026-07-28/changelog
2. SEP-2577：Deprecate Roots, Sampling, and Logging：
   https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/seps/2577-deprecate-roots-sampling-and-logging.md
3. MCP 2026-07-28 Sampling 页面：
   https://modelcontextprotocol.io/specification/2026-07-28/client/sampling
4. MCP 2026-07-28 发布说明：
   https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/blog/content/posts/2026-07-28-spec-ga/index.md
5. Spring AI MCP Client Boot Starter：
   https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html
6. Spring AI MCP Modern Server Boot Starter：
   https://docs.spring.io/spring-ai/reference/api/mcp/mcp-modern-server-boot-starter-docs.html
7. MCP TypeScript SDK 协议时代说明：
   https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/protocol-versions.md
