---
title: AI Agent 完成条件验证入门：别让模型一句“已完成”替代业务验收
description: 用结构化完成声明、业务事实证据和确定性验收器判断 Agent 任务是否真正完成，避免漏步骤、假成功与重复写入。
date: 2026-08-14
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - Reflection
category: Agent 架构与编排
domain: agent-architecture
level: L3-进阶
articleType: deep-dive
---

# AI Agent 完成条件验证入门：别让模型一句“已完成”替代业务验收

模型很擅长生成听起来完整的总结，却不能仅凭自然语言证明外部系统已经完成写入。生产级 Agent 应把“我认为完成了”视为候选结论，再由 Java 编排器读取订单、工单、审批等真实业务状态，确定任务是完成、继续执行还是转人工。

本文以“售后 Agent 创建退款工单并通知用户”为场景，介绍如何设计可验证的完成条件。重点不是再调用一次模型做主观打分，而是把关键后置条件变成可执行、可审计的业务验收规则。

## 一、背景与问题：答案写完了，任务不一定完成

一个售后任务可能包含以下步骤：

```text
核对订单 -> 判断退款资格 -> 创建退款工单 -> 发送通知 -> 返回处理结果
```

模型可能在这些情况下提前输出“退款申请已完成”：

- 工具返回了“已受理”，但工单实际仍处于创建中。
- 创建工单成功，通知发送失败，模型仍根据前半段结果总结成功。
- 模型计划中遗漏了通知步骤，却认为主要目标已经实现。
- 工具响应丢失，模型把“没有看到错误”误认为写入成功。
- 旧观察显示工单存在，但随后被人工撤销。

这些问题不能只靠更强的提示词解决。完成与否取决于外部世界的真实状态，而模型看到的只是有限、可能过期的上下文。

## 二、核心概念：完成声明不是完成事实

可以把任务结束拆成三层：

| 层次 | 谁负责 | 回答的问题 |
| --- | --- | --- |
| 候选完成声明 | 模型 | 我为什么认为目标已经完成？ |
| 事实证据 | 只读工具或业务查询 | 外部系统当前实际是什么状态？ |
| 完成验收 | 确定性编排器 | 所有必要后置条件是否满足？ |

Spring AI 官方文档把工具调用描述为模型提出调用请求、应用执行工具、应用再把结果返回模型的过程。这意味着真实工具是否执行成功，最终由应用掌握，而不是由模型的自然语言决定。

Spring AI 的结构化输出转换可以把模型文本映射为 Java 类型，但官方文档同时提醒，这种转换本身不保证结果语义正确。因此，结构化 DTO 适合承载“候选完成声明”，不能代替业务验收。

### 完成条件和步骤列表的区别

步骤描述“准备怎么做”，完成条件描述“做到什么程度才算结束”。例如：

```text
步骤：调用 createRefundCase
完成条件：指定订单存在唯一退款工单，状态为 ACCEPTED，金额与审批结果一致
```

工具调用返回成功只是证据之一。对于关键写操作，最好通过独立只读查询确认最终状态，而不是直接信任模型转述或瞬时响应。

## 三、适用场景与不适用场景

### 适合引入完成条件验证

- Agent 会执行创建工单、退款申请、发布配置等有副作用操作。
- 一个目标需要多个工具步骤，允许部分成功。
- 工具采用异步处理，受理成功不等于业务完成。
- 任务会暂停、恢复或跨队列重放，观察结果可能过期。
- 业务需要证明“为什么判定完成”，用于审计或人工复核。

### 不适合过度建设

- 单次知识问答没有外部副作用，引用和答案质量评估通常更重要。
- 完成条件只能依赖主观表达，例如“文案是否足够有感染力”，可以使用评估模型，但不能伪装成确定性业务验收。
- 极低风险的草稿生成任务，用户本身就是最终验收者，不必建设复杂状态机。
- 下游没有可查询状态，也没有稳定业务标识时，应先补齐接口契约，不能让模型猜测结果。

确定性验收也不能替代人工审批。金额越权、法规判断等高风险决策即使技术条件满足，仍可能需要人确认。

## 四、工程落地：先定义验收契约，再允许结束运行

### 1. 在任务创建时固化完成条件

完成条件应来自业务模板或后端规则，不应完全由模型临时生成：

```java
/**
 * Agent 运行的完成条件。
 *
 * <p>适用于售后退款任务，核心协作对象为运行编排器和业务验收器。</p>
 *
 * @param code 稳定的条件编码
 * @param required 是否为任务完成的必要条件
 */
public record CompletionCriterion(String code, boolean required) {
}
```

```java
List<CompletionCriterion> criteria = List.of(
        new CompletionCriterion("REFUND_CASE_ACCEPTED", true),
        new CompletionCriterion("REFUND_AMOUNT_MATCHED", true),
        new CompletionCriterion("CUSTOMER_NOTICE_RECORDED", true)
);
```

条件编码必须稳定，便于测试、审计和版本治理。不要把一段自由文本直接当作可执行规则，也不要让模型删除 `required` 条件。

### 2. 让模型返回结构化候选声明

模型可以说明它认为哪些条件已满足，以及证据来自哪次工具观察：

```java
/**
 * 模型提交的候选完成声明。
 *
 * <p>该对象只表达模型判断，不代表任务已经通过业务验收。</p>
 *
 * @param claimedComplete 模型是否申请结束任务
 * @param evidenceRefs 模型引用的观察事件编号
 * @param summary 面向用户的候选结果摘要
 */
public record CompletionClaim(
        boolean claimedComplete,
        List<String> evidenceRefs,
        String summary) {
}
```

可以使用 Spring AI 结构化输出能力映射该对象，但必须把它当成不可信输入。`evidenceRefs` 只能引用当前运行中已经持久化的观察事件，不能由模型凭空创建证据。

### 3. 从业务系统重新读取当前事实

验收阶段应使用运行时保存的可信 `orderId`、租户和用户上下文查询，不允许模型在完成声明中替换资源范围：

```java
/**
 * 查询退款任务的当前业务事实。
 *
 * @param run 已绑定可信订单范围的 Agent 运行
 * @return 用于完成验收的最新事实快照
 */
@Transactional(readOnly = true)
public RefundCompletionFacts loadCompletionFacts(AgentRun run) {
    RefundCase refundCase = refundCaseRepository.getByOrderId(run.getOrderId());
    CustomerNotice notice = customerNoticeRepository.getByRunId(run.getRunId());

    // MAIN：验收必须重新读取当前状态，不能直接复用模型上下文中的旧观察。
    return new RefundCompletionFacts(
            refundCase.getStatus(),
            refundCase.getApprovedAmount(),
            notice.getStatus(),
            refundCase.getVersion()
    );
}
```

如果写操作响应丢失，先用幂等键或业务标识查询原操作结果。不要为了“完成验收”再调用一次写工具，否则验收动作本身可能制造重复副作用。

### 4. 用确定性规则逐项验收

```java
/**
 * 验收退款任务是否满足全部必要完成条件。
 *
 * @param run 当前 Agent 运行
 * @param facts 最新业务事实
 * @return 包含通过项和未通过项的验收结果
 */
public CompletionVerification verifyCompletion(
        AgentRun run,
        RefundCompletionFacts facts) {
    List<String> passed = new ArrayList<>();
    List<String> failed = new ArrayList<>();

    if (facts.refundStatus() == RefundStatus.ACCEPTED) {
        passed.add("REFUND_CASE_ACCEPTED");
    } else {
        failed.add("REFUND_CASE_ACCEPTED");
    }

    if (facts.approvedAmount().compareTo(run.getApprovedAmount()) == 0) {
        passed.add("REFUND_AMOUNT_MATCHED");
    } else {
        failed.add("REFUND_AMOUNT_MATCHED");
    }

    if (facts.noticeStatus() == NoticeStatus.SENT) {
        passed.add("CUSTOMER_NOTICE_RECORDED");
    } else {
        failed.add("CUSTOMER_NOTICE_RECORDED");
    }

    return new CompletionVerification(failed.isEmpty(), passed, failed);
}
```

这里没有用大段 `try-catch` 返回默认成功，也没有让异常变成“条件未通过”。查询失败代表本次无法验收，应明确进入系统错误或等待状态。

### 5. 由编排器决定结束、继续还是人工处理

```java
/**
 * 处理模型提交的候选完成声明。
 *
 * @param run 当前 Agent 运行
 * @param claim 模型提交的候选声明
 */
@Transactional
public void handleCompletionClaim(AgentRun run, CompletionClaim claim) {
    RefundCompletionFacts facts = loadCompletionFacts(run);
    CompletionVerification verification = verifyCompletion(run, facts);

    if (verification.completed()) {
        // MAIN：只有确定性验收通过，运行状态才允许进入已完成。
        run.complete(claim.summary(), facts.refundVersion());
        agentRunRepository.save(run);
        return;
    }

    run.recordVerificationFailure(verification.failedCriteria());
    if (run.getVerificationAttempts() >= 2) {
        run.requireManualReview();
    } else {
        run.continueWithMissingCriteria(verification.failedCriteria());
    }
    agentRunRepository.save(run);
}
```

未通过时不要把整个任务从头重跑。编排器应把明确的缺失条件交给下一轮，例如只补发通知；若重复验收仍无进展，则停止模型循环并转人工，避免“评估不通过 -> 重新生成 -> 再评估”的无限消耗。

## 五、Reflection 与确定性验收如何分工

Anthropic 在“Building effective agents”中介绍了 evaluator-optimizer：一个模型生成结果，另一个模型提供评价，循环改进。这种模式适合存在清晰评价标准、但仍需语言判断的内容任务。

两类验收可以组合，但职责不同：

| 验收类型 | 示例 | 适合的执行者 |
| --- | --- | --- |
| 业务事实验收 | 工单是否存在、金额是否一致 | Java 规则与业务查询 |
| 安全策略验收 | 是否超过权限、是否缺少审批 | 权限引擎与策略规则 |
| 内容质量评估 | 回复是否清楚、是否遗漏解释 | 评估模型或人工 |

模型评估不能覆盖确定性失败。例如数据库显示通知未发送，即使评估模型认为回复内容很好，任务也不能标记为完成。

## 六、常见坑

### 1. 让执行模型同时担任最终验收者

同一模型容易沿用自己的假设。关键业务事实应由独立查询和后端规则验收；主观质量才考虑独立评估模型。

### 2. 把结构化输出当成真实性保证

JSON 字段齐全只说明格式可解析，不说明 `claimedComplete=true` 是真的。解析、参数校验和业务验收是三层不同边界。

### 3. 只检查工具调用是否发生

调用发生不等于副作用提交，也不等于异步流程完成。应检查最终业务状态和必要版本。

### 4. 验收时重复执行写工具

验收器应优先只读。结果未知时先查原请求状态；确需补偿或重试时，由编排器按幂等协议发起新的受控动作。

### 5. 用旧观察验收新状态

长任务、暂停恢复和人工介入都会让观察过期。验收前重新读取关键事实，并记录读取时间或对象版本。

### 6. 每个失败都继续让模型反思

权限不足、审批缺失、依赖故障等确定性阻塞不应靠反思解决。编排器应直接进入等待、拒绝或人工状态。

### 7. 完成条件没有版本

业务规则变化后，旧运行可能按新标准突然失败。任务创建时应记录完成条件集版本，迁移规则需要显式设计。

## 七、实践建议与验证清单

1. 在任务创建时固化必要完成条件和规则版本。
2. 将模型完成声明设计为候选输入，不直接更新运行终态。
3. 只从可信运行上下文读取资源标识和权限范围。
4. 验收关键副作用时重新查询当前业务事实。
5. 将确定性业务验收与主观内容质量评估分开。
6. 对未通过条件进行定向续跑，并设置验收次数、时间和成本上限。
7. 持久化通过项、失败项、证据版本和最终停止原因。

建议至少覆盖以下测试：

| 场景 | 预期结果 |
| --- | --- |
| 模型声明完成，但通知未发送 | 运行不进入完成，只补齐通知步骤 |
| 工单受理且金额、通知均匹配 | 验收通过并保存事实版本 |
| 模型引用不存在的观察编号 | 拒绝候选声明，不伪造证据 |
| 写工具响应丢失 | 通过业务标识查询原结果，不重复写入 |
| 验收查询失败 | 明确记录系统错误，不返回默认成功 |
| 连续两次无进展 | 停止模型循环并转人工复核 |
| 恢复旧任务时业务状态变化 | 使用最新事实重新验收 |

## 八、总结

Agent 的自然语言结论只是候选答案，外部系统的当前状态才是完成事实。生产实现应在模型与运行终态之间增加确定性完成验收：任务创建时固化条件，模型提交结构化声明，后端重新读取可信事实，再逐项判断完成、续跑或人工处理。

对 Java 团队而言，最重要的边界是：模型负责提出下一步和解释结果，工具负责改变或读取现实，编排器负责决定任务是否真正结束。把这个边界固定下来，才能避免“回答看起来完成了，业务其实只做了一半”。

## 参考资料

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference：Structured Output Converter](https://docs.spring.io/spring-ai/reference/api/structured-output-converter.html)
- [Anthropic：Building effective agents](https://www.anthropic.com/research/building-effective-agents)
