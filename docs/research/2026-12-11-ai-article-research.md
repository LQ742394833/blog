# 2026-12-11 AI 技术文章调研：A2A Artifact 流式组装

## 推荐主题

**建议标题：**《A2A Artifact 流式组装入门：收到一段结果，不等于拿到完整交付物》

**建议文件名：**`ai-agent-a2a-artifact-stream-assembly-for-java-beginners.md`

**目标读者：**有 Java / Spring Boot 基础、刚开始接入 A2A 远端 Agent 的开发者。

## 选题判断

当前技术文章已经覆盖 A2A 协议入门、流式订阅恢复、任务取消、任务授权、推送通知、Agent Card 信任和补充输入恢复，但还没有专门解释 Artifact 的增量交付语义。

这个空白具有实际工程价值：远端 Agent 可以通过多个 `TaskArtifactUpdateEvent` 分块发送同一个交付物。客户端如果把每个事件直接展示或持久化为独立文件，会产生内容重复、缺块、提前交付或覆盖错误。

## 一手资料核验结果

### 1. Artifact 是 Task 的交付物，不是普通聊天消息

A2A 1.0 规范将 Artifact 定义为任务输出。`Artifact` 必须包含 `artifactId` 和至少一个 `Part`；`artifactId` 只需在所属 Task 内唯一，因此客户端聚合键不能只使用 `artifactId`，至少应使用 `(taskId, artifactId)`。

来源：

- [A2A 1.0 规范：Artifact](https://a2a-protocol.org/v1.0.0/specification/#417-artifact)
- [A2A 官方关键概念：Artifacts](https://github.com/a2aproject/A2A/blob/main/docs/topics/key-concepts.md#artifacts)

### 2. `append` 决定追加还是替换

`TaskArtifactUpdateEvent` 携带 `taskId`、`contextId`、`artifact`、可选的 `append` 与 `lastChunk`。规范明确：

- `append=true`：把本次 Artifact 的内容追加到此前同 `artifactId` 的 Artifact。
- `append=false` 或字段未设置：本次内容不是追加，应按替换语义处理。

因此不能机械地把每一帧文本拼接到现有字符串后面。更稳妥的内存模型是保存 `List<Part<?>>`：追加事件增加 Part，替换事件用本次 `parts` 覆盖已有列表。

来源：

- [A2A 1.0 规范：TaskArtifactUpdateEvent](https://a2a-protocol.org/v1.0.0/specification/#422-taskartifactupdateevent)
- [A2A 规范的权威 Proto 定义](https://github.com/a2aproject/A2A/blob/main/specification/a2a.proto)

### 3. `lastChunk` 只封口一个 Artifact

规范对 `lastChunk` 的定义是“该 Artifact 的最后一个分块”。它不是 Task 的完成标记，也不是整个 SSE 流的结束标记。一个 Task 可以产生多个 Artifact；某个 Artifact 封口后，任务仍可能发送其他 Artifact 或状态事件。

文章应明确区分两个完成条件：

1. **Artifact 完整：**指定 `(taskId, artifactId)` 收到 `lastChunk=true`，或者服务端一次性发送完整 Artifact。
2. **Task 完成：**收到 `COMPLETED`、`FAILED`、`CANCELED`、`REJECTED` 等终态状态事件；A2A 规范要求 Task 生命周期流在终态关闭。

来源：

- [A2A 1.0 规范：TaskArtifactUpdateEvent](https://a2a-protocol.org/v1.0.0/specification/#422-taskartifactupdateevent)
- [A2A 最新规范：Send Streaming Message](https://a2a-protocol.org/latest/specification/#312-send-streaming-message)

### 4. 事件顺序有协议保证，但断线恢复仍要对账

当前开发版规范明确要求实现按生成顺序交付事件，不得在传输过程中重排；但客户端仍要考虑断线、重订阅、重复投递和进程重启。流结束时最后一帧也不保证是包含全部 Artifact 的完整 Task 快照。

适合给小白的工程建议：

- 实时阶段按 `(taskId, artifactId)` 聚合事件。
- 记录 Artifact 是否封口和 Task 当前状态。
- Task 进入终态后，通过 `GetTask` 获取当前 Task 与 Artifacts 做最终对账，避免把“流已断开”误认为“结果已完整”。
- 只有 Task 终态符合业务成功条件，且所需 Artifact 已存在并通过 MIME、大小和内容校验，才进入正式交付。

来源：

- [A2A 最新规范：事件顺序](https://a2a-protocol.org/dev/specification/#352-streaming-event-delivery)
- [A2A 最新规范：Get Task](https://a2a-protocol.org/latest/specification/#313-get-task)
- [A2A CLI 官方规范：最终流事件不保证包含 Artifacts](https://github.com/a2aproject/a2a-cli/blob/main/specification/SPEC.md#93-polling-behavior-must)

### 5. 官方 Java 生态已经使用 Builder 表达这些字段

Google ADK Java 的官方 A2A 适配代码使用 `TaskArtifactUpdateEvent.Builder` 设置 `taskId`、`contextId`、`append`、`lastChunk` 和 `Artifact.Builder`，并保持同一增量输出使用稳定的 `artifactId`。这可以作为文章服务端示例的事实依据。

截至本次调研，A2A 官方 Release 页面显示协议已发布 `v1.0.1`，Java SDK Release 页面显示 `v1.4.0.Final` 为最新列出的稳定版本。具体依赖版本在正式文章发布时仍应再次核对 Maven Central 与 Release 页面，不应把未来 Snapshot API 写成稳定能力。

来源：

- [Google ADK Java：A2A AgentExecutor Artifact 事件构造](https://github.com/google/adk-java/blob/main/a2a/src/main/java/com/google/adk/a2a/executor/AgentExecutor.java)
- [A2A 协议 Releases](https://github.com/a2aproject/A2A/releases)
- [A2A Java SDK Releases](https://github.com/a2aproject/a2a-java/releases)

## 推荐的 Java / Spring Boot 示例方向

文章可以实现一个小型、业务语义清晰的 `A2aArtifactAssembler`，避免引入无依据的通用框架：

```java
/**
 * A2A 任务产物聚合器，负责按任务与产物标识组装流式 Part。
 */
public final class A2aArtifactAssembler {

    private final Map<ArtifactKey, ArtifactBuffer> buffers = new HashMap<>();

    /**
     * 合并一条产物更新事件。
     *
     * @param event A2A 产物更新事件
     * @return 当前产物的聚合快照
     */
    public ArtifactSnapshot accept(TaskArtifactUpdateEvent event) {
        ArtifactKey key = new ArtifactKey(event.taskId(), event.artifact().artifactId());
        ArtifactBuffer buffer = buffers.computeIfAbsent(key, ignored -> new ArtifactBuffer());

        // MAIN append=false 表示替换当前产物，不能继续拼接旧 Part。
        if (!event.append()) {
            buffer.parts().clear();
        }
        buffer.parts().addAll(event.artifact().parts());
        buffer.setLastChunk(event.lastChunk());
        return buffer.snapshot(key);
    }
}
```

正式写作前应依据实际 Java SDK `1.4.0.Final` 的 record / Builder 方法签名调整示例，不能仅凭上述教学性伪代码宣称可以直接编译。若项目文章习惯使用独立 DTO，也可以用本地 DTO 表达协议字段，并明确它不是官方 SDK 类型。

建议同时给出三帧示例：

1. `artifactId=report-1, append=false, lastChunk=false`：创建/替换首段。
2. `artifactId=report-1, append=true, lastChunk=false`：追加中间 Part。
3. `artifactId=report-1, append=true, lastChunk=true`：追加末段并封口该 Artifact。

再补一个不同 `artifactId=chart-1` 的事件，直观看出“一个 Artifact 封口不等于 Task 完成”。

## 推荐文章结构

1. 背景：为什么 A2A 交付物不能按 SSE 文本流直接拼字符串。
2. 核心概念：Task、Artifact、Part、TaskArtifactUpdateEvent 的关系。
3. 三个关键字段：`artifactId`、`append`、`lastChunk`。
4. 适用场景：长报告、代码包、结构化 JSON、分阶段生成的多产物任务。
5. 不适用场景：一次性 `Message` 直接回复、无需任务追踪的小结果。
6. Spring Boot 聚合器：使用 `(taskId, artifactId)` 作为键，按 Part 追加或替换。
7. 交付门禁：Artifact 完整、Task 成功、内容校验三者同时满足。
8. 断线与对账：终态后调用 `GetTask` 获取最终快照。
9. 常见坑与测试用例。
10. 总结与官方参考资料。

## 常见坑清单

- 只用 `artifactId` 做全局键，导致不同 Task 的同名产物相互覆盖。
- 忽略 `append=false` 的替换语义，导致累计快照被重复拼接。
- 把 `lastChunk=true` 当成 Task 完成，提前向用户交付半成品。
- 把 SSE 正常关闭当成业务成功，没有检查 Task 终态。
- 直接拼文本而丢失 `Part` 的 `mediaType`、`filename`、结构化数据或二进制类型。
- 流断开后只依赖本地缓冲区，不用 `GetTask` 做最终对账。
- 未限制 Artifact 大小，导致大文件或恶意远端 Agent 撑爆 JVM 堆。
- 未校验媒体类型与文件名，把远端交付物直接渲染、执行或落入公开目录。

## 需要在文章中明确的不确定性

- 官方仓库仍在演进；`latest` / `dev` 规范可能领先于已发布的 `v1.0.1`。正式结论应以明确版本的规范页和对应 SDK Release 为准。
- `lastChunk` 之后是否允许同一 `artifactId` 再被替换，官方仓库曾有讨论但不能据此写成稳定规范保证。客户端不应自行发明“封口后修改”规则；遇到此类服务端行为应记录协议异常并通过最终 Task 快照对账。
- 事件去重标识并未由上述核心字段完整解决。不要宣称仅凭 `artifactId + append + lastChunk` 就能严格实现跨断线的 exactly-once；需要结合具体传输恢复能力、持久化策略和最终快照。

## 主要参考资料

1. [A2A Protocol v1.0 Specification](https://a2a-protocol.org/v1.0.0/specification/)
2. [A2A Protocol Latest Specification](https://a2a-protocol.org/latest/specification/)
3. [A2A Protocol authoritative Proto](https://github.com/a2aproject/A2A/blob/main/specification/a2a.proto)
4. [A2A Key Concepts](https://github.com/a2aproject/A2A/blob/main/docs/topics/key-concepts.md)
5. [A2A Protocol Releases](https://github.com/a2aproject/A2A/releases)
6. [A2A Java SDK Releases](https://github.com/a2aproject/a2a-java/releases)
7. [Google ADK Java A2A AgentExecutor](https://github.com/google/adk-java/blob/main/a2a/src/main/java/com/google/adk/a2a/executor/AgentExecutor.java)
8. [A2A CLI Specification](https://github.com/a2aproject/a2a-cli/blob/main/specification/SPEC.md)
