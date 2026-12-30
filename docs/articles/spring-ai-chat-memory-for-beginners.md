---
title: Spring AI 会话记忆入门：让你的聊天接口真正“记住上下文”
description: 面向 Java 与 Spring Boot 初学者，系统讲清 Spring AI ChatMemory、conversationId、持久化存储与工程落地要点。
date: 2026-05-22
tags:
  - Spring AI
  - ChatMemory
  - Spring Boot
  - AI 工程化
category: Agent 架构与编排
domain: agent-architecture
level: L1-入门
articleType: guide
---

# Spring AI 会话记忆入门：让你的聊天接口真正“记住上下文”

很多 Java 开发者第一次接大模型时，都会先写出一个“能问能答”的接口。但接口一旦进入多轮对话，就会立刻暴露一个问题：模型本身并不会自动记住上一次聊天内容。

这时候就需要会话记忆。Spring AI 已经提供了比较清晰的抽象，适合 Spring Boot 项目直接落地。本文重点不是“让 Demo 跑起来”，而是帮你理解：什么叫记忆、为什么要区分记忆和历史、什么时候该用内存版、什么时候必须落库，以及在真实接口里最容易踩的坑。

## 背景与问题

先看一个常见场景：

1. 用户先问：“我叫张三，你记一下。”
2. 下一轮再问：“我刚才叫什么名字？”

如果你的接口只是单次调用模型，没有把前文一起传回去，模型第二次并不知道“张三”是谁。这不是模型笨，而是大模型调用默认就是无状态的。

在 Java 后端里，这会带来几类典型问题：

- 客服机器人不能连续对话。
- Copilot 类助手无法沿着前面的代码问题继续解释。
- 表单填写助手记不住用户前面已经确认过的信息。
- 同一个用户开多个会话时，内容容易串台。

所以，“接上模型 API”只是第一步；真正可用的对话系统，还要解决上下文管理。

## 先分清：Chat Memory 不是聊天历史

这是新手最容易混淆的一点。

| 概念 | 更通俗的理解 | 主要用途 |
| --- | --- | --- |
| Chat Memory | 给当前对话喂回去的“有效上下文” | 让模型继续聊下去 |
| Chat History | 完整的聊天流水 | 审计、回放、客服记录、运营分析 |

Spring AI 官方文档明确区分了两者：`ChatMemory` 更适合管理“当前对话需要带上的上下文”，并不等于完整归档系统。

这意味着：

- 如果你只是做多轮对话，`ChatMemory` 很合适。
- 如果你要做完整留痕、消息检索、客服工单回放，不能只依赖 `ChatMemory`。
- 最稳妥的做法通常是“双轨制”：
  一份给模型使用的有限记忆；
  一份给业务系统保存的完整历史。

## Spring AI 里的核心概念

### 1. `ChatMemory`

`ChatMemory` 是顶层抽象。你可以把它理解成“某个会话当前可见的上下文容器”。

它关心的不是“存多少年”，而是“这轮调用应该把哪些消息再传给模型”。

### 2. `MessageWindowChatMemory`

这是 Spring AI 当前最常见、也是官方文档重点介绍的内置实现。它采用“窗口”思路：

- 只保留最近 N 条消息。
- 超出上限就淘汰更旧的消息。
- `system` 消息会被特殊处理并尽量保留。

这个设计很实用，因为上下文不是越长越好。消息越多，通常意味着：

- token 成本更高；
- 响应更慢；
- 无关上下文变多；
- 模型更容易被旧信息干扰。

对大多数业务对话来说，保留最近 10 到 30 条消息通常比“无限堆积”更合理。

### 3. `ChatMemoryRepository`

`ChatMemoryRepository` 负责底层存储，`ChatMemory` 负责“怎么管理这些消息”。这两个层次要分开理解。

简单说：

- `ChatMemoryRepository` 像仓库，负责存取。
- `MessageWindowChatMemory` 像管理员，决定哪些消息留下、哪些被淘汰。

### 4. `conversationId`

这是工程里最关键的字段之一。Spring AI 当前要求你在每次调用 memory advisor 时显式传入 `ChatMemory.CONVERSATION_ID`。

它的本质是：这次聊天到底属于哪个会话。

常见来源包括：

- 前端生成的会话 ID。
- 用户 ID + 会话 ID 的组合。
- 工单号、订单咨询号、代码会话号等业务主键。

如果这个值设计得不好，最直接的后果就是串话。

## 适用场景与不适用场景

### 适合使用会话记忆的场景

- 多轮问答助手。
- 工单、客服、售前咨询机器人。
- 代码助手、文档助手、表单填写助手。
- 需要“上一轮继续往下聊”的 Agent 或工具调用入口。

### 不适合只靠会话记忆解决的场景

- 需要长期知识检索的企业知识库。
- 需要跨天、跨周继续追踪大量事实的复杂任务。
- 需要高可信留痕、审计、回放的合规系统。
- 需要引用外部海量资料的问题回答。

这几类场景里，单靠 memory 不够，往往还要搭配：

- RAG，用来找外部知识；
- 业务数据库，用来存用户状态；
- 专门的聊天历史表，用来做审计；
- 权限系统，用来隔离不同租户和用户。

一句话总结：**Memory 解决“接着聊”，RAG 解决“查资料”，业务库解决“存事实”。**

## 一个适合小白理解的最小落地方案

先用一句话描述推荐架构：

```text
前端会话ID -> Spring Boot Controller -> ChatClient + MessageChatMemoryAdvisor -> ChatMemory -> 模型
```

如果你只是本地学习，可以先用内存版；如果准备给真实用户使用，就尽快换成持久化仓库。

## 方案一：用内存版快速跑通

下面的示例适合本地学习和单机 Demo。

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

### 配置示例

```yaml
spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      chat:
        options:
          model: gpt-4.1-mini
```

上面的模型名只是示例。实际项目里要以你所使用平台当前支持的模型名为准，尤其是在 OpenAI 兼容网关、云厂商代理层或国产平台中，模型命名经常不同。

### Memory 配置

```java
package com.llcode.blog.memory;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.MessageChatMemoryAdvisor;
import org.springframework.ai.chat.memory.ChatMemory;
import org.springframework.ai.chat.memory.MessageWindowChatMemory;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class AiChatConfig {

    @Bean
    ChatMemory chatMemory() {
        return MessageWindowChatMemory.builder()
            .maxMessages(20)
            .build();
    }

    @Bean
    ChatClient chatClient(ChatModel chatModel, ChatMemory chatMemory) {
        return ChatClient.builder(chatModel)
            .defaultAdvisors(MessageChatMemoryAdvisor.builder(chatMemory).build())
            .build();
    }
}
```

### Controller 示例

```java
package com.llcode.blog.memory;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.memory.ChatMemory;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class ChatMemoryController {

    private final ChatClient chatClient;

    public ChatMemoryController(ChatClient chatClient) {
        this.chatClient = chatClient;
    }

    @GetMapping("/ai/chat")
    public String chat(@RequestParam String conversationId,
                       @RequestParam String message) {
        if (!StringUtils.hasText(conversationId)) {
            throw new IllegalArgumentException("conversationId 不能为空");
        }

        return chatClient.prompt()
            .system("""
                你是一个面向 Java 初学者的 AI 助手。
                回答要简洁、准确，无法确认的信息请明确说明不确定。
                """)
            .user(message)
            .advisors(advisor -> advisor.param(ChatMemory.CONVERSATION_ID, conversationId))
            .call()
            .content();
    }
}
```

### 测试方式

第一轮：

```bash
curl "http://localhost:8080/ai/chat?conversationId=demo-001&message=我叫张三，你记一下"
```

第二轮：

```bash
curl "http://localhost:8080/ai/chat?conversationId=demo-001&message=我刚才叫什么名字"
```

如果 `conversationId` 一致，模型就有机会基于前文回答“张三”。

## 方案二：从 Demo 走向生产，改用 JDBC 持久化

内存版有两个明显限制：

- 应用重启后记忆消失。
- 多实例部署时，不同节点之间无法共享记忆。

这就是为什么生产环境通常要换成持久化实现。对 Java 团队来说，JDBC 是最容易落地的第一步。

### 什么时候该换 JDBC

- 准备给真实用户使用。
- 需要跨重启保留会话。
- 服务可能横向扩容。
- 需要和现有 MySQL、PostgreSQL、SQL Server 体系整合。

### 依赖示例

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-chat-memory-repository-jdbc</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-jdbc</artifactId>
    </dependency>
    <dependency>
        <groupId>com.mysql</groupId>
        <artifactId>mysql-connector-j</artifactId>
        <scope>runtime</scope>
    </dependency>
</dependencies>
```

### 配置示例

```yaml
spring:
  datasource:
    url: jdbc:mysql://localhost:3306/llcode_blog?useSSL=false&serverTimezone=Asia/Shanghai
    username: root
    password: 123456
  ai:
    chat:
      memory:
        repository:
          jdbc:
            initialize-schema: never
```

这里把 `initialize-schema` 写成 `never`，是因为生产项目通常更推荐把表结构交给 Flyway 或 Liquibase 管理，而不是靠应用启动时自动建表。

如果你只是本地实验，也可以按照官方文档使用 `embedded` 或 `always`。具体选择取决于你的数据库类型和建表策略。

### Bean 配置示例

```java
package com.llcode.blog.memory;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.MessageChatMemoryAdvisor;
import org.springframework.ai.chat.memory.ChatMemory;
import org.springframework.ai.chat.memory.MessageWindowChatMemory;
import org.springframework.ai.chat.memory.repository.jdbc.JdbcChatMemoryRepository;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class JdbcMemoryConfig {

    @Bean
    ChatMemory chatMemory(JdbcChatMemoryRepository jdbcChatMemoryRepository) {
        return MessageWindowChatMemory.builder()
            .chatMemoryRepository(jdbcChatMemoryRepository)
            .maxMessages(20)
            .build();
    }

    @Bean
    ChatClient chatClient(ChatModel chatModel, ChatMemory chatMemory) {
        return ChatClient.builder(chatModel)
            .defaultAdvisors(MessageChatMemoryAdvisor.builder(chatMemory).build())
            .build();
    }
}
```

这套方案的意义是：

- 对应用层仍然暴露 `ChatMemory`；
- 底层仓库换成 JDBC；
- 上层 Controller 和 Service 基本不用大改。

这就是抽象分层的价值。

## 工程落地时最重要的设计点

### 1. `conversationId` 不要偷懒

很多 Demo 会把 `conversationId` 写死成 `"test"`。教程里可以这样做，线上绝对不行。

更稳妥的做法是：

```text
conversationId = tenantId + ":" + userId + ":" + sessionId
```

这样能更好地避免：

- 不同用户串话；
- 多租户数据混淆；
- 一个用户多个对话窗口互相污染。

### 2. 限制窗口大小，不要无限记忆

`MessageWindowChatMemory` 的窗口机制本身就是在帮你控制上下文长度。不要误以为“记得越多越聪明”。

更长的上下文未必带来更好的回答，反而可能导致：

- 成本上升；
- 延迟上升；
- 旧信息干扰当前任务；
- 敏感信息在提示链路中停留过久。

入门阶段建议先从 `10`、`20` 这样的窗口大小开始压测。

### 3. 记忆不等于业务真相

用户说“我地址改成北京”，模型能在本轮里记住，不代表你已经更新了业务资料。

真正的业务状态，比如：

- 收货地址；
- 订单状态；
- 账户权限；
- 审批结果；

仍然应该以业务数据库为准。Memory 只是辅助对话，不应该替代系统主数据。

### 4. 和 RAG 分工，不要混用概念

很多初学者会问：“我是不是把所有资料都放进 memory 就行了？”

一般不行。原因很简单：

- memory 适合保存当前会话上下文；
- RAG 适合从外部知识库按需检索；
- 把大段资料硬塞进 memory，既贵又不稳定。

更常见的组合是：

```text
会话上下文 -> ChatMemory
企业知识库 -> VectorStore + RAG
用户/订单事实 -> 业务数据库
```

### 5. 明确保留策略和删除策略

只会“存”还不够，还要提前想清楚：

- 会话多久过期；
- 用户是否可以主动清空；
- 注销账号后是否需要删除；
- 日志和记忆是否要分开保留；
- 是否涉及隐私与合规要求。

尤其在企业系统里，AI 记忆不是一个纯技术字段，而是数据治理问题。

## 常见坑

### 1. 忘记传 `conversationId`

Spring AI 当前的 memory advisor 需要在调用时显式传入 `ChatMemory.CONVERSATION_ID`。不传就不是“效果差一点”，而是会直接出错。

这是一个很好的约束，因为它逼着你从一开始就想清楚会话边界。

### 2. 用内存版直接上生产

单机场景看起来没问题，一旦重启、扩容、滚动发布，就会出现：

- 会话突然失忆；
- 不同节点上下文不一致；
- 排查问题时难以复现。

如果你的系统要给真实用户持续使用，内存版最多只适合作为过渡方案。

### 3. 把 memory 当审计日志

官方文档已经明确提醒：`ChatMemory` 更适合管理当前对话上下文，不是完整历史归档方案。

如果你需要留痕，请单独设计聊天历史表或事件流水。

### 4. 误以为工具调用中间过程都会被自动记住

根据 Spring AI 当前参考文档，执行 tool calling 时，与大模型交换的中间消息目前并不会完整写入 memory。这意味着：

- 你看到的会话记忆不一定包含全部工具执行细节；
- 调试复杂 Agent 时，不能只看 memory；
- 需要时要结合业务日志、调用链和工具执行记录一起排查。

这类行为可能随着版本演进而变化，所以升级 Spring AI 时应重新核对官方文档。

### 5. `system` 提示词频繁变化

`MessageWindowChatMemory` 对系统消息有特殊处理。如果你的系统在每一轮都动态拼接完全不同的 `system` 提示词，记忆效果可能会变得更难预测。

更稳妥的做法是：

- 固定核心 system 角色；
- 把临时业务参数放到 user prompt、advisor 参数或业务层逻辑中；
- 不要每轮都重写整套系统人格。

## 实践建议

如果你准备在 Spring Boot 项目里认真落地，会话记忆可以按下面的顺序推进：

1. 先用 `MessageWindowChatMemory` + 内存仓库跑通单机多轮对话。
2. 明确 `conversationId` 生成规则，至少区分用户和会话。
3. 切到 JDBC 持久化，解决重启和多实例问题。
4. 把聊天历史单独落表，不要和 memory 职责混淆。
5. 再根据业务复杂度决定是否接入 RAG、工具调用和可观测性。

对于 Java 团队，我更推荐“小步升级”而不是一开始就上复杂 Agent 编排。因为大多数系统第一阶段真正缺的，不是 fancy 功能，而是清晰的上下文边界和稳定的数据流。

## 总结

Spring AI 的会话记忆并不神秘，本质上就是把“哪些前文要带回模型”这件事工程化。

你只要先抓住四个点，很多问题就会清楚：

- `ChatMemory` 管的是当前对话上下文，不是完整历史。
- `MessageWindowChatMemory` 适合做受控的最近消息窗口。
- `conversationId` 是会话隔离的核心，必须认真设计。
- 生产环境通常要把 memory 持久化，并和 RAG、业务数据库分工清楚。

如果你已经完成了基本的 `ChatClient` 调用，下一步最值得补上的能力之一，就是会话记忆。它会让你的 AI 接口从“一问一答的 Demo”更接近“能连续协作的应用”。

## 参考资料

- [Spring AI Reference: Chat Memory](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
- [Spring AI Reference: Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI Reference: Advisors API](https://docs.spring.io/spring-ai/reference/api/advisors.html)
- [Spring AI Reference: Upgrade Notes](https://docs.spring.io/spring-ai/reference/1.1-SNAPSHOT/upgrade-notes.html)
