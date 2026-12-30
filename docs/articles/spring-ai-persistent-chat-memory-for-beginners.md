---
title: Spring AI 持久化会话记忆入门：别让你的聊天接口一重启就“失忆”
description: 面向 Java 与 Spring Boot 初学者，系统讲清 Spring AI ChatMemory、JDBC 持久化、conversationId 设计、工具调用限制与升级迁移要点。
date: 2026-06-18
tags:
  - Spring AI
  - ChatMemory
  - Spring Boot
  - JDBC
  - AI 工程化
category: Agent 架构与编排
domain: agent-architecture
level: L1-入门
articleType: guide
---

# Spring AI 持久化会话记忆入门：别让你的聊天接口一重启就“失忆”

很多 Java 开发者第一次做 AI 聊天接口时，都会先把 `ChatClient` 跑通，然后再补一句：“后面再考虑上下文记忆。”  
问题是，一旦你的接口开始面向真实用户，会话记忆往往不是“锦上添花”，而是决定系统能不能真正可用的基础能力。

最典型的现象有三个：

- 应用一重启，用户前面的上下文全丢了。
- 服务一扩容，不同节点的会话内容对不上。
- 接入 Tool Calling 后，以为 memory 记住了全部中间过程，实际排查时发现不是这么回事。

如果你已经有 Java / Spring Boot 基础，但对 AI 工程化还比较陌生，这篇文章重点帮你弄清楚三件事：

1. Spring AI 的 `ChatMemory` 到底在解决什么问题。
2. 为什么内存版只适合 Demo，生产上通常要尽快持久化。
3. 持久化落地时，`conversationId`、表结构升级、工具调用限制这些坑该怎么提前规避。

## 背景与问题

大模型默认是无状态的。  
这意味着模型不会天然记住“上一轮你们聊了什么”，除非应用程序把前面的消息再次带给它。

先看一个最常见的多轮对话场景：

1. 用户说：“我叫张三，你记一下。”
2. 下一轮用户再问：“我刚才叫什么名字？”

如果你的接口只是每次单独发一个 prompt 给模型，没有把前文一起发回去，模型不知道“张三”是谁是完全正常的。

在 Spring Boot 项目里，这会迅速演化成一类工程问题：

- 智能客服无法连续追问。
- 代码助手没法沿着上一轮错误继续分析。
- 表单助手记不住用户已经确认过的字段。
- 一个用户打开多个会话窗口时容易串话。

所以，**“让模型记住上下文”不是模型能力配置问题，而是应用层上下文管理问题。**

## 先分清概念：Chat Memory 不是聊天历史

这一步非常重要，因为很多初学者会把这两个概念混在一起。

Spring AI 官方文档明确区分了两者：

| 概念 | 更适合怎么理解 | 主要用途 |
| --- | --- | --- |
| Chat Memory | 当前对话要回灌给模型的有效上下文 | 让模型“接着聊” |
| Chat History | 完整的聊天流水 | 审计、回放、运营分析、客服留痕 |

换句话说：

- `ChatMemory` 关注的是“本轮调用时，哪些前文还要带上”。
- 完整聊天历史关注的是“所有消息都要完整留档”。

这两个目标并不一样。

### 为什么不能只靠 ChatMemory

因为 `ChatMemory` 天然更偏向“当前可用上下文管理”，而不是“永久归档”。

如果你把它误当成完整历史系统，后面就会遇到几个问题：

- 窗口裁剪后，旧消息被淘汰。
- 你看到的是模型需要的上下文，不一定是全部业务留痕。
- 某些消息类型在部分仓库里不能完整保存。

因此，更稳妥的做法通常是“双轨制”：

- 一份 `ChatMemory` 给模型继续对话。
- 一份业务历史表给审计、回放和分析。

## Spring AI 里的核心概念

## `ChatMemory`

`ChatMemory` 是顶层抽象。  
它本身不规定你一定用内存、数据库还是图数据库，只定义“如何为一个会话管理消息上下文”。

你可以把它理解成：

> 面向当前对话的上下文管理器。

## `ChatMemoryRepository`

`ChatMemoryRepository` 是底层存储抽象，职责更单纯：

- 存消息
- 取消息
- 删除某个会话的消息

它更像仓库层；真正决定“保留哪些消息、何时淘汰”的，是上层 `ChatMemory` 实现。

## `MessageWindowChatMemory`

这是 Spring AI 官方文档重点介绍、也是默认自动配置常用的内置实现。

它的核心思路不是“存下全部消息”，而是：

- 只保留最近一段窗口内的消息。
- 超过上限后淘汰旧消息。
- `SystemMessage` 会尽量保留。

根据当前 Spring AI 官方参考文档，默认窗口大小是 `20` 条消息。

### 为什么窗口化很重要

因为上下文不是越长越好。  
上下文越长，通常意味着：

- token 成本更高；
- 响应更慢；
- 无关历史变多；
- 旧信息更容易干扰当前任务。

对于多数业务型问答，先从 `10` 到 `20` 条消息窗口起步，通常比“无限累积”更合理。

### 当前版本里一个容易忽略的新点

Spring AI 当前文档还特别说明了一个细节：  
`MessageWindowChatMemory` 在需要淘汰消息时，会尽量按**完整 turn** 删除，而不是从中间截断。

简单理解就是：

- 一个 turn 从 `UserMessage` 开始；
- 后面跟着 assistant 回复、tool call、tool response；
- 一直到下一个 `UserMessage` 前，算同一轮。

这样做的好处是，避免把一次工具调用对话“切半截”，让 memory 保留的上下文更完整。

## `conversationId`

这是持久化会话记忆里最关键的工程字段之一。

Spring AI 在通过 advisor 使用 memory 时，通常要在调用时传入 `ChatMemory.CONVERSATION_ID`。  
它代表的是：

> 本次对话到底属于哪一个会话。

如果这个值设计不好，问题会很直接：

- 不同用户串话；
- 同一用户多个窗口互相污染；
- 灰度环境和正式环境数据混用；
- 多租户场景隔离失效。

## 适用场景与不适用场景

## 适合使用持久化会话记忆的场景

- 智能客服、售前问答。
- 工单助手、代码助手、文档助手。
- 需要跨刷新、跨重启继续聊天的应用。
- 已经开始多实例部署或准备扩容的 Spring Boot 服务。

## 不适合只靠会话记忆解决的场景

- 企业知识库问答。
- 需要长期事实检索的复杂任务。
- 合规留痕要求很强的业务系统。
- 需要引用大量外部资料的问题回答。

这些场景通常还需要额外配合：

- RAG：解决“查资料”
- 业务数据库：解决“存事实”
- 历史消息表：解决“完整留痕”

一句话概括：

**Memory 解决“接着聊”，RAG 解决“查资料”，业务库解决“最终事实”。**

## 为什么内存版只适合 Demo

很多示例在本地都先用默认内存仓库，这样没问题，但它的边界要看清楚。

内存版的优点是：

- 配置简单；
- 本地上手快；
- 不依赖额外基础设施。

但它有三个天然短板：

1. 应用重启就丢失记忆。
2. 多实例部署时节点间不能共享。
3. 线上问题不容易复现和排查。

所以，如果你的应用已经进入以下任一阶段，就应该优先考虑持久化：

- 准备给真实用户使用；
- 需要跨重启保留上下文；
- 需要滚动发布、横向扩容；
- 需要和现有数据库治理体系对齐。

## 一个适合小白理解的落地架构

先用一句话描述推荐链路：

```text
前端会话ID -> Controller -> ChatClient + MessageChatMemoryAdvisor
            -> MessageWindowChatMemory -> ChatMemoryRepository(JDBC)
            -> 大模型
```

这里最重要的思路不是“框架多高级”，而是职责清晰：

- 前端或业务层提供会话边界。
- `MessageChatMemoryAdvisor` 负责把会话上下文接到本次调用里。
- `MessageWindowChatMemory` 控制上下文窗口。
- JDBC 仓库负责持久化。

## 方案一：先用最小示例跑通持久化思路

### Maven 依赖示例

下面示例以 JDBC 持久化为主，贴近大多数 Java 团队当前最容易落地的方案。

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

这里有两个需要特别注意的点：

- 具体依赖版本不要手写死在文章里，项目里应以你当前采用的 Spring AI BOM 为准。
- 2026 年 6 月查到的 Spring AI 当前官方文档已经覆盖 2.0.x 线，但很多生产项目仍在 1.1.x 或其兼容版本上，落地时一定要以你项目实际版本核对 starter 名称和属性。

### 基础配置示例

```yaml
spring:
  datasource:
    url: jdbc:mysql://localhost:3306/llcode_blog?useSSL=false&serverTimezone=Asia/Shanghai
    username: root
    password: 123456
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      chat:
        options:
          model: gpt-4.1-mini
    chat:
      memory:
        repository:
          jdbc:
            initialize-schema: never
```

上面的模型名只是示意。  
实际项目里必须以当前平台真实可用的模型名为准，尤其是在兼容 OpenAI API 的代理层、国产网关或云厂商托管环境中，模型命名和支持能力经常不同。

`initialize-schema: never` 这一项也值得解释一下：

- 本地 Demo 可以接受框架自动建表；
- 企业项目更建议把表结构交给 Flyway 或 Liquibase 统一管理。

这样做的好处是：

- 结构变更可追踪；
- 升级风险更容易审查；
- 多环境一致性更好。

## 方案二：配置 `ChatMemory` 与 `ChatClient`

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

/**
 * AI 会话记忆配置。
 * <p>
 * 该配置使用 JDBC 仓库存储会话消息，再通过窗口型 ChatMemory
 * 控制每轮调用实际带回模型的上下文范围。
 * </p>
 */
@Configuration
public class ChatMemoryConfig {

    /**
     * 构建会话记忆组件。
     *
     * @param jdbcChatMemoryRepository JDBC 持久化仓库
     * @return 受控窗口的会话记忆实现
     */
    @Bean
    public ChatMemory chatMemory(JdbcChatMemoryRepository jdbcChatMemoryRepository) {
        return MessageWindowChatMemory.builder()
            .chatMemoryRepository(jdbcChatMemoryRepository)
            .maxMessages(20)
            .build();
    }

    /**
     * 构建 ChatClient，并默认挂载会话记忆 Advisor。
     *
     * @param chatModel  大模型客户端
     * @param chatMemory 会话记忆实现
     * @return 可直接注入业务层使用的 ChatClient
     */
    @Bean
    public ChatClient chatClient(ChatModel chatModel, ChatMemory chatMemory) {
        return ChatClient.builder(chatModel)
            .defaultAdvisors(MessageChatMemoryAdvisor.builder(chatMemory).build())
            .build();
    }
}
```

这段代码最值得你学会的，不是 API 写法本身，而是分层思路：

- 存储方式放在 repository 层；
- 上下文裁剪放在 memory 层；
- 实际接入模型调用放在 advisor 层；
- Controller 和业务 Service 只管传对 `conversationId`。

## 方案三：在接口里正确传递 `conversationId`

```java
package com.llcode.blog.memory;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.memory.ChatMemory;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/**
 * 对话接口控制器。
 */
@RestController
public class ChatController {

    private final ChatClient chatClient;

    public ChatController(ChatClient chatClient) {
        this.chatClient = chatClient;
    }

    /**
     * 处理多轮对话请求。
     *
     * @param request 对话请求
     * @return 模型回复内容
     */
    @PostMapping("/ai/chat")
    public String chat(@RequestBody ChatRequest request) {
        if (!StringUtils.hasText(request.conversationId())) {
            throw new IllegalArgumentException("conversationId 不能为空");
        }
        if (!StringUtils.hasText(request.message())) {
            throw new IllegalArgumentException("message 不能为空");
        }

        return chatClient.prompt()
            .system("""
                你是一个面向 Java 与 Spring Boot 初学者的 AI 助手。
                回答要准确、清晰；不确定的信息请明确说明不确定。
                """)
            .user(request.message())
            .advisors(advisor -> advisor.param(ChatMemory.CONVERSATION_ID, request.conversationId()))
            .call()
            .content();
    }

    /**
     * 对话请求体。
     *
     * @param conversationId 会话标识
     * @param message 用户输入内容
     */
    public record ChatRequest(String conversationId, String message) {
    }
}
```

### 为什么这一步比你想的更重要

因为很多问题都不是出在“模型回答不好”，而是出在“会话边界设计错了”。

例如下面这些做法都很危险：

- 把所有请求都写死到同一个 `conversationId`
- 直接用裸 `userId`，不区分一个用户的多个会话
- 测试环境和正式环境复用同一套会话 ID 规则却不加环境前缀

更稳妥的设计通常是：

```text
conversationId = environment + ":" + tenantId + ":" + userId + ":" + sessionId
```

这样至少能把环境、租户、用户、会话四层边界拆清楚。

## 持久化后最容易忽略的工程点

## 1. JDBC 表结构升级不是小事

Spring AI 当前 Upgrade Notes 明确提到：  
`JdbcChatMemoryRepository` 的 schema 新增了 `sequence_id` 列，用来保证同一会话内消息顺序稳定。

为什么会加这个字段？

因为早期仅依赖 `timestamp` 排序，在一些数据库里精度不一致。  
官方文档特别指出，在 MySQL 和 MariaDB 上，默认时间戳精度可能只到秒，同一秒内写入多条消息时顺序会变得不确定。

这意味着什么？

- 如果你以前已经建过 `SPRING_AI_CHAT_MEMORY` 表，升级时不能只升包不改表。
- 老表缺少 `sequence_id` 时，升级后可能直接不可用。
- 这类变更应该通过数据库迁移脚本显式处理，而不是上线后碰运气。

### 这类升级该怎么做

对生产项目，更稳妥的原则是：

1. 先阅读当前版本官方 Upgrade Notes。
2. 用 Flyway 或 Liquibase 管理增量脚本。
3. 先在测试库验证旧数据迁移与排序是否正常。

这也是为什么我前面建议不要依赖“应用启动自动建表”。

## 2. Tool Calling 与 Memory 的关系不要想当然

这是很多 AI 初学者特别容易踩的坑。

根据 2026 年 6 月查阅的 Spring AI 官方 Chat Memory 文档：

- 当前执行 tool calls 时，与大模型交互的中间消息**不会全部自动写入 memory**。
- 同时，官方文档还明确指出，`JdbcChatMemoryRepository` 不支持 tool call message；包含 tool calls 的 `AssistantMessage` 和 `ToolResponseMessage` 会在保存时被过滤掉。

这件事的工程含义非常直接：

- 你不能把 `ChatMemory` 当成完整的工具调用审计链路。
- 如果你要排查复杂 agent/tool 流程，必须额外保留业务日志或调用流水。
- 一旦系统高度依赖工具中间态，就要重新评估当前 memory 仓库是否适合。

### 小白最容易产生的误解

误解通常是这样的：

> 我已经接了 memory，所以模型调工具的全过程后面也都能自动“记住”。

这在当前官方文档语义下并不成立。  
因此，**会话记忆和工具审计是两套能力，不要混为一谈。**

## 3. 不要把业务主数据寄托在 ChatMemory 上

比如下面这些信息：

- 用户收货地址
- 工单状态
- 报销审批结果
- 订单金额

这些都不应该以 `ChatMemory` 为真。

更合理的分工是：

- `ChatMemory`：帮助模型继续聊天
- 业务数据库：保存业务事实
- 历史流水：保存审计留痕

如果用户在聊天中说“把地址改成北京”，正确做法应当是：

1. 模型识别出用户意图。
2. 应用层走明确的业务更新流程。
3. 最终以数据库结果为准。

而不是让 memory 里那一句话默默“代表地址已经改成功”。

## 4. 窗口大小不要凭感觉乱写

有些项目一上来就把 `maxMessages` 设成 `100` 甚至更大，理由通常是“免得记不住”。

这很容易带来几个副作用：

- token 成本上升；
- 响应延迟上升；
- 旧指令和旧语境污染当前任务；
- 敏感信息在上下文里停留太久。

更稳妥的做法是：

1. 先从 `10` 或 `20` 起步。
2. 看真实对话平均轮次。
3. 结合日志与 token 使用量调整。

不要把“长记忆”误认为“好记忆”。

## 常见坑

## 1. 忘记传 `conversationId`

这不是“效果会差一点”，而是会直接影响能否正确使用 memory。

如果你在某些封装层里把这个参数漏掉了，后面排查起来会很麻烦，因为表面现象看起来像“模型突然失忆”。

## 2. 只在单机本地测过，就直接上线

本地一个实例时，你很可能感觉一切正常。  
一旦进入下面这些场景，问题就会暴露：

- 滚动发布；
- 多副本部署；
- 节点故障切换；
- 应用重启。

这也是为什么“能跑”和“能上线”在 AI 工程里是两回事。

## 3. 把 ChatMemory 当成完整聊天归档

官方文档已经说得很明确：`ChatMemory` 更适合当前上下文管理，不是完整历史归档方案。

如果你未来有这些需求：

- 按时间回放全部聊天
- 检索历史关键词
- 做客服质检
- 做风控留痕

那就应该单独设计消息历史表。

## 4. 升级依赖却不看 Upgrade Notes

Spring AI 近几个版本演进速度较快。  
像 `sequence_id` 这种 schema 级变化，如果你跳过文档直接升级，很容易在线上踩坑。

任何涉及以下内容的升级，都建议先查官方说明：

- starter 名称变化
- 配置属性变化
- 数据库 schema 变化
- tool calling 与 memory 行为变化

## 实践建议

如果你准备在 Spring Boot 项目里认真落地持久化会话记忆，我建议按这个顺序推进：

1. 先用 `MessageWindowChatMemory` 跑通最小多轮对话。
2. 设计好 `conversationId` 规则，再决定是否上线。
3. 切换到 JDBC 仓库，解决重启与多实例问题。
4. 把聊天历史单独落表，不和 memory 混用职责。
5. 如果接了 Tool Calling，额外补日志和审计链路。
6. 升级 Spring AI 前先读官方 Upgrade Notes，再安排数据库迁移。

对 Java 团队来说，这比一上来追求复杂 Agent 更重要。  
因为大多数系统早期真正缺的，不是“更聪明的自治能力”，而是“清晰的上下文边界和稳定的消息治理”。

## 总结

Spring AI 的持久化会话记忆，核心不是“把聊天存起来”这么简单，而是把多轮对话真正变成一个可管理、可扩展、可上线的后端能力。

你只要先抓住这几个关键点，就能少走很多弯路：

- `ChatMemory` 管的是当前有效上下文，不是完整聊天归档。
- `MessageWindowChatMemory` 适合做受控窗口，而不是无限堆积。
- `conversationId` 是会话隔离核心，必须认真设计。
- 生产项目通常应尽快切到 JDBC 等持久化仓库。
- Tool Calling 的中间消息与仓库支持边界，要以当前官方文档为准，不能想当然。
- Spring AI 升级时，数据库 schema 变更必须纳入迁移计划。

如果你已经完成了最基础的 `ChatClient` 接口，下一步非常值得补上的能力，不是再接一个更炫的模型，而是先把持久化会话记忆设计好。  
这一步做扎实了，你的 AI 接口才更像一个真实可维护的 Spring Boot 应用，而不只是一个“暂时能聊”的 Demo。

## 参考资料

- [Spring AI Reference: Chat Memory](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
- [Spring AI Reference: Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI Reference: Advisors API](https://docs.spring.io/spring-ai/reference/api/advisors.html)
- [Spring AI Reference: Upgrade Notes](https://docs.spring.io/spring-ai/reference/upgrade-notes.html)
