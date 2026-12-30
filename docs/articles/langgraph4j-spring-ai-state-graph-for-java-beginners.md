---
title: LangGraph4j + Spring AI 入门：用有向状态图编排可控的 Java AI Agent
description: 面向 Java 与 Spring Boot 开发者，讲清 LangGraph4j 的 StateGraph、AgentState、条件边、Checkpointer 断点恢复与 Spring AI AgentExecutor 的工程落地边界。
date: 2026-12-12
tags:
  - AI Agent
  - LLM
  - LangGraph
  - LangGraph4j
  - Spring AI
  - 工作流编排
category: Agent 架构与编排
domain: agent-architecture
level: L2-实战
articleType: practice
---

# LangGraph4j + Spring AI 入门：用有向状态图编排可控的 Java AI Agent

很多 Java 开发者在刚接触 Spring AI 时，都会先写出这样一个“智能体”：给 `ChatClient` 配上几个 `@Tool` 工具方法，再加一段详细的 System Prompt，让模型自己决定什么时候查数据库、什么时候总结回复。

这种单次 `ChatClient` + Tool Calling 的模式，在**“查个天气、问条订单状态”**这类简单任务里非常好用；但一旦进入真实企业业务，例如**“用户申请售后退款 -> 核对订单与物流 -> 判断是否高风险 -> 金额超限暂停等待人工审批 -> 审批后执行退款”**，你很快就会遇到瓶颈：循环停不下来、分支全靠 Prompt 硬猜、服务重启后中间进度全丢、出事后不知道卡在哪一步。

**LangGraph4j**（LangGraph 的 Java 生态实现）正是为了解决“复杂 Agent 流程如何变得**有状态、可分支、可循环、可暂停恢复**”而设计的有向图编排框架。它可以和 **Spring AI** 无缝协作：**Spring AI 负责模型调用与工具定义，LangGraph4j 负责状态流转与流程编排**。

> **版本与边界说明**：本文依据截至 **2026 年 12 月** 可核对的 **LangGraph4j 1.9.x**（如 `1.9.13`，支持 Spring AI `2.1.0+`）与 **Spring AI 2.1.x** 官方资料编写。文中 `GraphInput.args(...)` / `GraphInput.resume(...)` 为 LangGraph4j 1.9.x 引入的显式运行入口（早期 1.x 版本常见传 `null` 恢复的写法）。另外，Spring 官方也推出了尚处实验阶段的 `Spring AI Agent 0.8.0`；各项目迭代较快，实际落库与生产接入前请以所锁定版本的官方仓库与源码为准。

---

## 一、背景与问题：为什么 `ChatClient` + `@Tool` 不够用？

在 Spring Boot 项目里，刚接触 AI Agent 的同学最容易陷入一个误区：**以为“能自动调用工具的对话接口”就等于“企业级 Agent 编排”**。

实际上，当业务流程从 1~2 步变成 5~6 步，并且混合了“确定性业务规则”和“大模型推理”时，单纯依赖模型自带的 Tool Calling 循环会暴露出四个明显痛点：

| 工程痛点 | 只靠 `ChatClient` 工具循环时的表现 | 业务后果 |
| --- | --- | --- |
| **流程控制权全在模型手里** | 先查订单还是先校验权限，全靠 Prompt 约束 | 提示词稍一复杂，模型就可能漏步或乱序调用 |
| **确定性逻辑被迫写成 Prompt** | “超过 500 元必须人工审批”写进提示词 | 无法保证 100% 遵守，线上存在越权资金风险 |
| **长任务无法原生暂停与恢复** | 流程跑一半等待人工确认，请求线程早已超时 | 只能自己手写数据库状态表和恢复胶水代码 |
| **多分支与回环难以追踪** | 生成不合规后要打回重写，代码里写满 `while` 和 `if-else` | 状态散落在局部变量里，排查线上故障极其困难 |

用 Java 后端最熟悉的思维来类比：

- 只用 `ChatClient` 工具循环，就像**把一段业务流程全写进一个匿名递归函数里**，下一步走哪全凭模型临场发挥；
- 引入 **LangGraph4j**，则是**把 Agent 的执行过程显式建模成一张可持久化、可打断点的有向状态图（State Graph）**。

---

## 二、核心概念：用 Java 后端思维看懂 LangGraph4j

不需要任何 Python LangGraph 背景，只要理解下面五个核心零件，你就能看懂 LangGraph4j 的运行模型。

### 1. `AgentState` 与 `Channel`：整张图的共享上下文（状态对象）

你可以把 `AgentState` 理解成 Spring Batch 里的 `ExecutionContext` 或业务状态机里的上下文对象。本质上它封装了一个 `Map<String, Object>`，在整张图的各个节点之间传递。

但多步执行和循环会带来一个关键问题：**节点 A 返回了新数据，节点 B 也返回了新数据，同一个字段是“覆盖旧值”还是“追加到列表”？**

这就是 `Channel`（通道 / 归约器）的作用：

- `Channels.base(...)`：默认行为，新值**覆盖**旧值（适合 `riskLevel`、`approvalStatus` 这类单值字段）；
- `Channels.appender(ArrayList::new)`：新值**追加**到已有集合末尾（适合 `messages` 对话历史、步骤轨迹日志这类累计字段）。

### 2. Node（节点）：干具体活的 Java 函数

每个节点本质上是一个函数：接收当前的 `AgentState`，执行一次动作（比如调用 Spring AI `ChatModel`、查询订单库、计算风控分数），然后返回一个只包含**本次需要更新字段**的 `Map<String, Object>`。

> 小白注意：节点不需要返回完整 State，只需要返回“我改了哪几个字段”，框架会根据 `Channel` 规则自动合并进全局状态。

### 3. Edge 与 Conditional Edge（边与条件边）：谁决定下一步去哪？

- **普通边（`addEdge`）**：固定流转，比如 `START -> 查订单`，`人工审批 -> 执行退款`；
- **条件边（`addConditionalEdges`）**：由 Java 代码（或节点写入的路由标记）在运行时做确定性判断，决定走哪条分支。例如“金额 <= 500 且风险分低，直接自动退款；否则先进入人工审批节点”。

### 4. `Checkpointer`（如 `MemorySaver` / `PostgresSaver`）：可暂停、可恢复的存档点

每当图执行完一个节点，Checkpointer 都会按 `threadId` 保存一份状态快照（`StateSnapshot`）。

配合 `CompileConfig` 中的 `interruptBefore("节点名")` 或 `interruptAfter("节点名")`，图可以在进入高风险节点前**自动挂起保存现场**；等人工在后台点击“同意”后，再通过 `RunnableConfig` 指定同一个 `threadId` 唤醒执行。

### 5. `AgentExecutor`：开箱即用的 ReAct 子图

如果某个环节确实需要让模型自主多轮思考并调用 `@Tool` 工具，LangGraph4j 在 `langgraph4j-springai-agentexecutor` 模块中提供了现成的 `AgentExecutor`（以及支持更多控制能力的 `AgentExecutorEx`），帮你把 `agent -> action -> agent` 的 ReAct 循环封装好了，可以直接接进 Spring AI 的 `ChatModel`。

### 概念对比：怎么选，不混用？

| 方案 | 本质定位 | 控制力 | 适合谁先上手 |
| --- | --- | --- | --- |
| **Spring AI `ChatClient` + `@Tool`** | 单体模型调用 + 自动工具循环 | 弱（模型决定流向） | 简单问答、单步/浅层工具调用 |
| **LangGraph4j `StateGraph`** | 显式有向状态图编排引擎 | 强（代码控流转，节点调模型） | 需要固定主干 + 分支判断 + 循环自检 + 人工审批的任务 |
| **LangGraph4j `AgentExecutor`** | 基于 Spring AI 的预置 ReAct 循环图 | 中（标准思考-调用循环） | 需要快速接入 `@Tool` 并复用 LangGraph4j 断点/流式能力 |
| **Spring AI Agent 0.8.0** | Spring 官方孵化的类型安全图编排实验项目 | 强（Java 泛型 `Agent<I, O>`） | 技术预研、跟踪 Spring AI 3.0 路线图（暂不建议当稳定契约） |

---

## 三、适用场景与不适用场景

把编排框架用对地方，比盲目追求“全图化”更重要。

### 适用场景

1. **混合了确定性规则与 LLM 推理的多步流程**：例如售后定责、工单分派、报销审核，业务主干必须由 Java 代码兜底，局部文本分析交给大模型。
2. **需要“生成 -> 质检 -> 打回重写”的有界循环（Reflection / Retry Loop）**：例如 SQL 生成后先做只读语法检查，报错则带错误信息回流到生成节点重试，最多 3 次。
3. **需要 Human-in-the-Loop（人工介入审批）**：高风险写操作（退款、删库、发邮件）前必须暂停，等待运营或用户确认后再从断点继续。
4. **多节点协作且状态需可观测、可回放**：排查时能直接查看每一步的 `StateSnapshot`，清楚看到哪个节点改了哪个状态字段。

### 不适用场景

1. **普通单轮问答或简单 RAG 检索**：直接用 Spring AI `ChatClient` + Advisor 即可，强行拆成图只会增加样板代码和序列化开销。
2. **极度追求首字响应延迟的实时聊天**：多节点状态序列化与检查点持久化会引入额外开销，不适合毫秒级纯闲聊接口。
3. **完全无法预知步骤的纯探索式长周期研究**：若每次步骤完全不可预设，图边设计会退化成一个大循环，此时应控制最大轮次并评估任务拆分，而非硬套几十个静态节点。

---

## 四、工程落地场景与架构设计

下面我们用一个真实且贴近 Java 后端的业务场景来落地：**“电商智能售后退款 Agent”**。

### 业务规则

1. 用户提交退款申请（带 `orderId` 和原因描述）；
2. **`fetch_order` 节点**：调用订单服务查出订单金额、发货状态（确定性 Java 调用，不让模型瞎猜金额）；
3. **`ai_assess` 节点**：由 Spring AI `ChatClient` 结合退款原因与订单信息，给出初步建议（`AUTO_PASS` / `NEED_REVIEW` / `REJECT`）和理由；
4. **条件边路由（确定性规则兜底）**：
   - 如果订单金额 `> 500` 元，或者模型建议 `NEED_REVIEW`，强制进入 `human_review` 人工审批节点；
   - 如果模型建议 `REJECT` 且规则确认不符合退款条件，直接走 `notify_reject` 结束；
   - 否则走 `execute_refund` 自动退款；
5. **安全防线**：在 `human_review` 前配置 `interruptBefore`，确保**人工未点击批准前，绝不触发 `execute_refund`**。

### 状态图流转示意

```text
[START]
   │
   ▼
[fetch_order]  (Java 服务查询真实订单金额与物流状态)
   │
   ▼
[ai_assess]    (Spring AI ChatClient 评估退款理由，输出结构化建议)
   │
   ├── 金额 > 500 或 建议人工复核 ──▶ (⏸ interruptBefore 暂停等待人工审批)
   │                                       │
   │                                       ▼
   │                                [human_review] ──▶ 批准? ──是──▶ [execute_refund] ──▶ [END]
   │                                                     └──否──▶ [notify_reject]  ──▶ [END]
   │
   ├── 明确不符合条件 ───────────────────────────────────────────▶ [notify_reject]  ──▶ [END]
   │
   └── 小额且低风险 ─────────────────────────────────────────────▶ [execute_refund] ──▶ [END]
```

注意这个架构最核心的工程原则：**让大模型做它擅长的语义理解（评估退款理由），让 Java 代码和条件边把控底线（金额阈值校验、断点审批、真实退款接口调用）**。

---

## 五、代码与配置示例（Spring Boot 3.x + Spring AI 2.1.x + LangGraph4j 1.9.x）

### 1. Maven 依赖配置（`pom.xml`）

建议通过 BOM 统一管理 Spring AI 与 LangGraph4j 版本，避免依赖冲突。以下以 LangGraph4j `1.9.13` 和 Spring AI `2.1.0` 为例：

```xml
<properties>
    <java.version>17</java.version>
    <spring-ai.version>2.1.0</spring-ai.version>
    <langgraph4j.version>1.9.13</langgraph4j.version>
</properties>

<dependencyManagement>
    <dependencies>
        <dependency>
            <groupId>org.springframework.ai</groupId>
            <artifactId>spring-ai-bom</artifactId>
            <version>${spring-ai.version}</version>
            <type>pom</type>
            <scope>import</scope>
        </dependency>
        <dependency>
            <groupId>org.bsc.langgraph4j</groupId>
            <artifactId>langgraph4j-bom</artifactId>
            <version>${langgraph4j.version}</version>
            <type>pom</type>
            <scope>import</scope>
        </dependency>
    </dependencies>
</dependencyManagement>

<dependencies>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
    <!-- Spring AI 模型起步依赖（按实际接入模型选择，如 OpenAI / Ollama 等） -->
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>

    <!-- LangGraph4j 核心状态图引擎 -->
    <dependency>
        <groupId>org.bsc.langgraph4j</groupId>
        <artifactId>langgraph4j-core</artifactId>
    </dependency>
    <!-- 可选：如需直接使用基于 Spring AI 的预置 ReAct AgentExecutor -->
    <dependency>
        <groupId>org.bsc.langgraph4j</groupId>
        <artifactId>langgraph4j-springai-agentexecutor</artifactId>
    </dependency>
</dependencies>
```

> **提示**：`MemorySaver` 仅用于单机开发调试。生产环境多实例部署时，需按数据库类型引入持久化 Saver（如 `langgraph4j-postgres-saver`、`langgraph4j-mysql-saver` 或 `langgraph4j-redis-saver`）。

### 2. 定义强类型包装的 `AgentState`

为了避免到处写魔术字符串取 `Map` 值，推荐继承 `AgentState` 并显式声明 `SCHEMA` 和读取方法：

```java
package com.llcoding.agent.refund;

import org.bsc.langgraph4j.state.AgentState;
import org.bsc.langgraph4j.state.Channel;
import org.bsc.langgraph4j.state.Channels;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * 售后退款工作流共享状态
 * 定义所有节点读写的状态字段与更新策略（Channel）
 */
public class RefundAgentState extends AgentState {

    public static final String ORDER_ID = "orderId";
    public static final String REASON = "reason";
    public static final String ORDER_AMOUNT = "orderAmount";
    public static final String AI_DECISION = "aiDecision"; // AUTO_PASS / NEED_REVIEW / REJECT
    public static final String APPROVED = "approved";
    public static final String TRACE_LOGS = "traceLogs";
    public static final String FINAL_MESSAGE = "finalMessage";

    /**
     * 状态通道定义：
     * traceLogs 使用 appender 追加历史轨迹，其余单值字段使用默认覆盖语义
     */
    public static final Map<String, Channel<?>> SCHEMA = Map.of(
        TRACE_LOGS, Channels.appender(ArrayList::new)
    );

    public RefundAgentState(Map<String, Object> initData) {
        super(initData);
    }

    public String orderId() {
        return this.<String>value(ORDER_ID).orElse("");
    }

    public String reason() {
        return this.<String>value(REASON).orElse("");
    }

    public BigDecimal orderAmount() {
        return this.<BigDecimal>value(ORDER_AMOUNT).orElse(BigDecimal.ZERO);
    }

    public String aiDecision() {
        return this.<String>value(AI_DECISION).orElse("NEED_REVIEW");
    }

    public boolean approved() {
        return this.<Boolean>value(APPROVED).orElse(false);
    }

    public List<String> traceLogs() {
        return this.<List<String>>value(TRACE_LOGS).orElse(List.of());
    }

    public String finalMessage() {
        return this.<String>value(FINAL_MESSAGE).orElse("");
    }
}
```

### 3. 编排 `StateGraph` 并接入 Spring AI `ChatClient`

在 Spring `@Configuration` 或 `@Service` 中组装状态图，把“AI 评估”和“Java 规则判断”清楚拆开：

```java
package com.llcoding.agent.refund;

import org.bsc.langgraph4j.CompileConfig;
import org.bsc.langgraph4j.CompiledGraph;
import org.bsc.langgraph4j.StateGraph;
import org.bsc.langgraph4j.checkpoint.MemorySaver;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.math.BigDecimal;
import java.util.Map;

import static org.bsc.langgraph4j.StateGraph.END;
import static org.bsc.langgraph4j.StateGraph.START;
import static org.bsc.langgraph4j.action.AsyncEdgeAction.edge_async;
import static org.bsc.langgraph4j.action.AsyncNodeAction.node_async;

/**
 * 售后退款 Agent 状态图配置
 */
@Configuration
public class RefundGraphConfig {

    private static final BigDecimal AUTO_REFUND_LIMIT = new BigDecimal("500.00");

    public record AiAssessResult(String decision, String summary) {}

    @Bean
    public CompiledGraph<RefundAgentState> refundWorkflowGraph(
            ChatClient.Builder chatClientBuilder,
            OrderQueryService orderQueryService,
            RefundExecuteService refundExecuteService) throws Exception {

        ChatClient chatClient = chatClientBuilder.build();

        StateGraph<RefundAgentState> graph = new StateGraph<>(RefundAgentState.SCHEMA, RefundAgentState::new)
            // 1. 确定性查单节点：真实金额与状态不交给模型编造
            .addNode("fetch_order", node_async(state -> {
                BigDecimal amount = orderQueryService.queryPayAmount(state.orderId());
                return Map.of(
                    RefundAgentState.ORDER_AMOUNT, amount,
                    RefundAgentState.TRACE_LOGS, "已查询订单实付金额: " + amount
                );
            }))
            // 2. 模型评估节点：使用 Spring AI 结构化输出给出判定
            .addNode("ai_assess", node_async(state -> {
                AiAssessResult assess = chatClient.prompt()
                    .system("""
                        你是电商售后审核助手。请根据订单金额和退款原因输出审核建议。
                        decision 仅允许返回：AUTO_PASS、NEED_REVIEW、REJECT。
                        """)
                    .user("订单号：%s，金额：%s，退款原因：%s"
                        .formatted(state.orderId(), state.orderAmount(), state.reason()))
                    .call()
                    .entity(AiAssessResult.class);

                String decision = assess != null ? assess.decision() : "NEED_REVIEW";
                return Map.of(
                    RefundAgentState.AI_DECISION, decision,
                    RefundAgentState.TRACE_LOGS, "AI 评估建议: " + decision
                );
            }))
            // 3. 人工审批落地节点（进入前会触发断点暂停）
            .addNode("human_review", node_async(state -> Map.of(
                RefundAgentState.TRACE_LOGS, "人工审批结果: " + (state.approved() ? "同意" : "拒绝")
            )))
            // 4. 执行退款节点
            .addNode("execute_refund", node_async(state -> {
                refundExecuteService.refund(state.orderId(), state.orderAmount());
                return Map.of(
                    RefundAgentState.FINAL_MESSAGE, "退款已发起，金额：" + state.orderAmount(),
                    RefundAgentState.TRACE_LOGS, "已调用退款网关完成打款"
                );
            }))
            // 5. 拒绝通知节点
            .addNode("notify_reject", node_async(state -> Map.of(
                RefundAgentState.FINAL_MESSAGE, "退款申请未通过审核，请联系人工客服复核。",
                RefundAgentState.TRACE_LOGS, "已生成拒绝通知"
            )))
            // 编排主干与条件路由
            .addEdge(START, "fetch_order")
            .addEdge("fetch_order", "ai_assess")
            .addConditionalEdges(
                "ai_assess",
                edge_async(state -> {
                    // 核心底线：金额超过阈值，无论模型怎么建议都必须走人工审批
                    if (state.orderAmount().compareTo(AUTO_REFUND_LIMIT) > 0) {
                        return "review";
                    }
                    if ("AUTO_PASS".equals(state.aiDecision())) {
                        return "pass";
                    }
                    if ("REJECT".equals(state.aiDecision())) {
                        return "reject";
                    }
                    return "review";
                }),
                Map.of(
                    "pass", "execute_refund",
                    "review", "human_review",
                    "reject", "notify_reject"
                )
            )
            .addConditionalEdges(
                "human_review",
                edge_async(state -> state.approved() ? "pass" : "reject"),
                Map.of(
                    "pass", "execute_refund",
                    "reject", "notify_reject"
                )
            )
            .addEdge("execute_refund", END)
            .addEdge("notify_reject", END);

        // 配置 Checkpointer 与断点（仅示例使用 MemorySaver，生产请替换为数据库 Saver）
        CompileConfig compileConfig = CompileConfig.builder()
            .checkpointSaver(new MemorySaver())
            .interruptBefore("human_review")
            .build();

        return graph.compile(compileConfig);
    }
}
```

### 4. 启动任务与人工审批后恢复（1.9.x `GraphInput` 用法）

```java
package com.llcoding.agent.refund;

import org.bsc.langgraph4j.CompiledGraph;
import org.bsc.langgraph4j.GraphInput;
import org.bsc.langgraph4j.RunnableConfig;
import org.springframework.stereotype.Service;

import java.util.Map;

/**
 * 退款工作流触发与恢复服务
 */
@Service
public class RefundWorkflowService {

    private final CompiledGraph<RefundAgentState> refundWorkflowGraph;

    public RefundWorkflowService(CompiledGraph<RefundAgentState> refundWorkflowGraph) {
        this.refundWorkflowGraph = refundWorkflowGraph;
    }

    /**
     * 首次发起退款流程：如果触发了 human_review 断点，会停在审批前并保留快照
     */
    public RefundAgentState startRefund(String threadId, String orderId, String reason) {
        RunnableConfig config = RunnableConfig.builder()
            .threadId(threadId)
            .build();

        return refundWorkflowGraph.invoke(
            GraphInput.args(Map.of(
                RefundAgentState.ORDER_ID, orderId,
                RefundAgentState.REASON, reason
            )),
            config
        ).orElseThrow();
    }

    /**
     * 人工在后台点击“同意/拒绝”后，恢复原 threadId 继续往下跑
     */
    public RefundAgentState resumeAfterHumanReview(String threadId, boolean approved) throws Exception {
        RunnableConfig config = RunnableConfig.builder()
            .threadId(threadId)
            .build();

        // 先写入人工审批决定，再从中断点恢复执行
        refundWorkflowGraph.updateState(config, Map.of(RefundAgentState.APPROVED, approved));

        return refundWorkflowGraph.invoke(GraphInput.resume(), config)
            .orElseThrow();
    }
}
```

### 5. 补充：只需要 ReAct 工具循环时，用 `AgentExecutor`

如果你的局部任务不需要手写这么多节点，只是想把一批 Spring AI `@Tool` 交给模型跑一个标准 ReAct 循环，可以直接使用 `langgraph4j-springai-agentexecutor`：

```java
import org.bsc.langgraph4j.spring.ai.agentexecutor.AgentExecutor;
import org.springframework.ai.chat.model.ChatModel;

// 将带有 @Tool 注解的 Spring Bean 直接注入为 Agent 工具
var agent = AgentExecutor.builder()
    .chatModel(chatModel)
    .toolsFromObject(logisticsToolService)
    .build()
    .compile();
```

需要提醒的是：在真实业务里，你还可以把这样一个 `AgentExecutor` 编译后作为**一个节点或子图**嵌入外层的 `StateGraph` 里，做到“外层强控制，局部自主推理”。

---

## 六、常见坑与排查要点

刚把 LangGraph4j 引入 Spring Boot 的团队，最容易踩到以下五个坑：

1. **只配了 `MemorySaver` 就上多副本集群**
   - **现象**：用户请求落到 Pod A 触发 `interruptBefore`，运营审批请求落到 Pod B 时提示找不到线程状态或状态空白。
   - **解决**：`MemorySaver` 数据只在单个 JVM 堆内存里。生产多实例部署必须切换到数据库或 Redis Checkpointer（如 `PostgresSaver`、`MysqlSaver`、`RedisSaver`），并确认线程隔离和缓存读取策略。

2. **忘记在 `SCHEMA` 里给列表字段配置 `Channels.appender`**
   - **现象**：节点 A 写了 1 条消息到 `messages` 或 `traceLogs`，节点 B 写完后发现前面的记录全没了。
   - **解决**：没声明 `Channel` 的 Key 默认是覆盖语义。凡是需要累积的消息历史、执行日志，务必显式使用 `Channels.appender(ArrayList::new)`。

3. **在条件边或循环里没有设置最大步数/兜底出口**
   - **现象**：类似“生成 -> 校验失败 -> 重新生成”的回环如果一直校验不通过，可能无限循环耗尽 Token。
   - **解决**：在 `AgentState` 中记录 `retryCount`（如 `retryCount >= 3` 时条件边强制路由到降级/人工处理节点），并合理控制图的递归/步数上限（如 `RunnableConfig` / 编排层上限检查）。

4. **把不可序列化的 Spring Bean 或大对象塞进 `AgentState`**
   - **现象**：切换成数据库 Checkpointer 时序列化报错，或者状态快照膨胀到几 MB 拖慢每次节点流转。
   - **解决**：`AgentState` 只存纯数据（ID、状态标识、简短摘要、结构化结果），大文件/长报告存外部存储并只在状态中保留引用 URI；绝对不要把数据库连接、Token 明文或服务 Bean 放进 State。

5. **人工恢复时搞混 `threadId`，或未校验幂等性**
   - **现象**：恢复时传入了新的 `threadId` 导致重头运行，或者超时重放时重复执行了退款节点。
   - **解决**：`threadId` 必须与业务工单/任务单号做稳定映射并在恢复前核验当前状态；写操作节点（如 `execute_refund`）本身必须基于业务单号做幂等键校验。

---

## 七、工程实践建议

1. **先画状态机，再写 Prompt**：把业务主干、人工审批点、失败兜底路径先用 `StateGraph` 固定下来，再把真正需要语义理解的局部节点交给 Spring AI `ChatClient`。
2. **用 `CompiledGraph.stateOf(config)` 做排障入口**：当线上工单卡住时，通过 `stateOf(config)` 获取当前 `StateSnapshot`，直接看到停在哪个节点、当时状态里存了什么字段，比翻几千行聊天日志高效得多。
3. **版本升级注意 `GraphInput` 与状态迁移**：LangGraph4j 1.9.x 明确区分了 `GraphInput.args(...)` 和 `GraphInput.resume(...)`；如果你的工作流会跨版本长时间挂起，升级状态字段前要考虑旧 Checkpoint 的向后兼容。
4. **控制依赖耦合面**：建议像上面的 `RefundWorkflowService` 一样，把 `CompiledGraph` 封装在专门的编排 Service 后面，不要让 Controller 直接拼装 `Map<String, Object>` 状态键。

---

## 八、总结

Spring AI 擅长解决“Java 应用怎么优雅地调用大模型和工具”，但它本身的重心不在长流程状态机编排上；而 **LangGraph4j** 恰好补上了这块拼图。

用一句话记住它们的分工：**Spring AI 负责“大脑与手脚”（`ChatModel` / `ChatClient` / `@Tool`），LangGraph4j 负责“骨架与存档”（`StateGraph` / `AgentState` / `Checkpointer` / 断点恢复）**。当你发现业务不再是一问一答，而是需要分支控制、有界重试和人工审批时，引入 LangGraph4j 会让整条链路清晰可控得多。

---

## 九、参考资料

- [LangGraph4j 官方 GitHub 仓库（含版本发布与模块说明）](https://github.com/langgraph4j/langgraph4j)
- [LangGraph4j 官方文档站点（StateGraph、Checkpointer 与核心概念）](https://langgraph4j.github.io/langgraph4j/)
- [LangGraph4j Spring AI Agent 模块（`spring-ai-agent` / `AgentExecutor`）](https://github.com/langgraph4j/langgraph4j/tree/main/spring-ai/spring-ai-agent)
- [Spring AI 官方参考文档（ChatClient 与 Tool Calling）](https://docs.spring.io/spring-ai/reference/)
