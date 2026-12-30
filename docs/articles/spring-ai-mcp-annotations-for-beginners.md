---
title: Spring AI MCP 注解入门：用 @McpTool 把 Spring 方法暴露成工具
description: 面向 Java 开发者解释 Spring AI MCP 注解、JSON Schema 生成和工具提示属性，并给出可落地的安全实现方式。
date: 2026-09-04
tags:
  - Spring AI
  - MCP
  - Java
  - AI 工程化
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L1-入门
articleType: guide
---

# Spring AI MCP 注解入门：用 @McpTool 把 Spring 方法暴露成工具

Spring AI 的 MCP Annotations 模块让你用熟悉的 Spring Bean 和 Java 注解声明 MCP 工具，启动器会发现方法并生成工具描述与输入 Schema。注解解决的是协议适配，不会替你完成权限、租户隔离、审批、幂等和审计。

## 背景：为什么需要注解

MCP 客户端调用工具前需要知道工具名称、用途、输入 Schema 和结果。手工维护这些内容容易与 Java 方法漂移。`@McpTool` 与 `@McpToolParam` 让方法成为单一事实来源，减少重复配置。

## 核心概念：声明不等于授权

一次调用可以分为声明层、选择层、执行层和治理层。`readOnlyHint`、`destructiveHint`、`idempotentHint`、`openWorldHint` 只是给客户端的提示，客户端可能忽略；服务端必须在业务层强制执行认证、数据权限和状态校验。

## 添加依赖

以 Spring AI 2.x 为例，版本应与项目 BOM 保持一致：

```xml
<dependency>
  <groupId>org.springframework.ai</groupId>
  <artifactId>spring-ai-starter-mcp-server</artifactId>
</dependency>
```

传输协议和扫描包配置会随版本变化，实际项目应以当前版本官方 Boot Starter 文档为准。

## 第一个只读工具

```java
package com.example.ai.order;

import org.springframework.ai.mcp.annotation.McpTool;
import org.springframework.ai.mcp.annotation.McpToolParam;
import org.springframework.stereotype.Component;

/**
 * 订单查询 MCP 工具，提供受权限约束的只读订单摘要。
 */
@Component
public class OrderMcpTools {

    private final OrderService orderService;

    public OrderMcpTools(OrderService orderService) {
        this.orderService = orderService;
    }

    /**
     * 查询订单摘要。
     *
     * @param orderNo 业务订单号
     * @return 脱敏后的订单摘要
     * @implNote 用户和租户必须从认证上下文取得，不能相信模型传入的身份字段。
     */
    @McpTool(
            name = "query-order-summary",
            description = "查询当前用户有权访问的订单摘要",
            annotations = @McpTool.McpAnnotations(
                    readOnlyHint = true,
                    destructiveHint = false,
                    idempotentHint = true,
                    openWorldHint = false))
    public OrderSummary queryOrderSummary(
            @McpToolParam(description = "业务订单号", required = true) String orderNo) {
        // MAIN：权限和租户条件由业务服务强制执行，不能交给模型决定。
        return orderService.findAuthorizedSummary(orderNo);
    }
}
```

`name` 是稳定的工具标识，`description` 面向模型和客户端，`title` 更适合 UI 展示。对非基本类型返回值可使用 `generateOutputSchema = true`，但输出 Schema 不替代脱敏和字段白名单。

## 写操作如何设计

退款、发货、删除等工具至少应经过：业务身份和租户校验、状态机校验、幂等键校验、高风险审批、审计记录，以及对超时和未知结果的显式建模。`destructiveHint = true` 只是提醒客户端，不是安全闸门。

## 适用与不适用场景

适合稳定的 Spring Bean 方法、参数结构清晰且希望自动生成 JSON Schema 的服务。工具列表完全动态、策略需要每次请求细粒度计算，或仅供应用内部调用时，可考虑编程式注册或直接调用 Service。

## 常见坑

- 把提示属性当成授权：真正权限必须在服务端认证上下文和数据库条件中执行。
- 描述过于抽象：应说明对象、前置条件和结果边界。
- 依赖默认方法名：重构会改变工具名，对外工具应显式设置稳定 `name`。
- 直接返回实体：应使用专门 DTO，避免泄露内部字段并降低 Schema 漂移。

## 实践建议

- 把 MCP 工具当作公开 API，维护名称、描述和 Schema 的版本记录。
- 先做小而清晰的只读能力，再引入审批后的写工具。
- 记录成功率、拒绝率、耗时、重复调用和下游错误。
- 集成测试同时验证客户端 Schema 与服务端业务校验。
- 升级 Spring AI 时重点检查 Starter、传输协议和注解包路径变化。

## 小结

MCP 注解降低了 Java 服务暴露工具的样板代码，但生产安全仍由业务服务负责。把声明、执行和治理分层，才能让“能调用”变成“可上线”。

## 参考资料

- [Spring AI MCP Annotations 总览](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-annotations-overview.html)
- [Spring AI MCP Server Annotations](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-annotations-server.html)
- [Spring AI MCP Server Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-server-boot-starter-docs.html)
- [Model Context Protocol Tools 规范](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)
