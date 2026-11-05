# AI Agent 运行准入控制：一手资料调研

> 调研日期：2026-11-02
>
> 最近复核：2026-11-05
>
> 面向读者：具备 Java / Spring Boot 基础、刚接触 AI Agent 工程化的开发者
> 推荐文章主题：《AI Agent 运行准入控制入门：别让长任务把队列和线程池撑爆》

## 一、选题结论

近期 AI Agent 文章已经覆盖工具舱壁、工具熔断、运行时预算、限流重试、超时取消和水平扩展，但尚未专门回答一个更靠前的问题：**一条新的 Agent Run 在调用第一个模型之前，是否应该获准启动？**

该问题与“工具舱壁隔离”不重复：

| 控制层 | 控制对象 | 主要问题 |
| --- | --- | --- |
| 运行准入 | 整次 Agent Run | 当前是否还有容量接收一个可能持续多轮的新任务 |
| 工具舱壁 | 某类工具调用 | 某个慢依赖是否会耗尽共享线程或连接 |
| 工具调用上限 | 单次运行内的工具次数 | 模型循环是否失控 |
| 运行时预算 | 已启动任务的时间、Token、调用次数 | 任务启动后还能消耗多少资源 |

Spring AI 的工具调用会形成“模型调用—工具执行—再次调用模型”的循环，直到模型不再请求工具；因此一个入口请求不一定只消耗一次模型调用或一次线程占用。[Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)

> 版本边界：以上流程按 2026-11-05 访问到的 Spring AI 2.0 参考文档描述。Spring AI 1.x 的工具执行循环位于 `ChatModel` 内部，2.0 则由 `ChatClient` 中的 `ToolCallingAdvisor` 驱动；若项目仍使用 1.x，应以对应版本文档核对接入点，但“首次模型调用前完成运行准入”的工程边界不变。

**工程推导：** 对长生命周期 Agent，仅在 HTTP 入口做每秒请求限流不够。应用还需要在创建运行记录、提交异步任务或首次调用模型之前，按全局、租户和任务类型检查并发运行数与等待队列容量；容量耗尽时应明确拒绝或返回排队状态，不能把任务无限堆进内存队列。

## 二、来源事实

### 2.1 Agent Run 的资源占用不是一次普通接口调用

Spring AI 官方文档说明，`ToolCallingAdvisor` 会把模型返回的工具请求交给 `ToolCallingManager` 执行，将工具结果追加到会话历史，再次调用模型；这个过程会持续到模型返回不含工具调用的响应。[Spring AI Tool Calling：The Tool Calling Loop](https://docs.spring.io/spring-ai/reference/api/tools.html#_the_tool_calling_loop)

Spring AI 同时提供单工具和总工具调用次数限制，用于防止单轮中的失控循环；官方当前文档列出了 `max-calls-per-tool-default` 与 `max-total-tool-calls` 等配置。[Spring AI Tool Calling：Tool Call Limits](https://docs.spring.io/spring-ai/reference/api/tools.html#_tool_call_limits)

**工程推导：** 工具调用上限只能限制“已获准运行的单个任务”，不能决定系统能否同时接收更多任务。若 1000 个任务都各自合法地执行 10 次调用，系统仍可能过载，因此必须另设运行级准入边界。

### 2.2 有界队列与拒绝策略是明确的容量边界

JDK 8 `ThreadPoolExecutor` 官方 API 指出，有界队列配合有限的最大线程数有助于防止资源耗尽；当线程上限和工作队列都饱和时，新任务会交给 `RejectedExecutionHandler` 处理。默认 `AbortPolicy` 会抛出 `RejectedExecutionException`。[Java 8 ThreadPoolExecutor](https://docs.oracle.com/javase/8/docs/api/java/util/concurrent/ThreadPoolExecutor.html)

Spring Framework 官方文档进一步说明：任务提交时先使用核心线程，然后进入队列；队列满后才增长到最大线程数；线程和队列均满时拒绝任务。文档也明确提醒，无界队列通常不是理想配置，因为持续积压可能导致 `OutOfMemoryError`，而且无界队列会让 `maxPoolSize` 实际失去扩容作用。[Spring Framework Task Execution and Scheduling](https://docs.spring.io/spring-framework/reference/integration/scheduling.html)

Spring Boot 官方文档提供 `spring.task.execution.pool.max-size`、`queue-capacity` 和 `keep-alive` 等配置，并说明设置有限 `queue-capacity` 后，队列满时线程池才会增长到最大线程数。[Spring Boot Task Execution and Scheduling](https://docs.spring.io/spring-boot/reference/features/task-execution-and-scheduling.html)

**工程推导：** Agent 异步执行器应使用有限队列，并把拒绝转换成稳定的业务结果，例如 `RUN_CAPACITY_EXHAUSTED` 或 HTTP 429/503。禁止使用静默丢弃策略，因为调用方会误以为任务已经接收；也不应未经评估直接使用 `CallerRunsPolicy`，否则模型循环可能退回 Web 请求线程执行，延长连接占用并扩大故障。

### 2.3 并发许可与线程池队列解决不同问题

Resilience4j 官方 Bulkhead 文档提供两类实现：基于信号量的 `SemaphoreBulkhead`，以及使用固定线程池和有界队列的 `FixedThreadPoolBulkhead`。其核心参数包括最大并发执行数 `maxConcurrentCalls` 和饱和时最长等待时间 `maxWaitDuration`。[Resilience4j Bulkhead](https://resilience4j.readme.io/docs/bulkhead)

**工程推导：** 若 Agent Run 已由外部任务系统执行，可以用信号量式许可只控制“同时运行数”；若应用本身负责异步调度，则还要明确线程池和队列容量。并发许可不是持久队列，进程重启后不会保留等待任务。

此外，Resilience4j 的 `BulkheadRegistry` 与 `ThreadPoolBulkheadRegistry` 都是进程内注册表。**工程推导：** 多实例部署时，不能把单实例 Bulkhead 的计数误认为全局运行配额；需要由外部队列、共享协调组件或按实例切分后的容量计划承担全局约束。

### 2.4 可观测性不能只看请求总数

Micrometer 官方文档说明，Counter 表示累计次数，并建议通过一段时间内的速率观察异常，而不是只看随进程寿命增长的绝对值。[Micrometer Counters](https://docs.micrometer.io/micrometer/reference/concepts/counters.html)

Micrometer Gauge 用于观测某个对象的当前值；官方文档提醒 Gauge 通常只保留被观测对象的弱引用，若对象被回收，指标可能变为 `NaN` 或消失。[Micrometer Gauges](https://docs.micrometer.io/micrometer/reference/concepts/gauges.html)

Spring AI 会为工具调用记录名为 `spring.ai.tool` 的 Micrometer Observation，其中包含执行时长等信息。[Spring AI Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)

**工程推导：** 运行准入至少应记录：当前运行数、等待数、准入成功数、按原因拒绝数、排队时长、运行时长、租户维度的容量占用，以及最终完成、失败、取消比例。工具级 `spring.ai.tool` 指标可用于解释运行为何变慢，但不能代替运行级指标。

## 三、推荐的工程模型

### 3.1 三道准入门

建议在第一次模型调用之前依次检查：

1. **身份与业务资格门**：租户、用户和任务类型是否合法；
2. **配额门**：该租户或用户是否超过并发 Run 上限；
3. **容量门**：全局运行许可和等待队列是否仍有空间。

只有三道门全部通过，才能创建可执行任务并占用许可。任何一项失败都应返回结构化原因，不要创建一个永远不会执行的“假 RUNNING”记录。

### 3.2 最小状态机

```text
RECEIVED
  -> ADMITTED -> RUNNING -> SUCCEEDED / FAILED / CANCELLED
  -> QUEUED -> ADMITTED -> RUNNING
  -> REJECTED
```

状态边界应明确：

- `QUEUED` 表示任务已被持久化并承诺后续调度；
- `REJECTED` 表示系统没有接受执行责任，调用方可以稍后重新提交；
- `ADMITTED` 表示已取得运行许可，但尚未开始第一次模型调用；
- 许可必须在成功、失败、取消和启动异常时释放。

### 3.3 Java / Spring Boot 示例边界

下面代码表达运行级准入的最小职责，不是 Spring AI 内置 API：

```java
/**
 * Agent 运行准入器，负责在首次模型调用前控制整次运行的并发容量。
 * 适用于同一应用实例内的轻量准入；多实例部署需要共享许可或外部队列。
 */
public class AgentRunAdmissionController {

    private final Semaphore globalPermits;
    private final ThreadPoolTaskExecutor agentRunExecutor;

    /**
     * 尝试接收一条新的 Agent 运行。
     *
     * @param runId 运行唯一标识
     * @param task 已完成身份与业务资格校验的运行任务
     * @throws RunCapacityExhaustedException 当前没有可用运行容量
     */
    public void submit(String runId, Runnable task) {
        // MAIN：准入必须发生在第一次模型调用之前，容量不足时立即暴露。
        if (!globalPermits.tryAcquire()) {
            throw new RunCapacityExhaustedException(runId);
        }

        try {
            agentRunExecutor.execute(() -> {
                try {
                    task.run();
                }
                finally {
                    globalPermits.release();
                }
            });
        }
        catch (TaskRejectedException exception) {
            globalPermits.release();
            throw new RunCapacityExhaustedException(runId, exception);
        }
    }
}
```

示例有意保留两个独立边界：信号量控制整次运行并发，`ThreadPoolTaskExecutor` 的有限队列控制本地等待容量。正式实现还应使用项目现有异常体系、持久化状态机和租户配额组件。

## 四、适用场景与不适用场景

### 4.1 适用场景

- Agent 可能执行多轮模型与工具调用，单次运行持续数秒到数分钟；
- 同一服务承载多个租户，需要避免单个租户占满全部运行槽位；
- 运行通过异步线程池或任务队列执行，存在积压风险；
- 模型、数据库连接、浏览器实例或第三方 API 有明确并发上限；
- 系统需要在过载时快速返回可解释、可重试的结果。

### 4.2 不适用或不能单独解决的场景

- 单次、短耗时、无工具循环的普通聊天接口，可能只需要常规限流和超时；
- 运行准入不能替代每租户鉴权、工具权限、运行预算或工具舱壁；
- 本地 `Semaphore` 不适合直接作为多实例全局并发真相；
- 内存队列不适合承诺需要跨重启保留的长任务；
- 虚拟线程可以降低线程占用成本，但不会自动增加数据库连接、模型配额或第三方 API 容量，因此不能替代准入控制。

## 五、常见坑

1. **只做每秒请求限流。** 请求速率低，但任务持续很久时，并发运行数仍会不断增长。
2. **使用无界队列。** 过载被隐藏为越来越长的等待和内存占用，直到进程失稳。
3. **容量不足时静默丢弃。** 调用方已收到“接收成功”，任务却永远不会运行。
4. **把 `CallerRunsPolicy` 当通用方案。** 长 Agent 可能在 HTTP 或消息消费线程中同步执行，反向拖垮入口。
5. **先创建 `RUNNING` 再抢许可。** 容量不足时会产生大量虚假的运行中任务。
6. **许可只在成功路径释放。** 异常和取消会永久泄漏并发槽位。
7. **所有租户共享一个先到先得队列。** 大租户可以占满队列，使小租户长期饥饿。
8. **每个实例各自配置上限却当成全局上限。** 扩容实例后，系统总并发会按实例数放大。
9. **只看队列长度。** 还需要观察排队时长、运行时长、拒绝原因和各租户占用。
10. **混淆运行准入与工具舱壁。** Run 获准启动后，仍要为数据库、浏览器、MCP 等工具设置独立容量边界。

## 六、验证建议

正式文章可设计以下测试：

1. 并发提交超过全局许可，确认多余任务稳定返回容量不足；
2. 填满执行器线程和有限队列，确认触发明确拒绝且许可没有泄漏；
3. 运行任务抛异常或被取消，确认许可最终释放；
4. 单个租户达到配额时，其他租户仍可获准；
5. 多实例部署下，验证全局许可不会随实例数意外放大；
6. 模拟慢模型和慢工具，确认排队时长、拒绝数和运行时长指标可观测；
7. 重启应用，确认持久化队列中的任务状态和本地内存队列语义没有混淆。
8. 同时调整实例数与单实例许可，确认全局最大并发不会因为水平扩容而无意放大。

## 七、建议文章主线

1. 从“普通接口 QPS 不高，Agent 服务为什么仍然被拖垮”切入；
2. 解释一次 Run 可能包含多次模型与工具调用；
3. 区分入口限流、运行准入、运行预算和工具舱壁；
4. 用有界线程池与信号量实现单实例最小版本；
5. 增加租户公平、持久队列和多实例全局许可边界；
6. 展示结构化拒绝结果与指标；
7. 用容量压测验证“拒绝得足够早”，而不是只验证成功吞吐。

## 八、主要参考资料

以下均为官方文档或 JDK 官方 API：

1. [Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
2. [Spring AI Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
3. [Java 8 ThreadPoolExecutor API](https://docs.oracle.com/javase/8/docs/api/java/util/concurrent/ThreadPoolExecutor.html)
4. [Spring Framework Task Execution and Scheduling](https://docs.spring.io/spring-framework/reference/integration/scheduling.html)
5. [Spring Boot Task Execution and Scheduling](https://docs.spring.io/spring-boot/reference/features/task-execution-and-scheduling.html)
6. [Resilience4j Bulkhead](https://resilience4j.readme.io/docs/bulkhead)
7. [Micrometer Counters](https://docs.micrometer.io/micrometer/reference/concepts/counters.html)
8. [Micrometer Gauges](https://docs.micrometer.io/micrometer/reference/concepts/gauges.html)
9. [Spring AI 2.0 Upgrade Notes](https://docs.spring.io/spring-ai/reference/upgrade-notes.html)

## 九、最终判断

“AI Agent 运行准入控制”与近期文章重复度低，工程问题明确，也容易通过 Java 并发工具和 Spring Boot 执行器讲清楚。文章的核心结论应是：**准入控制发生在第一次模型调用之前；有限并发、有限队列和明确拒绝共同构成容量边界；工具舱壁与运行预算仍需保留。**

需要明确标注的不确定性是：Spring AI 提供工具循环和观测能力，但本文的运行级准入状态机、租户公平策略与全局许可属于应用侧设计，不是 Spring AI 开箱即用功能；具体容量值必须依据压测、模型限额和下游资源测量确定，不能照抄示例数字。
