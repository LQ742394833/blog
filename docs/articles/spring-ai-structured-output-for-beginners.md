---
title: Spring AI 结构化输出入门：别再让模型“随缘返回 JSON”
description: 面向 Java 与 Spring Boot 初学者，系统讲清 Spring AI 结构化输出的原理、适用场景、代码写法、常见坑与工程实践。
date: 2026-05-25
tags:
  - Spring AI
  - Structured Output
  - Spring Boot
  - AI 工程化
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L1-入门
articleType: guide
---

# Spring AI 结构化输出入门：别再让模型“随缘返回 JSON”

很多 Java 开发者第一次接 AI 接口时，都会写出类似这样的提示词：

```text
请返回 JSON，字段包括 title、summary、tags。
```

看起来很合理，但一到真实项目就容易翻车。模型可能：

- 多包一层 Markdown 代码块；
- 字段名大小写不一致；
- 漏字段；
- 把数字写成字符串；
- 明明要返回对象，却顺手加一段解释文字。

对人来说这不难理解，对程序来说却很致命。后端真正需要的不是“像 JSON 的文本”，而是**可以稳定映射成 Java 对象的结果**。

Spring AI 已经提供了较成熟的结构化输出能力，适合 Java / Spring Boot 项目直接落地。本文会从小白视角讲清楚：为什么它重要、什么时候该用、什么时候不该用、怎么在工程里写得更稳，以及有哪些常见误区。

## 背景与问题

先看一个常见需求：让模型帮你生成一份学习计划。

前端想拿到的数据通常不是一大段散文，而是这样的结构：

```json
{
  "level": "beginner",
  "weeks": 4,
  "topics": ["Java 基础复习", "Prompt 基础", "Spring AI 入门"]
}
```

因为后面还要继续做很多事：

- 渲染成表单或卡片；
- 存数据库；
- 传给下游服务；
- 做字段校验；
- 再生成 Excel、邮件或任务单。

如果你只拿到一段自由文本，就会进入“先让模型输出 JSON，再自己解析，再补各种兜底”的泥潭。

这类问题在 AI 应用里非常常见：

- 智能表单提取；
- 工单分类与路由；
- 简历、发票、合同等文档字段抽取；
- 生成文章大纲、测试用例、接口说明；
- Agent 执行前的参数整理。

所以，结构化输出不是“锦上添花”，而是很多后端场景能否稳定上线的分水岭。

## 先分清：结构化输出和 Function Calling 不是一回事

这两个概念经常被混在一起。

| 能力 | 解决的问题 | 更像什么 |
| --- | --- | --- |
| 结构化输出 | 让模型按指定结构返回结果 | 让回答变成可解析对象 |
| Function Calling / Tool Calling | 让模型决定是否调用你的工具 | 让模型去“干活” |

用更直白的话说：

- 你想让模型返回 `ArticleDraft`、`TicketLabelResult`、`InvoiceInfo` 这样的对象，优先考虑结构化输出。
- 你想让模型去调用“查订单”“创建工单”“查库存”这样的 Java 方法，才是 Function Calling。

OpenAI 官方文档也明确区分了这两类能力：如果目标是约束模型给用户的最终输出结构，应使用 structured outputs；如果目标是连接工具、函数和系统动作，应使用 function calling。

## Spring AI 里的核心概念

### 1. `.entity()`：最常用的入口

Spring AI 的 `ChatClient` 支持直接把模型输出映射成 Java 类型：

```java
StudyPlan plan = chatClient.prompt()
    .user("为 Java 初学者生成 4 周 Spring AI 学习计划")
    .call()
    .entity(StudyPlan.class);
```

这比“先拿字符串，再手动 JSON 解析”更符合后端工程习惯。

Spring AI 官方 `ChatClient` 文档也把 `entity(Class<T>)`、`entity(ParameterizedTypeReference<T>)` 和 `entity(StructuredOutputConverter<T>)` 列为结构化返回的标准做法。

### 2. `BeanOutputConverter`

如果目标是一个 Java Bean 或 record，Spring AI 底层通常会走 `BeanOutputConverter` 这条思路。

它做了两件重要的事：

1. 在调用前，给模型补充格式说明。
2. 在调用后，把输出反序列化成 Java 对象。

官方文档说明，`BeanOutputConverter` 会基于目标 Java 类型生成 JSON Schema，再用 `ObjectMapper` 转回对象。这也是为什么 `.entity(YourType.class)` 比“请返回 JSON”更稳。

### 3. Native Structured Output

越来越多模型支持原生结构化输出。Spring AI 当前文档中提到，可以通过 `AdvisorParams.ENABLE_NATIVE_STRUCTURED_OUTPUT` 启用原生模式，让 Spring AI 直接把生成的 JSON Schema 交给模型的原生 structured output API，而不是只靠提示词约束。

这通常会比纯文本约束更可靠。

但这里有两个要点：

- 不是所有模型都支持。
- 支持情况会随着模型和平台版本变化。

Spring AI 当前参考文档列出的原生支持示例包括 OpenAI GPT-4o 及之后支持 JSON Schema 的模型、Anthropic Claude 3.5 Sonnet 及之后部分模型、Gemini 1.5 Pro 及之后部分模型、Mistral Small 及之后支持 JSON Schema 的部分模型。**实际项目里仍应以你当前所用平台的官方文档和控制台能力为准。**

### 4. 结构化输出仍然不是“100% 永不出错”

这是很关键的一点。

Spring AI 官方文档明确提醒：`StructuredOutputConverter` 是一种 best effort 机制，模型不保证一定按要求返回结构化结果。因此，生产项目不能只有“能跑通”，还要考虑：

- 字段校验；
- 重试；
- 错误兜底；
- 降级；
- 可观测性。

## 适用场景与不适用场景

### 适合使用结构化输出的场景

- 返回给前端卡片、表格、表单的数据对象；
- 信息抽取，如发票字段、简历字段、会议纪要摘要；
- 内容生成后还要继续走程序逻辑；
- 希望减少手写 JSON 解析和正则修补；
- 需要把 AI 输出纳入现有 DTO / VO / record 体系。

### 不适合强行用结构化输出的场景

- 用户就只想看一段自然语言回答；
- 创意写作、营销文案、故事生成这类自由表达任务；
- 输出结构经常变化、字段边界不稳定；
- 你其实是想让模型调用工具，而不是返回对象。

一个常见误区是：**所有 AI 接口都返回对象。**  
其实没必要。结构化输出最适合“程序还要继续消费这份结果”的场景。

## 一个适合小白理解的最小落地方案

先给出推荐链路：

```text
Controller -> ChatClient -> .entity(YourType.class) -> 校验结果 -> 返回前端或写库
```

和普通字符串输出相比，区别主要有两点：

1. 先设计 Java 类型，而不是先写自然语言格式要求。
2. 调用后立刻校验，不要把模型结果当成绝对真相。

## 方案一：先用 record + `.entity()` 跑通

这套写法适合大多数 Spring Boot 入门项目。

### 依赖示例

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
</dependencies>
```

这里没有额外引入“结构化输出专用 starter”，因为 `ChatClient` 与 Spring AI 的 structured output converter 能力本身就在相关模块里。

### 定义返回对象

```java
package com.llcode.blog.structured;

import java.util.List;

public record StudyPlan(
    String targetUser,
    int weeks,
    List<String> topics,
    List<String> dailyActions,
    String warning
) {
}
```

对初学者来说，这里有一个很实用的原则：**先把对象设计得简单、扁平、字段语义清楚。**

不要一开始就上很多嵌套层级，否则模型更容易偏离结构。

### Service 示例

```java
package com.llcode.blog.structured;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.stereotype.Service;

@Service
public class StudyPlanService {

    private final ChatClient chatClient;

    public StudyPlanService(ChatClient.Builder chatClientBuilder) {
        this.chatClient = chatClientBuilder.build();
    }

    public StudyPlan generatePlan(String goal) {
        return chatClient.prompt()
            .system("""
                你是一个面向 Java 工程师的 AI 学习规划助手。
                回答必须准确、可执行；无法确认的内容要明确说明不确定性。
                规划应以初学者能落地为目标，不要写空泛口号。
                """)
            .user("""
                请为一名具备 Java 和 Spring Boot 基础、但 AI 经验较少的开发者，
                生成一份 4 周入门学习计划。目标是：%s
                """.formatted(goal))
            .call()
            .entity(StudyPlan.class);
    }
}
```

### Controller 示例

```java
package com.llcode.blog.structured;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class StudyPlanController {

    private final StudyPlanService studyPlanService;

    public StudyPlanController(StudyPlanService studyPlanService) {
        this.studyPlanService = studyPlanService;
    }

    @GetMapping("/ai/study-plan")
    public StudyPlan studyPlan(@RequestParam String goal) {
        return studyPlanService.generatePlan(goal);
    }
}
```

如果模型输出满足结构要求，Spring MVC 会继续把 `StudyPlan` 序列化成标准 JSON 返回给前端。

## 方案二：返回集合或更复杂类型

实际项目中，经常不是单个对象，而是一组对象。

Spring AI 官方文档提供了 `ParameterizedTypeReference<T>` 的方式来处理泛型类型：

```java
List<InterviewQuestion> questions = chatClient.prompt()
    .user("生成 5 道 Spring AI 入门面试题")
    .call()
    .entity(new ParameterizedTypeReference<List<InterviewQuestion>>() {});
```

对应 record：

```java
package com.llcode.blog.structured;

public record InterviewQuestion(
    String question,
    String expectedAnswer,
    String difficulty
) {
}
```

这个写法很适合：

- 题目列表；
- 标签列表；
- 文章大纲列表；
- 风险清单列表；
- 待办事项列表。

但要注意一个现实限制：Spring AI 当前文档明确提醒，部分模型原生 structured output **不支持顶层直接返回对象数组**。遇到这种情况，可以回退到 Spring AI 默认的 structured output conversion，而不要强依赖 native structured output。

更稳妥的工程写法往往是外面包一层对象：

```java
public record QuestionList(List<InterviewQuestion> items) {
}
```

## 方案三：启用 Native Structured Output

如果你的模型和平台支持原生结构化输出，可以尝试开启：

```java
package com.llcode.blog.structured;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.api.AdvisorParams;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class StructuredOutputConfig {

    @Bean
    ChatClient chatClient(ChatClient.Builder builder) {
        return builder
            .defaultAdvisors(AdvisorParams.ENABLE_NATIVE_STRUCTURED_OUTPUT)
            .build();
    }
}
```

或者按单次调用启用：

```java
StudyPlan plan = chatClient.prompt()
    .advisors(AdvisorParams.ENABLE_NATIVE_STRUCTURED_OUTPUT)
    .user("生成一份 Spring AI 学习计划")
    .call()
    .entity(StudyPlan.class);
```

这里需要特别提醒两点：

- 这类能力是否可用，取决于具体模型和平台接入层。
- 即使同一家模型厂商支持 structured outputs，不同 API 入口、网关或代理平台也可能存在差异。

所以线上项目不要只看本地 Demo 成功一次，就断定“所有环境都支持”。

## 工程落地时最重要的设计点

### 1. 先设计 DTO，再写提示词

很多人写 AI 接口时是反过来的：先写 prompt，再想怎么解析。

更符合 Java 工程化的方法是：

1. 先定义返回对象。
2. 再想前端或下游真正需要哪些字段。
3. 最后才写 prompt。

因为结构越明确，后续的校验、测试、演进和重构越容易。

### 2. 字段少而准，比“大而全”更稳

对象字段越多、层级越深、约束越复杂，模型越容易出错。

入门阶段建议优先遵守这三条：

- 必要字段优先，不要一次设计 20 个字段；
- 字段命名清楚，不要出现 `value1`、`desc2` 这类含糊名字；
- 能枚举就枚举，能拆步骤就拆步骤。

比如工单分类结果，用下面这种结构就比一大坨自由文本好很多：

```java
public record TicketRouteResult(
    String category,
    String priority,
    String summary,
    boolean needHumanSupport
) {
}
```

### 3. 模型输出要二次校验

结构化输出解决的是“形式尽量对”，不等于“业务一定对”。

例如：

- `priority` 返回了 `HIGH`，但你的系统只接受 `P1/P2/P3`；
- `weeks` 返回了 `0`；
- `topics` 空数组；
- `warning` 字段编造了并不存在的产品能力。

所以建议在业务层补一层校验：

```java
package com.llcode.blog.structured;

import java.util.Set;

import org.springframework.stereotype.Component;
import org.springframework.util.Assert;

@Component
public class TicketRouteValidator {

    private static final Set<String> ALLOWED_PRIORITIES = Set.of("P1", "P2", "P3");

    public void validate(TicketRouteResult result) {
        Assert.hasText(result.category(), "category 不能为空");
        Assert.isTrue(ALLOWED_PRIORITIES.contains(result.priority()), "priority 不合法");
        Assert.hasText(result.summary(), "summary 不能为空");
    }
}
```

### 4. 不确定的事实要让模型明确说“不确定”

如果任务涉及价格、版本特性、模型能力、是否支持某个 API 等易变化事实，不要只追求“结构合法”，还要约束回答策略。

例如在 system prompt 里补上：

```text
无法确认的信息请明确标记为 uncertain，不要猜测。
```

然后在结构里预留字段：

```java
public record ModelCapabilityCheck(
    String capability,
    boolean supported,
    String evidence,
    boolean uncertain
) {
}
```

这样比只返回一段貌似肯定的话更利于工程治理。

### 5. 把 AI 输出纳入日志和指标体系

结构化输出一旦进入真实业务流程，就要看稳定性，而不是只看“偶尔跑通”。

Spring AI 当前官方文档提供了 `ChatClient`、`ChatModel` 等组件的 observability 能力，结合 Spring Boot Actuator 可以观测调用耗时和相关 tracing 信息。对生产项目来说，至少建议记录：

- 哪个接口在请求模型；
- 使用了哪个模型；
- 结构化解析成功还是失败；
- 重试次数；
- 失败时的请求 ID 和会话 ID。

这会直接影响你后面排查“为什么今天工单分类突然乱了”。

## 常见坑

### 1. 只写“请返回 JSON”，却不用 `.entity()`

这是最典型的入门误区。

问题不在于“返回 JSON”这句话完全没用，而在于它过于脆弱。一旦模型：

- 外面包了 ```json；
- 多写一句解释；
- 漏了逗号；
- 字段拼错；

你的解析逻辑就很难看。

在 Spring AI 项目里，优先用 `.entity()` 或对应 converter，别自己从字符串硬抠。

### 2. 把结构化输出当成事实校验器

它只能约束“长什么样”，不能保证“内容是真的”。

例如让模型返回：

```java
public record PriceDecision(
    String modelName,
    double inputPrice,
    double outputPrice
) {
}
```

对象结构完全合法，也可能全是过时价格。涉及最新价格、版本能力、部署方式时，仍要查询官方文档或权威资料。

### 3. 顶层数组导致兼容性问题

前面提到过，一些模型的原生 structured output 对“顶层直接是对象数组”支持不好。这种时候不要死磕，直接包一层对象通常更稳。

### 4. DTO 设计得过于复杂

有些人一开始就设计四五层嵌套对象，还带很多可选字段。这样在常规业务接口里通常得不偿失。

如果你的目标是工单分类、文章大纲、学习计划、标签提取，通常 1 到 2 层结构就够了。

### 5. 没有失败兜底

结构化解析失败不是小概率神话事件，而是生产里迟早会碰到的现实。

建议至少准备一条兜底策略：

- 直接返回“本次生成失败，请重试”；
- 自动重试一次；
- 降级为纯文本；
- 进入人工审核队列。

Spring AI 当前文档中的 `StructuredOutputValidationAdvisor` 还提供了“校验失败后重试”的递归 advisor 思路，可用于进一步增强稳定性。

## 实践建议

如果你准备在 Spring Boot 项目里认真落地结构化输出，我建议按下面顺序推进：

1. 先选一个刚需场景，比如“工单分类结果对象化”或“学习计划对象化”。
2. 用 record 定义最小可用返回结构，字段控制在 4 到 8 个左右。
3. 用 `.entity()` 跑通，不要先写自定义 JSON 解析。
4. 补业务校验和失败兜底。
5. 再根据模型能力决定是否开启 native structured output。
6. 最后再补指标、日志、重试和回放能力。

对 Java 团队来说，最有价值的不是“让模型多说一点”，而是**让输出更像一个稳定接口**。

## 总结

Spring AI 的结构化输出，本质上是在帮你把“模型回答”变成“程序可以继续消费的数据对象”。

你只要先抓住这几个关键点：

- 想让程序继续处理结果时，优先考虑结构化输出。
- `.entity()` 是最实用的起点。
- Native Structured Output 更稳，但要确认模型和平台是否真的支持。
- 结构对了，不代表事实就一定对；业务校验仍然必不可少。
- 生产落地时要考虑失败兜底、重试和可观测性。

如果你已经写过第一个 `ChatClient` Demo，那么下一步非常值得补上的能力，就是结构化输出。它会明显降低后端对 AI 结果做二次加工时的脆弱度，也更符合 Java / Spring Boot 项目的工程化习惯。

## 参考资料

- [Spring AI Reference: Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI Reference: Structured Output Converter](https://docs.spring.io/spring-ai/reference/api/structured-output-converter.html)
- [Spring AI Reference: Recursive Advisors](https://docs.spring.io/spring-ai/reference/api/advisors-recursive.html)
- [Spring AI Reference: Observability](https://docs.spring.io/spring-ai/reference/observability/)
- [OpenAI Structured Outputs Guide](https://developers.openai.com/api/docs/guides/structured-outputs)
