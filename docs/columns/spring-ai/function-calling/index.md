---
title: Function Calling
description: SpringAI 知识技术专栏下的 Function Calling 分类，整理 Tool Calling、工具权限、幂等性和业务方法调用。
date: 2026-05-21
tags:
  - Function Calling
  - Tool Calling
  - Spring AI
category: SpringAI 知识技术专栏/专题深化/Function Calling
---

# Function Calling

Function Calling 在 Spring AI 中主要通过 Tool Calling API 落地。它的价值是让模型不只会“说”，还能在明确授权的范围内调用 Java 方法，查询实时业务数据或触发业务动作。

它承接 `SpringAI 菜鸟教程` 中的入门章节：

- [Function Calling](/spring-ai/05-function-calling)

## 和菜鸟教程的关系

- 菜鸟教程：先讲 `@Tool`、`@ToolParam`、`.tools(...)` 和一个可运行的业务查询示例。
- Function Calling 分类：继续沉淀工具设计、权限校验、幂等性、审计、复杂业务编排和生产风险控制。

## 它解决什么问题

大模型本身不知道你的实时业务数据：

- 用户订单现在是什么状态？
- 商品还有多少库存？
- 这个用户是否有优惠券？
- 某个课程现在是否可购买？

这些问题不能靠 Prompt 猜，必须调用后端系统。

```text
用户问题
  -> 模型判断需要工具
  -> 调用 Java 方法
  -> 工具返回结果
  -> 模型组织自然语言回答
```

## 最小工具示例

```java
public class OrderTools {

    @Tool(description = "根据订单编号查询订单状态")
    String getOrderStatus(@ToolParam(description = "订单编号") String orderNo) {
        return switch (orderNo) {
            case "A1001" -> "PAID";
            case "A1002" -> "SHIPPED";
            default -> "NOT_FOUND";
        };
    }
}
```

调用：

```java
String answer = chatClient.prompt()
    .system("你是订单助手。涉及订单状态时必须调用工具查询，不要猜测。")
    .user("A1001 这个订单现在是什么状态？")
    .tools(new OrderTools())
    .call()
    .content();
```

## 工具设计原则

一个好工具应该像一个清晰的业务接口：

- 工具名明确：`getOrderStatus` 比 `handle` 好。
- 描述明确：说明什么时候用、返回什么。
- 参数少而清晰：不要用一个 `String input` 承载所有信息。
- 返回结构稳定：优先返回枚举、对象或标准文本。
- 只做一件事：查询状态和取消订单不要放在一个工具里。

示例返回对象：

```java
public record OrderStatusResult(
    String orderNo,
    String status,
    String message
) {
}
```

```java
@Tool(description = "根据订单编号查询订单状态，找不到时返回 NOT_FOUND")
OrderStatusResult getOrderStatus(String orderNo) {
    return new OrderStatusResult(orderNo, "SHIPPED", "订单已发货");
}
```

## 查询类工具优先

入门和生产早期，建议先开放查询类工具：

- 查订单状态。
- 查库存。
- 查课程价格。
- 查用户积分。
- 查知识库条目。

写入类工具要更谨慎：

- 取消订单。
- 创建工单。
- 修改用户资料。
- 发起退款。
- 执行数据库更新。

写入类工具必须考虑权限、确认、幂等、审计和回滚。

## 权限校验不能靠 Prompt

错误思路：

```text
System Prompt：不要查询别人的订单。
```

这不够。用户可以诱导模型绕过规则，工具内部必须校验。

```java
@Tool(description = "查询当前登录用户的订单状态")
OrderStatusResult getMyOrderStatus(String orderNo) {
    Long currentUserId = SecurityContext.currentUserId();
    Order order = orderRepository.findByOrderNo(orderNo)
        .orElseThrow(() -> new NotFoundException("订单不存在"));

    if (!order.userId().equals(currentUserId)) {
        throw new AccessDeniedException("无权访问该订单");
    }

    return new OrderStatusResult(order.orderNo(), order.status(), "查询成功");
}
```

## 幂等和审计

如果工具会产生副作用，需要设计幂等键和审计日志。

```java
@Tool(description = "为当前用户创建售后工单")
TicketResult createTicket(
    @ToolParam(description = "订单编号") String orderNo,
    @ToolParam(description = "问题描述") String reason
) {
    String idempotencyKey = SecurityContext.currentUserId() + ":" + orderNo + ":" + reason.hashCode();
    return ticketService.createIfAbsent(idempotencyKey, orderNo, reason);
}
```

审计日志至少记录：

- 谁触发了工具。
- 触发时间。
- 工具名称。
- 参数摘要。
- 执行结果。
- 模型会话 ID。

## 默认工具和单次工具

默认工具：

```java
this.chatClient = builder
    .defaultTools(new OrderTools())
    .build();
```

单次工具：

```java
chatClient.prompt()
    .user(question)
    .tools(new OrderTools())
    .call()
    .content();
```

涉及敏感业务时，优先使用单次工具。它能让每个接口只暴露自己需要的能力。

## 常见误区

- 把数据库任意查询暴露给模型。
- 工具没有权限校验。
- 写入类工具没有幂等保护。
- 工具描述含糊，模型经常误调用。
- 工具返回内部异常、SQL、密钥等敏感信息。
- 默认工具暴露太多能力。

## 后续深化选题

- 让大模型调用 Java 方法查询订单。
- Function Calling 的安全边界。
- 查询类工具和写入类工具的设计差异。
- Tool Calling 审计日志怎么设计。
- 多工具编排和 Agent 的关系。

<!-- AUTO-ARTICLES:START -->

## 专栏收录文章（共 75 篇）

> 本清单由 `npm run docs:sync` 根据文章 Frontmatter 自动按深度分级生成，无需手工维护。

### L1-入门（8 篇）

- [A2A 协议入门](/articles/ai-agent-a2a-protocol-for-java-beginners) `概念入门` · 2026-11-04
- [Spring AI MCP 注解入门](/articles/spring-ai-mcp-annotations-for-beginners) `概念入门` · 2026-09-04
- [Spring AI MCP Roots 入门](/articles/spring-ai-mcp-roots-for-beginners) `概念入门` · 2026-08-22
- [Spring AI ToolContext 入门](/articles/spring-ai-tool-context-for-beginners) `概念入门` · 2026-07-29
- [OpenAI Code Interpreter 入门](/articles/openai-code-interpreter-for-java-beginners) `概念入门` · 2026-07-17
- [Spring AI MCP Server 入门](/articles/spring-ai-mcp-server-for-beginners) `概念入门` · 2026-06-13
- [Spring AI Tool Calling 入门](/articles/spring-ai-tool-calling-for-beginners) `概念入门` · 2026-05-29
- [Spring AI MCP 入门](/articles/spring-ai-mcp-for-beginners) `概念入门` · 2026-05-26

### L2-实战（42 篇）

- [Spring AI + A2A Java SDK 入门](/articles/spring-ai-a2a-server-client-for-java-beginners) `工程实战` · 2026-12-30
- [Agent Sandbox + Spring AI 入门](/articles/agent-sandbox-spring-ai-code-execution-for-beginners) `工程实战` · 2026-12-27
- [Agentgateway + Spring AI MCP 网关入门](/articles/agentgateway-spring-ai-mcp-gateway-for-beginners) `工程实战` · 2026-12-27
- [Spring AI + MCP Apps 入门](/articles/spring-ai-mcp-apps-interactive-ui-for-beginners) `工程实战` · 2026-12-20
- [Spring AI + AG-UI 协议入门](/articles/spring-ai-ag-ui-protocol-for-java-beginners) `工程实战` · 2026-12-19
- [Spring AI + TOON 入门](/articles/spring-ai-toon-tool-response-optimization-for-beginners) `工程实战` · 2026-12-17
- [Spring AI Subagent 编排入门](/articles/spring-ai-subagent-task-tool-for-java-beginners) `工程实战` · 2026-12-15
- [A2A 补充输入恢复入门](/articles/ai-agent-a2a-input-required-resume-for-java-beginners) `工程实战` · 2026-12-09
- [A2A 任务取消入门](/articles/ai-agent-a2a-task-cancellation-for-java-beginners) `工程实战` · 2026-12-06
- [Spring AI MCP 工具列表变更入门](/articles/spring-ai-mcp-tool-list-change-for-beginners) `工程实战` · 2026-12-01
- [Spring AI 2.1 决策式工具检索入门](/articles/spring-ai-decision-tool-index-for-beginners) `工程实战` · 2026-11-21
- [AI Agent MCP 集成入门](/articles/ai-agent-mcp-multi-server-integration-for-java-beginners) `工程实战` · 2026-11-03
- [Spring AI MCP 客户端连接生命周期入门](/articles/spring-ai-mcp-client-lifecycle-reconnect-for-beginners) `工程实战` · 2026-10-22
- [Spring AI Tool Calling 结果契约入门](/articles/spring-ai-tool-result-contract-for-beginners) `工程实战` · 2026-10-17
- [OpenAI Computer Use 入门](/articles/openai-computer-use-spring-boot-for-beginners) `工程实战` · 2026-10-16
- [Spring AI 工具调用上限与错误边界入门](/articles/spring-ai-tool-call-limits-error-boundary-for-beginners) `工程实战` · 2026-10-14
- [AI Agent 数据库工具入门](/articles/ai-agent-database-read-tool-for-java-beginners) `工程实战` · 2026-09-30
- [AI Agent 工具描述工程入门](/articles/ai-agent-tool-description-engineering-for-java-beginners) `工程实战` · 2026-09-22
- [MCP 授权入门](/articles/mcp-oauth2-authorization-for-java-beginners) `工程实战` · 2026-09-16
- [Spring AI Advisor 顺序与 Tool Calling 循环入门](/articles/spring-ai-advisor-order-tool-loop-for-beginners) `工程实战` · 2026-09-15
- [AI Agent 分页工具遍历入门](/articles/ai-agent-cursor-pagination-for-java-beginners) `工程实战` · 2026-09-14
- [AI Agent 代码执行工具沙箱入门](/articles/ai-agent-code-execution-sandbox-for-java-beginners) `工程实战` · 2026-09-10
- [MCP 2026 日志迁移入门](/articles/mcp-2026-logging-migration-for-java-beginners) `工程实战` · 2026-09-08
- [Spring AI MCP Progress 入门](/articles/spring-ai-mcp-progress-notifications-for-beginners) `工程实战` · 2026-09-03
- [Spring AI MCP Streamable HTTP 入门](/articles/spring-ai-mcp-streamable-http-transport-for-beginners) `工程实战` · 2026-09-02
- [Spring AI 工具选择策略入门](/articles/spring-ai-tool-choice-strategy-for-beginners) `工程实战` · 2026-08-26
- [Spring AI MCP Tasks 入门](/articles/spring-ai-mcp-tasks-for-java-beginners) `工程实战` · 2026-08-24
- [Spring AI Agent 工具边界入门](/articles/spring-ai-agent-tool-boundary-and-execution-for-beginners) `工程实战` · 2026-08-22
- [Spring AI MCP Prompts 入门](/articles/spring-ai-mcp-prompts-for-java-beginners) `工程实战` · 2026-08-21
- [Spring AI MCP Resources 入门](/articles/spring-ai-mcp-resources-for-java-beginners) `工程实战` · 2026-08-20
- [AI Agent 工具结果溯源入门](/articles/ai-agent-tool-provenance-for-java-beginners) `工程实战` · 2026-08-12
- [AI Agent 工具幂等键入门](/articles/ai-agent-tool-idempotency-for-java-beginners) `工程实战` · 2026-08-07
- [Spring AI Agent 并发工具调用治理入门](/articles/spring-ai-agent-parallel-tool-governance-for-beginners) `工程实战` · 2026-08-04
- [Spring AI MCP Sampling 入门](/articles/spring-ai-mcp-sampling-for-beginners) `工程实战` · 2026-08-03
- [Spring AI MCP Elicitation 入门](/articles/spring-ai-mcp-elicitation-for-beginners) `工程实战` · 2026-08-01
- [Spring AI Agent 工具输出治理入门](/articles/spring-ai-tool-output-governance-for-beginners) `工程实战` · 2026-07-31
- [Spring AI Agent 工具错误协议入门](/articles/spring-ai-agent-tool-error-protocol-for-beginners) `工程实战` · 2026-07-30
- [Spring AI Agent 工具参数校验入门](/articles/spring-ai-agent-tool-input-validation-for-beginners) `工程实战` · 2026-07-29
- [Spring AI 结构化输出、Tool Calling 与 MCP 选型入门](/articles/spring-ai-structured-output-vs-tool-calling-vs-mcp-for-beginners) `选型对比` · 2026-07-23
- [Spring AI MCP 安全入门](/articles/spring-ai-mcp-security-for-beginners) `工程实战` · 2026-07-15
- [Spring AI 动态工具发现入门](/articles/spring-ai-dynamic-tool-discovery-for-beginners) `工程实战` · 2026-06-30
- [OpenAI Remote MCP 入门](/articles/openai-remote-mcp-for-java-beginners) `工程实战` · 2026-06-26

### L3-进阶（25 篇）

- [A2A Artifact 流式组装入门](/articles/ai-agent-a2a-artifact-stream-assembly-for-java-beginners) `进阶治理` · 2026-12-11
- [MCP CIMD 客户端注册入门](/articles/mcp-cimd-client-registration-for-java-beginners) `进阶治理` · 2026-12-11
- [MCP Sampling 退场迁移入门](/articles/mcp-sampling-retirement-migration-for-java-beginners) `进阶治理` · 2026-12-10
- [MCP Resource Links 安全消费入门](/articles/mcp-resource-links-safe-consumption-for-java-beginners) `进阶治理` · 2026-12-09
- [A2A 流式订阅恢复入门](/articles/ai-agent-a2a-stream-resubscription-for-java-beginners) `进阶治理` · 2026-12-08
- [Spring AI MCP 资源订阅一致性入门](/articles/spring-ai-mcp-resource-subscription-consistency-for-beginners) `进阶治理` · 2026-12-08
- [A2A 推送通知入门](/articles/ai-agent-a2a-push-notification-security-for-java-beginners) `进阶治理` · 2026-12-07
- [A2A 任务访问授权入门](/articles/ai-agent-a2a-task-ownership-authorization-for-java-beginners) `进阶治理` · 2026-12-07
- [AI Agent A2A 卡片信任入门](/articles/ai-agent-a2a-agent-card-trust-for-java-beginners) `进阶治理` · 2026-12-05
- [AI Agent 工具实例路由入门](/articles/ai-agent-tool-instance-routing-for-java-beginners) `进阶治理` · 2026-12-01
- [Spring AI MCP HTTP 入口安全入门](/articles/spring-ai-mcp-http-origin-host-security-for-beginners) `进阶治理` · 2026-11-30
- [AI Agent 多工具一致性视图入门](/articles/ai-agent-multi-tool-consistent-view-for-java-beginners) `进阶治理` · 2026-11-23
- [MCP Elicitation 敏感信息通道入门](/articles/mcp-elicitation-sensitive-data-channel-for-java-beginners) `进阶治理` · 2026-11-20
- [AI Agent 工具参数语义校验入门](/articles/ai-agent-tool-argument-semantic-validation-for-java-beginners) `进阶治理` · 2026-11-17
- [AI Agent 大结果制品化入门](/articles/ai-agent-large-result-artifact-management-for-java-beginners) `进阶治理` · 2026-11-13
- [AI Agent 工具调用结果未知入门](/articles/ai-agent-unknown-tool-outcome-reconciliation-for-java-beginners) `进阶治理` · 2026-11-07
- [AI Agent 工具舱壁隔离入门](/articles/ai-agent-tool-bulkhead-isolation-for-java-beginners) `进阶治理` · 2026-10-31
- [AI Agent 工具风险分级入门](/articles/ai-agent-tool-risk-classification-for-java-beginners) `进阶治理` · 2026-10-30
- [MCP 2026 无会话架构入门](/articles/mcp-2026-stateless-architecture-for-java-beginners) `进阶治理` · 2026-10-26
- [AI Agent 并行工具结果合并入门](/articles/ai-agent-deterministic-parallel-tool-merge-for-java-beginners) `进阶治理` · 2026-10-18
- [Spring AI MCP 能力协商入门](/articles/spring-ai-mcp-capability-negotiation-for-beginners) `进阶治理` · 2026-10-15
- [AI Agent 工具依赖门禁入门](/articles/ai-agent-tool-dependency-gating-for-java-beginners) `进阶治理` · 2026-08-19
- [Spring AI 工具契约版本治理入门](/articles/spring-ai-tool-contract-versioning-for-beginners) `进阶治理` · 2026-08-14
- [AI Agent 工具熔断入门](/articles/ai-agent-tool-circuit-breaker-for-java-beginners) `进阶治理` · 2026-08-13
- [AI Agent 过期事实防护入门](/articles/ai-agent-stale-observation-protection-for-java-beginners) `进阶治理` · 2026-08-04

<!-- AUTO-ARTICLES:END -->
