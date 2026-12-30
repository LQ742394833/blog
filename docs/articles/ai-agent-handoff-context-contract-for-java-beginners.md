---
title: AI Agent 上下文交接入门：多 Agent 协作别把整段会话层层转发
description: 面向 Java 与 Spring Boot 初学者，讲清多 Agent 交接时如何用最小上下文包、结构化结果和重新授权控制信息边界。
date: 2026-08-03
tags:
  - AI Agent
  - LLM
  - Multi-Agent
  - Context Engineering
  - Spring Boot
category: Agent 架构与编排
domain: agent-architecture
level: L3-进阶
articleType: deep-dive
---

# AI Agent 上下文交接入门：多 Agent 协作别把整段会话层层转发

多 Agent 系统最容易被低估的问题，不是“怎样启动第二个 Agent”，而是“第一个 Agent 应该把什么交给它”。

如果 Planner 把完整对话、全部工具结果和自身系统提示词直接转发给 Researcher，再由 Researcher 原样转发给 Reviewer，系统很快会遇到三个问题：上下文越来越贵、敏感信息扩散、每个 Agent 的职责边界逐渐消失。

更稳妥的工程做法是把 handoff（交接）设计成一份受控协议：**上游只传递下游完成任务所必需的上下文，下游只返回约定结构的结果；每次交接都重新计算工具权限，并保留可审计的来源信息。**

本文以“售后工单分析 Agent”为例，用 Java / Spring Boot 风格代码说明如何落地这条边界。示例中的类型是应用层设计，不对应某个 Agent 框架的固定 API。

## 背景：控制权转移不等于复制全部上下文

假设系统包含三个角色：

```text
Planner
  -> 拆解“分析退款争议并给出处理建议”
Researcher
  -> 查询订单、退款记录和售后规则
Reviewer
  -> 核对证据是否足够、建议是否违反规则
```

一个省事但危险的实现是：每个 Agent 都接收从用户第一句话开始的完整消息列表。它看起来信息最全，实际会产生以下风险：

- Researcher 看到与检索任务无关的手机号、地址或内部备注；
- Reviewer 继承了上游工具调用痕迹，却无法判断哪些内容是事实、哪些只是模型推测；
- 上游系统提示词和可用工具描述占用大量 Token；
- 子 Agent 的临时推理文本被当成可靠结论继续传播；
- 某个 Agent 拥有的写工具权限被误认为可以随任务一起转交。

交接的本质不是“共享聊天记录”，而是**转移一个有明确目标、输入、权限和返回契约的工作单元**。

## 核心概念：把交接拆成四个部分

### 1. 任务目标

目标说明下游需要完成什么，以及完成到什么程度。例如：

```text
查询工单关联订单、退款状态和适用规则，返回可核验事实；不要执行退款。
```

目标应是可验证的工作说明，不要使用“继续处理一下”这类依赖整段对话才能理解的表达。

### 2. 最小上下文

最小上下文只包含完成当前任务所必需的信息：

- 可信的租户和用户范围；
- 已确认的业务标识，例如工单号；
- 与当前子任务直接相关的事实；
- 输出格式和截止时间；
- 上游明确标记的不确定项。

它不应该默认包含完整聊天历史、其他 Agent 的系统提示词、无关工具返回、访问令牌或模型内部推理文本。

### 3. 能力边界

交接目标不应自动继承上游 Agent 的工具集合。编排器应根据“角色 + 任务 + 当前用户授权”重新计算权限。

例如，Researcher 可以调用订单和规则查询工具，但不能调用退款执行工具；Reviewer 可以读取结构化证据，但不需要再次访问订单数据库。

### 4. 结果契约

下游应该返回结构化结果，而不是一段无法区分事实与意见的长文本。至少要区分：

| 字段 | 含义 | 示例 |
| --- | --- | --- |
| `facts` | 已由工具或可信资料确认的事实 | 退款状态为 `PENDING` |
| `evidenceRefs` | 事实来源标识 | 订单查询版本、规则文档编号 |
| `assumptions` | 尚未核实的假设 | 用户可能重复提交申请 |
| `openQuestions` | 仍缺少的信息 | 是否已收到退货 |
| `status` | 子任务完成状态 | `COMPLETED`、`NEEDS_INPUT` |

这样 Reviewer 才能检查证据，而不是复述 Researcher 的自然语言结论。

## 适用场景与不适用场景

### 适合使用交接模式

- 不同阶段需要不同提示词、工具和权限；
- 子任务可以相对独立完成，并返回可压缩的结果；
- 需要 Planner、Researcher、Reviewer 等明确职责分工；
- 多阶段客服流程需要根据状态切换专门处理角色；
- 需要记录“谁把什么任务交给谁、依据是什么”。

### 不适合直接使用多 Agent

- 步骤固定的审批、结算和数据迁移，应优先使用确定性工作流；
- 只有一次模型调用和一次工具调用，拆成多个 Agent 只会增加成本；
- 所有阶段都必须共享同一份庞大上下文，拆分后无法形成有效信息隔离；
- 子任务之间高度串行且频繁互相依赖，多次交接会增加延迟和失败点；
- 团队尚未建立单 Agent 的超时、权限、错误协议和可观测性。

Anthropic 在多 Agent 研究系统的工程复盘中指出，这类架构适合需要并行探索多个独立方向的开放式研究，但会快速增加 Token 消耗。文章给出的数据来自其内部系统和评测，不能直接当成所有业务的通用成本比例；真正上线前仍需用自己的任务集测量收益。

## 工程落地：先定义交接包

### 第一步：定义最小交接对象

```java
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Agent 之间的受控交接包。
 *
 * <p>用于传递子任务目标、可信业务范围和最小事实集合，不承载完整会话、
 * 访问凭据或上游 Agent 的内部推理过程。</p>
 *
 * @param handoffId 本次交接的唯一标识
 * @param parentRunId 上游 Agent 运行标识
 * @param targetRole 下游 Agent 角色
 * @param objective 下游需要完成的明确目标
 * @param trustedScope 后端生成的可信租户与用户范围
 * @param confirmedFacts 已确认且与子任务直接相关的事实
 * @param allowedToolNames 编排器重新授权后的工具名称集合
 * @param deadline 本次子任务截止时间
 */
public record AgentHandoffRequest(
        String handoffId,
        String parentRunId,
        AgentRole targetRole,
        String objective,
        Map<String, String> trustedScope,
        List<ConfirmedFact> confirmedFacts,
        Set<String> allowedToolNames,
        Instant deadline) {
}
```

`trustedScope` 和 `allowedToolNames` 必须由后端生成。不要让 Planner 在模型输出中声明“我是管理员”或自由填写可用工具，再由系统直接采信。

### 第二步：区分事实、假设与缺口

```java
import java.util.List;

/**
 * 子 Agent 的结构化交接结果。
 *
 * <p>明确区分已核验事实、未核实假设和待补充问题，避免下游把模型推测
 * 当成已经由业务系统确认的结论。</p>
 *
 * @param handoffId 对应的交接标识
 * @param status 子任务状态
 * @param facts 已核验事实
 * @param assumptions 未核实假设
 * @param openQuestions 继续处理前必须补充的问题
 * @param summary 面向上游 Agent 的简短结论
 */
public record AgentHandoffResult(
        String handoffId,
        HandoffStatus status,
        List<ConfirmedFact> facts,
        List<String> assumptions,
        List<String> openQuestions,
        String summary) {
}

/**
 * 可追溯的业务事实。
 *
 * @param name 事实名称
 * @param value 事实值
 * @param evidenceRef 证据来源标识，不保存访问凭据
 */
public record ConfirmedFact(String name, String value, String evidenceRef) {
}
```

如果工具没有返回稳定的证据标识，可以使用业务记录版本、查询快照编号或脱敏后的文档编号。不要把完整数据库响应塞进 `evidenceRef`。

### 第三步：在每次交接时重新授权

```java
import java.util.Set;

/**
 * Agent 交接权限策略。
 *
 * <p>根据目标角色和当前用户已经拥有的业务权限计算工具交集，
 * 防止上游 Agent 的能力在交接过程中被自动继承。</p>
 */
public class AgentHandoffPermissionPolicy {

    /**
     * 计算下游 Agent 可以使用的工具集合。
     *
     * @param targetRole 下游 Agent 角色
     * @param userGrantedTools 当前用户已经获准使用的工具集合
     * @return 角色白名单与用户授权的交集
     */
    public Set<String> calculateAllowedTools(
            AgentRole targetRole,
            Set<String> userGrantedTools) {
        Set<String> roleTools = switch (targetRole) {
            case RESEARCHER -> Set.of("queryOrder", "queryRefund", "searchPolicy");
            case REVIEWER -> Set.of("readHandoffEvidence");
            case PLANNER -> Set.of();
        };

        // MAIN：交接只能缩小现有权限，不能因为角色切换扩大用户授权范围。
        return roleTools.stream()
                .filter(userGrantedTools::contains)
                .collect(java.util.stream.Collectors.toUnmodifiableSet());
    }
}
```

示例使用现代 Java 的 `record`、`switch` 表达式和 `Set.of` 以突出设计。如果项目仍运行 Java 8，应改为普通 DTO、传统 `switch` 与不可变集合写法；这不会改变交接协议本身。

### 第四步：让编排器负责交接，而不是让 Agent 私下互调

```java
/**
 * 多 Agent 交接编排服务。
 *
 * <p>负责校验交接请求、限制工具能力、执行下游 Agent 并保存审计记录。
 * 各 Agent 不能绕过该服务直接调用其他 Agent。</p>
 */
public class AgentHandoffOrchestrator {

    private final AgentHandoffPermissionPolicy permissionPolicy;
    private final AgentRegistry agentRegistry;
    private final AgentAuditRepository auditRepository;

    public AgentHandoffOrchestrator(
            AgentHandoffPermissionPolicy permissionPolicy,
            AgentRegistry agentRegistry,
            AgentAuditRepository auditRepository) {
        this.permissionPolicy = permissionPolicy;
        this.agentRegistry = agentRegistry;
        this.auditRepository = auditRepository;
    }

    /**
     * 执行一次受控 Agent 交接。
     *
     * @param draft 上游提出的候选交接请求
     * @param userGrantedTools 当前用户已经获准使用的工具集合
     * @return 下游 Agent 的结构化结果
     */
    public AgentHandoffResult handoff(
            AgentHandoffRequest draft,
            java.util.Set<String> userGrantedTools) {
        java.util.Set<String> allowedTools = permissionPolicy.calculateAllowedTools(
                draft.targetRole(), userGrantedTools);

        AgentHandoffRequest authorizedRequest = new AgentHandoffRequest(
                draft.handoffId(),
                draft.parentRunId(),
                draft.targetRole(),
                draft.objective(),
                draft.trustedScope(),
                draft.confirmedFacts(),
                allowedTools,
                draft.deadline());

        // MAIN：先保存交接边界，再执行下游 Agent，确保失败时仍可追溯。
        auditRepository.recordRequested(authorizedRequest);
        AgentHandoffResult result = agentRegistry.get(draft.targetRole())
                .execute(authorizedRequest);
        auditRepository.recordCompleted(result);
        return result;
    }
}
```

这里没有增加吞异常的 `try-catch`。下游超时、协议校验失败或工具故障应由统一运行框架记录为明确失败状态，并按错误类型决定终止、重试或人工接管，不能伪造成空结果继续流转。

## 上下文应该怎样裁剪

可以为每类下游角色维护明确的上下文清单：

| 上下文类型 | Researcher | Reviewer | 是否默认转发 |
| --- | --- | --- | --- |
| 用户原始目标 | 摘要后的当前子目标 | 审核目标 | 否 |
| 租户与用户范围 | 需要 | 需要时只传标识 | 是，由后端生成 |
| 已确认业务事实 | 与查询有关的部分 | 全部待审核事实 | 是，按任务筛选 |
| 工具原始响应 | 仅当前 Agent 使用 | 不直接传递 | 否 |
| 系统提示词 | 使用自身提示词 | 使用自身提示词 | 否 |
| 模型推理文本 | 不需要 | 不需要 | 否 |
| 证据引用 | 查询后生成 | 必须 | 是 |

裁剪不是简单按字符数截断。如果把工单状态截掉、只保留一段末尾文本，信息虽然变少，却可能破坏业务语义。应该按字段和来源选择，再生成面向当前角色的摘要。

## 如何与 Spring AI 结合

Spring AI 可以承担模型调用、结构化输出和工具注册，但交接边界仍应由业务编排层维护。一个可理解的分层方式是：

```text
Controller
  -> AgentHandoffOrchestrator
       -> 权限策略与审计
       -> ResearcherAgent / ReviewerAgent
            -> Spring AI ChatClient
            -> 当前角色获准使用的 ToolCallback
```

每个角色使用独立的系统提示词和工具集合，交接对象通过结构化输出生成后，还要经过后端校验与重新授权。不要把模型生成的工具名直接注册为可执行能力。

Spring AI 的具体结构化输出和工具注册 API 可能随版本调整，落地时应按项目依赖版本核对官方参考文档。本文的核心不是依赖某个框架类名，而是让交接协议、权限策略和审计记录保持在应用层可测试代码中。

## 常见坑

### 1. 完整消息列表直接透传

这会把无关隐私、提示词和工具痕迹一起传播。应由编排器生成面向目标角色的最小交接包。

### 2. 把摘要当成已确认事实

模型摘要可能遗漏限定条件或混入推测。事实必须带来源，推测必须放入 `assumptions`。

### 3. 子 Agent 自动继承工具权限

角色切换不是授权事件。每次交接都应重新计算“角色允许”与“用户已授权”的交集。

### 4. 交接只传目标，不传完成标准

“研究一下退款问题”无法判断何时完成。应说明需要哪些事实、输出结构、截止时间和禁止动作。

### 5. Agent 之间无限踢皮球

交接也需要硬预算，包括最大深度、最大交接次数、总截止时间和 Token 预算。出现 `A -> B -> A` 的重复交接时，应由编排器终止并记录停止原因。

### 6. Reviewer 再次执行全部查询

Reviewer 的职责通常是核验证据与规则，不是默认重跑 Researcher 的所有工具。只有证据缺失或过期时，才发起明确的新查询任务。

### 7. 只记录最终答案

至少记录 `handoffId`、父运行、源角色、目标角色、目标摘要、授权工具、事实引用、状态、耗时和停止原因。日志中不要记录令牌、完整个人信息和不必要的原始上下文。

## 实践建议

1. 先证明单 Agent 无法清晰承担职责，再引入多 Agent。
2. 为每种交接定义输入和输出 Schema，并对必填事实、状态枚举和证据引用做确定性校验。
3. 把完整工具响应留在产生它的 Agent 或证据存储中，只向下游传递最小事实和引用。
4. 每次交接重新计算工具权限，确保能力只能缩小或保持，不能隐式扩大。
5. 为交接深度、次数、截止时间和 Token 设置总预算，不允许子 Agent 各自无限消费。
6. 用真实任务回放比较单 Agent 与多 Agent 的正确率、延迟、Token、失败率和人工接管率。
7. 测试上下文缺失、证据冲突、下游超时、重复交接、越权工具请求和结果 Schema 不合法等场景。
8. 当任务需要多个 Agent 共享几乎全部上下文时，重新评估是否应该使用单 Agent 加确定性工作流。

## 总结

多 Agent 协作的工程难点，不是创建更多模型会话，而是建立可信的交接边界。

一套可上线的上下文交接至少要做到：

- 把子任务目标写成可验证的工作单元；
- 只传递完成任务所需的最小上下文；
- 区分已确认事实、假设和待补充问题；
- 每次交接重新计算工具权限；
- 用结构化结果和证据引用代替整段对话透传；
- 对交接次数、深度、时间和成本设置硬上限；
- 保存交接链路，支持审计、回放和评估。

当上下文、权限和结果都被协议化之后，多 Agent 才是真正的职责分工；否则，它只是多份不断膨胀、彼此污染的聊天记录。

## 参考资料

- [LangChain 官方文档：Handoffs](https://docs.langchain.com/oss/python/langchain/multi-agent/handoffs)
- [LangChain 官方文档：Multi-agent](https://docs.langchain.com/oss/python/langchain/multi-agent)
- [Anthropic：How we built our multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system)
- [Spring AI Reference：Structured Output Converter](https://docs.spring.io/spring-ai/reference/api/structured-output-converter.html)
- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
