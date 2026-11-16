# AI Agent 策略即代码研究笔记（2026-11-16）

## 推荐选题

**AI Agent 策略即代码入门：别把工具授权规则散落在 Prompt 和 if-else 中**

推荐文件名：`ai-agent-policy-as-code-for-java-beginners.md`

## 选题去重结论

项目已有文章覆盖工具风险分级、运行时能力授权、审批有效期、职责分离、会话归属、凭据隔离、目标完整性等主题，但尚未单独说明如何把“谁、在什么租户、针对什么资源、以何种参数、在什么审批状态下可以调用哪个工具”建模为可测试、可版本化、可审计的策略决策。本文应聚焦 **策略决策点与工具执行点分离**，避免再次泛讲 RBAC、工具白名单或人工审批。

## 可直接采用的官方事实

### 1. OPA 的职责是策略决策，不是工具执行

OPA 官方将其定义为通用策略引擎：应用把结构化输入交给 OPA，OPA依据策略和数据产生决策。官方文档明确强调把策略决策与策略执行分离。

工程含义：

- Spring Boot 应用仍是策略执行点，负责在真实工具调用前阻断或放行；
- 模型只能提出工具调用意图，不能自己声明角色、租户、审批结果或风险等级；
- OPA 返回 `allow` 不会自动完成 Spring Security 鉴权、业务状态校验、参数校验、幂等、审批或审计。

来源：

- [OPA 官方概览](https://www.openpolicyagent.org/docs)
- [OPA Policy Language](https://www.openpolicyagent.org/docs/policy-language)

### 2. Java 应用可通过 Data API 查询命名策略决策

OPA 官方集成文档给出的通用方式是向 `POST /v1/data/<path>` 发送 JSON，请求体使用 `input` 字段承载结构化输入。路径表示要查询的命名策略决策。官方也建议非 Go 应用把 OPA 作为同主机守护进程或 sidecar，以降低延迟并提高可用性。

适合文章中的 Java 示例：

```json
{
  "input": {
    "subject": {"userId": "u-1001", "roles": ["SUPPORT"]},
    "tenantId": "tenant-a",
    "tool": "refundOrder",
    "resource": {"orderId": "o-9001", "ownerTenantId": "tenant-a"},
    "arguments": {"amount": 120.00},
    "approval": {"approved": true, "scope": "o-9001"}
  }
}
```

输入中的主体、租户、审批事实和可信资源属性必须由服务端构造；不能直接信任模型工具参数或用户消息中的同名字段。

来源：

- [OPA：Integrating with OPA](https://www.openpolicyagent.org/docs/integration)
- [OPA REST API Reference](https://www.openpolicyagent.org/docs/rest-api)

### 3. 默认拒绝需要显式建模

Rego 支持 `default allow := false`。没有命中允许规则时返回拒绝，比“未定义就放行”更适合有副作用工具。文章可用四类结果而不只用布尔值：`ALLOW`、`DENY`、`REQUIRE_APPROVAL`、`REQUIRE_HUMAN_REVIEW`；这是应用层设计，不应误写为 OPA 固有固定枚举。

工程边界：

- 写工具在策略服务超时、响应缺字段或策略版本未知时宜拒绝或转人工，不应静默放行；
- 纯只读、低风险能力是否允许有限降级必须由真实业务明确决定，不能写成通用最佳实践；
- 决策之后、真正执行之前仍需复核关键状态，避免审批对象或业务资源已经变化。

来源：

- [OPA Policy Language：Default Keyword](https://www.openpolicyagent.org/docs/policy-language)

### 4. 策略应当有独立自动化测试

OPA 官方提供 `opa test`，会递归发现名称以 `test_` 开头的规则；官方文档也给出了数据驱动、参数化测试。文章可建议在 CI 中覆盖允许、拒绝、跨租户、越权金额、审批缺失和策略输入缺字段等用例。

来源：

- [OPA Policy Testing](https://www.openpolicyagent.org/docs/policy-testing)

### 5. Bundle 适合分发策略，但更新是最终一致的

OPA 官方 Bundle 文档说明，策略和数据可在不重启的情况下动态加载并立即执行；远程 Bundle 让实例以最终一致方式获得最新策略。Bundle 可签名，OPA 只有在签名验证成功时才激活新 Bundle，否则继续使用原 Bundle并报告失败。

工程含义：

- 每次 Agent 工具决策应记录策略 Bundle revision 或等价策略版本，否则无法解释同一输入为什么在不同时间得到不同结果；
- 多实例升级期间可能短暂使用不同策略版本，高风险变更应设计灰度、状态检查与回滚；
- 签名验证保护策略来源完整性，但不证明策略业务逻辑正确，仍需测试与评审。

来源：

- [OPA Bundles](https://www.openpolicyagent.org/docs/management-bundles)

### 6. 决策日志可审计，但输入可能包含敏感数据

OPA 官方决策日志包含查询路径、输入、结果、时间、Bundle 元数据等，可用于审计和离线调试；启用后，API 决策可带 `decision_id`。官方同时明确指出输入可能含用户名、密码等敏感信息，并提供 `data.system.log.mask` 对日志字段执行删除或替换。

工程含义：

- 记录 `runId`、`toolCallId`、`decisionId`、策略版本、决策结果和稳定原因码；
- 不记录完整 Prompt、密钥、Cookie、身份证号或完整工具参数；
- “有审计日志”不等于“可以无限保留”，还需遵守数据最小化和保留期限。

来源：

- [OPA Decision Logs](https://www.openpolicyagent.org/docs/management-decision-logs)

### 7. Spring Security 仍负责应用内最终授权边界

Spring Security 官方文档说明，`AuthorizationManager` 被请求级、方法级和消息级授权组件调用，并负责最终访问控制决策；方法安全可通过 `@PreAuthorize` 等机制接入。文章应把 OPA 作为细粒度策略来源或外部决策点，而不是替代现有认证与方法级授权。

来源：

- [Spring Security：Authorization Architecture](https://docs.spring.io/spring-security/reference/servlet/authorization/architecture.html)
- [Spring Security：Method Security](https://docs.spring.io/spring-security/reference/servlet/authorization/method-security.html)

## 建议文章场景与主线

场景：客服 Agent 可以查询订单、创建退款申请、执行小额退款。最初规则散落在 Prompt、工具描述、Controller 和 Service 的多个 `if` 中，导致策略无法统一测试，也无法解释线上某次调用为何被放行。

建议主线：

1. 模型输出只是 `ToolIntent`；
2. Spring Boot 从认证上下文、数据库和审批记录构造可信 `PolicyInput`；
3. OPA 或其他策略引擎产生结构化决策；
4. Java 执行器校验决策完整性并在工具调用前执行；
5. 记录策略版本与脱敏决策证据；
6. Rego 策略和 Java 执行器分别测试。

## 适用与不适用边界

适用：

- 工具较多，授权条件横跨角色、租户、资源、金额、环境、审批和时间窗口；
- 多个 Agent 或服务需要复用同一套策略；
- 需要策略独立发布、审计、回滚与自动化测试。

暂不适用：

- 只有一两个简单工具，现有 Spring Security 方法授权已能清晰表达；
- 团队没有策略测试、版本发布和运维能力，引入 sidecar 只会增加故障点；
- 把所有业务校验都搬到 Rego。订单状态机、库存一致性、幂等和事务仍属于领域服务。

## 常见坑

1. 把模型生成的 `tenantId`、`role` 或 `approved=true` 当可信输入。
2. OPA 不可用时对写工具默认放行。
3. 只记录 `allow=true`，不记录策略版本、决策标识和稳定原因码。
4. 只在 Agent 规划阶段鉴权，执行时不重新检查资源状态，产生检查与使用时间差。
5. 把策略引擎当业务规则引擎，迁走订单状态机、事务和幂等约束。
6. Bundle 更新后不做回归测试和灰度，多个实例短暂运行不同规则却无法定位。
7. 决策日志直接保存完整输入，泄露用户数据、Prompt 或工具秘密。

## 需要在正文中明确的不确定性

- 不应写死 OPA 当前版本号；版本和部署镜像标签应在真正部署时查阅官方发布页。
- OPA 是示例实现，不是 AI Agent 的必选组件；同样的“决策点与执行点分离”可以用现有授权服务或自研策略模块实现。
- OPA REST 响应的具体业务结果结构由策略定义。正文示例若使用 `result.allow`、`result.reasonCode`，应说明这是本文自定义决策契约。
- Spring AI 并不会自动把 OPA 接到所有工具执行上；必须在应用的工具执行边界显式集成。
