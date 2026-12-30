---
title: JetBrains Koog + Spring AI 入门：用 JVM 原生图编排、Checkpoints 与 Spring AI 适配器构建可控 Java Agent
description: 面向有 Java 与 Spring Boot 基础的开发者，系统拆解 JetBrains 开源 JVM AI Agent 框架 Koog（1.5.x）与 Spring Boot / Spring AI 的工程整合方式：为什么不能只靠手写 while 循环、Koog 原生 Java Builder API 与 @Tool / ToolSet、koog-spring-boot-starter 与 koog-spring-ai-starter-* 两种接入路线对比、functionalStrategy / AIAgentGraphStrategy 编排、Persistence 检查点与 OpenTelemetry 可观测性，以及真实项目中的边界与避坑清单。
date: 2026-12-28
tags:
  - AI Agent
  - LLM
  - Spring AI
  - JetBrains Koog
  - Spring Boot
  - Java
  - Tool Calling
category: Agent 架构与编排
domain: agent-architecture
level: L2-实战
articleType: practice
---

# JetBrains Koog + Spring AI 入门：用 JVM 原生图编排、Checkpoints 与 Spring AI 适配器构建可控 Java Agent

当你用 **Spring Boot + Spring AI** 做出第一个能调用工具的 Demo 后，如果真要把这个 Agent 放进公司内部系统或生产服务里，很快就会撞上一组很典型的“工程瓶颈”：

- **只靠一个 `ChatClient` + `while` 循环，流程一复杂就失控**：简单问答还能应付，一旦业务变成“先拆解工单意图 -> 查数据库与日志 -> 分支审批 -> 总结修复建议”，逻辑全挤在提示词和手写循环里，既不好画流程图，也很难针对某一步单独重试；
- **既想复用 Spring AI 已经配好的模型、向量库和记忆，又想要更强的 Agent 运行时**：团队可能已经配好了 `spring-ai-starter-model-openai`、`VectorStore` 和 `ChatMemoryRepository`，不想为了换一个 Agent 框架把基础设施全部推倒重写；
- **任务跑到一半服务重启怎么办**：一个多步骤巡检或订单排查 Agent 要连续调 5 次模型、4 个工具，如果在第 4 步遇到容器重启或下游超时，重头再跑一遍既烧钱又可能重复执行写操作；
- **不想为了用 LangGraph / CrewAI 专门另起一套 Python 服务**：Java 后端团队维护一套独立的 Python Agent 微服务，意味着双份鉴权、双份链路追踪、双份部署流水线和跨语言 DTO 同步成本。

这正是 **JetBrains Koog**（`JetBrains/koog`）切入 JVM 生态的核心定位：**一个由 JetBrains 开源的 JVM 原生 AI Agent 框架，同时提供对 Java 友好的流式 Builder API、状态图编排、节点级持久化检查点（Persistence / Checkpoints）以及面向 Spring Boot 与 Spring AI 的官方适配 Starter。**

> **版本与边界说明**：本文依据截至 **2026 年 12 月** 可核对的 `JetBrains/koog` 官方文档（`docs.koog.ai`）、GitHub 仓库及 Maven Central 发布包编写：
> 1. **版本基线与 Beta 提示**：`ai.koog:koog-agents` / `ai.koog:koog-agents-jvm` 在 Maven Central 的最新稳定版本为 **`1.5.0`**；而 Spring Boot 集成包 `ai.koog:koog-spring-boot-starter` 当前发布版本仍带有 **`-beta` 标识（`1.5.0-beta`）**。接入要求 **JDK 17+**、**Spring Boot 3.x**（底层依赖 Kotlin 2.3.10+ 运行时支持）。
> 2. **两套接入路线不要混用**：Koog 既提供独立接管模型连接的 `koog-spring-boot-starter`（配置前缀 `ai.koog.*`），也提供把 Spring AI Bean 桥接给 Koog 运行时的 `koog-spring-ai-starter-*` 适配器（配置仍走 `spring.ai.*`）。选型时通常二选一，避免两套自动装配同时注册多个 `PromptExecutor` 引发冲突。
> 3. **Java API 与底层实现边界**：Koog 核心用 Kotlin 编写，Java 开发者应使用官方提供的 **Builder API**（如 `AIAgent.builder()`、`ToolRegistry.builder()`、`AIAgentGraphStrategy.builder(...)`）和注解式 **`ToolSet` + `@Tool`**，避免直接继承强依赖 Kotlin `suspend` 语义的底层类；另外，接入 `koog-spring-ai-starter-model-chat` 时，工具调用循环由 **Koog** 接管（适配器会自动将 Spring AI 请求中的 `internalToolExecutionEnabled` 设为 `false`），因此 Spring AI `ChatClient` 侧的 Advisor 链不会自动包裹 Koog 内部的多轮循环。

---

## 一、背景与问题：为什么 Java 团队需要“可编排、可恢复”的 Agent 运行时？

在前面的 [Spring AI Tool Calling 入门](/articles/spring-ai-tool-calling-for-beginners) 里，我们看到 Spring AI 的 `ChatClient` 已经能让模型自动调用本地 Java 方法。那为什么大家还要引入专门的 Agent 编排框架呢？

把“普通 Tool Calling”比作在 Spring Controller 里写一段顺序代码，把“生产级 Agent”比作一套**带状态机和断点续跑的批处理引擎**，差异立刻就出来了：

```text
普通 Tool Calling 循环（单轮驱动）：
  用户输入 -> ChatClient -> 模型决定调 Tool A -> 模型拿到结果 -> 返回答案
  痛点：
    1. 步骤一多（如 6 个分支、2 个子任务），提示词开始互相打架
    2. 每个节点都能看到全部工具，模型容易越权或选错工具
    3. 中途崩溃没有节点级快照，只能从第 0 步重来

可控 Agent 运行时（以 Koog 为例）：
  [节点 1: 意图分类] ──(结构化输出)──> [节点 2: 只暴露只读诊断工具]
         │                                     │
         │ (Checkpoint 保存状态)                ▼ (Checkpoint 保存状态)
         └──────────────────────────> [节点 3: 汇总结论或转人工处理]
```

对于已有 Java / Spring Boot 基础的团队，选型时通常会在几条路径之间犹豫：

| 方案路线 | 核心定位 | 对 Java / Spring Boot 团队的优缺点 |
| --- | --- | --- |
| **原生 Spring AI `ChatClient`** | 轻量 LLM 调用与工具循环基础库 | 上手最快、零额外抽象；但复杂多阶段状态流转和节点级断点恢复需要自己写状态机 |
| **LangGraph4j** | 移植自 Python LangGraph 的有向状态图 | 图概念清晰（可参考 [LangGraph4j + Spring AI 入门](/articles/langgraph4j-spring-ai-state-graph-for-java-beginners)）；偏显式状态图心智 |
| **LangChain4j Agentic** | LangChain4j 生态的声明式多智能体工作流 | 与 LangChain4j 生态绑定紧（可参考 [LangChain4j Agentic + Spring Boot 入门](/articles/langchain4j-agentic-spring-boot-for-java-beginners)） |
| **Temporal / Restate + Spring AI** | 通用 Durable Execution 分布式工作流引擎 | 跨服务、长周期人工审批可靠性最强（可参考 [Temporal + Spring AI 入门](/articles/temporal-spring-ai-durable-agent-for-beginners)），但需部署额外引擎集群 |
| **JetBrains Koog + Spring AI** | JVM 原生、支持 Java Builder 的企业级 Agent 框架 | 原生自带策略（Strategy）、工具作用域隔离、Persistence 检查点和 OpenTelemetry，并能直接复用 Spring AI Bean，无需额外进程 |

一句话定位：**如果你已经用了 Spring AI，不想再另起 Python 服务或重型工作流集群，又希望在 JVM 进程内获得“强类型工具隔离 + 显式流程编排 + 检查点持久化 + OpenTelemetry 追踪”，Koog 是目前最值得了解的原生 JVM 方案之一。**

---

## 二、核心概念：用 5 分钟看懂 Koog 的五块积木

如果你习惯 Spring Boot 的分层心智模型，可以把 Koog 拆成下面 5 个核心概念来理解：

### 1. `PromptExecutor` 与模型连接层：两种供电方式

Koog 的 Agent 不直接写死 HTTP 请求，而是通过 `PromptExecutor` 与底层大模型通信。在 Spring Boot 里你有两种拿到 `PromptExecutor` 的方式：

- **方式 A（独立直连）**：引入 `koog-spring-boot-starter`，在 `application.properties` 配 `ai.koog.openai.*`、`ai.koog.anthropic.*` 等属性，由 Koog 自己用内置客户端直连模型；
- **方式 B（复用 Spring AI）**：引入 `koog-spring-ai-starter-model-chat`，把你项目里本来就有的 Spring AI `ChatModel`（以及可选的 `ModerationModel`）包装成 Koog 的 `SpringAiLLMClient` 与 `PromptExecutor` Bean。

> **小白怎么记**：你可以把 `PromptExecutor` 理解成“统一模型执行器”。项目里还没有 Spring AI 就选方式 A；**已经用了 Spring AI，就优先选方式 B**，省去维护两份 API Key 和超时/代理配置的麻烦。

### 2. `ToolSet`、`@Tool` 与 `ToolRegistry`：Java 开发者怎么暴露工具

由于 Koog 底层使用 Kotlin 协程，直接用 Java 继承底层带 `suspend` 的 `SimpleTool` 会非常别扭。因此官方文档明确建议 Java 开发者采用**注解式工具集（Annotation-based Tools）**：

1. 定义一个普通 Java 类实现标记接口 **`ToolSet`**（`ai.koog.agents.core.tools.reflect.ToolSet`）；
2. 在方法上标注 **`@Tool`**（可选 `customName`）和 **`@LLMDescription`**（可加在类、方法、参数上，告诉模型用途和参数含义）；
3. 用 **`ToolRegistry.builder().tools(myToolSet).build()`** 注册成工具仓库。

这和 Spring AI 的 `@Tool` + `@ToolParam` 非常相似，Java 开发者几乎零学习成本就能上手。

### 3. 三层策略抽象（Strategy）：`AIAgent` 如何决定怎么跑

在 Koog 里，“Agent 的大脑怎么运转”被抽象成 **Strategy**，从简单到复杂有三种形态：

1. **默认对话策略 / `functionalStrategy`（函数式策略）**：用 Java Lambda（`(ctx, input) -> ...`）写 `if/else`、循环和 `ctx.subtask(...)`。适合**步骤清晰、想把不同子步骤的工具权限严格隔离**的场景（比如第 1 步只给只读工具，第 2 步才给写工具）；
2. **`AIAgentGraphStrategy`（有向图策略）**：把执行过程拆成明确的 **Node（节点）** 和 **Edge（边）**，节点之间用强类型输入/输出传递数据。它最适合生产级复杂流程——可视化清晰，而且**天然支持节点级别的 Checkpoint 持久化与恢复**；
3. **内置迭代上限保护**：通过 `.maxAgentIterations(n)`（底层配置在 `AIAgentConfig` 中）限制单次运行的最大推理轮次，防止模型陷入工具死循环把账单跑爆。

### 4. `Persistence` Feature：把 Agent 的每一步存成检查点

普通聊天系统的记忆（`ChatMemory`）只存“你一句我一句”的对话历史；而 Koog 的 **`Persistence.Feature`** 存的是**节点级执行快照（Checkpoint）**，包括当前消息历史、刚跑完的节点、输出数据、模型配置和 `AIAgentStorage` 里的状态。

它内置了几种开箱即用的存储提供者：
- `NoPersistenceStorageProvider`（默认，不保存快照）；
- `InMemoryPersistenceStorageProvider`（内存快照，重启丢失，适合单机测试）；
- `FilePersistenceStorageProvider`（本地文件持久化）；
- 以及面向生产数据库的 JDBC 实现（如结合 PostgreSQL 的持久化存储提供者，或自行实现 `PersistenceStorageProvider` 接口）。

### 5. `OpenTelemetry` Feature：原生把追踪发给 Langfuse / OTLP

在 Java 服务里排查 Agent 问题，最怕“只知道最终错了，不知道哪一轮调错了工具”。Koog 提供了 `.install(OpenTelemetry.Feature, config -> ...)` 扩展机制，可以把每一次节点跳转、模型请求、Token 消耗和工具调用以标准 Span 导出到 **OTLP、Langfuse、Datadog** 等可观测平台（可结合本站 [Spring AI + Langfuse 工程化入门](/articles/spring-ai-langfuse-opentelemetry-observability-for-beginners) 一起对照理解）。

---

## 三、适用场景、不适用场景与工程边界

没有银弹框架。在把 Koog 引入 Spring Boot 之前，先把边界划清楚：

### 适合使用 `JetBrains Koog + Spring AI` 的场景

- **已经有 Spring Boot / Spring AI 底座，需要补强“多步骤编排与子任务工具隔离”**：比如售后工单诊断 Agent，第 1 步只能调用 `OrderQueryTools`，第 2 步才允许调用 `RefundDraftTools`；
- **多阶段长链路任务需要节点级断点恢复**：例如财务对账、代码审查、多轮资料汇总任务，希望跑完一个 Graph 节点自动落盘快照，失败后从当前节点续跑而不是从头重试；
- **团队主语言是 Java / Kotlin，拒绝维护跨语言 Python Agent 服务**：希望所有 DTO、权限校验、事务、Micrometer/OTel 都在同一个 JVM 进程内完成。

### 不适用或需谨慎评估的场景

- **只是做简单的单轮 RAG 问答或单一 `@Tool` 查询**：直接用 Spring AI `ChatClient` + `QuestionAnswerAdvisor` 更轻量，引入额外框架属于过度设计；
- **跨天、跨周、需要人工外网回调与分布式定时器唤醒的超长流程**：进程内 Checkpoint 适合任务执行与重启恢复，但如果是“发邮件等客户 3 天后点链接继续”的跨系统长流程，更建议结合 **Temporal** 或 **Restate** 这类专业工作流引擎（参考 [Restate + Spring AI 入门](/articles/restate-spring-ai-durable-agent-for-beginners)）；
- **团队对 `-beta` 依赖极其敏感、且必须完全脱离 Kotlin 运行时**：虽然 Koog 提供了纯 Java Builder API，但它核心是 Kotlin Multiplatform/JVM 库，`koog-spring-boot-starter` 当前标注为 `1.5.0-beta`，而且会引入 Kotlin 标准库和协程运行时依赖。

---

## 四、工程落地思路：如何在 Spring Boot 中优雅接入 Koog？

推荐采用 **“Spring AI 负责基础设施适配 + Koog 负责 Agent 编排与运行时”** 的分层架构：

```text
Spring Boot Web / Service 层（Controller / DTO / Spring Security 上下文）
  │
  ▼
Koog Agent 运行时层（AIAgent）
  ├── 策略编排：functionalStrategy / AIAgentGraphStrategy（maxAgentIterations 兜底）
  ├── 工具仓库：ToolRegistry（@Tool + @LLMDescription + ToolSet）
  ├── 容错快照：Persistence.Feature（Checkpoints）
  └── 链路观测：OpenTelemetry.Feature
  │
  ▼  （通过 koog-spring-ai-starter-* 桥接）
Spring AI 基础设施层
  ├── ChatModel       -> 适配为 Koog LLMClient / PromptExecutor
  ├── EmbeddingModel  -> 适配为 Koog LLMEmbeddingProvider
  ├── ChatMemoryRepo  -> 适配为 Koog ChatHistoryProvider
  └── VectorStore     -> 适配为 Koog KoogVectorStore
```

### 为什么优先推荐“Spring AI 适配器模式”？

很多团队早期已经有如下配置：
- `spring.ai.openai.*` 或 `spring.ai.ollama.*` 的网关地址与超时配置；
- 基于 PGvector / Milvus 的 `VectorStore`；
- 基于 JDBC 的 `ChatMemoryRepository`。

用 `koog-spring-ai-starter-*` 后，**你不用把这些配置再翻译成 `ai.koog.*` 重写一遍**，Spring AI 的模型路由、本地 Ollama 切换、向量库连接全都能继续沿用；而一旦遇到复杂的多阶段 Agent 循环，就可以无缝交给 Koog 来编排。

---

## 五、代码与配置实战（Spring Boot + Java 17+）

下面我们以一个真实的 Java 后端场景为例：**“订单异常诊断与补偿建议 Agent”**。它先查询订单和物流状态（只读工具），再结构化输出诊断结论与建议动作。

### 1. Maven 依赖配置（复用 Spring AI 方案）

在 `pom.xml` 中引入 Koog 核心 JVM 运行时、Spring AI Chat 模型桥接 Starter，以及你的 Spring AI 模型 Starter（如 OpenAI 或 Ollama）：

```xml
<properties>
    <!-- 请以 Maven Central 实际发布的最新版本为准，1.5.0 为截至 2026-12 的核心稳定基线 -->
    <koog.version>1.5.0</koog.version>
</properties>

<dependencies>
    <!-- 1. Koog JVM 核心 Agent 运行时 -->
    <dependency>
        <groupId>ai.koog</groupId>
        <artifactId>koog-agents-jvm</artifactId>
        <version>${koog.version}</version>
    </dependency>

    <!-- 2. Spring AI -> Koog 桥接 Starter（将 ChatModel 适配为 PromptExecutor） -->
    <dependency>
        <groupId>ai.koog</groupId>
        <artifactId>koog-spring-ai-starter-model-chat</artifactId>
        <version>${koog.version}</version>
    </dependency>

    <!-- 3. 你原有的 Spring AI 模型 Starter（示例以 OpenAI 为例，也可换 Ollama 等） -->
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>
</dependencies>
```

> **选型对照**：如果你是全新项目、完全不使用 Spring AI，可以改用 `ai.koog:koog-spring-boot-starter:1.5.0-beta`，并在 `application.properties` 中配置 `ai.koog.openai.enabled=true` 和 `ai.koog.openai.api-key=${OPENAI_API_KEY}`；但要注意该 Starter 目前仍为 `-beta` 阶段。此外，如果还要复用 Spring AI 的记忆与向量库，Koog 还提供 `koog-spring-ai-starter-chat-memory`、`koog-spring-ai-starter-model-embedding` 与 `koog-spring-ai-starter-vector-store`。

### 2. 配置文件（`application.yml`）

继续沿用标准 Spring AI 配置，并显式打开适配器开关（若容器里存在多个 `ChatModel` Bean，记得指定 Bean 名称）：

```yaml
spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      chat:
        options:
          model: gpt-4o-mini
          temperature: 0.2

koog:
  spring:
    ai:
      chat:
        enabled: true
        # 如果容器中有多个 ChatModel Bean，必须指定目标 Bean 名称
        # chat-model-bean-name: openAiChatModel
        dispatcher:
          type: AUTO
```

### 3. 用 `ToolSet` + `@Tool` 编写最小权限 Java 工具集

把“只读查询工具”和“草稿生成工具”分开放在不同的 `ToolSet` 中，方便后续在策略里按阶段隔离权限：

```java
package com.llcode.agent.tools;

import ai.koog.agents.core.tools.annotations.LLMDescription;
import ai.koog.agents.core.tools.annotations.Tool;
import ai.koog.agents.core.tools.reflect.ToolSet;
import org.springframework.stereotype.Component;

@Component
@LLMDescription("订单与物流只读诊断工具集，仅用于查询状态，不可修改业务数据")
public class OrderDiagnosticTools implements ToolSet {

    @Tool(customName = "query_order_status")
    @LLMDescription("根据订单号查询当前订单状态、支付金额与异常标记")
    public String queryOrderStatus(
            @LLMDescription("订单编号，例如 ORD-20261228-001") String orderId
    ) {
        // 真实项目里注入 OrderRepository / FeignClient 查询，注意不要把敏感字段原样透出
        return """
               {"orderId":"%s","status":"PAID_WAIT_SHIP","amountCny":199.00,"delayHours":52}
               """.formatted(orderId);
    }

    @Tool(customName = "query_logistics_trace")
    @LLMDescription("根据订单号查询最近一条物流揽收或异常滞留轨迹")
    public String queryLogisticsTrace(
            @LLMDescription("订单编号，例如 ORD-20261228-001") String orderId
    ) {
        return """
               {"orderId":"%s","carrier":"SF","lastNode":"杭州转运中心已停滞超过48小时","exceptionCode":"STUCK_48H"}
               """.formatted(orderId);
    }
}
```

### 4. 在 Spring Service 中用 `functionalStrategy` 实现分阶段工具隔离 + 类型化输出

很多小白写 Agent 时，会把所有工具一股脑塞进一个全局列表。更好的工程做法是利用 Koog 的 `functionalStrategy` 与 `ctx.subtask(...)`：**第一步只允许查只读工具，拿到结构化诊断事实；第二步禁止写工具、只输出建议方案**。

```java
package com.llcode.agent.service;

import ai.koog.agents.core.agent.AIAgent;
import ai.koog.agents.core.tools.ToolRegistry;
import ai.koog.agents.features.persistence.Persistence;
import ai.koog.agents.snapshot.providers.InMemoryPersistenceStorageProvider;
import ai.koog.prompt.executor.clients.openai.OpenAIModels;
import ai.koog.prompt.executor.model.PromptExecutor;
import com.llcode.agent.tools.OrderDiagnosticTools;
import org.springframework.stereotype.Service;

@Service
public class OrderDiagnosisAgentService {

    public record DiagnosisFact(String orderId, String rootCause, boolean eligibleForCompensation) {}
    public record DiagnosisReport(String orderId, String summary, String suggestedAction) {}

    private final PromptExecutor promptExecutor;
    private final OrderDiagnosticTools diagnosticTools;

    public OrderDiagnosisAgentService(
            PromptExecutor promptExecutor,
            OrderDiagnosticTools diagnosticTools
    ) {
        this.promptExecutor = promptExecutor;
        this.diagnosticTools = diagnosticTools;
    }

    public DiagnosisReport diagnoseOrder(String userQuestion) {
        // 1. 注册可用工具
        ToolRegistry toolRegistry = ToolRegistry.builder()
                .tools(diagnosticTools)
                .build();

        // 2. 演示用内存检查点；生产环境可替换为文件或 JDBC PersistenceStorageProvider
        var checkpointStorage = new InMemoryPersistenceStorageProvider();

        // 3. 用 Java Builder 构建可控 Agent
        AIAgent<String, DiagnosisReport> agent = AIAgent.builder()
                .promptExecutor(promptExecutor)
                .llmModel(OpenAIModels.Chat.GPT4oMini)
                .toolRegistry(toolRegistry)
                .maxAgentIterations(8) // 强制限制最大步数，防无限工具循环
                .<String, DiagnosisReport>functionalStrategy("order-diagnosis", (ctx, input) -> {
                    // 阶段 1：只给只读诊断工具，要求产出强类型 DiagnosisFact
                    DiagnosisFact fact = ctx.subtask("结合工具查询该订单异常原因：" + input)
                            .withOutput(DiagnosisFact.class)
                            .withTools(diagnosticTools)
                            .run();

                    // 阶段 2：不再开放任何工具，仅基于阶段 1 的结构化事实生成最终客服建议
                    return ctx.subtask("""
                            基于以下诊断事实生成处理建议，不要编造未查到的状态：
                            订单：%s，根因：%s，是否符合延误补偿条件：%s
                            """.formatted(fact.orderId(), fact.rootCause(), fact.eligibleForCompensation()))
                            .withOutput(DiagnosisReport.class)
                            .run();
                })
                .install(Persistence.Feature, config -> {
                    config.setStorage(checkpointStorage);
                    config.setEnableAutomaticPersistence(true);
                })
                .build();

        return agent.run(userQuestion);
    }
}
```

> **代码细节提示**：
> - 上面 `AIAgent` 使用 `maxAgentIterations(8)` 和分阶段 `subtask` 限制了工具暴露范围；
> - 实际生产中，如果每个请求状态相互独立，建议每次运行生成独立的 `run` 实例或绑定唯一任务 ID（避免不同用户的上下文或内存快照串台）；如果使用 `Persistence`，生产环境应更换为持久化的 `FilePersistenceStorageProvider` 或数据库实现（如基于 JDBC 的持久化提供者）。
> - 如果需要导出链路，还可以链式追加 `.install(OpenTelemetry.Feature, cfg -> ...)` 接入企业已有的 OTLP Collector 或 Langfuse。

---

## 六、常见坑与排查清单（Java 开发者最容易踩的 5 个坑）

### 坑 1：把 Spring AI 的 `ChatClient` Advisors 当成也会拦截 Koog Agent 循环

**现象**：在 Spring AI 配置了自定义的 `CallAdvisor`（比如做日志打印、RAG 注入或内容拦截），但跑 Koog Agent 时发现这些 Advisor 根本没触发。

**根因**：`koog-spring-ai-starter-model-chat` 适配的是底层的 **`ChatModel`**（和可选 `ModerationModel`），而不是上层的 `ChatClient`。并且 Koog 会把请求中的 `internalToolExecutionEnabled` 设为 `false`，由 Koog 自己接管整条多轮调用链。

**建议**：日志、追踪、检查点与工具拦截统一放在 Koog 的 `Feature`（如 `OpenTelemetry.Feature`、`Persistence.Feature`）或 Java `@Tool` 方法入口内处理，不要指望 `ChatClient` 的 Advisor 跨层生效。

### 坑 2：Spring Boot 启动报错：`PromptExecutor` 自动装配冲突或找不到唯一 `ChatModel`

**现象**：项目里同时配了 OpenAI 和本地 Ollama 两个模型 Starter（或同时引入了 `koog-spring-boot-starter` 和 `koog-spring-ai-starter-model-chat`），启动时直接报 `NoUniqueBeanDefinitionException`。

**根因**：
1. 两个 `koog-*` Starter 都会尝试自动装配 `PromptExecutor`；
2. Spring AI 容器内存在多个 `ChatModel` Bean 时，Koog 适配器不知道该包装哪一个。

**建议**：
- 选定单一接入路径（用 Spring AI 适配器就不要同时引 `koog-spring-boot-starter`）；
- 多模型共存时，在 `application.yml` 中明确设置 `koog.spring.ai.chat.chat-model-bean-name` 指向目标 Bean 名称。

### 坑 3：工具参数和返回值没有 `@LLMDescription`，模型频繁传错格式

**现象**：Java 方法参数明明叫 `s1`、`id`，返回值直接吐了一个未加说明的大对象 `toString()`，结果模型反复猜错参数格式、触发重试直到打满 `maxAgentIterations`。

**根因**：大模型看不到方法体内的业务代码，它唯一能参考的就是 `@Tool` 名称、方法签名以及 `@LLMDescription` 语义说明。

**建议**：
- 每个 `@Tool` 方法和每个参数都补全清晰的 `@LLMDescription`（含格式示例，如 `ORD-20261228-001`）；
- 工具返回值尽量返回精简明确的 JSON 字符串或只包含关键字段的 Record，避免把整张数据库表字段全塞回上下文。

### 坑 4：直接用 Java `extends SimpleTool` 踩进 Kotlin `suspend` 互操作泥潭

**现象**：看网上的 Kotlin 教程直接照抄继承 `SimpleTool` 或实现低层 `Tool` 抽象类，结果在 Java 里被迫面对 `Continuation<? super ...>` 参数，编译和调试极其痛苦。

**根因**：Koog 内部工具基类使用 Kotlin `suspend` 协程函数签名。

**建议**：Java 代码**一律优先使用 `implements ToolSet` + `@Tool` + `@LLMDescription`**，或者使用 Koog 专门为 Java 设计的 Builder API，把协程调度交给框架内部转换。

### 坑 5：开着 `Persistence` 却往 `AIAgentStorage` 里塞不可序列化对象，或误以为它能替代业务幂等

**现象**：任务崩溃恢复时发现某些自定义上下文变量丢了；或者检查点恢复重跑某一节点时，把退款/发券接口又调了一遍。

**根因**：
1. `Persistence` 仅持久化可序列化对象，不可序列化对象会被跳过；
2. 检查点恢复保证了“流程从哪一步继续”，但**不自动保证外部 HTTP/DB 写接口不重复执行**。

**建议**：存入 Agent 状态的对象尽量用简单的 `record` / POJO 并验证序列化；凡是涉及资金、发券、创建工单的 `@Tool`，必须在工具侧配合业务幂等键（可参考 [AI Agent 工具幂等键入门：重试和断线重放时如何避免重复写入](/articles/ai-agent-tool-idempotency-for-java-beginners)）。

---

## 七、实践建议：Java 团队的四步渐进落地路线

1. **第 1 步（先从单步 `ToolSet` + `maxAgentIterations` 跑通）**：不要一上来就画 10 个节点的复杂 Graph。先用 `koog-spring-ai-starter-model-chat` 复用现有 Spring AI `ChatModel`，把 2~3 个只读工具封成 `ToolSet`，确认 `.maxAgentIterations(...)` 与 `@LLMDescription` 生效；
2. **第 2 步（用 `functionalStrategy` 做阶段拆分与工具隔离）**：一旦发现单轮循环里工具太多、模型容易乱调，立刻用 `ctx.subtask(...).withTools(...).withOutput(...)` 把“查询分析”和“结论生成/草稿提交”拆开；
3. **第 3 步（引入 `OpenTelemetry` 与 `Persistence` 补齐生产韧性）**：接入 `OpenTelemetry.Feature` 看清每步耗时和 Token 消耗，再对长耗时任务开启持久化 `PersistenceStorageProvider`；
4. **第 4 步（评估复杂流程是否升级 `AIAgentGraphStrategy`）**：当任务出现明确的多分支路由、回环重试与静态可视化需求时，再把核心链路重构为节点强类型的 `AIAgentGraphStrategy`。

---

## 八、总结

在 Java 生态做 AI Agent 开发，工程师最怕两件事：**一是为了追新框架被迫迁移到 Python 技术栈，二是手写 `while` 循环导致线上失控、无法追踪、无法断点恢复**。

**JetBrains Koog** 结合 **Spring AI** 给出了一个非常务实的 JVM 解法：
- **不抛弃已有投资**：通过 `koog-spring-ai-starter-*`，原本配置好的 Spring AI `ChatModel`、`EmbeddingModel`、`ChatMemoryRepository` 和 `VectorStore` 可以直接桥接给 Koog；
- **Java 友好且有强边界**：用 `AIAgent.builder()`、`ToolSet` + `@Tool`、`subtask` 工具作用域隔离和 `maxAgentIterations` 把 Agent 拉回工程可控范围；
- **面向生产的运行时能力**：把 `Persistence`（节点级检查点）和 `OpenTelemetry` 作为一等公民嵌进构建器里，同时注意 `koog-spring-boot-starter` 的 `-beta` 状态、双套接入路线不要混用，以及写操作工具仍需独立幂等保障。

---

## 九、参考资料

1. [JetBrains Koog 官方文档（docs.koog.ai）](https://docs.koog.ai/)
2. [JetBrains/koog GitHub 官方仓库](https://github.com/JetBrains/koog)
3. [JetBrains/koog Releases 发布记录](https://github.com/JetBrains/koog/releases)
4. [Maven Central - ai.koog:koog-agents-jvm](https://central.sonatype.com/artifact/ai.koog/koog-agents-jvm)
5. [Maven Central - ai.koog:koog-spring-boot-starter](https://central.sonatype.com/artifact/ai.koog/koog-spring-boot-starter)
6. [Spring AI 官方参考文档](https://docs.spring.io/spring-ai/reference/)
7. [本站关联：LangGraph4j + Spring AI 入门：用有向状态图编排可控的 Java AI Agent](/articles/langgraph4j-spring-ai-state-graph-for-java-beginners)
8. [本站关联：Spring AI + Langfuse 工程化入门：用 Spring Boot 4 原生 OpenTelemetry 打通 LLM 追踪、提示词内容与线上评测](/articles/spring-ai-langfuse-opentelemetry-observability-for-beginners)
