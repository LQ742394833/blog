---
title: Spring AI Provider-Native Structured Output 入门：别再只靠提示词赌 JSON 结果
description: 面向有 Java 和 Spring Boot 基础、但 AI 工程经验较少的读者，系统讲清 Spring AI 原生结构化输出的价值、适用边界、配置方式、常见坑与工程实践。
date: 2026-07-05
tags:
  - Spring AI
  - Structured Output
  - Java
  - Spring Boot
  - LLM
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L2-实战
articleType: practice
---

# Spring AI Provider-Native Structured Output 入门：别再只靠提示词赌 JSON 结果

很多 Java 团队刚开始接 AI 接口时，都会遇到一个很实际的问题：

> 模型看起来“能返回 JSON”，但一到真正落地，就总有一些细节不稳定。

常见表现包括：

- 多返回了一段解释文字，导致 JSON 反序列化失败
- 字段名拼错了，后端 DTO 映射直接报错
- 明明要求返回对象，结果模型给了数组
- 复杂一点的嵌套结构里，某个子字段类型不对

如果你只是把模型结果打印出来看看，这些问题可能不明显；但只要你把 AI 输出接到：

- Java 对象反序列化
- 工作流编排
- 审批流入参
- 数据落库
- 下游接口调用

这些问题就会立刻从“偶发不优雅”变成“线上不可靠”。

Spring AI 早就提供了结构化输出能力，能把模型结果映射成 Java 类型。但截至 **2026-07-05**，Spring AI 官方文档已经进一步明确了一条更适合工程化的路径：**Provider-Native Structured Output**，也就是把 JSON Schema 直接交给模型提供商的原生结构化输出能力，而不只是把格式要求写进提示词里。

本文重点讲清楚：

- 它和普通结构化输出有什么区别
- 为什么对 Java / Spring Boot 项目很重要
- 什么时候适合用，什么时候不要硬上
- 在 Spring AI 里怎么落地
- 常见坑和实践建议是什么

## 背景与问题

先看最常见的一种写法：

```java
String answer = chatClient.prompt()
        .user("请返回一个包含姓名、年龄、职业的 JSON")
        .call()
        .content();
```

这种方式的问题，不在于“完全不能用”，而在于它本质上还是在**请求模型配合**，不是在**约束模型必须遵守**。

对小 Demo 来说，这常常已经够了。  
但在工程里，你通常更想要的是：

1. 输出结构稳定
2. 能直接映射成 Java 类型
3. 出错时能尽早暴露
4. 不要靠一堆字符串清洗去兜底

这正是结构化输出要解决的问题。

### 为什么只靠提示词不够

很多初学者会自然想到：

> 那我把提示词写得更严格一点，不就行了吗？

比如：

- “不要返回解释”
- “只返回 JSON”
- “字段名必须是 xxx”
- “严格按照示例格式输出”

这些写法能提升成功率，但它们仍然是**提示词层面的约束**。  
模型是否严格执行，仍然取决于模型能力、当前上下文、推理路径和具体模型版本。

Spring AI 官方文档对默认结构化输出的描述就很明确：默认情况下，JSON Schema 会作为格式说明附加到提示词里，然后再由框架在响应后做解析。这种方式可移植性很好，但不是提供商 API 级别的强约束。

## 先把核心概念讲清楚

### 1. 什么是普通结构化输出

在 Spring AI 里，最常见的写法是直接把结果映射成 Java 类型：

```java
MovieSummary summary = chatClient.prompt()
        .user("请总结《流浪地球 2》的题材、受众和一句话推荐")
        .call()
        .entity(MovieSummary.class);
```

这里的 `.entity()` 很方便，它会根据 Java 类型生成对应的结构描述，并尝试把模型返回结果反序列化成对象。

可以把它理解成两步：

1. 告诉模型“我希望你按这个结构返回”
2. 把返回结果反序列化成 Java 对象

这已经比手写 JSON 提示词强很多了。

### 2. 什么是 Provider-Native Structured Output

Provider-Native Structured Output 的核心变化是：

> 不再只是把结构要求写进提示词，而是把 JSON Schema 直接作为模型提供商 API 的约束参数发送出去。

Spring AI 官方文档对这点说得非常清楚：启用原生结构化输出后，Schema 不再附加到提示词文本中，而是直接交给底层模型提供商的结构化输出接口处理。

这带来三个直接好处：

- **更可靠**：不是“建议模型这么做”，而是由提供商接口在请求层做结构约束
- **提示词更干净**：不用在 Prompt 里塞一大段格式说明
- **通常更省上下文**：格式约束不再占用同样的提示词空间

### 3. 它和 Tool Calling 的关系是什么

这里很容易混淆。

Tool Calling 天生就是结构化的，因为模型调用工具时本来就要按工具参数 Schema 产出结构化参数。  
但如果你不是让模型调工具，而是让它直接输出一个 DTO、VO、报表对象、审核结果对象，那么这就属于**结构化输出**场景，不是 Tool Calling。

可以简单记成：

- **调用外部能力**：优先想 Tool Calling
- **生成可直接进入后端代码的数据对象**：优先想 Structured Output

### 4. Spring AI 里怎么启用

Spring AI 提供了两种常见入口：

- 在单次 `.entity()` 调用上启用
- 通过 Advisor 参数做全局启用

单次启用更适合先小范围验证，全局启用更适合你已经确认某个模型和场景长期稳定。

## 为什么它对 Java / Spring Boot 团队特别重要

Java 后端做 AI 接口时，往往不是为了“聊得像人”，而是为了“结果能接业务”。

例如你可能需要模型输出：

- 风险识别结果对象
- 工单分类结果对象
- 知识抽取结果对象
- 表单补全建议对象
- 工作流节点判断对象

这些输出一旦进入后端主链路，就会直接影响：

- DTO 映射
- Bean Validation
- 业务分支判断
- 消息投递
- 数据库存储

所以 Java 团队最怕的不是“模型偶尔说错一句话”，而是：

> 模型给了一个看起来像 JSON、但程序不能安全接住的结果。

从这个角度看，Provider-Native Structured Output 不是“一个更高级的写法”，而是**让 AI 输出更像企业级接口返回值**。

## 什么时候适合用，什么时候不适合用

### 适合用的场景

#### 1. 结果要直接映射成 Java 对象

比如：

- `IntentRecognitionResult`
- `RiskAuditResult`
- `RequirementSummary`
- `CustomerServiceReplyDraft`

这种场景下，结构稳定性通常比“文采”更重要。

#### 2. 输出会进入后续自动化流程

例如：

- 模型输出后立刻调用审批接口
- 模型输出后直接写数据库
- 模型输出后作为下一个 Agent / 工作流节点输入

这类链路里，输出结构越不稳定，系统越脆弱。

#### 3. 你已经被“看起来像 JSON，实际不好用”坑过

如果你已经出现过：

- Jackson 反序列化失败
- 某个字段缺失导致空指针
- 数组和对象结构不一致
- 模型解释文字污染 JSON

那就说明你确实该把“结构可靠性”当成一个单独问题治理。

### 不适合用的场景

#### 1. 你只是做开放式对话

比如：

- 通用问答
- 内容润色
- 营销文案生成
- 灵感发散

这类场景通常更关注语言表达，不一定需要强结构约束。

#### 2. 输出结构经常变化，且没有稳定 Schema

如果今天要这个字段，明天要那个字段，业务语义还没稳定，那先别着急做很强的 Schema 约束。  
先把业务输出模型定下来更重要。

#### 3. 当前模型并不稳定支持原生结构化输出

Spring AI 官方文档明确提醒：**原生结构化输出不是默认开启的**，因为不同提供商、不同模型、不同版本的支持程度并不一致。  
所以你不能把它当成“所有模型都稳定通用”的银弹。

## 工程落地思路

建议按下面顺序推进，而不是一上来全局开启。

### 1. 先明确你的输出对象

不要先问“怎么配”，先问：

> 我的业务真正想接住的对象长什么样？

例如：

- 字段是不是业务真正需要的
- 字段类型是否合理
- 是否存在可选字段和必填字段混在一起的问题
- 顶层结构到底该是对象还是列表

这一步对后续效果影响很大。

### 2. 先用单次调用验证

不要一开始就给全站 `ChatClient` 默认开启。  
建议先挑一个风险较低、结构明确的接口做试点。

比如：

- 意图识别
- 工单分类
- 文本摘要标签抽取

这类场景更容易观察效果。

### 3. 再叠加 Schema 校验与重试

很多人以为“用了原生结构化输出，就万无一失了”。  
这仍然不够严谨。

Spring AI 官方文档专门提供了 `validateSchema()`，用于在响应侧继续做 Schema 校验，并在失败时自动重试。  
这意味着你可以同时拥有：

- 请求侧的提供商原生约束
- 响应侧的本地校验与纠错重试

这两个能力不是替代关系，而是互补关系。

## 代码与配置示例

下面用一个贴近 Spring Boot 的例子说明：让模型把一段用户需求分析成结构化结果。

### 1. 定义输出对象

```java
package com.llcoding.blog.ai.dto;

import java.util.List;

/**
 * 需求分析结果。
 * <p>
 * 负责承接模型输出的结构化结果，供后续工单分类、优先级判断和需求流转使用。
 * 字段设计应尽量贴近真实业务，而不是为了演示随意堆字段。
 * </p>
 */
public record RequirementAnalysisResult(
        String summary,
        String priority,
        List<String> riskPoints,
        List<String> suggestedActions) {
}
```

这里建议优先使用**顶层对象**，不要急着用顶层数组。  
因为 Spring AI 官方文档已经明确提醒：某些提供商的原生结构化输出对顶层数组存在限制，例如 OpenAI 原生 Structured Outputs 不接受顶层数组 Schema。

### 2. 单次调用启用原生结构化输出

```java
package com.llcoding.blog.ai.service;

import com.llcoding.blog.ai.dto.RequirementAnalysisResult;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.stereotype.Service;

/**
 * 需求分析服务。
 * <p>
 * 负责调用大模型对原始需求描述做结构化分析，并将结果转换为强类型对象。
 * </p>
 */
@Service
public class RequirementAnalysisService {

    private final ChatClient chatClient;

    public RequirementAnalysisService(ChatClient chatClient) {
        this.chatClient = chatClient;
    }

    /**
     * 分析用户需求文本。
     *
     * @param requirementText 用户提交的原始需求描述
     * @return 结构化需求分析结果
     */
    public RequirementAnalysisResult analyze(String requirementText) {
        return this.chatClient.prompt()
                .user(u -> u.text("""
                        请分析下面这段需求描述，并输出摘要、优先级、风险点和建议动作。
                        需求原文：
                        {requirementText}
                        """).param("requirementText", requirementText))
                .call()
                // MAIN: 使用提供商原生结构化输出，让 Schema 通过模型提供商接口约束返回结构。
                .entity(RequirementAnalysisResult.class, spec -> spec.useProviderStructuredOutput());
    }
}
```

这段代码的关键点只有一个：

```java
spec.useProviderStructuredOutput()
```

它表示：这次 `.entity()` 调用不要只靠提示词附加格式说明，而是优先走提供商原生结构化输出能力。

### 3. 叠加 Schema 校验与自动重试

如果这是一个关键业务接口，建议继续叠加：

```java
public RequirementAnalysisResult analyze(String requirementText) {
    return this.chatClient.prompt()
            .user(u -> u.text("""
                    请分析下面这段需求描述，并输出摘要、优先级、风险点和建议动作。
                    需求原文：
                    {requirementText}
                    """).param("requirementText", requirementText))
            .call()
            .entity(RequirementAnalysisResult.class, spec -> spec
                    .useProviderStructuredOutput()
                    .validateSchema());
}
```

根据 Spring AI 官方 `ChatClient` 文档，`validateSchema()` 会在返回前校验 JSON 是否符合当前实体 Schema；若失败，会把错误追加到提示中并自动重试，默认最多重试 3 次。

### 4. 全局启用方式

如果你确认某个项目的主模型长期稳定支持这项能力，也可以通过 Advisor 参数做默认开启：

```java
package com.llcoding.blog.ai.config;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.api.AdvisorParams;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * AI 客户端配置。
 * <p>
 * 负责统一构建项目默认使用的 ChatClient，并为结构化输出相关能力提供全局默认设置。
 * </p>
 */
@Configuration
public class AiChatClientConfig {

    /**
     * 创建默认 ChatClient。
     *
     * @param builder ChatClient 构建器
     * @return 默认聊天客户端
     */
    @Bean
    public ChatClient chatClient(ChatClient.Builder builder) {
        return builder
                // MAIN: 对默认调用链启用原生结构化输出，前提是当前主模型已验证支持该能力。
                .defaultAdvisors(AdvisorParams.ENABLE_NATIVE_STRUCTURED_OUTPUT)
                .build();
    }
}
```

这里不要机械照搬。  
如果项目里既有开放式问答，也有结构化输出接口，那么全局开启不一定是最佳选择。很多时候，**按接口粒度启用**更稳。

## 一个适合小白理解的运行过程

你可以把这件事理解成下面两种模式的区别。

### 模式一：提示词约束

1. Spring AI 根据 Java 类型生成结构说明
2. 把这段结构说明拼进提示词
3. 模型尽量按要求输出
4. Spring AI 再尝试把文本解析成对象

### 模式二：提供商原生约束

1. Spring AI 根据 Java 类型生成 JSON Schema
2. 不把 Schema 当成长文本拼进提示词
3. 直接把 Schema 通过提供商原生 API 发送
4. 提供商侧对输出结构做约束
5. Spring AI 再把结果映射成 Java 对象

两者都能得到 Java 对象，但第二种更像：

> 不是“提醒模型按格式回答”，而是“在接口层要求它按这个结构返回”。

## 常见坑

### 1. 以为用了 `.entity()` 就等于绝对可靠

不是。

`.entity()` 解决的是“把结果映射成类型”的便利性；  
而 Provider-Native Structured Output 解决的是“结构约束尽量前移到提供商 API 层”。

如果你没启用原生结构化输出，那默认路径仍然更接近“提示词 + 解析”。

### 2. 把顶层数组当成默认选择

这在很多后端 DTO 设计里很常见，但对原生结构化输出不一定友好。  
Spring AI 官方文档明确指出，OpenAI 原生结构化输出不支持顶层数组 Schema。

不推荐这样直接返回：

```java
List<RequirementAnalysisResult> results = chatClient.prompt()
        .user("请生成多个需求分析结果")
        .call()
        .entity(new ParameterizedTypeReference<List<RequirementAnalysisResult>>() {},
                spec -> spec.useProviderStructuredOutput());
```

更稳的做法是包一层对象：

```java
/**
 * 需求分析结果列表。
 */
public record RequirementAnalysisList(List<RequirementAnalysisResult> items) {
}
```

### 3. 以为“支持结构化输出”就等于“所有 Schema 都支持”

不是。

Spring AI 官方文档已经明确提醒：即使某些模型提供了原生结构化输出，支持的 JSON Schema 能力也可能是部分的。  
例如复杂嵌套、某些组合类型、递归结构、正则模式等，都可能存在差异。

所以复杂对象一定要做真实联调，不要只看概念介绍就直接上生产。

### 4. 在流式输出场景里误用校验重试

根据 Spring AI 官方 `ChatClient` 文档，启用 `validateSchema()` 时，**不支持流式输出**。  
原因不难理解：它需要拿到完整 JSON 才能校验。

所以如果你当前接口核心诉求是：

- 先流式返回文本给前端
- 再逐段显示

那它和“严格结构校验后再反序列化”的目标本身就不完全一致。

### 5. 误以为本地模型一定稳定支持

Spring AI 官方文档对 Ollama 的提醒很具体：并不是所有本地模型都能稳定遵守结构化输出 Schema，尤其某些带 reasoning / thinking 特性的模型，可能返回推理文本而不是预期 JSON。

这意味着：

- 本地模型能跑通，不代表结构稳定
- 单次成功，不代表批量稳定
- Demo 可用，不代表生产可用

## 实践建议

### 1. 把它优先用于“结果要落业务”的接口

优先顺序建议是：

1. 结果需要直接映射成 DTO 的接口
2. 结果会进入自动化流程的接口
3. 结果错误成本高的接口

而不是先把它用在纯聊天页面上。

### 2. 默认优先顶层对象，而不是顶层数组

这不仅更贴近很多企业接口风格，也更容易兼容不同模型提供商的结构约束能力。

### 3. 对关键链路同时启用 `useProviderStructuredOutput()` 和 `validateSchema()`

一个负责**请求前约束**，一个负责**响应后校验**。  
如果你的接口结果要进入审批、落库、调用下游系统，这个组合通常更稳。

### 4. 先小范围灰度，不要全项目一键切换

你需要真实观察：

- 当前模型是否稳定支持
- 平均成功率是否提升
- 反序列化报错是否下降
- 延迟和 token 是否符合预期

### 5. 不要把所有复杂性都甩给模型

如果你的输出对象设计本身就混乱、字段语义不清、可选项过多，原生结构化输出也救不了这个接口设计。  
先把 Java 侧类型建模做好，模型约束才有意义。

## 总结

Provider-Native Structured Output 解决的核心问题不是“怎么让模型更像在输出 JSON”，而是：

> **怎么让结构约束从提示词层，前移到模型提供商 API 层。**

对 Java / Spring Boot 团队来说，它尤其适合：

- 结果要直接映射为 Java 对象
- 结果要进入自动化业务链路
- 你已经开始认真治理 AI 输出稳定性

如果你现在只是做开放式对话，它不一定是第一优先级。  
但如果你已经在做 AI 结果 DTO 化、流程化、服务化，那它是非常值得尽早掌握的一项工程能力。

一句话总结：

> **普通结构化输出是在“提示模型按格式回答”，Provider-Native Structured Output 是在“请求层要求模型按 Schema 返回”。**

## 参考资料

- [Spring AI 官方文档：Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI 官方文档：Structured Output Converter](https://docs.spring.io/spring-ai/reference/api/structured-output-converter.html)
- [Spring AI 官方文档：Provider-Native Structured Output](https://docs.spring.io/spring-ai/reference/2.0-SNAPSHOT/api/structured-output/native.html)
- [Spring AI 官方文档：Schema Validation & Self-Correction](https://docs.spring.io/spring-ai/reference/2.0-SNAPSHOT/api/structured-output/validation.html)
- [OpenAI 官方文章：Introducing Structured Outputs in the API](https://openai.com/index/introducing-structured-outputs-in-the-api/)
