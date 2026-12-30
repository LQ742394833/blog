---
title: AI Agent 审批有效期入门：别让一次同意永久授权后续工具调用
description: 面向 Java 开发者讲清 Agent 高风险工具审批如何绑定参数、资源版本与有效期，避免审批后偷换动作或过期执行。
date: 2026-09-01
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
category: 安全、权限与合规治理
domain: security-governance
level: L3-进阶
articleType: deep-dive
---

# AI Agent 审批有效期入门：别让一次同意永久授权后续工具调用

很多 Agent 在执行退款、发邮件、删除文件前会弹出“是否允许”。这比完全自动执行安全，但还不够：用户批准的是“给订单 1001 退款 50 元”，执行器稍后收到的却可能变成“退款 500 元”；审批排队半小时后，订单状态也可能已经变化。

真正可用的人工审批不是一个布尔值，而是一份短期、不可偷换、可审计的执行授权。本文用 Spring Boot 的方式说明如何把审批与具体动作绑定，并在执行前重新验证。

## 背景与问题

典型流程包含三个时刻：模型提出候选动作、用户审批、工具执行。它们不一定发生在同一个请求中，中间可能经历消息队列、服务重启和业务数据变化。

如果数据库只保存 `approved = true`，至少会留下四个漏洞：

1. 审批后替换工具参数，仍能复用原审批结果。
2. 另一个 Agent 运行拿到审批编号后冒用。
3. 审批长期不失效，旧任务恢复后继续执行。
4. 订单、权限或价格已经变化，仍按旧事实操作。

## 核心概念：批准的是动作快照

审批对象应是一份不可变的候选动作快照，而不是“允许这个 Agent 做事”。最小绑定关系如下：

| 字段 | 作用 |
| --- | --- |
| `runId` | 限定到一次 Agent 运行 |
| `toolName` | 限定具体工具 |
| `argumentDigest` | 防止参数在审批后被替换 |
| `resourceVersion` | 防止基于过期业务状态执行 |
| `approvedBy` | 记录真实审批主体 |
| `expiresAt` | 限制授权存活时间 |
| `status` | 保证审批只能消费一次 |

这里的“摘要”应由服务端对规范化参数计算，不能让模型自行提供。审批页面也必须展示摘要对应的可读参数，让用户知道自己批准了什么。

## 适用场景与不适用场景

适合人工能够理解后果、且允许短暂等待的高风险动作，例如退款、外发消息、删除资源、发布配置和跨系统写入。

不适合把所有工具都送去人工审批。高频只读查询应使用最小权限、字段脱敏和限流；毫秒级交易或安全联锁应由确定性规则直接允许或拒绝；不可逆且影响重大的动作即使经过审批，也可能还需要双人复核或专用后台。

## 工程落地思路

### 1. 保存不可变审批快照

```java
/**
 * Agent 工具审批记录，绑定一次候选动作及其业务版本。
 * 审批完成后不得修改动作字段，只允许推进审批状态。
 */
public record ToolApproval(
        String approvalId,
        String runId,
        String toolName,
        String argumentDigest,
        Long resourceVersion,
        String approvedBy,
        Instant expiresAt,
        ApprovalStatus status) {
}
```

参数规范化必须固定字段顺序、数字格式和空值表达，再计算 SHA-256。不要直接对模型原始 JSON 字符串计算摘要，否则字段顺序不同会导致同一动作得到不同结果。

### 2. 把等待审批作为运行状态

模型提出高风险调用后，编排器应保存候选动作，把运行状态改为 `WAITING_APPROVAL`，然后停止本轮工具循环。Spring AI 官方文档将“由外部审批决定是否执行”列为用户控制工具执行的典型场景；具体接管 API 会随版本变化，落地时应以项目使用版本的官方文档为准。

不要让模型在等待期间持续轮询审批工具。审批完成后由事件唤醒原运行，并从检查点继续。

### 3. 执行前原子消费审批

```java
/**
 * 校验并消费工具审批，成功返回后才允许调用真实业务服务。
 * @param command 当前待执行动作
 * @param operator 当前运行的可信用户身份
 * @return 已消费的审批记录
 */
@Transactional
public ToolApproval consumeApproval(ToolCommand command, String operator) {
    ToolApproval approval = approvalRepository.lockById(command.approvalId());

    // MAIN：审批必须同时绑定运行、工具、参数和业务版本。
    if (!approval.runId().equals(command.runId())
            || !approval.toolName().equals(command.toolName())
            || !approval.argumentDigest().equals(command.argumentDigest())
            || !approval.resourceVersion().equals(command.resourceVersion())) {
        throw new IllegalStateException("当前动作与已审批内容不一致");
    }
    if (approval.status() != ApprovalStatus.APPROVED) {
        throw new IllegalStateException("审批状态不允许执行");
    }
    if (Instant.now().isAfter(approval.expiresAt())) {
        throw new IllegalStateException("审批已过期，请重新发起审批");
    }
    if (!approval.approvedBy().equals(operator)) {
        throw new IllegalStateException("审批主体与当前执行上下文不一致");
    }

    approvalRepository.markConsumed(approval.approvalId());
    return approval;
}
```

`lockById` 与 `markConsumed` 必须形成原子状态迁移，例如用行锁或带状态条件的更新，避免两个执行器同时消费。真实工具调用还应使用稳定幂等键，因为“审批只消费一次”不能解决下游成功但响应丢失的问题。

### 4. 执行前重新读取业务事实

即使审批未过期，也要重新读取订单状态、资源版本和当前权限。若版本已经变化，应拒绝旧动作并生成新的候选动作，不能静默替换参数后沿用旧审批。

审批有效期不是越长越好。应按风险和业务等待时间配置，例如普通外发消息可允许数分钟，价格或库存敏感操作则更短。有效期规则由后端策略决定，不由模型决定。

### 5. 审计完整决策链

至少记录候选动作、展示给用户的内容、审批人、审批时间、参数摘要、执行前复核结果、消费时间和最终工具结果。敏感参数可以脱敏展示，但摘要算法版本和证据标识必须保留，才能在事故后证明“批准内容”和“执行内容”是否一致。

## 常见坑

1. **只保存 `approved=true`**：无法回答批准了什么，也阻止不了参数替换。
2. **把审批结果写进 prompt**：模型看到“已批准”不等于后端拥有有效授权。
3. **审批令牌不设有效期**：恢复旧任务时可能执行几小时前甚至几天前的动作。
4. **过期后自动续期**：续期等同于重新授权，必须重新展示并确认。
5. **审批消费与工具调用混为数据库事务**：远程调用不能依赖本地事务回滚，应结合幂等键和结果查询处理未知结果。
6. **只核对参数，不核对资源版本**：参数没变，但订单状态、余额或权限可能已经变化。

## 实践建议

- 只把高风险、可理解的动作送审，审批页面使用业务语言展示差异和影响范围。
- 使用服务端可信上下文传递租户、用户和运行标识，不接受模型生成的身份字段。
- 为拒绝、过期、撤销、已消费分别定义状态，不用一个布尔值承载整个生命周期。
- 自动化测试至少覆盖参数篡改、跨运行冒用、并发消费、审批过期和资源版本变化。
- 将“审批通过率、过期率、平均等待时间、执行前失效率”纳入可观测指标，持续调整审批粒度。

## 总结

人工审批不是给 Agent 发一张长期通行证，而是批准某个时刻的一份具体动作快照。把审批绑定到运行、工具、参数摘要、资源版本和有效期，并在执行前原子消费和复核业务事实，才能避免“用户确实点过同意，但执行的已经不是那件事”。

## 参考资料

- [Spring AI Tool Calling 官方文档](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI ToolCallingAdvisor 官方文档](https://docs.spring.io/spring-ai/reference/api/tools/tool-calling-advisor.html)
- [NIST SP 800-207：Zero Trust Architecture](https://csrc.nist.gov/pubs/sp/800/207/final)
- [OWASP GenAI Security Project](https://genai.owasp.org/)
