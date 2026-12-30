---
title: AI Agent 工具熔断入门：下游持续故障时，别让模型反复调用放大事故
description: 用熔断器、工具可用性快照和确定性编排控制隔离持续故障的 Agent 工具，避免重试风暴与模型空转。
date: 2026-08-13
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - Resilience4j
category: 工具调用与执行边界
domain: tool-calling-execution
level: L3-进阶
articleType: deep-dive
---

# AI Agent 工具熔断入门：下游持续故障时，别让模型反复调用放大事故

普通接口调用失败后，应用通常只重试当前请求；Agent 却可能再次规划、换一组参数，甚至改用另一个步骤继续调用同一故障系统。如果编排层没有故障边界，一次下游事故会被放大成模型调用、工具调用和告警风暴。

本文以“售后 Agent 查询物流并生成处理建议”为场景，介绍如何在 Java / Spring Boot 编排层为工具增加熔断机制。这里的熔断器不是让模型判断“要不要暂停”，而是由后端根据真实调用结果确定工具当前是否允许执行。

## 一、背景与问题：Agent 会放大普通的下游故障

假设 Agent 的目标是处理配送异常：

```text
读取工单 -> 查询订单 -> 查询物流 -> 判断异常类型 -> 生成处理建议
```

物流服务故障后，一次运行可能出现下面的循环：

```text
查询物流超时
  -> 模型根据错误重新规划
  -> 再次查询物流
  -> 模型尝试更换运单参数
  -> 再次查询物流
  -> 队列重投整项任务
```

单纯设置“每次 HTTP 请求最多重试 3 次”还不够。模型的一次新规划、任务的一次重投，都可能重新获得一组重试次数。最终，一个业务任务会产生远超预期的下游请求。

熔断器解决的是另一层问题：当一段时间内的失败率或慢调用率超过阈值时，暂时拒绝新的调用，让故障系统获得恢复时间，也让 Agent 尽快转入明确的降级、等待或人工处理状态。

## 二、核心概念：关闭、打开与半开

熔断器通常有三个核心状态：

| 状态 | 含义 | Agent 编排动作 |
| --- | --- | --- |
| `CLOSED` | 正常放行并统计调用结果 | 允许执行工具 |
| `OPEN` | 故障达到阈值，快速拒绝调用 | 不再让模型尝试同一工具 |
| `HALF_OPEN` | 等待期结束，放少量探测请求 | 只允许受控探测，不批量恢复 |

Resilience4j 官方文档说明，CircuitBreaker 使用滑动窗口统计调用结果，并可根据失败率、慢调用率等阈值切换状态；当记录的调用数未达到最小调用数时，即使部分请求失败，也不会计算为达到阈值。

需要分清三个容易混淆的机制：

| 机制 | 解决的问题 | 典型动作 |
| --- | --- | --- |
| 超时 | 单次调用等多久 | 到期取消等待 |
| 重试 | 某次临时失败是否再试 | 退避后有限重试 |
| 熔断 | 一段时间内持续失败是否继续放量 | 快速拒绝新调用 |

三者可以组合，但顺序和统计口径必须明确。熔断器如果只看到“重试最终成功”，可能掩盖中间的大量失败；如果每次重试都计入窗口，又可能更快打开。团队应按调用成本和故障语义选择并通过测试固定行为。

## 三、适用场景与不适用场景

### 适合引入工具熔断

- Agent 会调用物流、支付、工单等远程服务。
- 多个 Agent 运行共享同一个下游依赖，故障具有群体放大效应。
- 工具超时或临时不可用时，继续请求只会增加压力。
- 编排器能够把“工具暂不可用”转换为等待、替代路径或人工接管。

### 不适合用熔断掩盖问题

- 参数非法、权限不足、业务状态冲突等确定性错误，应立即失败而不是计入服务故障。
- 本地纯计算工具调用快且不会争用稀缺资源，通常不需要熔断。
- 有副作用工具返回结果未知时，不能把“熔断打开”当成操作未成功；必须通过幂等键或查询接口核查结果。
- 系统只有一个低频同步请求，简单超时和错误返回已经足够时，不必先建设复杂治理层。

熔断不是业务降级本身。它只回答“现在是否允许调用”，至于等待、只读回答还是转人工，仍由业务编排决定。

## 四、工程落地：在工具边界外建立确定性闸门

### 1. 为远程工具配置独立熔断器

下面使用 Resilience4j 展示核心配置。阈值只是教学示例，不能直接作为生产默认值：

```yaml
resilience4j:
  circuitbreaker:
    instances:
      logisticsTool:
        slidingWindowType: COUNT_BASED
        slidingWindowSize: 20
        minimumNumberOfCalls: 10
        failureRateThreshold: 50
        slowCallDurationThreshold: 2s
        slowCallRateThreshold: 60
        waitDurationInOpenState: 30s
        permittedNumberOfCallsInHalfOpenState: 3
```

不要给所有工具共用一个熔断器。物流查询失败不应阻止订单查询；同一个工具如果访问不同租户或不同区域，也要根据实际故障域决定是否拆分实例，避免一个局部故障误伤全部流量。

### 2. 在 Spring AI 工具方法内保护真实远程调用

Spring AI 的 `@Tool` 用于向模型描述并注册工具。官方文档明确区分了模型提出工具调用请求、应用执行工具、再把结果返回模型的过程。因此，真正的权限、超时和熔断控制必须落在应用执行边界，而不是只写进工具描述。

```java
/**
 * 物流查询工具。
 *
 * <p>适用于售后 Agent 查询实时物流轨迹，核心协作对象为物流客户端与熔断器。</p>
 */
@Component
public class LogisticsTools {

    private final LogisticsClient logisticsClient;
    private final CircuitBreaker logisticsToolCircuitBreaker;

    public LogisticsTools(
            LogisticsClient logisticsClient,
            CircuitBreakerRegistry circuitBreakerRegistry) {
        this.logisticsClient = logisticsClient;
        this.logisticsToolCircuitBreaker = circuitBreakerRegistry
                .circuitBreaker("logisticsTool");
    }

    /**
     * 查询指定运单的实时物流轨迹。
     *
     * @param trackingNumber 已由业务层确认归属当前订单的运单号
     * @return 物流服务返回的结构化轨迹
     */
    @Tool(description = "查询订单对应运单的实时物流轨迹")
    public LogisticsTrace queryLogistics(String trackingNumber) {
        // MAIN：熔断状态由真实调用指标决定，不允许模型绕过或重置。
        return CircuitBreaker.decorateSupplier(
                logisticsToolCircuitBreaker,
                () -> logisticsClient.queryTrace(trackingNumber))
                .get();
    }
}
```

示例没有用 `try-catch` 返回空轨迹。空结果会让模型误以为“物流记录不存在”，把基础设施故障伪装成业务事实。熔断拒绝和远程失败应作为明确错误进入编排层。

### 3. 只记录真正代表下游健康度的异常

并非所有异常都应让熔断器累计失败。运单号违反格式、当前用户无权查看、订单尚未发货，都是业务结果或调用方问题，不代表物流服务不可用。

```java
/**
 * 判断异常是否代表物流依赖发生技术故障。
 *
 * @param throwable 工具调用抛出的异常
 * @return 是否计入熔断器失败率
 */
public boolean isLogisticsSystemFailure(Throwable throwable) {
    return throwable instanceof LogisticsTimeoutException
            || throwable instanceof LogisticsUnavailableException;
}
```

实际项目可以通过 Resilience4j 的异常记录与忽略配置接入这类判断。关键原则是：业务拒绝正常返回结构化错误，系统故障才进入依赖健康统计。

### 4. 熔断打开后，由编排器终止无意义规划

当调用被熔断器快速拒绝时，不要把原始异常文本直接交给模型并期待它自行停止。编排器应先转换为稳定状态：

```java
/**
 * 处理工具暂不可用事件。
 *
 * @param run 当前 Agent 运行
 * @param toolName 已熔断的工具名称
 */
@Transactional
public void handleToolCircuitOpen(AgentRun run, String toolName) {
    run.setStatus(AgentRunStatus.WAITING_DEPENDENCY);
    run.setBlockedTool(toolName);
    run.setResumeAfter(Instant.now().plusSeconds(30));
    agentRunRepository.save(run);

    // MAIN：进入依赖等待状态后停止本轮模型循环，禁止继续尝试同一故障工具。
    agentRunScheduler.scheduleDependencyCheck(run.getRunId(), run.getResumeAfter());
}
```

更完整的工具结果协议可以区分：

```json
{
  "status": "TEMPORARILY_UNAVAILABLE",
  "tool": "queryLogistics",
  "retryableByOrchestrator": true,
  "modelShouldRetry": false,
  "resumeAfter": "2026-08-13T10:30:00+08:00"
}
```

`resumeAfter` 是编排器的调度事实，不应让模型自行修改。同步对话场景也可以直接告诉用户“物流服务暂不可用，请稍后重试”，没有必要维持后台运行。

### 5. 半开探测不能由所有积压任务共同完成

熔断器进入半开状态后，只应允许少量探测调用。如果几十个暂停任务同时苏醒，它们会在依赖刚恢复时形成新的流量尖峰。

可采用以下恢复顺序：

```text
等待窗口结束
  -> 熔断器允许少量半开探测
  -> 探测成功，关闭熔断器
  -> 调度器按速率分批恢复积压任务
  -> 每个任务重新检查截止时间、权限与业务状态
```

恢复旧任务时不能直接复用旧计划和旧观察。等待期间订单可能已取消、用户权限可能变化、物流状态也可能已更新，必须重新查询相关事实。

## 五、常见坑

### 1. 把熔断状态暴露给模型决定

模型可以知道工具暂不可用，却不能通过生成“强制调用”来关闭熔断器。状态转换属于运行时控制面。

### 2. 用一个全局熔断器保护所有工具

这样会扩大故障范围。熔断器应对应清晰的依赖和故障域，同时控制实例数量，避免按用户或请求无限创建。

### 3. 把业务异常计入失败率

大量“订单未发货”可能把健康的物流系统熔断。先建立稳定错误分类，再配置记录规则。

### 4. 打开熔断器后继续调用模型重规划

如果任务离不开该工具，继续规划只会消耗 Token。应确定性地进入等待或人工状态；只有存在经过业务批准的替代数据源时，才走替代路径。

### 5. 用缓存旧结果静默降级

旧物流轨迹可能已经过期。若业务允许使用缓存，必须携带读取时间、数据版本和新鲜度，并明确告诉模型与用户它不是实时结果。

### 6. 熔断恢复后一次性释放积压任务

半开成功只说明少量探测通过，不代表下游能承受全部积压流量。恢复阶段仍需限速和并发控制。

### 7. 把熔断当成结果未知的答案

写工具超时后可能已经成功。熔断器只能阻止后续调用，不能判断原操作结果，必须先查状态再重放。

## 六、实践建议与验证清单

1. 按工具依赖和真实故障域划分熔断器，不按模型轮次创建实例。
2. 先区分业务拒绝与系统故障，再确定哪些异常计入失败率。
3. 同时配置超时、有限重试和熔断，并明确每层的统计口径。
4. 熔断打开后停止当前 Agent 循环，转入可审计的等待或人工状态。
5. 半开阶段限制探测数量，关闭后分批恢复积压任务。
6. 恢复执行前重新校验权限、业务状态和数据版本。
7. 监控熔断状态变化、拒绝次数、慢调用率、等待任务数和恢复耗时。

建议至少覆盖以下测试：

| 场景 | 预期结果 |
| --- | --- |
| 调用数未达到最小样本数 | 不因少量失败提前打开 |
| 系统异常达到配置阈值 | 熔断器打开，新调用快速失败 |
| 业务校验失败 | 不计入依赖失败率 |
| 熔断已打开 | Agent 停止模型循环并进入等待状态 |
| 半开探测失败 | 重新打开并继续等待 |
| 半开探测成功 | 关闭后限速恢复任务 |
| 写操作结果未知 | 查询原操作状态，不直接重放 |

## 七、总结

Agent 工具熔断的目标不是让系统“永不报错”，而是在共享依赖持续故障时建立明确止损边界。

对于 Java 团队，可靠实现包含四个关键点：在真实工具执行边界使用熔断器；只统计代表下游健康度的异常；熔断后由编排器停止模型循环；恢复时通过半开探测、限速和事实复核逐步放量。

超时限制一次调用，重试处理偶发失败，熔断阻止持续故障扩散。把三者放在同一套 Agent 状态与错误协议中，才能避免模型循环把普通依赖事故放大成整个平台事故。

## 参考资料

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Resilience4j Documentation：CircuitBreaker](https://resilience4j.readme.io/docs/circuitbreaker)
- [Martin Fowler：Circuit Breaker](https://martinfowler.com/bliki/CircuitBreaker.html)
