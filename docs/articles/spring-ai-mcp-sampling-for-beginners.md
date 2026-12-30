---
title: Spring AI MCP Sampling 入门：让服务端借用客户端模型，而不是自己保存模型密钥
description: 面向 Java 与 Spring Boot 初学者，讲清 MCP Sampling 的反向调用模型、Spring AI 客户端处理方式，以及权限、模型选择、上下文和安全边界。
date: 2026-08-03
tags:
  - Spring AI
  - MCP
  - Sampling
  - AI Agent
  - 安全治理
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L2-实战
articleType: practice
---

# Spring AI MCP Sampling 入门：让服务端借用客户端模型，而不是自己保存模型密钥

普通 MCP 工具由模型发起调用，Server 执行业务逻辑后返回结果。可有些 Server 自己也需要一次模型推理，例如把检索结果压缩成摘要、判断下一步策略，或者生成一份供用户确认的草稿。

最直接的做法是在 MCP Server 中再配置一套模型密钥，但这会增加密钥分发、模型接入、费用归属和审计的复杂度。MCP **Sampling** 提供了另一条路径：Server 向 Client 发出 `sampling/createMessage` 请求，由 Client 使用自己管理的模型生成，再把结果返回 Server。

> 本文依据 MCP 2025-06-18 规范与当前 Spring AI Reference 编写。截至 2026-08-03，具体 Java 类型签名仍可能随 Spring AI 和 MCP Java SDK 版本调整，落地时应以项目锁定版本的 API 文档为准。

## 一、背景：MCP Server 为什么还会需要模型

假设“代码审查 MCP Server”已经能够读取变更、运行静态检查并获取漏洞报告。它还希望把这些确定性结果整理成一份分级审查意见。

如果不使用 Sampling，通常只能让上层 Client 再次总结，或者让 Server 自己接入模型供应商。前者让 Server 难以封装完整能力，后者要求每个 Server 重复建设模型配置、限流、成本和密钥治理。Sampling 让 Server 表达“我需要一次生成”，同时把真正的模型访问权留在 Client。

```text
Client 调用 MCP Server 工具
        ↓
Server 完成检索、计算等确定性工作
        ↓  sampling/createMessage
Client 审查请求并决定是否允许
        ↓
Client 使用自己管理的模型生成
        ↓  CreateMessageResult
Server 继续业务流程并返回结果
```

关键不是“Server 获得了模型”，而是 **Client 代表用户决定是否提供一次受控的模型调用**。

## 二、核心概念：Sampling 到底是什么

在 MCP 中，Sampling 特指一组 Client 能力：Server 可以请求 Client 创建一条模型消息。

| 信息 | 作用 |
| --- | --- |
| `messages` | 本次生成需要参考的消息 |
| `systemPrompt` | Server 建议使用的系统指令 |
| `modelPreferences` | 对成本、速度、智能程度或模型名称的偏好 |
| `maxTokens` | Server 请求的最大生成 Token 数 |
| `temperature` | 可选的生成随机性参数 |
| `includeContext` | 是否希望 Client 带入 Server 上下文 |

返回结果通常包含角色、生成内容、实际模型与停止原因。

### 1. Server 提的是偏好，不是模型命令

规范允许 Server 提供模型偏好，但 Client 保留最终模型选择权。Server 不能依赖某个供应商特有模型一定可用，也不应把 `modelPreferences` 当成强制路由指令。

### 2. Client 必须先声明能力

支持 Sampling 的 Client 必须在初始化阶段声明：

```json
{
  "capabilities": {
    "sampling": {}
  }
}
```

能力没有协商成功时，Server 不能假设 Client 能处理 `sampling/createMessage`。

### 3. 它与普通工具调用方向相反

| 对比项 | 普通 Tool Calling | MCP Sampling |
| --- | --- | --- |
| 请求方向 | Client 请求 Server | Server 请求 Client |
| 核心资源 | Server 的业务能力 | Client 管理的模型能力 |
| 参数控制 | 工具 Schema 与 Server 校验 | Server 提议，Client 审查和限制 |
| 主要风险 | 工具越权、参数注入 | 额度滥用、提示注入、数据外发 |

## 三、适用场景与不适用场景

### 适用场景

- Server 已完成检索或计算，需要把结构化结果整理成自然语言；
- Server 的多步骤工作流中，某一步确实需要语义判断；
- 希望复用 Client 已有的模型配置、用户权限和费用治理；
- Server 不应接触模型 API Key；
- Client 能记录请求来源、内容和资源边界。

### 不适用场景

- 使用 Java 规则、SQL 或模板就能确定完成的工作；
- Server 必须绑定某个指定模型，换模型就无法正确运行；
- Client 没有声明 Sampling 能力；
- 请求包含密码、令牌或不应发送给模型的敏感数据；
- Server 想无限循环调用模型，直到得到“满意答案”；
- 任务必须由 Server 承担固定模型版本、可重复性和合规责任。

## 四、工程落地：把控制权留在 Client

| 层次 | 职责 |
| --- | --- |
| MCP Server | 只在必要步骤请求生成，设置明确消息与资源上限 |
| Sampling 策略层 | 校验 Server、用户权限、Token 上限与内容边界 |
| Spring AI 模型层 | 调用 Client 已配置的 `ChatModel` 或 `ChatClient` |
| 审计与交互层 | 记录来源、决定、实际模型、耗时与用量 |

主流程应该是：

```text
收到 Sampling 请求
  -> 校验 Server 是否在允许名单
  -> 检查用户、租户与会话权限
  -> 限制 maxTokens、超时和并发
  -> 必要时让用户审查
  -> 选择 Client 允许的模型
  -> 调用模型并记录审计信息
```

Server 传入的是不可信的跨进程请求，Client 才是模型访问的安全边界。

## 五、Spring AI 客户端处理示例

Spring AI MCP Client 支持通过客户端定制器注册 `spec.sampling(...)` handler，也支持 `@McpSampling` 注解。下面使用官方文档明确给出的定制入口：

```java
import io.modelcontextprotocol.client.McpClient;
import io.modelcontextprotocol.spec.McpSchema.CreateMessageRequest;
import io.modelcontextprotocol.spec.McpSchema.CreateMessageResult;
import io.modelcontextprotocol.spec.McpSchema.Role;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.mcp.customizer.McpClientCustomizer;
import org.springframework.stereotype.Component;

/**
 * MCP Sampling 客户端配置。
 *
 * <p>负责接收 MCP Server 的模型生成请求，并在客户端权限边界内调用 Spring AI。
 * 核心协作对象是 MCP Client、Sampling 访问策略与客户端托管的 ChatClient。</p>
 */
@Component
public class McpSamplingCustomizer
        implements McpClientCustomizer<McpClient.SyncSpec> {

    private static final String CLIENT_MODEL_NAME = "客户端受管模型";

    private final ChatClient chatClient;
    private final SamplingAccessPolicy samplingAccessPolicy;

    /**
     * 创建 MCP Sampling 客户端配置。
     *
     * @param chatClient 客户端统一管理的模型调用入口
     * @param samplingAccessPolicy Sampling 请求访问策略
     */
    public McpSamplingCustomizer(ChatClient chatClient,
                                 SamplingAccessPolicy samplingAccessPolicy) {
        this.chatClient = chatClient;
        this.samplingAccessPolicy = samplingAccessPolicy;
    }

    /**
     * 为指定 MCP Server 注册 Sampling 处理器。
     *
     * @param serverConfigurationName MCP Server 配置名称
     * @param spec MCP 同步客户端规格
     */
    @Override
    public void customize(String serverConfigurationName, McpClient.SyncSpec spec) {
        spec.sampling((CreateMessageRequest request) -> {
            // MAIN: 模型调用前先执行客户端自己的授权与资源上限校验。
            samplingAccessPolicy.check(serverConfigurationName, request);

            String response = chatClient.prompt()
                    .system(request.systemPrompt())
                    .user(request.messages().toString())
                    .call()
                    .content();

            return CreateMessageResult.builder(
                            Role.ASSISTANT, response, CLIENT_MODEL_NAME)
                    .build();
        });
    }
}
```

示例中的 `SamplingAccessPolicy` 是项目侧业务策略，不是 Spring AI 内置类型：

```java
import io.modelcontextprotocol.spec.McpSchema.CreateMessageRequest;

/**
 * Sampling 访问策略，负责校验 Server 身份、用户权限与单次生成资源边界。
 */
public interface SamplingAccessPolicy {

    /**
     * 检查一次 Sampling 请求是否允许执行。
     *
     * @param serverName 发起请求的 MCP Server 配置名称
     * @param request Server 提交的消息创建请求
     * @throws IllegalStateException 请求违反客户端策略时直接拒绝
     */
    void check(String serverName, CreateMessageRequest request);
}
```

为突出调用链，示例用 `request.messages().toString()` 表示消息适配。真实项目应按 MCP `TextContent`、`ImageContent` 等内容类型显式转换成 Spring AI `Message`，不能依赖 `toString()` 作为生产提示词序列化协议。

`CLIENT_MODEL_NAME` 也只是文章占位标识。生产代码应从实际模型响应元数据中取得模型名称，不能把 Server 的模型偏好伪装成实际使用模型。

## 六、Server 应该怎样表达请求

Server 的请求应小而明确。例如代码审查 Server 只请求 Client 归纳已有检查结果：

```json
{
  "method": "sampling/createMessage",
  "params": {
    "systemPrompt": "你是代码审查助手，只能依据输入的问题列表生成摘要。",
    "messages": [
      {
        "role": "user",
        "content": {
          "type": "text",
          "text": "请按严重级别归纳以下三个静态检查问题……"
        }
      }
    ],
    "modelPreferences": {
      "costPriority": 0.8,
      "speedPriority": 0.6,
      "intelligencePriority": 0.4
    },
    "maxTokens": 500
  }
}
```

这段 JSON 用于说明协议结构，不代表 Client 必须接受这些偏好或使用某个具体模型。

## 七、必须落实的安全边界

### 1. 用户应能审查和拒绝

MCP 规范建议 Client 提供清晰的界面，让用户检查 Sampling 请求，并能修改或拒绝提示内容。后台自动化也要使用预先配置的策略，不能默认全部允许。

### 2. Server 输入属于不可信内容

Server 可能把外部网页、仓库文件或上传文档放进消息，其中可能包含提示注入。请求来自已连接的 Server，不代表内容可信。

### 3. 不转发客户端完整上下文

`includeContext` 只是 Server 的请求意图，Client 决定是否以及提供多少上下文。聊天历史、其他 Server 数据、系统提示词和身份信息都不应默认加入。

### 4. 限制单次与累计预算

至少按用户、租户、Server 和会话限制单次 Token、单位时间次数、最大并发、超时与一次工具调用允许的 Sampling 轮数。只设置 `maxTokens` 不够，因为 Server 可以连续发起很多次小请求。

### 5. 防止递归调用

如果 Sampling 使用的模型又调用同一个 MCP Server，就可能形成“Server 请求 Sampling -> 模型调用 Server -> Server 再请求 Sampling”的递归。应设置最大轮数、调用深度和统一截止时间，到达边界时明确失败。

### 6. 审计实际执行结果

至少记录 Server 标识、用户或租户、是否获批、实际模型、用量、耗时和终止原因。提示正文可能包含敏感信息，不应默认完整落日志。

## 八、常见坑

### 坑 1：把模型偏好当成强制模型名称

Client 保留模型控制权。Server 若必须绑定某个模型，应该自己管理该依赖，或明确协议兼容要求。

### 坑 2：所有 Server 共用无条件 handler

不同 Server 的可信等级不同，至少按配置名称应用白名单、权限和预算策略。

### 坑 3：直接透传 `systemPrompt`

Server 指令不是 Client 的最高级系统策略。客户端应保留自己的安全指令，并限制 Server 能影响的提示范围。

### 坑 4：返回模型名与实际执行不一致

模型字段应反映实际执行情况，否则会破坏审计、成本分析和问题复现。

### 坑 5：只限制单次 Token，不限制循环

很多次小调用也会造成额度风险，必须同时限制累计次数、总 Token 和总时长。

### 坑 6：把 Sampling 当成免费模型代理

模型费用仍由 Client 一侧承担，费用归属、租户配额和拒绝策略必须提前明确。

### 坑 7：忽略多模态内容适配

项目如果只支持文本，应明确拒绝未支持类型，不能依赖对象字符串化后继续调用。

## 九、实践建议

1. 从“将确定性结果整理成摘要”这类低风险、单轮场景试点。
2. 在连接初始化时确认双方已协商 Sampling 能力。
3. 为每个 Server 建立独立白名单、模型范围和预算。
4. 显式转换 MCP 内容类型与 Spring AI 消息类型。
5. 把用户确认、策略审批和自动拒绝设计成可审计流程。
6. 同时限制单次用量、累计用量、调用深度和截止时间。
7. 返回实际模型和停止原因，不伪造执行元数据。
8. 升级依赖时重新核对 handler、消息类型与能力协商。

建议至少覆盖以下测试：

| 测试场景 | 预期结果 |
| --- | --- |
| 允许名单内的文本摘要请求 | 调用受管模型并返回实际结果 |
| 未授权 Server 发起请求 | 在模型调用前明确拒绝 |
| `maxTokens` 超过客户端上限 | 明确拒绝或要求用户确认 |
| Server 请求完整客户端上下文 | Client 按自身策略忽略或拒绝 |
| 输入包含未支持的多模态内容 | 明确报告不支持，不做字符串兜底 |
| 连续请求超过会话预算 | 停止后续调用并记录原因 |
| 模型再次调用同一 Server | 达到深度边界后终止递归 |
| 用户拒绝 Sampling | 业务动作不继续 |

## 十、总结

MCP Sampling 解决的是“Server 需要模型能力，但模型访问权应留在 Client”的问题。它让 Server 可以封装更完整的智能工作流，又不必持有客户端模型密钥。

Java / Spring Boot 团队需要记住四条边界：

1. Server 发出生成请求，Client 保留批准、修改和拒绝权；
2. 模型偏好不是强制路由，实际模型由 Client 决定；
3. Sampling 请求属于不可信输入，必须经过权限、内容和预算策略；
4. 单次限制之外，还要防止循环、递归和累计额度失控。

先从低风险单轮摘要落地，再补齐用户确认、消息适配、预算、审计和递归控制，才能把 Sampling 变成受控工程能力，而不是新的模型调用后门。

## 参考资料

- [Spring AI Reference：MCP Client Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html)
- [Spring AI API：MCP Client Annotations](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/mcp/annotation/package-summary.html)
- [Model Context Protocol 2025-06-18：Sampling](https://modelcontextprotocol.io/specification/2025-06-18/client/sampling)
- [Model Context Protocol 2025-06-18：Lifecycle](https://modelcontextprotocol.io/specification/2025-06-18/basic/lifecycle)
- [Model Context Protocol：Security Best Practices](https://modelcontextprotocol.io/specification/2025-06-18/basic/security_best_practices)
