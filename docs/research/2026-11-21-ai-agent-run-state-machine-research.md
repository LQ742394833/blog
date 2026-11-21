# AI Agent 运行状态机调研（2026-11-21）

## 调研目标

为面向 Java / Spring Boot 初学者的文章核对一手资料，并回答以下工程问题：

1. 为什么 Agent Run 不能只用一个可随意覆盖的 `status` 字符串？
2. 如何阻止“取消后复活”“终态后继续调用工具”和并发节点互相覆盖状态？
3. Spring AI、Spring 事务与 JPA 乐观锁分别能保证什么，不能保证什么？
4. 一个不过度设计的最小状态机应如何落地？

## 一、官方资料确认的事实

### 1. Spring AI 的工具调用本身是一个循环

Spring AI 官方 Tool Calling 文档说明，`ToolCallingAdvisor` 会把请求发给模型；如果模型返回工具调用，则由 `ToolCallingManager` 执行工具、把工具结果追加到对话，再次请求模型；这一过程重复到模型返回不含工具调用的响应。

这意味着一次 Agent Run 可能跨越多个模型调用和多个工具调用，而不是单个同步方法天然具有的“一次开始、一次结束”。

来源：

- [Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI ToolCallingAdvisor](https://docs.spring.io/spring-ai/reference/api/tools/tool-calling-advisor.html)

### 2. Spring AI 支持暂停确认，但框架不会替应用保存完整运行生命周期

Spring AI 2.1 的 Tool Call Confirmation 文档明确说明：需要人工确认时，工具循环暂停；框架侧不保存等待期间的状态，暂停响应与恢复请求都是普通请求。应用需要保存会话，并负责审批者认证、防重放和暂停是否已经解决等问题。

这直接说明：即使使用框架的人工确认能力，`WAITING_APPROVAL`、`CANCELLED`、`RUNNING` 等业务运行状态及其合法迁移仍需要应用自己持久化和约束。

来源：

- [Spring AI Tool Call Confirmation](https://docs.spring.io/spring-ai/reference/api/tools/tool-call-confirmation.html)

版本说明：Tool Call Confirmation 文档标注该能力自 Spring AI 2.1.0 可用；如果项目仍使用 Spring AI 1.x，不能照搬对应 API，但运行状态机的工程原则不依赖这个版本。

### 3. `ToolContext` 可把可信运行标识传给工具，且不会发送给模型

Spring AI 官方文档说明，`ToolContext` 用于向工具传递租户 ID、用户 ID、请求范围等非模型数据；这些数据不会发送给模型，而是在工具调用时直接交给工具。

因此，应用可以把服务端产生的 `runId`、`tenantId` 作为可信上下文传入工具，并在真正产生副作用前查询运行状态。不能让模型在工具参数里自由声明“当前 Run 仍可执行”。

来源：

- [Spring AI Tool Calling - Tool Context](https://docs.spring.io/spring-ai/reference/api/tools.html#_tool_context)

### 4. Spring AI 可观测性记录工具调用，但它不是状态机

Spring AI 官方文档说明，框架基于 Micrometer Observation 为模型调用与工具调用提供指标和追踪；工具调用 observation 名称为 `spring.ai.tool`，可记录工具名称、执行耗时与追踪上下文。工具参数和结果默认不会导出，以避免敏感数据暴露。

这些观测信号适合监控非法迁移、乐观锁冲突和终态工具拒绝次数，但 Trace 或 Metric 不能替代数据库中的权威运行状态。

来源：

- [Spring AI Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
- [Spring AI Tool Calling - Observability](https://docs.spring.io/spring-ai/reference/api/tools.html#_observability)

### 5. JPA `@Version` 用于检测并发更新冲突

Jakarta Persistence 官方 API 说明，`@Version` 标记实体的版本字段；如果实体从读取到更新期间数据库版本发生变化，更新或删除时会发生乐观锁失败，从而保护乐观事务完整性。

Spring Data JPA 官方文档还说明，可以在 Repository 查询方法上使用 `@Lock` 指定锁模式。对冲突不频繁的 Agent 状态迁移，优先考虑 `@Version` 或带“旧状态 + 版本号”条件的原子更新；只有确有串行化需求时才考虑悲观锁。

来源：

- [Jakarta Persistence `@Version`](https://jakarta.ee/specifications/platform/11/apidocs/jakarta/persistence/version)
- [Jakarta EE Tutorial - Controlling Concurrent Access to Entity Data with Locking](https://jakarta.ee/learn/docs/jakartaee-tutorial/current/persist/persistence-locking/persistence-locking.html)
- [Spring Data JPA - Locking](https://docs.spring.io/spring-data/jpa/reference/jpa/locking.html)

### 6. Spring 本地事务不会跨远程调用传播

Spring Framework 官方事务文档明确说明，Spring 的事务上下文不会跨远程调用传播。声明式事务能管理 JDBC、JPA 等本地资源的事务边界和回滚规则，但不能把模型服务或外部工具调用纳入同一个数据库原子事务。

因此，不应开启数据库事务后一直等待 LLM 或远程工具响应。更稳妥的边界是：

1. 短事务将状态从期望旧状态迁移到新状态并提交；
2. 在事务外执行模型或工具调用；
3. 再用新的短事务、期望旧状态与版本号登记结果。

来源：

- [Spring Framework - Declarative Transaction Management](https://docs.spring.io/spring-framework/reference/data-access/transaction/declarative.html)
- [Spring Framework - Rolling Back a Declarative Transaction](https://docs.spring.io/spring/reference/data-access/transaction/declarative/rolling-back.html)

### 7. Spring Statemachine 提供状态、事件、迁移与 Guard 概念，但不是本文落地的必要依赖

Spring Statemachine 官方文档说明，状态机会根据当前状态、事件和 Guard 条件判断是否能够执行迁移。这个模型适合状态很多、存在层级状态或复杂 Guard/Action 的系统。

对于只有六到八个运行状态的单体 Spring Boot 应用，用枚举维护合法迁移图，并在数据库层进行条件更新，通常更容易理解和审计。引入 Spring Statemachine 应由复杂度驱动，不能只因为出现了 `status` 字段就增加依赖。

来源：

- [Spring Statemachine Reference](https://docs.spring.io/spring-statemachine/docs/current/reference/index.html)

## 二、应用侧工程推导

以下内容是基于上述官方事实形成的应用设计，不是 Spring AI 自动提供的内置能力。

### 1. 建议的最小状态集合

```text
CREATED
  -> RUNNING
  -> CANCELLED

RUNNING
  -> WAITING_APPROVAL
  -> SUCCEEDED
  -> FAILED
  -> CANCELLED

WAITING_APPROVAL
  -> RUNNING
  -> CANCELLED
  -> FAILED
```

终态：`SUCCEEDED`、`FAILED`、`CANCELLED`。

工程约束：

- 终态不可再迁移，除非业务明确设计了新的 Run，而不是复活旧 Run。
- `WAITING_APPROVAL -> RUNNING` 必须由有效审批事件触发，不能由普通轮询自动完成。
- 状态只表达生命周期阶段；错误原因、取消原因、审批信息应使用独立字段，不能不断增加 `FAILED_TIMEOUT`、`FAILED_POLICY` 一类组合状态。

### 2. 内存校验只能改善错误提示，数据库条件更新才是并发门禁

Java 枚举中的合法迁移图可以尽早拒绝明显错误：

```java
public enum AgentRunStatus {
    CREATED,
    RUNNING,
    WAITING_APPROVAL,
    SUCCEEDED,
    FAILED,
    CANCELLED
}
```

但“先查状态、在 Java 判断、再无条件保存”存在竞态：两个节点都可能读到 `RUNNING`，随后分别写入 `SUCCEEDED` 和 `CANCELLED`，后提交者覆盖先提交者。

数据库写入应同时验证运行 ID、期望旧状态和版本号，例如：

```sql
UPDATE agent_run
SET status = :targetStatus,
    version = version + 1,
    updated_at = CURRENT_TIMESTAMP
WHERE id = :runId
  AND status = :expectedStatus
  AND version = :expectedVersion;
```

影响行数为 `0` 时应抛出冲突异常并重新读取权威状态，不能静默当作成功。

`@Version` 与上述显式条件更新是两种实现路径：

- 使用 JPA 实体读改写时，`@Version` 更自然；
- 使用 MyBatis/JdbcTemplate 做明确状态迁移时，条件更新更直观；
- 不建议同一条迁移链同时混用两套含义不清的版本控制方式。

### 3. 每次有副作用的工具调用前都要重验状态

仅在 Run 开始时检查一次状态不够。模型调用、排队、网络延迟和人工确认都会拉长时间窗口，Run 可能在工具真正执行前被取消。

推荐工具边界：

1. 从可信 `ToolContext` 获取 `runId`；
2. 查询权威运行状态；
3. 仅允许 `RUNNING` 执行普通工具；
4. 需要审批的工具还要校验审批记录与当前候选动作绑定；
5. 状态不允许时抛出明确业务异常，不返回伪造成功结果。

状态复核只能阻止“尚未开始”的副作用。若外部工具已经接收请求，随后 Run 被取消，不能假设远端操作必然停止；这需要工具幂等键、结果查询、补偿或结果未知对账机制配合。

### 4. 不要把长耗时远程调用包进数据库事务

建议的三段式流程：

```text
短事务 A：CREATED -> RUNNING
事务外：调用模型，等待模型返回工具意图
短事务 B：确认仍为 RUNNING，登记待执行动作
事务外：执行工具
短事务 C：确认期望状态与版本，登记工具结果并推进状态
```

这样可以缩短数据库锁持有时间，也诚实面对“数据库提交”和“远程副作用”无法构成单一原子事务的事实。

### 5. 状态迁移需要业务事件记录

权威快照表只保留当前状态，不足以解释为什么发生迁移。建议另建 append-only 事件表，至少记录：

- `runId`
- `fromStatus`
- `toStatus`
- `eventType`
- `actorType` / `actorId`
- `reasonCode`
- `createdAt`
- `traceId`

快照表用于快速判断当前能否继续，事件表用于审计和排障。事件记录与状态更新应在同一数据库事务中提交。

### 6. 需要监控的指标

应用可在 Spring AI 的模型/工具观测之外补充：

- `agent.run.transition`：按起始状态、目标状态、结果计数；
- `agent.run.transition.conflict`：乐观锁或条件更新冲突次数；
- `agent.tool.rejected_by_run_state`：因运行状态不允许而拒绝的工具调用；
- `agent.run.terminal_duration`：Run 到达终态的总耗时；
- `agent.run.stuck`：在 `RUNNING` 或 `WAITING_APPROVAL` 超过阈值的数量。

不要把 `runId`、用户 ID 等高基数字段放进指标标签；这些标识适合 Trace 或日志字段。

## 三、适用与不适用场景

### 适合显式状态机

- Run 跨多个模型调用或工具调用；
- 支持取消、暂停、审批、恢复；
- 多实例或异步消费者可能并发推进同一 Run；
- 工具有业务副作用；
- 需要审计生命周期与故障恢复。

### 可以保持简单

- 单次同步问答，不调用工具；
- 请求结束即丢弃，不支持取消或恢复；
- 没有跨线程、跨进程并发写状态。

即使保持简单，也应避免用任意字符串和无条件更新；枚举状态与清晰终态仍有价值。

## 四、常见误区

1. **把 Chat Memory 当成运行状态库**：Chat Memory/Session Memory 保存对话上下文，不等于业务 Run 的权威生命周期。
2. **只在 Controller 校验状态**：异步回调和工具执行可能绕过入口，状态门禁必须靠近副作用边界。
3. **Java 判断合法就直接 `save`**：多实例并发下仍会丢失更新，必须用版本或条件更新。
4. **取消等于远端副作用回滚**：取消只能阻止后续步骤，已发出的请求需要幂等、查询或补偿。
5. **在长事务中调用模型**：会长期占用连接和锁，也不能获得跨远端系统的原子性。
6. **终态允许复活**：重试应创建新尝试或新 Run，并建立关联，不能把旧的 `FAILED`/`CANCELLED` 直接写回 `RUNNING`。
7. **状态枚举无限膨胀**：生命周期状态、失败原因、等待原因和业务结果应分字段表达。

## 五、建议文章结论

对初学者最重要的主线可以概括为：

> 模型可以提出下一步，但只有应用状态机有权决定这一步现在还能不能执行。合法迁移负责表达业务边界，数据库条件更新负责抵抗并发，工具执行前复核负责守住副作用入口。

文章示例宜采用“枚举合法迁移 + JPA `@Version` + 短事务状态服务 + `ToolContext` 传递可信 `runId`”的组合，并明确示例中的状态集合和迁移图属于应用设计，不是 Spring AI 固定规范。

## 六、参考资料

- [Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI ToolCallingAdvisor](https://docs.spring.io/spring-ai/reference/api/tools/tool-calling-advisor.html)
- [Spring AI Tool Call Confirmation](https://docs.spring.io/spring-ai/reference/api/tools/tool-call-confirmation.html)
- [Spring AI Chat Memory](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
- [Spring AI Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
- [Jakarta Persistence `@Version`](https://jakarta.ee/specifications/platform/11/apidocs/jakarta/persistence/version)
- [Jakarta EE Tutorial - Controlling Concurrent Access to Entity Data with Locking](https://jakarta.ee/learn/docs/jakartaee-tutorial/current/persist/persistence-locking/persistence-locking.html)
- [Spring Data JPA - Locking](https://docs.spring.io/spring-data/jpa/reference/jpa/locking.html)
- [Spring Framework - Declarative Transaction Management](https://docs.spring.io/spring-framework/reference/data-access/transaction/declarative.html)
- [Spring Statemachine Reference](https://docs.spring.io/spring-statemachine/docs/current/reference/index.html)
