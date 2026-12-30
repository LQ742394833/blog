---
title: AI Agent 优雅停机入门：发布重启时，别把运行中的任务直接截断
description: 面向 Java 与 Spring Boot 初学者，讲清 Agent 运行排空、安全点检查点、结果未知处理与 Kubernetes 停机时间预算。
date: 2026-11-12
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Spring Boot
  - Kubernetes
  - 优雅停机
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI Agent 优雅停机入门：发布重启时，别把运行中的任务直接截断

普通接口在几十毫秒内结束，Spring Boot 的优雅停机通常足以等它返回。Agent Run 却可能经历多轮模型调用、工具写操作、人工审批和异步等待；如果发布时直接终止进程，系统可能既不知道任务停在哪一步，也不知道最后一次工具调用是否已经生效。

因此，Agent 的优雅停机不能只理解为“多等 30 秒”。更可靠的目标是：**先停止接收新 Run，再让在途 Run 在业务安全点保存状态；对结果不明的副作用先对账，最后由新实例按租约接管。**

> 版本与边界说明：本文依据 2026-11-12 可访问的 Spring Boot、Spring Framework、Kubernetes、Java 8 和 Spring AI 官方资料。文中的 Agent 状态机、检查点表和接管协议是应用侧工程设计，不是 Spring Boot 或 Spring AI 自动提供的现成功能。

## 一、背景：Web 请求停得住，不等于 Agent 能恢复

一次订单处理 Agent 可能执行：

```text
接收目标 -> 查询库存 -> 模型制定计划 -> 创建订单
        -> 等待人工审批 -> 扣减库存 -> 生成结果
```

假设 Pod 在“扣减库存”的 HTTP 请求发出后收到终止信号：

- 线程可能被中断，但远端库存系统仍可能完成扣减；
- Chat Memory 可能只保存了最终聊天消息，没有保存中间工具状态；
- 新 Pod 如果从上一步重跑，可能再次扣减；
- 如果只把任务标记为失败，又可能遗漏已经发生的业务事实。

Spring Boot 的优雅停机会在关闭应用上下文时停止接收新请求，并给已有请求完成时间。它解决的是 Web 服务器和 Spring 生命周期层面的协调，**不会自动理解 Agent 的步骤、工具副作用与恢复位置**。

## 二、小白先分清四个概念

| 概念 | 负责什么 | 不负责什么 |
| --- | --- | --- |
| Web 优雅停机 | 停止接收新请求，等待已有请求结束 | 不保存 Agent 业务状态 |
| 运行排空 | 停止新 Run，让在途 Run 收敛 | 不保证远端副作用被撤销 |
| 检查点 | 保存可恢复的步骤、输入和结果 | 不等同于聊天记录 |
| 运行接管 | 由新实例继续未完成任务 | 不能绕过租约和幂等校验 |

### Chat Memory 为什么不是检查点

Spring AI 的工具循环会把工具请求、执行结果继续交给模型。官方文档同时说明，默认把 `MessageChatMemoryAdvisor` 放在工具循环外时，它通常只在循环开始前加载历史，在循环结束后保存最终消息；某些 Chat Memory 存储实现还会过滤工具调用消息。

所以，“能记住用户聊过什么”和“能从第 4 步安全恢复”是两个不同问题。可恢复检查点至少要记录：

- `runId`、当前步骤和状态版本；
- 已确认的模型输出或结构化计划；
- 工具调用标识、幂等键、请求摘要与结果；
- 授权版本、运行租约和 fencing token；
- 下一步动作，以及是否存在结果未知的副作用。

## 三、适用场景与不适用场景

### 适合完整排空方案

- Agent 运行在 Kubernetes，并会滚动发布或弹性缩容；
- 单次任务跨越多轮模型调用、工具调用或人工审批；
- 工具包含创建订单、发送通知、修改数据等副作用；
- 任务中断后需要由其他实例继续，而不是让用户重新发起。

### 可以简化的场景

- 纯同步、只读且很短的一问一答；
- 没有外部副作用，失败后允许从头重跑的实验任务；
- 已由工作流引擎或批处理平台提供可靠检查点、租约和重试语义。

不要为了一个只读问答接口引入复杂接管协议；也不要让有写操作的长任务只依赖 Web 服务器等待。

## 四、核心状态机：先排空，再停止

建议至少区分以下状态：

| 状态 | 含义 | 是否允许发起新工具调用 |
| --- | --- | --- |
| `RUNNING` | 正常执行 | 是 |
| `DRAINING` | 实例停止接新 Run，在途任务向安全点收敛 | 只允许完成当前已批准步骤 |
| `SUSPENDED` | 检查点已保存，等待接管 | 否 |
| `COMPLETED` | 任务成功完成 | 否 |
| `FAILED` | 已确认的确定性失败 | 否 |
| `OUTCOME_UNKNOWN` | 请求已发出，但副作用结果不明 | 否，必须先对账 |

```text
RUNNING --收到 TERM--> DRAINING
   |                       |
   | 正常完成              | 到达安全点并保存
   v                       v
COMPLETED               SUSPENDED --新实例持租约恢复--> RUNNING
                           |
                           | 副作用结果无法确认
                           v
                    OUTCOME_UNKNOWN --对账后--> RUNNING / COMPLETED / FAILED
```

`DRAINING` 不应只存在于旧 Pod 的内存里。多实例系统应把实例排空状态与运行租约放在共享存储中，使入口、任务消费者和工具执行门禁看到同一个事实。

## 五、什么是 Agent 的安全点

安全点不是“线程刚好停下来的位置”，而是业务状态已经一致、下一步能够被明确描述的位置。

适合暂停的位置包括：

- 一次完整模型响应已收到，尚未执行下一工具；
- 工具结果已落库，并完成幂等账本登记；
- 任务已进入人工审批或外部异步等待；
- 下一步尚未产生不可逆副作用。

不安全的位置是：工具请求已经发出，但响应还没有返回。此时不能把任务简单退回“未执行”，应进入 `OUTCOME_UNKNOWN`，新实例先使用幂等键或业务查询接口核对真实结果。

## 六、Spring Boot 落地：用生命周期组件关闭准入

下面示例只负责展示停机控制面的职责：进入排空、等待安全点、请求协作式暂停。检查点存储、租约和幂等账本应由项目中的独立业务组件实现。

```java
/**
 * Agent 运行排空生命周期组件。
 *
 * <p>负责在 Spring 容器停止时关闭新运行准入，并等待在途运行到达安全点。
 * 核心协作对象为运行注册表、检查点服务和 Agent 执行器。</p>
 */
@Component
public class AgentDrainLifecycle implements SmartLifecycle {

    private final AgentRunRegistry agentRunRegistry;
    private final Duration drainTimeout = Duration.ofSeconds(40);
    private volatile boolean running;

    public AgentDrainLifecycle(AgentRunRegistry agentRunRegistry) {
        this.agentRunRegistry = agentRunRegistry;
    }

    /**
     * 标记当前实例已经可以接收 Agent Run。
     */
    @Override
    public void start() {
        agentRunRegistry.markAccepting();
        running = true;
    }

    /**
     * 异步执行运行排空。
     *
     * @param callback 排空结束后必须调用的 Spring 生命周期回调
     */
    @Override
    public void stop(Runnable callback) {
        // MAIN：先关闭准入，确保排空期间不会继续增加新的 Agent Run。
        agentRunRegistry.markDraining();

        CompletableFuture.runAsync(() -> {
            try {
                boolean drained = agentRunRegistry.awaitSafePoints(drainTimeout);
                if (!drained) {
                    // MAIN：超时只请求协作式暂停，不把线程中断解释为远端副作用回滚。
                    agentRunRegistry.requestSuspensionAtNextSafePoint();
                }
            } finally {
                running = false;
                callback.run();
            }
        });
    }

    /**
     * 返回组件是否处于运行状态。
     *
     * @return 正常运行时返回 true
     */
    @Override
    public boolean isRunning() {
        return running;
    }

    /**
     * 返回生命周期阶段。
     *
     * @return 较大的阶段值，使运行准入在依赖组件之前停止
     */
    @Override
    public int getPhase() {
        return Integer.MAX_VALUE - 100;
    }
}
```

`SmartLifecycle.stop(Runnable)` 的回调必须在组件真正完成停止流程后调用，否则 Spring 只能等到阶段超时。停止顺序与启动顺序相反，因此可用较大的 phase 让准入组件更早停止，并让数据库连接、HTTP 客户端和遥测组件继续存活一段时间。

> 示例中的 `CompletableFuture.runAsync` 便于说明流程。生产代码应使用受 Spring 管理的专用执行器，不要把停机任务交给不可控的公共线程池。

对应配置可以从明确的时间预算开始：

```yaml
server:
  shutdown: graceful

spring:
  lifecycle:
    timeout-per-shutdown-phase: 45s
```

这些数值不是通用答案，应由实际模型延迟、工具 P99、检查点写入耗时和遥测冲刷耗时确定。

## 七、工具执行前必须再过一道门禁

实例进入 `DRAINING` 后，已经生成的旧计划可能仍准备调用工具。因此不能只在 HTTP 入口拒绝新请求，还要在每次工具执行前复核：

```java
/**
 * 校验工具调用在当前实例与运行租约下是否仍可执行。
 *
 * @param runId Agent 运行标识
 * @param expectedFencingToken 计划生成时绑定的围栏令牌
 */
public void verifyToolExecution(String runId, long expectedFencingToken) {
    AgentRunLease lease = agentRunLeaseRepository.getRequired(runId);

    // MAIN：排空实例不得开始新的副作用步骤，旧实例也不得使用失效租约继续执行。
    if (instanceStateRepository.isDraining(currentInstanceId)
            || lease.getFencingToken() != expectedFencingToken) {
        throw new AgentRunSuspendedException("运行正在排空或执行租约已经失效");
    }
}
```

检查点解决“从哪里继续”，fencing token 解决“旧实例还能不能继续写”。两者缺一不可，否则旧 Pod 卡顿恢复后可能与新 Pod 同时执行同一任务。

## 八、Kubernetes 时间预算：preStop 不是免费时间

Kubernetes 默认终止宽限期通常是 30 秒。若配置 `preStop`，它在 TERM 之前执行，但耗时仍计入同一个 `terminationGracePeriodSeconds`。因此不要用一个很长的固定 `sleep` 把时间耗光。

```yaml
spec:
  terminationGracePeriodSeconds: 60
  containers:
    - name: agent-service
      image: example/agent-service:1.0.0
      lifecycle:
        preStop:
          httpGet:
            path: /internal/drain
            port: 8080
```

更合理的预算关系是：

```text
terminationGracePeriodSeconds
  > preStop 最大耗时
  + Spring 每阶段停机超时
  + 检查点写入与日志、Trace 冲刷余量
```

`/internal/drain` 应快速、幂等地切换实例状态，而不是同步等待所有任务结束。是否需要 `preStop`，还要结合实际入口、服务发现和负载均衡器的传播行为验证；Pod 进入终止流程后会被标记为非就绪，但连接排空不是所有环境下都瞬时完成。

## 九、Java 线程池关闭的真实语义

Java 8 `ExecutorService.shutdown()` 会拒绝新任务，并让已提交任务继续执行；它本身不会等待结束，需要配合 `awaitTermination()`。`shutdownNow()` 只是尽力通过线程中断停止任务，不响应中断的代码可能继续运行。

这意味着：

- 中断是取消信号，不是数据库回滚；
- HTTP 客户端抛出超时，不代表服务端没有完成操作；
- 邮件发送线程被打断，不代表邮件一定没发出；
- 关闭线程池前，先停止任务消费者和新 Run 准入。

对于写工具，正确顺序通常是“幂等键 + 执行账本 + 结果查询”，而不是“超时后立即重试”。

## 十、推荐的完整停机顺序

1. 将实例共享状态切换为 `DRAINING`。
2. 拒绝新 Agent Run，停止从消息队列领取新任务。
3. 允许短任务完成，要求长任务在下一个安全点保存检查点。
4. 每次新工具执行前复核实例状态、授权版本、运行租约和 fencing token。
5. 在限定时间内等待线程池收敛；超时后发送协作式取消信号。
6. 对请求已发出但结果不明的副作用记录 `OUTCOME_UNKNOWN`。
7. 冲刷指标、日志和 Trace，然后完成 Spring 生命周期回调。
8. 新实例获取新租约后恢复 `SUSPENDED` 任务，并先对账结果未知步骤。

## 十一、常见坑

### 坑一：把 readiness 失败当成完整排空

readiness 能帮助流量入口停止转发，但消息消费者、定时任务和内部调用仍可能创建新 Run。准入状态必须被所有任务入口共同遵守。

### 坑二：把 Chat Memory 当作运行状态

聊天历史适合维持会话语义，不一定包含中间工具消息、步骤位置、幂等凭证与租约。恢复前应检查所用 Spring AI 版本和存储实现的真实能力。

### 坑三：停机时立刻 `shutdownNow()`

线程中断无法证明外部副作用没有发生。对不明结果应进入 `OUTCOME_UNKNOWN`，而不是直接把步骤重置为待执行。

### 坑四：检查点只存在 Pod 本地

替代 Pod 会获得新的 UID，也可能被调度到其他节点。需要接管的状态必须写入外部持久化存储。

### 坑五：旧实例和新实例同时恢复

仅靠“任务状态为暂停”不足以避免双执行。恢复者必须先获得租约，并用单调递增的 fencing token 阻止旧持有者继续写。

### 坑六：只在 IDE 里点停止验证

Spring Boot 官方文档提醒，IDE 未必发送正确的 `SIGTERM`。测试应在真实容器环境中覆盖模型调用前、工具调用中、工具返回后和等待审批等位置。

## 十二、实践建议与验证清单

- 用真实 Agent Run 的 P99 耗时制定宽限期，不照抄示例数字；
- 确保排空接口幂等，重复调用不会反复改写状态；
- 用故障注入模拟工具不响应中断、响应丢失和检查点写入失败；
- 验证进入 `DRAINING` 后，新 Run 得到明确拒绝或被路由到其他实例；
- 验证宽限期到期前能完成检查点写入和遥测冲刷；
- 同时保留新旧实例，验证只有有效租约持有者能继续执行；
- 把 `draining_runs`、`suspended_runs`、`outcome_unknown_runs` 和排空耗时加入监控；
- 将停机恢复演练加入发布门禁，而不是等第一次生产滚动发布才验证。

## 十三、总结

AI Agent 的优雅停机，本质上是一次受控的业务状态迁移，而不只是 JVM 多等待几秒。

记住四条主线：

1. **先关准入**：实例进入 `DRAINING` 后不再创建新 Run。
2. **停在安全点**：保存足以恢复的运行检查点，而不是只保存聊天历史。
3. **副作用先对账**：线程中断和请求超时都不能证明远端操作未发生。
4. **接管要有租约**：新实例使用 fencing token 恢复，旧实例不得继续写。

当这四层边界清楚后，Spring Boot 的生命周期、Kubernetes 的终止窗口和 Java 线程池关闭才能真正成为 Agent 可靠发布的一部分。

## 参考资料

- [Spring Boot：Graceful Shutdown](https://docs.spring.io/spring-boot/reference/web/graceful-shutdown.html)
- [Spring Framework：SmartLifecycle 与生命周期阶段](https://docs.spring.io/spring-framework/reference/core/beans/factory-nature.html#beans-factory-lifecycle-processor)
- [Kubernetes：Pod Termination Flow](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-termination-flow)
- [Kubernetes：Container Lifecycle Hooks](https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/)
- [Java SE 8：ExecutorService](https://docs.oracle.com/javase/8/docs/api/java/util/concurrent/ExecutorService.html)
- [Spring AI：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI：Chat Memory](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
