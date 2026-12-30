---
title: OpenAI Conversation State 入门：别再手动拼整段聊天历史，先搞清 previous_response_id、Conversations API 和 Spring AI ChatMemory 的边界
description: 面向有 Java 和 Spring Boot 基础、但 AI 工程经验较少的读者，系统讲清 OpenAI Conversation State 的几种做法，说明 previous_response_id、Conversations API 与 Spring AI ChatMemory 的职责边界、适用场景和工程落地方式。
date: 2026-07-12
tags:
  - OpenAI
  - Responses API
  - Spring Boot
  - Spring AI
  - 会话状态
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L1-入门
articleType: guide
---

# OpenAI Conversation State 入门：别再手动拼整段聊天历史，先搞清 previous_response_id、Conversations API 和 Spring AI ChatMemory 的边界

很多 Java 开发者第一次做 AI 对话接口时，最容易写出的代码通常是这样的：

```java
String answer = chatClient.prompt()
    .user(userQuestion)
    .call()
    .content();
```

第一轮能跑通时，往往会觉得问题已经解决了。但只要业务进入第二轮、第三轮，新的问题马上就会出现：

- 用户追问“刚才那个方案能不能拆成 3 个迭代”，模型却像失忆了一样。
- 你开始手动拼聊天历史，结果上下文越来越长，成本和延迟一起上升。
- 你不知道该把多轮上下文存在哪里，是放数据库、Redis，还是直接交给模型平台。
- 你已经在 Spring AI 里用了 `ChatMemory`，又看到 OpenAI 文档里的 `previous_response_id` 和 `conversation`，开始搞不清应该选哪一个。

这篇文章要解决的，就是这条非常常见、也非常容易混乱的工程主线：

> 多轮对话的上下文，到底应该由谁来维护？

截至 **2026 年 7 月 12 日**，OpenAI 官方文档已经明确把 **Responses API** 作为新项目推荐入口，并把 **stateful interactions** 作为它的重要能力之一。与此同时，Spring AI 也提供了自己的 **ChatMemory** 抽象，用于在应用侧管理对话上下文。

所以，真正需要搞清楚的不是“哪个更新”，而是：

1. OpenAI 的会话状态能力到底解决什么问题。
2. `previous_response_id`、`conversation` / Conversations API、Spring AI `ChatMemory` 分别适合什么场景。
3. 什么情况下应该让平台帮你记，什么情况下必须自己记。

## 背景与问题

先看一个典型业务场景。

你做了一个面向企业内部的需求分析助手：

1. 第一轮，用户输入原始需求。
2. 第二轮，用户追问“按 Spring Boot 微服务拆分一下”。
3. 第三轮，用户再追问“补充数据库表设计和接口草案”。

如果每一轮都只把“本轮问题”发给模型，那么模型天然是无状态的，当然答不出前文上下文。

这时很多人会直接进入另一个极端：把全部历史消息拼成一个大数组，轮轮重传。

这个方案不是完全不能用，但很快会带来几个问题：

- 历史越长，输入 token 越大。
- 历史里混有大量对当前轮无关的信息。
- 如果中间有工具调用、推理步骤或结构化输出，手动回放会更复杂。
- 你很难同时兼顾“模型需要的上下文”和“业务需要的完整审计记录”。

所以，多轮对话真正的工程问题，不是“会不会拼 message”，而是：

- 什么内容需要给模型继续看见；
- 什么内容只是业务留档；
- 什么状态应该托管给平台；
- 什么状态必须由你自己的系统掌控。

## 先把核心概念讲清楚

## 1. 模型天然是无状态的

Spring AI 官方文档对这一点说得很直接：大模型本身不会自动保留前一次交互信息，所以如果你想维持上下文，就必须额外管理“记忆”。

这也是为什么会有下面几种不同方案：

- 你自己手动回放历史。
- 你把上一轮响应 ID 交给平台，让平台续上状态。
- 你创建平台侧 conversation 对象，让状态存在平台对象里。
- 你在应用侧用 Spring AI `ChatMemory` 或自己的存储维护会话记忆。

## 2. `previous_response_id` 是“续上上一轮”，不是“替你做业务存档”

OpenAI 在 Conversation State 文档里提供了一种非常直接的多轮方式：下一轮请求带上上一轮的 `previous_response_id`，这样平台可以延续前一轮的上下文。

对初学者来说，可以先把它理解成：

```text
第一轮：发起请求 -> 得到 response A
第二轮：带上 previous_response_id = A.id -> 基于 A 继续
第三轮：带上 previous_response_id = B.id -> 基于 B 继续
```

它解决的是“**怎么把多轮上下文续上**”，但它不直接解决这些业务问题：

- 当前会话属于哪个用户；
- 你的前端会话 ID 是什么；
- 审计日志存哪；
- 历史是否要长期保存；
- 某一轮结果是否需要回放给运营或客服看。

所以 `previous_response_id` 很适合做模型上下文续接，但不等于业务会话管理。

## 3. Conversations API 更像“平台托管的会话对象”

OpenAI 现在还提供了 Conversations 资源。和单纯传 `previous_response_id` 相比，它更像是：

- 先在平台侧创建一个 conversation；
- 后续往这个 conversation 里追加消息或基于它继续生成；
- 由平台维护这个会话对象本身。

如果你只是做一个简单的多轮跟聊，`previous_response_id` 已经够用了。

如果你更需要“平台侧有一个明确的 conversation 资源对象”，Conversations API 会更自然。

但要注意，**这依然不是你的业务会话对象**。你自己的系统里通常仍然需要：

- `sessionId` 或 `chatId`
- `userId`
- `tenantId`
- 会话标题
- 权限边界
- 归档状态
- 删除策略

也就是说，平台 conversation 可以是“AI 平台层的会话对象”，但业务系统通常还要有“业务层的会话对象”。

## 4. Spring AI `ChatMemory` 是“应用侧的记忆抽象”

Spring AI 的 `ChatMemory` 更偏应用侧，它的核心价值不是“帮你接 OpenAI 某个特定状态接口”，而是：

- 让你在应用内决定保留哪些消息；
- 让你控制记忆窗口、时间范围或 token 范围；
- 让你接 JDBC、Cassandra、Neo4j 等存储；
- 让你把“模型需要看到的上下文”与“完整聊天历史”分开处理。

Spring AI 文档还特别强调了一个很容易被忽略的点：

- **Chat Memory** 不是完整 **Chat History**。
- 它更适合维护“当前对话继续所需的上下文”，而不是无限制保存所有消息。

这对 Java 工程很关键，因为很多团队会把“给模型看的上下文”和“业务留档”混成一张表、一个字段、一个列表，后面越做越乱。

## 三种主流做法，应该怎么选

下面这张表，可以先建立一个整体判断框架：

| 做法 | 适合什么 | 不适合什么 | 你主要控制什么 |
| --- | --- | --- | --- |
| 手动回放历史消息 | 简单、多模型兼容、完全自控 | 历史很长、工具链复杂、容易越拼越大 | 你自己控制全部上下文 |
| `previous_response_id` | OpenAI Responses API 多轮续接、先快速跑通状态链 | 需要强业务会话治理、跨平台兼容要求高 | 你控制业务会话，平台续上模型状态 |
| Conversations API | 需要平台侧 conversation 资源对象 | 想完全脱离平台状态管理 | 你控制业务对象，平台控制 conversation 对象 |
| Spring AI `ChatMemory` | Spring Boot 应用内统一管理多轮上下文 | 想直接复用 OpenAI 平台原生状态能力 | 你控制记忆策略、存储和裁剪规则 |

### 一个实用判断口诀

- **只想把 OpenAI 多轮先跑通**：优先看 `previous_response_id`。
- **希望平台侧也有明确会话对象**：看 Conversations API。
- **希望自己掌控上下文裁剪、存储和跨模型兼容**：优先看 Spring AI `ChatMemory`。
- **既要业务治理，又要平台状态能力**：两层都保留，不要二选一。

## 适用场景与不适用场景

## 适合优先用 OpenAI Conversation State 的场景

- 你的主模型能力明确绑定 OpenAI Responses API。
- 你正在接入 OpenAI 内建工具，想保留工具和推理上下文。
- 你需要快速实现一个“可连续追问”的助手。
- 你不想每轮都手动回放完整历史消息。

## 不适合把平台状态当唯一方案的场景

- 你未来明确要做多模型切换或多供应商路由。
- 你必须把会话记忆策略完全掌控在自己系统里。
- 你对业务会话、权限、审计、归档有很强治理要求。
- 你要精细决定“哪些消息给模型看、哪些消息只留档不参与推理”。

## 适合优先用 Spring AI `ChatMemory` 的场景

- 你的主链路已经是 Spring AI `ChatClient`。
- 你希望记忆窗口、裁剪策略和底层存储都由应用控制。
- 你不希望会话状态强绑定某一家模型平台。
- 你要把“模型记忆”和“业务历史”做明确分层。

## 一个最容易理解的工程边界

可以先用下面这条线理解：

```text
业务会话管理 != 模型会话状态管理 != 完整聊天历史归档
```

很多项目后来难维护，就是因为把这三件事混成了一件事。

### 建议分成三层

| 层次 | 负责什么 | 典型载体 |
| --- | --- | --- |
| 业务层 | 用户、租户、权限、会话标题、审计、删除策略 | 你的数据库表 |
| 模型状态层 | 当前轮继续推理所需上下文 | previous_response_id / conversation / ChatMemory |
| 历史归档层 | 完整消息留档、运营复盘、客服检索 | 独立消息表、对象存储、检索系统 |

这三层可以关联，但不要直接等同。

## 工程落地思路

下面给出两种更贴近 Java / Spring Boot 的落地方式。

## 方案一：直接用 OpenAI Responses API 的 `previous_response_id`

这个方案适合你要明确使用 OpenAI 的原生会话状态能力。

### Maven 依赖示例

版本变化比较快，下面不把版本号写死，建议以 OpenAI 官方 Java SDK 文档当日内容为准。

```xml
<dependency>
    <groupId>com.openai</groupId>
    <artifactId>openai-java</artifactId>
</dependency>
```

### 配置示例

```yaml
openai:
  api-key: ${OPENAI_API_KEY}
```

### Service 示例

```java
package com.llcoding.blog.conversationstate;

import com.openai.client.OpenAIClient;
import com.openai.client.okhttp.OpenAIOkHttpClient;
import com.openai.models.responses.Response;
import com.openai.models.responses.ResponseCreateParams;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

/**
 * OpenAI 会话状态服务。
 * <p>
 * 该服务演示如何基于 previous_response_id 续接多轮对话。
 * 这里故意不把业务会话管理与平台响应 ID 混在一起，避免后续难以扩展。
 * </p>
 */
@Service
public class OpenAiConversationStateService {

    private final OpenAIClient openAIClient;

    public OpenAiConversationStateService(@Value("${openai.api-key}") String apiKey) {
        this.openAIClient = OpenAIOkHttpClient.builder()
            .apiKey(apiKey)
            .build();
    }

    /**
     * 发起首轮对话。
     *
     * @param userInput 用户输入
     * @return 平台响应结果
     */
    public Response startConversation(String userInput) {
        ResponseCreateParams params = ResponseCreateParams.builder()
            .model("gpt-5")
            .input(userInput)
            .store(true)
            .instructions("你是一个面向 Java 初学者的技术助手，回答要准确、结构清晰。")
            .build();

        return openAIClient.responses().create(params);
    }

    /**
     * 基于上一轮响应继续追问。
     *
     * @param previousResponseId 上一轮响应 ID
     * @param userInput 当前轮用户输入
     * @return 平台响应结果
     */
    public Response continueConversation(String previousResponseId, String userInput) {
        ResponseCreateParams params = ResponseCreateParams.builder()
            .model("gpt-5")
            .input(userInput)
            .store(true)
            .previousResponseId(previousResponseId)
            .instructions("你是一个面向 Java 初学者的技术助手，回答要准确、结构清晰。")
            .build();

        return openAIClient.responses().create(params);
    }
}
```

### 业务层应该怎么存

上面这个例子最关键的不是 SDK 调用本身，而是下面这个设计点：

- 你的系统应该有自己的 `sessionId`。
- 每一轮消息应该能关联到自己的业务会话。
- 你可以把 OpenAI 返回的 `response.id` 作为“平台状态锚点”保存下来。

也就是说，更推荐保存这种映射关系：

| 字段 | 含义 |
| --- | --- |
| `session_id` | 你的业务会话 ID |
| `round_no` | 第几轮 |
| `openai_response_id` | 该轮平台响应 ID |
| `user_message` | 当前轮用户消息 |
| `assistant_message` | 当前轮模型回复 |

这样做的好处是：

- 以后切模型平台时，业务主键不变。
- 你可以按业务会话审计，而不是把平台 ID 当主键。
- 你可以决定哪些轮次需要长期留档，哪些只保留摘要。

## 方案二：继续用 Spring AI `ChatMemory` 做应用侧记忆

如果你的项目主链路已经是 Spring AI，那么对很多团队来说，先用 Spring AI 的记忆抽象会更稳。

### 配置示例

```yaml
spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      chat:
        options:
          model: gpt-5-mini
```

### Service 示例

```java
package com.llcoding.blog.conversationstate;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.MessageChatMemoryAdvisor;
import org.springframework.ai.chat.memory.ChatMemory;
import org.springframework.stereotype.Service;

/**
 * Spring AI 会话记忆服务。
 * <p>
 * 该服务演示如何在应用侧通过 ChatMemory 维护多轮上下文，
 * 适合需要自定义记忆窗口、存储位置和跨模型兼容策略的场景。
 * </p>
 */
@Service
public class SpringAiMemoryConversationService {

    private final ChatClient chatClient;
    private final ChatMemory chatMemory;

    public SpringAiMemoryConversationService(ChatClient.Builder chatClientBuilder, ChatMemory chatMemory) {
        this.chatClient = chatClientBuilder.build();
        this.chatMemory = chatMemory;
    }

    /**
     * 基于指定会话 ID 继续对话。
     *
     * @param conversationId 业务会话 ID
     * @param userInput 用户输入
     * @return 模型回复文本
     */
    public String chat(String conversationId, String userInput) {
        return chatClient.prompt()
            .system("你是一个面向 Java 初学者的技术助手，回答要准确、结构清晰。")
            .user(userInput)
            .advisors(MessageChatMemoryAdvisor.builder(chatMemory)
                .conversationId(conversationId)
                .build())
            .call()
            .content();
    }
}
```

这个方案最重要的优势是：**记忆策略在你手里**。

例如你可以后续继续演进：

- 只保留最近 20 条消息；
- 按 token 预算裁剪；
- 把摘要记忆和原始历史拆开；
- 把 `ChatMemoryRepository` 换成 JDBC 或别的持久化方案。

## 如果两种都想要，可以怎么组合

真实项目里，很可能不是“只用一种”，而是分层组合。

比较稳的一种思路是：

1. 业务侧始终维护自己的 `sessionId`、消息表和权限边界。
2. OpenAI 原生状态只负责提升 OpenAI 主链路的多轮效果。
3. Spring AI `ChatMemory` 只负责应用侧记忆策略，尤其适合多模型或平台切换场景。

换句话说：

- **平台状态** 解决“模型怎么续上前文”。
- **应用记忆** 解决“我的系统怎么治理上下文”。
- **历史归档** 解决“我怎么留痕、审计、检索和复盘”。

## 常见坑

## 1. 把 `previous_response_id` 当成业务会话 ID

这是最典型的错误之一。

`previous_response_id` 是平台响应链路里的技术标识，不应该直接替代你的业务会话主键。否则以后你要做：

- 权限校验；
- 会话列表展示；
- 多租户隔离；
- 跨平台切换；

都会很别扭。

## 2. 以为“平台能记住”就不用存消息了

平台状态能力解决不了你的审计、复盘和业务查询需求。

如果用户投诉“昨天那条回答不对”，你通常需要查的是你自己的消息留档，而不是只知道某一轮 `responseId` 存在过。

## 3. 把完整历史无脑塞给 Spring AI `ChatMemory`

Spring AI 文档已经强调，`ChatMemory` 不是完整聊天历史。

如果你把所有历史都不加控制地塞进去，最后会出现两个问题：

- 模型上下文越来越重；
- 本来只该留档的信息也被反复送进推理链路。

更稳的做法是把“模型记忆”和“历史归档”拆开。

## 4. 手动回放历史时漏掉关键输出项

OpenAI 官方关于 Conversation State 的说明里提到，如果你不是用平台托管状态，而是自己手动管理上下文，就要正确回放前面的相关输出项。对带工具调用、推理步骤的场景，这件事会比普通 message 回放复杂得多。

所以：

- 简单文本问答，手动回放还比较容易。
- 一旦涉及工具、推理或复杂 item 类型，优先考虑官方状态机制会更稳。

## 5. 把“模型记忆”误当“长期知识库”

会话状态只是让模型延续当前上下文，不是用来替代 RAG、知识库或企业文档检索的。

如果你的问题本质上是“让模型稳定利用大量外部资料”，重点应该是：

- RAG；
- File Search；
- 向量检索；
- 知识摄入和更新策略；

而不是单纯把聊天轮次继续拉长。

## 实践建议

如果你是 Java / Spring Boot 初学者，我更建议按下面顺序推进：

1. 先明确业务会话 ID、消息表和权限边界，不要一开始就把平台 ID 当主键。
2. 如果主链路强绑定 OpenAI Responses API，先用 `previous_response_id` 跑通最小可用多轮。
3. 如果项目已经大量使用 Spring AI，优先在应用侧用 `ChatMemory` 管控记忆窗口。
4. 把“模型记忆”和“完整历史归档”拆开设计，不要混在一个列表里无限增长。
5. 只在确实需要平台原生状态收益时，才把会话状态更深地绑定到 OpenAI 资源对象上。

## 总结

OpenAI Conversation State 真正解决的，不是“怎么多传一个参数”，而是：

**如何让模型在多轮交互里延续有效上下文，而不是每一轮都重新开始。**

但工程上更重要的是，你要始终分清三件事：

- 平台状态；
- 应用记忆；
- 业务历史。

如果你只记住一句话，我建议记这句：

> `previous_response_id` 解决“模型怎么续上前文”，Spring AI `ChatMemory` 解决“应用怎么管理记忆”，而业务消息表解决“系统怎么留痕和治理”。

把这三层边界理顺之后，你的 Java AI 应用才不会在多轮对话一上线就开始混乱。

## 参考资料

- [OpenAI Conversation state](https://developers.openai.com/api/docs/guides/conversation-state)
- [OpenAI API Overview](https://developers.openai.com/api/reference/overview/)
- [OpenAI Migrate to the Responses API](https://developers.openai.com/api/docs/guides/migrate-to-responses)
- [OpenAI Conversations API Reference](https://developers.openai.com/api/reference/resources/conversations/methods/create/)
- [OpenAI Java SDK](https://github.com/openai/openai-java)
- [Spring AI Chat Memory Reference](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
