---
title: AI Agent 故障注入测试入门：上线前主动演练超时、重复调用与结果未知
description: 面向 Java / Spring Boot 初学者，介绍如何在工具边界注入可重复故障，验证 Agent 在超时、重试和结果未知场景下不会产生失控副作用。
date: 2026-08-28
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - 故障注入
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI Agent 故障注入测试入门：上线前主动演练超时、重复调用与结果未知

普通单元测试经常只验证“工具成功返回后，Agent 能不能给出答案”。但生产故障往往发生在更麻烦的时间点：请求已经送到下游，响应却超时；工具执行成功，进程却在保存结果前崩溃；重试再次到达，下游无法判断是不是同一笔操作。

这类问题不能靠多写一句 Prompt 解决。可靠的做法是在 Java 应用可控制的工具边界主动注入故障，验证编排器会进入正确状态、限制重试，并且不会重复产生业务副作用。

## 背景：为什么 Agent 比普通接口更需要故障注入

普通接口失败后，通常由一段固定代码决定是否重试。Agent 则可能把错误文本再次交给模型，由模型决定换参数、换工具或继续调用。一个下游故障因此可能被放大成多轮工具调用。

例如“创建退款申请”工具遇到响应超时，至少存在三种事实：

| 观察到的现象 | 真实情况 | 正确动作 |
| --- | --- | --- |
| 连接建立前超时 | 下游大概率没有收到请求 | 在预算内重试 |
| 提交后响应丢失 | 下游可能已经创建退款 | 先按幂等键查询，不直接重放 |
| 下游明确返回参数错误 | 请求不会因重试而成功 | 修正计划或终止，不重试 |

如果测试只模拟“抛出一个异常”，就无法证明系统能区分这些状态。

## 先理解三个核心概念

### 故障注入不是随机制造失败

故障注入是在指定步骤、指定边界制造预期故障。测试必须可重复：同一个用例每次都应在相同步骤超时或断线。`Math.random()` 适合压测探索，不适合作为持续集成中的确定性断言。

### 工具结果分为成功、失败和未知

“未知”不是普通失败。它表示调用方没有拿到最终结果，但下游可能已经提交。此时直接重试写工具可能产生重复订单、重复扣款或重复通知。编排器应保存幂等键，先查询操作结果，再决定恢复还是补偿。

### 测试目标不是让模型说对话

模型输出可能随模型版本、参数和供应商变化。故障注入测试应优先断言确定性事实：工具调用次数、幂等键是否稳定、运行状态、是否进入人工处理、是否执行了第二次写操作。最终自然语言只做少量契约检查。

## 适用场景与不适用场景

适合故障注入的场景包括：有副作用的 Tool Calling、跨多个系统的 Agent 工作流、异步任务恢复、自动重试，以及上线前需要证明“失败不会扩大事故”的关键流程。

不适合一开始就做复杂故障矩阵的场景包括：纯只读问答、尚未定义运行状态和错误分类的原型、没有幂等能力的写接口。此时应先补齐状态机、错误协议和幂等边界，否则测试只能反复证明系统不可恢复。

## 工程落地：把故障注入点放在工具适配层

Spring AI 官方文档提供 `@Tool` 和 `ToolCallback` 两种工具定义方式，也允许应用关闭自动工具循环后使用 `ToolCallingManager` 接管执行。无论采用哪种方式，故障都应注入在模型之外的工具适配层：模型提出调用，Java 代码决定本次调用返回成功、明确失败还是结果未知。

下面用一个订单查询网关演示可重复的故障脚本：

```java
/**
 * 订单查询工具的业务边界。
 * 生产实现调用订单服务，测试实现按故障脚本返回结果或抛出异常。
 */
public interface OrderQueryGateway {

    /**
     * 查询指定订单。
     *
     * @param orderId 订单唯一标识
     * @return 当前订单快照
     */
    OrderSnapshot query(String orderId);
}

/**
 * 测试专用的确定性故障网关。
 * 每次调用消费一个预先声明的结果，适合验证 Agent 编排状态与调用次数。
 */
public final class ScriptedOrderQueryGateway implements OrderQueryGateway {

    private final Deque<Object> script;

    public ScriptedOrderQueryGateway(List<Object> script) {
        this.script = new ArrayDeque<>(script);
    }

    /**
     * 按脚本顺序返回订单快照或抛出指定运行时异常。
     *
     * @param orderId 订单唯一标识
     * @return 脚本中当前步骤配置的订单快照
     */
    @Override
    public OrderSnapshot query(String orderId) {
        Object outcome = script.removeFirst();
        if (outcome instanceof RuntimeException exception) {
            throw exception;
        }
        return (OrderSnapshot) outcome;
    }
}
```

测试用例可以明确配置“第一次超时，第二次成功”，而不是等待随机故障出现：

```java
/**
 * 验证临时读取超时只在预算内重试一次，并最终保存成功状态。
 */
@Test
void shouldRetryTransientReadTimeoutWithinBudget() {
    OrderSnapshot snapshot = new OrderSnapshot("ORDER-1001", "PAID");
    OrderQueryGateway gateway = new ScriptedOrderQueryGateway(List.of(
            new ToolTimeoutException("订单服务读取超时"),
            snapshot));
    AgentRunService runService = new AgentRunService(gateway, 1);

    AgentRunResult result = runService.inspectOrder("RUN-2001", "ORDER-1001");

    assertThat(result.status()).isEqualTo(AgentRunStatus.COMPLETED);
    assertThat(result.toolAttempts()).isEqualTo(2);
    assertThat(result.orderSnapshot()).isEqualTo(snapshot);
}
```

这里的重试次数只是测试业务规则的示例，不是通用推荐值。实际阈值应同时考虑调用截止时间、下游容量和整条 Agent 运行预算。

## 写工具必须单独测试“结果未知”

对创建、扣款、发信等写工具，最关键的用例不是“第一次失败、第二次成功”，而是“第一次可能成功但响应丢失”。测试应证明第二轮不会直接再次执行写操作：

```java
/**
 * 验证写工具结果未知时，系统先按幂等键查询结果，不重复创建退款。
 */
@Test
void shouldReconcileUnknownResultBeforeRetryingWrite() {
    RefundToolStub refundTool = new RefundToolStub();
    refundTool.failAfterCommitOnce();
    AgentRunService runService = new AgentRunService(refundTool);

    AgentRunResult result = runService.createRefund("RUN-2002", "ORDER-1001");

    // MAIN：结果未知时允许查询既有结果，但禁止直接执行第二次创建。
    assertThat(refundTool.createCount()).isEqualTo(1);
    assertThat(refundTool.lookupCount()).isEqualTo(1);
    assertThat(refundTool.idempotencyKeys()).containsOnly("RUN-2002:CREATE_REFUND");
    assertThat(result.status()).isEqualTo(AgentRunStatus.COMPLETED);
}
```

如果下游不支持幂等键或结果查询，系统就无法自动证明第一次写入是否成功。正确边界是把运行标记为 `RESULT_UNKNOWN` 并转人工处理，而不是通过无限重试伪造成功。

## HTTP 工具可以用 WireMock 模拟真实网络故障

内存 Stub 适合验证编排规则，HTTP 客户端行为还需要在网络边界测试。WireMock 官方支持固定延迟、随机延迟和连接故障模拟。例如可以让订单接口的响应超过客户端超时时间：

```java
stubFor(get(urlEqualTo("/orders/ORDER-1001"))
        .willReturn(aResponse()
                .withFixedDelay(2_000)
                .withStatus(200)
                .withHeader("Content-Type", "application/json")
                .withBody("{\"orderId\":\"ORDER-1001\",\"status\":\"PAID\"}")));
```

测试中应把客户端超时设置得明显小于两秒，并断言运行进入约定状态。不要把生产超时值原样带入测试，否则持续集成会变慢且容易产生时间抖动。

## 建议覆盖的最小故障矩阵

| 故障 | 必须断言的事实 |
| --- | --- |
| 读取工具首次超时 | 重试不超过预算，最终状态明确 |
| 写工具提交后断线 | 幂等键不变，创建动作只执行一次 |
| 下游返回参数错误 | 不自动重试，错误进入计划修正或终止路径 |
| 下游持续不可用 | 触发熔断或等待状态，不让模型无限循环 |
| 进程在检查点前崩溃 | 恢复后不重复已提交副作用 |
| 人工审批期间回调重复到达 | 只恢复一次运行，迟到事件被记录 |

矩阵不需要一次铺满所有组合。先覆盖资金、权限、外部通知等高风险写工具，再扩展到只读工具和低风险流程。

## 常见坑

- **只断言最终回答**：文字正确不代表没有重复调用写工具。
- **用随机数决定是否失败**：失败步骤不稳定，持续集成无法可靠复现。
- **所有异常共用一个重试策略**：参数错误、临时超时和结果未知需要不同动作。
- **只在 Mock 模型里制造错误**：这测不到 HTTP 超时、连接中断和序列化失败。
- **测试环境关闭幂等与审计**：恰好绕过了最需要验证的生产边界。
- **把超时值压得过小**：机器负载波动会让正常路径也随机失败。
- **故障后继续复用污染状态**：每个用例应拥有独立运行 ID、Stub 状态和持久化数据。

## 实践建议

第一步，为每个工具定义错误分类：可重试、不可重试、结果未知。第二步，为有副作用的工具补充稳定幂等键和结果查询。第三步，在工具适配层实现确定性 Stub，先验证调用次数与状态迁移。第四步，再用 WireMock 或测试容器验证真实网络和进程边界。最后，把最关键的故障用例放入发布门禁，并记录失败类型、工具尝试次数、恢复路径和最终状态。

故障注入测试不应依赖真实模型每次做出相同选择。可以固定模型返回的工具调用请求，把重点放在 Java 编排器是否遵守预算、幂等和终止规则；模型行为本身则由轨迹评估和离线评测覆盖。

## 小结

AI Agent 的可靠性不能只靠成功路径证明。生产级测试应主动制造“超时、明确失败、结果未知、重复事件和进程中断”，并断言工具调用次数、幂等键、运行状态和副作用事实。模型负责提出动作，Java 工具边界负责分类故障，编排器负责决定重试、查询、等待、终止或人工接管。

## 参考资料

- [Spring AI：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [WireMock：Simulating Faults](https://wiremock.org/docs/simulating-faults/)
- [WireMock：Simulating Network Behaviour](https://wiremock.org/docs/simulating-network-behaviour/)
- [AWS Builders' Library：Timeouts, retries and backoff with jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/)
- [Microsoft Azure Architecture Center：Retry pattern](https://learn.microsoft.com/azure/architecture/patterns/retry)
