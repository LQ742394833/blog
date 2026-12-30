# AI Agent 递归委派治理研究笔记

研究日期：2026-11-25

## 研究问题

多 Agent 系统允许 Agent 通过 handoff 或 agents-as-tools 把任务交给其他 Agent。本文核验现有框架实际提供了哪些协作与终止机制，并据此推导应用侧如何限制递归深度、单节点扇出、全局委派数与循环，避免委派链失控。

## 一手资料核验

### 1. OpenAI Agents SDK 区分两种多 Agent 编排方式

**官方事实：** OpenAI Agents SDK 文档把常见协作分成两类：

- **Agents as tools（管理者模式）**：中央 Agent 把专业 Agent 当作工具调用，中央 Agent 保留用户对话与最终答案的控制权。
- **Handoffs（移交模式）**：当前 Agent 把控制权交给专业 Agent，接收方成为当前活动 Agent并继续运行。

官方建议：专业 Agent 只完成有边界的子任务、最终答案仍由管理者汇总时，适合 agents-as-tools；需要把后续对话所有权交给专业 Agent 时，适合 handoff。

来源：

- [OpenAI Agents SDK：Agent orchestration](https://openai.github.io/openai-agents-python/multi_agent/)
- [OpenAI Agents SDK：Agents](https://openai.github.io/openai-agents-python/agents/)
- [OpenAI Agents SDK：Handoffs](https://openai.github.io/openai-agents-python/handoffs/)
- [OpenAI Agents SDK：Tools / Agents as tools](https://openai.github.io/openai-agents-python/tools/)

### 2. Runner 的 `max_turns` 是模型调用轮次上限

**官方事实：** OpenAI Agents SDK 的 Runner 循环会调用模型；若模型请求 handoff，就切换当前 Agent 后再次运行；若模型请求工具，就执行工具并再次运行。超过 `max_turns` 时抛出 `MaxTurnsExceeded`。官方 API 把一个 turn 定义为一次 AI 调用，包括该轮产生的工具调用；传入 `None` 可以关闭这一限制。

**边界说明：** agents-as-tools 可以为嵌套 Agent 运行单独设置 `max_turns`。官方文档还明确指出，工具 Agent 启动的是嵌套运行，父运行的会话状态不会自动继承。这说明父运行与子运行各自有运行边界。官方文档没有宣称单个 `max_turns` 自动限制整棵递归委派树的总深度、总子任务数或总模型调用数。

来源：

- [OpenAI Agents SDK：Running agents](https://openai.github.io/openai-agents-python/running_agents/)
- [OpenAI Agents SDK：Runner API](https://openai.github.io/openai-agents-python/ref/run/)
- [OpenAI Agents SDK：Tools / Customizing tool-agents](https://openai.github.io/openai-agents-python/tools/)

### 3. Handoff 与嵌套工具运行的上下文语义不同

**官方事实：** handoff 默认会把此前的对话历史交给接收 Agent，也可以通过 `input_filter` 等机制改变接收方看到的历史。Agents-as-tools 则面向不转移对话控制权的嵌套专业任务，并可通过结构化参数定义输入。

**工程影响：** 不能只根据“都是委派”而把两种机制视作完全相同。Handoff 更像活动 Agent 的状态转移；agent-as-tool 更像父子调用。构建委派图时应记录委派类型，否则无法准确分析控制权、上下文传播和预算归属。

来源：

- [OpenAI Agents SDK：Handoffs](https://openai.github.io/openai-agents-python/handoffs/)
- [OpenAI Agents SDK：Tools](https://openai.github.io/openai-agents-python/tools/)

### 4. 官方 tracing 能提供委派关系的观测基础

**官方事实：** OpenAI Agents SDK 默认跟踪 Agent 运行、模型生成、函数工具、guardrail 与 handoff 等事件。handoff span 包含 `from_agent` 和 `to_agent`；span 还包含父子关系。SDK 也支持自定义 span。

**工程影响：** 这些数据可以用来还原运行时委派图，并观测最大深度、节点扇出、重复边和终止原因。但“自动阻止循环”并不是 tracing 的职责；门禁仍需在委派执行前由应用实现。

来源：

- [OpenAI Agents SDK：Tracing](https://openai.github.io/openai-agents-python/tracing/)
- [OpenAI Agents SDK：Tracing module](https://openai.github.io/openai-agents-python/ref/tracing/)

### 5. Anthropic 建议从简单方案开始，仅在确有收益时增加 Agent 复杂度

**官方事实：** Anthropic 的《Building effective agents》区分预定义工作流与动态 Agent，并介绍 orchestrator-workers：中央 LLM 动态拆分任务、委派给 worker，再综合结果。该模式适合无法预先确定子任务的复杂问题。文章的总体建议是先寻找最简单的可行方案，仅在复杂度确实改善结果时增加 Agent 系统。

**工程影响：** “模型可以继续拆任务”不等于“应允许任意层级递归”。对固定流程，确定性工作流通常比开放式递归更容易测试和控制；只有子任务无法预先枚举时，动态委派才更有价值。

来源：

- [Anthropic：Building effective agents](https://www.anthropic.com/research/building-effective-agents)

### 6. Spring AI 提供构建循环与预算门禁的扩展位置，但不等价于内置递归治理器

**官方事实：** Spring AI 的 Tool Calling 文档说明，`ToolCallingAdvisor` 可以管理工具调用循环；自定义循环可用于预算执行、审批、可观测性和动态工具解析。`ToolContext` 可把租户、用户、请求范围等不发送给模型的应用侧数据传入工具。Spring AI 的 Effective Agents 指南建议从简单工作流开始，使用满足需求的最简单模式，并在每一步加入验证。

**边界说明：** 所查官方资料没有提供一个开箱即用的“递归委派深度/扇出/环路治理器”。将共享委派预算放入应用上下文、在委派工具执行前原子扣减，是基于扩展点做出的应用侧工程设计。

来源：

- [Spring AI：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI：Building Effective Agents](https://docs.spring.io/spring-ai/reference/api/effective-agents.html)

## 工程推导：建议的治理模型

以下内容是依据上述框架语义提出的工程方案，不是任何一个框架已经自动提供的完整能力。

### 1. 每次委派都携带同一个服务端权威预算

建议在应用侧创建不可由模型直接修改的 `DelegationBudget`：

- `maxDepth`：最长父子委派链。
- `maxChildrenPerNode`：单个 Agent 可创建的直接子任务数。
- `maxDelegations`：整次根任务最多允许的委派次数。
- `maxModelCalls`：根任务及所有嵌套运行共享的模型调用总数。
- `deadline`：整次任务的绝对截止时间。

局部 `max_turns` 仍然有价值，但它只是一道局部保险；全局预算必须由根任务统一记账。

### 2. 在执行前登记委派边并做原子门禁

每次委派至少记录：`runId`、`parentTaskId`、`childTaskId`、`fromAgent`、`toAgent`、`delegationType`、`depth`、`goalFingerprint`、`createdAt`。在真正启动子 Agent 之前，使用数据库事务或原子计数器完成：

1. 检查深度、单节点扇出、全局委派数和截止时间。
2. 检查目标 Agent 是否已经出现在当前祖先链上。
3. 检查同一父节点下是否已有相同 `toAgent + goalFingerprint` 的活动子任务。
4. 通过后登记边并扣减预算；失败时不启动子 Agent。

这样能避免两个并发分支都看到“还剩最后一个名额”后同时越界。

### 3. 环路检测分为结构环与语义重复

- **结构环**：例如 `Planner -> Researcher -> Planner`，可通过祖先链直接发现。
- **语义重复**：Agent 名称不同，但目标实质相同，可用规范化后的任务类型、资源标识与关键参数生成 `goalFingerprint`。不建议仅依赖模型判断“是否重复”，因为门禁需要稳定、可测试。

### 4. 预算耗尽应返回结构化终止原因

建议使用明确枚举，例如：

- `MAX_DEPTH_EXCEEDED`
- `MAX_FAN_OUT_EXCEEDED`
- `GLOBAL_DELEGATION_BUDGET_EXHAUSTED`
- `DELEGATION_CYCLE_DETECTED`
- `DUPLICATE_SUBTASK_DETECTED`
- `ROOT_DEADLINE_EXCEEDED`

终止结果应包含已完成子任务摘要和未完成范围，让上层 Agent 能降级汇总或升级人工处理，而不是收到模糊异常后继续改写提示词重试。

### 5. 适用与不适用边界

适合动态委派：开放式研究、复杂代码分析、无法预先确定工作包数量的任务。

不适合动态递归：步骤固定的审批流、支付/订单状态流转、合规规则明确的业务流程。此类场景优先使用确定性状态机或固定工作流，模型只参与受限步骤。

## 可用于文章的可靠结论

1. `max_turns` 可以限制一次 Runner 循环，但不能直接当作整个递归委派树的全局预算。
2. Handoff 是控制权转移，agents-as-tools 是管理者保留控制权的嵌套调用，治理与观测必须区分两者。
3. 深度、扇出、全局委派数、循环检测属于应用侧工程约束，应在启动子 Agent 前执行原子门禁。
4. Tracing 提供还原委派图的基础，但观测不能替代执行前阻断。
5. 对步骤固定的业务流程，不应为了“Agent 化”引入开放式递归；使用最简单、可验证的工作流更合适。
