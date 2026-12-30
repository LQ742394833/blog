---
title: Spring AI 2.1 会话压缩入门：按完整轮次和 Token 预算裁剪，别截断工具调用链
description: 面向 Java 与 Spring Boot 初学者，讲清 Spring AI 2.0 消息窗口与 2.1 Session Memory 的差异，以及如何按完整轮次安全压缩模型上下文。
date: 2026-10-28
tags:
  - Spring AI
  - Session Memory
  - Token 预算
  - Tool Calling
  - Java
category: Agent 架构与编排
domain: agent-architecture
level: L2-实战
articleType: practice
---

# Spring AI 2.1 会话压缩入门：按完整轮次和 Token 预算裁剪，别截断工具调用链

`MessageWindowChatMemory.maxMessages(20)` 能限制历史消息数量，但它不能保证请求一定装得进模型上下文：20 条简短问答可能很小，20 条包含工具结果的消息也可能非常大。

Spring AI 2.1.0-RC1 引入 Session Memory，把持久化事件日志与本次发给模型的 active view 分开，并支持按完整轮次和估算 Token 预算压缩。它解决的不是“把旧消息随便删掉”，而是“在不破坏工具调用链的前提下，让会话继续装得进窗口”。

> 版本说明：截至 2026-10-28，Spring AI 官方将 `2.0.2` 列为稳定版，将 `2.1.0-RC1` 列为 Preview。本文同时展示稳定版基线与 RC 新方案；2.1 的包名、默认值和 API 在 GA 前仍可能变化，生产迁移前必须重新核对官方文档并完成编译与回归测试。

## 一、背景：消息条数不是上下文容量

一次模型调用占用上下文窗口的内容，远不止聊天历史：

```text
系统提示词
+ 历史会话 active view
+ 当前用户输入
+ RAG 检索片段
+ 工具定义 Schema
+ 工具调用与工具结果
+ 本次生成空间
+ 协议封装与估算误差
```

假设两段会话都包含 10 条消息：

- 会话 A 是简短的商品问答，每条只有几十个字；
- 会话 B 调用了订单查询工具，每次回填数百行 JSON。

它们的消息条数相同，Token 压力却完全不同。仅按消息数量淘汰历史，只能控制列表长度，不能形成模型窗口的容量承诺。

另一个常见误区是只设置输出参数：

```java
ChatOptions.builder()
        .maxTokens(1000)
        .build();
```

`maxTokens` 限制的是生成上限，不会自动裁剪历史、RAG 文档或工具 Schema。对于 Spring AI 的 OpenAI 集成，推理模型还可能使用 `maxCompletionTokens`；官方文档明确说明它与 `maxTokens` 互斥。无论使用哪个参数，应用都仍需治理最终组装后的输入。

## 二、小白先理解四个不同边界

| 边界 | 含义 | 不能替代什么 |
| --- | --- | --- |
| 模型上下文窗口 | 一次请求中模型能够处理的总容量 | 不能由消息条数推导 |
| 输出预算 | 本次最多希望生成多少 Token | 不能自动裁剪输入 |
| active view | 本次真正发送给模型的会话视图 | 不等于完整审计历史 |
| 事件日志 | 会话中已经发生的追加式事实 | 不应为省 Token 而直接删除 |

Session Memory 的关键思路是：事件日志继续保存事实，压缩只改变 active view 的起点。这样可以兼顾审计与模型容量，而不是把“存储多久”和“每轮发送多少”混成一个问题。

## 三、为什么不能从消息列表中间随便截断

Tool Calling 通常经历以下过程：

```text
用户：查询订单 A10086 的物流状态
  ↓
助手：调用 queryLogistics(orderNo=A10086)
  ↓
工具：返回“运输中，预计明日送达”
  ↓
助手：组织最终回答
```

如果从中间截断，模型可能只看到工具结果，却看不到对应的工具调用；也可能看到调用请求，却看不到工具已经执行成功。轻则回答混乱，重则重复调用有副作用的工具。

Spring AI 2.1 的 Session 文档把一次 turn 定义为：从一条用户消息开始，包括后续模型回复、工具调用和工具结果，直到下一条用户消息。压缩以完整 turn 为边界，避免制造半截协议历史。

完整轮次边界仍不是万能方案。如果一次工具调用就返回几十万字，整个 turn 本身也可能超过窗口。正确处理应发生在工具边界：字段投影、分页、结构化摘要或拒绝超大结果，而不是指望会话压缩把单个巨型轮次变小。

## 四、稳定版 2.0.2：消息窗口能做什么

在稳定版 `2.0.2` 中，可以继续使用 `MessageWindowChatMemory`：

```java
/**
 * Spring AI 稳定版会话记忆配置。
 *
 * <p>该配置按消息数量限制历史窗口，不提供精确的 Token 容量保证。</p>
 */
@Configuration
public class ChatMemoryConfiguration {

    /**
     * 创建有限消息窗口。
     *
     * @param chatMemoryRepository 会话消息仓库
     * @return 最多保留 20 条消息的会话记忆
     */
    @Bean
    public ChatMemory chatMemory(ChatMemoryRepository chatMemoryRepository) {
        return MessageWindowChatMemory.builder()
                .chatMemoryRepository(chatMemoryRepository)
                .maxMessages(20)
                .build();
    }

    /**
     * 创建带会话记忆 Advisor 的聊天客户端。
     *
     * @param chatModel 对话模型
     * @param chatMemory 会话记忆
     * @return 聊天客户端
     */
    @Bean
    public ChatClient chatClient(ChatModel chatModel, ChatMemory chatMemory) {
        return ChatClient.builder(chatModel)
                .defaultAdvisors(MessageChatMemoryAdvisor.builder(chatMemory).build())
                .build();
    }
}
```

调用时应显式传入业务会话 ID：

```java
String answer = chatClient.prompt()
        .user(question)
        .advisors(advisor -> advisor.param(
                ChatMemory.CONVERSATION_ID,
                conversationId))
        .call()
        .content();
```

这套方案适合短会话、工具结果受控、暂不采用预览版本的生产系统。应用仍要在会话之外限制当前输入、RAG 和工具结果，并为输出预留空间。

官方文档说明，消息窗口淘汰时会尽量按完整 turn 前移切点；但它的配置单位仍是消息数量。`maxMessages(20)` 不能解释为“最多 20K Token”，也不能直接照搬为所有业务的最佳值。

## 五、2.1.0-RC1：Session Memory 怎样压缩

2.1 Session Memory 可以用一组配对 Advisor 管理会话：

- `SessionMemoryAdvisor` 在每次模型调用时装配 active view；
- `SessionTurnAdvisor` 位于工具调用循环外，把一次用户请求到最终回复视为完整 turn，并在轮次结束后判断是否压缩；
- `SessionAdvisors` 用于成对构建二者，避免手工拼错顺序。

下面是 RC 文档展示的核心配置形态：

```java
/**
 * Spring AI 2.1 预览版会话压缩配置。
 *
 * <p>仅用于评估 2.1.0-RC1；正式上线前必须按 GA 文档重新核对 API。</p>
 */
@Configuration
public class SessionMemoryConfiguration {

    /**
     * 创建支持完整轮次和 Token 预算压缩的聊天客户端。
     *
     * @param chatModel 对话模型
     * @param sessionService 会话服务
     * @return 带会话压缩能力的聊天客户端
     */
    @Bean
    public ChatClient chatClient(ChatModel chatModel, SessionService sessionService) {
        return ChatClient.builder(chatModel)
                .defaultAdvisors(SessionAdvisors.builder(sessionService)
                        .compaction(
                                TokenCountTrigger.builder()
                                        .threshold(6_000)
                                        .build(),
                                WindowCompactionStrategy.builder()
                                        .tokenBudget(4_000)
                                        .build())
                        .build())
                .build();
    }
}
```

请求时绑定 Session：

```java
String answer = chatClient.prompt()
        .user(question)
        .advisors(SessionAdvisors.session(sessionId))
        .call()
        .content();
```

示例中的两个数字职责不同：

| 配置 | 作用 |
| --- | --- |
| `threshold(6_000)` | active view 达到什么规模后触发压缩 |
| `tokenBudget(4_000)` | 压缩后最多保留多少估算 Token |

触发阈值高于保留预算，目的是压缩后主动腾出空间，而不是刚压完就再次越线。这里的数值只是教学占位，不能复制到生产。

## 六、怎样反推业务预算

不要从模型硬上限直接写一个 `threshold`。更实用的做法是先列预算表：

| 预算项 | 示例上限 | 处理原则 |
| --- | ---: | --- |
| 系统提示词 | 1,000 | 固定规则先计入成本 |
| 会话 active view | 4,000 | 只保留最近完整轮次 |
| 当前用户输入 | 1,000 | 超限时前置拒绝或分片 |
| RAG 资料 | 2,000 | Top-K、去重和片段长度共同限制 |
| 工具定义与结果 | 2,000 | 字段投影、分页、结构化摘要 |
| 期望输出 | 1,000 | 与任务类型匹配 |
| 安全边际 | 1,000 | 覆盖估算与协议差异 |

示例总预算为 12,000，但真实系统必须根据目标模型、供应商消息封装、是否有多模态输入以及线上 Usage 回测调整。

Spring AI 提供 `TokenCountEstimator` 和基于 JTokkit 的 `JTokkitTokenCountEstimator`，2.1 的 Token 触发器也允许使用估算器。这里要坚持“估算”二字：不同模型分词方式、工具 Schema、多模态内容和服务端封装都可能造成偏差，本地结果不能当成账单级精确值。

## 七、适用场景与不适用场景

### 适合评估 Session Memory

- 长会话持续多轮，历史不能无限发送给模型；
- Tool Calling 较多，需要保证调用和结果成对保留；
- 既要保留完整审计事件，又要控制模型实际看到的视图；
- 多实例 Spring Boot 服务需要共享、持久化的 Session；
- 团队能够锁定 RC 版本并承担升级回归成本。

### 不能只靠会话压缩解决

- 单条用户输入或单个附件已经超过窗口；
- 工具一次返回巨量日志、数据库记录或二进制内容；
- 多模态 Token 无法由文本估算器可靠计算；
- 法律展示要求逐字保留全部历史——这应由事件日志或业务存储承担；
- 业务不能接受 Preview API 变化，应继续使用 2.0.2 稳定方案。

## 八、常见坑

### 1. 把输出上限当成上下文治理

`maxTokens` 或 `maxCompletionTokens` 只限制生成，不会替应用裁掉历史、RAG 和工具内容。

### 2. 从工具调用和工具结果之间切开

裁剪最小单位应是完整业务轮次。否则模型可能误判工具是否执行，甚至重复发起调用。

### 3. 把 active view 压缩当成删除历史

Session Memory 的事件日志与 active view 职责不同。压缩模型视图不代表可以删除审计事实。

### 4. 阈值贴着模型硬上限

压缩发生在完整 turn 结束后。如果阈值没有为下一轮输入、RAG、工具和输出留余量，请求可能在压缩触发前就被供应商拒绝。

### 5. 把估算 Token 当成绝对准确

生产配置必须留安全边际，并用供应商返回的 prompt、completion 和 total usage 持续校准。

### 6. 认为完整轮次能解决巨型工具结果

完整性与容量是两个问题。超大工具结果必须在工具边界分页、投影或摘要，不能静默截掉关键字段。

### 7. 把 RC 示例当成稳定生产承诺

2.1.0-RC1 值得试验，但不是 2.0.2 已存在的稳定能力。升级时应建立独立分支、锁定版本并重新验证 API。

## 九、实践建议

1. 稳定生产优先使用 Spring AI 2.0.2，并在应用层同时治理历史、当前输入、RAG 和工具结果。
2. 评估 2.1 Session Memory 时，优先使用 `SessionAdvisors` 配对构建，不自行猜测 Advisor 顺序。
3. 会话压缩必须以完整 turn 为边界，工具调用和工具结果不能拆开。
4. 将触发阈值、保留预算和模型硬上限分开配置，压缩后主动腾出下一轮空间。
5. 对超大工具结果做字段投影、分页或业务摘要；违反容量前提时明确失败，不做静默截断。
6. 记录估算 Token、服务端实际 Usage、压缩次数和超限错误，用真实流量校准预算。
7. 2.1 GA 发布后重新核对包名、默认行为、迁移说明和持久化实现，再决定是否生产迁移。

## 十、总结

上下文窗口不是聊天消息条数，输出上限也不是输入裁剪器。安全的会话压缩需要同时回答两个问题：模型本轮应该看到哪些内容，完整历史又应该保存在哪里。

Spring AI 2.0.2 的 `MessageWindowChatMemory` 是稳定的消息条数窗口；2.1.0-RC1 的 Session Memory 进一步把事件日志和 active view 分离，并支持按完整轮次和估算 Token 预算压缩。它最重要的工程价值，是避免在工具调用链中间切断历史。

当前更稳妥的路线是：生产系统继续守住 2.0.2 的输入边界；在独立环境评估 2.1 Session Memory；等 GA 后重新核对 API，再用真实 Usage 和超限样本决定迁移，而不是因为“新版本会自动压缩”就取消应用层预算治理。

## 参考资料

- [Spring AI 官方版本页](https://docs.spring.io/spring-ai/reference/spring-projects.html)
- [Spring AI 2.1 文档首页](https://docs.spring.io/spring-ai/reference/2.1/index.html)
- [Spring AI GitHub Releases](https://github.com/spring-projects/spring-ai/releases)
- [Spring AI 2.0 Chat Memory](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
- [Spring AI 2.1 Session Memory](https://docs.spring.io/spring-ai/reference/2.1/api/session.html)
- [Spring AI 2.1 Session Concepts](https://docs.spring.io/spring-ai/reference/2.1/api/session/concepts.html)
- [Spring AI 2.1 Compaction](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/api/session/compaction.html)
- [Spring AI 2.1 ChatClient Session Integration](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/api/session/chat-client.html)
- [Spring AI Chat Model API](https://docs.spring.io/spring-ai/reference/api/chatmodel.html)
- [Spring AI OpenAI Chat](https://docs.spring.io/spring-ai/reference/api/chat/openai-chat.html)

> 资料核对时间：2026-10-28。文中 2.1 示例来自 `2.1.0-RC1` 与对应 Snapshot 文档，仅用于预览和迁移评估。
