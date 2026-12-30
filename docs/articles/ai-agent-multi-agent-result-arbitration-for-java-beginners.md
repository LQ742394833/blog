---
title: AI Agent 多 Agent 结果仲裁入门：别让并行结论互相打架
description: 面向 Java / Spring Boot 初学者，介绍多 Agent 并行执行后的证据合并、冲突仲裁和人工升级边界。
date: 2026-08-27
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Multi-Agent
  - 结果仲裁
category: Agent 架构与编排
domain: agent-architecture
level: L3-进阶
articleType: deep-dive
---

# AI Agent 多 Agent 结果仲裁入门：别让并行结论互相打架

把一个任务拆给多个 Agent 并行处理，通常能降低等待时间：一个 Agent 查订单，一个 Agent查库存，另一个 Agent 检查售后规则。但并行结束后，系统会遇到更棘手的问题：它们可能基于不同时间点、不同权限或不同资料得出互相矛盾的结论。

如果最后只是把三段文本拼起来再让模型“选一个”，冲突就被隐藏了。生产系统需要一个明确的 fan-in（汇聚）阶段：先验证每个结果的来源和版本，再按业务规则仲裁；无法确定时，输出待人工确认，而不是伪造一致答案。

## 背景：并行 Agent 为什么会冲突

常见冲突并不一定意味着某个 Agent “笨”：

| 冲突来源 | 示例 | 应对重点 |
| --- | --- | --- |
| 观察时间不同 | 库存 Agent 读到 10 件，订单 Agent 随后已锁定 8 件 | 记录 `observedAt`，提交前重查 |
| 数据源不同 | CRM 说客户是 VIP，财务系统仍是普通等级 | 给事实标注来源和权威级别 |
| 权限范围不同 | 一个 Agent 能看全量订单，另一个只能看租户子集 | 汇聚器检查主体和租户 |
| 语义不一致 | “可退款”被一个 Agent 理解成“符合规则”，另一个理解成“已审批” | 统一结构化状态，不合并自然语言 |

Spring AI 文档把工作流描述为由代码编排固定路径，把 Agent 描述为由模型动态决定过程。多 Agent fan-out/fan-in 更适合采用“模型负责提出候选，代码负责汇聚和裁决”的混合方式。

## 先区分三个概念

### 候选结论不是业务事实

Agent 输出的 `recommendedAction` 只是候选。订单状态、库存数量、审批状态等事实必须来自授权工具或数据库，并带有读取时间、版本和来源。候选结论不能覆盖事实。

### 一致不是多数票

三个 Agent 都说“可以退款”，不代表规则允许退款。多数票只能用于低风险偏好判断，不能替代权限、金额上限、订单状态等确定性约束。

### 仲裁和复核是两个阶段

仲裁器负责按已知规则选择、拒绝或标记冲突；复核器负责在提交前重新读取关键事实。即使仲裁结果唯一，也不能跳过写操作前的版本检查。

## 适用场景与不适用场景

适合：多个只读研究任务可以并行、结果需要合并成一个决策、不同数据源有明确权威顺序的场景，例如售后建议、风控初筛、运营报告生成。

不适合：任务本身严格串行、每一步都会产生副作用，或没有定义事实来源和冲突处理人的场景。此时先使用单 Agent 工作流，把状态和验收规则补齐，再考虑并行。

## 设计一份可仲裁的结果协议

不要让汇聚器解析自然语言。每个子 Agent 返回固定结构，至少包含：

```java
/**
 * 子 Agent 提交给汇聚器的候选结果。
 * 该对象只描述观察和建议，不代表已经执行了业务写操作。
 */
public record AgentCandidate(
        String agentId,
        String subjectId,
        String tenantId,
        String decision,
        String evidenceSource,
        String evidenceVersion,
        Instant observedAt,
        String rationale) {
}
```

`decision` 应使用有限枚举，例如 `REFUND_ALLOWED`、`REFUND_REJECTED`、`NEEDS_REVIEW`，不要允许每个 Agent 自定义一套同义词。`evidenceVersion` 可以是数据库行版本、业务快照号或外部系统返回的修订号，具体取值由领域系统定义。

## Spring Boot 汇聚与仲裁骨架

下面的代码故意把确定性规则放在 Java 中。模型可以参与解释，但不能改变租户、权限和金额边界。

```java
/**
 * 负责合并并行 Agent 的候选结果，输出可审计的仲裁状态。
 * 核心协作对象是 AgentCandidate、事实读取服务和人工复核队列。
 */
@Service
public class AgentResultArbitrator {

    /**
     * 对同一业务主体的候选结论执行仲裁。
     *
     * @param candidates 同一租户、同一主体下的并行候选结果
     * @param currentFacts 提交前读取的权威业务事实
     * @return 仲裁后的业务状态；存在不可消解冲突时返回 NEEDS_REVIEW
     */
    public ArbitrationResult arbitrate(
            List<AgentCandidate> candidates,
            RefundFacts currentFacts) {
        candidates.forEach(candidate -> {
            if (!candidate.tenantId().equals(currentFacts.tenantId())) {
                throw new IllegalArgumentException("候选结果租户与业务事实不一致");
            }
            if (!candidate.subjectId().equals(currentFacts.orderId())) {
                throw new IllegalArgumentException("候选结果主体与业务事实不一致");
            }
        });

        boolean hasReject = candidates.stream()
                .anyMatch(candidate -> "REFUND_REJECTED".equals(candidate.decision()));
        boolean hasAllow = candidates.stream()
                .anyMatch(candidate -> "REFUND_ALLOWED".equals(candidate.decision()));

        // MAIN：权限、订单状态和版本是硬门槛，不能用多数票覆盖。
        if (!currentFacts.refundEligible() || currentFacts.versionChanged()) {
            return ArbitrationResult.review("权威事实不满足退款条件或版本已变化");
        }
        if (hasAllow && hasReject) {
            return ArbitrationResult.review("并行 Agent 对同一主体给出冲突结论");
        }
        if (hasAllow) {
            return ArbitrationResult.allowed();
        }
        return ArbitrationResult.rejected();
    }
}
```

这里的 `RefundFacts` 应由后端根据当前用户、租户和订单版本读取，不能直接相信 Agent 传回的字段。`versionChanged` 表示候选观察到的版本与提交前版本不一致；发生这种情况时应重新规划或转人工，而不是继续写入。

## 与 Spring AI Tool Calling 的边界

Spring AI 可以自动管理 `ToolCallingAdvisor` 的工具循环，也支持关闭自动循环后由应用使用 `ToolCallingManager` 手动驱动。需要 fan-in 仲裁时，建议在应用层接管关键阶段：

```java
ChatClientResponse response = chatClient.prompt()
        .user("请输出退款审核候选，不要执行退款")
        .tools(readOnlyTools)
        .advisors(AdvisorParams.toolCallingAdvisorAutoRegister(false))
        .call()
        .chatClientResponse();
```

应用接收到每个子 Agent 的结构化候选后，先执行本地校验和仲裁，再决定是否允许下一轮模型调用或进入人工队列。高风险写工具应在仲裁和最新事实复核之后单独执行，并继续使用工具层的幂等键与审批机制。

## 冲突处理策略

### 证据优先级

为每类事实定义权威来源，例如订单状态以订单库为准、支付状态以支付服务为准。优先级必须是代码或配置中的显式规则，并记录命中的规则编号。

### 时间窗口

只读结果不是永久有效。为候选设置最大可接受陈旧时间，例如 30 秒；超过窗口直接标记 `STALE`，要求重查。时间窗口应按业务风险配置，不能照搬示例值。

### 冲突分类

建议至少区分：可由重查消解的过期冲突、由来源权威性消解的来源冲突、需要领域专家判断的规则冲突，以及疑似越权或数据泄露的安全冲突。不同类别进入不同处理路径。

### 人工升级

人工队列应保存候选摘要、证据来源、版本、冲突字段和规则命中信息，不要只保存三段完整 Prompt。人工处理后写入明确的业务决定，供后续评估使用。

## 常见坑

- **让总结 Agent 直接选文本**：它可能把语气更自信的错误结论当成正确答案。
- **把多数票当授权**：权限和金额限制必须由确定性代码校验。
- **丢弃来源和版本**：没有证据元数据就无法判断冲突是否只是过期。
- **仲裁后直接写库**：写入前仍要重查事实并校验版本。
- **所有冲突都自动重试**：规则冲突重试不会产生新事实，应转人工。
- **把完整中间结果塞回 Prompt**：汇聚阶段只传结构化摘要和必要证据，控制上下文与敏感数据。

## 测试与观测

至少覆盖以下用例：候选全部一致、允许与拒绝冲突、候选跨租户、证据过期、版本变化、来源不可用和重复提交。每个测试都应断言最终状态以及是否调用了写工具。

建议记录低基数指标：`fanout_count`、`conflict_type`、`arbitration_result`、`manual_review`、`stale_candidate`。完整理由和证据引用放入审计记录，避免把敏感 Prompt 或原始业务数据写进指标标签。

## 实践建议

先从两个只读 Agent 开始，给每个结果加上主体、租户、来源和版本；再实现一个纯 Java 仲裁器，并为冲突建立人工出口。只有在冲突率、重查成功率和人工处理时延都可观测后，才考虑让模型参与解释或提出下一步计划。任何会产生副作用的工具，都应与 fan-in 结果提交解耦，并保留幂等、审批和审计边界。

## 小结

多 Agent 的难点不在 fan-out，而在 fan-in：并行结果必须被当作带证据的候选，而不是可以直接拼接的答案。可靠的汇聚流程是“结构化结果 -> 租户与主体校验 -> 权威事实复核 -> 显式规则仲裁 -> 冲突人工升级 -> 独立写入”。模型负责探索和解释，后端负责事实、权限和最终决定。

## 参考资料

- [Spring AI：Effective Agents](https://docs.spring.io/spring-ai/reference/api/effective-agents.html)
- [Spring AI：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI：Structured Output Converter](https://docs.spring.io/spring-ai/reference/api/structured-output-converter.html)
- [LangGraph：Workflows and Agents](https://docs.langchain.com/oss/python/langgraph/workflows-agents)
- [Anthropic：Building effective agents](https://www.anthropic.com/research/building-effective-agents)
