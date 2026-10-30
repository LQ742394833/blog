# AI Agent 工具风险分级与执行策略：一手资料调研

> 调研日期：2026-10-30
>
> 面向读者：具备 Java / Spring Boot 基础、刚接触 AI Agent 工程实践的开发者
>
> 调研范围：MCP 工具注解、Spring AI Tool Calling、OpenAI Function Calling、OWASP Agentic Security
> 说明：本文是文章写作前的事实核对材料，不是某个框架的完整使用手册。文中明确区分“来源事实”和“工程推导”。

## 一、调研问题

AI Agent 接入工具后，模型可能在一轮中提出多个调用，也可能因超时或失败触发重试。若“能否并行”“能否自动重试”“是否必须审批”等规则只写在 Prompt 中，就等于把安全边界交给概率性模型执行。

本文核对以下问题：

1. MCP 的四类工具注解准确表达什么，客户端能否把它们直接当成安全策略？
2. Spring AI 的 `ToolDefinition`、`ToolCallback`、`ToolContext` 负责什么，哪些治理能力仍需应用实现？
3. OpenAI Function Calling 中，模型、平台与业务应用各自负责哪一段？
4. OWASP 对工具权限、最小权限、审批、审计与隔离有哪些一手建议？
5. Java/Spring Boot 应用如何据此设计权威的 `ToolPolicyRegistry`？

## 二、结论摘要

### 2.1 来源事实

- MCP 的 `readOnlyHint`、`destructiveHint`、`idempotentHint`、`openWorldHint` 都只是行为提示。规范明确要求：除非来源服务器可信，否则客户端必须把工具注解视为不可信信息，不能据此做工具使用决策。[MCP 2025-06-18 ToolAnnotations schema](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2025-06-18/schema.mdx) [MCP Tools 规范](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)
- MCP 对缺省值采取保守语义：未声明时分别相当于“可能写入”“可能破坏”“不可假定幂等”“可能访问开放外部世界”。[MCP 2025-06-18 ToolAnnotations schema](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2025-06-18/schema.mdx)
- Spring AI 的 `ToolDefinition` 是模型可见的名称、描述和输入 JSON Schema；`ToolCallback` 同时持有定义和执行入口；`ToolContext` 可把租户、用户、请求范围等非模型数据直接交给工具，不发给模型。[Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- OpenAI Function Calling 返回的是模型提出的工具调用请求。对于应用自有函数，应用负责执行代码、返回结果，并应在每次调用时检查参数与权限。[OpenAI Function Calling](https://developers.openai.com/api/docs/guides/function-calling) [OpenAI Programmatic Tool Calling](https://developers.openai.com/api/docs/guides/tools-programmatic-tool-calling)
- OWASP 建议对高影响操作设置人工审批，遵循最小权限和短时凭据原则，通过网关实施认证、授权、限流、日志与审计，并对高风险工具使用隔离执行环境。[OWASP Securing Agentic Applications Guide 1.0](https://genai.owasp.org/download/49059/)

### 2.2 工程推导

- Prompt、模型输出以及远端 MCP Server 自报的注解都不能成为最终授权依据。
- 应用侧应维护权威 `ToolPolicyRegistry`，以本地审核过的工具身份、版本和策略为准，在执行前统一决定：是否暴露、是否允许并行、是否允许自动重试、是否需要审批、如何审计以及采用何种隔离级别。
- MCP 注解适合用作“策略录入提示、风险发现信号和 UI 展示信息”，不适合直接提升权限。远端声明与本地策略冲突时，应选择更严格的一方，并记录冲突。
- 幂等性不等于“重试永远安全”；它只描述相同参数重复执行对环境的额外影响。是否重试还要结合错误类型、超时后的结果不确定性、幂等键、调用者身份、次数上限和业务窗口。

## 三、MCP Tools annotations：风险词汇，不是授权证明

### 3.1 四类注解的规范语义

#### 来源事实

MCP `ToolAnnotations` 定义了四个与风险相关的可选布尔字段：[MCP 2025-06-18 ToolAnnotations schema](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2025-06-18/schema.mdx)

| 字段 | 规范语义 | 缺省值 | 生效前提 |
| --- | --- | --- | --- |
| `readOnlyHint` | 为 `true` 时表示工具不修改环境 | `false` | 无 |
| `destructiveHint` | 为 `true` 时表示可能进行破坏性更新；为 `false` 时表示只做追加性更新 | `true` | 仅在 `readOnlyHint == false` 时有意义 |
| `idempotentHint` | 为 `true` 时表示相同参数重复调用不会对环境产生额外影响 | `false` | 仅在 `readOnlyHint == false` 时有意义 |
| `openWorldHint` | 为 `true` 时表示工具可能与开放世界中的外部实体交互 | `true` | 无 |

规范还明确说明，所有属性都是提示，不保证忠实描述实际行为；客户端不应基于来自不可信服务器的 `ToolAnnotations` 作出工具使用决策。MCP Tools 规范进一步要求，客户端必须把工具注解视为不可信，除非它们来自可信服务器。[MCP schema](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2025-06-18/schema.mdx) [MCP Tools 规范](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)

MCP Tools 规范同时建议：敏感操作应请求用户确认；调用前向用户展示工具输入；工具结果进入 LLM 前应校验；工具调用应设置超时并留下审计日志。服务端必须校验输入、实施访问控制与限流并清理输出。[MCP Tools Security Considerations](https://modelcontextprotocol.io/specification/2025-06-18/server/tools#security-considerations)

#### 工程推导

四类注解可以帮助完成初始风险画像，但不能独立决定执行策略：

- `readOnlyHint=true` 不代表“低风险”。读取工资、病历、密钥或全库导出仍可能造成严重泄露。
- `destructiveHint=false` 不代表“无需审批”。发邮件、创建公网资源、追加转账指令都可能是非破坏性但高影响的写操作。
- `idempotentHint=true` 只支持“相同参数重复调用无额外环境效果”的判断，不证明超时重试一定安全，也不证明返回结果、计费或外部通知完全一致。
- `openWorldHint=true` 既表示外部副作用边界，也提示返回内容可能携带不可信数据，应加强输出校验、提示注入防护和数据外传控制。

因此，远端 MCP 工具接入时应执行“发现但不信任”：读取注解用于登记和告警，但由本地审批后的策略决定是否暴露与执行。未知工具默认进入最严格档位，而不是根据描述文字自动放行。

## 四、Spring AI：提供工具抽象，不替代业务治理

### 4.1 `ToolDefinition`、`ToolCallback` 与执行循环

#### 来源事实

Spring AI 文档将 `ToolDefinition` 定义为模型可见的契约，包含工具名称、描述和输入 JSON Schema。`ToolCallback` 持有该定义、工具元数据以及 `call(String toolInput)` / `call(String toolInput, ToolContext toolContext)` 执行入口。[Spring AI Tool Specification Reference](https://docs.spring.io/spring-ai/reference/api/tools.html#_tool_specification_reference)

使用 `ChatClient` 时，`ToolCallingAdvisor` 负责工具调用循环：把工具定义发给模型；模型返回工具调用；`ToolCallingManager` 查找并执行对应 `ToolCallback`；把结果加入会话后再次请求模型，直到模型不再请求工具。[Spring AI Tool Calling Loop](https://docs.spring.io/spring-ai/reference/api/tools.html#_the_tool_calling_loop)

Spring AI 支持每次请求传入工具，也支持把工具配置为客户端默认工具。官方文档提醒，默认工具会在共享该客户端构建器的每个请求中可用，风险工具和破坏性工具通常应按请求添加，而不应作为默认工具。[Spring AI Passing Tools to ChatClient](https://docs.spring.io/spring-ai/reference/api/tools.html#_passing_tools_to_chatclient)

文档还说明，默认关闭“解析回退”；若启用，模型仅凭名称就可能调用解析器中可达但本次请求未挂载的工具，包括高风险和破坏性工具，因此只有在完全控制解析器暴露范围时才应开启。[Spring AI Tool Resolution](https://docs.spring.io/spring-ai/reference/api/tools.html#_tool_resolution)

#### 工程推导

`ToolDefinition.description()` 主要帮助模型选择工具，不能承担授权规则。把“删除前必须审批”“禁止并行执行”只写入工具描述或系统 Prompt，最多只能影响模型行为，无法形成强制执行边界。

更稳妥的接入方式是：

1. 在构造每次请求的工具列表前，根据当前用户、租户和场景从 `ToolPolicyRegistry` 筛选允许暴露的工具。
2. 在实际 `ToolCallback.call(...)` 外再包一层策略执行器，即便模型已经产生调用，也必须再次执行授权、审批、并发、重试和审计判断。
3. 对高风险工具避免使用全局 `defaultTools`；保持解析回退关闭，或保证解析器只包含本次调用者被授权的工具。

### 4.2 `ToolContext` 能承载什么，不能解决什么

#### 来源事实

Spring AI 的 `ToolContext` 用于传递不应发送给模型的非模型数据，例如租户 ID、用户 ID 和请求范围。上下文会在工具实际调用时直接交给工具。默认上下文与调用时上下文会合并，调用时值覆盖默认值。[Spring AI Tool Context](https://docs.spring.io/spring-ai/reference/api/tools.html#_tool_context)

#### 工程推导

`ToolContext` 适合承载策略判定所需的执行上下文，例如：

- `tenantId`、`userId`、角色或权限快照标识；
- `requestId`、`traceId`、会话标识；
- 已完成的审批单号、审批人、审批范围和有效期；
- 本次调用允许的数据域、资源范围、预算与限额。

但 `ToolContext` 本质是传递容器，不会自动完成：

- 用户身份真实性验证；
- 租户与资源归属校验；
- RBAC / ABAC / capability 授权；
- 审批状态防伪、防重放和过期校验；
- 并行控制、自动重试、熔断、限流；
- 凭据降权、沙箱隔离和审计留痕。

这些仍需应用在 `ToolCallback` 执行边界或统一网关中实现。尤其不能让模型通过工具参数自行填写 `tenantId`、`approved=true` 或角色名称；这类数据应从可信认证上下文和审批系统注入 `ToolContext`。

## 五、OpenAI Function Calling：模型提出调用，应用掌握执行权

### 5.1 工具定义与执行职责

#### 来源事实

OpenAI 将 Function Calling 描述为多步流程：应用向模型提供工具；模型返回工具调用；应用侧执行代码；应用把工具输出返回模型；模型给出最终回复或继续请求工具。[OpenAI Function Calling](https://developers.openai.com/api/docs/guides/function-calling)

函数定义提供名称、描述与参数 JSON Schema，用于让模型选择工具并生成参数。`strict: true` 可以提高参数遵循 Schema 的可靠性，但它约束的是参数结构，不是业务授权。OpenAI 文档还支持通过 `tool_choice` 或 allowed tools 限定模型当前可调用的工具，并可通过 `parallel_tool_calls: false` 禁止模型在一轮产生多个函数调用。[OpenAI Function Calling - Tool choice / Parallel function calling / Strict mode](https://developers.openai.com/api/docs/guides/function-calling)

OpenAI 的 Programmatic Tool Calling 指南明确建议：应用对每次调用检查参数和权限；高影响操作无论调用者是谁都应要求应用级审批；写操作和审批敏感操作默认使用直接工具调用，以保留清晰的授权边界。[OpenAI Programmatic Tool Calling](https://developers.openai.com/api/docs/guides/tools-programmatic-tool-calling)

#### 工程推导

- JSON Schema 校验通过，只能说明“参数形状合法”，不能说明“当前用户有权操作该资源”。
- `parallel_tool_calls=false` 是模型请求层的并行开关，不足以取代应用层策略。并行调用还可能来自多个 Agent、任务队列、重放或其他服务，因此执行端仍要做资源锁、配额和并发隔离。
- allowed tools 适合做“最小暴露面”，但真正执行前仍要按调用者、参数和资源再次授权。
- 应用不能把模型返回的函数名直接反射执行。应通过明确白名单映射到审核过的 `ToolCallback`，并在统一执行器内执行策略。

## 六、OWASP Agentic Security：最小权限、审批、网关与隔离

### 6.1 来源事实

OWASP《Securing Agentic Applications Guide 1.0》给出的相关建议包括：[OWASP 官方指南](https://genai.owasp.org/download/49059/)

- 风险识别：发送邮件、修改数据库、执行代码、花费资金、更新关键记忆等高影响操作应纳入人工审批；审批界面应明确展示用户正在批准的动作，并记录人工决定。
- 最小权限：使用标准 IAM、API 密钥和数据库权限控制访问；对敏感工具采用按需、短时的 JIT 权限和临时凭据，减少长期凭据被滥用的窗口。
- 网关治理：API / Agent Gateway 应中介所有工具调用，验证 Agent 身份，校验它是否有权用特定参数调用特定工具，执行按 Agent 或工具的限流，并作为日志审计点。
- 运行隔离：不同 Agent 或工具应在受限容器、FaaS 或隔离命名空间中运行，并配合网络分段、资源限制、只读卷和系统调用限制，降低受攻陷后的影响范围。
- 审计与监控：工具使用、消息和记忆写入应记录时间、Agent ID、会话 ID 和载荷摘要；应监控异常工具序列、未授权调用尝试和异常资源访问。
- 高风险监督：关键决策、高风险动作以及受不可信数据影响的高权限 Agent，应在执行前进行人工审查或持续监督。

### 6.2 工程推导

风险分级不能只按“读 / 写”划分，还应同时考虑：

- 机密性：读取的数据是否敏感，范围是否可控；
- 完整性：是否修改状态，能否撤销，影响是否跨租户；
- 可用性：是否可能消耗大量资源或触发限额；
- 外部性：是否发送消息、访问公网或影响第三方；
- 权限强度：工具持有何种数据库、云平台或操作系统权限；
- 可恢复性：失败后是否可补偿，结果是否可确认；
- 执行环境：是否运行模型生成代码、Shell、浏览器或文件系统操作。

## 七、工程方案：权威 `ToolPolicyRegistry`

### 7.1 设计原则

#### 工程推导

`ToolPolicyRegistry` 应由应用团队维护并接受代码审查，记录的是本地权威策略，而不是简单转存远端注解。策略键至少应包含工具来源和稳定身份，例如：

```text
sourceType + serverId + toolName + versionOrDigest
```

只按 `toolName` 建索引容易发生不同 MCP Server 同名工具碰撞。工具定义、服务端证书、包版本或 Schema 发生变化时，应重新审核策略。

可采用如下风险级别：

| 等级 | 典型工具 | 并行 | 自动重试 | 审批 | 审计 | 隔离 |
| --- | --- | --- | --- | --- | --- | --- |
| `R0` 纯计算 | 本地格式转换、无外部状态计算 | 允许 | 允许，有限次数 | 不需要 | 基础指标 | 进程内即可 |
| `R1` 受限读取 | 按当前租户查询非敏感业务数据 | 资源无冲突时允许 | 仅瞬时错误 | 通常不需要 | 记录调用者、范围、耗时 | 使用只读账号和租户约束 |
| `R2` 敏感读取或开放世界 | 敏感数据查询、网页搜索、第三方 API | 按配额控制 | 谨慎，避免扩大抓取范围 | 视数据级别决定 | 记录数据域与外部目标 | 出站网络白名单、结果净化 |
| `R3` 可恢复写入 | 创建草稿、追加记录、可撤销变更 | 默认串行或按资源键串行 | 仅具备业务幂等键时 | 条件审批 | 完整参数摘要、前后状态、幂等键 | 降权凭据、事务或补偿机制 |
| `R4` 高影响或破坏性 | 删除、转账、发布、发信、权限变更 | 禁止并行 | 默认禁止自动重试 | 强制审批 | 不可抵赖审计 | 独立执行器、短时凭据、严格网络边界 |
| `R5` 任意代码或系统控制 | Shell、浏览器控制、文件系统广泛写入 | 禁止 | 禁止 | 每次审批或禁用 | 全量安全审计 | 沙箱、资源限额、网络与文件系统隔离 |

表中的规则是建议基线，不是官方统一分级标准；实际项目应结合数据分级、合规要求和业务可恢复性调整。

### 7.2 策略对象示意

下面代码用于表达边界，不对应 Spring AI 内置 API：

```java
/**
 * 工具执行策略，描述应用侧审核后的权威治理规则。
 * 远端 MCP 注解只能作为登记参考，不能直接覆盖该策略。
 */
public record ToolPolicy(
        ToolRiskLevel riskLevel,
        boolean parallelAllowed,
        RetryMode retryMode,
        ApprovalMode approvalMode,
        AuditLevel auditLevel,
        IsolationLevel isolationLevel) {
}

/**
 * 工具策略注册表，根据可信工具身份返回权威执行策略。
 */
public interface ToolPolicyRegistry {

    /**
     * 查询指定工具的执行策略。
     *
     * @param toolIdentity 包含来源、服务端、工具名和版本摘要的可信身份
     * @return 已审核的执行策略；未登记工具应拒绝执行，不返回宽松默认值
     */
    ToolPolicy getRequiredPolicy(ToolIdentity toolIdentity);
}
```

这里刻意使用 `getRequiredPolicy`：未登记工具应尽早失败，不能因“保证 Agent 流程继续”而回退到低风险策略。

### 7.3 统一执行顺序

#### 工程推导

建议在 Spring AI `ToolCallback` 外包装统一策略执行器，并保持以下顺序：

1. 根据可信来源解析工具身份，拒绝未知、同名冲突或版本漂移工具。
2. 从 `ToolPolicyRegistry` 获取本地权威策略。
3. 将远端 MCP 注解作为非权威信号比较；若远端声明风险更高或与本地冲突，采取更严格策略并告警。
4. 从认证上下文和 `ToolContext` 获取租户、用户、资源范围、审批凭据和追踪标识，不接受模型自行声明身份。
5. 校验参数 Schema、业务约束、资源归属与细粒度权限。
6. 根据策略执行审批；审批对象应绑定工具身份、关键参数摘要、资源范围、调用者和有效期，防止审批后参数被替换。
7. 根据资源键获取并发许可或串行锁；高风险写工具不参与模型并行批次。
8. 使用对应等级的短时凭据和隔离环境执行。
9. 仅在策略允许、错误可判定为瞬时错误且满足幂等条件时自动重试。
10. 记录决策、执行、重试、审批和结果摘要；敏感参数与结果按字段脱敏，不直接写入日志。

### 7.4 MCP 注解与本地策略的合并规则

#### 工程推导

建议采用“只允许收紧，不允许自动放宽”的规则：

| 远端信号 | 本地动作 |
| --- | --- |
| 无注解 | 按最保守远端画像登记；仍以本地策略为准 |
| `readOnlyHint=false` 或 `destructiveHint=true` | 至少按写入或破坏性工具复核，不能被本地低风险默认覆盖 |
| `idempotentHint=false` 或缺失 | 禁止仅因网络错误自动重试 |
| `openWorldHint=true` | 启用出站目标控制、结果净化和数据外传检查 |
| 远端声明比本地更宽松 | 不自动放宽；记录策略漂移告警 |
| 远端声明比本地更严格 | 临时采取更严格策略，并触发重新审核 |

## 八、并行、重试、审批与审计的具体边界

### 8.1 并行

#### 来源事实

OpenAI 允许模型在一轮中产生多个函数调用，并提供 `parallel_tool_calls: false` 关闭该能力。[OpenAI Parallel Function Calling](https://developers.openai.com/api/docs/guides/function-calling#parallel-function-calling)

#### 工程推导

并行安全性应按工具和资源共同判断。两个工具各自可并行，不代表它们操作同一订单、余额或文件时仍可并行。策略执行器应支持资源键，例如 `tenantId + orderId`，以实现跨工具互斥或顺序执行。

### 8.2 自动重试

#### 来源事实

MCP `idempotentHint` 表示相同参数重复调用不会对环境产生额外影响，仅对非只读工具有意义，并且仍然只是提示。[MCP ToolAnnotations](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2025-06-18/schema.mdx)

#### 工程推导

自动重试至少应同时满足：本地策略允许；调用具备业务幂等键或可确认未执行；错误属于明确的瞬时故障；审批仍有效；未超过次数、时间和成本预算。连接超时常意味着“结果未知”，不能把它等同于“服务端未执行”。

### 8.3 人工审批

#### 来源事实

MCP 建议始终保留人类拒绝工具调用的能力，并为操作提供确认提示。OWASP 建议对发送邮件、数据库修改、代码执行、资金支出和关键记忆更新等高影响动作设置人工审批，记录人工决定。[MCP Tools User Interaction Model](https://modelcontextprotocol.io/specification/2025-06-18/server/tools#user-interaction-model) [OWASP Securing Agentic Applications Guide 1.0](https://genai.owasp.org/download/49059/)

#### 工程推导

审批应是可验证的应用状态，不应只是对话中的一句“用户同意了”。审批凭据应绑定具体动作和参数摘要，并由服务端验证签名、状态、有效期和使用次数。Prompt 中的确认文字不能替代审批系统记录。

### 8.4 审计与隔离

#### 来源事实

MCP 建议记录工具使用以供审计。OWASP 建议网关记录所有工具交互，对 Agent 行为进行持续监控，并将不同 Agent 或工具置于受限容器、FaaS 或隔离命名空间中。[MCP Security Considerations](https://modelcontextprotocol.io/specification/2025-06-18/server/tools#security-considerations) [OWASP Securing Agentic Applications Guide 1.0](https://genai.owasp.org/download/49059/)

#### 工程推导

审计日志至少应能回答：谁在何时、以哪个租户身份、通过哪个 Agent、请求了哪个版本的工具、策略如何判定、是否审批、是否重试、操作了什么资源、最终状态如何。对参数和结果保存哈希或脱敏摘要，避免审计系统反而成为敏感数据泄露点。

## 九、常见误区

1. **把 `readOnlyHint=true` 等同于安全。** 读取敏感数据仍可能越权或外泄。
2. **把 `idempotentHint=true` 等同于可无限重试。** 幂等不涵盖计费、通知、时间窗口和结果不确定性。
3. **把工具描述或 Prompt 当成访问控制。** 模型指导语不是服务端授权机制。
4. **信任任意 MCP Server 的自报注解。** 规范明确要求对不可信来源的注解不作安全决策。
5. **只在模型请求层关闭并行。** 多 Agent、消息队列和服务端重放仍可能并发执行。
6. **把 `ToolContext` 当成完整安全框架。** 它负责传递，不负责验证、授权和隔离。
7. **审批只绑定工具名。** 审批后若参数或资源范围可变，仍可能执行用户未批准的动作。
8. **默认暴露所有 `ToolCallback`。** 工具暴露面本身就是权限边界，应按请求和调用者最小化。

## 十、适用边界

### 适合采用权威策略注册表的场景

- 同时接入本地工具与多个远端 MCP Server；
- 工具涉及数据库写入、消息发送、云资源、文件系统或外部 API；
- 支持并行工具调用、多 Agent 协作、异步任务或失败重试；
- 存在多租户、敏感数据、审计或合规要求；
- 需要在人审、自动执行和禁止执行之间实施稳定规则。

### 不应过度设计的场景

- 工具全部是无外部状态的本地纯函数；
- 原型只处理公开、非敏感数据且不产生副作用；
- 没有自动重试、并行和跨服务执行。

即使在简单场景，也应保留明确工具白名单和参数校验；可以简化策略字段，但不应把执行权直接交给模型生成的函数名。

## 十一、可用于后续文章的主线

建议正式文章以“退款 Agent 同时遇到并行、超时重试和审批”作为场景：

1. 先展示只在 Prompt 中写规则为何无法形成强约束。
2. 用 MCP 四类注解建立风险词汇，并强调其不可信提示语义。
3. 说明 Spring AI 的 `ToolDefinition`、`ToolCallback`、`ToolContext` 各自边界。
4. 设计本地权威 `ToolPolicyRegistry` 与风险矩阵。
5. 在 `ToolCallback` 外包装统一策略执行器，演示授权、审批、并发、重试和审计顺序。
6. 最后给出 MCP 元数据合并规则：远端信息只能收紧策略，不能自动放宽权限。

## 十二、参考资料

以下均为官方规范、官方文档或一手安全指南：

1. [Model Context Protocol：Tools 规范（2025-06-18）](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)
2. [Model Context Protocol：2025-06-18 Schema / ToolAnnotations](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2025-06-18/schema.mdx)
3. [Model Context Protocol 官方博客：Tool Annotations as Risk Vocabulary](https://blog.modelcontextprotocol.io/posts/2026-03-16-tool-annotations/)
4. [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
5. [Spring AI API：ToolCallback](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/tool/ToolCallback.html)
6. [OpenAI API：Function Calling](https://developers.openai.com/api/docs/guides/function-calling)
7. [OpenAI API：Programmatic Tool Calling](https://developers.openai.com/api/docs/guides/tools-programmatic-tool-calling)
8. [OWASP GenAI Security Project：Securing Agentic Applications Guide 1.0](https://genai.owasp.org/download/49059/)

## 十三、资料时效说明

- MCP、Spring AI 和 OpenAI 的工具接口仍在持续演进，正式写作或实现前应再次核对目标版本文档。
- Spring AI 当前官方参考页包含多个稳定版本入口；本文引用的是调研时可访问的官方 Tool Calling 页面，项目落地时应以实际依赖版本为准。
- OWASP 指南提供安全设计原则，不替代具体行业法规、企业权限模型和威胁建模。
