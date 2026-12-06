# 2026-12-07 AI 技术文章调研：A2A 推送通知安全与幂等接收

## 推荐主题

**推荐标题：**《A2A 推送通知入门：长任务完成后，怎样安全地接住 Agent 回调》

**推荐文件名：**`ai-agent-a2a-push-notification-security-for-java-beginners.md`

**面向读者：**有 Java / Spring Boot 基础，但刚接触 Agent-to-Agent（A2A）协议和异步 Agent 协作的开发者。

**选题理由：**

- 项目已有 A2A 协议概览、Agent Card 信任、任务取消等文章，但尚未单独讲清推送通知的发送方与接收方边界。
- 推送通知适用于持续数分钟、数小时甚至数天的任务，能避免客户端长期维持 SSE 连接；官方文档明确把它定位为断连、移动端、Serverless 和只关心重要状态变化的场景。
- 该功能同时横跨可靠性和安全：协议允许至少一次投递与重试，因此接收端必须幂等；发送端接收客户端提供的 URL，因此必须防 SSRF；回调中还涉及认证凭据、重放、任务归属和敏感信息存储。
- A2A Java SDK 1.3.0.Final 对推送通知新增了 SSRF、CRLF、凭据日志泄漏和单任务配置数量等加固，具有较强的时效性与 Java 落地价值。

## 截至 2026-12-07 的版本结论

- A2A 协议最新正式发布记录为 **1.0.1**（2026-05-26）；协议在请求和 Agent Card 中按 `Major.Minor` 协商，补丁版本不参与兼容性协商。
- A2A Java SDK Releases 页面当前给出的最新版依赖为 **1.3.1.Final**。
- Java SDK **1.3.0.Final** 是本主题的重要安全分界：它加入推送 URL 的 SSRF 安全校验、关闭重定向、拒绝回调头中的 CR/LF、限制单任务推送配置数量，并修复解析失败时记录完整请求体导致凭据泄漏的问题。
- 文章应以 A2A 1.0 数据模型为准，避免沿用 0.3 的旧字段：1.0 已将旧的 `PushNotificationConfig` 合并为 `TaskPushNotificationConfig`，`AuthenticationInfo.schemes` 数组改为单值 `scheme`。
- 官方仓库仍有关于读取配置时暴露凭据、token 语义等 1.1 候选议题；文章不应把当前推送配置的数据模型描述成最终不会变化。

## 核心事实与可写入文章的结论

### 1. 推送通知解决什么问题

- A2A 同时支持 SSE 流式订阅和 HTTP Webhook 推送。SSE 适合低延迟、持续更新，但要求维持连接；推送通知适合长任务、断连场景，以及只关心重要状态变化的客户端。
- Agent 必须在 Agent Card 中声明 `capabilities.pushNotifications: true`，客户端才能使用该能力。
- 客户端可以在首次 `SendMessage` / `SendStreamingMessage` 请求中附带 `TaskPushNotificationConfig`，也可以对已有任务调用 `CreateTaskPushNotificationConfig`。
- 推送配置包含回调 `url`、可选 `token` 和可选 `authentication`。其中 `authentication` 描述 A2A Server 调用客户端 Webhook 时使用的认证方案，不能误解成客户端调用 Agent 本身的认证。

### 2. 回调载荷不是“完整任务快照”的同义词

- Webhook 使用 `application/a2a+json`，载荷是与流式响应相同的 `StreamResponse`，且只包含 `task`、`message`、`statusUpdate`、`artifactUpdate` 之一。
- 官方主题文档建议：客户端验证回调后，通常根据回调中的 `taskId` 再调用 `GetTask` 获取完整、最新的 Task 和 Artifact。
- 因此工程上应把 Webhook 当成“任务发生变化的可信通知”，而不是唯一事实源；本地状态更新应结合任务版本、状态迁移规则或后续 `GetTask` 对账。

### 3. 投递语义决定接收端必须幂等

- 协议要求 Agent 对每个配置至少尝试投递一次，并允许对失败使用指数退避；重复通知可能发生。
- 接收端必须以稳定事件标识或业务幂等键去重。协议载荷未承诺一个统一、全局唯一的事件 ID，因此实现可使用 `配置 ID + taskId + 事件类型 + 状态时间戳/Artifact 版本` 构造幂等键，但必须根据真实载荷可用字段审慎设计。
- 先持久化“收件箱记录”再返回 2xx，可把网络确认与业务处理解耦；业务消费者重复执行时仍需以数据库唯一约束保证幂等。
- 不能先执行昂贵业务再返回 2xx，否则处理超时会触发上游重试；也不能收到请求立即返回 2xx 却完全不落盘，否则进程崩溃会丢通知。

### 4. 发送方必须防 SSRF

- 回调 URL 来自远端客户端，是不可信输入。恶意 URL 可指向环回、RFC 1918 私网、链路本地地址或云元数据服务。
- A2A 规范建议拒绝私网、localhost 和链路本地地址，并在合适场景使用域名允许列表；主题文档还建议域名所有权验证和出口防火墙。
- Java SDK 1.3.0.Final 起只允许 HTTP/HTTPS、阻止私网/环回/链路本地和 IPv4-mapped IPv6 目标，并关闭回调 POST 的重定向跟随，以阻止通过 30x 绕过目的地址校验。
- DNS 解析可能变化，应用层 URL 字符串校验不能替代出口网络策略。文章应建议“SDK 校验 + 域名白名单 + 出口防火墙”分层防护。
- 不需要推送能力的部署可以设置 `a2a.push-notifications.enabled=false`，直接关闭该攻击面。

### 5. 接收方必须验证来源、任务归属并防重放

- Agent 必须按 `TaskPushNotificationConfig.authentication` 在回调请求中携带认证凭据；Webhook 接收端必须严格校验来源。
- 规范建议每个推送配置使用唯一、单一用途的 token，并周期轮换；回调地址应使用 HTTPS。
- 除认证外，接收端必须确认 `taskId` 是本系统创建且仍被当前租户拥有的任务，不能因为 token 正确就接受任意任务状态。
- 官方主题文档明确提出防重放。若认证方案只使用静态 Bearer token，则它本身不能证明请求新鲜度；生产实现应在自定义网关层补充签名时间戳、nonce/事件幂等键、短时窗口，或采用 JWT/HMAC/mTLS 等可验证方案。文章需说明这些属于部署方案，不要误写成 A2A 1.0 统一规定的签名头。
- 接收端应限流，避免 Webhook 洪泛；日志中不得记录 token、Authorization 或完整原始请求体。

### 6. Java SDK 的安全边界

- Java SDK 1.3.0.Final 会拒绝 `token`、认证 `scheme` 与 `credentials` 中的 CR/LF，避免构造回调头时出现 HTTP Header Injection。
- 默认每个任务最多保存 100 个推送配置，超限返回 `InvalidParamsError`；配置上限可调。不要把默认值写成协议规定，它是 Java SDK 的实现默认。
- SDK 1.3.0.Final 修复了 REST 解析失败时记录完整 JSON 请求体导致推送 token 和认证凭据泄漏的问题。
- 多实例部署不能依赖进程内内存存储。Java SDK 提供 JPA `PushNotificationConfigStore` 扩展，用于在负载均衡环境中保存任务生命周期内的配置；官方 README 明确说明它不是跨协议版本的长期归档格式。
- Agent Card 中声明安全方案并不会自动完成运行时鉴权；服务端仍必须在 Spring Security / 网关 / SDK 授权扩展中真正执行认证与任务级授权。

## 建议的文章结构

1. 背景：长任务为什么不应一直挂着 SSE 或轮询。
2. 核心概念：Agent、客户端、`TaskPushNotificationConfig`、Webhook 与 `StreamResponse`。
3. 何时适用：长任务、Serverless、跨网络 Agent；何时不适用：高频 Token 流、低延迟 UI、无法暴露安全回调地址。
4. 一次完整链路：创建任务和推送配置 → Agent 执行 → HTTP POST 回调 → 验证和收件箱落库 → 2xx → 异步消费 → `GetTask` 对账。
5. Spring Boot 接收端示例：Bearer/自定义签名验证、任务归属校验、幂等收件箱与快速确认。
6. A2A Java SDK 发送端配置：1.3.1.Final 依赖、开启/关闭推送、URL 安全策略与多实例存储边界。
7. 常见坑：信任任意 URL、把回调当唯一事实源、没有唯一约束、错误后立即无限重试、日志泄密、混用 0.3 与 1.0 字段。
8. 实践清单与总结。

## Java / Spring Boot 示例方向

### 依赖版本

```xml
<dependency>
    <groupId>org.a2aproject.sdk</groupId>
    <artifactId>a2a-java-sdk-client</artifactId>
    <version>1.3.1.Final</version>
</dependency>
```

文章中应注明：版本来自 2026-12-07 查阅的官方 Releases，读者落地时应再次核对最新版。

### Webhook Controller 主流程

建议示例保持主流程线性，不抽取无业务语义的一次性辅助方法：

1. 读取 `Authorization` 或网关已经验证的调用方身份。
2. 反序列化 A2A `StreamResponse`。
3. 提取 `taskId`，查询本地任务登记表并校验租户归属。
4. 计算事件幂等键，向 `a2a_notification_inbox` 插入；依赖唯一索引处理重复通知。
5. 同一事务内记录待消费状态，提交后立即返回 204。
6. 后台消费者执行 `GetTask`，按合法状态迁移更新本地任务。

建议数据库约束：

```sql
CREATE UNIQUE INDEX uk_a2a_notification_inbox_event
    ON a2a_notification_inbox (agent_id, task_id, event_key);
```

这只是文章示意；真实字段长度必须根据项目数据库表结构决定，不应凭经验写 DTO 的 `@Size`。

### 发送端配置提示

```properties
a2a.push-notifications.enabled=true
```

- 没有业务需求时设为 `false`。
- 不要用该开关替代 URL 白名单、出口网络策略和任务授权。
- 多实例服务应采用共享 `PushNotificationConfigStore`；若使用官方 JPA 扩展，需说明它面向任务生命周期，不是不可变审计归档。

## 适用场景与不适用场景

### 适用

- 报告生成、批量分析、数据同步等分钟级以上长任务。
- 客户端无法持续维持 SSE，或希望由任务状态变化驱动后续流程。
- 跨服务、跨组织的 Agent 协作，双方都有稳定 HTTPS 服务端点与密钥治理能力。

### 不适用

- 需要逐 Token 呈现或亚秒级连续交互的 UI，此时 SSE 更自然。
- 客户端没有公网或双方可达的安全回调入口。
- 无法安全保管回调凭据、无法限制出口网络、无法实现幂等收件箱的系统。
- 只需偶尔查询且任务量很小的内部工具，简单受控轮询可能更容易运维。

## 必须强调的风险边界

- “至少尝试一次”不等于“必达”，达到失败阈值后 Agent 可以停止重试；必须保留 `GetTask` 查询或定时对账通道。
- 返回 2xx 只表示接收成功，不应被解释为下游业务已经处理完成。
- 静态 Bearer token 只能完成持有者认证，不能天然防重放；时间戳和 nonce 需要双方约定或由网关补充。
- `token` 与 `authentication.credentials` 都属于秘密，不能出现在 URL、普通日志、异常堆栈或可回读的管理接口中。
- SDK 1.3.x 的 SSRF 防护不能替代网络出口控制，也不能自动证明某域名属于合法客户。
- 协议 1.0 与旧版 0.3 数据结构不同，不能复制旧教程中的 `schemes` 数组或嵌套 `pushNotificationConfig` 模型。

## 主要参考资料（全部为一手来源）

1. [A2A Protocol Specification（推送通知、投递语义与安全要求）](https://github.com/a2aproject/A2A/blob/main/docs/specification.md)
2. [A2A Streaming and Asynchronous Operations（推送适用场景、载荷与防重放建议）](https://github.com/a2aproject/A2A/blob/main/docs/topics/streaming-and-async.md)
3. [A2A Protocol Releases（1.0.1 发布记录）](https://github.com/a2aproject/A2A/releases)
4. [A2A Protocol Changelog（1.0 的推送数据模型破坏性变更）](https://github.com/a2aproject/A2A/blob/main/CHANGELOG.md)
5. [A2A Protocol Buffer 定义（`TaskPushNotificationConfig` 与 `AuthenticationInfo`）](https://github.com/a2aproject/A2A/blob/main/specification/a2a.proto)
6. [A2A Java SDK Releases（1.3.1.Final 与 1.3.0.Final 变更）](https://github.com/a2aproject/a2a-java/releases)
7. [A2A Java SDK Security Model（SSRF、CRLF、配置上限与凭据日志边界）](https://github.com/a2aproject/a2a-java/blob/main/SECURITY.md)
8. [A2A Java JPA PushNotificationConfigStore README（多实例存储与版本边界）](https://github.com/a2aproject/a2a-java/blob/main/extras/push-notification-config-store-database-jpa/README.md)
9. [A2A Push Notification Security and Semantics Epic（仍未完全定型的凭据回读与 token 语义）](https://github.com/a2aproject/A2A/issues/1988)

## 写作结论

文章主线应是：**Webhook 只是至少一次送达的状态变化通知；发送方把回调 URL 当不可信输入，接收方把回调请求当不可信输入；双方通过 SSRF 防护、认证、防重放、任务归属校验、幂等收件箱和 `GetTask` 对账，把协议能力变成可上线的工程链路。**
