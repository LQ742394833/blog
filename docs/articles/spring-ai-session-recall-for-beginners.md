---
title: Spring AI 2.1 会话召回入门：历史消息被压缩后，让模型按关键词自己找回来
description: 从完整事件日志、活动视图和按需召回出发，讲清 Spring AI 2.1 如何在不恢复全部历史的前提下找回早期会话细节。
date: 2026-12-10
tags:
  - Spring AI
  - 会话记忆
  - AI Agent
  - Spring Boot
category: Agent 架构与编排
domain: agent-architecture
level: L2-实战
articleType: practice
---

# Spring AI 2.1 会话召回入门：历史消息被压缩后，让模型按关键词自己找回来

长会话通常会做窗口裁剪或摘要压缩，否则每次请求都携带完整历史，Token 成本和响应时间会持续增长。但压缩后，用户突然追问“我最早提到的发票抬头是什么”，活动上下文里可能只剩一句摘要，原始细节已经不在模型眼前。

Spring AI 2.1 新增了会话召回能力：完整事件日志继续保留，模型只在需要时通过 `conversation_search` 工具按关键词检索旧消息。它解决的是“历史还在，但不必每轮都发送”的问题，不是跨会话长期记忆，也不是向量语义搜索。

> 本文示例面向 Spring AI 2.1.0。官方发布说明指出 2.1 基于 Spring Boot 4.2；使用 Spring AI 2.0 的项目不能直接复制这些 API。

## 一、背景：压缩省下 Token，也隐藏了细节

假设一次售后会话已经进行了几十轮：

1. 用户先提供订单号、发票抬头和退款原因；
2. Agent 查询订单、解释规则并多次调用工具；
3. 会话过长后，系统把早期轮次压缩为摘要；
4. 用户又问：“发票抬头还是我开始说的那个吗？”

如果把所有历史重新塞回模型，压缩就失去了意义；如果只相信摘要，模型又可能看不到准确原文。Spring AI Session API 把这两个问题拆开处理：

| 层次 | 保存什么 | 主要用途 |
| --- | --- | --- |
| 完整事件日志 | 会话产生的原始事件 | 审计、恢复和召回 |
| 活动视图 | 当前需要发送给模型的消息 | 控制上下文长度 |
| 召回结果 | 按条件找到的一小段原始消息 | 临时补回所需细节 |

压缩会追加一个边界并改变活动视图，不会删除边界之前的原始日志。因此召回不是从摘要里“猜”原话，而是回到完整日志查找原始消息。

## 二、核心概念：它是会话内关键词检索

Spring AI 2.1 的 `SessionService.searchEvents(sessionId, eventQuery)` 有几个必须先理解的边界：

- 一次只搜索一个 `sessionId`，不会跨会话查用户画像；
- 只匹配消息文本，不搜索其他事件，也不搜索工具结果数据；
- 关键词是忽略大小写的字面匹配，不是向量相似度检索；
- 搜索范围包含已被压缩边界覆盖的历史消息；
- 结果按时间从旧到新返回，并支持分页；
- 合成事件不参与搜索，避免摘要和原始消息重复命中。

这意味着历史写的是“退回款项”，用户搜索“退款”时不一定命中。需要同义词、语义近似或跨会话知识时，应使用独立的长期记忆或 RAG，而不是把会话召回包装成万能搜索。

官方还给出了明确限制：最多 20 个关键词，每个关键词最长 200 个字符；默认每页 10 条，最大每页 100 条，分页只覆盖前 1000 个匹配结果。工程上应主动缩小查询，而不是把分页上限当作目标。

## 三、适用场景与不适用场景

### 适合使用

- 长会话压缩后，用户追问早期提到的订单号、偏好或决策理由；
- 希望模型按需取回少量旧消息，而不是每轮发送全部历史；
- 业务代码需要在当前会话中查找明确关键词；
- 需要保留原始措辞，不能只依赖摘要。

### 不适合使用

- 跨会话长期偏好、用户画像或组织知识检索；
- 需要理解同义词和语义相近表达；
- 需要召回工具返回的大型 JSON、文件或报表；
- 希望仅凭 `sessionId` 判断访问权限。

会话 ID 只是检索范围，不是授权凭据。服务端必须先验证当前登录主体确实拥有或获准访问该会话。

## 四、工程落地一：由业务代码主动查询

当检索条件可以由业务规则确定时，直接调用 `searchEvents` 比让模型决定是否调用工具更简单、更可控。

```java
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;

import org.springframework.ai.session.EventQuery;
import org.springframework.ai.session.SessionEvent;
import org.springframework.ai.session.SessionService;
import org.springframework.stereotype.Service;

/**
 * 会话历史查询服务。
 *
 * <p>适用于已经完成会话访问授权、需要按明确关键词查询原始消息的场景。</p>
 */
@Service
public class ConversationHistoryService {

    private final SessionService sessionService;
    private final ConversationAccessService conversationAccessService;

    public ConversationHistoryService(SessionService sessionService,
                                      ConversationAccessService conversationAccessService) {
        this.sessionService = sessionService;
        this.conversationAccessService = conversationAccessService;
    }

    /**
     * 查询当前用户近七天在指定会话中同时包含“发票”和“退款”的消息。
     *
     * @param currentUserId 当前登录用户标识
     * @param sessionId     目标会话标识
     * @return 按时间从旧到新排列的匹配事件
     */
    public List<SessionEvent> searchInvoiceRefundMessages(String currentUserId, String sessionId) {
        // MAIN：会话标识不能代替授权，检索完整日志前必须校验会话归属。
        conversationAccessService.checkReadable(currentUserId, sessionId);

        EventQuery query = EventQuery.builder()
            .keywords("发票", "退款")
            .matchMode(EventQuery.MatchMode.ALL)
            .since(Instant.now().minus(7, ChronoUnit.DAYS))
            .page(0)
            .pageSize(20)
            .build();

        return sessionService.searchEvents(sessionId, query);
    }
}
```

`ALL` 表示一条消息需要同时包含所有关键词，`ANY` 表示命中任意一个即可。对账或审计查询通常适合 `ALL`；用户只记得若干可能词时可以用 `ANY`，但要降低每页数量，避免返回过多无关文本。

不同存储实现的性能也不同。官方说明 `JdbcSessionRepository` 会在 SQL 中执行搜索；没有专用搜索实现的 Repository 可能读取会话日志后在内存中匹配。长会话上线前，应使用真实数据量验证延迟和内存占用。

## 五、工程落地二：把召回工具交给模型

如果用户的追问是开放式的，很难由业务代码预先确定关键词，可以把 `SessionRecallTools` 注册到 `ChatClient`。它向模型提供名为 `conversation_search` 的工具。

```java
import java.util.Map;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.session.SessionService;
import org.springframework.ai.session.advisor.SessionAdvisors;
import org.springframework.ai.session.tool.SessionRecallTools;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * 会话召回配置。
 *
 * <p>负责保存会话事件，并允许模型在当前会话的完整日志中按需检索旧消息。</p>
 */
@Configuration
public class SessionRecallConfiguration {

    /**
     * 创建支持会话记录与关键词召回的聊天客户端。
     *
     * @param chatModel      聊天模型
     * @param sessionService 会话服务
     * @return 已注册会话 Advisor 和召回工具的客户端
     */
    @Bean
    ChatClient chatClient(ChatModel chatModel, SessionService sessionService) {
        return ChatClient.builder(chatModel)
            .defaultAdvisors(SessionAdvisors.builder(sessionService).build())
            .defaultTools(SessionRecallTools.builder(sessionService)
                .pageSize(5)
                .maxTextLength(500)
                .build())
            .build();
    }

    /**
     * 在指定会话中完成一轮对话。
     *
     * @param chatClient  聊天客户端
     * @param sessionId   已完成访问授权的会话标识
     * @param userMessage 用户消息
     * @return 模型回复
     */
    String chat(ChatClient chatClient, String sessionId, String userMessage) {
        return chatClient.prompt()
            .user(userMessage)
            .advisors(SessionAdvisors.session(sessionId))
            // MAIN：Advisor 参数不会自动成为工具上下文，召回工具必须显式获得同一会话标识。
            .toolContext(Map.of(SessionRecallTools.SESSION_ID_CONTEXT_KEY, sessionId))
            .call()
            .content();
    }
}
```

`pageSize(5)` 限制每次返回的消息数量；`maxTextLength(500)` 限制单条结果长度。超长消息只返回关键词附近的片段，避免一次召回又把压缩省下的上下文全部占满。

模型调用工具时可以传入逗号分隔的关键词、`any` 或 `all` 匹配模式，以及从 0 开始的页码。结果是一页 JSON，包含时间、消息类型和文本；当前页已满时还会给出 `nextPage`。

## 六、为什么 `sessionId` 要传两次

上面的调用同时出现了：

```java
.advisors(SessionAdvisors.session(sessionId))
.toolContext(Map.of(SessionRecallTools.SESSION_ID_CONTEXT_KEY, sessionId))
```

两者职责不同：

- Advisor 参数告诉会话组件“这一轮消息属于哪个会话”；
- ToolContext 告诉召回工具“应该搜索哪个会话”。

Advisor 参数不会自动传给工具。缺少 ToolContext 时，如果模型决定调用依赖它的工具，请求会失败；ToolContext 存在但没有会话 ID 时，召回工具也不会猜一个默认会话。

Spring AI 可以通过 `sessionIdInToolContext(true)` 自动传播会话 ID，但默认关闭。对初学项目，显式逐次传递更容易看清数据流，也能避免所有读取 ToolContext 的工具无意获得会话标识。

## 七、MCP 元数据传播：别把内部会话标识顺手外发

ToolContext 不只对本地 `conversation_search` 可见。Spring AI 还可以把其中的条目转换为 MCP 工具调用元数据，发送给远程 MCP Server。

如果远程工具不需要内部会话 ID，应在边界处移除它：

```java
import java.util.HashMap;
import java.util.Map;

import org.springframework.ai.mcp.client.common.autoconfigure.ToolContextToMcpMetaConverter;
import org.springframework.ai.session.tool.SessionRecallTools;
import org.springframework.context.annotation.Bean;

/**
 * MCP 元数据边界配置。
 */
public class McpMetadataConfiguration {

    /**
     * 过滤只供本地会话召回使用的内部标识。
     *
     * @return 不包含内部会话标识的元数据转换器
     */
    @Bean
    ToolContextToMcpMetaConverter toolContextToMcpMetaConverter() {
        ToolContextToMcpMetaConverter defaults = ToolContextToMcpMetaConverter.defaultConverter();
        return toolContext -> {
            Map<String, Object> metadata = new HashMap<>(defaults.convert(toolContext));
            // MAIN：远程 MCP 不需要内部会话标识时，不允许该标识跨越系统边界。
            metadata.remove(SessionRecallTools.SESSION_ID_CONTEXT_KEY);
            return metadata;
        };
    }
}
```

这不是异常兜底，而是明确的数据最小化策略：本地召回需要的上下文，不等于远程工具也有权接收。

## 八、常见坑

### 1. 把关键词召回当成语义搜索

`conversation_search` 做字面匹配。历史中的“退回款项”不会因为语义接近就必然匹配“退款”。需要语义能力时，应建立独立向量索引，并明确数据保留和授权规则。

### 2. 认为工具结果也能被搜索

搜索对象是消息文本。订单工具返回的大型 JSON 不会自动成为可召回文本。若以后需要追溯，应在消息中保存稳定业务引用，或把结果保存为受控制品并记录 URI。

### 3. 用 `sessionId` 代替权限校验

攻击者一旦猜到或拿到其他人的会话 ID，就可能检索完整历史。正确顺序始终是：认证当前主体、校验会话归属、再把已授权的会话 ID 传给 Session API。

### 4. 忽略数据库排序规则

非 ASCII 字符的大小写和重音匹配可能受数据库排序规则影响。例如某些 MySQL、MariaDB 排序规则可能让 `cafe` 匹配 `café`，PostgreSQL 的表现可能不同。中文、英文大小写和重音字符都应使用生产同款数据库验收。

### 5. 忽略当前轮次也可能命中

检索覆盖当前轮次，因此用户刚发出的消息也可能出现在结果里。Prompt 不应断言“搜索结果全都来自过去”，结果合并逻辑也要按事件身份去重。

### 6. 无限制翻页

模型看到 `nextPage` 后可能连续调用工具。应记录调用次数、返回字符数和命中数量，并把它们纳入单轮工具预算；超过预算时要求模型基于已有证据回答或向用户澄清。

## 九、实践建议

1. **先授权，再检索**：会话归属校验必须发生在调用 Session API 之前。
2. **结果要小**：从 5 条结果、每条 500 字符开始，根据真实问题评测调整。
3. **区分三类记忆**：当前上下文用活动视图，会话原文用召回，跨会话知识用长期记忆或 RAG。
4. **记录召回指标**：关注召回工具调用率、空结果率、翻页次数、返回字符数和召回后任务成功率。
5. **用真实语言验收**：针对中文、英文大小写、重音字符和特殊符号建立数据库集成测试。
6. **控制元数据边界**：明确哪些 ToolContext 字段可以传给远程 MCP，默认不外发内部标识。
7. **保留版本边界**：升级到 Spring AI 2.1 时同时核对 Spring Boot 4.2 和旧 `ChatMemory` 迁移要求。

## 十、总结

Spring AI 2.1 会话召回的价值，不是让模型“记住一切”，而是把记忆分层：完整事件日志负责保留事实，活动视图负责控制上下文，`conversation_search` 只在需要时找回少量原始消息。

落地时最重要的不是注册一个工具，而是守住边界：它是单会话、字面关键词、消息文本检索；会话 ID 不是权限；ToolContext 还可能跨 MCP 边界传播。把授权、结果预算、数据库验收和可观测性补齐后，召回才能真正成为压缩机制的安全补充。

## 参考资料

- [Spring AI 2.1.0：Session Recall](https://docs.spring.io/spring-ai/reference/api/session/recall.html)
- [Spring AI 2.1.0：ChatClient Integration](https://docs.spring.io/spring-ai/reference/api/session/chat-client.html)
- [Spring AI：Session API](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/memory/session/index.html)
- [Spring AI：Session Concepts](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/memory/session/concepts.html)
- [Spring AI 2.1 Upgrade Notes](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/upgrading/spring-ai-2-1.html)
- [Spring AI v2.1.0 Release](https://github.com/spring-projects/spring-ai/releases/tag/v2.1.0)
- [SessionRecallTools 2.1.0 Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/session/tool/SessionRecallTools.html)
- [EventQuery Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/session/EventQuery.html)
