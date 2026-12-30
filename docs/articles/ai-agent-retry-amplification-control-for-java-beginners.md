---
title: AI Agent 重试放大治理入门：模型、工作流和工具都重试，故障会被放大多少倍
description: 面向 Java 与 Spring Boot 初学者，讲清 Agent 多层重试的乘法放大效应，以及如何用单一重试责任层、运行级预算和截止时间控制故障成本。
date: 2026-11-23
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - 重试治理
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI Agent 重试放大治理入门：模型、工作流和工具都重试，故障会被放大多少倍

一次普通接口失败，重试两次似乎问题不大。但 Agent 会在模型、工作流、工具客户端和下游 SDK 之间跨越多个调用层。如果每层都认为“我再试几次更稳”，一次短暂故障就可能被放大成几十次远程请求。

本文解决一个具体工程问题：**怎样在 Spring Boot Agent 中盘点并收口多层重试，让每次 Run 的额外尝试可计算、可限制、可观测。**

## 一、为什么 Agent 比普通接口更容易重试失控

假设一个 Agent 要“创建工单并发送通知”：

1. 模型先规划并生成创建工单的工具调用；
2. 工单工具请求外部系统；
3. 工具结果返回模型；
4. 模型再生成发送通知的工具调用；
5. 工作流根据最终结果决定成功或恢复。

Spring AI 的工具调用是一个多轮循环：模型提出工具调用请求，应用执行工具，把结果交回模型，再继续下一轮。一次用户请求因此可能包含多次模型调用和多次工具调用。

如果以下各层都独立重试，问题就出现了：

```text
Agent 工作流：整个步骤最多执行 2 次
  └─ 模型客户端：一次模型请求最多尝试 3 次
      └─ 工具客户端：一次工具调用最多尝试 3 次
          └─ 下游 SDK：一次 HTTP 操作最多尝试 2 次
```

最坏情况不是 `2 + 3 + 3 + 2 = 10` 次，而是可能达到 `2 × 3 × 3 × 2 = 36` 次底层尝试。真实调用量还会随模型轮次、工具数量和并行度继续增加。

AWS Builders' Library 给出过一个经典例子：五层调用栈每层最多尝试三次，最底层在故障时可能承受 `3^5 = 243` 倍调用。Agent 工程虽然调用链不同，但乘法放大的原理完全相同。

## 二、小白先理解五个核心概念

| 概念 | 含义 | Agent 中的例子 |
| --- | --- | --- |
| 逻辑调用 | 业务本来只需要完成一次的动作 | 创建一张工单 |
| 实际尝试 | 为完成逻辑调用而发出的远程请求 | HTTP 请求实际发了三次 |
| 暂态失败 | 稍后重试可能恢复的错误 | 连接重置、短暂超时、部分 5xx |
| 退避与抖动 | 拉开重试间隔，并避免客户端同时重试 | 指数等待加随机时间 |
| 重试预算 | 一次 Run 最多允许消耗多少额外尝试 | 整场任务最多重试四次 |

退避和抖动只能降低“大家同时重试”的冲击，不能阻止多个层级互相乘法放大。真正的治理关键是：**同一个失败边界只保留一个重试所有者，并让所有应用层重试共享 Run 级预算。**

## 三、适用场景与不适用场景

### 适合采用本文方案

- Agent 包含多轮模型与工具调用；
- Spring AI、供应商 SDK、Resilience4j 或云 SDK 同时存在；
- 工作流支持步骤恢复、消息重投或任务重跑；
- 下游出现故障时，请求量、Token 或连接数明显上涨；
- 需要为单次 Run 建立成本和截止时间上限。

### 不必引入运行级重试账本

- 只有一次无工具的同步模型请求，且客户端已有明确的少量重试；
- 调用链只有一个重试层，不存在工作流重跑；
- 操作失败后必须由人工重新发起，业务不允许自动重试。

运行级预算也不是熔断器或幂等机制。熔断关注一段时间内是否继续访问故障依赖；幂等保证重复请求不会重复产生副作用；重试预算只回答“这次 Run 还允许额外尝试多少次”。

## 四、先画出真实调用链，再指定重试所有者

不要看到 `maxAttempts` 就直接配置。先列出每层是否会重试、次数是否包含第一次调用、什么异常会触发，以及是否有截止时间。

| 调用边界 | 推荐责任层 | 不应同时做的事 |
| --- | --- | --- |
| 模型网络暂态错误 | 模型客户端少量重试 | 编排层再重跑完整模型—工具轮次 |
| 只读工具网络暂态错误 | 工具客户端少量重试 | 把错误交给模型后再调用同一工具 |
| 有副作用工具结果未知 | 先按幂等键或查询接口对账 | 看到超时就直接重发 |
| 整个步骤恢复 | 工作流恢复机制 | 与底层无限重试叠加 |

Spring AI 当前文档说明，不同模型集成的重试机制并不完全相同：有的使用 Spring AI 的重试设施，有的依赖供应商 SDK。具体属性和默认次数可能随版本变化，必须以项目所用稳定版本及对应模型集成文档为准，不能假定一个全局配置能控制所有模型。

## 五、建立 Run 级重试预算

下面的 Java 8 示例把预算绑定到一次 Agent Run。任何应用层重试前都必须原子扣减预算；预算耗尽就明确失败，不静默继续。

```java
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Agent 单次运行的重试预算。
 *
 * <p>适用于同一 Run 内模型、工作流和工具共享额外尝试上限的场景。
 * 核心协作对象是 Agent 编排器与各远程调用客户端。</p>
 */
public final class AgentRetryBudget {

    private final AtomicInteger remainingRetries;
    private final Instant deadline;

    /**
     * 创建运行级重试预算。
     *
     * @param totalRetries 本次 Run 允许的额外重试次数，不包含首次调用
     * @param deadline 本次 Run 的绝对截止时间
     */
    public AgentRetryBudget(int totalRetries, Instant deadline) {
        this.remainingRetries = new AtomicInteger(totalRetries);
        this.deadline = deadline;
    }

    /**
     * 为下一次重试申请预算。
     *
     * @param nextBackoff 下一次调用前的等待时间
     * @param estimatedCallDuration 下一次远程调用的预计耗时
     * @throws IllegalStateException 预算不足或无法在截止时间前完成时抛出
     */
    public void acquire(Duration nextBackoff, Duration estimatedCallDuration) {
        Instant latestFinishTime = Instant.now()
                .plus(nextBackoff)
                .plus(estimatedCallDuration);

        // MAIN：即使还有次数，只要预计无法在截止时间前完成，也禁止继续重试。
        if (!latestFinishTime.isBefore(deadline)) {
            throw new IllegalStateException("Agent 运行剩余时间不足，停止重试");
        }

        int remaining = remainingRetries.getAndDecrement();
        if (remaining <= 0) {
            remainingRetries.incrementAndGet();
            throw new IllegalStateException("Agent 运行重试预算已耗尽");
        }
    }

    /**
     * 获取当前剩余的额外重试次数。
     *
     * @return 剩余重试次数
     */
    public int getRemainingRetries() {
        return remainingRetries.get();
    }
}
```

这个类表达的是应用侧工程契约，并不是 Spring AI 内置能力。单实例可以使用内存对象；多实例或可恢复任务必须把预算存入数据库、Redis 等共享存储，并使用条件更新或原子操作扣减，不能让每个实例各自持有一份预算。

## 六、在调用点区分“可以重试”和“必须停止”

重试不应由模型自由决定，而应由服务端按错误类别、预算和截止时间共同判断。

```java
/**
 * 在运行预算约束下调用只读工单查询工具。
 *
 * @param ticketId 工单标识
 * @param retryBudget 当前 Agent Run 的共享重试预算
 * @return 工单查询结果
 */
public Ticket queryTicket(Long ticketId, AgentRetryBudget retryBudget) {
    try {
        return ticketClient.query(ticketId);
    } catch (TemporaryToolException exception) {
        // MAIN：只有明确的暂态错误才能在预算内进入下一次尝试。
        retryBudget.acquire(Duration.ofMillis(500), Duration.ofSeconds(2));
        return ticketClient.query(ticketId);
    }
}
```

示例故意只展示一次额外尝试，避免用循环掩盖业务边界。生产项目可以在唯一责任层使用 Resilience4j Retry 实现退避、抖动和异常过滤，但每次尝试仍要接入 Run 级预算。Resilience4j 的 `maxAttempts` 包含第一次调用，团队必须统一“总尝试次数”和“额外重试次数”的口径。

错误分类可以先从下面四类开始：

| 错误类型 | 示例 | 处理方式 |
| --- | --- | --- |
| 暂态错误 | 连接重置、短暂超时、部分 5xx | 在预算内退避重试 |
| 限流错误 | 429、供应商节流 | 尊重服务端提示，采用更长退避 |
| 永久错误 | 参数错误、无权限、资源不存在 | 立即失败，不用相同参数重试 |
| 副作用结果未知 | 创建工单超时、发送邮件超时 | 先对账，不能盲目重试 |

## 七、有副作用工具必须先解决结果未知

请求超时只表示调用方没有及时收到结果，不表示服务端一定没有执行。创建工单、付款、发消息等工具如果直接重试，可能制造重复副作用。

正确顺序是：

1. 首次调用携带稳定幂等键；
2. 超时后用幂等键或业务单号查询执行状态；
3. 能确认未执行时，才在预算内重试；
4. 无法确认时，把 Run 标记为“结果未知”并进入对账或人工处理；
5. 不要把模糊错误继续喂给模型，让模型猜测是否重发。

重试预算可以限制损失，但不能把非幂等接口变成幂等接口。

## 八、可观测性：别只看最终成功率

如果最终成功率没变，但每个 Run 的实际远程请求数持续增加，系统可能正在用更多 Token、线程和下游容量掩盖依赖退化。建议至少记录：

- `agent.retry.attempts`：按 `model`、`workflow`、`tool`、`sdk` 分层；
- `agent.retry.budget.remaining`：Run 结束时的剩余预算；
- `agent.retry.exhausted`：预算耗尽次数；
- `agent.retry.recovered`：重试后恢复成功次数；
- `agent.retry.amplification_ratio`：实际尝试数除以逻辑调用数；
- 重试策略版本、错误类别、模型名或工具名。

指标和日志中不要记录完整 Prompt、Token、密码或工具敏感参数。对供应商 SDK 内部重试，如果无法逐次观测，至少通过文档和配置明确其上界，并在容量估算中计算进去。

## 九、常见坑

### 1. 每层都设置“三次重试”

看起来每层都很保守，组合后却是乘法放大。应为每个失败边界指定唯一重试所有者。

### 2. 忽略 SDK 默认重试

应用代码只执行了一次，不等于只发出一次网络请求。升级 Spring AI 或供应商 SDK 后要重新核对默认策略。

### 3. 所有 4xx 都重试

参数错误、无权限和资源不存在通常不会因等待而恢复。对永久错误重试只会浪费预算。

### 4. 有次数就继续重试

如果下一次退避和预计调用耗时已经超过 Run 截止时间，应立即停止，否则前端已经超时，后台仍在继续花费资源。

### 5. 把工作流恢复当成网络重试

恢复完整步骤可能重新触发模型规划和多个工具。它的成本远高于一次客户端网络重试，必须单独计入预算。

### 6. 预算耗尽后返回默认结果

这会让上层误以为任务成功。预算耗尽、永久错误和结果未知都应成为可解释的显式状态。

## 十、实践清单

1. 画出入口、编排、模型、工具和下游 SDK 的完整调用链；
2. 记录每层默认尝试次数、触发异常、退避方式和超时；
3. 对同一个失败边界只保留一个重试责任层；
4. 为每次 Run 设置额外重试总预算和绝对截止时间；
5. 永久错误立即失败，暂态错误才允许消耗预算；
6. 有副作用工具先实现幂等键与结果对账；
7. 多实例环境使用共享存储原子扣减预算；
8. 监控实际尝试数、放大比、预算耗尽和重试恢复率；
9. 通过故障注入验证最坏调用上界；
10. 升级框架或 SDK 后重新审计默认重试行为。

## 十一、总结

Agent 重试治理不是把每个 `maxAttempts` 都调小，而是把整条调用链当成一个系统：

- 多层独立重试会乘法放大，不是简单相加；
- 同一个失败边界应只有一个重试所有者；
- 所有应用层重试应共享 Run 级预算和截止时间；
- 只有暂态错误适合重试；
- 副作用结果未知时先对账，预算不能替代幂等；
- 最终成功率之外，还要观察实际尝试数和放大比。

记住一句话：**局部看起来“更可靠”的重试，叠加后可能让整个 Agent 系统在故障时更快崩溃。**

## 参考资料

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference 2.1：Retry](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/resilience/retry.html)
- [Spring AI Reference：OpenAI Chat](https://docs.spring.io/spring-ai/reference/api/chat/openai-chat.html)
- [AWS Builders' Library：Timeouts, retries, and backoff with jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/)
- [AWS SDKs and Tools：Retry behavior](https://docs.aws.amazon.com/sdkref/latest/guide/feature-retry-behavior.html)
- [Resilience4j：Retry](https://resilience4j.readme.io/docs/retry)
