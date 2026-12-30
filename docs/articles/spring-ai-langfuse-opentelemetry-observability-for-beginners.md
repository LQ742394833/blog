---
title: Spring AI + Langfuse 工程化入门：用 Spring Boot 4 原生 OpenTelemetry 打通 LLM 追踪、提示词内容与线上评测
description: 面向有 Java 与 Spring Boot 基础的开发者，系统拆解 Spring AI（2.1.x）与 Spring Boot（4.2.x）通过 spring-boot-starter-opentelemetry 对接 Langfuse OTLP 的完整工程实践：属性路径迁移、为什么配置了 log-prompt 在 Langfuse 里仍看不到输入输出、用 ObservationFilter 脱敏补全 GenAI 属性、Trace 分组与常见避坑指南。
date: 2026-12-25
tags:
  - Spring AI
  - Langfuse
  - OpenTelemetry
  - Observability
  - Spring Boot
  - Java
  - LLM
  - Evaluation
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L2-实战
articleType: practice
---

# Spring AI + Langfuse 工程化入门：用 Spring Boot 4 原生 OpenTelemetry 打通 LLM 追踪、提示词内容与线上评测

很多 Java 开发者在 Spring Boot 项目里接入大模型后，很快就会发现一个尴尬现状：**应用能正常跑，HTTP 接口也返回 `200 OK`，但一旦上线，整条 AI 链路就像一个黑盒。**

如果只靠传统的 `log.info(...)` 或普通 APM（看接口耗时、JVM 内存），你会立刻遇到四个高频问题：

1. **只知道接口慢，不知道慢在哪一层**：一次请求耗时 9 秒，到底是向量检索慢、某个 `@Tool` 查库慢，还是大模型思考吐字慢？
2. **只知道账单涨，不知道谁花掉了 Token**：哪个业务入口、哪版 Prompt、哪个用户会话把输入/输出 Token 烧高了？
3. **用户反馈“模型答非所问”，却复现不了现场**：当时拼了哪几段 RAG 上下文、传了什么工具参数、模型到底返回了什么？
4. **照着旧教程接了 Langfuse，却踩了一连串“静默失效”的坑**：在 Spring Boot 4 里沿用 3.x 的 OTLP 属性一条 Trace 都收不到；或者好不容易连上了，控制台里只有耗时和 Token，**Prompt 输入和模型输出却全是 `null`**。

针对这些问题，**Spring Boot 4 原生 OpenTelemetry（`spring-boot-starter-opentelemetry`）+ Spring AI 观测体系 + Langfuse（开源 LLM 工程化可观测与评测平台）** 是一套非常干净的组合：**业务代码不需要引入专有闭源追踪 SDK，只用标准 OTLP 协议就能把调用链、Token 成本、脱敏后的对话内容和在线评测串联起来。**

> **版本与边界说明**：本文依据截至 **2026 年 12 月** 可核对的 Spring AI 官方参考文档（`docs.spring.io/spring-ai/reference/observability/`）、Spring Boot 4 官方 Tracing 文档以及 Langfuse 官方 OpenTelemetry 文档编写：
> 1. **框架与运行基线**：面向 **Java 17+（推荐 Java 21+）**、**Spring Boot `4.2.x`** 与 **Spring AI `2.1.x`**。如果你仍在使用 Spring Boot 3.x / Spring AI 1.x，请留意下文中明确对比的依赖坐标与属性前缀差异。
> 2. **协议与隐私边界**：Langfuse 的 OTLP 接收端（`/api/public/otel/v1/traces`）当前只接收 **Traces（链路数据）**，不接收通用 OTLP Logs 或 Metrics；且 Spring AI 出于数据安全考虑，**默认不会把 Prompt 与 Completion 原文写入 Span 属性**，生产环境务必先做脱敏与采样控制再上报。
> 3. **示例代码边界**：文中 `ObservationFilter`、`ChatResponse` 与 `Prompt` 提取逻辑均按 Spring AI `2.x` 与 Micrometer API 组织，演示业务类 `CustomerSupportAgentService` 为便于理解的教学骨架，接入生产前请补充鉴权与租户隔离校验。

---

## 一、背景与问题：为什么接了普通监控，还是看不清 AI 接口？

先对比一下普通 Java CRUD 接口和 AI 应用接口的差异。

在传统微服务里，我们用 SkyWalking、Prometheus 或 Zipkin 就能解决 90% 的排障需求，因为**“同样入参大概率走同样分支、得到同样结果”**。但在 AI 应用（尤其是 RAG + Tool Calling + 多轮对话）里，情况变了：

- **一次请求内部有多跳循环**：`Controller -> RAG 检索 -> Advisor -> 第 1 次模型推理 -> 工具调用 -> 第 2 次模型推理`，任何一跳出问题都会拖垮整体体验；
- **输入输出是非结构化长文本**：光看 HTTP 状态码 `200` 毫无意义，模型完全可能“HTTP 200 地胡说八道”；
- **成本由 Token 而不是 QPS 决定**：同一个接口，用户输入一段 20 字提问和粘贴 8,000 字合同，成本差距可能是上百倍。

而在 Spring Boot 4 + Spring AI 2.1 环境下，很多同学按早期的网文接 Langfuse，往往会连续撞上三堵墙：

| 常见故障现象 | 表面症状 | 真实根因 |
| --- | --- | --- |
| **一条 Trace 都没进 Langfuse** | 应用启动不报错，调用接口正常，Langfuse 后台空空如也 | Spring Boot 4 把 OTLP 追踪配置从 `management.otlp.tracing.endpoint` 迁到了 `management.opentelemetry.tracing.export.otlp.endpoint`，旧属性会被静默忽略；或采样率仍是默认的 `0.1`（10%） |
| **控制台疯狂刷 `404` 导出警告** | 启动或运行后日志出现 `Failed to export logs/metrics ... 404` | Spring Boot 的 OpenTelemetry Starter 同时尝试导出 Logs/Metrics，而 Langfuse 的 `/api/public/otel` 仅暴露了 `/v1/traces` |
| **有耗时和 Token，输入输出却是 `null`** | Langfuse 里能看到 `gpt-*` / `deepseek-*` 耗时与 Token，但 Input/Output 为空 | Spring AI 的 `spring.ai.chat.observations.log-prompt=true` 默认把内容写进 **SLF4J 日志**（`ChatModelPromptContentObservationHandler`），并不会自动写入 OTLP Span 属性 |

下面我们把底层机制和工程解法一次拆透。

---

## 二、核心概念：给 Java 开发者讲透四块拼图

不需要先学深奥的运维理论，只要把下面四个概念和 Spring Boot 里熟悉的组件对应起来，就能立刻上手。

### 1. Langfuse 到底在管什么？`Trace -> Span -> Generation`

你可以把 Langfuse 理解成**“专门懂大模型语义的分布式链路追踪 + Prompt/评测工作台”**。它把一次 AI 请求拆成三层树状结构：

```text
Trace（整次业务请求：例如 "工单 1024 智能排查"，绑定 userId、sessionId、业务标签）
 ├── Span（普通步骤：例如 "queryKnowledgeBase" 向量检索、"@Tool 查订单"）
 ├── Generation（大模型调用节点：模型名、输入消息、输出消息、input/output tokens、单次费用）
 └── Generation（工具返回后第二次推理：完整记录多轮 Tool Calling 每一跳）
```

在普通链路追踪工具（如 Jaeger / Zipkin）里，每个节点只是一条干巴巴的耗时条；而 Langfuse 能识别 OpenTelemetry 的 **GenAI 语义约定（`gen_ai.*`）**，自动把大模型节点渲染成对话气泡、统计输入/输出 Token 与估算费用，并支持直接把线上 Bad Case 一键加入评测集（Dataset）。

### 2. 为什么走 OpenTelemetry（OTLP），而不是专门绑定某家 SDK？

早期的 AI 观测工具常常要求你在业务代码里到处包一层专有客户端。但在 Java / Spring 生态里，最好的方式是**面向标准接口编程**：

1. **Spring AI 原生埋点**：`ChatClient`、`ChatModel`、`Advisor`、`ToolCallback` 和 `VectorStore` 内部都已经通过 **Micrometer `Observation`** 埋好了点；
2. **Spring Boot 自动桥接**：`spring-boot-starter-opentelemetry` 把 Micrometer 的观测上下文自动转成 **OpenTelemetry Span**；
3. **OTLP 标准导出**：通过 HTTP/Protobuf 把 Span 发往 Langfuse 的 OTLP 入口（`https://cloud.langfuse.com/api/public/otel/v1/traces` 或自建地址）。

这样做最大的好处是**零供应商锁定**：今天发给 Langfuse，明天想同时发一份给公司内部的 Grafana Tempo 或 OpenTelemetry Collector，只需要改配置文件或加一个 Collector 转发即可，业务代码一行不用动。

### 3. Spring Boot 3.x 与 Spring Boot 4.x 的关键配置差异

由于很多开源示例（包括不少早期 Cookbook）仍停留在 Spring Boot 3.4 / Spring AI 1.0 时代，升级到 **Spring Boot 4.2 + Spring AI 2.1** 时，务必核对下表中的变化：

| 对比项 | Spring Boot 3.x + Spring AI 1.x 旧写法 | Spring Boot 4.2 + Spring AI 2.1 现行写法 |
| --- | --- | --- |
| **核心观测依赖** | 手动组合 `micrometer-tracing-bridge-otel` + `opentelemetry-exporter-otlp` | 直接引入官方 **`org.springframework.boot:spring-boot-starter-opentelemetry`** |
| **OTLP Trace 地址** | `management.otlp.tracing.endpoint` 或 `otel.exporter.otlp.endpoint` | **`management.opentelemetry.tracing.export.otlp.endpoint`**（需完整写到 `/v1/traces`） |
| **OTLP 请求头鉴权** | 依赖 `OTEL_EXPORTER_OTLP_HEADERS` 环境变量居多 | 原生支持 **`management.opentelemetry.tracing.export.otlp.headers.Authorization`** |
| **Prompt 开关属性** | 早期 Milestone 曾叫 `include-prompt` / `include-completion` | 统一为 **`spring.ai.chat.observations.log-prompt`** 与 **`log-completion`** |
| **关闭冗余 Logs/Metrics** | 需要单独排查 AutoConfiguration | 可显式配置 `management.opentelemetry.logging.export.otlp.enabled=false` 与 `management.otlp.metrics.export.enabled=false` |

### 4. 关键认知差：为什么开了 `log-prompt=true`，Langfuse 里依然看不到内容？

这是本文最核心的一个工程细节。

Spring AI 官方文档明确说明：Prompt 和 Completion 文本体积大，且经常包含用户手机号、身份证、内部业务机密，因此**默认不记录**。当你开启：

```yaml
spring:
  ai:
    chat:
      observations:
        log-prompt: true
        log-completion: true
```

Spring AI 会激活内置的 **`ChatModelPromptContentObservationHandler`** 和 **`ChatModelCompletionObservationHandler`**。注意它们的类名——它们干的事情是**把内容打印到 SLF4J 应用日志（Console/Logback）里**，**并不会**把原始对话文本作为高基数属性（如 `gen_ai.input.messages` / `gen_ai.output.messages` 或 `gen_ai.prompt` / `gen_ai.completion`）挂到 OpenTelemetry Span 上！

原因也很合理：直接把长文本塞进 Span 属性会大幅增加链路传输体积和 PII 泄露风险。因此，如果你想在 Langfuse UI 里看到**脱敏、截断后安全可控的输入与输出**，最稳妥的工程做法是：**在 Micrometer 层写一个自己的 `ObservationFilter`，把决定权握在自己代码手里。**

---

## 三、适用场景与不适用场景

先把边界划清，避免为了“上平台”而过度设计：

### 适合使用的场景

1. **已经进入测试或生产阶段的 Spring AI 应用**：包含 RAG 检索、多轮对话、Tool Calling 或 Agent 编排，需要看清每一步耗时、Token 消耗和失败现场。
2. **需要按用户 / 会话 / 模型版本做成本归因的业务系统**：例如按租户统计调用费用，或对比切换模型前后的延迟与效果差异。
3. **需要沉淀线上 Bad Case 做持续回归评测的团队**：在 Langfuse 里筛选低分或用户点踩的 Trace，一键转为测试 Dataset，配合 LLM-as-a-Judge 或人工抽检把关迭代质量。

### 不适用或需要谨慎的场景

1. **物理断网且不允许内网自建容器的高敏环境**：如果合规要求数据不能出内网且没有内网 Docker/K8s 资源部署开源版 Langfuse，不要强行外连云端 `cloud.langfuse.com`（Langfuse 支持基于 Docker/Helm 私有化自托管，但需自行评估运维成本）。
2. **单次离线批处理脚本且已由外部网关统一审计**：如果调用全部经过统一 AI Gateway，且网关已经完成详尽记录与计费，应用侧重复全量上报大模型文本会造成双倍存储浪费。
3. **把链路追踪当成金融级不可篡改审计账本**：Tracing 的定位是**可观测与诊断**（允许采样与异步丢弃），高风险写操作审计与幂等控制仍应依赖业务数据库与审计表（可参考 [AI Agent 审计日志入门](/articles/ai-agent-audit-trail-for-java-beginners)）。

---

## 四、工程落地思路与 Spring Boot 完整示例

我们以一个**“企业知识库智能客服接口”**为例，完整走通从 Spring Boot 4 + Spring AI 2.1 接入 Langfuse 的 5 个落地步骤。整体数据流如下：

```text
HTTP 请求 (/api/support/ask)
   │
   ▼
[ 1. 业务入口 Tracer.spanBuilder("support.ask") ]
   │  绑定 user.id / session.id / langfuse.trace.tags（业务上下文）
   │
   ▼
[ 2. Spring AI ChatClient + @Tool / RAG ]
   │  内部触发 ChatClient / ChatModel / ToolCalling Micrometer Observation
   │
   ▼
[ 3. SanitizedLangfuseObservationFilter（自定义脱敏过滤器） ]
   │  开关控制 + 手机号/密钥正则脱敏 + 长度截断 ──► 写入 gen_ai.* Span 属性
   │
   ▼
[ 4. spring-boot-starter-opentelemetry (OTLP HTTP Exporter) ]
   │  只导出 Traces ──► POST https://cloud.langfuse.com/api/public/otel/v1/traces
   │
   ▼
[ 5. Langfuse 控制台 ]
      展示完整 Trace 树、Generation Token/费用、并支持线上抽样评测
```

### 第一步：引入 Maven 依赖（Spring Boot 4.2 + Spring AI 2.1）

在 `pom.xml` 中导入 `spring-ai-bom` 与 `spring-boot-starter-opentelemetry`。注意 **Spring Boot 4 起不需要再手动拼一堆 OTel Bridge 与 Exporter 版本**，由官方 Starter 统一管理兼容版本：

```xml
<properties>
    <java.version>21</java.version>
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
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-actuator</artifactId>
    </dependency>
    <!-- Spring Boot 4 官方 OpenTelemetry Starter（含 Micrometer OTel Bridge 与 OTLP Exporter） -->
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-opentelemetry</artifactId>
    </dependency>
    <!-- Spring AI 模型 Starter，按需替换为 deepseek / anthropic / ollama 等 -->
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>
</dependencies>
```

> **提示**：如果你的项目里同时引入了第三方依赖自带的旧版 `opentelemetry-*` 传递依赖，启动时可能出现类冲突；务必通过 Spring Boot 父 POM 和官方 Starter 管理版本，避免手工混装多个 OTel BOM。

### 第二步：准备 Langfuse 密钥与 `application.yml`

先在 Langfuse 项目设置（Settings -> API Keys）创建一对密钥：`Public Key`（`pk-lf-...`）和 `Secret Key`（`sk-lf-...`）。OTLP Basic Auth 需要把 `pk-lf-...:sk-lf-...` 做 Base64 编码：

```bash
# Linux / macOS 生成 Basic 认证字符串（Windows PowerShell 可用 [Convert]::ToBase64String）
export LANGFUSE_OTLP_AUTH="Basic $(printf '%s' 'pk-lf-你的公钥:sk-lf-你的私钥' | base64 | tr -d '\n')"
```

接着编写 `application.yml`（重点看清 **Spring Boot 4 的 OTLP 属性路径** 与 **关闭无关导出**）：

```yaml
spring:
  application:
    name: support-ai-service
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
    chat:
      observations:
        # 仅在本地排障时可临时设为 true 打到控制台日志；线上保持 false，改由脱敏 Filter 控制上报
        log-prompt: false
        log-completion: false
    tools:
      observations:
        include-content: false

management:
  tracing:
    sampling:
      # 联调期用 1.0 确保每次请求都上报；高并发生产环境可按需调低（如 0.2）或配合尾采样
      probability: ${TRACING_SAMPLE_RATE:1.0}
  opentelemetry:
    tracing:
      export:
        otlp:
          # EU 区: https://cloud.langfuse.com/api/public/otel/v1/traces
          # US 区: https://us.cloud.langfuse.com/api/public/otel/v1/traces
          # 自建 Docker: http://localhost:3000/api/public/otel/v1/traces
          endpoint: ${LANGFUSE_OTLP_ENDPOINT:https://cloud.langfuse.com/api/public/otel/v1/traces}
          headers:
            Authorization: ${LANGFUSE_OTLP_AUTH}
    logging:
      export:
        otlp:
          # Langfuse 只收 Traces，不收 OTLP Logs，显式关闭避免 404 刷屏
          enabled: false
  otlp:
    metrics:
      export:
        # 避免把 JVM/HTTP OTLP 指标推向 Langfuse 导致 404
        enabled: false

app:
  observability:
    langfuse:
      capture-content: true
      max-content-chars: 2000
```

### 第三步：用自定义 `ObservationFilter` 安全补全提示词与响应

刚才我们提到，Spring AI 默认不会把 Prompt 原文放进 Span 属性。现在我们写一个自定义的 Micrometer `ObservationFilter`，只拦截 `ChatModelObservationContext`，完成三件事：

1. **开关可控**：通过配置 `app.observability.langfuse.capture-content` 随时一键开关；
2. **先脱敏再上报**：对手机号、邮箱、疑似 API Key（如 `sk-...`）做掩码替换；
3. **截断防爆**：限制单条 Span 属性最大字符数，避免一份超长文档把 OTLP 批次撑爆；
4. **写入标准语义属性**：使用 `addHighCardinalityKeyValue` 写入高基数 Span 属性（**绝不能用低基数 KeyValue**，否则会把 Metrics 内存打爆！）。

```java
package com.llcode.observability.config;

import io.micrometer.common.KeyValue;
import io.micrometer.observation.Observation;
import io.micrometer.observation.ObservationFilter;
import org.springframework.ai.chat.messages.Message;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.ai.chat.observation.ChatModelObservationContext;
import org.springframework.ai.chat.prompt.Prompt;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.util.regex.Pattern;
import java.util.stream.Collectors;

@Component
public class SanitizedLangfuseObservationFilter implements ObservationFilter {

    private static final Pattern PHONE_PATTERN = Pattern.compile("(?<!\\d)1[3-9]\\d{9}(?!\\d)");
    private static final Pattern EMAIL_PATTERN = Pattern.compile("[\\w.%+-]+@[\\w.-]+\\.[A-Za-z]{2,}");
    private static final Pattern SECRET_PATTERN = Pattern.compile("(sk-[A-Za-z0-9_-]{10,}|Bearer\\s+[A-Za-z0-9._-]+)");

    private final boolean captureContent;
    private final int maxChars;

    public SanitizedLangfuseObservationFilter(
            @Value("${app.observability.langfuse.capture-content:false}") boolean captureContent,
            @Value("${app.observability.langfuse.max-content-chars:2000}") int maxChars) {
        this.captureContent = captureContent;
        this.maxChars = maxChars;
    }

    @Override
    public Observation.Context map(Observation.Context context) {
        if (!captureContent || !(context instanceof ChatModelObservationContext chatContext)) {
            return context;
        }

        Prompt request = chatContext.getRequest();
        if (request != null && request.getInstructions() != null && !request.getInstructions().isEmpty()) {
            String sanitizedPrompt = request.getInstructions().stream()
                    .map(this::formatMessage)
                    .collect(Collectors.joining("\n---\n"));
            chatContext.addHighCardinalityKeyValue(
                    KeyValue.of("gen_ai.prompt", truncateAndMask(sanitizedPrompt))
            );
        }

        ChatResponse response = chatContext.getResponse();
        if (response != null
                && response.getResult() != null
                && response.getResult().getOutput() != null
                && response.getResult().getOutput().getText() != null) {
            String outputText = response.getResult().getOutput().getText();
            chatContext.addHighCardinalityKeyValue(
                    KeyValue.of("gen_ai.completion", truncateAndMask(outputText))
            );
        }

        return chatContext;
    }

    private String formatMessage(Message message) {
        String role = message.getMessageType() != null ? message.getMessageType().getValue() : "unknown";
        String text = message.getText() != null ? message.getText() : "";
        return "[" + role + "] " + text;
    }

    private String truncateAndMask(String raw) {
        String masked = PHONE_PATTERN.matcher(raw).replaceAll("[PHONE_REDACTED]");
        masked = EMAIL_PATTERN.matcher(masked).replaceAll("[EMAIL_REDACTED]");
        masked = SECRET_PATTERN.matcher(masked).replaceAll("[SECRET_REDACTED]");
        if (masked.length() <= maxChars) {
            return masked;
        }
        return masked.substring(0, maxChars) + "...[TRUNCATED]";
    }
}
```

> **代码细节提醒**：
> - 在 Spring AI 2.x 中，读取消息文本使用的是 `message.getText()` 和 `response.getResult().getOutput().getText()`；
> - `gen_ai.prompt` / `gen_ai.completion`（以及新规范的结构化 `gen_ai.input.messages` / `gen_ai.output.messages`）均能被 Langfuse 的 OTLP 解析器识别为 Generation 的 Input 与 Output；如果希望前端以对话气泡数组展示多轮消息，可将 `sanitizedPrompt` 拼装为标准 JSON 消息数组写入 `gen_ai.input.messages`。

### 第四步：用 OpenTelemetry `Tracer` 绑定业务根 Span、用户与会话

如果不做这一步，一次请求里如果有“前置权限检查 + 1 次检索 + 2 轮工具调用”，Langfuse 里虽然能看到模型调用，但你很难按**具体用户、会话 ID、业务场景标签**去筛选。

我们可以在业务入口注入 OpenTelemetry 的 `Tracer`（由 `spring-boot-starter-opentelemetry` 自动装配），显式开启一个业务根 Span，并设置 Langfuse 约定的关联属性：

```java
package com.llcode.observability.service;

import io.opentelemetry.api.common.AttributeKey;
import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.StatusCode;
import io.opentelemetry.api.trace.Tracer;
import io.opentelemetry.context.Scope;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.stereotype.Component;
import org.springframework.stereotype.Service;

import java.util.List;

@Service
public class CustomerSupportAgentService {

    private final ChatClient chatClient;
    private final Tracer tracer;

    public CustomerSupportAgentService(
            ChatClient.Builder chatClientBuilder,
            OrderLookupTool orderLookupTool,
            Tracer tracer) {
        this.chatClient = chatClientBuilder
                .defaultSystem("你是企业售后服务助手。仅依据工具查询到的真实订单状态回答，禁止编造。")
                .defaultTools(orderLookupTool)
                .build();
        this.tracer = tracer;
    }

    public String handleUserQuestion(String userId, String sessionId, String question) {
        Span rootSpan = tracer.spanBuilder("support.agent.handle")
                .setAttribute("langfuse.user.id", userId)
                .setAttribute("langfuse.session.id", sessionId)
                .setAttribute(AttributeKey.stringArrayKey("langfuse.trace.tags"),
                        List.of("spring-ai", "support-bot", "prod"))
                .setAttribute("langfuse.trace.input", question)
                .startSpan();

        try (Scope ignored = rootSpan.makeCurrent()) {
            String answer = chatClient.prompt()
                    .user(question)
                    .call()
                    .content();

            rootSpan.setAttribute("langfuse.trace.output", answer != null ? answer : "");
            rootSpan.setStatus(StatusCode.OK);
            return answer;
        } catch (RuntimeException ex) {
            rootSpan.recordException(ex);
            rootSpan.setStatus(StatusCode.ERROR, ex.getMessage());
            throw ex;
        } finally {
            rootSpan.end();
        }
    }

    @Component
    public static class OrderLookupTool {
        @Tool(description = "根据订单号查询当前物流与售后状态")
        public String queryOrder(@ToolParam(description = "订单号，例如 ORD-20261225-01") String orderId) {
            return "{\"orderId\":\"" + orderId + "\",\"status\":\"IN_TRANSIT\",\"carrier\":\"SF-Express\"}";
        }
    }
}
```

> **为什么还要同时设置 `langfuse.trace.input` 与 `langfuse.trace.output`？**
> 当你手动在外层包了一层自定义根 Span 时，Langfuse 列表页默认展示“根 Span 的输入输出”。如果不设置它们，列表页可能显示为空，必须点进子节点（Generation）才能看到对话。加上这两个属性（同样建议生产环境做脱敏/截断），列表页和详情页就能一眼对齐！

### 第五步：在 Langfuse 里怎么看、怎么闭环到评测？

应用跑起来发几条请求后，去 Langfuse 控制台重点看三个地方：

1. **Tracing -> Traces**：点开一次请求，右侧瀑布图会清晰画出 `support.agent.handle -> ChatClient -> ChatModel (Generation #1) -> OrderLookupTool -> ChatModel (Generation #2)` 的耗时占比，一眼看出到底是工具接口慢还是模型推理慢。
2. **Sessions / Users**：直接按 `sessionId` 回溯完整多轮对话，看用户在第几轮放弃、哪类问题连续重试。
3. **Evaluation（在线评分与数据集沉淀）**：
   - 在 **LLM-as-a-Judge** 规则里配置“忠实度 / 相关性 / 拒答合规性”自动打分，对线上 Trace 进行抽样评估；
   - 发现典型误答时，直接在 Trace 页面点击 **Add to Dataset**，把它变成 Spring AI 离线回归测试集（配合本博客介绍的 [Spring AI 评估测试入门](/articles/spring-ai-evaluation-testing-for-beginners) 与 [Spring AI Evaluator CI 门禁](/articles/spring-ai-evaluator-ci-quality-gate-for-beginners)），形成“上线观测 -> 发现 Bad Case -> 沉淀测试集 -> 改 Prompt 回归”的工程闭环。

---

## 五、常见坑与排查清单

上线前对照这张清单逐项检查，能避开 90% 的排查时间：

| 踩坑现象 | 常见原因 | 排查与解决动作 |
| --- | --- | --- |
| **1. 启动正常，Langfuse 一条 Trace 也没有** | 在 Spring Boot 4 里用了 3.x 的 `management.otlp.tracing.endpoint`；或者 `sampling.probability` 还是默认 `0.1`；或者 endpoint 漏写了 `/v1/traces` | 检查配置前缀必须是 `management.opentelemetry.tracing.export.otlp.endpoint`，确认以 `/v1/traces` 结尾，联调期设 `probability: 1.0` |
| **2. 控制台报 `401 Unauthorized` 或 `403`** | Basic Auth 字符串拼错（末尾多了换行符、少了 `Basic ` 前缀、公钥私钥顺序反了），或云端区域选错 | 重新核对 `Base64(pk-lf-xxx:sk-lf-xxx)` 且去掉 `\n`；确认项目所在区域是 EU（`cloud.langfuse.com`）、US（`us.cloud.langfuse.com`）还是自建域名 |
| **3. 日志出现大量 `Failed to export logs/metrics ... 404`** | Spring Boot 4 自动开启了 OTLP 日志或指标导出，打到了只接 Traces 的 Langfuse | 显式设置 `management.opentelemetry.logging.export.otlp.enabled=false` 和 `management.otlp.metrics.export.enabled=false` |
| **4. 健康检查 `/actuator/health` 把 Langfuse 额度刷满** | 全量开启 `probability: 1.0` 后，K8s 探针和普通 HTTP 请求全被导出到 Langfuse | 在应用侧通过自定义 `Sampler` 过滤 `/actuator/**`、静态资源等非 AI 路由，或通过 OpenTelemetry Collector 只转发包含 `gen_ai.*` 属性的链路 |
| **5. `ObservationFilter` 里取到的 `ChatResponse` 为 `null`** | 模型调用发生异常（超时、429 限流、API Key 错误）时，`Observation` 会在没有 `ChatResponse` 的情况下触发 `stop()` | 读取 `chatContext.getResponse()`、`getResult()`、`getOutput()` 前必须做完整判空，绝不能让过滤器自身抛出 `NullPointerException` |
| **6. 流式输出（`.stream()`）下观测信息不完整或顺序错乱** | Reactor 异步切换线程时，OpenTelemetry Context 没有正确透传 | Spring Boot 4 配合 `reactor.core.Hooks.enableAutomaticContextPropagation()` 或 Reactor Micrometer 集成确保上下文跨线程传播，并在流结束信号后再检查完整响应 |

---

## 六、实践建议：四步渐进落地路线

如果你是第一次在团队里推 AI 可观测性，不建议第一天就上全套复杂架构，可以按这四步循序渐进：

1. **第 1 步（先通链路与 Token 账单）**：先只引入 `spring-boot-starter-opentelemetry`，配通 `/api/public/otel/v1/traces`；即使暂不开启文本上报，也能立刻拿到各接口的 P95 耗时、报错率与 Token 消耗。
2. **第 2 步（再加业务根 Span 与用户关联）**：在核心 AI Service 入口绑定 `langfuse.user.id`、`langfuse.session.id` 和版本标签（如 `prompt_v2`），让指标真正能按业务维度切片。
3. **第 3 步（受控开启脱敏文本采集）**：用自定义 `ObservationFilter` 加上正则脱敏与字符上限，先在测试环境全量开启，生产环境按采样率或仅对异常/抽样请求开启。
4. **第 4 步（过滤噪音并接通评测闭环）**：在 Spring Boot `Sampler` 或 OTel Collector 层剔除 `/actuator/health` 等无效 Span，每周把 Langfuse 里的线上失败 Trace 同步到回归评测集。

---

## 七、总结

把 Spring AI 应用接入 Langfuse，本质上不是“再学一个重型框架”，而是**用 Java 工程师已经很熟悉的 Spring Boot Actuator + Micrometer + OpenTelemetry 基础设施，补齐大模型时代缺失的可见性**。

只要记住三条核心原则，就能一次配对、少走弯路：

1. **Spring Boot 4 用新前缀**：认准 `spring-boot-starter-opentelemetry` 与 `management.opentelemetry.tracing.export.otlp.endpoint`（带 `/v1/traces`），并关掉不需要的 OTLP logs/metrics 导出。
2. **区分“打日志”和“进 Trace”**：`spring.ai.chat.observations.log-prompt=true` 只负责把内容写进 SLF4J 日志；要让 Langfuse 安全看到输入输出，应通过带脱敏和截断的自定义 `ObservationFilter` 写入高基数 Span 属性。
3. **外层根 Span 定边界**：用 OpenTelemetry `Tracer` 给一次完整业务请求套上根 Span，把 `userId`、`sessionId`、RAG 检索和多轮工具调用串成一棵树，才能真正从“看一次模型调用”升级到“看清整个 AI 业务链路”。

---

## 八、参考资料

- [Spring AI Reference - Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
- [Spring Boot Reference - Distributed Tracing](https://docs.spring.io/spring-boot/reference/actuator/tracing.html)
- [Langfuse Documentation - Spring AI Integration](https://langfuse.com/integrations/frameworks/spring-ai)
- [Langfuse Documentation - OpenTelemetry Integration](https://langfuse.com/docs/opentelemetry/get-started)
- [OpenTelemetry Semantic Conventions for Generative AI](https://opentelemetry.io/docs/specs/semconv/gen-ai/)
