# 2026-10-29 AI 技术文章调研

## 最终选题调整

初步调研的“Spring AI 2.1 工具调用人工确认”与站内既有《Spring AI 工具审批入门》主题接近，因此本次发布改为《Spring AI 多步调用成本计量入门：别只记录 Agent 最后一次模型请求》。最终文章重点使用 Spring AI 2.1 官方 Usage 文档，核验了以下事实：

- 工具调用循环等多步流程的最终标准 `Usage` 是各次模型调用的累计值；
- `UsageCalculator` 会合并标准 Token 与统一的缓存读写指标；
- 多个响应聚合后，供应商特有的 `nativeUsage` 无法可靠合并，因此返回 `null`；
- Spring AI 2.1.0-RC1 仍是预发布版，稳定版为 2.0.2。

最终主要资料：

1. [Spring AI 2.1 Usage Handling](https://docs.spring.io/spring-ai/reference/2.1/api/usage-handling.html)
2. [Spring AI 2.1 Tool Calling](https://docs.spring.io/spring-ai/reference/2.1/api/tools.html)
3. [Spring AI 2.1 Getting Started](https://docs.spring.io/spring-ai/reference/2.1/getting-started.html)
4. [Spring AI 官方 Releases](https://github.com/spring-projects/spring-ai/releases)

## 备选主题调研：Spring AI 2.1 工具调用人工确认

## 推荐选题

**推荐标题：**《Spring AI 2.1 工具调用人工确认入门：让转账、发信和删文件先停下来》

**推荐文件名：**`spring-ai-tool-call-confirmation-for-beginners.md`

**目标读者：**具备 Java / Spring Boot 基础，但对 Agent 工具调用、人工审批和 Spring AI 2.1 新 API 不熟悉的开发者。

**选题价值：**Spring AI 2.1.0-RC1 新增了 Tool Call Confirmation。它让自动工具调用循环在高风险动作真正执行前暂停，由应用展示参数并收集允许或拒绝决定，再恢复后续模型对话。该主题既新，又能落到 Spring Boot 的订单、邮件、文件和资金类业务中。

## 与现有文章的差异

仓库已有文章涉及高风险工具预演、审批有效期、暂停恢复、工具调用上限与错误边界，但尚未介绍 Spring AI 2.1 原生 Tool Call Confirmation API。

本文应严格限定在以下主线：

1. `requiresConfirmation` 如何标记工具；
2. `ToolCallConfirmationPolicy` 如何按工具名或参数决定是否暂停；
3. 如何识别暂停响应并持久化不可篡改的原始响应；
4. 如何为同一批次中的每个工具调用提供 `allow` 或 `deny` 决策；
5. 如何用 `ToolCallingManager.executeToolCalls(...)` 恢复并继续对话；
6. 如何处理重放、审批人鉴权、超时放弃和并行工具调用。

不要把文章扩写成通用审批系统设计，也不要重复讲完整的工具调用基础或暂停恢复状态机。

## 已核验的关键事实

### 1. 版本边界

- Spring AI 官方 2.1 文档明确标注当前版本为 **2.1.0-RC1**，仍在开发中，不属于稳定版；官方建议生产项目优先使用最新稳定版 **2.0.2**。
- GitHub 官方 Release 将 “Add tool call confirmation to tool calling” 列为 2.1.0-RC1 的新特性。
- 因此文章必须把示例标注为 2.1.0-RC1 / 2.1 预览能力，不能暗示稳定版 2.0.2 已提供相同 API；API 在正式版前仍可能变化。

来源：

- [Spring AI 2.1 Getting Started](https://docs.spring.io/spring-ai/reference/2.1/getting-started.html)
- [Spring AI GitHub Releases](https://github.com/spring-projects/spring-ai/releases)

### 2. 暂停语义是“整批先不执行”

- 默认策略会检查工具元数据中的 `requiresConfirmation`。
- 当模型一次返回多个工具调用，只要其中任意一个需要确认，这一批回复中的工具调用都不会先执行；应用必须先对整个回复作出决策。
- `ToolCallingManager` 在执行前检查确认策略；需要确认时抛出 `ToolCallConfirmationRequiredException`，`ToolCallingAdvisor` 捕获后把带工具调用的模型响应交还应用，并在响应元数据中给出等待决策的调用键。
- 框架暂停期间不保存状态。暂停只是一个普通响应，恢复是一个新的普通请求；应用负责保存继续对话所需的数据。

来源：

- [Spring AI Tool Call Confirmation](https://docs.spring.io/spring-ai/reference/2.1/api/tools/tool-call-confirmation.html)
- [Spring AI ToolCallingAdvisor](https://docs.spring.io/spring-ai/reference/2.1/api/tools/tool-calling-advisor.html)

### 3. 标记与策略

- 声明式工具可使用 `@Tool(..., requiresConfirmation = true)`。
- 编程式工具可通过 `ToolMetadata.builder().requiresConfirmation(true).build()` 设置。
- 默认策略是 `ToolCallConfirmationPolicy.fromToolMetadata()`。
- `ToolCallConfirmationPolicy.forTools(...)` 可按模型看到的工具名指定确认，适合无法修改注解的 MCP 工具。
- 策略是函数式接口，因此能读取工具名、参数和元数据，实现“转账金额大于阈值才审批”等规则。
- Spring Boot 自动配置会以逻辑 `or` 合并工具元数据、`spring.ai.tools.confirmation.tools` 和所有 `ToolCallConfirmationPolicy` Bean；这些 Bean 只能增加需要确认的调用，不能移除元数据声明。
- `spring.ai.tools.confirmation.enabled` 默认是 `true`；设为 `false` 只是不再遵守 `requiresConfirmation` 标记，工具名配置和策略 Bean 仍会生效。

来源：

- [Spring AI Tool Call Confirmation](https://docs.spring.io/spring-ai/reference/2.1/api/tools/tool-call-confirmation.html)

### 4. 不能只读取 `content()`

- 暂停回复仍是普通 `ChatResponse`，助手消息中包含工具调用。
- 应用应通过 `.chatResponse()` 或 `.chatClientResponse()` 获取完整响应，再用 `ToolCallDecisions.awaitingDecision(response)` 判断是否暂停。
- `.content()` 往往得到空文本，看不出循环已经暂停；流式 `.content()` 也可能只是结束。
- 流式场景需要检查最后一个 `ChatResponse` 分片；聚合后的响应不会保留等待决策键。

来源：

- [Spring AI Tool Call Confirmation：Recognizing a Paused Reply](https://docs.spring.io/spring-ai/reference/2.1/api/tools/tool-call-confirmation.html#_recognizing_a_paused_reply)

### 5. 调用键与完整决策

- 决策通常使用模型返回的工具调用 ID 作为键。
- 如果供应商不返回 ID，或同一回复中 ID 重复，Spring AI 使用位置键 `#0`、`#1` 等兜底。
- `ToolCallDecisions.toolCallKeys(message)` 能按工具调用原始顺序生成键。
- 恢复时，决策必须覆盖暂停回复中的每个工具调用，包括原本不需要确认的调用；决策不能引用回复中不存在的调用。
- 允许执行的工具必须仍由恢复请求的 Prompt 显式携带；恢复不会按名称从全局解析器兜底查找工具。
- `allow(key)` 执行工具；`deny(key)` 或 `deny(key, message)` 不执行工具，而是把拒绝消息作为工具结果交给模型继续响应。

来源：

- [Spring AI Tool Call Confirmation：Tool Call Keys 与 Decisions](https://docs.spring.io/spring-ai/reference/2.1/api/tools/tool-call-confirmation.html#_tool_call_keys)

### 6. 恢复执行与继续对话

- 应用使用同一个 `ToolCallingManager`，将原始 Prompt、暂停的 `ChatResponse` 和 `ToolCallDecisions` 传给 `executeToolCalls(...)`。
- 返回的 `ToolExecutionResult` 会提供包含暂停回复与工具结果的会话历史，应用随后把完整历史发送给 `ChatClient`，让模型生成最终答复。
- 如果恢复 Prompt 已经以暂停回复结尾，框架会保证历史中只保留一次该回复。
- `returnDirect` 只有在所有调用都允许且所有调用工具都设置 `returnDirect = true` 时才成立；只要有拒绝决策，结果就应再发送给模型。

来源：

- [Spring AI Tool Call Confirmation：Resuming the Conversation](https://docs.spring.io/spring-ai/reference/2.1/api/tools/tool-call-confirmation.html#_resuming_the_conversation)

### 7. 安全边界不由框架代办

官方文档明确指出框架不会替应用完成以下职责：

- 不鉴权审批人：应用必须判断当前用户是否有权批准该动作；
- 不防重放：同一决策执行两次会让工具再次执行，恢复接口必须幂等或记录暂停已处理；
- 不清洗拒绝消息：拒绝理由会作为工具结果进入模型上下文，应视为用户提供的模型输入；
- 不保证客户端传回的暂停响应可信：原始暂停响应必须来自服务端不可篡改存储，不能让客户端提交可编辑的工具名和参数；
- 不自动解决永久搁置：若审批一直不发生，后续新消息可能因为历史中存在无对应结果的工具调用而被模型供应商拒绝，应用需要先将旧暂停批次拒绝或关闭。

来源：

- [Spring AI Tool Call Confirmation：Security Considerations 与 Abandoned Pauses](https://docs.spring.io/spring-ai/reference/2.1/api/tools/tool-call-confirmation.html#_security_considerations)

## 建议的文章结构

1. 背景：为什么“模型决定调用”不等于“系统可以立即执行”；
2. 核心概念：工具调用循环、暂停回复、确认策略、调用键、恢复；
3. 适用场景与不适用场景；
4. 版本说明：2.1.0-RC1 预览能力，稳定版边界；
5. Spring Boot 示例：预订/发邮件工具的 `requiresConfirmation`；
6. 发起请求并识别暂停响应；
7. 服务端保存快照、展示参数、收集完整决策；
8. 使用 `ToolCallingManager` 恢复并继续模型对话；
9. 工程设计：审批记录、幂等键、权限、过期、并发；
10. 常见坑：只读 `content()`、只决定风险调用、信任客户端参数、重复恢复、暂停未关闭、误用 `enabled=false`；
11. 实践建议与总结；
12. 参考资料。

## 可用于正文的最小代码骨架

以下代码用于说明 API 关系，正式文章应根据 2.1.0-RC1 官方文档再次核对 import，并明确示例省略了持久化实现：

```java
/**
 * 机票预订工具，真正产生订单前必须由有权限的人员确认。
 */
class BookingTools {

    /**
     * 预订指定航班。
     *
     * @param flightNumber 航班号
     * @return 预订结果
     */
    @Tool(description = "预订指定航班", requiresConfirmation = true)
    String bookFlight(String flightNumber) {
        return bookingService.book(flightNumber);
    }
}
```

```java
ChatResponse pausedResponse = chatClient.prompt()
        .user("帮我预订明天的 VX205")
        .call()
        .chatResponse();

List<String> awaitingKeys = ToolCallDecisions.awaitingDecision(pausedResponse);
if (!awaitingKeys.isEmpty()) {
    // MAIN 将原始响应保存到服务端不可篡改的存储，再向前端展示工具名和参数。
}
```

```java
ToolCallDecisions decisions = ToolCallDecisions.of(
        ToolCallDecision.allow("call_1")
);

ToolExecutionResult executionResult = toolCallingManager.executeToolCalls(
        originalPrompt,
        pausedResponse,
        decisions
);

String finalAnswer = chatClient.prompt()
        .messages(executionResult.conversationHistory())
        .call()
        .content();
```

## 工程实现建议

- 服务端保存 `pauseId`、租户、会话、发起人、原始 Prompt、完整暂停响应、工具调用键、工具名、参数摘要、状态、过期时间与审批审计记录。
- 客户端只提交 `pauseId` 和逐调用的允许/拒绝意图；真正执行时从服务端快照恢复工具参数。
- 恢复接口使用 `pauseId + 决策版本` 或业务幂等键，状态只能从 `PENDING` 原子迁移到终态一次。
- 审批页面必须展示动作对象、关键参数、影响范围与过期时间，而不是只显示“模型请求调用某工具”。
- 一批并行调用要逐项展示并收集完整决策；不要只给需要审批的那一项生成决定。
- 审批过期或用户开始新问题时，先以明确拒绝消息关闭旧暂停批次，保证模型消息序列中的 tool call / tool result 配对完整。
- 生产项目若不能接受 RC API 变化，应继续采用应用层自定义审批循环，等待 Spring AI 2.1 正式版后再迁移。

## 不应写成确定结论的内容

- 不能宣称 Spring AI 2.1 已稳定发布；当前核验版本是 2.1.0-RC1。
- 不能宣称该机制自动提供审批 UI、审批人鉴权、持久化、过期管理或重放保护。
- 不能宣称 `requiresConfirmation` 能防止所有危险调用；它只是一项策略输入，真正安全仍依赖工具最小权限、服务端授权和幂等控制。
- 不能把拒绝理解为简单丢弃：拒绝会以工具结果形式回到模型，使模型有机会解释、追问或选择其他方案。

## 主要官方资料

1. [Spring AI 2.1 Tool Call Confirmation](https://docs.spring.io/spring-ai/reference/2.1/api/tools/tool-call-confirmation.html)
2. [Spring AI 2.1 Tool Calling](https://docs.spring.io/spring-ai/reference/2.1/api/tools.html)
3. [Spring AI 2.1 ToolCallingAdvisor](https://docs.spring.io/spring-ai/reference/2.1/api/tools/tool-calling-advisor.html)
4. [Spring AI 2.1 Getting Started](https://docs.spring.io/spring-ai/reference/2.1/getting-started.html)
5. [Spring AI GitHub Releases](https://github.com/spring-projects/spring-ai/releases)
