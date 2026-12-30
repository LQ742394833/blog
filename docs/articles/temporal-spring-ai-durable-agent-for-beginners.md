---
title: Temporal + Spring AI 入门：用官方 io.temporal:spring-ai 让 Java Agent 扛住崩溃、重试与人工审批
description: 面向有 Java 与 Spring Boot 基础的开发者，系统拆解 Temporal 官方 Spring AI 集成（io.temporal:spring-ai）的 Durable Execution 模型：ActivityChatModel、TemporalChatClient、工具三层路由（Activity / @SideEffectTool / Plain Tool）与人工审批信号恢复，并提供可落地的 Spring Boot 售后工单 Agent 示例与避坑指南。
date: 2026-12-21
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Temporal
  - Spring Boot
  - Tool Calling
  - Durable Execution
category: Agent 架构与编排
domain: agent-architecture
level: L2-实战
articleType: practice
---

# Temporal + Spring AI 入门：用官方 `io.temporal:spring-ai` 让 Java Agent 扛住崩溃、重试与人工审批

很多 Java 开发者用 Spring AI 写出第一个能调用工具的 Agent 后，很快就会遇到一个棘手的生产落差：在本地 `ChatClient` 跑得顺风顺水，一旦放到线上，只要流程超过 30 秒、中间要等运营人员点一次“同意退款”、或者恰好撞上一次应用滚动发布和模型接口 `429` 限流，整条 Agent 任务就直接“失忆”甚至重头再跑一遍。

如果你之前已经看过本博客的 [AI Agent 可恢复执行入门](/articles/ai-agent-durable-execution-for-java-beginners)，可能知道自己手写一套状态机、检查点表和补偿任务也能扛住崩溃——但维护成本并不低。好消息是，**Temporal 官方已经推出了与 Spring AI 的原生集成模块 `io.temporal:spring-ai`**（基于 Temporal Java SDK Plugin 体系），让你用接近原生 Spring AI `ChatClient` 和 `@Tool` 的写法，就能直接获得断点续跑（Durable Execution）、自动退避重试、人类审批挂起以及可回放的事件历史。

> **版本与边界说明**：本文依据截至 **2026 年 12 月** 可核对的 Temporal 官方文档（`docs.temporal.io/develop/java/spring-ai-integration`）、`temporalio/samples-java` 官方示例仓库（`springai` 模块）以及 Maven Central 公开构件信息编写。
> 1. **平台与版本基线**：当前 Maven Central 上 `io.temporal:spring-ai` 最新版本为 **`0.1.1`**（Public Preview，2026 年 10 月发布）。官方 `temporalio/samples-java` 示例中搭配的是 **Java 17+**、**Spring Boot `4.0.8`**、**Spring AI `2.0.1`** 与 **Temporal Java SDK `1.42.0`**。（早期面向 Spring Boot 3 / Spring AI 1.x 的资料可能提到 `io.temporal:temporal-spring-ai`，新项目接入 Spring AI 2.x 请以 `io.temporal:spring-ai` 为准。）
> 2. **Public Preview 限制**：该集成目前处于 **Public Preview** 阶段，API 仍可能在后续小版本调整；同时，在 Temporal Workflow 内使用 `TemporalChatClient` 与 `ActivityChatModel` 时，**流式输出（Streaming）与 Spring AI `ToolContext` 目前均暂不支持**。
> 3. **示例代码边界**：下文中的依赖配置与基础调用模式对照官方 `springai/basic` 示例核验；“售后工单退款审批 Agent”是在官方 `@WorkflowInterface`、`@ActivityInterface`、`@SideEffectTool` 与 `@SignalMethod` 机制上组织的教学骨架，接入真实业务库时需自行补充事务幂等键与权限校验。

---

## 一、背景与问题：为什么普通 Spring Boot 里的 Agent 扛不住长任务？

假设你在为电商平台开发一个**“高额售后退款审批 Agent”**，它的完整链路通常是这样的：

```text
用户申请退款 1,280 元
  -> Step 1: Agent 调工具查询订单与物流签收状态
  -> Step 2: Agent 检索售后规则，判断金额超过 500 元必须人工复核
  -> Step 3: 生成审核摘要，挂起等待风控运营审批（可能等 2 分钟，也可能等 6 小时）
  -> Step 4: 运营点击“同意”
  -> Step 5: Agent 调用资金系统发起退款，并给用户发通知
```

如果把这段逻辑直接写在一个普通 Spring MVC 接口或 `@Async` 线程池里，上线后很快会暴露四个痛点：

| 工程痛点 | 普通 Spring Boot 线程模型发生了什么 | Temporal + Spring AI 如何解决 |
| --- | --- | --- |
| **等待人工审批直接堵死线程** | `CompletableFuture.get()` 或长轮询占着线程池不放；一旦等 4 小时，HTTP 早超时了，线程也可能在发布时被杀 | Workflow 执行到 `Workflow.await(...)` 时状态落入 Temporal 事件历史，**不占用任何 JVM 线程与内存**，几小时后收到审批 `@SignalMethod` 自动唤醒继续往下跑 |
| **模型调用或外部工具瞬断** | 第 4 步大模型返回 `503` 或超时，异常直接冒泡；如果从头重试，前面查过的订单、模型已经做出的决策全浪费了 | 模型调用通过 `ActivityChatModel` 包装成 **Temporal Activity**，结果记录在事件历史中；失败只重试当前 Activity，**已完成步骤绝不重复执行** |
| **滚动发布/宕机导致任务中断** | K8s 缩容或发版重启 JVM，内存里的 `ChatMemory` 和局部变量瞬间清零 | 新启动的 Worker 从 Temporal Server 拉取任务，**按事件历史确定性重放（Replay）** 内存上下文，接着断点继续执行 |
| **难还原“当时模型到底看到了什么”** | 线下想复现某笔失败退款，却只剩零散日志，不知道第 2 轮模型到底发了什么工具参数 | Temporal Web UI 按时间线完整记录每一次 `ChatModelActivity`、工具调用入参出参与 `@SideEffectTool` 结果，天然可审计、可排障 |

---

## 二、核心概念：面向 Java 开发者的四大核心基石

很多 Java 开发者一听“工作流引擎 + 确定性重放”就头大，其实只要把 Spring AI 和 Temporal 的分工拆开，只有四个核心零件需要记住。

### 1. `SpringAiPlugin`：把 Spring AI 能力自动接进 Temporal Worker

Temporal Java SDK 提供了 Plugin 扩展机制。只要在 Spring Boot 项目里引入 `io.temporal:spring-ai` 和 `temporal-spring-boot-starter`，`SpringAiPlugin` 会在 Worker 启动时自动把 Spring 容器里的 AI 基础设施注册成 Temporal Activity：

- 有 `ChatModel` Bean 时，自动注册 `ChatModelActivity`；
- 引入 `spring-ai-rag` 且有 `VectorStore` / `EmbeddingModel` Bean 时，自动注册 `VectorStoreActivity`、`EmbeddingModelActivity`；
- 引入 `spring-ai-starter-mcp-client` 时，自动通过 `McpPlugin` 把 MCP 客户端能力包装成 Activity。

这意味着：**你不需要自己手写一个调用 `OpenAiChatModel` 的 Activity 类，插件已经替你写好了。**

### 2. `ActivityChatModel` + `TemporalChatClient`：让 `ChatClient` 跑在确定性工作流里

Temporal 有条铁律：**Workflow 代码必须是确定性的（Deterministic）**，也就是说，在 `@WorkflowInterface` 实现类里，**绝对不能直接发起网络请求、读当前系统时间或生成随机 UUID**——因为宕机重放时如果网络返回变了或时间变了，重放出来的执行路径就会和之前不一致。

那怎么在 Workflow 里调用大模型呢？答案就是这对组合：

1. **`ActivityChatModel`**：通过 `ActivityChatModel.forDefault()`（或指定模型名）创建一个实现了 Spring AI `ChatModel` 接口的代理。在 Workflow 里看似在调 `ChatModel`，实际上每次调用都会被转成一次 **Temporal Activity 调用**，真正发起 HTTP 请求的是 Worker 的 Activity 线程，结果会被写进 Workflow Event History。
2. **`TemporalChatClient`**：用 `TemporalChatClient.builder(activityChatModel)` 替代普通的 `ChatClient.builder(chatModel)`。它保留了大家熟悉的 `.prompt().user(...).call().content()` 链式 API，同时接管了内部的 Tool Calling 循环，把模型请求的每一个工具自动路由到合适的 Temporal 执行原语。

### 3. 最关键的设计：Temporal 如何把你的 `@Tool` 分成三类执行？

这是 `io.temporal:spring-ai` 最巧妙、也最需要初学者理解透彻的地方。在 `TemporalChatClient.defaultTools(...)` 里传入的工具对象，框架会根据它们的类型自动路由：

```text
模型返回 ToolCall 请求
  │
  ├──► 类型 1：@ActivityInterface Stub（或 Nexus Stub）
  │       └─► 作为独立 Temporal Activity 执行（有重试、有超时、可调外部 HTTP/DB）
  │
  ├──► 类型 2：带 @SideEffectTool 注解的工具类
  │       └─► 自动包裹进 Workflow.sideEffect(...)（轻量非确定性，如当前时间、UUID）
  │
  └──► 类型 3：普通 Java POJO 工具类（Plain Workflow Tool）
          └─► 直接在 Workflow 线程内同步执行（必须 100% 纯函数、无副作用、确定性）
```

用一个对照表帮你记住什么工具该放哪一层：

| 工具类别 | 代表场景 | 底层机制 | 核心约束 |
| --- | --- | --- | --- |
| **`@ActivityInterface` Stub** | 查订单 API、查数据库、执行退款、调用第三方风控 | Temporal Activity 任务调度与重试 | 需配置 `ActivityOptions` 超时与重试策略；写操作仍需业务幂等键 |
| **`@SideEffectTool`** | 获取当前时间 `Instant.now()`、生成随机工单号 `UUID.randomUUID()` | `Workflow.sideEffect()`（首次执行并把返回值写入历史，重放直接读历史值） | 适合耗时极短、不需要独立重试的轻量非确定性操作 |
| **Plain Workflow Tool** | 字符串脱敏、金额格式校验、纯规则公式计算 | 直接运行在 Workflow 线程 | **严禁网络 I/O、随机数、系统时钟或可变全局状态**，否则触发非确定性异常 |

### 4. `@WorkflowMethod`、`@UpdateMethod` 与 `@SignalMethod` 的协作分工

在传统 Spring MVC 里，一个 HTTP 请求进来就得把整个 Agent 跑完；而在 Temporal Workflow 里，一个长任务 Agent 实例可以“活”几小时甚至几天，靠三种方法与外部系统通信：

- **`@WorkflowMethod`**：启动本次 Agent 任务的主入口（例如 `run(RefundRequest)`），负责协调整条审批与执行生命周期。
- **`@UpdateMethod`**：同步请求-响应交互入口。比如用户在审批前向 Agent 补充问一句“这单运费算不算在可退额度里？”，调用 `@UpdateMethod` 可以直接拿到这一轮模型的回复，同时把这轮对话记录进 Workflow 历史。
- **`@SignalMethod`**：异步单向事件通知。最典型就是运营在后台审核页面点击“批准”或“驳回”后，业务后端向对应 `workflowId` 发送一个 `approve(operator, comment)` 信号，唤醒 `Workflow.await(...)` 继续执行后续退款动作。

---

## 三、适用场景与不适用场景

把 Temporal 引入 AI Agent 体系并不是免费午餐，它有很清晰的工程边界。

### 适合使用的场景

1. **多步骤、耗时不确定或需要外部等待的 Agent**：如售后退款审批、IT 工单自动排障、采购合规审查、周期性跨系统对账（需要 `Workflow.await` 等待人工确认或外部回调）。
2. **包含外部写操作且失败代价高的 Agent**：需要确保每一步成功结果被可靠记录，挂掉重启后不会漏步骤或盲目重头来过。
3. **重度依赖高并发/易限流大模型与第三方 API 的编排**：希望把限流重试、指数退避、单步超时、全流程审计统一交给基础设施，而不是在业务代码里到处套 `while` 和 `try-catch`。
4. **Java / Spring Boot 团队希望沿用现有编程模型**：不想为了持久化状态而切去 Python，也不想自己从零维护一张“Agent 状态机 + 定时扫表补偿”数据库。

### 不适合使用的场景

1. **毫秒级或秒级单轮同步问答（且要打字机流式吐字）**：截至 `io.temporal:spring-ai` `0.1.1`，**流式输出（Streaming）暂不支持**，而且每次 Workflow/Activity 调度都会引入 Temporal 持久化与网络往返开销，单纯聊天接口直接用 Spring AI `ChatClient.stream()` 更合适。
2. **无状态、失败可直接整请求重跑的短任务**：例如“给一段商品文案生成 3 个标题”，失败了前端提示重试即可，引入 Temporal 属于过度设计。
3. **单次运行包含成百上千轮高频工具调用的超长循环**：Temporal 单条 Workflow 的 Event History 体积和事件数存在上限，高频循环如果不配合 `Continue-As-New` 或把内部小循环收敛进单个 Activity，会撑爆事件历史。
4. **没有条件维护 Temporal Server / Temporal Cloud 基础设施的极简原型**：验证想法的 Demo 阶段先用单机 `ChatClient` 跑通逻辑，确认需要长周期可靠性再接入 Temporal。

---

## 四、工程落地思路：搭建“售后退款审批 Agent”

我们把上面的思路落到一个完整的 Spring Boot 工程骨架里。整体结构分成三层：

```text
Spring Boot Controller (REST 入口)
  ├── 启动退款任务 ──► WorkflowClient.start(RefundAgentWorkflow::run, request)
  ├── 运营审批回调 ──► workflowStub.approve(operator, approved, comment)  [@SignalMethod]
  └── 追问补充细节 ──► workflowStub.askClarification(question)           [@UpdateMethod]
          │
          ▼
Temporal Workflow (RefundAgentWorkflowImpl)  —— 确定性状态协调层
  ├── TemporalChatClient + ActivityChatModel  (模型推理自动走 ChatModelActivity)
  ├── OrderRefundActivity Stub                (@ActivityInterface: 查订单、执行幂等退款)
  ├── TimestampTools                          (@SideEffectTool: 取当前时间/生成审计单号)
  └── Workflow.await(...)                     (零线程占用挂起，等待人工审批信号)
```

### 第一步：引入依赖（注意 `compileOnly` 坑）

根据官方 `temporalio/samples-java` 的 `springai.gradle` 基线配置（Spring Boot `4.0.8` + Spring AI `2.0.1` + Temporal SDK `1.42.0` + `io.temporal:spring-ai` `0.1.1`），Maven 配置如下：

```xml
<properties>
    <java.version>17</java.version>
    <spring-ai.version>2.0.1</spring-ai.version>
    <temporal-sdk.version>1.42.0</temporal-sdk.version>
    <temporal-spring-ai.version>0.1.1</temporal-spring-ai.version>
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
    </dependencies>
</dependencyManagement>

<dependencies>
    <!-- Temporal Spring Boot Starter 与核心 SDK -->
    <dependency>
        <groupId>io.temporal</groupId>
        <artifactId>temporal-spring-boot-starter</artifactId>
        <version>${temporal-sdk.version}</version>
    </dependency>
    <!-- 注意：io.temporal:spring-ai 将 temporal-sdk 声明为 compileOnly，需显式引入 -->
    <dependency>
        <groupId>io.temporal</groupId>
        <artifactId>temporal-sdk</artifactId>
        <version>${temporal-sdk.version}</version>
    </dependency>

    <!-- Temporal 官方 Spring AI 集成（Public Preview） -->
    <dependency>
        <groupId>io.temporal</groupId>
        <artifactId>spring-ai</artifactId>
        <version>${temporal-spring-ai.version}</version>
    </dependency>

    <!-- Spring AI 模型 Starter（示例用 OpenAI，可按需替换为 Anthropic/Ollama 等） -->
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
</dependencies>
```

> 如果使用 Gradle，结构同理，直接参考官方仓库 `gradle/springai.gradle` 对齐 `spring-boot-dependencies` BOM、`spring-ai-bom` 与 `temporal-sdk` 依赖。

### 第二步：配置 `application.yml`（务必关闭 Spring AI 内部重试）

```yaml
spring:
  application:
    name: refund-durable-agent
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      chat:
        # 关键配置：关闭 Spring AI 客户端自身重试，把重试权完全交给 Temporal Activity
        max-retries: 0
        options:
          model: gpt-4o-mini
          temperature: 0.2
  temporal:
    connection:
      target: ${TEMPORAL_TARGET:localhost:7233}
    workers:
      - task-queue: refund-agent-queue
        workflow-classes:
          - com.example.agent.workflow.RefundAgentWorkflowImpl
        activity-beans:
          - orderRefundActivityImpl

logging:
  level:
    io.temporal.springai: INFO
```

**为什么要设置 `max-retries: 0`？**
如果不关闭 Spring AI 内部重试（默认通常有 3~10 次指数退避），而 Temporal Activity 也配置了 `maximumAttempts=3`，一旦上游出现 `429` 或 `503`，实际会触发 **`3 × 3 = 9` 次级联放大请求**，还可能把单次 Activity 拖到超时。把重试统一收敛到 Temporal Activity 的 `RetryOptions`，才能在 Web UI 里清楚看到每一次尝试与退避耗时。

### 第三步：定义工具——区分 `@ActivityInterface` 与 `@SideEffectTool`

先把会查库、调外部资金接口的动作放进 `@ActivityInterface`，并带上业务幂等键参数：

```java
package com.example.agent.activity;

import io.temporal.activity.ActivityInterface;
import io.temporal.activity.ActivityMethod;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;

@ActivityInterface
public interface OrderRefundActivity {

    @Tool(description = "根据订单号查询订单实付金额、签收时间和已退款金额")
    @ActivityMethod
    String queryOrderSummary(
        @ToolParam(description = "电商订单号，例如 ORD-20261221-001") String orderId
    );

    @Tool(description = "查询当前订单适用的退换货与风控规则说明")
    @ActivityMethod
    String queryRefundPolicy(
        @ToolParam(description = "商品类目编码，例如 ELECTRONICS") String categoryCode
    );

    @ActivityMethod
    String executeRefund(String orderId, int amountCents, String idempotencyKey);
}
```

> **工程边界提醒**：注意上面我们刻意**没有**给 `executeRefund` 加上 `@Tool` 注解！涉及资金划拨的高风险写操作，**不要直接暴露给大模型自由调用**——让模型只负责调研与输出结构化评估意见，真正调 `executeRefund` 由 Workflow 代码在收到人类审批信号后确定性触发。

对应的 Spring Bean 实现（注册到上面 `activity-beans`）：

```java
package com.example.agent.activity;

import org.springframework.stereotype.Component;

@Component("orderRefundActivityImpl")
public class OrderRefundActivityImpl implements OrderRefundActivity {

    @Override
    public String queryOrderSummary(String orderId) {
        // 生产环境应从订单服务/数据库查询，只返回脱敏后的必要字段
        return "订单 %s：实付 128000 分（1280.00 元），状态已签收 3 天，历史已退 0 分，类目 ELECTRONICS"
            .formatted(orderId);
    }

    @Override
    public String queryRefundPolicy(String categoryCode) {
        return "类目 %s：7 天内支持按实付金额退款；单笔超过 50000 分（500 元）必须经过人工风控复核。".formatted(categoryCode);
    }

    @Override
    public String executeRefund(String orderId, int amountCents, String idempotencyKey) {
        // 下游支付网关必须校验 idempotencyKey，保证即使 Activity 重试也只退一次款
        return "REFUND_SUCCESS: orderId=%s, amountCents=%d, key=%s"
            .formatted(orderId, amountCents, idempotencyKey);
    }
}
```

如果模型在调研时需要知道“当前时间”来判断“距离签收是否超过 7 天”，千万不要在普通 POJO 工具里直接写 `Instant.now()`，而是加上 `@SideEffectTool`：

```java
package com.example.agent.tool;

import io.temporal.springai.tool.SideEffectTool;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import org.springframework.ai.tool.annotation.Tool;

@SideEffectTool
public class ClockTools {

    private static final DateTimeFormatter FMT =
        DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss z").withZone(ZoneId.of("Asia/Shanghai"));

    @Tool(description = "获取当前北京时间，用于核对订单是否仍在售后期限内")
    public String currentBeijingTime() {
        // 首次执行写入 Temporal 事件历史；重放时直接复用历史值，不会破坏确定性
        return FMT.format(Instant.now());
    }
}
```

### 第四步：编写 Durable Agent Workflow（调研 + 挂起审批 + 幂等执行）

先定义 Workflow 接口，包含主流程 `@WorkflowMethod`、人工审批 `@SignalMethod` 以及追问交互 `@UpdateMethod`：

```java
package com.example.agent.workflow;

import io.temporal.workflow.QueryMethod;
import io.temporal.workflow.SignalMethod;
import io.temporal.workflow.UpdateMethod;
import io.temporal.workflow.WorkflowInterface;
import io.temporal.workflow.WorkflowMethod;
import java.time.Duration;

@WorkflowInterface
public interface RefundAgentWorkflow {

    record RefundRequest(String orderId, int requestedCents, String reason) {}

    record AssessmentResult(
        boolean eligible,
        boolean requiresHumanApproval,
        String summaryForReviewer
    ) {}

    @WorkflowMethod
    String run(RefundRequest request);

    @SignalMethod
    void submitApproval(String operatorId, boolean approved, String comment);

    @UpdateMethod
    String askClarification(String reviewerQuestion);

    @QueryMethod
    String currentStatus();
}
```

接下来是 Workflow 实现类，重点观察 `@WorkflowInit`、`ActivityChatModel`、`TemporalChatClient` 以及 `Workflow.await` 的配合方式：

```java
package com.example.agent.workflow;

import com.example.agent.activity.OrderRefundActivity;
import com.example.agent.tool.ClockTools;
import io.temporal.activity.ActivityOptions;
import io.temporal.common.RetryOptions;
import io.temporal.springai.chat.TemporalChatClient;
import io.temporal.springai.model.ActivityChatModel;
import io.temporal.workflow.Workflow;
import io.temporal.workflow.WorkflowInit;
import java.time.Duration;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.MessageChatMemoryAdvisor;
import org.springframework.ai.chat.memory.ChatMemory;
import org.springframework.ai.chat.memory.InMemoryChatMemoryRepository;
import org.springframework.ai.chat.memory.MessageWindowChatMemory;

public class RefundAgentWorkflowImpl implements RefundAgentWorkflow {

    private final ChatClient chatClient;
    private final OrderRefundActivity orderActivity;

    private String status = "INIT";
    private boolean decisionReceived = false;
    private boolean approved = false;
    private String operatorId;
    private String approvalComment;

    @WorkflowInit
    public RefundAgentWorkflowImpl(RefundRequest request) {
        // 1. 构建由 Temporal Activity 托管的模型代理
        ActivityChatModel activityChatModel = ActivityChatModel.forDefault();

        // 2. 创建业务工具的 Activity Stub（只包含查订单、查规则等工具方法）
        this.orderActivity = Workflow.newActivityStub(
            OrderRefundActivity.class,
            ActivityOptions.newBuilder()
                .setStartToCloseTimeout(Duration.ofSeconds(20))
                .setRetryOptions(RetryOptions.newBuilder()
                    .setMaximumAttempts(3)
                    .setInitialInterval(Duration.ofSeconds(1))
                    .setBackoffCoefficient(2.0)
                    .build())
                .build()
        );

        // 3. 在 Workflow 内使用内存记忆即可——重放时会按事件历史确定性重建
        ChatMemory chatMemory = MessageWindowChatMemory.builder()
            .chatMemoryRepository(new InMemoryChatMemoryRepository())
            .maxMessages(20)
            .build();

        // 4. 组装 TemporalChatClient：Activity 工具 + @SideEffectTool + 对话记忆
        this.chatClient = TemporalChatClient.builder(activityChatModel)
            .defaultSystem("""
                你是电商售后审核助手。请先查询订单详情、适用规则与当前时间，
                再判断申请是否符合条件、是否需要人工复核，并输出结构化结论。
                """)
            .defaultTools(orderActivity, new ClockTools())
            .defaultAdvisors(advisors -> advisors
                .advisors(MessageChatMemoryAdvisor.builder(chatMemory).build())
                .param(ChatMemory.CONVERSATION_ID, Workflow.getInfo().getWorkflowId()))
            .build();
    }

    @Override
    public String run(RefundRequest request) {
        status = "ASSESSING";

        // 阶段一：Agent 自主调只读工具调研，并产出结构化审核意见（不涉及资金写操作）
        AssessmentResult assessment = chatClient.prompt()
            .user("请审核退款申请：订单号=%s，申请退款=%d分，用户原因=%s"
                .formatted(request.orderId(), request.requestedCents(), request.reason()))
            .call()
            .entity(AssessmentResult.class);

        if (assessment == null || !assessment.eligible()) {
            status = "REJECTED_BY_POLICY";
            return "不符合退款条件：" + (assessment == null ? "模型未返回有效结论" : assessment.summaryForReviewer());
        }

        // 阶段二：需要人工复核时，零资源挂起等待审批信号（示例设置 24 小时超时）
        if (assessment.requiresHumanApproval()) {
            status = "WAITING_HUMAN_APPROVAL";
            boolean signaled = Workflow.await(Duration.ofHours(24), () -> decisionReceived);
            if (!signaled) {
                status = "APPROVAL_TIMEOUT";
                return "审批超时未处理，任务已关闭：" + assessment.summaryForReviewer();
            }
            if (!approved) {
                status = "REJECTED_BY_HUMAN";
                return "人工审批驳回（审批人：%s，意见：%s）".formatted(operatorId, approvalComment);
            }
        }

        // 阶段三：用 workflowId 作为稳定幂等键，由确定性代码执行最终退款动作
        status = "EXECUTING_REFUND";
        String idempotencyKey = "refund-" + Workflow.getInfo().getWorkflowId();
        String receipt = orderActivity.executeRefund(
            request.orderId(), request.requestedCents(), idempotencyKey);

        status = "COMPLETED";
        return receipt;
    }

    @Override
    public void submitApproval(String operatorId, boolean approved, String comment) {
        this.operatorId = operatorId;
        this.approved = approved;
        this.approvalComment = comment;
        this.decisionReceived = true;
    }

    @Override
    public String askClarification(String reviewerQuestion) {
        // 审批人在点击同意前，可以随时追问 Agent 细节，复用同一段对话记忆
        return chatClient.prompt().user(reviewerQuestion).call().content();
    }

    @Override
    public String currentStatus() {
        return status;
    }
}
```

### 第五步：Controller 发起任务与发送审批信号

```java
package com.example.agent.api;

import com.example.agent.workflow.RefundAgentWorkflow;
import com.example.agent.workflow.RefundAgentWorkflow.RefundRequest;
import io.temporal.client.WorkflowClient;
import io.temporal.client.WorkflowOptions;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/refund-agent")
public class RefundAgentController {

    private final WorkflowClient workflowClient;

    public RefundAgentController(WorkflowClient workflowClient) {
        this.workflowClient = workflowClient;
    }

    @PostMapping("/start")
    public String start(@RequestBody RefundRequest request) {
        String workflowId = "refund-agent-" + request.orderId();
        RefundAgentWorkflow workflow = workflowClient.newWorkflowStub(
            RefundAgentWorkflow.class,
            WorkflowOptions.newBuilder()
                .setTaskQueue("refund-agent-queue")
                .setWorkflowId(workflowId)
                .build()
        );
        // 异步启动后立刻返回 workflowId，不阻塞 HTTP 线程
        WorkflowClient.start(workflow::run, request);
        return workflowId;
    }

    @PostMapping("/{workflowId}/approve")
    public void approve(
        @PathVariable String workflowId,
        @RequestParam String operatorId,
        @RequestParam boolean approved,
        @RequestParam(defaultValue = "") String comment
    ) {
        RefundAgentWorkflow stub = workflowClient.newWorkflowStub(RefundAgentWorkflow.class, workflowId);
        stub.submitApproval(operatorId, approved, comment);
    }

    @PostMapping("/{workflowId}/ask")
    public String ask(@PathVariable String workflowId, @RequestBody String question) {
        RefundAgentWorkflow stub = workflowClient.newWorkflowStub(RefundAgentWorkflow.class, workflowId);
        return stub.askClarification(question);
    }
}
```

---

## 五、常见坑与避坑清单

把官方仓库与真实工程实践里的常见陷阱集中列出来，上线前逐项核对：

1. **忘记显式引入 `temporal-sdk` 导致编译/启动缺类**
   `io.temporal:spring-ai` 在其 POM 里把 `io.temporal:temporal-sdk` 声明为 `compileOnly`，如果你的项目没有通过其他 Starter 传递拿到匹配版本的 `temporal-sdk`，必须像官方 `springai.gradle` 那样显式声明它。
2. **忘记关闭 Spring AI 内部重试（`max-retries: 0`）**
   模型遇到 `429` 时，如果 Spring AI HTTP Client 重试 + Temporal Activity 重试同时生效，会把本来一次可控的退避变成倍数级流量雪崩，还容易超过 `StartToCloseTimeout`。
3. **把非确定性逻辑塞进 Plain Workflow Tool 或 Workflow 主流程**
   例如在普通工具类里写 `new Random()`、`System.currentTimeMillis()`、`UUID.randomUUID()`，或直接在 Workflow 里调用 `RestClient` / `JdbcTemplate`。Temporal 重放时一旦分支结果与历史记录不一致，会直接抛出 `NonDeterministicException` 卡死该 Workflow。**凡是 I/O 一律走 `@ActivityInterface`，凡是轻量非确定性取值一律标 `@SideEffectTool`。**
4. **把高风险写操作直接标成 `@Tool` 交给模型裸调**
   即使有了 Temporal 断点恢复，也不代表模型应该在调研阶段就调用 `executeRefund`。把“信息收集（`@Tool`）”和“终态执行（Workflow 校验审批后显式调用 Activity）”拆开，再给写操作加上稳定的 `idempotencyKey`，才能兼顾智能与资金安全。
5. **在 Workflow 内尝试使用 `chatClient.prompt()...stream()` 或 `ToolContext`**
   截至 `0.1.1` Public Preview，Temporal Spring AI 集成尚未支持流式返回与 `ToolContext` 传递。如果需要向前端实时推送“当前处于哪个节点”，可以通过 `@QueryMethod` 轮询或让 Activity 主动推送状态事件到消息总线，不要在 Workflow 内调用 `.stream()`。
6. **在生产多节点部署下直接把 `chatMemory` 存本地还期待跨 `Continue-As-New` 保留**
   单轮次较少的任务用 `InMemoryChatMemoryRepository` 很省事（依赖 Temporal Replay 重建）；但如果你的对话会跨越数百轮、触发 `Continue-As-New` 截断历史，内存里的 `chatMemory` 会随着旧 Run 结束而清空，此时应把记忆持久化放到独立的 Database/Redis Activity 中。

---

## 六、实践建议

1. **先用 `temporal server start-dev` 本地跑通回放测试**：用 Temporal CLI 启动本地开发服务后，故意在 `WAITING_HUMAN_APPROVAL` 阶段强杀 Spring Boot 进程再重启，然后发审批信号，亲眼验证它能从断点接着完成退款，团队就会立刻理解它的价值。
2. **用业务实体 ID（如 `refund-agent-{orderId}`）做 `WorkflowId`**：天然利用 Temporal 的 `WorkflowId` 去重语义，防止用户连续点击两次提交按钮启动两条并发的 Agent 任务。
3. **把重型/高频内部循环收敛进单个 Activity**：如果某个子步骤需要模型自己连续翻页查 20 次内部数据，不要把 20 次交互全平铺在 Workflow 历史里，可以把这一段只读小循环收进一个独立 Activity，Workflow 只记录关键状态跃迁与人工节点。
4. **跟进 Public Preview 演进**：由于 `io.temporal:spring-ai` 尚处于 `0.1.x` 预览阶段，升级小版本前务必对照官方 Release Notes 核对 `ActivityChatModel`、`TemporalChatClient` 与 `SpringAiPlugin` 的包路径和配置变化，并用 `io.temporal:temporal-testing` 的 `TestWorkflowEnvironment` 补齐核心 Workflow 的回放回归测试。

---

## 七、总结

对于有 Java / Spring Boot 基础的开发者来说，**Temporal + Spring AI（`io.temporal:spring-ai`）** 把原本最头疼的“长任务断点恢复、人工审批挂起、模型与工具自动退避重试、事件历史审计”下沉到了 Temporal 引擎层，同时让你在业务代码里依然能使用熟悉的 `ChatClient`、`@Tool` 和 `MessageChatMemoryAdvisor`。

只要守住两条基本纪律——**Workflow 保持确定性（I/O 进 `@ActivityInterface`，轻非确定性标 `@SideEffectTool`）**、**把模型调研与高风险写操作拆开并配合幂等键**——你就能快速搭出一套真正扛得住生产故障的长周期 Java AI Agent。

---

## 参考资料

1. [Temporal Official Docs — Spring AI integration (Java SDK)](https://docs.temporal.io/develop/java/spring-ai-integration)
2. [GitHub — temporalio/samples-java: Spring AI Samples (`springai/`)](https://github.com/temporalio/samples-java/tree/main/springai)
3. [GitHub — temporalio/samples-java: `ChatWorkflowImpl.java` & `springai.gradle`](https://github.com/temporalio/samples-java/blob/main/springai/basic/src/main/java/io/temporal/samples/springai/chat/ChatWorkflowImpl.java)
4. [GitHub — temporalio/sdk-java (`spring-ai` integration module)](https://github.com/temporalio/sdk-java)
5. [Maven Central — `io.temporal:spring-ai` Artifacts](https://central.sonatype.com/artifact/io.temporal/spring-ai)
6. [Spring AI Official Reference Documentation](https://docs.spring.io/spring-ai/reference/)
