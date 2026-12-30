---
title: Spring AI 工具调用上限与错误边界入门：别让 Agent 在失败里无限循环
description: 面向 Java / Spring Boot 初学者，理解 Spring AI 2.0.x 的 ToolCallingAdvisor、调用次数上限、工具异常回传与部分成功处理。
date: 2026-10-14
tags:
  - Spring AI
  - Tool Calling
  - Agent 工程化
category: 工具调用与执行边界
domain: tool-calling-execution
level: L2-实战
articleType: practice
---

# Spring AI 工具调用上限与错误边界入门：别让 Agent 在失败里无限循环

很多 Agent Demo 都是这样的：模型决定调用工具，应用执行工具，再把结果交回模型，直到模型给出最终回答。流程本身没有错，但一旦工具持续失败、参数反复修正，或者某个工具被重复调用，系统就可能出现“模型还在思考，账单和线程已经先增长”的问题。

Spring AI 2.0 把工具调用循环放进 `ToolCallingAdvisor`，并在 `ToolCallingManager` 中提供按工具和按整轮的调用上限。本文用一个 Spring Boot 场景说明：哪些错误应该交回模型，哪些错误应该直接失败，以及如何把部分成功结果保存下来。

## 一、先理解工具调用循环

工具调用不是让模型直接访问数据库或 HTTP 服务。模型只返回“我想调用哪个工具、参数是什么”，真正执行仍由应用完成：

1. `ChatClient` 把工具定义发送给模型。
2. 模型返回工具调用请求。
3. `ToolCallingManager` 找到对应的 `ToolCallback` 并执行。
4. 应用把工具结果加入对话，再次请求模型。
5. 没有新的工具调用时，返回最终答案。

这是一种循环，因此必须有结束条件。模型是否“觉得自己已经完成”不能作为唯一保护措施，工程代码还需要设置调用次数上限、超时和错误策略。

## 二、什么时候需要调用上限

以下场景都应该配置上限：

- 搜索工具可能因为过滤条件不合理而反复重试；
- 写操作工具失败后，模型可能重复提交相同请求；
- 多工具协作时，一个用户请求会触发几十次工具调用；
- 外部服务处于故障状态，继续重试只会放大压力。

调用上限保护的是“一轮模型交互”，不是业务授权。即使上限设为 10，也不能替代租户权限、审批和幂等键。

## 三、Spring AI 2.0.x 的配置方式

Spring AI 当前参考文档提供了两类限制：单个工具每轮最多调用多少次，以及整轮所有工具合计最多调用多少次。下面的配置适合先建立清晰的边界，再根据观测数据调优：

```yaml
spring:
  ai:
    tools:
      limits:
        # 同一个工具在一轮任务中的默认上限
        max-calls-per-tool-default: 8
        # 所有工具在一轮任务中的总上限
        max-total-tool-calls: 20
        # 超限后抛出异常，也可以选择 RETURN_ERROR_RESPONSE
        on-limit-exceeded: THROW
```

如果某个只读搜索工具确实需要更高上限，可以单独覆盖；不要为了“让模型自己解决”而全局关闭限制：

```yaml
spring:
  ai:
    tools:
      limits:
        max-calls-per-tool-searchOrders: 12
        excluded-tools: healthCheck
```

属性名称要以项目实际使用的 Spring AI 版本参考文档为准。升级版本时，应把配置键和默认值纳入回归检查，不要只复制旧版本示例。

## 四、用 Java 显式构造管理器

需要更细粒度控制时，可以在代码中构造 `ToolCallingManager`：

```java
@Configuration
public class AiToolCallingConfiguration {

    /**
     * 创建带有调用边界的工具调用管理器。
     *
     * @return 工具调用管理器
     */
    @Bean
    public ToolCallingManager toolCallingManager() {
        return ToolCallingManager.builder()
                .maxCallsPerTool(8)
                .maxCallsPerTool("searchOrders", 12)
                .maxTotalToolCalls(20)
                .onLimitExceeded(ToolCallLimitBehavior.THROW)
                .build();
    }
}
```

`THROW` 适合由上层统一记录失败、结束当前任务的场景；`RETURN_ERROR_RESPONSE` 则会合成一个工具错误结果交回模型，让模型决定是否改用其他路径。对于扣款、发货、删除等高风险工具，不建议把超限当成可继续推理的普通提示，应该直接失败并要求人工处理。

## 五、工具异常应该怎么处理

Spring AI 默认会把部分运行时异常转换成工具错误消息，让模型有机会修正参数或向用户解释。也可以通过配置让异常直接抛给调用方：

```yaml
spring:
  ai:
    tools:
      # true：由应用处理异常；false：将可处理错误反馈给模型
      throw-exception-on-error: true
```

选择策略时，可以按错误性质区分：

| 错误类型 | 建议处理 | 原因 |
| --- | --- | --- |
| 参数格式错误、缺少必填字段 | 返回结构化错误 | 模型可能修正参数 |
| 权限不足、租户不匹配 | 直接失败 | 不能让模型靠重试绕过权限 |
| 下游超时、连接失败 | 有限重试后失败 | 避免故障放大 |
| 写操作结果未知 | 进入待确认状态 | 不能假设重试一定安全 |

工具方法本身仍应抛出有业务含义的异常，不要把异常吞掉后返回“操作成功”。例如：

```java
public OrderSummary queryOrder(String tenantId, String orderId) {
    // MAIN：租户边界必须由应用决定，不能由模型传入的自然语言替代
    if (!orderRepository.belongsToTenant(orderId, tenantId)) {
        throw new AccessDeniedException("订单不属于当前租户");
    }
    return orderRepository.findSummary(orderId);
}
```

## 六、部分成功不能被丢掉

批量工具调用时，前几个工具可能已经成功，后一个工具才触发上限或异常。Spring AI 的工具调用管理器会保留已成功的部分响应元数据，应用应将其记录到任务状态，而不是只保存最后一个异常：

```java
try {
    ChatResponse response = chatClient.prompt()
            .user("汇总订单并检查库存")
            .tools(orderTools)
            .call()
            .chatResponse();
    return response;
}
catch (ToolCallLimitExceededException ex) {
    // 记录任务 ID、已成功工具调用和超限工具，供人工重试或补偿
    auditService.recordPartialToolResponses(ex.getMetadata());
    throw ex;
}
```

实际项目中，写工具必须配合幂等键；否则“部分成功后重试”可能产生重复订单、重复退款或重复通知。调用上限解决的是循环问题，幂等键解决的是重放问题，两者不能互相替代。

## 七、常见误区

### 1. 只设置 HTTP 超时，不设置工具上限

HTTP 超时只能限制一次网络调用，不能限制模型在多轮中重复调用同一个工具。

### 2. 把所有错误都反馈给模型

权限、合规和数据隔离错误不是“换个参数再试一次”就能解决的。应用必须在工具入口先拒绝。

### 3. 直接打开工具解析兜底

Spring AI 支持通过 resolver 按名称解析未附加到当前请求的工具。这个开关会扩大可执行工具范围，尤其要警惕删除、写库和发消息工具，不应为了省代码而默认开启。

### 4. 调用上限写死后不观测

上限不是越小越安全。应记录每轮工具调用数、超限率、单工具失败率和部分成功任务数，再按业务类型调整。

## 八、给 Java 初学者的落地顺序

建议按以下顺序实现：

1. 先给每轮设置总调用上限，并为写工具设置更低的单工具上限。
2. 为工具参数增加 Bean Validation 和租户权限校验。
3. 明确哪些异常可反馈模型，哪些异常必须直接失败。
4. 为写操作增加幂等键、审计日志和人工补偿入口。
5. 用 Micrometer 记录调用次数、耗时、错误类型和超限事件。
6. 在集成测试中覆盖“重复调用、超限、部分成功、结果未知”四类路径。

## 总结

Agent 的工具循环是应用代码拥有的控制流，不是模型拥有的无限权限。Spring AI 2.0 的 `ToolCallingAdvisor` 和 `ToolCallingManager` 让循环、异常和调用上限变得可配置、可观测。初学者可以先记住三句话：

- 模型只提出工具调用请求，应用决定是否执行；
- 调用上限保护资源，权限和幂等保护业务；
- 失败时要区分可修正错误与必须终止的错误。

## 参考资料

- [Spring AI Tool Calling 官方参考](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI ToolCallingAdvisor 官方参考](https://docs.spring.io/spring-ai/reference/api/tools/tool-calling-advisor.html)
- [Spring AI Recursive Advisors 官方参考](https://docs.spring.io/spring-ai/reference/api/advisors-recursive.html)
- [Spring AI Observability 官方参考](https://docs.spring.io/spring-ai/reference/observability/)
