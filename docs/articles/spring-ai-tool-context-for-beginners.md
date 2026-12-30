---
title: Spring AI ToolContext 入门：别让模型决定租户、用户与权限边界
description: 面向 Java 与 Spring Boot 初学者，讲清如何用 Spring AI ToolContext 把可信身份信息传给工具，并避免模型参数越权。
date: 2026-07-29
tags:
  - Spring AI
  - ToolContext
  - Tool Calling
  - Spring Security
  - AI 安全
category: 工具调用与执行边界
domain: tool-calling-execution
level: L1-入门
articleType: guide
---

# Spring AI ToolContext 入门：别让模型决定租户、用户与权限边界

Tool Calling 跑通以后，很多 Java 团队会自然地写出这样的工具：

```java
@Tool(description = "查询订单")
public OrderDetail queryOrder(String orderNo, String tenantId, Long userId) {
    return orderService.query(orderNo, tenantId, userId);
}
```

它看起来参数完整，实际上埋着一个严重问题：`tenantId` 和 `userId` 会作为工具参数交给模型生成。模型可能填错，也可能被用户通过提示注入诱导，尝试查询另一个租户的数据。

订单号是模型可以从用户问题中提取的**业务参数**，当前租户、登录用户和授权范围却是后端认证体系确定的**可信上下文**。这两类数据不能走同一条通道。

Spring AI 的 `ToolContext` 就是为这个边界准备的。它允许应用在调用模型时附带上下文，并在工具执行时读取；根据当前 Spring AI 官方文档，放入 `ToolContext` 的数据不会发送给 AI 模型。

本文会从 Spring Boot 开发者熟悉的鉴权与数据隔离视角，讲清楚它解决什么问题、怎么落地，以及它不能替你解决什么问题。

## 背景：工具参数并不都属于模型

假设你在做一个企业订单助手，用户可以问：

```text
帮我查询订单 SO20260729001 的发货状态。
```

一次工具调用至少涉及三类信息：

| 信息 | 来源 | 是否适合交给模型生成 |
| --- | --- | --- |
| 订单号 | 用户自然语言 | 适合，模型负责提取 |
| 当前用户 ID | 登录态或令牌 | 不适合，必须由后端提供 |
| 当前租户 ID | 认证与租户上下文 | 不适合，必须由后端提供 |

如果把三者都写进 `@Tool` 的普通业务参数，工具定义和参数模式会告诉模型：“你可以填写这些字段。”这等于把身份边界变成了概率问题。

真正稳妥的职责划分应该是：

```text
用户问题 -> 模型提取订单号
登录态   -> 后端取得用户与租户
两者在工具执行阶段汇合
```

模型负责理解自然语言，Spring Security 负责认证，业务服务负责授权和数据隔离。`ToolContext` 只是把后端已经掌握的可信信息带到工具执行阶段。

## 核心概念：ToolContext 是工具执行上下文

Spring AI 的工具调用大致经过以下步骤：

1. 应用把工具名称、描述和业务参数结构提供给模型。
2. 模型判断是否调用工具，并生成业务参数。
3. Spring AI 在应用进程内执行对应工具方法。
4. 工具读取业务参数，同时读取应用提供的 `ToolContext`。
5. 工具结果通常会回传给模型，由模型组织最终回答。

例如，工具只让模型填写订单号：

```java
@Tool(description = "根据订单编号查询当前用户有权查看的订单")
public OrderDetail queryOrder(String orderNo, ToolContext toolContext) {
    String tenantId = (String) toolContext.getContext().get("tenantId");
    Long userId = (Long) toolContext.getContext().get("userId");
    return orderService.queryAuthorizedOrder(orderNo, tenantId, userId);
}
```

调用模型时，应用再附带可信上下文：

```java
chatClient.prompt()
    .user(question)
    .tools(orderTools)
    .toolContext(Map.of(
        "tenantId", tenantId,
        "userId", userId
    ))
    .call()
    .content();
```

这里最重要的不是少传了两个模型参数，而是重新建立了信任边界：

- `orderNo` 由模型产生，必须按不可信输入处理；
- `tenantId` 和 `userId` 由应用产生，模型看不到也改不了；
- 最终是否能读取订单，仍由确定性的业务权限代码判断。

## ToolContext、Prompt 和普通方法参数的区别

初学者容易把三者混在一起，可以用下面这张表区分：

| 通道 | 模型是否可见 | 适合承载什么 | 典型数据 |
| --- | --- | --- | --- |
| Prompt | 可见 | 任务说明和对话内容 | 用户问题、回答规则 |
| 工具普通参数 | 可见且由模型生成 | 完成工具动作所需的业务输入 | 订单号、日期范围、搜索关键词 |
| ToolContext | 官方文档说明不会发送给模型 | 应用侧执行上下文 | 用户 ID、租户 ID、追踪 ID、授权范围 |

不要因为系统提示词里写了“当前租户是 A”，就认为租户隔离已经完成。Prompt 是给模型理解任务的，不是安全边界。

## 适用场景

`ToolContext` 特别适合下面几类数据：

- 当前登录用户、组织和租户标识；
- 已经由后端确定的数据权限范围；
- 请求追踪 ID、审计批次号等可观测性信息；
- 当前语言、时区等请求级偏好；
- 工具执行所需、但不希望进入模型上下文的数据。

典型业务包括：

- 多租户订单或工单查询；
- 企业知识库按部门做数据隔离；
- AI 助手代表当前用户调用内部只读接口；
- 工具调用日志关联一次 HTTP 请求；
- 同一工具根据当前组织使用不同数据源或业务范围。

## 不适用场景

`ToolContext` 不是一个万能安全容器，下面这些需求不能只靠它解决。

### 1. 不能替代业务授权

上下文里有 `userId`，不代表该用户一定能查看这张订单。Service 或数据访问层仍要执行权限判断。

### 2. 不适合承载大对象

不要把完整用户对象、数据库连接、文件内容或大批量权限明细塞进上下文。更合理的做法是传递稳定标识，再由工具调用现有服务取得必要数据。

### 3. 不能自动保护工具结果

`ToolContext` 本身不发给模型，不代表工具返回值也不会发给模型。默认情况下，工具结果通常还会进入后续模型调用，因此返回结果仍要做最小字段选择和敏感信息控制。

### 4. 不适合传递模型本来就需要理解的业务参数

如果模型需要根据日期范围选择查询方式，日期范围就应该是普通工具参数，而不是藏进 `ToolContext`。否则工具定义不能准确表达能力。

## 工程落地：多租户订单查询

下面用一个完整但克制的示例串起 Controller、认证信息、ChatClient 和工具。示例假设项目已经通过 Spring Security 完成认证。

### 第一步：定义受控的工具

```java
package com.llcoding.blog.ai.tool;

import org.springframework.ai.tool.ToolContext;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.stereotype.Component;

/**
 * 订单查询工具。
 *
 * <p>该工具供模型按订单编号发起只读查询，用户与租户信息由应用侧上下文提供，
 * 核心协作对象是订单业务服务。</p>
 */
@Component
public class OrderTools {

    private final OrderQueryService orderQueryService;

    /**
     * 创建订单查询工具。
     *
     * @param orderQueryService 订单查询服务
     */
    public OrderTools(OrderQueryService orderQueryService) {
        this.orderQueryService = orderQueryService;
    }

    /**
     * 查询当前用户有权查看的订单。
     *
     * @param orderNo 由模型从用户问题中提取的订单编号
     * @param toolContext 应用侧提供的可信工具上下文
     * @return 已通过租户和用户权限校验的订单详情
     */
    @Tool(description = "根据订单编号查询当前用户有权查看的订单详情")
    public OrderDetail queryOrder(String orderNo, ToolContext toolContext) {
        String tenantId = (String) toolContext.getContext().get("tenantId");
        Long userId = (Long) toolContext.getContext().get("userId");

        // MAIN: 数据隔离必须使用应用侧身份，不能使用模型生成的租户或用户参数。
        return orderQueryService.queryAuthorizedOrder(orderNo, tenantId, userId);
    }
}
```

这里没有为缺失上下文返回默认租户，也没有吞掉类型错误。调用链如果没有提供业务前提要求的身份信息，就应该尽早失败并修正集成问题。

### 第二步：在业务服务中执行权限约束

```java
package com.llcoding.blog.ai.service;

import org.springframework.stereotype.Service;

/**
 * 订单只读查询服务。
 *
 * <p>负责根据当前租户和用户权限读取订单，确保 AI 工具与普通业务接口遵循同一套数据隔离规则。</p>
 */
@Service
public class OrderQueryService {

    private final OrderRepository orderRepository;

    /**
     * 创建订单查询服务。
     *
     * @param orderRepository 订单数据仓库
     */
    public OrderQueryService(OrderRepository orderRepository) {
        this.orderRepository = orderRepository;
    }

    /**
     * 查询当前用户有权访问的订单。
     *
     * @param orderNo 订单编号
     * @param tenantId 当前租户标识
     * @param userId 当前用户标识
     * @return 授权范围内的订单详情
     * @throws IllegalArgumentException 订单不存在或当前用户无权访问时抛出
     */
    public OrderDetail queryAuthorizedOrder(String orderNo, String tenantId, Long userId) {
        return orderRepository.findAuthorizedOrder(orderNo, tenantId, userId)
            .orElseThrow(() -> new IllegalArgumentException("订单不存在或无权访问"));
    }
}
```

查询条件应该在数据库或领域服务层真正带上租户与用户范围，而不是查出整条记录后只靠模型决定是否展示。

### 第三步：从认证体系取得可信身份

```java
package com.llcoding.blog.ai.service;

import java.util.Map;
import com.llcoding.blog.ai.tool.OrderTools;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.stereotype.Service;

/**
 * 订单智能助手服务。
 *
 * <p>负责组织模型请求，并把认证体系确定的用户和租户信息传递给订单工具。</p>
 */
@Service
public class OrderAssistantService {

    private final ChatClient chatClient;
    private final OrderTools orderTools;

    /**
     * 创建订单智能助手。
     *
     * @param chatClientBuilder Spring AI 客户端构造器
     * @param orderTools 订单查询工具
     */
    public OrderAssistantService(ChatClient.Builder chatClientBuilder, OrderTools orderTools) {
        this.chatClient = chatClientBuilder.build();
        this.orderTools = orderTools;
    }

    /**
     * 回答当前用户的订单问题。
     *
     * @param question 用户问题
     * @param loginUser 已通过 Spring Security 认证的当前用户
     * @return 模型结合授权订单数据生成的回答
     */
    public String answer(String question, LoginUser loginUser) {
        return chatClient.prompt()
            .system("你是订单查询助手。只能依据工具返回的订单数据回答，不得猜测订单状态。")
            .user(question)
            .tools(orderTools)
            .toolContext(Map.of(
                "tenantId", loginUser.tenantId(),
                "userId", loginUser.userId()
            ))
            .call()
            .content();
    }
}
```

真实项目中，`LoginUser` 可以来自自定义 `UserDetails`、JWT 解析结果或统一登录框架。关键约束只有一个：**它必须来自应用已经验证过的认证上下文，不能来自用户问题或模型输出。**

### 第四步：在接口层传递已认证主体

```java
package com.llcoding.blog.ai.controller;

import com.llcoding.blog.ai.service.OrderAssistantService;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 订单智能助手接口。
 *
 * <p>负责接收用户问题，并把 Spring Security 已认证的登录主体交给应用服务。</p>
 */
@Validated
@RestController
public class OrderAssistantController {

    private final OrderAssistantService orderAssistantService;

    /**
     * 创建订单智能助手接口。
     *
     * @param orderAssistantService 订单智能助手服务
     */
    public OrderAssistantController(OrderAssistantService orderAssistantService) {
        this.orderAssistantService = orderAssistantService;
    }

    /**
     * 查询订单相关问题。
     *
     * @param question 用户输入的问题，最大长度应与实际落库或审计字段保持一致
     * @param loginUser 当前已认证用户
     * @return 订单助手回答
     */
    @GetMapping("/ai/order-assistant")
    public String answer(
        @RequestParam @NotBlank(message = "问题不能为空")
        @Size(max = 1000, message = "问题不能超过1000个字符") String question,
        @AuthenticationPrincipal LoginUser loginUser) {
        return orderAssistantService.answer(question, loginUser);
    }
}
```

示例中的 `1000` 仅表示假设审计表对应字段长度为 `1000`。实际项目必须先核对数据库字段，再保持接口校验与前端输入限制一致。

## 默认上下文与运行时上下文

Spring AI 官方文档还说明：如果默认选项和运行时选项都配置了 `toolContext`，两者会合并，同名键以运行时值为准。

这适合把稳定信息与请求级信息分开：

- 默认上下文：应用名称、固定环境标识；
- 运行时上下文：当前用户、当前租户、追踪 ID。

但不要利用覆盖规则设计复杂的隐式继承。与权限有关的数据应在每次请求中显式提供，避免线程复用、异步执行或代码维护时产生错误假设。

## 常见坑

### 1. 让前端直接提交 tenantId

前端隐藏域不是可信来源。即使再放进 `ToolContext`，它仍然只是用户可篡改输入。租户信息应该从已验证令牌或服务端会话中取得。

### 2. 认为“不发送给模型”等于“不需要安全保护”

上下文仍然在应用内存和工具代码中流转。不要放入密码、访问令牌原文等本来就不该扩散的敏感信息；日志也不要直接打印完整上下文。

### 3. 只在 Prompt 中写权限规则

“只能查询当前租户”是一条业务规则，必须落实到查询条件或权限服务。Prompt 只能帮助模型形成正确行为，不能承担强制授权。

### 4. 工具返回了过多字段

即使查询权限正确，返回完整 Entity 也可能把手机号、内部备注或成本信息送入模型。建议定义专用只读结果对象，仅包含回答当前问题所需字段。

### 5. 用 ThreadLocal 替代显式上下文，却忽略异步边界

传统 Web 项目常用 `ThreadLocal` 保存租户信息，但 AI 调用、工具执行和响应处理可能经过异步或响应式链路。显式 `ToolContext` 更容易看清数据从哪里来，但仍需结合实际执行模型验证上下文传播。

### 6. 把 ToolContext 当成工具间共享状态

它适合携带一次请求的上下文，不适合保存会不断变化的 Agent 状态。多步任务的持久状态应进入明确的状态存储、数据库或检查点机制。

## 实践建议

1. 先把工具参数分成“模型业务参数”和“应用可信上下文”两类。
2. 用户、租户和权限范围从认证体系取得，通过 `ToolContext` 显式传入。
3. 工具内部继续调用已有业务授权服务，不复制一套 AI 专用权限逻辑。
4. 数据库查询直接带上租户和权限条件，让越权数据根本不进入工具结果。
5. 工具返回专用 DTO，只暴露回答所需字段。
6. 对工具名、执行耗时、成功状态和追踪 ID 做审计，但不要记录敏感上下文原文。
7. 用两个租户、同号订单和越权用户编写集成测试，验证隔离条件真正生效。

## 建议补齐的测试

至少覆盖下面四条路径：

| 测试场景 | 预期结果 |
| --- | --- |
| 当前用户查询本租户授权订单 | 正常返回 |
| 当前用户查询其他租户订单 | 业务层拒绝或查不到 |
| 模型生成不存在的订单号 | 明确失败，不编造结果 |
| 调用链遗漏 ToolContext | 尽早暴露集成错误 |

不要只验证模型“是否会调用工具”。企业项目更需要验证的是：即使模型参数错误，数据边界仍然不会被突破。

## 总结

`ToolContext` 解决的是一个很具体、也很关键的问题：**把模型负责生成的业务参数，与应用负责掌握的可信执行上下文分开。**

对于 Spring Boot 团队，可以记住三条主线：

- 订单号、搜索词等自然语言参数可以由模型提取；
- 用户、租户、权限范围必须来自后端认证体系；
- `ToolContext` 负责传递上下文，真正的授权仍由业务代码和查询条件执行。

当工具开始接触企业数据时，先把这个边界立住，再增加更多工具、Agent 和自动化流程，系统会更容易审计、测试和维护。

## 参考资料

- [Spring AI Reference: Tool Calling（含 Tool Context）](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference: Tool Calling Migration Guide](https://docs.spring.io/spring-ai/reference/api/tools-migration.html)
- [Spring Security Reference](https://docs.spring.io/spring-security/reference/)
- [OWASP GenAI Security Project: LLM01 Prompt Injection](https://genai.owasp.org/llmrisk/llm01-prompt-injection/)
