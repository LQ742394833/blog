---
title: Java Agent 编排与持久化选型对比
shortTitle: Agent 编排框架选型
description: 面向已有 Spring Boot 生产经验的架构师与资深工程师，横向对比 Spring AI 2.1 原生编排、LangGraph4j 1.9、JetBrains Koog 1.5、Google ADK 2.0 与 Temporal / Restate 五类 Java Agent 编排与持久化路线，覆盖状态模型、崩溃恢复、人工审批、运维代价、决策树与防腐层迁移策略。
date: 2026-12-31
tags:
  - AI Agent
  - Spring AI
  - LangGraph4j
  - JetBrains Koog
  - Google ADK
  - Durable Execution
category: Agent 架构与编排
domain: agent-architecture
level: L3-进阶
articleType: comparison
---

# Java Agent 编排与持久化选型对比

> **适用读者**：已具备 Spring Boot 与 Spring AI 生产落地经验，需要为企业级 Java Agent 平台选定编排引擎或持久化执行底座的架构师、技术负责人与资深工程师。本文跳过基础 API 科普，直接从**控制面模型、状态持久化粒度、崩溃重放语义、长周期人工审批与 Spring AI 2.1 集成摩擦**五个维度，给出可执行选型决策树与迁移策略。

> **版本与事实边界说明（截至 2026 年 12 月）**：
> 1. **Spring AI 原生底座**：以 **Spring AI `2.1.x`**（`2.1.0` GA 于 2026 年 11 月发布，`2.1.1` 于 2026 年 12 月发布，基线 **Java 17+/21+、Spring Boot `4.2.x`**）为准，涵盖 `ToolCallingAdvisor`、`ToolCallConfirmationPolicy` 与 `Session` API；同时区分尚在实验孵化的 `spring-ai-agent`（`0.8.0`）。
> 2. **LangGraph4j**：以 **LangGraph4j `1.9.x`**（Maven Central `org.bsc.langgraph4j`，如 `1.9.14`/`1.9.15`）为准，涵盖 `StateGraph`、`GraphInput.args/resume` 与 `PostgresSaverV2`。
> 3. **JetBrains Koog**：以 **`ai.koog:koog-agents-jvm` `1.5.0`** 稳定版及 **`koog-spring-boot-starter` `1.5.0-beta`**、`koog-spring-ai-starter-model-chat` 为准（底层依赖 Kotlin 运行时）。
> 4. **Google ADK for Java**：以 **`com.google.adk:google-adk` `2.0.x`** 与 **`google-adk-spring-ai`** 桥接模块为准。
> 5. **进程外持久化引擎**：**Temporal** 对齐官方 **`io.temporal:spring-ai` `0.1.1`（Public Preview）** + `temporal-spring-boot-starter`（`1.40+`）；**Restate** 对齐 **`dev.restate:sdk-spring-boot-starter` `2.12.0`**。

---

## 一、为什么会面临这个选型问题？

在 Java 生态中，“用 `ChatClient` 配几个 `@Tool` 跑通 ReAct 循环”早已不再是难点。真正把业务团队拖入返工和事故的，是单模型循环跨入企业核心链路后的四类硬约束：

1. **概率推理与确定性骨架的边界冲突**：业务规定“先并行核查订单与风控，金额超 500 元必须转人工审批，拒绝时不得发起资金扣款”。仅靠 System Prompt 约束单轮循环，模型在长上下文压力下必然出现漏步、乱序或忽略退出条件。
2. **多步执行中途崩溃的成本与幂等危机**：一条巡检或售后链路往往包含 4~8 次 LLM 调用和外部写操作。如果第 5 步遇到 K8s 滚动发版、模型 `429/503` 或下游超时，是从第 0 步重新烧 Token 重跑，还是从第 4 步状态快照精准恢复，且绝不重复触发已完成的扣款？
3. **跨小时、跨天的人工审批（Human-in-the-Loop）挂起**：真实审批不是前端弹窗等 5 秒，而是飞书/企业微信工单挂起 2 小时甚至 3 天。期间 JVM 容器必然经历扩缩容与路由漂移，任何依赖本机内存或阻塞线程的挂起方案都会在生产失灵。
4. **Java 技术栈的依赖洁癖与运维预算**：团队能接受引入一个纯进程内状态图 JAR 包，还是愿意额外部署并维护一套 Temporal Server 或 Restate Server？能否接受在 Spring Boot 4 工程中引入 Kotlin 运行时或 `-beta` Starter？

---

## 二、五类候选路线全景对比矩阵

将市面上主流方案按**控制面所在位置与持久化机制**归类，实际上是五条差异显著的工程路线：

| 评估维度 | Spring AI 原生 (`2.1.x`) | LangGraph4j (`1.9.x`) | JetBrains Koog (`1.5.x`) | Google ADK (`2.0.x`) | Temporal (`spring-ai`) / Restate (`2.12`) |
| --- | --- | --- | --- | --- | --- |
| **核心定位** | 单 Agent 执行原语 + 可组合 `Advisor` 链 | 进程内显式有向状态图（DAG + Cycle） | JVM 原生强类型策略图 + 可插拔 Feature | 确定性树状/图工作流 + 多智能体协议生态 | **进程外**分布式 Durable Execution 引擎 |
| **流程控制模型** | `ToolCallingAdvisor` 隐式递归 + Java 外部编排 | `StateGraph`（Node + Edge + 条件路由） | `AIAgentGraphStrategy` / `functionalStrategy` | `Sequential` / `Parallel` / `LoopAgent` | 标准 Java 控制流（`Workflow` / `@VirtualObject`） |
| **状态持久化粒度** | 轮次事件日志（`Session` API + JDBC） | **节点级快照**（`PostgresSaverV2` 等） | **节点级检查点**（`Persistence.Feature`） | 会话级键值状态（`Session State` + `outputKey`） | **每一步 I/O 与状态增量**（Event History / Journal） |
| **崩溃续跑与防重放** | 仅恢复对话与挂起决策点，需业务自建幂等 | 从最后成功 Node 恢复，**当前节点内多调用需自保幂等** | 从 Checkpoint 恢复节点，支持配置检查点存储 | 侧重会话态延续，无分布式执行级自动重放 | **强保证**：已记录 Step 直接读日志返回，绝不重调模型 |
| **长周期 HITL 挂起** | **原生无状态暂停**（`ToolCallConfirmationPolicy`） | `interruptBefore/After` + `GraphInput.resume` | 需结合图节点挂起与 `Persistence` 状态恢复 | 支持会话暂停与 A2A `input-required` 状态 | **原生最优**：`Workflow.await` / `Restate.awakeable`（0 线程占用） |
| **Spring AI 2.1 适配** | **100% 原生**（Boot 4.2 + Micrometer OTel） | `langgraph4j-spring-ai` / `AgentExecutor` | `koog-spring-ai-starter-*`（`1.5.0-beta`） | `google-adk-spring-ai`（`SpringAI` + `SpringAiToolset`） | Temporal 官方 Plugin `0.1.1` / Restate 手动拆步 |
| **额外运维基础设施** | **零**（仅复用业务数据库） | **零**（复用 Postgres/MySQL/Redis） | **零**（进程内内存/文件/JDBC） | **零**（进程内 `Runner`） | **高~中**：需部署 Temporal Server 集群 或 Restate 单二进制节点 |
| **锁定与成熟度风险** | Boot 4.2 强绑定；实验型 `spring-ai-agent` 仅 `0.8.0` | 图模型稳健，但 `StateSerializer` 演进需注意兼容 | `koog-spring-boot-starter` 仍带 `-beta`，含 Kotlin 运行时 | 2.0 刚发布不久，Spring AI 桥接层需随小版本跟踪 | `io.temporal:spring-ai` 处 Public Preview；Restate 需对齐 Netty `4.1.132+` |

---

## 三、关键工程场景逐项拆解与等价代码对比

为了避免空泛罗列特性，以下统一用一个真实生产场景贯穿对比：**电商高额售后退款审批 Agent**。

> **核心链路约束**：
> 1. 收到退款工单后，先并发执行“订单物流核验”与“用户近 90 天风控画像查询”（只读工具）；
> 2. 由模型结合规则生成预审建议；若金额 > 500 元，**挂起等待人工审批**（可能耗时 4 小时，期间允许服务发版重启）；
> 3. 审批通过后调用资金接口执行退款（高风险写操作，崩溃恢复时严禁重复扣款）。

### 1. 控制流拓扑与状态传递机制对比

在“先并发取证、再条件分支、最后挂起审批”的拓扑表达力上，各框架的设计哲学截然不同：

```mermaid
flowchart LR
    subgraph InProcess["进程内编排路线（依赖业务 DB 保存有限断点）"]
        direction TB
        SA["Spring AI 2.1 原生\nChatClient + Advisor 链 + Java if/CompletableFuture"]
        LG["LangGraph4j 1.9\nStateGraph(Node + ConditionalEdge + Channel)"]
        KG["JetBrains Koog 1.5\nAIAgentGraphStrategy + ToolRegistry 分级隔离"]
        ADK["Google ADK 2.0\nParallelAgent -> SequentialAgent -> LoopAgent"]
    end

    subgraph OutOfProcess["进程外 Durable Execution 路线（独立执行引擎托管账本）"]
        direction TB
        TMP["Temporal + Spring AI\nPull 模式 Worker + Event History Replay"]
        RST["Restate + Spring AI\nPush 模式 HTTP + Virtual Object 单Key串行锁"]
    end
```

#### (1) Spring AI 2.1 原生：无独立图 DSL，靠 Java 控制流 + `Advisor` 链

Spring AI 2.1 核心层保持克制，并没有强塞一套图引擎（图抽象留在孵化项目 `spring-ai-agent` 0.8.0 中）。在生产里，并发取证通常由 Java `StructuredTaskScope` / `CompletableFuture` 显式完成，单节点内的工具循环与审批拦截交给 `ToolCallingAdvisor`：

```java
// Spring AI 2.1：原生并发取证 + ChatClient 审批拦截（不引入外部图引擎）
var evidenceFuture = CompletableFuture.allOf(
    CompletableFuture.supplyAsync(() -> orderReadService.check(orderId), ioExecutor),
    CompletableFuture.supplyAsync(() -> riskReadService.profile(userId), ioExecutor)
);
evidenceFuture.join();

// 工具调用循环内置批前审批策略；未落地的写工具会抛出暂停异常并附带待确认元数据
ChatClientResponse response = chatClient.prompt()
    .user(buildRefundPrompt(orderId, evidence))
    .advisors(a -> a.param(SessionConstants.SESSION_ID_KEY, ticketId))
    .call()
    .chatClientResponse();
```

- **优缺点**：零学习成本、没有图状态序列化负担、完美契合 Spring Security 与 Micrometer Trace；但一旦出现**多轮质检打回循环**或**5 个以上条件分支跳转**，Java 胶水代码会迅速膨胀。

#### (2) LangGraph4j 1.9：显式 `StateGraph` + `Channel` 归约器

LangGraph4j 把每一步建模为返回“局部增量 Map”的 `NodeAction`，通过 `Channels` 定义字段是覆盖（`base`）还是追加（`appender`），并通过 `addConditionalEdges` 做确定性路由：

```java
// LangGraph4j 1.9：显式状态图 + PostgresSaverV2 检查点
StateGraph<RefundAgentState> workflow = new StateGraph<>(RefundAgentState.SCHEMA, RefundAgentState::new)
    .addNode("gatherEvidence", node_async(this::gatherOrderAndRisk))
    .addNode("aiAssess", node_async(this::assessWithSpringAi))
    .addNode("executeRefund", node_async(this::invokeRefundGateway))
    .addEdge(START, "gatherEvidence")
    .addEdge("gatherEvidence", "aiAssess")
    .addConditionalEdges("aiAssess",
        edge_async(state -> state.amount().compareTo(new BigDecimal("500")) > 0 ? "need_approval" : "auto_refund"),
        Map.of("need_approval", "executeRefund", "auto_refund", "executeRefund"))
    .addEdge("executeRefund", END);

CompiledGraph<RefundAgentState> graph = workflow.compile(
    CompileConfig.builder()
        .checkpointSaver(postgresSaverV2)
        // 在真正执行资金节点前自动挂起并持久化状态快照
        .interruptBefore("executeRefund")
        .build()
);
```

- **优缺点**：状态流转和循环边一目了然，天然支持断点调试与多分支回环；但所有共享数据必须塞进 `AgentState` 的 `Map<String, Object>` 并经过 `StateSerializer` 编解码，强类型约束弱于普通 Java 方法调用。

#### (3) JetBrains Koog 1.5：阶段化工具隔离（Subtask / Strategy）

Koog 在**工具权限最小化**上比 LangGraph4j 更进一步。通过 `AIAgentGraphStrategy` 或 `functionalStrategy`，你可以让节点 A 仅持有只读 `ToolSet`，节点 B 仅持有写操作 `ToolSet`，框架在策略层强制隔离模型可见的工具清单，并内置 `.maxAgentIterations(n)` 防止单阶段死循环：

```java
// JetBrains Koog 1.5：通过 koog-spring-ai-starter 复用 Spring AI ChatModel
AIAgent<String, RefundResult> agent = AIAgent.builder()
    .promptExecutor(springAiPromptExecutor) // 由 koog-spring-ai-starter-model-chat 装配
    .toolRegistry(ToolRegistry.builder().tools(readOnlyOrderTools).build())
    .graphStrategy(refundGraphStrategy)
    .maxAgentIterations(12)
    .install(Persistence.Feature, cfg -> cfg.setStorage(jdbcStorageProvider))
    .install(OpenTelemetry.Feature, cfg -> cfg.setServiceName("refund-agent"))
    .build();
```

#### (4) Google ADK for Java 2.0：声明式组合容器 + `Session State`

Google ADK 将流程骨架固化为 `ParallelAgent`、`SequentialAgent` 与 `LoopAgent` 三种确定性容器，节点间通过 `outputKey` 写入 `Session State`、下游用 `{key}` 占位符消费；同时通过 `SpringAI` 与 `SpringAiToolset` 复用现有 Spring AI 模型与 `@Tool` Bean：

```java
// Google ADK 2.0 + google-adk-spring-ai：确定性并行取证 + 串行流水线
BaseLlm llm = new SpringAI(springAiChatModel);
ParallelAgent gatherParallel = ParallelAgent.builder()
    .name("evidence_gather")
    .subAgents(orderCheckerAgent, riskCheckerAgent) // 分别配置 outputKey("order_report") 与 outputKey("risk_report")
    .build();

SequentialAgent pipeline = SequentialAgent.builder()
    .name("refund_pipeline")
    .subAgents(gatherParallel, decisionDrafterAgent, complianceLoopAgent)
    .build();
```

- **优缺点**：对“多 Agent 分工 + 并发扇出 + 有界循环质检（通过 `ToolContext.eventActions().setEscalate(true)` 退出）”的表达最简洁，且天然贴合 A2A 协议；但它强依赖树状工作流思维，遇到任意跳节点的复杂网状状态机时不如 LangGraph4j 灵活。

---

### 2. 崩溃恢复、重放语义与并发锁边界

这是**“进程内编排框架（LangGraph4j / Koog / ADK）”**与**“进程外持久化引擎（Temporal / Restate）”**最核心的分水岭。

```mermaid
sequenceDiagram
    autonumber
    participant Client as 业务网关
    participant Engine as Temporal / Restate 引擎
    participant App as Spring Boot 应用 (Agent)
    participant LLM as 大模型 / 资金下游

    Client->>Engine: 发起任务 (ticketId = T-1001)
    Engine->>App: 调度执行 Step 1
    App->>LLM: 调用模型分析与查询工具
    LLM-->>App: 返回结果 R1
    App-->>Engine: 持久化 Step 1 结果 R1 到 Event History / Journal
    App->>LLM: 执行 Step 2（调用扣款或发起等待）
    Note over App: 容器突然 OOM / K8s 滚动重启!
    Engine->>App: 在新 Pod 上重新拉起任务 T-1001
    Note over Engine,App: Step 1 直接命中日志缓存 R1，不再重新调用大模型！
    App->>LLM: 从 Step 2 继续执行（携带相同幂等键）
```

在崩溃恢复能力上，五条路线的真实边界如下：

1. **LangGraph4j / Koog 的“节点级 Checkpoint”存在节点内重跑窗口**：
   Checkpointer 是在**一个 Node 执行完后**才落盘快照。如果单个 Node 内部先调了 1 次大模型、又调了 1 次扣款接口，随后在返回前容器宕机，恢复时会**重跑整个 Node**——这既会重烧该 Node 的 Token，也会再次触发扣款（除非业务接口自带幂等键）。
2. **Temporal `io.temporal:spring-ai` 的“确定性重放 + Activity 隔离”**：
   `ActivityChatModel` 把每次 LLM 调用包装成独立 Temporal Activity，并自动把 `@ActivityInterface` 工具路由为 Activity、`@SideEffectTool` 包裹进 `Workflow.sideEffect(...)`。即使在单轮多工具循环的第 4 次调用后宕机，新 Worker 重放事件历史时，前 3 次模型响应与工具结果直接从历史账本还原，**零重复调用**。
3. **Restate `Virtual Object` 的“Key 级串行锁 + Push Journal”**：
   Restate 通过 `@VirtualObject` 按 `sessionId`/`ticketId` 提供分布式排他队列——**同一工单并发连点两次，自动串行排队，无需手写 Redis 分布式锁**；配合 `Restate.run("step-name", ...)` 将每次单步模型调用与工具执行写入 Durable Journal。

> **工程踩坑提醒（Restate & Temporal 的真实限制）**：
> - **Temporal `io.temporal:spring-ai`（`0.1.1`）**：当前处于 Public Preview，在 Workflow 内部使用 `TemporalChatClient` 与 `ActivityChatModel` 时，**暂不支持流式输出（Streaming）与 Spring AI `ToolContext`**；且 Workflow 实现类必须严守确定性铁律（严禁直接 `LocalDateTime.now()`、`UUID.randomUUID()` 或未经封装的网络 IO）。
> - **Restate `sdk-spring-boot-starter`（`2.12.0`）**：`2.9.2+` 要求 Netty `4.1.132+`（Spring Boot 依赖树需显式核对对齐）；由于 Restate 把 Spring AI 视作纯单步 LLM SDK，在 Spring AI `2.x` 中需通过 `AdvisorParams.toolCallingAdvisorAutoRegister(false)` 关闭 `ChatClient` 内置自动工具循环，由应用显式用 `Restate.run(...)` 拆步驱动，同时避免直接把多态 `List<Message>` 存入 `StateKey`（应转为扁平 Java `record`）。

---

### 3. 长周期人工审批（HITL）实现对比

对比“挂起等待主管 4 小时后点击同意”这一高频需求：

| 方案 | 挂起方式 | 跨重启与跨 Pod 恢复方式 | 线程占用与并发风险 |
| --- | --- | --- | --- |
| **Spring AI 2.1 原生** | `ToolCallConfirmationPolicy` 触发异常暂停，返回 `AWAITING_DECISION` 元数据 | 业务层持久化 `Prompt`、`ChatResponse`（或结合 `Session` 事件），审批后调用 `ToolCallingManager.executeToolCalls(prompt, reply, decisions)` | **零线程占用**；但需要业务自建工单状态机防并发重复审批 |
| **LangGraph4j 1.9** | `interruptBefore("executeRefund")` + `PostgresSaverV2` | 审批回调调用 `graph.updateState(config, Map.of("approved", true))` 后以 `GraphInput.resume()` 按 `threadId` 唤醒 | **零线程占用**；恢复点固定在节点边界 |
| **Temporal** | `Workflow.await(Duration.ofHours(24), () -> approved != null)` | 审批接口通过 `WorkflowClient` 发送 `@SignalMethod` 信号 | **零线程占用**；自带超时分支（24 小时未批自动取消并走补偿） |
| **Restate** | `Awakeable<ApprovalDecision> aw = Restate.awakeable(...)`; `aw.await()` | 审批回调通过 Restate Ingress 客户端 `resolve(awakeableId, decision)` 唤醒 | **零线程占用**；若用排他 `@Handler`，等待期间同 Key 新请求会排队（需改用 `@Shared` 查询状态或合理设计唤醒粒度） |

```java
// Temporal：带 24 小时超时兜底与补偿的审批等待（Workflow 代码，无线程阻塞）
boolean completedInTime = Workflow.await(
    Duration.ofHours(24),
    () -> this.approvalDecision != null
);
if (!completedInTime || !this.approvalDecision.approved()) {
    auditService.recordCancelled(ticketId, completedInTime ? "REJECTED" : "TIMEOUT");
    return RefundResult.rejected("审批拒绝或超时自动关闭");
}
```

```java
// Spring AI 2.1 原生：无状态恢复人工决策（无需外部工作流引擎）
ToolCallDecisions decisions = ToolCallDecisions.builder()
    .allow(pendingToolCallId) // 或 .deny(pendingToolCallId, "风控拦截拒绝打款")
    .build();
ToolExecutionResult resumed = toolCallingManager.executeToolCalls(savedPrompt, savedReply, decisions);
```

---

### 4. Spring AI 2.1 生态适配的隐性摩擦

架构评审时最容易漏掉的，是各框架“号称支持 Spring AI”背后真实的接缝损耗：

1. **JetBrains Koog 的控制权接管**：使用 `koog-spring-ai-starter-model-chat` 时，适配器会自动将 Spring AI 请求侧的 `internalToolExecutionEnabled` 设为 `false`，把多轮工具循环交由 Koog 接管。这意味着你在 Spring AI `ChatClient` 上挂载的 `Advisor` 链（例如自研审计或限流 Advisor）**不会**自动作用于 Koog 内部的多次迭代，必须改用 Koog 的 `Feature` / `OpenTelemetry` 扩展点。
2. **Google ADK 的协议对齐 vs 流式模型**：`google-adk-spring-ai` 提供了 `SpringAI`（包装 `ChatModel` / `StreamingChatModel`）和 `SpringAiToolset`（包装 Spring AI `@Tool`），能复用大部分存量模型与工具资产；但 ADK 自有的 `SessionService` 与 Spring AI 2.1 的 `Session` API 是两套平行的会话存储模型，同一服务内切忌双写导致上下文漂移。
3. **Spring AI 2.1 与 Boot 版本牵引**：Spring AI `2.1.x` 强依赖 **Spring Boot `4.2.x`**。若存量核心系统仍锁定在 Spring Boot `3.x`，除 LangChain4j 外，**LangGraph4j（搭配 Spring AI `1.1.x`）** 或 **Google ADK / Koog 独立 Starter** 反而更容易在不升级 Boot 大版本的前提下先行落地。

---

## 四、选型决策树与反模式

### 1. 选型决策树

```mermaid
flowchart TD
    Start["确定 Java Agent 编排架构"] --> Q1{"任务是否包含跨小时/跨天人工等待、\n或单步失败严禁重跑已执行写操作？"}
    Q1 -- "是，强要求 Durable Execution" --> Q2{"团队能否运维独立引擎？\n偏好哪种运行模型？"}
    Q1 -- "否，进程内执行或短周期回调即可" --> Q3{"流程是否高度动态、包含多分支条件跳转\n或需要打回重写循环？"}

    Q2 -- "已有 Temporal 平台 / 重视超时补偿与复杂 DAG" --> PickTemporal["Temporal + io.temporal:spring-ai\n(注意 Public Preview 边界与无流式限制)"]
    Q2 -- "追求轻量单二进制 / 按 sessionId 天然串行锁" --> PickRestate["Restate Virtual Object + Spring AI\n(手动拆步 Restate.run + Awakeable)"]

    Q3 -- "否，固定流水线 / 并行取证 + 单次确认" --> PickSpringAI["Spring AI 2.1 原生\n(ChatClient + Advisor + ConfirmationPolicy + Session)"]
    Q3 -- "是，需要显式编排与状态持久化" --> Q4{"偏爱哪种抽象模型与技术栈约束？"}

    Q4 -- "显式状态图 + JDBC PostgresSaver 断点恢复\n纯 Java 无 Kotlin 依赖" --> PickLG4J["LangGraph4j 1.9 + Spring AI"]
    Q4 -- "工具按阶段强隔离 + JVM 策略引擎\n可接受 Kotlin 运行时与 -beta Starter" --> PickKoog["JetBrains Koog 1.5 + koog-spring-ai-starter"]
    Q4 -- "树状工作流 (Parallel/Loop) + 规划对接 A2A 生态" --> PickADK["Google ADK 2.0 + google-adk-spring-ai"]
```

### 2. 什么时候不该引入这些框架？

1. **只接单一托管式长任务 API**：若业务后端本质上是代理 OpenAI Responses Background Mode 或 Gemini Interactions API（自带服务端状态与长任务轮询），在 Spring Boot 里做薄胶水转发即可，引入 LangGraph4j 或 Temporal 纯属增加无效复杂度。
2. **只有 1~2 个只读工具的问答助手**：直接用 **Spring AI 2.1 原生 `ChatClient` + `SessionMemoryAdvisor` + `ToolCallingAdvisor`**，配合 `ToolCallLimits` 防死循环。不要为“将来可能变复杂”提前背上状态图序列化和外部引擎运维税。
3. **无状态批处理 / 离线评测任务**：用 Spring Batch 或消息队列分片即可，无需引入面向交互会话的 Agent 编排器。

---

## 五、演进路径、迁移成本与上线验证清单

### 1. 现实迁移成本评估

| 演进方向 | 典型触发拐点 | 核心改造成本 | 建议策略 |
| --- | --- | --- | --- |
| **Spring AI 原生 → LangGraph4j** | 单 Service 内出现超过 3 个条件分支、需要质检回环与节点断点持久化 | **低~中**：原有 `@Tool` 与业务 Service 几乎不动，仅将外层控制流迁入 `StateGraph` 节点 | 从核心主链路开始图化，保持 `AgentState` 扁平化 |
| **Spring AI / LangGraph4j → Temporal / Restate** | 出现“K8s 发布杀死运行中 Agent 导致重复扣款”或“等人工审批 6 小时” | **中~高**：需拆分确定性控制流与非确定性 IO（Activity / `Restate.run`），并建立引擎集群运维与监控 | 优先将“含资金/外部写操作 + 长等待”的流程下沉至 Restate/Temporal，纯问答留原地 |
| **实验项目 `spring-ai-agent 0.8` 评估** | 关注 Spring AI 3.0 官方统一图抽象 | **低（若仅限 POC）**：API 尚在孵化演进期，存在破坏性变更可能 | 严禁直接渗透进领域模型，等待 2027 年随 Spring AI 3.0 收敛后再做生产迁移 |

### 2. 降低框架锁定风险的防腐层（ACL）设计

无论最终选型哪条路线，建议在 Spring Boot 工程中严守三条边界：

1. **领域服务与编排骨架解耦**：Controller 只依赖领域用例接口（如 `RefundWorkflowPort.submit(...)` / `approve(...)`），严禁把 `CompiledGraph`、`WorkflowClient`、`Awakeable` 或 `ChatResponse` 直接暴露到 Web DTO。
2. **工具逻辑纯 POJO 化 + 强制幂等键**：所有外部写操作（退款、发券、建单）全部收口在带 `@Transactional` 或幂等表校验的纯 Spring `@Service` 中；`@Tool`（Spring AI / Koog）或 `FunctionTool`（ADK）只做薄参数适配，并**由 Java 编排层注入确定性 `idempotencyKey`**（严禁让大模型自己生成幂等键）。
3. **状态序列化契约独立建模**：无论是 LangGraph4j `PostgresSaverV2`、Restate `StateKey` 还是 Spring AI `Session`，持久化对象一律使用带版本号的扁平 Java `record`（如 `RefundStateV1`），避免直接序列化框架内部的多态 `Message` 实现类。

### 3. 生产上线验证清单（Checklist）

- [ ] **循环与预算硬上限**：已配置最大工具/节点迭代次数（Spring AI `ToolCallLimits`、Koog `maxAgentIterations`、ADK `LoopAgent.maxIterations`、LangGraph4j recursion limit）及单次运行 Deadline。
- [ ] **混沌中断恢复演练**：在等待审批期间或第 3 步工具返回前主动 `kill -9` 应用 Pod，验证重启后从断点恢复时**不会重复调用已完成的大模型步骤与已落库的写工具**。
- [ ] **审批并发与过期防护**：验证同一 `ticketId` 连续发送两次审批回调时，不会触发双倍执行；验证超时未审批是否能触发自动取消或补偿路径。
- [ ] **全链路 Trace 贯通**：验证 Spring Boot HTTP 入口、编排框架节点（或 Temporal/Restate 调用）与底层 `ChatModel` Span 共享同一个 `traceId`，且提示词敏感字段已脱敏。
- [ ] **版本锁定与隔离验证**：在 `pom.xml` 中通过 BOM 锁定版本；对 `io.temporal:spring-ai`（Preview）或 `koog-spring-boot-starter`（`-beta`）建立独立集成测试集，覆盖小版本升级回归。

---

## 参考资料

- [Spring AI Reference Documentation（Advisors / Tool Calling / Tool Call Confirmation / Session API）](https://docs.spring.io/spring-ai/reference/)
- [Human in the Loop with Spring AI 2.1: Tool Calls That Survive a Restart — Spring Official Blog](https://spring.io/blog)
- [LangGraph4j GitHub Repository & Checkpointers Documentation](https://github.com/langgraph4j/langgraph4j)
- [JetBrains Koog Official Documentation & Spring Boot / Spring AI Starters](https://docs.koog.ai/)
- [Google Agent Development Kit (ADK) for Java & `google-adk-spring-ai`](https://github.com/google/adk-java)
- [Temporal Official Documentation — Spring AI Integration (`io.temporal:spring-ai`)](https://docs.temporal.io/develop/java/spring-ai-integration)
- [Restate Official Documentation — Java Spring Boot SDK & Durable AI Agents](https://docs.restate.dev/develop/java/spring-boot)
- [本站扩展阅读：Spring AI 2.1 人工确认实战](/articles/spring-ai-2-1-tool-call-confirmation-hitl-for-java-beginners)
- [本站扩展阅读：Temporal + Spring AI 可恢复 Agent 实战](/articles/temporal-spring-ai-durable-agent-for-beginners)
- [本站扩展阅读：Restate + Spring AI Virtual Object 实战](/articles/restate-spring-ai-durable-agent-for-beginners)
