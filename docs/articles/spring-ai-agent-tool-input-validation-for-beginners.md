---
title: Spring AI Agent 工具参数校验入门：别把 JSON Schema 当成业务规则
description: 面向 Java 与 Spring Boot 初学者，讲清 Agent 工具参数的结构约束、Bean Validation 与业务校验边界，避免模型生成的参数直接进入核心业务。
date: 2026-07-29
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - Bean Validation
category: 工具调用与执行边界
domain: tool-calling-execution
level: L2-实战
articleType: practice
---

# Spring AI Agent 工具参数校验入门：别把 JSON Schema 当成业务规则

Tool Calling 跑通以后，很多团队会产生一个危险错觉：既然模型返回的工具参数符合 JSON Schema，就可以直接调用订单、库存或工单服务。

但 JSON Schema 主要回答的是“参数长什么样”，无法独立回答“这个用户能不能这样操作”“订单当前状态是否允许修改”“数量是否超过可用库存”。模型生成的参数即使语法完全正确，也仍然是不可信输入。

本文以“AI 售后助手申请退款”为例，拆清三层校验：**结构校验、Bean Validation 入参校验、领域业务校验**。目标不是在工具方法里堆满判空，而是让每条规则待在正确的责任层中。

## 背景：合法 JSON 不等于合法操作

假设用户对售后 Agent 说：

```text
订单 SO20260729001 的耳机坏了，帮我退款 399 元。
```

模型可能生成下面的工具调用：

```json
{
  "orderNo": "SO20260729001",
  "refundAmount": 399.00,
  "reason": "商品质量问题"
}
```

从数据结构看，它没有问题；从业务角度看，却至少还要确认：

- 订单是否属于当前用户与当前租户；
- 订单是否已经支付，是否处于可退款状态；
- 退款金额是否大于零，且不超过剩余可退金额；
- 退款原因是否符合数据库字段长度；
- 当前操作是否需要人工审批。

这些信息有的来自用户表达，有的来自登录态，有的只能从数据库当前状态得出。不能因为参数由模型生成，就省略普通 Web 接口本来应该具备的校验。

## 核心概念：把三层约束分开

可以把工具调用理解成另一种入站接口：请求方不是浏览器，而是大模型。

| 层次 | 解决的问题 | 典型规则 | 负责位置 |
| --- | --- | --- | --- |
| 工具输入模式 | 参数的名称、类型和基本结构 | `orderNo` 是字符串，`refundAmount` 是数字 | 工具定义与模型提供方 |
| Bean Validation | 单个请求自身是否完整、格式是否合理 | 非空、长度、金额大于零 | 工具入口 DTO |
| 领域业务校验 | 当前用户在当前业务状态下能否执行 | 订单归属、状态、剩余可退金额、审批规则 | 应用服务或领域服务 |

这里最重要的边界是：**输入模式可以减少模型生成格式错误，但不能替代应用侧校验。**

Spring AI 官方文档说明，应用会把工具定义和输入模式发送给模型，模型返回工具名称与参数后，框架在应用侧执行工具。正因为最终执行权仍在应用中，Java 服务必须在副作用发生前完成校验和授权。

## 适用场景与不适用场景

### 适合采用分层校验的场景

- Agent 可以创建工单、修改订单、申请退款或调整排期；
- 工具参数由自然语言提取，存在数字、枚举、日期或文本长度约束；
- 同一个工具服务多个租户或权限角色；
- 工具执行结果会产生数据库写入、外部调用或资金影响；
- MCP 服务或远程工具最终会进入企业内部业务系统。

### 不适合交给自主 Agent 的场景

- 资金扣款、库存最终扣减等要求强一致性的核心事务；
- 法务、医疗或高风险审批中必须由责任人作最终决定的步骤；
- 规则完全确定、没有自然语言判断价值的固定流程；
- 无法提供明确授权边界和审计记录的外部工具。

这些场景可以让模型负责信息收集、解释或生成建议，但最终写操作应进入确定性的业务流程或人工审批。

## 工程落地：从 DTO 到领域服务

下面使用 Spring AI 的 `@Tool` 暴露工具，并使用 Jakarta Validation 在应用侧显式校验模型参数。示例假设数据库中的退款原因字段为 `VARCHAR(500)`，提交表单按项目规范向下取整限制为 500 个字符；实际项目必须先核对自己的表结构。

### 第一步：定义工具参数对象

```java
import jakarta.validation.constraints.DecimalMin;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

import java.math.BigDecimal;

/**
 * Agent 退款工具的模型可见参数。
 *
 * <p>该对象只承载允许模型从用户表达中提取的业务字段，
 * 不包含用户标识、租户标识或权限范围等可信上下文。</p>
 */
public class RefundToolRequest {

    /** 订单编号。 */
    @NotBlank(message = "订单编号不能为空")
    @Size(max = 32, message = "订单编号不能超过32个字符")
    private String orderNo;

    /** 本次申请退款的金额。 */
    @NotNull(message = "退款金额不能为空")
    @DecimalMin(value = "0.01", message = "退款金额必须大于0")
    private BigDecimal refundAmount;

    /** 用户说明的退款原因。 */
    @NotBlank(message = "退款原因不能为空")
    @Size(max = 500, message = "退款原因不能超过500个字符")
    private String reason;

    public String getOrderNo() {
        return orderNo;
    }

    public BigDecimal getRefundAmount() {
        return refundAmount;
    }

    public String getReason() {
        return reason;
    }
}
```

这里没有给字段补默认值，也没有把空金额改成零。模型参数违反调用契约时，应明确失败并让上层决定是要求模型修正、转人工，还是结束本次运行。

### 第二步：在工具入口执行 Bean Validation

工具方法不是普通 Controller，请不要假设 Controller 上常见的 `@Valid` 一定会自动覆盖工具执行链。最直接、可验证的做法是在工具入口调用项目已有的 `Validator`。

```java
import jakarta.validation.ConstraintViolation;
import jakarta.validation.Validator;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.stereotype.Component;

import java.util.Set;
import java.util.stream.Collectors;

/**
 * 售后 Agent 可调用的退款工具。
 *
 * <p>负责校验模型可见参数，并把已校验请求交给退款应用服务；
 * 身份、租户和权限信息由后端可信上下文提供。</p>
 */
@Component
public class RefundTools {

    private final Validator validator;
    private final CurrentOperatorProvider currentOperatorProvider;
    private final RefundApplicationService refundApplicationService;

    public RefundTools(Validator validator,
                       CurrentOperatorProvider currentOperatorProvider,
                       RefundApplicationService refundApplicationService) {
        this.validator = validator;
        this.currentOperatorProvider = currentOperatorProvider;
        this.refundApplicationService = refundApplicationService;
    }

    /**
     * 为当前登录用户提交退款申请。
     *
     * @param request 模型根据用户请求生成的退款参数
     * @return 已创建退款申请的编号与状态
     */
    @Tool(description = "为当前登录用户的已支付订单提交退款申请")
    public RefundResult applyRefund(
            @ToolParam(description = "退款申请参数") RefundToolRequest request) {
        Set<ConstraintViolation<RefundToolRequest>> violations = validator.validate(request);
        if (!violations.isEmpty()) {
            String message = violations.stream()
                    .map(ConstraintViolation::getMessage)
                    .sorted()
                    .collect(Collectors.joining("；"));
            throw new IllegalArgumentException("退款工具参数不合法：" + message);
        }

        // MAIN：身份信息只能从后端认证上下文取得，禁止接受模型生成的用户或租户标识。
        CurrentOperator operator = currentOperatorProvider.requiredOperator();
        return refundApplicationService.apply(operator, request);
    }
}
```

将多个校验消息合并，是为了让一次模型修正覆盖所有明确的格式问题，而不是每次只修一个字段。这里仍然直接抛出异常，没有吞掉错误或伪造成功结果。

### 第三步：在应用服务执行领域规则

金额是否超过剩余可退金额，必须查询当前订单状态后才能判断，因此它不属于 DTO 校验。

```java
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 退款申请应用服务。
 *
 * <p>负责订单归属、状态与退款额度校验，并在同一事务中创建退款申请。</p>
 */
@Service
public class RefundApplicationService {

    private final OrderRepository orderRepository;
    private final RefundRepository refundRepository;

    public RefundApplicationService(OrderRepository orderRepository,
                                    RefundRepository refundRepository) {
        this.orderRepository = orderRepository;
        this.refundRepository = refundRepository;
    }

    /**
     * 为当前操作人提交退款申请。
     *
     * @param operator 后端认证体系提供的当前操作人
     * @param request 已通过基础约束校验的退款参数
     * @return 新建退款申请结果
     */
    @Transactional
    public RefundResult apply(CurrentOperator operator, RefundToolRequest request) {
        // MAIN：查询条件必须同时包含租户、用户和订单编号，确保数据隔离在数据库访问阶段生效。
        Order order = orderRepository.findOwnedOrder(
                operator.getTenantId(), operator.getUserId(), request.getOrderNo());

        if (!order.isRefundable()) {
            throw new IllegalStateException("当前订单状态不允许退款");
        }
        if (request.getRefundAmount().compareTo(order.getRemainingRefundableAmount()) > 0) {
            throw new IllegalArgumentException("退款金额不能超过剩余可退金额");
        }

        Refund refund = Refund.create(
                order.getId(), request.getRefundAmount(), request.getReason(), operator.getUserId());
        refundRepository.save(refund);
        return new RefundResult(refund.getRefundNo(), refund.getStatus());
    }
}
```

生产代码中应让异常类型与项目现有异常体系一致。示例使用 JDK 异常只是为了突出边界：参数不合法和业务状态不允许都必须明确暴露，不能返回默认退款结果。

## 模型修正与业务拒绝要区别处理

Agent 收到工具异常后，不应对所有错误都无脑重试。

| 错误类型 | 示例 | 推荐处理 |
| --- | --- | --- |
| 可修正的参数错误 | 原因过长、金额格式错误 | 最多允许有限次数重新生成参数 |
| 缺少用户信息 | 用户没有说明订单号 | 询问用户，不要猜测 |
| 业务状态拒绝 | 订单已退款、超过可退金额 | 向用户解释并结束，不要重复调用 |
| 权限拒绝 | 订单不属于当前用户 | 终止工具链并记录安全审计 |
| 系统故障 | 数据库不可用、下游超时 | 按工具副作用和幂等能力决定是否重试 |

如果把“订单状态不允许退款”也交给模型反复修正，模型只会用不同参数重复撞同一条业务规则，增加成本并污染审计日志。

## 工具结果同样需要控制

输入校验只守住了一半边界。工具返回值通常还会进入模型上下文，因此还要检查：

- 只返回完成回答所需的字段，不直接返回完整数据库实体；
- 手机号、地址、身份证号等敏感字段在进入模型前脱敏或删除；
- 不把数据库异常堆栈、SQL 或内部服务地址作为工具结果返回；
- 区分“可展示给用户的信息”和“仅供审计的信息”；
- 对远程 MCP 工具的结果按外部不可信数据处理。

OWASP 的 Agentic AI 威胁与缓解指南把输入校验、输出过滤、最小权限和人类监督放在同一套控制体系中。工程上不能只盯着 Prompt，而忽略工具前后的应用边界。

## 常见坑

### 1. 认为 JSON Schema 已经完成全部校验

Schema 能描述类型、必填字段和部分格式约束，但订单归属、权限、库存和状态流转依赖实时业务数据，必须在应用服务中判断。

### 2. 把用户 ID 和租户 ID 放进模型参数

模型不应决定身份。可信上下文应来自 Spring Security、网关令牌或服务端会话，再在工具执行阶段与业务参数汇合。

### 3. 在工具方法里复制一套业务规则

退款规则同时被 Controller、定时任务和 Agent 使用时，应复用同一个应用服务。否则不同入口很快会出现规则漂移。

### 4. 捕获校验异常后返回“操作成功”

这会让模型和用户得到虚假状态。校验失败必须明确进入失败、补充信息或人工处理分支。

### 5. 对所有异常自动重试

权限拒绝和业务状态拒绝不会因为重试而消失。只有明确可恢复、且副作用可控的失败才适合有限重试。

### 6. 输入长度凭经验填写

DTO 的 `@Size` 应以最终落库字段长度为准。前端提交表单若也提供同一字段，还要配置对应的最大长度和实时剩余字数；检索表单只需限制长度。

## 实践建议

1. 把每个工具当成公开接口审查：参数、身份、权限、业务规则和返回字段都要有明确边界。
2. 模型可见参数只放自然语言中需要提取的业务信息，身份与权限始终走可信上下文。
3. 使用 Bean Validation 管理请求自身约束，使用应用服务管理需要查库的领域规则。
4. 为参数修正设置最大次数，并把终止原因记录到 Agent Trace。
5. 写工具测试时至少覆盖合法参数、字段超长、越权订单、不可退款状态和超额退款。
6. 对有副作用的工具增加审批、幂等键和审计记录；校验通过不代表可以绕过这些控制。
7. 工具返回 DTO 要最小化，不要为了方便直接把 Entity 或下游完整响应交给模型。

## 总结

Agent 工具参数不是“模型已经理解好的业务对象”，而是一份由概率系统生成的外部输入。

稳定的工具调用链应当分三步守住边界：输入模式约束结构，Bean Validation 检查参数自身，应用服务依据可信身份和实时数据执行领域规则。这样既不会把所有判断都塞进工具方法，也不会把业务安全寄托在模型是否听话上。

当一个工具真的会改变业务状态时，判断标准很简单：即使调用者不是 AI，而是一个不可信的外部客户端，这个入口是否仍然安全。如果答案是否定的，就还没有达到可上线标准。

## 参考资料

- [Spring AI 官方文档：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Jakarta Bean Validation 3.1 规范](https://jakarta.ee/specifications/bean-validation/3.1/jakarta-validation-spec-3.1)
- [OWASP：Agentic AI Threats and Mitigations](https://genai.owasp.org/resource/agentic-ai-threats-and-mitigations/)
