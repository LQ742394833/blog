---
title: Spring AI 2.1 人工确认入门：用 requiresConfirmation、ToolCallConfirmationPolicy 与 Session 持久化让工具审批扛住服务重启
description: 面向有 Java 与 Spring Boot 基础的开发者，系统拆解 Spring AI 2.1 原生 Tool Call Confirmation（人工确认 / Human-in-the-Loop）机制：从 @Tool(requiresConfirmation = true)、spring.ai.tools.confirmation 配置属性和动态 ToolCallConfirmationPolicy，到 ToolCallingAdvisor 暂停、ToolCallDecisions 收集、ToolCallingManager.executeToolCalls 恢复执行，以及结合 Spring AI 2.1 Session API 与 spring-ai-session-extensions 实现跨进程、跨重启异步审批的工程落地方案与避坑清单。
date: 2026-12-30
tags:
  - Spring AI
  - Spring Boot
  - Tool Calling
  - Human-in-the-Loop
  - AI Agent
  - Java
category: 安全、权限与合规治理
domain: security-governance
level: L2-实战
articleType: practice
---

# Spring AI 2.1 人工确认入门：用 `requiresConfirmation`、`ToolCallConfirmationPolicy` 与 Session 持久化让工具审批扛住服务重启

只要你在 Spring Boot 项目里接入过 **Spring AI Tool Calling**，大概率很快就会面临一个非常现实的上线难题：**只读查询可以放手让模型自动调用，但涉及“发钱、退款、删数据、发通知”的高风险工具，绝对不能让大模型不打招呼就直接执行。**

在早期的 Spring AI 1.x 和 2.0 版本里，想做“人工确认（Human-in-the-Loop，HITL）”通常只有一条路：在请求选项里关闭自动工具执行（`internalToolExecutionEnabled(false)`），自己接管整个 `while (response.hasToolCalls())` 循环，自己判断哪些工具要拦截、哪些可以直接跑、还要自己拼接消息历史。

到了 **2026 年 11 月发布的 Spring AI 2.1**，官方终于把 **Tool Call Confirmation（工具调用确认）** 做成了框架级原生能力：

- **只读工具继续自动跑**：比如查订单、查账单状态，框架自动完成多轮推理与工具调用；
- **敏感工具原地自动刹车**：一旦模型想调用需要审批的工具，执行循环在真正运行任何写操作之前自动暂停，并把待审批列表交给业务层；
- **无状态暂停，天生能接持久化**：框架本身不在内存里死锁线程等审批，恢复执行只需要带上用户的 `ToolCallDecision`（允许或附带理由拒绝）即可继续。

更重要的是，如果审批人 2 小时后才点“同意”，甚至期间你的 Spring Boot 服务发版重启了、或者回调请求打到了 Kubernetes 里的另一台 Pod，只靠内存变量还是会丢状态。这时把 **Spring AI 2.1 原生确认机制** 与 **持久化状态存储 / Spring AI Session** 结合起来，就能让一次工具审批真正“扛住服务重启”。

> **版本与边界说明**：本文依据截至 **2026 年 12 月** 可核对的 Spring AI 官方参考文档（`docs.spring.io/spring-ai/reference`）、Spring 官方博客文章（2026-11-24《Human in the Loop with Spring AI 2.1: Tool Calls That Survive a Restart》）以及 `spring-ai-community/spring-ai-session-extensions` 项目资料编写：
> 1. **平台与版本基线**：原生 Tool Call Confirmation 与 Session API 于 **Spring AI `2.1.0` GA**（2026 年 11 月发布，当前维护版本已至 `2.1.1`）引入，官方基线为 **Java 21+** 与 **Spring Boot `4.2.x`**。Spring AI `1.x` 与 `2.0.x` 不包含 `requiresConfirmation` 与 `ToolCallConfirmationPolicy` API。
> 2. **核心 API 与社区扩展的边界**：`@Tool(requiresConfirmation = true)`、`ToolCallConfirmationPolicy`、`ToolCallDecisions` 与 `ToolCallingManager.executeToolCalls(prompt, reply, decisions)` 属于 Spring AI `2.1.x` 核心能力；而官方博客演示的 `spring-ai-session-extensions`（`0.11.0`，含 `spring-ai-session-turn` / `spring-ai-session-turn-advisor`）属于 **`org.springaicommunity` 社区扩展项目**，尚在快速演进中。若你的团队暂不引入社区实验模块，本文也给出只用核心 API + 数据库持久化的等价落地思路。
> 3. **与本站历史文章的分工**：此前我们在 [Spring AI 工具审批入门](/articles/spring-ai-tool-approval-for-beginners) 中讲过人工审批的通用业务设计，在 [Spring AI Agent 交互澄清与运行控制入门](/articles/spring-ai-agent-interaction-and-loop-control-for-java-beginners) 中讲过运行期即时提问与取消（`AskUserQuestionTool` / `InterruptAdvisor`）。本文聚焦 **Spring AI 2.1 官方原生确认机制** 以及 **如何让审批跨越进程与服务重启**。

---

## 一、背景与问题：为什么“人工确认”最难的不是拦截，而是“等待”？

对于有 Spring Boot 开发经验的同学来说，做一个“调用前弹确认框”在概念上似乎很简单。但只要放进真实生产环境，很快就会遇到三个工程难题。

### 1. 痛点一：2.0 时代必须自己接管整条循环，代码臃肿

假设一个售后助手有 4 个工具：`queryOrder`（查订单）、`queryRefundPolicy`（查退款政策）、`sendNotice`（发客户通知）、`executeRefund`（执行打款）。

用户只问一句：“帮我看看订单 O-20261230 能不能退，如果符合规则就把款退了。”
理想流程是：模型自动调前两个只读工具核实规则，到了第 3 步准备调用 `executeRefund` 时停下来等财务或客服确认。但在 Spring AI 2.0 及以前，因为没有原生“半自动暂停”，你一旦把 `internalToolExecutionEnabled` 设为 `false`，就连 `queryOrder` 这种无害工具也得自己写循环调，代码很快变得既像调度器又像业务层。

### 2. 痛点二：真实世界里的审批不是“3 秒内点弹窗”

很多 Demo 把审批写成前端弹窗等 5 秒。但企业业务里的常见场景是：

- 客服发起退款申请，主管半小时后才在审批后台点“通过”；
- 运维助手准备执行数据库变更脚本，值班同学隔了 20 分钟才在企业微信/飞书卡片里点“允许”；
- 就在这 20 分钟里，后端恰好发布了一轮新版本，旧容器销毁、新容器启动，或者用户的回调请求被负载均衡转发到了另一台实例。

```text
只靠 JVM 内存保存现场（危险）：
  Pod-A 收到请求 -> 模型触发高风险工具 -> 现场存在 Pod-A 内存里
  -> 15 分钟后发版重启 / 回调打到 Pod-B -> 找不到原 Prompt 与待确认回复 -> 审批失效！

无状态暂停 + 持久化恢复（Spring AI 2.1 推荐思路）：
  Pod-A 收到请求 -> 只读工具自动跑完 -> 遇到确认工具原地暂停
  -> 把 Prompt / ChatResponse（或 Session Turn 事件）存入数据库 -> 释放线程，Pod-A 可随时重启
  -> 2 小时后审批人点击“允许/拒绝” -> Pod-B 从数据库恢复现场 -> 调用 ToolCallingManager 继续执行
```

### 3. 痛点三：单轮可能同时请求多个工具，哪些能跑、哪些要停？

有时大模型会在同一轮返回多个工具调用（比如一边调用 `queryBalance` 查余额，一边调用 `transferMoney` 转账）。如果按“先执行 `queryBalance`，碰到 `transferMoney` 再报错”的顺序跑，批处理逻辑会非常混乱。Spring AI 2.1 的设计原则非常干脆：**只要这一批（Batch）工具调用里有任何一个需要确认，整批都在真正执行前统一拦截，绝不“执行一半卡住”**。

| 维度 | Spring AI 2.0 手工接管循环 | Spring AI 2.1 原生 Tool Call Confirmation |
| --- | --- | --- |
| **只读工具执行** | 需自行编排循环调用 | 框架自动完成，无须手工写 `while` 循环 |
| **确认规则声明** | 硬编码在业务 `if/else` 中 | 注解 + 配置文件 + `ToolCallConfirmationPolicy` Bean 三层组合 |
| **外部工具（如 MCP）** | 难以统一追加审批标签 | 可通过 `spring.ai.tools.confirmation.tools` 或 Policy 统一纳管 |
| **批处理安全边界** | 容易出现同批部分执行问题 | 批前统一检查，命中即整批暂停 |
| **重启后恢复能力** | 需自己保存原始消息与上下文 | 原生无状态返回元数据，可配合数据库或 Session Turn 跨重启恢复 |

---

## 二、核心概念：5 分钟看懂 Spring AI 2.1 的 5 块审批积木

把 Spring AI 2.1 的原生人工确认拆成 Java 开发者熟悉的“拦截器 + 状态机”模型，其实只有 5 个核心概念。

### 1. 三层确认规则：注解、配置属性与动态策略（OR 组合）

Spring AI 2.1 提供三种方式声明“某个工具调用需要人工确认”，Spring Boot 自动装配会把它们按**逻辑或（OR）**组合在一起——**只要任意一层返回 `true`，这次调用就必须等人工批准**：

1. **注解声明（适合你自己的 Java 工具）**：
   直接在 `@Tool` 上加 `requiresConfirmation = true`：
   ```java
   @Tool(description = "执行订单退款并向原支付渠道打款", requiresConfirmation = true)
   public String executeRefund(...) { ... }
   ```
2. **配置文件声明（适合你无法改源码的 MCP 工具或第三方工具）**：
   在 `application.yml` / `application.properties` 中列出需要拦截的工具名称（必须与模型看到的工具名完全一致，包含可能的前缀）：
   ```yaml
   spring:
     ai:
       tools:
         confirmation:
           enabled: true
           tools: deleteFile,transferMoney
   ```
3. **动态策略 Bean（适合看参数决定要不要审批）**：
   实现函数式接口 `ToolCallConfirmationPolicy`（位于 `org.springframework.ai.model.tool` 包）：
   ```java
   boolean requiresConfirmation(AssistantMessage.ToolCall toolCall, @Nullable ToolMetadata toolMetadata);
   ```
   例如：`executeRefund` 金额小于等于 200 元自动放行，超过 200 元才触发人工确认。这种“按参数动态分级”的能力，仅靠静态注解是做不到的。

> **注意开关 `spring.ai.tools.confirmation.enabled`**：默认值为 `true`。如果显式设为 `false`，框架会直接跳过所有确认拦截（并在启动时打印警告日志）。它**只应该用于没有人类参与的自动化集成测试或离线批处理任务**，切勿为了图省事在生产 Web 服务中关闭。

### 2. `ToolCallConfirmationRequiredException`：整批拦截的刹车信号

当模型返回的工具调用列表进入 `ToolCallingManager` 后，管理器会逐个检查 `ToolCallConfirmationPolicy`。只要其中任意一个工具需要确认，管理器会**在执行任何工具之前**直接抛出 `ToolCallConfirmationRequiredException`，确保没有任何副作用提前发生。

### 3. `ToolCallingAdvisor` 与 `AWAITING_DECISION_METADATA_KEY`：优雅暂停

如果你像平时一样通过 `ChatClient` + `ToolCallingAdvisor` 发起对话，`ToolCallingAdvisor` 会在内部捕获 `ToolCallConfirmationRequiredException`，中止自动循环，并把模型刚才的响应（`ChatResponse`）原样返回给你的 Java 代码。

同时，它会在 `ChatResponse` 的元数据里写入一个关键标记：**`ToolCallDecisions.AWAITING_DECISION_METADATA_KEY`**，里面装着所有正在等待审批的工具调用 Key（`List<String>`）。你可以直接调用工具方法把它取出来：

```java
List<String> awaitingKeys = ToolCallDecisions.awaitingDecision(reply);
```

### 4. `ToolCallDecision` 与 `ToolCallDecisions`：表达“批准”或“附带理由拒绝”

业务层向审批人展示待执行工具的名称和参数后，审批人会给出决定。Spring AI 2.1 用 `ToolCallDecision`（`org.springframework.ai.model.tool` 包）来表达每一项决策：

- **允许执行**：`ToolCallDecision.allow(toolCallId)`
- **拒绝执行**：`ToolCallDecision.deny(toolCallId, "单笔退款超过风控阈值，请转人工复核")`（也支持不带消息的重载 `ToolCallDecision.deny(toolCallId)`，但工程上强烈建议给理由）

所有待审批项的决策会组装成一个容器对象 **`ToolCallDecisions`**：

```java
ToolCallDecisions decisions = ToolCallDecisions.of(decisionList);
```

### 5. `ToolCallingManager.executeToolCalls(prompt, reply, decisions)`：恢复执行

拿到 `ToolCallDecisions` 后，调用 `ToolCallingManager` 的重载方法恢复执行：

```java
ToolExecutionResult result = toolCallingManager.executeToolCalls(prompt, reply, decisions);
```

接下来会发生两种情况：
- 对 **`allow`** 的工具：框架真正去调用目标 Java 方法或 MCP 工具，把返回值写入 `ToolResponseMessage`；
- 对 **`deny`** 的工具：框架**不会执行目标方法**，而是把你提供的拒绝理由作为工具响应喂回给模型，让模型知道“操作被拒绝了，原因是什么”，进而由模型体面地向用户解释或换一种安全方案。

最后，你把 `result.conversationHistory()` 继续喂给 `ChatClient`，模型就会接着这一步往下总结或继续推理。

---

## 三、适用场景与不适用场景

引入人工确认前，先看清它适合解决哪类问题、不适合硬套在哪些场景：

| 场景类型 | 是否适合用 Spring AI 2.1 原生确认 | 原因与替代建议 |
| --- | --- | --- |
| **高风险写操作审批**（退款、删库、发全员邮件、改权限） | **非常适合** | 只读查询自动跑，写操作精准拦截，原生支持拒绝理由回传模型 |
| **按金额/范围动态分级放行**（小额自动过、大额需复核） | **非常适合** | 用 `ToolCallConfirmationPolicy` 结合 `toolCall.arguments()` 轻松实现 |
| **MCP 外部工具统一加审批门禁** | **非常适合** | 通过 `spring.ai.tools.confirmation.tools` 配置即可拦截，无需改第三方 MCP Server |
| **AI 只是想向用户追问缺失参数**（比如“你要查哪个环境？”） | **不太适合** | 这是“参数澄清”，不是“风险审批”；建议用 [AskUserQuestionTool](/articles/spring-ai-agent-interaction-and-loop-control-for-java-beginners) |
| **跨多天、含多轮人工表单与定时重试的复杂后台长流程** | **视情况选型** | 核心 API 配合数据库可覆盖中短周期审批；若涉及多服务编排与超时补偿，可对比 [Temporal + Spring AI](/articles/temporal-spring-ai-durable-agent-for-beginners) |

---

## 四、工程落地思路：如何让审批真正“扛住服务重启”？

很多初学者第一次写代码时，会顺手写一个 `Map<String, PendingContext> cache = new ConcurrentHashMap<>()` 把 `prompt` 和 `reply` 存进本地内存。这样做在本地 IDE 跑单元测试完全没问题，但一上生产就踩坑：容器滚动升级、OOM 重启、或者前端审批请求被 Nginx 轮询打到 Pod-B，都会直接报“审批单不存在”。

要让审批扛住重启，核心思想只有一句话：**把 `executeToolCalls(prompt, reply, decisions)` 所需的状态从 JVM 内存搬到持久化存储（数据库 / Session Store）。**

下面看整体链路设计：

```text
[阶段 1：发起请求与自动暂停（Pod-A）]
  用户提问
    │
    ▼
  ChatClient + ToolCallingAdvisor
    ├── 自动执行只读工具（queryOrderStatus）
    └── 命中高风险工具（executeRefund）-> 整批暂停，返回含 awaitingDecision 的 ChatResponse
    │
    ▼
  Java 业务层检测到 !ToolCallDecisions.awaitingDecision(reply).isEmpty()
    ├── 生成 approvalId，把 [approvalId, sessionId, pendingPrompt, pausedReply, toolCalls, status=PENDING] 落库
    └── 立刻返回 HTTP 202 / 待审批提示给前端（此时释放连接，Pod-A 可以重启或下线）

[阶段 2：人工审批与跨重启恢复（Pod-B，几分钟或几小时后）]
  审批人在后台点击「允许」或「拒绝并填写原因」
    │
    ▼
  审批接口（先做鉴权 + 数据库行级乐观锁抢占 PENDING -> PROCESSING，防重复审批）
    ├── 构造 ToolCallDecisions（allow / deny）
    ├── 从数据库恢复 Prompt 与 paused ChatResponse（或通过 Session Turn 恢复）
    ├── 调用 toolCallingManager.executeToolCalls(prompt, reply, decisions)
    └── 把 result.conversationHistory() 送回 ChatClient 生成最终回复，更新审批单为 COMPLETED
```

在实际选型中，你有两条落地路线：

- **路线 A（稳健可控，零社区实验依赖）**：直接基于 **Spring AI 2.1 核心 API**（`ToolCallingManager` + `ToolCallDecisions`），自己在 PostgreSQL / MySQL 里建一张 `ai_pending_tool_approval` 表保存待恢复的上下文与审批状态。优点是完全使用稳定核心 API、审计字段和权限控制完全由你掌控。
- **路线 B（紧跟官方最新 Session 架构）**：结合 Spring AI 2.1 的 **`spring-ai-session-jdbc`**（`JdbcSessionRepository`）与社区扩展 **`spring-ai-session-extensions`（`0.11.0`）** 中的 `spring-ai-session-turn` / `spring-ai-session-turn-advisor`（`TurnService`、`TurnStatusAdvisor`、`TurnAdvisors`）。它会把每一次对话轮次（Turn）和“暂停等待确认”的事件（`TURN.*`）自动记录进会话事件日志，把暂停的 Turn “停泊（Park）”在持久化存储里，恢复时由任意节点自动接续。

接下来我们先完整写出**路线 A 的可运行骨架**（保证小白看懂每一步数据怎么流转），再介绍**路线 B 的依赖与接入方式**。

---

## 五、代码实战：在 Spring Boot 4.2 + Spring AI 2.1 中落地分级审批与持久化恢复

### 1. Maven 依赖与基础配置

确保项目运行在 **Java 21+**、**Spring Boot `4.2.x`** 与 **Spring AI `2.1.x`**：

```xml
<dependencyManagement>
    <dependencies>
        <dependency>
            <groupId>org.springframework.ai</groupId>
            <artifactId>spring-ai-bom</artifactId>
            <version>2.1.1</version>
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
</dependencies>
```

在 `application.yml` 中开启确认机制，并演示如何用配置属性兜底保护外部工具（例如从 MCP Server 挂载进来的工具）：

```yaml
spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      chat:
        options:
          model: gpt-4.1-mini
    tools:
      confirmation:
        enabled: true
        # 对无法直接修改源码加 @Tool 注解的外部工具（如 MCP 工具），按精确工具名拦截
        tools: deleteLegacyTicket,exportCustomerPii
```

### 2. 定义工具与动态金额分级策略（`ToolCallConfirmationPolicy`）

我们设计一个售后工具类 `RefundTools`：
- `queryOrder` 是只读查询，不需要审批；
- `executeRefund` 可以直接标 `@Tool(requiresConfirmation = true)` 表示**永远需要审批**；
- 如果你的业务希望**“小额自动退，超过 200 元才审批”**，可以不在 `@Tool` 上写死 `requiresConfirmation = true`，而是注册一个 `ToolCallConfirmationPolicy` Bean 来动态解析参数。

```java
package com.example.ai.tools;

import java.math.BigDecimal;
import java.util.Map;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.stereotype.Service;

@Service
public class RefundTools {

    @Tool(description = "查询订单当前状态、实付金额与是否满足退款规则（只读操作）")
    public Map<String, Object> queryOrder(
            @ToolParam(description = "订单编号，例如 O-20261230") String orderId) {
        // 生产环境应查询真实订单库
        return Map.of(
                "orderId", orderId,
                "status", "PAID",
                "paidAmount", new BigDecimal("580.00"),
                "refundable", true
        );
    }

    @Tool(
            description = "对指定订单发起真实退款打款操作，不可撤回",
            requiresConfirmation = true
    )
    public String executeRefund(
            @ToolParam(description = "订单编号") String orderId,
            @ToolParam(description = "退款金额（人民币元）") BigDecimal amount,
            @ToolParam(description = "退款原因") String reason) {
        // 生产环境在执行前应再次校验订单状态与幂等键
        return "订单 " + orderId + " 已成功发起退款 " + amount + " 元，原因：" + reason;
    }
}
```

如果你的场景是“按工具参数动态决定是否触发确认”（例如另一个工具 `issueCoupon` 只有在发券面额大于 100 元时才审批），可以再注入一个 `ToolCallConfirmationPolicy` Bean：

```java
package com.example.ai.config;

import java.math.BigDecimal;
import org.springframework.ai.model.tool.ToolCallConfirmationPolicy;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Configuration
public class ToolConfirmationConfig {

    @Bean
    ToolCallConfirmationPolicy highValueCouponPolicy(ObjectMapper objectMapper) {
        return (toolCall, toolMetadata) -> {
            if (!"issueCoupon".equals(toolCall.name())) {
                return false;
            }
            try {
                JsonNode args = objectMapper.readTree(toolCall.arguments());
                BigDecimal amount = args.path("amount").decimalValue();
                return amount.compareTo(new BigDecimal("100")) > 0;
            } catch (Exception ex) {
                // 参数解析失败时保守起见要求人工确认，避免规则被畸形参数绕过
                return true;
            }
        };
    }
}
```

> **编码细节提示**：Spring AI 2.x 基于 Spring Boot 4 / Jackson 3，默认包路径已迁至 `tools.jackson.databind.*`。另外，只要你在策略回调里遇到参数 JSON 无法解析的情况，务必采用 **`return true`（Fail-Closed 保守拦截）**，绝不能 `return false` 直接放行。

### 3. 核心服务：暂停现场落库 + 跨重启恢复执行

为了让“请求发起”与“人工审批恢复”解耦，我们在开始对话前显式构造要发送给模型的 `Prompt`，调用 `chatClient.prompt(prompt)...chatResponse()`：

1. 如果返回结果里 `ToolCallDecisions.awaitingDecision(reply)` 为空，说明本次要么没调敏感工具、要么已全部自动跑完，直接把文本返回给用户；
2. 如果非空，说明命中了确认策略！把当前 `Prompt`、`ChatResponse` 序列化后连同 `awaitingKeys` 一起写入数据库（由 `ApprovalRepository` 负责持久化），并返回 `approvalId`；
3. 哪怕过了两小时、服务期间重启过，审批人只需带着 `approvalId` 和审批意见来调 `resumeWithDecision(...)`，新进程从数据库反序列化出 `Prompt` 与 `ChatResponse`，调用 `toolCallingManager.executeToolCalls(prompt, reply, decisions)` 即可继续！

```java
package com.example.ai.service;

import com.example.ai.tools.RefundTools;
import java.util.List;
import java.util.UUID;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.messages.AssistantMessage;
import org.springframework.ai.chat.messages.SystemMessage;
import org.springframework.ai.chat.messages.UserMessage;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.ai.chat.prompt.Prompt;
import org.springframework.ai.model.tool.ToolCallDecision;
import org.springframework.ai.model.tool.ToolCallDecisions;
import org.springframework.ai.model.tool.ToolCallingChatOptions;
import org.springframework.ai.model.tool.ToolCallingManager;
import org.springframework.ai.model.tool.ToolExecutionResult;
import org.springframework.ai.support.ToolCallbacks;
import org.springframework.stereotype.Service;

@Service
public class RefundAgentService {

    private final ChatClient chatClient;
    private final ToolCallingManager toolCallingManager;
    private final RefundTools refundTools;
    private final PendingApprovalStore pendingApprovalStore;

    public RefundAgentService(
            ChatClient.Builder chatClientBuilder,
            ToolCallingManager toolCallingManager,
            RefundTools refundTools,
            PendingApprovalStore pendingApprovalStore) {
        this.chatClient = chatClientBuilder.build();
        this.toolCallingManager = toolCallingManager;
        this.refundTools = refundTools;
        this.pendingApprovalStore = pendingApprovalStore;
    }

    public AgentTurnResult handleUserRequest(String userId, String userQuery) {
        ToolCallingChatOptions options = ToolCallingChatOptions.builder()
                .toolCallbacks(ToolCallbacks.from(refundTools))
                .build();

        Prompt prompt = new Prompt(
                List.of(
                        new SystemMessage("你是售后客服助手。先查询订单确认是否符合规则，再决定是否申请退款。"),
                        new UserMessage(userQuery)
                ),
                options
        );

        ChatResponse reply = chatClient.prompt(prompt)
                .call()
                .chatResponse();

        return inspectOrFinish(userId, prompt, reply);
    }

    public AgentTurnResult resumeAfterApproval(
            String approverId,
            String approvalId,
            boolean approved,
            String rejectReason) {

        // 1. 从数据库原子抢占待审批记录（将状态从 PENDING 更新为 PROCESSING），防止重复点击触发两次退款
        PendingApprovalRecord record = pendingApprovalStore.claimPending(approvalId, approverId);

        Prompt savedPrompt = record.prompt();
        ChatResponse pausedReply = record.pausedReply();
        List<String> awaitingKeys = ToolCallDecisions.awaitingDecision(pausedReply);

        // 2. 根据人工意见为每个待审批工具构造 ToolCallDecision
        List<ToolCallDecision> decisionList = awaitingKeys.stream()
                .map(key -> approved
                        ? ToolCallDecision.allow(key)
                        : ToolCallDecision.deny(key, rejectReason != null ? rejectReason : "审批人拒绝了该高风险操作"))
                .toList();

        ToolCallDecisions decisions = ToolCallDecisions.of(decisionList);

        // 3. 恢复执行工具（allowed 的会真正执行；denied 的跳过执行并把拒绝原因传给模型）
        ToolExecutionResult executionResult =
                toolCallingManager.executeToolCalls(savedPrompt, pausedReply, decisions);

        // 4. 若工具要求直接返回，或继续让模型基于工具结果（含拒绝原因）生成最终答复
        if (executionResult.returnDirect()) {
            pendingApprovalStore.markCompleted(approvalId);
            String directContent = executionResult.conversationHistory().getLast().getText();
            return AgentTurnResult.completed(directContent);
        }

        Prompt nextPrompt = new Prompt(executionResult.conversationHistory(), savedPrompt.getOptions());
        ChatResponse nextReply = chatClient.prompt(nextPrompt)
                .call()
                .chatResponse();

        // 注意：如果模型在恢复后又发起了新的高风险工具调用，可能再次触发 awaitingDecision！
        AgentTurnResult result = inspectOrFinish(record.requesterId(), nextPrompt, nextReply);
        pendingApprovalStore.markCompleted(approvalId);
        return result;
    }

    private AgentTurnResult inspectOrFinish(String userId, Prompt prompt, ChatResponse reply) {
        List<String> awaitingKeys = ToolCallDecisions.awaitingDecision(reply);
        if (awaitingKeys.isEmpty()) {
            String answer = reply.getResult().getOutput().getText();
            return AgentTurnResult.completed(answer);
        }

        // 提取模型想调用的工具名称和参数，方便在审批后台展示给管理员看
        List<AssistantMessage.ToolCall> requestedCalls = reply.getResult().getOutput().getToolCalls();
        String approvalId = "APR-" + UUID.randomUUID();
        pendingApprovalStore.savePending(approvalId, userId, prompt, reply, awaitingKeys, requestedCalls);

        return AgentTurnResult.awaitingApproval(approvalId, requestedCalls);
    }
}
```

看看上面这段代码里一个非常关键的细节：**在 `resumeAfterApproval` 的最后，我们又调用了一次 `inspectOrFinish(...)`**。因为有可能模型在一次复杂任务里，先申请了 Tool A 审批，通过后模型又决定调另一个敏感工具 Tool B！再次检查 `ToolCallDecisions.awaitingDecision(nextReply)`，就能把多轮串联审批也稳稳接住。

> **关于序列化 `Prompt` 与 `ChatResponse` 的提醒**：如果选择路线 A 自行将 `Prompt` 和 `ChatResponse` 存入 PostgreSQL JSONB，请务必使用 Spring AI 2.1 内置兼容 Jackson 3 的反序列化模块测试一遍（尤其要核验 `AssistantMessage` 里的 `ToolCall`、Spring AI 2.1 新增的 `MessagePart` 以及 `metadata` 中的 `AWAITING_DECISION_METADATA_KEY` 在反序列化后是否完整保留）。如果不想自己维护实体序列化，可以评估下面的路线 B。

### 4. 进阶路线 B：结合 Spring AI Session 与 `spring-ai-session-extensions`

在 Spring AI 官方 2026 年 11 月 24 日的博客中，作者 Christian Tzolov 展示了一种更贴近“多轮对话自然流”的做法：基于 **Spring AI 2.1 Session API**（`spring-ai-session-jdbc` 提供 `JdbcSessionRepository` 持久化事件日志）以及社区扩展 **`spring-ai-session-extensions`（`0.11.0`）**：

```xml
<dependencyManagement>
    <dependencies>
        <dependency>
            <groupId>org.springaicommunity</groupId>
            <artifactId>spring-ai-session-extensions-bom</artifactId>
            <version>0.11.0</version>
            <type>pom</type>
            <scope>import</scope>
        </dependency>
    </dependencies>
</dependencyManagement>

<dependencies>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-session-jdbc</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springaicommunity</groupId>
        <artifactId>spring-ai-session-turn</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springaicommunity</groupId>
        <artifactId>spring-ai-session-turn-advisor</artifactId>
    </dependency>
</dependencies>
```

它的工作机制与路线 A 本质一致，但把“暂停与恢复”包装成了会话的 **Turn（轮次）生命周期**：
1. `TurnService` 将每次对话轮次状态（开始、停泊 Parked、恢复、结束）以 `TURN.*` 事件追加到持久化 Session 事件日志中；
2. `TurnStatusAdvisor`（通常通过 `TurnAdvisors` 装配进 `ChatClient`）拦截到需要确认的工具调用后，自动把当前 Turn 标记为 **Parked** 并持久化；
3. 当服务重启后，另一台实例从 `SessionRepository` 读取该会话的暂停事件与待确认问题，传入 `ToolCallDecision` 即可唤醒并继续该 Turn。

由于 `spring-ai-session-extensions` 目前仍处于社区快速迭代期，引入前建议先在独立 Demo 中对照其当前 `0.11.0` README 与示例工程核实 `TurnAdvisors` 的装配方法签名。

---

## 六、常见坑与工程避坑清单

1. **图省事把 `spring.ai.tools.confirmation.enabled` 设为 `false`**
   一旦设为 `false`，哪怕代码里写了 `@Tool(requiresConfirmation = true)` 也不会触发拦截，所有工具直接放行。此配置仅适用于确定无人值守的 CI 测试或离线任务，切勿直接配置到公共 `application.yml`。
2. **接入了 MCP 工具却忘了加配置保护**
   `@Tool(requiresConfirmation = true)` 只能标在你自己写的 Java 方法上；通过 MCP 客户端挂载进来的远端工具没有这个注解，必须在 `spring.ai.tools.confirmation.tools` 或 `ToolCallConfirmationPolicy` Bean 中显式点名（注意核对模型实际看到的工具全名，避免前缀不一致导致漏拦）。
3. **动态 `ToolCallConfirmationPolicy` 里解析 JSON 失败就放行**
   不要写成 `catch (Exception e) { return false; }`。如果模型传了非法 JSON 参数导致解析异常，返回 `false` 意味着“绕过了人工确认直接跑进工具”，正确做法是返回 `true` 交由人工审阅。
4. **批处理只提交了部分工具的 `ToolCallDecision`**
   如果模型同一轮发起了 2 个都需要确认的工具调用，恢复时构造的 `ToolCallDecisions` 必须包含对应待确认 Key 的完整决策列表；漏掉决策或把同一个 `approvalId` 放进无锁接口重复提交，都可能导致状态异常或重复打款。
5. **拒绝工具时只传空字符串，不告诉模型原因**
   尽量使用 `ToolCallDecision.deny(key, "明确的业务拒绝原因")`。模型拿到原因后，能告诉用户“财务拒绝了本次退款，建议联系人工客服”，而不是自己反复换个参数继续尝试调用退款工具。
6. **审批通过后直接执行，不做业务二次校验与幂等控制**
   人工审批可能发生在 2 小时之后。在此期间，订单可能已经通过其他渠道退款了、或者用户已经取消了申请。**工具方法内部必须在数据库事务里重查当前业务状态，并带入基于 `approvalId` 的幂等键**，不要盲目相信 2 小时前只读查询得到的前提。

---

## 七、实践建议与总结

如果你正在用 **Spring Boot 4.2 + Spring AI 2.1** 构建面向真实业务的 AI 应用，落地人工确认（Human-in-the-Loop）建议按以下三步演进：

1. **先盘点工具风险边界**：把所有工具明确分成“只读无副作用”和“写操作/对外发消息/花钱”两类，写操作一律先加上 `@Tool(requiresConfirmation = true)` 或纳入 `spring.ai.tools.confirmation.tools` 白/黑名单治理。
2. **再按业务参数做精细分级**：对存在金额、影响行数等差异的工具，用 `ToolCallConfirmationPolicy` 实现“小额自动、大额审批”，兼顾用户体验与风控安全。
3. **第一天就考虑持久化与幂等**：哪怕团队暂时只部署单实例，也不要把待审批的 `Prompt` 和 `ChatResponse` 只存在内存 `Map` 里。通过数据库审批表配合核心 `ToolCallingManager.executeToolCalls(...)`，或接入 Spring AI 2.1 Session JDBC + `spring-ai-session-extensions`，就能让工具审批真正扛住发布重启和负载均衡切换。

---

## 八、参考资料

- Spring 官方博客（Christian Tzolov, 2026-11-24）：[Human in the Loop with Spring AI 2.1: Tool Calls That Survive a Restart](https://spring.io/blog/2026/11/24/human-in-the-loop-with-spring-ai-2-1-tool-calls-that-survive-a-restart)
- Spring AI 官方参考文档（Tool Call Confirmation）：[Tool Call Confirmation - Spring AI Reference](https://docs.spring.io/spring-ai/reference/api/tools/confirmation.html)
- Spring AI 官方参考文档（Tool Calling）：[Tool Calling - Spring AI Reference](https://docs.spring.io/spring-ai/reference/api/tools.html)
- Spring AI 社区扩展仓库：[spring-ai-community/spring-ai-session-extensions](https://github.com/spring-ai-community/spring-ai-session-extensions)
