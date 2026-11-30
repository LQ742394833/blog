# AI Agent 授权决策缓存失效研究

## 研究目标

为“AI Agent 授权决策缓存失效”文章核对一手资料，并回答：Agent 在多轮运行中缓存一次 `ALLOW` 后，角色、策略、审批或账号状态变化时，怎样避免旧许可继续放行高风险工具。

## 与现有文章的边界

- `ai-agent-authorization-revocation-kill-switch-for-java-beginners.md` 已讲授权版本、紧急停止和每次副作用前复核，重点是“撤销机制与刹车能力”。新文章应只把它作为前置背景，聚焦**为什么授权决策缓存会扩大撤销延迟，以及缓存键、版本和事件失效怎样协同**。
- `ai-agent-runtime-capability-authorization-for-java-beginners.md` 已讲任务级能力授权及动作、资源、有效期、状态。新文章不再设计能力票据，重点讨论能力状态变化后旧 `ALLOW` 缓存怎样失效。
- `ai-agent-policy-as-code-for-java-beginners.md` 已讲 PDP/PEP、策略版本和 OPA。新文章不重复 Rego 或策略建模，聚焦 PEP 为降低 PDP 延迟而加缓存后产生的一致性问题。

结论：主题与现有文章存在关联，但只要围绕“授权决策缓存的一致性协议”展开，具有独立工程问题，不构成重复。

## 已核实的规范与框架事实

### 1. Spring Security 提供决策接口，但不会替应用定义授权缓存一致性

Spring Security 官方文档说明，`AuthorizationManager` 会被请求、方法和消息授权组件调用，负责最终访问控制决策；`authorize` 会拿到 `Authentication` 和受保护对象，`verify` 在否定决策时抛出 `AccessDeniedException`。官方页面没有声明 `AuthorizationManager` 自动缓存决策，也没有提供适用于业务策略版本、审批撤销或资源状态变化的通用失效协议。

因此可确认：文章可以用自定义 `AuthorizationManager` 或工具执行门禁承载 PEP；但 `policyVersion`、`authzVersion`、缓存键和失效事件属于**应用侧工程设计**，不能写成 Spring Security 自带能力。

来源：[Spring Security Authorization Architecture](https://docs.spring.io/spring-security/reference/servlet/authorization/architecture.html)

### 2. OWASP 要求默认拒绝，并在每个请求上验证权限

OWASP Authorization Cheat Sheet 明确建议默认拒绝，并强调权限应在每个请求上正确验证。对 Agent 而言，一次工具调用就是一次新的受保护操作；缓存可以优化验证过程，但不能把“第一次允许”升级为整条 Agent 运行永久允许。

来源：[OWASP Authorization Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)

### 3. Agent 工具执行组件应独立验证精确动作，失败时关闭

OWASP AI Agent Security Cheat Sheet 要求授权在 Agent 上下文之外的执行组件中落实；对高影响动作，应独立验证范围、权限和审批状态，使用短生命周期授权材料，并在策略查询或审批验证失败时 fail closed。该资料还建议记录授权结果、审批标识、执行结果和策略版本等结构化决策元数据。

这些事实支持把缓存放在确定性 PEP/PDP 路径，而不是模型上下文或 Prompt 中；缓存读取失败、版本缺失或无法确认当前状态时，高风险工具应拒绝执行。

来源：[OWASP AI Agent Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/AI_Agent_Security_Cheat_Sheet.html)

### 4. OAuth introspection 能查询 token 当前 active 状态；JWT 本地校验主要依赖令牌自身时间与签名

RFC 7662 定义资源服务器向授权服务器查询 token 当前 active 状态及授权上下文的协议。Spring Security 的 opaque token 文档也明确指出 introspection 在“撤销是需求”时很有用，并描述资源服务器对每个 Bearer 请求查询 introspection endpoint、检查 `active: true` 的流程。

Spring Security 的 JWT 文档则说明本地 JWT 校验会验证签名、`exp`、`nbf` 和 `iss`。由此可以做出谨慎工程推导：自包含 JWT 在过期前不会仅因“角色已从数据库删除”自动失效；若业务要求更短的撤销窗口，需要短生命周期 JWT、在线 introspection、版本复核或其他服务端状态机制。不能把 JWT 签名有效等同于当前业务授权仍有效。

来源：

- [RFC 7662: OAuth 2.0 Token Introspection](https://www.rfc-editor.org/rfc/rfc7662.html)
- [Spring Security OAuth 2.0 Resource Server Opaque Token](https://docs.spring.io/spring-security/reference/servlet/oauth2/resource-server/opaque-token.html)
- [Spring Security OAuth 2.0 Resource Server JWT](https://docs.spring.io/spring-security/reference/servlet/oauth2/resource-server/jwt.html)

## 应用侧工程方案（不是框架或规范的固定要求）

### 1. 缓存对象与缓存键

建议只缓存结构化决策，不缓存“用户已经登录”这类粗粒度布尔值。最小键可包含：

```text
tenantId
+ subjectId
+ runId（若授权与单次运行绑定）
+ toolName / action
+ resourceType + resourceId
+ normalizedArgumentDigest（参数会影响授权时）
+ policyVersion
+ subjectAuthorizationVersion
+ resourceAuthorizationVersion（资源归属或敏感级别会变化时）
```

缓存值至少包含 `outcome`、稳定原因码、决策时间、过期时间、策略版本和授权版本。参数摘要必须来自服务端规范化后的真实执行参数；不能信任模型直接给出的租户、角色或审批字段。

关键推导：若缓存键缺少资源或关键参数，允许访问订单 A 的结果可能错误复用于订单 B；若缺少版本，策略或权限变更后仍可能命中旧 `ALLOW`。

### 2. 版本化键 + 事件失效 + 短 TTL

三种机制解决的问题不同，不能互相替代：

| 机制 | 作用 | 局限 |
| --- | --- | --- |
| 版本化缓存键 | 新请求读取新版本后天然不命中旧决定 | 请求必须先可靠读取当前版本 |
| 撤销/策略变更事件 | 主动删除相关缓存，缩短失效传播时间 | 事件可能延迟、重复或丢失 |
| 短 TTL | 为漏事件提供最终上界 | TTL 内仍可能使用旧决定；TTL 不是立即撤销 |

推荐流程：权限或策略变更时，先原子增加权威版本并提交业务状态，再通过 Outbox 发布失效事件；PEP 每次构造键前读取当前版本。事件删除旧缓存用于加速，TTL 仅作为最后保险。事件消费者必须幂等。

这里的 Outbox、版本字段和 TTL 数值都是应用架构选择，没有任何上述官方资料规定统一实现或固定时长。

### 3. `ALLOW` 与 `DENY` 不应共享盲目的统一 TTL

- 高风险写工具的 `ALLOW` 应很短，或不缓存；权限撤销、审批撤回和资源状态变化都会使旧允许变危险。
- `DENY` 也不能无限缓存，否则刚完成审批或刚授予权限的用户仍被旧拒绝阻断。
- 实际 TTL 应由“最大可接受撤销延迟”、PDP 可用性和流量测量决定，不应在文章中声称某个秒数是行业标准。

### 4. 故障语义

对退款、发布、删除、转账等高风险工具：当前版本读取失败、PDP 超时、缓存内容缺字段、版本无法比较时应拒绝或转人工，不能返回旧 `ALLOW` 作为兜底。纯公开只读工具可以依据业务风险另行设计，但不能把降级策略写成全局默认。

### 5. 可验证的测试矩阵

文章应建议至少覆盖：

1. 相同主体、工具、资源、参数、版本可命中缓存；
2. 资源 ID 或影响授权的参数变化时不得命中；
3. `policyVersion` 增加后旧 `ALLOW` 不得命中；
4. `subjectAuthorizationVersion` 增加后旧 `ALLOW` 不得命中；
5. 失效事件重复消费不报错；
6. 失效事件丢失时，版本键仍阻止旧决定复用；
7. PDP 或版本存储不可用时，高风险工具 fail closed；
8. JWT 尚未过期但服务端授权版本已变化时，工具门禁仍拒绝。

## 适用与不适用边界

适合：多轮或长时间 Agent、高频重复工具调用、外部 PDP 成本明显、多实例部署、权限/审批/策略可能在运行期间变化。

不适合：缓存收益未经测量；单次低频高风险写操作；授权依赖高度动态且无法稳定版本化的事实。在这些情况下，直接查询权威 PDP 通常更简单可靠。

## 建议文章标题

《AI Agent 授权决策缓存失效入门：权限已经撤销，旧 ALLOW 为什么还在生效》

## 文章主线建议

以“采购 Agent 在审批撤回后仍命中 30 分钟 `ALLOW` 缓存并继续下单”为场景，先说明缓存的是决策而不是事实；再用 Java/Spring Boot 示例展示版本化键、`AuthorizationManager` 门禁、撤销事件与短 TTL；最后明确 JWT、缓存和权威授权状态三者的不同生命周期。
