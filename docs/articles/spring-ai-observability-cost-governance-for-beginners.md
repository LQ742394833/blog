---
title: Spring AI 可观测性与成本治理入门：别让你的 AI 接口上线后变成黑盒
description: 面向 Java 与 Spring Boot 初学者，系统讲清 Spring AI 应用如何查看调用链、记录 token 用量、控制日志边界，并建立基本的成本治理能力。
date: 2026-05-27
tags:
  - Spring AI
  - Observability
  - Spring Boot
  - AI 工程化
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L2-实战
articleType: practice
---

# Spring AI 可观测性与成本治理入门：别让你的 AI 接口上线后变成黑盒

很多 Java 开发者第一次做 Spring AI 项目时，重点通常都放在“先把回答跑出来”。这当然没错，但真正进入测试和上线阶段后，问题很快就会变成另一类：

- 这次回答为什么突然变慢了？
- 哪个接口 token 用量最高？
- 是模型贵，还是 prompt 太长？
- 工具调用到底执行了几次？
- 出问题时，日志里到底该看什么，哪些又不能记？

如果这些问题没有提前设计，AI 接口很容易变成一种“能跑，但看不清、控不住、复盘不了”的黑盒。

Spring AI 已经提供了比较完整的可观测性能力，能和 Spring Boot Actuator、Micrometer 这一套工程化基础设施接上。本文会面向有 Java / Spring Boot 基础、但 AI 工程经验较少的读者，循序渐进讲清楚：

- 为什么 AI 接口比普通 CRUD 更需要可观测性；
- Spring AI 里哪些数据可以看，哪些默认不会暴露；
- 怎样在 Spring Boot 项目里先建立最小可用的监控与日志方案；
- 怎样用 token 用量做基础成本治理；
- 常见误区和更稳妥的实践建议。

## 背景与问题

先看一个很典型的场景。

你写了一个 Spring Boot 接口，对外提供“生成学习计划”“总结需求文档”“调用工具查询内部资料”之类的 AI 能力。Demo 阶段感觉一切正常，但一到联调或上线，就可能遇到这些问题：

1. 某些请求 2 秒返回，某些请求要 18 秒。
2. 某个会话突然成本飙升，但不知道是 prompt 太长，还是 memory 堆太多。
3. 用户反馈“模型乱说”，但你没有留下请求上下文，无法复盘。
4. 你打开了详细日志，结果把敏感提示词和业务数据一起打进了日志平台。
5. 模型调用成功了，但工具调用链条里某一步失败，你只能看到最终回答，不知道中间发生了什么。

普通后端接口也需要监控，但 AI 接口有三个额外复杂点：

- **成本和 token 强相关**，不是只有 QPS 和 RT。
- **输入输出经常包含大段自然语言**，既大又可能敏感。
- **一次用户请求背后可能包含多层执行链**，比如 advisor、memory、RAG、tool calling、模型调用。

所以，AI 工程里的可观测性不是锦上添花，而是上线前就该补齐的底座。

## 先分清：可观测性不只是“多打几条日志”

Spring Boot 官方把 observability 概括为三根柱子：

| 维度 | 你可以怎么理解 | 在 AI 场景里的价值 |
| --- | --- | --- |
| Logging | 看发生了什么 | 查 prompt、响应、异常、业务上下文 |
| Metrics | 看趋势和统计 | 看延迟、调用次数、token 用量、失败率 |
| Traces | 看一次请求经过了哪些环节 | 查一次 AI 请求里 advisor、tool calling、模型调用的链路 |

很多新手一开始会用“全量打印请求和响应”来代替可观测性，这么做短期有效，但很快会遇到两个问题：

1. 日志噪音太大，真正的问题反而淹没了。
2. prompt 和 completion 往往带有敏感业务数据，不适合默认全量记录。

Spring AI 官方文档特别强调了一点：prompt 和 completion 数据通常很大，而且可能包含敏感信息，因此**默认不会导出**。这其实是一个很合理的默认值。

## Spring AI 里的核心概念

### 1. `spring-boot-starter-actuator`

Spring AI 的 observability 能力不是凭空工作的。官方文档明确要求引入 `spring-boot-starter-actuator`，它是整个监控、指标和 tracing 体系的入口。

最小依赖通常长这样：

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-actuator</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
</dependencies>
```

如果你连 Actuator 都没接上，那后面很多 AI 指标、端点和链路能力都无从谈起。

### 2. `ChatClient`、`ChatModel`、`Advisor`、`Tool Calling` 都有观测点

Spring AI 不是只监控最终的模型调用。根据当前官方 observability 文档，它会为这些核心组件记录观测数据：

- `ChatClient`
- `Advisor`
- `ChatModel`
- `Tool Calling`
- `EmbeddingModel`
- `VectorStore`

这意味着什么？

意味着你不应该只盯着“模型接口慢不慢”，还要能区分：

- 是不是某个 advisor 做了太多事情；
- 是不是 tool calling 额外拖长了时延；
- 是不是 RAG 检索或向量库响应有问题；
- 是不是模型本身耗时高。

### 3. 低基数标签和高基数标签

Spring Boot 和 Spring AI 都强调一个概念：**低基数键**适合进 metrics，**高基数键**通常只适合进 traces。

这是初学者很容易忽略的点。比如：

- `model=gpt-4.1-mini` 这种值种类不多，适合做指标维度。
- `conversationId=abc-20260527-93821` 这种值几乎每次都不一样，不适合直接拿去做大规模 metrics 聚合。

Spring AI 当前文档就区分了这两类信息。像 prompt 本文、conversation ID、tool names 这类更细节的数据，更偏向 trace 或调试用途，而不是“无脑全塞进指标系统”。

### 4. `ChatResponse` 里的 `Usage`

如果你想做成本治理，一个非常实用的入口是 `ChatResponse` 的 metadata。

Spring AI 官方文档说明，`ChatResponse` 可以拿到 usage 信息，包括：

- `promptTokens`
- `completionTokens`
- `totalTokens`

而且现在 `Usage` 还支持 `getNativeUsage()`，允许你在需要时读取更贴近具体模型平台的原生 usage 细节。

对于 Java 团队来说，这很关键，因为它给了你一个不用自己手搓解析逻辑的标准入口。

### 5. `SimpleLoggerAdvisor`

如果你只是想先在本地把请求和响应看清楚，`SimpleLoggerAdvisor` 是一个很好理解的起点。

Spring AI 当前官方文档说明：

- 它可以记录 `ChatClientRequest` 和 `ChatResponse`；
- 要看到日志，需要把 `org.springframework.ai.chat.client.advisor` 的日志级别开到 `DEBUG`；
- 它还支持自定义“请求怎么转字符串、响应怎么转字符串”。

这比“随手在业务层 `log.info(prompt)`”更规范，因为它更贴近 `ChatClient` 执行链本身。

## 适用场景与不适用场景

### 适合优先做可观测性治理的场景

- 准备从 Demo 进入测试环境或生产环境。
- 一个接口后面接了 memory、RAG、tool calling 等多层能力。
- 团队开始关注调用成本，而不只是“能不能返回答案”。
- 需要排查慢请求、失败请求、偶发性 hallucination。
- 需要对 AI 请求做基本审计和问题复盘。

### 不适合一开始就上很重方案的场景

- 你还在本地写第一个 `ChatClient` Hello World。
- 你只有单人临时实验，还没有上线和多人使用计划。
- 你当前最核心的问题其实是模型能力验证，而不是工程运营。

不过即便是 Demo 阶段，我也建议至少先补两件事：

1. 能看到每次请求的 token 用量。
2. 能区分本地调试日志和生产日志策略。

因为这两件事后面几乎一定会用到。

## 一个适合小白理解的最小落地方案

可以先用下面这条链路理解：

```text
Controller -> ChatClient -> Actuator/Micrometer -> metrics/traces/logs
                          -> ChatResponse metadata -> token usage
```

对于大多数 Spring Boot 初学者，最小可用方案不是一上来接一堆 APM 平台，而是按下面顺序推进：

1. 接入 Actuator。
2. 暴露最基本的观测端点。
3. 让代码能打印标准 usage。
4. 只在本地或测试环境打开 prompt/completion 日志。
5. 再决定要不要接 Prometheus、Grafana 或链路追踪平台。

## 方案一：先把最基本的指标和端点接起来

### 配置示例

```yaml
spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      chat:
        options:
          model: gpt-4.1-mini

management:
  endpoints:
    web:
      exposure:
        include: "health,info,metrics,prometheus"
```

这里有几个初学者容易忽略的点：

- Spring Boot 默认不会把所有 actuator 端点都暴露出来。
- 官方文档说明，HTTP 默认只暴露 `/health`。
- 如果你要看 metrics 或给 Prometheus 抓取，就要显式配置 `include`。

如果你的服务对公网开放，还必须再补一层安全控制，不要把 actuator 端点裸露出去。

### 你能得到什么

接上之后，至少可以先查看：

- `/actuator/health`
- `/actuator/metrics`
- `/actuator/prometheus`

其中 `/actuator/metrics` 适合先用来诊断“系统里到底有哪些指标名”，而 `/actuator/prometheus` 更适合接 Prometheus 采集。

## 方案二：在代码里拿到 token 用量

很多成本治理文章会直接上平台账单截图，但对后端开发来说，最实用的第一步其实是：**让每次调用都能在服务端拿到 usage 数据**。

### Service 示例

```java
package com.llcode.blog.observability;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.metadata.Usage;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.stereotype.Service;

@Service
public class AiSummaryService {

    private final ChatClient chatClient;

    public AiSummaryService(ChatClient.Builder chatClientBuilder) {
        this.chatClient = chatClientBuilder.build();
    }

    public ArticleSummaryResult summarize(String articleText) {
        ChatResponse response = chatClient.prompt()
            .system("""
                你是一个面向 Java 初学者的技术内容整理助手。
                回答要准确、简洁；不确定的信息要明确说明不确定。
                """)
            .user("请总结下面文章的关键内容，并给出 3 条学习建议：\n" + articleText)
            .call()
            .chatResponse();

        Usage usage = response.getMetadata().getUsage();

        return new ArticleSummaryResult(
            response.getResult().getOutput().getText(),
            usage.getPromptTokens(),
            usage.getCompletionTokens(),
            usage.getTotalTokens()
        );
    }
}
```

对应的返回对象：

```java
package com.llcode.blog.observability;

public record ArticleSummaryResult(
    String content,
    Integer promptTokens,
    Integer completionTokens,
    Integer totalTokens
) {
}
```

这个示例的重点不在“把 token 返回给前端”，而在于告诉你：

- `ChatResponse` 比 `content()` 多了元数据；
- usage 是做成本统计的基础；
- 你后面不管是落库、打指标还是写审计日志，都应该优先基于这个标准入口。

### 一个更贴近生产的思路

真实项目里，不建议把 usage 只打印在控制台。更实用的做法通常是：

1. 把 usage 记录到业务日志。
2. 按接口、模型、租户或用户做聚合统计。
3. 为“总 token 数”“平均 token 数”“高成本会话”设置告警阈值。

## 方案三：用 `SimpleLoggerAdvisor` 做开发期调试

### Bean 配置示例

```java
package com.llcode.blog.observability;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.SimpleLoggerAdvisor;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class AiClientConfig {

    @Bean
    ChatClient chatClient(ChatModel chatModel) {
        return ChatClient.builder(chatModel)
            .defaultAdvisors(new SimpleLoggerAdvisor())
            .build();
    }
}
```

### 日志级别示例

```yaml
logging:
  level:
    org.springframework.ai.chat.client.advisor: DEBUG
```

Spring AI 官方文档已经提醒过，`SimpleLoggerAdvisor` 适合调试，但生产环境要谨慎，因为日志内容可能包含敏感 prompt 和 completion。

所以更稳妥的做法是：

- 本地开发环境：可以开详细日志，方便看 prompt 和 response。
- 测试环境：只对特定接口、特定时间段临时开启。
- 生产环境：默认关闭详细文本日志，只保留必要的结构化元数据。

### 自定义“记录什么”

如果你确实需要在生产环境保留少量诊断信息，建议不要直接全量记录请求内容，而是自定义日志输出，比如只记：

- 模型名；
- 接口名；
- 会话 ID 的脱敏值；
- token 数；
- 是否发生 tool calling；
- 耗时和异常类型。

这样能保留排查价值，又不会把整段业务内容暴露出去。

## 工程落地时最重要的设计点

### 1. 先把“看什么”想清楚，再决定怎么采集

很多团队一上来就接 Prometheus、Grafana、Tracing 平台，但没人先定义目标，结果是数据很多，决策很少。

对 AI 接口，我建议先盯住这几类问题：

| 关注点 | 最值得先看的指标或信息 |
| --- | --- |
| 性能 | 请求耗时、慢请求比例、超时次数 |
| 成本 | prompt tokens、completion tokens、total tokens |
| 稳定性 | 失败率、重试次数、工具调用失败次数 |
| 风险 | 是否记录了敏感 prompt、是否暴露了过多 actuator 端点 |
| 复盘 | 某个请求是否能串起 controller、advisor、tool calling、model 调用 |

如果这张表里的问题都答不上来，说明你当前的可观测性还不够用。

### 2. 成本治理要和业务场景绑在一起

只看“这个月账单多少钱”帮助不大。更有用的是把成本和业务动作对应起来。

比如你可以按下面方式拆：

- 每个接口平均 token 数；
- 每种模型平均单次成本；
- 每个租户每日总 token；
- 哪些请求的 prompt 特别长；
- 哪些接口 completion 明显过长，说明提示词约束不够。

这样你才能进一步判断：

- 是不是该换更便宜的模型；
- 是不是该缩短 system prompt；
- 是不是该把上下文窗口调小；
- 是不是该把某些任务改成结构化输出而不是长文本生成。

### 3. prompt / completion 日志默认要“谨慎关闭”

Spring AI 官方文档对 `spring.ai.chat.client.observations.log-prompt` 和 `log-completion` 的默认值是 `false`。这个默认值不要轻易推翻。

因为这些内容经常包含：

- 用户原文输入；
- 内部文档片段；
- 脱敏不完整的业务字段；
- system prompt 里的安全策略或业务规则。

所以更推荐的做法是：

```yaml
spring:
  ai:
    chat:
      client:
        observations:
          log-prompt: false
          log-completion: false
```

如果要开，也最好只在受控环境中临时打开。

### 4. 指标适合看趋势，trace 适合查单次问题

这是很多新手容易混淆的点。

- 想知道“最近一小时哪个模型最慢”，看 metrics。
- 想知道“为什么这一个请求慢了 12 秒”，看 trace。

Spring AI 文档已经把高基数数据更多地放到 tracing 语义里，这种设计本身就是在提醒你：不要试图用单条指标解决所有问题。

### 5. 工具调用和 RAG 也要纳入观测范围

如果你的系统已经接了 tool calling、MCP、RAG 或向量库，不要只观察最终模型响应。

因为实际慢点可能在：

- advisor 链；
- retrieval 检索；
- vector store 查询；
- 外部工具超时；
- 工具返回结果过大，导致模型二次处理成本上升。

一个很常见的误判是：“模型太慢了，换模型吧。”  
其实真实问题可能只是你给模型喂了太多无效上下文，或者工具返回了 300KB 文本。

## 常见坑

### 1. 只有日志，没有指标

只靠日志查问题，短期可行，长期一定累。

因为日志更适合查个案，而指标更适合看趋势。没有 metrics，你很难回答：

- 哪个接口平均最贵？
- 哪个模型在过去 24 小时最慢？
- 本周 token 总量是不是异常上涨？

### 2. 打开所有 prompt/completion 日志后长期不关

这基本是 AI 项目最常见的治理事故之一。

它会带来三个问题：

- 日志成本上升；
- 敏感数据风险上升；
- 排查时真正有用的信息反而更难找。

开发和生产一定要分环境策略。

### 3. 只看 `content()`，从不看 `chatResponse()`

如果你永远只写：

```java
String result = chatClient.prompt()
    .user("...")
    .call()
    .content();
```

那你拿到的只有文本，不容易顺手接 usage、metadata 和更丰富的观测信息。

不是说 `content()` 不能用，而是只要涉及工程治理、成本统计、复盘分析，`chatResponse()` 通常更值得优先考虑。

### 4. 把 actuator 端点直接暴露到公网

Spring Boot 官方文档已经明确提醒，端点可能包含敏感信息，暴露时要非常谨慎。

至少要做到：

- 只开放必要端点；
- 放在内网或受控网关后；
- 配合 Spring Security 或基础设施访问控制；
- 不要为了省事就 `include: "*"` 然后忘了回头收口。

### 5. 只盯模型，不盯上下文

很多团队成本失控的根本原因，不是模型单价太高，而是：

- prompt 太啰嗦；
- history 窗口太大；
- RAG 召回文档过多；
- 工具返回过长文本；
- completion 没有限制输出边界。

所以成本治理本质上不是“盯着账单”，而是“治理上下文和输出结构”。

## 实践建议

如果你准备在 Spring Boot 项目里认真落地 Spring AI，可观测性和成本治理可以按这个顺序推进：

1. 先引入 `spring-boot-starter-actuator`，确认 `/actuator/metrics` 可用。
2. 在关键接口里从 `ChatResponse` 提取 usage，先把 token 数据记录下来。
3. 本地用 `SimpleLoggerAdvisor` 调试 prompt 和响应，不要直接照搬到生产。
4. 明确生产环境的日志脱敏规则和 actuator 暴露策略。
5. 再逐步接入 Prometheus、Grafana 或 tracing 平台，把趋势监控补齐。

对 Java 团队来说，最值得养成的习惯不是“多接一个炫酷模型”，而是：

**每上线一个 AI 接口，都要回答清楚它慢不慢、贵不贵、出了问题能不能复盘。**

## 总结

Spring AI 的可观测性能力，本质上是在帮你把 AI 接口从“能返回字符串”推进到“可运营、可排查、可治理”的工程系统。

你只要先抓住下面几个关键点，就能少走很多弯路：

- 可观测性不只是日志，还包括 metrics 和 traces。
- Spring AI 已经能观测 `ChatClient`、`Advisor`、`ChatModel`、`Tool Calling` 等核心环节。
- 成本治理最实用的起点，是从 `ChatResponse` 的 usage 拿到 token 数据。
- prompt 和 completion 默认不记录，是出于体积和敏感信息考虑，这个默认值通常是合理的。
- 真正影响成本和稳定性的，很多时候不是模型本身，而是上下文管理和执行链设计。

如果你已经写完第一个 Spring AI 接口，下一步非常值得补上的能力，不是再多接一个模型，而是先把可观测性和成本治理打牢。这样你的 AI 应用才更像一个能长期维护的后端系统，而不是一个偶尔能跑通的 Demo。

## 参考资料

- [Spring AI Reference: Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
- [Spring AI Reference: Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI Reference: Using Chat/Embedding Response Usage](https://docs.spring.io/spring-ai/reference/api/usage-handling.html)
- [Spring AI Reference: Advisors API](https://docs.spring.io/spring-ai/reference/api/advisors.html)
- [Spring Boot Reference: Observability](https://docs.spring.io/spring-boot/reference/actuator/observability.html)
- [Spring Boot Reference: Actuator Endpoints](https://docs.spring.io/spring-boot/reference/actuator/endpoints.html)
