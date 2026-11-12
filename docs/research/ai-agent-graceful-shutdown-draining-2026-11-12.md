# AI Agent 优雅停机与运行排空研究笔记

> 调研时间：2026-11-12（Asia/Shanghai）
> 调研目标：明确 Spring Boot 服务或 Kubernetes Pod 发布重启时，在途 Agent Run 的安全停机边界，并区分框架原生能力与应用必须自行实现的能力。

## 一、结论摘要

Spring Boot 的优雅停机主要解决“关闭应用上下文时停止接收新 HTTP 请求，并给已有请求一段完成时间”，它不会自动理解一个 Agent Run 的业务状态，也不会自动保存模型—工具循环的检查点。对于可能跨越多个模型调用、工具副作用和异步等待的 Agent，应用仍需要自行实现运行准入、排空状态、协作式取消、安全点检查点和恢复租约。

建议把停机设计成四层：

1. **入口排空**：实例进入 `DRAINING`，不再接收新的 Agent Run。
2. **在途收敛**：短任务允许完成；长任务在模型调用或工具调用之间的安全点保存状态并退出。
3. **副作用保护**：工具执行前复核实例状态、运行租约和幂等键；已经发出的副作用不能仅靠线程中断假定已撤销。
4. **跨实例恢复**：状态写入实例外部持久化存储，新的实例通过租约或 fencing token 接管，而不是依赖被删除 Pod 的内存。

## 二、官方资料事实

### 1. Spring Boot 优雅停机的能力边界

- Spring Boot 官方文档说明：当前支持的嵌入式 Web 服务器默认启用优雅停机；它在关闭应用上下文时发生，并位于停止 `SmartLifecycle` Bean 的早期阶段。宽限期内，已有请求可以完成，不再允许新请求进入。停机等待时间可通过 `spring.lifecycle.timeout-per-shutdown-phase` 配置。[Spring Boot Graceful Shutdown](https://docs.spring.io/spring-boot/reference/web/graceful-shutdown.html)
- 不同服务器拒绝新请求的具体方式可能不同；Tomcat、Jetty 与 Reactor Netty 会在网络层停止接受新请求。IDE 如果没有发送正确的 `SIGTERM`，可能表现为立即停机，而非优雅停机。[Spring Boot Graceful Shutdown](https://docs.spring.io/spring-boot/reference/web/graceful-shutdown.html)
- 由此能确认的边界是：Spring Boot 提供的是 Web 请求和 Spring 生命周期阶段层面的停机协调，文档没有承诺自动持久化任意业务任务或 Agent 执行状态。

### 2. Spring 生命周期的停止顺序

- Spring Framework 官方文档说明，`SmartLifecycle` 可控制启动、停止阶段，并支持异步停止回调 `stop(Runnable callback)`。实现必须在自己的停机流程完成后调用回调，否则生命周期处理器只能等待到超时。[Spring Framework Bean Lifecycle](https://docs.spring.io/spring-framework/reference/core/beans/factory-nature.html#beans-factory-lifecycle-processor)
- 启动时 phase 较小的组件先启动；停止时顺序反转。因此，较大的 phase 会更早停止，适合先关闭 Agent 运行准入，再让其依赖的客户端、数据库连接和遥测组件继续存活一段时间。[Spring Framework Bean Lifecycle](https://docs.spring.io/spring-framework/reference/core/beans/factory-nature.html#beans-factory-lifecycle-processor)
- 官方也提醒，停止通知并不保证在所有场景下都先于销毁回调；只有正常关闭时，生命周期 Bean 才先收到停止通知。因此不能把进程内关闭回调当作唯一的可靠恢复机制。[Spring Framework Bean Lifecycle](https://docs.spring.io/spring-framework/reference/core/beans/factory-nature.html#beans-factory-lifecycle-processor)

### 3. Kubernetes Pod 终止窗口

- Kubernetes 官方文档说明，Pod 删除时通常先向容器主进程发送 TERM，宽限期结束后仍未退出的进程会收到 KILL。默认 `terminationGracePeriodSeconds` 是 30 秒，可按工作负载调整。[Kubernetes Pod Lifecycle](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-termination-flow)
- 如果配置 `preStop`，它会在 TERM 之前执行；`preStop` 所花的时间与应用收到 TERM 后的停机时间共享同一个终止宽限期。生命周期钩子文档明确举例：宽限期 60 秒、钩子耗时 55 秒、应用还需 10 秒时，应用会在正常退出前被终止。[Kubernetes Container Lifecycle Hooks](https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/)
- Pod 进入终止流程后，控制面会处理 EndpointSlice。终止中的端点 `ready` 为 `false`，常规负载均衡不再使用；但端点不是瞬间从 EndpointSlice 中消失，连接排空仍需按实际网络链路验证。[Kubernetes Pod Lifecycle](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-termination-flow)
- Pod 是易失实体；替代 Pod 具有新的 UID，也不保证调度到原节点。因此 Agent 状态若只保存在内存或 Pod 本地临时存储，不能依赖滚动发布后自动延续。[Kubernetes Pod Lifecycle](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/)

### 4. Java 线程池关闭不是业务事务回滚

- Java 8 `ExecutorService.shutdown()` 会停止接收新任务，但已提交任务继续执行；该方法本身不等待任务完成，需配合 `awaitTermination()`。[Java 8 ExecutorService](https://docs.oracle.com/javase/8/docs/api/java/util/concurrent/ExecutorService.html)
- `shutdownNow()` 只是尽力停止正在执行的任务，典型实现依赖线程中断；不响应中断的任务可能不会终止。[Java 8 ExecutorService](https://docs.oracle.com/javase/8/docs/api/java/util/concurrent/ExecutorService.html)
- 因此线程中断只能作为取消信号，不能证明远程 HTTP 调用、数据库写入、邮件发送等副作用已经撤销，也不能证明工具调用从未发生。

### 5. Spring AI 的工具循环与记忆边界

- Spring AI 官方文档描述的工具循环是：模型请求工具，`ToolCallingManager` 执行工具，将结果加入会话历史，再把更新后的历史发给模型，直至模型不再请求工具。[Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- 默认把 `MessageChatMemoryAdvisor` 放在工具循环之外时，它只在循环前加载一次历史，并在循环完成后保存最终用户消息与最终助手消息；它看不到中间工具请求和工具响应。[Spring AI Tool Calling - Memory and the Tool Loop](https://docs.spring.io/spring-ai/reference/api/tools.html#_memory_and_the_tool_loop)
- Spring AI Chat Memory 官方文档还说明，内存实现存在能力差异，例如当前 JDBC Chat Memory 不支持工具调用消息，会在保存时过滤相关消息。[Spring AI Chat Memory](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
- 这些事实意味着：不能把“配置了 ChatMemory”直接等同于“Agent Run 已经具备可恢复检查点”。如果停机发生在工具循环中间，应用必须明确保存运行状态、步骤位置、工具请求、工具结果和副作用凭证；具体持久化模型需按所用 Spring AI 版本与存储实现核验。

## 三、应用侧工程推导

以下内容是基于上述官方事实的工程设计建议，不是 Spring Boot、Kubernetes 或 Spring AI 自动提供的现成功能。

### 1. 建立明确的运行状态机

推荐至少区分：

| 状态 | 含义 | 是否允许新工具调用 |
| --- | --- | --- |
| `RUNNING` | 当前实例正常执行 | 是 |
| `DRAINING` | 实例停止接新 Run，在途 Run 向安全点收敛 | 仅允许完成已批准的当前步骤 |
| `SUSPENDED` | 已保存检查点，等待其他实例恢复 | 否 |
| `COMPLETED` | 任务完成 | 否 |
| `FAILED` | 确定性失败 | 否 |
| `OUTCOME_UNKNOWN` | 副作用请求已发出，但结果无法确认 | 否，先对账 |

`DRAINING` 不应只是内存布尔值。多实例环境应把实例状态和运行租约写入共享控制面，使入口网关、任务消费者和工具执行门禁都能看到同一事实。

### 2. 只在安全点暂停

适合保存检查点并退出的安全点包括：

- 模型响应完整返回后、尚未执行下一工具调用时；
- 工具结果已持久化并完成幂等账本登记后；
- 人工审批或外部异步任务已经进入等待状态时；
- 下一步尚未对外产生不可逆副作用时。

不应把任意线程中断位置当成安全点。特别是工具请求已经发出、响应尚未返回时，应标记为 `OUTCOME_UNKNOWN`，新实例先按幂等键或业务查询接口核对结果，再决定是否继续。

### 3. 停机时间预算必须逐层对齐

建议满足：

```text
Kubernetes terminationGracePeriodSeconds
  > preStop 最大耗时
  + Spring 每阶段停机超时
  + 状态持久化与遥测冲刷余量
```

`preStop` 不宜用固定长时间 `sleep` 消耗大部分宽限期。更可控的做法是：尽快把实例切换为不接新 Run，随后让 TERM 触发 Spring 生命周期停机；实际是否需要 `preStop`，应根据入口、服务发现与负载均衡器的传播行为验证。

### 4. 推荐的停机顺序

1. 把实例状态切换为 `DRAINING`。
2. 拒绝新 Agent Run，停止从消息队列领取新任务。
3. 等待短任务完成；要求长任务在下一个安全点保存检查点。
4. 工具执行前再次检查实例状态、运行租约与授权版本。
5. 等待线程池在限定时间内结束；超时后发送协作式取消信号。
6. 对未完成副作用记录 `OUTCOME_UNKNOWN`，不要直接重试。
7. 冲刷指标、日志和 Trace，调用 `SmartLifecycle` 停止回调。
8. 新实例通过租约或 fencing token 接管可恢复任务。

### 5. 适用与不适用边界

适用：

- Spring Boot Agent 服务运行于 Kubernetes，且会滚动发布或弹性缩容；
- 单次任务可能跨越多个模型与工具调用；
- 工具包含写操作，要求避免停机后重复执行；
- 任务需要在其他实例继续，而不是让用户重新发起。

不适用或可简化：

- 纯同步、只读、极短的问答请求，可主要依赖 Web 服务器优雅停机；
- 离线一次性批处理可能更适合 Job/工作流引擎自身的重试与检查点机制；
- 没有外部副作用、允许失败后完整重跑的实验任务，无需引入复杂接管协议。

## 四、建议验证清单

1. 在真实容器环境向 Pod 发送 TERM，不要只用 IDE 的停止按钮。
2. 在模型调用前、工具调用中、工具返回后、等待审批时分别触发停机。
3. 验证进入 `DRAINING` 后，新 Run 被明确拒绝或转发，而不是静默排队。
4. 验证 `terminationGracePeriodSeconds` 到期前能完成检查点保存和日志冲刷。
5. 模拟不响应线程中断的工具，确认最终进入 `OUTCOME_UNKNOWN` 而不是重复调用。
6. 同时启动新旧实例，确认只有持有有效租约或 fencing token 的实例可以继续执行。
7. 检查持久化内容是否足以恢复工具循环，而不只是保存最终聊天消息。

## 五、主要参考资料

- [Spring Boot：Graceful Shutdown](https://docs.spring.io/spring-boot/reference/web/graceful-shutdown.html)
- [Spring Framework：Customizing the Nature of a Bean / SmartLifecycle](https://docs.spring.io/spring-framework/reference/core/beans/factory-nature.html#beans-factory-lifecycle-processor)
- [Kubernetes：Pod Lifecycle / Pod Termination Flow](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-termination-flow)
- [Kubernetes：Container Lifecycle Hooks](https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/)
- [Java SE 8：ExecutorService](https://docs.oracle.com/javase/8/docs/api/java/util/concurrent/ExecutorService.html)
- [Spring AI：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI：Chat Memory](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
