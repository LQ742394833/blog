# AI Agent 证据链与引用完整性调研

> 调研时间：2026-11-17
> 调研目标：为 Java / Spring Boot AI Agent 设计一套可验证的“结论—证据—来源”链路，避免引用与实际工具结果脱节、引用失效和来源不可追溯。
> 资料范围：OpenAI、Model Context Protocol、Spring AI 官方文档。本文将“官方事实”和“工程推导”明确分开。

## 1. 问题边界

面向生产环境的 Agent，“回答末尾列出几个链接”还不等于引用可靠。至少要区分四件事：

1. **来源发现**：Agent 或检索工具访问过哪些网页、文件或 MCP 资源。
2. **证据快照**：Agent 当时实际看到了哪段内容，而不是来源现在展示的内容。
3. **结论绑定**：回答中的哪句话由哪份证据支持。
4. **展示引用**：把来源标题、链接和引用范围呈现给用户。

如果只保留来源 URL，会遇到页面变化、文件被替换、同一 URL 返回不同租户内容等问题；如果只保留检索片段，又无法让用户回到权威原文；如果让模型自由拼接引用编号，还可能出现“链接真实，但并不支持前一句话”的引用错配。

## 2. 官方资料确认的事实

### 2.1 OpenAI Web Search：输出文本带有可定位的 URL 引用标注

**官方事实：** OpenAI Web Search 文档说明，使用 Web Search 的 Responses API 输出包含 `web_search_call` 与消息项；消息文本的 `annotations` 中包含 `url_citation`。该对象给出来源 URL、标题以及引用在模型输出文本中的起止字符位置。官方还要求：当界面展示来自 Web Search 的信息时，应把行内引用显示为醒目、可点击的链接。

这意味着应用不需要让模型额外生成 `[1]`、`[2]` 文本，再用正则猜测引用落点。应优先读取 API 返回的结构化标注，并在原始文本未被改写前完成引用渲染。

**官方事实：** Web Search 的 `sources` 字段与行内引用用途不同：行内引用只包含最相关的引用，而 `sources` 可以返回模型形成回答时查阅的完整 URL 列表，数量通常更多。

**工程推导：** “查阅过”不能等同于“支持了某条结论”。因此 `sources` 适合作为运行审计和来源清单，`url_citation` 才适合建立回答片段到来源的展示关系；两者不应混为一张参考资料列表。

来源：

- [OpenAI Web Search：Output and citations](https://developers.openai.com/api/docs/guides/tools-web-search#output-and-citations)
- [OpenAI Web Search：Sources](https://developers.openai.com/api/docs/guides/tools-web-search#sources)

### 2.2 OpenAI File Search：文件引用与实际检索结果需要分别请求和保存

**官方事实：** OpenAI File Search 的响应文本可以携带 `file_citation` 标注，标注包含 `file_id`、文件名以及引用在输出中的位置。

**官方事实：** File Search 默认不会把检索结果本身放入响应；如果应用需要取得实际命中的检索内容，需要在创建 Response 时通过 `include: ["file_search_call.results"]` 明确请求。

**工程推导：** 只保存 `file_citation` 能说明“模型引用了哪个文件”，但不足以在审计时复现“当时命中了哪段文本”。需要可追溯能力时，应同时保存文件标识、文件版本或摘要、检索结果片段、最终输出标注。若文件允许覆盖，还要在应用侧增加不可变版本号或内容摘要。

来源：

- [OpenAI File Search：File citation 示例](https://developers.openai.com/api/docs/guides/tools-file-search)
- [OpenAI File Search：Include search results in the response](https://developers.openai.com/api/docs/guides/tools-file-search#include-search-results-in-the-response)

### 2.3 MCP Resources：资源有稳定 URI 和更新时间提示，但协议不替应用证明结论

**官方事实：** MCP Resources 是由应用控制的上下文，资源使用 URI 唯一标识。客户端可通过 `resources/list` 发现资源，通过 `resources/read` 读取资源内容。资源可以是文本或二进制数据。

**官方事实：** 资源、资源模板和内容块可以携带可选 annotations，包括目标受众 `audience`、优先级 `priority` 和 ISO 8601 格式的 `lastModified`。这些字段是客户端决定如何展示或纳入上下文的提示。

**官方事实：** MCP 工具结果可以返回 `resource_link`，用 URI 指向可由客户端后续读取或订阅的资源；工具结果还可以返回 `structuredContent`。如果工具声明了 `outputSchema`，服务端必须返回符合该 Schema 的结构化结果，客户端应进行校验。

**工程推导：** URI、标题、`lastModified` 和 `resource_link` 解决了“证据在哪里”的问题，但没有定义“回答中的第几句话由资源的哪一段支持”。MCP 核心协议也没有替应用生成内容哈希或不可变版本。因此，若资源内容可变化，应用仍需保存读取时的版本、ETag、业务版本或 SHA-256 摘要，并建立自己的结论绑定记录。

来源：

- [MCP 2025-11-25 Resources](https://modelcontextprotocol.io/specification/2025-11-25/server/resources)
- [MCP 2025-11-25 Tools：Resource Links](https://modelcontextprotocol.io/specification/2025-11-25/server/tools#resource-links)
- [MCP 2025-11-25 Tools：Structured Content 与 Output Schema](https://modelcontextprotocol.io/specification/2025-11-25/server/tools#structured-content)

### 2.4 Spring AI：应用拥有工具执行权，可扩展结果转换和循环记录

**官方事实：** Spring AI 2.0.2 文档强调，模型只提出工具调用请求和参数，真正执行工具并返回结果的是应用。`ChatClient` 会注册 `ToolCallingAdvisor` 驱动工具循环，其他 Advisor 可以通过顺序与循环组合。

**官方事实：** 工具返回对象最终通过 `ToolCallResultConverter` 转换为模型消费的字符串；默认转换器使用 Jackson。应用可以为工具配置自定义转换器。

**官方事实：** Spring AI 为工具调用提供 `spring.ai.tool` 观察记录，可记录工具名称、执行耗时和 Trace 上下文。工具参数与结果可能包含敏感数据，默认不导出；Prompt 和 Completion 同样默认不记录。

**工程推导：** Spring AI 提供了采集和扩展入口，但“证据账本”不应只依赖 Trace：采样、保留周期和敏感字段策略都可能让 Trace 不完整。更稳妥的做法是在工具执行边界写入业务级证据记录，只把 `evidenceId`、来源类型和摘要等低敏元数据放入 Trace。

来源：

- [Spring AI 2.0.2 Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI 2.0.2 Observability](https://docs.spring.io/spring-ai/reference/observability/)

## 3. 推荐的工程模型

以下内容是基于上述官方能力做出的应用侧设计，并非 OpenAI、MCP 或 Spring AI 规定的标准数据模型。

### 3.1 三层对象

| 对象 | 解决的问题 | 建议关键字段 |
| --- | --- | --- |
| `EvidenceSnapshot` | Agent 当时实际看到了什么 | `evidenceId`、`sourceType`、`sourceUri`、`sourceVersion`、`capturedAt`、`contentDigest`、`excerpt` |
| `ClaimBinding` | 哪条结论由哪些证据支持 | `claimId`、`answerStart`、`answerEnd`、`evidenceIds`、`bindingType` |
| `CitationView` | 用户如何查看来源 | `title`、`displayUri`、`location`、`retrievedAt`、`status` |

其中：

- `EvidenceSnapshot` 是审计事实，应尽量不可变。
- `ClaimBinding` 只接受服务端已登记的 `evidenceId`，不能接受模型自由生成的 URL。
- `CitationView` 是展示投影，可以隐藏内部 URI、替换成授权下载地址，但不能反向修改证据记录。

### 3.2 推荐执行链路

1. 工具执行器读取网页、文件或 MCP 资源。
2. 应用先保存证据快照或最小可验证摘要，计算 `contentDigest`。
3. 发送给模型的工具结果只包含必要正文和服务端生成的 `evidenceId`。
4. 模型输出结论时引用 `evidenceId`；对于 OpenAI 内置检索，应用解析官方 `url_citation` / `file_citation` 标注。
5. 服务端验证所有引用是否来自本次 Run 的证据集合，检查文本位置是否合法。
6. 通过后生成最终引用视图；失败时不伪造引用，明确标记为“无可验证证据”或要求重新检索。

### 3.3 Java 数据契约示意

```java
/**
 * Agent 本次运行读取到的不可变证据快照。
 * 该对象记录读取时事实，不代表来源在未来仍保持相同内容。
 */
public record EvidenceSnapshot(
        String evidenceId,
        EvidenceSourceType sourceType,
        String sourceUri,
        String sourceVersion,
        Instant capturedAt,
        String contentDigest,
        String excerpt) {
}

/**
 * 最终回答片段与证据快照之间的绑定关系。
 * answerStart 和 answerEnd 必须基于未经过二次改写的最终回答文本。
 */
public record ClaimBinding(
        String claimId,
        int answerStart,
        int answerEnd,
        List<String> evidenceIds) {
}
```

### 3.4 工具结果契约示意

工具不要只返回自然语言。建议返回服务端生成的结构化结果，再由 `ToolCallResultConverter` 序列化给模型：

```json
{
  "evidenceId": "ev_01J...",
  "sourceType": "MCP_RESOURCE",
  "sourceUri": "policy://travel/2026-09",
  "sourceVersion": "2026-09",
  "capturedAt": "2026-11-17T02:10:00Z",
  "contentDigest": "sha256:...",
  "excerpt": "单笔差旅报销超过 5000 元需要部门负责人审批。"
}
```

这里的 `sourceUri` 和 `sourceVersion` 由工具执行器根据可信响应填写，不能让模型从 Prompt 中自行构造。

## 4. 校验规则

### 4.1 发布前必须通过的确定性校验

1. `evidenceId` 必须属于当前 Run，禁止跨租户、跨会话引用。
2. `answerStart`、`answerEnd` 必须落在最终文本边界内，且对应非空片段。
3. 来源必须存在于证据账本，不能仅存在于模型生成的“参考资料”文本中。
4. 需要强审计的来源必须有 `contentDigest` 或不可变业务版本。
5. 涉及金额、日期、权限、状态等关键事实时，至少绑定一份直接证据；搜索结果标题或摘要不能自动当作原文证据。
6. 若最终回答被翻译、润色或脱敏，必须重新计算字符位置或改用稳定的 `claimId`，不能沿用旧偏移量。

### 4.2 不能由确定性校验完全解决的问题

“某段证据是否真的支持某条结论”仍包含语义判断。可采用规则、专用评估模型或人工复核，但不应把评估结果包装成密码学证明。对于财务、医疗、法律和高风险操作，引用完整性只能辅助核验，不能替代领域审批。

## 5. 常见误区

### 误区一：来源 URL 真实，所以结论就真实

URL 真实只证明来源存在，不证明来源支持当前表述。需要保留实际命中片段并做结论绑定。

### 误区二：让模型在 Markdown 中自己生成脚注

模型可能重复编号、引用未检索来源或在后续润色后把脚注移到错误位置。优先使用 API 结构化 annotations；自建工具则只允许引用服务端签发的 `evidenceId`。

### 误区三：把完整工具结果全部写进 Trace

Spring AI 默认不导出敏感内容是合理的安全边界。证据正文应进入受控存储，Trace 只记录 ID、摘要和执行关系。

### 误区四：`lastModified` 等于不可变版本

MCP 的 `lastModified` 是提示字段；它不等同于内容哈希，也不保证服务端不会在时间不变时替换内容。强审计场景仍需应用侧摘要或版本。

### 误区五：参考资料越多越可信

完整 sources 清单适合审计，但用户界面的行内引用应只展示真正支撑相邻结论的来源。把所有查阅过的链接堆在文末会掩盖引用错配。

## 6. 适用与不适用场景

### 适用

- 企业知识库问答，需要回答能够回溯到制度文件版本。
- 研究型 Agent，需要展示网页来源并保留当时检索轨迹。
- 合规、客服、运维 Agent，需要审计某个建议基于哪些数据。
- Multi-Agent 汇总，需要区分子 Agent 的结论和原始证据。

### 不适用或需要简化

- 纯创意写作，不要求事实性来源。
- 只执行确定性工具动作且直接返回业务结果，不经过模型重写；此时操作审计比文本引用更重要。
- 无权长期保存源内容的外部资料；只能保留允许存储的元数据、摘要或内容哈希，并遵守来源许可和数据保留规则。

## 7. 后续文章可采用的主线

建议文章以“企业制度问答 Agent 给出了真实链接，却引用错了制度版本”为场景：

1. 先解释来源、证据、结论、引用的区别。
2. 展示只有 Markdown 脚注时的失败案例。
3. 介绍 OpenAI annotations、MCP Resource Link 与 Spring AI 工具边界各自解决什么、没有解决什么。
4. 用 `EvidenceSnapshot + ClaimBinding + CitationView` 建立应用侧证据账本。
5. 给出 Spring Boot 保存证据、校验 `evidenceId`、渲染引用的代码骨架。
6. 强调网页变化、文件覆盖、字符偏移失效、敏感内容进入 Trace 等常见坑。

## 8. 结论

引用完整性不是 Prompt 技巧，而是应用层的数据完整性问题。官方平台已经提供 URL / 文件引用标注、资源 URI、结构化工具结果和工具循环扩展点，但它们不会自动替应用完成不可变证据保存、结论绑定和跨租户授权。生产级实现应把“模型生成文本”与“服务端证据账本”分离：模型可以选择和组织证据，应用负责签发证据 ID、验证绑定、控制展示和保留审计事实。
