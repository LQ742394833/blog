# 2026-10-28 AI 技术文章一手资料调研

## 推荐主题

**推荐标题：Spring AI 2.1 会话压缩入门：按完整轮次和 Token 预算裁剪上下文，别截断工具调用链**

建议将文章定位为“新能力预览 + 稳定版迁移判断”，而不是泛泛重写上下文窗口或 Token 成本：

- 以 Spring AI 2.0.2 的 `MessageWindowChatMemory.maxMessages(...)` 为基线，解释“按消息条数保留”为什么不等于“按模型上下文预算治理”。
- 重点介绍 Spring AI 2.1.0-RC1 新增的 Session Memory、完整轮次边界、`TokenCountTrigger` 和 `WindowCompactionStrategy.tokenBudget(...)`。
- 明确区分“模型上下文窗口”“期望输出上限”“会话历史预算”“RAG / 工具定义 / 工具结果预算”。文章不应暗示设置 `maxTokens` 或 `maxCompletionTokens` 后，框架会自动把所有输入裁到可接受范围。
- 把 2.1 API 标成预览能力：截至 2026-10-28，Spring AI 官方将 2.0.2 列为稳定版，2.1.0-RC1 列为 Preview。

这个主题比单纯的“模型上下文窗口与截断/预算边界”更具体，也更有时效性：读者可以理解为什么不能按字符或消息条数随意截断，并能看到 Spring AI 官方正在形成的会话压缩模型。

## 去重依据

已检查 `docs/articles/` 文件名、`docs/articles/index.md` 以及近期文章标题和提纲。项目已有以下相邻主题：

| 已有文章 | 已覆盖内容 | 本文应避免重复、改为新增的内容 |
| --- | --- | --- |
| `spring-ai-token-budgeting-for-beginners.md` | Token 预算概念、历史/RAG/工具结果分层、有限窗口、Advisor 治理 | 不再泛讲成本与分层预算；改讲 2.0 与 2.1 的具体会话截断语义和 API |
| `ai-agent-context-compaction-for-java-beginners.md` | 通用上下文压缩、摘要、证据与校验 | 不再重复通用压缩原则；改讲 Session Event Log、active view、compaction boundary 与完整轮次 |
| `spring-ai-long-context-vs-rag-for-beginners.md` | 长上下文与 RAG 的选型 | 不讨论“直塞还是检索”的宏观选型；聚焦一次模型请求如何守住窗口边界 |
| `ai-agent-input-budget-for-java-beginners.md` | 单条用户输入的字符、Token 与语义处置 | 不重复入口校验；聚焦组装后的完整 Prompt 与会话历史 |
| `spring-ai-tool-call-limits-error-boundary-for-beginners.md` | 工具调用次数与错误边界 | 只引用其调用循环背景；新增“压缩不能切断一次工具轮次”的会话一致性问题 |

近期文章主要集中在结构化输出自纠错、Agent 状态迁移、MCP 无会话架构、MCP 客户端生命周期、父子分块检索等方向，没有专门介绍 Spring AI 2.1 Session Memory 的 Token 预算压缩与完整轮次边界，因此主题不重复。

## 关键事实及逐条来源

### 1. 截至 2026-10-28，稳定版与预览版边界必须明确

- Spring AI 官方版本页把 **2.0.2** 列为 Stable，把 **2.1.0-RC1** 列为 Preview；2.1 文档首页也明确提示该版本仍在开发中，稳定使用应选择 2.0.2。
  - 来源：[Spring AI 官方项目版本页](https://docs.spring.io/spring-ai/reference/spring-projects.html)
  - 来源：[Spring AI 2.1 官方文档首页](https://docs.spring.io/spring-ai/reference/2.1/index.html)
- 官方 GitHub Release 将 2.1.0-RC1 标记为 Pre-release，并列出“新增 Session Memory：带完整轮次感知压缩的事件日志”和“弃用 ChatMemory，转向 Session Memory”等变更。
  - 来源：[Spring AI 官方 GitHub Releases](https://github.com/spring-projects/spring-ai/releases)

**写作结论：** 示例可以展示 2.1.0-RC1 API，但正文必须持续标注“预览版”；不能写成 2.0.2 已经具备 Session API，也不能承诺 2.1 GA 的包名、默认值和行为必然不变。

### 2. Spring AI 2.0.2 的消息窗口是“消息条数窗口”，不是 Token 窗口

- `MessageWindowChatMemory` 通过 `maxMessages(int)` 限制消息数量，默认值为 20；系统消息会被特殊保留。
  - 来源：[Spring AI Chat Memory 官方文档](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
  - 来源：[Spring AI 官方仓库 MessageWindowChatMemory 源码](https://github.com/spring-projects/spring-ai/blob/main/spring-ai-model/src/main/java/org/springframework/ai/chat/memory/MessageWindowChatMemory.java)
- 官方文档说明，当前实现会在需要淘汰时按完整 turn 前移切点，避免保留一段缺少起始用户消息的半截轮次；如果一个完整轮次本身就超过窗口，非系统消息可能全部被淘汰。
  - 来源：[Spring AI Chat Memory 官方文档](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)

**写作结论：** `maxMessages(20)` 不能推导出“最多使用多少 Token”。20 条短消息和 20 条超长工具结果对上下文窗口的压力完全不同。

### 3. 2.1 Session Memory 用事件日志保存事实，用 active view 控制模型看到的上下文

- Session Memory 将会话保存为追加式事件日志；压缩不会改写或删除原日志，而是追加一个 compaction boundary，之后通过 active view 决定哪些事件继续发送给模型。
  - 来源：[Spring AI Session Memory 官方文档](https://docs.spring.io/spring-ai/reference/2.1/api/session.html)
  - 来源：[Spring AI Session Concepts 官方文档](https://docs.spring.io/spring-ai/reference/2.1/api/session/concepts.html)
- Session 的压缩以完整 turn 为边界。官方定义的一次 turn 从用户消息开始，包含后续模型回复、工具调用和工具结果，直到下一个用户消息；目的之一是避免模型看到“有工具结果却没有对应工具调用”等不完整历史。
  - 来源：[Spring AI Session Memory 官方文档](https://docs.spring.io/spring-ai/reference/2.1/api/session.html)
  - 来源：[SessionTurnAdvisor 2.1.0-RC1 官方 Javadoc](https://docs.spring.io/spring-ai/docs/2.1.x/api/org/springframework/ai/session/advisor/SessionTurnAdvisor.html)

**写作结论：** 文章应强调“存储事实”和“本次请求视图”是两层：压缩 active view 不等于删除审计历史。

### 4. 2.1 同时提供触发阈值与保留策略，二者不能混为一谈

- `TokenCountTrigger.builder().threshold(4000)` 表示何时触发压缩；`WindowCompactionStrategy.builder().tokenBudget(4000).build()` 表示压缩后保留多少估算 Token。一个负责“什么时候做”，另一个负责“做完保留什么”。
  - 来源：[Spring AI Compaction 官方文档](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/api/session/compaction.html)
- 官方还提供 `TurnCountTrigger`、`lastEvents(...)`、`lastTurns(...)` 等选择。Token 预算窗口会从预算中扣除被固定保留的系统消息，再为最近的完整轮次分配剩余空间。
  - 来源：[Spring AI Compaction 官方文档](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/api/session/compaction.html)
  - 来源：[Spring AI System Messages 官方文档](https://docs.spring.io/spring-ai/reference/2.1/api/session/system-messages.html)

**写作结论：** 不要把阈值设到模型硬上限才开始压缩。应提前预留当前用户输入、系统提示、RAG 文档、工具定义、工具结果、输出以及估算误差的空间。

### 5. Token 计数是估算，不应包装成供应商账单级精确值

- Spring AI 提供 `TokenCountEstimator` 和基于 JTokkit 的 `JTokkitTokenCountEstimator`；2.1 的 `TokenCountTrigger` 默认使用 JTokkit 估算，也允许注入自定义估算器。
  - 来源：[Spring AI Tokenizer 2.0.x 官方 API](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/tokenizer/package-summary.html)
  - 来源：[Spring AI Compaction 官方文档](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/api/session/compaction.html)
- Spring AI 在向量库批处理文档时同样采用“估算 + 预留比例”的思路；官方 `TokenCountBatchingStrategy` 默认预留 10% 缓冲，并允许自定义估算器。这可以作为“为什么预算要留安全边际”的官方佐证，但它是 Embedding 批处理 API，不能直接描述成 Chat 上下文自动裁剪器。
  - 来源：[Spring AI Vector Databases / Batching Strategy 官方文档](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)

**写作结论：** 示例中应使用“估算 Token”“安全边际”等措辞。不同模型的分词、消息封装、多模态输入和工具 Schema 开销可能不同，不能把本地估算当成服务端最终计量。

### 6. 输出 Token 参数只约束生成，不负责自动治理完整输入

- Spring AI 的通用 `ChatOptions#getMaxTokens()` 是聊天模型的可移植选项之一；模型供应商还可能提供专有选项。
  - 来源：[Spring AI Chat Model API 官方文档](https://docs.spring.io/spring-ai/reference/api/chatmodel.html)
- 对 OpenAI 集成，官方文档说明 `maxTokens` 用于非推理模型；`maxCompletionTokens` 用于推理模型并包含可见输出和推理 Token；两者互斥。文档同时指出输入与生成 Token 总和受模型上下文长度限制。
  - 来源：[Spring AI OpenAI Chat 官方文档](https://docs.spring.io/spring-ai/reference/api/chat/openai-chat.html)

**写作结论：** 不要写“设置 `maxCompletionTokens` 就不会超过上下文窗口”。正确预算关系应表达为：模型窗口需要同时容纳最终组装输入与生成空间，而本地还需额外预留协议和估算误差。

### 7. Session Advisors 在工具循环内外承担不同职责

- `SessionMemoryAdvisor` 在每一次模型调用时装配 active view；`SessionTurnAdvisor` 位于工具调用循环外，把一次用户请求到最终回复视为完整 turn，并在 turn 结束后触发压缩。
  - 来源：[Spring AI ChatClient Session Integration 官方文档](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/api/session/chat-client.html)
  - 来源：[SessionAdvisors 2.1.0-RC1 官方 Javadoc](https://docs.spring.io/spring-ai/docs/2.1.x/api/org/springframework/ai/session/advisor/SessionAdvisors.html)
- `SessionAdvisors` 用于成对构建这两个 Advisor；官方文档明确说明只使用 Turn Advisor 不会保存会话，Memory Advisor 单独使用则没有压缩。
  - 来源：[SessionTurnAdvisor 2.1.0-RC1 官方 Javadoc](https://docs.spring.io/spring-ai/docs/2.1.x/api/org/springframework/ai/session/advisor/SessionTurnAdvisor.html)

**写作结论：** 示例优先使用 `SessionAdvisors.builder(sessionService)`，不要让初学者自行拼装顺序后误把一次模型 round 当成一次业务 turn。

## 可用的 Java / Spring AI 示例 API

### 示例 A：稳定版 2.0.2 的消息条数窗口基线

```java
@Bean
ChatMemory chatMemory(ChatMemoryRepository chatMemoryRepository) {
    return MessageWindowChatMemory.builder()
        .chatMemoryRepository(chatMemoryRepository)
        .maxMessages(20)
        .build();
}

@Bean
ChatClient chatClient(ChatModel chatModel, ChatMemory chatMemory) {
    return ChatClient.builder(chatModel)
        .defaultAdvisors(MessageChatMemoryAdvisor.builder(chatMemory).build())
        .build();
}
```

适合用于文章中的“现状基线”。必须紧接着说明：这里限制的是消息条数，不是 Token；`MessageChatMemoryAdvisor` 在 2.1 文档中已标记为弃用方向，但在稳定版 2.0.2 仍是可用方案。

调用时显式传会话 ID：

```java
String answer = chatClient.prompt()
    .user(question)
    .advisors(advisor -> advisor.param(ChatMemory.CONVERSATION_ID, conversationId))
    .call()
    .content();
```

来源：[Spring AI Chat Memory 官方文档](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)

### 示例 B：2.1.0-RC1 的完整轮次 + Token 预算压缩

```java
@Bean
ChatClient chatClient(ChatModel chatModel, SessionService sessionService) {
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
```

```java
String answer = chatClient.prompt()
    .user(question)
    .advisors(SessionAdvisors.session(sessionId))
    .call()
    .content();
```

示例数字只能作为教学占位值，不能直接复制到生产。真实阈值必须根据目标模型窗口、系统提示、RAG、工具 Schema、当前输入、期望输出和安全边际反推。

来源：[Spring AI Session Memory 官方文档](https://docs.spring.io/spring-ai/reference/2.1/api/session.html)、[Spring AI Compaction 官方文档](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/api/session/compaction.html)

### 示例 C：把输出预留与会话预算分开

```java
String answer = chatClient.prompt()
    .user(question)
    .options(OpenAiChatOptions.builder()
        .maxCompletionTokens(1_000))
    .advisors(SessionAdvisors.session(sessionId))
    .call()
    .content();
```

该写法来自 2.1 ChatClient 对“传入 options builder”的 API 形态。文章应提醒：

- 推理模型与非推理模型的 OpenAI 输出参数不同，`maxTokens` 与 `maxCompletionTokens` 互斥。
- 这只设置输出上限，不会自动把 Session、RAG 或工具描述裁到模型窗口内。
- 若文章最终以 2.0.2 编译验证，应先按 2.0.2 的 `ChatClient.options(...)` 签名调整，不要把 2.1 RC 示例声称为稳定版代码。

来源：[Spring AI OpenAI Chat 官方文档](https://docs.spring.io/spring-ai/reference/api/chat/openai-chat.html)、[Spring AI 2.1 Upgrade Notes](https://docs.spring.io/spring-ai/reference/2.1/upgrade-notes.html)

## 版本不确定性与写作边界

1. **2.1.0-RC1 不是稳定版。** Session 模块、包名、Builder 方法、Starter 名称、默认压缩行为在 GA 前仍可能变化。正式文章应在发布日期再次核对官方 2.1 文档和 Release。
2. **`ChatMemory` 的弃用范围属于 2.1 预览线。** 不应把它写成 2.0.2 已删除或立即不可用；更稳妥的表述是“2.1 RC1 已开始转向 Session Memory，迁移时先评估”。
3. **官方参考页存在版本路径差异。** `reference/api/...` 当前稳定页与 `reference/2.1/...`、`reference/2.1-SNAPSHOT/...` 可能展示不同 API。文章引用时要在链接文字中标注版本，不能混用后省略版本说明。
4. **Token 估算不等于供应商精确计量。** JTokkit 适合做预算近似，但工具 Schema、多模态内容、供应商消息封装和新模型分词方式可能造成偏差。生产配置必须保留安全边际，并通过响应 Usage 与超限错误回测。
5. **模型窗口数值会变化。** 本主题不建议硬编码某个 OpenAI、Anthropic 或其他模型的具体窗口大小；若正式文章需要举例，应在发布当天查询对应供应商官方模型页，并写明模型标识与核对日期。
6. **一个完整 turn 也可能超过窗口。** 完整轮次边界能避免结构破坏，但不能让超大工具结果自动变小。文章必须给出“工具结果先裁剪/分页/结构化摘要”“单次用户输入前置拒绝或分片”等边界，而不是宣称 Session compaction 可以解决所有超限。
7. **压缩发生在 turn 结束后。** `SessionTurnAdvisor` 在一次调用完成后触发压缩，因此必须给即将到来的下一轮留出余量；不能等请求已经超过供应商硬限制后再依赖事后压缩恢复。

## 建议文章提纲

### 一、背景：为什么 `maxMessages(20)` 仍然可能撞上上下文窗口

- 20 条短问答与 20 条工具重结果不是同一种负载。
- 一次请求中共同占用窗口的内容：系统提示、会话、当前输入、RAG、工具定义、工具结果、生成空间。
- 输出上限与输入治理是两件事。

### 二、小白先理解四个边界

1. 模型上下文窗口：输入与输出共享的总容量边界。
2. 输出预算：本次最多希望生成多少 Token。
3. active view：本次真正发送给模型的会话视图。
4. 持久化事件日志：可审计事实，不应为了缩短 Prompt 而直接删除。

### 三、为什么不能随便从消息列表中间截断

- 用户问题与助手回答必须保持完整轮次。
- 工具调用和工具结果必须成对保留。
- 系统消息的固定成本要先从预算中扣除。
- 单个超大轮次不能靠“保留完整轮次”自动解决。

### 四、2.0.2 基线：MessageWindowChatMemory 能做什么、不能做什么

- `maxMessages` 与默认 20 条消息。
- 完整轮次淘汰语义。
- 为什么消息条数仍不等于 Token 预算。
- 适合继续使用 2.0.2 的场景。

### 五、2.1.0-RC1 新方案：Session Memory 与压缩边界

- append-only event log 与 active view。
- `SessionMemoryAdvisor` 和 `SessionTurnAdvisor` 的分工。
- `TokenCountTrigger` 与 `WindowCompactionStrategy.tokenBudget(...)`。
- 触发阈值大于保留预算的原因：为下一轮恢复安全空间。

### 六、Spring Boot 工程落地示例

- 2.0.2 的消息窗口配置。
- 2.1 RC1 的 Session Advisors 配置。
- 请求级输出上限配置。
- 一张预算表：固定成本、当前输入、RAG、工具、输出、安全边际。

### 七、适用场景与不适用场景

**适用：** 长会话、工具调用较多、多实例服务、需要保留审计历史但限制模型视图的应用。

**不适用或不能单独解决：** 单次输入本身超大、超大附件、多模态容量估算、工具一次返回巨量数据、必须逐字保留全部历史的法律/审计展示场景。

### 八、常见坑

1. 把 `maxCompletionTokens` 当成完整上下文上限。
2. 用字符数代替 Token 预算且不留余量。
3. 只裁会话历史，不统计 RAG 与工具 Schema。
4. 在工具调用与工具结果之间截断。
5. 把 active view 压缩误解为删除事件日志。
6. 把 2.1 RC API 当作稳定生产承诺。
7. 压缩阈值贴着模型硬上限，导致下一轮仍然超限。

### 九、实践建议

- 稳定生产优先使用 2.0.2，并在应用层做完整 Prompt 预算与明确超限处置。
- 评估 2.1 Session Memory 时建立独立实验分支，锁定 RC 版本并做编译测试。
- 预算至少区分固定、动态输入、检索、工具、输出和安全边际六部分。
- 记录供应商返回的 prompt/completion/total usage，用真实流量校准本地估算。
- 对超大工具结果采用分页、字段投影或业务摘要；不要静默截断关键事实。

### 十、总结

- 上下文窗口不是“聊天记录条数”。
- 安全截断的最小单位是完整业务轮次，而不是任意消息或字符。
- Session Memory 的价值是分离事实日志与模型视图；Token 预算压缩只是其中一项能力。
- 2.1.0-RC1 值得学习和试验，但截至 2026-10-28 仍需按预览能力对待。

## 一手参考资料清单

1. [Spring AI 官方版本页](https://docs.spring.io/spring-ai/reference/spring-projects.html)
2. [Spring AI 2.1 官方文档首页](https://docs.spring.io/spring-ai/reference/2.1/index.html)
3. [Spring AI 官方 GitHub Releases](https://github.com/spring-projects/spring-ai/releases)
4. [Spring AI Chat Memory 官方文档](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
5. [MessageWindowChatMemory 官方源码](https://github.com/spring-projects/spring-ai/blob/main/spring-ai-model/src/main/java/org/springframework/ai/chat/memory/MessageWindowChatMemory.java)
6. [Spring AI Session Memory 官方文档](https://docs.spring.io/spring-ai/reference/2.1/api/session.html)
7. [Spring AI Session Concepts 官方文档](https://docs.spring.io/spring-ai/reference/2.1/api/session/concepts.html)
8. [Spring AI Compaction 官方文档](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/api/session/compaction.html)
9. [Spring AI Session ChatClient Integration 官方文档](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/api/session/chat-client.html)
10. [Spring AI System Messages 官方文档](https://docs.spring.io/spring-ai/reference/2.1/api/session/system-messages.html)
11. [SessionTurnAdvisor 2.1.0-RC1 官方 Javadoc](https://docs.spring.io/spring-ai/docs/2.1.x/api/org/springframework/ai/session/advisor/SessionTurnAdvisor.html)
12. [SessionAdvisors 2.1.0-RC1 官方 Javadoc](https://docs.spring.io/spring-ai/docs/2.1.x/api/org/springframework/ai/session/advisor/SessionAdvisors.html)
13. [Spring AI Tokenizer 官方 API](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/tokenizer/package-summary.html)
14. [Spring AI Chat Model API 官方文档](https://docs.spring.io/spring-ai/reference/api/chatmodel.html)
15. [Spring AI OpenAI Chat 官方文档](https://docs.spring.io/spring-ai/reference/api/chat/openai-chat.html)
16. [Spring AI Vector Database Batching Strategy 官方文档](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
17. [Spring AI 2.1 Upgrade Notes](https://docs.spring.io/spring-ai/reference/2.1/upgrade-notes.html)
