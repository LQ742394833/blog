---
title: AI Agent 运行时能力授权入门：别让一次登录换来整场任务的全权限
description: 用任务级能力授权约束 Agent 可调用的工具、可操作的资源和有效时间，让 Java Agent 的每一步执行都重新经过服务端授权。
date: 2026-08-10
tags:
  - AI Agent
  - LLM
  - Tool Calling
  - Spring AI
  - Spring Security
  - 最小权限
category: 安全、权限与合规治理
domain: security-governance
level: L3-进阶
articleType: deep-dive
---

# AI Agent 运行时能力授权入门：别让一次登录换来整场任务的全权限

用户有权修改订单，不等于 Agent 在接下来的十轮推理中可以修改这个用户能访问的所有订单。

传统 Web 接口常在请求入口完成一次身份认证和角色校验；Agent 却会在一次任务中反复规划、调用多个工具，还可能把外部内容带回上下文。如果只在入口判断“用户已登录”，后续每个工具就容易继承过大的权限。

本文以“Agent 帮客服处理指定订单”为场景，介绍一种适合 Java / Spring Boot 的运行时能力授权方案：服务端为本次任务签发一份范围明确的能力授权，每次工具执行前都校验动作、资源、有效期和使用状态。

## 一、背景与问题：身份正确，动作仍可能越界

假设客服登录系统后发出请求：

> 查询订单 `ORD-1001` 的异常原因，并在符合规则时补发优惠券。

Agent 可能经历下面几轮：

```text
读取订单 -> 查询补偿规则 -> 读取客户信息 -> 发放优惠券 -> 总结结果
```

如果工具层只检查当前用户是否具有 `CUSTOMER_SERVICE` 角色，会留下几个问题：

1. 本次任务只针对 `ORD-1001`，模型却可能尝试操作其他订单。
2. 用户只要求补发优惠券，Agent 不应顺便获得退款、改地址等能力。
3. 任务结束后，旧的 `runId` 不应继续调用写工具。
4. Prompt 注入可能诱导模型调用“当前账号本来有权使用、但本次任务并未授权”的工具。
5. 多轮运行时间过长时，用户角色、订单状态或审批结果可能已经变化。

核心矛盾是：**用户权限描述“这个人通常能做什么”，任务能力描述“这次运行现在能对什么做什么”。** 两者都要满足，不能互相替代。

## 二、核心概念：什么是运行时能力授权

本文所说的能力授权，不要求引入某个特定框架。它可以是一条数据库记录，也可以是服务端签发并验证的短期票据。最小模型至少包含：

| 维度 | 示例 | 解决的问题 |
| --- | --- | --- |
| 主体 | `user-42` | 谁发起了任务 |
| 运行 | `run-8f2a` | 权限属于哪一次 Agent 运行 |
| 动作 | `COUPON_GRANT` | 允许执行什么业务动作 |
| 资源 | `ORDER:ORD-1001` | 允许操作哪个业务对象 |
| 有效期 | `2026-08-10T11:00:00+08:00` | 权限何时失效 |
| 状态 | `ACTIVE / REVOKED / CONSUMED` | 是否已撤销或已使用 |

一次工具调用只有同时满足下列条件才可执行：

```text
用户当前权限允许
AND 本次运行能力允许
AND 目标资源仍处于可操作状态
AND 审批等业务前提仍成立
```

这接近零信任架构中的思想：不要因为请求来自“已经登录的内部用户”就永久信任后续动作，而要围绕资源和当前上下文持续做最小权限判断。

### 它不是把权限字段交给模型

下面这种工具定义是错误方向：

```java
@Tool(description = "为订单发放优惠券")
public CouponResult grantCoupon(String orderId, String operatorId, String role) {
    // 错误：operatorId 和 role 都来自模型生成的参数。
    return couponService.grant(orderId, operatorId, role);
}
```

模型可以选择业务参数，但不能声明自己的身份、角色或授权范围。可信身份和 `runId` 应由服务端运行上下文提供，授权记录应由服务端读取。

## 三、适用场景与不适用场景

### 适合引入运行时能力授权

- Agent 会调用退款、发券、改状态、发消息等有副作用工具。
- 一个用户可访问大量资源，但单次任务只涉及其中少量资源。
- Agent 任务跨多轮、跨队列或持续较长时间。
- 同一套工具服务多个角色、租户或业务流程。
- 权限需要被撤销、过期、审计或限制使用次数。

### 暂时不必建设复杂能力系统

- 纯只读演示，且工具只返回公开、非敏感数据。
- Agent 没有自主工具循环，只调用一个已在接口层严格授权的查询。
- 业务系统现有授权还未完成，应该先补齐基础 RBAC/ABAC，而不是用 Agent 能力票据掩盖底层缺口。

能力授权也不适合替代人工审批。高风险写操作仍可要求审批；审批通过后，再签发范围更小、有效期更短的能力授权供执行器使用。

## 四、工程落地：为单次 Agent 运行签发最小能力

下面用 Spring AI 的 `ToolContext` 传递可信运行标识。Spring AI 官方文档明确区分了模型可见的工具参数与额外上下文；额外上下文不会作为工具参数发送给模型，但它本身并不会自动完成业务授权。

### 1. 定义能力授权对象

```java
/**
 * Agent 单次运行的能力授权。
 *
 * <p>该对象由服务端创建和保存，不允许模型或前端直接构造。</p>
 */
public class AgentCapabilityGrant {

    private String runId;
    private String subjectId;
    private String action;
    private String resourceType;
    private String resourceId;
    private Instant expiresAt;
    private CapabilityStatus status;

    // 省略由 IDE 生成的 getter 和 setter。
}

/** Agent 能力授权的生命周期状态。 */
public enum CapabilityStatus {
    ACTIVE,
    REVOKED,
    CONSUMED
}
```

不要一开始就设计成“任意 JSON 条件表达式”。当前场景只需要动作、资源和时间边界，显式字段更容易校验、查询和审计。

### 2. 在任务创建阶段按场景签发

```java
/**
 * 为客服补偿任务创建最小能力授权。
 *
 * @param runId Agent 运行标识
 * @param subjectId 已认证的用户标识
 * @param orderId 本次任务明确指定的订单号
 * @return 已持久化的能力授权
 */
@Transactional
public AgentCapabilityGrant grantCouponCapability(
        String runId,
        String subjectId,
        String orderId) {

    // MAIN：签发前仍使用现有权限体系确认用户能否处理目标订单。
    orderAuthorizationService.checkCanHandle(subjectId, orderId);

    AgentCapabilityGrant grant = new AgentCapabilityGrant();
    grant.setRunId(runId);
    grant.setSubjectId(subjectId);
    grant.setAction("COUPON_GRANT");
    grant.setResourceType("ORDER");
    grant.setResourceId(orderId);
    grant.setExpiresAt(Instant.now().plus(Duration.ofMinutes(15)));
    grant.setStatus(CapabilityStatus.ACTIVE);
    return capabilityGrantRepository.save(grant);
}
```

这里的 15 分钟只是示例值，不是行业标准。生产系统应根据任务正常耗时、排队延迟和风险等级确定，并监控“正常任务因授权过期失败”的比例。

### 3. 通过 ToolContext 传递可信身份与 runId

```java
/**
 * 启动订单处理 Agent。
 *
 * @param request 用户提交的任务请求
 * @param authentication Spring Security 已认证主体
 * @return Agent 最终回答
 */
public String run(OrderAgentRequest request, Authentication authentication) {
    String runId = UUID.randomUUID().toString();
    String subjectId = authentication.getName();

    grantCouponCapability(runId, subjectId, request.getOrderId());

    return chatClient.prompt()
            .user(request.getQuestion())
            .tools(orderTools)
            .toolContext(Map.of(
                    "runId", runId,
                    "subjectId", subjectId))
            .call()
            .content();
}
```

`subjectId` 必须来自 Spring Security 的已认证主体，不能使用请求体里的同名字段。`runId` 也由服务端生成，前端只可拿它查询任务状态，不可借它扩大授权范围。

### 4. 每次工具执行前重新校验

```java
/**
 * Agent 可调用的订单工具集合。
 */
public class OrderTools {

    private final AgentCapabilityService capabilityService;
    private final CouponService couponService;

    /**
     * 为指定订单发放优惠券。
     *
     * @param orderId 模型根据任务选择的订单号
     * @param amount 优惠券金额
     * @param toolContext 服务端注入的可信运行上下文
     * @return 发放结果
     */
    @Tool(description = "为当前任务授权的订单发放补偿优惠券")
    public CouponResult grantCoupon(
            String orderId,
            BigDecimal amount,
            ToolContext toolContext) {

        String runId = (String) toolContext.getContext().get("runId");
        String subjectId = (String) toolContext.getContext().get("subjectId");

        // MAIN：先校验当前用户权限，再校验本次运行的动作与资源范围。
        capabilityService.checkAndConsume(
                runId,
                subjectId,
                "COUPON_GRANT",
                "ORDER",
                orderId);

        return couponService.grant(orderId, amount, subjectId);
    }
}
```

```java
/**
 * 校验并消费一次性 Agent 能力授权。
 *
 * @param runId Agent 运行标识
 * @param subjectId 当前已认证主体
 * @param action 业务动作
 * @param resourceType 资源类型
 * @param resourceId 资源标识
 */
@Transactional
public void checkAndConsume(
        String runId,
        String subjectId,
        String action,
        String resourceType,
        String resourceId) {

    AgentCapabilityGrant grant = capabilityGrantRepository
            .findActiveGrantForUpdate(runId, subjectId, action, resourceType, resourceId)
            .orElseThrow(() -> new AccessDeniedException("本次 Agent 运行未获得该操作权限"));

    if (!Instant.now().isBefore(grant.getExpiresAt())) {
        throw new AccessDeniedException("本次 Agent 运行的操作权限已过期");
    }

    // MAIN：一次性写能力在同一事务中消费，避免并发工具调用重复使用。
    grant.setStatus(CapabilityStatus.CONSUMED);
    capabilityGrantRepository.save(grant);
}
```

上例中的 `findActiveGrantForUpdate` 表示需要并发控制，不限定必须使用哪一种实现。可以使用数据库行锁，也可以使用带版本号的条件更新。关键是“检查仍有效”和“标记已消费”必须形成原子状态变化。

### 5. 业务状态仍要在真实服务中复核

能力授权只说明“本次运行可以尝试发券”，不说明订单此刻一定符合补偿规则。工具执行前仍要校验：

- 订单属于当前租户且客服仍有处理权限。
- 订单状态仍允许补偿。
- 补偿金额未超过业务上限。
- 同一异常没有重复补偿。
- 必需的审批仍然有效。

这些约束应留在领域服务中。不要把它们全部复制进能力服务，也不要仅写在 Prompt 中。

## 五、和现有安全机制如何分工

| 机制 | 回答的问题 | 不能替代什么 |
| --- | --- | --- |
| Spring Security 认证 | 当前请求是谁 | 任务级资源范围 |
| RBAC / ABAC | 该用户通常能做什么 | 本次 Agent 被委托做什么 |
| ToolContext | 如何把可信上下文送到工具 | 实际授权判断 |
| 人工审批 | 高风险动作是否获得确认 | 每次执行时的权限与状态复核 |
| 能力授权 | 本次运行可对哪些资源执行哪些动作 | 领域业务规则 |
| 审计日志 | 事后能否还原决策与执行事实 | 事前阻止越权 |

Spring Security 官方文档也提醒，方法级授权不是默认自动开启的；是否使用 `@EnableMethodSecurity`、`@PreAuthorize` 或独立授权服务，应按现有项目结构决定。无论采用哪种写法，工具方法都不应绕过业务服务原有授权。

## 六、常见坑

### 1. 给整个会话签发能力

会话可能持续数小时，并混入多个互不相关的任务。能力应该绑定一次 `runId`，而不是笼统绑定 `conversationId`。

### 2. 只限制工具名，不限制资源

允许 `grantCoupon` 并不等于允许它处理任意 `orderId`。动作和资源必须一起校验。

### 3. 把能力记录完整放进 Prompt

模型只需要知道可选择的工具和完成任务所需信息。内部授权主键、主体权限、审批令牌等不应进入 Prompt，也不应由模型原样回传。

### 4. 能力过期后自动续期

静默续期会让有效期失去意义。任务仍需继续时，应重新检查当前用户权限、资源状态与审批条件，再显式签发新能力。

### 5. 只在 Planner 阶段检查

计划合法不代表执行时仍合法。工具调用可能发生在几分钟后，资源状态和用户权限都可能变化，因此授权检查必须靠近真实副作用。

### 6. 一次性能力没有并发控制

模型或执行器可能并行发起两次相同工具调用。只做“先查 ACTIVE，再更新 CONSUMED”而没有锁或条件更新，会产生重复写入。

### 7. 拒绝后让模型无限换参数重试

授权失败是确定性拒绝，不是临时网络错误。编排器应把它记录为明确终止原因，或进入重新审批流程，而不是让模型不断改写参数碰运气。

## 七、实践建议

1. 先盘点所有有副作用工具，标明动作、资源类型、风险级别和现有授权入口。
2. 第一阶段只给最高风险的两三个工具增加任务级能力，不要一次改造全部工具。
3. 默认让能力绑定 `runId`、主体、动作和资源；确有批量业务依据时才使用资源集合或查询条件。
4. 写能力优先采用短有效期和一次性消费；只读能力可根据敏感度允许有限次数使用。
5. 授权拒绝要记录 `runId`、动作、资源摘要和拒绝原因，但不要记录密钥、完整 Prompt 或敏感业务内容。
6. 用集成测试覆盖跨资源调用、过期授权、撤销授权、重复消费和并发消费。
7. 将能力校验放在工具边界，领域授权和业务规则继续由原有服务负责。

一个最小测试矩阵可以是：

| 场景 | 预期结果 |
| --- | --- |
| 相同 `runId`、动作和订单 | 允许一次执行 |
| 相同 `runId`，订单号不同 | 拒绝 |
| 相同订单，动作不同 | 拒绝 |
| 能力已过期或撤销 | 拒绝 |
| 能力已经消费 | 拒绝 |
| 用户基础权限被收回 | 即使能力仍有效也拒绝 |

## 八、总结

Agent 安全不能停留在“用户已经登录”和“Prompt 告诉模型不要越权”。多轮工具调用把一次用户请求扩展成了连续的执行过程，每一步都可能面对不同的动作、资源和业务状态。

运行时能力授权的价值，是把授权范围从宽泛角色收缩为一句可执行的约束：

> 这个主体，只能在这次运行、这个时间窗口内，对这个资源执行这个动作。

它应与现有认证授权、ToolContext、人工审批、领域规则和审计日志协作，而不是另起一套万能安全系统。对 Java 团队来说，先从一个高风险写工具、一个任务级能力表和一次原子消费校验开始，就能显著缩小 Agent 越权执行的影响范围。

## 参考资料

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring Security Reference：Method Security](https://docs.spring.io/spring-security/reference/servlet/authorization/method-security.html)
- [OWASP：Top 10 for Agentic Applications for 2026](https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026/)
- [NIST SP 800-207：Zero Trust Architecture](https://csrc.nist.gov/pubs/sp/800/207/final)
