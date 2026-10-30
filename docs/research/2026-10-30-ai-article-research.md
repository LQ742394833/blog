# 2026-10-30 AI 技术文章调研

## 推荐选题

**推荐标题：**《Spring AI 2.1 Message Parts 入门：别把推理、工具调用和多模态内容压成一个字符串》

**推荐文件名：**`spring-ai-message-parts-for-beginners.md`

**目标读者：**具备 Java / Spring Boot 基础，但对模型消息内部结构、推理模型、流式聚合和工具调用历史不熟悉的开发者。

**选题价值：**Spring AI 2.1 为 `AssistantMessage`、`UserMessage` 和 `ToolResponseMessage` 引入有序 `MessagePart` 列表。文本、推理、工具调用、工具结果、媒体和暂未建模的供应商内容不再只能被压扁到少数旧字段中。这个变化直接影响对话持久化、工具循环恢复、流式响应聚合、多模态输入和跨模型转发，适合用 Java 示例解释“为什么只保存 `getText()` 不够”。

## 排重结论

近期文章已经覆盖会话 Token 压缩、累计 Usage、结构化输出校验、工具结果契约、Agent 事件流、多模态 RAG 和 MCP 无会话架构，但尚未系统介绍 Spring AI 2.1 的 `MessagePart` 消息模型。

本文应围绕“完整保留并按顺序回放一个模型回合”展开，不要扩写成通用的多模态 RAG、前端 SSE 协议或会话压缩文章。

## 版本边界

- Spring AI 官方 GitHub Releases 显示，当前 2.1 分支已发布 `2.1.0-RC1`，它仍是预发布版本；稳定版为 `2.0.2`。
- `MessagePart` API 的 `Since` 标记为 `2.1.0`。生产项目若仍使用 2.0.x，不能直接复制本文 API。
- 2.1 正式版前 API 仍可能调整。文章必须明确示例针对 2.1.0-RC1 / 2.1 文档，不把它写成 2.0.2 已有能力。

来源：

1. [Spring AI 官方 Releases](https://github.com/spring-projects/spring-ai/releases)
2. [Spring AI 2.1 Upgrade Notes](https://docs.spring.io/spring-ai/reference/2.1/upgrade-notes.html)
3. [MessagePart Javadoc](https://docs.spring.io/spring-ai/docs/2.1.x/api/org/springframework/ai/chat/messages/part/MessagePart.html)

## 已核验的关键事实

### 1. 消息内容变成有序类型列表

`AssistantMessage`、`UserMessage` 和 `ToolResponseMessage` 的内容可通过 `getParts()` 读取为有序列表。官方列出的部件类型包括：

| 类型 | 含义 |
| --- | --- |
| `TextPart` | 一段文本 |
| `ReasoningPart` | 推理文本、摘要、脱敏标志以及可选的供应商负载 |
| `ToolCallPart` | 助手发起的工具调用 |
| `ToolResultPart` | 工具返回结果，可包含不止文本的内容部件 |
| `MediaPart` | 图片、音频、视频或文档等媒体 |
| `UnknownPart` | 当前 Spring AI 尚未建模、但需要保留并回放的供应商内容 |

部件的顺序有业务意义。例如“推理 → 工具调用 → 文本 → 第二次工具调用”在内存往返和再次发给供应商后应保持原顺序。

来源：

- [Spring AI 2.1 Chat Model API：Message Parts](https://docs.spring.io/spring-ai/reference/2.1/api/chatmodel.html)
- [MessagePart Javadoc](https://docs.spring.io/spring-ai/docs/2.1.x/api/org/springframework/ai/chat/messages/part/MessagePart.html)

### 2. 旧访问器只是有序部件的视图

- `getText()` 连接消息中的 `TextPart`；
- `getMedia()` 选择 `MediaPart`；
- `AssistantMessage.getToolCalls()` 选择完整的 `ToolCallPart`；
- `AssistantMessage.getReasoning()` 选择 `ReasoningPart`。

因此，旧代码继续读取最终文本通常可以工作，但只保存 `getText()` 会丢失推理、工具调用、媒体、部件顺序和供应商专有负载。文章要区分“展示最终文本”和“持久化可恢复消息”这两个目标。

来源：

- [Spring AI 2.1 Upgrade Notes：Ordered MessagePart Content](https://docs.spring.io/spring-ai/reference/2.1/upgrade-notes.html)
- [AssistantMessage Javadoc](https://docs.spring.io/spring-ai/docs/2.1.0-M1/api/org/springframework/ai/chat/messages/AssistantMessage.html)

### 3. `OpaquePayload` 需要原样回放

`MessagePart.payload()` 可携带供应商拥有的数据，例如 thinking signature 或 encrypted reasoning。Javadoc 明确指出，这类负载必须原样发回产生它的同一供应商，Spring AI 不应解释其内容。

工程上不能把 payload 当作普通推理文本展示，也不能在跨供应商转发时假定另一供应商能理解它。日志和审计中也不应默认输出原始 payload。

来源：

- [MessagePart Javadoc：payload](https://docs.spring.io/spring-ai/docs/2.1.x/api/org/springframework/ai/chat/messages/part/MessagePart.html)
- [Spring AI 2.1 OpenAI Responses API：Message Parts](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/api/chat/openai-responses-chat.html)

### 4. `UnknownPart` 是前向兼容容器，不等于可忽略垃圾

`UnknownPart` 保存当前框架版本尚未建模的供应商块，并允许在回到同一供应商时原样重放。Javadoc 还说明，反序列化遇到当前版本不认识的 `type` 时会得到 `UnknownPart`，而不是直接失败。

业务代码可以不理解它，但持久化层不能因为“不认识”就删除。否则升级框架、恢复工具回合或继续供应商侧流程时可能丢失必要上下文。

来源：

- [MessagePart Javadoc](https://docs.spring.io/spring-ai/docs/2.1.x/api/org/springframework/ai/chat/messages/part/MessagePart.html)
- [Spring AI 2.1 Chat Model API](https://docs.spring.io/spring-ai/reference/2.1/api/chatmodel.html)

### 5. 流式响应必须聚合部件，而不是手工拼完整消息

2.1 的流式分片携带带索引的 partial parts 和响应 ID，`MessageAggregator` 负责重建完整部件。只订阅 `getText()` 的旧代码仍能接收文本增量；推理增量则位于 `ReasoningPart`。

官方说明默认情况下工具调用仍会缓冲后一次性作为完整调用到达，partial parts 本身不是工具调用，因此不应在分片阶段执行工具。若应用需要保存可恢复消息，应使用框架聚合后的完整消息，而不是把每个分片仅按字符串连接后自行伪造 `AssistantMessage`。

来源：

- [Spring AI 2.1 Upgrade Notes：Streaming Contract for Parts](https://docs.spring.io/spring-ai/reference/2.1/upgrade-notes.html)

### 6. 不同模型适配器已经使用部件表达推理和专有内容

官方 Upgrade Notes 给出多种适配关系：

- Anthropic 的 thinking / redacted thinking 会成为带供应商负载的 `ReasoningPart`，尚未建模的 server tool use 等内容成为 `UnknownPart`；
- Google GenAI 的 thoughts、文本、函数调用、媒体和其他服务器侧内容会映射为相应部件；
- OpenAI Chat Completions 的 reasoning、content、tool call 和音频会映射为相应部件；
- Bedrock Converse 的签名或脱敏 reasoning 会保存在 `ReasoningPart`；
- Mistral 的引用或图片块可能保存在 `UnknownPart`。

文章可以用这些事实说明统一抽象的价值，但不要声称所有供应商都支持完全相同的部件或跨供应商无损转换。

来源：

- [Spring AI 2.1 Upgrade Notes](https://docs.spring.io/spring-ai/reference/2.1/upgrade-notes.html)

## 适用场景与不适用场景

### 适用场景

- 需要持久化并恢复包含工具调用、推理或媒体的完整会话；
- 使用推理模型，并且供应商要求后续请求回放 reasoning signature / encrypted reasoning；
- 流式调用后仍要继续工具循环或下一轮对话；
- 需要按原顺序审计“推理摘要、工具调用、文本、媒体”等不同事件；
- 需要在框架升级后保留当前版本不认识的供应商内容。

### 不适用场景

- 只把最终回答文本展示给用户，且不会恢复、重放或审计完整模型回合；此时继续使用 `content()` / `getText()` 更简单；
- 希望把模型内部推理全文直接展示给终端用户；`ReasoningPart` 不代表供应商允许展示完整思维链，应用应优先使用供应商提供的可展示摘要并遵守产品政策；
- 希望借 `MessagePart` 自动实现跨供应商无损迁移；opaque payload 与 unknown content 通常绑定原供应商。

## Java / Spring AI 落地提示

### 读取完整部件

正式文章可使用 Java 17 的模式匹配遍历 `AssistantMessage.getParts()`，分别处理文本、推理摘要、工具调用和未知部件。代码必须避免记录 `OpaquePayload` 原文。

示意骨架：

```java
/**
 * 将助手消息转换为可审计事件，同时保留原始消息用于后续回放。
 *
 * @param message Spring AI 返回的完整助手消息
 */
public void inspectMessageParts(AssistantMessage message) {
    for (MessagePart part : message.getParts()) {
        if (part instanceof TextPart textPart) {
            // MAIN：文本可用于用户展示，但不能代替完整消息持久化。
            auditText(textPart.text());
        } else if (part instanceof ReasoningPart reasoningPart) {
            // MAIN：只记录允许展示的摘要，不输出供应商私有 payload。
            auditReasoningSummary(reasoningPart.summary());
        } else if (part instanceof ToolCallPart toolCallPart) {
            auditToolCall(toolCallPart.toolCall().name());
        } else if (part instanceof UnknownPart unknownPart) {
            auditUnknownKind(unknownPart.kind());
        }
    }
}
```

正式写作前需依据项目实际采用的 2.1.0-RC1 Javadoc 再核对各 record/accessor 的确切方法名，避免混用 M1、RC1 与 SNAPSHOT API。

### 持久化原则

1. 持久化完整 `Message` / `MessagePart` 结构，不只存拼接文本；
2. 保持部件原顺序、属性和 payload；
3. 对 payload、推理与媒体设置更严格的日志脱敏和访问控制；
4. 恢复时优先交给同一供应商适配器回放；
5. 用真实工具回合做序列化往返测试，校验部件类型、顺序和 payload 没有丢失；
6. 若仓储实现不支持完整部件，应尽早失败或明确限制功能，不要静默降级为纯文本。

## 常见坑

1. **把 `getText()` 当完整消息。** 它只是文本部件视图，无法恢复工具调用和供应商负载。
2. **用自定义 DTO 只保存 content、role。** 这会让下一轮模型请求缺少 reasoning signature、工具 ID 或媒体。
3. **调整部件顺序。** 排序、按类型分组再拼接会改变供应商原始语义。
4. **把 `UnknownPart` 丢弃。** 当前代码不理解不代表后续回放不需要。
5. **把 payload 打进日志。** 供应商私有或加密内容不应默认暴露。
6. **流式阶段提前执行 partial tool part。** 官方契约说明 partial parts 不是完整工具调用。
7. **把 2.1 示例复制到 2.0.x。** API 版本不匹配会编译失败。
8. **宣称跨模型无损。** 不同供应商的 payload 和 unknown content 可能无法互认。

## 建议文章结构

1. 背景：为什么 `role + content` 已不足以描述现代模型消息；
2. 小白概念：一条消息、一个部件、一个完整回合之间的关系；
3. 六种 `MessagePart` 及有序语义；
4. 适用与不适用场景；
5. 版本说明：2.1.0-RC1 预发布边界；
6. Java 示例：读取部件并分别展示/审计；
7. 持久化与恢复：完整结构、顺序、属性和 payload；
8. 流式聚合与工具调用边界；
9. 常见坑与测试清单；
10. 实践建议、总结和参考资料。

## 不应写成确定结论的内容

- 不能宣称 Spring AI 2.1 已稳定发布；当前核验版本为 2.1.0-RC1。
- 不能宣称 `ReasoningPart` 必然包含可向用户展示的完整推理；供应商可能只给摘要、签名、加密内容或脱敏块。
- 不能宣称所有持久化仓储已支持完整 Message Parts；应基于实际仓储实现和往返测试确认。
- 不能宣称 `UnknownPart` 可以跨供应商解释；它主要用于保存并回放当前框架未建模的供应商块。
- 不能宣称只要使用 `MessagePart` 就自动安全；应用仍需控制日志、数据保留、授权与供应商数据边界。

## 主要官方资料

1. [Spring AI 2.1 Chat Model API：Message Parts](https://docs.spring.io/spring-ai/reference/2.1/api/chatmodel.html)
2. [Spring AI 2.1 Upgrade Notes](https://docs.spring.io/spring-ai/reference/2.1/upgrade-notes.html)
3. [MessagePart Javadoc](https://docs.spring.io/spring-ai/docs/2.1.x/api/org/springframework/ai/chat/messages/part/MessagePart.html)
4. [AssistantMessage Javadoc](https://docs.spring.io/spring-ai/docs/2.1.0-M1/api/org/springframework/ai/chat/messages/AssistantMessage.html)
5. [Spring AI 2.1 OpenAI Responses API](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/api/chat/openai-responses-chat.html)
6. [Spring AI 2.1 DeepSeek Chat](https://docs.spring.io/spring-ai/reference/2.1/api/chat/deepseek-chat.html)
7. [Spring AI 官方 Releases](https://github.com/spring-projects/spring-ai/releases)
