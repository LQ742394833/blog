---
title: Spring AI Tool Calling 结果契约入门：别把内部异常原样喂给模型
description: 面向 Java 与 Spring Boot 初学者，讲清 Spring AI 工具结果转换、业务错误边界、returnDirect 和可观测性设计。
date: 2026-10-17
tags:
  - Spring AI
  - Tool Calling
  - AI Agent
  - Spring Boot
  - 可观测性
category: 工具调用与执行边界
domain: tool-calling-execution
level: L2-实战
articleType: practice
---

# Spring AI Tool Calling 结果契约入门：别把内部异常原样喂给模型

第一次给 Spring AI 接工具时，很多人会把 Java 方法的返回值直接交给模型：查询成功就返回一个实体，失败就抛出异常。Demo 可以跑，但生产环境很快会遇到三个问题：返回对象暴露了内部字段，异常消息泄漏了数据库细节，模型收到一段无法稳定理解的文本后开始盲目重试。

更稳妥的做法是把工具当成一个有契约的系统边界：工具内部负责业务执行，结果转换器负责把结果变成模型能理解的稳定文本，异常处理器负责决定哪些失败可以交给模型恢复，哪些失败必须交给调用方处理。

本文以 Spring AI 2.0.x 的 Tool Calling 文档为依据，使用 Java / Spring Boot 示例说明这条边界如何落地。具体 API 以项目实际引入的 Spring AI 版本为准，升级前应重新核对官方变更说明。

## 一、先理解工具调用到底发生了什么

Tool Calling 不是模型直接访问数据库或 HTTP 服务。一次调用通常是下面的闭环：

1. 应用把工具名称、描述和参数 Schema 发给模型。
2. 模型返回“请调用某个工具及其参数”的请求。
3. Spring AI 在应用进程内找到对应的 `ToolCallback` 并执行 Java 方法。
4. 应用把工具结果转换成字符串，再发回模型。
5. 模型根据结果继续回答，或者决定是否调用下一个工具。

因此，工具返回值不是普通 Controller 的 JSON 响应。它首先是“下一轮模型上下文”的一部分。对用户接口友好的字段，不一定是对模型有用的字段；对开发者有用的堆栈信息，更不应该无加工地进入模型上下文。

## 二、结果转换器解决什么问题

Spring AI 使用 `ToolCallResultConverter` 把工具结果转换为模型需要的 `String`。默认转换器使用 Jackson 序列化结果。这个默认行为适合简单 DTO，但并不代表任何对象都适合直接返回。

例如，下面的对象可能包含数据库主键、内部状态、审计字段和供应商错误码：

```java
public record OrderQueryResult(
        Long id,
        String status,
        String internalRiskCode,
        String operatorRemark) {
}
```

如果这些字段没有业务价值，却被放进模型上下文，就会增加 Token 消耗和敏感信息暴露面。更好的做法是定义面向模型的结果 DTO：

```java
public record OrderToolResult(
        boolean found,
        String orderNumber,
        String status,
        String message) {
}
```

这里的重点不是“把所有返回值都改成字符串”，而是明确结果契约：成功、未找到、可恢复失败，分别用稳定字段表达。

## 三、一个可落地的 Spring Boot 示例

### 1. 让工具返回稳定的业务结果

```java
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.stereotype.Component;

@Component
public class OrderTools {

    private final OrderQueryService orderQueryService;

    public OrderTools(OrderQueryService orderQueryService) {
        this.orderQueryService = orderQueryService;
    }

    /**
     * 查询订单当前状态。
     *
     * <p>该方法只暴露模型完成订单查询所需的信息，不返回数据库实体或内部错误细节。
     * 订单不存在属于可解释的业务结果，不应伪装成系统异常。</p>
     *
     * @param orderNumber 用户提供的订单号
     * @return 面向模型的稳定工具结果
     */
    @Tool(description = "查询订单状态。仅在用户提供明确订单号时调用；订单不存在时返回未找到结果。")
    public OrderToolResult queryOrder(
            @ToolParam(description = "完整订单号") String orderNumber) {
        OrderSnapshot snapshot = orderQueryService.query(orderNumber);
        if (snapshot == null) {
            return new OrderToolResult(false, orderNumber, null, "未找到该订单");
        }
        return new OrderToolResult(true, snapshot.orderNumber(), snapshot.status(), "查询成功");
    }
}
```

### 2. 需要时再定制结果格式

如果默认 Jackson JSON 已经足够，就优先使用默认转换器。只有当模型需要更短、更稳定的格式时，才定义自定义转换器：

```java
import java.lang.reflect.Type;
import org.springframework.ai.tool.execution.ToolCallResultConverter;

public final class OrderToolResultConverter implements ToolCallResultConverter {

    /**
     * 将订单工具结果压缩为模型容易读取的固定文本格式。
     *
     * @param result 工具方法返回值
     * @param returnType 工具方法声明的返回类型
     * @return 发送给模型的结果文本
     */
    @Override
    public String convert(Object result, Type returnType) {
        OrderToolResult orderResult = (OrderToolResult) result;
        return "found=" + orderResult.found()
                + "; orderNumber=" + orderResult.orderNumber()
                + "; status=" + orderResult.status()
                + "; message=" + orderResult.message();
    }
}
```

然后在工具声明上指定转换器：

```java
@Tool(
        description = "查询订单状态",
        resultConverter = OrderToolResultConverter.class)
public OrderToolResult queryOrder(String orderNumber) {
    // 业务实现略
}
```

自定义格式并不会让模型“更聪明”。它的价值在于减少无关字段、固定语义和控制上下文体积。格式越短，越要保证字段名和取值含义稳定，否则排查问题会更困难。

## 四、异常不能一概而论

Spring AI 的工具异常处理器可以选择两种方向：把错误消息作为工具结果反馈给模型，让模型尝试恢复；或者重新抛出异常，让调用方接管。默认行为会把运行时异常的消息反馈给模型，而检查型异常和 `Error` 会继续向外抛出；也可以通过 `spring.ai.tools.throw-exception-on-error` 改变整体策略。

建议把失败按业务含义分三类：

| 失败类型 | 例子 | 建议处理 |
| --- | --- | --- |
| 可解释业务结果 | 订单不存在、没有符合条件的记录 | 返回稳定 DTO，让模型向用户说明 |
| 可恢复的临时失败 | 下游限流、短暂超时 | 返回明确的“暂不可用”结果，并限制重试 |
| 不应交给模型的系统失败 | 数据库连接串、权限配置错误、内部堆栈 | 抛给调用方，记录日志并告警 |

不要把 `ex.getMessage()` 当成公开协议。异常消息可能包含表名、SQL 片段、文件路径或供应商响应。更安全的方式是建立业务异常到稳定错误码的映射，例如 `ORDER_SERVICE_UNAVAILABLE`，同时把原始异常写入服务端日志。

## 五、什么时候使用 `returnDirect`

默认情况下，工具结果会再次返回模型，由模型组织最终回答；设置 `returnDirect = true` 后，结果可以直接作为调用方收到的结果，跳过额外一轮模型调用。

适合 `returnDirect` 的场景是：工具输出本身就是最终答案，例如只读检索、下载链接生成或已经由业务层渲染好的结构化结果。它不适合需要模型解释、汇总多个来源或检查上下文后再回答的场景。

```java
@Tool(
        description = "返回已经完成权限过滤的知识库检索结果",
        returnDirect = true)
public SearchResult searchKnowledge(String query) {
    return knowledgeService.search(query);
}
```

如果同一轮请求调用了多个工具，只有在相关工具都允许直接返回时，`returnDirect` 才能达到预期。不要把它当成“降低成本”的通用开关；跳过模型也意味着失去模型对结果的整合能力。

## 六、把结果契约接入可观测性

Spring AI 的工具调用观测默认不导出工具参数和结果内容，这是因为它们可能含有敏感数据。开发阶段可以打开 DEBUG 日志定位工具选择和执行链路；生产环境更建议记录结构化元数据：

- 工具名、调用耗时和成功/失败状态；
- 业务错误码，而不是原始异常消息；
- 调用轮次、请求关联 ID 和租户标识；
- 结果大小和 Token 估算，而不是完整结果正文。

只有在已经完成脱敏、访问控制和保留周期设计后，才考虑开启 `spring.ai.tools.observations.include-content`。即使开启，也应优先对字段做白名单，而不是把全部参数和结果写入链路追踪。

## 七、常见坑与排查顺序

### 1. 把实体类当工具结果

实体类通常服务数据库映射，不服务模型沟通。先定义面向工具的 DTO，再决定是否需要自定义转换器。

### 2. 用异常表示“查不到数据”

未找到通常是业务分支，不是系统崩溃。用 `found=false` 等稳定字段表达，避免模型把正常情况理解成故障。

### 3. 只改提示词，不改结果协议

提示词可以解释字段，但不能替代代码层的稳定契约。模型可能忽略提示词，结果转换器和错误边界才是应用真正控制的地方。

### 4. 为了“方便调试”记录完整结果

工具结果可能包含个人信息、内部编号和下游响应。生产日志与 Trace 默认只记录摘要，调试数据应使用受控、短期、脱敏的采样机制。

### 5. 忽略版本差异

Spring AI 2.0 将工具调用循环作为 `ChatClient` Advisor 链中的可组合组件；1.x 与 2.x 的工具执行路径存在差异。升级时必须按当前版本文档核对 `ToolCallingAdvisor`、异常处理和限额配置，不要照搬旧示例。

## 八、实践建议：先写契约，再写工具

可以用下面的顺序设计一个工具：

1. 先写模型需要知道的最少结果字段。
2. 区分成功、业务未命中、可恢复失败和系统失败。
3. 为每类失败定义稳定的消息或错误码。
4. 再实现 Java 方法和数据访问逻辑。
5. 最后决定是否需要自定义 `ToolCallResultConverter`、`returnDirect` 和内容观测。

这套顺序和传统接口设计很像：先确定边界协议，再实现内部细节。对 Agent 来说，工具结果就是它下一步决策的输入，结果契约不稳定，整个循环就不稳定。

## 总结

Spring AI 的 Tool Calling 解决了工具发现、执行和循环编排，但业务应用仍然要自己定义“什么结果可以交给模型”。默认 Jackson 转换器适合简单 DTO；复杂场景应使用面向模型的结果对象或自定义 `ToolCallResultConverter`。业务未命中应作为稳定结果表达，系统故障要与模型可恢复错误隔离，生产观测则优先记录脱敏元数据。

记住一句话：工具方法的返回值是 Java 世界的结果，结果契约才是模型世界的输入。

## 参考资料

- [Spring AI 2.0 Tool Calling 官方参考](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI ToolCallingAdvisor 官方参考](https://docs.spring.io/spring-ai/reference/api/tools/tool-calling-advisor.html)
- [Spring AI Observability 官方参考](https://docs.spring.io/spring-ai/reference/observability/)
- [Spring AI 2.0 升级说明](https://docs.spring.io/spring-ai/reference/upgrade-notes.html)
