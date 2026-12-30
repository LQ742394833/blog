---
title: Spring AI Token 预算治理入门：别让上下文越堆越多，最后把成本和延迟一起拉爆
description: 面向有 Java 和 Spring Boot 基础、但 AI 工程经验较少的读者，系统讲清楚什么是 Token 预算、为什么上下文窗口管理会直接影响成本与稳定性，以及如何在 Spring AI 项目里做可落地的输入裁剪、历史压缩和模型分层。
date: 2026-06-16
tags:
  - Spring AI
  - Token
  - 上下文窗口
  - 成本治理
  - Spring Boot
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L2-实战
articleType: practice
---

# Spring AI Token 预算治理入门：别让上下文越堆越多，最后把成本和延迟一起拉爆

很多 Java 团队第一次做 AI 功能时，最容易忽略的一件事，不是模型能不能接通，而是 **上下文会不会失控**。

一开始你可能只是做一个简单问答接口：

```java
String answer = chatClient.prompt()
    .user("请总结这段内容：" + content)
    .call()
    .content();
```

Demo 阶段通常没问题，但一旦进入真实业务，很快就会往请求里继续加东西：

- 系统提示词要更详细；
- 用户历史对话要带上；
- RAG 检索结果要附上；
- 工具调用返回结果要放进上下文；
- 审计信息、业务规则、Few-shot 示例也想一起塞进去。

最后你会遇到几个非常现实的问题：

- 请求越来越贵，单次调用成本上升；
- 首字返回越来越慢，接口延迟变差；
- 模型开始丢关键信息，回答反而不稳定；
- 触发上下文窗口限制，直接报错或被截断；
- 明明是“想让模型知道更多”，结果却让模型更难抓住重点。

这篇文章想解决的，就是这个常见但经常被低估的工程问题：

**在 Spring AI 项目里，如何理解 Token 预算，如何控制上下文长度，什么时候该裁剪、压缩、分层，什么时候不该继续往 Prompt 里硬塞内容。**

## 背景与问题：为什么 AI 接口越做越慢、越做越贵

传统 Java 接口的主要成本，通常来自数据库、缓存、网络调用和业务计算。
但对大模型接口来说，除了这些以外，还有一个必须单独治理的成本项：**输入和输出的 Token 消耗**。

可以先用一个适合小白理解的方式来理解：

- 你发给模型的系统提示词、用户问题、历史消息、检索结果、工具结果，都会占用输入 Token；
- 模型返回给你的内容，会占用输出 Token；
- 模型能处理的总量，受上下文窗口限制；
- 你输入得越多，通常花费越高、延迟越大，而且不一定更好。

所以，AI 工程里的一个常见误区是：

> 把“信息放得更多”误以为是“回答会更准确”。

现实通常不是这样。上下文过长后，模型可能出现这些问题：

- 关键信号被淹没在大量无关文本里；
- 检索结果太多，模型不知道该优先参考哪一段；
- 对话历史太长，真正当前轮有用的内容占比反而变小；
- 输出空间被挤压，导致回答中途截断；
- 某些供应商模型在超大输入下延迟明显上升。

这也是为什么 Spring AI 官方文档在 `ChatClient`、Prompt、Chat Memory 等部分，都会强调消息组织、记忆窗口和调用链设计，而不是鼓励“把所有内容都塞进去”。

## 先把核心概念讲清楚

### 什么是 Token

Token 不是“字符数”，也不是“单词数”，而是模型内部用于处理文本的一种分词单位。

对工程实践来说，你不需要先把分词算法研究透，先记住三件事就够了：

1. 一段文本越长，通常 Token 越多。
2. 中英文、标点、代码、JSON、表格的 Token 消耗方式并不完全一样。
3. 你不能用“看起来不长”来判断它是否便宜。

### 什么是上下文窗口

上下文窗口可以理解成：**模型一次调用里，能同时处理的总信息容量上限**。

这个总量通常包括：

- 系统消息；
- 用户消息；
- 历史消息；
- 工具调用相关内容；
- 检索增强内容；
- 模型最终输出。

这里最容易踩的坑是：**很多人只盯输入，不给输出留空间。**

所以“Token 预算”本质上是在做一件事：

**提前规划：哪些内容值得进入上下文，各自最多占多少，给输出保留多少空间。**

### 什么是 Token 预算

你可以把它理解成 AI 版本的容量规划。

一个比较实用的工程化拆法是：

| 预算项 | 说明 | 典型内容 |
| --- | --- | --- |
| 系统预算 | 固定规则占用 | 系统提示词、风格要求、安全规则 |
| 历史预算 | 多轮对话占用 | 最近若干轮消息 |
| 检索预算 | 外部资料占用 | RAG 片段、知识库命中内容 |
| 工具预算 | 工具结果占用 | 查询结果、接口响应、数据库摘要 |
| 输出预算 | 给模型回答预留空间 | 摘要、结构化结果、解释文本 |

## 适用场景与不适用场景

### 什么场景特别适合做 Token 预算治理

- 多轮对话应用，需要带历史消息；
- RAG 问答，需要注入检索片段；
- Tool Calling 场景，需要把工具结果回填给模型；
- 审批、工单、报告生成等长文本场景；
- 面向企业内部知识库的 Agent 或半自动助手；
- 成本敏感或延迟敏感的线上接口。

### 什么场景不需要一开始就做得很重

- 单轮、短输入、短输出的简单改写任务；
- 纯 Demo、临时 PoC；
- 完全离线、低频、内部实验型脚本。

但只要已经出现请求越来越长、越来越慢、越来越贵的信号，就应该开始治理。

## 工程落地思路：不要只会“删一点字”

### 第一层：给不同上下文来源设预算上限

不要把所有内容混在一起算。更实际的做法是先按来源分桶。

| 来源 | 治理目标 |
| --- | --- |
| 系统提示词 | 控制为稳定、短小、可维护的固定规则 |
| 用户当前问题 | 原样保留，避免过度加工导致意图漂移 |
| 历史消息 | 只保留最近若干轮，避免无限增长 |
| 检索片段 | 只保留最相关的少量片段 |
| 工具结果 | 不回填原始大对象，只回填提炼后的结果 |
| 输出预留 | 明确保留回答空间，避免输出截断 |

### 第二层：优先做选择，不要优先做堆叠

真正有效的优化，常常不是压缩文本，而是减少无效上下文进入模型。

- 历史消息只保留最近若干轮；
- RAG 只保留 TopK 较小的高相关片段；
- 工具结果先做结构化提炼再返回；
- 同类规则不要在系统消息和用户消息里重复写多次；
- Few-shot 示例只保留最能约束输出风格的 1 到 2 组。

### 第三层：必须压缩时，用“摘要化”代替“原样拼接”

如果业务确实需要带较长历史或工具结果，不要把原始内容整段回填。更好的方法通常是：

- 把长历史压缩成阶段摘要；
- 把原始日志提炼成关键事件列表；
- 把工具返回的大 JSON 提炼成业务字段摘要；
- 把多段检索结果先做去重和合并。

### 第四层：把预算治理做成调用链的一部分

不要依赖开发者每次手写判断。更稳的方式是把它变成固定流程：

1. 组装候选上下文。
2. 按来源打标签。
3. 按优先级截断或压缩。
4. 给输出预留空间。
5. 记录本次请求的长度、耗时和结果质量。

## Spring AI 里怎么落地

Spring AI 没有要求必须用某一种固定的“Token 预算组件”解决所有问题，但官方文档已经给出了几个足够重要的落地点：

- `ChatClient` 负责请求组织；
- `MessageWindowChatMemory` 适合做有限窗口记忆；
- Advisors 适合在调用链前后插入统一处理；
- Prompt 模板适合把固定规则和动态内容分开管理。

### 方案一：先用有限窗口记忆控制历史长度

Spring AI 文档明确说明，`MessageWindowChatMemory` 会维护一个有限大小的消息窗口，超过窗口后旧消息会被淘汰，而系统消息会被保留。

```java
package com.llcoding.blog.ai.token;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.MessageChatMemoryAdvisor;
import org.springframework.ai.chat.memory.InMemoryChatMemoryRepository;
import org.springframework.ai.chat.memory.MessageWindowChatMemory;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * ChatClient 与对话窗口配置。
 *
 * <p>该配置用于限制多轮对话历史消息的数量，避免上下文随着轮次增长而无限膨胀。</p>
 */
@Configuration
public class ChatClientConfig {

    /**
     * 创建聊天客户端。
     *
     * @param chatClientBuilder Spring AI 提供的 ChatClient 构造器
     * @return 带记忆窗口控制的 ChatClient
     */
    @Bean
    public ChatClient chatClient(ChatClient.Builder chatClientBuilder) {
        MessageWindowChatMemory chatMemory = MessageWindowChatMemory.builder()
            .chatMemoryRepository(new InMemoryChatMemoryRepository())
            .maxMessages(12)
            .build();

        return chatClientBuilder
            .defaultAdvisors(MessageChatMemoryAdvisor.builder(chatMemory).build())
            .build();
    }
}
```

这段代码的价值不在于 `12` 一定最优，而在于它先建立了一个事实：**历史消息是受控资源，不是无限资源。**

### 方案二：对 RAG 结果做数量和长度双重限制

RAG 初学者最常见的错误之一，就是检索命中很多片段后，全部原样拼进去。

```java
package com.llcoding.blog.ai.token;

import java.util.List;
import java.util.stream.Collectors;

import org.springframework.ai.document.Document;
import org.springframework.stereotype.Component;

/**
 * 检索内容裁剪器。
 *
 * <p>该组件用于在检索结果进入 Prompt 前，先限制片段数量和片段长度，避免 RAG 上下文失控。</p>
 */
@Component
public class RetrievedDocumentTrimmer {

    private static final int MAX_DOCUMENTS = 4;

    private static final int MAX_CHARS_PER_DOCUMENT = 800;

    /**
     * 裁剪检索结果。
     *
     * @param documents 原始检索结果
     * @return 可进入 Prompt 的裁剪后结果
     */
    public List<String> trim(List<Document> documents) {
        return documents.stream()
            .limit(MAX_DOCUMENTS)
            .map(Document::getText)
            .map(text -> text.length() <= MAX_CHARS_PER_DOCUMENT
                ? text
                : text.substring(0, MAX_CHARS_PER_DOCUMENT))
            .collect(Collectors.toList());
    }
}
```

### 方案三：把超长工具结果先摘要，再喂给模型

Spring AI 的 Tool Calling 文档说明，工具调用结果会回到模型上下文中。这意味着如果工具直接返回大对象、长日志或大段 JSON，上下文也会被迅速放大。

```java
package com.llcoding.blog.ai.token;

import java.util.List;
import java.util.stream.Collectors;

import org.springframework.stereotype.Component;

/**
 * 工具结果摘要器。
 *
 * <p>该组件用于把长结果集提炼成更短的业务摘要，避免工具回填内容直接挤爆上下文预算。</p>
 */
@Component
public class ToolResultSummarizer {

    /**
     * 生成订单摘要。
     *
     * @param orders 查询得到的订单列表
     * @return 供模型继续推理的摘要文本
     */
    public String summarizeOrders(List<OrderSnapshot> orders) {
        String detail = orders.stream()
            .limit(5)
            .map(order -> "订单号=" + order.getOrderNo()
                + "，状态=" + order.getStatus()
                + "，金额=" + order.getAmount())
            .collect(Collectors.joining("\n"));

        return "共查询到 " + orders.size() + " 条订单，以下展示前 5 条关键结果：\n" + detail;
    }
}
```

### 方案四：在 Advisor 里统一做上下文治理

如果项目已经进入多场景复用阶段，建议把治理逻辑下沉到 Advisor。

```java
package com.llcoding.blog.ai.token;

import org.springframework.ai.chat.client.advisor.api.Advisor;
import org.springframework.ai.chat.client.advisor.api.AdvisorChain;
import org.springframework.ai.chat.client.advisor.api.AdvisorContext;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.stereotype.Component;

/**
 * 上下文预算治理 Advisor。
 *
 * <p>该 Advisor 在请求进入模型前执行统一裁剪，并在响应返回后记录治理结果，适合多场景复用。</p>
 */
@Component
public class TokenBudgetAdvisor implements Advisor {

    /**
     * 执行治理逻辑。
     *
     * @param advisorContext 调用上下文
     * @param advisorChain 调用链
     * @return 模型响应
     */
    @Override
    public ChatResponse advise(AdvisorContext advisorContext, AdvisorChain advisorChain) {
        // MAIN: 这里适合统一处理历史消息、检索片段和工具结果的裁剪逻辑。
        // 示例代码省略具体 Token 统计实现，重点是把治理动作前置到统一调用链。
        return advisorChain.nextCall(advisorContext);
    }

    /**
     * 返回 Advisor 名称。
     *
     * @return 名称
     */
    @Override
    public String getName() {
        return "tokenBudgetAdvisor";
    }

    /**
     * 返回排序值。
     *
     * @return 顺序值
     */
    @Override
    public int getOrder() {
        return 0;
    }
}
```

这里故意没有伪造某个未经核实的“官方内置 Token 精确计算 API”。这类细节可能随版本或模型提供方变化。更重要的是工程原则：

- 把预算治理放在统一调用链；
- 让裁剪策略集中管理；
- 让后续日志、观测、评测有稳定挂载点。

## 常见坑

### 1. 只限制历史消息，不限制检索和工具结果

很多项目明明已经做了聊天窗口限制，但接口还是很长。原因通常不是记忆，而是检索结果和工具结果在膨胀。

### 2. 盲目增大 `TopK`

检索命中更多，不代表回答一定更准。相关性靠后的片段更可能带来噪音。

### 3. 不给输出留预算

输入塞得太满后，模型即使知道怎么回答，也没有足够空间说完整。

### 4. 把日志、SQL、HTTP 响应原文整段喂给模型

原始内容对排障人员可能有用，但对模型未必有用。更常见的正确做法是先提炼错误码、关键字段、时间范围和失败原因。

### 5. 没有观测，导致根本不知道哪里在变长

如果没有记录调用链里各部分的大致长度变化，就很难回答到底是谁让请求变长了。

## 实践建议

1. 把上下文当成稀缺资源，而不是缓存桶。
2. 先定优先级，再决定谁能进入 Prompt。
3. 先做简单预算表，再做复杂优化。
4. 把效果评估和预算治理一起做，不要只看“变短了没有”。
5. 涉及具体模型窗口、价格、供应商能力时，优先查官方文档，不要把未经确认的数据写成确定事实。

## 总结

Token 预算治理，表面上看是在省成本，实际上它同时影响三件事：

- 成本；
- 延迟；
- 回答稳定性。

对 Java / Spring Boot 团队来说，最值得尽早建立的认知不是“怎么把 Prompt 写得更长更全”，而是：

**上下文不是越多越好，而是越相关、越受控越好。**

如果你现在刚开始做 Spring AI 项目，建议先从下面三步开始：

1. 用有限窗口控制历史消息。
2. 对检索和工具结果做数量、长度和摘要治理。
3. 给输出预留空间，并记录调用链长度变化。

这样做出来的系统会更稳，也更像一个可维护的企业级 AI 应用，而不是一个“目前还能跑”的 Demo。

## 参考资料

- [Spring AI Reference: Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI Reference: Chat Memory](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
- [Spring AI Reference: Advisors](https://docs.spring.io/spring-ai/reference/api/advisors.html)
- [Spring AI Reference: Prompts](https://docs.spring.io/spring-ai/reference/api/prompt.html)
- [Spring AI Reference: Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference: RAG](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [OpenAI Platform Docs](https://platform.openai.com/docs/overview)
