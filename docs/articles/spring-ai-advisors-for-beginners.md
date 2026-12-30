---
title: Spring AI Advisor 入门：把记忆、检索、日志和拦截接到同一条调用链
description: 面向有 Java 与 Spring Boot 基础、但 AI 工程经验较少的读者，系统讲清 Spring AI Advisor 是什么、为什么它是工程化关键抽象、如何组合记忆、RAG、日志与安全控制。
date: 2026-06-03
tags:
  - Spring AI
  - Advisor
  - Spring Boot
  - RAG
  - AI 工程化
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L1-入门
articleType: guide
---

# Spring AI Advisor 入门：把记忆、检索、日志和拦截接到同一条调用链

很多 Java 开发者刚接触 Spring AI 时，最先写出来的往往是一个能跑通的 `ChatClient` 调用：

- 接收用户问题；
- 拼一段提示词；
- 调用模型；
- 返回结果。

第一步这样做完全没问题，但项目一旦进入真实业务，很快就会遇到新的工程问题：

- 怎么把会话记忆接进来，而且不同会话不能串台？
- 怎么在调用模型前先补充检索到的资料？
- 怎么记录请求和响应，便于排查问题？
- 怎么在进入模型前补充安全规则、审计信息、租户信息？

如果这些逻辑都手写在 Controller 或 Service 里，代码很容易越写越散。Spring AI 提供的 `Advisor`，就是专门用来解决这类问题的调用链扩展点。

这篇文章面向有 Java / Spring Boot 基础、但 AI 经验较少的读者，重点讲清下面几件事：

- `Advisor` 到底是什么；
- 它和过滤器、拦截器、AOP 有什么相似与不同；
- 哪些场景适合用，哪些场景不适合硬塞进去；
- 如何把记忆、RAG、日志串成一条可维护的调用链；
- 工程落地时最容易踩哪些坑。

> 说明：文中涉及的 API 行为，基于 2026-06-03 查阅的 Spring AI 官方参考文档与当前 API 文档整理。Spring AI 仍在持续演进，具体细节请以文末参考资料中的官方文档为准。

## 背景与问题

先看一个常见的企业内部 AI 助手需求：

1. 用户提问：“帮我总结退款超时规则。”
2. 系统需要先带上当前会话历史，避免上下文断裂。
3. 如果问题涉及公司制度，需要先到知识库检索相关资料。
4. 整个请求需要记录日志，便于定位慢请求与异常回答。
5. 进入模型前，还要补一段系统级规则，例如“只能基于检索资料回答，不知道就明确说不知道”。

如果你把这些逻辑都写在业务方法里，最后经常会变成下面这样：

- Service 方法里手动查记忆；
- 手动查向量库；
- 手动拼系统提示词；
- 手动打日志；
- 再调用模型；
- 最后再手动写回历史。

这种写法不是不能跑，而是有三个明显问题：

| 问题 | 具体表现 | 后果 |
| --- | --- | --- |
| 关注点混杂 | 业务逻辑和 AI 调用细节耦合在一起 | 代码难维护、难复用 |
| 组合能力差 | 想新增日志、审计、限流时只能继续堆代码 | 调用链越来越乱 |
| 行为不一致 | 不同接口各自拼装 prompt 和上下文 | 同类接口表现漂移 |

`Advisor` 的价值，就是把“在模型调用前后做增强处理”抽出来，变成统一的链式机制。

## 先把概念讲清：Advisor 是什么

可以先把 `Advisor` 理解成 **Spring AI 调用链上的增强器**。

它的核心作用不是替代模型，而是在调用模型前后，对请求和响应做统一处理，例如：

- 在请求进入模型前附加上下文；
- 在请求中塞入会话参数；
- 调用知识库做检索，把结果补充进 prompt；
- 输出请求日志和响应日志；
- 在响应返回前做审计、包装或记录。

如果你熟悉 Spring 生态，可以用下面的类比理解：

| 机制 | 解决的问题 | 和 Advisor 的关系 |
| --- | --- | --- |
| Servlet Filter | HTTP 请求级别的统一处理 | 作用层次更靠外 |
| Spring MVC Interceptor | Controller 前后的增强 | 仍然不理解 AI Prompt |
| AOP | 横切逻辑复用 | 更偏通用方法增强 |
| Spring AI Advisor | AI 调用链级别增强 | 直接围绕 `ChatClient` 请求与响应工作 |

换句话说，`Advisor` 不是处理 HTTP 的，也不是替代业务 Service 的；它是专门处理 **模型调用上下文** 的。

## 为什么它对 AI 工程化很重要

很多新手一开始会觉得：不就是多写几行代码吗，何必再学一个 `Advisor`？

真正上线后，你会发现它的重要性主要体现在四件事上。

### 1. 让上下文增强有统一入口

AI 应用最常见的问题之一，是“同一个模型，不同接口回答风格完全不同”。原因通常不是模型变了，而是每个接口拼接上下文的方式不一致。

`Advisor` 可以把这些增强逻辑统一起来，例如：

- 默认都带上系统规则；
- 默认都接日志；
- 某类接口默认带会话记忆；
- 知识问答类接口默认带检索增强。

### 2. 让调用链可组合

你不需要为“带记忆的聊天”“带 RAG 的问答”“带日志的调试接口”分别写三套完全不同的业务代码。你可以按需组合不同 Advisor。

### 3. 让演进更平滑

很多项目最开始只需要聊天，后面会逐步增加：

- 记忆；
- 检索；
- 工具调用；
- 日志；
- 安全约束；
- 可观测性。

如果一开始没有统一增强点，后面每加一项能力都会改动原有业务代码。使用 `Advisor` 后，这些变化更容易局部化。

### 4. 让团队协作更清晰

对多人协作项目来说，最怕的是“每个人都在用不同姿势拼 prompt”。有了统一的 Advisor 设计后，大家更容易达成约定：

- 什么属于业务输入；
- 什么属于系统约束；
- 什么属于调用链增强；
- 什么必须按统一方式记录和审计。

## 核心概念：把它看成一条 AI 调用链

理解 `Advisor` 最好的方式，不是死记 API，而是先理解它所在的位置。

一次典型的 `ChatClient` 调用，大致可以抽象成：

```text
用户输入
  -> Advisor 链补充参数、记忆、检索结果、日志
  -> ChatModel 调用模型
  -> Advisor 链处理响应、记录日志、更新上下文
  -> 返回结果
```

这意味着 `Advisor` 特别适合放下面这些逻辑：

- 会话上下文管理；
- 检索增强；
- 调试日志；
- 审计信息；
- 统一参数注入；
- 响应包装。

但它不适合承担下面这些职责：

- 复杂业务编排；
- 数据写库事务控制；
- 长流程状态机；
- 权限体系的全部实现；
- 需要强一致事务保障的核心逻辑。

一句话总结：**Advisor 适合做“围绕模型调用的增强”，不适合变成业务大总管。**

## Spring AI 里常见的几类 Advisor

根据当前官方文档，初学者最常接触到的通常是下面几类。

| Advisor | 主要用途 | 适合场景 | 需要注意什么 |
| --- | --- | --- | --- |
| `MessageChatMemoryAdvisor` | 按消息列表方式管理会话记忆 | 多轮聊天、助手问答 | 每次调用都要传 `conversationId` |
| `QuestionAnswerAdvisor` | 检索资料后再回答 | RAG、知识问答 | 检索质量决定最终上限 |
| `SimpleLoggerAdvisor` | 记录请求与响应日志 | 本地调试、测试环境排查 | 生产环境要注意敏感信息 |
| 自定义 Advisor | 注入租户信息、规则、审计标记等 | 企业内部规范化场景 | 不要把复杂业务全塞进去 |

这里特别提醒两个容易忽略的点：

1. Spring AI 官方文档当前明确说明，**使用记忆类 Advisor 时，`ChatMemory.CONVERSATION_ID` 必须在每次调用时传入**，漏传会在运行时抛出异常。
2. 官方文档当前还说明，**工具调用过程中与模型交互的中间消息，默认不会被现有记忆实现完整存储**。如果你的场景非常依赖工具执行过程记忆，不能想当然地认为框架已经全帮你处理好了。

## 一个适合小白理解的最小示例

下面用一个 Spring Boot 场景演示：做一个“带记忆和日志”的问答接口。

### 依赖示例

```xml
<!-- 说明：具体 starter 组合会随你使用的模型供应商不同而变化，这里只展示核心思路 -->
<dependencies>
    <!-- 提供 Spring AI ChatClient 等核心能力 -->
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>

    <!-- 提供 Spring Web 接口能力 -->
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
</dependencies>
```

### 配置 `ChatClient`

```java
package com.llcoding.ai.config;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.MessageChatMemoryAdvisor;
import org.springframework.ai.chat.client.advisor.SimpleLoggerAdvisor;
import org.springframework.ai.chat.memory.ChatMemory;
import org.springframework.ai.chat.memory.InMemoryChatMemoryRepository;
import org.springframework.ai.chat.memory.MessageWindowChatMemory;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * AI 对话客户端配置类。
 * 负责统一创建 ChatClient，并将日志与会话记忆相关的 Advisor 接入调用链。
 */
@Configuration
public class AiChatClientConfig {

    /**
     * 创建会话记忆组件。
     * 这里使用内存版实现，适合本地开发与单机演示，不适合多实例生产环境。
     *
     * @return 会话记忆实现
     */
    @Bean
    public ChatMemory chatMemory() {
        return MessageWindowChatMemory.builder()
                // 限制保留的历史消息数量，避免上下文无限膨胀
                .maxMessages(20)
                .chatMemoryRepository(new InMemoryChatMemoryRepository())
                .build();
    }

    /**
     * 创建统一的 ChatClient。
     * 默认接入日志 Advisor 与记忆 Advisor，让业务层不必重复拼装。
     *
     * @param chatModel Spring AI 提供的聊天模型
     * @param chatMemory 会话记忆实现
     * @return 可复用的 ChatClient
     */
    @Bean
    public ChatClient chatClient(ChatModel chatModel, ChatMemory chatMemory) {
        return ChatClient.builder(chatModel)
                .defaultAdvisors(
                        new SimpleLoggerAdvisor(),
                        MessageChatMemoryAdvisor.builder(chatMemory).build()
                )
                .build();
    }
}
```

### 编写业务服务

```java
package com.llcoding.ai.service;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.memory.ChatMemory;
import org.springframework.stereotype.Service;

/**
 * 对话应用服务。
 * 负责承接业务请求，并在每次模型调用时传入会话标识。
 */
@Service
public class ChatApplicationService {

    private final ChatClient chatClient;

    public ChatApplicationService(ChatClient chatClient) {
        this.chatClient = chatClient;
    }

    /**
     * 发起一次带会话记忆的问答。
     *
     * @param conversationId 会话标识，同一用户的同一轮会话应保持稳定
     * @param userMessage 用户输入内容
     * @return 模型返回的文本结果
     */
    public String chat(String conversationId, String userMessage) {
        return this.chatClient.prompt()
                // 系统提示词负责规定行为边界，而不是承载全部业务逻辑
                .system("你是企业内部知识助手。回答时优先保持准确，不确定时直接说明不知道。")
                .user(userMessage)
                .advisors(advisorSpec -> advisorSpec
                        // 记忆类 Advisor 依赖会话 ID；漏传会在运行时报错
                        .param(ChatMemory.CONVERSATION_ID, conversationId))
                .call()
                .content();
    }
}
```

### 暴露接口

```java
package com.llcoding.ai.controller;

import com.llcoding.ai.service.ChatApplicationService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 对话接口控制器。
 * 提供最小可用的 HTTP 接口，便于前端或测试工具调用。
 */
@RestController
public class ChatController {

    private final ChatApplicationService chatApplicationService;

    public ChatController(ChatApplicationService chatApplicationService) {
        this.chatApplicationService = chatApplicationService;
    }

    /**
     * 执行一次问答请求。
     *
     * @param conversationId 会话 ID，用于隔离不同用户或不同话题的上下文
     * @param message 用户输入问题
     * @return 模型生成的回答
     */
    @GetMapping("/ai/chat")
    public String chat(@RequestParam String conversationId, @RequestParam String message) {
        return this.chatApplicationService.chat(conversationId, message);
    }
}
```

这个例子最值得你记住的不是代码本身，而是两个设计点：

- `ChatClient` 里统一放公共增强能力；
- 每次调用时只传这次请求真正变化的参数，例如 `conversationId` 和用户问题。

## 再进一层：把 RAG 接进 Advisor 链

如果你的接口不是纯聊天，而是“基于公司资料回答问题”，那么通常会把检索增强也接进这条链。

典型思路是：

1. 用户提问；
2. `QuestionAnswerAdvisor` 先到向量库或知识库检索；
3. 检索结果被补充进模型上下文；
4. 模型基于这些资料生成回答。

示例代码如下：

```java
package com.llcoding.ai.config;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.MessageChatMemoryAdvisor;
import org.springframework.ai.chat.client.advisor.QuestionAnswerAdvisor;
import org.springframework.ai.chat.client.advisor.SimpleLoggerAdvisor;
import org.springframework.ai.chat.memory.ChatMemory;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * 带检索增强能力的 ChatClient 配置类。
 * 负责把会话记忆、知识库问答和日志能力组合到同一条 Advisor 链中。
 */
@Configuration
public class RagChatClientConfig {

    /**
     * 创建带 RAG 能力的 ChatClient。
     *
     * @param chatModel 聊天模型
     * @param chatMemory 会话记忆组件
     * @param vectorStore 向量存储实现
     * @return 组合了多个 Advisor 的 ChatClient
     */
    @Bean
    public ChatClient ragChatClient(ChatModel chatModel, ChatMemory chatMemory, VectorStore vectorStore) {
        return ChatClient.builder(chatModel)
                .defaultAdvisors(
                        MessageChatMemoryAdvisor.builder(chatMemory).build(),
                        new QuestionAnswerAdvisor(vectorStore),
                        new SimpleLoggerAdvisor()
                )
                .build();
    }
}
```

这类组合的核心价值在于：**你不需要在每个业务方法里自己查向量库、自己拼“以下是参考资料”这种提示词。**

不过要注意，RAG 接进 Advisor 链之后，不代表结果就一定可靠。最终质量依旧取决于：

- 切分是否合理；
- 向量化质量是否足够；
- 检索召回是否准确；
- 提示词是否明确要求“优先基于资料回答”；
- 资料本身是否过期。

## 适用场景与不适用场景

### 适合使用 Advisor 的场景

- 需要给多个 AI 接口复用相同增强逻辑。
- 需要统一接入会话记忆、日志、检索、审计。
- 希望将 AI 调用过程标准化，减少每个接口自己拼 prompt。
- 团队内已有多个 AI 能力模块，希望保持一致的调用规范。

### 不适合把问题都塞给 Advisor 的场景

- 复杂工作流编排，例如多步骤审批、跨系统回写、异步补偿。
- 强事务型业务，例如扣库存、改状态、写财务单据。
- 与模型调用弱相关的通用权限逻辑。
- 需要大量条件分支的业务流程控制。

可以这样判断：如果这段逻辑即使不调用模型也必须独立存在，那它大概率不应该放进 Advisor。

## 常见坑

下面这些坑非常常见，而且很多不是“代码不会写”，而是“概念理解错了”。

### 1. 忘记传 `conversationId`

官方文档已经明确写出：使用记忆类 Advisor 时，必须在每次调用通过 Advisor 参数传入 `ChatMemory.CONVERSATION_ID`。

很多人把 `MessageChatMemoryAdvisor` 配上就以为会自动记忆，结果一运行就报错，或者不同会话互相污染。正确做法是：

- 会话 ID 必须由业务侧明确生成和管理；
- 同一轮会话保持稳定；
- 不同用户、不同会话要隔离。

### 2. 误以为 Advisor 可以替代全部业务编排

`Advisor` 是增强链，不是工作流引擎。它适合围绕模型调用做增强，不适合把所有业务步骤都塞进去。

如果你把“查订单、校验权限、更新数据库、发消息通知、再调用模型”全部写成一个自定义 Advisor，后面只会越来越难维护。

### 3. 把日志开到生产又不做脱敏

`SimpleLoggerAdvisor` 对排查问题很有帮助，但生产环境里如果直接把完整用户输入、系统提示词、资料片段全部打出来，会有明显风险：

- 用户隐私泄露；
- 内部规则暴露；
- 敏感资料落日志；
- prompt 过长导致日志爆量。

更稳妥的做法是：

- 研发环境开详细日志；
- 测试和生产环境做脱敏或抽样；
- 对包含密钥、身份证号、手机号、工单正文等字段做裁剪。

### 4. 以为接了 RAG Advisor 就不会幻觉

这是最常见的误解之一。RAG 只能提高“拿到相关资料再回答”的概率，不能保证 100% 正确。

如果检索结果不对、资料过期、提示词边界不清晰，模型仍然可能：

- 混合检索内容和自身先验知识；
- 过度补全细节；
- 用不确定语气说确定的话。

### 5. 内存版记忆直接上生产

`InMemoryChatMemoryRepository` 很适合本地开发和单机验证，但不适合生产多实例场景。因为一旦应用重启、扩容或切换实例，就会出现：

- 会话丢失；
- 节点之间记忆不一致；
- 灰度发布时上下文断裂。

真正上线时，应优先考虑持久化记忆存储方案。

## 工程落地建议

如果你准备在 Java / Spring Boot 项目里真正用起来，可以按照下面的顺序落地。

### 第一步：先做最小链路

先只接两个最基础的能力：

- 一个记忆 Advisor；
- 一个日志 Advisor。

目的不是“功能多”，而是先把调用链抽象稳定下来。

### 第二步：按接口类型拆分 `ChatClient`

不要所有接口共用一个“巨无霸 ChatClient”。更稳妥的做法是按场景拆：

- 普通聊天型；
- 知识问答型；
- 工具调用型；
- 管理后台调试型。

不同 `ChatClient` 可以共享底层模型，但拥有不同的默认 Advisor 组合。

### 第三步：把公共规则放到统一层

例如：

- 默认系统规则；
- 默认日志规范；
- 默认会话参数要求；
- 默认资料引用边界。

这些内容如果每个接口各写一份，后面一定会漂。

### 第四步：区分开发体验和生产要求

开发阶段优先保证：

- 能快速调试；
- 能看清请求链路；
- 能快速验证记忆与检索行为。

生产阶段则要额外补上：

- 敏感信息脱敏；
- 成本控制；
- 调用超时与重试策略；
- 可观测性与告警；
- 多租户或多会话隔离。

## 给初学者的实践判断标准

如果你现在还拿不准某段逻辑应不应该做成 Advisor，可以先问自己四个问题：

1. 这段逻辑是不是围绕模型调用前后发生的？
2. 它是否可能被多个 AI 接口复用？
3. 抽出去后，业务代码会不会更干净？
4. 即使更换具体业务场景，这段逻辑是否仍然成立？

如果四个问题里大部分答案都是“是”，那它大概率适合做成 Advisor。

## 总结

`Advisor` 是 Spring AI 工程化里非常关键、但又特别容易被初学者低估的一层抽象。

你可以把它理解成：**专门服务于 AI 调用链的增强机制**。它最适合承接的，不是复杂业务本身，而是围绕模型调用的公共能力，例如：

- 会话记忆；
- 检索增强；
- 请求日志；
- 安全规则；
- 统一参数注入。

如果你已经写过最基础的 `ChatClient` 调用，那么下一步很值得学习的，不一定是更复杂的 Prompt，而是先把调用链组织方式理顺。很多 AI 项目后期难维护，不是因为模型不够强，而是因为工程抽象一开始就没有立住。

对 Java / Spring Boot 团队来说，`Advisor` 正是把“AI 能跑”推进到“AI 能维护、能复用、能上线”的关键一步。

## 参考资料

- Spring AI Chat Client API（官方参考）：<https://docs.spring.io/spring-ai/reference/api/chatclient.html>
- Spring AI Advisors API（官方参考）：<https://docs.spring.io/spring-ai/reference/api/advisors.html>
- Spring AI Chat Memory（官方参考）：<https://docs.spring.io/spring-ai/reference/api/chat-memory.html>
- Spring AI 当前 API 文档 `ChatClient`：<https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/chat/client/ChatClient.html>
