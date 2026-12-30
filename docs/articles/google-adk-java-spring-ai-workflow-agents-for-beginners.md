---
title: Google ADK for Java + Spring AI 入门：用确定性工作流 Agent 编排可控的 Java 多智能体
description: 面向有 Java 与 Spring Boot 基础的开发者，讲清如何使用 Google Agent Development Kit (ADK) for Java 的 SequentialAgent、ParallelAgent、LoopAgent 与 Session State，并结合 google-adk-spring-ai 复用 Spring AI ChatModel，落地可预测、可控、可调试的多智能体工作流。
date: 2026-12-18
tags:
  - AI Agent
  - LLM
  - Google ADK
  - Spring AI
  - Multi-Agent
  - Workflow
category: Agent 架构与编排
domain: agent-architecture
level: L2-实战
articleType: practice
---

# Google ADK for Java + Spring AI 入门：用确定性工作流 Agent 编排可控的 Java 多智能体

很多 Java 开发者在写完第一个单 Agent Demo 后，很快就会遇到同一个工程难题：当业务需要“**先并行核查多份数据 → 再汇总起草结论 → 最后做合规质检，不通过就打回重写**”时，如果把所有步骤全丢给一个 `LlmAgent` 自由发挥，系统往往会立刻变得不可控——有时模型漏掉风控核查直接出结论，有时该并行的查询被串行跑了十几秒，有时自检环节反复修改却停不下来。

本质原因在于：**业务主干流程应该是确定性的（Deterministic），而单个环节里的理解、推理与文案生成才是概率性的（Probabilistic）**。Google 开源的 **Agent Development Kit (ADK) for Java** 正是围绕这一理念设计的：它把智能体明确拆分为“负责思考的 **`LlmAgent`**”和“负责按确定规则编排的 **Workflow Agents**（`SequentialAgent`、`ParallelAgent`、`LoopAgent`）”，并通过 `Session State` 与 `outputKey` 在各步骤间传递结构化中间结果；同时提供 `google-adk-spring-ai` 桥接模块，让 Spring Boot 团队可以直接复用现有的 Spring AI `ChatModel`，不必被绑定在单一模型厂商上。

> **版本与边界说明**：本文依据截至 **2026 年 12 月** 可核对的 Google Agent Development Kit (ADK) 官方文档与 `google/adk-java` 开源仓库编写。Maven Central 上的核心坐标为 `com.google.adk:google-adk`（要求 Java 17+，2.0.x 体系在保留层级工作流 Agent 的同时也在持续演进图编排与多框架集成能力），并配套 `google-adk-dev`（内置本地 Dev UI）与 `google-adk-spring-ai`（Spring AI `ChatModel` 适配模块）。文中 `RefundReviewWorkflowConfig`、`RefundReviewTools`、`RefundReviewService` 为贴合企业 Java 场景的应用层示例类；具体构造器签名、包路径与小版本行为请以项目实际锁定的依赖版本官方文档为准。

---

## 一、背景与问题：为什么不能把整条业务链路都交给大模型自主规划？

假设你正在用 Spring Boot 做一个**电商大额退款工单自动预审助手**。业务要求每次收到超过 2000 元的退款申请，必须严格完成四件事：

1. **查订单与物流状态**：确认是否已签收、是否超出售后期。
2. **查用户历史退货风控画像**：确认该账号近 90 天是否存在高频退货或异常拒收记录。
3. **起草退款预审建议**：综合上面两份事实，给出“建议通过 / 建议转人工复核 / 建议驳回”及详细理由。
4. **合规质检**：检查建议文案里是否引用了真实单号、是否泄露内部风控阈值、结论与规则是否冲突；如果不合格就打回重写，最多重写 3 轮。

如果你只用一个单 Agent，把这些要求全写进 System Prompt，线上通常会立刻暴露四个工程问题：

| 问题现象 | 根因分析 | 业务后果 |
| --- | --- | --- |
| **关键步骤偶发被跳过** | 模型仅凭提示词决定下一步，遇到“看起来像正常退款”的工单时可能直接跳过风控查询 | 绕过风控策略，产生资损风险 |
| **本可并行的查询变串行** | 模型经常先查订单、等返回后再查风控，两次 IO 叠加两次模型推理 | 接口 P95 延迟翻倍，用户体验变差 |
| **自检循环停不下来或过早结束** | 没有代码层的迭代上限和显式退出信号，全靠模型自己判断“改好了没有” | Token 成本失控或输出不合规文案 |
| **排障困难，像在黑盒里猜** | 所有中间产物混在一条超长对话历史里，看不清哪一步写错了数据 | 线上出问题时难以复现和定位 |

解决这个问题的思路，其实和 Java 后端写微服务编排完全一致：**用确定性的代码控制流程骨架（串行、并行、有界循环），只在需要语义理解和生成的节点放入 LLM**。

---

## 二、核心概念：用 Java 后端视角看懂 Google ADK 的五大零件

刚接触 Google ADK for Java 时，不需要一口气背完所有类，先抓住最核心的五个零件，就能把整套运行机制串起来。

### 1. 五大核心组件与 Java 工程类比

| ADK 核心组件 | 典型包路径 | 核心职责 | Java 后端类比 |
| --- | --- | --- | --- |
| **`LlmAgent`** | `com.google.adk.agents.LlmAgent` | 由大模型驱动的“干活节点”，负责理解指令、调用工具、产出文本或结构化结果 | 单个具备智能决策能力的业务 Handler |
| **`SequentialAgent`** | `com.google.adk.agents.SequentialAgent` | **确定性串行编排器**，严格按声明顺序依次执行子 Agent（不消耗额外模型推理来做调度） | 按顺序执行的 Pipeline / 责任链 |
| **`ParallelAgent`** | `com.google.adk.agents.ParallelAgent` | **确定性并行编排器**，同时拉起多个无依赖的子 Agent（Fan-out），汇总后再往下走 | `CompletableFuture.allOf(...)` 并发编排 |
| **`LoopAgent`** | `com.google.adk.agents.LoopAgent` | **确定性有界循环编排器**，反复执行一组子 Agent，直到触发退出事件（`escalate`）或达到 `maxIterations` | 带最大重试次数的 `while` 循环 |
| **`Runner` / `InMemoryRunner`** | `com.google.adk.runner.*` | 执行引擎，负责绑定根 Agent、管理 `Session` 与 `Session State`、以事件流（`Flowable<Event>`）驱动整条链路 | 工作流引擎的 Runtime / Executor |

### 2. 数据怎么在多个 Agent 之间传递？看懂 `Session State` 与 `outputKey`

很多小白最困惑的问题是：“`SequentialAgent` 把 A 和 B 串起来之后，A 查到的结果怎么准确传给 B，而不是靠一大段聊天记录互相覆盖？”

Google ADK 的做法非常干净，核心机制只有两个词：**`outputKey`** 和 **`{key}` 模板占位符**：

1. **写入状态**：给上游 `LlmAgent` 配置 `.outputKey("order_check_report")` 后，ADK 运行时会自动把该 Agent 的最终输出保存到当前 `Session` 的 `state` Map 中，键名为 `order_check_report`。
2. **读取状态**：下游 `LlmAgent` 在 `instruction` 里直接写 `{order_check_report}`，ADK 在构造本轮模型请求前会自动把占位符替换为对应的值；工具方法也可以通过入参 `ToolContext` 直接读写 `state`。

```text
Session State (共享键值上下文，随本次会话流转)
 ├── order_check_report   <-- 由并行分支 1 (order_checker) 通过 outputKey 写入
 ├── risk_profile_report  <-- 由并行分支 2 (risk_checker)  通过 outputKey 写入
 ├── draft_decision       <-- 由循环内起草者 (decision_drafter) 写入并逐轮覆盖
 └── review_feedback      <-- 由循环内质检者 (compliance_reviewer) 写入供下一轮修订
```

### 3. Google ADK for Java 与现有 Java Agent 方案怎么选？

博客前面已经介绍过 `Spring AI Agentic Workflow`、`LangGraph4j`、`Spring AI TaskTool (Subagent)` 和 `Embabel`。它们并不是互斥关系，而是定位不同：

| 方案 | 核心编排方式 | 与 Spring AI 的关系 | 最适合的场景 |
| --- | --- | --- | --- |
| **Google ADK for Java** | 声明式树状工作流 Agent（`Sequential` / `Parallel` / `Loop`）+ 共享 `Session State`（2.0 起也在增强图工作流） | 通过 `google-adk-spring-ai` 的 `SpringAI` 适配器直接复用 Spring AI `ChatModel` | 需要**清晰的分层流程骨架**、自带事件流与本地 Dev UI、且希望跨 Gemini 与其他模型统一编排的 Java 团队 |
| **LangGraph4j + Spring AI** | 显式有向状态图（节点 + 条件边 + Checkpoint） | 节点内直接调用 Spring AI `ChatClient` | 需要复杂条件跳转、多分支回环、细粒度图状态检查点恢复的复杂工作流 |
| **Spring AI `TaskTool`（Subagent）** | 主模型通过工具调用动态委派子 Agent，上下文隔离 | 原生基于 Spring AI `ChatClient` | 探索路径事先无法固定（如代码库检索、开放式调研），由主模型动态决定派发哪些子任务 |
| **手写 Spring Boot Service** | 纯 Java `if/else` + `CompletableFuture` 调用 `ChatClient` | 100% 原生 Spring AI | 只有 2~3 个固定步骤、不需要框架级事件追踪与多智能体抽象的轻量需求 |

---

## 三、适用场景、不适用场景与工程边界

在决定是否引入 Google ADK for Java 之前，先划清适用边界，避免为了用框架而用框架。

### 适用场景

1. **流程骨架明确、局部需要 AI 推理的多步任务**：例如“并行收集证据 → 起草结论 → 循环质检”的工单预审、标书审核、故障复盘报告生成。
2. **需要把 Gemini 生态与已有 Spring AI 模型混用的团队**：借助 `google-adk-spring-ai`，可以在同一套 ADK 编排里，让部分节点用 Gemini，部分节点复用 Spring AI 配置的 OpenAI / DeepSeek / Ollama / 通义千问等兼容模型。
3. **希望快速获得可视化排障能力**：ADK 提供的 `google-adk-dev` 内置本地 Web 调试界面，可以直观看到每次运行的事件流、工具调用参数、状态变化，比翻纯文本日志高效得多。

### 不适用场景

1. **单轮问答或极简 1~2 步工具调用**：直接用 Spring AI `ChatClient` + `@Tool` 即可，引入 ADK 只会增加概念和依赖复杂度。
2. **高度开放、完全无法预先画出步骤顺序的探索任务**：这类任务更适合 ReAct 单循环或主代理 + Subagent 动态委派，而不是硬套 `SequentialAgent`。
3. **对强事务一致性有要求的金融账务核心链路**：工作流 Agent 解决的是“智能任务编排”，不能替代分布式事务、幂等表与业务状态机；涉及资金变更的动作必须经过独立的业务审批与幂等执行层。

### 关键工程边界

- **Workflow Agent 本身不调用大模型**：`SequentialAgent`、`ParallelAgent`、`LoopAgent` 是纯确定性控制流容器，只有里面的 `LlmAgent` 才会发起模型请求。
- **`InMemoryRunner` 仅限开发测试或无状态短任务**：生产环境需要多实例部署或长会话恢复时，必须评估持久化 `SessionService` 方案，不能依赖内存保存状态。
- **循环退出必须有双保险**：`LoopAgent` 既要靠业务工具调用 `toolContext.eventActions().setEscalate(true)` 主动退出，也必须配置硬性的 `maxIterations(...)` 兜底上限。

---

## 四、工程落地思路：设计“大额退款工单预审”多智能体流水线

回到第一章的业务场景，我们把整个退款预审拆成三层嵌套结构，画出来一目了然：

```text
SequentialAgent: refund_review_pipeline（外层确定性主干）
 │
 ├── Step 1: ParallelAgent: evidence_gather_parallel（并行取证，降低延迟）
 │    ├── LlmAgent: order_checker
 │    │    ├─ 工具: queryOrderAndLogistics(orderId)
 │    │    └─ outputKey: "order_check_report"
 │    │
 │    └── LlmAgent: risk_checker
 │         ├─ 工具: queryUserRiskProfile(userId)
 │         └─ outputKey: "risk_profile_report"
 │
 └── Step 2: LoopAgent: draft_and_audit_loop（起草-质检有界循环，maxIterations = 3）
      ├── LlmAgent: decision_drafter
      │    ├─ 读取: {order_check_report}、{risk_profile_report}、{review_feedback?}
      │    └─ outputKey: "draft_decision"
      │
      └── LlmAgent: compliance_reviewer
           ├─ 读取: {draft_decision}
           ├─ 工具: approveAndExitLoop(reason, toolContext) -> 触发 setEscalate(true)
           └─ outputKey: "review_feedback"
```

这套设计解决了前面提到的全部四个痛点：

1. **绝不漏查**：外层 `SequentialAgent` 强制先跑完取证阶段，再进入起草与质检阶段，模型无法跳过。
2. **延迟减半**：订单核验和风控画像互不依赖，放进 `ParallelAgent` 并发执行，两份报告分别写入不同的 `outputKey`，互不干扰。
3. **成本可控**：`LoopAgent` 设置 `maxIterations(3)`，合规质检一旦通过就调用 `approveAndExitLoop` 触发 `escalate` 立即跳出，不再浪费多余轮次。
4. **模型解耦**：通过 `google-adk-spring-ai` 把 Spring Boot 里的 `ChatModel` 包装为 ADK 的 `BaseLlm`，团队现有的模型配置、代理与观测体系全部复用。

---

## 五、代码与配置示例（Java 17 + Spring Boot + Spring AI + Google ADK）

### 1. Maven 依赖配置（`pom.xml`）

在已有的 Spring Boot 3.x + Spring AI 项目中，引入 `google-adk` 与 `google-adk-spring-ai`：

```xml
<properties>
    <java.version>17</java.version>
    <!-- 请以 Maven Central 实际发布的最新稳定版本为准 -->
    <google-adk.version>2.0.0</google-adk.version>
</properties>

<dependencies>
    <!-- Google ADK 核心库：提供 LlmAgent、SequentialAgent、ParallelAgent、LoopAgent 与 Runner -->
    <dependency>
        <groupId>com.google.adk</groupId>
        <artifactId>google-adk</artifactId>
        <version>${google-adk.version}</version>
    </dependency>

    <!-- Google ADK 与 Spring AI 桥接模块：将 Spring AI ChatModel 适配为 ADK BaseLlm -->
    <dependency>
        <groupId>com.google.adk</groupId>
        <artifactId>google-adk-spring-ai</artifactId>
        <version>${google-adk.version}</version>
    </dependency>

    <!-- 可选：本地开发调试 UI（建议仅在本地或测试 profile 启用，避免暴露到生产公网） -->
    <dependency>
        <groupId>com.google.adk</groupId>
        <artifactId>google-adk-dev</artifactId>
        <version>${google-adk.version}</version>
        <scope>runtime</scope>
    </dependency>
</dependencies>
```

### 2. 定义业务工具与循环退出工具（`RefundReviewTools.java`）

在 Google ADK for Java 中，自定义工具通过 `FunctionTool.create(...)` 注册，参数元信息使用 `com.google.adk.tools.Annotations.Schema` 标注。特别注意：`exitLoop` 工具通过接收框架自动注入的 `ToolContext` 参数，调用 `toolContext.eventActions().setEscalate(true)` 来通知 `LoopAgent` 提前终止循环。

```java
package com.example.refund.agent.tool;

import com.google.adk.tools.Annotations.Schema;
import com.google.adk.tools.ToolContext;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/**
 * 退款预审业务工具集。
 * 供 Google ADK 的各个 LlmAgent 通过 FunctionTool 调用，包含只读业务查询工具与循环退出控制工具。
 */
@Component
public class RefundReviewTools {

    private static final Logger log = LoggerFactory.getLogger(RefundReviewTools.class);

    /**
     * 查询订单详情与物流签收状态（示例实现，生产环境应调用内部订单与物流只读服务）。
     *
     * @param orderId 业务订单号
     * @return 结构化订单与物流核验结果
     */
    @Schema(description = "根据订单号查询订单金额、签收时间、是否仍在 7 天无理由退货期内以及物流单号")
    public Map<String, Object> queryOrderAndLogistics(
            @Schema(name = "orderId", description = "需要核验的电商订单号，例如 ORD-20261218-001")
            String orderId) {
        log.info("执行订单与物流核验工具，orderId={}", orderId);
        // 生产环境这里对接 OrderReadService / LogisticsReadService
        return Map.of(
                "orderId", orderId,
                "amountYuan", 2680,
                "logisticsStatus", "SIGNED",
                "daysSinceSigned", 4,
                "withinAfterSaleWindow", true
        );
    }

    /**
     * 查询用户历史退货与风控画像（示例实现，生产环境应调用风控只读接口）。
     *
     * @param userId 发起退款的用户标识
     * @return 结构化用户风控摘要（仅返回可公开用于审批决策的摘要指标，不返回内部敏感阈值）
     */
    @Schema(description = "根据用户 ID 查询近 90 天退货次数、拒收记录及风险等级标签")
    public Map<String, Object> queryUserRiskProfile(
            @Schema(name = "userId", description = "发起退款申请的用户 ID，例如 U-88421")
            String userId) {
        log.info("执行用户风控画像查询工具，userId={}", userId);
        // 生产环境这里对接 RiskProfileService
        return Map.of(
                "userId", userId,
                "returnsLast90Days", 1,
                "riskLevel", "LOW",
                "blacklistHit", false
        );
    }

    /**
     * 合规质检通过后调用的循环退出工具。
     * 核心动作：通过 ToolContext 设置 escalate=true，通知外层 LoopAgent 立即结束迭代。
     *
     * @param passSummary 质检通过原因摘要
     * @param toolContext ADK 运行时自动注入的工具上下文（不会暴露给大模型填写）
     * @return 工具执行状态
     */
    @Schema(description = "仅当退款预审建议完全符合合规要求时调用此工具，用于确认通过并结束修改循环")
    public Map<String, Object> approveAndExitLoop(
            @Schema(name = "passSummary", description = "简要说明质检通过的核对要点")
            String passSummary,
            ToolContext toolContext) {
        log.info("合规质检通过，准备触发 LoopAgent 退出信号，passSummary={}", passSummary);
        // MAIN: 显式触发 escalate 信号，让外层 LoopAgent 提前跳出循环，避免无意义的后续迭代
        toolContext.eventActions().setEscalate(true);
        return Map.of(
                "approved", true,
                "passSummary", passSummary
        );
    }
}
```

### 3. 装配 Spring AI 模型与三层确定性工作流 Agent（`RefundReviewWorkflowConfig.java`）

这里展示了如何通过 `new SpringAI(chatModel)` 复用 Spring Boot 自动装配好的 Spring AI `ChatModel`，并按“并行取证 → 有界循环质检 → 外层串行流水线”的方式组装出最终的根 Agent。

```java
package com.example.refund.agent.config;

import com.example.refund.agent.tool.RefundReviewTools;
import com.google.adk.agents.BaseAgent;
import com.google.adk.agents.LlmAgent;
import com.google.adk.agents.LoopAgent;
import com.google.adk.agents.ParallelAgent;
import com.google.adk.agents.SequentialAgent;
import com.google.adk.models.BaseLlm;
import com.google.adk.models.springai.SpringAI;
import com.google.adk.tools.FunctionTool;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * 退款预审多智能体工作流装配配置。
 * 负责将 Spring AI ChatModel 桥接为 Google ADK BaseLlm，并声明式编排并行、循环与串行工作流。
 */
@Configuration
public class RefundReviewWorkflowConfig {

    /**
     * 将 Spring Boot 容器中的 Spring AI ChatModel 包装为 Google ADK 的 BaseLlm。
     * 这样团队可以继续沿用 application.yml 中的 Spring AI 模型与网关配置。
     */
    @Bean
    public BaseLlm adkSpringAiLlm(ChatModel chatModel) {
        return new SpringAI(chatModel);
    }

    /**
     * 装配完整的“大额退款工单预审”根工作流 Agent。
     */
    @Bean
    public BaseAgent refundReviewPipeline(BaseLlm adkSpringAiLlm, RefundReviewTools tools) {
        // 1. 并行分支 A：订单与物流核验 Agent
        LlmAgent orderChecker = LlmAgent.builder()
                .name("order_checker")
                .description("核验订单金额、物流签收状态与售后期")
                .model(adkSpringAiLlm)
                .instruction("""
                        你是订单核验专员。请从用户输入中提取订单号，必须调用 queryOrderAndLogistics 工具获取真实数据。
                        禁止编造字段，输出简洁的中文核验要点（包含订单号、金额、签收状态与是否在售后期内）。
                        """)
                .tools(FunctionTool.create(tools, "queryOrderAndLogistics"))
                // 自动将本节点最终输出写入 Session State 的 order_check_report 键
                .outputKey("order_check_report")
                .build();

        // 2. 并行分支 B：风控画像核验 Agent
        LlmAgent riskChecker = LlmAgent.builder()
                .name("risk_checker")
                .description("核验用户历史退货记录与风险等级")
                .model(adkSpringAiLlm)
                .instruction("""
                        你是风控核验专员。请从用户输入中提取用户 ID，必须调用 queryUserRiskProfile 工具获取真实风控摘要。
                        禁止猜测或补充未返回的数据，输出简洁的中文风控核验结论。
                        """)
                .tools(FunctionTool.create(tools, "queryUserRiskProfile"))
                // 写入独立的键名，避免与并行兄弟节点产生写入冲突
                .outputKey("risk_profile_report")
                .build();

        // 3. 确定性并行容器：同时执行订单核验与风控核验
        ParallelAgent evidenceGatherParallel = ParallelAgent.builder()
                .name("evidence_gather_parallel")
                .description("并行收集订单物流与用户风控两份事实依据")
                .subAgents(orderChecker, riskChecker)
                .build();

        // 4. 循环内起草节点：读取并行核验结果与上一轮质检意见，产出预审建议
        LlmAgent decisionDrafter = LlmAgent.builder()
                .name("decision_drafter")
                .description("综合核验报告起草退款预审建议")
                .model(adkSpringAiLlm)
                .instruction("""
                        你是售后预审专员，请严格依据以下事实起草退款预审建议：
                        【订单与物流核验】
                        {order_check_report}

                        【用户风控核验】
                        {risk_profile_report}

                        【上一轮合规质检意见（首轮为空时忽略）】
                        {review_feedback?}

                        要求：
                        1. 明确给出“建议通过 / 建议转人工复核 / 建议驳回”三选一结论；
                        2. 必须引用真实订单号与核心核验事实；
                        3. 严禁泄露任何内部风控规则阈值或编造外部事实。
                        """)
                .outputKey("draft_decision")
                .build();

        // 5. 循环内质检节点：检查草稿是否合规，通过则调用 approveAndExitLoop 结束循环
        LlmAgent complianceReviewer = LlmAgent.builder()
                .name("compliance_reviewer")
                .description("审核预审建议的合规性与事实一致性")
                .model(adkSpringAiLlm)
                .instruction("""
                        你是合规质检官，请审核以下退款预审草稿：
                        {draft_decision}

                        核对标准：
                        1. 是否明确给出了三选一结论；
                        2. 是否引用了真实订单号且与核验事实一致；
                        3. 是否不包含臆测内容或内部敏感策略。

                        如果全部满足，必须调用 approveAndExitLoop 工具结束循环；
                        如果有任何不符合项，不要调用退出工具，请直接列出具体修改意见供下一轮修订。
                        """)
                .tools(FunctionTool.create(tools, "approveAndExitLoop"))
                .outputKey("review_feedback")
                .build();

        // 6. 确定性有界循环容器：起草 -> 质检，最多迭代 3 轮，防止无限循环
        LoopAgent draftAndAuditLoop = LoopAgent.builder()
                .name("draft_and_audit_loop")
                .description("执行退款预审起草与合规质检循环")
                .subAgents(decisionDrafter, complianceReviewer)
                .maxIterations(3)
                .build();

        // 7. 外层确定性串行主干：先并行取证，再循环起草与质检
        return SequentialAgent.builder()
                .name("refund_review_pipeline")
                .description("大额退款工单自动化预审流水线")
                .subAgents(evidenceGatherParallel, draftAndAuditLoop)
                .build();
    }
}
```

### 4. 在 Spring Boot Service 中通过 `Runner` 驱动执行（`RefundReviewService.java`）

ADK 的 `Runner.runAsync(...)` 会返回一个 RxJava `Flowable<Event>` 事件流。我们可以按事件顺序观察每个子 Agent 的执行轨迹，并在流水线结束后从 `Session State` 中精准提取最终通过质检的 `draft_decision`。

```java
package com.example.refund.service;

import com.google.adk.agents.BaseAgent;
import com.google.adk.events.Event;
import com.google.adk.runner.InMemoryRunner;
import com.google.adk.sessions.Session;
import com.google.genai.types.Content;
import com.google.genai.types.Part;
import io.reactivex.rxjava3.core.Flowable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

/**
 * 退款预审业务门面服务。
 * 负责创建会话、触发 Google ADK 工作流执行，并从 Session State 提取结构化预审结果。
 */
@Service
public class RefundReviewService {

    private static final Logger log = LoggerFactory.getLogger(RefundReviewService.class);
    private static final String APP_NAME = "refund-review-app";

    private final InMemoryRunner runner;

    public RefundReviewService(BaseAgent refundReviewPipeline) {
        // 说明：InMemoryRunner 适合本地验证或单次无状态短任务；生产持久化请替换为持久化 SessionService + Runner
        this.runner = new InMemoryRunner(refundReviewPipeline, APP_NAME);
    }

    /**
     * 执行单次退款工单预审流程。
     *
     * @param operatorId 发起预审的客服或系统用户 ID
     * @param orderId    待审核订单号
     * @param userId     申请退款的买家用户 ID
     * @param reason     买家填写的退款原因
     * @return 最终生成的退款预审建议文本
     */
    public String reviewRefund(String operatorId, String orderId, String userId, String reason) {
        // 1. 创建独立会话（每次工单预审隔离上下文，避免不同工单状态串扰）
        Session session = runner.sessionService()
                .createSession(APP_NAME, operatorId)
                .blockingGet();

        // 2. 构造结构清晰的用户输入消息
        String promptText = """
                请对以下大额退款工单进行预审：
                - 订单号：%s
                - 买家用户 ID：%s
                - 买家退款说明：%s
                """.formatted(orderId, userId, reason);

        Content userMessage = Content.fromParts(Part.fromText(promptText));

        // 3. 订阅执行事件流，按节点记录可观测日志
        Flowable<Event> events = runner.runAsync(operatorId, session.id(), userMessage);
        events.blockingForEach(event -> {
            if (event.finalResponse()) {
                log.info("节点执行完成，author={}，eventId={}", event.author(), event.id());
            }
        });

        // 4. 从最新 Session State 中取出最终的预审草稿（避免直接拼接最后一条质检对话文本）
        Session latestSession = runner.sessionService()
                .getSession(APP_NAME, operatorId, session.id(), java.util.Optional.empty())
                .blockingGet();

        Object finalDecision = latestSession.state().get("draft_decision");
        if (finalDecision == null) {
            throw new IllegalStateException("退款预审工作流已结束，但未在 Session State 中生成 draft_decision");
        }
        return finalDecision.toString();
    }
}
```

---

## 六、常见坑与避坑清单

把 Google ADK for Java 放进真实 Spring Boot 项目后，以下六个坑最容易让初学者踩到：

1. **并行分支写了同一个 `outputKey`，导致结果互相覆盖**
   - **现象**：`ParallelAgent` 下两个子 Agent 都设置了 `.outputKey("report")`，后完成的覆盖先完成的。
   - **解法**：同一 `ParallelAgent` 内的所有子 Agent 必须使用**互不重叠的 `outputKey`**，例如 `order_check_report` 与 `risk_profile_report`。

2. **下游 `instruction` 引用了可能为空的占位符却没加可选标记**
   - **现象**：在 `LoopAgent` 第一轮运行时，质检节点还没执行，`review_feedback` 尚未写入 `Session State`，如果起草节点直接写 `{review_feedback}`，可能触发模板变量缺失报错。
   - **解法**：对首轮可能不存在的状态键，在模板中使用可选占位符语法 `{review_feedback?}`，或在创建 `Session` 时显式初始化空值。

3. **`LoopAgent` 忘了设 `maxIterations`，或者质检节点只回复“通过”却不调退出工具**
   - **现象**：质检模型嘴上说了“审核通过”，但没有调用 `approveAndExitLoop` 触发 `setEscalate(true)`，导致循环白白跑满全部轮次。
   - **解法**：永远同时配置 `maxIterations(3)` 作为硬上限，并在质检节点的 `instruction` 中明确约束“审核通过时必须调用退出工具”，必要时通过单元测试或评估集验证退出率。

4. **把 `InMemoryRunner` 直接当成生产多实例会话存储**
   - **现象**：本地单机测试一切正常，上到 Kubernetes 多副本后，一次发布重启或请求落到另一台实例，会话历史与中间状态全部丢失。
   - **解法**：仅将 `InMemoryRunner` 用于单次同步短任务或本地调试；需要跨请求、多实例恢复会话时，使用自定义或持久化 `SessionService` 配合 `Runner`。

5. **工具方法参数漏加 `@Schema`，或把 `ToolContext` 写进提示词让模型传**
   - **现象**：模型传参经常字段名不对、格式漂移，或者不知道何时传参。
   - **解法**：给每个暴露给模型的工具参数都加上 `com.google.adk.tools.Annotations.Schema(name = ..., description = ...)`；而 `ToolContext` 由 ADK 框架自动注入，**不需要**也不应该在提示词里要求模型生成。

6. **把确定性的业务规则校验也全交给 `LlmAgent`**
   - **现象**：比如“金额大于 5000 元一律强制转人工”这种硬规则，只写在 Prompt 里让模型判断，结果偶尔被模型忽略。
   - **解法**：硬规则留在 Java 代码或工具返回值里做确定性裁决，LLM 只负责综合非结构化证据与生成可读解释，绝不把风控底线押在提示词上。

---

## 七、生产落地实践建议

- **先用本地 Dev UI 把流程跑透明**：开发阶段可以搭配 `google-adk-dev` 启动本地调试界面，逐帧检查每个子 Agent 的输入 Prompt、工具入参、返回 JSON 以及 `Session State` 增量变化，确认无误再接入业务控制器。
- **把“节点级模型分层”用起来**：在 `RefundReviewWorkflowConfig` 中，不必所有 `LlmAgent` 都共用同一个重型推理模型。取证类子 Agent（`order_checker`、`risk_checker`）只需要提取参数并调用工具，完全可以用更便宜、更快的轻量 `ChatModel`；只有起草和合规质检节点才分配更强的模型。
- **做好超时与降级边界**：给外部工具调用（订单接口、风控接口）设置明确超时；当 `LoopAgent` 跑满 `maxIterations` 仍未触发 `escalate` 时，在 Java 业务层把工单显式标记为“需人工复核”，而不是把未过检草稿直接自动放行。
- **按“单 Agent → 确定性工作流 → 图/多 Agent”渐进演进**：不要第一天就设计 10 个子 Agent。先验证单 `LlmAgent` 能否完成核心步骤，遇到“漏步、慢、循环失控”这三个具体痛点时，再精准引入 `SequentialAgent`、`ParallelAgent` 与 `LoopAgent`。

---

## 八、总结

Google ADK for Java 给 Java / Spring Boot 团队提供了一条非常务实的多智能体落地路径：

- 用 **`LlmAgent`** 承接需要语言理解与生成的局部智能；
- 用 **`SequentialAgent`、`ParallelAgent`、`LoopAgent`** 把业务主干、并发取证和有界质检固定为确定性代码结构；
- 用 **`Session State` + `outputKey`** 取代脆弱的长文本历史拼接，让各节点之间的数据流清晰可查；
- 用 **`google-adk-spring-ai`** 桥接 Spring AI `ChatModel`，在享受 ADK 编排与调试能力的同时，保留 Spring 生态的跨模型与工程治理优势。

把“确定性控制权”握回 Java 代码手里，AI Agent 才能真正从演示 Demo 走进企业生产系统。

---

## 参考资料

- [Google Agent Development Kit (ADK) 官方文档](https://google.github.io/adk-docs/)
- [ADK for Java 快速开始指南](https://google.github.io/adk-docs/get-started/java/)
- [ADK Workflow Agents（Sequential / Parallel / Loop）官方文档](https://google.github.io/adk-docs/agents/workflow-agents/)
- [ADK Function Tools 与 ToolContext 官方文档](https://google.github.io/adk-docs/tools-custom/function-tools/)
- [Google ADK for Java GitHub 开源仓库（`google/adk-java`）](https://github.com/google/adk-java)
- [Spring AI 官方参考文档](https://docs.spring.io/spring-ai/reference/)
