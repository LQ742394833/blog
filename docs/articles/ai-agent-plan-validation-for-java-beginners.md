---
title: AI Agent 计划校验入门：别让模型生成的步骤直接进入执行器
description: 面向 Java 与 Spring Boot 初学者，讲清如何在 Agent 计划与工具执行之间增加确定性校验，拦截越权动作、依赖错序和计划漂移。
date: 2026-08-03
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Planning
  - Tool Calling
category: Agent 架构与编排
domain: agent-architecture
level: L3-进阶
articleType: deep-dive
---

# AI Agent 计划校验入门：别让模型生成的步骤直接进入执行器

一个 Agent 能生成看起来合理的计划，不代表这个计划可以安全执行。

模型擅长把自然语言目标拆成步骤，却不天然理解企业系统中的权限边界、前置条件和副作用等级。生产系统需要在“模型给出计划”和“执行器调用工具”之间增加一个确定性的计划校验器：模型负责提出候选方案，Java 代码负责决定哪些步骤允许进入执行阶段。

本文以“售后 Agent 处理退款”为例，说明如何校验动作白名单、步骤依赖、金额权限和计划版本。这里的 `PlanValidator` 是应用层设计模式，不是 Spring AI 的内置 API。

## 背景：计划正确不等于执行安全

用户提出：

```text
订单 SO20260803001 已退货，请检查物流并办理退款。
```

模型可能生成：

```json
{
  "planVersion": 3,
  "steps": [
    {"id": "S1", "action": "QUERY_RETURN_LOGISTICS", "dependsOn": []},
    {"id": "S2", "action": "CREATE_REFUND", "dependsOn": ["S1"]},
    {"id": "S3", "action": "NOTIFY_CUSTOMER", "dependsOn": ["S2"]}
  ]
}
```

这个计划表面上没有问题，但执行前仍然要回答：

- 当前用户是否能操作这笔订单？
- 物流是否已经签收，而不只是“运输中”？
- 退款金额是否超过自动处理额度？
- `CREATE_REFUND` 是否必须经过人工审批？
- 执行过程中计划是否已被重新生成，旧版本是否仍然有效？

这些都是确定性的业务约束，不应该交给模型凭概率判断。

## 核心概念：把计划当成不可信输入

可以把 Agent 执行链分成五层：

```text
用户目标
  -> Planner 生成候选计划
  -> PlanValidator 校验计划
  -> Policy / Approval 决定是否放行
  -> Executor 调用工具
  -> Observation 回写状态
```

各层职责不要混在一起：

| 层次 | 负责什么 | 不负责什么 |
| --- | --- | --- |
| Planner | 理解目标、提出步骤和依赖 | 最终授权 |
| PlanValidator | 校验结构、动作、依赖和业务约束 | 猜测用户意图 |
| Policy / Approval | 权限决策、高风险人工确认 | 生成计划 |
| Executor | 按已放行步骤调用工具 | 临时改写计划 |
| Observation | 保存工具结果和状态变化 | 静默掩盖失败 |

计划校验与工具参数校验也不是一回事。参数校验关注单次调用的字段是否合法；计划校验关注多步骤组合是否合法，例如“退款之前必须确认退货签收”。两者都需要，但解决的问题不同。

## 适用场景与不适用场景

### 适用场景

- Agent 会执行退款、改价、发消息、创建工单等有副作用的动作。
- 一个目标需要多个工具，并且步骤之间存在前置依赖。
- 不同租户、角色或金额区间对应不同权限。
- 计划可能暂停、恢复、重规划，需要识别旧计划。
- 团队需要审计“模型提了什么、系统为何拒绝”。

### 不适用场景

- 只有一次只读查询，且工具层已经完成权限和参数校验。
- 固定业务流程可以直接用普通 Java 编排，不需要模型规划。
- 模型只生成建议，最终不调用任何外部工具。

如果流程完全确定，优先写清晰的工作流或状态机。不要为了使用 Agent，先让模型生成一份系统本来就知道的固定步骤。

## 工程落地：定义可校验的计划协议

不要让模型返回一段自由文本计划。执行器需要结构化协议，并且动作必须来自后端定义的有限集合。

```java
package com.llcode.blog.agent.plan;

import java.math.BigDecimal;
import java.util.List;

/**
 * Agent 可执行动作集合。
 *
 * <p>该枚举限定规划器可以提出的动作范围，执行器只能处理这里声明的动作。</p>
 */
public enum PlanAction {
    QUERY_RETURN_LOGISTICS,
    CREATE_REFUND,
    NOTIFY_CUSTOMER
}

/**
 * Agent 计划中的单个步骤。
 *
 * @param id 步骤唯一标识
 * @param action 后端允许识别的动作
 * @param dependsOn 当前步骤依赖的前置步骤标识
 * @param refundAmount 退款动作对应的金额，非退款动作为空
 */
public record PlanStep(
    String id,
    PlanAction action,
    List<String> dependsOn,
    BigDecimal refundAmount
) {
}

/**
 * Planner 输出的候选计划。
 *
 * @param planVersion 计划版本，每次重规划后递增
 * @param orderNo 当前任务绑定的订单号
 * @param steps 按候选执行顺序排列的步骤
 */
public record AgentPlan(
    long planVersion,
    String orderNo,
    List<PlanStep> steps
) {
}
```

如果使用 Spring AI Tool Calling，可以通过工具定义向模型公开允许调用的能力。Spring AI 官方文档同时强调：模型只能“请求”工具调用，应用程序负责执行工具并把结果返回模型。因此，工具执行权仍然在应用侧，而不在模型侧。

## 编写确定性的计划校验器

下面示例只展示四条明确的业务规则，不加入无依据的兜底分支：

1. 计划版本必须等于当前任务版本。
2. 步骤标识不能重复，依赖必须指向已经出现的步骤。
3. 退款前必须完成物流查询。
4. 超过自动退款额度的步骤必须转人工审批，不能进入自动执行器。

```java
package com.llcode.blog.agent.plan;

import org.springframework.stereotype.Component;

import java.math.BigDecimal;
import java.util.HashSet;
import java.util.Set;

/**
 * Agent 候选计划校验器。
 *
 * <p>适用于退款 Agent 在工具执行前实施确定性策略校验，核心协作对象是
 * 任务状态仓储、权限策略和工具执行器。</p>
 */
@Component
public class RefundPlanValidator {

    private static final BigDecimal AUTO_REFUND_LIMIT = new BigDecimal("500.00");

    /**
     * 校验候选计划是否允许进入自动执行阶段。
     *
     * @param plan 模型生成的结构化候选计划
     * @param currentPlanVersion 任务仓储中记录的当前计划版本
     * @throws IllegalArgumentException 计划结构或步骤依赖违反协议时抛出
     * @throws ManualApprovalRequiredException 退款金额超过自动处理额度时抛出
     */
    public void validate(AgentPlan plan, long currentPlanVersion) {
        if (plan.planVersion() != currentPlanVersion) {
            throw new IllegalArgumentException("计划版本已失效，请基于最新任务状态重新规划");
        }

        Set<String> completedPlanSteps = new HashSet<>();
        boolean logisticsQueryPlanned = false;

        // MAIN：按候选执行顺序校验，保证依赖只能指向前面已经声明的步骤。
        for (PlanStep step : plan.steps()) {
            if (!completedPlanSteps.add(step.id())) {
                throw new IllegalArgumentException("计划步骤标识重复：" + step.id());
            }
            if (!completedPlanSteps.containsAll(step.dependsOn())) {
                throw new IllegalArgumentException("计划步骤依赖不存在或顺序错误：" + step.id());
            }

            if (step.action() == PlanAction.QUERY_RETURN_LOGISTICS) {
                logisticsQueryPlanned = true;
            }

            // MAIN：退款属于有副作用动作，必须先安排物流核验并满足自动退款额度。
            if (step.action() == PlanAction.CREATE_REFUND) {
                if (!logisticsQueryPlanned) {
                    throw new IllegalArgumentException("退款步骤之前必须先查询退货物流");
                }
                if (step.refundAmount().compareTo(AUTO_REFUND_LIMIT) > 0) {
                    throw new ManualApprovalRequiredException("退款金额超过自动处理额度，需要人工审批");
                }
            }
        }
    }
}
```

示例使用异常明确中断流程，因为计划违规不是可以静默忽略的情况。实际项目中的额度应来自业务配置或策略服务，并按租户、角色和订单上下文计算；不要把示例常量直接当成生产规则。

## 校验通过以后仍要逐步执行

一次性校验整份计划，不代表后续所有步骤永久有效。工具调用会改变真实世界状态，所以执行每一步之前仍要重新检查当前条件。

```java
/**
 * 执行已经通过计划校验的退款任务。
 *
 * @param plan 已通过计划级校验的候选计划
 */
public void execute(AgentPlan plan) {
    for (PlanStep step : plan.steps()) {
        // MAIN：每一步执行前核对任务版本，阻止旧计划在重规划后继续产生副作用。
        taskVersionService.assertCurrent(plan.orderNo(), plan.planVersion());

        // MAIN：执行器只按后端动作映射调用工具，不接受模型提供的类名、URL 或 SQL。
        switch (step.action()) {
            case QUERY_RETURN_LOGISTICS -> logisticsTool.query(plan.orderNo());
            case CREATE_REFUND -> refundTool.create(plan.orderNo(), step.refundAmount());
            case NOTIFY_CUSTOMER -> notificationTool.sendRefundResult(plan.orderNo());
        }
    }
}
```

工具自身仍需执行权限、参数、幂等和领域状态校验。计划校验器是额外的一道组合规则闸门，不能替代工具服务的安全边界。

## 如何处理校验失败

失败后不要简单把异常文本塞回模型并无限重试。建议把结果分成明确动作：

| 失败类型 | 后端动作 | 是否允许重规划 |
| --- | --- | --- |
| 计划版本过期 | 读取最新状态，废弃旧计划 | 是 |
| 依赖错序 | 返回结构化规则错误 | 是，限制次数 |
| 未授权动作 | 终止并记录安全事件 | 否 |
| 超过自动额度 | 创建人工审批任务 | 否，等待审批 |
| 业务状态已变化 | 刷新观察结果 | 是 |

重规划需要限制次数，并记录旧计划、新计划和拒绝原因。否则系统可能从“工具空转”变成“计划空转”。

## 常见坑

### 1. 只在提示词里写禁止事项

“不得退款超过 500 元”可以帮助模型生成更合理的计划，但不能替代 Java 代码中的策略校验。提示词是行为引导，不是授权系统。

### 2. 允许模型指定任意工具名或地址

执行器不应反射模型返回的类名，也不应访问模型给出的 URL、SQL 或 Shell 命令。模型只能选择后端预先注册的动作标识。

### 3. 校验一次后整份计划一路放行

物流状态、订单状态和权限可能在执行期间变化。副作用步骤执行前必须重新读取关键状态，并核对计划版本。

### 4. 自动修复高风险计划

系统可以把依赖错序交给 Planner 重写，但不要擅自把“退款 800 元”截断成 500 元继续执行。改变金额会改变用户意图，应转人工审批或要求用户确认。

### 5. 只记录最终答案

至少应保留计划版本、步骤动作、校验结果、拒绝规则、审批记录和工具执行结果。日志中不要记录密钥、完整个人信息或不必要的模型上下文。

## 实践建议

1. 先为动作定义有限枚举，再让 Planner 生成结构化计划。
2. 把跨步骤约束写成确定性 Java 规则，并为每条规则添加单元测试。
3. 将高风险动作路由到审批流程，不让模型自行降低风险等级。
4. 为计划增加版本号，重规划后立即废弃旧版本。
5. 每一步执行前重新验证关键业务状态，工具层继续承担最终权限和幂等校验。
6. 统计计划拒绝率、重规划次数和人工接管率，用真实数据判断 Planner 是否需要优化。

## 总结

Agent Planning 的工程价值，是让模型为不确定任务提出候选路径，而不是把业务控制权交给模型。

生产系统中更稳妥的边界是：

- 模型提出计划，后端定义动作集合。
- 计划校验器检查跨步骤规则，工具校验单次调用规则。
- 高风险动作进入审批，不能靠提示词授权。
- 计划带版本，执行时持续核对真实状态。
- 校验失败显式终止、重规划或转人工，不静默修正。

当这条边界建立起来以后，Planner 才是可控的工程组件，而不是一个可以直接驱动生产工具的自由文本生成器。

## 参考资料

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference：Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Anthropic：Building Effective AI Agents](https://www.anthropic.com/research/building-effective-agents)
- [OWASP：Top 10 for Agentic Applications for 2026](https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026/)
