---
title: Spring AI + Anthropic Claude 工程化入门：用 Prompt Caching、Adaptive Thinking 与 Citations 控住成本与幻觉
description: 面向有 Java 与 Spring Boot 基础的开发者，系统拆解 Spring AI 2.x 集成 Anthropic Claude 的三大生产级能力——Prompt Caching 前缀缓存、Adaptive Thinking 与 Extended Thinking 思考深度控制、以及原生 Citations 文档溯源，并提供可落地的 Spring Boot 配置、Java 代码示例与常见踩坑清单。
date: 2026-12-20
tags:
  - Spring AI
  - Anthropic
  - Claude
  - Prompt Caching
  - Extended Thinking
  - Citations
  - Spring Boot
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L2-实战
articleType: practice
---

# Spring AI + Anthropic Claude 工程化入门：用 Prompt Caching、Adaptive Thinking 与 Citations 控住成本与幻觉

很多 Java 开发者在 Spring Boot 里接通 Claude 的第一步都很顺利：引入 Starter、配好 `ANTHROPIC_API_KEY`、用 `ChatClient` 调一次 `prompt().user(...).call().content()`，模型就能正常回答问题。

但只要业务从“Demo 演示”走向“真实线上系统”，三个现实问题很快就会同时找上门：

1. **账单和首字延迟一起飙升**：企业助手每次请求都要带上几千字的系统规范、几十个 `@Tool` 工具定义和参考文档，明明 80% 的前缀内容一模一样，却每次都按全价重新算一遍输入 Token。
2. **思考深度不好拿捏**：简单分类问题如果开了深度推理，模型会白白消耗大量思考 Token，接口动辄慢十几秒；而复杂合同审查或 SQL 排障如果不开推理，模型又容易跳步出错。
3. **答案看似有理却查不到出处**：在 Prompt 里反复叮嘱“请标注来源第几段”，模型依然可能编造页码或断章取义，审计与法务同学根本不敢直接采信。

好消息是，**Spring AI 2.x** 已经将 Anthropic 的 **Prompt Caching（提示词缓存）**、**Thinking 模式（Adaptive Thinking / Extended Thinking）** 与 **原生 Citations（引用溯源）** 封装成了强类型的 `AnthropicChatOptions` 与 Spring Boot 配置项，不需要开发者手写底层 HTTP JSON。

> **版本与边界说明**：本文依据截至 **2026 年 12 月** 可核对的 Spring AI 2.0 / 2.1 官方参考文档（`docs.spring.io/spring-ai/reference`）与 Anthropic 官方文档（Claude Prompt Caching、Extended / Adaptive Thinking、Citations）编写。
> 1. **平台基线**：Spring AI 2.0（2026 年 6 月 GA）及 2.1（2026 年 11 月 GA）以 **Java 21+**、**Spring Boot 4.0 / 4.2** 与 **Spring Framework 7.0** 为基线；如果你仍停留在 Spring Boot 3.x / Spring AI 1.x，部分类名和包路径与本文不同。
> 2. **SDK 架构变化**：自 Spring AI 2.0 起，`AnthropicChatModel` 底层已切换为官方 **Anthropic Java SDK（`com.anthropic:anthropic-java`）**，移除了旧版 `AnthropicApi`，`AnthropicCacheOptions`、`AnthropicCacheStrategy`、`AnthropicCacheTtl`、`AnthropicCitationDocument` 等类统一归入 `org.springframework.ai.anthropic` 包；旧的采样配置（如 `temperature`、`topP`、`topK`）在现代思考配置下已标记弃用或会被忽略。
> 3. **模型代际与费率边界**：不同 Claude 模型对“最小可缓存 Token 阈值”和“Thinking 参数类型”的要求会随版本迭代调整，本文会明确标出差异与不确定点，实际生产参数与计费倍率请以接入时 Anthropic 官方控制台与当前 BOM 文档为准。

---

## 一、背景与问题：为什么“接通对话”离生产级 Claude 应用还差三道坎？

假设你正在用 Spring Boot 开发一个**企业制度与合同审查助手**。每次用户提问时，后端发给 Claude 的请求通常包含四块内容：

```text
[1] System Prompt（公司法务准则、合规红线、回答规范）     ── 约 2,500 tokens（几乎不变）
[2] Tool Definitions（查合同、查条款、查审批流的 15 个工具） ── 约 1,800 tokens（固定不变）
[3] Reference Documents（本次待审查的 PDF 合同或制度原文）  ── 约 5,000 tokens（同一会话/文档不变）
[4] User Question（当前这一轮的具体提问）                  ── 约 80 tokens（每轮变化）
```

如果只按最朴素的方式调用模型，线上通常会同时遇到三类典型痛点：

| 工程痛点 | 朴素调用的真实代价 | Anthropic + Spring AI 2.x 的原生解法 |
| --- | --- | --- |
| **重复前缀成本与首字延迟高** | 每轮都在重复处理前 `9,000+` 个完全相同的前缀 Token，TTFT（首字时间）慢、账单居高不下 | **Prompt Caching**：用 `AnthropicCacheOptions` 标记缓存断点，命中后缓存读取费用大幅降低且延迟下降 |
| **简单任务慢、复杂任务错** | 要么一刀切关闭思考导致复杂条款漏判；要么一刀切给固定 `budget_tokens` 导致简单问题也“过度思考” | **Thinking 分级控制**：在支持的 Claude 4.6+ 模型上启用 `thinkingAdaptive()` + `effort(...)`，按问题难度动态分配推理深度 |
| **引用靠“Prompt 许愿”不可靠** | 在提示词里要求“请注明原文出处”，模型仍可能把第 3 页写成第 5 页，或自己拼出一句不存在的原话 | **原生 Citations**：用 `AnthropicCitationDocument` 传入待审资料，从 `response.getMetadata()` 直接拿结构化原文位置与引文 |

这三件事看似独立，但在工程上其实是同一条链路：**先用 Prompt Caching 压住重复上下文的成本，再用 Thinking 模式控制推理质量与延迟，最后用 Citations 把答案锚定回原始材料。**

---

## 二、核心概念：面向 Java 开发者的三大原语拆解

第一次接触这些特性时，不用死记底层 JSON 协议，只要把下面三个模型和 Java 类之间的对应关系理清即可。

### 1. Prompt Caching：它不是“业务结果缓存”，而是“前缀状态缓存”

很多 Java 开发者会把 Anthropic 的 **Prompt Caching** 和 Redis 业务缓存混为一谈。其实它们完全不是一回事：

- **Redis 结果缓存**：用户问一模一样的问题，直接返回上一次的最终答案，**模型根本不运行**。
- **Anthropic Prompt Caching**：把请求开头那一段**一字不差重复出现的前缀（Prefix）**的计算状态临时存放在 Anthropic 服务端。下一轮请求带着相同前缀和不同的新问题过来时，模型跳过前缀重算，**依然基于完整上下文重新生成新答案**。

> 如果你想系统了解 Redis 业务缓存、语义缓存与 Prompt Caching 的分层差异，也可以参考本博客的 [Spring AI 缓存分层入门](/articles/spring-ai-cache-layering-for-beginners)。

在 Spring AI 2.x 中，Prompt Caching 通过 `AnthropicCacheOptions` 配置，核心由两部分组成：

#### （1）五种缓存策略（`AnthropicCacheStrategy`）

| 枚举值 | 缓存范围 | 断点占用说明 | 典型适用场景 |
| --- | --- | --- | --- |
| `NONE` | 不启用缓存（默认） | 0 | 每次系统提示词极短、无重复前缀的简单请求 |
| `SYSTEM_ONLY` | 缓存 System 消息与 `AnthropicCitationDocument` 引用文档 | 最多 2 个断点 | 制度问答、合同分析、长规则单轮分析 |
| `TOOLS_ONLY` | 仅缓存 Tool 工具定义 | 1 个断点 | 系统提示词很短且动态，但挂了几十个固定工具的 Agent |
| `SYSTEM_AND_TOOLS` | 分别缓存 System 消息/引用文档 与 Tool 定义 | 最多 3 个断点 | **绝大多数企业 Agent 首选**：规则固定 + 工具固定 |
| `CONVERSATION_HISTORY` | 在 `SYSTEM_AND_TOOLS` 基础上，连同多轮历史消息一起缓存 | 最多 4 个断点（Anthropic 上限） | 长对话多轮推理、多步 Tool Calling 连续交互 |

#### （2）缓存有效期（`AnthropicCacheTtl`）与命中刷新规则

- **`FIVE_MINUTES`（默认 5 分钟）**：写入缓存时按基础输入单价的约 **1.25 倍** 计费，后续命中读取按约 **0.1 倍**（相当于节省约 90%）计费。适合客服对话、在线 Copilot 等请求间隔在几分钟内的场景。
- **`ONE_HOUR`（1 小时）**：写入缓存时按基础输入单价的约 **2.0 倍** 计费，命中读取同样按低折扣（约 **0.1 倍**）计费。适合低频批处理、长间隔多轮任务，避免 5 分钟一到就重新支付一次写入费用。
- **命中刷新（Refresh on Hit）**：每次成功命中缓存（`cacheReadInputTokens > 0`），该缓存条目的 TTL 都会自动重新计时，无需额外写入费用。

#### （3）`multiBlockSystemCaching(true)` 解决什么痛点？

Prompt Caching 遵循**严格前缀匹配原则**：只要断点前面的任意一个字符变了，这个断点及之后的所有缓存都会失效。

很多 Java 项目喜欢在 `SystemMessage` 开头写一句：

```text
当前时间：2026-12-20T07:05:12，当前登录用户：zhangsan。
以下是长达 3,000 字的财务报销制度……
```

**这样写会导致 Prompt Caching 命中率直接归零！** 因为每秒钟时间都在变、每个用户 ID 都不同，整段 `SystemMessage` 的前缀全被污染了。

开启 `multiBlockSystemCaching(true)` 后，配合**静态指令放前、动态变量放后（或放进 UserMessage）**的拆分方式，Spring AI 可以把“不变的静态系统指令块”单独钉在缓存断点里，把“动态变化的上下文块”放在断点之后，从而保住高命中率。

---

### 2. Thinking 模式：为什么从固定 `budget_tokens` 走向 `Adaptive Thinking`？

对于数学计算、复杂 SQL 诊断、多条合同条款交叉核对这类任务，允许模型在正式输出前先“在草稿纸上推导一遍”，准确率会大幅提升。但 Claude 的思考能力在 2025–2026 年间经历了重要的**代际演进**，Java 开发者最容易在这里踩中参数不兼容的坑：

| 思考模式 | Spring AI `AnthropicChatOptions` 写法 | 适用 Claude 模型代际 | 工程特征与注意事项 |
| --- | --- | --- | --- |
| **手动预算模式（Extended Thinking）** | `.thinkingEnabled(budgetTokens)`（如 `4096`，需 `>= 1024` 且 `< maxTokens`） | **Claude 4.5 系列（如 Haiku 4.5 / Sonnet 4.5）必须使用**；Claude 4.6 中已标记 **Deprecated**；Claude 4.7+ 会**直接返回 HTTP 400** | 模型容易把分配的 `budgetTokens` 尽量用满，简单问题也会出现“过度思考（Overthinking）”，增加延迟与费用 |
| **自适应思考模式（Adaptive Thinking）** | `.thinkingAdaptive()` + `.effort(OutputConfig.Effort.HIGH)` | **Claude 4.6 系列（如 Sonnet 4.6 / Opus 4.6）及更新一代官方推荐**；Claude 4.5 上发送会报错 | 由模型根据题目复杂度动态决定“要不要想、想多深”，再由 `effort`（`LOW`/`MEDIUM`/`HIGH`/`MAX`）做全局深度护栏 |
| **显式关闭思考** | `.thinkingDisabled()` | 全系列 | 适合信息抽取、格式转换、简单路由分类等高并发低延迟接口 |

#### Spring AI 2.1 的 `ReasoningPart` 与多轮工具调用回放

在早期手动拼 HTTP 请求的时代，开启 Thinking 后最头疼的是**多轮 Tool Calling**：Anthropic 要求你在下一轮请求里，把上一轮助手输出里的思考块及签名原封不动传回去，否则接口直接报校验错。

在 **Spring AI 2.1** 中，`Message` 已经重构为有序的 `MessagePart` 列表：
- 思考内容与签名会被封装在 **`ReasoningPart`** 中（如果某些思考内容被安全策略脱敏，则带有 `AnthropicChatModel.PAYLOAD_REDACTED_THINKING` 标识的负载）。
- 当你使用 `ChatClient` 配合 `ToolCallingAdvisor` 或会话管理时，Spring AI 会**自动保留并原样回放这些 `ReasoningPart` 及其签名**，不再需要手写解析代码。

---

### 3. 原生 Citations：让模型“指着原文说”，而不是“自己编出处”

传统 RAG 或文档问答常犯的一个错误，是在 System Prompt 里写：“请在每句话末尾用 `[来源: 第X页]` 标明出处。”这种方式存在两个缺陷：
1. 模型为了听话，可能随便编一个页码或段落号；
2. 即使页码对了，前端也无法精确定位到原文哪一段、哪几个字符，很难做出“点击引用高亮原文”的交互。

Anthropic 的 **Citations API** 在底层把文档作为结构化文档块传给模型，模型输出回答时，服务端会附带强类型的 `Citation` 列表，记录：
- 引用了第几个文档（`getDocumentIndex()`）与文档标题（`getDocumentTitle()`）；
- 精确引用的原文片段（`getCitedText()`）；
- 位置类型与人类可读定位描述（`getType()`、`getLocationDescription()`，覆盖纯文本字符区间 `CHAR_LOCATION`、PDF 页码 `PAGE_LOCATION`、自定义内容块 `CONTENT_BLOCK_LOCATION`）。

在 Spring AI 2.x 中，只需要通过 **`AnthropicCitationDocument`** 构建文档并传入 `AnthropicChatOptions.builder().citationDocuments(...)` 即可开启（注意默认是关闭的，必须显式 `.citationsEnabled(true)`）。

---

## 三、适用场景与不适用场景

引入这些特性前，先明确什么时候该用、什么时候别硬上：

| 维度 | 适用场景（推荐使用） | 不适用场景（建议避开） |
| --- | --- | --- |
| **Prompt Caching** | 长 System Prompt（规则/示例 > 1024~2048 tokens）、大量固定 `@Tool` 定义、多轮长对话、对同一份文档连续追问 | 每次请求前缀都完全不同、系统提示词只有一两百字（低于模型最小缓存阈值，开了也白开）、请求间隔数小时以上且只问一次 |
| **Adaptive / Extended Thinking** | 复杂 SQL/代码诊断、多规则合规审计、多步计划制定、需要严密逻辑校验的场景 | 简单文案润色、关键词抽取、固定模板分类（用 `thinkingDisabled()` 或轻量模型更快更省） |
| **Native Citations** | 合同审查、制度合规问答、医学/金融/客服依据核验、需要前端展示“原文高亮溯源”的场景 | 开放式头脑风暴、创意写作、跨百万级文档的大规模语义召回（应先用向量库/混合检索缩窄到几份候选文档，再交给 Citations 精读） |

---

## 四、工程落地思路：设计“企业制度与合同审查助手”

我们用一张工程分层图，看清这三个能力在 Spring Boot 服务里各自站在哪一层：

```text
用户请求 (question, docId, complexityLevel)
  │
  ▼
[1. 文档与上下文准备层]
  ├── 从对象存储/知识库取出候选文档（控制在精读范围内）
  ├── 封装为 AnthropicCitationDocument（citationsEnabled=true）
  └── 拆分：静态法务准则（不变前缀） vs 动态用户信息（放 UserMessage）
  │
  ▼
[2. 选项路由与缓存策略层 (AnthropicChatOptions)]
  ├── cacheOptions: SYSTEM_AND_TOOLS（或单文档多轮追问用 CONVERSATION_HISTORY）
  ├── thinking 策略按业务复杂度路由：
  │     ├── 常规提取 → thinkingDisabled()
  │     └── 深度审查 → thinkingAdaptive() + effort(HIGH)  [Claude 4.6+]
  │                    （若固定使用 Claude 4.5 模型则改用 thinkingEnabled(budget)）
  │
  ▼
[3. 模型调用与观测层 (ChatClient / AnthropicChatModel)]
  ├── 读取 response.getMetadata().getUsage().getNativeUsage()
  │     └── 监控 cacheCreationInputTokens / cacheReadInputTokens 命中率
  ├── 读取 response.getResult().getOutput().getReasoning()（仅内部审计，不直接暴露敏感思考原文）
  └── 读取 response.getMetadata().get("citations") 封装为前端可点击的溯源列表
```

这里有两条非常重要的设计原则：
1. **文档和工具定义越稳，缓存越赚钱**：把会变的业务参数（用户名、当前日期、本次工单号）全部移出静态前缀，放进 `UserMessage` 或独立动态块。
2. **思考深度和模型版本解耦配置**：通过配置属性或路由工厂把“模型 ID”与“对应的 Thinking 参数”绑定在一起，避免换模型后线上突发 `400 Bad Request`。

---

## 五、代码与配置示例（Spring Boot 4.x + Spring AI 2.x）

> 以下代码示例基于 Spring AI 2.0 / 2.1 官方参考文档 API 整理；`ContractReviewService` 等业务服务类为演示用工程封装，实际接入时请结合项目锁定的 BOM 版本验证编译。

### 1. Maven 依赖配置

在 Spring Boot 4.x + Java 21 项目中引入 Spring AI BOM 与 Anthropic Starter：

```xml
<properties>
    <java.version>21</java.version>
    <!-- 请以团队锁定的 Spring AI 2.0.x / 2.1.x 稳定版本为准 -->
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
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-anthropic</artifactId>
    </dependency>
</dependencies>
```

### 2. `application.yml` 基础配置

```yaml
spring:
  ai:
    anthropic:
      api-key: ${ANTHROPIC_API_KEY}
      chat:
        options:
          model: claude-sonnet-4-6
          max-tokens: 4096
          cache-options:
            strategy: SYSTEM_AND_TOOLS
            multi-block-system-caching: true
          # 注意：Spring AI 2.x 对新版 Claude 启用思考或现代模式时，
          # 请不要再配置已弃用的 temperature / top-p / top-k，否则会打印 WARN 日志并被忽略
```

### 3. 场景一：Prompt Caching 隔离动态参数 + 监控真实命中率

很多同学配置完 `SYSTEM_AND_TOOLS` 后，从不检查到底有没有缓存成功。**正确做法是在服务层读取 `com.anthropic.models.messages.Usage`，把缓存创建和缓存读取 Token 打进日志与监控指标。**

```java
import com.anthropic.models.messages.Usage;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.ai.anthropic.AnthropicCacheOptions;
import org.springframework.ai.anthropic.AnthropicCacheStrategy;
import org.springframework.ai.anthropic.AnthropicCacheTtl;
import org.springframework.ai.anthropic.AnthropicChatOptions;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.metadata.ChatResponseMetadata;
import org.springframework.ai.chat.messages.MessageType;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.stereotype.Service;

@Service
public class PolicyAssistantService {

    private static final Logger log = LoggerFactory.getLogger(PolicyAssistantService.class);

    // 静态长规则：保持一字不改，长度需超过模型最小缓存前缀阈值（通常 >= 1024~2048 tokens）
    private static final String STATIC_COMPLIANCE_SYSTEM_PROMPT = """
            你是企业法务与差旅报销合规审查助手。
            请严格依据公司最新合规手册与员工等级条款逐条核查……
            （此处省略约 2,000 tokens 的标准审批准则、风控口径与输出格式约束）
            """;

    private final ChatClient chatClient;

    public PolicyAssistantService(ChatClient.Builder builder) {
        this.chatClient = builder.build();
    }

    public String askWithCacheMetrics(String employeeLevel, String question) {
        AnthropicCacheOptions cacheOptions = AnthropicCacheOptions.builder()
                .strategy(AnthropicCacheStrategy.SYSTEM_AND_TOOLS)
                // 对低频但连续的审查作业，可按需为 SYSTEM 指定 1 小时 TTL；高频交互保持默认 5 分钟即可
                .messageTypeTtl(MessageType.SYSTEM, AnthropicCacheTtl.FIVE_MINUTES)
                .multiBlockSystemCaching(true)
                .build();

        AnthropicChatOptions options = AnthropicChatOptions.builder()
                .model("claude-sonnet-4-6")
                .maxTokens(2048)
                .cacheOptions(cacheOptions)
                .build();

        // 关键技巧：把每次都会变的 employeeLevel 放进 UserMessage，不要拼进 STATIC_COMPLIANCE_SYSTEM_PROMPT
        String dynamicUserPrompt = """
                员工职级：%s
                咨询问题：%s
                """.formatted(employeeLevel, question);

        ChatResponse response = chatClient.prompt()
                .system(STATIC_COMPLIANCE_SYSTEM_PROMPT)
                .user(dynamicUserPrompt)
                .options(options)
                .call()
                .chatResponse();

        logCacheUsage(response.getMetadata());
        return response.getResult().getOutput().getText();
    }

    private void logCacheUsage(ChatResponseMetadata metadata) {
        if (metadata == null || metadata.getUsage() == null) {
            return;
        }
        Object nativeUsage = metadata.getUsage().getNativeUsage();
        if (nativeUsage instanceof Usage anthropicUsage) {
            long created = anthropicUsage.cacheCreationInputTokens().orElse(0L);
            long read = anthropicUsage.cacheReadInputTokens().orElse(0L);
            log.info("Anthropic prompt cache usage - created: {}, read: {}", created, read);
        }
    }
}
```

**怎么看日志判断是否生效？**
- **第一次请求**：`created > 0`、`read == 0`，说明断点前缀已成功写入缓存。
- **TTL 内后续请求**：`created == 0`、`read > 0`，说明真正命中了前缀缓存，省钱与降延迟已经生效。
- **如果两者连续多次都为 `0`**：说明你的前缀低于该模型的最小 Token 阈值，或者前缀内容每次都在悄悄变化，缓存被静默跳过了。

### 4. 场景二：按任务复杂度路由 Thinking 模式（兼顾 4.5 与 4.6+ 模型）

下面演示如何在 Java 里根据任务类型与模型代际，安全地选择 `thinkingDisabled()`、`thinkingAdaptive()` 或 `thinkingEnabled(budget)`：

```java
import com.anthropic.models.messages.OutputConfig;
import org.springframework.ai.anthropic.AnthropicChatOptions;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.messages.AssistantMessage;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.stereotype.Service;

@Service
public class ContractReviewThinkingService {

    public enum ReviewDepth {
        QUICK_EXTRACT,   // 简单字段提取：关闭思考，追求低延迟
        DEEP_AUDIT       // 复杂条款冲突排查：开启自适应思考
    }

    private final ChatClient chatClient;

    public ContractReviewThinkingService(ChatClient.Builder builder) {
        this.chatClient = builder.build();
    }

    public String reviewContract(String modelId, ReviewDepth depth, String contractClause) {
        AnthropicChatOptions.Builder optionsBuilder = AnthropicChatOptions.builder()
                .model(modelId)
                .maxTokens(8192);

        if (depth == ReviewDepth.QUICK_EXTRACT) {
            optionsBuilder.thinkingDisabled();
        } else if (supportsAdaptiveThinking(modelId)) {
            // Claude 4.6+ 推荐：Adaptive Thinking + Effort 控制，避免固定预算导致过度思考或 400 报错
            optionsBuilder.thinkingAdaptive()
                    .effort(OutputConfig.Effort.HIGH);
        } else {
            // Claude 4.5（如 claude-haiku-4-5）仍需使用显式 budgetTokens（>= 1024 且 < maxTokens）
            optionsBuilder.thinkingEnabled(4096);
        }

        ChatResponse response = chatClient.prompt()
                .user("请审查以下合同违约金与解除权条款是否存在冲突：\n" + contractClause)
                .options(optionsBuilder.build())
                .call()
                .chatResponse();

        AssistantMessage output = response.getResult().getOutput();
        // Spring AI 2.1 中可通过 output.getReasoning() 读取思考摘要用于内部日志或排障（注意不要直接原样展示给终端用户）
        // 若需要把多轮消息回放给模型（尤其是带有 Tool Calling 时），请保留完整的 AssistantMessage
        return output.getText();
    }

    private boolean supportsAdaptiveThinking(String modelId) {
        // 示例判断：实际工程建议维护在配置中心的模型能力元数据表中
        return modelId.contains("4-6") || modelId.contains("4-7") || modelId.contains("5-");
    }
}
```

> **关于读取 `ReasoningPart` 的补充说明**：在 Spring AI 2.1 中，调用 `output.getReasoning()` 会返回 `List<ReasoningPart>`。你可以遍历它查看推理摘要文本（`reasoning.text()`），若遇到安全脱敏的思考块，Spring AI 提供了 `AnthropicChatModel.PAYLOAD_REDACTED_THINKING` 标识用于区分。不要把它当作“必然完整、可展示给终端用户的标准思维链”，其主要价值在于内部审计与多轮工具调用时由框架完整回放。

### 5. 场景三：用 `AnthropicCitationDocument` 实现原生文档溯源问答

当需要让 Claude 基于上传的制度文件或合同 PDF 给出“有据可查”的回答时，可以把文档交给 `AnthropicCitationDocument`，并与 `SYSTEM_ONLY` 缓存组合使用：

```java
import java.util.List;
import org.springframework.ai.anthropic.AnthropicCacheOptions;
import org.springframework.ai.anthropic.AnthropicCacheStrategy;
import org.springframework.ai.anthropic.AnthropicChatOptions;
import org.springframework.ai.anthropic.AnthropicCitationDocument;
import org.springframework.ai.anthropic.Citation;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.stereotype.Service;

@Service
public class GroundedPolicyQaService {

    private final ChatClient chatClient;

    public GroundedPolicyQaService(ChatClient.Builder builder) {
        this.chatClient = builder.build();
    }

    public AnswerWithCitations answerFromPolicy(String policyTitle, String policyText, String question) {
        // 支持 plainText(...)、pdfFile(...)、customContent(...) 三种输入形态
        AnthropicCitationDocument policyDoc = AnthropicCitationDocument.builder()
                .plainText(policyText)
                .title(policyTitle)
                .citationsEnabled(true) // 默认为 false，必须显式开启；同一次请求内的所有文档开关必须一致
                .build();

        AnthropicChatOptions options = AnthropicChatOptions.builder()
                .model("claude-sonnet-4-6")
                .maxTokens(2048)
                .citationDocuments(policyDoc)
                // SYSTEM_ONLY 会连同 citationDocuments 一起加入前缀缓存，适合对同一份文档连续提多个问题
                .cacheOptions(AnthropicCacheOptions.builder()
                        .strategy(AnthropicCacheStrategy.SYSTEM_ONLY)
                        .build())
                .build();

        ChatResponse response = chatClient.prompt()
                .user(question)
                .options(options)
                .call()
                .chatResponse();

        String answer = response.getResult().getOutput().getText();
        List<Citation> citations = extractCitations(response);

        List<String> sources = citations.stream()
                .map(c -> "[%s | %s] %s".formatted(
                        c.getDocumentTitle(),
                        c.getLocationDescription(),
                        c.getCitedText()))
                .toList();

        return new AnswerWithCitations(answer, sources);
    }

    @SuppressWarnings("unchecked")
    private List<Citation> extractCitations(ChatResponse response) {
        Object raw = response.getMetadata().get("citations");
        if (raw instanceof List<?> list) {
            return (List<Citation>) list;
        }
        return List.of();
    }

    public record AnswerWithCitations(String answer, List<String> sources) {
    }
}
```

---

## 六、常见坑与排查清单

1. **只开了 `cacheOptions`，结果 `cacheCreationInputTokens` 和 `cacheReadInputTokens` 一直是 0**
   - **原因**：前缀长度没有达到当前模型的最小缓存 Token 阈值，或动态内容（时间戳、UUID、随机排序的工具列表）写在了前缀最前面。
   - **排查**：检查工具列表顺序是否确定（不要用无序 `HashSet` 组装工具），把动态变量全部移到断点之后，确保静态前缀满足最小长度要求。

2. **在 `4.6` 或更新模型上沿用老博客里的 `.thinkingEnabled(4000).temperature(1.0)`**
   - **原因**：第一，Spring AI 2.x 的 Anthropic 集成已经把 `temperature` 等采样配置标记为弃用，设置后会打 WARN 日志并被忽略；第二，Anthropic 在 Claude 4.6 中已弃用固定 `budget_tokens`，在 4.7+ 等更新代际中直接传 `budget_tokens` 会被 API 以 `400` 拒绝；而在 4.5 模型上传 `thinkingAdaptive()` 同样会报错。
   - **解决**：把模型能力元数据（是否支持 `adaptive`）抽进配置，新模型优先使用 `thinkingAdaptive()` + `effort(...)`。

3. **开启 `maxTokens` 小于或接近 `thinkingEnabled(budget)`**
   - **原因**：使用手动预算模式时，Anthropic 要求 `budget_tokens >= 1024` 且必须严格小于 `max_tokens`（否则没有空间输出正式答案），违反会直接报错。
   - **解决**：若必须使用预算模式，确保 `maxTokens` 至少比 `budgetTokens` 大出足够的正式回答空间（例如 `maxTokens = 8192`，`budgetTokens = 4096`）。

4. **同一次请求中有的文档开了 `citationsEnabled(true)`，有的没开，或者中途反复切换开关**
   - **原因**：Anthropic 协议要求单次请求内所有文档的引用开关必须一致；同时，开启/关闭 Citations 会改变底层提示词框架，导致原本命中的系统缓存瞬间失效。
   - **解决**：需要溯源的接口统一开启 Citations，日常纯对话接口统一关闭，不要在同一个缓存前缀下反复切换开关。

5. **为了省钱给所有模型请求都开启 `ONE_HOUR` 缓存**
   - **原因**：1 小时 TTL 的缓存写入单价（约 2.0x）高于 5 分钟 TTL（约 1.25x）。如果某份文档或前缀只会被问 1～2 次，用 `ONE_HOUR` 反而比不缓存更贵。
   - **解决**：默认用 `FIVE_MINUTES`，只有经过线上统计确认“同一前缀在 5~60 分钟之间会被高频复用多次”的批处理或工作台场景，才切换为 `ONE_HOUR`。

6. **在 Spring AI 2.1 多轮工具调用中，只把 `getText()` 存进数据库**
   - **原因**：丢掉了 `ToolCallPart` 与带有加密签名的 `ReasoningPart`，下一轮恢复对话或回放给 Anthropic 时会破坏上下文完整性甚至校验失败。
   - **解决**：持久化层务必保留完整消息部件（或直接采用 Spring AI 2.1 Session API），`getText()` 只用来给前端展示最终文本。

---

## 七、给 Java 新手的三步落地建议

如果你刚准备把 Anthropic Claude 引入生产级 Spring Boot 项目，建议按下面顺序渐进落地，最稳妥也最容易出效果：

1. **第一步：先打通观测，再谈省钱**
   先用 `spring-ai-starter-model-anthropic` 跑通对话，把 `Usage.cacheCreationInputTokens()` 与 `cacheReadInputTokens()` 接入日志或 Micrometer 指标。没有量化数字，就无法验证 Prompt Caching 是否真命中。
2. **第二步：先切 `SYSTEM_AND_TOOLS` + 剥离动态前缀**
   先把系统提示词里的“动态变量”剥离到 `UserMessage`，启用 `AnthropicCacheStrategy.SYSTEM_AND_TOOLS` 与 `FIVE_MINUTES` TTL。通常仅这一步就能覆盖 70% 以上的稳定上下文前缀。
3. **第三步：按接口分级开启 `Adaptive Thinking` 与 `Citations`**
   不要全局一刀切开启深度思考或引用：普通路由/抽取继续 `thinkingDisabled()`；复杂分析走 `thinkingAdaptive()` + `effort(...)`；只有面向合同、制度、合规核验的精读接口才启用 `AnthropicCitationDocument` 返回结构化 `Citation`。

---

## 八、总结

在 Spring AI 2.x 体系下用好 Anthropic Claude，核心不再是“写一段神奇的 Prompt”，而是把三个工程开关用对位置：

- **Prompt Caching（`AnthropicCacheOptions`）** 管“重复前缀的成本与首字延迟”，关键在于保持前缀绝对稳定并监控 `cacheReadInputTokens`；
- **Adaptive / Extended Thinking（`thinkingAdaptive` / `thinkingEnabled`）** 管“复杂推理的上限与性价比”，关键在于按任务复杂度分级、按模型代际选对模式；
- **Native Citations（`AnthropicCitationDocument`）** 管“关键事实的可追溯性”，让答案的依据从大模型“嘴上承诺”变成后端可解析、前端可高亮的结构化证据。

把这三步串起来，你的 Java AI 服务就能同时在**成本可控、推理可靠、结果可审计**三个维度迈过生产门槛。

---

## 九、参考资料

- [Spring AI 官方文档：Anthropic Chat（Spring AI 2.1 Reference）](https://docs.spring.io/spring-ai/reference/2.1/api/chat/anthropic-chat.html)
- [Spring AI 官方文档：Anthropic Chat（Spring AI 2.0 Reference）](https://docs.spring.io/spring-ai/reference/2.0/api/chat/anthropic-chat.html)
- [Spring 官方博客：Spring AI 2.0 / 2.1 发布与特性说明](https://spring.io/blog)
- [Anthropic 官方文档：Prompt Caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
- [Anthropic 官方文档：Extended Thinking 与 Adaptive Thinking](https://platform.claude.com/docs/en/build-with-claude/extended-thinking)
- [Anthropic 官方文档：Citations](https://platform.claude.com/docs/en/build-with-claude/citations)
