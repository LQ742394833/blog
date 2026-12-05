# A2A Agent Card 信任与缓存治理研究

## 研究目标

为 Java / Spring Boot 初学者说明：A2A Client 在使用远端 Agent Card 选择技能、认证方式和调用端点前，如何验证卡片来源、限制信任范围，并在卡片更新后及时失效缓存。

本文应与现有《AI Agent A2A 协议入门》区分：已有文章介绍 Agent Card、Task 和交互方式，本次只聚焦“发现到的卡片能否信任、可以缓存多久、扩展卡片如何隔离”。

## 版本边界

- 调研日期：2026-12-05。
- A2A 官方规范页面当前展示 v1.0 结构；官方仓库发布页显示 v1.0.0 于 2026-03-12 发布。
- A2A 协议与 Java SDK仍在活跃演进。文章应锁定“规范语义”，避免承诺尚未从 Java SDK 源码确认的便利 API。
- 官方 Java SDK 发布页当前可见 `a2a-java-sdk-client:1.2.0` 示例，但具体依赖版本应由项目构建时再次核对，文章不把该版本写成长期固定结论。

## 一手资料事实

### 1. Agent Card 是发现契约，不是天然可信输入

- A2A 规范把 Agent Card 定义为 Agent 身份、能力、技能和交互要求的发现入口。
- A2A Java SDK 的 `AgentCard` 是不可变记录，包含 `supportedInterfaces`、`skills`、`securitySchemes`、`securityRequirements` 与可选 `signatures`。
- 官方 Java SDK 安全文档明确说明：客户端侧的 Agent Card 与远端响应属于攻击者可控输入；SDK 会把它们反序列化为固定类型，但不会替应用完成业务信任判断。
- 官方签名示例进一步提醒：卡片的名称、描述、技能描述等内容若直接拼进 LLM Prompt，仍可能成为提示注入载荷。

来源：

- https://a2a-protocol.org/latest/specification/#8-agent-discovery-the-agent-card
- https://github.com/a2aproject/a2a-java/blob/main/spec/src/main/java/org/a2aproject/sdk/spec/AgentCard.java
- https://github.com/a2aproject/a2a-java/blob/main/SECURITY.md
- https://github.com/a2aproject/a2a-samples/blob/main/samples/go/agents/sign-and-verify-agent-card/README.md

### 2. 签名是可选能力，但验证流程有严格规范

- Agent Card 可以使用 JWS 签名；签名前必须按 RFC 8785 JCS 规范化 JSON。
- 验签时要排除 `signatures` 字段、处理默认值、规范化载荷，再使用 `kid` 和 `jku` 指向的公钥或可信密钥库验签。
- 规范建议客户端在信任 Agent Card 前至少验证一个签名；公钥应通过 HTTPS 获取，过期或撤销的密钥不得使用，多签名可用于密钥轮换。
- “签名存在”不等于“信任成立”。应用仍需判断签名密钥是否属于被信任的发布方，并防止任意 `jku` 触发 SSRF 或把攻击者自签密钥当成可信根。后一句属于应用侧安全推导，不是规范自动实现。

来源：

- https://a2a-protocol.org/latest/specification/#84-agent-card-signing
- https://www.rfc-editor.org/rfc/rfc7515
- https://www.rfc-editor.org/rfc/rfc8785

### 3. 缓存必须遵守 HTTP 语义，而不是永久保存

- 规范建议 Agent Card HTTP 端点返回带合适 `max-age` 的 `Cache-Control`，并返回由卡片 `version` 或内容摘要生成的 `ETag`；也可以返回 `Last-Modified`。
- 客户端缓存过期后，应使用 `If-None-Match` 或 `If-Modified-Since` 条件请求，而不是每次下载完整卡片。
- 这意味着 `version` 是业务版本线索，`ETag` 是 HTTP 缓存验证器；两者不应在应用代码中被混为同一个概念。
- 高风险委托前是否强制重新验证卡片，是应用侧风险策略；协议没有替业务决定刷新频率。

来源：

- https://a2a-protocol.org/latest/specification/#86-caching
- https://github.com/a2aproject/A2A/blob/main/docs/topics/agent-discovery.md#caching-considerations
- https://www.rfc-editor.org/rfc/rfc9111

### 4. 扩展 Agent Card 必须绑定认证会话

- 只有公开卡片声明 `capabilities.extendedAgentCard: true` 时，客户端才能请求扩展卡片。
- 客户端必须使用公开卡片声明的安全方案完成认证。
- 服务端可以依据客户端身份或授权级别返回不同扩展内容。
- 客户端取得扩展卡片后，应在当前认证会话期间用它替换缓存的公开卡片，直到卡片版本变化。
- 因不同主体可能拿到不同内容，扩展卡片缓存键至少应包含 Agent、租户/主体、认证上下文与版本；严禁跨用户共用。这一缓存键设计属于应用侧工程推导。

来源：

- https://a2a-protocol.org/latest/specification/#311-get-extended-agent-card
- https://a2a-protocol.org/latest/specification/#133-extended-agent-card-access-control
- https://github.com/a2aproject/A2A/blob/main/docs/topics/agent-discovery.md#securing-agent-cards

### 5. 敏感信息不应塞进公开卡片

- 官方发现指南指出，内部 URL、受限 Agent 和敏感技能描述可能需要保护。
- 建议使用经过认证的扩展卡片、mTLS、网络限制、OAuth 2.0 或注册中心按身份选择性披露。
- 规范强烈建议使用带外动态凭据，不要把静态秘密嵌入 Agent Card。

来源：

- https://github.com/a2aproject/A2A/blob/main/docs/topics/agent-discovery.md#securing-agent-cards

## 推荐文章主线

文章标题建议：

> AI Agent A2A 卡片信任入门：发现了远端 Agent，不等于可以立刻委托

明确工程问题：企业内部 Agent Registry 返回一张远端 Agent Card，Java 客户端若直接采用其中的技能描述、认证方案和调用 URL，可能遭遇卡片篡改、恶意端点、提示注入、过期能力和扩展卡片跨用户泄漏。

建议按以下主线展开：

1. 发现：仅从受控域名、配置或注册中心获取卡片。
2. 传输：HTTPS，限制重定向和响应体大小。
3. 验证：校验 JWS；将 `kid` 映射到受信发布者，不盲信任任意 `jku`。
4. 约束：校验 `supportedInterfaces` 的协议、域名、端口与允许的认证方案。
5. 缓存：保存 `ETag`、`version`、过期时间和验证状态，过期后条件请求。
6. 授权：扩展卡片按认证会话、主体和租户隔离。
7. 使用：卡片文本仍按不可信输入处理，不直接拼入系统 Prompt；高风险能力变更触发人工或策略复核。

## Java 示例边界

建议示例使用 Spring `RestClient` 或 `WebClient` 演示应用侧受控解析，不依赖未经确认的 SDK 便利 API。可定义：

- `TrustedAgentCard`：记录卡片、来源 URI、发布者、签名状态、`ETag`、获取时间和过期时间。
- `AgentCardTrustPolicy`：校验来源域名、接口 URL、允许的传输与签名发布者。
- `AgentCardRepository`：使用条件请求刷新卡片，并按公开卡片与扩展卡片分别建缓存键。

不要在示例中：

- 自行手写 JWS/JCS 密码学实现；应调用成熟 JOSE/JCS 库或官方 SDK 能力。
- 把验签成功等同于远端 Agent 业务可信。
- 自动跟随卡片内任意 URL 或 `jku`。
- 在签名失败、版本倒退或端点越界时回退使用旧卡片继续执行高风险动作。

## 适用与不适用边界

适用：

- 动态发现第三方或跨团队 Agent。
- Agent Card 经注册中心、CDN 或缓存分发。
- 不同用户可以获取不同的扩展技能清单。
- 卡片中的端点和能力会独立升级。

不适用或无需复杂化：

- 同一进程内固定注入、完全不经过网络的本地 Agent，可直接使用构建期配置。
- 仅验证卡片签名不能替代运行时请求认证、任务级授权、工具参数校验和响应内容安全处理。

## 常见误区

1. HTTPS 成功就认为卡片可信：HTTPS 只保护当前连接，不能自动建立发布者业务信任。
2. 有 `signatures` 字段就认为验签成功：字段可能伪造，必须执行完整验证并检查信任根。
3. 信任任意 `jku`：会引入 SSRF 与攻击者自签信任问题。
4. 永久缓存卡片：技能、认证方式和端点变化后仍调用旧契约。
5. 只用 `version` 当缓存键：HTTP 条件请求应使用 `ETag`/`Last-Modified`，业务版本与缓存验证器职责不同。
6. 跨用户共享扩展卡片：可能泄漏只对特定主体开放的技能或内部端点。
7. 验签后把技能描述直接写入系统 Prompt：签名证明来源和完整性，不证明文本对模型无害。

## 主要参考资料

1. A2A Protocol Specification：https://a2a-protocol.org/latest/specification/
2. A2A Agent Discovery Guide：https://github.com/a2aproject/A2A/blob/main/docs/topics/agent-discovery.md
3. A2A Java `AgentCard` 源码：https://github.com/a2aproject/a2a-java/blob/main/spec/src/main/java/org/a2aproject/sdk/spec/AgentCard.java
4. A2A Java Security Policy：https://github.com/a2aproject/a2a-java/blob/main/SECURITY.md
5. A2A 官方 Agent Card 签名示例：https://github.com/a2aproject/a2a-samples/blob/main/samples/go/agents/sign-and-verify-agent-card/README.md
6. RFC 7515 JSON Web Signature：https://www.rfc-editor.org/rfc/rfc7515
7. RFC 8785 JSON Canonicalization Scheme：https://www.rfc-editor.org/rfc/rfc8785
8. RFC 9111 HTTP Caching：https://www.rfc-editor.org/rfc/rfc9111
