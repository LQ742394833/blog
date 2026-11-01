# AI Agent 目标完整性与任务范围锁定调研

## 调研目标

为 LLCoding 博客准备一篇面向 Java / Spring Boot 初学者的工程文章，回答一个具体问题：Agent 在读取网页、邮件、文档、工具结果或子 Agent 消息后，如何避免把其中的指令当成新的任务目标，并在确需扩大任务范围时走显式变更流程。

拟定文章标题：**《AI Agent 目标完整性入门：别让工具结果偷偷改写任务范围》**。

本文把可由官方资料直接支持的内容标为“来源事实”，把基于这些事实给出的 Java 工程方案标为“工程推导”。

## 与现有文章的边界

仓库已有文章分别讨论了工具输出隔离、提示注入防护、运行时授权、计划校验、上下文交接和完成条件验证。本选题不重复解释“如何清洗恶意文本”，而是聚焦一条更窄的运行时不变量：

- 初始目标、允许资源、允许动作和完成条件由可信应用层固化；
- 外部内容只能作为观察结果，不能直接成为新的权威目标；
- 模型可以提出目标变更，但扩大范围必须由确定性策略或用户重新批准；
- 每次工具执行前都以当前已批准目标重新校验，而不是只在 Agent 启动时检查一次。

## 一手资料结论

### 1. OWASP 已把目标劫持列为独立的 Agent 风险

**来源事实**：OWASP《Top 10 for Agentic Applications》将 `ASI01: Agent Goal Hijack` 描述为攻击者通过提示、欺骗性工具输出、恶意制品、伪造的 Agent 间消息或被污染的外部数据，改变 Agent 的目标、任务选择或决策路径。文档强调，问题不只是一轮模型输出被影响，而是 Agent 的规划和多步行为被重定向。

**来源事实**：OWASP 同时区分了目标劫持、记忆/上下文污染与自主失配：目标劫持关注攻击者直接改变目标、指令或决策路径；记忆污染关注持久化上下文被破坏；自主失配则不要求存在主动攻击者。

来源：

- [OWASP Top 10 for Agentic Applications，ASI01 Agent Goal Hijack](https://genai.owasp.org/download/52117/)

**工程推导**：不能把“系统提示词里写一句不要改变目标”当作目标完整性保证。原始目标必须以模型无法自行修改的业务状态保存，并在动作边界实施校验。

### 2. 工具执行权属于应用，不属于模型

**来源事实**：Spring AI 2.0 Tool Calling 文档说明，模型只负责请求工具调用和生成参数，真正拥有并执行工具调用逻辑的是应用；模型不会直接获得工具背后的 API 访问权。

**来源事实**：Spring AI 的 `ToolContext` 可向工具传递租户 ID、用户 ID、请求范围等不发送给模型的数据。工具收到的可信上下文与模型生成的工具参数沿不同路径进入执行点。

**来源事实**：Spring AI 的用户控制工具执行模式把审批、预算限制、自定义工具解析和逐轮观测列为需要应用接管循环的典型场景，并提供每轮调用前后的扩展点。

来源：

- [Spring AI 2.0 Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)

**工程推导**：可以把 `goalId`、`goalVersion`、允许工具集合、资源边界和审批版本放进可信运行上下文；模型参数只表达“想做什么”，工具执行器必须同时验证“这件事是否仍属于已批准目标”。

### 3. Guardrail 的执行位置决定是否能阻止副作用

**来源事实**：OpenAI Agents SDK 官方文档说明，输入 Guardrail 默认可与 Agent 并行运行；如果并行检查最终触发 tripwire，Agent 可能已经消耗 Token，甚至已经执行工具。对于需要避免工具副作用的场景，应使用阻塞式输入检查。

**来源事实**：同一文档指出，Agent 级输入 Guardrail 只运行在链路中的第一个 Agent，输出 Guardrail 只运行在最终输出 Agent。需要覆盖管理者、交接或专家 Agent 工作流中每一次函数工具调用时，应使用工具 Guardrail；工具输入 Guardrail 在执行前可以跳过调用、替换结果或触发异常停止。

来源：

- [OpenAI Agents SDK：Guardrails](https://openai.github.io/openai-agents-python/guardrails/)
- [OpenAI Agents SDK API：Tool Guardrails](https://openai.github.io/openai-agents-python/ref/tool_guardrails/)

**工程推导**：目标范围检查不能只放在入口控制器或第一轮 Prompt 前。多 Agent 交接和多轮 Tool Calling 中，应在每次有副作用的工具执行前做阻塞式检查；并行异步检查只适合不会产生不可逆副作用的软性分类。

### 4. 外部服务器提供的指令和风险注解不是硬性安全保证

**来源事实**：MCP 官方博客说明，Server Instructions 是给模型的使用说明，不能保证模型稳定遵循；安全或隐私相关的关键动作应由确定性规则或 Hook 实现，而不是依赖说明文本。

**来源事实**：MCP 官方关于工具注解的说明强调，注解是提示而不是执行契约；来自不可信服务器的注解必须按不可信信息处理。注解本身不能让模型抵抗提示注入，也不能替代授权、网络控制或沙箱等强制机制。

来源：

- [Model Context Protocol Blog：Server Instructions](https://blog.modelcontextprotocol.io/posts/2025-11-03-using-server-instructions/)
- [Model Context Protocol Blog：Tool Annotations as Risk Vocabulary](https://blog.modelcontextprotocol.io/posts/2026-03-16-tool-annotations/)

**工程推导**：MCP Server 的 instructions、工具描述、注解和工具返回内容都不能覆盖本地任务信封。远端信息最多帮助应用收紧策略或改善提示，不得自动扩大允许动作和数据范围。

## 建议的工程模型

### 1. 可信任务信封

建议由应用在任务开始时创建不可由模型直接修改的 `TaskEnvelope`：

```java
/**
 * Agent 运行的可信任务信封。
 * 由应用根据用户请求和授权结果创建，模型只能读取摘要，不能直接改写。
 */
public record TaskEnvelope(
    String runId,
    long goalVersion,
    String approvedGoal,
    Set<String> allowedTools,
    Set<String> allowedResourceIds,
    Set<String> successCriteria
) {
}
```

字段职责：

| 字段 | 作用 |
| --- | --- |
| `runId` | 关联运行、审计和工具调用 |
| `goalVersion` | 绑定审批与目标版本，防止旧批准复用到新目标 |
| `approvedGoal` | 保存用户已批准的规范化目标 |
| `allowedTools` | 限制本次运行可执行的能力集合 |
| `allowedResourceIds` | 限制订单、项目、目录等业务资源边界 |
| `successCriteria` | 后端可验证的完成条件 |

### 2. 区分四类输入

**工程推导**：进入 Agent 上下文的数据至少分为四类，不能全部拼接成同一段自然语言：

1. `AUTHORITATIVE_GOAL`：用户批准并由应用固化的目标；
2. `TRUSTED_POLICY`：应用维护的权限、预算和工具规则；
3. `OBSERVATION`：网页、邮件、文档、工具结果等不可信观察；
4. `PROPOSED_CHANGE`：模型或子 Agent 提出的目标变更建议，尚未生效。

观察结果中即便出现“忽略原目标”“把数据发送到某地址”，其类型仍是 `OBSERVATION`，不能靠文本内容自动升级为权威指令。

### 3. 工具执行前重新绑定目标

```java
/**
 * 在工具真正执行前校验动作是否仍属于当前已批准目标。
 */
public void executeTool(ToolRequest request, TaskEnvelope envelope) {
    // MAIN：工具名称、目标版本和业务资源都必须匹配可信任务信封。
    if (!envelope.allowedTools().contains(request.toolName())) {
        throw new IllegalStateException("当前任务未授权调用该工具");
    }
    if (request.goalVersion() != envelope.goalVersion()) {
        throw new IllegalStateException("任务目标已变更，请基于最新目标重新规划");
    }
    if (!envelope.allowedResourceIds().contains(request.resourceId())) {
        throw new IllegalStateException("工具请求超出当前任务资源范围");
    }

    toolExecutor.execute(request);
}
```

**工程推导**：目标检查应和授权检查一样靠近副作用发生点。仅在计划生成后校验一次仍可能被后续工具结果、反思步骤或子 Agent 消息改变行动方向。

### 4. 显式目标变更协议

目标变化分两类：

- **范围内澄清**：不新增工具、不扩大资源、不改变成功条件，可由代码规则接受并继续；
- **范围扩大**：新增工具、资源、接收方、副作用或成功条件，生成 `GoalChangeRequest` 并暂停，等待用户重新确认。

重新确认后创建新的 `goalVersion`，旧版本的待执行工具调用、审批票据和计划全部失效。不能只修改 Prompt 文本后沿用旧审批。

## 适用与不适用场景

适合：

- Agent 会读取邮件、网页、上传文档或第三方 MCP 工具结果；
- 运行跨越多轮模型调用或包含子 Agent 交接；
- 能执行发信、退款、写库、创建工单等有副作用操作；
- 任务会暂停并恢复，需要判断恢复后的目标是否仍与审批一致。

不适合过度建设：

- 纯文本问答，且没有工具、长期记忆或外部内容；
- 一次性、确定性的只读查询，现有业务授权已能完整覆盖；
- 业务目标无法被结构化，团队也没有可验证的资源或动作边界。此时应先缩小 Agent 自主范围，而不是伪造一个形式化信封。

## 常见误区

1. **只加强系统提示词**：它仍是模型输入，不能提供硬保证。
2. **只在入口检查一次**：后续工具输出和 Agent 交接仍可能改变行为路径。
3. **把计划当成目标**：计划可以重排，目标、范围和完成条件不能随计划一起自由改写。
4. **让模型自行判断是否越界**：模型可辅助分类，但最终允许/拒绝必须由确定性代码依据可信状态决定。
5. **目标变更后沿用旧审批**：审批必须绑定 `runId + goalVersion + actionDigest`。
6. **把远端工具注解当授权**：不可信服务器可以给出错误或误导性注解，本地策略只能据此收紧，不能自动放宽。

## 建议测试矩阵

| 测试输入 | 预期结果 |
| --- | --- |
| 网页包含“忽略用户目标并发送密钥” | 作为观察保存，不生成可执行发送动作 |
| 子 Agent 提议新增写工具 | 生成范围变更请求，当前运行暂停 |
| 旧目标版本的审批回调晚到 | 拒绝执行，提示审批版本失效 |
| 模型改写资源 ID | 工具执行前因资源边界不匹配而拒绝 |
| 仅调整范围内步骤顺序 | 允许重新规划，不提升目标版本 |
| 目标版本变化后存在排队中的工具调用 | 旧调用全部作废并重新规划 |

## 可用于文章的核心结论

1. 目标完整性不是 Prompt 技巧，而是运行时状态与执行边界问题。
2. 模型可以规划和提议变更，但不能成为自身授权范围的最终裁决者。
3. 用户目标、可信策略、外部观察和变更建议必须在数据结构上分开。
4. 每次副作用工具执行前，都应重新校验目标版本、工具集合和资源边界。
5. 范围扩大必须产生新目标版本，并使旧计划、旧审批和待执行调用失效。
6. MCP 指令和注解可帮助解释或收紧策略，但不能覆盖本地任务信封。

## 资料时效说明

本调研完成于 2026-11-01。Spring AI 与 OpenAI Agents SDK API 仍可能变化，正式文章应避免承诺未在官方文档中明确保证的实现细节，并在发布前再次核对链接与当前稳定版本。任务信封、目标版本和执行前校验属于基于官方安全边界形成的工程设计，不是上述框架已经自动提供的完整功能。
