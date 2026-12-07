# A2A 远端任务访问授权研究笔记

> 调研日期：2026-12-07
> 研究目标：核对 `taskId`、`contextId` 在 A2A 协议中的语义，确认读取、取消、订阅与继续任务时的授权边界，并为 Java/Spring Boot 多租户服务设计可落地的对象级授权方案。
> 资料范围：A2A 官方规范、A2A Java SDK 官方仓库与安全公告、OWASP 官方资料。本文明确区分“规范/SDK 已提供的事实”和“应用侧工程推导”。

## 一、结论摘要

1. `taskId` 是任务引用，`contextId` 是相关交互的上下文关联标识；它们都不是身份凭据或授权证明。知道一个 ID 只能说明调用方能构造请求，不能说明其有权读取、取消、订阅或继续该任务。
2. A2A 当前开发版规范要求服务端对每个协议操作执行授权，并把任务列表及其他资源限制在已认证调用方的授权边界内；即使请求未给 `contextId` 等过滤条件，也不能返回越界资源。
3. `GetTask`、`CancelTask`、`SubscribeToTask` 和推送配置相关操作都可能暴露或改变具体任务，必须执行对象级授权。规范把不存在和不可访问统一映射为 `TaskNotFoundError`，这有助于避免泄露任务是否存在。
4. 认证与授权是两层控制：先由传输/宿主运行时验证调用者，再根据调用者、租户、任务所有权和操作类型进行授权。认证成功不代表可以操作任意任务。
5. A2A Java SDK 的 `TaskAuthorizationProvider` 可承接任务级授权；但官方安全说明明确指出 SDK 本身不验证凭据，宿主必须先把可信身份放入调用上下文。多租户生产环境还要提供真实的所有权语义。
6. A2A Java SDK `<= 1.2.0.Final` 存在默认放行的任务授权缺陷，官方公告标注修复版本为 `1.3.0.Final`。截至调研时，官方发布页已有 `1.5.0.Final`；文章示例不应把旧版行为当作当前默认，也不应只靠升级替代业务侧所有权实现。

## 二、A2A 规范事实

### 2.1 每个操作都需要授权范围控制

A2A 开发版规范的安全章节要求：

- 服务端必须对每个 A2A 协议操作执行授权检查；
- 结果必须限制在调用方获准访问的边界内；
- 即使调用方没有提供 `contextId` 或其他过滤参数，服务端仍必须执行授权范围过滤；
- 授权模型由 Agent 自己定义，可以基于用户身份等信息。

来源：[A2A Protocol Dev Specification - Security Considerations](https://a2a-protocol.org/dev/specification/#13-security-considerations)

这直接否定了“拥有 taskId/contextId 就等于拥有任务”的实现方式。协议把授权模型留给实现方，但没有允许实现方跳过授权。

### 2.2 读取、取消、订阅都可能针对同一个 taskId

A2A 规范定义了以下任务操作：

- `GetTask`：读取已有任务及其历史；
- `CancelTask`：尝试取消进行中的任务；
- `SubscribeToTask`：对已有任务建立流式连接，首个事件必须是当前任务，之后接收状态和制品更新；
- 推送通知配置：为具体任务登记异步回调配置。

`CancelTask`、`SubscribeToTask` 和推送配置的错误语义都包含：任务不存在或不可访问时返回 `TaskNotFoundError`。因此，授权失败不应通过不同错误暴露“这个任务确实存在”。

来源：

- [A2A Protocol Specification - Cancel Task](https://github.com/a2aproject/A2A/blob/main/docs/specification.md#315-cancel-task)
- [A2A Protocol Specification - Subscribe to Task](https://github.com/a2aproject/A2A/blob/main/docs/specification.md#316-subscribe-to-task)
- [A2A Protocol Latest Specification - TaskNotFoundError](https://a2a-protocol.org/latest/specification/)

### 2.3 contextId 是上下文关联，不是权限边界

规范说明同一 `contextId` 下创建的新任务可以继承前序交互的上下文，Agent 应利用共享 `contextId` 生成相关响应。这是会话/上下文连续性语义，不是授权声明。

工程含义：服务端可以把 `contextId` 作为查询和关联条件，但不能用“contextId 相同”替代调用方、租户和操作权限校验；否则一旦 ID 被日志、链接、通知或响应泄露，攻击者可能横向访问整个上下文。

来源：[A2A Protocol Specification - Context Inheritance](https://github.com/a2aproject/A2A/blob/main/docs/specification.md#34-multi-turn-interactions)

## 三、A2A Java SDK 事实与版本边界

### 3.1 TaskAuthorizationProvider 是授权扩展点，不是认证器

A2A Java SDK 官方安全模型说明：

- 网络输入在宿主运行时完成认证、并由 `TaskAuthorizationProvider` 授权具体操作前都不可信；
- `tasks/get`、`tasks/list`、`tasks/cancel`、`tasks/subscribe` 的 `taskId` 或查询参数均由攻击者控制；
- 读操作和写操作分别需要相应的读取/写入检查；
- SDK 不验证凭据、Token 或证书，`ServerCallContext` 中的用户只是宿主放入的身份载体；
- 自定义所有权实现应在无法确定所有者时拒绝，并以原子方式登记所有权，避免首次写入竞争。

来源：[a2a-java Security Overview](https://github.com/a2aproject/a2a-java/security)

因此 Spring Boot 接入时要明确两段责任：Spring Security/网关完成认证，业务授权组件把可信主体映射为任务所有权，再让 A2A 请求处理器执行对象级检查。

### 3.2 旧版默认放行缺陷已经被修复

官方安全公告 `GHSA-qw47-mcm5-934w` 说明：

- 受影响包：`org.a2aproject.sdk:a2a-java-sdk-server-common`；
- 受影响版本：`<= 1.2.0.Final`；
- 修复版本：`1.3.0.Final`；
- 旧版默认 `InMemoryTaskStore` 对 `taskId` 直接做 Map 查询，缺少所有权校验，可能让调用方读取其他人的任务。

来源：[Fail-open default task authorization in a2a-java](https://github.com/a2aproject/a2a-java/security/advisories/GHSA-qw47-mcm5-934w)

官方发布页截至调研时显示最新正式版为 `1.5.0.Final`。文章可以说明版本事实，但示例最好强调“使用受支持且已修复的版本，并核对项目实际版本”，不要把某个当前版本硬编码为永远最新。

来源：[a2a-java Releases](https://github.com/a2aproject/a2a-java/releases)

## 四、OWASP 对象级授权事实

OWASP 将“接收对象 ID 后未校验当前用户是否可以操作该对象”归类为 Broken Object Level Authorization。每一个接收对象 ID 并对对象执行动作的 API 端点，都应该校验当前主体对该对象和该动作的权限。

OWASP 还明确指出：UUID、随机字符串等难猜 ID 只能降低猜测概率，不能替代对象级访问控制；只要 ID 能通过响应、日志、通知链接或其他渠道泄露，缺少授权检查仍会导致横向越权。

来源：

- [OWASP API1:2023 Broken Object Level Authorization](https://api-security.owasp.org/editions/2023/en/0xa1-broken-object-level-authorization/)
- [OWASP Authorization Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)
- [OWASP Insecure Direct Object Reference Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Insecure_Direct_Object_Reference_Prevention_Cheat_Sheet.html)

## 五、应用侧工程推导（不是协议原生数据模型）

以下设计用于 Java/Spring Boot 多租户实现，属于基于规范约束的工程推导，不是 A2A 协议强制的数据表结构。

### 5.1 服务端权威所有权记录

建议在服务端保存任务授权元数据：

| 字段 | 用途 |
| --- | --- |
| `task_id` | A2A 任务唯一标识 |
| `tenant_id` | 租户隔离边界 |
| `owner_subject` | 创建任务的稳定主体标识 |
| `context_id` | 上下文关联，仅用于关联和附加校验 |
| `created_at` | 审计与生命周期管理 |

可信的 `tenantId`、`subject` 必须来自认证上下文，不能接受模型、消息正文或请求 metadata 自报的值。新建任务时，任务与所有权记录应在同一可靠提交边界内建立；如果框架 SPI 分开调用，则所有权登记至少要使用唯一约束和原子插入。

### 5.2 按“主体 + 租户 + 对象 + 动作”决策

授权函数不应只有 `canAccess(taskId)`，更适合表达为：

```text
authorize(subject, tenantId, taskId, action)
```

其中 `action` 至少区分：

- `READ`：GetTask、SubscribeToTask、读取推送配置；
- `WRITE`：继续已有任务、修改推送配置；
- `CANCEL`：取消任务；
- `LIST`：按授权边界过滤任务集合。

对于共享任务，还可以引入明确的 ACL/角色，而不是把同租户所有用户自动视为等权。

### 5.3 查询时把授权条件下推到数据库

避免先按 `taskId` 查出完整任务，再在内存中判断是否允许。更稳妥的查询条件是：

```sql
SELECT ...
FROM a2a_task
WHERE task_id = :taskId
  AND tenant_id = :tenantId
  AND owner_subject = :subject
```

列表查询同样必须带租户/主体条件，而不是先返回全量后过滤。未命中和无权限均向协议层映射为 `TaskNotFoundError`，内部审计日志可以记录真实拒绝原因，但不能把差异返回给未授权调用方。

### 5.4 长连接不能只在建立时检查一次

`SubscribeToTask` 是持续连接。最小实现必须在订阅建立时校验读取权限；如果系统支持运行中撤权、用户禁用或租户冻结，还应为长连接定义撤权传播机制，例如收到权限版本变化事件后终止订阅。此项是应用侧增强，不是当前规范明确规定的撤权算法。

### 5.5 防止 contextId 扩大授权

继续对话或创建同上下文新任务时，应先验证当前主体有权访问被引用的任务/上下文。不要接受一个已知 `contextId` 后，就自动把该上下文下所有历史任务、制品和消息注入模型。

## 六、建议的 Java 示例边界

文章实现可采用以下简化结构：

1. Spring Security 从已验证 JWT 或网关身份中取得 `tenantId` 与 `subject`；
2. `TaskOwnershipRepository` 仅提供带租户和主体条件的查询；
3. 自定义任务授权提供者把 `READ`、`WRITE`、`CANCEL` 映射为不同检查；
4. 新任务所有权使用数据库唯一键原子登记；
5. 无所有权记录、身份缺失、租户不匹配时一律拒绝；
6. 对外统一返回任务不存在/不可访问，对内记录脱敏审计事件。

示例应避免声称 Spring AI 原生提供 A2A 服务端任务授权；若使用 A2A Java SDK 的具体 SPI，要注明版本并以项目实际 Javadoc 为准。

## 七、必须覆盖的测试

1. 用户 A 创建任务，用户 B 使用 A 的 `taskId` 调用 Get/Cancel/Subscribe，全部拒绝；
2. 同一用户跨租户访问同 `taskId`，拒绝；
3. 知道 `contextId` 但不拥有其中任务，无法列表、继续或加载历史；
4. 随机 UUID 与真实泄露 UUID 的行为一致，均不能绕过授权；
5. 不存在任务与无权限任务对外错误一致；
6. 读取允许但取消不允许的共享角色，动作级授权生效；
7. 所有权记录缺失时失败关闭；
8. 并发创建相同任务 ID 时，所有权不能被后到请求覆盖；
9. 任务列表和分页游标不会带出其他租户的数据；
10. 订阅建立后撤权时，按系统定义终止或阻断后续事件。

## 八、写作时需要保留的不确定性说明

- A2A `dev` 规范可能继续演进；发布文章时应同时链接 `latest`/具体版本规范，避免把开发版细节写成永久不变的结论。
- A2A Java SDK 的类名、SPI 方法和配置项可能随版本变化；示例应标明基于的 SDK 版本，并提醒读者查阅对应版本 Javadoc。
- A2A 协议规定授权结果和安全原则，但不规定项目的租户表、ACL 表或 Spring Security 集成方式；这些应明确标为应用侧设计。
