---
title: AI Agent 澄清门禁入门：参数填得出来，不等于用户意图已经明确
description: 面向 Java 与 Spring Boot 初学者，讲清 Agent 在高风险工具调用前如何识别歧义、暂停执行、向用户追问，并把澄清答案绑定到待执行动作。
date: 2026-11-19
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - MCP
category: Agent 架构与编排
domain: agent-architecture
level: L3-进阶
articleType: deep-dive
---

# AI Agent 澄清门禁入门：参数填得出来，不等于用户意图已经明确

用户说：“把昨天那笔订单取消掉。”模型从会话里找到一个订单号，补出取消原因，然后直接调用取消工具。JSON Schema 全部通过，接口也返回成功，但用户真正指的是另一笔订单。

问题不在参数格式，而在于**业务意图仍有歧义**。可靠的 Agent 不应把模型“能够猜出一个值”当成用户已经表达清楚。对有副作用的动作，应先由后端判断信息是否足够；存在关键歧义时暂停执行，向用户提出一个可回答的问题，收到答案后再重新校验。

本文以 Spring Boot 订单 Agent 为例，实现一条最小澄清门禁：

```text
用户请求
  -> 提取候选动作
  -> 服务端检查关键歧义
      -> 信息明确：进入审批或执行
      -> 信息不明确：保存待澄清动作并追问
  -> 用户回答
  -> 绑定原问题与答案
  -> 重新读取业务事实并校验
  -> 执行或继续追问
```

## 一、为什么 JSON Schema 解决不了歧义

Tool Calling 的输入 Schema 擅长约束“形状”：字段类型、枚举范围、必填项。它不能证明字段值来自用户授权，也不能证明候选对象只有一个。

例如下面的调用在结构上完全合法：

```json
{
  "orderId": "O-20261118-1024",
  "reason": "用户不再需要"
}
```

但它仍可能存在三个问题：

1. 用户昨天有两笔订单，模型自行选择了其中一笔；
2. 用户只说“处理掉”，并未明确表示取消；
3. 取消原因由模型补写，而该原因会进入审计和退款规则。

Spring AI 官方文档也特别提醒：如果参数被标记为必填，但模型没有办法确定其值，模型可能会编造一个值。因此，`required = true` 不是澄清机制，只是 Schema 约束。

## 二、核心概念：把未知、歧义和确认分开

### 1. 未知

系统没有值。例如用户没有提供订单号，业务库也无法推导候选订单。

### 2. 歧义

系统有多个合理值。例如“昨天的订单”匹配到两笔记录。此时随便选择一个值，比缺少值更危险。

### 3. 确认

系统已经得到唯一候选，但动作风险较高，需要用户确认“是否执行”。确认回答的是“做不做”，澄清回答的是“做什么”。

| 场景 | 应问的问题 | 处理目标 |
| --- | --- | --- |
| 缺少订单 | “请提供订单号” | 补齐未知字段 |
| 多个候选订单 | “你指的是哪一笔？” | 消除对象歧义 |
| 动作含义不明确 | “你希望取消订单还是仅关闭提醒？” | 消除动作歧义 |
| 高风险动作已明确 | “确认取消 O-1024 吗？” | 获得执行确认 |

不要把这四种情况统一成一句“请确认”。模糊问题只会得到模糊回答。

## 三、适用场景与不适用场景

### 适合使用澄清门禁

- 取消订单、退款、发邮件、发布内容等有副作用操作；
- 用户使用“那个”“上一个”“处理一下”等指代词；
- 同一描述匹配到多个业务对象；
- 金额、时间、收件人、环境等关键字段存在多种解释；
- 工具调用的错误对象或错误动作难以自动补偿。

### 不适合强制澄清

- 天气查询、公开文档搜索等低风险只读操作，且错误结果容易被识别；
- 业务规则已经给出唯一、确定的推导结果；
- 用户已提供完整对象标识和明确动作，重复追问只会增加摩擦；
- 系统真正需要的是审批、权限校验或参数校验，而不是补充语义。

澄清门禁不是越多越安全。所有请求都追问，会让 Agent 退化成表单机器人。

## 四、工程边界：谁负责什么

### 模型负责

- 从自然语言中提取候选动作和候选参数；
- 生成面向用户的自然语言问题；
- 在得到答案后重新组织上下文。

### Java 应用负责

- 根据数据库事实计算候选集合；
- 判断哪些字段是关键字段；
- 决定是否允许执行、必须澄清或必须确认；
- 保存待澄清状态、版本与有效期；
- 把用户答案绑定到原始问题，而不是交给模型自由解释；
- 在最终执行前重新校验权限、对象状态和幂等条件。

MCP 的 Elicitation 提供了服务端通过客户端向用户请求补充信息的标准交互方式；它定义的是交互协议，不会替应用决定哪些字段存在业务歧义。Spring AI 的 Tool Calling 同样明确：模型提出工具请求，真正拥有并执行工具逻辑的是应用。

## 五、设计一个可持久化的澄清状态

不要只在 Prompt 里追加“如果不确定就追问”。长任务可能跨请求、跨实例，澄清必须成为可恢复状态。

```java
/**
 * Agent 待澄清动作。
 *
 * <p>用于保存尚未获得明确业务意图的候选动作；核心协作对象是
 * 澄清仓储、订单查询服务和工具执行服务。</p>
 *
 * @param clarificationId 澄清任务标识
 * @param conversationId 会话标识
 * @param action 候选业务动作
 * @param candidateOrderIds 当前候选订单标识
 * @param questionCode 稳定问题编码
 * @param version 状态版本，用于拒绝重复或过期回答
 * @param expiresAt 回答有效期
 */
public record PendingClarification(
        String clarificationId,
        String conversationId,
        AgentAction action,
        List<String> candidateOrderIds,
        ClarificationQuestionCode questionCode,
        long version,
        Instant expiresAt
) {
}
```

这里保存的是受控候选和稳定编码，不保存模型的整段推理。`questionCode` 用于决定答案格式，例如：

```java
public enum ClarificationQuestionCode {
    PROVIDE_ORDER_ID,
    SELECT_ORDER,
    SELECT_ACTION,
    PROVIDE_CANCEL_REASON
}
```

## 六、Spring Boot 落地：先判定，再执行

### 1. 定义门禁结果

```java
/**
 * 澄清门禁判定结果。
 *
 * @param decision 门禁决策
 * @param orderId 已明确的订单标识；需要澄清时为空
 * @param clarificationId 待澄清任务标识；允许执行时为空
 * @param question 面向用户的澄清问题
 */
public record ClarificationGateResult(
        ClarificationDecision decision,
        String orderId,
        String clarificationId,
        String question
) {
}

public enum ClarificationDecision {
    ALLOW,
    ASK_USER,
    DECLINED,
    CANCELLED
}
```

### 2. 用权威数据计算候选集合

```java
/**
 * 订单取消澄清门禁。
 *
 * <p>根据当前用户、时间范围和订单状态计算候选订单；只有候选唯一时才允许
 * 进入后续确认或执行流程。</p>
 */
@Service
public class OrderCancellationClarificationGate {

    private final OrderQueryService orderQueryService;
    private final PendingClarificationRepository clarificationRepository;

    public OrderCancellationClarificationGate(
            OrderQueryService orderQueryService,
            PendingClarificationRepository clarificationRepository) {
        this.orderQueryService = orderQueryService;
        this.clarificationRepository = clarificationRepository;
    }

    /**
     * 判定取消订单请求是否需要澄清。
     *
     * @param userId 当前认证用户标识
     * @param conversationId 当前会话标识
     * @param requestedDate 用户表达的订单日期
     * @return 允许继续或要求澄清的门禁结果
     */
    public ClarificationGateResult evaluate(
            String userId,
            String conversationId,
            LocalDate requestedDate) {
        List<OrderSummary> candidates = orderQueryService.findCancelableOrders(userId, requestedDate);

        if (candidates.size() == 1) {
            return new ClarificationGateResult(
                    ClarificationDecision.ALLOW,
                    candidates.get(0).orderId(),
                    null,
                    null);
        }

        // MAIN：零个或多个候选都不能由模型猜测；保存受控状态后暂停工具执行。
        PendingClarification pending = clarificationRepository.create(
                conversationId,
                AgentAction.CANCEL_ORDER,
                candidates.stream().map(OrderSummary::orderId).toList(),
                candidates.isEmpty()
                        ? ClarificationQuestionCode.PROVIDE_ORDER_ID
                        : ClarificationQuestionCode.SELECT_ORDER,
                Instant.now().plus(Duration.ofMinutes(10)));

        String question = candidates.isEmpty()
                ? "没有找到该日期可取消的订单，请提供准确订单号。"
                : "该日期有多笔可取消订单，请选择订单号："
                        + candidates.stream().map(OrderSummary::orderId).toList();

        return new ClarificationGateResult(
                ClarificationDecision.ASK_USER,
                null,
                pending.clarificationId(),
                question);
    }
}
```

零候选与多候选使用不同问题编码，因为前者需要用户输入准确标识，后者只能在受控候选中选择。不要让模型生成数据库查询条件或候选标识。

### 3. 处理澄清答案

```java
/**
 * 提交用户对订单选择问题的回答。
 *
 * @param clarificationId 澄清任务标识
 * @param expectedVersion 客户端看到的状态版本
 * @param selectedOrderId 用户明确选择的订单标识
 * @param userId 当前认证用户标识
 * @return 已通过澄清的订单标识
 */
@Transactional
public String answerOrderSelection(
        String clarificationId,
        long expectedVersion,
        String selectedOrderId,
        String userId) {
    PendingClarification pending = clarificationRepository.lockById(clarificationId);

    if (pending.version() != expectedVersion || pending.expiresAt().isBefore(Instant.now())) {
        throw new ClarificationExpiredException("澄清问题已过期，请重新发起操作");
    }

    if (!pending.candidateOrderIds().isEmpty()
            && !pending.candidateOrderIds().contains(selectedOrderId)) {
        throw new IllegalArgumentException("所选订单不在当前候选范围内");
    }

    // MAIN：重新读取订单归属与当前状态，避免用十分钟前的候选快照直接执行。
    orderQueryService.requireCancelableOrder(userId, selectedOrderId);
    clarificationRepository.markAnswered(clarificationId, expectedVersion, selectedOrderId);
    return selectedOrderId;
}
```

收到答案后仍不能直接调用取消接口。澄清只消除了语义歧义，权限、业务状态、审批和幂等校验仍然存在。

## 七、怎样接入 Spring AI 工具循环

Spring AI 2.0 的 `ToolCallingAdvisor` 默认负责工具循环，模型给出工具调用后，`ToolCallingManager` 会执行工具。对于需要澄清门禁的写工具，有两种实现方向：

1. 只在已经通过门禁的请求中暴露写工具；
2. 自定义工具循环或 `ToolAdvisor`，在真正执行前拦截并返回暂停状态。

初学项目更适合第一种：先用普通对话提取意图，后端判定明确后，下一轮才附加取消工具。这样边界更直观，也避免把“请求澄清”伪装成工具异常。

```java
/**
 * 在澄清完成后执行订单取消对话。
 *
 * @param orderId 已重新校验且由用户明确选择的订单标识
 * @param userId 当前认证用户标识
 * @return Agent 最终回复
 */
public String continueAfterClarification(String orderId, String userId) {
    return chatClient.prompt()
            .user("用户已明确选择订单：" + orderId + "。请继续取消流程。")
            .tools(orderCancellationTools)
            .toolContext(Map.of("userId", userId))
            .call()
            .content();
}
```

`userId` 通过服务端可信 `ToolContext` 传入，不应让模型从用户文本中生成。

## 八、如果使用 MCP Elicitation

MCP 规范的 Elicitation 支持两种模式：

- **表单模式**：客户端展示结构化字段，适合订单选择、补充日期等非敏感信息；
- **URL 模式**：通过独立 URL 完成敏感数据或 OAuth 等交互，不把秘密直接交给 MCP Server。

协议还允许用户接受、拒绝或取消请求。应用必须把这三种结果当作显式分支：用户拒绝或取消时停止当前动作，不能自动选择默认值继续执行。

需要注意：MCP Elicitation 是客户端能力，使用前应进行能力协商；非 MCP 场景也可以用自己的 Web 表单或聊天卡片实现相同业务状态机。

## 九、常见坑

### 1. 让模型自己判断“我很确定”

模型输出的置信度不是业务证据。是否唯一，应根据候选数量、字段来源和业务规则判断。

### 2. 把工具异常当作追问

工具抛出“缺少订单号”，再让模型重试，容易进入反复猜参循环。澄清应是显式状态，不是异常恢复技巧。

### 3. 澄清答案不绑定原问题

用户回复“O-1024”时，必须携带 `clarificationId` 和版本。否则并发打开两个会话后，答案可能绑定到错误动作。

### 4. 直接信任模型整理后的答案

模型可以把“第二个”转换为候选订单，但服务端必须验证它确实属于原候选集合。

### 5. 澄清后不重新读取业务状态

等待用户回答期间，订单可能已支付、已发货或被其他请求取消。执行前必须读取最新状态。

### 6. 把澄清当审批

“你指的是订单 A”不等于“我批准取消订单 A”。高风险场景可能先澄清对象，再单独确认影响。

### 7. 无限追问

应限制澄清轮次和有效期。连续无法消除歧义时转人工，不要让模型换一种措辞无限循环。

## 十、测试与可观测性

至少覆盖以下测试：

| 用例 | 期望结果 |
| --- | --- |
| 唯一候选 | 通过澄清门禁 |
| 多个候选 | 返回可选列表，不执行工具 |
| 零候选 | 请求准确标识，不伪造默认订单 |
| 回答不在候选集合 | 明确拒绝 |
| 回答过期 | 要求重新发起 |
| 回答期间状态变化 | 最终校验失败，不执行取消 |
| 两个并发澄清 | 答案只绑定指定 `clarificationId` |

建议记录有限枚举指标：

- `clarification_requested_total{question_code}`；
- `clarification_answered_total{result}`；
- `clarification_rounds`；
- `tool_blocked_by_ambiguity_total{tool}`；
- 澄清后转人工率与错误执行率。

日志记录澄清标识、问题编码、候选数量和状态版本即可，默认不要记录用户完整回答和敏感业务字段。

## 十一、实践建议

1. 先列出每个写工具不可猜测的关键字段；
2. 用权威业务数据计算候选集合，不让模型生成候选范围；
3. 把 `UNKNOWN`、`AMBIGUOUS`、`CONFIRM_REQUIRED` 建模为不同状态；
4. 保存 `clarificationId`、问题编码、候选快照、版本和有效期；
5. 用户回答只能缩小原候选范围，不能悄悄扩大动作权限；
6. 澄清完成后重新校验对象归属、业务状态和权限；
7. 高风险动作将澄清与最终确认分成两个步骤；
8. 用真实会话评估追问率、完成率和错误执行率，避免过度追问。

## 十二、总结

Tool Calling 让模型能够填写参数，但不会自动证明用户意图明确。生产级 Agent 应把歧义视为一种正常、可持久化的运行状态：

- 模型提出候选；
- Java 应用根据权威数据判断是否唯一；
- 不明确时暂停并提出最小必要问题；
- 用户答案绑定原问题、候选范围、版本和有效期；
- 最终执行前重新校验当前事实。

记住一句话：**Schema 能保证“填了什么”，澄清门禁才负责确认“用户究竟想做什么”。**

## 参考资料

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference：ToolCallingAdvisor](https://docs.spring.io/spring-ai/reference/api/tools/tool-calling-advisor.html)
- [Model Context Protocol Specification：Elicitation（2025-11-25）](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation)
- [Model Context Protocol Specification：Tools（2025-11-25）](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
- [OpenAI Agents SDK：Human-in-the-loop](https://openai.github.io/openai-agents-python/human_in_the_loop/)
