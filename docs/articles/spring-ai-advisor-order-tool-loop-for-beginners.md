---
title: Spring AI Advisor 顺序与 Tool Calling 循环入门：让每一次模型调用都可预测
description: 解释 Spring AI Advisor 链的执行顺序、Tool Calling 递归循环和常见配置陷阱，并给出可落地的 Spring Boot 示例。
date: 2026-09-15
tags:
  - Spring AI
  - Advisor
  - Tool Calling
  - Java
category: 工具调用与执行边界
domain: tool-calling-execution
level: L2-实战
articleType: practice
---

# Spring AI Advisor 顺序与 Tool Calling 循环入门：让每一次模型调用都可预测

当一个 Spring AI 应用只有“提示词 → 模型”这一条路径时，代码通常很直观。加入会话记忆、检索、审计、内容过滤和 Tool Calling 后，一次用户请求可能经过多层 Advisor，甚至在一次请求内循环调用模型多次。此时最容易出现的不是模型不会回答，而是“某个 Advisor 为什么执行了两次”“审计记录为什么看不到工具结果”。

本文以 Spring AI 2.0.x 的 Advisor API 为背景，建立一个可调试的心智模型，并用 Java / Spring Boot 示例说明如何把 Advisor 放在正确的位置。

## 一、背景：一次请求不一定只调用一次模型

假设客服接口需要完成以下工作：

1. 从会话存储读取历史消息；
2. 检索产品知识库；
3. 允许模型调用查询订单工具；
4. 记录最终答案和用量。

如果把这些逻辑都写在 Controller 中，流程会越来越难维护。Spring AI 的 Advisor 链把“请求进入模型前”和“模型响应返回后”的横切逻辑组织起来。每个 Advisor 可以修改请求、写入共享上下文，也可以直接阻断后续调用并返回自己的响应。

关键点是：模型的 Tool Calling 可能形成递归循环。

```text
用户请求
  → 外层 Advisor（例如记忆）
  → ToolCallingAdvisor
      → 模型判断是否调用工具
      → 执行工具
      → 把工具结果交回模型
      → 直到模型不再请求工具
  → 外层 Advisor 处理最终响应
```

## 二、先理解 Advisor 的三个规则

### 1. `getOrder()` 决定请求阶段的先后

Advisor 的顺序由 `getOrder()` 返回值决定，数值越小越先处理请求。相同顺序下的先后顺序不保证，因此不要依赖“注册顺序”解决冲突。

### 2. 链像栈一样处理响应

最先处理请求的 Advisor，最后处理响应。比如 A 的顺序小于 B：请求是 A → B → 模型，响应则是模型 → B → A。这个特性适合做成对的操作：A 在请求阶段创建 trace，在响应阶段关闭 trace。

### 3. Tool Calling Advisor 把一段循环包在链中

ToolCallingAdvisor 会检查模型响应是否包含工具调用；如果有，就执行匹配的工具，把结果加入对话历史后再次调用模型。它不是普通的一次性前置拦截器，而是拥有工具执行生命周期的递归 Advisor。

## 三、一个最小可运行示例

下面的工具查询订单状态。生产代码还应配合权限校验和数据脱敏，这里只展示顺序关系。

```java
@Component
public class OrderTools {

    /**
     * 根据订单号查询订单状态，返回给模型可理解的简短结果。
     *
     * @param orderId 订单号
     * @return 订单状态描述
     */
    @Tool(description = "查询订单当前状态。仅当用户提供了订单号时调用。")
    public String queryOrder(@ToolParam(description = "用户提供的订单号") String orderId) {
        // 示例中使用固定结果；实际项目应调用订单服务并执行当前用户的权限校验。
        return "订单 " + orderId + " 当前状态：配送中";
    }
}
```

配置 ChatClient 时，可以把记忆 Advisor 放在 ToolCallingAdvisor 外部，让历史只在一次用户请求开始时装载：

```java
ChatClient chatClient = ChatClient.builder(chatModel)
        .defaultAdvisors(
                MessageChatMemoryAdvisor.builder(chatMemory).build()
        )
        .defaultTools(new OrderTools())
        .build();

String answer = chatClient.prompt()
        .user("帮我查询订单 A10086 的状态")
        .call()
        .content();
```

Spring AI 会自动注册 ToolCallingAdvisor。若需要调整它在链中的位置，可通过配置项设置顺序：

```yaml
spring:
  ai:
    chat:
      client:
        tool-calling:
          advisor-order: 0
```

不要机械地把顺序设成 0。真正重要的是：需要在每一轮工具循环中执行的 Advisor，顺序应位于 ToolCallingAdvisor “内部”；只希望每个用户请求执行一次的 Advisor，则应放在循环外。

## 四、如何判断某个 Advisor 应该在循环内还是循环外

| 逻辑 | 建议位置 | 原因 |
| --- | --- | --- |
| 会话历史装载 | 循环外 | 避免每次工具调用都重复读取历史 |
| 每轮模型请求的安全过滤 | 循环内 | 工具结果也可能携带需要过滤的内容 |
| 最终答案审计 | 循环外 | 只记录用户真正看到的答案 |
| 工具调用指标 | 循环内 | 需要统计每一次工具迭代 |
| 请求级 trace 创建/关闭 | 外层 | 一次请求对应一个完整 trace |

这里的“内外”不是简单的嵌套代码，而是由 Advisor 顺序和 ToolCallingAdvisor 的位置共同决定。建议先画出请求和响应方向，再给每个 Advisor 分配顺序值。

## 五、自定义 Advisor：记录请求级耗时

```java
public final class RequestTimingAdvisor implements CallAroundAdvisor {

    /**
     * 包裹一次 ChatClient 调用并记录总耗时。
     *
     * @param advisedRequest 当前请求
     * @param chain Advisor 链
     * @return 下游返回的响应
     */
    @Override
    public ChatClientResponse aroundCall(
            ChatClientRequest advisedRequest, CallAroundAdvisorChain chain) {
        long start = System.nanoTime();
        ChatClientResponse response = chain.nextCall(advisedRequest);
        long elapsedMillis = (System.nanoTime() - start) / 1_000_000;
        log.info("AI 请求完成，耗时 {} ms", elapsedMillis);
        return response;
    }

    @Override
    public int getOrder() {
        // 较小的顺序值使它位于工具循环外层，统计整次用户请求。
        return Ordered.HIGHEST_PRECEDENCE + 100;
    }
}
```

如果要观察每一轮工具调用，应把指标逻辑放到 ToolCallingAdvisor 内部，或关闭自动注册后采用用户控制的工具执行流程。否则在外层 Advisor 中看到的通常是整段循环的总耗时，而不是单轮耗时。

## 六、常见坑与排查方法

### 坑 1：以为 Advisor 添加顺序就是执行顺序

最终顺序由 `getOrder()` 决定。为每个自定义 Advisor 显式返回稳定的顺序值，并避免多个 Advisor 使用同一个值。

### 坑 2：记忆 Advisor 被重复执行

如果记忆 Advisor 被放进工具循环，每次工具结果返回后都可能再次拼接历史。检查它与 ToolCallingAdvisor 的相对顺序；通常让记忆位于循环外更符合预期。

### 坑 3：关闭自动 ToolCallingAdvisor 后工具不再执行

禁用自动 Advisor 只表示“工具调用请求不再自动执行”，并不表示工具定义不会发送给模型。此时必须由应用自己读取工具调用、执行工具并继续对话。

### 坑 4：把最终答案审计写成每轮日志

工具循环中的中间响应不是用户最终看到的内容。审计字段应区分 `requestId`、`toolCallId`、`iteration` 和 `finalAnswer`，避免把中间数据误当成最终结论。

## 七、实践建议

1. 先列出一次用户请求必须满足的业务不变量，再决定 Advisor 边界。
2. 为每个 Advisor 写一条“请求阶段做什么、响应阶段做什么、是否允许阻断”的说明。
3. 在日志中输出 Advisor 名称、顺序值、请求 ID 和工具迭代次数，但不要记录完整提示词中的敏感数据。
4. 为“无工具调用”和“连续多次工具调用”分别编写集成测试，验证顺序不会回归。
5. 升级 Spring AI 前阅读升级说明，尤其关注 ToolCallingAdvisor 的默认顺序和自动注册行为。

## 八、总结

Spring AI Advisor 的价值不只是减少样板代码，更在于把一次 AI 调用拆成可组合、可观测的处理链。记住三个结论：顺序由 `getOrder()` 决定；响应处理方向与请求相反；Tool Calling 是一个可能递归多轮的 Advisor 生命周期。掌握这三点后，你就能解释大多数“为什么执行了两次”和“为什么日志缺少工具结果”的问题，并为后续加入 RAG、审批和安全过滤建立稳定边界。

## 参考资料

- [Spring AI Advisors API](https://docs.spring.io/spring-ai/reference/api/advisors.html)
- [Spring AI Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI ToolCallingAdvisor](https://docs.spring.io/spring-ai/reference/api/tools/tool-calling-advisor.html)

