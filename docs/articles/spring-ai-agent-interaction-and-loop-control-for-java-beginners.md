---
title: Spring AI Agent 交互澄清与运行控制入门：用 AskUserQuestionTool、InterruptAdvisor 与 ToolCallListener 管住正在跑的智能体
description: 面向有 Java 与 Spring Boot 基础的开发者，系统拆解 spring-ai-agent-utils（0.14.0）提供的运行期交互与控制三件套：AskUserQuestionTool 结构化澄清提问、InterruptAdvisor 工具循环协作式取消，以及 ToolCallListener 工具调用可观测与错误恢复策略，并给出可落地的 Spring Boot 示例与避坑指南。
date: 2026-12-23
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Spring Boot
  - Tool Calling
  - Human-in-the-Loop
  - Observability
category: Agent 架构与编排
domain: agent-architecture
level: L2-实战
articleType: practice
---

# Spring AI Agent 交互澄清与运行控制入门：用 `AskUserQuestionTool`、`InterruptAdvisor` 与 `ToolCallListener` 管住正在跑的智能体

很多 Java 开发者在用 Spring AI 做出第一个能自动调用 `@Tool` 的 Agent 后，很快就会遇到一个让人心里发虚的体验：**在 `chatClient.prompt().user(...).call()` 调下去的那一刻，控制权就彻底交出去了。**

只要进入多轮 Tool Calling 循环，后端线程就会一头扎进去跑完为止。真实业务上线后，紧接着就会出现三个高频难题：

1. **需求缺关键参数时，模型要么瞎猜、要么吐出一大段散文式反问**：比如用户说“帮我把订单服务回滚到上一版”，没说回滚哪个环境、只回滚灰度实例还是全量回滚，模型要么自己脑补一个默认环境直接往下查，要么在终端里抛出一堆开放式问题让用户无从下手。
2. **用户点了前端“停止生成”，或者任务已经超时，后端循环还在继续烧钱**：`ChatClient` 内部的 Tool Calling 循环默认会一直跑到模型给出最终回答；HTTP 请求断开了、前端点取消了，服务端可能还在第 6 轮调工具、调大模型。
3. **工具调用过程像黑盒，报错后不知道该“让模型自己改参数重试”还是“立刻中断”**：直接把异常抛出，整条对话就崩了；全部吞掉返回空字符串，模型又可能反复重试同一个坏工具。

针对这类**“Agent 已经跑起来之后，怎么实时提问、怎么安全刹停、怎么看清每一步工具调用”**的运行期工程问题，Spring AI 社区扩展库 **`spring-ai-agent-utils`** 提供了三件非常轻量、直接可嵌入现有 `ChatClient` 的组件：**`AskUserQuestionTool`**、**`InterruptAdvisor`** 与 **`ToolCallListener`**。

> **版本与边界说明**：本文依据截至 **2026 年 12 月** 可核对的 `spring-ai-community/spring-ai-agent-utils` 官方仓库（`v0.14.0` 发布版与源码）及 Spring AI 官方参考文档编写。
> 1. **依赖与平台基线**：Maven Central 上 `org.springaicommunity:spring-ai-agent-utils`（及 BOM `spring-ai-agent-utils-bom`）的最新稳定发布版本为 **`0.14.0`**，面向 **Java 17+**、**Spring Boot `4.2.x`** 与 **Spring AI `2.1.0`**（不兼容 Spring AI 1.x）。
> 2. **运行模型定位**：`AskUserQuestionTool`、`InterruptAdvisor` 和 `ToolCallListener` 均运行在**单次 `ChatClient` 调用的进程内工具循环**中。如果业务需要“挂起数小时等待运营审批、服务重启后断点恢复”，请使用基于持久化工作流引擎或检查点图编排的方案（见本博客 [Temporal + Spring AI 入门](/articles/temporal-spring-ai-durable-agent-for-beginners) 与 [Spring AI Alibaba Agent Framework 入门](/articles/spring-ai-alibaba-react-agent-and-workflow-for-java-beginners)）。
> 3. **示例代码边界**：下文包路径、方法签名与异常类名均对照 `spring-ai-agent-utils` `v0.14.0` 源码核验；示例中的 `ReleaseAssistantService` 与 `WebQuestionBroker` 为面向 Spring Boot Web 场景组织的教学骨架，接入生产系统时请补充鉴权与超时清理策略。

---

## 一、背景与问题：为什么能调通 `@Tool`，还是管不住运行中的 Agent？

假设你在公司内部平台做一个**“发布变更辅助 Agent”**，开发人员在聊天框输入一句：

```text
帮我排查一下 order-service 刚才的报错，然后看看要不要回滚
```

在这条任务跑起来之后，通常会经过一条包含多次模型推理和工具调用的循环链路。如果只靠裸 `ChatClient` + 普通 `@Tool`，线上很快会在三个环节失控：

| 运行期痛点 | 只用默认 `ChatClient` 时发生了什么 | `spring-ai-agent-utils` 的对应解法 |
| --- | --- | --- |
| **意图不明确时强行猜测** | 模型缺少环境（`staging`/`prod`）或范围信息，要么猜错方向调用一堆工具，要么用长段自由文本反问用户，前端难以渲染成按钮选择 | 使用 **`AskUserQuestionTool`**，让模型在工具调用中输出结构化问题列表（含标签、选项与多选标记），通过 `QuestionHandler` 收集答案后再继续当前轮次 |
| **用户点“停止”或超时无法刹停** | 即使前端关闭了 SSE 连接或取消了按钮，服务端的工具调用循环仍可能把剩下的几轮 LLM 请求和工具调用跑完 | 注册 **`InterruptAdvisor`**，在自动工具调用循环内侧的每一轮请求前轮询中断信号，命中后抛出 `TurnInterruptedException` 立即退栈 |
| **工具调用黑盒且错误处理一刀切** | 要自己给每个 `ToolCallback` 手写装饰器才能打日志、算耗时、发进度；遇到工具报错时，要么全部抛异常终止，要么手动拼异常字符串 | 使用 **`ToolCallListener` + `ToolCallListeners.wrapAll(...)`** 统一监听 `beforeCall` / `afterCall` / `onError` / `afterCompletion`，按需返回错误提示给模型或直接抛出 |

此前我们已经介绍过 `spring-ai-agent-utils` 中用于**技能按需加载**的 [SkillsTool](/articles/spring-ai-agent-skills-progressive-disclosure-for-beginners)、用于**任务拆解**的 [TodoWriteTool](/articles/ai-agent-plan-and-execute-for-java-beginners) 以及用于**子代理隔离**的 [TaskTool](/articles/spring-ai-subagent-task-tool-for-java-beginners)。而今天这三件套解决的，是**主 Agent 在工具循环执行期间的“问、停、看”控制面问题**。

---

## 二、核心概念：运行期 Agent 控制三件套

把这三件套放到 `ChatClient` 的一次 Turn（单次请求及其内部多轮工具调用循环）中看，它们各自卡在最关键的位置上：

```text
用户请求进入 ChatClient.prompt().user(...).call() / stream()
   │
   ▼
[ Spring AI 内置 ToolCallingAdvisor (order = HIGHEST_PRECEDENCE + 300) ]
   │
   ├──► 每轮调用大模型前：经过 [ InterruptAdvisor (DEFAULT_ORDER = +400) ]
   │       ├─ interruptSignal.getAsBoolean() == true ──► 抛出 TurnInterruptedException（安全刹停）
   │       └─ false ──► 继续请求大模型
   │
   ├──► 大模型返回需要调用工具：
   │       ├─ 普通业务工具（被 ToolCallListeners.wrapAll 包装）
   │       │     ├─ beforeCall(toolName, toolInput) ──► 返回关联上下文 context（如开始时间/事件ID）
   │       │     ├─ 执行真实工具逻辑
   │       │     ├─ afterCall(...) / onError(...) ──► 决定返回错误文本给模型自愈，或返回 null 向上抛
   │       │     └─ afterCompletion(...) ──► 无论成功失败都执行的资源收尾
   │       │
   │       └─ AskUserQuestionTool（模型主动提问澄清）
   │             ├─ 校验 1~4 个 Question 与选项结构
   │             ├─ 调用 QuestionHandler.handle(questions) 拿到用户选择
   │             └─ 校验通过后返回 "User has answered your questions: {...}"，模型接着推理
   │
   └──► 模型不再请求工具 ──► 输出最终回答，Turn 结束
```

下面逐个拆解它们的设计细节与关键契约。

### 1. `AskUserQuestionTool`：让模型“先问清楚再动手”

`AskUserQuestionTool`（包路径 `org.springaicommunity.agent.tools.AskUserQuestionTool`）是参考 Claude Code 的 `AskUserQuestion` 交互模式实现的 Spring AI 工具。

它的核心价值不是“多了一个能聊天的接口”，而是**把模型本来可能乱写的反问文本，约束成前端可以直接渲染成单选/多选卡片的结构化 Schema**：

- **单次提问数量限制**：工具方法 `askUserQuestion(List<Question> questions, Map<String, String> answers)` 会强制校验每次提问包含 **1 到 4 个** `Question`（超出或为空会抛出 `IllegalArgumentException`）。
- **`Question` 的核心字段**：
  - `question`：完整、明确且通常以问号结尾的提问文本（非空）；
  - `header`：展示为短标签（chip/tag）的简短标题（官方提示建议不超过 12 个字符，如 `"环境"`、`"回滚范围"`）；
  - `options`：2 到 4 个互斥或可多选的 `Option(label, description)` 选项（工具描述还会引导模型：如果某个选项是推荐项，将其放在第一位并在 `label` 末尾加上 `"(Recommended)"`）；
  - `multiSelect`：是否允许多选，为 `null` 时默认 `false`。
- **`QuestionHandler` 函数式接口**：
  ```java
  @FunctionalInterface
  public interface QuestionHandler {
      Map<String, String> handle(List<Question> questions);
  }
  ```
  你只需要实现 `handle(List<Question> questions)`，把问题展示给用户（CLI 命令行、Web 前端弹窗、IM 卡片都可以），然后返回以 `question.question()`（即完整提问文本）为 Key、用户选择结果为 Value 的 `Map<String, String>`。
- **`answersValidation` 与 `InvalidUserAnswerException`**：
  默认开启答案校验（`answersValidation = true`）。如果 `QuestionHandler` 返回 `null`、缺少某个问题的 Key、或某项答案值为 `null`，工具会抛出 `AskUserQuestionTool.InvalidUserAnswerException`。

> **关键细节**：默认情况下，Spring AI 会把工具抛出的异常转成字符串喂回给大模型；但“用户漏答或输入非法”应当直接报错给调用方/用户，而不是让模型猜着补全。因此源码注释明确提示，需要配合 Spring AI 配置：
> `spring.ai.tools.throw-exception-on-error=org.springaicommunity.agent.tools.AskUserQuestionTool$InvalidUserAnswerException`

### 2. `InterruptAdvisor`：卡在工具循环“内侧”的协作式取消

很多 Java 开发者第一次想实现“AI 停止按钮”时，会习惯性地去 `interrupt()` 业务线程，或者只在每次用户发新消息前判断一个布尔值。但这两种做法都有隐患：

- 直接暴力 `Thread.interrupt()`，可能把正写到一半的数据库连接或 HTTP 连接池状态弄脏；
- 只在整轮 `ChatClient` 请求前检查一次，那么一旦模型进入了 8 轮工具调用循环，中途点“停止”根本无效。

`InterruptAdvisor`（包路径 `org.springaicommunity.agent.advisors.InterruptAdvisor`）的设计非常巧妙，它利用了 Spring AI `Advisor` 的 **`order` 优先级机制**：

| Advisor | 默认 Order | 在一次 Turn 中的检查时机 |
| --- | --- | --- |
| Spring AI 自动注册的 Tool Calling Advisor | `Ordered.HIGHEST_PRECEDENCE + 300` | 在外层驱动整个“模型请求 <-> 工具执行”循环 |
| **`InterruptAdvisor`** | **`Ordered.HIGHEST_PRECEDENCE + 400`**（`DEFAULT_ORDER`） | **位于 Tool Calling Advisor 内侧，因此每轮工具执行完、下一次请求大模型前都会重新检查 `before()`** |

只要你传入的 `BooleanSupplier interruptSignal`（例如 `AtomicBoolean::get` 或 `() -> Instant.now().isAfter(deadline)`）返回 `true`，`InterruptAdvisor` 就会立刻抛出 `TurnInterruptedException`（继承自 `RuntimeException`）来干净地退栈：

- **同步调用 `.call()`**：异常直接在调用点抛出，用 `try-catch (TurnInterruptedException ex)` 接住即可；
- **流式调用 `.stream()`**：检查运行在 Reactor 管道内部，因此 `TurnInterruptedException` 会作为 **`Flux` 的错误信号（error signal）** 发出，需要用 `.onErrorResume(TurnInterruptedException.class, ...)` 或 `.doOnError(...)` 处理，而不能靠外层 `try-catch`。

### 3. `ToolCallListener`：不写样板装饰器的工具观察与错误门面

在没有 `ToolCallListener` 之前，想统一记录每个 `@Tool` 的入参、出参、耗时，并往前端推一条 `"正在查询日志..."` 的 SSE 事件，往往要自己实现一堆 `ToolCallback` 包装类，一不小心还会漏掉透传 `getToolDefinition()` 或 `getToolMetadata()`。

`ToolCallListener`（包路径 `org.springaicommunity.agent.tools.ToolCallListener`）配合静态工具类 `ToolCallListeners.wrap(...)` / `ToolCallListeners.wrapAll(...)` 提供了四个默认空实现（no-op default）的生命周期钩子：

1. `Object beforeCall(String toolName, String toolInput)`：工具执行前调用，可返回一个不透明的**关联上下文对象 `context`**（例如开始时间戳 `System.currentTimeMillis()`，或一条审计事件 `eventId`）。
2. `void afterCall(Object context, String toolName, String toolInput, String result)`：工具正常返回后调用，会收到同一个 `context`。
3. `String onError(Object context, String toolName, String toolInput, RuntimeException exception)`：工具抛出 `RuntimeException` 时调用。**这里是策略分水岭**：
   - 返回**非 `null` 字符串**：该字符串会被当作工具执行结果喂回给大模型（Report-and-Continue，适合“参数格式不对”“记录不存在”等让模型自己修正的问题）；
   - 返回 **`null`**：继续把原始异常向上抛出（Fail-Fast，适合鉴权失败、数据库宕机等必须立刻停下的故障）。
4. `void afterCompletion(Object context, String toolName, String toolInput)`：无论工具成功还是抛异常，最后都会执行一次（但若 `beforeCall` 自己抛了异常则不会执行），适合做耗时上报、释放线程上下文或清理临时资源。

---

## 三、适用场景与不适用场景

把这三件套放进项目前，先对齐它们的适用边界，避免用错地方：

### 适合使用的场景

1. **带交互澄清的短时在线 Agent**：例如开发助手、运维排障助手、报表生成助手，任务通常在几秒到一两分钟内完成，允许通过 CLI、SSE/WebSocket 前端弹窗收集用户选择后继续当前执行流。
2. **需要支持“停止生成 / 超时熔断 / 步数预算”的 `ChatClient` 应用**：希望在不暴力中断底层线程、不改业务工具代码的前提下，在每轮模型请求前优雅止损。
3. **需要统一工具审计日志、实时进度推送和差异化异常处理的 Spring AI 项目**：一套 `ToolCallListener` 同时管住基于 `@Tool`、`FunctionToolCallback` 或 `SkillsTool` 构建的所有 `ToolCallback`。

### 不适用或需要谨慎的场景

1. **跨小时/跨天的异步审批流**：`AskUserQuestionTool` 在等待 `QuestionHandler.handle(...)` 返回期间会**占用当前执行线程（或挂起异步任务线程）**。如果一次审批需要等风控人员半小时甚至第二天再点确认，不能靠 `AskUserQuestionTool` 硬等，而应改用 Temporal Workflow Signal、图状态机检查点持久化或任务表回调机制。
2. **高并发下没有超时保护的阻塞等待**：如果 Web 场景中用户在浏览器直接关掉页面再也不回复 `AskUserQuestionTool`，而你的 `QuestionHandler` 里写了 `future.get()` 死等，Tomcat/工作线程很快会被全部占满。必须配置明确的等待超时与连接断开联动中断（正好配合 `InterruptAdvisor`）。
3. **需要做硬性安全鉴权拦截**：`ToolCallListener` 可以做观测和日志，但真正的“高风险写操作权限校验、租户隔离与参数合法性校验”仍应使用 `ToolContext`、Spring Security 或独立执行网关来强制把关，不要把安全职责塞进日志监听器里。

---

## 四、工程落地思路与 Spring Boot 完整示例

下面我们以一个贴近 Java 工程师日常工作的**“运维诊断与变更助手（OpsAssistant）”**为例，演示如何把三件套组合成一个可在 Web / SSE 环境下工作的可控 Agent：

```text
1. 用户发问：“order-service 最近有点慢，帮我查下日志并看看要不要重启”
2. ToolCallListener 拦截每次工具调用，打审计日志 + 算耗时 + 推送实时进度
3. 模型发现用户没说查哪个环境（staging / prod），主动调用 AskUserQuestionTool 弹窗提问
4. 前端用户选择 “staging（预发环境）” 后，QuestionHandler 唤醒阻塞的 CompletableFuture
5. 如果用户在第 4 步等待太久、或者主动点击前端“停止”按钮，InterruptAdvisor 在下一轮请求模型前抛出 TurnInterruptedException 安全退出
```

### 第一步：引入 Maven 依赖与异常透传配置

在 `pom.xml` 中导入 `spring-ai-agent-utils-bom`（`0.14.0`，对齐 Spring AI `2.1.0` 与 Spring Boot `4.2.x`）：

```xml
<dependencyManagement>
    <dependencies>
        <dependency>
            <groupId>org.springframework.ai</groupId>
            <artifactId>spring-ai-bom</artifactId>
            <version>2.1.0</version>
            <type>pom</type>
            <scope>import</scope>
        </dependency>
        <dependency>
            <groupId>org.springaicommunity</groupId>
            <artifactId>spring-ai-agent-utils-bom</artifactId>
            <version>0.14.0</version>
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
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springaicommunity</groupId>
        <artifactId>spring-ai-agent-utils</artifactId>
    </dependency>
</dependencies>
```

在 `application.yml` 中配置 Spring AI 遇到 `InvalidUserAnswerException` 时直接向上抛出，而不是把“用户回答校验失败”当成普通字符串喂回给模型：

```yaml
spring:
  ai:
    tools:
      throw-exception-on-error: org.springaicommunity.agent.tools.AskUserQuestionTool$InvalidUserAnswerException
```

### 第二步：用 `ToolCallListener` 打造可观测 + 分级错误策略

先定义一个业务工具类（仅演示只读查询），再编写一个安全的 `ToolCallListener` 实现。注意源码文档强调的铁律：**监听器自身绝不能抛出未捕获异常**，否则会导致工具结果丢失或掩盖真实故障。

```java
package com.example.agent.ops;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springaicommunity.agent.tools.ToolCallListener;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;

import java.time.Duration;
import java.util.function.Consumer;

public class OpsReadTools {

    @Tool(description = "查询指定服务和环境最近 15 分钟的错误日志摘要")
    public String queryRecentErrorLogs(
            @ToolParam(description = "服务名，例如 order-service") String serviceName,
            @ToolParam(description = "环境名：staging 或 prod") String env) {
        if (!"staging".equals(env) && !"prod".equals(env)) {
            throw new IllegalArgumentException("不支持的环境参数: " + env + "，仅允许 staging 或 prod");
        }
        return "[%s/%s] 最近 15 分钟发现 12 次 DB 连接池超时（HikariPool-1）。".formatted(serviceName, env);
    }
}
```

接着编写 `AuditToolCallListener`，把“耗时统计、实时状态通知、可恢复参数错误 vs 不可恢复系统异常”统一收口：

```java
package com.example.agent.ops;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springaicommunity.agent.tools.ToolCallListener;

import java.util.function.Consumer;

public class AuditToolCallListener implements ToolCallListener {

    private static final Logger log = LoggerFactory.getLogger(AuditToolCallListener.class);
    private final Consumer<String> progressSink;

    public AuditToolCallListener(Consumer<String> progressSink) {
        this.progressSink = progressSink;
    }

    private record CallContext(long startNanos) {}

    @Override
    public Object beforeCall(String toolName, String toolInput) {
        safeEmit("开始执行工具: " + toolName);
        log.info("[ToolStart] name={}, input={}", toolName, toolInput);
        return new CallContext(System.nanoTime());
    }

    @Override
    public void afterCall(Object context, String toolName, String toolInput, String result) {
        safeEmit("工具执行完成: " + toolName);
        log.info("[ToolSuccess] name={}, resultLength={}", toolName, result == null ? 0 : result.length());
    }

    @Override
    public String onError(Object context, String toolName, String toolInput, RuntimeException exception) {
        log.warn("[ToolError] name={}, error={}", toolName, exception.getMessage());
        safeEmit("工具调用异常: " + toolName + " -> " + exception.getMessage());

        // 1. 业务参数类异常：返回文本提示让模型自行修正参数后重试
        if (exception instanceof IllegalArgumentException) {
            return "参数校验失败：" + exception.getMessage() + "。请修正参数后再试。";
        }
        // 2. 其他运行时异常（如权限不足、基础设施故障、InvalidUserAnswerException）：
        //    返回 null 表示向上抛出（Fail-Fast），交由 Spring AI 与业务层接管
        return null;
    }

    @Override
    public void afterCompletion(Object context, String toolName, String toolInput) {
        if (context instanceof CallContext ctx) {
            long costMs = (System.nanoTime() - ctx.startNanos()) / 1_000_000;
            log.info("[ToolMetrics] name={}, costMs={}", toolName, costMs);
        }
    }

    private void safeEmit(String message) {
        try {
            if (this.progressSink != null) {
                this.progressSink.accept(message);
            }
        } catch (Exception ex) {
            // 严格遵守约定：监听器内部自行兜底，绝不让监控推送异常弄崩主链路
            log.error("推送工具执行进度失败", ex);
        }
    }
}
```

### 第三步：实现线程安全、带超时控制的 `QuestionHandler`

官方文档演示了命令行交互写法，而在实际 Spring Boot Web 项目中，我们通常需要把 `AskUserQuestionTool` 抛出的问题异步发给前端（如通过 SSE / WebSocket / 轮询接口），再等用户点选答案后唤醒当前请求。

下面这个 `PendingQuestionBroker` 用 `ConcurrentHashMap<String, CompletableFuture<Map<String, String>>>` 配合 **显式超时** 实现，避免了线程无限挂起：

```java
package com.example.agent.ops;

import org.springaicommunity.agent.tools.AskUserQuestionTool;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;

@Component
public class PendingQuestionBroker {

    private final ConcurrentHashMap<String, CompletableFuture<Map<String, String>>> pendingMap =
            new ConcurrentHashMap<>();

    public AskUserQuestionTool createToolForRun(
            String runId,
            AtomicBoolean cancelledFlag,
            Duration waitTimeout,
            java.util.function.Consumer<List<AskUserQuestionTool.Question>> questionPublisher) {

        return AskUserQuestionTool.builder()
                .answersValidation(true)
                .questionHandler(questions -> {
                    if (cancelledFlag.get()) {
                        throw new IllegalStateException("当前运行已取消，不再向用户提问");
                    }
                    CompletableFuture<Map<String, String>> future = new CompletableFuture<>();
                    CompletableFuture<Map<String, String>> existing = pendingMap.putIfAbsent(runId, future);
                    if (existing != null) {
                        throw new IllegalStateException("runId=" + runId + " 存在未完成的并发提问");
                    }
                    try {
                        // 1. 将结构化问题推给前端展示单选/多选卡片
                        questionPublisher.accept(questions);
                        // 2. 带超时等待用户提交答案，严禁无界阻塞
                        return future.get(waitTimeout.toMillis(), TimeUnit.MILLISECONDS);
                    } catch (TimeoutException e) {
                        // 标记中断信号，配合 InterruptAdvisor 让整次 Turn 尽快收尾退出
                        cancelledFlag.set(true);
                        throw new IllegalStateException("等待用户回答问题超时（" + waitTimeout.toSeconds() + "s）", e);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        cancelledFlag.set(true);
                        throw new IllegalStateException("等待用户回答被中断", e);
                    } catch (Exception e) {
                        throw new IllegalStateException("获取用户回答失败: " + e.getMessage(), e);
                    } finally {
                        pendingMap.remove(runId, future);
                    }
                })
                .build();
    }

    /** 前端用户点击选项并提交后调用此方法唤醒挂起的 Agent */
    public boolean submitAnswers(String runId, Map<String, String> answers) {
        CompletableFuture<Map<String, String>> future = pendingMap.get(runId);
        if (future == null) {
            return false;
        }
        return future.complete(answers);
    }

    /** 用户点击“停止”按钮时同步唤醒并关闭正在等待的提问 */
    public void cancelPending(String runId) {
        CompletableFuture<Map<String, String>> future = pendingMap.remove(runId);
        if (future != null) {
            future.cancel(true);
        }
    }
}
```

### 第四步：装配 `InterruptAdvisor` 并串联完整可控的 Agent 服务

注意看下面两个关键细节：
1. **将业务工具与 `AskUserQuestionTool` 一起用 `ToolCallListeners.wrapAll(...)` 包装**，再通过 `.defaultToolCallbacks(observedTools)`（或 `.toolCallbacks(observedTools)`）挂载到单次请求的 `ChatClient`；
2. **`InterruptAdvisor` 同时检查“用户主动取消标志 `cancelled`”和“墙钟截止时间 `deadline`”**，并且单独捕获 `TurnInterruptedException` 返还友好的半截收尾状态。

```java
package com.example.agent.ops;

import org.springaicommunity.agent.advisors.InterruptAdvisor;
import org.springaicommunity.agent.advisors.TurnInterruptedException;
import org.springaicommunity.agent.tools.AskUserQuestionTool;
import org.springaicommunity.agent.tools.ToolCallListeners;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.support.ToolCallbacks;
import org.springframework.ai.tool.ToolCallback;
import org.springframework.stereotype.Service;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

@Service
public class OpsAssistantService {

    private final ChatClient.Builder chatClientBuilder;
    private final PendingQuestionBroker questionBroker;
    private final ConcurrentHashMap<String, AtomicBoolean> activeCancelFlags = new ConcurrentHashMap<>();

    public OpsAssistantService(ChatClient.Builder chatClientBuilder, PendingQuestionBroker questionBroker) {
        this.chatClientBuilder = chatClientBuilder;
        this.questionBroker = questionBroker;
    }

    public RunResult runDiagnosis(String runId, String userPrompt) {
        AtomicBoolean cancelled = new AtomicBoolean(false);
        activeCancelFlags.put(runId, cancelled);
        Instant deadline = Instant.now().plus(Duration.ofMinutes(3));

        try {
            // 1. 构建本次运行专属的交互澄清工具
            AskUserQuestionTool askTool = questionBroker.createToolForRun(
                    runId,
                    cancelled,
                    Duration.ofSeconds(60),
                    questions -> {
                        // 实际项目可通过 SseEmitter / WebSocket 把 questions 推给前端
                        System.out.println("[PushQuestionsToUI] runId=" + runId + ", questions=" + questions);
                    }
            );

            // 2. 合并业务工具与 AskUserQuestionTool，统一套上 ToolCallListener
            List<ToolCallback> rawCallbacks = List.of(ToolCallbacks.from(new OpsReadTools(), askTool));
            List<ToolCallback> observedCallbacks = ToolCallListeners.wrapAll(
                    rawCallbacks,
                    new AuditToolCallListener(msg -> System.out.println("[SSE-Progress] " + msg))
            );

            // 3. 配置 InterruptAdvisor：支持“用户点击停止”或“3分钟绝对超时”
            InterruptAdvisor interruptAdvisor = InterruptAdvisor.builder()
                    .interruptSignal(() -> cancelled.get() || Instant.now().isAfter(deadline))
                    .build();

            // 4. 基于 Builder 构建请求并执行（注意不要污染全局 shared builder）
            String answer = chatClientBuilder.clone().build()
                    .prompt()
                    .system("""
                            你是 Java 服务的运维排查助手。
                            当用户没有明确说明目标环境（staging / prod）或排查范围时，
                            先调用 AskUserQuestionTool 请用户确认，不要自行猜测生产环境参数。
                            """)
                    .user(userPrompt)
                    .advisors(interruptAdvisor)
                    .toolCallbacks(observedCallbacks)
                    .call()
                    .content();

            return new RunResult("COMPLETED", answer);
        } catch (TurnInterruptedException ex) {
            return new RunResult("INTERRUPTED", "任务已被用户取消或达到运行超时上限，已安全停止后续模型与工具调用。");
        } catch (AskUserQuestionTool.InvalidUserAnswerException ex) {
            return new RunResult("INVALID_INPUT", "提交的澄清回答格式不合法：" + ex.getMessage());
        } finally {
            activeCancelFlags.remove(runId);
            questionBroker.cancelPending(runId);
        }
    }

    /** 供 Controller 的 POST /runs/{runId}/stop 接口调用 */
    public void stopRun(String runId) {
        AtomicBoolean flag = activeCancelFlags.get(runId);
        if (flag != null) {
            flag.set(true);
        }
        questionBroker.cancelPending(runId);
    }

    public record RunResult(String status, String message) {}
}
```

如果你的前端使用**流式输出（`.stream()`）**，千万记得 `TurnInterruptedException` 不会触发外层 `try-catch`，而是从 `Flux` 的错误通道冒出来，要这样处理：

```java
chatClient.prompt()
        .user(userPrompt)
        .advisors(interruptAdvisor)
        .toolCallbacks(observedCallbacks)
        .stream()
        .content()
        .onErrorResume(TurnInterruptedException.class,
                ex -> Flux.just("\n\n[系统提示：本次生成已安全停止]"))
        .doFinally(signalType -> {
            activeCancelFlags.remove(runId);
            questionBroker.cancelPending(runId);
        });
```

---

## 五、常见坑与避坑清单

1. **把 `InterruptAdvisor` 的 `order` 设成小于 `+300` 的值**
   - **现象**：用户在中途点击“停止”后，Agent 还是把剩下的 4 轮工具调用全部跑完了才停。
   - **原因**：Spring AI 内置的 Tool Calling Advisor 默认优先级是 `Ordered.HIGHEST_PRECEDENCE + 300`。只有大于 `+300`（如默认 `DEFAULT_ORDER = +400`）才位于循环**内侧**，每轮工具调用后、下一次请求大模型前都会检查；若小于 `+300`，整个 Turn 只在最外层进门时检查一次。
   - **对策**：保持默认 `order`，不要随意调成 `Ordered.HIGHEST_PRECEDENCE`。

2. **直接复用了共享 `ChatClient.Builder` 而没有 `.clone()`**
   - **现象**：第一个用户的 `cancelled` 标志位或本次请求的 `runId` 提问工具泄漏到了第二个用户的请求里。
   - **对策**：按请求维度挂 `InterruptAdvisor` 和 `AskUserQuestionTool` 时，务必对注入的 `ChatClient.Builder` 调用 `.clone()`（或通过 `.advisors(...)` / `.toolCallbacks(...)` 挂在单次 `prompt()` 请求上，不要用 `.defaultAdvisors()` 修改全局共享 Builder）。

3. **在 Web 请求中让 `QuestionHandler` 无超时死等**
   - **现象**：用户问到一半直接关闭网页标签页，后台工作线程永远卡在 `CompletableFuture.get()`，导致线程池逐步耗尽。
   - **对策**：必须使用带超时的 `future.get(timeout, unit)`，并在 HTTP/SSE 连接关闭或用户点停止时主动调用 `cancelPending(runId)` 释放挂起对象。

4. **漏配 `spring.ai.tools.throw-exception-on-error`，导致 `InvalidUserAnswerException` 被喂给模型**
   - **现象**：`QuestionHandler` 返回了缺漏字段并抛出 `InvalidUserAnswerException`，结果 Spring AI 默认把异常信息当成工具返回文本交给了模型，模型反而开始自己胡乱补填答案。
   - **对策**：在 `application.yml` 中显式配置 `spring.ai.tools.throw-exception-on-error` 包含 `AskUserQuestionTool$InvalidUserAnswerException`，把校验失败直接交还给业务层和前端表单。

5. **在 `ToolCallListener` 内部抛出未捕获异常**
   - **现象**：`afterCall` 写审计表时网络抖动抛了异常，结果刚执行完的外部工具结果直接被丢弃，甚至触发大模型重复执行一次带副作用的工具。
   - **对策**：按照 `ToolCallListener` 官方源码契约，监控与日志推送失败必须在监听器内部 `try-catch` 消化（或明确知道抛出会中止工具流），不要无意中把观测异常泄露到主流程。

6. **把 `stream()` 的 `TurnInterruptedException` 当成同步异常来抓**
   - **现象**：流式接口里写了 `try { return chatClient...stream().content(); } catch (TurnInterruptedException e)`，结果取消时前端收到的是 HTTP 500 或未捕获的 Reactive Error。
   - **对策**：流式调用必须使用 `.onErrorResume(TurnInterruptedException.class, ...)` 或 `.doOnError(...)` 消费错误信号。

---

## 六、实践建议

1. **三件套建议同时作为标准基建配置**：哪怕你现在还没用到 `AskUserQuestionTool`，也建议把 **`InterruptAdvisor`（至少带一个绝对墙钟超时或请求取消检查）** 和 **`ToolCallListener`（日志 + 耗时指标）** 设为所有 Agent 服务的基础模板。
2. **用 `QuestionHandler` 返回“带上下文的明确文本”而不是编码 ID**：`AskUserQuestionTool` 返回给模型的是 `Map<String, String>` 的 JSON 字符串（Key 是问题文本）。尽量在前端回传选项的 `label` 或清晰中文说明，减少模型再次误解。
3. **短等待用 `AskUserQuestionTool`，长等待用持久化状态机**：交互超时窗口建议控制在 **30 秒 ~ 3 分钟**（且搭配异步线程池，不要长时间霸占 Tomcat 主线程）；超过几分钟的人工审批，务必转入异步工单与持久化恢复架构。

---

## 七、总结

让 AI Agent 从“本地能跑通的 Demo”跨向“线上可控的工程系统”，核心往往不在于再换一个更大的模型，而在于**把运行期的控制权拿回 Java 后端手里**：

- **`AskUserQuestionTool`**：在模型即将盲目猜参数前，用结构化选项把问题精准抛回给用户；
- **`InterruptAdvisor`**：卡在工具调用循环内侧的每一轮请求前，为“停止按钮”、超时上限和预算熔断留出安全退栈口；
- **`ToolCallListener` + `ToolCallListeners`**：用零侵入装饰器统一收口审计日志、耗时监控、进度流式推送与可恢复错误策略。

先把这三件套接入你现有的 Spring AI `ChatClient` 调用链，你会立刻感受到：Agent 不再是一匹脱缰的黑盒野马，而是一个随时可问、可看、可刹车的标准 Java 工程组件。

---

## 参考资料

1. [GitHub — `spring-ai-community/spring-ai-agent-utils` 官方仓库](https://github.com/spring-ai-community/spring-ai-agent-utils)
2. [Spring AI Agent Utils 官方文档 — `InterruptAdvisor`（v0.14.0）](https://github.com/spring-ai-community/spring-ai-agent-utils/blob/v0.14.0/docs/tools/InterruptAdvisor.md)
3. [Spring AI Agent Utils 官方文档 — `ToolCallListener`（v0.14.0）](https://github.com/spring-ai-community/spring-ai-agent-utils/blob/v0.14.0/docs/tools/ToolCallListener.md)
4. [Spring AI Agent Utils 源码 — `AskUserQuestionTool.java`（v0.14.0）](https://github.com/spring-ai-community/spring-ai-agent-utils/blob/v0.14.0/spring-ai-agent-utils/src/main/java/org/springaicommunity/agent/tools/AskUserQuestionTool.java)
5. [Spring AI Official Reference Documentation](https://docs.spring.io/spring-ai/reference/)
6. [Claude Agent SDK — User Input & Question Format](https://platform.claude.com/docs/en/agent-sdk/user-input#question-format)
