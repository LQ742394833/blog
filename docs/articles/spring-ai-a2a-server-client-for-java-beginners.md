---
title: Spring AI + A2A Java SDK 入门：用 spring-ai-a2a、AgentCard 与 A2AClient 打通跨服务 Java Agent 协作
description: 面向有 Java 与 Spring Boot 基础的开发者，系统讲解如何用 spring-ai-a2a-server-autoconfigure（0.4.0）与官方 A2A Java SDK（org.a2aproject.sdk）把 Spring AI ChatClient 暴露为标准 A2A 服务端，并通过 A2ACardResolver 与 Client 实现跨服务、跨框架的多智能体委托调用，附带适用边界、工程落地代码与避坑清单。
date: 2026-12-30
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Spring Boot
  - A2A
  - Multi-Agent
  - Tool Calling
  - Java
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L2-实战
articleType: practice
---

# Spring AI + A2A Java SDK 入门：用 `spring-ai-a2a`、`AgentCard` 与 `A2AClient` 打通跨服务 Java Agent 协作

在之前的文章里，我们已经用 [Spring AI Subagent 编排入门](/articles/spring-ai-subagent-task-tool-for-java-beginners) 讲过如何在**同一个 Spring Boot 进程内**用 `TaskTool` 拆出子智能体，也在 [A2A 协议入门](/articles/ai-agent-a2a-protocol-for-java-beginners) 里介绍过 Agent2Agent（A2A）协议的基本概念。

但真正到了企业工程落地，你很快会遇到一个绕不开的问题：**当协作的另一个 Agent 不在你的进程里，甚至不是你这个团队写的（比如财务风控 Agent 在另一个微服务里，或者外部合作伙伴用 Python / LangGraph 写了一个法务审查 Agent），你的 Spring Boot 应用到底怎么用代码把它接进来，又怎么把自己包装成标准 A2A Agent 暴露出去？**

如果靠自己手写 HTTP + JSON 接口来对接，每接一个远端 Agent 就要写一套专属 DTO、轮询状态接口、流式解析和鉴权逻辑。而在 Java / Spring 生态里，**Spring AI A2A（`spring-ai-a2a`）+ 官方 A2A Java SDK（`org.a2aproject.sdk`）** 正是用来解决“跨服务 Agent 发现、委托与回传”的标准工程方案。

> **版本与边界说明**：本文依据截至 **2026 年 12 月** 可核对的 `spring-ai-community/spring-ai-a2a` 官方仓库、A2A Java SDK（`a2aproject/a2a-java`）文档以及 Spring 官方博客（2026-01-29《Spring AI Agentic Patterns (Part 5)》与 2026-12-17《Spring AI Agent meets A2A》）编写：
> 1. **依赖坐标与版本基线**：Spring AI 社区提供的 `org.springaicommunity:spring-ai-a2a-server-autoconfigure` 最新稳定发布版本为 **`0.4.0`**（2026 年 10 月发布），其默认依赖管理面向 **Spring Boot 4.1+ / Spring AI 2.0+（含 2.1.x）** 以及官方 Linux Foundation 命名空间下的 **A2A Java SDK `1.4.0.Final`**（当前官方 SDK 已持续迭代至 `1.5.x` / `1.6.x`）。
> 2. **新旧包名迁移提示**：A2A Java SDK 在 v1.0 之后已从早期的 `io.github.a2asdk` / `io.a2a.*`（0.2 / 0.3.x）迁移到 **`org.a2aproject.sdk`**（且 `AgentCard` 也从早期的 `url` 字段演进为 `supportedInterfaces` + `AgentInterface`）。部分 1.x 子版本中模型类包名处于 `org.a2aproject.sdk.spec.*` 或 `org.a2aproject.sdk.model.*`，具体 import 请以你项目锁定的 `a2a-java-sdk` 版本为准。
> 3. **两条 Spring 集成路线**：`spring-ai-a2a-server-autoconfigure` 是面向标准 `ChatClient` 的直接自动装配方案；而 Spring 团队于 2026 年 12 月中旬刚发布的 `spring-projects-experimental/spring-ai-agent`（含 `spring-ai-agent-a2a-client` 的 `A2ARemoteAgent` 与 `spring-ai-agent-a2a-server`）属于**实验孵化项目**，适合想结合类型安全图 `Agent<I, O>` 的团队提前评估，暂不建议直接当作长期稳定契约。

---

## 一、背景与问题：为什么进程内多 Agent 不够用？

对有 Spring Boot 微服务经验的 Java 开发者来说，把“多 Agent”拆成跨服务调用其实很好理解——本质上和当年从“单体应用里的 Service 调用”走向“微服务间 RPC/HTTP 协作”是一回事，只是多 Agent 场景多出了大模型特有的约束：

假设你的公司有两个系统：
1. **客服协调 Agent（Spring Boot 服务 A）**：面向终端用户受理售后、退换货和账单咨询；
2. **物流异常诊断 Agent（独立微服务 B，甚至可能由另一团队用 Python 或 Kotlin 维护）**：内部接了物流轨迹库、承运商回调日志和赔付规则知识库，并且只允许在自己的安全域内运行。

如果不用标准协议，你可能会想到三种传统做法，但各自都有明显瓶颈：

| 协作方式 | 核心机制 | 跨服务/跨团队痛点 |
| --- | --- | --- |
| **进程内 `TaskTool`（Subagent）** | 在同一 JVM 内启动独立 `ChatClient` | 必须共享代码仓库和工具权限，无法把外团队独立部署的智能体接进来 |
| **手写 REST + Feign 接口** | 每个团队自定 `/api/ask`、轮询和状态码 | 接 N 个 Agent 要写 N 套适配代码；多轮追问、长任务中断恢复和流式事件格式全部不统一 |
| **直接把对方暴露成 MCP 工具** | 让主模型通过 MCP 调用对方 | **语义错位**：MCP 面向“短时、无状态的工具/资源调用”；而把一个子任务交给另一个完整 Agent 可能是长耗时、有状态、甚至会反问“请补充运单号”的多轮交互 |
| **A2A 协议 + `a2a-java-sdk`** | 统一 `AgentCard` 发现 + `Task` 生命周期 + JSON-RPC/REST/SSE 传输 | 对方作为**黑盒**对外提供服务，不暴露内部 Prompt、记忆和私有工具，跨语言、跨框架统一接入 |

记住一句话就够了：**MCP 解决“Agent 怎么安全调用工具和读取资源”，A2A 解决“一个 Agent 怎么发现并委托另一个黑盒 Agent 完成任务”。** 两者是互补关系，而不是二选一。

---

## 二、核心概念：给 Java 开发者拆解 Spring AI A2A 的 5 块积木

把 **Spring AI A2A** 和 **`a2a-java-sdk`** 放到 Spring Boot 里来看，整条链路其实由 5 个核心组件拼成：

```text
[调用方 Spring Boot（客服协调 Agent）]
  │
  │ 1. A2ACardResolver 请求 GET /.well-known/agent-card.json
  │    获取远端 Agent 的能力名片（AgentCard）与端点 URL
  ▼
[被调用方 Spring Boot（物流诊断 Agent）]
  ├─ spring-ai-a2a-server-autoconfigure 自动暴露：
  │    ├─ GET  /.well-known/agent-card.json  (返回 AgentCard Bean)
  │    └─ POST /a2a/ (或配置的接口路径，JSON-RPC 2.0 / SSE)
  │
  │ 2. 协调方通过 A2A Client.builder(agentCard) 发送消息
  │    （可包装成协调方 ChatClient 的一个 @Tool）
  ▼
[AgentExecutor / DefaultAgentExecutor]
  ├─ 从 RequestContext 提取用户输入（extractTextFromMessage）
  ├─ 交给本地 ChatClient + @Tool（查物流库 / 查承运商规则）
  └─ 通过 TaskUpdater / EventQueue 写回 Task 状态与 Artifact 结果
```

### 1. `AgentCard`：Agent 的“微服务注册名片”

在微服务里，服务注册中心靠元数据告诉调用方“我是谁、接口地址在哪”。在 A2A 里，这个角色叫 **`AgentCard`**，由服务端暴露在固定约定路径 **`/.well-known/agent-card.json`** 上。

对 Java 开发者来说，配置它就像写一个声明式的配置 Bean，核心字段包括：
- **身份与版本**：`name`、`description`、`version`；
- **接入端点（`supportedInterfaces`）**：声明支持什么传输协议（如 `JSONRPC`）以及具体调用 URL；
- **能力开关（`capabilities`）**：是否支持 SSE 流式输出（`streaming`）、推送通知等；
- **交互模态（`defaultInputModes` / `defaultOutputModes`）**：如 `"text"`；
- **技能列表（`skills` / `AgentSkill`）**：用自然语言和标签说明它擅长解决什么问题，方便协调方决定什么时候把任务委托给它。

### 2. `DefaultAgentExecutor`：A2A 请求与 Spring AI `ChatClient` 的适配器

A2A 协议层的请求带着协议信封（`RequestContext`、`Message`、`Part`、`Task`），而你的业务逻辑通常写在 Spring AI 的 `ChatClient` 和 `@Tool` 里。

`spring-ai-a2a-server-autoconfigure` 提供的 **`DefaultAgentExecutor`**（位于 `org.springaicommunity.a2a.server.executor`）就是中间的粘合剂：
- 它实现了 A2A SDK 的 `AgentExecutor` 接口；
- 它帮你在执行前处理好消息提取（提供 `DefaultAgentExecutor.extractTextFromMessage(...)` 静态辅助方法），并把你的 Lambda 返回结果自动封装为 A2A 的 `Artifact` / 任务完成事件返回给调用方。

### 3. `TaskUpdater` 与 `EventQueue`：需要精细控制任务状态时的底层抓手

如果你要做的不是“一问一答就结束”，而是**耗时 30 秒的异步任务、需要中间进度汇报、或者中途要支持客户端取消（`cancel`）与追问（`input-required`）**，`DefaultAgentExecutor` 的简单同步回调就不够用了。这时可以直接实现 A2A SDK 的 **`AgentExecutor`** 接口，在 `execute(RequestContext context, EventQueue eventQueue)` 里使用 **`TaskUpdater`**：
- `updater.submit()`：确认接收任务；
- `updater.startWork()`：标记任务进入执行中（`working`）；
- `updater.addArtifact(...)`：产出交付物片段；
- `updater.complete()` / `updater.cancel()`：显式结束或取消任务。

### 4. `A2ACardResolver` 与 `Client`：官方客户端发现与调用入口

在调用方（Client Agent）这一侧，官方 **`org.a2aproject.sdk:a2a-java-sdk-client`** 提供了两步标准流程：
1. **`A2ACardResolver`**：传入远端 Agent 的 `baseUrl`，自动拉取并反序列化 `AgentCard`；
2. **`Client.builder(agentCard)`**：根据名片上的传输协议（配合 `a2a-java-sdk-client-transport-jsonrpc`）构造客户端实例，注册事件消费回调（`ClientEvent` / `TaskUpdateEvent`），然后调用 `client.sendMessage(...)` 发起委托。

### 5. `ChatClient` `@Tool` 包装 vs 实验性 `A2ARemoteAgent`

拿到 A2A `Client` 后，怎么让协调方的 LLM 自主决定“什么时候调用远端 Agent”？Java 团队目前有两条清晰路径：
- **稳定工程路线**：在 Spring Boot 里把 A2A `Client` 封装成一个带 `@Tool` 注解的 Bean 方法（或 `ToolCallback`），注册进协调方的 `ChatClient`。主模型就像调用普通工具一样把子任务委派给远端 Agent；
- **前瞻图编排路线**：如果你在评估 Spring 官方实验仓库 `spring-projects-experimental/spring-ai-agent`，其中的 `spring-ai-agent-a2a-client` 提供了 **`A2ARemoteAgent`**，可以直接把远端 A2A 服务包装成本地类型安全的 `Agent<I, O>` 图节点，并支持把远端的 `input-required` 映射为本地的 `InteractionRequiredException`。

---

## 三、适用场景与不适用场景

引入跨网络 Agent 通信会立刻带来序列化、网络超时和分布式排障成本，动手前先看清边界：

| 场景类型 | 是否推荐使用 A2A + Spring AI | 原因与更合适的替代方案 |
| --- | --- | --- |
| **跨微服务/跨团队的智能体协作** | **非常适合** | 各个 Agent 独立发版、独立持有内部数据源与鉴权边界，通过 `AgentCard` 解耦 |
| **异构技术栈互通（Java 调 Python / Go Agent）** | **非常适合** | A2A 基于 JSON-RPC / HTTP / SSE 标准协议，调用方无需关心对端用 LangGraph 还是 ADK |
| **黑盒外包或 SaaS 专业智能体接入** | **非常适合** | 协议天生保护对端内部提示词和私有工具不泄露，只暴露输入输出契约与技能名片 |
| **同一 Spring Boot 内的代码分析/多角色分工** | **不推荐** | 进程内用 `TaskTool`（Subagent）或 `ChatClient` 编排即可，省掉一次网络序列化和连接管理 |
| **确定性的订单状态查询、扣减库存** | **不推荐** | 确定性业务逻辑直接写 REST/gRPC 接口或暴露为 `@Tool` / MCP 工具，更快、更便宜、结果可预测 |
| **高并发、百毫秒级实时链路** | **不推荐** | A2A 背后通常包含两端的模型推理，延迟是秒级甚至十秒级，不适合同步阻塞核心交易主路径 |

---

## 四、工程落地思路与代码示例

下面我们用一个完整且贴近生产的场景演示双服务协作：**服务端（`logistics-agent-server`）** 对外暴露“物流异常诊断 Agent”；**客户端（`support-orchestrator`）** 作为客服协调 Agent，在收到用户投诉后自动发现并委托物流 Agent 查因。

### 第一步：搭建 A2A 服务端（暴露 Spring AI Agent）

#### 1. 引入 Maven 依赖

在服务端项目的 `pom.xml` 中引入 Spring AI 基础模型 Starter 与 `spring-ai-a2a-server-autoconfigure`（`0.4.0` 会自动传递引入兼容的 A2A Java SDK）：

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
    <!-- 按你的模型供应商选择，例如 OpenAI / DeepSeek / Anthropic -->
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>
    <!-- Spring AI A2A 服务端自动装配 -->
    <dependency>
        <groupId>org.springaicommunity</groupId>
        <artifactId>spring-ai-a2a-server-autoconfigure</artifactId>
        <version>0.4.0</version>
    </dependency>
</dependencies>
```

#### 2. 配置 `application.yml`

```yaml
server:
  port: 8081
  servlet:
    # 建议用独立前缀隔离 A2A 协议端点与普通业务 API
    context-path: /a2a

spring:
  application:
    name: logistics-agent-server
  ai:
    a2a:
      server:
        enabled: true
    openai:
      api-key: ${OPENAI_API_KEY}
      chat:
        options:
          model: gpt-4o-mini
```

配置完成后，应用启动时会自动挂载：
- 名片发现端点：`http://localhost:8081/a2a/.well-known/agent-card.json`
- A2A 协议处理端点：对应 `supportedInterfaces` 中声明的服务地址

#### 3. 编写内部工具与 `AgentCard` / `AgentExecutor` Bean

注意一个工程好习惯：**远端调用方只能看到 `AgentCard` 描述，看不到这里的 `LogisticsTools` 实现细节**，从而实现“能力暴露、内部逻辑黑盒化”。

```java
package com.llcoding.logistics;

import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.stereotype.Component;

@Component
public class LogisticsTools {

    @Tool(description = "根据运单号查询最近物流节点和异常滞留原因（只读）")
    public String inspectShipmentAnomaly(
            @ToolParam(description = "运单号，例如 SF1234567890") String trackingNo) {
        // 教学示例：实际应查询物流轨迹库与异常诊断规则
        return "运单 %s 当前滞留在华东分拨中心超过 36 小时，异常原因：暴雨导致干线航班取消，预计顺延 24 小时。".formatted(trackingNo);
    }
}
```

接着配置 `AgentCard` 和 `DefaultAgentExecutor`：

```java
package com.llcoding.logistics;

import org.a2aproject.sdk.server.agentexecution.AgentExecutor;
import org.a2aproject.sdk.spec.AgentCapabilities;
import org.a2aproject.sdk.spec.AgentCard;
import org.a2aproject.sdk.spec.AgentInterface;
import org.a2aproject.sdk.spec.AgentSkill;
import org.springaicommunity.a2a.server.executor.DefaultAgentExecutor;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.util.List;

@Configuration
public class LogisticsA2AConfig {

    @Bean
    public AgentCard agentCard(
            @Value("${server.port:8081}") int port,
            @Value("${server.servlet.context-path:/a2a}") String contextPath) {
        String endpointUrl = "http://localhost:" + port + contextPath + "/";
        return AgentCard.builder()
                .name("Logistics Anomaly Agent")
                .description("负责排查运单滞留、丢件风险并给出物流侧处理建议")
                .version("1.0.0")
                .supportedInterfaces(List.of(new AgentInterface("JSONRPC", endpointUrl)))
                .capabilities(AgentCapabilities.builder().streaming(false).build())
                .defaultInputModes(List.of("text"))
                .defaultOutputModes(List.of("text"))
                .skills(List.of(
                        AgentSkill.builder()
                                .id("shipment_anomaly_diagnosis")
                                .name("物流异常诊断")
                                .description("根据运单号诊断滞留原因、预计延误时长与补救方案")
                                .tags(List.of("logistics", "shipment", "anomaly"))
                                .build()
                ))
                .build();
    }

    @Bean
    public AgentExecutor agentExecutor(ChatClient.Builder chatClientBuilder, LogisticsTools tools) {
        ChatClient chatClient = chatClientBuilder.clone()
                .defaultSystem("""
                        你是物流异常诊断专家。
                        必须先调用工具核实运单状态再给结论，不要编造物流节点。
                        回答请简洁、结构化，包含：当前状态、滞留原因、预计恢复时间。
                        """)
                .defaultTools(tools)
                .build();

        return new DefaultAgentExecutor(chatClient, (client, requestContext) -> {
            // 不同版本的 spring-ai-a2a 中 extractTextFromMessage 重载入参可能为
            // RequestContext 或 requestContext.getMessage()，请以当前锁定版本签名为准
            String userMessage = DefaultAgentExecutor.extractTextFromMessage(requestContext.getMessage());
            return client.prompt()
                    .user(userMessage)
                    .call()
                    .content();
        });
    }
}
```

> **什么时候不要用 `DefaultAgentExecutor`？**  
> 如果你的远端任务动辄跑 1~2 分钟，或者需要在执行中途取消、上报中间进度，建议直接实现 `AgentExecutor` 接口，用 `TaskUpdater` + `EventQueue` 手动管理 `submit()` -> `startWork()` -> `addArtifact(...)` -> `complete()` / `cancel()` 生命周期（并把 `AgentCapabilities.streaming` 打开）。

#### 4. 启动后先验证名片发现端点

```bash
curl -s http://localhost:8081/a2a/.well-known/agent-card.json
```

确认返回的 JSON 中 `name`、`skills` 与 `supportedInterfaces` 里的 URL 都正确指向可达地址。

---

### 第二步：搭建 A2A 调用方（将远端 Agent 接进协调方 `ChatClient`）

现在换到**客服协调 Agent（服务 A，端口 `8080`）**。它本身不连物流数据库，而是通过 **`a2a-java-sdk-client`** 发现并调用服务 B。

#### 1. 引入客户端 SDK 依赖

```xml
<dependencies>
    <dependency>
        <groupId>org.a2aproject.sdk</groupId>
        <artifactId>a2a-java-sdk-client</artifactId>
        <version>1.4.0.Final</version>
    </dependency>
    <dependency>
        <groupId>org.a2aproject.sdk</groupId>
        <artifactId>a2a-java-sdk-client-transport-jsonrpc</artifactId>
        <version>1.4.0.Final</version>
    </dependency>
</dependencies>
```

#### 2. 封装受控的 A2A 客户端服务

在生产代码里，**千万不要每次用户提问都直接无超时、无鉴权地去连一个未知 URL**。更稳妥的做法是：
1. 由配置中心/白名单指定允许连接的远端 Agent Base URL；
2. 封装一个带超时等待和事件收集的委托方法；
3. 把它作为协调方 `ChatClient` 的一个受控 `@Tool` 暴露给主模型。

```java
package com.llcoding.support;

import org.a2aproject.sdk.A2A;
import org.a2aproject.sdk.client.A2ACardResolver;
import org.a2aproject.sdk.client.Client;
import org.a2aproject.sdk.client.ClientConfig;
import org.a2aproject.sdk.client.transport.jsonrpc.JSONRPCTransport;
import org.a2aproject.sdk.client.transport.jsonrpc.JSONRPCTransportConfig;
import org.a2aproject.sdk.model.AgentCard;
import org.a2aproject.sdk.model.Artifact;
import org.a2aproject.sdk.model.Message;
import org.a2aproject.sdk.model.Part;
import org.a2aproject.sdk.model.TextPart;
import org.a2aproject.sdk.model.event.ClientEvent;
import org.a2aproject.sdk.model.event.TaskUpdateEvent;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.BiConsumer;

@Service
public class RemoteLogisticsDelegateTool {

    private final String logisticsAgentBaseUrl;

    public RemoteLogisticsDelegateTool(
            @Value("${app.a2a.logistics-url:http://localhost:8081/a2a}") String logisticsAgentBaseUrl) {
        this.logisticsAgentBaseUrl = logisticsAgentBaseUrl;
    }

    @Tool(description = "将物流异常核查子任务委托给独立的物流诊断 A2A Agent 处理")
    public String delegateToLogisticsAgent(
            @ToolParam(description = "需要排查的清晰任务描述，必须包含运单号与用户诉求") String taskDescription) {
        try {
            // 1. 拉取并校验远端 AgentCard（生产环境建议缓存并校验域名/签名白名单）
            AgentCard agentCard = A2ACardResolver.builder()
                    .baseUrl(logisticsAgentBaseUrl)
                    .build()
                    .getAgentCard();

            CompletableFuture<String> resultFuture = new CompletableFuture<>();
            StringBuilder collectedText = new StringBuilder();

            // 2. 注册事件消费回调，收集任务产物与终态
            List<BiConsumer<ClientEvent, AgentCard>> consumers = List.of((event, card) -> {
                if (event instanceof TaskUpdateEvent updateEvent) {
                    var task = updateEvent.getTask();
                    if (task.artifacts() != null) {
                        for (Artifact artifact : task.artifacts()) {
                            for (Part<?> part : artifact.parts()) {
                                if (part instanceof TextPart textPart) {
                                    collectedText.append(textPart.text());
                                }
                            }
                        }
                    }
                    String state = String.valueOf(task.status().state());
                    if ("COMPLETED".equalsIgnoreCase(state)) {
                        resultFuture.complete(collectedText.toString());
                    } else if ("FAILED".equalsIgnoreCase(state) || "CANCELED".equalsIgnoreCase(state)) {
                        resultFuture.completeExceptionally(
                                new IllegalStateException("远端 A2A 任务未成功结束，状态: " + state));
                    }
                }
            });

            // 3. 构造 A2A Client 并发送委托消息
            Client client = Client.builder(agentCard)
                    .withTransport(JSONRPCTransport.class, new JSONRPCTransportConfig())
                    .addConsumers(consumers)
                    .clientConfig(new ClientConfig.Builder()
                            .setAcceptedOutputModes(List.of("text"))
                            .build())
                    .build();

            Message message = A2A.toUserMessage(taskDescription);
            client.sendMessage(message);

            // 4. 必须设置明确超时，避免远端 Agent 卡死拖垮协调方线程
            return resultFuture.get(15, TimeUnit.SECONDS);
        } catch (Exception ex) {
            return "委托物流诊断 Agent 失败，请告知用户稍后重试或转人工跟进。原因：" + ex.getMessage();
        }
    }
}
```

最后在协调方的 Controller 里把 `RemoteLogisticsDelegateTool` 挂进 `ChatClient`：

```java
@RestController
@RequestMapping("/api/support")
public class SupportCoordinatorController {

    private final ChatClient coordinatorClient;

    public SupportCoordinatorController(
            ChatClient.Builder builder,
            RemoteLogisticsDelegateTool logisticsTool) {
        this.coordinatorClient = builder
                .defaultSystem("你是售后客服协调 Agent。遇到物流异常核查时，委托给物流诊断工具；最终用礼貌、清晰的中文答复用户。")
                .defaultTools(logisticsTool)
                .build();
    }

    @PostMapping("/ask")
    public String ask(@RequestBody String question) {
        return coordinatorClient.prompt()
                .user(question)
                .call()
                .content();
    }
}
```

> **关于实验路线 `A2ARemoteAgent` 的提示**：如果你用的是 `spring-projects-experimental/spring-ai-agent`，则无需手写上面 `A2ACardResolver` + `Client.builder` 的胶水代码，可以直接通过 `A2ARemoteAgent.builder(agentCard).outputConverter(...).build()` 把远端 Agent 变成图中的一个 `Agent<I, O>` 节点。但请记住它目前仍属孵化模块，生产项目优先采用“标准 SDK + 受控封装”更稳妥。

---

## 五、小白最容易踩的 6 个坑

| 常见坑 | 典型报错或故障表现 | 正确工程做法 |
| --- | --- | --- |
| **1. 混用旧坐标 `io.github.a2asdk` 与新坐标 `org.a2aproject.sdk`** | 照着早期博客写 `AgentCard.builder().url(...)` 编译不通过，或类找不到 | 统一对齐 `spring-ai-a2a` `0.4.0` 对应的 `org.a2aproject.sdk`（v1.x），使用 `supportedInterfaces` + `AgentInterface` |
| **2. `AgentCard` 里的 URL 与 `context-path` 对不上** | 能拉到 `agent-card.json`，一发消息就 `404` | 确保 `AgentInterface` 的 URL 完整包含协议、域名、端口和 `server.servlet.context-path`；反向代理场景下应从外部网关域名配置读取，不要硬编码 `localhost` |
| **3. 忘记设置等待超时与失败兜底** | 远端 Agent 多轮工具调用卡住或挂掉，调用方 HTTP 线程被一直挂死 | 客户端等待远端结果必须带 `CompletableFuture.get(timeout, ...)` 或异步 Task 模式，失败时返回清晰降级信息 |
| **4. 盲目拉取用户输入的任意 URL 作为 `AgentCard`** | 攻击者传入内网地址探测服务（SSRF），或在远端名片 `description` 里塞入 Prompt 注入 | 只允许连接白名单注册的远端 Agent，消费卡片和结果时按不可信外部数据处理（详见 [AI Agent A2A 卡片信任入门](/articles/ai-agent-a2a-agent-card-trust-for-java-beginners)） |
| **5. 忽略跨服务身份委托与权限隔离** | 客服 Agent 帮用户 A 委托任务，远端物流 Agent 却用超级账号查到了用户 B 的运单 | 每次跨域委托必须透传并校验调用方 Token 与用户/租户上下文，详见 [A2A 任务访问授权入门](/articles/ai-agent-a2a-task-ownership-authorization-for-java-beginners) |
| **6. 把所有小功能都拆成 A2A 微服务** | 原本 1 次工具调用 300ms 搞定，拆成 A2A 后变成“模型 A 推理 + 网络 + 模型 B 推理 + 网络”，延迟翻倍、成本翻倍 | **进程内优先用 `@Tool` 或 `TaskTool`，只有确实需要跨进程/跨团队/跨技术栈边界时才上 A2A** |

---

## 六、生产落地实践建议

1. **先跑通单向黑盒委托，再考虑流式与多轮 `input-required`**：第一阶段先用 `streaming = false` + 超时控制把端到端链路跑稳；等需要长耗时反馈时，再升级成 `AgentExecutor` + `TaskUpdater` + SSE 流式推送与 `input-required` 恢复（可延伸阅读 [A2A 补充输入恢复入门](/articles/ai-agent-a2a-input-required-resume-for-java-beginners)）。
2. **给 `AgentCard` 建立缓存与版本策略**：不要每次用户请求都重新请求一遍 `/.well-known/agent-card.json`，可以按较短 TTL（例如 1~5 分钟）缓存名片，既减少额外 RTT，也能在远端升级技能时及时感知。
3. **打通跨服务链路追踪**：在协调方发送 A2A HTTP/JSON-RPC 请求时透传 OpenTelemetry `traceparent` 与业务 `conversationId` / `taskId`，否则一次用户投诉跨两个 Agent 服务后排查日志会断链。
4. **明确取消语义**：如果你在客户端实现了取消逻辑，务必知道 [A2A 任务取消成功不等于远端副作用已经自动回滚](/articles/ai-agent-a2a-task-cancellation-for-java-beginners)，涉及写入操作仍需业务幂等键或补偿机制。

---

## 七、总结

- **定位清晰**：A2A 不是用来替代 Spring AI `@Tool` 或 MCP 的，而是专门用来解决**跨进程、跨团队、跨技术栈 Agent 之间标准互操作**的协议。
- **服务端接入极简**：通过 `spring-ai-a2a-server-autoconfigure`（`0.4.0`），只需要声明 `AgentCard` 和 `DefaultAgentExecutor` 两个 Bean，就能把现有的 Spring AI `ChatClient` 暴露成标准 A2A 服务，并自动提供 `/.well-known/agent-card.json` 发现端点。
- **客户端受控调用**：通过 `org.a2aproject.sdk:a2a-java-sdk-client` 的 `A2ACardResolver` 与 `Client.builder(agentCard)`，可以先把远端发现、事件收集和超时控制封装成一个受控 `@Tool`，再交给主协调器 `ChatClient` 调度。
- **工程克制原则**：单进程能解决的问题别硬拆成跨网 A2A；一旦跨网，务必补齐 **域名白名单、身份权限透传、超时熔断与链路追踪** 四件套。

---

## 八、参考资料

- [spring-ai-community/spring-ai-a2a 官方 GitHub 仓库](https://github.com/spring-ai-community/spring-ai-a2a)
- [a2aproject/a2a-java 官方 Java SDK 仓库](https://github.com/a2aproject/a2a-java)
- [A2A Java SDK 官方文档](https://a2aproject.github.io/a2a-java/)
- [Agent2Agent (A2A) Protocol 官方规范](https://a2a-protocol.org/)
- [Spring 官方博客：Spring AI Agentic Patterns (Part 5): Building Interoperable Agents with the Agent2Agent (A2A) Protocol（2026-01-29）](https://spring.io/blog/2026/01/29/spring-ai-agentic-patterns-part-5-building-interoperable-agents-with-the-agent2agent-a2a-protocol)
- [Spring 官方博客：Spring AI Agent meets A2A: calling and exposing agents across the network（2026-12-17）](https://spring.io/blog/2026/12/17/spring-ai-agent-meets-a2a-calling-and-exposing-agents-across-the-network)
- [Spring AI 官方参考文档](https://docs.spring.io/spring-ai/reference/)
