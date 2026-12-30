---
title: AI Agent 死信队列入门：别让确定性失败任务无限重试
description: 用失败分类、重试预算、失败指纹和死信记录隔离无法自动恢复的 Agent 任务，避免模型与工具持续空转。
date: 2026-08-11
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - 死信队列
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI Agent 死信队列入门：别让确定性失败任务无限重试

Agent 失败后“再试一次”看似合理，但如果失败原因是权限不足、业务状态冲突或输入缺失，重试只会重复消耗模型 Token、占用工具连接，并制造更多重复告警。

本文以“Agent 自动处理售后工单”为场景，介绍如何在 Java / Spring Boot 编排层建立失败分类、重试预算和死信队列。这里的“死信队列”是一种工程模式，不是 Spring AI 当前提供的专用 Agent API；它可以落在数据库表、Kafka 死信主题或消息队列的 DLQ 中。

## 一、背景与问题：失败不等于都应该重试

假设一个售后 Agent 要完成以下步骤：

```text
读取工单 -> 查询订单 -> 核对退款规则 -> 调用退款工具 -> 回写处理结果
```

执行过程中可能遇到完全不同的失败：

| 失败 | 再试是否可能恢复 | 正确处理方向 |
| --- | --- | --- |
| 模型服务短暂返回 429 | 可能 | 退避后有限重试 |
| 工具调用网络超时，结果未知 | 可能，但要先查状态 | 查询原操作结果，再决定是否重试 |
| 当前用户无退款权限 | 不会 | 立即停止，进入审批或人工处理 |
| 订单已完成退款 | 不需要 | 按业务终态结束，不再执行写操作 |
| 工单缺少订单号 | 单纯重试不会 | 向用户补充提问或人工补录 |
| 模型连续生成相同非法参数 | 通常不会 | 识别重复失败并隔离 |

如果编排器只有统一的 `catch (Exception)`，就很容易形成下面的成本放大链：

```text
工具确定性拒绝
  -> 再次调用模型规划
  -> 模型换一种说法调用同一工具
  -> 工具再次拒绝
  -> 队列重新投递整项任务
  -> 从头重复读取、推理与调用
```

因此，Agent 的重试策略不能只看“是否抛异常”，而要回答三个问题：

1. 失败属于临时故障、确定性拒绝，还是结果未知？
2. 本次运行还剩多少次、多少时间和多少成本预算？
3. 自动恢复失败后，需要保留哪些事实供人工判断和安全重放？

## 二、核心概念：Agent 死信记录保存的不是一段异常文本

传统消息队列会在消息超过最大接收次数后将其移入死信队列。AWS SQS 官方文档把 DLQ 描述为隔离未被成功消费消息的队列，并建议根据业务设置 `maxReceiveCount`。这个思想可以用于 Agent 任务，但不能机械照搬。

Agent 运行除了消息体，还包含计划、模型调用、工具观察和副作用。因此，一条可处理的 Agent 死信记录至少应包含：

| 字段 | 用途 |
| --- | --- |
| `runId` | 定位一次运行，关联轨迹和审计记录 |
| `goalSummary` | 说明用户目标，但避免保存不必要的完整 Prompt |
| `currentStep` | 标明失败发生在哪一步 |
| `failureType` | 区分临时故障、确定性拒绝、结果未知等类型 |
| `failureCode` | 使用稳定业务错误码，而不是依赖异常文案 |
| `failureFingerprint` | 识别同一步骤、同一错误是否反复出现 |
| `attemptCount` | 记录已消费的重试次数 |
| `committedActions` | 保存已经成功提交的副作用事实 |
| `lastObservationSummary` | 提供最小必要的失败上下文 |
| `nextAction` | 指明补资料、审批、人工核查或安全重放 |

死信队列的核心价值不是“把失败任务换个地方存”，而是建立一道状态边界：**进入死信状态后，自动执行器不再继续调用模型和有副作用工具。**

## 三、先分类，再决定重试、终止还是隔离

可以先使用一个足够小的失败分类：

```java
/**
 * Agent 执行失败类型。
 *
 * <p>分类结果由后端异常映射规则产生，不允许模型自行决定是否重试。</p>
 */
public enum AgentFailureType {
    TRANSIENT,
    DETERMINISTIC,
    UNKNOWN_OUTCOME,
    HUMAN_INPUT_REQUIRED
}
```

- `TRANSIENT`：限流、短暂不可用、连接失败等，满足预算时可以退避重试。
- `DETERMINISTIC`：权限拒绝、参数违反业务规则、资源状态不允许等，相同条件下重试不会改变结果。
- `UNKNOWN_OUTCOME`：请求超时但远端可能已经提交，必须先查询结果，不能直接重放写操作。
- `HUMAN_INPUT_REQUIRED`：缺少订单号、审批意见或业务判断，需要外部输入才能继续。

不要让模型通过输出 `RETRY` 来决定后端是否真的重试。模型可以提出下一步建议，但异常类型、重试资格和副作用状态必须由确定性代码判断。

## 四、适用场景与不适用场景

### 适合引入 Agent 死信机制

- Agent 由队列异步执行，任务可能被多次投递。
- 一次运行会调用多个外部工具，部分步骤具有副作用。
- 模型调用和工具调用成本较高，需要限制失败放大。
- 失败任务需要人工补资料、审批或核查后再恢复。
- 团队需要统计哪些业务规则、工具或输入最容易导致失败。

### 不适合一开始就建设复杂平台

- 同步接口只进行一次只读模型调用，失败直接返回用户即可。
- 当前系统还没有明确的运行状态和错误码，应先把基础状态管理补齐。
- 只是开发环境里的偶发异常，日志已经足以定位，不需要先引入 Kafka 或独立队列。

死信队列也不是错误日志的替代品。日志用于排查技术细节；死信记录代表一项需要后续业务处理的任务状态。

## 五、工程落地：给 Agent 运行增加可执行的失败状态机

### 1. 定义运行状态与重试预算

```java
/** Agent 运行状态。 */
public enum AgentRunStatus {
    RUNNING,
    RETRY_WAITING,
    WAITING_HUMAN,
    DEAD_LETTERED,
    SUCCEEDED
}
```

```java
/**
 * Agent 单次运行记录。
 *
 * <p>记录自动恢复所需的最小状态，完整轨迹应由独立审计或可观测系统保存。</p>
 */
public class AgentRun {

    private String runId;
    private AgentRunStatus status;
    private String currentStep;
    private int attemptCount;
    private int maxAttempts;
    private Instant deadline;
    private BigDecimal consumedCost;
    private BigDecimal maxCost;

    // 省略由 IDE 生成的 getter 和 setter。
}
```

次数不是唯一预算。生产系统通常还要限制运行截止时间和费用。即使临时故障理论上可恢复，只要任一预算耗尽，也应停止自动重试。

### 2. 用稳定错误码映射失败类型

```java
/**
 * 将工具异常转换为编排层可处理的失败分类。
 *
 * @param exception 工具边界抛出的业务异常
 * @return 后端确定的失败类型
 */
public AgentFailureType classify(ToolExecutionException exception) {
    if ("RATE_LIMITED".equals(exception.getCode())
            || "TEMPORARILY_UNAVAILABLE".equals(exception.getCode())) {
        return AgentFailureType.TRANSIENT;
    }
    if ("TIMEOUT_RESULT_UNKNOWN".equals(exception.getCode())) {
        return AgentFailureType.UNKNOWN_OUTCOME;
    }
    if ("MISSING_REQUIRED_INFORMATION".equals(exception.getCode())) {
        return AgentFailureType.HUMAN_INPUT_REQUIRED;
    }
    return AgentFailureType.DETERMINISTIC;
}
```

这里没有为未知错误默认重试。无法识别的失败应尽早暴露并隔离，避免一个新缺陷触发无限调用。实际项目应优先复用现有统一错误码体系。

### 3. 在编排主流程中集中做状态决策

```java
/**
 * 处理一次 Agent 工具执行失败。
 *
 * @param run 当前运行记录
 * @param exception 工具执行异常
 */
@Transactional
public void handleFailure(AgentRun run, ToolExecutionException exception) {
    AgentFailureType failureType = classify(exception);
    String fingerprint = DigestUtil.sha256Hex(
            run.getCurrentStep() + ":" + exception.getCode());

    // MAIN：结果未知时先冻结写操作，等待状态核查，禁止直接重放。
    if (failureType == AgentFailureType.UNKNOWN_OUTCOME) {
        deadLetterService.record(run, exception, fingerprint, "核查远端操作结果");
        run.setStatus(AgentRunStatus.DEAD_LETTERED);
        agentRunRepository.save(run);
        return;
    }

    if (failureType == AgentFailureType.HUMAN_INPUT_REQUIRED) {
        run.setStatus(AgentRunStatus.WAITING_HUMAN);
        agentRunRepository.save(run);
        return;
    }

    boolean retryBudgetAvailable = run.getAttemptCount() < run.getMaxAttempts()
            && Instant.now().isBefore(run.getDeadline())
            && run.getConsumedCost().compareTo(run.getMaxCost()) < 0;
    boolean repeatedFailure = failureRecordRepository
            .countByRunIdAndFingerprint(run.getRunId(), fingerprint) >= 2;

    if (failureType == AgentFailureType.TRANSIENT
            && retryBudgetAvailable
            && !repeatedFailure) {
        run.setAttemptCount(run.getAttemptCount() + 1);
        run.setStatus(AgentRunStatus.RETRY_WAITING);
        agentRunRepository.save(run);
        retryScheduler.scheduleWithBackoff(run.getRunId(), run.getAttemptCount());
        return;
    }

    // MAIN：确定性失败、重复失败或预算耗尽后终止自动执行并进入死信状态。
    deadLetterService.record(run, exception, fingerprint, "人工核查后决定是否重放");
    run.setStatus(AgentRunStatus.DEAD_LETTERED);
    agentRunRepository.save(run);
}
```

示例中的“相同失败出现 2 次”只是演示，不是通用最佳值。阈值应根据错误类型和业务成本确定。更重要的是，指纹只使用稳定的步骤和错误码，不要直接对包含时间戳、请求 ID 的完整异常文案做哈希，否则每次失败都会产生不同指纹。

### 4. 保存最小必要的死信信息

```java
/**
 * 创建 Agent 死信记录。
 *
 * @param run 失败的 Agent 运行
 * @param exception 工具执行异常
 * @param fingerprint 稳定失败指纹
 * @param nextAction 建议的人工处理动作
 */
@Transactional
public void record(
        AgentRun run,
        ToolExecutionException exception,
        String fingerprint,
        String nextAction) {

    AgentDeadLetter deadLetter = new AgentDeadLetter();
    deadLetter.setRunId(run.getRunId());
    deadLetter.setCurrentStep(run.getCurrentStep());
    deadLetter.setFailureCode(exception.getCode());
    deadLetter.setFailureFingerprint(fingerprint);
    deadLetter.setAttemptCount(run.getAttemptCount());
    deadLetter.setObservationSummary(exception.getSafeSummary());
    deadLetter.setNextAction(nextAction);
    deadLetter.setCreatedAt(Instant.now());
    agentDeadLetterRepository.save(deadLetter);
}
```

`getSafeSummary()` 应返回经过业务定义的最小摘要，不应把完整 Prompt、访问令牌、身份证号或工具原始响应直接写进死信表。死信队列往往会被更多运维和支持人员访问，它本身也是敏感数据边界。

### 5. 人工重放必须创建新运行

人工修正资料后，不要把原记录从 `DEAD_LETTERED` 直接改回 `RUNNING`。更安全的做法是：

```text
原 runId 保持 DEAD_LETTERED
  -> 人工填写处理结论或补充数据
  -> 创建新的 runId
  -> 关联 sourceRunId
  -> 从安全检查点恢复
  -> 重新校验权限、业务状态和已提交副作用
```

这样可以保留原失败事实，也能避免重放时错误复用旧授权、旧计划和过期观察结果。

## 六、数据库表、Kafka DLT 还是云消息队列 DLQ

| 实现方式 | 适合场景 | 主要注意点 |
| --- | --- | --- |
| 数据库死信表 | 任务量不大，需要后台人工处理 | 用状态和索引支持领取、处理、审计 |
| Kafka 死信主题 | 已使用 Kafka，任务事件化程度高 | 业务状态仍应落库，不能只依赖消息 |
| 云消息队列 DLQ | 已使用 SQS 等托管队列 | 配置最大接收次数和保留期，处理重驱动权限 |

Spring for Apache Kafka 官方文档提供 DLT 处理策略，例如失败后是否继续启动容器、是否总是重试 DLT 处理器等。这些能力解决消息消费层问题；Agent 的副作用事实、失败分类和人工恢复状态仍需要业务编排层自己维护。

## 七、常见坑

### 1. 所有异常都按三次重试

权限拒绝和参数错误不会因为“第三次”而恢复。统一次数策略会放大成本，也会掩盖业务缺陷。

### 2. 工具超时后直接重放

超时只表示调用方没收到结果，不代表远端没有成功。应使用幂等键或结果查询接口确认状态，再决定下一步。

### 3. 只计算消息重投次数

一次消息消费内部可能已经调用模型多轮。预算必须覆盖运行级的模型轮次、工具次数、时间和成本，不能只看队列的接收次数。

### 4. 死信后仍允许后台自动扫描重跑

如果定时任务无条件重放死信，死信状态就失去了隔离意义。重放必须有明确触发者、修复原因和新的运行标识。

### 5. 把完整上下文保存进死信表

完整 Prompt 和工具响应可能包含隐私、密钥或内部策略。只保存人工处理必需的摘要和引用标识，详细轨迹放在权限更严格的审计系统。

### 6. 死信队列没有负责人和处理时限

只堆积不处理的 DLQ 是另一个黑洞。每类死信应有负责人、告警阈值、处理时限和关闭原因。

### 7. 把模型的反思当成失败分类器

Reflection 可以帮助生成修正建议，但不能替代确定性的错误码、权限判断和副作用核查。是否重试必须由编排器控制。

## 八、实践建议

1. 先统一工具错误码，把临时故障、确定性拒绝、结果未知和待补信息分开。
2. 为每次运行同时设置次数、截止时间和成本预算，任一耗尽即停止自动执行。
3. 使用稳定失败指纹识别重复失败，避免模型换一种参数表达后继续空转。
4. 对有副作用工具保存已提交事实；结果未知时优先查询，不直接重放。
5. 死信记录只保存最小必要信息，并对后台查询实施权限控制和脱敏。
6. 人工恢复时创建新运行，重新校验授权、资源版本和业务前提。
7. 监控死信率、重复失败指纹、平均自动重试次数和人工处理时长。

建议至少覆盖以下测试：

| 场景 | 预期结果 |
| --- | --- |
| 首次出现临时限流且预算充足 | 进入退避等待 |
| 相同稳定错误重复出现 | 停止自动重试并进入死信 |
| 权限拒绝 | 立即进入死信或审批流程 |
| 写工具结果未知 | 禁止直接重放，要求状态核查 |
| 缺少业务信息 | 进入待人工输入状态 |
| 次数、时间或成本任一耗尽 | 进入死信 |
| 人工修复后重放 | 创建新 `runId` 并关联原运行 |

## 九、总结

可靠的 Agent 不是“失败后永远不放弃”，而是知道什么值得重试、什么必须停止、什么需要人来补充事实。

死信队列为 Agent 编排建立了明确边界：临时故障在预算内恢复；确定性失败立即停止；结果未知先核查副作用；自动恢复无效后保存最小事实并交给人工处理。

对于 Java 团队，第一步不必先搭建复杂平台。可以从四件事开始：统一工具错误码、给运行设置重试预算、增加 `DEAD_LETTERED` 状态、建立一张可人工处理的死信表。这样就能阻止失败任务持续消耗模型和工具资源，同时为后续安全恢复留下可靠依据。

## 参考资料

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Amazon SQS Developer Guide：Using dead-letter queues](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-dead-letter-queues.html)
- [Spring for Apache Kafka Reference：Dead Letter Topic Strategies](https://docs.spring.io/spring-kafka/reference/retrytopic/dlt-strategies.html)
- [OWASP：Top 10 for Agentic Applications for 2026](https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026/)
