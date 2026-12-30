---
title: AI Agent 运行准入控制入门：第一次模型调用前，先判断系统接不接得住
description: 面向 Java 与 Spring Boot 初学者，讲清 Agent Run 的并发许可、有限队列、租户配额、明确拒绝与可观测性落地。
date: 2026-11-05
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Java
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI Agent 运行准入控制入门：第一次模型调用前，先判断系统接不接得住

普通接口的 QPS 明明不高，Agent 服务为什么还是会越来越慢，最后连健康检查都超时？

常见原因是：一次 Agent Run 不是一次短请求。它可能持续几分钟，期间反复调用模型和工具。新任务持续进入、旧任务迟迟不结束，并发运行数和等待队列就会不断增长。

解决这类问题，不能只靠入口限流。应用需要在**第一次模型调用之前**做运行准入：限制同时运行数，限制等待任务数，按租户分配容量，并在系统饱和时明确拒绝。

> 版本与边界说明：本文依据当前 Spring AI Tool Calling 与 Observability 官方文档说明工具调用循环和观测能力。本文的运行准入状态机、租户配额和全局许可是应用侧设计，不是 Spring AI 的开箱即用 API。示例容量仅用于解释机制，生产值必须通过压测和下游配额测量确定。

## 一、背景：为什么低 QPS 也会把 Agent 服务拖垮

假设入口每秒只收到 2 个请求，看起来压力并不大。但每条任务平均运行 60 秒，那么稳定状态下就可能同时存在约 120 条运行。若其中一些任务还会调用慢工具或多次重试，实际占用会更高。

Spring AI 的工具调用流程可能是：

```text
用户请求
  -> 第一次模型调用
  -> 模型请求工具
  -> 应用执行工具
  -> 工具结果回到模型上下文
  -> 再次调用模型
  -> 完成，或继续下一轮
```

因此，一次入口请求可能消耗多次模型调用、多个下游连接和较长的运行时间。只限制“每秒进来多少请求”，并不能限制“当前还有多少任务没有结束”。

真正需要回答的问题是：

> 在创建可执行任务并调用模型之前，系统是否还有能力承担这条完整运行？

## 二、小白先理解：运行准入控制是什么

运行准入控制可以类比餐厅取号：

- 餐厅座位对应同时运行许可；
- 等位区对应有限队列；
- 等位区也满时，新顾客会被明确告知暂时无法接待；
- 不能让顾客无限站在门口，也不能悄悄把取号单扔掉。

对 Agent 服务而言，一条运行通常经历以下状态：

```text
RECEIVED
  ├──> ADMITTED -> RUNNING -> SUCCEEDED / FAILED / CANCELLED
  ├──> QUEUED -> ADMITTED -> RUNNING
  └──> REJECTED
```

几个状态必须区分清楚：

| 状态 | 含义 | 系统是否承诺执行 |
| --- | --- | --- |
| `RECEIVED` | 已收到请求，尚未决定是否接收 | 否 |
| `QUEUED` | 已持久化进入可靠队列 | 是 |
| `ADMITTED` | 已取得运行许可，尚未首次调用模型 | 是 |
| `RUNNING` | 正在执行模型或工具步骤 | 是 |
| `REJECTED` | 容量不足，本次未接收 | 否 |

不要在还没拿到许可时就把任务标记成 `RUNNING`，否则监控和用户都会看到一批永远不真正执行的“运行中任务”。

## 三、它和限流、预算、舱壁有什么区别

这些机制解决的问题不同：

| 机制 | 控制对象 | 回答的问题 |
| --- | --- | --- |
| 入口限流 | 单位时间内的请求 | 每秒最多接收多少请求 |
| 运行准入 | 整次 Agent Run | 当前还能否启动或排队一个长任务 |
| 运行预算 | 已启动的单次运行 | 最多消耗多少时间、Token 和工具调用 |
| 工具舱壁 | 某类工具调用 | 一个慢工具最多占用多少线程或连接 |
| 熔断 | 持续失败的下游 | 是否暂时停止继续调用 |

运行准入不能替代其他机制。任务获准启动后，仍然需要运行预算控制循环，也需要为数据库、浏览器和 MCP 工具配置独立舱壁。

## 四、适用场景与不适用场景

### 适用场景

- 一条 Agent Run 会执行多轮模型和工具调用；
- 单次运行可能持续数秒到数分钟；
- 多个租户共享模型配额、线程池、数据库连接或浏览器实例；
- 异步执行存在任务积压风险；
- 过载时需要返回可解释、可重试的业务结果。

### 不适用场景

- 单次、短耗时、没有工具循环的普通聊天接口，常规限流与超时可能已经足够；
- 本地 `Semaphore` 不能直接充当多实例集群的全局并发真相；
- 内存队列不能承诺跨进程重启保留任务；
- 虚拟线程只能降低线程成本，不能增加模型配额、连接池或第三方 API 容量；
- 准入控制不能替代身份认证、工具权限或业务资格校验。

## 五、工程落地：先设计三道门

建议在首次模型调用前按顺序检查：

1. **业务资格门**：租户、用户和任务类型是否合法；
2. **租户配额门**：该租户当前运行数是否达到上限；
3. **全局容量门**：运行许可和等待队列是否还有空间。

任意一项失败都应返回稳定的结构化原因，例如：

```json
{
  "code": "RUN_CAPACITY_EXHAUSTED",
  "message": "当前 Agent 运行容量已满，请稍后重试",
  "retryable": true
}
```

如果系统没有可靠队列，就不要返回“已排队”。诚实的 `REJECTED` 比虚假的 `QUEUED` 更容易恢复。

## 六、Spring Boot 单实例最小实现

下面示例使用信号量限制整次运行并发，并用 `ThreadPoolTaskExecutor` 的有限队列限制本地等待数。

### 1. 配置有界执行器

```java
/**
 * Agent 运行执行器配置。
 *
 * <p>适用于单实例内的异步 Agent Run。核心协作对象包括运行准入器、
 * Agent 编排服务和应用关闭生命周期。</p>
 */
@Configuration
public class AgentRunExecutorConfiguration {

    /**
     * 创建 Agent Run 专用的有界执行器。
     *
     * @return 具有有限线程和有限队列的任务执行器
     */
    @Bean
    public ThreadPoolTaskExecutor agentRunExecutor() {
        ThreadPoolTaskExecutor executor = new ThreadPoolTaskExecutor();
        executor.setCorePoolSize(8);
        executor.setMaxPoolSize(8);
        executor.setQueueCapacity(16);
        executor.setThreadNamePrefix("agent-run-");
        // MAIN：线程和队列同时有界，饱和时必须暴露拒绝结果。
        executor.setRejectedExecutionHandler(new ThreadPoolExecutor.AbortPolicy());
        executor.initialize();
        return executor;
    }
}
```

JDK 官方文档指出，有界队列配合有限最大线程数有助于防止资源耗尽；线程与队列都饱和时，默认 `AbortPolicy` 会抛出 `RejectedExecutionException`。Spring Framework 也明确提醒，无界队列会持续积压，并使 `maxPoolSize` 基本失去扩容意义。

### 2. 在首次模型调用前取得许可

```java
/**
 * Agent 运行准入控制器。
 *
 * <p>负责在第一次模型调用前占用整次运行许可，并确保所有结束路径释放许可。
 * 该实现只保证单实例内的容量边界。</p>
 */
@Component
public class AgentRunAdmissionController {

    private final Semaphore acceptedCapacityPermits = new Semaphore(24);
    private final ThreadPoolTaskExecutor agentRunExecutor;

    public AgentRunAdmissionController(ThreadPoolTaskExecutor agentRunExecutor) {
        this.agentRunExecutor = agentRunExecutor;
    }

    /**
     * 提交一条已经通过身份与业务资格校验的 Agent 运行。
     *
     * @param runId 运行唯一标识
     * @param task 包含完整 Agent 编排流程的任务
     * @throws RunCapacityExhaustedException 当前没有可用运行容量
     */
    public void submit(String runId, Runnable task) {
        // MAIN：必须先取得整次运行许可，之后才能进入模型调用流程。
        if (!acceptedCapacityPermits.tryAcquire()) {
            throw new RunCapacityExhaustedException(runId);
        }

        try {
            agentRunExecutor.execute(() -> {
                try {
                    task.run();
                }
                finally {
                    // MAIN：成功、失败和取消都必须归还许可。
                    acceptedCapacityPermits.release();
                }
            });
        }
        catch (TaskRejectedException exception) {
            // MAIN：提交失败时任务没有运行，必须立即归还已经占用的许可。
            acceptedCapacityPermits.release();
            throw new RunCapacityExhaustedException(runId, exception);
        }
    }
}
```

示例故意没有添加默认值、静默降级或吞异常。容量不足就是明确的业务状态，应尽早暴露。

上面的 24 个许可对应“8 个运行中 + 最多 16 个本地排队中”，所以它限制的是应用已经接受的总容量；真正的同时运行数由 8 个工作线程控制。生产设计应明确选择一种语义：

- **只允许立即运行**：许可数等于工作并发数，满载时快速拒绝；
- **允许有限排队**：先把任务可靠持久化，再由调度器取得运行许可；
- **本地短队列削峰**：许可覆盖“运行中 + 排队中”，并把两者分别计量。

不要在没有定义状态语义时同时叠加信号量和线程池队列，否则容易出现“队列有空位但许可拿不到”的重复边界。

## 七、多租户与多实例怎么处理

单个全局信号量无法保证公平。若大租户一次提交 100 条任务，可能占满所有许可和队列。

更合理的准入顺序是：

```text
租户并发配额
  -> 全局并发许可
  -> 可靠队列或本地有界执行器
  -> 首次模型调用
```

多实例部署时，每台机器各配置 8 个许可，3 个实例就可能形成 24 个总并发。如果下游模型只允许 10 个并发，这种“实例内正确、集群级失控”仍会过载。

可选方案包括：

- 使用支持消费者并发配置的外部任务队列；
- 在数据库或分布式协调组件中维护带租约的共享许可；
- 由独立调度器统一分配任务到工作节点。

共享许可必须考虑实例崩溃后的过期与回收，不能只做一个永不过期的分布式计数器。

## 八、可观测性：至少记录这些指标

仅看 HTTP 请求量不足以解释 Agent 是否过载。建议记录：

| 指标 | 类型 | 用途 |
| --- | --- | --- |
| 当前运行数 | Gauge | 判断是否长期贴近上限 |
| 当前等待数 | Gauge | 判断队列是否持续积压 |
| 准入成功总数 | Counter | 计算接收速率 |
| 按原因拒绝总数 | Counter | 区分租户配额与全局容量不足 |
| 排队时长 | Timer | 识别“没有拒绝但已经不可用” |
| 运行时长 | Timer | 估算容量与发现长尾任务 |

Spring AI 的 `spring.ai.tool` Observation 可以帮助定位哪类工具拖慢运行，但它不能代替运行级指标。Micrometer 官方也提醒，Gauge 只反映采样时的当前值；累计事件应使用 Counter 或 Timer。

## 九、常见坑

### 1. 只限制入口 QPS

到达速率很低，但运行持续时间很长时，未完成任务仍会持续累积。要同时观察并发运行数和排队时长。

### 2. 使用无界队列

无界队列把过载伪装成等待，最终表现为高内存、超长延迟和批量超时。有限队列配合明确拒绝更可控。

### 3. 使用静默丢弃策略

`DiscardPolicy` 会让调用方误以为任务已接收。Agent 任务通常有业务状态，不能无声消失。

### 4. 未评估就使用 `CallerRunsPolicy`

它可能让长时间的 Agent 流程退回 HTTP 请求线程或消息消费线程执行，反向拖垮入口。

### 5. 许可只在成功路径释放

模型异常、工具异常、取消和任务提交失败都会泄漏许可。释放必须覆盖所有结束路径。

### 6. 把本地上限当成集群上限

扩容实例会线性放大总并发。集群容量必须基于共享许可或外部队列控制。

### 7. 把运行准入当成工具舱壁

运行获准后，慢工具仍可能占满数据库连接或浏览器实例。不同故障域仍需独立舱壁。

## 十、实践建议与验证清单

上线前至少验证：

1. 并发提交超过运行许可时，多余任务稳定返回容量不足；
2. 线程和有限队列都满时，任务不会静默丢失；
3. 任务成功、失败、取消和提交异常后，许可都会释放；
4. 单个租户达到配额后，其他租户仍能运行；
5. 慢模型和慢工具出现时，排队时长与拒绝指标能及时报警；
6. 多实例扩容后，集群总并发不会突破模型和下游容量；
7. 应用重启后，`QUEUED` 任务的持久化承诺仍然成立。

容量值不要照抄示例。可以从“下游允许并发数、平均运行时长、P95 运行时长、可接受排队时间、租户优先级”五项数据开始压测，再逐步调整。

## 十一、总结

AI Agent 的过载问题，核心不只是“每秒来了多少请求”，而是“当前有多少长任务仍未结束”。

运行准入控制应发生在第一次模型调用之前，并同时具备：

- 有限的运行并发；
- 有限且语义明确的等待队列；
- 租户和全局两级容量边界；
- 容量不足时的明确拒绝；
- 成功、失败和取消路径上的许可释放；
- 运行数、等待数、拒绝数与排队时长指标。

先让系统学会在过载时诚实地说“现在接不住”，再谈更复杂的 Agent 编排。可预测的拒绝，远好于把所有任务都接进来后一起超时。

## 参考资料

- [Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
- [Java 8 ThreadPoolExecutor API](https://docs.oracle.com/javase/8/docs/api/java/util/concurrent/ThreadPoolExecutor.html)
- [Spring Framework Task Execution and Scheduling](https://docs.spring.io/spring-framework/reference/integration/scheduling.html)
- [Spring Boot Task Execution and Scheduling](https://docs.spring.io/spring-boot/reference/features/task-execution-and-scheduling.html)
- [Resilience4j Bulkhead](https://resilience4j.readme.io/docs/bulkhead)
- [Micrometer Counters](https://docs.micrometer.io/micrometer/reference/concepts/counters.html)
- [Micrometer Gauges](https://docs.micrometer.io/micrometer/reference/concepts/gauges.html)
