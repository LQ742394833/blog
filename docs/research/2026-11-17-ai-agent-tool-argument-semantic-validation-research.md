# AI Agent 工具参数语义校验调研

调研日期：2026-11-17

拟定文章主题：《AI Agent 工具参数语义校验入门：JSON Schema 通过了，也不代表业务请求可以执行》

## 一、核心结论

1. Spring AI 的工具定义由名称、描述和输入 JSON Schema 组成。框架可根据方法或函数参数生成 Schema，模型据此决定如何调用工具；它首先是模型可见的调用契约，不能替代服务端业务校验。[Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html#_tooldefinition)
2. JSON Schema 可以约束类型、必填项、枚举、数值范围、字符串长度以及条件结构等“文档自身可判断”的规则，但无法仅凭请求 JSON 判断账户余额、库存、订单当前状态、当前用户权限等外部运行时事实。[JSON Schema Validation 2020-12](https://json-schema.org/draft/2020-12/json-schema-validation)、[JSON Schema Object](https://json-schema.org/understanding-json-schema/reference/object)
3. `format` 不能一概视为强校验。Draft 2020-12 将其拆分为 `format-annotation` 与 `format-assertion`；默认元 Schema 使用注解词汇，不同实现的实际校验能力可能不同，因此邮箱、日期等格式仍应在服务端明确验证。[JSON Schema 2020-12 Release Notes](https://json-schema.org/draft/2020-12/release-notes)
4. Jakarta Validation 能处理单字段、对象级和跨参数约束；例如数量下限、字符串长度，以及“开始时间必须早于结束时间”。但仅声明注解不会自动触发方法校验，需要集成层通过拦截器、动态代理或显式 `Validator` 调用触发。[Jakarta Validation 3.1 §5.6](https://jakarta.ee/specifications/bean-validation/3.1/jakarta-validation-spec-3.1.html#method-constraints)、[Spring Framework Bean Validation](https://docs.spring.io/spring-framework/reference/core/validation/beanvalidation.html#validation-beanvalidation-spring-method)
5. OWASP 将工具过多、下游权限过大、未经独立确认自动执行高影响操作归入 Excessive Agency 风险。其建议包括最小化工具与权限、避免开放式工具、以用户上下文执行、对高影响操作要求人工批准，并在下游系统实施完整仲裁；不能让模型自己决定自己是否有权执行。[OWASP LLM06:2025 Excessive Agency](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/)

## 二、Spring AI 可确认的框架行为

### 2.1 工具输入 Schema 的职责

- Spring AI 2.0 文档说明，`ToolDefinition` 包含 `name()`、`description()` 和 `inputSchema()`；输入 Schema 是工具参数的 JSON Schema。
- `JsonSchemaGenerator` 可从方法或函数参数列表生成 Schema。
- 方法参数默认都被视为必填；可通过 `@ToolParam(required = false)`、Jackson/Swagger 注解或 `@Nullable` 标为可选。
- 官方特别提醒：若把模型无法知道的值标为必填，模型可能自行编造。这支持文章中的工程建议：租户、用户身份、权限范围、幂等键等可信上下文不应让模型填写。

来源：[Spring AI Tool Calling — JSON Schema](https://docs.spring.io/spring-ai/reference/api/tools.html#_json_schema)

### 2.2 可信上下文与模型参数分离

Spring AI 的 `ToolContext` 用于向工具传递租户 ID、用户 ID、请求作用域等非模型数据。官方文档明确说明这些数据不会发送给模型，而是在调用工具时由框架直接交给工具方法。因此，可将输入分为两类：

- 模型可决定：商品编号、用户明确要求的数量、查询条件；
- 系统注入：当前用户、租户、授权范围、追踪信息、幂等标识。

来源：[Spring AI Tool Calling — Tool Context](https://docs.spring.io/spring-ai/reference/api/tools.html#_tool_context)

### 2.3 工具异常传播需要谨慎设计

Spring AI 2.0 文档说明，工具抛出的异常会被包装为 `ToolExecutionException`，并交给 `ToolExecutionExceptionProcessor`。默认配置下，运行时异常消息可能反馈给模型；也可配置为向调用方重新抛出。因此文章示例不应直接把数据库错误、内部堆栈或敏感授权细节原样返回模型，而应设计稳定、最小化的业务拒绝结果。

来源：[Spring AI Tool Calling — Exception Handling](https://docs.spring.io/spring-ai/reference/api/tools.html#_exception_handling)

## 三、建议采用的三层校验模型

| 层次 | 适合校验的内容 | 不能承担的职责 |
| --- | --- | --- |
| JSON Schema / 工具定义 | 类型、必填、枚举、长度、数值范围、简单条件结构；帮助模型生成更合格参数 | 当前用户是否有权、库存是否充足、订单是否可变更 |
| Jakarta Validation / DTO | Java 入参约束、嵌套对象约束、跨字段或跨参数一致性 | 依赖数据库实时状态的业务决策；最终授权 |
| 领域服务 / 下游系统 | 权限、租户隔离、余额、库存、状态机、并发版本、幂等、高风险审批 | 不应把拒绝决定重新委托给模型 |

推荐主流程：

1. 模型依据 Schema 生成工具参数；
2. 服务端完成反序列化与 Bean Validation；
3. 从 `ToolContext` 或安全上下文取得用户、租户与授权范围；
4. 领域服务在同一业务操作边界检查权限、实时状态和并发条件；
5. 成功才产生副作用；拒绝时返回稳定错误码与可公开说明；
6. 模型只能解释结果或重新询问用户，不能绕过拒绝。

## 四、适合文章使用的 Java 示例方向

建议用“预订库存”或“调整订单交付时间”作为示例，避免与近期策略即代码文章重复。参数 DTO 可以使用：

- `productId`：`@NotBlank`；
- `quantity`：`@Min(1)`、`@Max(...)`；
- `requestedDeliveryDate`：未来日期约束；
- 用户与租户：只从 `ToolContext`/Spring Security 获取，不放入模型 Schema；
- 领域校验：查询实时库存、订单状态和用户权限，再执行写入。

如果工具类依赖 Spring 方法校验，应提醒读者：

- Spring 驱动的方法校验要求目标类进入 Spring 代理链，并通常使用 `@Validated`；
- 自调用绕过代理时，方法校验不会按预期触发；
- 更稳妥的示例可在工具入口显式调用注入的 `Validator` 校验 DTO，再调用领域服务，避免误导读者以为 `@Tool` 会自动触发所有 Bean Validation 约束。

来源：[Spring Framework Bean Validation](https://docs.spring.io/spring-framework/reference/core/validation/beanvalidation.html)

## 五、常见误区

1. **“模型按 Schema 返回，就可以直接执行。”** Schema 合格只说明数据满足被实现支持的声明式约束，不说明业务动作获准。
2. **“Prompt 写了不能越权，就不必服务端鉴权。”** Prompt 是模型行为引导，不是安全边界；OWASP 建议在下游系统完整仲裁。
3. **“把 userId、tenantId 也设为必填，让模型传回来。”** 这些值可能被猜测或篡改，应由可信服务端上下文注入。
4. **“有 `@Valid`/`@Validated` 就一定会执行校验。”** 方法校验依赖具体集成和代理调用路径；必须通过测试确认真实工具调用链。
5. **“校验失败后把完整异常发给模型。”** 可能泄露内部类名、SQL、资源标识或授权策略，应映射为稳定且最小化的错误契约。
6. **“校验通过后长期有效。”** 库存、余额和状态会变化；校验与写入必须在合适的事务/并发控制边界内完成，不能先校验、长时间后无条件执行。

## 六、版本与不确定性说明

- Spring AI 当前参考页将 2.0.2 列为 Stable，同时也展示 Preview 文档入口。文章应固定说明示例基于 Spring AI 2.0.x 文档，不依赖预览 API。[Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- JSON Schema 支持度取决于模型提供商及其结构化工具调用实现。即使标准 Schema 能表达某个关键字，供应商也可能只支持子集；文章不应声称所有模型都完整执行 Draft 2020-12。
- Spring AI 文档描述 Schema 的生成和传递，但未在上述官方段落中承诺：任何提供商都会百分之百生成合格参数，或框架会自动完成全部业务语义校验。因此服务端验证是必要边界。
- Jakarta Validation 3.x 使用 `jakarta.validation` 包；旧版 Spring Boot 2 / Java EE 项目常见 `javax.validation`。文章若面向现有项目，应明确包名取决于 Spring Boot 代际，不应混用。

## 七、主要参考资料

- [Spring AI：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring Framework：Java Bean Validation](https://docs.spring.io/spring-framework/reference/core/validation/beanvalidation.html)
- [Jakarta Validation 3.1 Specification](https://jakarta.ee/specifications/bean-validation/3.1/jakarta-validation-spec-3.1.html)
- [JSON Schema Draft 2020-12](https://json-schema.org/draft/2020-12)
- [JSON Schema Validation Vocabulary](https://json-schema.org/draft/2020-12/json-schema-validation)
- [JSON Schema 2020-12 Release Notes](https://json-schema.org/draft/2020-12/release-notes)
- [OWASP LLM06:2025 Excessive Agency](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/)
