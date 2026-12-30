---
title: AI Agent Plan-and-Execute 入门：别让每一步推理都背着全量历史，用规划与执行分离控住长任务
description: 面向有 Java 与 Spring Boot 基础的开发者，讲清 Plan-and-Execute 模式如何拆分 Planner、Executor 与 Replanner，对比 ReAct 的工程取舍，并在 Spring AI 中结合结构化输出与 TodoWriteTool 落地可控的长任务编排。
date: 2026-12-14
tags:
  - AI Agent
  - LLM
  - Planning
  - Plan-and-Execute
  - Spring AI
  - Tool Calling
category: Agent 架构与编排
domain: agent-architecture
level: L1-入门
articleType: guide
---

# AI Agent Plan-and-Execute 入门：别让每一步推理都背着全量历史，用规划与执行分离控住长任务

很多 Java 开发者在写完第一个 Spring AI `ChatClient` + `@Tool` 应用后，都会顺理成章地进入下一个阶段：让模型自己边想边查、多轮调用工具，也就是经典的 **ReAct（Reasoning + Acting）** 循环。

当任务只有 1~3 步（比如“查一下这笔订单状态并回复用户”）时，ReAct 非常简单好用。但一旦业务需求变成 5~8 步的长任务——例如 **“排查异常订单批次 -> 核对订单与支付流水 -> 检索售后规则 -> 汇总根因与处理建议并生成日报”**——你会很快发现三个扎心的工程问题：

1. **上下文越滚越大，Token 费用线性甚至平方级飙升**：ReAct 每多走一步，都要把前面所有步骤的推理文本和工具返回结果重新喂给大模型。
2. **模型开始“丢三落四”（Lost in the Middle）**：上下文一长，模型经常做到第 4 步就忘了第 1 步要顺带核对的字段，或者漏掉收尾步骤。
3. **昂贵模型全程打工**：你原本只需要一个强模型把思路拆清楚，真正去调用 `queryOrder`、`queryPayment` 只需要一个更快、更便宜的轻量模型，但在单一 ReAct 循环里没法把两者拆开。

**Plan-and-Execute（规划与执行分离）** 正是为了解决长任务中的**成本失控、步骤遗漏与职责混杂**而演化出的核心 Agent 架构模式。

> **版本与边界说明**：本文的设计模式参考 Wang 等人在 ACL 2023 提出的 *Plan-and-Solve Prompting*、LangChain / LangGraph 的 Plan-and-Execute 编排范式，以及 Anthropic《Building effective agents》的工程边界原则。文中的 Java 编排示例基于 **Spring AI 2.x** 的 `ChatClient` 与 `.entity(...)` 结构化输出能力；显式清单示例使用社区工具库 `org.springaicommunity:spring-ai-agent-utils`（截至 2026 年公开资料的 `0.14.0` 版本，面向 Spring AI 2.0/2.1+，不兼容 1.x）中的 `TodoWriteTool`。文中 `ExecutionPlan`、`StepExecutionResult`、`PlanAndExecuteAgentService` 均为应用层示例类，不是 Spring AI 内置固定 API；社区库仍在快速演进，生产接入前请以实际锁定版本的源码和官方文档为准。

---

## 一、背景与问题：为什么 ReAct 跑长任务容易“越跑越贵、越跑越偏”？

如果用 Java 后端开发最熟悉的场景来类比：

- **ReAct 循环**，就像让一位资深架构师从头到尾亲自敲每一行 SQL 和脚本：每查回一张表，都要把前面查过的所有表数据重新读一遍，再决定下一条 SQL 写什么。
- **Plan-and-Execute**，则是先让架构师看一眼需求，拆出一条清晰的 5 步任务清单（`ExecutionPlan`），然后把每一步拆成独立工单，交给执行器逐项完成；执行过程中如果发现某一步查出异常，再把关键摘要报给重规划器微调剩余工单。

这两种模式在长任务场景下的核心差异，可以用一张表直接看清：

| 维度 | 传统 ReAct 循环 | Plan-and-Execute（规划与执行分离） |
| --- | --- | --- |
| **规划时机** | 走一步想一步（隐式、即时规划） | 先看全局拆出显式步骤，再逐项执行（支持动态重规划） |
| **每步上下文体积** | 持续膨胀（累加全量历史对话与工具原始输出） | **按步隔离**（执行器只看当前步骤目标 + 前序精简摘要） |
| **模型成本结构** | 全程使用同一个高能力模型 | **强弱分层**：强模型做规划/重规划，轻量模型做工具执行 |
| **进度可观测性** | 只看到零散工具调用日志，难知整体进度 | 天生有一份结构化步骤列表，方便前端展示进度条与人工审批 |
| **最大短板** | 容易丢失中间步骤、长链条费用高 | 前期多一次规划调用（首字延迟略增），环境剧变时依赖重规划 |

---

## 二、核心概念：拆开看 Plan-and-Execute 的三个角色与两种落地形态

初学者最容易把“写了个计划列表”和“Plan-and-Execute 架构”混为一谈。在工程实现里，我们先分清**三个核心角色**和**两种落地形态**。

### 1. 三个核心角色

```text
用户目标
  │
  ▼
[1. Planner（规划器）] ── 生成结构化 ExecutionPlan（S1, S2, S3...）
  │
  ▼
[2. Executor（执行器）] ── 每次只领取“当前 1 步”，带最小工具集执行并输出精简结果
  │
  ▼
[3. Replanner（重规划器）]
  ├─ 任务已满足验收条件 ──▶ 汇总最终结论并结束
  └─ 需要调整或继续下一步 ──▶ 更新剩余步骤（受 maxReplanRounds 限制）──▶ 回到 Executor
```

1. **Planner（规划器）**：只负责“看目标、定路线”。它接收用户请求与可用能力摘要，输出一份强类型的步骤列表（例如 Java `record ExecutionPlan`）。**关键约束：规划阶段尽量不挂载写操作工具**，防止模型一边规划一边就把库改了。
2. **Executor（执行器）**：只负责“把当前这一步做完”。它不需要知道 10 轮前用户说了什么废话，只需要拿到“当前步骤目标 + 前面步骤沉淀下来的关键事实摘要”，配合完成这一步所需的最小工具子集（Tool Calling / RAG），返回结构化的步骤产出。
3. **Replanner（重规划器）**：负责“看结果、调方向”。因为真实世界不是静态的——原本计划查 3 个接口，结果第 1 步发现订单根本不存在，那第 2、3 步就没有继续执行的必要。Replanner 会结合已完成步骤的产出，决定是继续按原计划走下一步、修改剩余步骤，还是提前收敛给出结论。

### 2. 两种常见工程形态（别选错起点）

在 Spring AI 体系里，显式规划通常有两条落地路径：

| 形态 | 核心机制 | 能否实现模型强弱分层 | 上下文是否真正隔离 | 适用阶段 |
| --- | --- | --- | --- | --- |
| **形态 A：单 Agent 显式清单（`TodoWriteTool`）** | 仍在单个 `ChatClient` 工具循环内运行，由工具强迫模型先写并持续维护 `pending / in_progress / completed` 清单 | 否（同一 `ChatClient` 循环） | 否（同一会话上下文） | 希望以极低改造成本解决“丢步”和“前端看不到进度” |
| **形态 B：独立拆分式状态机（Planner + Executor + Replanner）** | 在 Java 代码中显式拆成两次以上的独立 `ChatClient` 调用，用 Java `record` 传递计划与精简摘要 | **是**（可配置两个不同的 `ChatClient`） | **是**（每步只带必要摘要） | 后台长任务、多步分析、需要严格降本或执行前审批 |

> **小白特别注意**：`TodoWriteTool` 解决的是**“模型忘了自己在干嘛”**和**“人类看不清进度”**，但它依然是在单次 Agent 会话窗口里打转；只有把 **Planner 和 Executor 拆成独立调用**，才能真正拿到**上下文隔离**和**强弱模型分层降本**的架构红利。

---

## 三、适用场景与不适用场景（工程边界）

遵循 Anthropic 在《Building effective agents》中反复强调的原则——**优先用最简单的方案，确有必要再增加复杂度**。千万不要因为学会了 Plan-and-Execute，就把所有 AI 接口都改造成“先规划再执行”。

### 适用场景

1. **4~10 步且骨架可预期的多步任务**：例如“盘点异常订单 -> 关联支付状态 -> 对照退赔规则 -> 输出复盘报告”，在第一步动手前，模型已经能列出大致的 4~5 个阶段目标。
2. **有明确降本或延迟分层诉求的后台任务**：需要高智力模型做全局拆解与复核，但中间大量只读查数、摘要提取可以用高性价比小模型完成。
3. **执行前需要“先审计划、再动手”的高风险场景**：Planner 输出结构化 `ExecutionPlan` 后，你可以无缝接入确定性的 Java 校验器（可参考本博客的 [AI Agent 计划校验入门](/articles/ai-agent-plan-validation-for-java-beginners)）或人工审批拦截，确认计划合规后再放行给 Executor。
4. **需要向用户展示明确进度看板的交互**：比如工单排查助手、代码诊断助手，前端希望实时看到“共 4 步，正在执行第 2 步”。

### 不适用场景

1. **1~2 步就能解决的简单问答或单次工具调用**：比如“查快递单号 SF123 到哪了”。强行先调一次 Planner 再调 Executor，只会白白多花一倍首字响应时间（TTFT）和额外输入 Token。
2. **高度未知的强探索型盲查**：例如“系统突然 CPU 100%，但没有任何前置线索”，每查一条日志才决定下一个排查方向。这种场景预设计划几乎必然在第一步就失效，直接用有上限的 ReAct 循环（或参考 [AI Agent ReAct 模式入门](/articles/ai-agent-react-pattern-for-java-beginners)）更自然。
3. **对首字延迟极其敏感的实时流式闲聊/语音对话**：用户希望 500ms 内看到第一个字，不适合先同步等待一份完整 JSON 计划生成。

---

## 四、工程落地思路：订单异常排查与复盘助手

我们以一个贴近 Java 后端日常运维/研发支持的真实场景为例：**“订单异常排查与处理建议助手”**。

### 业务诉求

运营同学输入一段排查请求：
> “帮我排查异常批次 `BATCH-20261214` 里的重点订单 `ORD-9001`，核对下单与支付状态，确认是否命中平台超时赔付规则，并给出最终排查结论。”

### 架构拆分

为了避免每步推理都背着原始工具大报文，我们在 Spring Boot 中按下面五步设计：

1. **强类型计划契约（Java `record`）**：定义 `PlanStep`、`ExecutionPlan` 与 `ReplanDecision`，利用 Spring AI `ChatClient` 的 `.entity(...)` 自动生成 JSON Schema 并反序列化，不靠正则表达式手抠文本。
2. **双客户端隔离（模型与工具双重隔离）**：
   - `plannerChatClient`：绑定强能力模型（仅负责规划与重规划），**不注册任何写操作工具**，只通过 System Prompt 了解“系统拥有哪些只读能力标签”。
   - `executorChatClient`：绑定响应更快、单价更低的轻量模型，只挂载受控的只读业务工具（订单查询、支付流水查询、规则检索）。
3. **按步上下文隔离**：执行第 $k$ 步时，Java 编排代码只把 `当前步骤描述` + `前序步骤的精简结论摘要`（不超过几句话）传给 `executorChatClient`，绝不把第 1 步返回的 200 行 JSON 原文一路透传到第 5 步。
4. **确定性步数与重规划熔断**：在 Java 代码层硬编码 `MAX_TOTAL_STEPS` 和 `MAX_REPLAN_ROUNDS`。一旦触发上限，立即抛出可控业务异常或停止循环并明确告知未完成原因，不靠模型自觉停下。
5. **进度外化（可选扩展）**：如果团队当前只是单个 ReAct Agent 容易漏步，则先用 `spring-ai-agent-utils` 的 `TodoWriteTool` 外化任务清单，并通过 `todoEventHandler` 推给前端或日志。

---

## 五、Java / Spring AI 代码与配置示例

下面提供两种贴近 Spring AI 2.x 工程实践的完整参考实现，你可以按团队当前阶段选择起步方案。

### 方案 A：基于 Spring AI `ChatClient` 的 Planner + Executor + Replanner 状态机

#### 1. 定义强类型计划与执行状态模型

```java
package com.llcoding.agent.planexecute;

import java.util.List;

/**
 * 单个规划步骤。
 *
 * @param stepId      步骤编号（如 S1、S2）
 * @param goal        当前步骤需要达成的具体目标
 * @param capability  建议使用的能力类别（如 ORDER_QUERY、PAYMENT_QUERY、POLICY_SEARCH）
 */
public record PlanStep(
        String stepId,
        String goal,
        String capability
) {
}

/**
 * 规划器输出的结构化执行计划。
 *
 * @param summary 整体排查思路的一句话概括
 * @param steps   有序步骤列表（建议控制在 3~7 步）
 */
public record ExecutionPlan(
        String summary,
        List<PlanStep> steps
) {
}

/**
 * 单个步骤执行完成后的精简结果记录，避免将原始大报文带入后续所有步骤。
 *
 * @param stepId  步骤编号
 * @param goal    步骤目标
 * @param summary 执行器提炼的关键事实摘要
 */
public record StepOutcome(
        String stepId,
        String goal,
        String summary
) {
}

/**
 * 重规划器在每步结束后做出的流转决策。
 *
 * @param completed      是否已经具备足够依据输出最终结论
 * @param finalAnswer    当 completed 为 true 时，输出给用户的最终结论
 * @param remainingSteps 当 completed 为 false 时，更新后的待执行步骤列表
 */
public record ReplanDecision(
        boolean completed,
        String finalAnswer,
        List<PlanStep> remainingSteps
) {
}
```

#### 2. 编写 Plan-and-Execute 编排服务

```java
package com.llcoding.agent.planexecute;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.List;
import java.util.stream.Collectors;

/**
 * Plan-and-Execute 长任务编排服务。
 *
 * <p>核心职责：将“全局规划 / 动态重规划”与“单步工具执行”拆分为两个独立的 ChatClient，
 * 实现上下文按步隔离、强弱模型分层以及确定性的步数上限控制。</p>
 */
@Service
public class PlanAndExecuteAgentService {

    private static final Logger log = LoggerFactory.getLogger(PlanAndExecuteAgentService.class);

    /**
     * 允许执行的最大总步数，防止异常场景下无限推进。
     */
    private static final int MAX_TOTAL_STEPS = 8;

    /**
     * 允许重规划的最大次数，防止 Replanner 反复改计划导致死循环。
     */
    private static final int MAX_REPLAN_ROUNDS = 4;

    private final ChatClient plannerChatClient;
    private final ChatClient executorChatClient;

    /**
     * 注入职责分离的两个模型客户端。
     *
     * @param plannerChatClient  高推理能力模型客户端（不挂载业务写工具，仅输出结构化计划与决策）
     * @param executorChatClient 轻量模型客户端（仅挂载当前领域所需的只读工具）
     */
    public PlanAndExecuteAgentService(
            @Qualifier("plannerChatClient") ChatClient plannerChatClient,
            @Qualifier("executorChatClient") ChatClient executorChatClient) {
        this.plannerChatClient = plannerChatClient;
        this.executorChatClient = executorChatClient;
    }

    /**
     * 执行 Plan-and-Execute 主循环。
     *
     * @param userGoal 用户的原始排查或分析目标
     * @return 经过多步核查后生成的最终结论
     */
    public String execute(String userGoal) {
        if (userGoal == null || userGoal.isBlank()) {
            throw new IllegalArgumentException("任务目标不能为空");
        }

        // 1. 初始规划阶段：由 Planner 一次性产出粗粒度执行计划（3~6 步为宜）
        ExecutionPlan initialPlan = createInitialPlan(userGoal);
        if (initialPlan == null || initialPlan.steps() == null || initialPlan.steps().isEmpty()) {
            throw new IllegalStateException("Planner 未能生成有效执行步骤");
        }

        List<PlanStep> pendingSteps = new ArrayList<>(initialPlan.steps());
        List<StepOutcome> completedOutcomes = new ArrayList<>();
        int executedSteps = 0;
        int replanRounds = 0;

        log.info("初始计划生成完成，共 {} 步，思路：{}", pendingSteps.size(), initialPlan.summary());

        // 2. 主执行循环：按步推进，并受总步数硬上限保护
        while (!pendingSteps.isEmpty() && executedSteps < MAX_TOTAL_STEPS) {
            PlanStep currentStep = pendingSteps.remove(0);
            executedSteps++;

            // MAIN：Executor 只接收“当前步目标 + 前序精简摘要”，绝不携带全量原始历史
            String stepSummary = runSingleStep(currentStep, completedOutcomes);
            completedOutcomes.add(new StepOutcome(currentStep.stepId(), currentStep.goal(), stepSummary));

            log.info("步骤 [{}] 执行完成（累计第 {}/{} 步）", currentStep.stepId(), executedSteps, MAX_TOTAL_STEPS);

            // 若原本计划的最后一步已完成，仍建议经过一次收敛评估，决定是否可以结案
            if (replanRounds >= MAX_REPLAN_ROUNDS && !pendingSteps.isEmpty()) {
                throw new IllegalStateException("超出最大重规划次数上限：" + MAX_REPLAN_ROUNDS);
            }

            // 3. 重规划评估：判断是否已经可以收口，或需要调整后续步骤
            replanRounds++;
            ReplanDecision decision = replan(userGoal, completedOutcomes, pendingSteps);
            if (decision == null) {
                throw new IllegalStateException("Replanner 返回空决策，终止执行");
            }

            if (decision.completed()) {
                return decision.finalAnswer();
            }

            pendingSteps = decision.remainingSteps() == null
                    ? new ArrayList<>()
                    : new ArrayList<>(decision.remainingSteps());
        }

        // 若未在循环中提前收敛且超出最大步数，直接显式失败，避免输出未经核实的结果
        throw new IllegalStateException("任务在最大步数上限（" + MAX_TOTAL_STEPS + "）内未完成收敛");
    }

    /**
     * 调用 Planner 生成初始执行计划。
     *
     * @param userGoal 用户目标
     * @return 结构化执行计划
     */
    private ExecutionPlan createInitialPlan(String userGoal) {
        return plannerChatClient.prompt()
                .system("""
                        你是订单排查架构师，只负责拆解任务计划，不要编造业务数据。
                        可用执行能力包括：ORDER_QUERY（查询订单）、PAYMENT_QUERY（查询支付流水）、POLICY_SEARCH（检索赔付规则）。
                        请拆解为 3~6 个清晰、可验证的粗粒度步骤，不要拆得过碎。
                        """)
                .user("请为以下任务制定执行计划：\n" + userGoal)
                .call()
                // 使用 Spring AI 结构化输出，将模型输出直接映射为强类型 Java record
                .entity(ExecutionPlan.class);
    }

    /**
     * 调用 Executor 执行单个步骤。
     *
     * @param currentStep       当前待执行步骤
     * @param completedOutcomes 前序已完成步骤的精简摘要列表
     * @return 当前步骤提炼后的关键事实摘要
     */
    private String runSingleStep(PlanStep currentStep, List<StepOutcome> completedOutcomes) {
        String priorContext = completedOutcomes.isEmpty()
                ? "无前序步骤结果。"
                : completedOutcomes.stream()
                        .map(item -> "- [" + item.stepId() + "] " + item.goal() + " => " + item.summary())
                        .collect(Collectors.joining("\n"));

        return executorChatClient.prompt()
                .system("""
                        你是专注单步执行的技术助手。
                        请严格调用工具核实当前步骤所需数据，只返回简明、客观的事实摘要（200字以内），不要擅自跳过或猜测下一步。
                        """)
                .user("""
                        当前待执行步骤：[%s] %s（能力类别：%s）
                        前序已完成事实摘要：
                        %s
                        """.formatted(currentStep.stepId(), currentStep.goal(), currentStep.capability(), priorContext))
                .call()
                .content();
    }

    /**
     * 调用 Replanner 评估当前进展并决定下一步动作。
     *
     * @param userGoal          原始目标
     * @param completedOutcomes 已完成步骤摘要
     * @param remainingSteps    当前剩余待执行步骤
     * @return 重规划决策
     */
    private ReplanDecision replan(
            String userGoal,
            List<StepOutcome> completedOutcomes,
            List<PlanStep> remainingSteps) {
        String doneText = completedOutcomes.stream()
                .map(item -> "- [" + item.stepId() + "] " + item.goal() + " => " + item.summary())
                .collect(Collectors.joining("\n"));

        String todoText = remainingSteps.isEmpty()
                ? "原计划步骤已全部走完。"
                : remainingSteps.stream()
                        .map(step -> "- [" + step.stepId() + "] " + step.goal())
                        .collect(Collectors.joining("\n"));

        return plannerChatClient.prompt()
                .system("""
                        你是任务重规划器。请对照原始目标和已完成事实，判断：
                        1. 如果信息已足够回答用户原始问题，将 completed 设为 true，并填写 finalAnswer；
                        2. 如果仍需继续，将 completed 设为 false，并在 remainingSteps 中给出精简的后续步骤（无需重复已完成步骤）。
                        """)
                .user("""
                        原始目标：%s

                        已完成步骤与结果：
                        %s

                        原计划剩余步骤：
                        %s
                        """.formatted(userGoal, doneText, todoText))
                .call()
                .entity(ReplanDecision.class);
    }
}
```

> **落地细节提示**：如果上面的 `PlanStep` 包含写操作（例如发起退款），务必在 `createInitialPlan` 或 `replan` 返回后、进入 `runSingleStep` 前，经过一层确定性的 Java 校验器（白名单、租户归属、额度审批门禁），不要把安全边界寄托在 Prompt 上。

---

### 方案 B：如果暂时不想拆成双客户端，先用 `TodoWriteTool` 外化计划

如果你当前的业务只是一个运行中的单 Agent（例如研发辅助助手、工单诊断对话机器人），暂时不想把架构改造成独立状态机，只想解决**“多步任务做到一半忘步骤”**和**“前端看不到进展”**，可以引入 `spring-ai-agent-utils` 提供的 `TodoWriteTool`。

#### 1. 引入 Maven 依赖

```xml
<dependency>
    <groupId>org.springaicommunity</groupId>
    <artifactId>spring-ai-agent-utils</artifactId>
    <!-- 面向 Spring AI 2.0 / 2.1+ 体系，不兼容 Spring AI 1.x -->
    <version>0.14.0</version>
</dependency>
```

#### 2. 在 Spring Boot 中装配 `TodoWriteTool` 与进度监听器

`TodoWriteTool` 的核心设计在于两件事：第一，它要求模型维护带 `pending`、`in_progress`、`completed` 状态的任务清单，并约束**同一时刻最多只能有一个任务处于 `in_progress`**；第二，它提供 `todoEventHandler` 回调，让你在清单每次变更时实时拿到最新状态并推送给日志或 SSE 前端。

```java
package com.llcoding.agent.todo;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springaicommunity.agent.tools.TodoWriteTool;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.MessageChatMemoryAdvisor;
import org.springframework.ai.chat.memory.MessageWindowChatMemory;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * 基于 TodoWriteTool 的显式任务清单配置示例。
 *
 * <p>适用于单个 ChatClient 工具循环内需要显式拆解 3 步以上任务、
 * 并向外部实时暴露进度的场景。</p>
 */
@Configuration
public class TodoAgentConfiguration {

    private static final Logger log = LoggerFactory.getLogger(TodoAgentConfiguration.class);

    /**
     * 构建带显式任务清单跟踪能力的 ChatClient。
     *
     * @param builder        Spring AI 自动注入的 ChatClient 构造器
     * @param eventPublisher Spring 应用事件发布器，用于向 SSE/WebSocket 转发进度
     * @param readOnlyTools  受控的只读业务工具 Bean（示例）
     * @return 配置完成且具备进度可观测性的 ChatClient
     */
    @Bean
    public ChatClient todoTrackingChatClient(
            ChatClient.Builder builder,
            ApplicationEventPublisher eventPublisher,
            OrderDiagnosisTools readOnlyTools) {

        // MAIN：通过 todoEventHandler 监听任务清单变化，把内部推进状态外化为工程事件
        TodoWriteTool todoWriteTool = TodoWriteTool.builder()
                .todoEventHandler(event -> {
                    var todos = event.todos();
                    long completedCount = todos.stream()
                            .filter(item -> item.status() == TodoWriteTool.Todos.Status.completed)
                            .count();
                    log.info("Agent 任务清单更新：已完成 {}/{}", completedCount, todos.size());
                    // 发布 Spring 事件，由下游控制器通过 SSE 推送给前端进度条
                    eventPublisher.publishEvent(new AgentTodoProgressEvent(todos));
                })
                .build();

        return builder
                .defaultSystem("""
                        你是订单异常排查助手。
                        当任务包含 3 个及以上步骤时，请先调用 TodoWrite 工具列出任务清单；
                        开始某一步前将其标记为 in_progress，完成后立即更新为 completed，确保一次只推进一个任务。
                        """)
                // 注册 TodoWriteTool 与业务只读工具
                .defaultTools(todoWriteTool, readOnlyTools)
                // 多轮任务追踪需要保留窗口记忆，防止后续轮次丢失前序清单上下文
                .defaultAdvisors(
                        MessageChatMemoryAdvisor.builder(
                                MessageWindowChatMemory.builder().maxMessages(30).build()
                        ).build()
                )
                .build();
    }
}
```

---

## 六、常见坑与避坑清单

把 Plan-and-Execute 真正放到生产环境时，下面 6 个坑几乎是每个 Java 团队都会踩一遍的：

1. **坑 1：Planner 一次拆出 12~15 个过细步骤，第一步报错后面全作废**
   - **原因**：把自然语言步骤写得太细（例如连“解析字段 A、校验字段 B”都算独立步骤），计划极度脆弱。
   - **做法**：在 Planner 提示词里明确要求输出 **3~7 个粗粒度里程碑**，具体子动作交给单步 Executor 内的少量工具调用消化。
2. **坑 2：名义上做了 Plan-and-Execute，结果还是把全量历史和原始大报文传给 Executor**
   - **原因**：直接把 `ChatMemory` 挂载到 `executorChatClient`，或者把前一步工具返回的 50KB JSON 原封不动拼进下一步 prompt。
   - **做法**：Executor 保持**无全局记忆或仅传精简 `StepOutcome.summary()`**；大块结果应走外部存储引用（可参考 [AI Agent 大结果制品化入门](/articles/ai-agent-large-result-artifact-management-for-java-beginners)）。
3. **坑 3：Replanner 陷入“失败 -> 修改计划 -> 再失败 -> 再改计划”死循环**
   - **原因**：只检查了 `pendingSteps.isEmpty()`，没有对重规划次数设限。
   - **做法**：在 Java 代码中同时设置 `MAX_TOTAL_STEPS` 和 `MAX_REPLAN_ROUNDS` 两道硬熔断，并区分“瞬时超时”和“参数/权限类确定性失败”，确定性失败不应继续重规划。
4. **坑 4：把 `TodoWriteTool` 当成“强约束工作流引擎”**
   - **原因**：误以为挂上 `TodoWriteTool`，模型就 100% 不会越权或跳步。
   - **做法**：`TodoWriteTool` 约束的是任务清单数据结构（例如单 `in_progress`），至于“必须先核实本人订单再输出结论”，仍需在 Java 工具代码或状态机中做确定性校验。
5. **坑 5：Planner 阶段挂载了写操作工具或过多无关工具**
   - **原因**：图省事给 Planner 和 Executor 共用了同一个 `ChatClient` Bean。
   - **做法**：Planner 尽量保持“零写工具”，只暴露能力清单或元数据；高风险写操作单独收口在受审批门禁保护的执行节点中。
6. **坑 6：重规划后没有记录计划演进轨迹，线上排障一头雾水**
   - **原因**：`pendingSteps` 在内存里被覆盖，事后无法知道第 2 轮为什么被删掉了第 4 步。
   - **做法**：每次生成或重写计划时记录递增的 `planVersion`、触发重规划的 `StepOutcome` 和 Token 消耗统计，方便复盘与成本核算。

---

## 七、实践建议：Java 团队的渐进式演进路线

如果你正在从零搭建或改造一个 Spring AI Agent，建议按下面四步演进，而不是一步到位堆砌最重架构：

1. **第 1 步（单步/浅层任务）**：先用单个 `ChatClient` + `@Tool` 跑通最小闭环，重点把工具的输入参数校验、错误返回契约和最大调用轮次做扎实。
2. **第 2 步（出现多步遗忘）**：当任务稳定超过 3~5 步、出现遗漏或用户需要看进度条时，优先接入 `TodoWriteTool`（或同类显式清单机制），用极小成本把执行过程显式化。
3. **第 3 步（出现成本/上下文瓶颈或强审需求）**：按本文方案 A 拆成独立的 **Planner + Executor + Replanner**，实现强弱模型分层、按步上下文隔离，以及执行前的计划校验/人工审批。
4. **第 4 步（需要断点恢复、持久化与多分支子图）**：当任务横跨数小时人工审批或需要节点级状态持久化与回放时，再引入类似 **LangGraph4j** 的状态图引擎托管检查点（可参考 [LangGraph4j + Spring AI 入门](/articles/langgraph4j-spring-ai-state-graph-for-java-beginners)）。

---

## 八、总结

Plan-and-Execute 不是为了“炫技多写几层抽象”，而是把长任务从“每步都背着全量历史在黑暗里摸索”变成**“先看清全局路线、再按步隔离执行、最后依据真实结果动态收口”**的工程结构：

- **Planner** 负责看全局与拆里程碑，避免迷失方向；
- **Executor** 负责小上下文 + 最小工具集单步推进，控住 Token 成本与幻觉风险；
- **Replanner + Java 硬上限** 负责在环境变化时及时纠偏并保证必然收敛；
- 当只需要单 Agent 显式进度与防丢步时，也可以先借助 Spring AI 社区的 `TodoWriteTool` 轻量落地。

---

## 九、参考资料

- [Plan-and-Solve Prompting: Improving Zero-Shot Chain-of-Thought Reasoning by Large Language Models (ACL 2023 / arXiv:2305.04091)](https://arxiv.org/abs/2305.04091)
- [LangChain Blog - Planning Agents](https://blog.langchain.com/planning-agents/)
- [LangGraph Documentation](https://langchain-ai.github.io/langgraph/)
- [Anthropic - Building effective agents](https://www.anthropic.com/engineering/building-effective-agents)
- [Spring Blog - Spring AI Agentic Patterns (Part 3): Why Your AI Agent Forgets Tasks (And How to Fix It)](https://spring.io/blog/2026/01/20/spring-ai-agentic-patterns-3-todowrite)
- [Spring AI Reference - Structured Output Converter](https://docs.spring.io/spring-ai/reference/api/structured-output-converter.html)
- [GitHub - spring-ai-community/spring-ai-agent-utils](https://github.com/spring-ai-community/spring-ai-agent-utils)
