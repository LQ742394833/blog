---
title: Spring AI MCP Elicitation 入门：让服务端通过客户端向用户补充提问
description: 面向 Java 与 Spring Boot 初学者，讲清 MCP Elicitation 的交互模型、Spring AI 客户端处理方式，以及补充信息、拒绝、取消与安全边界。
date: 2026-08-01
tags:
  - Spring AI
  - MCP
  - Elicitation
  - 人机协作
  - AI Agent
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L2-实战
articleType: practice
---

# Spring AI MCP Elicitation 入门：让服务端通过客户端向用户补充提问

MCP 工具执行到一半缺少必要信息时，常见做法是直接报错，再让模型临时组织一句追问。这个方案能运行，却把“业务系统需要什么数据”变成了模型的自由发挥：字段可能问不全，拒绝和关闭也难以区分。

MCP 2025-06-18 规范新增了 **Elicitation**：MCP Server 可以通过 MCP Client 向用户请求额外信息，Client 负责展示界面、收集用户决定，再把结构化结果返回 Server。Spring AI 的 MCP Client 文档也提供了 elicitation handler 与 `@McpElicitation` 处理入口。

本文从 Java / Spring Boot 工程视角讲清楚它解决什么问题、如何接入，以及为什么它不能被当成密码输入框或万能审批系统。

> 截至 2026-08-01，MCP 官方规范明确提示：Elicitation 在 2025-06-18 版本中刚引入，设计可能在后续协议版本继续演进。落地前应再次核对所用 Spring AI、MCP SDK 和对端 Client 是否支持该能力。

## 一、背景：工具缺参数时，为什么不能只让模型追问

假设差旅 MCP Server 提供“创建出差申请”工具。用户只说：

```text
帮我申请下周去上海出差。
```

工具真正执行前还需要出发城市、日期、交通方式和成本中心。让模型自由追问会遇到几个问题：

- Server 无法稳定声明本次缺少哪些字段；
- Client 不知道应该展示文本框、数字框还是选项；
- 用户拒绝提供与直接关闭窗口容易被混成同一种失败；
- 模型可能自行补齐成本中心等不应猜测的业务数据；
- 不同 MCP Client 会形成不同的私有交互方式。

Elicitation 把这段交互变成明确的协议消息：Server 发出请求和输入结构，Client 展示 UI，用户作出决定，Server 根据结构化结果继续或停止。

```text
用户调用工具
    ↓
MCP Server 发现缺少必要信息
    ↓  elicitation/create
MCP Client 展示表单并说明请求来源
    ↓
用户接受、拒绝或取消
    ↓  ElicitResult
MCP Server 按确定分支继续处理
```

Server 负责表达业务需要，Client 负责掌控用户交互和数据共享。大模型不必生成表单，Server 也不必绑定某种具体界面。

## 二、小白先理解：Elicitation 到底是什么

可以把 Elicitation 理解为 MCP 中的一次“反向请求”。通常是 Client 请求 Server 调用工具；Elicitation 则是在交互过程中，Server 请求 Client 帮忙向用户收集信息。

| 部分 | 作用 | 典型内容 |
| --- | --- | --- |
| 提示消息 | 告诉用户为什么需要信息 | “创建申请前请选择交通方式” |
| `requestedSchema` | 约束期望返回的数据结构 | 字段名、基本类型、枚举、必填项 |
| 用户动作 | 表达用户如何结束本次交互 | `accept`、`decline`、`cancel` |

### 1. 三种动作不能混用

| 动作 | 含义 | 服务端通常如何处理 |
| --- | --- | --- |
| `accept` | 用户明确提交数据 | 校验内容后继续当前流程 |
| `decline` | 用户明确拒绝请求 | 停止动作或提供替代方案 |
| `cancel` | 用户退出，没有明确同意或拒绝 | 结束等待，是否稍后再问由业务决定 |

如果把三者都转换为 `null` 或“用户未填写”，Server 就无法区分业务拒绝与界面关闭，审计记录也会失真。

### 2. Schema 不是完整表单引擎

2025-06-18 规范中的 `requestedSchema` 只支持受限的 JSON Schema 子集，并限制为由基本类型属性组成的扁平对象。复杂嵌套对象、对象数组等高级结构并不支持。

这意味着一次 Elicitation 应只解决当前步骤缺失的少量信息，不应把整套企业表单系统搬进 MCP 消息。

### 3. Client 必须先声明能力

支持 Elicitation 的 Client 必须在初始化阶段声明 `elicitation` capability。Server 不能假设所有客户端都支持；能力未协商成功时，不应在工具执行中盲目发起请求。

## 三、与模型追问、工具审批有什么区别

| 机制 | 谁决定问题 | 主要用途 | 是否适合高风险审批 |
| --- | --- | --- | --- |
| 模型自然语言追问 | 大模型 | 补充开放式语义、澄清意图 | 不适合单独承担 |
| MCP Elicitation | Server 定义请求，Client 展示 | 收集少量结构化信息或明确用户动作 | 只能作为交互通道 |
| 业务审批系统 | 确定性业务规则与审批流 | 身份核验、权限、会签、审计、状态流转 | 适合 |

“请选择导出格式”适合 Elicitation；“是否批准转账 50 万元”不能因为用户点了 `accept` 就绕过审批系统。Elicitation 能传递选择，但不能证明用户身份、审批权限或业务条件已经满足。

## 四、适用场景与不适用场景

### 适用场景

- 工具执行前缺少少量、明确、可结构化的非敏感信息；
- Server 希望不同 Client 按统一 Schema 展示交互；
- 需要明确区分提交、拒绝和取消；
- 长流程运行到某个节点，需要用户选择下一步；
- 需要由 Client 控制信息展示、编辑和发送时机。

### 不适用场景

- 请求密码、访问令牌、银行卡号等敏感信息；
- 需要复杂嵌套表单、附件上传或多页校验；
- 高风险操作必须走既有审批、签名或二次认证；
- Client 未声明 Elicitation 能力；
- 信息可从可信后端直接取得，不应该再次询问用户；
- 规则完全确定，只需返回普通工具错误。

MCP 规范明确要求 Server **不得**通过 Elicitation 请求敏感信息。即使 Client 能渲染密码框，也不能据此突破协议安全边界。

## 五、工程落地：把责任分成四层

| 层次 | 职责 |
| --- | --- |
| MCP Server | 判断当前业务步骤缺少什么，发起 Elicitation |
| Spring AI MCP Client | 注册 handler，接收请求并连接用户交互通道 |
| Web 前端或桌面端 | 显示来源、原因和字段，允许修改、拒绝、取消 |
| 业务服务 | 重新校验输入、权限和当前状态，再执行业务动作 |

主线是：**Schema 帮助 Client 收集数据，业务服务仍负责最终校验。** 用户提交的数据与模型生成的工具参数一样，进入业务层之前不能被默认信任。

## 六、Spring AI 客户端处理示例

Spring AI 官方 MCP Client 文档展示了通过客户端定制器注册 `spec.elicitation(...)` handler 的方式。下面在这个入口上补充三动作分支；具体 UI 通信可以按项目现有的 WebSocket、SSE 或桌面事件机制实现。

```java
import io.modelcontextprotocol.spec.McpSchema.ElicitRequest;
import io.modelcontextprotocol.spec.McpSchema.ElicitResult;
import io.modelcontextprotocol.client.McpClient;
import org.springframework.ai.mcp.customizer.McpClientCustomizer;
import org.springframework.stereotype.Component;

import java.util.Map;

/**
 * MCP Elicitation 客户端配置。
 *
 * <p>负责把 MCP Server 发来的信息补充请求交给用户交互网关，
 * 核心协作对象是 Spring AI MCP Client 与业务侧用户交互组件。
 */
@Component
public class McpElicitationCustomizer
        implements McpClientCustomizer<McpClient.SyncSpec> {

    private final UserInteractionGateway interactionGateway;

    /**
     * 创建 MCP Elicitation 客户端定制器。
     *
     * @param interactionGateway 用户交互网关，用于展示请求并等待用户决定
     */
    public McpElicitationCustomizer(UserInteractionGateway interactionGateway) {
        this.interactionGateway = interactionGateway;
    }

    /**
     * 为指定 MCP Server 的同步客户端注册 Elicitation 处理器。
     *
     * @param serverConfigurationName MCP Server 配置名称
     * @param spec MCP 同步客户端规格
     */
    @Override
    public void customize(String serverConfigurationName, McpClient.SyncSpec spec) {
        spec.elicitation((ElicitRequest request) -> {
            UserDecision decision = interactionGateway.request(
                    serverConfigurationName, request);

            // MAIN: 三种动作必须原样映射，不能把拒绝和取消伪装成空数据提交。
            if (decision.action() == UserAction.DECLINE) {
                return new ElicitResult(ElicitResult.Action.DECLINE, Map.of());
            }
            if (decision.action() == UserAction.CANCEL) {
                return new ElicitResult(ElicitResult.Action.CANCEL, Map.of());
            }
            return new ElicitResult(ElicitResult.Action.ACCEPT, decision.content());
        });
    }
}
```

> `UserInteractionGateway`、`UserDecision` 和 `UserAction` 是业务侧抽象，不是 Spring AI 内置类型。`ElicitRequest`、`ElicitResult` 及 customizer 的具体包名和签名可能随 Spring AI / MCP Java SDK 版本调整，应以项目实际依赖版本为准。

```java
import io.modelcontextprotocol.spec.McpSchema.ElicitRequest;

import java.util.Map;

/**
 * 用户交互网关，负责连接 MCP Client 与真实用户界面，不负责业务审批。
 */
public interface UserInteractionGateway {

    /**
     * 展示 Elicitation 请求并等待用户决定。
     *
     * @param serverName 发起请求的 MCP Server 名称
     * @param request MCP Elicitation 请求
     * @return 用户明确作出的交互决定
     */
    UserDecision request(String serverName, ElicitRequest request);
}

/**
 * 用户对 Elicitation 请求的决定。
 *
 * @param action 用户动作
 * @param content 用户接受时提交的扁平结构化数据
 */
public record UserDecision(UserAction action, Map<String, Object> content) {
}

/**
 * 用户动作枚举，用于区分接受、拒绝和取消。
 */
public enum UserAction {
    ACCEPT,
    DECLINE,
    CANCEL
}
```

如果项目采用 Spring AI MCP Annotations，也可以关注官方文档列出的 `@McpElicitation`。注解能减少注册样板代码，但不能替代 UI 通道、超时控制、身份绑定和业务校验。

## 七、Web 应用不能直接无限阻塞

官方同步 handler 示例很直观，但真实 Web 应用里，用户可能几十秒后才点击按钮。直接占住请求线程等待，会带来线程耗尽、网关超时和实例重启后状态丢失。

更稳妥的流程是：

1. Client 收到请求后创建交互记录；
2. 记录 `serverName`、请求标识、Schema、状态和过期时间；
3. 通过 WebSocket 或站内通知推送给正确用户；
4. 用户提交后校验记录所有权、状态和 Schema；
5. 唤醒等待中的 MCP 调用，返回对应 `ElicitResult`；
6. 超时、断开或实例重启时进入明确的取消或失败状态。

```text
RECEIVED -> WAITING_USER -> ACCEPTED
                       \-> DECLINED
                       \-> CANCELLED
                       \-> EXPIRED
```

不要在超时后自动构造默认值继续执行。缺少业务必要信息时，让当前工具调用明确失败，通常比伪造用户选择更安全。

## 八、必须落实的安全边界

### 1. 显示来源和用途

Client 应告诉用户是哪一个 MCP Server 在请求信息、为什么需要、将发送哪些字段，不能只弹出没有来源的通用表单。

### 2. 不请求敏感信息

密码、令牌、私钥、完整支付凭据等不应进入 Elicitation。需要认证时，应跳转到 OAuth、企业单点登录或二次认证流程。

### 3. 允许检查、修改、拒绝和取消

规范建议 Client 在发送前允许用户检查和修改内容，并提供清晰的拒绝与取消选项。

### 4. 双方都校验 Schema

Client 校验可以改善体验，Server 仍必须在收到数据后再次校验。跨进程协议不能把客户端校验当成可信边界。

### 5. 限流并设置过期时间

异常 Server 可能连续发起弹窗。Client 应按 Server、用户和会话限制频率，并为每次请求设置过期时间。

### 6. 绑定当前用户和会话

交互记录必须绑定 MCP 会话与登录用户。不能让另一个会话提交相同请求标识，也不能只凭前端传来的用户 ID 判断所有权。

## 九、常见坑

### 坑 1：把 Elicitation 当成模型追问的标准化版本

模型追问适合开放式澄清；Elicitation 由 Server 定义结构化需求。不能把模型临时生成的任意 Schema 无检查地转发给用户。

### 坑 2：点击 `accept` 就执行高风险动作

`accept` 只说明用户提交了本次信息，不代表通过审批、二次认证或权限校验。

### 坑 3：用它收集密码或 Token

这直接违反 MCP Elicitation 的安全要求，凭据应通过专用认证通道处理。

### 坑 4：把复杂表单塞进一个 Schema

当前规范只支持受限、扁平的结构。复杂表单应保留在业务系统里。

### 坑 5：忽略能力协商

Server 必须面对“不支持 Elicitation”的 Client，提前识别能力并明确终止或提供业务允许的替代路径，不能静默填默认值。

### 坑 6：同步等待没有超时和持久化

用户离开页面后，阻塞线程可能一直等待。生产实现需要截止时间、取消传播和状态记录。

### 坑 7：混淆拒绝与取消

拒绝是明确决定，取消只是没有作出决定，两者的提示、审计和后续动作通常不同。

## 十、实践建议

1. 先选一个低风险、字段少的工具试点，例如导出格式选择。
2. 在会话初始化时记录 Client 是否声明 Elicitation 能力。
3. 每次只收集当前步骤必需的少量字段。
4. UI 必须展示 Server 来源、用途、字段和三种动作。
5. Client 与 Server 都按 Schema 校验，业务服务再校验权限和状态。
6. 设置用户绑定、会话绑定、限流、过期时间和审计日志。
7. 对不支持该能力的 Client 明确失败，不返回默认选择。
8. 升级依赖时重新核对 capability、类型签名和协议版本。

建议至少覆盖这些测试：

| 测试场景 | 预期结果 |
| --- | --- |
| 用户提交合法字段 | 返回 `accept` 和经过校验的内容 |
| 用户明确拒绝 | 返回 `decline`，业务动作不执行 |
| 用户关闭窗口 | 返回 `cancel`，不伪装成拒绝或接受 |
| 字段不符合 Schema | 拒绝进入业务服务 |
| 其他用户提交请求标识 | 所有权校验失败 |
| 请求超过截止时间 | 进入过期状态，工具不继续执行 |
| Server 高频请求 | Client 限流并记录来源 |
| Client 未声明能力 | Server 不发起 Elicitation |

## 十一、总结

MCP Elicitation 解决的不是“让 AI 更会聊天”，而是让 MCP Server 在缺少必要信息时，通过 Client 建立一条结构化、可拒绝、可取消的用户交互通道。

Java / Spring Boot 团队需要记住四个边界：

1. Server 表达业务需要，Client 控制用户交互；
2. `accept`、`decline`、`cancel` 是三种不同结果；
3. Schema 只负责结构，业务服务仍负责校验、权限和状态；
4. Elicitation 不用于敏感信息，也不能替代审批与认证系统。

先在低风险、小表单场景验证客户端兼容性，再补齐异步等待、会话绑定、限流、审计与过期控制，才能稳妥接入这项较新的协议能力。

## 参考资料

- [Spring AI Reference：MCP Client Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html)
- [Model Context Protocol 2025-06-18：Elicitation](https://modelcontextprotocol.io/specification/2025-06-18/client/elicitation)
- [Model Context Protocol 2025-06-18：Lifecycle](https://modelcontextprotocol.io/specification/2025-06-18/basic/lifecycle)
- [Model Context Protocol：Security Best Practices](https://modelcontextprotocol.io/specification/2025-06-18/basic/security_best_practices)
