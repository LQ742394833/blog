# 2026-12-10 AI 技术文章调研：Spring AI 2.1 会话召回

## 推荐选题

**推荐标题：**《Spring AI 2.1 会话召回入门：历史消息被压缩后，让模型按关键词自己找回来》

**建议文件名：** `spring-ai-session-recall-for-beginners.md`

**选题理由：**

- Spring AI 2.1.0 已正式发布，`SessionService.searchEvents(...)` 与 `SessionRecallTools` 是该版本新增能力，不需要依赖 Snapshot API。
- 仓库已有“会话压缩”文章，但尚无专门介绍“压缩后如何按需召回原始历史”的文章；本题是自然续篇，主题不重复。
- Java 初学者容易把“压缩”误解为删除，或直接把整段历史重新塞回模型。会话召回能清楚解释“完整事件日志、活动视图、按需检索”三者的职责边界。
- 该主题可以给出直接可用的 `ChatClient`、`SessionAdvisors`、`SessionRecallTools` 示例，同时讨论会话隔离、上下文预算和 MCP 元数据泄露风险。

## 已核实的版本边界

- Spring AI 官方 GitHub Releases 显示，`v2.1.0` 已正式发布，并明确列出“session recall: a keyword search over the log and the `conversation_search` tool”。
- Spring AI 2.1 基于 Spring Boot 4.2；从 2.0 升级时需要同时升级 Spring Boot。文章应明确这是 2.1.0 能力，不能把示例写成适用于 Spring AI 2.0。
- 官方 Memory 文档说明：Session API 是 2.1.0 推荐方案；旧 `ChatMemory` API 自 2.1.0 起弃用，计划在 3.0.0 移除，但 `VectorStoreChatMemoryAdvisor` 不在该弃用范围内。
- 官方当前稳定文档是 2.1.0。引用 `2.1-SNAPSHOT` 页面时，只能用于补充概念；文章中的核心 API 和示例应以稳定版 `/reference/api/session/recall.html` 与 2.1.0 Javadoc 为准。

## 核心事实与文章可用结论

### 1. 压缩不会删除原始会话日志

- Session API 将会话保存为追加式事件日志。
- 压缩追加一个边界，改变发送给模型的活动视图，但被覆盖的旧事件仍在完整日志中。
- 因此，召回不是“从摘要里猜原话”，而是重新检索完整日志里的原始消息。

### 2. `searchEvents` 是有边界的关键词检索

- `SessionService.searchEvents(sessionId, EventQuery)` 在单个会话的完整日志中搜索消息事件，结果按时间从旧到新返回。
- `EventQuery.keyword("invoice")` 可做单关键词检索；Builder 支持多个关键词、`ANY` / `ALL`、消息类型、起始时间、页码和页大小。
- 官方限定：最多 20 个关键词，每个最多 200 个字符；默认每页 10 条，最大每页 100 条；分页只覆盖前 1000 个匹配结果。
- 关键词按字面文本匹配，忽略大小写；`%`、`_`、`[` 不作为通配符。
- 非 ASCII 字符的大小写和重音匹配受数据库排序规则影响。例如 MySQL / MariaDB 默认排序规则可能让 `cafe` 匹配 `café`，PostgreSQL 可能不同。中文项目必须对实际数据库做检索验收。
- `JdbcSessionRepository` 在 SQL 中执行搜索；未实现专用搜索的 Repository 会读取会话日志并在内存匹配，因此大型会话需关注存储实现和性能。

### 3. 检索对象有明确限制

- 搜索覆盖完整日志，包括已经被压缩边界覆盖的消息。
- 只搜索消息的文本，不搜索其他事件类型。
- 工具结果的数据不在消息文本里，因此不会被召回。
- 不搜索合成事件，避免从摘要里重复召回已经存在于原始日志中的信息。
- 每次检索只读一个会话；跨会话长期记忆不是该能力的职责。

### 4. `conversation_search` 让模型按需召回

- `SessionRecallTools.builder(sessionService).build()` 提供 `conversation_search` 工具。
- 模型可传入逗号分隔的关键词、`any` / `all` 匹配方式和从 0 开始的页码。
- 工具返回一页 JSON 结果，包含时间、消息类型和文本；一页满时返回 `nextPage`。
- Builder 的 `pageSize(n)` 默认 10；`maxTextLength(n)` 默认 1000，超长消息只返回首个关键词附近的片段，防止一次召回把压缩节省的上下文重新塞满。
- 搜索覆盖当前轮次，因此用户刚发出的提问也可能出现在结果中。Prompt 或业务逻辑不应假设结果全是“过去的消息”。

### 5. 会话 ID 必须进入 ToolContext

- Advisor 参数不会自动传给工具。默认情况下，同一个 `sessionId` 需要分别传给 `SessionAdvisors.session(sessionId)` 和 `toolContext(...)`。
- 若没有 ToolContext，而模型决定调用需要 ToolContext 的工具，请求会抛出 `IllegalArgumentException`。
- 若有 ToolContext 但缺少会话 ID，召回工具不会猜测默认会话，而是告诉模型搜索不可用。
- 可通过 `SessionAdvisors.builder(sessionService).sessionIdInToolContext(true)` 自动放入会话 ID，但该能力默认关闭。

### 6. 自动传播会话 ID 有安全边界

- ToolContext 会被本次调用中的所有 ToolContext 工具看到，不只 `conversation_search`。
- Spring AI 会把 ToolContext 条目转换为 MCP 工具调用元数据，因此会话 ID 可能被发送给远程 MCP 服务器。
- 若不希望外发，需要定义 `ToolContextToMcpMetaConverter`，在转换时移除 `SessionRecallTools.SESSION_ID_CONTEXT_KEY`。
- 会话 ID 是检索范围，不是授权凭据。应用仍必须先根据当前登录主体校验其是否有权访问该会话，不能接受用户任意传入一个会话 ID 后直接检索。

## 适用与不适用场景

### 适用

- 长会话经过窗口压缩后，用户追问早期提到的订单号、偏好或决策理由。
- 希望模型仅在需要时检索旧消息，避免每轮都发送全部历史。
- 需要可解释的字面关键词检索，并希望结果严格限制在当前会话。
- 业务代码需要主动查找某个会话中出现过的关键字，而不是把检索权完全交给模型。

### 不适用

- 跨会话用户画像、长期偏好或组织知识检索；这应由独立长期记忆或 RAG 系统承担。
- 需要语义近似检索，例如用户说“退款”但历史只写“退回款项”；`conversation_search` 是关键词包含匹配，不是向量搜索。
- 需要召回工具返回的大型结构化结果；工具结果数据不在消息文本搜索范围内，应保存业务引用或制品 URI。
- 把会话 ID 当作权限凭据的系统；必须先完成主体与会话的归属校验。

## 建议的 Spring Boot / Spring AI 示例

### 示例一：业务代码主动查询

```java
EventQuery query = EventQuery.builder()
    .keywords("发票", "退款")
    .matchMode(EventQuery.MatchMode.ALL)
    .since(Instant.now().minus(7, ChronoUnit.DAYS))
    .page(0)
    .pageSize(20)
    .build();

List<SessionEvent> events = sessionService.searchEvents(sessionId, query);
```

文章应解释：查询前先校验当前用户对 `sessionId` 的访问权；不要为了演示而添加默认会话或越权兜底。

### 示例二：把召回工具接入 ChatClient

```java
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

String reply = chatClient.prompt()
    .user(userMessage)
    .advisors(SessionAdvisors.session(sessionId))
    .toolContext(Map.of(SessionRecallTools.SESSION_ID_CONTEXT_KEY, sessionId))
    .call()
    .content();
```

建议采用显式逐调用传递，便于文章讲清楚数据流，也避免所有工具无意收到会话 ID。

### 示例三：过滤发往 MCP 的 ToolContext 元数据

```java
@Bean
ToolContextToMcpMetaConverter toolContextToMcpMetaConverter() {
    ToolContextToMcpMetaConverter defaults = ToolContextToMcpMetaConverter.defaultConverter();
    return toolContext -> {
        Map<String, Object> metadata = new HashMap<>(defaults.convert(toolContext));
        metadata.remove(SessionRecallTools.SESSION_ID_CONTEXT_KEY);
        return metadata;
    };
}
```

文章应强调：这是明确的数据边界控制，不是异常兜底；远程 MCP 不需要会话 ID 时就不应收到它。

## 建议文章结构

1. 背景：压缩解决上下文成本，却让早期细节离开活动视图。
2. 核心概念：完整日志、活动视图、召回三者关系。
3. 适用与不适用场景。
4. 业务代码使用 `searchEvents`。
5. `conversation_search` 工具接入 `ChatClient`。
6. 会话 ID、ToolContext 与 MCP 元数据传播。
7. 常见坑：误以为是语义搜索、误搜跨会话、工具结果搜不到、分页失控、数据库排序规则差异、当前轮次重复命中。
8. 实践建议：先授权、缩小结果页、限制片段长度、记录召回指标、用中文数据做数据库验收。
9. 总结。

## 主要官方资料

1. [Spring AI 2.1.0 Recall 官方文档](https://docs.spring.io/spring-ai/reference/api/session/recall.html)
2. [Spring AI 2.1.0 ChatClient Integration 官方文档](https://docs.spring.io/spring-ai/reference/api/session/chat-client.html)
3. [Spring AI Session API 官方文档](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/memory/session/index.html)
4. [Spring AI Session Concepts 官方文档](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/memory/session/concepts.html)
5. [Spring AI Memory 官方文档](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/memory/index.html)
6. [Spring AI 2.1 升级说明](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/upgrading/spring-ai-2-1.html)
7. [Spring AI 2.1.0 官方 Releases](https://github.com/spring-projects/spring-ai/releases/tag/v2.1.0)
8. [SessionRecallTools 2.1.0 Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/session/tool/SessionRecallTools.html)
9. [EventQuery Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/session/EventQuery.html)

## 写作时需要避免的错误

- 不要把召回描述成向量检索或语义搜索。
- 不要说压缩删除了原始事件；它只改变活动视图。
- 不要宣称召回能搜索工具结果、所有事件或其他会话。
- 不要把会话 ID 写成授权凭据，也不要提供默认共享会话作为兜底。
- 不要省略 Spring AI 2.1 / Spring Boot 4.2 的版本前提。
- 不要直接复制 Snapshot 文档中尚未进入 2.1.0 的接口；核心示例以稳定版 Recall 文档为准。
