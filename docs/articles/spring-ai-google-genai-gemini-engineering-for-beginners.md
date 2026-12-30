---
title: Spring AI + Google GenAI 工程化入门：用 Context Caching、Thinking 分级与 Google Search Grounding 打造可溯源的 Gemini 应用
description: 面向有 Java 与 Spring Boot 基础的开发者，系统拆解 Spring AI 2.x 集成 Google GenAI（Gemini）的核心工程能力：API Key 与 Vertex AI 无缝切换、Implicit/Explicit Context Caching 缓存降本、Thinking 分级与 ReasoningPart 回放，以及 Google Search Grounding 实时联网溯源，并提供可落地的 Spring Boot 配置、Java 代码示例与避坑指南。
date: 2026-12-21
tags:
  - Spring AI
  - Google GenAI
  - Gemini
  - Context Caching
  - Thinking
  - Google Search Grounding
  - Spring Boot
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L2-实战
articleType: practice
---

# Spring AI + Google GenAI 工程化入门：用 Context Caching、Thinking 分级与 Google Search Grounding 打造可溯源的 Gemini 应用

很多 Java 开发者在 Spring Boot 里接入 Gemini 时，往往会按早期的习惯搜索教程，结果一上来就踩进两个历史包袱：要么引入了旧的 Vertex AI 专属 Starter，导致本地想用 AI Studio API Key 调试时发现配置完全不通用；要么直接把几万字的规范文档和问题一股脑塞进 `ChatClient`，结果每次请求都在为重复前缀付全价、简单分类题也在做深度推理、问起今年新发布的监管政策又因为模型知识截止时间而“一本正经地胡说八道”。

好消息是，**Spring AI 2.x** 已经通过 **`spring-ai-starter-model-google-genai`** 统一了基于官方 **Google GenAI Java SDK（`com.google.genai`）** 的接入层。同一套业务代码，本地用 API Key 跑通，上线只需改几行 YAML 就能无缝切到企业级 Google Cloud Vertex AI；同时还把 Gemini 的 **Context Caching（上下文缓存）**、**Thinking 分级控制（`thinkingLevel` / `thinkingBudget`）** 和 **Google Search Grounding（搜索增强与溯源）** 封装成了强类型的 `GoogleGenAiChatOptions`。

> **版本与边界说明**：本文依据截至 **2026 年 12 月** 可核对的 Spring AI 2.0 / 2.1 官方参考文档（`docs.spring.io/spring-ai/reference`）、`spring-projects/spring-ai` 源码以及 Google Gemini API 官方文档编写。
> 1. **平台基线**：Spring AI 2.0 / 2.1 以 **Java 21+** 与 **Spring Boot 4.0 / 4.2** 为基线。如果你仍停留在 Spring AI 1.x / Spring Boot 3.x，早期只面向 GCP 的 `spring-ai-starter-model-vertex-ai-gemini` 在配置前缀和底层 SDK（`com.google.cloud.vertexai`）上与本文的 `spring-ai-starter-model-google-genai` 不同。
> 2. **Spring AI 2.1 的 Google GenAI 变化**：Spring AI 2.1 将 Google GenAI Java SDK 升级至 2.x（`2.7.0+`），使用 API Key 的 Gemini Developer API 默认端点已从 `v1beta` 切换至稳定版 `v1`，认证头也由 `X-Api-Key` 调整为 `Authorization: Bearer`；同时 `AssistantMessage` 已演进为有序 `MessagePart` 列表，思考内容通过 `getReasoning()`（`ReasoningPart`）读取，旧版 `GoogleGenAiChatModel.THOUGHT_METADATA_KEY` 已移除。
> 3. **模型代际与功能边界**：截至 2026 年 12 月，Google AI Studio 已将旧版 `gemini-2.5-flash` 与 `gemini-3.5-flash` / `3.7-flash` 标记为弃用，官方主推 `gemini-3.8-flash`、`gemini-3.6-flash` 以及 Gemini 4 系列（如 `gemini-4-carbon`、`gemini-4-neon`、`gemini-4-argon`）。其中 **Gemini 4 模型与 Interactions API 仅支持 Implicit Caching，不支持 Explicit Caching（手动创建缓存对象）**；Spring AI 的 `includeServerSideToolInvocations` 仅支持 Gemini Developer API（MLDev），不支持 Vertex AI。
> 4. **示例代码边界**：下文的 `ComplianceIntelligenceService`、`GeminiCacheWarmer` 等类为贴合企业 Java 场景的示例骨架；不同 Spring AI 2.x 小版本中 `groundingMetadata` 在 `ChatResponseMetadata` 里的原始对象类型可能随底层 SDK 包装略有差异，文中会给出防御性提取写法。

---

## 一、背景与问题：接通 Gemini 对话后，为什么离生产级还有三道坎？

假设你在为一家跨境电商或金融科技公司开发**“企业合规与实时情报助手”**。它每天要同时回答两类问题：

- **内部长文档合规问答**：基于一份 3 万 Token 的《平台风控与合规白皮书》和 20 个风控规则清单，回答运营同学的日常提问；
- **外部实时政策检索**：当业务询问“欧盟或目标市场本月最新发布的数字服务或税务细则”时，需要联网获取最新公开信息并给出可点击核验的出处链接。

如果只用最朴素的 `chatClient.prompt().user(...).call().content()`，上线一周内你就会遇到三类典型问题：

| 工程痛点 | 朴素调用的真实代价 | Google GenAI + Spring AI 2.x 的原生解法 |
| --- | --- | --- |
| **大上下文重复计费与首字慢** | 每次提问都要把 3 万 Token 的制度原文重新发一遍并按全价计费，成本高且首字等待时间长 | **Context Caching**：前缀稳定即可触发 **Implicit Caching** 自动打折；针对支持的 Gemini 3 / 2.5 模型，还可用 `GoogleGenAiCachedContentService` 做 **Explicit Caching** 锁定 TTL |
| **推理深度“一刀切”** | 不开 Thinking 遇到复杂交叉条款会漏判；默认全开 `HIGH` 思考，简单问答也会耗费大量思考 Token、拖慢 P99 延迟 | **Thinking 分级与按需关闭**：通过 `GoogleGenAiChatOptions.thinkingLevel(...)`（`MINIMAL`/`LOW`/`MEDIUM`/`HIGH`）按接口复杂度动态分级，并用 `ReasoningPart` 保留思路与签名 |
| **知识截止与联网幻觉** | 遇到今年新政策模型只能靠旧训练记忆猜测；自己用爬虫拼搜索结果又容易格式错乱、缺少准确引用定位 | **Google Search Grounding**：开启 `googleSearchRetrieval(true)` 由模型服务端完成检索、综合与引用生成，从 `groundingMetadata` 获取真实搜索词与来源链接 |

在 Java 微服务体系里，把这三件事拆开配置、统一收口到 Spring Boot 配置层和 Service 路由层，比堆砌几千字 Prompt 要稳得多。

---

## 二、核心概念：面向 Java 开发者的四大工程基石

初次把 Gemini 接入 Spring Boot 时，先用 Java 工程师熟悉的架构语言把四个核心概念对应起来。

### 1. 统一的 `spring-ai-starter-model-google-genai`：一套代码，两套认证后端

过去在 Spring AI 1.x 生态里，开发者经常困惑“到底该用 Gemini API 还是 Vertex AI”，因为两者的 Starter、依赖库和 Option 类并不完全一样——就像本地开发用 H2、生产用 MySQL 却被迫写两套 DAO。

在 Spring AI 2.x 中，**`spring-ai-starter-model-google-genai`** 底层统一使用 Google 官方 Java SDK（`com.google.genai.Client`），通过配置即可在两种后端之间切换：

| 认证后端模式 | 核心配置项 | 适用阶段与特点 |
| --- | --- | --- |
| **Gemini Developer API** | `spring.ai.google.genai.api-key` | 本地开发、快速原型、中小规模业务；直接从 Google AI Studio 申请 Key，支持 `includeServerSideToolInvocations` 等开发者特性 |
| **Google Cloud Vertex AI** | `spring.ai.google.genai.project-id` + `location`（配合 ADC 或服务账号） | 生产级企业部署、GCP VPC/IAM 权限管控、数据驻留合规与企业配额管理 |

业务层始终只注入 Spring AI 的 `ChatClient` 或 `GoogleGenAiChatModel`，环境切换完全收敛在 `application-{profile}.yml`。

### 2. Context Caching：Implicit（隐式）与 Explicit（显式）怎么选？

和 Redis 结果缓存（“一模一样的问题直接跳过模型返回上次答案”）不同，Gemini 的 **Context Caching** 缓存的是**大模型对“大段重复输入前缀”的注意力计算状态**。模型依然会结合后面的新问题生成新答案，但命中缓存的输入 Token 价格会大幅下降。

> 如果你想系统对比 Redis 业务缓存、语义缓存与前缀缓存的架构分层，可以参考本博客的 [Spring AI 缓存分层入门](/articles/spring-ai-cache-layering-for-beginners)。

Gemini 提供了两种上下文缓存机制，选型前必须分清它们的边界：

| 维度 | Implicit Caching（隐式缓存） | Explicit Caching（显式缓存） |
| --- | --- | --- |
| **开启方式** | **Gemini 2.5 及更新模型默认自动开启**，无需创建缓存对象 | 开发者通过 `GoogleGenAiCachedContentService` 显式调用 `create(...)` 创建缓存并拿到 `cachedContentName` |
| **最小 Token 门槛** | Gemini 3.6 / 3.8 / 4 为 **4,096 tokens**；Gemini 2.5 为 **2,048 tokens** | 取决于模型与文档规格（传统显式缓存常见门槛较高，如约 **32,768 tokens** 级别，具体以当前模型文档为准） |
| **计费与折扣特征** | 命中即享缓存折扣，**无额外小时存储费**（如 `gemini-3.8-flash` 缓存读取为标准输入价的 10%，即省 90%） | 命中同样享受大幅读折扣，但需要按缓存体积与存留时间支付**存储费**（如 `gemini-3.8-flash` 约 `$0.50 / 1M tokens / 小时`，2027 年 1 月起调整为 `$1.00`） |
| **模型支持边界** | 支持 Gemini 2.5 / 3.x / 4 全系列 | **仅支持部分 Gemini 3 与 2.5 模型的 `generateContent` API；Gemini 4 模型与 Interactions API 不支持显式缓存** |
| **适合场景** | 绝大多数标准对话、固定 System Prompt、Agent 多轮工具调用 | 需要对一份超长 PDF、代码库或视频在 1~2 小时内做高确定性反复问答（且使用 Gemini 3/2.5） |

**Java 开发者最容易忽略的隐式缓存技巧**：
1. **把静态长内容放在 Prompt 最前面**（如 System Prompt、企业规范原文、固定工具定义），把每次变化的用户问题和当前时间戳放到最后面；只要前缀在前 4,096+ Token 区间内发生变化，隐式缓存就会失效。
2. **短时间内集中发送相似前缀请求**：隐式缓存依赖服务端前缀热度，短周期内高频复用同一前缀命中率最高；你可以通过响应的用量统计字段观察缓存命中 Token 数。

### 3. Thinking 分级：`thinkingLevel`、`thinkingBudget` 与 `ReasoningPart`

Gemini 2.5、3.x 和 4 系列默认具备内部“思考（Thinking）”能力，在输出最终答案前先进行隐式推理。但在工程里，**思考 Token 也是按输出单价（Output Price）计费且直接拉长接口响应时间的**。

Spring AI 的 `GoogleGenAiChatOptions` 提供了两套思考控制参数，注意它们**互斥且对应不同模型代际**：

| 参数 | Spring AI 写法 | 适用模型代际与常见取值 | 工程建议 |
| --- | --- | --- | --- |
| **`thinkingLevel`** | `.thinkingLevel(GoogleGenAiThinkingLevel.LOW)` | **Gemini 3.x / 4 系列官方主推**；枚举含 `MINIMAL`、`LOW`、`MEDIUM`、`HIGH`（部分模型如 `gemini-4-neon` 支持到 `xhigh`，而 **`gemini-3.8-flash` 不支持 `MINIMAL`，仅支持 `low`/`medium`/`high`**） | 按业务难度路由：简单抽取/分类用 `LOW`（或支持模型的 `MINIMAL`），常规问答用 `MEDIUM`，复杂审计用 `HIGH` |
| **`thinkingBudget`** | `.thinkingBudget(2048)` | **Gemini 2.5 系列历史模型**使用，按 Token 数量设定思考预算上限（如 `0` 关闭或 `1024`~`8192`） | 仅在维护存量 2.5 模型时使用；切勿与 `thinkingLevel` 同时配置 |
| **`includeThoughts`** | `.includeThoughts(true)` | 开关布尔值，控制是否在响应中返回思考摘要/开启思考签名传递 | 当需要给前端展示“推理过程”，或在**多轮 Tool Calling** 中回放思考签名防止校验报错时开启 |

#### Spring AI 2.1 的 `ReasoningPart` 与 Thought Signature（思考签名）

为什么多轮工具调用时开着 Thinking 容易报错？因为 Gemini 模型会在带思考的响应里附带加密的 **`thoughtSignature`（思考签名）**，用于向服务端证明下一轮传回的推理上下文是完整未被篡改的。

在 **Spring AI 2.1** 中，`AssistantMessage` 内部已经改造成有序的 `MessagePart` 列表（包含 `TextPart`、`ReasoningPart`、`ToolCallPart` 等）：
- 读取模型的思考摘要时，不再查旧版元数据键，而是直接调用 **`assistantMessage.getReasoning()`** 拿到 `List<ReasoningPart>`；
- 底层思考签名会被封装为不透明负载（`OpaquePayload`）保留在消息部分中，配合 Spring AI 的会话与工具调用循环自动回放。

### 4. Google Search Grounding：让 Gemini 联网并带回真实出处

对于“今天某监管机构发了什么新规”“某开源框架最新版本是多少”这类强时效性问题，自己写一套“Google 搜索爬虫 + 网页清洗 + 向量库”不仅维护成本高，延迟也高。

开启 Gemini 的 **Google Search Grounding** 后，整个链路在 Google 服务端一次完成：
1. 模型判断当前问题是否需要联网检索；
2. 需要时自动生成一条或多条搜索 Query 并执行 Google Search；
3. 模型综合检索网页结果生成回答，同时在响应中返回 **`groundingMetadata`**（包含 `webSearchQueries`、`groundingChunks` 来源网页标题与 URL 等）。

> **计费提醒**：根据 Google 官方定价（2026 年 12 月），Gemini 3 及更新模型的 Grounding with Google Search 提供每月 **5,000 次免费搜索请求**（所有 Gemini 3+ 模型共享，且受每日限额约束），超出后按 **$14 / 1,000 次搜索请求** 计费，注意单次复杂提问模型可能发起多次搜索 Query，按实际检索次数计费。

---

## 三、适用场景与不适用场景

在决定把这套 Gemini 能力组合引入 Spring Boot 项目前，先把边界划清楚：

| 维度 | 适用场景（推荐使用） | 不适用场景（建议避开） |
| --- | --- | --- |
| **Context Caching** | 每次请求都携带数千~数万字固定规范/代码库/示例；客服或内审系统对同一长上下文高频追问 | 每次提示词完全动态拼装、重复前缀不足 `4,096` tokens；或纯一次性离线总结任务 |
| **Thinking 分级** | 同一个应用里既有高并发轻量接口（分类/标签/摘要），又有低并发复杂接口（合规审查/SQL 排障） | 所有请求都很简单且追求极致首字延迟（直接用 `LOW` / 轻量模型即可） |
| **Google Search Grounding** | 需要公开互联网最新事实、政策动态、产品公告、且要求给出可核验来源 URL 的问答 | 查询**企业内部私有数据库、内网 Wiki、未公开财务报表**（私有数据必须走企业内部 RAG 或 `@Tool` 接口，不能靠公网搜索） |

> **与自建 RAG 的关系**：Google Search Grounding 解决的是**公开互联网的实时事实**；企业内部私有知识库依然需要基于向量检索与权限隔离的 RAG（参见 [Spring AI RAG 权限隔离入门](/articles/spring-ai-rag-authorization-isolation-for-beginners)）。两者在同一个 Agent 里往往是互补的——内部制度走本地 VectorStore / Explicit Cache，外部新闻走 Google Search Grounding。

---

## 四、工程落地思路：设计“企业合规与实时情报助手”

为了把上面几个特性串成一个可上线的 Spring Boot 模块，我们按**请求入口 -> 路由分级 -> 缓存/搜索增强 -> 观测溯源**四层来设计：

```text
用户请求 (question, mode: FAST_TRIAGE | COMPLIANCE_AUDIT | LIVE_INTEL, cachedDocName)
  │
  ▼
[1. 策略路由层（Java Service）]
  ├─ FAST_TRIAGE（轻量分诊）：gemini-3.8-flash + thinkingLevel=LOW + 关闭联网
  ├─ COMPLIANCE_AUDIT（合规精审）：gemini-3.8-flash + thinkingLevel=HIGH + includeThoughts=true
  │                              + 绑定 Explicit/Implicit 长文档缓存前缀
  └─ LIVE_INTEL（实时情报）：gemini-3.8-flash + thinkingLevel=MEDIUM + googleSearchRetrieval=true
  │
  ▼
[2. Spring AI 调用层（ChatClient + GoogleGenAiChatOptions）]
  │  └─ 静态 System Prompt 置顶（保护隐式前缀缓存） + 动态问题置底
  ▼
[3. Google GenAI SDK 通道（API Key 本地开发 / Vertex AI 生产环境）]
  │
  ▼
[4. 响应解析与审计层]
     ├─ 正文回答：response.getResult().getOutput().getText()
     ├─ 思考摘要：response.getResult().getOutput().getReasoning()
     ├─ 溯源信息：metadata.get("groundingMetadata")（提取搜索词与来源 URL）
     └─ 成本与命中：记录 Usage 与 cachedTokens 指标
```

这套结构最大的好处是：**模型的思考深度、缓存策略和联网权限完全由 Java 后端枚举控制**，前端或大模型自己无法随意越权打开高成本配置。

---

## 五、Spring Boot + Spring AI 实战配置与代码

### 1. Maven 依赖（Spring AI 2.x + Spring Boot 4.x）

首先确保项目已引入 Spring AI 2.x BOM，然后添加统一的 Google GenAI Starter：

```xml
<dependencyManagement>
    <dependencies>
        <dependency>
            <groupId>org.springframework.ai</groupId>
            <artifactId>spring-ai-bom</artifactId>
            <version>2.1.0</version> <!-- 请替换为项目实际采用的 2.0.x / 2.1.x 稳定版本 -->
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
        <artifactId>spring-ai-starter-model-google-genai</artifactId>
    </dependency>
</dependencies>
```

### 2. 双环境配置（`application.yml`）

利用 Spring Boot Profile，一套代码同时兼容本地 API Key 调试与生产 Vertex AI 部署：

```yaml
spring:
  application:
    name: gemini-compliance-assistant
  ai:
    google:
      genai:
        # 本地默认走 Gemini Developer API（从 Google AI Studio 获取）
        api-key: ${GEMINI_API_KEY:}
        chat:
          options:
            # 截至 2026-12 主推的稳定 Flash 模型，支持 1M 上下文、Thinking 分级与 Grounding
            model: gemini-3.8-flash
            temperature: 0.2
            max-output-tokens: 8192
            # 注意：gemini-3.8-flash 仅支持 LOW / MEDIUM / HIGH，不支持 MINIMAL
            thinking-level: MEDIUM

---
spring:
  config:
    activate:
      on-profile: prod
  ai:
    google:
      genai:
        # 生产环境清空 api-key，改用 GCP Vertex AI（需提前配置 ADC 或服务账号凭据）
        api-key: ""
        project-id: ${GCP_PROJECT_ID}
        location: ${GCP_LOCATION:us-central1}
        chat:
          options:
            model: gemini-3.8-flash
            thinking-level: MEDIUM
```

### 3. 显式 Context Caching 服务（适用于支持的 Gemini 3 / 2.5 模型）

如果你有一份超过门槛的静态合规手册，希望在 Gemini 3 系列上使用**显式缓存**锁定 1 小时 TTL（再次提醒：如果未来切到 Gemini 4 模型，需关闭显式缓存，改靠静态前缀置顶触发 Implicit Caching），可以直接注入 Spring AI 自动装配的 `GoogleGenAiCachedContentService`：

```java
package com.llcode.gemini.service;

import com.google.genai.types.Content;
import com.google.genai.types.Part;
import java.time.Duration;
import java.util.List;
import org.springframework.ai.google.genai.cache.CachedContentRequest;
import org.springframework.ai.google.genai.cache.CachedContentUpdateRequest;
import org.springframework.ai.google.genai.cache.GoogleGenAiCachedContent;
import org.springframework.ai.google.genai.cache.GoogleGenAiCachedContentService;
import org.springframework.stereotype.Service;

@Service
public class GeminiCacheService {

    private final GoogleGenAiCachedContentService cachedContentService;

    public GeminiCacheService(GoogleGenAiCachedContentService cachedContentService) {
        this.cachedContentService = cachedContentService;
    }

    /**
     * 为固定长文档创建显式 Context Cache（仅适用于支持的 Gemini 3 / 2.5 模型，且需满足模型最小 Token 门槛）。
     */
    public String createPolicyCache(String model, String systemRule, String policyDocument, Duration ttl) {
        CachedContentRequest request = CachedContentRequest.builder()
                .model(model)
                .displayName("enterprise-compliance-policy")
                .systemInstruction(Content.fromParts(Part.fromText(systemRule)))
                .contents(List.of(
                        Content.builder()
                                .role("user")
                                .parts(List.of(Part.fromText(policyDocument)))
                                .build()
                ))
                .ttl(ttl)
                .build();

        GoogleGenAiCachedContent created = cachedContentService.create(request);
        return created.getName();
    }

    public void extendCacheTtl(String cacheName, Duration newTtl) {
        cachedContentService.update(
                cacheName,
                CachedContentUpdateRequest.builder().ttl(newTtl).build()
        );
    }

    public void evictCache(String cacheName) {
        cachedContentService.delete(cacheName);
    }
}
```

### 4. 核心业务编排：Thinking 分级 + 缓存引用 + Google Search Grounding 溯源

下面在 `ComplianceIntelligenceService` 中把三项能力组合起来，并展示 Spring AI 2.1 中读取 `ReasoningPart` 与提取 `groundingMetadata` 的安全写法：

```java
package com.llcode.gemini.service;

import com.google.genai.types.GroundingChunk;
import com.google.genai.types.GroundingMetadata;
import java.util.ArrayList;
import java.util.List;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.messages.AssistantMessage;
import org.springframework.ai.chat.messages.part.ReasoningPart;
import org.springframework.ai.chat.metadata.ChatResponseMetadata;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.ai.google.genai.GoogleGenAiChatOptions;
import org.springframework.ai.google.genai.common.GoogleGenAiThinkingLevel;
import org.springframework.stereotype.Service;

@Service
public class ComplianceIntelligenceService {

    public enum TaskMode {
        FAST_TRIAGE,       // 快速分诊：低思考，低延迟
        COMPLIANCE_AUDIT,  // 深度合规审计：高思考 + 保留思考摘要 + 绑定缓存
        LIVE_INTEL         // 实时情报：中等思考 + Google Search 联网溯源
    }

    public record SourceCitation(String title, String uri) {}

    public record IntelligenceReply(
            String answer,
            List<String> thoughtSummaries,
            List<String> searchQueries,
            List<SourceCitation> citations
    ) {}

    // 静态长前缀置顶，最大化命中 Implicit Caching（避免把动态时间/traceId 放最前面）
    private static final String STATIC_SYSTEM_PROMPT = """
            你是企业级合规与市场情报顾问。
            1. 回答必须区分"已核实条款/公开搜索来源"与"待人工确认项"，严禁编造条文编号或链接。
            2. 若提供了缓存文档，优先依据文档内容逐条分析；若启用了联网检索，请结合最新公开信息作答。
            """;

    private final ChatClient chatClient;

    public ComplianceIntelligenceService(ChatClient.Builder chatClientBuilder) {
        this.chatClient = chatClientBuilder.build();
    }

    public IntelligenceReply ask(String question, TaskMode mode, String cachedContentName) {
        GoogleGenAiChatOptions options = buildOptions(mode, cachedContentName);

        var promptSpec = chatClient.prompt()
                .options(options)
                .user(question);

        // 若未绑定 Explicit Cache，则附带静态系统指令（超 4,096 tokens 时可自动触发 Implicit Caching）
        if (cachedContentName == null || cachedContentName.isBlank()) {
            promptSpec = promptSpec.system(STATIC_SYSTEM_PROMPT);
        }

        ChatResponse response = promptSpec.call().chatResponse();
        if (response == null || response.getResult() == null) {
            return new IntelligenceReply("未收到有效模型响应，请稍后重试。", List.of(), List.of(), List.of());
        }

        AssistantMessage output = response.getResult().getOutput();
        String answer = output.getText() != null ? output.getText() : "";

        // 1. Spring AI 2.1：从 AssistantMessage.getReasoning() 读取思考摘要
        List<String> thoughts = output.getReasoning().stream()
                .map(ReasoningPart::text)
                .filter(text -> text != null && !text.isBlank())
                .toList();

        // 2. 提取 Google Search Grounding 元数据（查询词与引用链接）
        List<String> searchQueries = new ArrayList<>();
        List<SourceCitation> citations = new ArrayList<>();
        extractGroundingInfo(response.getMetadata(), searchQueries, citations);

        return new IntelligenceReply(answer, thoughts, searchQueries, citations);
    }

    private GoogleGenAiChatOptions buildOptions(TaskMode mode, String cachedContentName) {
        GoogleGenAiChatOptions.Builder builder = GoogleGenAiChatOptions.builder()
                .model("gemini-3.8-flash");

        switch (mode) {
            case FAST_TRIAGE -> builder
                    .thinkingLevel(GoogleGenAiThinkingLevel.LOW)
                    .includeThoughts(false)
                    .googleSearchRetrieval(false);

            case COMPLIANCE_AUDIT -> {
                builder.thinkingLevel(GoogleGenAiThinkingLevel.HIGH)
                        .includeThoughts(true)
                        .googleSearchRetrieval(false);
                if (cachedContentName != null && !cachedContentName.isBlank()) {
                    builder.useCachedContent(true)
                            .cachedContentName(cachedContentName);
                }
            }

            case LIVE_INTEL -> builder
                    .thinkingLevel(GoogleGenAiThinkingLevel.MEDIUM)
                    .includeThoughts(false)
                    .googleSearchRetrieval(true);
        }
        return builder.build();
    }

    private void extractGroundingInfo(
            ChatResponseMetadata metadata,
            List<String> searchQueries,
            List<SourceCitation> citations) {
        if (metadata == null) {
            return;
        }
        Object rawGrounding = metadata.get("groundingMetadata");
        if (rawGrounding instanceof GroundingMetadata gm) {
            gm.webSearchQueries().ifPresent(searchQueries::addAll);
            gm.groundingChunks().ifPresent(chunks -> {
                for (GroundingChunk chunk : chunks) {
                    chunk.web().ifPresent(web -> citations.add(new SourceCitation(
                            web.title().orElse("参考来源"),
                            web.uri().orElse("")
                    )));
                }
            });
        }
    }
}
```

> **代码细节提示**：
> - `GroundingMetadata` 在官方 `com.google.genai.types` 包中大量使用了 `Optional` 字段。实际接入时请根据你引入的 `spring-ai-google-genai` 2.x 具体版本核对 `metadata.get("groundingMetadata")` 返回的是强类型 `GroundingMetadata` 还是已展开的 `Map` 结构——如果在不同小版本间序列化成了 `Map`，建议额外保留一层 `Map` 兼容分支，避免强转漏掉数据。
> - 当使用 `cachedContentName` 时，因为 Explicit Cache 创建时已经绑定了 `systemInstruction` 和前置 `contents`，请求时**不要再重复传入相同的 `system` 文本**，只需发送本轮新增的 `user(question)` 即可。

---

## 六、常见坑与排查清单

把 Gemini 从 Demo 推向生产时，下面这 6 个坑最常遇到：

1. **同时配置了 `thinkingLevel` 和 `thinkingBudget`**
   - **现象**：启动或调用直接抛参数校验异常。
   - **原因**：`thinkingLevel`（Gemini 3 / 4）与 `thinkingBudget`（Gemini 2.5）属于互斥配置。
   - **解法**：统一按模型代际只选其一；新项目使用 Gemini 3.6 / 3.8 / 4 时只用 `thinkingLevel`。

2. **给 `gemini-3.8-flash` 传 `GoogleGenAiThinkingLevel.MINIMAL` 报错**
   - **现象**：调用时报不支持该 thinking level 的接口错误。
   - **原因**：根据 Gemini 官方文档，**`gemini-3.8-flash` 仅支持 `low`、`medium`、`high`，不支持 `minimal`**（`gemini-3.6-flash`、`gemini-3.5-flash-lite` 才支持 `minimal`）。
   - **解法**：使用 `gemini-3.8-flash` 时最低档设 `LOW`；若确需近乎关闭思考的极低延迟场景，改用支持 `minimal` 的 `gemini-3.6-flash` 或 `gemini-3.1-flash-lite`。

3. **切到 Gemini 4 模型后，显式缓存 `cachedContentService.create(...)` 失败**
   - **现象**：升级到 `gemini-4-carbon` / `gemini-4-neon` 后，显式创建缓存报错。
   - **原因**：官方明确说明 **Gemini 4 模型与 Interactions API 不支持 Explicit Caching**，仅支持自动生效的 **Implicit Caching**。
   - **解法**：对 Gemini 4 模型不要调用 `GoogleGenAiCachedContentService`，而是通过把固定规范和文档片段稳定地放在提示词前缀（确保 > 4,096 tokens），自动吃满隐式缓存折扣。

4. **在 System Prompt 开头拼当前时间戳或 `traceId`，导致隐式缓存命中率归零**
   - **现象**：输入超 10,000 tokens，但账单里缓存命中 Token 数始终为 0。
   - **原因**：前缀缓存遵循**严格前缀匹配**，开头哪怕只变一个数字，整段前缀都会失效。
   - **解法**：静态规范、工具声明和固定参考资料永远置顶；当前日期、用户 ID、实时问题放到消息末尾。

5. **`maxOutputTokens` 设太小，思考阶段就把额度吃光导致输出为空**
   - **现象**：模型返回被截断（`incomplete` / `MAX_TOKENS`）甚至正文为空，但思考 Token 照常扣费。
   - **原因**：在 Gemini 中，`maxOutputTokens` **同时包含 Thinking tokens 和最终正文 tokens**。如果你开了 `HIGH` 思考却只给 `maxOutputTokens = 1024`，模型思考完 1024 个 Token 就被硬截断了。
   - **解法**：需要控制成本或速度时，**优先调低 `thinkingLevel`（如改为 `LOW` 或 `MEDIUM`）**，而不是把 `maxOutputTokens` 压得很小。

6. **在 Vertex AI 模式下开启 `includeServerSideToolInvocations=true` 无效**
   - **现象**：本地用 API Key 能看到服务端搜索调用详情，切到生产 Vertex AI 后看不到。
   - **原因**：Spring AI 文档明确标注 `includeServerSideToolInvocations` 仅支持 **Gemini Developer API（MLDev）**，Vertex AI 后端不支持该开关。
   - **解法**：生产环境切到 Vertex AI 时，优先依赖 `groundingMetadata` 提取搜索词和引用来源，不要强依赖该调试字段。

---

## 七、生产上线检查清单（实践建议）

1. **先跑通“双后端配置切换”测试**：在测试环境分别用 `api-key` 和 Vertex AI 服务账号验证一遍，确保业务代码零耦合。
2. **用真实长度压测缓存门槛**：核对你的稳定前缀是否超过 `4,096` tokens（Gemini 3.6 / 3.8 / 4 隐式缓存门槛），并监控响应中的缓存命中 Token 占比。
3. **给接口按难度标定 `thinkingLevel`**：别让所有接口继承默认最高思考深度；分诊/抽取用 `LOW`，常规客服用 `MEDIUM`，复杂推理才用 `HIGH`。
4. **Google Search Grounding 独立开关与预算告警**：只在明确需要公网实时信息的场景开启 `googleSearchRetrieval(true)`，监控每月 5,000 次免费额度后的 `$14 / 1,000` 搜索调用费用与每日限额。
5. **敏感数据先脱敏、再联网**：当一条用户提问同时包含客户隐私和实时查询需求时，**切勿把内部客户姓名/订单号原样塞进开启了 Google Search Grounding 的请求里**，应先在 Java 层剥离或改写查询词，再触发联网检索。

---

## 八、总结

Spring AI 2.x 的 `spring-ai-starter-model-google-genai` 已经不再只是一个“调通 Gemini 对话”的简单包装，而是把企业落地最需要的四块拼图统一起来了：

- **架构统一**：基于官方 Google GenAI Java SDK，同一套 `ChatClient` / `GoogleGenAiChatOptions` 同时支持开发态 API Key 与生产态 Vertex AI；
- **成本可控**：通过静态前缀置顶吃满 **Implicit Caching**，或在支持的 Gemini 3 模型上用 `GoogleGenAiCachedContentService` 做 **Explicit Caching**；
- **推理可调**：通过 `thinkingLevel` 按任务难度分级分配算力，借助 Spring AI 2.1 的 `ReasoningPart` 保留推理摘要与多轮工具签名；
- **事实可溯源**：通过 `googleSearchRetrieval(true)` 与 `groundingMetadata` 让模型在需要最新公开信息时自带搜索与引用链接。

把这几层工程边界立住，你的 Spring Boot Gemini 应用就能真正从“Demo 能跑”迈向“线上可控、可算账、可审计”。

---

## 九、参考资料

1. [Spring AI Reference - Google GenAI Chat](https://docs.spring.io/spring-ai/reference/api/chat/google-genai-chat.html)
2. [Spring AI GitHub - GoogleGenAiChatOptions & Cached Content](https://github.com/spring-projects/spring-ai/tree/main/models/spring-ai-google-genai)
3. [Google Gemini API Docs - Context Caching (Implicit & Explicit)](https://ai.google.dev/gemini-api/docs/caching)
4. [Google Gemini API Docs - Gemini Thinking & Thinking Levels](https://ai.google.dev/gemini-api/docs/thinking)
5. [Google Gemini API Docs - Grounding with Google Search](https://ai.google.dev/gemini-api/docs/google-search)
6. [Google Gemini API Docs - Pricing & Release Notes](https://ai.google.dev/gemini-api/docs/pricing)
