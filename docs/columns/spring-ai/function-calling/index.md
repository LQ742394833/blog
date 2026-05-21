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
