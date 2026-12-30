---
title: AI Agent 高风险工具预演入门：审批前先看清真实影响
description: 面向 Java 与 Spring Boot 初学者，讲清 Agent 调用写工具前如何生成可信预演结果、绑定确认令牌，并在提交时重新校验业务事实。
date: 2026-10-10
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - 安全
category: 安全、权限与合规治理
domain: security-governance
level: L2-实战
articleType: practice
---

# AI Agent 高风险工具预演入门：审批前先看清真实影响

让 Agent 先“预演”，再“提交”，不是把一个写工具多调一遍，而是把一次高风险操作拆成可验证的两个阶段：**预演只计算影响，提交才改变状态；提交时必须证明预演仍然有效。**

以“批量关闭超过 30 天未处理的工单”为例，审批人真正需要看到的是受影响工单数量、样本、筛选条件和生成时间，而不是模型说“我会谨慎处理”。如果预演完成后又有工单被人工处理，旧预演就不能直接拿来提交。

本文的 `DryRun`、预览摘要和确认令牌都是应用层设计，不是 Spring AI 内置 API。Spring AI 负责把模型的工具请求交给应用执行；业务系统仍应负责权限、影响计算、审批和最终写入。

## 背景：为什么“审批通过后直接执行”仍可能出错

很多系统已有“模型提出动作 → 人工审批 → 后端执行”的链路，但审批页常常只显示自然语言：

```text
建议关闭 128 个超时工单，原因是长时间未处理。
```

这里至少有三个工程问题：

- **影响不具体**：128 个到底是哪 128 个？是否包含 VIP 或正在升级的工单？
- **事实会变化**：审批人 10 分钟后点击确认时，原来的筛选结果可能已经过期。
- **确认对象不稳定**：若提交接口再次让模型解释“刚才的建议”，参数可能被改写。

预演模式将链路改成：

```text
模型请求预演
  -> 后端按真实权限和筛选条件计算影响
  -> 持久化预演快照与确认令牌
  -> 人工审阅确定性摘要
  -> 提交时校验令牌、版本、有效期和当前状态
  -> 执行真实写操作
```

它与计划校验、参数校验、审批并不重复：计划校验处理“步骤组合是否允许”；参数校验处理“字段是否合规”；审批处理“谁同意”；预演处理“此刻究竟会影响什么，以及确认时是否还是同一批对象”。

## 核心概念：预演不是测试环境，也不是只读查询

预演的输入与真实提交应一致，但输出不同。

| 项目 | 预演工具 | 提交工具 |
| --- | --- | --- |
| 是否写业务数据 | 不写 | 写入 |
| 读取数据 | 读取当前生产事实 | 提交前再次读取并加锁或版本校验 |
| 输出 | 影响数量、样本、拒绝项、快照版本 | 成功数、冲突数、审计编号 |
| 给模型的权限 | 可请求 | 不应绕过确认令牌直接请求 |
| 主要目的 | 让人看清影响 | 执行已确认的确定性命令 |

关键是“同一语义、两套边界”。不要把 `dryRun=true` 当成普通参数后，在同一个方法里靠分支决定是否更新；更清晰的做法是分别暴露 `previewCloseTickets` 与 `confirmCloseTickets`，并让提交工具只接受服务端签发的 `previewId` 与 `confirmationToken`。

## 适用场景与不适用场景

### 适用场景

- 批量关闭、批量通知、批量打标、调整权限、创建外部工单等影响范围不易凭自然语言判断的操作。
- 筛选条件会命中动态数据，且审批人与提交人之间可能存在时间差。
- 需要在审计中回答“确认前看到了什么、最终实际执行了什么”。
- 写操作可由稳定的领域命令表达，不依赖模型在提交阶段重新补全参数。

### 不适用场景

- 单条低风险、可立即撤销的用户偏好修改；额外的预演会让交互变得比风险本身更复杂。
- 完全固定的后台批处理；此类流程通常直接用常规任务编排和业务审批即可。
- 无法可靠计算影响的外部动作，例如第三方系统不提供查询、版本或幂等能力。此时应降低自动化等级，转人工操作或先改造下游接口。

预演也不是授权。它不能替代租户隔离、数据权限、参数校验、审批有效期、幂等键和补偿设计。

## 工程落地：用“预演快照 + 确认令牌”固定确认对象

一个最小预演记录至少要保存以下信息：

| 字段 | 含义 |
| --- | --- |
| `previewId` | 预演记录标识，供审批与审计关联 |
| `operatorId`、`tenantId` | 可信调用主体与租户，不能由模型提供 |
| `commandType`、`commandPayload` | 结构化命令类型与参数 |
| `targetDigest` | 命中对象 ID 与版本组成的摘要，避免在令牌中塞完整清单 |
| `expiresAt` | 短时有效期，超过后必须重新预演 |
| `status` | `PREVIEWED`、`CONFIRMED`、`EXPIRED`、`EXECUTED` 等状态 |

`targetDigest` 的作用是识别漂移，而不是加密或权限控制。例如预演时命中 `T1:v8`、`T2:v3`，确认时重新查询到 `T2:v4`，就应拒绝旧令牌并要求重新预演。摘要计算和令牌签发必须在服务端完成；模型只得到可读的影响摘要，不能自行构造确认令牌。

### 1. 将模型可见工具限制为预演能力

Spring AI 的工具调用机制中，模型只返回工具名和参数，应用才实际执行工具。对高风险动作，应把预演工具按请求挂载，而不是作为所有请求的默认工具；真实提交则由受控 HTTP 接口或审批工作流调用。

```java
package com.llcode.blog.agent.dryrun;

import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.ai.tool.execution.ToolContext;
import org.springframework.stereotype.Component;

/**
 * 工单关闭预演工具。
 *
 * <p>该工具只向模型暴露影响计算能力，不执行任何工单状态变更。
 * 它与预演服务协作生成持久化快照，可信租户和操作者从 ToolContext 获取。</p>
 */
@Component
public class TicketPreviewTools {

    private final TicketClosePreviewService ticketClosePreviewService;

    /**
     * 创建工单预演工具。
     *
     * @param ticketClosePreviewService 负责计算并保存预演快照的领域服务
     */
    public TicketPreviewTools(TicketClosePreviewService ticketClosePreviewService) {
        this.ticketClosePreviewService = ticketClosePreviewService;
    }

    /**
     * 预演关闭指定天数未处理的工单。
     *
     * @param inactiveDays 工单最后处理时间距今的天数阈值
     * @param toolContext 当前请求的可信上下文，包含租户与操作者身份
     * @return 供模型和审批人展示的确定性影响摘要
     */
    @Tool(description = "预演关闭长期未处理工单的影响。仅计算数量、样本和排除原因，不会关闭任何工单。")
    public TicketClosePreview previewCloseTickets(
            @ToolParam(description = "工单至少多少天未处理，必须是正整数") int inactiveDays,
            ToolContext toolContext) {
        // MAIN：租户与操作者来自可信上下文，不接受模型在工具参数中伪造身份。
        String tenantId = (String) toolContext.getContext().get("tenantId");
        String operatorId = (String) toolContext.getContext().get("operatorId");
        return ticketClosePreviewService.preview(tenantId, operatorId, inactiveDays);
    }
}
```

上例使用的 `ToolContext` 不会发送给模型，适合传递租户、用户和请求范围等可信数据。实际项目还应在服务层依据当前登录主体再次做数据权限校验，而不是只相信上下文中有一个字符串。

### 2. 服务端签发并绑定确认令牌

下面仅展示核心领域对象。令牌内容应签名或保存为不可预测的服务端随机值；示例刻意不把令牌设计成前端可篡改的 Base64 文本。

```java
package com.llcode.blog.agent.dryrun;

import java.time.Instant;
import java.util.List;

/**
 * 工单关闭预演结果。
 *
 * <p>用于向审批页面返回受影响范围与预演标识；样本仅用于审阅，
 * 最终执行必须以服务端保存的完整快照为准。</p>
 *
 * @param previewId 预演记录标识
 * @param affectedCount 预计受影响的工单总数
 * @param ticketSamples 供人工核对的少量工单样本
 * @param excludedCount 因状态或权限规则被排除的工单数
 * @param expiresAt 预演失效时间
 */
public record TicketClosePreview(
        String previewId,
        int affectedCount,
        List<String> ticketSamples,
        int excludedCount,
        Instant expiresAt) {
}

/**
 * 预演确认服务。
 *
 * <p>负责校验预演有效期、审批结果和目标版本，然后才调用真实的工单关闭领域服务。</p>
 */
public class TicketCloseConfirmationService {

    private final TicketPreviewRepository ticketPreviewRepository;
    private final TicketCloseService ticketCloseService;

    /**
     * 创建预演确认服务。
     *
     * @param ticketPreviewRepository 预演快照仓储
     * @param ticketCloseService 真实工单关闭领域服务
     */
    public TicketCloseConfirmationService(
            TicketPreviewRepository ticketPreviewRepository,
            TicketCloseService ticketCloseService) {
        this.ticketPreviewRepository = ticketPreviewRepository;
        this.ticketCloseService = ticketCloseService;
    }

    /**
     * 提交已经审批的预演命令。
     *
     * @param previewId 预演记录标识
     * @param confirmationToken 服务端签发并与预演绑定的确认令牌
     * @param approverId 当前审批人的可信身份
     * @return 实际关闭的工单数量
     */
    public int confirmAndClose(String previewId, String confirmationToken, String approverId) {
        TicketPreviewRecord preview = ticketPreviewRepository.findByIdForUpdate(previewId);

        // MAIN：过期、重复确认或令牌不匹配必须明确失败，不能静默改为执行最新筛选结果。
        preview.verifyConfirmable(confirmationToken, approverId, Instant.now());

        // MAIN：重新核对每个目标的版本，避免将已经变化的工单按旧预演关闭。
        ticketCloseService.verifyTargetVersions(preview.getTargetVersions());
        int closedCount = ticketCloseService.closeTickets(preview.getTargetVersions().keySet(), preview.getExecutionId());

        preview.markExecuted(Instant.now(), closedCount);
        ticketPreviewRepository.save(preview);
        return closedCount;
    }
}
```

`findByIdForUpdate`、`verifyTargetVersions` 与 `closeTickets` 是示意性领域接口。实现时可用数据库行锁、乐观锁版本字段，或下游 API 的 ETag / 版本号；选择哪一种取决于工单数据的真实存储方式。无论选择哪一种，核心约束不变：**冲突时失败并重新预演，不要悄悄把旧确认扩展到新数据。**

### 3. 给审批人展示“可决定的信息”，而不是模型长文

建议审批页固定展示：

- 命令名称、筛选条件、目标数量、排除数量与少量样本；
- 预演时间、失效时间、发起人、租户和风险级别；
- 令牌绑定的命令摘要；
- 提交后的成功数、冲突数、失败原因和审计编号。

模型可以协助生成面向业务人员的解释，但数量、名单、版本、状态和授权主体必须来自预演服务。审批按钮只提交 `previewId` 与后端保存的令牌关联，不应把原始自然语言再次传给模型。

## 常见坑

### 把“预计数量”当成最终结果

预演是某一时刻的观察。数据库或下游状态变化后，预计 128 个和实际可执行 128 个不是同一件事。必须设置短时失效，并在提交时重检版本。

### 预演接口意外触发副作用

不要在预演中发送通知、创建外部任务、扣减额度或写“操作完成”审计。若确实需要记录预演请求，审计记录本身应明确标注为 `PREVIEW`，不能伪装成业务提交。

### 用模型文本或前端参数作为确认凭据

“用户刚才确认过”不是可靠凭据。确认应绑定 `previewId`、发起主体、审批主体、命令摘要、目标版本与有效期，并由服务端校验。

### 提交时重新跑筛选条件并全量执行

这是最危险的实现：审批的是昨天筛出来的 128 条，提交执行的却是今天重新筛出来的 143 条。提交应针对预演快照对应的目标集合；集合变化就让旧确认失效。

### 所有写操作都强制预演

预演有读取成本、存储成本和交互延迟。按风险和影响范围选择：低风险单条操作可走普通确认；高风险或批量操作才值得引入预演快照。

## 实践建议：从一个批量写工具开始

1. 选一个已存在、影响范围较大但规则清晰的批量写操作，例如批量关闭超时工单。
2. 先只做预演：输出命中数、排除原因和少量样本，不接真实提交。
3. 定义预演记录、短时失效和目标版本摘要，再接入人工审批。
4. 最后实现提交前版本复核、幂等执行键、审计与冲突指标。

测试至少覆盖四类场景：预演不产生业务写入、过期令牌被拒绝、目标版本变化后被拒绝、同一预演重复提交不会重复关闭。对含个人信息的样本，还要限制审批页和模型上下文中的字段暴露范围。

## 总结

对 Agent 而言，预演的价值不是“让模型更会解释”，而是让高风险工具从黑盒动作变成可审阅、可绑定、可复核的确定性命令。

请记住这四条边界：

- 模型只请求预演，应用决定工具是否执行；
- 预演只计算影响，绝不产生业务副作用；
- 确认绑定快照、主体、令牌和有效期；
- 提交前重检版本，冲突就重新预演。

这样，即使模型选错工具、审批延迟或业务数据在中间变化，系统也不会把一份过期的“建议”变成范围失控的真实写入。

## 参考资料

- [Spring AI Tool Calling 官方文档](https://docs.spring.io/spring-ai/reference/api/tools.html)：工具调用循环、`ToolContext` 与应用执行责任。
- [Spring AI ToolCallingAdvisor 官方文档](https://docs.spring.io/spring-ai/reference/api/tools/tool-calling-advisor.html)：自动工具循环与需要应用自行控制执行阶段的场景。
- [OWASP Top 10 for Agentic Applications](https://genai.owasp.org/download/52117/)：高风险动作在最终审批前提供预演或差异视图的安全建议。
