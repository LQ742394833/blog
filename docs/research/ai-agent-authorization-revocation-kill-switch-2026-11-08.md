# 2026-11-08 AI Agent 授权撤销与紧急停止调研

## 一、推荐主题

推荐文章标题：

> 《AI Agent 授权撤销入门：权限收回后，怎样让排队中的动作立即失效》

推荐文件名：

`ai-agent-authorization-revocation-kill-switch-for-java-beginners.md`

目标读者是有 Java / Spring Boot 基础、刚开始建设长任务 Agent 的开发者。文章聚焦一个容易被普通接口鉴权掩盖的问题：用户启动 Agent 时有权限，不代表几分钟后执行每一个工具动作时仍有权限。账户冻结、角色调整、OAuth 授权撤销或安全事故处置发生后，已经生成但尚未执行的计划、排队任务和旧审批都必须停止生效。

本站已有“超时与取消”“审批有效期”“运行时能力授权”“目标完整性”等文章，本主题应严格限定为：**权威授权状态发生变化后，如何让长生命周期 Agent 的后续动作及时失效**。它不重复介绍普通取消，也不把审批过期当成授权撤销。

## 二、核心概念边界

| 机制 | 触发者或事实来源 | 主要回答的问题 | 不能替代什么 |
| --- | --- | --- | --- |
| 运行取消 | 用户、调度器、超时策略 | 这个运行是否还应继续 | 不能证明主体权限仍有效 |
| 审批有效期 | 审批策略与审批记录 | 某个已审核动作是否仍在批准窗口内 | 不能证明账号、角色或 OAuth 授权未撤销 |
| 令牌撤销 | OAuth 授权服务器 | 某个令牌或授权是否仍可使用 | 不会自动清除应用队列中的旧动作 |
| 授权撤销 | 身份与策略权威源 | 主体当前是否仍可执行这个动作 | 不等于中断正在进行的远程副作用 |
| 紧急停止 | 安全响应或运营控制面 | 是否立即禁止某类 Agent、租户、工具或全局动作 | 不能回滚已经提交的副作用 |

建议正文把“停止继续执行”与“撤销已经发生的业务结果”分开。前者是授权与控制面问题，后者需要补偿、退款、撤单或人工处置等业务契约。

## 三、一手资料事实与工程推导

### 1. RFC 7009 定义令牌撤销，但允许存在传播窗口

**来源事实：** RFC 7009 为 OAuth 2.0 定义了令牌撤销端点。客户端通过 HTTPS POST 提交待撤销令牌；实现必须支持刷新令牌撤销，并应支持访问令牌撤销。授权服务器撤销令牌后，该令牌不应再被使用。RFC 同时明确指出，分布式实现中可能存在撤销传播延迟，实现应尽量缩短该窗口。

来源：

- [RFC 7009：OAuth 2.0 Token Revocation](https://www.rfc-editor.org/rfc/rfc7009.html)

**工程推导：** “调用撤销端点成功”只是控制面事实。Agent 平台仍需处理：已经进入本地队列的工具动作、缓存过的授权判断、正在运行的工作节点以及已下发给远程工具的调用。令牌撤销不能替代应用内部的动作执行门禁。

### 2. RFC 7662 可查询令牌当前活跃状态，但缓存会形成撤销窗口

**来源事实：** RFC 7662 定义了令牌内省协议。受保护资源可查询令牌的 `active` 状态与授权上下文；一个活跃令牌通常表示它由该授权服务器签发、未过期、未撤销，并适用于当前资源服务器。对于不活跃或调用方无权了解的令牌，规范要求返回 `active: false`，而不是泄露具体失效原因。

**来源事实：** RFC 7662 专门提醒内省结果缓存存在性能与安全权衡：缓存越久，资源服务器依赖过期授权状态的窗口越长；高敏感场景可以不缓存。若响应包含 `exp`，缓存不得超过该时间。

来源：

- [RFC 7662：OAuth 2.0 Token Introspection](https://www.rfc-editor.org/rfc/rfc7662.html)

**工程推导：** 高风险 Agent 工具不能仅在运行启动时内省一次，然后把结果沿用到整个运行结束。应在真正产生副作用前重新核验，或者使用能满足业务撤销时效要求的短缓存与主动失效机制。缓存时长不是通用常量，应由风险等级和最大可接受撤销延迟决定。

### 3. Spring Security 支持用内省满足“每次请求检查撤销”的需求

**来源事实：** Spring Security 的 Opaque Token Resource Server 会调用配置的内省端点，检查响应中的 `active: true`，并把 scope 映射为权限。官方文档明确说明，即使令牌格式是 JWT，也可以选择内省验证；当系统要求在每次请求时向授权服务器确认 JWT 是否已撤销时，可以使用该方式。

来源：

- [Spring Security：OAuth 2.0 Resource Server Opaque Token](https://docs.spring.io/spring-security/reference/servlet/oauth2/resource-server/opaque-token.html)

**来源事实：** Spring Security 的本地 JWT 校验主要验证签名以及 `iss`、`exp`、`nbf` 等声明。仅凭这些本地检查不能自然获知一个尚未过期但已被服务端撤销的 JWT；若需要即时撤销，需要额外状态查询、拒绝列表、版本号或更短令牌周期等设计。

来源：

- [Spring Security：OAuth 2.0 Resource Server JWT](https://docs.spring.io/spring-security/reference/servlet/oauth2/resource-server/jwt.html)

**工程推导：** 文章不应宣称“JWT 无法撤销”，准确表述应是：自包含 JWT 的纯本地校验没有实时查询授权服务器的步骤；即时撤销需要额外机制。是否采用每次内省、短期 JWT 加撤销事件、主体授权版本或组合方案，应根据延迟、可用性与风险权衡。

### 4. Agent 需要独立于令牌的本地执行闸门

**来源事实：** OWASP Agentic AI 安全材料把身份与权限滥用列为重要风险，并建议使用最小权限、短期凭据、隔离执行上下文、通过策略引擎验证工具与身份使用。在事故响应场景中，OWASP 的近期材料也建议撤销可疑 OAuth 授权与会话、轮换凭据，并测试同时撤销凭据和网络访问的停止机制。

来源：

- [OWASP GenAI：Agentic AI Exploit Roundup Q2 2026](https://genai.owasp.org/2026/07/08/genai-and-agentic-ai-exploit-roundup-q2-2026/)
- [OWASP GenAI：Agentic AI Exploit Roundup Q3 2026](https://genai.owasp.org/2026/10/08/genai-and-agentic-ai-exploit-roundup-q3-2026/)

**工程推导：** Agent 平台需要一个不依赖模型判断的本地 `ExecutionGate`。它在模型计划与工具执行之间工作，至少核验：全局紧急停止、租户/主体状态、运行状态、授权版本、工具风险策略和动作审批状态。模型不能通过 Prompt 或工具参数关闭这个闸门。

### 5. 撤销必须作用于“尚未执行的能力”，而不只是入口请求

**工程推导：** 长任务可以在启动时产生多个计划步骤，之后进入延迟队列、重试队列、人工等待或多 Agent 委托。若只在 HTTP 入口鉴权，后续工作节点会在没有最新授权证据的情况下继续执行。可靠边界应是：

1. 运行启动时记录主体、租户和当前 `authorizationVersion`；
2. 每个高风险动作执行前读取最新权威状态；
3. 当前版本与运行快照不一致时，旧计划、旧审批和排队动作全部失效；
4. 重新授权后也不能直接复用旧动作，应重新规划或重新审批；
5. 已经发出的远程写调用不能被简单标记为“已撤销”，需要查询真实业务结果。

这里的 `authorizationVersion` 是推荐的应用层设计，不是 RFC 或 Spring Security 固定字段。可以按主体、租户、授权关系或运行维度维护，具体粒度由业务权限模型决定。

## 四、推荐的状态与数据模型

### 1. 运行状态

建议至少区分：

- `RUNNING`：允许运行继续，但每个动作仍需执行前校验；
- `CANCEL_REQUESTED`：普通取消请求，不再启动新动作；
- `AUTHORIZATION_REVOKED`：权威授权已变化，旧动作不得恢复；
- `EMERGENCY_STOPPED`：安全控制面强制停止，必须由有权人员解除；
- `COMPLETED` / `FAILED`：终态。

不能把所有停止都压成一个 `CANCELLED`。审计时必须能回答：是谁、因为什么事实、在什么时间、以什么范围停止了执行。

### 2. 授权快照

运行记录可保存以下非敏感元数据：

| 字段 | 含义 |
| --- | --- |
| `subjectId` | 权限主体，不保存原始访问令牌 |
| `tenantId` | 租户隔离边界 |
| `authorizationVersion` | 启动时授权版本 |
| `credentialReference` | 服务端凭据引用，而不是密钥值 |
| `approvedActionDigest` | 被审批动作的规范化摘要 |
| `approvalVersion` | 审批对应的授权版本 |
| `revokedAt` | 权威撤销时间 |
| `stopReasonCode` | 结构化停止原因 |

**工程推导：** 访问令牌、刷新令牌和 API Key 不应写入 Agent 状态、Prompt、聊天记忆、工具参数或普通日志。撤销检查应通过可信服务端上下文完成。

### 3. 紧急停止范围

建议支持从窄到宽的停止键：

- 单个运行；
- 单个主体；
- 单个租户；
- 单个工具或工具组；
- 单个模型/连接器；
- 全局停止所有写动作。

**工程推导：** 全局开关应默认拒绝写工具，同时可按业务需要保留只读诊断能力。是否保留读取不是通用结论；事故涉及数据泄露时，读取能力也必须关闭。

## 五、Spring Boot 落地示例方向

文章代码宜展示一个简洁的执行闸门，不要伪造 Spring AI 内置的“撤销 API”。Spring AI 负责工具调用描述与编排，授权撤销是应用层职责。

```java
/**
 * Agent 高风险动作执行闸门。
 *
 * <p>该组件在真正调用外部工具之前核验最新授权状态，
 * 不信任模型生成的权限字段，也不复用运行启动时的旧判断。</p>
 */
@Component
public class AgentExecutionGate {

    private final AuthorizationStateRepository authorizationStateRepository;
    private final EmergencyStopRepository emergencyStopRepository;

    public AgentExecutionGate(AuthorizationStateRepository authorizationStateRepository,
                              EmergencyStopRepository emergencyStopRepository) {
        this.authorizationStateRepository = authorizationStateRepository;
        this.emergencyStopRepository = emergencyStopRepository;
    }

    /**
     * 校验动作是否仍可执行。
     *
     * @param context 服务端建立的运行上下文
     * @param toolName 即将执行的工具名称
     */
    public void check(ActionExecutionContext context, String toolName) {
        // MAIN: 紧急停止优先于运行计划、审批记录和模型判断。
        if (emergencyStopRepository.isStopped(context.getTenantId(), toolName)) {
            throw new AgentAuthorizationRevokedException("当前工具已被安全控制面停止");
        }

        AuthorizationState current = authorizationStateRepository.getRequired(
                context.getTenantId(), context.getSubjectId());

        // MAIN: 授权版本变化后，旧计划和旧审批不得继续使用。
        if (!current.isActive()
                || current.getVersion() != context.getAuthorizationVersion()) {
            throw new AgentAuthorizationRevokedException("运行授权已失效，需要重新发起");
        }

        if (!current.allows(toolName)) {
            throw new AgentAuthorizationRevokedException("当前主体无权执行该工具");
        }
    }
}
```

示例需要说明：

- `ActionExecutionContext` 必须由服务端建立，不能接受模型直接构造；
- `getRequired` 读取失败时应阻止高风险动作，不能返回默认“允许”；
- 版本比较只能发现应用权限状态变化，OAuth 令牌仍应按其协议内省或验证；
- 闸门通过后到远程系统提交之间仍存在竞态，最终资源服务器也必须独立鉴权；
- 对已经开始的调用，Java 线程中断或 Future 取消不等于远端事务回滚。

## 六、撤销事件传播建议

### 来源事实与边界

RFC 7009 允许存在传播延迟，RFC 7662 也明确提醒缓存带来的陈旧窗口。因此文章可以提出事件驱动主动失效，但必须标注为工程方案而非协议保证。

### 工程推导

推荐组合：

1. 身份系统完成账户冻结、角色收回或 OAuth 撤销；
2. 发布包含主体、租户、授权版本和发生时间的撤销事件；
3. Agent 控制面把匹配运行标记为 `AUTHORIZATION_REVOKED`；
4. 工作节点收到事件后停止领取新步骤，并尝试取消本地可取消任务；
5. 每个动作执行前仍查询当前状态，防止事件丢失；
6. 已发出的写调用进入结果查询或对账，不伪造“已停止”；
7. 审计记录撤销传播延迟、阻止的动作和仍在途的调用。

事件只能缩短发现延迟，不能成为唯一正确性来源。消息丢失、重复或乱序时，执行前权威查询仍是最后门禁。

## 七、适用与不适用场景

### 适用场景

- Agent 运行跨越数分钟、数小时或人工审批等待；
- 工具可以发邮件、改工单、创建订单、修改配置或操作代码仓库；
- 企业有账户冻结、离职、权限变更和安全事故响应要求；
- OAuth 授权、连接器凭据或租户策略可能在运行期间变化；
- 多 Agent 委托会让一次授权派生出多个排队动作。

### 不必建设完整控制面的场景

- 单次、短耗时、纯只读问答，且后端请求本身始终实时鉴权；
- 没有持久化运行、队列、重试和外部副作用的本地演示；
- 下游资源服务器已经对每次调用执行权威实时授权，应用不保存任何可脱离请求继续运行的动作。

即使不建设统一紧急停止平台，高风险工具仍应在调用边界重新授权，而不是相信运行启动时的旧权限。

## 八、常见误区

1. **用户登出等于所有 Agent 停止。** 登出可能只清理前端会话，后台运行和连接器凭据仍然存在。
2. **JWT 签名有效等于权限仍有效。** 纯本地校验只证明令牌未被篡改且在声明有效期内，不能天然感知服务端刚发生的撤销。
3. **令牌过期时间足够短就不需要撤销。** “短”仍然形成可用窗口，高风险事故可能无法接受。
4. **审批没有过期就继续执行。** 审批依赖的主体权限已经变化时，旧审批也应失效。
5. **把撤销标记放进 Prompt。** 模型输出不是安全控制面，工具执行器必须独立阻止动作。
6. **只在运行入口鉴权。** 长任务的权限会在运行期间变化，真正产生副作用前必须再校验。
7. **缓存内省结果但不定义最大撤销延迟。** RFC 7662 明确说明缓存会造成使用已撤销令牌的窗口。
8. **停止本地 Future 就声称远程操作已取消。** 远端可能已接收或提交，需要查询业务结果。
9. **紧急停止只关闭模型调用。** 已经排队的工具动作、子 Agent 和连接器也必须纳入停止范围。
10. **恢复后复用旧计划和旧审批。** 重新授权意味着新的安全上下文，应重新规划并按风险重新审批。

## 九、测试与观测建议

### 必测用例

1. 运行启动后冻结账号，确认下一次写工具被阻止；
2. 动作已审批但执行前角色被收回，确认审批随授权版本失效；
3. 撤销事件丢失，确认执行前权威查询仍能阻止动作；
4. 内省缓存未过期但令牌已撤销，量化实际撤销窗口；
5. 工作节点正在执行远程调用时触发紧急停止，确认状态不被错误写成“远端已取消”；
6. 多 Agent 已派生子任务，确认主体或租户级停止能覆盖全部后代运行；
7. 紧急停止解除后，确认旧任务不会自动恢复；
8. 授权服务不可用时，确认高风险写动作失败关闭而不是默认放行。

### 推荐指标

- 从权威撤销到本地运行停止的延迟；
- 撤销后被执行闸门阻止的动作数；
- 撤销发生时仍在途的工具调用数；
- 内省缓存命中率与最大陈旧时长；
- 按主体、租户、工具和原因统计的紧急停止次数；
- 撤销后进入结果未知/对账状态的写调用数；
- 授权服务不可用导致的拒绝数。

指标与日志不得记录访问令牌、刷新令牌、API Key 或完整敏感工具参数。

## 十、建议文章结构

1. 背景：为什么 Agent 的权限生命周期长于一次 HTTP 请求；
2. 小白概念：运行取消、审批过期、令牌撤销、授权撤销和紧急停止；
3. 适用与不适用场景；
4. RFC 7009 / RFC 7662 与 Spring Security 能解决什么；
5. 为什么只在入口鉴权不够；
6. `authorizationVersion` 与 `ExecutionGate` 设计；
7. Spring Boot 代码示例；
8. 撤销事件、主动失效与执行前权威查询；
9. 已在途副作用与对账边界；
10. 常见坑、测试和观测；
11. 实践建议与总结；
12. 参考资料。

## 十一、写作时必须保留的不确定性

- 不同授权服务器对访问令牌撤销、关联令牌撤销和传播延迟的实现不同，应查阅所用产品文档，不能只依据 RFC 推断具体行为。
- `authorizationVersion`、撤销事件格式和紧急停止键是本文建议的应用层模式，不是 OAuth、Spring Security 或 Spring AI 标准字段。
- 是否每次动作都做远程内省取决于风险、延迟和可用性要求；不能给出脱离场景的统一缓存秒数。
- Spring Security 当前官方文档会随版本演进，正文代码应注明以项目实际 Spring Security / Spring Boot 版本为准。
- 紧急停止只能阻止后续动作并尽力取消在途任务，不保证回滚已提交的远程副作用。
- OWASP 事故汇总给出风险映射和处置建议，不等于每个引用事件都属于 Agent 自主攻击；正文引用时应避免扩大原始事件结论。

## 十二、主要参考资料

- [RFC 7009：OAuth 2.0 Token Revocation](https://www.rfc-editor.org/rfc/rfc7009.html)
- [RFC 7662：OAuth 2.0 Token Introspection](https://www.rfc-editor.org/rfc/rfc7662.html)
- [Spring Security：OAuth 2.0 Resource Server Opaque Token](https://docs.spring.io/spring-security/reference/servlet/oauth2/resource-server/opaque-token.html)
- [Spring Security：OAuth 2.0 Resource Server JWT](https://docs.spring.io/spring-security/reference/servlet/oauth2/resource-server/jwt.html)
- [OWASP GenAI：Agentic AI Exploit Roundup Q2 2026](https://genai.owasp.org/2026/07/08/genai-and-agentic-ai-exploit-roundup-q2-2026/)
- [OWASP GenAI：Agentic AI Exploit Roundup Q3 2026](https://genai.owasp.org/2026/10/08/genai-and-agentic-ai-exploit-roundup-q3-2026/)
