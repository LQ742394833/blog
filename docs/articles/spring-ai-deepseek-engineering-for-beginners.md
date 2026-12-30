---
title: Spring AI + DeepSeek 工程化入门：用 DeepSeek V4、Thinking 分级与硬盘缓存打造高性价比 Java AI 应用
description: 面向有 Java 与 Spring Boot 基础的开发者，系统拆解 Spring AI（2.1.x）接入 DeepSeek V4（deepseek-flash / deepseek-v4-pro）的工程实践：Thinking 开关与 ReasoningEffort 分级、ReasoningPart 与多轮工具调用回传铁律、Context Caching on Disk 错峰降本，以及 JSON Output 与生产避坑指南。
date: 2026-12-23
tags:
  - Spring AI
  - DeepSeek
  - Thinking Mode
  - Context Caching
  - Spring Boot
  - Java
  - Tool Calling
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L2-实战
articleType: practice
---

# Spring AI + DeepSeek 工程化入门：用 DeepSeek V4、Thinking 分级与硬盘缓存打造高性价比 Java AI 应用

很多 Java 开发者在 Spring Boot 项目里第一次接入 DeepSeek 时，写法往往很简单：配好 `DEEPSEEK_API_KEY`，填一个模型名，再用 `ChatClient` 调通一段问答就结束了。

可是一旦业务从“单轮聊天 Demo”走向真实生产，很快就会遇到四个让人摸不着头脑的问题：

1. **为什么一到复杂任务就慢得离谱，简单分类任务也在“深度思考”？**
2. **为什么开启思考模式后，做多轮 Tool Calling（工具调用）会突然报错 HTTP 400，提示缺少 `reasoning_content`？**
3. **明明官方说有自动硬盘缓存（Context Caching on Disk），为什么账单里的缓存命中率还是接近 0？**
4. **明明配了 `temperature = 0.0` 想让输出稳定，为什么改了半天参数似乎完全没起作用？**

把这些问题串起来看，根源在于：**DeepSeek 已经不再是传统单一的“文本补全接口”，而是一套围绕深度思考（Thinking Mode）、多轮工具轨迹、自动前缀缓存与时段阶梯定价构建的推理模型体系**；而在 Java 侧，**Spring AI 2.1** 也正好通过 `spring-ai-starter-model-deepseek` 和全新的 `ReasoningPart` 消息部件机制，把这些底层能力接进了熟悉的 Spring Boot 编程模型里。

> **版本与边界说明**：本文依据截至 **2026 年 12 月** 可核对的 Spring AI 官方参考文档（`docs.spring.io/spring-ai/reference`）、`spring-projects/spring-ai` 仓库及 DeepSeek 官方 API 文档（`api-docs.deepseek.com`）编写：
> 1. **框架与运行基线**：Spring AI `2.1.x`（对应 **Spring Boot `4.2.x`** 与 **Java 17+**）。如果你仍在使用 Spring Boot 3.x / Spring AI 1.x，`ReasoningPart` 等 2.1 新消息部件 API 并不存在，需对照对应版本的 `AssistantMessage` 扩展字段写法。
> 2. **DeepSeek 模型代际说明**：根据 DeepSeek 官方文档，早期的 `deepseek-chat` 与 `deepseek-reasoner` 模型名称已于 **2026 年中叶正式下线（Retired）**，现行主力模型为 **DeepSeek V4 系列**：**`deepseek-flash`**（由 DeepSeek-V4.1-Flash 提供服务）与 **`deepseek-v4-pro`**（由 DeepSeek-V4-Pro 提供服务），二者均支持最高 **1M 上下文**、**384K 最大输出**、原生 **Thinking Mode** 与 **Tool Calls**。
> 3. **价格与计费边界**：下文引用的 Peak / Off-Peak 分时定价与缓存折扣均来自 2026 年 12 月 DeepSeek 官方公开文档，具体单价与时段规则可能随官方调整而变化，上线预算核算前请以 DeepSeek 官网最新 Pricing 页面为准。

---

## 一、背景与问题：为什么“套用 OpenAI 默认写法”接 DeepSeek 会踩坑？

假设你在做一个企业内部的**“智能客服工单分诊与异常排查助手”**，它要承担两类截然不同的请求：

```text
请求 A（高频简单任务）：识别用户工单属于“物流延迟 / 退款纠纷 / 账号异常”哪一类，并提取订单号输出 JSON
请求 B（低频复杂任务）：先调用订单查询工具，再调用物流轨迹工具，最后结合退换货规则推理给出赔付建议
```

如果把所有请求都用同一套默认参数丢给 DeepSeek，线上很快会出现下面四类典型故障：

| 工程痛点 | 传统写法发生了什么 | Spring AI 2.1 + DeepSeek 工程化解法 |
| --- | --- | --- |
| **简单任务也被迫深度思考** | DeepSeek V4 默认开启 Thinking Mode（且默认 `high` 档位），简单分类也先输出大段内心独白，首字延迟和输出 Token 费用双双飙升 | 对分诊/抽取任务用 `DeepSeekChatOptions` 显式关闭思考（`Thinking.DISABLED`）或切换 `ReasoningEffort.LOW` |
| **多轮工具调用直接 400 报错** | 开启思考模式做 Tool Calling 时，下一轮请求必须把上一轮的 `reasoning_content` 原封不动传回给 API；手写 `String` 拼接历史会漏掉思考字段 | 使用 Spring AI 2.1 的有序 `MessagePart`（`ReasoningPart` + `ToolCallPart`），由框架完整保留并回放推理负载 |
| **硬盘前缀缓存总是 Miss** | 把当前时间、请求 `traceId` 或用户信息拼在 System Prompt 最前面，破坏了从第 0 个 Token 开始的前缀一致性 | 固定系统指令、工具定义和静态规则文档严格置顶；动态时间戳、用户提问放到消息尾部 |
| **采样参数调不动或 JSON 返空** | 在开启 Thinking Mode 时调整 `temperature`，结果模型行为毫无变化；开启 `json_object` 但忘记在 Prompt 里写明要 JSON | 理解思考模式下采样参数的生效边界，并用 `ResponseFormat.Type.JSON_OBJECT` + 明确提示词与兜底校验 |

---

## 二、核心概念：Java 开发者必懂的四块拼图

即使你之前很少接触大模型原理，只要抓住下面四个工程概念，就能把 DeepSeek 用得明明白白。

### 1. 模型双子星：`deepseek-flash` 与 `deepseek-v4-pro` 怎么选？

在 DeepSeek V4 体系下，最核心的区别不是“谁能思考、谁不能思考”——**两者都原生支持 Thinking Mode 和 Tool Calls**，真正的差异在于**推理深度、响应速度与成本结构**：

| 维度 | `deepseek-flash`（DeepSeek-V4.1-Flash） | `deepseek-v4-pro`（DeepSeek-V4-Pro） |
| --- | --- | --- |
| **核心定位** | 高并发、低延迟、高频工具调用循环、常规 Agent 执行步骤 | 复杂架构推导、多步严密校验、高难度代码或规则推理 |
| **上下文 / 最大输出** | 1M 上下文 / 384K 最大输出 | 1M 上下文 / 384K 最大输出 |
| **输入价（Cache Miss，每百万 Token）** | Off-Peak `$0.15` / Peak `$0.30` | Off-Peak `$0.66` / Peak `$1.32` |
| **输入价（Cache Hit，每百万 Token）** | Off-Peak `$0.003` / Peak `$0.006` | Off-Peak `$0.022` / Peak `$0.044` |
| **输出价（每百万 Token）** | Off-Peak `$0.60` / Peak `$1.20` | Off-Peak `$1.98` / Peak `$3.96` |

> **什么是 Peak / Off-Peak 分时计费？**
> 根据 DeepSeek 官方文档，**Peak（高峰时段）** 为周一至周五的 `01:00–04:00 UTC` 与 `06:00–10:00 UTC`（即北京时间工作日 `09:00–12:00` 与 `14:00–18:00`，中国法定节假日除外）；其余时间（含夜间、周末和法定节假日）均为 **Off-Peak（低谷时段）**，费率直接为高峰时段的一半（**50%**）。这对 Java 离线批处理任务（比如凌晨跑工单摘要或知识库清洗）非常友好。

### 2. Thinking Mode 与 `ReasoningEffort`：给思考“装上油门踏板”

在普通大模型里，模型接到问题后直接一个字一个字往外吐答案；而在 **Thinking Mode（思考模式）** 下，模型会先在内部生成一段思维链（Chain of Thought，即 `reasoning_content`），把边界条件和推理步骤想清楚，再输出最终答案（`content`）。

Spring AI 为 DeepSeek 提供了两层控制旋钮：

- **开关层（`Thinking`）**：`Thinking.ENABLED` 或 `Thinking.DISABLED`，决定这一轮到底要不要思考。
- **档位层（`ReasoningEffort`）**：支持 `LOW`、`HIGH`、`MAX` 等不同思考投入度（DeepSeek 默认开启思考且默认档位为 `high`）。

这里有一个初学者最容易忽略的**参数互斥与限制规律**：

- 开启 Thinking Mode 时，**`temperature`、`presence_penalty` 和 `frequency_penalty` 均不生效**；
- `top_p` 在 `deepseek-flash` 的思考模式下仅在 `0.95 – 1.0` 之间生效，而在 `deepseek-v4-pro` 的思考模式下会被忽略。

因此，**不要再试图用 `temperature = 0` 去“让思考模型更稳”**——想要稳定且快，做法是关闭思考或降低 `ReasoningEffort`，而不是去拧 `temperature`。

### 3. `ReasoningPart` 与多轮 Tool Calling 回传铁律

这是从传统问答跨入 **AI Agent** 时最容易踩爆的规则，必须看清楚！

当你在思考模式下调用外部工具时，DeepSeek API 的多轮交互分成两类完全不同的情况：

```text
情况 A：纯多轮对话（没有传 tools 工具定义）
  Turn 1: 用户提问 -> 模型返回 [reasoning_content + content]
  Turn 2: 用户追问 -> 历史消息只需要带 content，上一轮 reasoning_content 会被丢弃/忽略

情况 B：带 Tool Calling 的多轮循环（请求中携带了 tools）
  Step 1: 用户提问 -> 模型返回 [reasoning_content + tool_calls(查订单)]
  Step 2: Java 执行查订单工具 -> 把工具结果送回模型继续推理
          ⚠️ 铁律：Step 2 回传的 AssistantMessage 必须原样保留 Step 1 的 reasoning_content！
          ⚠️ 如果漏掉 reasoning_content，DeepSeek API 会直接返回 HTTP 400 错误！
```

为什么会这样？因为在一次完整的工具调用链里，模型还没有给出最终答案，它“刚才想到一半的思路”必须接着往下走。

在早期只存 `role + content(String)` 的聊天记忆表里，Java 代码很容易把 `reasoning_content` 弄丢。而在 **Spring AI 2.1** 中，每条消息内部是一个有序的 `MessagePart` 列表（详见本博客的 [Spring AI 2.1 Message Parts 入门](/articles/spring-ai-message-parts-for-beginners)）：

- 思考内容被封装成 **`ReasoningPart`**（携带文本与可回放的供应商负载）；
- 工具调用被封装成 **`ToolCallPart`**；
- 最终回答被封装成 **`TextPart`**。

只要你用 Spring AI 2.1 原生的 `AssistantMessage` 参与多轮工具循环（且持久化时保留完整 `MessagePart` 而不是只存 `getText()`），框架就能在 `ToolCallingAdvisor` 自动循环或跨轮次调用时安全回传 `reasoning_content`。

### 4. Context Caching on Disk（硬盘前缀缓存）：不用配置的省钱利器

与某些云厂商需要提前调接口创建缓存 ID、还要按小时付存储费不同，DeepSeek 提供了默认全局开启的 **Context Caching on Disk（分布式硬盘缓存）**，无需任何额外 API 开关。

它的工作原则只有一句话：**从第 0 个 Token 开始做严格前缀匹配**。

```text
[ System Prompt（固定角色、输出格式、业务规范） ]  <-- 命中 Cache Hit（价格低至约 2%~3%！）
[ 静态参考文档 / 工具 Schema 列表 ]                <-- 命中 Cache Hit
----------------------------------------------------  <-- 分界线：前面必须一字不差
[ 当前时间 / traceId / 本次用户具体提问 ]          <-- Cache Miss（按正常输入价计费）
```

只要前缀能稳定对齐，哪怕只有几千个 Token 的规则和工具定义，在高频业务里都能通过 `prompt_cache_hit_tokens` 省下一大笔输入成本，同时明显降低首字延迟（TTFT）。

---

## 三、适用场景与不适用场景

在团队技术选型时，可以用下面这张边界表快速判断什么时候该上 **Spring AI + DeepSeek**：

### 适合使用的场景

1. **中文语境与高性价比推理兼顾的 Java 业务系统**：如工单分诊、合同条款比对、日志异常分析、SQL 辅助生成与复杂业务规则校验。
2. **有大量固定系统规范或长文档前缀的高频接口**：能自然吃满自动硬盘前缀缓存的红利，无需维护复杂的显式缓存生命周期。
3. **需要通过同一个 `ChatClient` 做“快慢路由”的工程架构**：简单分类用 `deepseek-flash` + 关闭思考，复杂链路用 `deepseek-v4-pro` + 高思考，全都在一套 Spring AI 代码里按请求动态切换。
4. **夜间或周末可调度运行的离线批处理任务**：配合 Off-Peak（50% 费率）做批量摘要、质检与数据打标。

### 不适合使用的场景

1. **要求数据 100% 物理不出本地机房的内网涉密环境**：公有云 API 无法满足离线合规要求，这类场景应选择本地私有化部署（如 Ollama、vLLM），可参考 [Spring AI + Ollama 入门](/articles/spring-ai-ollama-for-beginners)。
2. **需要毫秒级确定性结构校验或纯正则可解决的逻辑**：例如校验身份证号格式、算订单折扣金额，直接用 Java 代码写死比调任何大模型都更准、更快、更便宜。
3. **强依赖超低延迟实时语音双向流的场景**：实时音视频对话需要专门的 Realtime WebSocket/WebRTC 协议模型，而非标准文本/推理 Chat 接口。
4. **期待靠模型内置联网完成强时效闭环且不愿做二次校验的场景**：虽然 DeepSeek API 支持服务端工具，但在严谨的企业应用里，涉及核心业务事实仍建议优先检索内部受控知识库或业务 API。

---

## 四、工程落地思路：搭建“智能工单分诊与异常排查助手”

下面我们用 Spring Boot + Spring AI `2.1.x` 构建一个清晰、可落地的后端骨架，演示如何在同一个应用里把 **快路径分诊（关思考 + JSON Output）** 和 **慢路径排查（开思考 + `ReasoningEffort` + `@Tool` 工具调用 + `ReasoningPart` 提取 + 缓存监控）** 优雅地组合起来。

### 第一步：引入 Maven 依赖与基础配置

在 `pom.xml` 中导入 Spring AI BOM 与 DeepSeek Starter（以下基于 **Java 17+ / Spring Boot 4.2.x / Spring AI 2.1.x**）：

```xml
<properties>
    <java.version>17</java.version>
    <spring-ai.version>2.1.0</spring-ai.version>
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
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-deepseek</artifactId>
    </dependency>
</dependencies>
```

在 `application.yml` 中配置默认值（推荐把 API Key 放到环境变量，默认模型设为轻量高速的 `deepseek-flash`）：

```yaml
spring:
  ai:
    deepseek:
      api-key: ${DEEPSEEK_API_KEY}
      base-url: https://api.deepseek.com
      chat:
        thinking:
          type: enabled
        reasoning-effort: high
        options:
          model: deepseek-flash
          max-tokens: 4096
```

### 第二步：定义结构化分诊结果与只读排查工具

先用 Java `record` 定义分诊阶段的结构化返回对象，再用 `@Tool` 定义一个只读的订单状态查询工具：

```java
package com.llcode.deepseekdemo.agent;

import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.stereotype.Component;

public class TicketDomain {

    public record TicketTriageResult(
            String category,
            String orderId,
            String urgency,
            boolean needDeepDiagnosis
    ) {}

    @Component
    public static class OrderLookupTools {

        @Tool(description = "根据订单号查询订单当前支付状态、仓库发货状态和最近异常事件")
        public String queryOrderStatus(
                @ToolParam(description = "用户提供的订单号，例如 ORD-20261223-001") String orderId) {
            // 教学示例：真实场景应调用业务 Service 并校验当前登录用户是否有权查看该订单
            return """
                {"orderId":"%s","payStatus":"PAID","fulfillStatus":"WAREHOUSE_HOLD","reason":"收货地址邮编缺失导致打单失败"}
                """.formatted(orderId);
        }
    }
}
```

### 第三步：编写“快慢分层 + 前缀缓存友好 + 思考提取”服务类

注意这段核心代码里的三个工程细节：

1. **静态 System Prompt 严格置顶**：不把时间戳、`traceId` 放进系统提示词，确保高频调用持续命中 DeepSeek 硬盘前缀缓存；
2. **分诊快路径关闭思考 + 启用 `JSON_OBJECT`**：通过 `DeepSeekChatOptions` 覆盖默认全局设置，既省钱又降低首字延迟；
3. **深度排查路径开启思考并读取 `ReasoningPart` 与 `Usage`**：从 `AssistantMessage.getReasoning()` 读取模型推理过程用于内部审计日志，同时监控 `Usage.getCacheReadInputTokens()`。

```java
package com.llcode.deepseekdemo.agent;

import com.llcode.deepseekdemo.agent.TicketDomain.OrderLookupTools;
import com.llcode.deepseekdemo.agent.TicketDomain.TicketTriageResult;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.messages.AssistantMessage;
import org.springframework.ai.chat.messages.part.ReasoningPart;
import org.springframework.ai.chat.metadata.Usage;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.ai.deepseek.DeepSeekChatOptions;
import org.springframework.ai.deepseek.api.DeepSeekApi.ChatCompletionRequest.ReasoningEffort;
import org.springframework.ai.deepseek.api.DeepSeekApi.ChatCompletionRequest.Thinking;
import org.springframework.ai.deepseek.api.ResponseFormat;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.stream.Collectors;

@Service
public class TicketAssistantService {

    private static final Logger log = LoggerFactory.getLogger(TicketAssistantService.class);

    // 静态规范严格置顶：不混入时间戳、traceId 等动态变量，最大化命中 DeepSeek Context Caching on Disk
    private static final String TRIAGE_SYSTEM_PROMPT = """
            你是电商客服工单分诊助手。请严格根据工单文本输出 JSON 对象，字段包括：
            - category: 取值仅限 LOGISTICS、REFUND、ACCOUNT、OTHER
            - orderId: 提取到的订单号，没有则返回 null
            - urgency: 取值仅限 LOW、MEDIUM、HIGH
            - needDeepDiagnosis: 布尔值，涉及异常状态核查或需要查单时为 true
            请只输出合法 JSON，不要附加 Markdown 代码块或多余解释。
            """;

    private static final String DIAGNOSIS_SYSTEM_PROMPT = """
            你是资深售后异常排查专家。请遵循以下排查纪律：
            1. 遇到订单编号时，必须先调用 queryOrderStatus 工具获取真实状态，禁止猜测；
            2. 基于工具返回结果给出明确原因和下一步操作建议；
            3. 如工具未返回有效记录，请明确告知需要转人工核实，禁止编造订单信息。
            """;

    private final ChatClient chatClient;
    private final OrderLookupTools orderLookupTools;

    public TicketAssistantService(ChatClient.Builder chatClientBuilder,
                                  OrderLookupTools orderLookupTools) {
        this.chatClient = chatClientBuilder.build();
        this.orderLookupTools = orderLookupTools;
    }

    /**
     * 快路径：工单分诊（使用 deepseek-flash + 关闭思考 + JSON Output）
     */
    public TicketTriageResult triage(String ticketText) {
        DeepSeekChatOptions fastOptions = DeepSeekChatOptions.builder()
                .model("deepseek-flash")
                .thinking(Thinking.DISABLED)
                .responseFormat(new ResponseFormat(ResponseFormat.Type.JSON_OBJECT))
                .temperature(0.1)
                .maxTokens(512)
                .build();

        return chatClient.prompt()
                .options(fastOptions)
                .system(TRIAGE_SYSTEM_PROMPT)
                .user(ticketText)
                .call()
                .entity(TicketTriageResult.class);
    }

    /**
     * 慢路径：复杂异常排查（使用 deepseek-v4-pro + 开启 Thinking + HIGH 档位 + Tool Calling）
     */
    public DiagnosisReport diagnose(String ticketText, String requestId) {
        DeepSeekChatOptions deepOptions = DeepSeekChatOptions.builder()
                .model("deepseek-v4-pro")
                .thinking(Thinking.ENABLED)
                .reasoningEffort(ReasoningEffort.HIGH)
                // 注意：开启 Thinking 后 temperature / penalties 不生效，这里无需再调 temperature
                .maxTokens(4096)
                .build();

        ChatResponse response = chatClient.prompt()
                .options(deepOptions)
                .system(DIAGNOSIS_SYSTEM_PROMPT)
                .tools(orderLookupTools)
                // 动态请求标识放在用户消息尾部，不污染静态系统前缀
                .user(ticketText + "\n\n[请求流水号: " + requestId + "]")
                .call()
                .chatResponse();

        AssistantMessage assistantMessage = response.getResult().getOutput();
        List<ReasoningPart> reasoningParts = assistantMessage.getReasoning();
        String reasoningSummary = reasoningParts.stream()
                .map(ReasoningPart::text)
                .collect(Collectors.joining("\n"));

        logCacheUsage(requestId, response);

        return new DiagnosisReport(
                assistantMessage.getText(),
                reasoningSummary
        );
    }

    private void logCacheUsage(String requestId, ChatResponse response) {
        Usage usage = response.getMetadata().getUsage();
        if (usage != null) {
            log.info("requestId={}, promptTokens={}, cacheReadTokens={}, completionTokens={}",
                    requestId,
                    usage.getPromptTokens(),
                    usage.getCacheReadInputTokens(),
                    usage.getCompletionTokens());
        }
    }

    public record DiagnosisReport(String answer, String internalReasoning) {}
}
```

### 第四步：暴露一个简洁的 Controller 做联调验证

```java
package com.llcode.deepseekdemo.web;

import com.llcode.deepseekdemo.agent.TicketAssistantService;
import com.llcode.deepseekdemo.agent.TicketAssistantService.DiagnosisReport;
import com.llcode.deepseekdemo.agent.TicketDomain.TicketTriageResult;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

@RestController
@RequestMapping("/api/tickets")
public class TicketController {

    private final TicketAssistantService ticketAssistantService;

    public TicketController(TicketAssistantService ticketAssistantService) {
        this.ticketAssistantService = ticketAssistantService;
    }

    @PostMapping("/handle")
    public Object handle(@RequestBody TicketRequest request) {
        TicketTriageResult triage = ticketAssistantService.triage(request.content());
        if (!triage.needDeepDiagnosis()) {
            return triage;
        }
        DiagnosisReport report = ticketAssistantService.diagnose(
                request.content(),
                UUID.randomUUID().toString()
        );
        return new HandleResponse(triage, report.answer());
    }

    public record TicketRequest(String content) {}
    public record HandleResponse(TicketTriageResult triage, String finalAnswer) {}
}
```

> **安全边界提示**：上面 `DiagnosisReport.internalReasoning` 建议仅用于**内部可观测性日志或研发排障后台**，不要不加脱敏就直接展示给终端 C 端用户，避免暴露内部系统规则或工具细节。

---

## 五、常见坑与排查清单

把 DeepSeek 接进 Spring Boot 生产环境时，下面这 6 个坑最容易被新手忽略：

1. **还在配置 `deepseek-chat` 或 `deepseek-reasoner` 旧模型名**
   - **现象**：沿用旧教程的配置后，接口报错模型不存在或已被弃用。
   - **原因**：DeepSeek 已于 2026 年中叶下线 `deepseek-chat` 与 `deepseek-reasoner`，统一升级为 `deepseek-flash` 与 `deepseek-v4-pro`。
   - **解法**：新项目直接使用 `deepseek-flash` 和 `deepseek-v4-pro`，并通过 `Thinking` 与 `ReasoningEffort` 控制是否开启思考和思考深度。

2. **自定义 `ChatMemory` 只存了 `getText()`，结果思考模式下多轮 Tool Calling 报 400**
   - **现象**：单轮工具调用正常，或者手写多轮回放时 DeepSeek 返回 `400 Bad Request`，提示思考模式下必须回传 `reasoning_content`。
   - **原因**：你把 `AssistantMessage` 压扁成了纯文本字符串，丢失了 `ReasoningPart` 和 `ToolCallPart` 的顺序与负载。
   - **解法**：在 Spring AI 2.1 中持久化完整 `MessagePart` 列表，或交由框架原生的 `ToolCallingAdvisor` 自动完成本轮工具闭环；不要自行裁剪进行中的工具轮次里的 `ReasoningPart`。

3. **开启 Thinking Mode 后疯狂调 `temperature = 0.0`，发现输出还是有随机性**
   - **现象**：怎么改 `temperature`、`presencePenalty` 或 `frequencyPenalty`，模型表现几乎没变化。
   - **原因**：DeepSeek 官方明确说明，思考模式下 `temperature`、`presence_penalty`、`frequency_penalty` 均无效。
   - **解法**：如果是分类/抽字段等强确定性任务，改用 `Thinking.DISABLED` + `ResponseFormat.Type.JSON_OBJECT`，此时 `temperature` 才能正常生效。

4. **System Prompt 开头拼接了 `LocalDateTime.now()` 或用户 ID，导致硬盘缓存命中率一直为 0**
   - **现象**：每次请求都带着几千 Token 的规则说明书，但日志里的 `cacheReadTokens`（底层 `prompt_cache_hit_tokens`）始终是 0。
   - **原因**：Context Caching on Disk 从第 0 个 Token 开始做**严格前缀匹配**，开头变一个字符，整段缓存全部失效。
   - **解法**：把“静态指令 + 工具定义 + 公共背景知识”固定放在最前面；动态时间戳、流水号、用户上下文永远放到最后的 `user(...)` 消息末尾。

5. **配置了 `ResponseFormat.Type.JSON_OBJECT` 却收到“空字符串”**
   - **现象**：`finish_reason` 显示正常 `stop`，但 `getText()` 拿回来是一串空白字符。
   - **原因**：DeepSeek 官方文档明确指出，开启 `json_object` 时，Prompt 必须显式包含要求输出 JSON 的说明；若模型输出无法解析为合法 JSON，API 会把非 JSON 内容替换为空格（`U+0020`），造成看起来“返空”。
   - **解法**：第一，Prompt 里必须写清 JSON 要求与字段示例；第二，Java 侧拿到文本后要做 `StringUtils.hasText(...)` 校验，并结合 Spring AI 的结构化输出校验与重试机制做兜底。

6. **没有给复杂思考接口设合理的 `maxTokens` 和超时时间**
   - **现象**：复杂推理任务刚思考完一半就被截断，或者 Spring `RestClient` 报读取超时。
   - **原因**：`deepseek-flash` 与 `deepseek-v4-pro` 支持长达 384K 的输出空间，Thinking Mode 会消耗相当一部分输出 Token 预算与生成时间。
   - **解法**：按接口复杂度留足 `maxTokens`（不要设成几百就开 `HIGH`/`MAX` 思考），并为 `RestClient` / HTTP 客户端配置合理的读取超时与熔断降级策略。

---

## 六、生产实践建议（检查清单）

1. **按业务路径做模型与思考分级**：把“意图识别 / 信息抽取 / 简单客服”路由到 `deepseek-flash + Thinking.DISABLED`；把“多工具根因诊断 / 复杂合规核查”路由到 `deepseek-v4-pro + Thinking.ENABLED`。
2. **用流水日志盯住缓存命中率**：把 `promptTokens` 和 `cacheReadTokens` 打进监控指标，定期检查是否存在误把动态变量塞进前缀导致的缓存失效。
3. **离线任务尽量错峰跑在 Off-Peak 时段**：批量日志总结、知识库质检等非实时任务调度到低谷时段执行，直接享受 50% 分时费率优势。
4. **不要向普通用户裸露原始 `ReasoningPart`**：`ReasoningPart` 适合进内部日志、评测回放与研发排障台；面向终端用户建议只展示经过校验的最终答案或受控进度提示。
5. **给工具调用加好权限与幂等保护**：模型可以决定“想查哪个单”，但“当前登录用户能不能看这个单”必须在 Java `@Tool` 方法内部通过 `ToolContext` 或安全上下文做硬校验。

---

## 七、总结

把 DeepSeek 用好，关键不在于写一个多复杂的 Prompt，而在于看清它和传统模型不同的三项工程特性：

- **双模型 + 思考分级**：通过 `deepseek-flash` / `deepseek-v4-pro` 配合 `Thinking` 开关与 `ReasoningEffort` 档位，让每一分延迟和推理费用都花在刀刃上；
- **完整消息部件回放**：借助 Spring AI 2.1 的 `ReasoningPart` 与 `MessagePart` 机制，稳妥遵守思考模式下多轮 Tool Calling 回传 `reasoning_content` 的规则；
- **前缀缓存与分时意识**：把静态规则永远置顶吃满自动 Context Caching on Disk，并善用 Off-Peak 时段承接批处理任务。

把这几条工程边界落进 Spring Boot 代码里，你就能用极低的成本跑出稳定、可控、可观测的 Java AI 应用。

---

## 八、参考资料

1. [Spring AI Reference - DeepSeek Chat](https://docs.spring.io/spring-ai/reference/api/chat/deepseek-chat.html)
2. [Spring AI Reference Documentation](https://docs.spring.io/spring-ai/reference/)
3. [Spring AI GitHub Repository (`spring-projects/spring-ai`)](https://github.com/spring-projects/spring-ai)
4. [DeepSeek API Documentation](https://api-docs.deepseek.com/)
