---
title: Restate + Spring AI 入门：用 Virtual Object 与 Durable Journal 打造轻量级可恢复 Java Agent
description: 面向有 Java 与 Spring Boot 基础的开发者，系统拆解 Restate（dev.restate:sdk-spring-boot-starter）与 Spring AI 的轻量级 Durable Execution 组合：Push 模式日志账本、@VirtualObject 会话串行锁、Restate.run 拆步隔离、Awakeable 人工审批挂起，以及与 Temporal + Spring AI 的工程选型边界。
date: 2026-12-25
tags:
  - AI Agent
  - LLM
  - Restate
  - Spring AI
  - Spring Boot
  - Tool Calling
  - Durable Execution
category: Agent 架构与编排
domain: agent-architecture
level: L2-实战
articleType: practice
---

# Restate + Spring AI 入门：用 `Virtual Object` 与 `Durable Journal` 打造轻量级可恢复 Java Agent

很多 Java 开发者在 Spring Boot 项目里写完第一个能调 `@Tool` 的 Agent 后，都会很快遇到和业务微服务完全不同的稳定性难题：

- **同一会话连发两条消息，记忆和状态直接写串**：用户在前端连续点击两次发送，两个 HTTP 线程同时读出旧对话历史、各自调用大模型，最后后写入的线程把先写入的工具结果覆盖掉；
- **多步工具执行到一半重启，已经花钱/改库的操作被重跑**：第 1 步模型推理和查订单已经成功，第 2 步刚准备改签机票时 Pod 滚动重启，重跑一次又多扣一笔手续费、多付一次大模型 Token；
- **等主管点“同意”要花 2 小时，线程不敢一直卡着**：把 `CompletableFuture.get()` 堵在 Controller 里，HTTP 早超时了，线程池也会被长尾审批请求拖垮；
- **想上 Durable Execution（可恢复执行），又觉得重型工作流集群太重**：之前本博客介绍过 [Temporal + Spring AI 入门](/articles/temporal-spring-ai-durable-agent-for-beginners)，但如果团队规模不大、不想运维整套多组件 Temporal 集群和 Worker 轮询体系，有没有更轻量的选择？

**Restate（开源分布式持久化执行引擎）+ Spring AI** 正好切中了这个空白。

Restate 服务端是一个**单二进制（Rust 实现，官方镜像 `restatedev/restate`）**的轻量运行时，通过 HTTP Push 模式调用你现有的 Spring Boot 应用；配合官方 **`dev.restate:sdk-spring-boot-starter`**，Java 开发者只需要用 `@VirtualObject`、`Restate.run(...)` 和 `Restate.awakeable(...)`，就能让普通 Spring AI Agent 具备**按会话串行加锁、步骤级崩溃续跑、以及零线程占用的长时人工审批挂起能力**。

> **版本与边界说明**：本文依据截至 **2026 年 12 月** 可核对的 Restate 官方 Java/Spring Boot 文档（`docs.restate.dev/develop/java/spring-boot`、`docs.restate.dev/ai/llm-sdk-integrations`）、`restatedev/sdk-java` 仓库、Maven Central 公开构件信息以及 Spring AI `2.x` 官方 Tool Calling 参考文档编写。
> 1. **依赖与运行基线**：文中 Restate Java SDK / Starter 对齐 **`2.12.0`**（2026 年 12 月发布），Spring Boot 侧搭配 **Spring AI `2.x`（如 `2.1.x`）**。需特别注意：Restate 官方文档注明 **`2.9.2` 及以上版本要求 Netty `4.1.132` 及以上**（若 Spring Boot 默认依赖树引入了更低版本 Netty，需在 `pom.xml` 显式对齐）；此外 Restate Java SDK 推荐 **JDK 23+** 以获得更好的 FFM 性能（在 JDK 17/21 环境接入前请先核对对应版本的官方兼容说明）。
> 2. **Spring AI 角色定位**：Restate 官方将 Spring AI 归类为 **LLM SDK**（负责模型适配与工具定义，执行循环由应用代码掌控）。在 Spring AI `2.0+` 中，旧的 `internalToolExecutionEnabled(false)` 属性已被移除，若要在 Restate 中手动按步拆解“模型推理”和“工具执行”，本文采用官方现行的 `AdvisorParams.toolCallingAdvisorAutoRegister(false)` 方式关闭 `ChatClient` 默认内置循环。
> 3. **示例代码边界**：文中包路径、注解与 `Restate.*` 静态 API 均对照官方新 Java SDK API 核验；“企业差旅改签审批 Agent”为基于真实 API 组织的教学骨架，接入生产支付/票务系统前，仍需在业务工具内部配合幂等键与权限校验。

---

## 一、背景与问题：为什么“能调通工具”离“线上敢跑”还差三件事？

先看一个真实的企业后台场景：**“差旅机票改签审批 Agent”**。员工在内部系统发来一句话：

```text
帮我把下周二去上海的航班改签成当天最早一班，如果差价超过 500 元先找我主管审批
```

这条任务背后的真实执行链条其实是这样走的：

```text
员工提交改签需求（sessionId = "trip-1024"）
  -> 第 1 步（LLM 推理）：分析意图，决定先调用查询原订单与可改签航班工具
  -> 第 2 步（只读工具）：查询原机票信息、备选航班与差价（820 元）
  -> 第 3 步（LLM 推理）：发现差价 820 > 500 元，发起高风险工具“申请改签扣款”
  -> 第 4 步（人工审批挂起）：发送审批单给部门主管，可能等 5 分钟，也可能等 3 小时
  -> 第 5 步（审批通过恢复）：主管点击“同意”
  -> 第 6 步（写操作工具）：调用票务接口完成改签并扣款，更新会话记忆返回结果
```

如果把这段流程写在一个普通的 Spring Boot `@Service` 里，线上很快会在三个地方出事故：

| 常见线上故障 | 普通 Spring Boot 代码发生了什么 | Restate + Spring AI 如何解决 |
| --- | --- | --- |
| **第 5 步发版重启，从头再来** | 第 1~3 步已经花钱调了 2 次大模型，重启后上下文全丢；或者用户重试请求，导致重复建审批单、重复改签 | 每一步成功结果写入 Restate **Durable Journal**；重启或重试时，已完成步骤直接从日志读取缓存结果，**绝不重调模型与工具** |
| **同一差旅单并发触发两次** | 用户连点两次“提交”，两个 Tomcat 线程同时读出旧状态，竞态覆盖甚至双倍扣款 | 用 **`@VirtualObject`** 以 `trip-1024` 作为 Key；Restate 保证同一个 Key 的写方法**天然单线程串行排队**，不用自己拼 Redis 分布式锁 |
| **等主管审批 3 小时占死线程** | 线程阻塞在 `CompletableFuture.get()`，HTTP 超时、线程池被打满，发布一重启挂起现场就丢 | 用 **`Restate.awakeable(...)`** 生成一次性唤醒令牌并挂起；挂起期间 **0 线程、0 内存占用**，主管点击同意后通过 Ingress 唤醒继续执行 |

---

## 二、核心概念：给 Java 开发者讲透 Restate 的四个积木

如果你之前熟悉 Spring Boot MVC 和数据库事务，把下面四个概念和现有经验对应起来，10 分钟就能看懂整套架构。

### 1. Push 模式 Durable Journal：它不是“另一个消息队列”

很多同学第一次听说 Restate，会把它误解成“RabbitMQ + Redis”，其实完全不是一回事。

```text
调用方 (Controller / 前端)
        │
        ▼ HTTP 请求
┌─────────────────────────┐
│  Restate Server (:8080) │ ◄── 维护每个任务的 Durable Journal（执行账本）与 K/V 状态
└───────────┬─────────────┘
            │ HTTP Push 调用 + 携带历史日志（Journal）
            ▼
┌─────────────────────────┐
│ Spring Boot 应用 (:9080)│ ◄── @RestateComponent / @VirtualObject
│  ├─ Restate.run("llm")  │     已完成的步骤直接返回日志结果，不再真调外部接口
│  ├─ Restate.run("tool") │
│  └─ Restate.awakeable() │     遇到未完成的等待，直接释放 JVM 线程并挂起
└─────────────────────────┘
```

你可以把 Restate Server 理解成**“带执行账本的智能反向代理”**：

1. **Pull 变 Push**：像 Temporal 那样需要你的应用长驻 Worker 轮询拉任务；而 Restate 由服务端通过 HTTP 主动调用你的 Spring Boot 暴露的 `9080` 端口（甚至在 Serverless/K8s 缩容到 0 时配合网关按需拉起）；
2. **日志即缓存**：每次代码执行到 `Restate.run("步骤名", ...)` 并成功返回后，返回值会被序列化进 Restate Journal；下次哪怕 JVM 崩溃、网络超时触发重试，Restate 再次推请求过来时，SDK 会直接把账本里记好的结果“回放”给你，跳过真实执行。

### 2. `@VirtualObject` 与 `StateKey`：自带单写入锁的会话容器

在 Agent 系统里，“一个会话（`conversationId`）或一张工单（`ticketId`）”就是最核心的并发边界。

Restate 提供了三种服务形态：`@Service`（无状态服务）、`@VirtualObject`（带 Key 状态对象）和 `@Workflow`（一次性长流程工作流）。对于需要**多轮对话、跨轮记忆、防并发写串**的 Agent，**`@VirtualObject` 是最顺手的建模方式**：

- **Key 级单线程串行**：所有标注 `@Handler` 的方法，对于**同一个 Key**（比如 `"trip-1024"`）在同一时刻只能有一个在跑，后续请求自动排队；而不同 Key（`"trip-1024"` 和 `"trip-1025"`）之间完全并行，互不影响；
- **`@Shared` 并发只读**：如果前端需要轮询“当前审批到哪一步了”或拉取聊天记录，给查询方法加上 `@Shared`，就能在不阻塞正在排队/挂起的主流程的前提下安全只读状态；
- **内置 K/V 状态**：通过 `StateKey.of("history", ConversationState.class)` 配合 `Restate.state().get(...)` / `set(...)`，直接把会话历史和当前审批单存在 Restate 管理的持久化状态里，无需为了保存中间步骤自己建好几张状态表。

> **小白注意**：正因为 `@VirtualObject` 的默认 `@Handler` 是按 Key 排他锁定的，如果某个对话在等待 `awakeable.await()` 人工审批期间，同一 `sessionId` 又发来了新消息，新消息会排队等待审批结束。如果你的业务需要“审批等待期间允许用户随时打断或并行开分支”，可以把**长等待审批拆到独立 `@Workflow` 或用任务 ID（`runId`）作为 Key**，而不要长期锁死整个用户的通用对话 Key。

### 3. 为什么不能把整个 `ChatClient` 工具循环塞进一个 `Restate.run(...)`？

这是把 Spring AI 接进 Restate 时**最核心的一条工程原则**。我们先对比两种写法：

```text
❌ 错误写法：把自动工具循环整块包进一个 Restate.run
Restate.run("run-whole-agent", () -> {
    return chatClient.prompt().user(msg).tools(flightTools).call().content();
    // 内部隐式发生：LLM #1 -> 查航班 -> LLM #2 -> 改签扣款(此时挂掉!)
});
👉 后果：第 2 次工具失败或重启时，Restate 只能重跑整个代码块，LLM #1 和查航班全白费，甚至可能引发重复副作用！

✅ 正确写法：关闭自动循环，把“模型推理”和“每个工具执行”拆成独立步骤
while (round < maxRounds) {
    LlmStepResult step = Restate.run("llm-round-" + round, LlmStepResult.class, () -> ...);
    if (!step.hasToolCalls()) return step.content();
    for (PlannedToolCall call : step.toolCalls()) {
        if (requiresApproval(call)) {
            ApprovalDecision decision = waitForManagerApproval(call); // Restate.awakeable()
        }
        String toolOutput = Restate.run("tool-" + call.name(), String.class, () -> ...);
    }
}
```

拆开之后，你立刻得到两个关键收益：
1. **故障只重试失败那一跳**：比如模型已经思考完并决定了参数，只因为下游票务接口抖动失败，恢复时**不会再次花钱请求大模型**，而是直接拿着账本里记好的模型决策重试工具；
2. **人工审批可以精确插在工具前**：在“模型说要改签”和“真正调改签接口”之间，自然插入 `Restate.awakeable(...)`，既不浪费大模型额度，也不怕审批过程中应用发版重启。

### 4. `Restate.awakeable(...)`：零线程占用的“持久化待办令牌”

你可以把 `Awakeable` 想象成一个**跨进程、持久化存储的 `CompletableFuture`**：

1. Agent 运行到需要人工拍板时，调用 `Awakeable<ApprovalDecision> approval = Restate.awakeable(ApprovalDecision.class)`，拿到一个全局唯一的字符串 `approval.id()`；
2. 通过 `Restate.run("notify-manager", ...)` 把这个 `awakeableId` 和工单摘要发给企微/钉钉/OA 审批表；
3. 调用 `ApprovalDecision decision = approval.await()`——此时 Restate 记录下等待点，你的 Spring Boot 方法执行上下文立即被挂起释放；
4. 2 小时后主管在前端点“同意”，Spring Boot 的 `@RestController` 收到 HTTP 请求，调用注入的 `restateClient.awakeableHandle(awakeableId).resolve(ApprovalDecision.class, decision)`，Restate 立刻唤醒刚才的 Agent 从 `await()` 下一行接着往下跑！

---

## 三、适用场景与不适用场景

任何框架都有自己的舒适区，选型前先对照下面两张边界表。

### 适用与不适用判断

| 判断维度 | 适合用 Restate + Spring AI | 不建议强行上 Restate |
| --- | --- | --- |
| **任务特征** | 多步骤 Tool Calling、涉及写库/扣款/发通知等外部副作用、需要防重放重复执行 | 单轮纯文本问答、简单摘要翻译（无工具调用、无跨步状态） |
| **人工介入** | 需要挂起几分钟到几天等待人工审批、Webhook 回调或第三方异步结果 | 纯同步即时对话（每次请求 2 秒内直接流式返回完） |
| **交互延迟** | 异步任务流、后台工单 Agent、分步进度推送（轮询 `@Shared` 或事件推送） | 需要浏览器端到端 **SSE 逐字打字机直出** 的强流式首包对话接口 |
| **并发与状态** | 希望按 `sessionId`/`orderId` 天然串行防竞态，不想手写分布式锁 + 状态机表 | 团队已经有成熟的分布式事务/状态机平台，且任务极其简单 |

### 与 `Temporal + Spring AI`、`手写状态机` 怎么选？

此前博客已经写过 [Temporal + Spring AI 入门](/articles/temporal-spring-ai-durable-agent-for-beginners) 和 [AI Agent 可恢复执行入门](/articles/ai-agent-durable-execution-for-java-beginners)，这里把三者放到同一张表里做诚实对比：

| 对比维度 | Restate + Spring Boot/AI | Temporal (`io.temporal:spring-ai`) | 自建 DB 状态机 + Outbox |
| --- | --- | --- | --- |
| **运行时部署形态** | **极轻量**：单二进制（`restatedev/restate`），开发和中小集群心智负担极低 | **相对重**：Temporal Server + DB 存储 + 独立的 Worker 轮询体系 | 无新中间件，但需自建状态表、调度表、死信与重试任务 |
| **通信模型** | **HTTP Push 模式**：Server 主动调 Spring Boot `9080` 端口 | **Pull 轮询模式**：Java Worker 长连接向 Server 拉取任务 | 本地线程 / MQ 消费 |
| **Spring AI 集成方式** | 无专有包装器；通过 `Restate.run` 包装 Spring AI 调用，**控制权完全在自己手里** | 官方 `io.temporal:spring-ai`（目前 Public Preview），提供 `TemporalChatClient` 与 `@SideEffectTool` | 完全自写 |
| **内置会话并发锁** | **`@VirtualObject` 原生支持按 Key 串行与 `@Shared` 读** | 需要靠 Signal + Workflow 状态机或业务层自行控制 | 需自己写悲观锁 / Redis 锁 |
| **学习与迁移成本** | 需注意**不可把重放边界内的非确定性逻辑漏出 `Restate.run`** | 需严格遵守 Temporal Workflow 确定性规则与历史大小限制 | 业务耦合高，后期扩展人工审批和重试很繁琐 |

一句话选型建议：**如果团队规模中小、希望用最轻的基础设施拿到 Durable Execution + 按会话加锁 + Awakeable 人工审批，优先考虑 Restate；如果公司已经重度运维 Temporal 平台，或偏爱官方直接代理 `ChatClient` 工具路由，选 Temporal。**

---

## 四、工程落地实战：用 Spring Boot + Restate + Spring AI 搭一个差旅改签审批 Agent

下面我们把前面讲的“差旅机票改签审批 Agent”完整落成一套可运行骨架。整个工程分为五个步骤：

```text
1. pom.xml 引入 dev.restate:sdk-spring-boot-starter + Spring AI Starter
2. application.yml 区分 Spring Web 端口与 Restate SDK 端口
3. 定义可 JSON 序列化的 Agent 状态与步骤 DTO（避开直接序列化 Spring AI Message 接口）
4. 编写 @RestateComponent + @VirtualObject 编排循环（Restate.run 拆步 + Awakeable 审批）
5. 用 @RestController 注入 Restate Client 对外提供对话、状态查询与审批回调入口
```

### 第一步：Maven 依赖配置（`pom.xml`）

```xml
<properties>
    <java.version>23</java.version>
    <restate.version>2.12.0</restate.version>
    <spring-ai.version>2.1.0</spring-ai.version>
    <!-- Restate Java SDK 2.9.2+ 要求 Netty 4.1.132+，若被父 POM 拉低可显式对齐 -->
    <netty.version>4.1.132.Final</netty.version>
</properties>

<dependencies>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>

    <!-- Restate 官方 Spring Boot Starter（2.12.0） -->
    <dependency>
        <groupId>dev.restate</groupId>
        <artifactId>sdk-spring-boot-starter</artifactId>
        <version>${restate.version}</version>
    </dependency>

    <!-- Spring AI OpenAI Starter（可按需替换为 DeepSeek / Anthropic / Ollama 等 ChatModel） -->
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>
</dependencies>
```

> **为什么单独标出 `<netty.version>`？** 这是 Restate 官方文档明确提醒的一个高频兼容性细节：Restate Java SDK `2.9.2` 起依赖 Netty `4.1.132` 或更高版本，如果项目继承了较旧的 Spring Boot BOM，启动时可能触发 Netty 方法签名报错，显式覆盖版本即可规避。

### 第二步：配置端口与 Restate 入口（`application.yml`）

```yaml
server:
  port: 8081 # 对外暴露给前端 / 审批系统的 Spring MVC HTTP 端口

restate:
  sdk:
    http:
      port: 9080 # Restate Server Push 调用本应用 @RestateComponent 的端口（默认即 9080）
  client:
    base-uri: http://localhost:8080 # Spring 注入的 Restate Client 连接 Restate Ingress 的地址

spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      chat:
        options:
          model: gpt-4o-mini
```

### 第三步：定义可持久化的状态与步骤模型

在 Restate 里，无论是 `Restate.run(..., ReturnType.class, ...)` 的返回值，还是 `@VirtualObject` 里的 `StateKey`，都会被序列化为 JSON 写入 Restate 日志和状态存储。

**千万不要直接把 Spring AI 的 `ChatResponse` 或 `List<Message>` 塞进 `StateKey`**：因为 `Message` 是多态接口（`UserMessage`、`AssistantMessage`、`ToolResponseMessage`），默认 Jackson 反序列化很可能丢失具体子类型。用简简单单的 Java `record` 做一层映射最稳妥：

```java
package com.example.agent.model;

import java.util.List;

public final class TravelAgentModels {

    private TravelAgentModels() {}

    public record ChatRequest(String userMessage) {}

    public record ChatTurnDto(String role, String content) {}

    public record ConversationState(
            List<ChatTurnDto> history,
            String status,          // RUNNING / WAITING_APPROVAL / COMPLETED / FAILED
            String pendingAwakeableId,
            String pendingSummary
    ) {
        public static ConversationState initial() {
            return new ConversationState(List.of(), "RUNNING", null, null);
        }
    }

    public record PlannedToolCall(String id, String name, String argumentsJson) {}

    public record LlmStepResult(String assistantText, List<PlannedToolCall> toolCalls) {
        public boolean hasToolCalls() {
            return toolCalls != null && !toolCalls.isEmpty();
        }
    }

    public record ApprovalDecision(boolean approved, String approver, String comment) {}
}
```

### 第四步：编写可拆步的 Spring AI 工具与适配器

我们先准备两个业务工具方法（查询航班为只读操作，改签扣款为高风险写操作），以及一个负责“单步调用 Spring AI `ChatClient`”的辅助组件：

```java
package com.example.agent.service;

import com.example.agent.model.TravelAgentModels.ChatTurnDto;
import com.example.agent.model.TravelAgentModels.LlmStepResult;
import com.example.agent.model.TravelAgentModels.PlannedToolCall;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.ai.chat.client.AdvisorParams;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.messages.AssistantMessage;
import org.springframework.ai.chat.messages.Message;
import org.springframework.ai.chat.messages.SystemMessage;
import org.springframework.ai.chat.messages.UserMessage;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

@Service
public class TravelTools {

    // 只读工具：查询当前订单与备选改签航班
    @Tool(description = "根据订单号查询当前航班信息及可改签航班和差价")
    public String queryFlightOptions(@ToolParam(description = "差旅订单号") String orderId) {
        // 真实业务中调用机票系统只读接口
        return """
               {"orderId":"%s","currentFlight":"MU5101 14:00","candidateFlight":"MU5103 08:30","priceDiffCny":820}
               """.formatted(orderId);
    }

    // 高风险写操作：真正执行改签与扣款（要求传幂等键）
    @Tool(description = "执行航班改签并扣取差价，属于高风险资金操作")
    public String confirmRebook(
            @ToolParam(description = "差旅订单号") String orderId,
            @ToolParam(description = "目标航班号") String targetFlight,
            @ToolParam(description = "差价金额（元）") int priceDiffCny
    ) {
        return "已成功将订单 %s 改签至 %s，扣款 %d 元".formatted(orderId, targetFlight, priceDiffCny);
    }

    public String executeWithIdempotency(String toolName, String argsJson, String idempotencyKey, ObjectMapper mapper) {
        try {
            @SuppressWarnings("unchecked")
            Map<String, Object> args = mapper.readValue(argsJson, Map.class);
            return switch (toolName) {
                case "queryFlightOptions" -> queryFlightOptions(String.valueOf(args.get("orderId")));
                case "confirmRebook" -> {
                    // 在真实业务层把 idempotencyKey 透传给票务扣款下游，防止任何极端重放造成双扣
                    String orderId = String.valueOf(args.get("orderId"));
                    String flight = String.valueOf(args.get("targetFlight"));
                    int diff = Integer.parseInt(String.valueOf(args.get("priceDiffCny")));
                    yield confirmRebook(orderId, flight, diff) + " (幂等键: " + idempotencyKey + ")";
                }
                default -> "未知工具: " + toolName;
            };
        } catch (Exception e) {
            return "工具执行失败: " + e.getMessage();
        }
    }
}
```

接着，写一个负责**单次模型决策**的 Spring `@Service`。关键点在于：**使用 `AdvisorParams.toolCallingAdvisorAutoRegister(false)` 关掉 Spring AI 2.x 默认自动递归的工具循环**，让 `ChatClient` 只做一轮推理，把“要不要调工具、调哪个工具”作为纯数据返回给 Restate：

```java
package com.example.agent.service;

import com.example.agent.model.TravelAgentModels.ChatTurnDto;
import com.example.agent.model.TravelAgentModels.LlmStepResult;
import com.example.agent.model.TravelAgentModels.PlannedToolCall;
import org.springframework.ai.chat.client.AdvisorParams;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.messages.AssistantMessage;
import org.springframework.ai.chat.messages.Message;
import org.springframework.ai.chat.messages.SystemMessage;
import org.springframework.ai.chat.messages.UserMessage;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.List;

@Service
public class SpringAiPlannerService {

    private final ChatClient chatClient;
    private final TravelTools travelTools;

    public SpringAiPlannerService(ChatClient.Builder builder, TravelTools travelTools) {
        this.chatClient = builder.build();
        this.travelTools = travelTools;
    }

    public LlmStepResult planNextStep(List<ChatTurnDto> history) {
        List<Message> messages = new ArrayList<>();
        messages.add(new SystemMessage("""
                你是企业差旅改签助手。
                1. 先调用 queryFlightOptions 查询原航班与差价；
                2. 仅当需要正式改签时才调用 confirmRebook；
                3. 拿到最终结果后用中文简洁总结给用户。
                """));

        for (ChatTurnDto turn : history) {
            if ("user".equals(turn.role())) {
                messages.add(new UserMessage(turn.content()));
            } else if ("assistant".equals(turn.role())) {
                messages.add(new AssistantMessage(turn.content()));
            } else {
                // 简化演示：把工具观察结果以结构化用户上下文形式喂回下一轮
                messages.add(new UserMessage("[工具返回结果] " + turn.content()));
            }
        }

        ChatResponse response = chatClient.prompt()
                .messages(messages)
                .tools(travelTools)
                // 关键：在 Spring AI 2.x 中显式禁用自动 ToolCallingAdvisor 循环，把步骤控制权交还给 Restate
                .advisors(AdvisorParams.toolCallingAdvisorAutoRegister(false))
                .call()
                .chatResponse();

        if (response == null || response.getResult() == null) {
            return new LlmStepResult("模型未返回有效响应", List.of());
        }

        AssistantMessage output = response.getResult().getOutput();
        List<PlannedToolCall> calls = output.getToolCalls().stream()
                .map(tc -> new PlannedToolCall(tc.id(), tc.name(), tc.arguments()))
                .toList();

        return new LlmStepResult(output.getText() == null ? "" : output.getText(), calls);
    }
}
```

### 第五步：用 `@VirtualObject` 编排 Restate 持久化 Agent 循环

现在把上面的服务和 Restate 的 **`@VirtualObject` + `Restate.run` + `Restate.awakeable`** 组装在一起。注意看 `Restate.state()`、`Restate.run(...)`、`Awakeable` 和 `TerminalException` 是如何配合的：

```java
package com.example.agent.restate;

import com.example.agent.model.TravelAgentModels.ApprovalDecision;
import com.example.agent.model.TravelAgentModels.ChatRequest;
import com.example.agent.model.TravelAgentModels.ChatTurnDto;
import com.example.agent.model.TravelAgentModels.ConversationState;
import com.example.agent.model.TravelAgentModels.LlmStepResult;
import com.example.agent.model.TravelAgentModels.PlannedToolCall;
import com.example.agent.service.SpringAiPlannerService;
import com.example.agent.service.TravelTools;
import com.fasterxml.jackson.databind.ObjectMapper;
import dev.restate.sdk.Awakeable;
import dev.restate.sdk.Restate;
import dev.restate.sdk.annotation.Handler;
import dev.restate.sdk.annotation.Shared;
import dev.restate.sdk.annotation.VirtualObject;
import dev.restate.sdk.common.StateKey;
import dev.restate.sdk.common.TerminalException;
import dev.restate.sdk.springboot.RestateComponent;

import java.util.ArrayList;
import java.util.List;

@RestateComponent
@VirtualObject
public class TravelAgentObject {

    private static final int MAX_ROUNDS = 6;
    private static final StateKey<ConversationState> STATE_KEY =
            StateKey.of("conversation_state", ConversationState.class);

    private final SpringAiPlannerService plannerService;
    private final TravelTools travelTools;
    private final ObjectMapper objectMapper;

    public TravelAgentObject(
            SpringAiPlannerService plannerService,
            TravelTools travelTools,
            ObjectMapper objectMapper) {
        this.plannerService = plannerService;
        this.travelTools = travelTools;
        this.objectMapper = objectMapper;
    }

    @Handler
    public String chat(ChatRequest request) {
        String sessionId = Restate.key();
        ConversationState current = Restate.state().get(STATE_KEY)
                .orElseGet(ConversationState::initial);

        List<ChatTurnDto> history = new ArrayList<>(current.history());
        history.add(new ChatTurnDto("user", request.userMessage()));
        saveState(history, "RUNNING", null, null);

        for (int round = 1; round <= MAX_ROUNDS; round++) {
            final int currentRound = round;
            final List<ChatTurnDto> snapshot = List.copyOf(history);

            // 1. 持久化每一步模型决策：若后续步骤崩溃重试，本轮模型结果直接从 Journal 回放
            LlmStepResult step = Restate.run(
                    "llm-plan-round-" + currentRound,
                    LlmStepResult.class,
                    () -> plannerService.planNextStep(snapshot)
            );

            if (!step.hasToolCalls()) {
                history.add(new ChatTurnDto("assistant", step.assistantText()));
                saveState(history, "COMPLETED", null, null);
                return step.assistantText();
            }

            // 2. 逐个执行工具：高风险写工具前先挂起等待人工审批
            for (PlannedToolCall call : step.toolCalls()) {
                if ("confirmRebook".equals(call.name())) {
                    Awakeable<ApprovalDecision> approval = Restate.awakeable(ApprovalDecision.class);
                    String summary = "会话 " + sessionId + " 请求执行改签：" + call.argumentsJson();

                    // 先落盘待审批状态，方便前端通过 @Shared 接口实时看到 awakeableId
                    saveState(history, "WAITING_APPROVAL", approval.id(), summary);

                    // 在 Restate.run 内发送通知，确保重放时不会重复发钉钉/企微审批卡片
                    Restate.run("notify-approver-" + currentRound, () -> {
                        System.out.printf("[审批通知] %s | awakeableId=%s%n", summary, approval.id());
                        return null;
                    });

                    // 挂起等待主管审批（0 JVM 线程占用，支持数小时/数天恢复）
                    ApprovalDecision decision = approval.await();
                    saveState(history, "RUNNING", null, null);

                    if (!decision.approved()) {
                        String rejectMsg = "主管 %s 驳回了改签操作（原因：%s）"
                                .formatted(decision.approver(), decision.comment());
                        history.add(new ChatTurnDto("tool", rejectMsg));
                        continue;
                    }
                }

                // 3. 每个工具独立包裹在 Restate.run 中，并绑定稳定幂等键
                String idempotencyKey = sessionId + "-r" + currentRound + "-" + call.id();
                String toolResult = Restate.run(
                        "tool-" + call.name() + "-r" + currentRound,
                        String.class,
                        () -> travelTools.executeWithIdempotency(
                                call.name(), call.argumentsJson(), idempotencyKey, objectMapper)
                );
                history.add(new ChatTurnDto("tool", call.name() + " => " + toolResult));
                saveState(history, "RUNNING", null, null);
            }
        }

        saveState(history, "FAILED", null, "超过最大推理轮次");
        // 使用 TerminalException 明确告诉 Restate 这是业务终止错误，不要继续无限重试
        throw new TerminalException("Agent 达到最大推理轮次 (" + MAX_ROUNDS + ")，已安全终止");
    }

    // @Shared 允许并发只读状态，即使主流程正在等待审批也不会被阻塞
    @Shared
    public ConversationState getState() {
        return Restate.state().get(STATE_KEY).orElseGet(ConversationState::initial);
    }

    private void saveState(
            List<ChatTurnDto> history,
            String status,
            String pendingAwakeableId,
            String pendingSummary) {
        Restate.state().set(
                STATE_KEY,
                new ConversationState(List.copyOf(history), status, pendingAwakeableId, pendingSummary)
        );
    }
}
```

### 第六步：用 Spring `@RestController` 接入客户端与审批回调

在常规 Spring Boot Controller 里，直接注入 `sdk-spring-boot-starter` 自动配置好的 `dev.restate.client.Client` 即可：

```java
package com.example.agent.web;

import com.example.agent.model.TravelAgentModels.ApprovalDecision;
import com.example.agent.model.TravelAgentModels.ChatRequest;
import com.example.agent.model.TravelAgentModels.ConversationState;
import com.example.agent.restate.TravelAgentObject;
import dev.restate.client.Client;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/travel-agent")
public class TravelAgentController {

    private final Client restateClient;

    public TravelAgentController(Client restateClient) {
        this.restateClient = restateClient;
    }

    // 1. 发送对话请求（注意：如果中途进入审批挂起，建议生产端改为异步提交或前端结合状态接口轮询）
    @PostMapping("/{sessionId}/chat")
    public String chat(@PathVariable String sessionId, @RequestBody ChatRequest request) {
        return restateClient.virtualObject(TravelAgentObject.class, sessionId)
                .chat(request);
    }

    // 2. 查询当前会话状态与待审批 awakeableId
    @GetMapping("/{sessionId}/state")
    public ConversationState getState(@PathVariable String sessionId) {
        return restateClient.virtualObject(TravelAgentObject.class, sessionId)
                .getState();
    }

    // 3. 主管审批回调接口：唤醒挂起中的 Awakeable
    @PostMapping("/approvals/resolve")
    public String resolveApproval(
            @RequestParam String awakeableId,
            @RequestBody ApprovalDecision decision) {
        restateClient.awakeableHandle(awakeableId)
                .resolve(ApprovalDecision.class, decision);
        return "已提交审批结果，Agent 已恢复执行";
    }
}
```

### 第七步：本地启动 Restate Server 并注册服务

开发期只需要一条 Docker 命令就能把 Restate Server 跑起来（自带 Web UI 与链路日志面板）：

```bash
# 1. 启动单机 Restate Server（8080 为 Ingress，9070 为 Admin/UI）
docker run -d --name restate \
  -p 8080:8080 -p 9070:9070 \
  --add-host host.docker.internal:host-gateway \
  restatedev/restate:latest

# 2. 启动你的 Spring Boot 应用（确保监听 9080 的 Restate SDK 端点已就绪）
./mvnw spring-boot:run

# 3. 向 Restate Server 注册你的 Spring Boot 服务清单
# （若 Restate 运行在容器内而 Spring Boot 跑在宿主机，使用 host.docker.internal）
restate deployment register http://host.docker.internal:9080
```

打开浏览器访问 `http://localhost:9070`，你就能在 Restate UI 里看到每一步 `llm-plan-round-1`、`notify-approver-2`、`tool-confirmRebook-r2` 的执行耗时、输入输出快照，甚至可以直接在控制台里查看挂起中的 Awakeable！

---

## 五、常见坑与排查清单

上线或联调 Restate + Spring AI 时，下面 6 个坑几乎是必遇项，建议提前自查：

| 踩坑现象 | 常见原因 | 排查与解决动作 |
| --- | --- | --- |
| **1. 启动报 Netty 类/方法找不到** | Restate SDK `2.9.2+` 要求 Netty `4.1.132+`，Spring Boot 默认 BOM 拉取了较老版本 Netty | 在 `pom.xml` 中显式指定 `<netty.version>4.1.132.Final</netty.version>` 或升级至对齐的 Spring Boot 版本 |
| **2. 把整个 `ChatClient` 工具循环放进一个 `Restate.run`** | 未关闭自动循环，导致模型推理和多次工具调用混在同一个 Journal 步骤里 | Spring AI `2.x` 使用 `AdvisorParams.toolCallingAdvisorAutoRegister(false)` 拆出单步决策，再按步放进各自的 `Restate.run` |
| **3. 等待审批时，同一用户新消息全卡死** | `@VirtualObject` 的默认 `@Handler` 对同一 Key 是**排他锁**，长等待期间会阻塞同 Key 后续写请求 | 把等待数小时的审批任务拆到独立 Key（如 `taskId`）的 `@VirtualObject` / `@Workflow`，或为只读查询标注 `@Shared` |
| **4. `Restate.run` 重放反序列化失败** | 直接把 Spring AI 多态接口 `ChatResponse`、`Message` 当作返回值或存进 `StateKey` | 始终转换成扁平的 Java `record` DTO 再交给 `Restate.run` 和 `Restate.state()` |
| **5. 业务校验失败却导致 Restate 无限重试** | 抛出了普通 `RuntimeException`，Restate 会把它当成瞬时故障一直退避重试 | 对于“超最大轮次、参数非法、权限拒绝”等确定性业务失败，必须抛出 **`TerminalException`** |
| **6. 新增 `@Handler` 后调用报 404 / 未发现** | 改完代码重启了 Spring Boot，但忘记通知 Restate Server 重新拉取服务清单 | 每次增删 Handler 或修改方法签名后，重新执行 `restate deployment register <endpoint>` |

---

## 六、实践建议：四步渐进接入法

如果你准备在团队现有 Spring Boot 项目里引入 Restate，建议按下面四步稳妥推进：

1. **第 1 步（先只把 `Restate.run` 用于“副作用工具”）**：别一上来就把全部对话接口都改造成异步状态机。先针对最怕重复执行的高价值任务（如发券、退款、改签、批量建单）抽一个 `@VirtualObject`。
2. **第 2 步（把 `ChatClient` 同步直连改成异步提交 + 状态查询）**：一旦引入 `Awakeable` 等待人工审批，HTTP 请求就不能傻等结果返回。推荐前端调用“启动任务”接口拿到 `sessionId`/`taskId` 后立即返回，再通过 `@Shared` 状态接口或事件回调观察进度。
3. **第 3 步（给审批加上超时兜底）**：人工可能永远不点审批按钮，配合 Restate 的定时器（如 `Restate.sleep(...)` 与并发竞争或定时取消机制）为每张审批单设置最大有效期，避免状态长期悬空。
4. **第 4 步（工具内部依然要保留幂等键）**：Restate 的 Journal 能避免“已知成功步骤在重放时重复执行”，但如果你的 Spring Boot 进程在**刚调完下游扣款接口、还没把结果回写给 Restate Server 那一毫秒**突然断电，Restate 在恢复时会重试这一步 `Restate.run`。因此，`sessionId + round + callId` 这类业务幂等键依然是最后一道不可省略的防线。

---

## 七、总结

把 **Restate** 与 **Spring AI** 结合在一起，本质上是在做一次非常清晰的职责分层：

- **Spring AI** 专心做好“大模型抽象层”：`ChatClient`、提示词拼装、各家模型切换和工具 Schema 声明；
- **Restate** 专心扛起“分布式执行层”：`@VirtualObject` 的 Key 级串行并发锁、`Restate.run` 的步骤级持久化账本、`Awakeable` 的零线程挂起唤醒。

只要守住**“拆步隔离（模型一步、工具一步）”“扁平 DTO 序列化”“`TerminalException` 区分终态故障”**这三条工程底线，你就能用极轻的基础设施代价，把原本脆弱的内存版 Java Agent 升级成敢在生产环境处理真实业务与长时审批的可靠系统。

---

## 八、参考资料

- [Restate Documentation - Spring Boot Integration](https://docs.restate.dev/develop/java/spring-boot)
- [Restate Documentation - AI & LLM SDK Integrations](https://docs.restate.dev/ai/llm-sdk-integrations)
- [Restate Documentation - Java & Kotlin Services / Virtual Objects](https://docs.restate.dev/develop/java/services)
- [GitHub - restatedev/sdk-java 官方仓库](https://github.com/restatedev/sdk-java)
- [Spring AI Reference - Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
