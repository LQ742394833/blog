# Spring AI Agent 0.8.0 调研笔记

资料核对时间：2026-12-05

## 结论摘要

Spring AI Agent 是 Spring 团队于 2026-12-03 公布的独立实验项目，首个公开版本为 `0.8.0`。它构建在 Spring AI 2.1 之上，目标是为 Java/Kotlin 提供类型安全的 Agent 抽象、图式编排、运行事件、暂停恢复、检查点和 A2A 互操作能力。项目当前位于 `spring-projects-experimental`，官方计划先收集反馈，再于 2027 年 5 月随 Spring AI 3.0 合并进入主项目；因此当前更适合隔离验证和架构学习，不宜把 API 当作长期稳定契约。[Spring 官方公告](https://spring.io/blog/2026/12/03/spring-ai-agent-announcement/)

该主题适合作为今日文章，原因是发布日期新、仓库中尚无该独立项目的介绍、Java 读者可从 `ChatClient` 平滑理解其增量价值。文章必须反复强调“实验项目、0.8.0、API 可能变化”，示例宜围绕最小类型安全图和人工中断恢复，不应宣称已经具备完整生产级持久化生态。

## 一、项目定位与版本边界

- Spring AI 2.1 已能通过 `ChatClient`、工具调用循环、Session Memory、工具确认等能力构建单个 Agent 的 harness；Spring AI Agent 不是替代所有 `ChatClient` 用法，而是在其上增加统一 Agent 抽象、类型安全图、多 Agent 编排、耐久运行和 A2A。[Spring AI Agent 公告](https://spring.io/blog/2026/12/03/spring-ai-agent-announcement/)、[Spring AI 2.1 GA 公告](https://spring.io/blog/2026/11/20/spring-ai-2-1-0-GA-available-now/)
- 当前代码托管于 `spring-projects-experimental/spring-ai-agent`，仓库描述也明确使用 “Incubating”。这意味着它是孵化项目，不属于已经并入 Spring AI 主线的稳定 API。[官方 GitHub 仓库](https://github.com/spring-projects-experimental/spring-ai-agent)
- 首个公开版本是 `0.8.0`。对应发布记录显示该版已经包含中断运行恢复、并行图执行、A2A 集成和 `CheckpointFeature` 等能力。[v0.8.0 Release](https://github.com/spring-projects-experimental/spring-ai-agent/releases/tag/v0.8.0)
- 官方计划在未来数月继续孵化，并于 2027 年 5 月的 Spring AI 3.0 合并。该时间点属于官方计划而不是已完成事实，上线决策不能把它当作保证。[Spring 官方公告](https://spring.io/blog/2026/12/03/spring-ai-agent-announcement/)

## 二、与 Spring AI 2.1 ChatClient 的区别

| 能力 | Spring AI 2.1 `ChatClient` | Spring AI Agent 0.8.0 |
| --- | --- | --- |
| 单次模型交互与工具循环 | 已提供，Advisor 链构成 Agent harness | 可复用现有 `ChatClient`，包装成 `ChatClientAgent` |
| 输入输出类型 | 可通过结构化输出映射对象，但主要入口仍是 Chat 调用 | 统一为 `Agent<I, O>`，输入输出在 Agent 边界显式类型化 |
| 固定工作流 | 可在应用代码中自行组合 Agentic Workflow | 用 `Graph<I, O>`、`Node<I, O>` 和有类型边表达 |
| 多 Agent 编排 | 应用自行实现 | `GraphAgent` 将子 Agent 作为图节点编排 |
| 暂停与恢复 | Session/工具确认提供部分会话与确认能力 | `result/run` 与 `resumeResult/resumeRun` 直接进入 Agent 运行契约 |
| 检查点 | 不等同于完整运行图检查点 | `CheckpointFeature` 在节点和工具轮次后保存检查点 |

官方给出的迁移桥梁是双向的：`ChatClientAgent` 可以把现有 `ChatClient` 暴露成 `Agent<String, O>`；`AgentTools.asToolCallback(...)` 又可以把任意 Agent 注册为 `ChatClient` 工具。已有应用因此可以渐进试验，而不是重写全部调用链。[Spring 官方公告：Agent 抽象](https://spring.io/blog/2026/12/03/spring-ai-agent-announcement/#a-new-agenti-o-type-safe-abstraction)

Spring AI 主文档中已有的 “Building Effective Agents” 主要展示顺序、并行、路由、编排器等工作流模式，这些示例仍是基于 Spring AI 的模型与结构化输出能力手工实现；Spring AI Agent 则把图、节点、运行和恢复提升为独立项目中的显式 API。两者的关系应表述为“模式示例”与“新框架抽象”，不能混称为同一套稳定 API。[Spring AI：Building Effective Agents](https://docs.spring.io/spring-ai/reference/api/effective-agents.html)

## 三、核心 API 与语义

### 1. `Agent<I, O>`

官方公告展示了四类入口：

```java
AgentRunResult<O> result(I input);
<R> AgentRunResult<O> resumeResult(RunIdentification id, R answer);
AgentRun<O> run(I input);
<R> AgentRun<O> resumeRun(RunIdentification id, R answer);
```

`result(...)`/`resumeResult(...)` 是等待结果的同步形态；`run(...)`/`resumeRun(...)` 返回运行句柄。输入 `I` 与输出 `O` 通常是 Java record、Kotlin data class 或 `String`。源码中的 `Agent` 接口可作为具体签名的版本依据；写文章时应锁定 `v0.8.0` 链接，避免用 `main` 分支的后续变化覆盖历史事实。[v0.8.0 Agent.java](https://github.com/spring-projects-experimental/spring-ai-agent/blob/v0.8.0/spring-ai-agent/src/main/java/org/springframework/ai/agent/Agent.java)

### 2. 类型安全图

`ModelGraphAgent` 用图组合模型调用、工具调用子图、确定性 Java 节点和人工中断节点。官方示例中 `Node<ResearchRequest, Report>` 的输出类型必须与后续节点输入类型相容，类型不匹配可由 IDE/编译器在运行前发现。条件边还可以携带转换函数，让一个节点的输出转成终点或下一节点需要的类型。[Spring 官方公告：ModelGraphAgent](https://spring.io/blog/2026/12/03/spring-ai-agent-announcement/#modelgraphagent-compose-your-agent-as-a-graph)

类型安全解决的是节点连线和数据形状问题，不等于模型输出必然正确。模型生成的结构化输出仍需要业务校验；图类型也不会自动提供授权、幂等、事务和数据隔离。

### 3. `ModelGraphAgent` 与 `GraphAgent`

- `ModelGraphAgent` 在一张图里组合模型、工具和确定性步骤，适合一个 Agent 内部的工作流。
- `GraphAgent` 把多个 Agent 作为节点编排；顶层编排图本身可以没有模型，下一步由确定性边决定。
- 当 Agent 被包装成工具交给模型时，由模型决定是否调用；当 Agent 位于确定性图中时，由图边决定执行顺序。这是“动态选择”与“确定性编排”的关键边界。[Spring 官方公告：GraphAgent](https://spring.io/blog/2026/12/03/spring-ai-agent-announcement/#graphagent-orchestrating-multiple-subagents)

### 4. 并行与上下文传播

`AgentNodes.parallel(...)` 支持并行分支，`SelectionPolicy` 包括 `first()`、`all()`、`firstMatching(...)`、`atLeast(n, timeout)`。未被选择的分支会被取消，但取消是运行控制信号，不能据此推断外部工具副作用已经回滚。[Spring 官方公告：并行 Agent](https://spring.io/blog/2026/12/03/spring-ai-agent-announcement/#graphagent-orchestrating-multiple-subagents)

子 Agent 的上下文由 `ExecutionContextPropagation` 控制。官方示例区分 `DELEGATED` 与 `FORKED`：前者把请求和回答纳入父会话，后者让并行分支在会话副本上工作并只返回输出。文章可以借此解释最小权限与上下文隔离，但不能扩展出官方未承诺的安全保证。[Spring 官方公告](https://spring.io/blog/2026/12/03/spring-ai-agent-announcement/#graphagent-orchestrating-multiple-subagents)

## 四、Run、事件、暂停与恢复边界

- `AgentRun<O>` 是异步运行句柄；运行事件通过 stream-source 的 `Source<AgentEvent>` 观察。官方说明这些事件是 observation channel，用于跟随运行，而不是业务状态存储本身。[Spring 官方公告：虚拟线程友好模型](https://spring.io/blog/2026/12/03/spring-ai-agent-announcement/#a-virtual-thread-friendly-programming-model)
- stream-source 使用命令式阻塞读取，并在可用时使用虚拟线程；Java 17 环境会退回平台线程池。文章不能写成“必须 Java 25”或“Java 17 不支持”，也不能把虚拟线程等同于无限并发。[Spring 官方公告](https://spring.io/blog/2026/12/03/spring-ai-agent-announcement/#a-virtual-thread-friendly-programming-model)
- 人工中断节点会暂停运行，调用方使用 `RunIdentification` 与回答执行 `resumeResult(...)` 或 `resumeRun(...)`。恢复标识应作为授权对象管理，不能只凭拿到 ID 就允许恢复。
- `CheckpointFeature` 使运行可在崩溃或等待人工输入后恢复。官方当前只明确提供内存与文件检查点存储；这不足以自动满足多实例一致性、数据库事务、跨区域灾备或敏感数据加密等生产要求。[Spring 官方公告：Durability](https://spring.io/blog/2026/12/03/spring-ai-agent-announcement/#enabling-enterprise-grade-features)
- 启用检查点后，官方说明会在每个节点之后、以及 `ChatClientAgent` 每一轮工具调用之后保存检查点，而且对子图和子 Agent 同样生效。检查点表示“框架已保存的执行位置”，不等于外部副作用具备 exactly-once；有写操作的工具仍要单独设计幂等键和对账。[Spring 官方公告](https://spring.io/blog/2026/12/03/spring-ai-agent-announcement/#enabling-enterprise-grade-features)
- `v0.8.0` 发布记录写明“每个 run 只保存最新检查点快照”。因此文章不应声称默认保留完整历史版本或天然支持任意时间点回放。[v0.8.0 Release](https://github.com/spring-projects-experimental/spring-ai-agent/releases/tag/v0.8.0)

## 五、适用与不适用场景

适合试验：

- 多个步骤之间需要明确 Java 类型约束；
- 模型步骤与确定性校验、人工审批混合；
- 多 Agent 需要确定性编排或并行择优；
- 需要研究崩溃恢复、人工中断恢复和 A2A 组合；
- 已有 `ChatClient`，希望通过 `ChatClientAgent` 渐进接入。

暂不适合直接作为生产默认方案：

- 团队不能接受实验 API 与依赖变化；
- 只是一次简单 Chat/结构化输出/工具循环，`ChatClient` 已能清晰解决；
- 需要成熟的关系数据库检查点、多实例租约、完整审计回放等现成生产组件；
- 误以为类型安全图能代替模型评测、业务校验、权限控制、幂等与事务治理。

## 六、建议的文章主线

建议标题：**《Spring AI Agent 0.8 入门：用类型安全图编排 Java Agent，实验项目先看清边界》**。

建议正文结构：

1. 解释为什么 `ChatClient` 工具循环不等于完整的工作流编排。
2. 明确 Spring AI 2.1 与 Spring AI Agent 0.8.0 的项目、版本和稳定性关系。
3. 用 `Agent<I, O>` 解释同步结果、异步运行和恢复入口。
4. 用一个“生成草稿 → Java 审核 → 人工批准”的最小图解释类型安全节点。
5. 说明 `ChatClientAgent` 的渐进迁移方式。
6. 解释 `CheckpointFeature` 的保存点与外部副作用边界。
7. 给出适用/不适用场景、实验清单与生产前补齐项。

## 七、主要一手资料

1. [Spring 官方公告：Introducing Spring AI Agent](https://spring.io/blog/2026/12/03/spring-ai-agent-announcement/)
2. [Spring AI 2.1.0 GA 官方公告](https://spring.io/blog/2026/11/20/spring-ai-2-1-0-GA-available-now/)
3. [Spring AI Agent 官方实验仓库](https://github.com/spring-projects-experimental/spring-ai-agent)
4. [Spring AI Agent v0.8.0 Release](https://github.com/spring-projects-experimental/spring-ai-agent/releases/tag/v0.8.0)
5. [Spring AI Agent v0.8.0 Agent.java](https://github.com/spring-projects-experimental/spring-ai-agent/blob/v0.8.0/spring-ai-agent/src/main/java/org/springframework/ai/agent/Agent.java)
6. [Spring AI：Building Effective Agents](https://docs.spring.io/spring-ai/reference/api/effective-agents.html)
