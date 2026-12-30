---
title: Spring AI vs LangChain4j 架构选型对比
shortTitle: Spring AI vs LangChain4j
description: 面向已有 Spring Boot 生产经验的架构师与工程师，从运行时耦合、调用链抽象、会话记忆、RAG 流水线、工具审批与可观测性六个维度深度对比 Spring AI 2.1 与 LangChain4j 1.x，给出可执行选型决策树与迁移成本评估。
date: 2026-12-31
tags:
  - Spring AI
  - LangChain4j
  - AI 工程化
  - AI Agent
  - 架构选型
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L3-进阶
articleType: comparison
---

# Spring AI vs LangChain4j 架构选型对比

> **适用读者**：已具备 Spring Boot 生产落地经验、需要为企业 Java AI 底座做技术拍板的研发负责人、架构师与资深工程师。本文跳过基础 API 科普，直接拆解 **Spring AI 2.1** 与 **LangChain4j 1.x** 的架构内核、真实取舍（Trade-off）、选型决策树与双向迁移成本。

> **版本与事实边界说明（截至 2026 年 12 月）**：
> 1. **Spring AI 基线**：本文以 **Spring AI `2.1.x`**（`2.1.0` GA 于 2026 年 11 月发布，`2.1.1` 于 2026 年 12 月发布）为准，官方运行基线为 **Java 17+ 与 Spring Boot `4.2.x` / Spring Framework `7.1`**。仍在维护 Spring Boot `3.x` 的项目只能停留在 Spring AI `1.1.x` 维护分支，无法直接享用 `2.1` 新增的 `Session` API、`ToolCallConfirmationPolicy` 与 `DecisionModel` 等特性。
> 2. **LangChain4j 基线**：本文以 **LangChain4j `1.x`** 体系为准（核心库已于 2025 年年中进入 1.0 GA，2026 年底社区演进至 `1.25.x`–`1.26.x` 发布流）。需要注意：`langchain4j-spring-boot-starter`（面向 Spring Boot 3）与 `langchain4j-spring-boot4-starter`（面向 Spring Boot 4）以及 `langchain4j-agentic` 多智能体模块仍处于高频迭代期（例如 Maven Central 上部分 starter 与扩展模块以 `1.25.0-beta35` 等预览后缀发布），生产引入必须通过 `langchain4j-bom` 严格锁版本。

---

## 一、为什么会面临这个选型问题？

在 Java 生态中，Spring AI 与 LangChain4j 早已跨过“谁能调通大模型”的早期阶段，真正的选型分歧通常来自四个工程约束：

1. **Spring Boot 基座升级节奏**：存量核心系统仍运行在 Spring Boot `3.5.x` 且短期内不具备升级 Spring Boot `4.x` 的测试窗口，但业务要求立刻接入大模型与工具调用。
2. **多运行时复用诉求**：同一家企业内部既有 Spring Boot 在线服务，又有独立批处理任务（Plain Java / CLI）或 Quarkus / Micronaut 微服务，希望 RAG 切分、Prompt 契约与工具逻辑跨运行时复用。
3. **控制面与切面治理方式**：团队究竟习惯 **Spring 式 AOP / 责任链**（请求前注入记忆、请求后截断/重试/落库均可编程改写），还是更偏好 **强类型接口代理**（像 Feign / MyBatis Mapper 一样写接口即用）？
4. **演进路线锁定风险**：未来一年业务是从“单轮问答 + 简单工具”走向“长周期审批 Agent + 跨服务 MCP/A2A”，还是只需要稳定可控的“企业知识库 RAG + 结构化提取”？

---

## 二、核心差异全景矩阵

| 评估维度 | Spring AI (`2.1.x`) | LangChain4j (`1.x`) | 工程判断要点 |
| --- | --- | --- | --- |
| **设计哲学** | Spring Portable Service Abstraction：把 LLM、VectorStore 当作 `DataSource` 一样做自动化装配与切面治理 | Java-First 独立组件库：核心零框架依赖，通过 `@AiService` 动态代理屏蔽底层样板代码 | Spring 深度团队偏爱前者；多框架/纯 Java 库作者偏爱后者 |
| **Spring Boot 耦合** | **强绑定**：`2.1.x` 绑定 Spring Boot `4.2.x` + Spring Framework `7.1`；Boot 3 仅能用 `1.1.x` | **解耦**：同时提供 `-spring-boot-starter`（Boot 3）与 `-spring-boot4-starter`（Boot 4），也支持 Quarkus/Micronaut/纯 Java | 基座无法升 Boot 4 是当前放弃 Spring AI 2.1 的首要现实原因 |
| **调用链扩展机制** | `ChatClient` + 可组合 `Advisor` 链（支持改写 Request/Response 与递归循环控制） | `@AiService` 代理 + `ChatModelListener`（面向观测）+ `RetrievalAugmentor` / `ToolProvider` | **关键差异**：`Advisor` 可阻断、重试、改写响应；`ChatModelListener` 仅用于只读观测 |
| **工具调用与审批** | `ToolCallingAdvisor` 自动接管循环；`2.1` 原生支持 `ToolCallConfirmationPolicy` 批前拦截、`ToolCallLimits` | `@Tool` + `ToolExecutor`；支持 `ToolProvider` 按每次请求动态生成工具列表 | Spring AI 2.1 的原生无状态暂停审批明显领先；LangChain4j 动态工具装配更灵活 |
| **会话与多轮记忆** | `2.1` 推出事件日志型 `Session` API（`SessionMemoryAdvisor`），正式废弃旧 `ChatMemory`；`MessagePart` 保留 `ReasoningPart` 签名 | `ChatMemory`（`MessageWindow` / `TokenWindow`）+ `ChatMemoryProvider` + `ChatMemoryStore` | LangChain4j 记忆模型更轻便稳定；Spring AI 2.1 正处于旧 API 退场切换期 |
| **模块化 RAG** | `QuestionAnswerAdvisor`（简单 RAG）与 `RetrievalAugmentationAdvisor`（`spring-ai-rag` 模块化管线） | `ContentRetriever`（简单 RAG）与 `RetrievalAugmentor`（支持多路 `QueryRouter` 与 `ScoringModel` 重排） | 两者设计高度对称，Spring AI 胜在与 Boot VectorStore 自动装配一体 |
| **多智能体编排** | 核心层克制，定位为单 Agent 执行原语；图/持久化编排交由 `spring-ai-agent-utils`、Alibaba `ReactAgent`、Temporal 等生态 | 内置 `langchain4j-agentic`（`@Agent`、`AgenticScope`、顺序/并行/循环/条件/Supervisor），但仍标 `@Experimental` | 两者在官方正式 GA 级别都没有“一统江湖”的分布式持久化工作流引擎 |
| **MCP 协议生态** | 官方团队深度参与 MCP Java SDK；`2.1.x` 原生适配 stateless MCP（`2026-07-28` 规范） | 提供 `langchain4j-mcp` 客户端（适配 `ToolProvider`）及社区 `langchain4j-community-mcp-server` | Spring AI 紧跟 MCP 最新规范与 Spring Boot Starter 体系更紧密 |
| **可观测性与运维** | 原生接入 **Micrometer `ObservationRegistry`** 与 `spring-boot-starter-opentelemetry` | 通过 `ChatModelListener` 暴露 OpenTelemetry GenAI 语义属性；与 Boot Actuator 需额外桥接 | 已有 Prometheus + Tempo/Langfuse 的 Spring 团队接 Spring AI 成本最低 |
| **锁定与演进风险** | 锁定在 Spring 技术栈与大版本升级节奏内，但社区/Broadcom 长期维护确定性高 | 对 Spring 版本无锁定；但 `1.x` 部分新模块（`agentic`/Boot 4 starter）处于 Beta 演进中 | 警惕 Beta 模块签名变动；核心业务建议套一层防腐接口 |

---

## 三、关键工程场景逐项对比

### 1. 调用链扩展：`Advisor` 拦截链 vs `@AiService` 代理 + `ChatModelListener`

这是两个框架最本质的架构分水岭：**Spring AI 的 `Advisor` 是围绕请求/响应的“双向可写 AOP 拦截器”，而 LangChain4j 把编排收敛在 `AiServices` 动态代理内部，把横切扩展拆成了专用 SPI。**

```mermaid
flowchart LR
    subgraph SpringAI["Spring AI 2.1 ChatClient Advisor 链"]
        direction LR
        U1["业务调用 chatClient.prompt()"] --> A1["SessionMemoryAdvisor\n(Order: HIGHEST+1000)"]
        A1 --> A2["RetrievalAugmentationAdvisor\n(Order: 0)"]
        A2 --> A3["ToolCallingAdvisor\n(递归循环 / 审批拦截)"]
        A3 --> M1["ChatModel"]
        M1 -.->|"响应回流可被各层 Advisor 改写或中断"| A3
    end

    subgraph LC4J["LangChain4j 1.x @AiService 代理结构"]
        direction LR
        U2["业务调用 Assistant 接口"] --> P["AiServices 动态代理"]
        P --> CM["ChatMemoryProvider"]
        P --> RA["RetrievalAugmentor"]
        P --> TP["ToolProvider / ToolExecutor"]
        P --> M2["ChatModel"]
        M2 -.->|"只读事件回调"| L["ChatModelListener"]
    end
```

#### Spring AI 2.1：可改写、可中断的链式拦截

在 Spring AI 2.1 中，记忆加载、RAG 注入、甚至工具执行循环本身（`ToolCallingAdvisor`）都只是链表里的一个 `CallAdvisor` / `StreamAdvisor`。这意味着业务方可以像写 Servlet Filter 或 Spring Security FilterChain 一样，在任何环节注入**鉴权、敏感词脱敏、成本熔断、缓存命中直接短路返回**：

```java
// Spring AI 2.1：自定义 CallAdvisor 拦截请求并实现预算短路
public class TokenBudgetAdvisor implements CallAdvisor {

    private final TenantQuotaService quotaService;

    public TokenBudgetAdvisor(TenantQuotaService quotaService) {
        this.quotaService = quotaService;
    }

    @Override
    public String getName() {
        return "TokenBudgetAdvisor";
    }

    @Override
    public int getOrder() {
        // 排在 SessionMemoryAdvisor 之后、ToolCallingAdvisor 之前
        return Ordered.HIGHEST_PRECEDENCE + 200;
    }

    @Override
    public ChatClientResponse adviseCall(ChatClientRequest request, CallAdvisorChain chain) {
        String tenantId = String.valueOf(request.context().get("tenantId"));
        if (!quotaService.hasRemainingBudget(tenantId)) {
            throw new QuotaExceededException("Tenant daily token budget exhausted: " + tenantId);
        }
        ChatClientResponse response = chain.nextCall(request);
        if (response.chatResponse() != null && response.chatResponse().getMetadata() != null) {
            quotaService.recordUsage(tenantId, response.chatResponse().getMetadata().getUsage());
        }
        return response;
    }
}
```

#### LangChain4j 1.x：面向接口契约的 `@AiService` + 只读 `ChatModelListener`

LangChain4j 不鼓励你去改写代理内部的通用拦截链，而是把职责拆得非常“面向对象”：对话模板与出参映射写在 Java 接口上，底层观测交给 `ChatModelListener`。

```java
// LangChain4j 1.x：声明式业务接口
@AiService
public interface SupportAssistant {

    @SystemMessage("你是企业售后诊断助手，只能依据检索到的工单与规则回答。")
    @UserMessage("工单 {{ticketId}} 问题：{{query}}")
    SupportDiagnosis diagnose(
        @MemoryId String sessionId,
        @V("ticketId") String ticketId,
        @V("query") String query
    );
}
```

```java
// LangChain4j 1.x：通过 ChatModelListener 做统一可观测埋点（不修改请求/响应）
@Bean
public ChatModelListener auditChatModelListener(MeterRegistry meterRegistry) {
    return new ChatModelListener() {
        @Override
        public void onRequest(ChatModelRequestContext requestContext) {
            requestContext.attributes().put("startNanos", System.nanoTime());
        }

        @Override
        public void onResponse(ChatModelResponseContext responseContext) {
            long start = (long) responseContext.attributes().getOrDefault("startNanos", System.nanoTime());
            meterRegistry.timer("llm.call.duration").record(System.nanoTime() - start, TimeUnit.NANOSECONDS);
            var usage = responseContext.chatResponse().tokenUsage();
            if (usage != null) {
                meterRegistry.counter("llm.tokens.total").increment(usage.totalTokenCount());
            }
        }

        @Override
        public void onError(ChatModelErrorContext errorContext) {
            meterRegistry.counter("llm.call.errors").increment();
        }
    };
}
```

**工程取舍**：
- 如果你需要**大量横切策略**（语义缓存短路、动态提示词重写、租户级路由改写），Spring AI `Advisor` 模型的扩展力明显更强。
- 如果你的需求主要是**把大模型封装成干净的领域服务接口**，不想让业务层到处写流式 Builder，LangChain4j 的 `@AiService` 开发体验和代码可读性通常更好，且更容易做纯粹的接口 Mock 单测。

---

### 2. 工具调用与人工审批边界

高风险写操作（退款、删库、发送外部通知）的人工确认（Human-in-the-Loop）和动态工具权限裁剪，是生产级 Agent 绕不开的硬需求。两者在这个维度上的发力点完全不同：

- **Spring AI 2.1 强在“原生审批刹车与循环预算控制”**：
  Spring AI `2.1.0` 引入了 `@Tool(requiresConfirmation = true)`、`ToolCallConfirmationPolicy` 与 `ToolCallDecisions`（详见本站 [Spring AI 2.1 人工确认实战](/articles/spring-ai-2-1-tool-call-confirmation-hitl-for-java-beginners)），以及 `ToolCallLimits` 防止工具调用无限死循环。最关键的工程设计是**批前检查 + 无状态暂停**：模型同一轮请求了 3 个工具，只要其中 1 个命中 `ToolCallConfirmationPolicy`，`ToolCallingManager` 会抛出 `ToolCallConfirmationRequiredException` 并由 `ToolCallingAdvisor` 优雅暂停整批执行，把待确认元信息返回给业务层落库，释放线程；等审批人几小时后同意，再调用 `ToolCallingManager.executeToolCalls(prompt, reply, decisions)` 恢复。
- **LangChain4j 强在“按请求动态装配工具（`ToolProvider`）”**：
  LangChain4j 的 `ToolProvider` 接口允许你在每次请求进入 `@AiService` 时，根据当前登录用户的权限或上下文动态决定向模型暴露哪些 `@Tool` 或 MCP 工具；而在多智能体场景下，`langchain4j-agentic` 则提供了工作流层面的错误处理与监听（参见 [LangChain4j Agentic 多智能体实战](/articles/langchain4j-agentic-spring-boot-for-java-beginners)）。但**在标准单 `@AiService` 循环内部，LangChain4j 尚未提供像 Spring AI 2.1 `ToolCallConfirmationPolicy` 那样开箱即用、可跨进程无状态恢复的批前审批原语**，通常需要自己在 `ToolExecutor` 包装层或工作流节点外部自行实现挂起与恢复状态机。

| 能力细项 | Spring AI `2.1.x` | LangChain4j `1.x` |
| --- | --- | --- |
| 工具定义方式 | `@Tool` / `FunctionToolCallback` / `ToolCallbackProvider` | `@Tool` / `ToolSpecification` + `ToolExecutor` |
| 按用户/请求动态裁剪工具 | 支持自定义 `ToolCallbackResolver` 或在请求 `.toolCallbacks(...)` 传入 | 原生 `ToolProvider`（按 `ToolProviderRequest` 动态返回工具映射） |
| 单轮最大工具循环保护 | 原生 `ToolCallLimits` + `ToolCallLimitExceededException` | `AiServices.maxSequentialToolsInvocations(int)`（限制连续工具轮次） |
| 批前人工确认挂起/恢复 | **原生支持**（`ToolCallConfirmationPolicy` + `ToolCallDecisions`） | 需自行封装 `ToolExecutor` 拦截或在 `langchain4j-agentic` 流程外挂起 |

---

### 3. 会话记忆与思考模型消息保真

到了 2026 年，工程实践中最大的隐性坑之一是 **Reasoning Models（思考模式）与多轮 Tool Calling 混用时的消息往返丢字段**。例如 Anthropic Adaptive Thinking 或 Gemini Thinking 在工具调用轮次间要求原样回传推理签名/思考块，否则服务端校验直接报错或推理连贯性断崖下降。

- **Spring AI 2.1 的重构**：
  Spring AI `2.1.0` 在消息模型层引入了有序列表结构 **`MessagePart`**（包含 `TextPart`、`ReasoningPart`、`ToolCallPart`、`ToolResultPart`、`MediaPart` 等），专门解决推理块、交错工具调用和厂商思考签名在多轮会话中无损往返的问题。同时，官方在 `2.1.0` 正式**弃用了旧版 `ChatMemory` 与 `MessageChatMemoryAdvisor`**（计划在 `3.0.0` 移除），全面转向基于事件日志的 **`Session` API**（`SessionService` + `SessionMemoryAdvisor`），内置 JDBC 持久化、上下文压缩（Compaction）与按需召回能力。
- **LangChain4j 1.x 的实现**：
  LangChain4j 长期保持稳定的 `ChatMemory` 抽象，提供按消息条数裁剪的 `MessageWindowChatMemory` 和按 Token 预算裁剪的 `TokenWindowChatMemory`，并通过 `ChatMemoryProvider` 与 `ChatMemoryStore`（可对接 Redis/JDBC/Mongo）完成多会话持久化。它的学习曲线极低、API 稳定，但在复杂长会话事件回放、自动压缩摘要及思考块签名透传等“长周期 Agent 状态”能力上，不如 Spring AI 2.1 的新 `Session` 模型原生。

```java
// Spring AI 2.1：基于 Session API 管理多轮记忆（替代已废弃的 MessageChatMemoryAdvisor）
@Bean
ChatClient chatClient(ChatClient.Builder builder, SessionService sessionService) {
    SessionMemoryAdvisor sessionAdvisor = SessionMemoryAdvisor.builder(sessionService)
            .build();
    return builder
            .defaultAdvisors(sessionAdvisor)
            .build();
}
```

```java
// LangChain4j 1.x：基于 ChatMemoryProvider + 自定义 ChatMemoryStore 持久化记忆
@Bean
ChatMemoryProvider chatMemoryProvider(ChatMemoryStore redisChatMemoryStore) {
    return memoryId -> MessageWindowChatMemory.builder()
            .id(memoryId)
            .maxMessages(20)
            .chatMemoryStore(redisChatMemoryStore)
            .build();
}
```

---

### 4. 模块化 RAG 流水线对齐

在简单 RAG 场景，两者都是“一句话接入”（Spring AI 的 `QuestionAnswerAdvisor` 对标 LangChain4j 的 `ContentRetriever`）；而在生产级模块化 RAG（查询改写、多路路由、重排过滤、空召回拒答）上，两者的抽象几乎一一对应：

| RAG 流水线阶段 | Spring AI (`spring-ai-rag`) | LangChain4j (`langchain4j`) |
| --- | --- | --- |
| 总控编排入口 | `RetrievalAugmentationAdvisor` | `DefaultRetrievalAugmentor` |
| 查询改写 / 扩展 | `QueryTransformer`（如 `RewriteQueryTransformer`） | `QueryTransformer`（如 `CompressingQueryTransformer`） |
| 多源路由 | `DocumentRetriever` 组合 / 自定义路由 | `QueryRouter`（如 `LanguageModelQueryRouter`） |
| 检索执行 | `VectorStoreDocumentRetriever` | `EmbeddingStoreContentRetriever` / `WebSearchContentRetriever` |
| 结果融合与重排 | `DocumentJoiner` + `DocumentPostProcessor` | `ContentAggregator`（`ReRankingContentAggregator` + `ScoringModel`） |
| 上下文注入 | `QueryAugmenter`（含无上下文拒答策略） | `ContentInjector` |

**真实差异不在“接口漂不漂亮”，而在两点**：
1. **向量库与重排模型开箱覆盖度**：LangChain4j 历史积累的向量库和 `ScoringModel`（如 Cohere、Jina、ONNX 本地重排）集成范围依然略广，且不强制捆绑 Spring Boot AutoConfiguration；Spring AI 则在对接 PGvector / Milvus / Qdrant 等主流库时，能直接复用 Spring Boot `DataSource`、健康检查与事务/配置体系。
2. **与业务切面的融合度**：在 Spring AI 中，`RetrievalAugmentationAdvisor` 天然运行在 `Advisor` 链中，你可以直接通过 `.advisors(a -> a.param(VectorStoreDocumentRetriever.FILTER_EXPRESSION, ...))` 从当前 Spring Security 上下文透传租户权限过滤条件；LangChain4j 中同类动态过滤通常需要自定义 `ContentRetriever` 或基于 `Query.metadata()` 传递。

---

### 5. 可观测性与企业运维成本

生产环境排查“为什么这笔调用花了 12 秒 / 烧了 8 万 Token”时，两者的生态落差非常直观：

- **Spring AI 2.1**：与 Spring Boot `4.2.x` 的 `spring-boot-starter-opentelemetry` 及 Micrometer `ObservationRegistry` 深度融合。只需打开常规观测配置，HTTP 入口 Span、ChatClient Span、Advisor Span、VectorStore 检索 Span 和 `@Tool` 执行 Span 会自动串成同一条 Trace，配合 `ObservationFilter` 即可脱敏并导出到 Langfuse、Grafana Tempo 或 Datadog（具体实战配置参见 [Spring AI + Langfuse OpenTelemetry 工程化实践](/articles/spring-ai-langfuse-opentelemetry-observability-for-beginners)）。
- **LangChain4j 1.x**：在原生层面提供 `ChatModelListener` 和 GenAI 语义约定属性。如果你跑在 Quarkus 上，Quarkus 扩展已帮你打通 OTel；但如果跑在 Spring Boot 上，要想把 `ChatModelListener` 的事件无缝并入 Spring Boot Actuator / Micrometer 的全局 Trace 与业务日志 MDC，往往需要额外编写少量桥接代码或引入配套观测模块。

---

## 四、选型决策树与反模式

### 1. 选型决策树

```mermaid
flowchart TD
    Start["准备在 Java 服务中引入 AI 框架"] --> Q1{"核心系统是否已运行或可升级至\nSpring Boot 4.x?"}
    Q1 -- "否，锁定 Boot 3.x / 非 Spring 运行时" --> Q2{"是否只需要 1~2 个模型 API\n（如结构化提取/单轮问答）?"}
    Q1 -- "是，Spring Boot 4.2+" --> Q3{"是否需要在 Quarkus / 纯 Java SDK\n复用同一套 AI 核心包?"}

    Q2 -- "是" --> RawSDK["优先原生厂商 SDK\n(google-genai / openai-java) 或 Spring AI 1.1.x"]
    Q2 -- "否，需完整 RAG / @AiService / 工具" --> PickLC4J["选择 LangChain4j 1.x\n(spring-boot-starter)"]

    Q3 -- "是，需跨框架复用" --> PickLC4J4["选择 LangChain4j 1.x\n(spring-boot4-starter)"]
    Q3 -- "否，纯 Spring 生态团队" --> Q4{"是否重度依赖原生长周期审批、\nSession 压缩或 Micrometer OTel?"}

    Q4 -- "是" --> PickSpringAI["选择 Spring AI 2.1.x\n(ChatClient + Advisor + Session)"]
    Q4 -- "否，更偏好声明式接口代理\n且流程以静态串联为主" --> Either["两者皆可：偏 AOP 治理选 Spring AI，\n偏接口契约选 LangChain4j"]
```

### 2. 什么时候“两个都不该引入”？

架构选型中最容易犯的错误，是为了一个并不复杂的 AI 能力引入整套通用框架及其传递依赖税：

1. **只接单一厂商托管状态接口**：如果你的后端只是代理 **OpenAI Responses API** 或 **Gemini Interactions API**（自带服务端会话状态、后台长任务与内置 Deep Research 工具），直接使用厂商官方 Java SDK（如 `com.google.genai:google-genai`）反而更轻量，能第一时间拿到新字段与新特性，无需等待抽象层对齐。
2. **模型路由、限流与鉴权已下沉到 AI 网关**：如果团队已经通过独立 AI 网关（如 Agentgateway / Envoy AI Gateway）统一做多模型切换、Token 限流和 MCP 聚合，应用层不需要再在框架层叠一套复杂的模型路由抽象，薄封装一个 HTTP/OpenAI 兼容客户端即可。
3. **重度长周期分布式状态机**：无论 Spring AI 还是 LangChain4j，进程内编排都不解决“容器宕机后如何自动重放第 7 步而不重复扣款”。一旦涉及分钟级/天级异步工作流，核心控制面应交给 **Temporal** 或 **Restate**，AI 框架只负责单步推理包装。

---

## 五、演进与双向迁移成本评估

### 1. 现实迁移成本拆解

| 迁移方向 | 典型触发原因 | 主要工作量与卡点 | 估算成本 |
| --- | --- | --- | --- |
| **Spring AI `1.x` → Spring AI `2.1.x`** | 需要原生长周期工具审批、`Session` 压缩、MCP 新规范 | 必须同步完成 **Spring Boot `3.x → 4.2.x`** 升级；`ChatMemory` / `MessageChatMemoryAdvisor` 需改写为 `Session` API；`spring-ai-advisors-vector-store` 等坐标重命名需更新 | **中~高**（主要受 Spring Boot 4 底座升级牵引） |
| **LangChain4j `1.x` → Spring AI `2.1.x`** | 团队统一收口 Spring 栈可观测性、原生长周期确认与 Session | `@AiService` 代理接口全部转为 `ChatClient` Service 封装；`ChatMemoryStore` 转为 `SessionRepository`；`RetrievalAugmentor` 重写为 `RetrievalAugmentationAdvisor`；但 `@Tool` 方法业务逻辑可大概率复用 | **中**（取决于 `@AiService` 与自定义 `ContentRetriever` 数量） |
| **Spring AI → LangChain4j `1.x`** | 业务要从 Spring Boot 拆入独立轻量 Worker / Quarkus 服务 | 拆掉 `Advisor` 链与 Boot AutoConfiguration 依赖，将 Prompt 组装迁入 `@AiService`，`Observability` 从 Micrometer 切至 `ChatModelListener` | **中**（若原本强依赖 `Advisor` 改写请求上下文，重构面较大） |

### 2. 降低锁定风险的防腐层设计（工程建议）

无论最终拍板哪一方，建议在业务域与 AI 框架之间保留一层轻量**防腐层（Anti-Corruption Layer）**，避免将框架注解（如 `@Tool`、`@AiService`、`Advisor`）直接污染核心领域服务：

1. **领域服务接口与框架隔离**：控制器和编排层只依赖业务接口（如 `OrderDiagnosisPort`），不要把 `ChatClient`、`ChatResponse` 或 `AiMessage` 直接透传到领域层和前端 DTO。
2. **工具逻辑 POJO 化**：把真正的业务查询、校验与落库逻辑写在纯 Spring `@Service` 中；无论是 Spring AI 的 `@Tool` 包装类还是 LangChain4j 的 `@Tool` 包装类，都只做一层薄参数映射和异常文案转换（给模型看的可恢复错误提示）。
3. **契约验证与回归测试清单**：
   - **底层 Mock 验证**：Spring AI 侧用模拟 `ChatModel` 验证 `Advisor` 执行顺序与 `ToolCallConfirmationPolicy` 是否真正拦截写操作（确认零副作用）；LangChain4j 侧用接口 Mock + 集成测试验证 `@AiService` 结构化出参反序列化与 `@MemoryId` 多租户隔离。
   - **依赖与版本门禁**：在 `pom.xml` 中强制使用 `spring-ai-bom` 或 `langchain4j-bom`，严禁混用跨小版本子模块；若引入 `langchain4j-agentic` 或 `-spring-boot4-starter` 等含 Beta 标识模块，在 CI 中锁定精确版本号并在发版前运行端到端工具调用与结构化输出回归集。
   - **降级与熔断开关**：上线前确认已配置单轮最大工具调用次数（`ToolCallLimits` / `maxSequentialToolsInvocations`）、HTTP 超时与只读 Trace 脱敏规则，避免异常循环打穿预算。

---

## 参考资料

- [Spring AI Reference Documentation（ChatClient / Advisors / Tool Calling / Modular RAG）](https://docs.spring.io/spring-ai/reference/)
- [Spring AI 2.1.0 & 2.1.1 Release Announcements — Spring Official Blog](https://spring.io/blog/category/releases)
- [Human in the Loop with Spring AI 2.1: Tool Calls That Survive a Restart — Spring Blog](https://spring.io/blog)
- [LangChain4j Official Documentation（AI Services / Spring Boot Integration / Observability）](https://docs.langchain4j.dev/)
- [LangChain4j GitHub Repository & Releases](https://github.com/langchain4j/langchain4j)
- [Spring AI 2.1 人工确认实战：requiresConfirmation、ToolCallConfirmationPolicy 与 Session 持久化](/articles/spring-ai-2-1-tool-call-confirmation-hitl-for-java-beginners)
- [LangChain4j Agentic + Spring Boot 实战：声明式工作流与 AgenticScope](/articles/langchain4j-agentic-spring-boot-for-java-beginners)
