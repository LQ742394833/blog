---
title: LangChain4j Agentic + Spring Boot 入门：用声明式工作流与 AgenticScope 编排可控的 Java 多智能体
description: 面向有 Java 与 Spring Boot 基础的开发者，系统拆解 langchain4j-agentic 的 @Agent、AgenticScope、五大编排器（顺序/并行/循环/条件/Supervisor）、错误恢复与 AgentListener 可观测性，并提供可落地的 Spring Boot 售后工单多智能体示例与避坑指南。
date: 2026-12-19
tags:
  - AI Agent
  - LLM
  - LangChain4j
  - Spring Boot
  - Multi-Agent
  - Workflow
  - Tool Calling
category: Agent 架构与编排
domain: agent-architecture
level: L2-实战
articleType: practice
---

# LangChain4j Agentic + Spring Boot 入门：用声明式工作流与 AgenticScope 编排可控的 Java 多智能体

很多 Java 开发者在 Spring Boot 项目里用上 LangChain4j 的 `@AiService` 和 `@Tool` 后，很快会发现一个分水岭：

- 做**单轮问答**或**1~2 个简单工具调用**时，一个 `@AiService` 接口写得非常顺手；
- 一旦业务变成“**先识别工单意图 → 再并发查订单与风控 → 按类型走技术排查或退款起草 → 合规自检不通过就打回重写 → 高金额必须人工点确认**”，把所有逻辑塞进一个超级 `@SystemMessage` 里立刻就会失控：步骤偶发漏跑、本可并发的查询被串行执行、中间结果互相覆盖、出了问题根本不知道哪一步翻了车。

如果你之前已经看过本博客的 [LangGraph4j + Spring AI 入门](/articles/langgraph4j-spring-ai-state-graph-for-java-beginners) 或 [Google ADK for Java + Spring AI 入门](/articles/google-adk-java-spring-ai-workflow-agents-for-beginners)，可能会问：**如果我的团队技术栈本身就是 LangChain4j，有没有原生、不用再硬拼胶水代码的多智能体编排方案？**

答案就是 LangChain4j 官方提供的 **`langchain4j-agentic`** 模块（Maven 坐标 `dev.langchain4j:langchain4j-agentic`）。它把单智能体封装为带 `@Agent` 的声明式 Java 接口，用 **`AgenticScope`** 做多 Agent 之间的共享黑板，并通过 **`AgenticServices`** 提供顺序、并行、循环、条件分支和 Supervisor 等编排器，让你像写普通 Java 服务一样把“确定性控制流”和“概率性大模型推理”清晰拆开。

> **版本与边界说明**：本文依据截至 **2026 年 12 月** 可核对的 LangChain4j 官方文档（`docs.langchain4j.dev`）、官方仓库教程 `docs/docs/tutorials/agents.md` 与 `dev.langchain4j:langchain4j-agentic` 模块源码编写。需要特别提醒两点：第一，`langchain4j-agentic` 在 LangChain4j `1.x` 体系中仍处于 **Beta / `@Experimental` 演进阶段**（例如 Maven Central 在 2026 年 12 月已发布到 `1.25.0-beta35`），注解属性或构建器细节在后续小版本中仍可能调整；第二，LangChain4j 对 **Spring Boot 3（3.5+）** 与 **Spring Boot 4（4.0+）** 分别提供 `-spring-boot-starter` 和 `-spring-boot4-starter` 两套 Starter，升级基座时需对应替换。文中 `SupportTicketWorkflowConfig`、`AfterSalesTools` 等业务类为贴合企业场景的演示代码，实际接入请以项目锁定的 BOM 与依赖版本文档为准。

---

## 一、背景与问题：为什么单个 `@AiService` 撑不住复杂业务流水线？

假设你在为一家电商公司开发**智能售后工单处理系统**。每条用户工单进来后，必须严格遵循以下业务规则：

1. **意图分诊**：判断工单属于 `TECHNICAL`（设备故障/使用咨询）还是 `REFUND`（退货赔付申请）。
2. **并行取证**：同时查询“订单与签收状态”以及“用户近 90 天风控画像”，减少接口等待时间。
3. **条件分流**：
   - 如果是 `TECHNICAL`，交给技术支持 Agent 结合知识库给出排查步骤；
   - 如果是 `REFUND`，交给退款起草 Agent 根据订单金额与签收时间生成赔付建议。
4. **合规质检循环**：所有退款建议必须经过合规审核 Agent 检查（不得泄露内部风控阈值、必须附带真实订单号），不通过则打回修改，最多修改 3 轮。
5. **人工审批门禁（Human-in-the-Loop）**：若建议赔付金额超过阈值，必须暂停流程等待人工客服确认，不能让模型直接把钱退出去。

如果只用单个 `@AiService` 硬扛，线上通常会出现四类典型故障：

| 工程痛点 | 单体 `@AiService` 的常见表现 | `langchain4j-agentic` 的解决方式 |
| --- | --- | --- |
| **流程不可控** | 模型把“先查风控再出建议”当参考，遇到复杂话术时直接跳过风控 | 用 `sequenceBuilder` / `conditionalBuilder` 把主干流程写死在 Java 代码里 |
| **延迟下不去** | 本可同时查的订单库和风控库，被模型一轮一轮串行调用 | 用 `parallelBuilder` + 自定义 `Executor` 并发拉起两个子 Agent |
| **上下文串台与污染** | 所有工具输出和中间草稿混在同一个对话历史里，越往后越容易看花 | 用 `AgenticScope` 按 `outputKey` 精确读写结构化状态字段 |
| **缺少防失控与排障手段** | 自检循环停不下来、报错直接抛 500、线上难还原调用链 | 提供 `maxIterations`、`errorHandler`、`AgentListener` / `AgentMonitor` |

---

## 二、核心概念：用 Java 后端视角看懂 `langchain4j-agentic` 的五大设计

刚上手时，不必去背所有类，先把下面五个核心零件放进你的 Java 架构认知里就够了。

### 1. `@Agent`：把一个“专注单一职责的 AI 能力”做成标准零件

在普通 LangChain4j 开发中，我们用 `@AiService` 定义面向用户的聊天接口；而在 `langchain4j-agentic` 中，每个参与协作的子智能体通过 **`dev.langchain4j.agentic.Agent`**（即 `@Agent`）注解声明在接口方法上：

- **`outputKey`**：指定这个 Agent 执行完成后，把返回值写进共享上下文 `AgenticScope` 的哪个键里。
- **`description`**：用自然语言说明“这个 Agent 擅长干什么”。在 `supervisorBuilder` 等动态调度场景下，Supervisor 模型就是靠读每个子 Agent 的 `description` 来决定把任务派给谁的。
- **`@V("...")`**：把入参或 `AgenticScope` 里已有的状态字段绑定到 `@UserMessage` / `@SystemMessage` 的 `{{变量名}}` 占位符中。

你可以把它理解成 Spring 里的一个专职 `@Service` 方法：**只干一件事、输入边界清楚、输出写到约定好的字段里**。

### 2. `AgenticScope`：多智能体之间的“共享黑板”

`dev.langchain4j.agentic.scope.AgenticScope` 是整条工作流运行期间的共享上下文容器，就像微服务编排里的流程上下文（Workflow Context）：

```text
AgenticScope（单次运行共享的状态黑板）
 ├── query        : "订单 ORD-9021 屏幕碎了申请退货退款"   <-- 初始入参
 ├── category     : REFUND                                <-- TicketClassifier 写入 (outputKey="category")
 ├── orderInfo    : { amount: 2680, signedDays: 3 }       <-- OrderLookupAgent 写入 (outputKey="orderInfo")
 ├── riskInfo     : { riskLevel: "LOW", returns90d: 1 }   <-- RiskCheckAgent 写入 (outputKey="riskInfo")
 ├── draftReply   : "经核实订单..."                       <-- RefundDraftAgent 写入/覆盖 (outputKey="draftReply")
 └── auditStatus  : "APPROVED"                            <-- ComplianceReviewer 写入 (outputKey="auditStatus")
```

它的工程价值在于两点：

1. **按键传递，不靠转发整段聊天记录**：下游 Agent 只需要 `@V("orderInfo")` 和 `@V("riskInfo")`，不用把上游所有推理过程和系统提示词再吞一遍，大幅省下 Token 也降低了注意力分散。
2. **默认内存态，支持 SPI 持久化扩展**：默认情况下 `AgenticScope` 驻留在内存中；如果涉及长暂停或人工审批恢复，可通过 `AgenticScopePersister` 挂载自定义的 `AgenticScopeStore`（如数据库或 Redis），把作用域状态持久化下来。

### 3. `AgenticServices` 五大编排原语（可任意嵌套）

`dev.langchain4j.agentic.AgenticServices` 是核心工厂类，除了用 `agentBuilder(MyAgent.class)` 创建单个 Agent 外，还提供五种工作流构建器：

| 构建器 | 编排语义 | Java 工程类比 | 适用节点类型 |
| --- | --- | --- | --- |
| `sequenceBuilder()` | 严格按声明顺序串行执行 | Pipeline / 责任链 | 有前后依赖的步骤（先分诊再起草） |
| `parallelBuilder()` | 并发拉起多个子 Agent，全部完成后汇总 | `CompletableFuture.allOf(...)` | 互相独立的多路取证（查订单 + 查风控） |
| `conditionalBuilder()` | 根据 `AgenticScope` 状态路由到命中分支 | `if / else` / `switch` 路由器 | 技术咨询 vs 退款赔付分流 |
| `loopBuilder()` | 反复执行子 Agent，直到满足退出条件或达上限 | 带 `maxIterations` 的 `while` 循环 | 起草 → 质检 → 修订自检环 |
| `supervisorBuilder()` | 由一个大模型 Supervisor 动态决定调用谁、调几次 | 动态任务调度器 / 总控经理 | 路径高度不固定、需动态拆解的开放任务 |

**非常关键的一点**：所有编排器产出的工作流本身也实现了 Agent 抽象（强类型接口或 `UntypedAgent`），因此你可以**把 `parallelBuilder` 嵌进 `sequenceBuilder`，再把 `loopBuilder` 塞进 `conditionalBuilder`**，自由拼出企业级多智能体流水线。

### 4. `Supervisor` 响应策略与确定性编排的边界

当你使用 `supervisorBuilder()` 时，LangChain4j 提供了 `SupervisorResponseStrategy` 来控制最后怎么收口返回结果：

- **`LAST`**（通常为默认）：直接返回最后一个被调用子 Agent 的输出。
- **`SUMMARY`**：由 Supervisor 综合所有子 Agent 的执行结果，生成一份汇总答复。
- **`SCORED`**：借助评分器对多个候选结果打分并挑选最优结果。

但记住一条工程铁律：**能用 `sequence` + `parallel` + `conditional` + `loop` 写清楚的业务流，就不要一上来甩给 `supervisorBuilder`**。Supervisor 多了一层“由大模型决定调谁”的推理开销和不确定性，只适合任务路径实在无法预先画图的场景。

### 5. `errorHandler` 与 `AgentListener`：容错与可观测性

- **局部错误恢复（`errorHandler` / `@ErrorHandler`）**：当某个子 Agent 抛出异常（例如缺少参数 `MissingArgumentException` 或下游接口超时）时，可以通过 `ErrorContext` 决定返回哪种 `ErrorRecoveryResult`：
  - `ErrorRecoveryResult.throwException()`：继续向上抛出（默认）。
  - `ErrorRecoveryResult.retry()`：修补 `AgenticScope` 状态后重试当前 Agent。
  - `ErrorRecoveryResult.result(fallbackValue)`：降级返回兜底结果，让主流程继续往下走。
- **生命周期监听（`AgentListener`）**：实现 `dev.langchain4j.agentic.observability.AgentListener` 接口（或在调试期使用内置的 `AgentMonitor`），即可无侵入拦截每次 Agent 调用前后与异常事件，记录耗时、输入键和调用树，方便接入 SLF4J / OpenTelemetry。

### 6. 与本博客其他 Java Agent 方案怎么选？

| 方案 | 编排核心模型 | 与 Spring 的结合方式 | 最适合谁 |
| --- | --- | --- | --- |
| **LangChain4j Agentic** | `@Agent` 接口 + `AgenticServices` 五大声明式工作流 + `AgenticScope` | 通过 `langchain4j-spring-boot*-starter` 注入 `ChatModel`，再以 `@Bean` 装配工作流 | **主技术栈已经是 LangChain4j**，想快速把单 `@AiService` 升级为结构化多智能体的团队 |
| **LangGraph4j + Spring AI** | 显式节点 + 条件边 + Checkpoint 状态图 | 节点里调用 Spring AI `ChatClient` | 需要复杂任意跳转图、跨节点循环回溯与细粒度图检查点的团队 |
| **Google ADK for Java** | `SequentialAgent` / `ParallelAgent` / `LoopAgent` + `Session State` | 通过 `google-adk-spring-ai` 桥接 Spring AI `ChatModel` | 偏重 Gemini 生态与 ADK Dev UI 可视化调试的团队 |
| **Spring AI 原生 `ChatClient` / `TaskTool`** | 代码流程控制或主代理动态派发 Subagent | 100% Spring AI 原生体系 | 2~3 步固定流程，或高度开放探索类的主从 Subagent 场景 |

---

## 三、适用场景、不适用场景与工程边界

### 适用场景

1. **步骤明确但局部需要 LLM 语义理解的后台流程**：如工单分诊、多源信息尽调汇总、文档起草与合规自检闭环。
2. **已采用 LangChain4j 的 Spring Boot 团队**：可以直接复用现有的 `ChatModel`、`@Tool`、`ChatMemory` 和结构化输出能力，不需要推倒重来换整套框架。
3. **需要明确并发提速与迭代上限的流水线**：通过 `parallelBuilder` 压低多路取证耗时，通过 `loopBuilder` 的 `maxIterations` 锁死成本上界。

### 不适用场景

1. **单轮问答或极简单步工具调用**：直接用 `@AiService` 即可，强行拆成多个 `@Agent` 只会增加序列化和调用链复杂度。
2. **要求强 ACID 分布式事务的资金/库存核心操作**：Agent 工作流只能负责“分析、起草与发起命令请求”，真正扣款、退费必须下沉到有幂等键和事务边界的业务服务层。
3. **对依赖稳定性要求极高、禁止引入任何 Beta / `@Experimental` 模块的核心金融生产系统**：`langchain4j-agentic` 目前仍在 `1.x-beta` 迭代期，如果组织规范严禁 beta 依赖，建议先用稳态 `ChatModel` + 纯 Java 状态机实现编排，等正式 GA 后再评估迁入。

### 关键工程边界

- **人工审批不能长期阻塞 HTTP 工作线程**：`@HumanInTheLoop` 若做成同步阻塞方法，只适合本地控制台演示；真实 Web 服务必须配合持久化存储（`AgenticScopePersister` / 业务工单表）与异步恢复端点，否则应用一重启或请求一超时，审批上下文就丢了。
- **循环退出必须同时具备“条件判断”和“硬次数上限”**：`exitCondition(...)` 和 `maxIterations(...)` 缺一不可。
- **`parallelBuilder` 必须显式指定可控线程池**：高并发场景下，将自定义 `Executor`（或经过上下文传递包装的线程池）传给 `parallelBuilder().executor(...)`，防止默认线程争抢与 `MDC` traceId 丢失。

---

## 四、工程落地思路：设计“售后工单分诊与赔付预审”流水线

回到第一章的业务需求，我们用一张图看清各层职责划分：

```text
用户提交工单 (query, orderId, userId)
  │
  ▼
[1. TicketClassifier (@Agent)]  ──> 写入 AgenticScope: category = TECHNICAL | REFUND
  │
  ▼
[2. ParallelAgent: 取证阶段]
  ├── OrderLookupAgent (@Agent + @Tool 查订单) ──> 写入 orderInfo
  └── RiskCheckAgent   (@Agent + @Tool 查风控) ──> 写入 riskInfo
  │
  ▼
[3. ConditionalAgent: 路由分流]
  ├── 条件: category == TECHNICAL ──> TechSupportAgent ──> 写入 finalReply
  └── 条件: category == REFUND    ──> [4. LoopAgent: 起草与合规闭环 (maxIterations = 3)]
                                         ├── RefundDraftAgent      ──> 写入/更新 draftReply
                                         └── ComplianceReviewerAgent ──> 写入 auditResult (APPROVED/REVISE)
                                              │ (当 auditResult == APPROVED 时退出)
                                              ▼
                                      [5. HumanApprovalGate (@HumanInTheLoop)]
                                         ──> 校验金额与审批单，形成最终工单处理结果
```

这条流水线清晰体现了三个工程原则：

1. **只读取证并行化**：订单与风控查询互不依赖，放在 `parallelBuilder` 并发跑，省掉一半等待时间。
2. **高风险操作有界且可控**：退款起草必须在 `loopBuilder` 里接受确定性合规检查，且最多改 3 轮；最终审批通过门禁节点留痕。
3. **业务事实走 `@Tool`，不靠模型编造**：`OrderLookupAgent` 和 `RiskCheckAgent` 通过确定性的 Java `@Tool` 查询真实业务数据，再存入 `AgenticScope`。

---

## 五、代码与配置示例（Java 17 + Spring Boot + LangChain4j Agentic）

下面给出一份可直接对照改造成项目骨架的 Spring Boot 示例（演示基于 Spring Boot 3.x + OpenAI 兼容模型接口）。

### 1. Maven 依赖配置（`pom.xml`）

建议先通过 `langchain4j-bom` 统一对齐核心模块版本号，再引入对应 Spring Boot 版本的 Starter 与 `langchain4j-agentic`：

```xml
<properties>
    <java.version>17</java.version>
    <!-- 请以 Maven Central 实际发布的最新匹配版本为准 -->
    <langchain4j.version>1.10.0</langchain4j.version>
    <langchain4j-agentic.version>1.25.0-beta35</langchain4j-agentic.version>
</properties>

<dependencyManagement>
    <dependencies>
        <dependency>
            <groupId>dev.langchain4j</groupId>
            <artifactId>langchain4j-bom</artifactId>
            <version>${langchain4j.version}</version>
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

    <!-- Spring Boot 3.5+ 使用 -spring-boot-starter；若升级到 Spring Boot 4.0+，请改为 langchain4j-open-ai-spring-boot4-starter -->
    <dependency>
        <groupId>dev.langchain4j</groupId>
        <artifactId>langchain4j-open-ai-spring-boot-starter</artifactId>
    </dependency>

    <!-- LangChain4j Agentic 编排模块（当前仍属 1.x-beta 演进线，建议锁定明确版本号） -->
    <dependency>
        <groupId>dev.langchain4j</groupId>
        <artifactId>langchain4j-agentic</artifactId>
        <version>${langchain4j-agentic.version}</version>
    </dependency>
</dependencies>
```

> **选型提示**：在锁定实际版本时，请确认 `langchain4j-agentic` 与当前 `langchain4j-bom` 核心版本兼容（在同批次发布的官方 BOM 体系内匹配对应版本，避免跨大版本混用导致内部 SPI 签名不一致）。

### 2. `application.yml` 模型配置

```yaml
langchain4j:
  open-ai:
    chat-model:
      api-key: ${OPENAI_API_KEY}
      # 也可指向公司内部 OpenAI 兼容网关或 DeepSeek / 通义兼容地址
      base-url: ${OPENAI_BASE_URL:https://api.openai.com/v1}
      model-name: gpt-4o-mini
      temperature: 0.2
      timeout: 30s
      log-requests: false
      log-responses: false
```

### 3. 定义只读业务工具（`AfterSalesTools.java`）

工具方法坚持“**只读查询返回确定性摘要，不直接做资金写入**”原则：

```java
package com.example.aftersales.agent.tool;

import dev.langchain4j.agent.tool.P;
import dev.langchain4j.agent.tool.Tool;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.math.BigDecimal;

@Component
public class AfterSalesTools {

    private static final Logger log = LoggerFactory.getLogger(AfterSalesTools.class);

    @Tool("根据订单号查询实付金额、物流签收状态和签收天数")
    public OrderSnapshot queryOrderSnapshot(
            @P("电商订单号，例如 ORD-20261219-001") String orderId) {
        log.info("查询订单快照: orderId={}", orderId);
        // 生产环境改为调用 OrderReadService / 订单微服务
        return new OrderSnapshot(orderId, new BigDecimal("2680.00"), "SIGNED", 3, true);
    }

    @Tool("根据用户ID查询近90天退货次数与风险标签")
    public RiskSnapshot queryUserRisk(
            @P("用户唯一标识，例如 U-10086") String userId) {
        log.info("查询用户风控摘要: userId={}", userId);
        // 生产环境改为调用 RiskReadService，仅返回非敏感摘要指标
        return new RiskSnapshot(userId, 1, "LOW", false);
    }

    public record OrderSnapshot(
            String orderId,
            BigDecimal paidAmount,
            String logisticsStatus,
            int daysSinceSigned,
            boolean withinReturnWindow
    ) {
    }

    public record RiskSnapshot(
            String userId,
            int returnsLast90Days,
            String riskLevel,
            boolean blacklisted
    ) {
    }
}
```

### 4. 定义声明式 `@Agent` 接口（`AfterSalesAgents.java`）

每个子 Agent 都是一个职责单一的接口方法，通过 `outputKey` 约定写入 `AgenticScope` 的字段名，下游通过 `@V("...")` 消费：

```java
package com.example.aftersales.agent;

import dev.langchain4j.agentic.Agent;
import dev.langchain4j.service.SystemMessage;
import dev.langchain4j.service.UserMessage;
import dev.langchain4j.service.V;

public final class AfterSalesAgents {

    private AfterSalesAgents() {
    }

    public enum TicketCategory {
        TECHNICAL,
        REFUND
    }

    /** 1. 分诊路由 Agent：只负责精确枚举分类 */
    public interface TicketClassifier {
        @Agent(
                outputKey = "category",
                description = "将用户工单分类为 TECHNICAL（技术故障/使用咨询）或 REFUND（退货赔付）"
        )
        @UserMessage("""
                请判断下面售后工单的类别，只返回 TECHNICAL 或 REFUND：
                {{query}}
                """)
        TicketCategory classify(@V("query") String query);
    }

    /** 2A. 订单核验 Agent */
    public interface OrderLookupAgent {
        @Agent(
                outputKey = "orderInfo",
                description = "调用工具查询订单金额、签收状态与退货期"
        )
        @SystemMessage("你是订单核验专员。必须调用工具查询真实订单信息，并简洁总结关键字段。")
        @UserMessage("请核验订单 {{orderId}} 的当前状态。")
        String lookupOrder(@V("orderId") String orderId);
    }

    /** 2B. 风控核验 Agent */
    public interface RiskCheckAgent {
        @Agent(
                outputKey = "riskInfo",
                description = "调用工具查询用户历史退货频次与风险等级"
        )
        @SystemMessage("你是风控核验专员。必须调用工具获取用户风控摘要，不得泄露内部规则阈值。")
        @UserMessage("请核验用户 {{userId}} 的风险摘要。")
        String checkRisk(@V("userId") String userId);
    }

    /** 3A. 技术支持分支 Agent */
    public interface TechSupportAgent {
        @Agent(
                outputKey = "finalReply",
                description = "针对技术问题或故障给出排查指南"
        )
        @SystemMessage("你是专业硬件技术支持工程师，请结合订单状态给出分步排查建议。")
        @UserMessage("""
                用户问题：{{query}}
                订单信息：{{orderInfo}}
                """)
        String troubleshoot(@V("query") String query, @V("orderInfo") String orderInfo);
    }

    /** 3B-1. 退款预审起草 Agent（会消费上一轮质检意见） */
    public interface RefundDraftAgent {
        @Agent(
                outputKey = "draftReply",
                description = "结合订单、风控与审核意见起草或修订退款处理建议"
        )
        @SystemMessage("""
                你是售后退款预审专员。请综合订单与风控事实，给出清晰、克制的处理建议：
                - 必须明确引用真实订单号与核验事实
                - 不得向用户透露内部风控算法或具体阈值
                - 如果收到审核整改意见，必须逐条修正
                """)
        @UserMessage("""
                用户诉求：{{query}}
                订单核验：{{orderInfo}}
                风控核验：{{riskInfo}}
                上一轮审核意见（若无则忽略）：{{reviewNote}}
                """)
        String draft(@V("query") String query,
                     @V("orderInfo") String orderInfo,
                     @V("riskInfo") String riskInfo,
                     @V("reviewNote") String reviewNote);
    }

    /** 3B-2. 合规质检 Agent */
    public interface ComplianceReviewerAgent {
        @Agent(
                outputKey = "reviewStatus",
                description = "审查退款草稿是否合规，返回 APPROVED 或 REVISE"
        )
        @SystemMessage("""
                你是合规质检专员。检查退款建议草稿是否同时满足：
                1. 包含明确订单号与核验依据；
                2. 未暴露内部风控阈值或敏感策略；
                3. 语气专业且未越权承诺“已立即打款”。
                全部满足时只输出 APPROVED；否则输出 REVISE 开头并简述修改原因。
                """)
        @UserMessage("待审查草稿：{{draftReply}}")
        String review(@V("draftReply") String draftReply);
    }
}
```

### 5. 在 Spring Boot 中装配嵌套工作流与可观测监听（`AfterSalesWorkflowConfig.java`）

这里把上面 6 个子 Agent 组装为“**分诊 → 并行取证 → 条件路由（含有限自检环）**”，并挂上自定义线程池、`errorHandler` 和 `AgentListener`：

```java
package com.example.aftersales.config;

import com.example.aftersales.agent.AfterSalesAgents.*;
import com.example.aftersales.agent.tool.AfterSalesTools;
import dev.langchain4j.agentic.AgenticServices;
import dev.langchain4j.agentic.UntypedAgent;
import dev.langchain4j.agentic.agent.ErrorRecoveryResult;
import dev.langchain4j.agentic.observability.AgentListener;
import dev.langchain4j.agentic.observability.AgentRequest;
import dev.langchain4j.agentic.observability.AgentResponse;
import dev.langchain4j.model.chat.ChatModel;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@Configuration
public class AfterSalesWorkflowConfig {

    private static final Logger log = LoggerFactory.getLogger(AfterSalesWorkflowConfig.class);

    @Bean(destroyMethod = "shutdown")
    public ExecutorService agentParallelExecutor() {
        // 生产环境建议使用带队列上限与自定义命名的 ThreadPoolExecutor，并包装 MDC 上下文传播
        return Executors.newFixedThreadPool(8);
    }

    @Bean
    public AgentListener afterSalesAuditListener() {
        return new AgentListener() {
            @Override
            public void beforeAgentInvocation(AgentRequest request) {
                log.info("[AgentStart] agent={}", request.agentName());
            }

            @Override
            public void afterAgentInvocation(AgentResponse response) {
                log.info("[AgentDone] agent={} output={}", response.agentName(), response.output());
            }
        };
    }

    @Bean
    public UntypedAgent afterSalesWorkflow(
            ChatModel chatModel,
            AfterSalesTools tools,
            ExecutorService agentParallelExecutor,
            AgentListener afterSalesAuditListener) {

        TicketClassifier classifier = AgenticServices.agentBuilder(TicketClassifier.class)
                .chatModel(chatModel)
                .listener(afterSalesAuditListener)
                .build();

        OrderLookupAgent orderLookup = AgenticServices.agentBuilder(OrderLookupAgent.class)
                .chatModel(chatModel)
                .tools(tools)
                .listener(afterSalesAuditListener)
                .build();

        RiskCheckAgent riskCheck = AgenticServices.agentBuilder(RiskCheckAgent.class)
                .chatModel(chatModel)
                .tools(tools)
                .listener(afterSalesAuditListener)
                .build();

        TechSupportAgent techSupport = AgenticServices.agentBuilder(TechSupportAgent.class)
                .chatModel(chatModel)
                .listener(afterSalesAuditListener)
                .build();

        RefundDraftAgent refundDraft = AgenticServices.agentBuilder(RefundDraftAgent.class)
                .chatModel(chatModel)
                .listener(afterSalesAuditListener)
                .build();

        ComplianceReviewerAgent reviewer = AgenticServices.agentBuilder(ComplianceReviewerAgent.class)
                .chatModel(chatModel)
                .listener(afterSalesAuditListener)
                .build();

        // 1. 并行取证工作流
        UntypedAgent parallelEvidence = AgenticServices.parallelBuilder()
                .subAgents(orderLookup, riskCheck)
                .executor(agentParallelExecutor)
                .build();

        // 2. 退款起草与合规质检有界循环（最多 3 轮）
        UntypedAgent refundReviewLoop = AgenticServices.loopBuilder()
                .subAgents(refundDraft, reviewer)
                .outputKey("finalReply")
                .exitCondition(scope -> {
                    Object status = scope.readState("reviewStatus");
                    boolean passed = status != null && status.toString().trim().startsWith("APPROVED");
                    if (!passed && status != null) {
                        // 把质检整改意见回填给下一轮 RefundDraftAgent
                        scope.writeState("reviewNote", status.toString());
                    }
                    return passed;
                })
                .maxIterations(3)
                .build();

        // 3. 条件分流路由：按分类进入对应处理分支
        UntypedAgent branchRouter = AgenticServices.conditionalBuilder()
                .subAgents(scope -> scope.readState("category") == TicketCategory.TECHNICAL, techSupport)
                .subAgents(scope -> scope.readState("category") == TicketCategory.REFUND, refundReviewLoop)
                .build();

        // 4. 顶层顺序主干 + 统一错误兜底
        return AgenticServices.sequenceBuilder()
                .subAgents(classifier, parallelEvidence, branchRouter)
                .outputKey("finalReply")
                .errorHandler(errorContext -> {
                    log.error("工作流节点异常: agent={}", errorContext.agentName(), errorContext.exception());
                    return ErrorRecoveryResult.result("当前自动预审未能完成，已转交人工客服复核。");
                })
                .build();
    }
}
```

### 6. 在 Spring Service 中执行并提取结构化结果（`AfterSalesAgentService.java`）

调用 `invokeWithAgenticScope(...)` 不仅能拿到最终回复，还能从 `AgenticScope` 里取出分类结果、核验摘要与质检状态，交给前端工单卡片或写入审批账本：

```java
package com.example.aftersales.service;

import dev.langchain4j.agentic.UntypedAgent;
import dev.langchain4j.agentic.scope.AgenticScope;
import dev.langchain4j.agentic.scope.ResultWithAgenticScope;
import org.springframework.stereotype.Service;

import java.util.HashMap;
import java.util.Map;

@Service
public class AfterSalesAgentService {

    private final UntypedAgent afterSalesWorkflow;

    public AfterSalesAgentService(UntypedAgent afterSalesWorkflow) {
        this.afterSalesWorkflow = afterSalesWorkflow;
    }

    public AfterSalesPrecheckResult runPrecheck(String query, String orderId, String userId) {
        Map<String, Object> inputs = new HashMap<>();
        inputs.put("query", query);
        inputs.put("orderId", orderId);
        inputs.put("userId", userId);
        // 显式初始化可选循环字段，避免首轮 @V("reviewNote") 缺失报错
        inputs.put("reviewNote", "无");

        ResultWithAgenticScope<Object> result = afterSalesWorkflow.invokeWithAgenticScope(inputs);
        AgenticScope scope = result.agenticScope();

        String category = String.valueOf(scope.readState("category"));
        String reviewStatus = String.valueOf(scope.readState("reviewStatus"));
        String draftOrReply = scope.readState("draftReply") != null
                ? String.valueOf(scope.readState("draftReply"))
                : String.valueOf(result.result());

        // 若为退款类工单，不直接自动打款，标记为待人工审批状态
        boolean needsHumanApproval = "REFUND".equals(category);

        return new AfterSalesPrecheckResult(
                category,
                String.valueOf(scope.readState("orderInfo")),
                String.valueOf(scope.readState("riskInfo")),
                reviewStatus,
                draftOrReply,
                needsHumanApproval
        );
    }

    public record AfterSalesPrecheckResult(
            String category,
            String orderInfo,
            String riskInfo,
            String reviewStatus,
            String suggestedReply,
            boolean needsHumanApproval
    ) {
    }
}
```

> **设计细节提醒**：如果你需要在一个同步节点之外实现**真正跨 HTTP 请求的异步人工审批（HITL）**，推荐像上面示例一样，先让自动工作流产出一份“待审批草稿 + 审批标记 (`needsHumanApproval = true`)”并落库；等人工客服在后台点击批准后，再由 Java 业务服务触发真正的退款执行命令（可结合 `AgenticScopePersister` 或业务状态机管理生命周期），而不是让一个 HTTP 请求干等人工点击。

---

## 六、常见坑与排查清单

1. **未初始化首轮可选 `@V` 变量导致 `MissingArgumentException`**
   - 现象：`RefundDraftAgent` 第一轮运行时，因为 `AgenticScope` 里还没有 `reviewNote`，框架在绑定 `@V("reviewNote")` 时直接报错。
   - 解决：像上面 `AfterSalesAgentService` 一样在入口 `inputs` 显式写入默认值 `"无"`，或者通过 `errorHandler` 捕获后补全默认值并 `ErrorRecoveryResult.retry()`。
2. **`outputKey` 拼写与下游 `@V` 不一致**
   - 现象：上游写了 `outputKey = "order_info"`，下游写了 `@V("orderInfo")`，结果下游模型收到 `null` 开始胡编订单内容。
   - 解决：把共享状态键名统一抽成常量（如 `ScopeKeys.ORDER_INFO`），在编译期杜绝手滑拼错。
3. **质检环写 `outputKey` 覆盖掉草稿**
   - 现象：很多人顺手把 `ComplianceReviewerAgent` 的 `outputKey` 也设成了 `"finalReply"`，结果最后返回给前端的是 `"APPROVED"` 四个字母，而不是退款建议正文。
   - 解决：质检 Agent 用独立的 `reviewStatus`，由外层 Service 读取 `draftReply` 作为给用户的回复正文。
4. **误把 `supervisorBuilder` 用在规则清晰的业务里**
   - 现象：本来顺序 + 条件就能搞定的 4 步流程，非要上 Supervisor 自由调度，结果每次请求多烧一轮决策 Token，偶尔还重复调同一个工具。
   - 解决：确定性编排优先，只有“子任务组合无法提前穷举”时才上 `supervisorBuilder`。
5. **`parallelBuilder` 里丢失日志 `traceId` 或打爆线程池**
   - 现象：并行分支里的工具日志没有 `traceId`，或者高并发下默认线程池把任务打挂。
   - 解决：为 `parallelBuilder().executor(...)` 传入受控有界线程池，并通过 `TaskDecorator` 透传 SLF4J `MDC` 与租户上下文。
6. **Spring Boot 3 与 Spring Boot 4 Starter 后缀混用**
   - 现象：升级到 Spring Boot 4 后继续沿用旧的 `-spring-boot-starter`，出现自动装配类找不到或启动报错。
   - 解决：Spring Boot 3.5+ 使用 `langchain4j-*-spring-boot-starter`，Spring Boot 4.0+ 使用 `langchain4j-*-spring-boot4-starter`。

---

## 七、生产实践建议

1. **先把“确定性骨架”和“概率性推理节点”划清界限**：流程图先画清楚哪几步必须执行、哪几步可并行、最多循环几次，再用 `AgenticServices` 翻译成 Java 代码。
2. **所有只读工具保持幂等且结构化返回**：让工具返回清晰的 `record` / `Map` 摘要，避免把整张数据库大表或带堆栈的异常原样喂回 `AgenticScope`。
3. **把审批与写操作隔离到 Agent 之外的业务命令层**：Agent 只负责“取证、分析、起草和提出审批建议”；真实退款、删库、发通知必须由人工确认后通过带幂等键的 Java 服务执行。
4. **从第一天就挂上 `AgentListener`**：记录每个子 Agent 的入参键、耗时、循环次数和错误恢复命中率，才能在上线后快速定位是分诊错了、工具挂了，还是质检循环触顶。

---

## 八、总结

`langchain4j-agentic` 为 Java / Spring Boot 团队提供了一条非常顺滑的升级路径：**从单个 `@AiService` 走向可控的多智能体工作流**。

记住它的三个核心抓手就够了：
- 用 **`@Agent` + `outputKey`** 把每个 AI 能力拆成单一职责的标准零件；
- 用 **`AgenticScope`** 替代混乱的超长对话历史转发，按字段精确共享中间态；
- 用 **`AgenticServices`** 的 `sequence` / `parallel` / `conditional` / `loop`（以及必要时的 `supervisor`）把流程骨架牢牢攥在 Java 代码手里，再配合 `errorHandler` 与 `AgentListener` 守住生产稳定性。

---

## 参考资料

- [LangChain4j 官方文档：Agents / Agentic AI](https://docs.langchain4j.dev/tutorials/agents)
- [LangChain4j 官方仓库：Agents Tutorial (`docs/docs/tutorials/agents.md`)](https://github.com/langchain4j/langchain4j/blob/main/docs/docs/tutorials/agents.md)
- [LangChain4j 官方源码：`AgenticServices.java`](https://github.com/langchain4j/langchain4j/blob/main/langchain4j-agentic/src/main/java/dev/langchain4j/agentic/AgenticServices.java)
- [LangChain4j 官方文档：Spring Boot Integration](https://docs.langchain4j.dev/tutorials/spring-boot-integration)
- [Maven Central：`dev.langchain4j:langchain4j-agentic`](https://central.sonatype.com/artifact/dev.langchain4j/langchain4j-agentic)
