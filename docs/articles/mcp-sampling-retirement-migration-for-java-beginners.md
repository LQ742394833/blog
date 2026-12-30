---
title: MCP Sampling 退场迁移入门：从客户端代调用模型，改为 Server 直连模型
description: 面向 Java 与 Spring Boot 初学者，讲清 MCP Sampling 弃用后的协议边界、Spring AI modern 连接行为，以及模型调用迁移时必须重建的密钥、费用、安全与审计能力。
date: 2026-12-10
tags:
  - AI Agent
  - LLM
  - MCP
  - Spring AI
  - Sampling
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L3-进阶
articleType: deep-dive
---

# MCP Sampling 退场迁移入门：从客户端代调用模型，改为 Server 直连模型

MCP Sampling 曾解决一个很实际的问题：MCP Server 需要模型推理，却不想自己保存模型密钥，于是通过 `sampling/createMessage` 请求 Client 代为调用模型。

但从 MCP `2026-07-28` 规范开始，Sampling 已被正式标记为弃用。官方建议的新方向是：**需要模型能力的 Server 直接集成 LLM Provider API**。对 Java 团队而言，常见落地方式是在 MCP Server 内使用 Spring AI `ChatClient` 或企业模型网关。

> 版本边界：本文依据 2026-12-10 可访问的 MCP `2026-07-28`、SEP-2577 与 Spring AI 2.1 官方资料。弃用不等于立即删除；旧协议仍有迁移窗口，但新实现不应继续建立 Sampling 依赖。具体行为应以项目锁定版本文档为准。

## 一、背景：旧 Sampling 解决了什么问题

假设一个“工单摘要 MCP Server”先读取工单，再请求模型生成摘要。旧架构可以这样运行：

```text
MCP Client / Agent Host
  ├─ 保存模型密钥
  ├─ 接收 sampling/createMessage
  └─ 代表 Server 调用模型
             ↑
        MCP Sampling
             ↑
MCP Server
  └─ 提交消息、Token 上限和模型偏好
```

好处是 Server 不接触模型密钥，还能复用 Client 已有的模型配置。代价也很明显：Client 必须实现审批、模型选择、预算、安全检查，甚至工具循环；Server 又无法完全控制实际模型、费用和故障行为。

SEP-2577 将 Sampling 的低采用率、实现复杂度与安全攻击面列为弃用原因。官方迁移方向不是再发明一个同名替代协议，而是让模型依赖回到真正需要它的 Server。

## 二、先分清三个容易混淆的概念

### 1. Deprecated 不等于当天失效

`2026-07-28` 规范仍保留 Sampling 的类型与能力声明，并提供至少十二个月的迁移窗口。旧实现可以继续互操作，但弃用状态表达的是：

- 新系统不应再采用；
- 现有系统应制定迁移计划；
- 未来规范版本可以按特性生命周期移除；
- 兼容窗口不是永久架构承诺。

不要写死一个未经官方确认的“最终删除日”。迁移结束时间应由团队根据依赖盘点和对端升级计划确定。

### 2. Legacy 与 Modern 是协议行为边界

MCP 2025-era 使用 `initialize` 和会话，能处理真正的 Server-to-Client `sampling/createMessage`。`2026-07-28` modern 协议改为无会话架构，每个请求携带协议版本和能力信息。

Spring AI 允许 legacy 与 modern 连接并存，但两者不能互相通信。更关键的是，Spring AI modern client 明确不支持 Sampling：为 modern connection 声明的 `@McpSampling` 方法不会被调用，启动时会记录警告。

因此，“规范里还能看到 Sampling 类型”不能推出“Spring AI modern client 仍会执行 Sampling”。

### 3. MRTR 不是 Sampling 的新名字

Modern 协议使用 Multi Round-Trip Requests 表达某些多轮输入：Server 返回需要输入，Client 携带响应重试原调用。它解决的是无会话协议下的输入往返问题，不会改变 Sampling 已弃用的状态。

如果目标只是让用户补充字段或确认动作，应使用 Elicitation/MRTR；如果 Server 自己需要模型推理，则迁移方向是 Server 直连模型。

## 三、适用场景与不适用场景

### 适合实施本次迁移

- 已使用 `@McpSampling`，准备接入 Spring AI modern connection；
- MCP Server 的稳定业务能力确实依赖模型推理；
- 希望统一控制模型路由、费用、超时、内容治理和审计；
- 正在新建 MCP Server，需要决定模型能力由谁持有。

### 不适合机械迁移成 `ChatClient`

- 规则、SQL 或模板就能完成：直接删除模型依赖；
- 只是向用户补充问题：使用 Elicitation，而不是调用模型；
- 最终用户必须使用自己的密钥：先设计凭据代理或用户授权的模型网关；
- 模型任务耗时很长：还要结合 MCP Tasks 或应用任务系统；
- Server 只提供确定性 tools/resources/prompts：没有必要因为协议升级而引入模型。

## 四、目标架构：模型责任回到 Server

```text
Agent Host / MCP Client
  └─ 调用 tools、resources、prompts
             ↓
MCP Server（Spring Boot）
  ├─ 业务权限与数据最小化
  ├─ Spring AI ChatClient
  ├─ 模型路由、预算、超时和审计
  └─ Provider 凭据或企业模型网关
             ↓
       LLM Provider API
```

这里有一个重要变化：旧架构中由 Client 承担的责任不会凭空消失。模型调用搬到 Server 后，Server 必须接管凭据、费用、权限、内容安全、限流、审计和故障处理。

## 五、六步完成迁移

### 第一步：盘点真实依赖

在代码中搜索以下标识：

```text
@McpSampling
spec.sampling(
sampling/createMessage
CreateMessageRequest
ClientCapabilities.sampling
```

对每条调用链记录：发起功能、消息来源、模型偏好、Token 上限、审批方式、工具循环、失败处理和费用归属。运行观测只记录调用次数、耗时、状态与脱敏标识，不要为了盘点把完整 Prompt 写入日志。

### 第二步：建立 Server 内部模型接口

不要让 `CreateMessageRequest` 等 MCP 协议类型继续渗透业务层。先定义业务请求，例如“根据已授权工单正文生成事实摘要”，再由 Server 内部的模型服务实现。

这样做能保证未来替换模型供应商、改用企业网关或删除模型时，不必再次改动 MCP 工具契约。

### 第三步：重建密钥与费用边界

模型凭据应保存在 Server 的密钥管理系统或受控模型网关中，不能通过工具参数、`ToolContext`、日志或响应传递。

同时重新确定：

| 边界 | Server 需要明确的策略 |
| --- | --- |
| 费用归属 | 按租户、工具或业务动作计量 |
| 单次上限 | 输入、输出 Token 和最长耗时 |
| 累计上限 | 每个 Run、用户、租户的预算 |
| 并发 | 模型调用隔离与排队策略 |
| 重试 | 只重试可安全重试的错误，避免多层放大 |

### 第四步：重建安全与审批门禁

Server 直连模型不会自动解决 Prompt Injection。来自 MCP Client 的参数、资源正文和工具结果仍是不可信输入。

如果模型输出会驱动写库、发邮件、付款或权限变更，应继续在确定性的 Java 执行层做授权和人工审批。模型只能提出建议，不能代替业务授权结论。

### 第五步：短期双轨兼容

对尚未迁移的 2025-era 对端，可以暂时保留 legacy connection 与 `@McpSampling`，但要设定结束日期并记录弃用告警。新接入统一使用 modern connection 和 Server 直连模型。

Spring AI 未显式设置协议时仍可能使用 legacy。验证迁移时不能只看依赖升级成功，还要确认每个连接实际采用的协议。

### 第六步：删除旧通道

当 Sampling 调用量归零并完成对端切换后，删除 handler、能力声明和 Client 侧专用模型配置。最后更新威胁模型、成本看板、审计字段和故障手册，并用契约测试证明旧通道已不可达。

## 六、Spring AI 落地示例

下面用工单摘要说明迁移后的结构。示例只展示主线；生产环境必须在调用前完成租户授权、数据最小化、预算和超时检查。

```java
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.mcp.annotation.McpTool;
import org.springframework.ai.mcp.annotation.McpToolParam;
import org.springframework.stereotype.Component;

/**
 * 工单摘要工具。
 *
 * <p>适用于 MCP Server 内部生成已授权工单摘要的场景，
 * 核心协作对象是 Spring AI ChatClient 与业务侧工单授权服务。</p>
 */
@Component
public class TicketSummaryTool {

    private final ChatClient chatClient;
    private final TicketAuthorizationService ticketAuthorizationService;
    private final AuthenticatedPrincipalProvider authenticatedPrincipalProvider;

    /**
     * 创建工单摘要工具。
     *
     * @param chatClientBuilder Spring AI 模型客户端构建器
     * @param ticketAuthorizationService 工单授权服务
     * @param authenticatedPrincipalProvider 当前认证主体提供器
     */
    public TicketSummaryTool(ChatClient.Builder chatClientBuilder,
                             TicketAuthorizationService ticketAuthorizationService,
                             AuthenticatedPrincipalProvider authenticatedPrincipalProvider) {
        this.chatClient = chatClientBuilder.build();
        this.ticketAuthorizationService = ticketAuthorizationService;
        this.authenticatedPrincipalProvider = authenticatedPrincipalProvider;
    }

    /**
     * 根据当前主体有权访问的工单正文生成事实摘要。
     *
     * @param ticketId 工单标识
     * @return 仅依据工单正文生成的摘要
     */
    @McpTool(name = "summarize-ticket", description = "生成当前操作人有权访问的工单摘要")
    public String summarizeTicket(
            @McpToolParam(description = "工单标识", required = true) Long ticketId) {
        // MAIN：先由确定性业务代码完成对象级授权，再读取并最小化模型输入。
        Long operatorId = authenticatedPrincipalProvider.currentOperatorId();
        String ticketContent = ticketAuthorizationService
                .loadAuthorizedContent(ticketId, operatorId);

        return chatClient.prompt()
                .system("你是工单摘要助手，只能提取输入正文中的事实，不得补充未提供的信息。")
                .user(ticketContent)
                .call()
                .content();
    }
}
```

示例中的 `operatorId` 由服务端认证主体提供器取得，不会暴露为模型可填写的工具参数。实际 MCP 集成也可从可信 `ToolContext` 注入主体信息。工单正文的长度限制必须依据真实数据库字段、模型上下文和业务规则确定，不能随意写一个经验值或静默截断。

## 七、迁移验证清单

| 验证场景 | 预期结果 |
| --- | --- |
| Modern connection 启动 | 不依赖 `@McpSampling` 完成业务 |
| Legacy 对端仍发 Sampling | 仅在明确兼容名单内处理并记录弃用告警 |
| 未授权用户请求工单摘要 | 模型调用前拒绝 |
| Provider 超时或限流 | 返回明确失败，不切回 Sampling 静默兜底 |
| 租户预算耗尽 | 模型调用前拒绝并记录原因 |
| 输入包含外部指令 | 仍按不可信内容处理，不提升权限 |
| 写操作需要模型建议 | Java 执行层再次授权或进入审批 |
| Sampling 调用量归零 | 删除旧能力声明与 handler |

## 八、常见坑

### 坑 1：把“弃用”理解成“立即不可用”

这会导致仓促切换。正确做法是利用兼容窗口做盘点、双轨验证和分批迁移，但停止新增依赖。

### 坑 2：认为 MRTR 会让 Sampling 重新成为推荐方案

MRTR 只是输入往返机制。SEP-2577 给出的 Sampling 迁移目标仍是 Server 直连模型 Provider。

### 坑 3：只搬一行模型调用

如果没有同时迁移密钥、预算、审批和审计，新架构可能比旧架构更危险、更昂贵。

### 坑 4：默认协议仍是 Legacy 却误以为已经升级

依赖版本升级不代表连接协议自动改变。必须检查 Spring AI 连接配置和实际运行日志。

### 坑 5：用 Client 密钥做临时透传

把用户或 Client 的 Provider Token 放进工具参数只是把密钥风险换了位置。需要用户自带模型能力时，应设计受控凭据代理或授权模型网关。

### 坑 6：为了兼容加入静默兜底

Provider 失败后偷偷切回 Sampling，会让费用、数据边界和审计结果不可预测。迁移期的两条路径必须显式配置、可观测，并保持一致的业务结果契约。

## 九、实践建议

1. 先迁移低风险、单轮、无工具循环的模型调用。
2. 为每个旧 Sampling 入口指定负责人和结束日期。
3. 新功能只允许走 Server 直连模型或企业模型网关。
4. 把模型选择、Token、超时、费用归属写成服务端策略。
5. 权限与审批继续放在确定性执行层，不交给 Prompt。
6. Legacy 与 modern 并存时，避免重复暴露同名工具。
7. 构建连接协议、模型调用和业务结果三层契约测试。
8. 升级 Spring AI 或 MCP Java SDK 前重新核对锁定版本文档。

## 十、总结

Sampling 的退场不是简单的 API 替换，而是模型责任边界的迁移：过去由 MCP Client 代为承担的模型访问，现在需要 MCP Server 自己治理。

Java 团队应记住四点：

1. `2026-07-28` 起 Sampling 已弃用，但兼容窗口仍存在；
2. Spring AI modern client 不会调用 `@McpSampling`；
3. 新实现应由 Server 直连模型，而不是继续扩展旧通道；
4. 迁移必须同时覆盖密钥、费用、安全、审批、审计和故障边界。

先盘点，再双轨，最后删除旧通道。只有把这些配套责任一起迁移，才算真正完成从 Sampling 到 Server 托管模型能力的工程升级。

## 参考资料

- [MCP 2026-07-28 Changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)
- [SEP-2577：Deprecate Roots, Sampling, and Logging](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/seps/2577-deprecate-roots-sampling-and-logging.md)
- [MCP 2026-07-28：Sampling](https://modelcontextprotocol.io/specification/2026-07-28/client/sampling)
- [MCP 2026-07-28 发布说明](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/blog/content/posts/2026-07-28-spec-ga/index.md)
- [Spring AI：MCP Client Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html)
- [Spring AI：MCP Modern Server Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-modern-server-boot-starter-docs.html)
- [MCP TypeScript SDK：Protocol Versions](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/protocol-versions.md)
