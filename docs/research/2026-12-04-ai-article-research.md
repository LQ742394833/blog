# 2026-12-04 AI 技术文章调研：Spring AI 2.1 结束原因治理

## 推荐主题

**《Spring AI 2.1 模型结束原因入门：拿到文本不等于生成完整，先识别截断、拒答与工具调用》**

推荐文件名：`spring-ai-finish-reason-governance-for-beginners.md`

这个主题与现有文章不重复。仓库已经覆盖结构化输出、工具调用、内容审核、流式输出和 Token 预算，但尚未系统讲解“模型为什么停止生成”，也没有覆盖 Spring AI 2.1 新增的跨供应商 `FinishReasonCategory`。它适合 Java / Spring Boot 初学者，因为能够从一个常见误区切入：HTTP 200、字符串非空、JSON 能解析，都不能单独证明模型已经完整完成任务。

## 一手资料核验结果

### 1. Spring AI 2.1.0 已正式发布

- Spring 官方于 2026-11-20 宣布 Spring AI 2.1.0 GA，并说明该版本基于 Spring Boot 4.2。
- 官方特别提醒：2.1.0 的里程碑版和 RC 版不包含 GA 中列出的安全修复，实际项目应使用 GA，而不是继续停留在预发布版本。
- 来源：
  - https://spring.io/blog/2026/11/20/spring-ai-2-1-0-GA-available-now/
  - https://docs.spring.io/spring-ai/reference/upgrade-notes/upgrading-to-2.1.html

### 2. Spring AI 2.1 新增跨供应商结束原因分类

Spring AI 2.1.0 的 `FinishReasonCategory` 把供应商各自的结束原因归一为六类：

| 分类 | 官方语义 | 典型原始值 |
| --- | --- | --- |
| `COMPLETED` | 模型自行完成生成 | `stop`、`end_turn`、`STOP`、`stop_sequence` |
| `TRUNCATED` | 因长度或 Token 上限被截断 | `length`、`max_tokens`、`MAX_TOKENS`、`context_window_exceeded` |
| `TOOL_CALL` | 模型请求调用工具 | `tool_calls`、`tool_use`、`TOOL_CALLS` |
| `FILTERED` | 被安全策略过滤或模型拒答 | `content_filter`、`SAFETY`、`refusal`、`PROHIBITED_CONTENT` |
| `OTHER` | 供应商返回了非空但未知的原因 | 未识别的新值 |
| `UNSPECIFIED` | 供应商没有提供结束原因 | `null` 或空字符串 |

重要边界：`OTHER` 与 `UNSPECIFIED` 都不能当作成功。官方 Javadoc 明确指出，未知非空值不会被重新分类为 `COMPLETED`。

来源：

- https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/chat/metadata/FinishReasonCategory.html
- https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/chatclient/responses.html#_finish_reason_categories
- https://github.com/spring-projects/spring-ai/issues/5146

### 3. API 落点在每个 Generation 的元数据上

`ChatResponse` 可以包含多个 `Generation`。结束原因属于单个生成结果的 `ChatGenerationMetadata`，而不是只看整个响应的 Token 使用量。官方 API 提供：

- `chatResponse.getResult().getMetadata().getFinishReason()`：供应商原始结束原因；
- `chatResponse.getResult().getMetadata().getFinishReasonCategory()`：Spring AI 2.1 的归一分类；
- `chatResponse.hasFinishReasonCategory(...)`：判断任一 generation 是否命中某个分类；
- `ChatResponseMetadata` 主要承载请求 ID、模型、用量和限流信息，不应与单个 generation 的结束原因混淆。

来源：

- https://docs.spring.io/spring-ai/reference/api/chatmodel.html
- https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/chat/model/ChatResponse.html
- https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/chat/metadata/ChatGenerationMetadata.html
- https://docs.spring.io/spring-ai/reference/api/usage-handling.html

### 4. 供应商原始结束原因不能直接跨模型硬编码

Spring AI 官方文档解释了为什么只比较字符串不可靠：

- OpenAI 的拒答可能存在独立字段，而原始 finish reason 仍是普通 `stop`；Spring AI 模型适配器会把这种情况归入 `FILTERED`。
- Gemini 和 Ollama 在工具调用时可能报告普通 stop；适配器结合完整响应将其归入 `TOOL_CALL`。
- 流式响应的结束状态不能简单等同于“最后一个 chunk 的原始原因”，因为供应商可能把拒答或工具调用信息分散在多个 chunk 中。`ChatClient` / advisor 使用的聚合流程会重建完整响应。

因此文章应推荐优先按 `FinishReasonCategory` 做业务分支，同时把 raw finish reason 作为诊断字段记录，而不是把 `stop`、`length` 等供应商字符串散落在业务代码里。

来源：

- https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/chatclient/responses.html#_finish_reason_categories
- https://docs.spring.io/spring-ai/reference/api/chatmodel.html

### 5. OpenAI 官方要求显式处理不完整与拒答

OpenAI Structured Outputs 官方指南明确说明，即使使用结构化输出，达到最大 Token 限制、发生拒答或被内容过滤时，响应仍可能不完整；应用必须在解析/使用结构化对象前处理这些边界。该指南示例也要求检查 `finish_reason == "length"`、拒答字段和 `content_filter`。

OpenAI reasoning 指南还说明：达到上下文窗口或 `max_output_tokens` 时，Responses API 可能返回 `status: incomplete`，原因是 `max_output_tokens`；甚至可能已经消耗输入与推理 Token，却没有可见文本。

来源：

- https://developers.openai.com/api/docs/guides/structured-outputs
- https://developers.openai.com/api/docs/guides/reasoning#allocating-space-for-reasoning

## 建议的文章核心结构

1. 背景：为什么 HTTP 200、文本非空和 JSON 可解析都不等于业务完成。
2. 小白概念：区分传输成功、生成结束原因、结构校验和业务验收。
3. 六类结束原因：说明每类含义和允许的业务动作。
4. 适用场景：长报告、结构化输出、RAG 答案、工具调用、多供应商路由。
5. 不适用场景：不要把结束原因当作事实正确性、内容质量或权限校验结果。
6. Spring Boot 落地：先保留 `ChatResponse`，再分类处理，最后才返回业务 DTO。
7. 流式边界：展示片段可以实时推送，但只有聚合完成并检查结束原因后，才能发布“已完成”事件。
8. 常见坑：只读 `.content()`、把 `TOOL_CALL` 当异常、对 `OTHER`/`UNSPECIFIED` 默认放行、截断后盲目重试、把拒答缓存成普通答案。
9. 实践建议：记录模型、请求 ID、分类、原始值、Token 用量；按分类统计指标；只对明确幂等且有预算的场景重试。

## Java 代码落地线索

建议示例以 Spring AI 2.1.0 为基线，不使用假想 API：

```java
ChatResponse response = chatClient.prompt()
        .user(question)
        .call()
        .chatResponse();

Generation generation = Objects.requireNonNull(response.getResult(), "模型未返回生成结果");
ChatGenerationMetadata metadata = generation.getMetadata();
FinishReasonCategory category = metadata.getFinishReasonCategory();

switch (category) {
    case COMPLETED -> publishAnswer(generation.getOutput().getText());
    case TOOL_CALL -> throw new IllegalStateException("工具调用应交由工具循环处理");
    case TRUNCATED -> throw new IllegalStateException("模型输出被截断：" + metadata.getFinishReason());
    case FILTERED -> throw new IllegalStateException("模型输出被安全策略阻断");
    case OTHER, UNSPECIFIED -> throw new IllegalStateException("无法确认模型是否完整结束：" + metadata.getFinishReason());
}
```

文章中需要解释：

- `Objects.requireNonNull` 不是为了静默兜底，而是让违反“必须有 generation”业务前提的情况立即失败；
- `TOOL_CALL` 在手写 `ChatModel` 调用边界中通常是下一轮工作，不等同于回答完成；若使用 `ChatClient` 的自动工具循环，最终响应的处理位置会不同；
- 示例中的异常可在真实项目中映射为明确业务状态，如 `COMPLETED`、`TRUNCATED`、`FILTERED`、`UNKNOWN`，但不要返回伪造答案；
- 对多 generation 请求应遍历 `getResults()`，不能只检查第一个结果。

## 可写入文章的工程决策表

| 分类 | 是否可直接发布答案 | 推荐动作 |
| --- | --- | --- |
| `COMPLETED` | 仍需通过结构/业务校验后才可发布 | 继续校验并完成业务验收 |
| `TRUNCATED` | 否 | 标记不完整；评估增大预算、缩短输入或分段生成 |
| `TOOL_CALL` | 否 | 进入受控工具执行循环，完成后再次调用模型 |
| `FILTERED` | 否 | 返回清晰拒答状态，不把它当普通空答案重试 |
| `OTHER` | 否 | 记录原始值，升级适配规则或人工分析 |
| `UNSPECIFIED` | 否 | 按未知状态处理，检查供应商/适配器能力 |

## 需要明确的版本与不确定性

- `FinishReasonCategory` 的 Javadoc 标注 `Since: 2.1.0`，不能把示例直接写成适用于 Spring AI 2.0.x。
- Spring AI 2.1.0 需要 Spring Boot 4.2；仍在 Boot 3.x / Spring AI 2.0.x 的项目可以读取 raw finish reason，但不能直接使用这套 2.1 API。
- 不同供应商、不同模型和 API 模式返回的原始原因仍会变化；归一分类减少业务耦合，但不能替代供应商升级测试。
- OpenAI Responses API 的 `status: incomplete` 与 Chat Completions 的 `finish_reason` 不是完全相同的数据模型。文章可用它证明“不完整输出必须显式处理”，但不要把两个字段写成同一个 API。
- 结束原因只回答“为什么停止”，不回答内容是否正确、有依据、符合业务规则；仍需结合 Schema 校验、RAG 证据门禁、评测或人工审批。

## 最主要参考资料

1. Spring AI 2.1.0 GA 官方公告：https://spring.io/blog/2026/11/20/spring-ai-2-1-0-GA-available-now/
2. Spring AI FinishReasonCategory Javadoc：https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/chat/metadata/FinishReasonCategory.html
3. Spring AI ChatClient Responses 与 Finish Reason Categories：https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/chatclient/responses.html
4. Spring AI Chat Model API：https://docs.spring.io/spring-ai/reference/api/chatmodel.html
5. Spring AI ChatResponse Javadoc：https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/chat/model/ChatResponse.html
6. OpenAI Structured Outputs 官方指南：https://developers.openai.com/api/docs/guides/structured-outputs
7. OpenAI Reasoning 官方指南：https://developers.openai.com/api/docs/guides/reasoning
