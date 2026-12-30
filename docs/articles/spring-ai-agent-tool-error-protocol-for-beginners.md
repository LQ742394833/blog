---
title: Spring AI Agent 工具错误协议入门：别让模型遇到失败只会盲目重试
description: 面向 Java 与 Spring Boot 初学者，讲清 Agent 工具如何区分参数错误、业务拒绝、可重试故障与未知故障，并用结构化错误协议约束模型的下一步动作。
date: 2026-07-30
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - MCP
category: 工具调用与执行边界
domain: tool-calling-execution
level: L2-实战
articleType: practice
---

# Spring AI Agent 工具错误协议入门：别让模型遇到失败只会盲目重试

AI Agent 调用工具时，成功结果通常很好处理：查到订单就继续分析，创建工单后就告诉用户编号。真正容易失控的是失败。

假设一个售后 Agent 调用“创建退款申请”工具，工具可能返回：

- 退款金额格式不正确；
- 订单不属于当前用户；
- 订单已经退款；
- 下游支付系统暂时超时；
- 数据库连接异常。

如果这些失败最后都变成一句 `工具调用失败，请重试`，模型无法判断下一步究竟应该补充参数、停止操作、稍后重试，还是交给人工。结果往往是盲目重试、反复追问，甚至把业务拒绝误当成临时故障。

这篇文章解决一个具体问题：**如何在 Spring Boot Agent 中建立一套可供程序和模型共同理解的工具错误协议。**

## 一、为什么普通异常不够用

传统后端服务的异常主要面向程序员和调用方，常见处理方式是 HTTP 状态码、异常类和日志。Agent 工具调用多了一位参与者：模型。

模型需要根据工具结果决定下一步动作，但它不应该看到 Java 堆栈、数据库表名或下游接口原始报文。于是工程上必须同时满足三类需求：

| 接收者 | 真正需要的信息 |
| --- | --- |
| Agent 编排器 | 错误类型、是否允许重试、是否终止当前运行 |
| 大模型 | 可理解的原因、允许采取的下一步动作、需要补充的字段 |
| 运维与开发人员 | 异常链、工具名、运行标识、调用耗时和追踪信息 |

把同一段异常消息原样发给三方，既不安全，也无法支撑稳定编排。正确做法是把“内部异常”和“对模型公开的工具结果”分开。

## 二、小白先理解：工具失败不只有一种

可以先把工具失败分成四类。

| 类型 | 示例 | 模型可以做什么 | 是否自动重试 |
| --- | --- | --- | --- |
| `INVALID_ARGUMENT` | 缺少退款原因、日期格式错误 | 请求用户补充或修正参数 | 否 |
| `BUSINESS_REJECTED` | 订单已退款、状态不允许取消 | 解释业务原因并停止当前动作 | 否 |
| `TEMPORARY_FAILURE` | 网关超时、依赖服务限流 | 按编排器策略稍后重试 | 有条件 |
| `INTERNAL_ERROR` | 空指针、数据库异常 | 终止自动执行并记录追踪号 | 否 |

这里最重要的边界是：**可重试性由后端确定，不由模型猜测。**

模型擅长理解语言和选择下一步，但它不知道一次超时发生在连接建立前还是业务提交后。对于创建、扣款、发消息等有副作用的工具，贸然重试可能重复执行。即便错误被标记为临时故障，也必须先满足幂等性和重试预算要求。

## 三、适用场景与不适用场景

### 适用场景

- Agent 会连续调用多个内部业务工具；
- 工具存在参数补充、业务拒绝、限流或超时等不同失败路径；
- 失败后需要决定继续、重试、停止或转人工；
- 需要审计模型为什么采取下一步动作；
- Spring AI 工具会把部分错误结果重新交给模型处理。

### 不适用场景

- 单纯的只读聊天接口，没有工具调用；
- 调用方只需要标准 HTTP 错误，不存在 Agent 循环；
- 支付、审批、删除等高风险操作需要人工确认，此时不能用错误协议替代审批机制；
- 未建立幂等控制的写工具，不应仅凭 `retryable=true` 自动重试。

错误协议是编排契约，不是权限系统、事务机制或人工审批的替代品。

## 四、先设计稳定的错误结果

对模型公开的字段应该少而明确。下面的记录类型可以作为工具错误的最小协议：

```java
package com.llcoding.blog.ai.tool;

import java.util.List;

/**
 * Agent 工具执行失败后返回的结构化结果。
 *
 * <p>适用于需要把可控失败交还给模型决策的工具调用场景，核心协作对象是
 * Agent 编排器、工具实现和模型。该对象不承载堆栈、数据库信息或下游原始报文。</p>
 *
 * @param code 稳定的机器可读错误码
 * @param message 面向用户和模型的安全说明
 * @param retryable 编排器是否可以考虑重试
 * @param requiredFields 需要用户补充或修正的字段
 * @param allowedActions 模型下一步可以选择的动作
 * @param traceId 供运维定位内部日志的追踪标识
 */
public record AgentToolError(
    String code,
    String message,
    boolean retryable,
    List<String> requiredFields,
    List<String> allowedActions,
    String traceId
) {
}
```

字段设计有几个刻意的限制：

1. `code` 是稳定契约，不使用异常类名；
2. `message` 只描述安全、可公开的业务事实；
3. `retryable` 由服务端设置；
4. `allowedActions` 限制模型可以采取的后续动作；
5. `traceId` 只用于关联日志，不向模型暴露内部细节。

不要增加 `rawException`、`sql`、`requestBody` 等字段。模型不需要这些信息，泄露它们反而会扩大安全风险和上下文成本。

## 五、在 Spring AI 工具中返回业务错误

以“查询订单”工具为例。参数不完整和越权访问都属于可预期失败，但处理方式不同。

```java
package com.llcoding.blog.ai.tool;

import java.util.List;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.stereotype.Component;

/**
 * 订单查询工具。
 *
 * <p>负责向 Agent 提供当前登录用户有权查看的订单信息，核心协作对象是
 * 订单领域服务和认证上下文。用户身份必须由后端可信上下文提供。</p>
 */
@Component
public class OrderQueryTool {

    private final OrderService orderService;
    private final CurrentUserProvider currentUserProvider;

    /**
     * 创建订单查询工具。
     *
     * @param orderService 订单领域服务
     * @param currentUserProvider 当前登录用户提供者
     */
    public OrderQueryTool(OrderService orderService,
                          CurrentUserProvider currentUserProvider) {
        this.orderService = orderService;
        this.currentUserProvider = currentUserProvider;
    }

    /**
     * 查询当前用户的订单。
     *
     * @param orderNo 订单编号
     * @return 订单数据或结构化工具错误
     */
    @Tool(description = "查询当前登录用户的订单状态")
    public Object queryOrder(String orderNo) {
        if (orderNo == null || orderNo.isBlank()) {
            return new AgentToolError(
                "INVALID_ARGUMENT",
                "缺少订单编号",
                false,
                List.of("orderNo"),
                List.of("ASK_USER"),
                TraceContext.currentTraceId()
            );
        }

        Long currentUserId = currentUserProvider.requiredUserId();
        Order order = orderService.findByOrderNoAndUserId(orderNo, currentUserId);

        if (order == null) {
            // MAIN: 不区分订单不存在和订单不属于当前用户，避免通过工具探测他人订单。
            return new AgentToolError(
                "BUSINESS_REJECTED",
                "未找到可访问的订单",
                false,
                List.of(),
                List.of("EXPLAIN_AND_STOP"),
                TraceContext.currentTraceId()
            );
        }

        return OrderView.from(order);
    }
}
```

示例为了突出错误协议，返回类型使用了 `Object`。真实项目可以使用项目现有的密封接口、统一结果类型或 JSON 多态机制表达成功与失败，关键是让返回结构稳定，而不是照搬某一种类型写法。

业务可预期失败适合返回结构化结果；程序缺陷和未知基础设施异常不应伪装成普通业务结果。

## 六、未知异常要在模型边界外终止

Spring AI 官方文档说明，工具调用失败会传播为 `ToolExecutionException`，并可由 `ToolExecutionExceptionProcessor` 决定：生成一段错误消息交给模型，或者继续抛出异常交给调用方。

对于企业写操作，建议默认让未知异常退出 Agent 循环：

```yaml
spring:
  ai:
    tools:
      throw-exception-on-error: true
```

这样做的原因不是“所有错误都不能恢复”，而是未知异常缺少可靠分类。若把 `NullPointerException`、数据库异常或下游原始报文直接变成文本交给模型，模型可能继续尝试其他工具，也可能把敏感信息写进最终回答。

可预期的参数错误和业务拒绝，应在工具内部转换为前文的结构化结果；可确认的临时故障，则由编排器捕获并应用固定的重试规则。三类路径不要混在一个通用 `catch (Exception)` 中。

## 七、编排器如何消费错误协议

模型可以阅读错误说明，但真正的执行控制仍应由 Java 代码负责。

```java
package com.llcoding.blog.ai.orchestration;

/**
 * Agent 工具结果决策器。
 *
 * <p>负责把结构化工具错误映射为确定的编排动作，适用于多步骤 Agent 运行。</p>
 */
public class ToolResultDecisionPolicy {

    /**
     * 根据工具错误选择下一步编排动作。
     *
     * @param error 工具返回的结构化错误
     * @param retryCount 当前步骤已经重试的次数
     * @return 后端允许执行的下一步动作
     */
    public AgentAction decide(AgentToolError error, int retryCount) {
        return switch (error.code()) {
            case "INVALID_ARGUMENT" -> AgentAction.ASK_USER;
            case "BUSINESS_REJECTED" -> AgentAction.STOP_CURRENT_STEP;
            case "TEMPORARY_FAILURE" -> {
                // MAIN: 只有工具明确允许且没有耗尽预算时，编排器才接受重试。
                if (error.retryable() && retryCount < 2) {
                    yield AgentAction.RETRY_LATER;
                }
                yield AgentAction.HANDOFF_TO_HUMAN;
            }
            default -> AgentAction.TERMINATE_RUN;
        };
    }
}
```

这里没有给未知错误提供“尽量继续”的默认值。错误码不在协议中，说明生产者和消费者的契约已经不一致，应尽早终止并报警。

建议在系统提示中再补充一层语言约束：

```text
工具返回错误时，只能执行 allowedActions 中声明的动作。
retryable=false 时不得重复调用相同工具。
不得向用户展示 traceId，也不得猜测未返回的内部失败原因。
```

提示词只能帮助模型理解协议，强制规则仍必须落在编排器代码中。

## 八、MCP 工具错误与业务错误的边界

MCP 工具规范区分两种错误：

- **协议错误**：例如工具不存在、参数不符合协议、服务器错误，通过 JSON-RPC error 返回；
- **工具执行错误**：例如 API 调用失败、输入数据不合法、业务逻辑拒绝，在工具结果中用 `isError: true` 表达。

这个区分很有价值。协议层连目标工具都没有正确执行时，不应伪装成业务拒绝；工具已经被正确调用、但业务无法完成时，才返回可供模型理解的执行错误。

无论使用 Spring AI 本地工具还是 MCP 远程工具，都建议把内部错误映射到同一套领域错误码。不要让模型同时学习 Java 异常名、HTTP 状态码、JSON-RPC 错误码和各下游系统的私有报文。

## 九、重试不是模型说了算

错误协议中即使存在 `retryable=true`，也不代表立刻重试。至少还要检查：

1. 工具是否只读，或者写操作是否具备可靠幂等键；
2. 当前 Agent 运行是否还有重试次数和时间预算；
3. 错误是否明确发生在业务提交之前；
4. 是否需要指数退避或尊重下游返回的等待时间；
5. 用户是否已经取消任务；
6. 重试会不会绕过审批或二次确认。

例如创建退款申请时发生读取超时，后端无法确认支付系统是否已经受理。此时不能简单返回 `TEMPORARY_FAILURE` 让模型重试，而应先用业务幂等键查询原请求状态，或者转人工核对。

## 十、常见坑

### 1. 把异常消息直接发给模型

异常消息可能包含 SQL、主机名、文件路径和第三方响应。应记录在受控日志中，对模型只返回经过设计的安全字段。

### 2. 所有失败都标记为可重试

参数错误和业务拒绝不会因为多试几次而消失。盲目重试只会增加成本、延迟和下游压力。

### 3. 让模型根据文案猜错误类型

“暂时无法处理”既可能是限流，也可能是业务状态不允许。程序应该读取稳定错误码，不能依赖自然语言关键词。

### 4. 用 HTTP 状态码代替领域错误码

同一个 `409` 可能表示订单已退款、版本冲突或幂等键冲突。状态码适合传输层，Agent 仍需要稳定的业务语义。

### 5. 捕获所有异常后返回友好文案

这会把程序缺陷伪装成可控失败，监控看不到真实故障，模型还可能继续执行。未知异常应中断运行并保留完整异常链。

### 6. 把追踪号展示给最终用户

追踪号用于关联内部日志。除非客服流程明确要求，否则模型不应主动展示，更不能把它当成业务凭证。

## 十一、实践建议

1. 从三到五个稳定错误码开始，不要一开始设计几十种细分类别；
2. 为每个错误码定义唯一责任方、允许动作和重试策略；
3. 参数校验、权限校验和业务状态校验在工具执行前完成；
4. 可预期失败返回结构化结果，未知异常抛给编排器；
5. 日志记录 `runId`、工具名、错误码、耗时和 `traceId`，但不要记录完整 Prompt 和敏感参数；
6. 写操作只有在幂等和审批边界明确后才允许自动重试；
7. 用固定测试用例验证模型不会绕过 `allowedActions`，同时验证后端会阻止越界动作；
8. 版本升级时核对 Spring AI 的异常处理配置与 MCP 规范版本，不把本文示例当成永久不变的 API 契约。

## 十二、建议补齐的测试

| 测试场景 | 预期结果 |
| --- | --- |
| 缺少必填参数 | 返回 `INVALID_ARGUMENT`，只允许询问用户 |
| 订单不属于当前用户 | 返回统一业务拒绝，不泄露订单是否存在 |
| 下游明确返回限流 | 在预算内延迟重试，不让模型立即循环调用 |
| 写操作结果未知 | 不自动重试，进入状态核对或人工接管 |
| 工具抛出未知异常 | Agent 运行终止，日志保留异常链 |
| 模型请求协议外动作 | 编排器拒绝执行 |
| 错误结果包含内部字段 | 序列化或契约测试失败 |

## 总结

Agent 工具错误协议的目标，不是把异常包装得更“友好”，而是让失败后的控制权保持在后端。

一套实用的边界是：

- 参数错误告诉模型需要补什么，但不自动重试；
- 业务拒绝解释可公开原因，并停止当前动作；
- 临时故障只有在服务端确认、预算允许且工具幂等时才重试；
- 未知异常退出 Agent 循环，通过追踪号交给开发和运维定位；
- 模型只在 `allowedActions` 范围内提供语言理解与下一步建议。

先把错误分类、结构化结果、编排策略和日志追踪打通，再让 Agent 执行更长的工作流。否则工具越多，失败路径只会越难控制。

## 参考资料

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Model Context Protocol Specification：Tools](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)
