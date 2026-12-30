---
title: Gemini Interactions API + Spring Boot 入门：用服务端状态、后台长任务与 Deep Research 构建新一代 Java AI 接口
description: 面向有 Java 与 Spring Boot 基础的开发者，系统拆解 Google Gemini Interactions API（2026 年 6 月 GA）的核心设计、与传统 generateContent 及 Spring AI ChatClient 的定位边界：如何用 com.google.genai:google-genai 2.x 实现服务端多轮状态串联（previousInteractionId）、结构化步骤流（steps）、多轮工具调用、background=true 后台异步长任务、lastEventId 断点续流以及 Deep Research 托管 Agent 编排，并给出 Spring Boot 分层集成示例与常见避坑清单。
date: 2026-12-29
tags:
  - Gemini
  - Interactions API
  - Google GenAI
  - Spring Boot
  - Spring AI
  - Java
  - Deep Research
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L2-实战
articleType: practice
---

# Gemini Interactions API + Spring Boot 入门：用服务端状态、后台长任务与 Deep Research 构建新一代 Java AI 接口

如果你之前在 Java 或 Spring Boot 项目里接过 Gemini，或者刚看过本站的 [Spring AI + Google GenAI 工程化入门](/articles/spring-ai-google-genai-gemini-engineering-for-beginners)，你对标准套路一定很熟悉：组好提示词和历史消息，调用一次 `generateContent`（或者通过 Spring AI 的 `ChatClient`），拿到文本或结构化输出就结束。

这套做法在普通问答里完全没问题。但进入 2026 年下半年后，只要你的业务开始涉及**复杂多轮推理、服务端工具串联、动辄数分钟的深度研究（Deep Research），或者多步骤异步 Agent 任务**，旧的 `generateContent` 心智模型很快就会显得吃力：

- **每次多轮对话都要客户端全量重传历史**：不仅请求体越来越大，还很容易在截断或拼接时把思考签名（Thought Signature）与工具轨迹弄丢，进而拉低服务端缓存命中率；
- **超过 60 秒的长任务一断连就全功尽弃**：普通 HTTP 请求在代理层或负载均衡处通常 60 秒左右就会超时，长推理、长解码或研究型 Agent 很难靠单次同步请求扛住；
- **模型接口和托管 Agent 接口两张皮**：调 Gemini 模型是一套请求格式，调 Deep Research 或托管 Agent 又要另学一套异步作业接口，前端与后端的状态模型很难统一。

为了解决这些问题，Google 推出了全新的 **Interactions API**——已于 **2026 年 6 月正式进入 GA（Generally Available）阶段**，官方明确将其作为所有新项目的**推荐首选接口**；而传统的 `generateContent` 虽然依然受支持，但已归类为**遗留（legacy）接口**，未来超越主线模型的新能力与新 Agent 工具都会优先在 Interactions API 上发布。

> **版本与边界说明**：本文依据截至 **2026 年 12 月** 可核对的 Google Gemini API 官方文档（`ai.google.dev/gemini-api/docs`）、`googleapis/java-genai` 仓库示例及 Spring AI 2.x 生态现状编写：
> 1. **Java SDK 版本基线**：官方统一 Java SDK 为 `com.google.genai:google-genai`（截至 2026 年 12 月 Maven Central 最新版本线已演进至 `2.12.0`）。建议**至少使用 2.x 最新版本**——因为 Google 在 2026 年 5 月对 Interactions API 做了不兼容升级（已于 2026 年 6 月 8 日下线旧版 `outputs` 结构，全面切换为 `steps` 结构）。
> 2. **端点版本与 Vertex AI 边界**：`google-genai` 2.0.0 起，Gemini Developer API 默认端点已从 `v1beta` 切换为 `v1`，但 Interactions API 与部分预览能力（如 `deep-research-preview-04-2026`）在官方 Java 示例中通常显式指定 **`apiVersion("v1beta")`**；同时官方 Java SDK 示例代码仍明确提示 **Vertex AI（Gemini Enterprise）暂未全面开放 Interactions API**，生产接入前需确认当前项目使用的是 Gemini Developer API（AI Studio `GOOGLE_API_KEY`）还是 Vertex AI。
> 3. **与 Spring AI `ChatClient` 的关系**：Spring AI 2.x 的 `spring-ai-starter-model-google-genai` 底层已引入 `com.google.genai:google-genai`，但其 `ChatClient` / `ChatModel` 抽象目前面向跨供应商统一对话模型（底层走 `generateContent`）。当你需要服务端 `previousInteractionId`、`background=true` 长任务、断点续流（`lastEventId`）或 Deep Research 托管 Agent 时，应在 Spring Boot 中直接封装并注入专门配置为 `v1beta` 的 `com.google.genai.Client`，与 `ChatClient` 分工协作。

---

## 一、背景与问题：为什么有了 `generateContent` 和 `ChatClient`，还要了解 Interactions API？

对于习惯了 Spring MVC + `RestClient` / `ChatClient` 的 Java 工程师来说，理解 Interactions API 最好的方式，是把它和本站之前介绍过的 [OpenAI Responses API 入门](/articles/openai-responses-api-for-java-beginners) 放在同一个坐标轴上看：

AI 应用正在从**“无状态的单次文本补全”**走向**“有状态、可观测、可中断恢复的多步交互”**。

```text
传统 generateContent 思路（客户端背全量状态）：
  Turn 1: 客户端传 [Prompt 1]                    -> 模型返回 [Answer 1]
  Turn 2: 客户端传 [Prompt 1, Answer 1, Prompt 2] -> 模型返回 [Answer 2]
  长任务: 请求卡住 > 60s -> Nginx / 客户端 ReadTimeout -> 只能重头再来

Interactions API 思路（围绕 Interaction 会话资源建模）：
  Turn 1: 客户端创建 Interaction #1 (input)            -> 服务端持久化并返回 id_1 + steps
  Turn 2: 客户端创建 Interaction #2 (previousInteractionId = id_1, input)
          -> 服务端自动衔接上下文，更易命中 Implicit Caching 降本提速
  长任务: background = true -> 立刻返回 id_long (status = IN_PROGRESS)
          -> 客户端轮询 get(id_long) 或带 lastEventId 做 SSE 断线重连
```

从工程视角看，Interactions API 解决了三类在 Spring Boot 项目里最常见的痛点：

| 工程痛点 | 传统 `generateContent` 的局限 | Interactions API 的原生产物 |
| --- | --- | --- |
| **多轮状态与思考链回传** | 需要业务侧自己拼完整 `List<Content>`，极易漏掉思考签名或工具步骤，破坏缓存前缀 | 通过 `previousInteractionId` 串联服务端状态；单轮内部轨迹用有序 `steps` 清晰表达 |
| **长耗时任务超时** | 同步 HTTP 连接易在 60 秒上下超时，模型算了一半的成本全部浪费 | `background(true)` 立即返回 `Interaction` ID，支持状态轮询、取消（`cancel`）与 SSE 续传（`lastEventId`） |
| **模型与托管 Agent 割裂** | 调普通模型、调代码/研究 Agent 各自为政，重试与可观测逻辑难以统一 | 同一套 `client.interactions.create(...)` 原语：传 `model(...)` 调模型，传 `agent(...)` 调托管 Agent，甚至能用 `previousInteractionId` 混搭串联 |

---

## 二、核心概念：5 分钟看懂 Interactions API 的 5 个关键积木

小白读官方文档时最容易被一堆新类名绕晕。其实在 Java SDK 里，你只需要先记住下面 5 个核心概念，就能看懂 90% 的代码。

### 1. `Interaction` 资源与 `steps` 执行轨迹

在 Interactions API 里，每一次调用 `client.interactions.create(...)` 都会生成一个 **`Interaction`** 资源对象。你可以把它想象成数据库里的一条**“任务执行记录”**，里面记录了：

- `id()`：这次交互的全局唯一 ID；
- `status()`：当前生命周期状态，典型值包括 `IN_PROGRESS`（执行中）、`REQUIRES_ACTION`（暂停，等待客户端传回工具结果或补充输入）、`COMPLETED`（完成）、`FAILED`（失败）、`CANCELLED`（已取消）；
- `steps()`：按时间顺序排列的**执行步骤列表（`List<Step>`）**。

`steps()` 是 2026 年 5 月升级后的核心结构，常见步骤类型在 Java SDK 中对应不同的子类（可通过 `instanceof` 分发处理）：

- `UserInputStep`：用户输入（在 `interactions.get` 查询存储记录时包含）；
- `ModelOutputStep`：模型最终输出的内容块（如 `TextContent` 等）；
- `FunctionCallStep`：模型请求你本地 Java 服务执行某个业务函数（包含 `id()`、`name()`、`arguments()`）；
- `FunctionResultStep`：你本地执行完函数后，回传给模型的工具结果（通过 `callId(...)` 关联到对应 `FunctionCallStep`）；
- 服务端内置工具步骤（如 `google_search_call` / `google_search_result`）以及思考过程步骤（`thought`）。

### 2. `previousInteractionId` 服务端状态与“作用域隔离”

多轮对话时，你不需要把前面 10 轮聊天记录重新组装成大 JSON 塞进 `input`。只需在下一轮请求里加上：

```java
.previousInteractionId(lastInteractionId)
```

服务端会自动沿着交互链找回历史输入输出和推理轨迹，同时显著提升 **Implicit Caching（隐式上下文缓存）** 的命中率，从而降低多轮 Token 费用和首字延迟。

> **初学者最容易理解错的一点（必记！）**：
> `previousInteractionId` **只继承对话历史（输入与输出），不会继承运行参数！**
> 像 **`tools`（工具定义）、`systemInstruction`（系统提示词）、`generationConfig`（如 `thinkingLevel`、`temperature`）** 都属于 **Interaction-scoped（单次交互作用域）**——也就是说，如果第 2 轮你依然需要工具或人设约束，必须在第 2 轮请求里**重新传入**它们。

### 3. `store` 数据保留策略与无状态模式

默认情况下，Interactions API 会开启 `store = true`，以便支持 `previousInteractionId`、`background = true` 和 AI Studio 控制台里的日志追踪（[Logs 页面](https://aistudio.google.com/logs)）：

- **付费层（Paid Tier）**：默认保留 **55 天**（可在 AI Studio 日志设置中调整为 7、14、28 或 55 天）；
- **免费层（Free Tier）**：保留 **1 天**。

如果业务有严格的数据零留存要求，可以在请求中显式设置 **`.store(false)`** 切换为无状态模式（由客户端自己维护并回传完整 `List<Step>` 历史）。但要清楚一个硬约束：**`store=false` 与 `background=true` 互斥，且无法在后续轮次引用 `previousInteractionId`**——如果强行把 `background(true)` 和 `store(false)` 写在一起，接口会直接返回 `400` 错误。此外，即使开启了 `store=true`，事后也可以调用 `client.interactions.delete(id)` 主动清理记录。

### 4. `background(true)` 后台异步执行与 `lastEventId` 断点续流

对于超过几十秒的复杂推理、长输出（如 Gemini 4 系列支持突破 65,536 tokens 的 Long Decode 场景，最大输出可扩展至 `1,048,576` tokens）或托管 Agent 任务，把请求设为 `.background(true)` 后：

1. `create` 调用会立刻返回，给你一个 `interactionId`；
2. 后端服务可以用两种方式拿结果：
   - **定时轮询**：调用 `client.interactions.get(GetInteractionByIdRequest)` 检查 `status()`；
   - **可恢复 SSE 流**：调用 `get` 时传 `.stream(true)`，并记录每条 `StepDelta` 上的 `eventId()`；一旦网络抖动断流，重连时带上 `.lastEventId(lastEventId)`，即可从断点继续接收增量事件，不用从头再来。

### 5. 单一接口统一“模型”与“托管 Agent”

在 `create(...)` 时，Interactions API 使用同一套请求-状态模型支持两类调用对象：

- **`CreateModelInteraction`（直接调模型）**：指定 `.model(...)`，如 `gemini-4-hydrogen`、`gemini-4-neon`、`gemini-4-carbon`、`gemini-4-argon`、`gemini-3.8-flash`、`gemini-3.6-flash` 等；
- **`CreateAgentInteraction`（调用托管 Agent）**：指定 `.agent(...)`，例如：
  - **Deep Research Agent**：`deep-research-preview-04-2026`（兼顾速度与流式展示）与 `deep-research-max-preview-04-2026`（面向高深度竞品与尽调分析）；注：早期 2025 年 12 月版本 `deep-research-pro-preview-12-2025` 已于 2026 年 10 月标记弃用并计划下线，新项目不要再使用旧 ID；
  - **Antigravity Managed Agent**：`antigravity-preview-09-2026` 等沙箱执行型托管 Agent。

更实用的是**混搭（Mixing Interactions）**：你可以先用 Deep Research Agent 在后台跑 3 分钟收集行业资料并生成报告（得到 `id_1`），随后再用一个轻量级模型（如 `gemini-3.8-flash`）带上 `previousInteractionId(id_1)` 在几秒内将其改写成内部周报或 JSON 摘要。

---

## 三、适用场景、不适用场景与 Spring AI 选型边界

在 Spring Boot 团队里，千万不要因为官方说 Interactions API 是“新推荐接口”，就一把梭把现有 Spring AI `ChatClient` 全删掉。两者解决的问题层次不同：

| 对比维度 | Spring AI `ChatClient`（底层走 `generateContent`） | Google GenAI Java SDK `client.interactions` |
| --- | --- | --- |
| **核心优势** | 与 Spring 生态深度绑定（`Advisor`、本地 RAG `VectorStore`、可移植切换 OpenAI/Anthropic/DeepSeek/Ollama） | 原生释放 Gemini 最新能力：服务端 `previousInteractionId`、`background=true`、断点续流、`Deep Research` 托管 Agent |
| **部署兼容性** | 同时完美支持 Gemini Developer API 与 GCP Vertex AI | 截至 2026 年 12 月官方文档与示例，**主面向 Gemini Developer API（`v1beta`），Vertex AI 暂未全面支持** |
| **隐私与留存控制** | 默认无服务端会话存储（聊天记录存在你自己的 `ChatMemory` / `Session` 数据库） | 默认 `store=true`（付费层 55 天），需显式 `store(false)` 或 `delete(id)` 控制留存 |
| **批处理与显式缓存** | 支持 `generateContent` 生态的 Explicit Caching 与 Batch API | **暂不支持 Batch API 与 Explicit Caching**（改由 `previousInteractionId` 配合 Implicit Caching 降本） |
| **适用业务** | 常规企业知识库问答（RAG）、多模型路由、本地库表 Tool Calling、需无缝跨云切换的项目 | 需要服务端长期会话缓存、数分钟级深度研究报告、异步长推理任务、前后端基于 `lastEventId` 断线续传的 Gemini 原生应用 |

**一句话选型口诀**：

- **跨厂商可移植 + 常规对话/RAG** -> 继续用 **Spring AI `ChatClient`**；
- **重度使用 Gemini 原生后台长任务、Deep Research 或服务端会话状态** -> 在 Spring Boot 中引入 **`com.google.genai.Client`（`v1beta`）** 专门承接，与 `ChatClient` 各司其职。

---

## 四、工程落地思路：在 Spring Boot 项目中分层接入

假设我们要为内部产品团队搭建一个**“竞品与技术情报异步研报助手”**：
1. 用户提交一个调研主题，接口 1 秒内返回任务受理单号；
2. 后端通过 Interactions API 启动后台任务（普通长分析用 `gemini-4-hydrogen`，深度联网调研用 `deep-research-preview-04-2026`）；
3. 任务运行期间前端可以订阅进度流（断线可携带 `lastEventId` 恢复），也可以手动取消；
4. 研报生成后，用户还能基于这份结果继续追问（通过 `previousInteractionId` 串联，不再重复传几万字研报全文）。

推荐的分层架构如下：

```text
[前端 / 网关]
   │  POST /api/research (提交任务)
   │  GET  /api/research/{taskId}/stream (SSE 订阅，支持断线恢复)
   │  POST /api/research/{taskId}/follow-up (基于上一轮继续追问)
   ▼
[Spring MVC Controller]  <── 校验租户与任务归属（别把 interactionId 裸露给外部无鉴权遍历）
   ▼
[ResearchOrchestratorService]
   ├── 本地任务表（保存 taskId <-> interactionId、status、userId）
   ├── 定时/异步状态同步与取消控制（client.interactions.get / cancel）
   └── Spring AI ChatClient（可选：用于站内 RAG 补充、敏感词审核或低成本格式化）
   ▼
[GeminiInteractionsGateway]  <── 封装配置为 v1beta 的 com.google.genai.Client
   ▼
[Google Gemini Interactions API (/v1beta/interactions)]
```

这里有一个很关键的工程细节：**业务系统必须维护自己的 `taskId -> interactionId` 映射和租户归属校验**。就像之前我们在 [AI Agent 会话越权防护入门](/articles/ai-agent-conversation-ownership-authorization-for-java-beginners) 里强调的那样，千万不要把原始 `interactionId` 直接当作鉴权凭据，否则一旦 ID 泄露，其他用户就可能通过你的查询接口读到别人的研究报告。

---

## 五、代码与配置示例（Maven + Spring Boot + Java 21）

下面给出一套可直接参考落地的 Maven 依赖、配置类与 4 个核心业务能力实现。所有 `com.google.genai` 的类路径与调用方式均对照官方 `googleapis/java-genai` 2.x 示例核验。

### 1. Maven 依赖（`pom.xml`）

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>

    <!-- Google GenAI 官方 Java SDK（使用 2.x 最新版以兼容 steps Schema） -->
    <dependency>
        <groupId>com.google.genai</groupId>
        <artifactId>google-genai</artifactId>
        <version>2.12.0</version>
    </dependency>
</dependencies>
```

> **提示**：如果你的项目同时引入了 `spring-ai-starter-model-google-genai`，Maven BOM 会自动带入传递依赖的 `com.google.genai:google-genai`。请在 `pom.xml` 或依赖树中确认其版本处于 `2.x`（如 `2.7.0+`），避免旧版本残留导致 `steps` 反序列化失败。

### 2. 配置 `application.yml` 与专属 `v1beta` `Client` Bean

```yaml
gemini:
  interactions:
    api-key: ${GOOGLE_API_KEY}
    api-version: v1beta
    default-model: gemini-4-hydrogen
    deep-research-agent: deep-research-preview-04-2026
```

在 Spring `@Configuration` 中显式构建一个面向 Interactions API 的 `Client` Bean（**关键点**：显式传入 `apiVersion("v1beta")`，并在启动或注入时防呆校验不是 `vertexAI()` 模式）：

```java
package com.llcode.demo.gemini.config;

import com.google.genai.Client;
import com.google.genai.types.HttpOptions;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class GeminiInteractionsConfig {

    @Bean("interactionsGenAiClient")
    public Client interactionsGenAiClient(
            @Value("${gemini.interactions.api-key}") String apiKey,
            @Value("${gemini.interactions.api-version:v1beta}") String apiVersion) {

        Client client = Client.builder()
                .apiKey(apiKey)
                .httpOptions(HttpOptions.builder().apiVersion(apiVersion).build())
                .build();

        if (client.vertexAI()) {
            throw new IllegalStateException(
                    "Interactions API 当前示例仅面向 Gemini Developer API，暂不支持直接以 Vertex AI 模式初始化");
        }
        return client;
    }
}
```

> **为什么单独命名 `@Qualifier("interactionsGenAiClient")`？**
> 因为如果你项目里还用了 Spring AI，Spring AI 可能会自动装配一个默认走 `v1`（或 Vertex AI）的 `Client` Bean。通过独立限定名隔离，既不破坏 Spring AI `ChatClient` 的默认行为，又能确保 Interactions API 稳稳走通 `v1beta`。

### 3. 场景一：服务端有状态多轮对话（`previousInteractionId` + `steps` 解析）

```java
package com.llcode.demo.gemini.service;

import com.google.genai.Client;
import com.google.genai.gaos.models.interactions.Content;
import com.google.genai.gaos.models.interactions.CreateModelInteraction;
import com.google.genai.gaos.models.interactions.Interaction;
import com.google.genai.gaos.models.interactions.InteractionsInput;
import com.google.genai.gaos.models.interactions.Model;
import com.google.genai.gaos.models.interactions.ModelOutputStep;
import com.google.genai.gaos.models.interactions.Step;
import com.google.genai.gaos.models.interactions.TextContent;
import com.google.genai.gaos.models.operations.CreateInteractionRequestBody;
import com.google.genai.gaos.models.operations.CreateInteractionResponse;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

@Service
public class StatefulInteractionService {

    private final Client client;
    private final String defaultModel;

    public StatefulInteractionService(
            @Qualifier("interactionsGenAiClient") Client client,
            @Value("${gemini.interactions.default-model:gemini-4-hydrogen}") String defaultModel) {
        this.client = client;
        this.defaultModel = defaultModel;
    }

    public TurnResult chat(String userPrompt, String previousInteractionId, String systemPrompt) {
        CreateModelInteraction.Builder builder = CreateModelInteraction.builder()
                .model(Model.of(defaultModel))
                .input(InteractionsInput.of(userPrompt))
                // 注意：systemInstruction / tools / generationConfig 均为单轮作用域，每轮需显式传入
                .systemInstruction(systemPrompt)
                .store(true);

        if (previousInteractionId != null && !previousInteractionId.isBlank()) {
            builder.previousInteractionId(previousInteractionId);
        }

        CreateInteractionResponse response = client.interactions.create(
                CreateInteractionRequestBody.of(builder.build()));

        Interaction interaction = response.interaction()
                .orElseThrow(() -> new IllegalStateException("Gemini Interactions API 未返回 Interaction 对象"));

        String interactionId = interaction.id()
                .orElseThrow(() -> new IllegalStateException("Interaction ID 为空"));

        return new TurnResult(interactionId, extractText(interaction));
    }

    private String extractText(Interaction interaction) {
        if (interaction.steps().isEmpty()) {
            return "";
        }
        StringBuilder sb = new StringBuilder();
        for (Step step : interaction.steps().get()) {
            if (step instanceof ModelOutputStep outputStep && outputStep.content().isPresent()) {
                for (Content content : outputStep.content().get()) {
                    if (content instanceof TextContent textContent) {
                        textContent.text().ifPresent(sb::append);
                    }
                }
            }
        }
        return sb.toString();
    }

    public record TurnResult(String interactionId, String reply) {}
}
```

### 4. 场景二：多轮 Function Calling（`FunctionCallStep` -> `FunctionResultStep`）

在 Interactions API 里，模型不会直接替你执行本地 Java 方法，而是返回一个 `FunctionCallStep`（对应交互状态往往变为 `REQUIRES_ACTION`）。你执行完本地业务逻辑后，只需构造一个 `FunctionResultStep` 并带上 `previousInteractionId` 回传，就能接续上一轮推理：

```java
// 1. 定义工具（以查询内部订单状态为例）
Map<String, Object> orderIdProp = Map.of(
        "type", "string",
        "description", "订单编号，例如 ORD-20261201"
);
Map<String, Object> parameters = Map.of(
        "type", "object",
        "properties", Map.of("orderId", orderIdProp),
        "required", List.of("orderId")
);

Function orderLookupTool = Function.builder()
        .name("get_order_status")
        .description("根据订单号查询当前履约与物流状态")
        .parameters(parameters)
        .build();

// 2. 第一轮：携带工具发起调用
CreateModelInteraction turn1Params = CreateModelInteraction.builder()
        .model(Model.of("gemini-4-hydrogen"))
        .input(InteractionsInput.of("帮我查一下订单 ORD-20261201 现在到哪了？"))
        .tools(List.of(orderLookupTool))
        .build();

Interaction turn1 = client.interactions
        .create(CreateInteractionRequestBody.of(turn1Params))
        .interaction()
        .orElseThrow();

String turn1Id = turn1.id().orElseThrow();

// 3. 解析 FunctionCallStep 并执行本地 Java 服务
FunctionCallStep callStep = turn1.steps().orElse(List.of()).stream()
        .filter(FunctionCallStep.class::isInstance)
        .map(FunctionCallStep.class::cast)
        .findFirst()
        .orElse(null);

if (callStep != null) {
    String callId = callStep.id().orElseThrow();
    String fnName = callStep.name().orElseThrow();
    // 从 callStep.arguments() 取参并调用本地 OrderService...
    String localJsonResult = "{\"orderId\":\"ORD-20261201\",\"status\":\"IN_TRANSIT\",\"city\":\"Shanghai\"}";

    // 4. 第二轮：回传 FunctionResultStep，复用 previousInteractionId 延续上下文
    FunctionResultStep resultStep = FunctionResultStep.builder()
            .callId(callId)
            .name(fnName)
            .result(FunctionResultStepResultUnion.of(
                    List.of(TextContent.builder().text(localJsonResult).build())))
            .build();

    CreateModelInteraction turn2Params = CreateModelInteraction.builder()
            .model(Model.of("gemini-4-hydrogen"))
            .previousInteractionId(turn1Id)
            .tools(List.of(orderLookupTool)) // 仍需传入 tools（单轮作用域）
            .input(InteractionsInput.ofStep(List.of(resultStep)))
            .build();

    Interaction turn2 = client.interactions
            .create(CreateInteractionRequestBody.of(turn2Params))
            .interaction()
            .orElseThrow();
}
```

### 5. 场景三：后台长任务 + Deep Research + SSE 断点续流与取消

当任务耗时可能超过 1 分钟（比如 Deep Research 调研），使用 `CreateAgentInteraction` + `.background(true)` 立即拿到 ID，然后支持**轮询查询**、**`lastEventId` 断点重连流式读取**以及**人工取消**：

```java
package com.llcode.demo.gemini.service;

import com.google.genai.Client;
import com.google.genai.gaos.models.interactions.CreateAgentInteraction;
import com.google.genai.gaos.models.interactions.DeepResearchAgentConfig;
import com.google.genai.gaos.models.interactions.Interaction;
import com.google.genai.gaos.models.interactions.InteractionCompletedEvent;
import com.google.genai.gaos.models.interactions.InteractionSSEEvent;
import com.google.genai.gaos.models.interactions.InteractionSSEStreamEvent;
import com.google.genai.gaos.models.interactions.InteractionStatus;
import com.google.genai.gaos.models.interactions.InteractionsInput;
import com.google.genai.gaos.models.interactions.StepDelta;
import com.google.genai.gaos.models.interactions.TextDelta;
import com.google.genai.gaos.models.interactions.ThinkingSummaries;
import com.google.genai.gaos.models.interactions.Visualization;
import com.google.genai.gaos.models.operations.CreateInteractionRequestBody;
import com.google.genai.gaos.models.operations.GetInteractionByIdRequest;
import com.google.genai.gaos.utils.EventStream;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.util.function.Consumer;

@Service
public class DeepResearchBackgroundService {

    private final Client client;
    private final String agentId;

    public DeepResearchBackgroundService(
            @Qualifier("interactionsGenAiClient") Client client,
            @Value("${gemini.interactions.deep-research-agent:deep-research-preview-04-2026}") String agentId) {
        this.client = client;
        this.agentId = agentId;
    }

    /**
     * 启动后台深度研究任务，立即返回 interactionId（不阻塞 HTTP 请求线程）
     */
    public String startResearch(String topic) {
        DeepResearchAgentConfig agentConfig = DeepResearchAgentConfig.builder()
                .thinkingSummaries(ThinkingSummaries.AUTO)
                .visualization(Visualization.AUTO)
                .collaborativePlanning(false)
                .build();

        CreateAgentInteraction params = CreateAgentInteraction.builder()
                .agent(agentId)
                .input(InteractionsInput.of(topic))
                .agentConfig(agentConfig)
                .background(true)
                .build();

        Interaction interaction = client.interactions
                .create(CreateInteractionRequestBody.of(params))
                .interaction()
                .orElseThrow(() -> new IllegalStateException("启动 Deep Research 失败"));

        return interaction.id().orElseThrow();
    }

    /**
     * 轮询查询后台任务状态
     */
    public Interaction getStatus(String interactionId) {
        return client.interactions
                .get(new GetInteractionByIdRequest(interactionId))
                .interaction()
                .orElseThrow();
    }

    /**
     * 支持断线恢复（lastEventId）的流式消费
     */
    public void streamWithReconnect(String interactionId, Consumer<String> onTextChunk)
            throws InterruptedException {
        String lastEventId = null;
        boolean completed = false;
        int retry = 0;

        while (!completed && retry < 5) {
            try (EventStream<InteractionSSEStreamEvent> stream = client.interactions
                    .get(GetInteractionByIdRequest.builder()
                            .id(interactionId)
                            .stream(true)
                            .lastEventId(lastEventId)
                            .build())
                    .events()) {
                for (InteractionSSEStreamEvent streamEvent : stream) {
                    InteractionSSEEvent event = streamEvent.data().orElse(null);
                    if (event instanceof StepDelta stepDelta) {
                        if (stepDelta.eventId().isPresent()) {
                            lastEventId = stepDelta.eventId().get();
                        }
                        if (stepDelta.delta().isPresent()
                                && stepDelta.delta().get() instanceof TextDelta textDelta) {
                            textDelta.text().ifPresent(onTextChunk);
                        }
                    } else if (event instanceof InteractionCompletedEvent) {
                        completed = true;
                        break;
                    }
                }
                // 正常读完流但尚未收到完成事件，先查状态避免空转
                if (!completed) {
                    InteractionStatus status = getStatus(interactionId).status().orElse(null);
                    if (status == InteractionStatus.COMPLETED
                            || status == InteractionStatus.FAILED
                            || status == InteractionStatus.CANCELLED) {
                        completed = true;
                    }
                }
            } catch (Exception ex) {
                retry++;
                Thread.sleep(3000L * retry);
            }
        }
    }

    /**
     * 取消正在运行的后台任务，或在归档后删除服务端记录
     */
    public void cancelAndOptionallyDelete(String interactionId, boolean deleteRecord) {
        client.interactions.cancel(interactionId);
        if (deleteRecord) {
            client.interactions.delete(interactionId);
        }
    }
}
```

---

## 六、常见坑与避坑清单（真实高频翻车点）

结合官方迁移说明与 Java SDK 演进历史，下面这 7 个坑几乎所有初次接入的团队都会踩到至少一两个：

1. **升级到 `google-genai` 2.x 后直接 `new Client()`，结果调 Interactions / 预览功能报路径或版本异常**
   - **原因**：`2.0.0` 起 SDK 对 Gemini Developer API 的默认版本从 `v1beta` 切换成了 `v1`，而 Interactions API 的不少接口与预览 Agent（如 Deep Research）明确部署在 `v1beta`。
   - **解法**：使用 `Client.builder().httpOptions(HttpOptions.builder().apiVersion("v1beta").build()).build()`，或设置环境变量 `GOOGLE_GENAI_API_VERSION=v1beta`。
2. **拿 Vertex AI 项目的配置直接调 `client.interactions`**
   - **原因**：官方 Java SDK 示例明确提醒当前 Interactions API 尚未在 Vertex AI（Gemini Enterprise）侧全面提供支持。
   - **解法**：先在配置装配阶段校验 `client.vertexAI()`，需要企业 GCP 合规走 Vertex AI 的链路继续用 Spring AI `ChatClient`（`generateContent`），不要强行混调。
3. **以为传了 `previousInteractionId` 就不用再传 `tools` 和 `systemInstruction`**
   - **原因**：`previousInteractionId` 只续接对话输入与输出轨迹，`tools`、`systemInstruction`、`generationConfig` 均为单轮作用域，不会跨轮自动继承。
   - **解法**：在 Java Service 层把同一对话线程所需的工具列表、系统提示词和推理配置封装成不可变模板，每轮创建 `CreateModelInteraction` 时统一注入。
4. **照搬早期博客里的 `outputs` 字段或旧版 1.x SDK**
   - **原因**：Google 已于 **2026 年 6 月 8 日** 正式下线 Interactions API 旧版 `outputs` Schema，全面切换为 `steps` 数组与 `response_format`；旧版 1.x SDK 会直接报错。
   - **解法**：直接接入 `com.google.genai:google-genai` 2.x，统一从 `interaction.steps()` 读取 `ModelOutputStep`、`FunctionCallStep` 等强类型子类。
5. **同时设置 `store(false)` 和 `background(true)` 或 `previousInteractionId(...)`**
   - **原因**：后台任务与服务端状态串联依赖服务端持久化存储，与 `store(false)` 从语义上就互斥，接口会直接返回 `400` 错误。
   - **解法**：有合规零留存要求时，同步短请求使用 `store(false)` + 客户端回传完整 `List<Step>`；若必须用 `background(true)`，可在任务完成后落库归档，随后立刻调用 `client.interactions.delete(id)` 清理远端记录。
6. **在同一个会话链里混用模型时，忽略输入模态兼容**
   - **原因**：官方明确指出，如果第 1 轮用了图像生成模型（如 `gemini-3.1-flash-image`）产出了图片，第 2 轮带着 `previousInteractionId` 切到一个不支持图像输入的纯文本或音频模型，就会直接报错。
   - **解法**：跨模型编排（如 Deep Research -> 轻量总结模型）时，只把文本产物的输出轮次接给纯文本模型；多模态产物需先确认下游模型支持对应模态。
7. **把 Deep Research 当成普通聊天接口高频触发，也不设轮询退避与超时上限**
   - **原因**：官方估算单次常规 `deep-research-preview-04-2026` 任务可能执行约 80 次检索、消耗约 250k 输入 Token 与 60k 输出 Token（预估约 $1~$3），`deep-research-max-preview-04-2026` 预估约 $3~$7，且运行时长通常以分钟计。
   - **解法**：入口处做明确的配额限流、费用提示与人工确认；后台轮询采用指数退避（或带 `lastEventId` 的 SSE 订阅），并为业务任务设置兜底超时与 `cancel` 按钮。

---

## 七、生产实践建议

如果你准备在 Spring Boot 项目里正式试点 Gemini Interactions API，建议按下面 4 步推进：

1. **双通道共存而非推倒重写**：保留 Spring AI `ChatClient` 承接站内 RAG、多供应商切换和同步低延迟问答；仅把“多轮重工具交互、长耗时背景研究、可恢复流式任务”路由到独立封装的 `interactionsGenAiClient`。
2. **用业务自己的 `Task / Session` 表兜底状态**：不要让前端直接拿 `interactionId` 来回查询。在业务库里保存 `taskId`、`userId`、`interactionId`、`lastEventId` 和本地业务状态，做好租户权限校验与幂等去重。
3. **工具执行加边界与防重入**：`FunctionCallStep` 本质上仍是模型提出的“执行建议”。本地 Java 方法在执行前，仍应经过参数业务校验和幂等键保护（可参考 [Spring AI Agent 工具边界入门](/articles/spring-ai-agent-tool-boundary-and-execution-for-beginners)）。
4. **控制数据生命周期与费用预算**：生产环境在 AI Studio 配置合适的日志保留窗口（7/14/28/55 天），对含敏感上下文的交互在任务归档后主动调用 `delete(id)`；对 `background=true` 与 Deep Research 接口加配每日额度上限与告警。

---

## 总结

**Gemini Interactions API** 并不是一次简单的接口改名，而是 Google 把底层对话模型与上层托管 Agent 统一到同一套**“有状态交互资源（`Interaction`）+ 可观测步骤流（`steps`）+ 后台异步执行（`background`）”**模型上的重要演进。

对于 Java / Spring Boot 开发者而言，记住三条最核心的实践准则就够了：

1. **新项目用 Gemini 原生状态/长任务能力时，优先看 Interactions API（`v1beta` + `google-genai` 2.x）**，而不是在旧 `generateContent` 上继续手搓复杂状态机；
2. **清楚 `previousInteractionId` 只续接上下文、不继承 `tools`/`systemInstruction`，且 `store(false)` 与 `background(true)` 互斥**，能避开绝大部分线上莫名其妙的 400 或工具丢失问题；
3. **把 Interactions API 当作 Spring AI `ChatClient` 的能力补强**——日常可移植对话走 Spring AI，长研究与服务端状态编排走 `com.google.genai.Client`，既稳又不过度绑定。

---

## 参考资料

1. [Gemini API 官方文档：Interactions API Overview](https://ai.google.dev/gemini-api/docs/interactions-overview)
2. [Gemini API 官方文档：Background execution（后台异步执行、断点续流与取消/删除）](https://ai.google.dev/gemini-api/docs/background-execution)
3. [Gemini API 官方文档：Gemini Deep Research agent](https://ai.google.dev/gemini-api/docs/deep-research)
4. [Gemini API 官方文档：Interactions API Breaking Changes Migration Guide (May 2026)](https://ai.google.dev/gemini-api/docs/interactions-breaking-changes-may-2026)
5. [Gemini API 官方文档：Streaming interactions & Function calling](https://ai.google.dev/gemini-api/docs/streaming)
6. [Google GenAI Java SDK GitHub 仓库（`googleapis/java-genai`）](https://github.com/googleapis/java-genai)
7. [Spring AI 官方文档：Google GenAI Chat 集成指南](https://docs.spring.io/spring-ai/reference/api/chat/google-genai-chat.html)
