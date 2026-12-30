---
title: Spring AI Agent 工具边界入门：模型想调用，不等于后端应该执行
description: 从订单查询场景理解 Tool Calling 的执行链，并用白名单、权限复核和审计把工具调用变成可控的后端能力。
date: 2026-08-22
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
category: 工具调用与执行边界
domain: tool-calling-execution
level: L2-实战
articleType: practice
---

# Spring AI Agent 工具边界入门：模型想调用，不等于后端应该执行

模型只能提出工具调用意图，真正的执行权必须留在应用后端。本文用查询当前用户订单说明 Spring AI Tool Calling 的链路，并落实白名单、参数校验、权限复核、超时和审计。示例按 Spring AI 1.0.x 公开 API 书写，具体签名请以项目依赖版本为准。

## 背景与问题

用户说“帮我看看订单 A123 到哪里了”，模型可以判断需要调用 queryOrder，但它不知道订单归属、可展示字段或下游是否可用。安全链路是：用户请求 -> 模型返回 tool call -> 应用校验白名单和输入 -> 业务服务复核身份与状态 -> 受控执行并记录审计 -> 工具结果回传模型 -> 最终答复。

## 适用与不适用场景

适合查询订单、库存、物流等实时数据。不适合直接执行删除、转账、发货等不可逆操作，也不适合没有稳定权限模型、无法审计的脚本。高风险场景让模型生成提案，最终提交交给确定性服务、审批或人工确认。

## Spring AI 最小工具示例

```java
/** 订单只读工具，仅暴露当前用户可见的能力。 */
@Service
public class OrderTools {
    private final OrderQueryService orderQueryService;
    private final CurrentUser currentUser;

    /** 根据订单号查询当前用户可见订单。 */
    @Tool(description = "根据订单号查询当前登录用户可见的订单状态")
    public OrderView queryOrder(String orderNo) {
        // 业务服务必须从可信登录上下文校验归属，不能信任模型传入 userId。
        return orderQueryService.queryVisibleOrder(currentUser.id(), orderNo);
    }
}
```

```java
@Bean
public ChatClient orderChatClient(ChatModel chatModel, OrderTools orderTools) {
    return ChatClient.builder(chatModel).defaultTools(orderTools).build();
}
```

system message 只是行为提示，不能替代代码中的权限校验。

## 工具边界

不要自动暴露所有 @Service。按用例创建工具白名单，查询和写入工具分离。模型参数要经过格式、资源归属、租户和业务状态三层校验；JSON Schema 不能替代后端规则。不要接受 userId、tenantId 或权限等级作为决定性参数，身份必须来自认证上下文。取消订单等写操作拆成生成提案和提交操作两个阶段，用户确认后由后端携带幂等键提交。

为工具设置独立超时和并发上限，只返回回答所需字段。建议记录 runId、主体与租户、toolName、脱敏参数摘要、耗时、结果分类、审批号和幂等键；日志不得记录密钥、Cookie 或完整身份证号。

## 常见坑与清单

- 把提示词当权限系统；
- 暴露 executeSql、callAnyApi 等无法建立边界的工具；
- 将模型参数直接拼入 SQL 或 URL；
- 失败后无条件重试，造成副作用放大；
- 只记录最终答案，无法还原错误调用；
- 忽略 Spring AI 版本差异，照抄旧 API。

上线前确认工具白名单、可信身份、后端复核、写操作确认与幂等、工具超时并发限制、脱敏审计均已落实。

## 总结

Tool Calling 的核心不是让模型会调用 Java 方法，而是把模型意图接入有边界的执行系统：模型提出下一步，后端决定能不能做、以谁的身份做、返回什么以及何时停止。

## 参考资料

- [Spring AI Tool Calling 官方文档](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI ChatClient 官方文档](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Model Context Protocol 规范](https://modelcontextprotocol.io/specification/latest)
- [OpenAI Function Calling 指南](https://platform.openai.com/docs/guides/function-calling)
- [OWASP Top 10 for Large Language Models](https://owasp.org/www-project-top-10-for-large-language-model-applications/)
