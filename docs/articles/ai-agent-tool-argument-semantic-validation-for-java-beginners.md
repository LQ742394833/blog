---
title: AI Agent 工具参数语义校验入门：JSON Schema 通过了，也不代表业务请求可以执行
description: 面向 Java 与 Spring Boot 开发者，讲清工具参数从 JSON Schema、Bean Validation 到领域规则的三层校验边界。
date: 2026-11-17
tags:
  - AI Agent
  - Tool Calling
  - Spring AI
  - Spring Boot
  - JSON Schema
  - Bean Validation
category: 工具调用与执行边界
domain: tool-calling-execution
level: L3-进阶
articleType: deep-dive
---

# AI Agent 工具参数语义校验入门：JSON Schema 通过了，也不代表业务请求可以执行

模型生成了一次工具调用：商品编号不为空、数量是整数、日期格式也正确。这样的参数能直接交给业务系统执行吗？

不能。**JSON Schema 通过，只能说明参数在结构上看起来合格；它不能证明当前用户有权限、库存仍然充足、订单处于可操作状态，也不能保证模型没有把租户标识编造出来。**

本文面向有 Java / Spring Boot 基础、刚接触 Tool Calling 的读者，用“预留商品库存”说明一条可落地的三层校验链：

1. JSON Schema 帮助模型生成结构正确的参数；
2. Bean Validation 校验 Java 对象自身的约束；
3. 领域服务在真实执行边界判断权限、实时状态、并发和幂等。

示例基于 Spring AI 2.0.x 官方文档中的稳定能力，不依赖预览 API。不同模型供应商对 JSON Schema 的支持范围可能不同，接入时仍要以供应商文档和实际测试为准。

## 一、背景：参数“合法”为什么还会产生事故

假设电商客服 Agent 可以调用 `reserveInventory` 工具：

```json
{
  "productId": "SKU-1001",
  "quantity": 3,
  "warehouseCode": "SH-01"
}
```

从格式看，这次调用没有问题：

- `productId` 是字符串；
- `quantity` 是正整数；
- `warehouseCode` 属于允许的格式。

但真正执行时还需要回答更多问题：

- 当前用户是否有权为这张订单预留库存？
- `SH-01` 是否属于当前租户？
- 商品是否允许在该仓库销售？
- 当前可用库存是否仍然不少于 3？
- 订单是否已取消、已支付或已完成？
- 相同工具调用是否已经执行过？

这些答案不在请求 JSON 内。即使 Schema 能表达复杂条件，也无法凭一份静态参数知道数据库和权限系统的实时状态。

这正是 AI 工具调用与普通表单接口最容易混淆的地方：模型提供的是**待验证的执行意图**，不是已经获得授权的业务命令。

## 二、先理解三种“正确”

### 1. 结构正确

结构正确关注 JSON 本身：字段是否存在、类型是否匹配、数量是否在声明范围内、枚举值是否合法。

JSON Schema 擅长处理这一层。Spring AI 的工具定义包含名称、描述和输入 Schema，框架也可以根据 Java 方法或函数参数生成 Schema，供模型理解如何调用工具。

### 2. 对象正确

对象正确关注反序列化后的 Java 数据：字符串是否为空、嵌套对象是否有效、开始日期是否早于结束日期、两个字段是否满足组合约束。

Jakarta Validation（常说的 Bean Validation）适合这一层。它支持字段、对象、方法参数和跨参数约束，但必须确认校验器确实进入了真实调用链。

### 3. 业务正确

业务正确关注外部事实和状态：权限、租户归属、余额、库存、订单状态、审批结果、数据库版本以及幂等记录。

这一层只能由拥有可信上下文和实时数据的领域服务或下游系统判断。模型、Prompt 和 JSON Schema 都不能替代它。

三层关系可以概括为：

| 校验层 | 典型内容 | 通过后意味着什么 |
| --- | --- | --- |
| JSON Schema | 类型、必填、枚举、长度、数值范围 | 参数形状基本符合工具契约 |
| Bean Validation | DTO 字段、嵌套对象、跨字段约束 | Java 入参自身满足声明规则 |
| 领域服务 | 权限、库存、状态机、并发、幂等 | 当前业务条件下可以尝试执行 |

前一层通过，不代表后一层一定通过。

## 三、适用场景与不适用场景

### 适合采用三层校验

- Agent 能调用创建、修改、支付、退款、发货等有副作用的工具；
- 工具参数来自模型，而不是完全可信的服务间调用；
- 业务存在多租户、资源归属、审批、余额或库存约束；
- 同一工具可能因重试、断线恢复或 Agent 循环而重复执行；
- 需要区分“参数错误”“权限拒绝”和“业务状态冲突”。

### 不要把所有规则都塞进 Schema

以下规则不适合只依赖 JSON Schema：

- 当前登录用户只能操作自己租户的订单；
- 库存扣减后不能小于零；
- 已取消订单不能再次预留库存；
- 超过额度必须有仍然有效的审批；
- 相同幂等键不能产生两次副作用。

它们依赖实时数据、事务或认证上下文。即使把某些值作为参数传给模型，也只会扩大伪造和越权风险。

## 四、第一层：用工具 Schema 约束模型输出

Spring AI 可以根据工具方法参数生成输入 Schema。下面先定义模型可以决定的参数：

```java
/**
 * 库存预留工具参数。
 *
 * <p>只包含用户意图中允许模型选择的字段，不包含用户标识、租户标识、
 * 授权范围和幂等键等服务端可信上下文。</p>
 *
 * @param productId 商品编号
 * @param quantity 预留数量
 * @param warehouseCode 仓库编码
 */
public record ReserveInventoryRequest(
        String productId,
        Integer quantity,
        String warehouseCode) {
}
```

```java
/**
 * Agent 库存工具。
 */
@Component
public class InventoryTools {

    private final InventoryApplicationService inventoryApplicationService;

    public InventoryTools(InventoryApplicationService inventoryApplicationService) {
        this.inventoryApplicationService = inventoryApplicationService;
    }

    /**
     * 为当前会话中的订单预留库存。
     *
     * @param request 模型生成的库存预留参数
     * @param toolContext 服务端注入的可信调用上下文
     * @return 库存预留结果
     */
    @Tool(description = "为当前订单预留指定商品库存")
    public ReserveInventoryResult reserveInventory(
            ReserveInventoryRequest request,
            ToolContext toolContext) {
        return inventoryApplicationService.reserve(request, toolContext);
    }
}
```

Schema 的作用是告诉模型：工具需要哪些字段、字段是什么类型、哪些字段必填。它能减少参数缺失和类型错误，但不要产生两个误解：

1. 标准 JSON Schema 能表达某个关键字，不代表所有模型供应商都完整支持；
2. 模型按 Schema 生成参数，不代表 Spring Boot 已经完成权限和业务校验。

JSON Schema Draft 2020-12 对 `format` 还区分注解与断言语义。因此不要只因为 Schema 中写了 `format: date`，就默认所有实现都会把非法日期拦住；服务端仍要明确校验。

## 五、第二层：在 Java 入口落实 Bean Validation

为 DTO 添加声明式约束：

```java
/**
 * 库存预留工具参数。
 *
 * @param productId 商品编号，不能为空
 * @param quantity 预留数量，单次最多 100 件
 * @param warehouseCode 仓库编码，不能为空
 */
public record ReserveInventoryRequest(
        @NotBlank(message = "商品编号不能为空")
        String productId,

        @NotNull(message = "预留数量不能为空")
        @Min(value = 1, message = "预留数量必须大于 0")
        @Max(value = 100, message = "单次预留数量不能超过 100")
        Integer quantity,

        @NotBlank(message = "仓库编码不能为空")
        String warehouseCode) {
}
```

这里的 100 必须来自真实业务规则，而不是为了示例随意写进生产代码。若字段最终落库，还要按数据库字段长度统一前后端与后端约束。

容易踩坑的是：**写了注解，不等于校验一定发生。** Spring 方法校验通常依赖代理和 `@Validated`；自调用或不受 Spring 管理的对象可能绕过代理。对于工具入口，最稳妥的做法是通过集成测试确认真实工具调用路径，或者在统一执行入口显式调用 `Validator`：

```java
/**
 * Agent 工具参数校验器。
 */
@Component
public class ToolArgumentValidator {

    private final Validator validator;

    public ToolArgumentValidator(Validator validator) {
        this.validator = validator;
    }

    /**
     * 校验模型生成的工具参数。
     *
     * @param request 待校验参数
     * @throws ConstraintViolationException 参数违反声明式约束时抛出
     */
    public void validate(ReserveInventoryRequest request) {
        Set<ConstraintViolation<ReserveInventoryRequest>> violations = validator.validate(request);
        if (!violations.isEmpty()) {
            throw new ConstraintViolationException(violations);
        }
    }
}
```

显式校验不是要求每个工具都复制一遍代码，而是强调校验必须落在可验证的公共执行链上。项目已有统一工具拦截器时，应复用现有入口。

## 六、可信上下文不要让模型填写

下面这些字段不应出现在模型可填写的工具参数中：

- `userId`；
- `tenantId`；
- 角色与权限集合；
- 审批是否通过；
- 内部访问令牌；
- 服务端生成的幂等标识。

Spring AI 的 `ToolContext` 可以在调用工具时传递租户、用户和请求作用域等非模型数据。官方文档说明，这些上下文数据不会作为工具参数发送给模型。

```java
String userId = (String) toolContext.getContext().get("userId");
String tenantId = (String) toolContext.getContext().get("tenantId");
String operationId = (String) toolContext.getContext().get("operationId");
```

但要注意：`ToolContext` 只是传递通道，不会自动让数据可信。调用方仍需从 Spring Security、服务端会话或受控运行上下文构造这些值，不能先接受模型给出的 `tenantId`，再原样塞进 `ToolContext`。

## 七、第三层：在领域执行边界检查实时规则

下面的主流程把三层校验放在一起：

```java
/**
 * 库存预留应用服务。
 *
 * <p>负责校验工具参数、读取可信调用上下文，并在事务边界内完成
 * 权限、订单状态、库存和幂等检查。</p>
 */
@Service
public class InventoryApplicationService {

    private final ToolArgumentValidator toolArgumentValidator;
    private final OrderRepository orderRepository;
    private final InventoryRepository inventoryRepository;
    private final ToolOperationRepository toolOperationRepository;

    /**
     * 执行库存预留。
     *
     * @param request 模型生成的工具参数
     * @param toolContext 服务端注入的可信上下文
     * @return 库存预留结果
     */
    @Transactional
    public ReserveInventoryResult reserve(
            ReserveInventoryRequest request,
            ToolContext toolContext) {
        toolArgumentValidator.validate(request);

        String userId = (String) toolContext.getContext().get("userId");
        String tenantId = (String) toolContext.getContext().get("tenantId");
        String orderId = (String) toolContext.getContext().get("orderId");
        String operationId = (String) toolContext.getContext().get("operationId");

        // MAIN：幂等判断必须发生在真实副作用之前，不能依赖模型记住是否调用过。
        if (toolOperationRepository.existsSuccessful(operationId)) {
            throw new BusinessException("TOOL_OPERATION_ALREADY_COMPLETED");
        }

        Order order = orderRepository.getRequired(orderId);

        // MAIN：租户、资源归属与订单状态使用服务端实时数据判断。
        order.assertOperableBy(userId, tenantId);
        order.assertInventoryReservable();

        // MAIN：库存检查与扣减必须使用数据库并发控制，避免先查后改导致超卖。
        boolean reserved = inventoryRepository.reserveIfAvailable(
                tenantId,
                request.productId(),
                request.warehouseCode(),
                request.quantity());
        if (!reserved) {
            throw new BusinessException("INVENTORY_NOT_ENOUGH");
        }

        toolOperationRepository.markSuccessful(operationId);
        return new ReserveInventoryResult(operationId, "RESERVED");
    }
}
```

示例省略了构造器和仓储实现，重点是执行顺序。尤其要注意“先查库存，再过几秒扣减”不是安全实现；实时条件必须在合适的事务、锁、条件更新或乐观并发边界内再次成立。

## 八、失败结果也要设计契约

校验失败后，常见做法是把异常消息直接返回给模型。Spring AI 支持通过 `ToolExecutionExceptionProcessor` 处理工具异常，但这不代表应该暴露原始异常。

数据库 SQL、堆栈、内部资源标识和详细授权规则都可能成为敏感信息。建议向模型返回稳定、最小化的结果：

```json
{
  "success": false,
  "code": "INVENTORY_NOT_ENOUGH",
  "message": "当前可用库存不足，请减少数量或选择其他仓库。",
  "retryable": false
}
```

模型可以根据公开信息向用户解释或重新询问，但不能因为收到拒绝就修改 `tenantId`、伪造审批或循环尝试绕过规则。真正的拒绝必须由应用保持强制性。

## 九、常见坑

### 1. 把 Schema 当成服务端鉴权

Schema 只描述参数，不知道当前操作者是谁。Prompt 中写“不得越权”也不能替代 Spring Security 和领域授权。

### 2. 让模型传回 userId 和 tenantId

模型可能猜测、复制或被提示注入诱导修改这些字段。可信身份应来自认证上下文。

### 3. 以为 `@Valid` 写上就会自动生效

方法校验依赖具体集成和代理路径。必须用一次真实 Tool Calling 集成测试验证，而不是只测 Controller。

### 4. 把 `format` 当成所有供应商都执行的断言

JSON Schema 标准能力、模型供应商工具 Schema 子集和本地校验器能力是三件事。日期、邮箱等关键格式应由服务端再次校验。

### 5. 校验库存后再异步执行

库存和订单状态会变化。校验与写入间隔越长，结论越容易失效。异步命令应在消费时重新检查实时不变量。

### 6. 把完整异常喂回模型

这可能泄露数据库结构和权限细节。使用稳定错误码、公开说明与内部审计详情三套不同视图。

### 7. 让模型根据失败结果决定是否绕过

模型可以选择替代方案，不能获得修改授权事实或跳过校验的能力。OWASP 将过多工具、过大权限和缺少独立确认的高影响操作归入 Excessive Agency 风险。

## 十、实践建议

在现有 Spring Boot Agent 中，可以按下面顺序落地：

1. 盘点每个工具的模型参数与可信上下文，先把用户、租户、角色、审批从模型参数中移出；
2. 为模型参数定义最小 Schema，只声明供应商明确支持且确有业务依据的约束；
3. 为 Java DTO 添加 Bean Validation，并通过真实工具调用测试确认校验生效；
4. 把权限、状态机、余额、库存和幂等保留在领域服务；
5. 让实时校验和副作用处于正确的事务或并发控制边界；
6. 统一参数错误、权限拒绝、状态冲突和系统异常的稳定错误码；
7. 对支付、退款、删除等高影响工具增加人工确认和最小权限；
8. 记录脱敏的工具名、参数摘要、主体、决策结果和操作标识，便于审计。

测试时至少覆盖：Schema 不合格、DTO 校验失败、跨租户、库存不足、订单状态变化、重复 operationId，以及两个并发请求同时争抢最后一份库存。

## 十一、总结

Tool Calling 的输入 Schema 很重要，但它解决的是“模型应该怎样填写参数”，不是“系统是否应该执行这次请求”。

记住三条边界：

1. JSON Schema 保证结构，且实际支持度受模型供应商限制；
2. Bean Validation 保证 Java 对象自身约束，但必须确认真实调用链会触发；
3. 权限、实时状态、并发和幂等只能由服务端领域执行边界保证。

当模型生成工具调用时，把它当成一份未经信任的业务请求。只有经过结构、对象和业务三层校验，并在正确的事务边界内再次确认实时条件，才允许产生真实副作用。

## 参考资料

- [Spring AI：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring Framework：Java Bean Validation](https://docs.spring.io/spring-framework/reference/core/validation/beanvalidation.html)
- [Jakarta Validation 3.1 Specification](https://jakarta.ee/specifications/bean-validation/3.1/jakarta-validation-spec-3.1.html)
- [JSON Schema Draft 2020-12](https://json-schema.org/draft/2020-12)
- [JSON Schema Validation Vocabulary](https://json-schema.org/draft/2020-12/json-schema-validation)
- [JSON Schema 2020-12 Release Notes](https://json-schema.org/draft/2020-12/release-notes)
- [OWASP LLM06:2025 Excessive Agency](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/)
