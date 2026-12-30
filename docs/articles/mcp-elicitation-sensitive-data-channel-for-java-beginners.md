---
title: MCP Elicitation 敏感信息通道入门：补业务字段走表单，密码和 Token 必须离开 Agent
description: 面向 Java 与 Spring Boot 初学者，讲清 MCP Elicitation 的 Form 与 URL 双通道、敏感信息边界、用户三态决策和多用户身份绑定。
date: 2026-11-20
tags:
  - AI Agent
  - LLM
  - MCP
  - Spring AI
  - Elicitation
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L3-进阶
articleType: deep-dive
---

# MCP Elicitation 敏感信息通道入门：补业务字段走表单，密码和 Token 必须离开 Agent

MCP 工具执行到一半，可能需要用户补充信息：工单标题、期望日期、联系邮箱可以直接填写；密码、API Key、访问令牌和支付凭据却不能沿用同一条数据通道。

MCP `2025-11-25` 规范为 Elicitation 定义了两种模式：

- **Form 模式**：客户端展示结构化表单，提交内容会经过 MCP Client；
- **URL 模式**：用户跳转到外部页面完成敏感交互，提交内容不经过 MCP Client。

本文解决一个具体的 Agent 工程问题：**当 MCP Server 需要用户补信息时，Java 应用怎样先选择安全通道，再决定如何展示界面，而不是让模型或远端服务器随意收集数据。**

## 一、背景：一个输入框为什么不够

假设客服 Agent 调用两个 MCP 工具：

1. 创建工单时缺少“期望处理日期”；
2. 连接第三方系统时缺少“访问令牌”。

如果客户端都弹出普通表单，第二类数据可能进入：

- MCP Client 内存和调试日志；
- Agent 会话记录或检查点；
- 链路追踪与异常信息；
- 模型上下文；
- 中间代理或录屏系统。

问题不在于输入框是否显示成密码样式，而在于**秘密经过了哪些系统**。`<input type="password">` 只能遮住屏幕字符，不能改变后端数据流。

## 二、小白先理解：Elicitation 是什么

Elicitation 是 MCP Server 经由 MCP Client 向真实用户补充取数的协议交互。它不是模型自由生成的一句追问，也不是高风险操作的审批系统。

```text
MCP Server 发现信息不足
        ↓
发起 elicitation/create
        ↓
MCP Client 展示表单或外部链接
        ↓
用户接受、拒绝或取消
        ↓
Server 根据明确结果继续或停止
```

### 1. Form 模式

Server 提供提示和受限 JSON Schema，Client 据此渲染表单。适合少量、结构化、非敏感的业务字段，例如：

- 导出格式；
- 期望完成日期；
- 工单分类；
- 联系邮箱；
- 是否包含附件。

Form 数据会暴露给客户端，因此不适合凭据或支付授权。

### 2. URL 模式

Client 先向用户展示目标地址及来源，取得同意后再打开外部页面。密码、API Key、访问令牌和支付凭据应在受信任页面中直接提交，不穿过 MCP Client。

URL 模式适合：

- 第三方 OAuth 授权；
- 企业单点登录；
- 支付确认；
- 需要专用合规页面的敏感资料收集。

URL 模式减少了秘密经过 Agent 链路的机会，但不会自动保证链接可信。客户端仍要校验协议、域名、重定向和用户归属。

## 三、Form 和 URL 的工程边界

| 判断维度 | Form 模式 | URL 模式 |
| --- | --- | --- |
| 数据是否经过 MCP Client | 是 | 否，客户端只接触跳转地址等控制信息 |
| 适合的数据 | 少量非敏感业务字段 | 密码、Token、支付凭据、第三方授权 |
| 交互结构 | 受限 JSON Schema | 外部受信任页面 |
| 用户控制 | 审阅、修改、接受、拒绝、取消 | 查看目标域名、同意跳转、在外部页面完成 |
| 主要风险 | 过度收集、日志泄漏、串用户 | 钓鱼链接、开放重定向、错误账号绑定 |

一个简单原则是：

> 如果字段能够授权访问、代表身份、完成交易或解锁秘密，就不要让它进入 Form 模式。

## 四、适用场景与不适用场景

### 适合本文方案

- MCP 工具在执行过程中确实需要用户补充信息；
- Java 应用同时接入多个、信任级别不同的 MCP Server；
- Web 应用服务多个用户或租户；
- 需要区分普通业务字段与敏感凭据；
- 需要明确保留接受、拒绝和取消三种决定。

### 不适合使用 Elicitation

- 信息本来就能从可信业务系统读取，不应再次询问用户；
- 只是开放式澄清自然语言意图，模型普通追问已经足够；
- 需要复杂多页表单、附件上传或完整审批流；
- Client 没有声明所需的 Elicitation 能力；
- 无人值守批任务无法获得真实用户决定；
- 想用一次 `accept` 代替权限校验、二次认证或审批。

## 五、Spring Boot 落地：先做字段策略

通道不能由模型根据字段名称临时判断，也不能完全相信远端 Server 的自我声明。应用侧应维护权威策略。

```java
/**
 * Elicitation 数据通道类型。
 *
 * <p>用于区分可经过 MCP Client 的普通表单数据，以及必须在外部可信页面处理的敏感数据。</p>
 */
public enum ElicitationChannel {
    FORM,
    URL
}
```

```java
/**
 * Elicitation 字段策略。
 *
 * <p>策略由应用侧维护，不接受模型或远端 MCP Server 动态放宽；核心协作对象是
 * MCP Elicitation 处理器和用户交互网关。</p>
 *
 * @param fieldName 字段名称
 * @param channel 允许使用的数据通道
 */
public record ElicitationFieldPolicy(
        String fieldName,
        ElicitationChannel channel
) {
}
```

```java
/**
 * 校验 Elicitation 请求是否符合本地数据通道策略。
 *
 * @param requestedFields 远端 Server 请求的字段名集合
 * @param policies 应用侧权威字段策略
 * @param requestedChannel 远端请求使用的通道
 * @throws IllegalStateException 字段未登记或试图让敏感字段经过 Form 通道时抛出
 */
public void validateElicitationChannel(
        Set<String> requestedFields,
        Map<String, ElicitationFieldPolicy> policies,
        ElicitationChannel requestedChannel) {
    for (String fieldName : requestedFields) {
        ElicitationFieldPolicy policy = policies.get(fieldName);

        // MAIN：未知字段默认拒绝，远端请求只能满足本地策略，不能自行降低敏感级别。
        if (policy == null) {
            throw new IllegalStateException("未登记的 Elicitation 字段：" + fieldName);
        }

        // MAIN：必须使用 URL 的敏感字段禁止进入会经过 MCP Client 的 Form 通道。
        if (policy.channel() == ElicitationChannel.URL
                && requestedChannel == ElicitationChannel.FORM) {
            throw new IllegalStateException("敏感字段禁止使用 Form 模式：" + fieldName);
        }
    }
}
```

这段代码刻意不按字段名猜测敏感性，也不提供“未知字段按普通字段处理”的默认值。新增字段必须先进入策略评审，错误配置应尽早暴露。

## 六、客户端交互不能替用户做决定

Spring AI 提供客户端 Elicitation 处理入口，例如注解模块中的 `@McpElicitation`。但框架入口只负责接住协议消息，生产应用仍要自己连接真实用户界面。

处理链至少包含：

```text
收到请求
  -> 验证 Server 来源和已协商能力
  -> 按本地策略选择/核验 Form 或 URL
  -> 绑定当前用户、租户和业务任务
  -> 向正确用户展示来源、用途和字段/域名
  -> 等待明确决定
  -> 原样返回 accept、decline 或 cancel
```

不要让 LLM 自动填写表单，也不要因为字段有默认值就自动返回 `accept`。Elicitation 的核心价值之一就是保留真实用户的知情与选择。

> Spring AI 与 MCP Java SDK 的类型、注解签名和协议支持会随版本演进。本文的策略代码不依赖具体 SDK；接入 `@McpElicitation` 或 URL 模式前，应按项目锁定的 Spring AI 版本核对官方文档，不能混用旧式有状态协议与新式连接 API。

## 七、三态结果必须原样保留

Elicitation 不是一个简单的 `true/false` 对话框。

| 动作 | 用户含义 | 推荐处理 |
| --- | --- | --- |
| `accept` | 明确提交信息或同意跳转 | 校验结果和当前业务状态后继续 |
| `decline` | 明确拒绝本次请求 | 停止相关动作或提供低权限替代方案 |
| `cancel` | 关闭、离开或交互失败，未明确表态 | 进入取消、过期或待处理状态 |

禁止把 `decline`、`cancel` 转换为空对象后继续，也不要在超时后自动选择默认值。缺少必要信息时明确停止，比伪造用户意图安全。

## 八、多用户 Spring Boot 应用的身份绑定

Spring AI 官方文档提醒，某些旧式有状态 MCP 客户端在应用中是共享实例，Server 发起的交互不天然带有 Web 用户归属。只绑定 MCP Session ID 可能导致 A 用户看到 B 用户的补充信息请求。

应用至少要记录：

- 业务任务 ID；
- MCP Server 和连接标识；
- 登录用户与租户；
- Elicitation 请求 ID；
- 请求摘要和通道；
- 状态、创建时间和过期时间；
- 外部授权完成后可安全核验的业务结果标识。

用户提交时，服务端必须按当前认证主体联合查询记录，不能只凭前端传回的请求 ID 或用户 ID。

## 九、URL 模式还要防钓鱼和错误跳转

“秘密不经过 Client”不等于“链接可以直接打开”。客户端应在跳转前执行确定性检查：

1. 只允许 `https`；
2. 按已准入 Server 配置允许的域名核验目标地址；
3. 禁止用户名密码嵌入 URL；
4. 显示规范化后的真实目标域名；
5. 重定向后仍要重新检查目标；
6. 禁止自动打开本地、回环和内网管理地址；
7. 使用一次性、短时、与用户和任务绑定的关联状态；
8. 完成后由服务端查询授权结果，不把 Token 回传给 Agent。

如果第三方使用 OAuth，MCP Client 到 MCP Server 的鉴权与 MCP Server 访问第三方资源的授权必须分开。不能把 Client 的令牌直接转交第三方，也不能让第三方令牌进入模型上下文。

## 十、前后端长度与 Schema 校验

Form 模式的 `requestedSchema` 可以包含 `minLength`、`maxLength`、格式和枚举等约束。它适合帮助客户端生成控件，但不能代替后端业务校验。

对于最终落库字段：

- MCP Server 必须按数据库字段长度设置 Schema 上限；
- 前端输入框设置等价 `maxlength`，并让用户看到剩余长度；
- Spring Boot DTO 按同一数据库长度添加 `@Size` 等校验；
- 业务服务再次校验权限、状态和业务语义；
- 不允许静默截断、填默认值或吞掉校验异常。

Schema 合法只说明“形状正确”，不说明“这个用户有权提交”或“当前订单允许这样变更”。

## 十一、常见坑

### 1. 把密码框当成安全通道

密码样式只影响显示，数据仍会经过 Client。敏感凭据必须走 URL 模式或既有认证系统。

### 2. 让模型决定字段是否敏感

模型可能误判、被提示注入影响或遇到新字段。敏感度必须由应用侧权威策略决定。

### 3. 自动接受 Server 发来的请求

Handler 自动返回默认值会绕过用户知情与拒绝权，也会让审计记录失真。

### 4. 只校验 Form 的 JSON Schema

Schema 不验证所有权、权限、业务状态和字段真实含义。Server 必须在执行前重新校验。

### 5. 只凭 Session ID 关联用户

共享 Client 或连接复用时可能串用户。应绑定认证主体、租户和业务任务。

### 6. 自动打开任意 URL

恶意 Server 可以把 Elicitation 变成钓鱼入口。必须显示并校验域名，禁止静默跳转。

### 7. 把 `cancel` 当成 `accept`

页面失败、用户离开与明确同意完全不同。三态必须分别存储和处理。

### 8. 把新规范写成所有 Spring AI 版本都已支持

MCP `2025-11-25` 引入 URL 模式，但具体 Spring AI 与 MCP Java SDK 支持取决于项目依赖版本。升级前必须核对官方文档和实际 API。

## 十二、实践建议

1. 先盘点所有需要用户补充的字段，并标记数据敏感度；
2. 普通业务字段才允许 Form，密码、Token、支付凭据固定使用 URL；
3. 未登记字段默认拒绝，不让远端 Server 动态放宽策略；
4. UI 显示 Server 来源、请求目的、字段或真实目标域名；
5. 保留 `accept`、`decline`、`cancel` 三种结果；
6. Client 与 Server 都做 Schema 校验，业务服务再做授权和状态校验；
7. Elicitation 状态绑定用户、租户、任务并设置过期时间；
8. URL 只允许可信 HTTPS 域名，并逐跳复核重定向；
9. 让秘密直接进入目标授权系统，不进入 Prompt、日志和 Trace；
10. 上线前覆盖串用户、恶意 URL、超时、重复提交和版本不兼容测试。

## 十三、总结

MCP Elicitation 的关键不是“多一种弹窗”，而是把用户补充信息分成两条安全边界不同的数据通道：

- **Form** 负责少量、结构化、非敏感的业务字段；
- **URL** 负责密码、Token、支付凭据和第三方授权，让秘密离开 Agent 数据链路。

Java Agent 应在模型之外维护字段策略、用户归属、链接准入和三态结果。记住一句话：**先根据数据敏感度选通道，再谈怎样渲染界面；秘密不该因为工具缺参数，就被送进 Agent。**

## 参考资料

- [Model Context Protocol 2025-11-25：Elicitation](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation)
- [Model Context Protocol 2025-11-25：Authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)
- [Spring AI API：McpElicitation](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/mcp/annotation/McpElicitation.html)
- [Spring AI Reference：MCP Client Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html)
