# AI Agent 大结果制品化研究笔记

> 调研时间：2026-11-13（Asia/Shanghai）
> 调研目标：说明报表、图片、大 JSON 等工具结果为什么不应直接进入模型上下文，并区分 A2A、MCP、Spring AI 与对象存储已经提供的能力，以及 Java 应用仍需自行实现的制品治理能力。

## 一、结论摘要

当 Agent 工具生成 PDF、Excel、图片、压缩包或数十 MB 的 JSON 时，稳妥的工程边界不是把全部字节序列化成工具消息，而是把结果拆成两个平面：

1. **模型平面**：只返回模型完成下一步推理所需的短摘要、结构化关键字段和一个不含长期凭据的制品标识；
2. **交付平面**：完整内容保存在应用控制的对象存储或文件服务中，由服务端按当前用户、租户与制品状态重新授权，再生成短期下载地址。

A2A 已把 `Message` 与任务交付物 `Artifact` 分开，并允许 Artifact 的 Part 使用 URL、原始字节或结构化数据；MCP 工具结果支持 `resource_link` 与嵌入资源；Spring AI 允许用自定义 `ToolCallResultConverter` 控制送回模型的字符串，也允许 `returnDirect` 绕过模型。但这些能力都不会自动替应用完成租户授权、不可变版本、摘要校验、恶意内容扫描、保留期或下载审计。

推荐应用维护稳定的 `artifactId` 和内部 `storageKey`，不要把预签名 URL 当成持久标识。工具返回给模型的最小契约可包含：`artifactId`、名称、媒体类型、字节数、内容摘要、状态、摘要说明和允许的后续动作。用户真正下载时再由受信任接口校验归属并即时签发短期 URL。

## 二、官方资料事实

### 1. A2A 将交互消息与任务产物明确分离

- A2A 最新规范说明，`Message` 用于发起任务、澄清、状态通知和任务交互；任务结果应使用与 `Task` 关联的 `Artifact` 返回，而不应把任务输出作为普通 Message 交付。该分离用于明确区分“通信”与“数据输出”。[A2A Specification：Messages and Artifacts](https://a2a-protocol.org/latest/specification/#messages-and-artifacts)
- A2A 的 `Artifact` 是任务输出，包含任务内唯一的 `artifactId`、可读名称、描述、一个或多个 `Part`、元数据及扩展 URI。`Part` 可承载文本、文件原始字节、文件 URL 或结构化数据，并可声明 `filename` 与 `mediaType`。[A2A v1.0 Specification：Artifact / Part](https://a2a-protocol.org/v1.0.0/specification/#417-artifact)
- A2A 支持通过 `TaskArtifactUpdateEvent` 增量传输 Artifact；事件可声明 `append` 和 `lastChunk`。这说明协议允许对产物分块交付，但协议本身没有要求所有实现都必须把大文件内联传输。[A2A v1.0 Specification：TaskArtifactUpdateEvent](https://a2a-protocol.org/v1.0.0/specification/#422-taskartifactupdateevent)
- A2A 的任务生命周期指南说明，终态 Task 不会重新启动；后续修改应创建同一 `contextId` 下的新 Task。Artifact 跨任务的版本关联由客户端管理，不属于 A2A 规范自动维护的能力。[A2A：Life of a Task](https://a2a-protocol.org/latest/topics/life-of-a-task/)

可以据此确认：A2A 提供“任务产物”的协议语义与传输结构，但没有替业务系统定义对象存储、ACL、校验和、病毒扫描、保留期限或下载审计策略。

### 2. MCP 工具结果可返回资源引用，而不必内联完整内容

- MCP 2025-11-25 Tools 规范允许工具结果的 `content` 同时包含文本、图片、音频、资源链接和嵌入资源；这些内容类型可带 audience、priority、lastModified 等 annotations。[MCP Tools 2025-11-25：Tool Result](https://modelcontextprotocol.io/specification/2025-11-25/server/tools#tool-result)
- 工具可以返回 `resource_link`，其中包含 URI、名称、描述和媒体类型，客户端可另行获取或订阅资源。规范同时明确：工具返回的资源链接不保证出现在 `resources/list` 结果中。[MCP Tools 2025-11-25：Resource Links](https://modelcontextprotocol.io/specification/2025-11-25/server/tools#resource-links)
- MCP 也允许把 Resource 直接嵌入工具结果；嵌入资源会在当前工具结果中携带文本或二进制内容。官方 Go SDK 文档建议：当客户端可能不需要完整内容时优先使用 `ResourceLink`，因为嵌入资源无论是否使用都会传输。[MCP Go SDK：Tool result content](https://go.sdk.modelcontextprotocol.io/server/#tool-result-content)
- MCP `structuredContent` 是服务端产生的工具结果数据，与“模型受 Schema 约束生成结构化输出”不是同一概念。若工具声明 `outputSchema`，服务端必须返回符合该 Schema 的 structured result，客户端应校验。[MCP Tools 2025-11-25：Structured Content / Output Schema](https://modelcontextprotocol.io/specification/2025-11-25/server/tools#structured-content)

可以据此确认：MCP 提供的是资源引用和嵌入内容的协议表达。URI 是否公开、如何鉴权、何时过期、是否允许模型直接读取，仍取决于服务器和客户端实现。

### 3. Spring AI 默认会把工具结果转换为字符串并送回模型

- Spring AI Tool Calling 的默认循环是：模型请求工具，`ToolCallingManager` 执行工具，把工具结果追加到会话历史，再把更新后的历史发送给模型，直到模型返回不含工具调用的响应。[Spring AI：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html#_the_tool_calling_loop)
- 工具结果由 `ToolCallResultConverter` 转成模型期望的 `String`；默认 `DefaultToolCallResultConverter` 使用 Jackson 序列化返回对象。应用可以通过 `@Tool(resultConverter = ...)` 或 `ToolMetadata` 配置自定义转换器。[Spring AI：Tool Calling / Result Conversion](https://docs.spring.io/spring-ai/reference/api/tools.html#_result_conversion)
- `returnDirect = true` 可让工具结果绕过模型，直接返回给调用方；若模型同一轮请求多个工具，只有所有被调用工具均启用 `returnDirect` 时才会生效。[Spring AI：Tool Calling / Return Direct](https://docs.spring.io/spring-ai/reference/api/tools.html#_return_direct)
- `ToolContext` 可把租户 ID、用户 ID 等非模型数据直接交给工具方法，而不暴露给模型。它适合承载可信执行上下文，但官方文档没有声称它会自动实施对象级授权。[Spring AI：Tool Calling / Tool Context](https://docs.spring.io/spring-ai/reference/api/tools.html#_tool_context)
- Spring AI 的工具调用参数和结果默认不会导出到观察 Span，因为它们可能包含敏感信息；显式启用 `spring.ai.tools.observations.include-content` 才会记录，并伴随隐私泄漏风险。[Spring AI：Observability / Tool Calling](https://docs.spring.io/spring-ai/reference/observability/index.html#_tool_calling)

由此可确认：如果 Java 工具方法直接返回大对象，默认转换器可能把整个对象序列化为送回模型的字符串。Spring AI 提供转换和绕过模型的扩展点，但不会自动把大结果转存为制品，也不会自动生成安全下载链路。

### 4. S3 预签名 URL 是临时访问凭据，不是稳定制品 ID

- Amazon S3 预签名 URL 可以在不修改 Bucket Policy 的情况下提供限时访问；它携带生成者 IAM 主体所拥有的权限。URL 在过期前可被重复使用。[Amazon S3：Download and upload objects with presigned URLs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html)
- AWS 文档明确把预签名 URL 描述为持有者即可使用的 bearer token，并建议妥善保护；临时凭据签发的 URL 会在底层凭据到期、撤销、删除或停用时提前失效。[Amazon S3：Limiting presigned URL capabilities](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html#PresignedUrl-Expiration)
- 预签名 URL 与 HTTP 方法、Bucket、对象 Key 和过期时间绑定。用 AWS SDK/CLI 签发时最长可设置到 7 天，但临时凭据可能使实际有效期更短。[Amazon S3：Expiration time for presigned URLs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html#PresignedUrl-Expiration)
- S3 支持在上传时校验多种 checksum。服务端会独立计算并与请求提供的值比对，确认传输完整性后才接受对象；checksum 值可作为对象元数据保存。[Amazon S3：Checking object integrity for data uploads](https://docs.aws.amazon.com/AmazonS3/latest/userguide/checking-object-integrity-upload.html)
- S3 系统元数据包含 `Content-Length`、`Content-Type`、checksum、版本 ID 等。ETag 只有在特定条件下才是对象数据的 MD5；多段上传或某些加密方式下不能把 ETag 一概当作完整内容 MD5。[Amazon S3：Working with object metadata](https://docs.aws.amazon.com/AmazonS3/latest/userguide/UsingMetadata.html)
- S3 Lifecycle 可按规则过期对象；非版本化 Bucket 的 Expiration 会永久移除对象，版本化 Bucket 通常先创建删除标记并保留非当前版本，需要单独管理非当前版本生命周期。[Amazon S3：Lifecycle configuration elements](https://docs.aws.amazon.com/AmazonS3/latest/userguide/intro-lifecycle-rules.html)

可以据此确认：预签名 URL 适合作为按需签发的临时交付手段，不适合作为数据库中的长期制品标识；“URL 过期”和“对象真正删除”也是两件不同的事。

## 三、应用侧工程推导

以下内容是基于上述规范和官方文档形成的工程设计建议，不是 A2A、MCP、Spring AI 或 S3 自动提供的现成功能。

### 1. 建立稳定的制品清单，而不是只保存下载地址

建议最小记录：

| 字段 | 用途 |
| --- | --- |
| `artifactId` | 应用级稳定标识，供模型、前端和审计记录引用 |
| `runId` / `toolCallId` | 追溯由哪次 Agent Run、哪次工具调用生成 |
| `tenantId` / `ownerId` | 每次读取时重新做对象级授权 |
| `storageKey` | 服务端内部对象定位信息，不直接交给模型 |
| `filename` / `mediaType` / `sizeBytes` | 展示、下载与类型门禁 |
| `checksumAlgorithm` / `checksum` | 传输与内容一致性校验 |
| `status` | `UPLOADING`、`READY`、`QUARANTINED`、`DELETED` 等 |
| `createdAt` / `expiresAt` | 生命周期与清理依据 |
| `summary` | 允许进入模型上下文的短摘要 |

预签名 URL 不应落为长期字段。下载接口收到 `artifactId` 后，应重新查询清单、校验当前用户与租户、检查状态和保留期，再即时签发短期 URL。

### 2. 把模型可见结果限制为“小契约”

建议工具向模型返回的对象只包含：

```json
{
  "artifactId": "art_01J...",
  "name": "2026-Q3-sales.xlsx",
  "mediaType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "sizeBytes": 8421932,
  "checksum": "sha256:...",
  "summary": "共 12 个区域、4 个异常区域，完整明细已生成",
  "availableActions": ["download", "summarize", "compare"]
}
```

这份契约是模型决策所需的元数据，不是文件本体，也不应包含对象存储凭据或长期有效 URL。若模型需要进一步分析，提供受控的 `readArtifactSlice`、`summarizeArtifact` 等只读工具，让应用决定可读范围、单次大小和审计方式。

### 3. 在 Spring AI 中明确结果进入模型还是直接交给用户

- 若模型仍需根据结果做下一步计划，工具返回“小契约”，并使用自定义 `ToolCallResultConverter` 只序列化允许进入模型的字段；
- 若文件本身就是最终交付物，可考虑 `returnDirect = true`，由应用层把 `artifactId` 转为前端可展示的下载响应；
- 即使使用 `returnDirect`，也不要让工具方法直接返回永久公开 URL；调用方仍需经过制品读取接口授权；
- 不要开启工具结果的全量 Span 记录来“方便排查”，尤其不能记录预签名 URL、原始文件内容或敏感摘要。

### 4. 让制品完成态成为显式门禁

推荐流程：

1. 创建清单记录，状态为 `UPLOADING`；
2. 以不覆盖既有对象的唯一 `storageKey` 上传；
3. 校验大小、媒体类型和 checksum；必要时完成恶意内容扫描与业务审核；
4. 原子地把清单状态改为 `READY`；
5. 工具只在 `READY` 后把小契约返回给模型；
6. 失败时显式标记 `FAILED` 或 `QUARANTINED`，不要伪造一个可下载引用。

这个顺序避免模型拿到尚未上传完成、已被隔离或内容校验失败的引用。

### 5. 区分四个不同的“过期”概念

1. **模型上下文过期**：当前 Run 不再需要该制品的摘要；
2. **下载授权过期**：当前预签名 URL 不能继续使用；
3. **业务保留期到期**：清单不再允许签发新下载 URL；
4. **物理删除完成**：对象、非当前版本、缓存和派生文件均已删除。

不能用“预签名 URL 过期”推断“数据已删除”。版本化对象存储还要处理非当前版本和删除标记。

### 6. 适用与不适用边界

适用：

- Agent 生成 PDF、Excel、图片、音视频、压缩包或大规模 JSON；
- 工具结果需要跨会话下载、再次加工或交给其他 Agent；
- 结果包含敏感数据，需要对象级授权和下载审计；
- 模型只需要摘要或关键字段，而用户需要完整交付物。

不适用或可简化：

- 几 KB 的短文本结果，模型必须阅读全文才能继续推理；
- 纯临时、无敏感信息且不会跨请求使用的实验输出；
- 下游原生只接受流式字节且不需要 Agent 再规划，可直接使用受控流式响应，不必先建立完整 Artifact 版本体系。

## 四、常见误区

1. **把 Base64 当作压缩**：Base64 会增加传输体积，内联图片或文件仍会消耗协议和上下文容量。
2. **把预签名 URL 当成制品 ID**：URL 会过期、可泄漏且可能因底层临时凭据提前失效。
3. **只校验扩展名**：应结合服务端检测的媒体类型、大小、checksum 和内容扫描结果。
4. **把 ETag 永远当作 MD5**：多段上传或部分加密场景下该假设不成立。
5. **工具上传成功就立即返回**：在 checksum、扫描和清单状态尚未完成前，引用还不是可交付的 `READY` 制品。
6. **URL 过期等于对象删除**：访问授权与物理数据生命周期必须分别治理。
7. **认为 MCP ResourceLink 自动安全**：MCP 只定义资源引用结构，不会替应用完成 URI 授权和租户隔离。
8. **认为 A2A 自动管理制品版本**：A2A 生命周期文档明确把跨任务 Artifact 变更关联留给客户端管理。

## 五、建议验证清单

1. 生成超过模型上下文预算的大 JSON，确认送回模型的只有小契约而非完整结果。
2. 使用另一租户的用户访问 `artifactId`，确认在签发 URL 前被拒绝。
3. 捕获日志与 Trace，确认不含对象内容、预签名 URL和存储凭据。
4. 在上传完成前、checksum 失败、扫描隔离三种状态下读取，确认均不会得到可用下载地址。
5. 验证预签名 URL 到期后无法重新连接下载，并验证应用接口可在授权仍有效时签发新 URL。
6. 对版本化 Bucket 验证 Lifecycle 是否同时处理非当前版本，不能只看到删除标记就宣告删除完成。
7. 修改同名交付物时生成新的 `artifactId` 或明确版本，避免旧 Run 静默读取新内容。
8. 测试 `returnDirect` 与多工具同轮调用，确认行为符合当前 Spring AI 版本文档。

## 六、文章可用的实现主线

文章可采用“季度销售分析 Agent 生成 8 MB Excel 报表”的场景：

1. 解释直接返回 `byte[]` 或完整 List 会发生什么；
2. 定义 `ArtifactDescriptor` 小契约与 `AgentArtifactRecord` 持久化对象；
3. 工具通过可信 `ToolContext` 获取租户与用户，生成唯一存储 Key；
4. 上传、checksum/扫描、状态转 `READY` 后返回小契约；
5. Spring AI 自定义 `ToolCallResultConverter` 只把描述符序列化给模型；
6. 独立下载接口按 `artifactId + tenantId + ownerId` 查询并生成短期 URL；
7. 用 Lifecycle 与应用清单共同管理保留期和删除状态。

代码示例应明确标注：对象存储客户端、仓储与扫描器是项目侧抽象，不是 Spring AI 自带的 Artifact 服务；不要为了示例伪造不存在的 Spring AI API。

## 七、主要参考资料

- [A2A Protocol：Latest Specification](https://a2a-protocol.org/latest/specification/)
- [A2A Protocol：Core Concepts / Artifacts](https://a2a-protocol.org/latest/topics/key-concepts/#artifacts)
- [A2A Protocol：Life of a Task](https://a2a-protocol.org/latest/topics/life-of-a-task/)
- [MCP Specification 2025-11-25：Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
- [MCP Go SDK：Tool Result Content](https://go.sdk.modelcontextprotocol.io/server/#tool-result-content)
- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference：Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
- [Amazon S3：Download and upload objects with presigned URLs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html)
- [Amazon S3：Checking object integrity for data uploads](https://docs.aws.amazon.com/AmazonS3/latest/userguide/checking-object-integrity-upload.html)
- [Amazon S3：Working with object metadata](https://docs.aws.amazon.com/AmazonS3/latest/userguide/UsingMetadata.html)
- [Amazon S3：Lifecycle configuration elements](https://docs.aws.amazon.com/AmazonS3/latest/userguide/intro-lifecycle-rules.html)
