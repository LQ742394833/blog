# AI Agent 多人审批聚合与法定人数门禁研究

## 研究结论

建议文章主题：**AI Agent 多人审批聚合入门：两个人都同意，才允许高风险工具执行**。

本文要解决的工程问题不是“是否需要人工审批”，而是：当退款、批量关单、权限变更等高风险工具要求多人审批时，怎样保证审批人互不重复、规则在审批期间不漂移、并发提交只产生一个最终决议，而且工具只能消费一次已满足法定人数的审批票。

原候选主题“基于旧状态执行写工具的乐观并发控制”不应再写。仓库已有 `docs/articles/ai-agent-stale-observation-protection-for-java-beginners.md`，已经完整覆盖先读后写、版本号、JPA `@Version`、ETag / `If-Match`、冲突后重新读取与重新规划；另有运行状态机文章覆盖 Agent Run 自身的乐观锁。

## 与已有文章的边界

| 已有主题 | 已覆盖内容 | 本文新增边界 |
| --- | --- | --- |
| 职责分离 | 发起人、审批人、执行人不能由同一主体兼任 | 多名审批人的决议如何聚合为一个不可重复消费的最终结果 |
| 审批有效期 | 审批与动作、版本、有效期绑定 | 审批期间法定人数规则如何冻结；到期、拒绝和并发提交如何收敛 |
| Tool Approval / HITL | 单次工具调用暂停并等待人工允许或拒绝 | `N` 人中至少 `K` 人同意、必需角色、任一否决等应用侧协议 |
| 运行状态机 | Agent Run 的合法状态迁移与终态保护 | 审批票、审批人决议和工具执行权之间的原子门禁 |

## 一手资料可以确认的事实

### 1. Spring AI 能在工具执行前暂停，但不替应用实现多人审批协议

Spring AI Tool Calling 官方文档说明：模型返回工具调用请求后，由框架匹配并执行工具。当前文档中的 `@Tool` 支持 `requiresConfirmation`，用于在工具运行前暂停工具循环，让人允许或拒绝；需要外部审批时，也可以关闭自动工具循环，由应用通过 `ToolCallingManager` 掌控每次迭代。`ToolCallingAdvisor` 文档进一步说明，当调用需要确认时，会抛出 `ToolCallConfirmationRequiredException`，并在执行任何调用之前停止本轮循环。

可确认的边界：这些能力提供“暂停点”和“由应用接管执行”的机制。官方文档没有定义多人审批表结构、`K-of-N` 法定人数、必需角色、并发审批决议或一次性消费协议，因此不能写成 Spring AI 已原生提供多人审批聚合。

来源：

- [Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI ToolCallingAdvisor](https://docs.spring.io/spring-ai/reference/api/tools/tool-calling-advisor.html)

### 2. ToolContext 可传可信身份信息，但不能把模型生成的审批身份当作授权依据

Spring AI 官方文档说明，`ToolContext` 可把租户 ID、用户 ID、请求范围等不发送给模型的数据传给工具。工具定义会发送给模型，而 ToolContext 在实际调用工具时直接交给工具方法。

工程含义：审批票 ID、当前认证主体、租户、请求追踪信息可以从服务端可信上下文进入工具执行层。审批人身份必须来自 Spring Security 的 `Authentication` 或等价服务端会话，不应来自模型参数、Prompt 文本或前端可任意改写的字段。

来源：

- [Spring AI Tool Calling：Tool Context](https://docs.spring.io/spring-ai/reference/api/tools.html#_tool_context)

### 3. Spring Security 能做请求或方法级授权组合，但审批票聚合仍是领域逻辑

Spring Security 授权架构说明，`AuthorizationManager` 负责请求、方法或消息调用前后的最终访问控制决策；应用可以自定义管理器。`AuthorizationManagers` 提供 `allOf`、`anyOf` 等组合方式。方法安全可通过方法拦截器和注解保护服务方法。

可确认的边界：这适合验证“当前用户是否有资格审批该类型操作”“执行者是否具备执行权限”等即时授权。它不是一套持久化多人投票引擎，不能替代审批票状态、唯一审批人约束、规则快照和法定人数计算。

版本注意：不同 Spring Security 版本的 API 细节不同，文章示例应以项目锁定版本为准；不要直接把最新 7.x 文档中的新增 API 当成所有项目都可用。

来源：

- [Spring Security Authorization Architecture](https://docs.spring.io/spring-security/reference/servlet/authorization/architecture.html)
- [Spring Security Method Security](https://docs.spring.io/spring-security/reference/servlet/authorization/method-security.html)
- [Spring Security AuthorizationManagers API](https://docs.spring.io/spring-security/reference/api/java/org/springframework/security/authorization/AuthorizationManagers.html)

### 4. “两人规则”是职责分离的动态形式，但具体人数由组织风险策略决定

NIST 的 Separation of Duty 词条说明，职责分离的目标是不让单个用户拥有足以独自滥用系统的权限，并明确将 two-person rule 作为动态职责分离的例子。NIST SP 800-53 Rev. 5.1 的 AC-5 要求识别并记录需要分离的职责，并用访问授权支持这种分离。

可确认的边界：权威资料支持职责分离和两人规则这一安全思想，但不会替具体业务决定“必须 2/2、2/3，还是财务与业务各一人”。阈值、角色组合、拒绝优先级和超时规则必须由业务风险政策定义，不能由模型临时决定。

来源：

- [NIST CSRC：Separation of Duty](https://csrc.nist.gov/glossary/term/separation_of_duty)
- [NIST SP 800-53 Rev. 5.1](https://csrc.nist.gov/pubs/sp/800/53/r5/upd1/final)

### 5. JPA 版本字段可以暴露并发冲突，但不能独自表达法定人数规则

Jakarta Persistence 官方 API 说明，`@Version` 声明实体版本字段，用于发现乐观锁失败并维护乐观事务完整性。规范还说明，合并过期实体时应发现版本不一致并抛出 `OptimisticLockException`。Spring Data JPA 文档建议在服务或 Facade 边界定义事务，使多个 Repository 调用形成一个事务单元。

工程含义：审批票可带 `@Version`，让两个审批请求同时推进同一张票时有一个暴露冲突；也可以使用带期望状态的条件更新。冲突后必须重新读取并重新计算，不能捕获异常后原样重试旧对象。`@Version` 只负责发现竞争，不负责判断审批人是否重复、角色是否满足或 `K-of-N` 是否达成。

来源：

- [Jakarta Persistence `@Version`](https://jakarta.ee/specifications/platform/11/apidocs/jakarta/persistence/version)
- [Jakarta Persistence 规范](https://jakarta.ee/specifications/persistence/3.0/jakarta-persistence-spec-3.0.pdf)
- [Spring Data JPA Transactionality](https://docs.spring.io/spring-data/jpa/reference/jpa/transactions.html)

## 应用侧协议设计（工程推导，不是框架原生能力）

### 审批票必须冻结的内容

创建审批票时保存不可随审批过程漂移的快照：

- `runId`、`toolCallId`、工具名；
- 规范化工具参数摘要，必要时保存受控参数副本；
- 发起人、租户、资源范围；
- 风险等级与审批策略版本；
- `requiredApprovalCount`，以及财务、业务、安全等必需角色集合；
- 创建时间、失效时间；
- 待执行资源的业务版本或 ETag（若动作依赖先前读取）；
- 审批票状态和乐观锁版本。

不要在每次审批时重新查询“当前策略需要几个人”并修改旧票，否则同一张票可能在审批过程中从 2 人规则漂移为 1 人规则。策略变更应让旧票继续按快照完成，或显式作废并新建审批票；选择哪种方式由业务政策决定。

### 建议状态机

`PENDING -> APPROVED | REJECTED | EXPIRED | CANCELLED -> CONSUMED`

- `PENDING`：仍在收集决议；
- `APPROVED`：法定人数和必需角色同时满足；
- `REJECTED`：按策略遇到否决，或已不可能满足人数；
- `EXPIRED`：超过有效期；
- `CANCELLED`：发起任务被取消或目标已变化；
- `CONSUMED`：已由唯一工具执行命令消费。

`APPROVED` 不等于业务动作已经成功，只表示具备一次尝试执行的权利。真实执行结果仍需幂等键、业务版本校验和结果未知对账机制。

### 原子决议流程

1. 从服务端认证上下文取得审批人身份和租户；
2. 在事务中读取审批票并校验仍为 `PENDING`、未过期；
3. 校验审批人资格、发起人与审批人分离，以及同一主体未重复投票；
4. 用数据库唯一约束保证 `(ticket_id, approver_id)` 只能出现一次；
5. 写入不可修改的个人决议；
6. 基于审批票中冻结的策略快照重新聚合人数和必需角色；
7. 满足条件后将票推进到唯一终态；并发冲突时重新读取，而非吞掉异常；
8. 工具执行层只接受服务端审批票 ID，并以条件更新或一次性命令记录把 `APPROVED` 原子推进到 `CONSUMED`；
9. 执行前再次校验当前执行者权限、目标版本和领域不变量。

### 简化数据模型

```text
approval_ticket
- id
- tenant_id
- run_id
- tool_call_id
- tool_name
- argument_digest
- policy_version
- required_approval_count
- required_roles_snapshot
- status
- expires_at
- version

approval_decision
- id
- ticket_id
- approver_id
- approver_role
- decision
- decided_at
- unique(ticket_id, approver_id)
```

审批人数是聚合结果，不建议让模型直接提交 `approvedCount`。若为性能维护冗余计数，也必须由数据库事务内的可信逻辑更新，并以决议明细为审计依据。

## 适用与不适用场景

适合：

- 大额退款、批量删除、权限授予、生产变更等单人误操作代价高的工具；
- 业务明确要求不同角色共同确认的操作；
- 审批需要跨分钟或跨小时等待，且必须审计每个决定的场景。

不适合：

- 公开信息查询、无副作用检索等低风险工具；
- 强实时、低风险且人工等待会破坏业务目标的操作；
- 仅靠多人点击却没有独立身份、职责分离和明确责任的“形式审批”。

## 常见误区

1. 把 `requiresConfirmation` 写成框架已经支持 `K-of-N` 多人审批。
2. 允许模型提供 `approverId`、角色或最终审批状态。
3. 只统计同意次数，不对审批人做唯一约束，导致重复点击满足人数。
4. 每次审批都读取最新阈值，使规则在一张票生命周期内漂移。
5. 在 Java 中先计数再改状态，却没有事务、唯一约束或乐观锁。
6. 达到法定人数后直接调用副作用工具，没有一次性消费门禁。
7. 任一拒绝后仍允许后来同意把票重新变成 `APPROVED`。
8. 把多人审批当作权限校验、参数语义校验、幂等和目标版本校验的替代品。
9. 捕获 `OptimisticLockException` 后原样重试，忽略审批票已进入终态。
10. 把审批意见、完整工具参数或敏感业务数据写入可公开的指标标签。

## 文章实现建议

- 标题建议：《AI Agent 多人审批聚合入门：两个人都同意，才允许高风险工具执行》。
- Java 示例以 `ApprovalTicket`、`ApprovalDecision`、`ApprovalPolicySnapshot` 为核心，使用中文类与方法注释。
- 展示 `@Version`、`@Transactional` 与唯一约束，但明确它们分别解决并发冲突、事务边界和重复审批，不要宣称单一机制解决全部问题。
- Spring AI 示例只负责说明高风险工具进入暂停态以及执行层门禁；多人审批编排用应用服务实现，不虚构不存在的 Spring AI 注解或 Starter。
- 使用稳定错误码区分 `APPROVAL_PENDING`、`APPROVAL_REJECTED`、`APPROVAL_EXPIRED`、`APPROVAL_CONFLICT`、`APPROVAL_ALREADY_CONSUMED`，不要把数据库异常原文交给模型。
- 测试至少覆盖：同一用户重复审批、两人并发同意、同意与拒绝竞争、过期瞬间提交、策略版本变化、批准后重复消费、发起人自批、缺少必需角色。

## 事实与推导总表

| 结论 | 类型 |
| --- | --- |
| Spring AI 可以在工具执行前暂停确认，并允许应用接管工具循环 | 官方事实 |
| ToolContext 中的数据不会发送给模型，可用于向工具传递服务端上下文 | 官方事实 |
| Spring Security 支持方法/请求级授权和授权管理器组合 | 官方事实 |
| NIST 将 two-person rule 作为动态职责分离示例 | 官方事实 |
| JPA `@Version` 用于发现乐观锁失败 | 官方事实 |
| 审批票冻结阈值、角色和策略版本 | 应用侧工程设计 |
| 唯一约束保证同一审批人只能产生一个决议 | 应用侧工程设计 |
| 任一拒绝是否立即终止、采用 2/2 还是 2/3 | 业务风险政策 |
| `APPROVED -> CONSUMED` 一次性门禁 | 应用侧工程设计 |
