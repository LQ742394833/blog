---
title: Spring AI + AG-UI 协议入门：别再手写五花八门的 SSE 格式，用标准事件流打通 Java Agent 与前端界面
description: 面向有 Java 与 Spring Boot 基础的开发者，讲清 AG-UI（Agent–User Interaction Protocol）在 MCP、A2A 之外解决什么问题，拆解 RunAgentInput、sealed Event、共享状态与人工中断机制，并给出基于 ag-ui-spring-ai 与 Spring AI 2.x 的可落地示例与避坑清单。
date: 2026-12-19
tags:
  - Spring AI
  - AG-UI
  - AI Agent
  - SSE
  - Spring Boot
  - 协议工程化
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L2-实战
articleType: practice
---

# Spring AI + AG-UI 协议入门：别再手写五花八门的 SSE 格式，用标准事件流打通 Java Agent 与前端界面

很多 Java 开发者在用 Spring AI 跑通第一个 `ChatClient` 流式接口后，很快就会被前端同事追着提需求：

> “光返回一段流式文字不够啊！用户想知道 Agent 现在是不是正在查订单工具、思考过程能不能折叠展示、工单状态卡片能不能跟着对话实时刷新、敏感操作能不能弹窗让用户点‘确认’再继续？”

于是团队开始自己发明一套“私有 SSE JSON 协议”：`type: "delta"`、`type: "tool_loading"`、`type: "card_update"`……刚开始 3 个字段还能凑合，等工具越来越多、多轮对话加上人工审批后，后端 Controller 里很快长出一大堆 `SseEmitter` 拼接代码，前端也要为每个后端 Agent 单独写一套状态机解析逻辑。

**AG-UI（Agent–User Interaction Protocol，智能体-用户交互协议）** 就是为了终结这种“每个团队各自手写一套前后端 SSE 协议”的碎片化状态而诞生的开放标准。在官方 `ag-ui-protocol/ag-ui` 仓库中，社区维护的 **AG-UI Java SDK** 已经提供了纯 JDK 核心库以及针对 **Spring Boot（WebFlux / WebMVC）** 和 **Spring AI（`SpringAiAgent`）** 的开箱即用 Starter，让 Java 后端只需暴露标准 `/agent` 端点，就能直接对接现代 AI 前端框架或自研客户端。

> **版本与边界说明**：本文依据截至 **2026 年 12 月** 可核对的 AG-UI 官方文档（`docs.ag-ui.com`）与 `ag-ui-protocol/ag-ui` 仓库（`sdks/community/java`）编写。该 Java SDK 为**社区贡献与维护**模块，Maven Central 坐标位于 `com.ag-ui.community` 下：核心库 `java-core` / `java-client` / `java-server` 为 `0.1.1`，Spring 服务端模块 `ag-ui-spring-*-boot-starter` 为 `4.1.0`（面向 **Spring Boot 4.1.x**），Spring AI 集成模块 `ag-ui-spring-ai*` 为 `2.0.0`（面向 **Spring AI 2.x**，要求 **Java 17+**）。如果你当前仍停留在 Spring Boot 3.x / Spring AI 1.x，这些 `2.0.0` / `4.1.0` Starter 并不直接兼容；下文示例中的业务类（如 `AfterSalesOrderTools`、`AgentConfiguration`）为贴合企业场景的演示代码，具体构造参数与小版本行为请以项目实际锁定的依赖为准。

---

## 一、背景与问题：为什么“能流式吐字”不等于做好了 Agent 前端交互？

在早期的“聊天机器人（Chatbot）”时代，后端接口其实很简单：前端发一个 `question`，Spring Boot 用 `Flux<String>` 或 `SseEmitter` 把大模型吐出的 token 一段段推回去就结束了。

但只要你的系统从 **“单纯聊天”** 升级为 **“真正能干活的 AI Agent”**，前后端通信立刻会冒出五个传统流式接口覆盖不了的工程问题：

| 痛点场景 | 传统自研 SSE 接口的常见做法 | 线上容易暴露的问题 |
| --- | --- | --- |
| **过程透明化** | 后端调 `@Tool` 时前端干等 5 秒，或者硬塞几句“正在查询中...”进正文 | 加载提示和正式回答混在一起，持久化后污染聊天记录 |
| **推理与正文分离** | 模型输出带 `<think>...</think>` 的推理内容，前端拿正则硬切 | 跨 chunk 拆标签经常切碎，导致思考内容闪烁或直接泄露给用户 |
| **前后端状态同步** | 后端让模型在回复里顺便拼一段约定好的隐藏 JSON，前端再正则抠出来 | 模型偶尔格式写歪，右侧表单/看板就不刷新或直接报错 |
| **前端本地工具执行** | 很难把“弹窗、跳转页面、读取当前表单”暴露给后端 Agent 调用 | 前后端控制权割裂，交互流程被写死在前端分支里 |
| **Human-in-the-Loop（人工审批）** | 遇到“确认退款/删除数据”只能中断对话，让用户重新发一句“我同意” | 缺少显式的“暂停原因 + 恢复凭据（Resume）”，审计与防重放很难做 |

AG-UI 的核心思路非常明确：**不要把所有复杂交互都塞进纯文本流里，而是把一次 Agent 运行（Run）定义为一条单一、有序、强类型的事件流。**

---

## 二、核心概念：三层协议栈与 Java 视角的 AG-UI 四大原语

### 1. 先把定位理清：MCP、A2A 和 AG-UI 分别管哪一段？

很多刚接触 Agent 协议的 Java 同学容易把 MCP、A2A 和 AG-UI 混为一谈。其实它们在系统里各管一摊、互为补充：

```text
[用户前端 / Web / 桌面客户端]
        ▲
        │  AG-UI（Agent ↔ User UI：流式文本、工具进度、状态同步、人工中断确认）
        ▼
[Java / Spring AI Agent 后端]  ◀──── A2A（Agent ↔ Agent：跨系统多智能体协作）
        │
        │  MCP（Agent ↔ Tools & Data：连接数据库、文档库、外部业务工具）
        ▼
[企业业务系统 / 知识库 / 外部 API]
```

| 协议 | 连接谁和谁 | 核心解决的问题 |
| --- | --- | --- |
| **MCP**（Model Context Protocol） | Agent ↔ 工具 / 数据源 | 让模型安全、标准地发现并调用外部工具与上下文资源 |
| **A2A**（Agent-to-Agent） | Agent ↔ 另一个 Agent | 让不同框架或团队开发的独立 Agent 互相委托任务、回报进度 |
| **AG-UI**（Agent–User Interaction） | Agent ↔ 前端用户界面 | 让用户界面实时感知 Agent 生命周期、状态变化、工具调用并参与人工确认 |

一句话总结：**MCP 管“手脚怎么连工具”，A2A 管“同事之间怎么派活”，AG-UI 管“后端大脑和用户界面怎么同频交互”。**

### 2. 核心原语一：`RunAgentInput` 与单一有序事件流

在 AG-UI Java SDK（`com.agui.community.core`）中，客户端每次发起一轮运行，都会向服务端发送一个不可变 Java Record —— **`RunAgentInput`**：

| 字段 | 类型 | 作用说明 |
| --- | --- | --- |
| `threadId` | `String`（必填） | 会话线程 ID，用来串起同一段多轮对话 |
| `runId` | `String`（必填） | 本次运行的唯一 ID，对应一次请求-事件流生命周期 |
| `state` | `Object` | 当前前端共享状态快照（JSON 对象，经 Jackson 反序列化为 `Map`/`List` 等） |
| `messages` | `List<Message>` | 对话历史消息列表（`UserMessage`、`AssistantMessage`、`ToolMessage` 等） |
| `tools` | `List<Tool>` | **前端声明的工具清单**，允许后端 Agent 回调前端能力 |
| `context` | `List<Context>` | 附加给本次运行的上下文描述键值对 |
| `forwardedProps` | `Object` | 透传给后端的自定义扩展属性 |
| `resume` | `List<Resume>` | 用户响应上一轮“人工中断（Interrupt）”后回传的恢复结果 |

而服务端的 `Agent` 接口本质上是一个函数式接口：输入 `RunAgentInput`，返回一个标准 JDK 的 **`java.util.concurrent.Flow.Publisher<Event>`**（Java 17+ 原生自带，核心层不强绑定 Reactor 或 RxJava）。

AG-UI 有一条很重要的架构原则叫 **No Side Channels（无旁路通道）**：前端需要看到的文本、思考过程、工具状态、UI 状态更新、错误或中断信号，**全部沿着这一条事件流按顺序下发**，不靠额外轮询接口凑数据。

### 3. 核心原语二：`sealed` 事件模型（`Event`）

Java SDK 把所有协议事件设计为 `com.agui.community.core.event.Event` 密封接口下的不可变 `record`。典型的一次 `SpringAiAgent` 运行会按如下顺序吐出事件：

```text
RUN_STARTED                      ── 本次 Run 开始（携带 threadId / runId）
  ├── STATE_SNAPSHOT             ── （若开启共享状态）先同步初始状态快照
  ├── REASONING_START            ── （若模型输出 <think>...</think>）进入推理阶段
  │     ├── REASONING_MESSAGE_START / CONTENT* / END
  ├── REASONING_END
  ├── TEXT_MESSAGE_START         ── 正文消息开始（带独立 messageId 与 role）
  │     ├── TEXT_MESSAGE_CONTENT*（增量文本 delta，可分片连续推送）
  ├── TEXT_MESSAGE_END
  ├── TOOL_CALL_START            ── 模型决定调用某个工具（toolCallId + toolCallName）
  │     ├── TOOL_CALL_ARGS*      （增量 JSON 参数片段）
  ├── TOOL_CALL_END
  ├── TOOL_CALL_RESULT           ── 仅服务端后端工具会由服务端直接执行并回传结果
  ├── STATE_SNAPSHOT | STATE_DELTA（若模型更新了共享状态，向前端推送最新快照或 JSON Patch）
  └── MESSAGES_SNAPSHOT          ── （若开启消息快照）结束前同步完整消息视图
RUN_FINISHED                     ── 本次 Run 结束（outcome 为 SuccessOutcome 或 InterruptOutcome）
```

> **异常处理约定**：如果执行中途大模型报错或超时，`SpringAiAgent` 会在事件流末尾发送一个 **`RUN_ERROR`** 事件，而不是直接粗暴断流，这样前端能收到明确的错误码和提示文案。

### 4. 核心原语三：后端工具 vs 前端工具（很容易混淆！）

很多新手第一次接入 `SpringAiAgent` 时最容易迷糊：**“同样是工具，为什么有的在后端执行，有的又发回给前端？”**

| 工具类型 | 谁来声明与注册 | 在哪执行 | 事件流表现 | 典型例子 |
| --- | --- | --- | --- | --- |
| **后端工具（Backend Tools）** | Java 后端通过 `SpringAiAgent.builder(...).tools(...)` 注册 Spring AI `ToolCallback` | **Java 服务端**（经 Spring AI `ToolCallingManager` 执行） | 服务端发出 `TOOL_CALL_*` 后立即执行，再发出 `TOOL_CALL_RESULT` 并继续下一轮模型推理 | 查订单库、查物流轨迹、调用内部风控服务 |
| **前端工具（Client Tools）** | 前端在 `RunAgentInput.tools` 中传入 `Tool` 定义 | **浏览器 / 客户端本地** | 服务端发出 `TOOL_CALL_START / ARGS / END` 后结束或暂停本轮，等前端执行完并在下一轮以 `ToolMessage` 带回结果 | 在地图上定位、弹出确认表单、刷新前端路由 |

### 5. 核心原语四：共享状态（Shared State）与人工中断（Interrupts）

- **共享状态（`shareState(true)`）**：当页面右侧有一个“工单摘要表单”需要随着对话实时更新时，开启共享状态后，`SpringAiAgent` 会在运行开始时下发 `STATE_SNAPSHOT`，把当前状态注入提示词，并自动给模型注册一个内置工具 `update_state`。**模型只需输出更新后的完整状态对象**，若配置为 `DELTA` 模式，SDK 会由 Java 代码在服务端自行计算标准 **RFC 6902 JSON Patch**（`StateDeltaEvent`），不依赖大模型手写 JSON Patch 语法（大模型自己手写 JSON Patch 非常容易算错数组下标）。
- **人工中断（`interruptTools(...)` / `emitInterruptOutcome(true)`）**：如果希望“执行真实退款”前必须由人工点击确认，可以把该工具注册为中断工具。模型调用它时不会直接执行，而是让 `RunFinishedEvent` 携带 **`InterruptOutcome`**（里面包含 `Interrupt` 的 `id`、`reason`、`message` 和可选 `responseSchema`）优雅结束本轮；用户点确认后，前端在下一轮 `RunAgentInput.resume` 里带回 `Resume(interruptId, ResumeStatus.RESOLVED, payload)` 继续执行。

---

## 三、适用场景与不适用场景（工程边界）

引入任何新协议前，先划清边界，避免为了时髦而强行套壳。

### 适用场景

1. **有复杂交互界面的 AI 应用（Copilot / Workbench 类产品）**：前端不仅要显示流式文本，还要展示“正在查哪个工具”、折叠推理思考过程、实时联动右侧业务面板或审批弹窗。
2. **前后端分离、且前端可能对接多个不同 Agent 后端的团队**：前端使用统一的 AG-UI 客户端（如 CopilotKit 或自研事件消费器），后端无论是 Spring AI、Python LangGraph 还是 Google ADK，只要都说 AG-UI 协议，前端解析逻辑就能复用。
3. **希望在 Java 生态快速复用 Spring AI 能力的团队**：不想从头封装 `SseEmitter` 断流处理、消息 ID 切分、RFC 6902 状态 diff 和中断恢复约定。

### 不适用场景

1. **纯后端批处理或异步定时任务**：没有人类前端界面参与，不需要下发 UI 状态和推理展示事件，直接用 Spring AI `ChatClient` 即可。
2. **服务与服务之间的调用**：微服务互相调用应使用 REST / gRPC 或 A2A（面向 Agent 间委托），而不是面向用户 UI 的 AG-UI。
3. **当前项目锁定在 Spring Boot 3.x / Spring AI 1.x**：官方 AG-UI Spring AI Starter `2.0.0` 面向 Spring AI 2.x 与 Spring Boot 4.1.x。老版本项目如果暂不能升级基座，更现实的做法是先参考 AG-UI 的事件模型精简设计自己的 DTO，不要强行混用不匹配的 Starter 版本。

---

## 四、工程落地思路：用 Spring Boot + Spring AI 落地“智能售后工单助手”

假设我们要为客服工作台做一个**智能售后工单助手**：
- 客服在页面左侧对话，右侧是一个实时同步的“当前工单草稿面板”（共享状态：`orderId`、`issueType`、`refundAmount`、`riskLevel`）；
- Agent 可以调用**后端只读工具**查询订单真实状态；
- 当准备发起实质性退款补偿时，必须触发**人工中断（Interrupt）**，等客服弹窗点“批准”后再进入后续处理。

```text
[客服前端 / HttpAgent]
   │ POST /agent  (RunAgentInput: threadId, runId, state, messages, resume)
   ▼
[AgUiController (WebFlux 或 WebMVC SSE)]
   │ 委托给 SpringAiAgent
   ▼
[SpringAiAgent]
   ├─ 后端工具：AfterSalesOrderTools（经 Spring AI ToolCallingManager 本地执行）
   ├─ 共享状态：shareState=true + StateUpdates.DELTA（自动计算 RFC 6902 Patch）
   └─ 审批中断：interruptTools(approveRefundTool)（暂停并等待 Resume）
```

### 1. 第一步：引入依赖（WebFlux 与 WebMVC 二选一）

`ag-ui-spring-ai-spring-boot-starter`（响应式 WebFlux）和 `ag-ui-spring-ai-webmvc-boot-starter`（传统 Servlet WebMVC）**只能二选一**，切勿同时引入。下面以企业内更常见的 Spring WebMVC 为例（若用 WebFlux，替换为 `ag-ui-spring-ai-spring-boot-starter` 即可）：

```xml
<dependencies>
    <!-- Spring Boot 4.1.x WebMVC -->
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>

    <!-- Spring AI 2.x 模型 Starter（可按需换为 anthropic / ollama / google-genai 等） -->
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
        <version>2.0.0</version>
    </dependency>

    <!-- AG-UI Spring AI WebMVC Starter -->
    <dependency>
        <groupId>com.ag-ui.community</groupId>
        <artifactId>ag-ui-spring-ai-webmvc-boot-starter</artifactId>
        <version>2.0.0</version>
    </dependency>
</dependencies>
```

### 2. 第二步：配置 `application.yml`

如果你只想先跑通一个零代码的 `/agent` 聊天端点，其实**一行 Java 代码都不用写**——Starter 会自动读取 Spring AI 注入的 `ChatClient.Builder` 并注册一个默认 `SpringAiAgent`。需要自定义路径或开启共享状态时，加上配置即可：

```yaml
spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      chat:
        options:
          model: gpt-4o-mini
          temperature: 0.2

ag-ui:
  server:
    # 默认就是 /agent，可按公司网关规范改为 /api/agent 等前缀
    path: /agent
  spring-ai:
    # 开启前后端共享状态同步
    share-state: true
    # SNAPSHOT（默认全量快照）或 DELTA（由服务端自动计算 RFC 6902 JSON Patch）
    state-updates: DELTA
```

### 3. 第三步：自定义 `SpringAiAgent` Bean（挂上后端工具、共享状态与人工审批）

在真实业务里，我们通常需要自己声明 `Agent` Bean，把后端业务工具和敏感动作审批门禁装配进去。注意：**一旦你自己注册了 `Agent` Bean，Starter 的默认零代码 Agent 会自动退让，但 `/agent` SSE 端点路由与序列化仍然由 Starter 自动提供。**

先写一个后端只读查询工具类：

```java
package com.example.aftersales.agent;

import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.stereotype.Component;

import java.math.BigDecimal;

@Component
public class AfterSalesOrderTools {

    @Tool(description = "根据订单号查询订单当前支付金额、物流签收状态和是否处于售后维权期内")
    public OrderSummary queryOrderSummary(
            @ToolParam(description = "订单编号，例如 ORD-20261219-001") String orderId) {
        // 真实项目里此处调用 OrderRepository / 订单微服务
        return new OrderSummary(orderId, new BigDecimal("299.00"), "SIGNED", true);
    }

    public record OrderSummary(
            String orderId,
            BigDecimal paidAmount,
            String logisticsStatus,
            boolean withinReturnWindow
    ) {}
}
```

接着在配置类中组装 `SpringAiAgent`。这里把查询订单作为后端工具交给 `SpringAiAgent`，同时定义一个需要人工审批的中断工具 `submit_refund_approval`：

```java
package com.example.aftersales.agent;

import com.agui.community.core.agent.Agent;
import com.agui.community.core.tool.Tool;
import com.agui.community.core.tool.ToolParameters;
import com.agui.community.spring.ai.SpringAiAgent;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.support.ToolCallbacks;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.util.Arrays;
import java.util.List;
import java.util.Map;

@Configuration
public class AfterSalesAgentConfig {

    @Bean
    Agent afterSalesAgent(ChatClient.Builder chatClientBuilder, AfterSalesOrderTools orderTools) {
        ChatClient chatClient = chatClientBuilder
                .defaultSystem("""
                        你是企业售后工单处理助手。
                        1. 涉及订单金额和签收状态时，必须先调用 queryOrderSummary 查询真实数据，严禁编造。
                        2. 查到信息后，同步更新共享状态中的 orderId、paidAmount 和建议处理方案。
                        3. 准备提交最终退款执行前，必须调用 submit_refund_approval 请客服主管确认。
                        """)
                .build();

        // 声明“人工中断审批工具”：模型调用它时不会自动执行，而是暂停当前 Run 并交由前端确认
        Tool refundApprovalInterrupt = new Tool(
                "submit_refund_approval",
                "提交退款金额与原因，请求客服主管进行人工审批确认",
                new ToolParameters(
                        "object",
                        Map.of(
                                "orderId", Map.of("type", "string", "description", "订单编号"),
                                "refundAmount", Map.of("type", "number", "description", "拟退款金额"),
                                "reason", Map.of("type", "string", "description", "退款理由")
                        ),
                        List.of("orderId", "refundAmount", "reason")
                )
        );

        return SpringAiAgent.builder(chatClient)
                // 关键：需要服务端流式发出 TOOL_CALL_* 和 TOOL_CALL_RESULT 事件的后端工具，应通过此处注册
                .tools(Arrays.asList(ToolCallbacks.from(orderTools)))
                .shareState(true)
                .stateUpdates(SpringAiAgent.StateUpdates.DELTA)
                .interruptTools(List.of(refundApprovalInterrupt))
                .build();
    }
}
```

> **提示**：如果你在应用中注册了**多个** `Agent` Bean（例如 `afterSalesAgent` 和 `faqAgent`），AG-UI Spring Starter 会自动按 Bean 名称暴露为 `POST /agent/afterSalesAgent` 和 `POST /agent/faqAgent`；只有全应用仅有一个 `Agent` Bean 时，`POST /agent` 才会直接命中它。你也可以自定义 `AgentRegistry` Bean 来覆盖路由 ID。

### 4. 第四步：用 Java `HttpAgent` 或 `curl` 联调验证事件流

#### 方式 A：使用 `curl` 快速观察原始 SSE 事件流

启动 Spring Boot 应用后，直接向 `/agent` 发送一个标准 `RunAgentInput` JSON：

```bash
curl -N -X POST http://localhost:8080/agent \
  -H "Content-Type: application/json" \
  -H "Accept: text/event-stream" \
  -d '{
    "threadId": "thread-demo-01",
    "runId": "run-demo-01",
    "state": { "orderId": "", "paidAmount": 0, "status": "DRAFT" },
    "messages": [
      { "id": "msg-1", "role": "user", "content": "帮我核查订单 ORD-20261219-001 的签收情况，并起草全额退款审批。" }
    ],
    "tools": []
  }'
```

你会看到终端实时打印出标准的 AG-UI SSE 事件：先是 `RUN_STARTED` 与初始 `STATE_SNAPSHOT`，接着模型调用 `queryOrderSummary` 产生 `TOOL_CALL_START` / `ARGS` / `END` / `TOOL_CALL_RESULT`，然后通过 `STATE_DELTA` 更新工单草稿状态，最后在调用 `submit_refund_approval` 时以携带 `InterruptOutcome` 的 `RUN_FINISHED` 暂停等待人工确认。

#### 方式 B：在另一个 Java 服务 / 测试用例中用 `HttpAgent` 消费（Java 21 模式匹配）

AG-UI Java SDK 自带 `com.agui.community:java-client`（`0.1.1`），内部基于 JDK 原生 `HttpClient` 实现，写集成测试非常顺手：

```java
import com.agui.community.client.HttpAgent;
import com.agui.community.core.agent.Agent;
import com.agui.community.core.agent.RunAgentInput;
import com.agui.community.core.event.*;
import com.agui.community.core.interrupt.InterruptOutcome;
import com.agui.community.core.message.UserMessage;
import com.agui.community.spring.server.core.JacksonSerializer;

import java.net.URI;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Flow;

// 初始化客户端（JacksonSerializer 来自 ag-ui-spring-server-core）
Agent remoteAgent = new HttpAgent(
        URI.create("http://localhost:8080/agent"),
        new JacksonSerializer());

RunAgentInput input = new RunAgentInput(
        "thread-demo-01",
        "run-demo-01",
        Map.of("orderId", "", "status", "DRAFT"),
        List.of(new UserMessage("msg-1", "核查订单 ORD-20261219-001 并发起退款审批")),
        List.of(),
        List.of(),
        null);

remoteAgent.run(input).subscribe(new Flow.Subscriber<>() {
    @Override
    public void onSubscribe(Flow.Subscription subscription) {
        subscription.request(Long.MAX_VALUE);
    }

    @Override
    public void onNext(Event event) {
        // Java 21+ 支持对 sealed Event 进行穷举/模式匹配；Java 17 请改用 if (event instanceof ...)
        switch (event) {
            case TextMessageContentEvent e -> System.out.print(e.delta());
            case ToolCallStartEvent e      -> System.out.println("\n[调用工具] " + e.toolCallName());
            case StateDeltaEvent e         -> System.out.println("\n[状态增量 Patch] " + e.delta());
            case RunFinishedEvent e when e.outcome() instanceof InterruptOutcome paused ->
                    paused.interrupts().forEach(i ->
                            System.out.println("\n[等待人工确认] id=" + i.id() + ", 提示=" + i.message()));
            case RunErrorEvent e           -> System.err.println("\n[运行出错] " + e.message());
            default -> { }
        }
    }

    @Override
    public void onError(Throwable throwable) {
        throwable.printStackTrace();
    }

    @Override
    public void onComplete() {
        System.out.println("\n--- SSE 流结束 ---");
    }
});
```

当客服主管在前端点击“同意退款”后，前端只需用同一个 `threadId` 和新的 `runId`，在 `RunAgentInput.resume` 中填入 `new Resume(interruptId, ResumeStatus.RESOLVED, Map.of("approved", true))` 再次调用 `/agent`，`SpringAiAgent` 就会把审批结论作为该工具的结果喂回模型继续执行。

---

## 五、常见坑与排查清单

把官方文档与实际落地中最容易踩的 6 个坑整理成速查表，上线前可以逐条对照：

| 常见坑 | 现象 | 根因与解决办法 |
| --- | --- | --- |
| **1. 同时引入 WebFlux 和 WebMVC Starter** | 启动报错或自动配置冲突 | `ag-ui-spring-ai-spring-boot-starter`（WebFlux）与 `ag-ui-spring-ai-webmvc-boot-starter`（Servlet）**只能留一个**，且需与 `spring-boot-starter-webflux` / `spring-boot-starter-web` 匹配 |
| **2. 工具只配在 `ChatClient.defaultTools()`，前端看不到工具事件** | 后端工具确实跑了，但 SSE 流里没有 `TOOL_CALL_START / RESULT` | 根据官方文档，仅当存在前端工具、开启共享状态、显式配置了 `.tools(...)` 或 `.interruptTools(...)` 时，`SpringAiAgent` 才会接管工具循环并发出事件；需要可观测后端工具事件时，**请通过 `SpringAiAgent.builder(chatClient).tools(...)` 注册** |
| **3. 注册了多个 `Agent` Bean 后请求 `POST /agent` 返回 404** | 单 Agent 时好好的，多加一个 Bean 就 404 | 多 Bean 场景下不会匹配根路径 `/agent`，需改为请求 `/agent/{beanName}`，或自定义 `AgentRegistry` 指定路由映射 |
| **4. 尝试在 Java 17 上编译 `switch (event)`** | 报语法错误（Pattern Matching for switch 未就绪） | `Event` 和 `Message` 虽是 Java 17 支持的 `sealed` 类型，但 `switch` 模式匹配需 **Java 21+**；Java 17 环境请改用 `if (event instanceof TextMessageContentEvent e)` |
| **5. 工具结果 ID 与文本消息 ID 混淆** | 前端（如 CopilotKit）渲染时把工具结果或生成式卡片直接覆盖掉 | 自建自定义 `Agent` 时务必遵循约定：每条 `TOOL_CALL_RESULT` 必须使用独立的 `messageId` 且 `role` 为 `tool`，不要复用助手正文消息的 `messageId` |
| **6. 低估 WebMVC 模式下长连接的线程占用** | 高并发长流式对话时 Servlet 线程池打满 | WebMVC 模式底层依赖 `SseEmitter` 阻塞写响应来控制流量；高并发长时间 SSE 连接场景建议优先采用 WebFlux 模式，并合理配置网关与上游超时 |

---

## 六、实践建议与总结

如果你是一名刚开始做 Java AI 应用的 Spring Boot 工程师，建议按下面三步渐进落地 AG-UI：

1. **先跑通标准事件流，别再手写私有 SSE 格式**：哪怕第一版只是一个简单问答助手，直接用 `ag-ui-spring-ai-*-boot-starter` 暴露 `/agent`，把 `RUN_STARTED`、`TEXT_MESSAGE_*`、`RUN_FINISHED` 的边界立起来，前后端契约立刻统一。
2. **用 `shareState(true)` + `DELTA` 替代“在文本里塞隐藏 JSON”**：把页面右侧表单、工单摘要或分析进度交给状态事件同步，让正文对话保持干净。
3. **涉及写操作一律接上 `interruptTools`**：把“查询”留在自动执行的后端工具，把“扣款、退款、删改业务数据”放进中断审批工具，配合后端幂等校验与权限拦截（切勿只靠前端按钮防重放）。

**总结**：在 2026 年的 Java Agent 工程体系里，Spring AI 帮你屏蔽了各家大模型的 SDK 差异，MCP 帮你标准化了工具与数据接入，A2A 帮你打通了跨 Agent 协作，而 **AG-UI 补上了最后一块拼图——让 Java Agent 以标准、可观测、可中断、可同步状态的事件流直接服务前端用户界面**。

---

## 七、参考资料

- [AG-UI 官方文档首页（Overview & Protocol Stack）](https://docs.ag-ui.com/introduction)
- [AG-UI Java SDK Overview（模块清单与版本要求）](https://docs.ag-ui.com/sdk/java/overview)
- [AG-UI Java SDK — Spring Integration（WebFlux / WebMVC 配置与路由）](https://docs.ag-ui.com/sdk/java/server/spring)
- [AG-UI Java SDK — Spring AI Integration（`SpringAiAgent`、事件映射、共享状态与中断）](https://docs.ag-ui.com/sdk/java/server/spring-ai)
- [AG-UI Java SDK — Events 模型参考](https://docs.ag-ui.com/sdk/java/core/events)
- [AG-UI Java SDK — Types 与 Interrupt / Resume 参考](https://docs.ag-ui.com/sdk/java/core/types)
- [AG-UI GitHub 官方仓库（`sdks/community/java`）](https://github.com/ag-ui-protocol/ag-ui/tree/main/sdks/community/java)
- [Spring AI 官方文档 — ChatClient API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
