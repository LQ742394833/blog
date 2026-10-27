# AI Agent 运行状态版本迁移：官方资料调研

> 调研日期：2026-10-27
> 文章方向：《AI Agent 运行状态版本迁移入门：新版本发布后，旧任务还能安全恢复吗》
> 资料范围：仅采用 LangChain/LangGraph、Temporal、Spring AI 的官方文档、官方 API Reference 或官方维护仓库。
> 标注规则：**来源事实**表示资料直接陈述或可直接观察到的框架语义；**工程推导**表示将多个来源事实应用到 AI Agent 状态迁移场景后得到的设计建议，不代表框架官方承诺。

## 一、先给结论

**工程推导：新版本发布后，旧任务“可以恢复”不等于“可以安全恢复”。** 至少要同时满足四个条件：

1. 旧状态仍能被新版本反序列化，并能按明确规则迁移到新状态结构；
2. 恢复点所指向的下一节点、分支或工具仍有兼容语义，或者旧任务继续路由到旧代码；
3. 重放或续跑不会再次执行已经产生外部副作用的工具，无法避免重试时则必须依靠业务幂等键和结果核验；
4. 发布前已经用真实旧状态样本验证读取、迁移、恢复路径和副作用边界。

LangGraph 的 checkpoint 解决“状态保存在哪里、从哪个 super-step 继续”，Temporal 的版本化机制解决“旧历史应由哪版代码解释、如何保证重放仍确定”，Spring AI 的 Tool Calling 则说明“模型只提出调用，应用才是执行者”。三者共同指向一个工程结论：**状态兼容、代码兼容和副作用兼容是三个不同问题，不能只做数据库字段迁移。**

## 二、LangGraph：checkpoint、thread 与恢复语义

### 2.1 Persistence 是两套不同范围的持久化

- **来源事实：** LangGraph 将持久化分为 checkpointer 与 store。Checkpointer 保存单个 thread 的图状态快照，用于短期、线程级记忆、人工介入、时间旅行与容错；store 保存图状态之外、可跨 thread 的应用自定义数据。[LangGraph Persistence](https://docs.langchain.com/oss/python/langgraph/persistence)
- **来源事实：** 调用带 checkpointer 的图时，通过配置中的 `thread_id` 选择线程；官方对比表把 checkpointer 的访问方式明确为“在图配置中传入 `thread_id`”。[LangGraph Persistence](https://docs.langchain.com/oss/python/langgraph/persistence)
- **工程推导：** 业务订单、审批单、工具执行记录等跨运行权威数据，不应因为“能够放进 graph state”就全部塞入 checkpoint。Checkpoint 更适合保存恢复控制流所需的线程状态；跨线程共享或有独立生命周期的数据应放到应用数据库或 store，并在状态中只保存稳定引用与版本。

### 2.2 Thread 是 checkpoint 序列的作用域，不是代码版本

- **来源事实：** Thread 是 checkpointer 为 checkpoint 使用的唯一线程标识，包含一系列 run 的累积状态；checkpointer 使用 `thread_id` 作为保存和读取 checkpoint 的主键。缺少该标识时，无法保存状态，也无法在 interrupt 后恢复。[LangGraph Checkpointers：Threads](https://docs.langchain.com/oss/python/langgraph/checkpointers#threads)
- **来源事实：** 同一 thread 的当前状态和历史状态都可以查询，`get_state` 可读取最新 checkpoint 或由 `checkpoint_id` 指定的历史 checkpoint，`get_state_history` 返回该 thread 的状态快照历史。[LangGraph Checkpointers：Get and update state](https://docs.langchain.com/oss/python/langgraph/checkpointers#get-and-update-state)
- **工程推导：** `thread_id` 只能说明“恢复哪条状态链”，不能说明“用哪版图定义、提示词、工具契约或 DTO 解释它”。生产系统应在运行元数据中另存 `runtimeVersion`、`stateSchemaVersion`、`graphDefinitionVersion`、`toolCatalogVersion` 等版本标识，不能把 `thread_id` 当成完整恢复契约。

### 2.3 Checkpoint 是 super-step 边界上的图状态快照

- **来源事实：** Checkpointer 在每个 super-step 保存图状态快照；一个 super-step 是图的一次 tick，该步中计划执行的节点可能并行运行。完整 checkpoint 在 super-step 完成后提交。[LangGraph Checkpointers：Checkpoints 与 Super-steps](https://docs.langchain.com/oss/python/langgraph/checkpointers#checkpoints)
- **来源事实：** `StateSnapshot` 包含状态 channel 值、下一批要执行的节点、`thread_id`/`checkpoint_ns`/`checkpoint_id`、执行元数据、父 checkpoint 以及待执行任务；因此恢复不仅依赖业务字段，也依赖图拓扑中的节点名称和调度位置。[LangGraph Checkpointers：StateSnapshot fields](https://docs.langchain.com/oss/python/langgraph/checkpointers#statesnapshot-fields)
- **来源事实：** 同一 super-step 中某节点失败时，其他已成功节点的 pending writes 会被持久化；恢复时不必重新执行这些成功节点。[LangGraph Checkpointers：Pending writes](https://docs.langchain.com/oss/python/langgraph/checkpointers#why-use-checkpointers)
- **工程推导：** 删除或改名待执行节点、改变 reducer 语义、调整 channel 类型、移动 interrupt 位置，都可能让旧快照在语法上可反序列化却在控制流上失去原义。状态迁移清单必须同时审查“字段结构”和“下一节点/任务/命名空间”。

### 2.4 Replay 会重新执行 checkpoint 之后的节点

- **来源事实：** 使用历史 `checkpoint_id` replay 时，checkpoint 之前的节点会跳过，因为结果已保存；checkpoint 之后的节点会重新执行，其中包括 LLM 调用、API 请求与 interrupt。[LangGraph Checkpointers：Replay](https://docs.langchain.com/oss/python/langgraph/checkpointers#replay)
- **来源事实：** `update_state` 会创建一个带更新值的新 checkpoint，而不是原地修改旧 checkpoint；更新仍遵循 channel reducer 语义。[LangGraph Checkpointers：Update state](https://docs.langchain.com/oss/python/langgraph/checkpointers#update-state)
- **工程推导：** “从 checkpoint 恢复”不能被理解成进程内函数栈续跑。恢复点之后的节点可能重新调用模型或外部 API，因此写工具必须采用稳定幂等键，例如 `runId + logicalStepId + operationType`，并在未知结果场景先查询既有执行结果，不能仅靠 checkpoint 防止重复写入。

### 2.5 序列化能力不等于 Schema 演进能力

- **来源事实：** Checkpointer 通过 serializer 编码状态 channel；默认 `JsonPlusSerializer` 使用 ormsgpack 与 JSON，并支持多种 LangChain/LangGraph 类型。官方同时提供自定义 serializer 协议及可选的 pickle fallback。[LangGraph Checkpointers：Serializer](https://docs.langchain.com/oss/python/langgraph/checkpointers#serializer)
- **来源事实：** Checkpoint 存储包含序列化后的 `channel_values`、`channel_versions`、`versions_seen`，并通过父 checkpoint 形成链；节点级 writes 独立保存并关联到 checkpoint。[LangGraph Checkpointers：Build a custom checkpointer](https://docs.langchain.com/oss/python/langgraph/checkpointers#build-a-custom-checkpointer)
- **工程推导：** 官方 serializer 解决“如何编码/解码支持的运行时类型”，并没有自动替应用定义业务字段的兼容迁移。应用应在状态顶层保存显式 `stateSchemaVersion`，恢复前先执行纯函数迁移，再交给新图运行；不应把“反序列化成功”当成“业务语义兼容”。

## 三、Temporal：确定性、重放与 Worker Versioning

### 3.1 Temporal 恢复的核心是历史重放，而非保存语言运行时内存

- **来源事实：** Temporal Workflow 代码在重放时生成 Command，并与既有 Event History 中相同位置的 Event 比较；Command 不匹配会产生 non-deterministic error。代码变更与内在非确定性逻辑是 Command 失序或不匹配的两类主要原因。[Temporal Workflow Definition：Determinism](https://docs.temporal.io/workflow-definition#determinism-and-constraints)
- **来源事实：** 会产生 Command 的 API 调用不能在没有版本化措施时随意重排、增加或删除，包括 timer、Activity、Child Workflow、外部 signal、结束 Workflow、版本标记及 side effect 等。[Temporal Workflow Definition：Determinism](https://docs.temporal.io/workflow-definition#determinism-and-constraints)
- **来源事实：** Temporal 要求 Workflow 逻辑确定；网络、数据库、LLM、文件 I/O 等外部交互应放入 Activity。Workflow 重放时使用历史中记录的 Activity 结果，不重新执行 Activity。[Temporal Workflows](https://docs.temporal.io/workflows)
- **工程推导：** AI Agent 的“决定下一步”若直接依赖实时模型返回、当前时间或数据库查询，就不能天然满足历史重放确定性。使用 Temporal 时，应把 LLM 与工具访问建模为 Activity，把确定性的编排状态机留在 Workflow 中。

### 3.2 Worker Versioning 与 patching 是两类不同策略

- **来源事实：** Temporal 官方列出两种 Workflow 版本策略：Worker Versioning 让不同代码修订对应不同 Worker；patching 则在代码中维持跨版本兼容分支。两者可以单独或组合使用。[Temporal Workflow Definition：Versioning Workflows](https://docs.temporal.io/workflow-definition#versioning-workflows)
- **来源事实：** Temporal 当前文档建议，多数能够运行版本化 Worker Deployment 的团队，生产发布应优先使用 Worker Versioning 而不是 patching。[Temporal Worker Versioning](https://docs.temporal.io/production-deployment/worker-deployments/worker-versioning)
- **来源事实：** Pinned Workflow 保证整次执行都留在其开始时的 Worker Deployment Version；Auto-Upgrade Workflow 会随发布移到 Target Version，因此需要应用自行通过 patching 保持 replay-safe。[Temporal Worker Versioning](https://docs.temporal.io/production-deployment/worker-deployments/worker-versioning)
- **工程推导：** 对 AI Agent 来说，“旧任务继续跑旧代码”通常比“让所有旧任务立即解释成新状态”更安全。短期任务可优先绑定运行版本并保留旧 Worker；长期任务若必须升级，应选择明确的迁移边界，而不是让任意 checkpoint 在部署瞬间跨版本续跑。

### 3.3 Patching 的本质是把版本选择记录进历史

- **来源事实：** Temporal Java 官方资料说明，`Workflow.getVersion(changeId, min, max)` 会在 Event History 中记录 marker；同一 Workflow Execution 此后对相同 change ID 的调用会稳定返回已记录的版本，从而让旧执行沿旧分支、新执行沿新分支。[Temporal Java Versioning 官方源文档](https://github.com/temporalio/documentation/blob/main/docs/develop/java/workflows/versioning.mdx)
- **来源事实：** 旧版本执行离开 retention 后，才可以逐步移除旧分支；官方建议通过 Replay Testing 判断变更是否需要 patch，以及 patch 后是否仍可安全重放。[Temporal Java Versioning 官方源文档](https://github.com/temporalio/documentation/blob/main/docs/develop/java/workflows/versioning.mdx)
- **工程推导：** 状态 Schema 的迁移决策同样必须是稳定且可审计的：同一旧任务不能因当前部署、随机条件或临时配置不同而有时走 v1→v2、有时直接按 v3 读取。迁移路径应按已持久化版本确定，并保持可重复执行。

### 3.4 Continue-as-New 是天然的版本切换边界之一

- **来源事实：** Temporal 文档给出在 Continue-as-New 边界升级 pinned Workflow 的模式：当前 run 始终固定在原版本，新 run 才在 Target Worker Deployment Version 启动；文档明确把“等待用户输入的长休眠 AI Agent Workflow”列为适用场景之一。该能力在当前资料中标为 Public Preview。[Temporal Upgrade on Continue-as-New](https://docs.temporal.io/production-deployment/worker-deployments/worker-versioning/upgrade-on-continue-as-new)
- **工程推导：** 对超长 Agent 任务，可以把“完成一个稳定阶段并生成规范化交接状态”作为版本切换点：旧版本负责把当前运行收敛为新 run 的输入，新版本从干净边界开始，而不是直接读取旧版本任意中间栈帧式状态。

### 3.5 版本绑定也不是零运维成本

- **来源事实：** 如果坏版本上的 Workflow 已被 pin，停止新流量或把 current version 回滚，并不会自动迁走这些既有 pinned Workflow；官方提供了单独的识别与恢复运行手册。[Temporal Recover pinned Workflows](https://docs.temporal.io/production-deployment/worker-deployments/recover-pinned-workflows)
- **工程推导：** “保留旧 Worker”必须配套版本存活期、旧任务数量监控、坏版本恢复方案和最终清理条件。没有这些运维能力，代码版本绑定只会把 Schema 迁移风险变成旧运行时长期滞留风险。

## 四、Spring AI：应用层状态与工具边界

### 4.1 模型提出调用，应用负责执行

- **来源事实：** Spring AI 明确说明，模型只能请求工具调用并给出参数；工具调用逻辑由应用拥有，应用负责执行工具并返回结果，模型不会直接获得工具背后的 API 访问权。[Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- **来源事实：** `ToolDefinition` 是模型可见的契约，由工具名称、描述和输入 JSON Schema 构成；实际执行逻辑位于 `ToolCallback` 或应用方法中。[Spring AI Tool Calling：Tool Specification](https://docs.spring.io/spring-ai/reference/api/tools.html#tool-specification-reference)
- **工程推导：** 恢复旧 Agent 时，不能因为 checkpoint 中保存了旧工具名和旧参数就直接执行。应用层应先根据保存的工具契约版本解析请求，再做当前租户、权限、参数、业务状态和幂等校验；不兼容的旧工具调用应进入显式迁移或人工处理状态。

### 4.2 ToolContext 适合传可信运行上下文，但不是模型状态字段

- **来源事实：** `ToolContext` 用于向工具传递租户 ID、用户 ID、请求范围等非模型数据；这些数据不会发送给模型，而是在工具实际调用时由应用直接交给工具。[Spring AI Tool Calling：Tool Context](https://docs.spring.io/spring-ai/reference/api/tools.html#tool-context)
- **工程推导：** 身份、租户、授权范围、恢复令牌和幂等键不应依赖模型从旧对话中复述。恢复时应由服务端依据当前认证上下文和运行记录重新构造 `ToolContext`，并在工具边界重新授权。Checkpoint 中即使留有旧身份文本，也不能把它当作可信凭证。

### 4.3 Chat Memory 不是完整任务历史，也不是业务状态仓库

- **来源事实：** Spring AI 将 Chat Memory 定义为模型为维持上下文而保留的信息，并明确区分 Chat History；官方指出 `ChatMemory` 不适合保存完整消息历史，完整历史应采用其他持久化方式，例如 Spring Data。[Spring AI Chat Memory](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
- **来源事实：** Chat Memory 操作按 conversation ID 分区，该 ID 决定消息被读、追加或删除到哪个会话；默认实现还可能采用消息窗口并淘汰旧消息。[Spring AI Chat Memory：Conversation IDs 与 Message Window](https://docs.spring.io/spring-ai/reference/api/chat-memory.html#working-with-conversation-ids)
- **来源事实：** 在 Spring AI 2.0 Tool Calling 中，Memory Advisor 放在工具循环外时只保存最终用户消息和最终助手消息，不会看到中间工具请求与工具响应；放入循环内才可能保存完整工具消息，而且并非所有 repository 都支持这些消息类型。[Spring AI Tool Calling：Memory and the Tool Loop](https://docs.spring.io/spring-ai/reference/api/tools.html#memory-and-the-tool-loop)
- **工程推导：** `conversationId` 只能作为对话上下文键，不能替代 `runId`、步骤状态、工具提交记录或 Schema 版本。任务恢复需要独立的应用层运行表或事件记录，至少保存运行版本、当前状态、恢复位置、已提交工具操作和迁移状态。

### 4.4 Spring AI 的工具循环演进本身就是版本边界示例

- **来源事实：** Spring AI 2.0 将工具循环改为 `ChatClient` Advisor 链中的一等组件；`ToolCallingAdvisor` 驱动模型—工具循环，而直接调用 `ChatModel` 属于更低层路径。官方文档明确指出这一架构替代了 1.x 中每个 `ChatModel` 内部的工具执行循环。[Spring AI Tool Calling：Architecture Overview](https://docs.spring.io/spring-ai/reference/api/tools.html#architecture-overview)
- **工程推导：** 即使业务状态字段未变化，框架大版本升级也可能改变“哪些中间消息被保存、由谁执行工具、Advisor 在循环内还是循环外”等恢复语义。运行版本快照应包含关键框架版本和 Advisor/Memory 配置摘要，升级测试不能只验证 DTO 反序列化。

## 五、三组资料合并后的工程模型

### 5.1 把“可恢复性”拆成五层兼容

| 兼容层 | 需要回答的问题 | 失败表现 |
| --- | --- | --- |
| 存储兼容 | 新版本能否读出旧 checkpoint、事件或运行记录？ | 反序列化失败、类型缺失 |
| Schema 兼容 | 旧字段能否无歧义迁移到新业务含义？ | 默认值伪造、枚举含义错配 |
| 控制流兼容 | 旧状态中的 next node、分支和中断点在新图中是否仍成立？ | 找不到节点、恢复到错误步骤 |
| 代码/历史兼容 | 新代码重放旧历史时是否产生相同的调度决定？ | 非确定性错误、重复模型调用 |
| 副作用兼容 | 恢复或 replay 是否会重复调用写工具？ | 重复扣款、重复通知、重复提交 |

**工程推导：** 发布门禁必须分别验证这五层；其中任意一层不满足，都不能宣称旧任务可安全恢复。

### 5.2 推荐的运行元数据

以下字段是工程建议，不是三个框架共同规定的标准：

```text
runId
threadId / conversationId
runtimeVersion
stateSchemaVersion
graphDefinitionVersion
frameworkVersion
toolCatalogVersion
promptVersion
currentCheckpointId
currentLogicalStep
migrationStatus
lastCommittedOperationIds
```

- **工程推导：** 版本字段应在运行创建时固化，不能恢复时仅根据“当前线上版本”推断。
- **工程推导：** `lastCommittedOperationIds` 不应只存在于模型消息中，而应来自应用的权威工具执行账本。
- **工程推导：** 对敏感状态还要考虑 checkpoint 加密与保留期限；LangGraph 官方提供了加密 serializer，但密钥生命周期和业务字段脱敏仍属于应用责任。[LangGraph Checkpointers：Encryption](https://docs.langchain.com/oss/python/langgraph/checkpointers#encryption)

### 5.3 推荐的恢复决策顺序

1. 按 `runId` 加载运行元数据，不直接把用户输入的 `threadId` 当成可信恢复授权。
2. 核对运行绑定的代码版本、状态 Schema 版本和工具目录版本。
3. 若原代码版本仍受支持，把任务路由到原版本恢复。
4. 若必须升级，先在无副作用迁移器中执行逐版本转换，例如 v1→v2→v3，不跨级猜测。
5. 校验迁移后状态中的下一节点、未完成任务、interrupt、工具参数及业务对象版本。
6. 读取工具执行账本，区分“未执行”“已成功”“明确失败”“结果未知”。
7. 对结果未知的写操作先查证，不直接重试；需要重试时复用稳定幂等键。
8. 写入迁移审计记录与新的 checkpoint，再允许新版本继续执行。

### 5.4 发布策略选择

- **兼容增加字段：** 可以允许新版本读取旧状态，但新增字段应为语义明确的可选字段；Temporal 也建议 Workflow 采用单一参数对象，新增可选字段比改变参数列表或类型更安全。[Temporal Workflow Definition：Workflow parameters](https://docs.temporal.io/workflow-definition#workflow-parameters)
- **重命名节点、改变分支或 reducer：** 优先让旧任务留在旧图版本；若迁移，必须显式转换控制流位置并做旧 checkpoint 样本测试。
- **工具契约变化：** 保留旧工具适配器，或把旧参数迁移到新命令；禁止仅按相同工具名调用新实现。
- **大规模重构：** 优先版本固定、蓝绿/彩虹部署或新 Workflow Type，而不是在新代码里堆叠不可验证的隐式兼容。
- **长期等待任务：** 优先在显式阶段边界、Continue-as-New 或新 run 交接时升级。

## 六、面向本文的核心判断题

### 6.1 哪些情况下可以自动恢复

**工程推导：** 同时满足下列条件时才适合自动恢复：

- 保存的运行版本仍有可用执行器，或者已存在经过测试的逐版本迁移器；
- 旧状态可完整解析，未知字段、枚举或节点不会被静默替换为默认值；
- 下一节点及其工具契约仍兼容；
- 已提交副作用有权威记录和幂等保护；
- 用真实历史 checkpoint/事件样本做过 replay 或恢复测试；
- 迁移失败会显式停止并进入人工处理，而不是清空状态后从头重跑。

### 6.2 哪些情况下应该拒绝自动恢复

**工程推导：** 遇到以下任一情况，应将任务标记为“需要迁移/人工处理”，不要带病续跑：

- 无法确认 checkpoint 来自哪个代码或 Schema 版本；
- 状态可反序列化，但字段含义、枚举语义或 reducer 已变化；
- 旧 checkpoint 指向已删除或职责已改变的节点；
- 工具已产生副作用，但执行结果缺失或无法查证；
- 新版本会从恢复点重新调用非幂等外部 API；
- 迁移只能依靠默认值、静默截断、吞异常或“失败后从头运行”。

### 6.3 一句话回答标题问题

**工程推导：旧任务不是因为有 checkpoint 就能安全恢复，而是因为系统仍保留了能正确解释该 checkpoint 的代码，或者提供了经过回放验证的状态与控制流迁移路径，并且对恢复后的工具副作用做了幂等和结果核验。**

## 七、建议纳入文章的最小示例

建议文章用一个 Java/Spring Boot 伪代码示例展示以下边界，不必把 LangGraph、Temporal 与 Spring AI 强行组合成同一套实现：

1. `AgentRun` 保存 `runtimeVersion`、`stateSchemaVersion`、`checkpointId` 与迁移状态；
2. `AgentStateMigrator` 只做纯数据转换，不访问模型或外部工具；
3. `RunRouter` 优先把旧任务送回旧 runtime，无法保留旧 runtime 时才迁移；
4. Spring AI 工具通过 `ToolContext` 接收服务端构造的 `runId`、租户和幂等键；
5. `ToolExecutionRecord` 记录提交状态，并把“结果未知”与“明确失败”分开；
6. 发布测试加载脱敏后的旧 checkpoint 样本，验证反序列化、迁移、下一节点和工具调用计划，但不执行真实写工具。

## 八、来源清单

### LangGraph / LangChain 官方

- [Persistence](https://docs.langchain.com/oss/python/langgraph/persistence)
- [Checkpointers](https://docs.langchain.com/oss/python/langgraph/checkpointers)
- [LangGraph Checkpointing API Reference](https://reference.langchain.com/python/langgraph/checkpoints)

### Temporal 官方

- [Temporal Workflow Definition](https://docs.temporal.io/workflow-definition)
- [Temporal Workflows](https://docs.temporal.io/workflows)
- [Worker Versioning](https://docs.temporal.io/production-deployment/worker-deployments/worker-versioning)
- [Roll out and pin Workflows](https://docs.temporal.io/production-deployment/worker-deployments/worker-versioning/roll-out-and-pin)
- [Upgrade on Continue-as-New](https://docs.temporal.io/production-deployment/worker-deployments/worker-versioning/upgrade-on-continue-as-new)
- [Recover pinned Workflows after a bad rollout](https://docs.temporal.io/production-deployment/worker-deployments/recover-pinned-workflows)
- [Java SDK Versioning 官方文档源文件](https://github.com/temporalio/documentation/blob/main/docs/develop/java/workflows/versioning.mdx)

### Spring AI 官方

- [Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Chat Memory](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
- [Spring AI Upgrade Notes](https://docs.spring.io/spring-ai/reference/upgrade-notes.html)

## 九、资料时效说明

- 本文核对的是 2026-10-27 可访问的官方资料页面；Spring AI 页面当日显示版本为 2.0.2。
- Temporal 的“Upgrade on Continue-as-New”页面将相关能力标为 Public Preview，正式文章引用时应保留该成熟度提示。
- Worker Versioning 文档描述的是当前 Worker Deployment Version 模型，不应与旧版 Build ID compatibility set API 混用。
- LangGraph 文档说明了 checkpoint、thread、replay、serializer 等运行语义，但未对任意应用自定义状态 Schema 的跨版本兼容作普遍保证；本文提出的显式 Schema 版本与迁移器属于工程推导。
