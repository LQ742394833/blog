---
title: AI Agent 大结果制品化入门：别把报表、图片和大 JSON 全塞回模型上下文
description: 面向 Java 与 Spring Boot 初学者，讲清如何把 Agent 生成的大结果拆成模型可见的小契约与受控下载链路，并治理制品授权、完整性和生命周期。
date: 2026-11-13
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - MCP
category: 工具调用与执行边界
domain: tool-calling-execution
level: L3-进阶
articleType: deep-dive
---

# AI Agent 大结果制品化入门：别把报表、图片和大 JSON 全塞回模型上下文

季度经营分析 Agent 生成了一份 8 MB 的 Excel。如果工具直接返回 `byte[]`、Base64 或完整明细，模型不仅很难“读完”，还会为无关字节消耗上下文、延迟和费用。

更稳妥的做法是把结果拆成两个平面：**模型只接收摘要和稳定的制品标识，完整文件进入受控存储；用户下载时，应用重新鉴权并临时授权。**

本文聚焦这条交付链路。它不是重复讨论如何裁剪普通工具 JSON，而是解决“结果已经大到不该进入模型上下文”之后，Java 应用怎样管理交付物。

## 一、背景：工具返回成功，不代表结果适合进入模型

Spring AI 的工具调用循环会执行 Java 工具，再把工具结果转换为字符串，追加到会话历史并送回模型。官方文档说明，默认结果转换器会使用 Jackson 序列化返回对象。

这意味着下面的工具即使业务执行正确，也可能形成错误的模型边界：

```java
/**
 * 生成季度销售报表。
 *
 * @param quarter 季度标识
 * @return 完整报表字节
 */
@Tool(description = "生成季度销售报表")
public byte[] generateQuarterlyReport(String quarter) {
    return reportService.generateExcel(quarter);
}
```

问题不只在“文件太大”：

- Base64 不是压缩，会进一步增加传输体积；
- 完整结果可能进入会话历史、日志或链路追踪；
- 模型通常只需要“报表已生成、有哪些异常”，并不需要每个单元格；
- 下载链接若长期有效或缺少对象级鉴权，会把上下文问题变成数据泄漏问题；
- 文件上传成功也不代表 checksum、恶意内容扫描和业务审核已经通过。

因此需要把“模型用于决策的信息”和“用户最终拿到的文件”分开。

## 二、小白先理解：什么是 Agent 制品

本文把 Agent 运行产生、需要独立保存或交付的文件与大数据称为**制品（Artifact）**，例如：

- PDF、Excel、图片、音视频和压缩包；
- 数十 MB 的 JSON、日志归档或数据导出；
- 需要跨会话下载、再次加工或交给另一个 Agent 的中间结果。

A2A 规范也区分了交互用的 `Message` 和任务输出用的 `Artifact`；MCP 工具结果可以返回 `resource_link`，让客户端按引用获取资源，而不是总把完整内容嵌入工具结果。

这些协议提供的是**表达方式**，不是完整的企业制品服务。它们不会自动替应用完成租户隔离、对象级授权、版本管理、病毒扫描、保留期或下载审计。

一个实用的双平面设计如下：

| 平面 | 放什么 | 谁消费 |
| --- | --- | --- |
| 模型平面 | 摘要、关键指标、`artifactId`、类型、大小、允许动作 | LLM 与 Agent 编排器 |
| 交付平面 | 完整文件、内部存储定位、校验和、权限、状态与生命周期 | 文件服务、对象存储与客户端 |

## 三、适用场景与不适用场景

### 适用场景

- Agent 生成报表、图片、压缩包或大规模 JSON；
- 模型只需摘要，用户却需要完整交付物；
- 结果包含敏感数据，需要按用户和租户重新授权；
- 文件需要跨会话下载、比较、再次总结或交给其他 Agent；
- 需要对生成来源、内容完整性和下载行为进行审计。

### 不适用或可简化的场景

- 几 KB 的短文本，模型必须阅读全文才能继续推理；
- 一次性实验输出，无敏感数据且不会跨请求使用；
- 下游只需要受控的字节流，不需要 Agent 再规划，也不需要长期保存；
- 高频小结果已经能通过专用 DTO、字段允许列表和条数上限解决。

制品化会增加存储、清理和授权链路。小结果不要为了“架构完整”强行绕对象存储。

## 四、先定义模型可见的小契约

不要让模型看到内部对象 Key，更不要把预签名 URL 当作稳定 ID。模型可见对象只表达下一步决策所需的信息：

```java
package com.llcoding.blog.ai.artifact;

import java.util.List;

/**
 * Agent 制品描述符。
 *
 * <p>用于向模型和前端传递最小制品信息，不包含对象存储地址、访问凭据
 * 和租户内部字段，核心协作对象是报表工具与制品下载接口。</p>
 *
 * @param artifactId 制品稳定标识
 * @param name 用户可读的文件名
 * @param mediaType 媒体类型
 * @param sizeBytes 文件字节数
 * @param checksum 内容校验和
 * @param summary 允许进入模型上下文的短摘要
 * @param availableActions 当前允许的后续动作
 */
public record ArtifactDescriptor(
    String artifactId,
    String name,
    String mediaType,
    long sizeBytes,
    String checksum,
    String summary,
    List<String> availableActions
) {
}
```

模型拿到的 JSON 类似：

```json
{
  "artifactId": "art_01K9Z8...",
  "name": "2026-Q3-sales.xlsx",
  "mediaType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "sizeBytes": 8421932,
  "checksum": "sha256:4f8a...",
  "summary": "共 12 个区域，4 个区域低于目标，完整明细已生成",
  "availableActions": ["download", "summarize", "compare"]
}
```

`artifactId` 是应用级稳定标识；`checksum` 用于确认内容一致性；`availableActions` 是提示信息，真正执行时仍要由后端授权，不能把它当成权限凭据。

## 五、建立服务端权威制品清单

数据库中的制品记录至少要回答四个问题：谁生成、存在哪里、是否可交付、何时清理。

| 字段 | 作用 |
| --- | --- |
| `artifactId` | 模型、前端和审计共同引用的稳定标识 |
| `runId`、`toolCallId` | 追溯来源运行和工具调用 |
| `tenantId`、`ownerId` | 每次读取时进行对象级授权 |
| `storageKey` | 仅服务端使用的内部对象定位信息 |
| `filename`、`mediaType`、`sizeBytes` | 展示与内容门禁 |
| `checksumAlgorithm`、`checksum` | 传输和内容一致性校验 |
| `status` | `UPLOADING`、`READY`、`QUARANTINED`、`FAILED`、`DELETED` |
| `createdAt`、`expiresAt` | 业务保留期与清理依据 |

预签名 URL 不应作为长期字段落库。AWS 官方文档把它视为 bearer token：拿到 URL 的人可在有效期内使用，而且底层临时凭据失效时，URL 还可能提前失效。

## 六、工程落地主线：先完成制品，再返回引用

季度报表工具可以按以下顺序执行：

1. 从可信上下文取得用户和租户，不让模型传入；
2. 创建 `UPLOADING` 状态的制品记录；
3. 生成文件并上传到唯一、不可覆盖的 `storageKey`；
4. 校验大小、媒体类型和 checksum，按业务要求完成内容扫描；
5. 原子地把状态更新为 `READY`；
6. 只把 `ArtifactDescriptor` 返回模型。

```java
package com.llcoding.blog.ai.artifact;

import java.time.Duration;
import java.util.List;
import org.springframework.ai.chat.model.ToolContext;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.stereotype.Component;

/**
 * 季度销售报表工具。
 *
 * <p>负责生成报表并登记为可授权下载的 Agent 制品，适用于文件较大且模型
 * 只需要摘要的场景，核心协作对象是报表服务、制品仓储和对象存储网关。</p>
 */
@Component
public class QuarterlySalesReportTool {

    private static final Duration ARTIFACT_RETENTION = Duration.ofDays(30);

    private final SalesReportService reportService;
    private final AgentArtifactRepository artifactRepository;
    private final ArtifactStorageGateway storageGateway;

    /**
     * 创建季度销售报表工具。
     *
     * @param reportService 报表生成服务
     * @param artifactRepository 制品清单仓储
     * @param storageGateway 对象存储网关
     */
    public QuarterlySalesReportTool(
        SalesReportService reportService,
        AgentArtifactRepository artifactRepository,
        ArtifactStorageGateway storageGateway
    ) {
        this.reportService = reportService;
        this.artifactRepository = artifactRepository;
        this.storageGateway = storageGateway;
    }

    /**
     * 生成当前用户可访问的季度销售报表。
     *
     * @param quarter 业务季度标识
     * @param toolContext Spring AI 提供的可信工具上下文
     * @return 允许进入模型上下文的制品描述符
     */
    @Tool(description = "生成指定季度的销售分析报表")
    public ArtifactDescriptor generate(String quarter, ToolContext toolContext) {
        String tenantId = (String) toolContext.getContext().get("tenantId");
        String userId = (String) toolContext.getContext().get("userId");

        AgentArtifactRecord artifact = artifactRepository.createUploading(
            tenantId,
            userId,
            "sales-report-" + quarter + ".xlsx",
            ARTIFACT_RETENTION
        );

        SalesReportFile report = reportService.generate(tenantId, quarter);

        // MAIN: 完整文件只进入交付平面，不进入模型消息或工具调用日志。
        StoredArtifact storedArtifact = storageGateway.store(
            artifact.storageKey(),
            report.content(),
            report.mediaType()
        );

        // MAIN: 只有完整性校验和内容门禁均通过后，制品才允许转为可交付状态。
        AgentArtifactRecord readyArtifact = artifactRepository.markReady(
            artifact.artifactId(),
            storedArtifact.sizeBytes(),
            storedArtifact.checksumAlgorithm(),
            storedArtifact.checksum(),
            report.summary()
        );

        return new ArtifactDescriptor(
            readyArtifact.artifactId(),
            readyArtifact.filename(),
            readyArtifact.mediaType(),
            readyArtifact.sizeBytes(),
            readyArtifact.checksumAlgorithm() + ":" + readyArtifact.checksum(),
            readyArtifact.summary(),
            List.of("download", "summarize", "compare")
        );
    }
}
```

示例中的仓储、报表服务和对象存储网关是项目侧抽象，**不是 Spring AI 自带的 Artifact 服务**。生产实现还应把失败明确写成 `FAILED` 或 `QUARANTINED`，并由补偿任务清理上传成功但登记失败的孤儿对象。

## 七、下载时重新授权，不直接返回永久 URL

客户端需要下载时，应调用应用接口并携带 `artifactId`。服务端重新检查当前身份、归属、状态与保留期，然后即时签发短期 URL：

```java
package com.llcoding.blog.ai.artifact;

import java.time.Duration;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Agent 制品下载控制器。
 *
 * <p>负责在每次下载前执行对象级授权，并签发短期访问地址，核心协作对象是
 * 当前身份提供者、制品仓储和对象存储网关。</p>
 */
@RestController
@RequestMapping("/api/agent-artifacts")
public class AgentArtifactDownloadController {

    private static final Duration DOWNLOAD_URL_VALIDITY = Duration.ofMinutes(5);

    private final CurrentIdentityProvider identityProvider;
    private final AgentArtifactRepository artifactRepository;
    private final ArtifactStorageGateway storageGateway;

    /**
     * 根据当前身份签发制品下载地址。
     *
     * @param artifactId 制品稳定标识
     * @return 短期下载地址及有效期
     */
    @GetMapping("/{artifactId}/download")
    public ArtifactDownloadView createDownload(@PathVariable String artifactId) {
        CurrentIdentity identity = identityProvider.requiredIdentity();

        // MAIN: 联合租户和所有者查询，避免先查制品再靠内存判断归属。
        AgentArtifactRecord artifact = artifactRepository.requiredReadyArtifact(
            artifactId,
            identity.tenantId(),
            identity.userId()
        );

        return storageGateway.createDownload(
            artifact.storageKey(),
            artifact.filename(),
            DOWNLOAD_URL_VALIDITY
        );
    }
}
```

下载地址是临时访问能力，不是制品身份。日志与 Trace 中也不要记录完整预签名 URL，因为查询参数本身通常包含授权信息。

## 八、Spring AI、MCP 与 A2A 各自负责什么

| 能力 | 已提供 | 应用仍需负责 |
| --- | --- | --- |
| Spring AI Tool Calling | 执行工具、结果转换、`returnDirect`、可信 `ToolContext` | 转存大结果、对象授权、状态与保留期 |
| MCP | `resource_link`、嵌入资源、结构化工具结果 | URI 的鉴权、租户隔离、大小与生命周期 |
| A2A | Task 交付物 `Artifact`、Part、增量更新 | 跨任务版本、存储、ACL、扫描与审计 |
| 对象存储 | 对象、checksum、临时签名、生命周期规则 | 业务归属、可交付状态、下载决策与删除证明 |

如果模型还要基于结果继续计划，可通过自定义 `ToolCallResultConverter` 只序列化 `ArtifactDescriptor`。如果文件就是最终交付物，可评估 `returnDirect = true`，但下载端仍然必须重新授权。

MCP 的 `resource_link` 同样只是引用结构。不要因为 URI 来自标准协议，就假设它可以公开、永久有效或跨租户访问。

## 九、四种“过期”不要混为一谈

| 概念 | 含义 |
| --- | --- |
| 模型上下文过期 | 当前 Run 不再需要摘要和引用 |
| 下载授权过期 | 某个预签名 URL 不能继续使用 |
| 业务保留期到期 | 应用不再允许签发新的下载地址 |
| 物理删除完成 | 当前对象、历史版本、缓存和派生文件均已删除 |

预签名 URL 过期不等于对象已删除。版本化对象存储中，删除标记也不一定意味着非当前版本已被物理清理。应用清单和对象存储 Lifecycle 必须协同，不能用一个时间字段代替整个删除流程。

## 十、常见坑

### 1. 把 Base64 当成压缩

Base64 只是编码，通常会增加体积。图片、Excel 和压缩包不应通过这种方式伪装成“文本结果”。

### 2. 把预签名 URL 当作 `artifactId`

URL 会过期、可能泄漏，也可能因签发它的临时凭据提前失效。数据库和会话只保存稳定 `artifactId`，真正下载时再签发。

### 3. 上传完成就立即返回

对象存在不代表内容可交付。checksum 失败、媒体类型不符或扫描隔离时，都必须阻止状态转为 `READY`。

### 4. 永远把 ETag 当作 MD5

AWS 官方文档明确说明，多段上传和部分加密场景下不能这样推断。需要内容一致性时，应使用明确的 checksum 算法和值。

### 5. 只校验文件扩展名

扩展名是用户可控文本。应结合媒体类型、大小、checksum、内容扫描和业务规则共同判断。

### 6. 把模型的 `availableActions` 当授权结果

模型可见动作只是帮助规划。每次 `download`、`summarize` 或 `compare` 都要在真实执行边界重新鉴权。

### 7. 为排障记录完整工具结果

Spring AI 默认不把工具参数和结果内容导出到观察 Span，原因正是其中可能包含敏感数据。不要为了方便排障全局开启并记录文件内容或预签名 URL。

## 十一、实践建议

1. 为大结果设定明确阈值，超过后拒绝进入模型上下文并转为制品；
2. 模型只接收 `ArtifactDescriptor`，内部 `storageKey` 和下载凭据永不进入 Prompt；
3. 制品状态必须显式，只有 `READY` 能被读取和签发下载地址；
4. `artifactId` 与租户、所有者联合授权，不允许仅凭 ID 下载；
5. 同名文件的新版本使用新的制品 ID 或明确版本号，避免旧 Run 静默读到新内容；
6. 记录制品生成、状态变化和下载事件，但不记录完整文件与签名 URL；
7. 分别治理业务保留期、对象存储 Lifecycle 和历史版本清理；
8. 为跨租户访问、校验失败、扫描隔离、URL 过期和重复下载编写自动化测试。

## 十二、总结

Agent 大结果治理的关键，不是找到一种方法把 8 MB 文件“塞进模型”，而是承认模型平面与交付平面承担不同职责：

- 模型平面接收短摘要、关键元数据和稳定 `artifactId`；
- 交付平面保存完整内容，并管理授权、完整性、状态和生命周期；
- 下载发生时重新校验用户、租户和制品状态，再签发短期访问能力；
- A2A、MCP、Spring AI 和对象存储提供基础能力，但业务边界仍由应用负责。

先把文件当成需要治理的业务对象，再把它当成工具返回值。这样既能控制上下文成本，也能让跨会话交付、审计和删除真正可落地。

## 参考资料

- [A2A Protocol：Messages and Artifacts](https://a2a-protocol.org/latest/specification/#messages-and-artifacts)
- [A2A Protocol：Artifact / Part](https://a2a-protocol.org/v1.0.0/specification/#417-artifact)
- [A2A Protocol：Life of a Task](https://a2a-protocol.org/latest/topics/life-of-a-task/)
- [MCP Specification 2025-11-25：Tools 与 Resource Links](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference：Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
- [Amazon S3：Presigned URLs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html)
- [Amazon S3：Checking object integrity](https://docs.aws.amazon.com/AmazonS3/latest/userguide/checking-object-integrity-upload.html)
- [Amazon S3：Working with object metadata](https://docs.aws.amazon.com/AmazonS3/latest/userguide/UsingMetadata.html)
- [Amazon S3：Lifecycle configuration](https://docs.aws.amazon.com/AmazonS3/latest/userguide/intro-lifecycle-rules.html)
