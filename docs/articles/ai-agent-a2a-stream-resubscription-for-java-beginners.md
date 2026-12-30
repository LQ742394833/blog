---
title: A2A 流式订阅恢复入门：SSE 重连成功，不代表断线期间的事件都补回来了
description: 面向 Java 与 Spring Boot 初学者，讲清 A2A SubscribeToTask 的快照收敛、断线重订阅、产物去重、轮询降级与可观测性。
date: 2026-12-08
tags:
  - AI Agent
  - A2A
  - Spring Boot
  - SSE
  - 可靠性
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L3-进阶
articleType: deep-dive
---

# A2A 流式订阅恢复入门：SSE 重连成功，不代表断线期间的事件都补回来了

一个报表 Agent 把长任务交给远端 Agent。远端通过 SSE 持续返回进度和报表分片，页面已经显示到 60% 时网络中断。客户端几秒后重新订阅，任务最终也显示“已完成”。

这是否说明 60% 到 100% 之间的所有事件都被补回来了？不一定。

A2A 解决的是 **Agent 之间如何发送消息、查询任务和订阅更新**。它能让客户端在已有任务上重新建立流，并用当前 `Task` 快照缩小查询与订阅之间的信息缺口；但应用仍要自己处理断线期间的增量事件、重复分片、终态确认和降级对账。

本文以 A2A 1.0 规范为基础，使用 Java 伪适配接口讲清工程边界。写作时官方 Java SDK 的最新正式版本为 `1.5.1.Final`，具体客户端方法签名可能继续演进，接入时应以项目锁定版本的 Javadoc 为准。

## 一、先区分任务与连接

初学者最容易把 SSE 连接当成任务本身。实际上，它们的生命周期不同：

| 对象 | 负责什么 | 断开后的含义 |
| :--- | :--- | :--- |
| `Task` | 远端 Agent 的业务执行状态与产物 | 任务可能仍在运行 |
| SSE 流 | 把任务状态、消息和产物变化实时送给客户端 | 只说明观察通道中断 |
| 本地投影 | 页面或数据库保存的任务视图 | 可能已经落后于远端 |

因此，网络断开后不应重新发送原始业务消息。原任务也许正在执行，重新发送可能新建第二个任务，导致重复调用模型、重复创建审批单或重复扣费。

正确入口是保存任务标识，并针对同一个任务执行 `SubscribeToTask`；不支持流式能力或订阅失败时，再用 `GetTask` 查询当前状态。

## 二、A2A 流式订阅到底保证什么

### 1. 先检查能力声明

客户端应先读取 Agent Card，确认远端声明支持流式能力。能力未声明时，直接调用订阅接口不能作为正常路径。

### 2. 首个事件是当前任务快照

A2A 1.0 规范要求 `SubscribeToTask` 的首个事件是当前 `Task`。这条规则很重要：如果客户端先调用 `GetTask`，再建立订阅，两次请求之间可能发生状态变化；由订阅流先发当前快照，可以让后续事件建立在明确基线上。

可以把它理解为：

```text
旧本地视图 + 重新订阅
        ↓
当前 Task 快照
        ↓
后续状态事件 / 产物事件
```

### 3. 活动流内事件有序

规范要求实现按照事件生成顺序交付，不能在传输中重新排序。同一任务允许存在多个独立订阅流，关闭其中一条流也不应停止任务本身。

### 4. 快照收敛不等于事件日志回放

首个 `Task` 快照能够告诉客户端“现在是什么状态”，却不一定包含断线期间每个进度百分比或每个临时消息。状态已经从 60% 变成完成时，客户端可能直接看到完成快照，而不是依次收到 70%、80%、90%。

这通常没有问题：进度事件用于改善体验，不应承担唯一的业务事实来源。但如果产物采用分片追加，应用必须确认最终快照是否包含完整产物，不能仅凭“流重连成功”推断所有分片都已收到。

## 三、适用场景与不适用场景

### 适合流式订阅

- 长任务需要实时显示状态；
- 产物会逐步生成，希望尽早展示；
- 人机交互需要及时发现 `input-required` 等状态；
- 客户端能够维持一条较长的 HTTP 连接。

### 更适合轮询或推送通知

- 企业代理会频繁关闭长连接；
- 后台任务持续数小时，客户端大部分时间不在线；
- 服务端到服务端集成更适合 Webhook；
- 业务只关心最终结果，不需要高频进度。

### A2A 订阅不能替代

- 审计事件仓库；
- 支持任意位点回放的消息队列；
- 对产物分片的完整性校验；
- 对任务对象的租户与用户授权；
- 对外部副作用的幂等控制。

## 四、Spring Boot 中的最小落地模型

为避免把某个 SDK 版本的 API 写死在业务层，可以先定义一个很薄的端口。真正的 A2A Java SDK 调用放进基础设施适配器。

```java
/**
 * A2A 任务查询与订阅端口。
 *
 * <p>业务层只依赖稳定语义，不直接感知具体传输协议与 SDK 版本。</p>
 */
public interface A2aTaskClient {

    /**
     * 查询远端任务的当前快照。
     *
     * @param taskId 已持久化的远端任务标识
     * @return 当前任务快照
     */
    RemoteTask getTask(String taskId);

    /**
     * 订阅已有任务，首个元素必须是当前任务快照。
     *
     * @param taskId 已持久化的远端任务标识
     * @return 当前快照及后续更新组成的事件流
     */
    Flux<RemoteTaskEvent> subscribeToTask(String taskId);
}
```

本地至少需要保存任务标识、租户归属、远端地址、本地状态和最后更新时间。不要只把 `taskId` 放在浏览器内存里，否则应用重启后无法恢复观察。

```java
/**
 * 远端 A2A 任务的本地投影。
 *
 * <p>它保存恢复订阅和执行对象级授权所需的最小信息。</p>
 */
public record RemoteTaskProjection(
        String taskId,
        String tenantId,
        URI agentEndpoint,
        RemoteTaskState state,
        Instant remoteUpdatedAt,
        Instant observedAt) {
}
```

如果远端协议对象没有可用于全局比较的版本号，不要自行假设时间戳一定严格递增。业务层可以在单条连接内按接收顺序应用事件；跨连接恢复时，以首个完整 `Task` 快照替换本地投影，再继续消费后续增量。

## 五、实现“订阅优先、查询兜底”的恢复流程

下面的示例故意把 SDK 细节放在 `A2aTaskClient` 后面，重点展示业务决策。

```java
/**
 * 恢复远端任务观察的应用服务。
 *
 * <p>负责订阅重试、快照收敛和轮询降级，不负责重新提交原始任务。</p>
 */
@Service
public class A2aTaskObservationService {

    private static final Logger LOGGER = LoggerFactory.getLogger(A2aTaskObservationService.class);

    private final A2aTaskClient taskClient;
    private final RemoteTaskProjectionRepository projectionRepository;

    public A2aTaskObservationService(A2aTaskClient taskClient,
                                     RemoteTaskProjectionRepository projectionRepository) {
        this.taskClient = taskClient;
        this.projectionRepository = projectionRepository;
    }

    /**
     * 恢复指定任务的观察流程。
     *
     * @param taskId 远端任务标识
     * @param tenantId 当前租户标识，用于对象级授权
     * @return 任务进入终态后完成的异步结果
     */
    public Mono<Void> observe(String taskId, String tenantId) {
        RemoteTaskProjection projection = projectionRepository
                .findByTaskIdAndTenantId(taskId, tenantId)
                .orElseThrow(() -> new AccessDeniedException("当前租户无权访问该任务"));

        // MAIN：重连只恢复观察同一个任务，绝不重新发送原始业务消息。
        return taskClient.subscribeToTask(projection.taskId())
                .doOnNext(event -> projectionRepository.apply(event, tenantId))
                .retryWhen(Retry.backoff(3, Duration.ofSeconds(1))
                        .maxBackoff(Duration.ofSeconds(8))
                        .filter(this::isTransientConnectionFailure)
                        .doBeforeRetry(signal -> LOGGER.info(
                                "A2A 任务订阅准备重试，taskId={}，retry={}",
                                taskId, signal.totalRetries() + 1)))
                .then()
                .onErrorResume(error -> reconcileByGetTask(taskId, tenantId, error));
    }

    /**
     * 订阅无法恢复时查询权威任务快照。
     *
     * @param taskId 远端任务标识
     * @param tenantId 当前租户标识
     * @param subscriptionError 订阅最终失败原因
     * @return 对账完成信号
     */
    private Mono<Void> reconcileByGetTask(String taskId,
                                          String tenantId,
                                          Throwable subscriptionError) {
        LOGGER.error("A2A 任务订阅恢复失败，改用 GetTask 对账，taskId={}", taskId, subscriptionError);
        return Mono.fromCallable(() -> taskClient.getTask(taskId))
                .doOnNext(task -> projectionRepository.replaceWithSnapshot(task, tenantId))
                .then();
    }

    /**
     * 判断异常是否属于可重试的连接故障。
     *
     * @param error 订阅异常
     * @return 网络或传输层瞬时故障返回 true，业务错误返回 false
     */
    private boolean isTransientConnectionFailure(Throwable error) {
        return error instanceof IOException || error instanceof TimeoutException;
    }
}
```

示例中的 `retryWhen` 只重建订阅连接，不会重新执行 Agent 任务。`TaskNotFound`、无权访问、远端不支持流式能力等业务错误不应进入网络重试。

实际项目还应设置整体恢复截止时间。退避次数只是限制请求次数，不能防止每次连接都长时间挂起。

## 六、产物分片比状态事件更难

A2A 流中可能出现 `TaskArtifactUpdateEvent`。产物可以通过追加方式分片传输，并用最后分片标志说明某次构建结束。断线恢复时，客户端需要回答三个问题：

1. 首个任务快照是否包含完整产物；
2. 重连后的分片是重复发送，还是从新位置继续；
3. 本地已经落库的分片如何去重。

稳妥做法是把产物当成可替换的业务对象，而不是简单字符串拼接：

```text
taskId + artifactId + artifactVersion
                 ↓
完整快照替换，或带明确序号的分片合并
                 ↓
校验 lastChunk、总长度与摘要
```

如果协议事件或远端实现没有提供稳定分片序号，就不要发明“按收到次数去重”的规则。此时应优先在任务完成后读取完整 `Task` 产物并替换本地临时内容。对下载文件，还可以由业务扩展提供字节数和 SHA-256 摘要。

## 七、把恢复过程做成状态机

建议为本地观察器定义少量明确状态：

| 本地状态 | 含义 | 下一步 |
| :--- | :--- | :--- |
| `STREAMING` | 正常消费活动流 | 持续应用事件 |
| `RECONNECTING` | 连接中断，正在退避重订阅 | 不重复提交任务 |
| `RECONCILING` | 流式恢复失败，查询任务快照 | 用快照替换投影 |
| `TERMINAL` | 任务已完成、失败、取消或拒绝 | 停止自动订阅 |
| `MANUAL_CHECK` | 无法确认远端状态 | 告警并等待人工处理 |

终态之后不要继续无限重订阅。规范允许终态任务拒绝新的订阅请求，这时 `GetTask` 才是核对最终结果的合适接口。

## 八、常见坑

### 1. 把 SSE 自动重连当成业务恢复

浏览器或 HTTP 客户端能重新建立连接，不代表它知道原来的 `taskId`、租户、认证上下文和远端 Agent 地址。业务恢复信息必须持久化。

### 2. 断线后重新发送消息

这会把“恢复观察”变成“重新执行”。除非业务明确支持幂等提交并确认原任务不存在，否则不要这么做。

### 3. 认为每个进度事件都必须补发

进度是观察信号。恢复后最重要的是得到当前权威状态，而不是执着于重放所有百分比。真正不可丢的业务事实应进入持久化任务状态或审计库。

### 4. 对所有异常无限重试

无权限、任务不存在、能力不支持和参数错误不是瞬时网络故障。无限重试只会制造流量和告警噪声。

### 5. 只按 taskId 查询

`taskId` 是资源标识，不是授权凭据。查询、订阅和取消都应校验当前主体是否有权访问该任务。

### 6. 多实例同时恢复同一订阅

协议允许多个流同时观察一个任务，但应用若让每个实例都更新同一投影，可能造成重复通知和数据库竞争。可以用数据库租约或消费所有权控制“谁负责投影”，同时允许多个只读前端独立观察。

## 九、实践建议与测试清单

上线前至少验证以下场景：

1. 首个订阅事件确实是当前 `Task` 快照；
2. 在状态事件之间主动断网，恢复后本地状态能收敛；
3. 断线期间任务直接进入终态，客户端能通过快照或 `GetTask` 得到结果；
4. 产物分片重复、缺失和乱序时不会拼出错误文件；
5. `TaskNotFound`、无权限和不支持订阅时不会无限重试；
6. 应用重启后能从持久化的 `taskId` 恢复观察；
7. 多实例竞争时不会重复发送业务通知；
8. 认证令牌过期后按安全流程刷新，不把凭据写入日志；
9. 达到整体截止时间后进入明确的待核查状态；
10. 记录订阅持续时间、重连次数、快照对账次数和最终收敛耗时。

推荐关注以下指标：

- `a2a.subscription.reconnect.count`：重订阅次数；
- `a2a.subscription.reconcile.count`：降级查询次数；
- `a2a.task.projection.lag`：本地投影距远端更新时间的延迟；
- `a2a.artifact.integrity.failure`：产物完整性失败次数；
- `a2a.subscription.auth.failure`：订阅授权失败次数。

指标中不要放完整任务内容、Prompt、令牌或产物正文。`taskId` 若可跨系统关联用户，也应按组织的数据治理规则脱敏或哈希化。

## 十、总结

A2A 的 `SubscribeToTask` 为长任务提供了清晰的实时观察入口：检查流式能力、订阅已有任务、先接收当前 `Task` 快照，再消费后续状态与产物更新。

工程上必须再向前一步：把任务和连接分开；持久化恢复所需的任务上下文；只对瞬时连接故障做有界重订阅；恢复后用首个快照收敛；流式不可用时通过 `GetTask` 对账；对产物分片做去重与完整性校验；始终执行对象级授权。

记住一句话：**重连恢复的是观察通道，任务状态要靠快照收敛，不可丢的业务事实要靠持久化保证。**

## 参考资料

- [A2A Protocol 1.0 Specification](https://a2a-protocol.org/latest/specification/)
- [A2A：Streaming and Asynchronous Operations](https://github.com/a2aproject/A2A/blob/main/docs/topics/streaming-and-async.md)
- [A2A Java SDK Releases](https://github.com/a2aproject/a2a-java/releases)
- [A2A Java SDK：JdkA2AHttpClient](https://github.com/a2aproject/a2a-java/blob/main/http-client/src/main/java/org/a2aproject/sdk/client/http/JdkA2AHttpClient.java)
