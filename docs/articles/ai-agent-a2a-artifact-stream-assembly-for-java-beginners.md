---
title: A2A Artifact 流式组装入门：收到一段结果，不等于拿到完整交付物
description: 面向 Java 与 Spring Boot 初学者，讲清 A2A Artifact 分块事件的 append、lastChunk 与任务终态边界，并实现可对账的产物聚合器。
date: 2026-12-11
tags:
  - AI Agent
  - A2A
  - Spring Boot
  - Artifact
  - 流式处理
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L3-进阶
articleType: deep-dive
---

# A2A Artifact 流式组装入门：收到一段结果，不等于拿到完整交付物

远端 Agent 生成长报告、代码包或结构化结果时，往往不会一次返回完整文件，而是连续发送多个 `TaskArtifactUpdateEvent`。

客户端若把每个事件都当成独立文件，或者无条件拼接文本，就可能得到重复内容、缺失片段或提前交付的半成品。正确做法是：**按 `(taskId, artifactId)` 聚合 Part，按 `append` 决定追加或替换，用 `lastChunk` 判断单个 Artifact 是否封口，再结合 Task 终态和最终快照决定能否交付。**

> 版本边界：本文依据 2026-12-11 可访问的 A2A v1.0 规范、最新规范与官方 Java 生态资料。规范和 SDK 仍在演进；项目实施时应以锁定版本的规范与 Java SDK Release 为准，不要把开发版行为直接当作稳定承诺。

## 一、背景：为什么不能直接拼接 SSE 文本

假设“报表 Agent”依次输出：

1. 报表标题与摘要；
2. 明细表格；
3. 结论；
4. 一张图表。

在 A2A 中，这些内容可能属于两个 Artifact：`report-1` 和 `chart-1`。报告本身又可能通过三次事件逐步发送。如果客户端只维护一个字符串缓冲区，就会丢失以下信息：

- 哪个片段属于哪个 Task；
- 哪些 Part 属于同一个 Artifact；
- 本次更新是追加还是替换；
- 文本、结构化数据和文件的媒体类型；
- 某个 Artifact 是否已经封口；
- Task 最终是成功、失败、取消还是拒绝。

所以，A2A Artifact 流不是普通的“字符流”。它是带身份、类型和生命周期的任务交付协议。

## 二、适合小白理解的四个核心概念

### 1. Task：一次可追踪的远端工作

Task 表示远端 Agent 正在执行的工作，拥有自己的状态和产物。Task 可以经历工作中、需要补充输入以及终态等阶段。

### 2. Artifact：Task 的交付物

Artifact 是任务输出，例如报告、代码文件、图片或结构化 JSON。它必须有 `artifactId`，并包含至少一个 `Part`。

`artifactId` 只要求在所属 Task 内唯一，因此聚合键不能只用 `artifactId`。两个 Task 都可能生成名为 `report-1` 的产物。

### 3. Part：Artifact 内的有类型内容

Part 可能承载文本、结构化数据或文件。工程实现应保留 Part 列表和元数据，而不是一开始就把所有内容压成字符串。

### 4. TaskArtifactUpdateEvent：产物增量事件

该事件携带 Task、Artifact 以及两个关键标志：

| 字段 | 含义 | 客户端动作 |
| --- | --- | --- |
| `artifactId` | 当前更新属于哪个 Artifact | 与 `taskId` 一起作为聚合键 |
| `append=true` | 本次 Part 追加到已有 Artifact | 保留旧 Part，再追加新 Part |
| `append=false` 或未设置 | 本次内容不是追加 | 用本次 Part 替换已有 Part |
| `lastChunk=true` | 这是该 Artifact 的最后一块 | 标记该 Artifact 已封口 |

最容易犯的错误，是把 `lastChunk=true` 理解成“整个 Task 已完成”。它只封口当前 Artifact；同一个 Task 仍可能继续产生其他 Artifact 或状态事件。

## 三、适用场景与不适用场景

### 适用场景

- 长报告、代码文件或大段结构化数据分块生成；
- 一个 Task 同时产出正文、图表、附件等多个 Artifact；
- 前端需要实时预览，但正式交付必须等待完整性校验；
- 断线或进程重启后，需要通过最终 Task 快照恢复结果。

### 不适用场景

- 一次性 `Message` 就能完整回答的小结果；
- 不需要任务状态、产物身份和断线恢复的普通聊天；
- 实际需求只是传输大文件，此时对象存储加受控下载链接通常更合适；
- 客户端无法安全保存、校验或展示目标媒体类型。

## 四、先画清两个完成条件

```text
Task task-100
  ├─ Artifact report-1
  │    ├─ chunk 1: append=false, lastChunk=false
  │    ├─ chunk 2: append=true,  lastChunk=false
  │    └─ chunk 3: append=true,  lastChunk=true   ← 只表示报告封口
  ├─ Artifact chart-1
  │    └─ chunk 1: append=false, lastChunk=true
  └─ TaskStatus: COMPLETED                       ← 表示任务终态
```

正式交付至少需要同时满足：

1. 业务所需 Artifact 已存在且完整；
2. Task 进入符合业务成功条件的终态；
3. Artifact 通过媒体类型、大小、文件名和内容校验；
4. 断线场景已通过 `GetTask` 最终快照对账。

SSE 连接关闭只代表传输结束，不代表以上条件自动成立。

## 五、Spring Boot 聚合器实现思路

为了突出协议主线，下面使用本地 DTO 表达事件字段，不冒充某个特定 Java SDK 版本的可编译类型。接入官方 SDK 时，只需在适配层把 SDK 对象转换为这些业务对象。

```java
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * A2A 任务产物聚合器。
 *
 * <p>适用于消费远端 Agent 流式 Artifact 事件的场景，
 * 核心职责是按任务与产物标识保存 Part，并维护单个产物的封口状态。</p>
 */
public final class A2aArtifactAssembler {

    private final Map<ArtifactKey, ArtifactBuffer> buffers = new HashMap<>();

    /**
     * 合并一条产物更新事件。
     *
     * @param event 已完成协议字段适配的产物更新事件
     * @return 当前产物的不可变快照
     */
    public ArtifactSnapshot accept(ArtifactUpdateEvent event) {
        ArtifactKey key = new ArtifactKey(event.taskId(), event.artifactId());
        ArtifactBuffer buffer = buffers.computeIfAbsent(key, ignored -> new ArtifactBuffer());

        // MAIN：append=false 表示替换当前产物，不能继续拼接旧 Part。
        if (!event.append()) {
            buffer.parts.clear();
        }
        buffer.parts.addAll(event.parts());
        buffer.completed = event.lastChunk();

        return new ArtifactSnapshot(key, List.copyOf(buffer.parts), buffer.completed);
    }

    /**
     * 任务与产物组成的聚合键。
     *
     * @param taskId 任务标识
     * @param artifactId 产物标识
     */
    public record ArtifactKey(String taskId, String artifactId) {
    }

    /**
     * 适配后的产物更新事件。
     *
     * @param taskId 任务标识
     * @param artifactId 产物标识
     * @param parts 本次事件携带的 Part
     * @param append 是否追加到已有内容
     * @param lastChunk 是否为当前产物最后一块
     */
    public record ArtifactUpdateEvent(String taskId,
                                      String artifactId,
                                      List<ArtifactPart> parts,
                                      boolean append,
                                      boolean lastChunk) {
    }

    /**
     * 保留媒体类型与内容的产物 Part。
     *
     * @param mediaType 媒体类型
     * @param content 已按上游类型安全转换的内容
     */
    public record ArtifactPart(String mediaType, Object content) {
    }

    /**
     * 当前产物的聚合快照。
     *
     * @param key 聚合键
     * @param parts 已组装的 Part
     * @param completed 当前产物是否封口
     */
    public record ArtifactSnapshot(ArtifactKey key,
                                   List<ArtifactPart> parts,
                                   boolean completed) {
    }

    /**
     * 单个产物的内部可变缓冲区。
     */
    private static final class ArtifactBuffer {
        private final List<ArtifactPart> parts = new ArrayList<>();
        private boolean completed;
    }
}
```

这段代码故意不增加静默兜底：事件缺少 `taskId`、`artifactId` 或 Part 类型不合法时，应在协议适配层直接拒绝并记录异常，而不是创建默认标识继续组装。

## 六、三帧事件是怎样被组装的

假设依次收到：

```text
1. report-1, append=false, lastChunk=false, parts=["第一章"]
2. report-1, append=true,  lastChunk=false, parts=["第二章"]
3. report-1, append=true,  lastChunk=true,  parts=["总结"]
```

聚合结果依次为：

```text
["第一章"]
["第一章", "第二章"]
["第一章", "第二章", "总结"]，并标记 report-1 已封口
```

如果第二帧的 `append=false`，结果应变为 `["第二章"]`，而不是 `["第一章", "第二章"]`。这正是不能无条件拼接字符串的原因。

随后即使收到 `chart-1, lastChunk=true`，也只能说明图表产物封口。只有任务状态进入 `COMPLETED`，并且最终对账成功，系统才能宣布整个交付完成。

## 七、断线恢复：实时聚合之后还要最终对账

流式事件适合实时展示，但不应成为唯一事实来源。断线、重订阅、进程重启或重复投递都可能让本地缓冲区与服务端最终状态不一致。

推荐流程：

1. 实时阶段按 `(taskId, artifactId)` 聚合事件；
2. 持久化 Task 状态、Artifact Part 与封口状态；
3. 收到 Task 终态后调用 `GetTask`；
4. 以最终 Task 快照中的 Artifacts 进行对账；
5. 只有对账和内容校验通过后才发布产物。

核心伪代码如下：

```java
// MAIN：流结束不是业务完成，Task 终态后必须获取最终快照对账。
if (taskStatus.isTerminal()) {
    Task finalTask = a2aClient.getTask(taskId);
    artifactReconciler.reconcile(taskId, finalTask.artifacts());
    deliveryGate.verifyAndPublish(finalTask);
}
```

不要宣称只凭 `artifactId + append + lastChunk` 就能实现跨断线 exactly-once。核心字段没有提供完整的全局事件去重语义；具体恢复能力要结合传输实现、持久化策略和最终快照。

## 八、内容安全与资源边界

Artifact 来自远端 Agent，默认是不可信输入。即使远端身份已通过认证，也不能跳过内容校验。

| 风险 | 应对方式 |
| --- | --- |
| 大产物撑爆 JVM 堆 | 设置单 Artifact、单 Task 和单租户字节上限 |
| 伪造媒体类型 | 同时检查声明类型、文件特征与允许列表 |
| 恶意文件名 | 只保留展示名，存储路径由服务端生成 |
| HTML/Markdown 注入 | 渲染前净化，不直接交给 `v-html` |
| 可执行文件或脚本 | 默认拒绝，禁止自动执行 |
| 结构化数据畸形 | 使用明确 Schema 校验后再进入业务流程 |

大文件不宜长期全部留在内存。生产环境可把已校验的 Part 写入临时对象存储或分块存储，但聚合身份和完成门禁仍应保持一致。

## 九、常见坑

### 坑 1：只用 artifactId 做全局键

不同 Task 的同名 Artifact 会互相覆盖。至少使用 `(taskId, artifactId)`。

### 坑 2：忽略 append=false

替换快照被当成增量追加，会造成内容重复。字段未设置时也不能擅自当作 `true`。

### 坑 3：把 lastChunk 当作 Task 完成

它只表示当前 Artifact 的最后一块。Task 可能继续产生其他产物，甚至最终失败。

### 坑 4：把 SSE 关闭当作成功

网络中断、服务端错误和正常结束都可能关闭连接。必须检查 Task 终态并对账。

### 坑 5：把所有 Part 压成字符串

这会丢失媒体类型、文件名、结构化数据和二进制边界，也会让安全校验变得困难。

### 坑 6：边接收边正式发布

实时预览可以显示“生成中”，正式下载或下游处理必须经过完整性和安全门禁。

### 坑 7：封口后仍默默接受追加

若同一 Artifact 在 `lastChunk=true` 后继续收到追加事件，不要自行猜测兼容规则。应记录协议异常，并通过最终 Task 快照核对。

## 十、实践建议

1. 将协议 SDK 类型限制在适配层，业务层使用稳定的产物模型。
2. 聚合时保留 Part 与元数据，不要过早拼成文本。
3. 为每个 Artifact 记录接收字节数、Part 数量、封口状态和更新时间。
4. 明确区分“实时预览”“Artifact 完整”“Task 成功”“正式交付”。
5. 为替换、追加、多 Artifact、断线和终态失败分别编写测试。
6. 设置大小、媒体类型、文件名和结构化内容校验。
7. Task 终态后调用 `GetTask`，将最终快照作为对账依据。
8. 升级 A2A 规范或 Java SDK 时重新核对事件字段与恢复语义。

## 十一、总结

A2A Artifact 流式组装的关键，不是“把字符串拼起来”，而是维护正确的身份、类型和完成边界：

1. 用 `(taskId, artifactId)` 隔离产物；
2. 用 `append` 区分追加和替换；
3. 用 `lastChunk` 判断单个 Artifact 封口；
4. 用 Task 终态判断远端工作是否结束；
5. 用 `GetTask` 最终快照完成断线后的对账；
6. 通过内容安全与资源门禁后再正式交付。

收到一段结果，只说明数据正在路上。只有产物完整、任务成功、最终对账和内容校验全部通过，才算真正拿到可用的交付物。

## 参考资料

- [A2A Protocol v1.0 Specification](https://a2a-protocol.org/v1.0.0/specification/)
- [A2A Protocol Latest Specification](https://a2a-protocol.org/latest/specification/)
- [A2A Protocol authoritative Proto](https://github.com/a2aproject/A2A/blob/main/specification/a2a.proto)
- [A2A Key Concepts](https://github.com/a2aproject/A2A/blob/main/docs/topics/key-concepts.md)
- [A2A Protocol Releases](https://github.com/a2aproject/A2A/releases)
- [A2A Java SDK Releases](https://github.com/a2aproject/a2a-java/releases)
- [Google ADK Java A2A AgentExecutor](https://github.com/google/adk-java/blob/main/a2a/src/main/java/com/google/adk/a2a/executor/AgentExecutor.java)
- [A2A CLI Specification](https://github.com/a2aproject/a2a-cli/blob/main/specification/SPEC.md)
