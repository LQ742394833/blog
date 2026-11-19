# AI Agent 澄清门禁调研

## 推荐文章主题

《AI Agent 澄清门禁入门：关键信息没说清，先别调用有副作用工具》

建议文件名：`ai-agent-clarification-gate-for-java-beginners.md`

## 工程问题与选题边界

典型场景是用户说“把报告发给客户”“取消那个订单”“把会议改到下午”，但收件人、订单号、日期、时区或影响范围并不唯一。模型可能为了满足工具的必填 JSON Schema 自行补齐参数，随后触发不可逆或高代价动作。

本文应聚焦：**应用如何在有副作用工具执行前识别关键参数缺失或歧义，把运行切换到等待澄清状态，并仅在用户明确补充后重新校验和执行。**

需要与相邻主题明确区分：

- 澄清不是审批。澄清回答“到底要操作哪个对象、以什么参数操作”；审批回答“参数已经明确后，是否允许执行”。二者可以连续出现，但不能合并成一次含糊的“确定吗”。
- 澄清不是普通 Bean Validation。格式、长度和枚举校验只能证明值符合结构，不能证明“张经理”唯一指向哪位联系人，或“明天下午”对应哪个时区与时刻。
- 澄清不是让模型在 Prompt 中自觉提问。Prompt 可以改善行为，但副作用工具仍需应用侧确定性门禁。
- 本文不重复已有工具参数语义校验文章。语义校验侧重“给定参数是否满足业务规则”；澄清门禁侧重“用户意图是否足以唯一、明确地生成这些参数，以及缺失时如何暂停并收集补充信息”。

## 一手资料核验

### 1. MCP Elicitation 为运行中的补充信息请求提供标准协议

MCP 2025-11-25 规范定义 `elicitation/create`：服务器可以在其他 MCP 能力的交互过程中，经客户端向用户请求额外信息。协议支持两种模式：

- `form`：在客户端内收集结构化数据，可用受限 JSON Schema 描述和校验响应；
- `url`：把用户引导到外部 URL 完成不应经过 MCP 客户端的敏感交互。

Form 模式的 `requestedSchema` 被有意限制为扁平对象和基础类型，支持字符串、数值、布尔值以及单选/多选枚举等。客户端可以据此生成表单、在发送前校验输入并提供更清楚的引导。响应采用三态：`accept`、`decline`、`cancel`，服务端必须把拒绝和取消视作不同结果处理。

这为“候选联系人有两个，请用户选择一个”或“补充日期、时区、收件人”等澄清场景提供了协议基础。但规范没有替应用判断哪些字段属于业务关键字段，也没有自动保证用户回答与当前命令、当前身份或最新业务状态绑定；这些仍属于应用职责。

官方来源：

- [MCP 2025-11-25 规范：Elicitation](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation)

### 2. MCP 对澄清交互给出了重要安全边界

Elicitation 规范明确要求：

- Form 模式不得请求密码、API Key、访问令牌或支付凭据等敏感秘密；这类交互必须使用 URL 模式；
- 客户端应明确展示哪个服务器正在请求信息，提供拒绝与取消选项，并允许用户在提交前检查和修改 Form 响应；
- URL 模式必须展示目标域名并在跳转前取得同意；
- 澄清状态不能只与会话 ID 关联，服务端必须安全地绑定到具体用户；远程服务器应尽可能从 MCP 授权凭据推导用户身份。

因此文章不能建议把 OAuth Token、银行卡号或 API Key 当成普通澄清字段，也不能把 `conversationId` 当作澄清答案的所有权证明。

官方来源：

- [MCP 2025-11-25 规范：Elicitation 安全与状态要求](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation#security-considerations)

### 3. Spring AI 的工具 Schema 能表达必填项，但不能消除歧义

Spring AI 官方 Tool Calling 文档说明：`ToolDefinition` 包含工具名称、描述和输入 JSON Schema；方法型工具会从参数生成 Schema。参数默认都是必填项，可通过 `@ToolParam(required = false)` 或 `@Nullable` 标记为可选。官方还特别提醒：如果参数被标成必填，而模型没有办法确定其值，模型可能会编造一个值。

这条官方提醒直接支撑澄清门禁的必要性：

- `required` 只表示调用契约要求字段存在，不表示用户已经明确提供该字段；
- JSON Schema 能约束类型、枚举和格式，但“值存在”不等于“业务指代唯一”；
- 不能为了让 Schema 校验通过而让模型猜测订单号、收件人、金额、日期或时区。

Spring AI 还提供自定义 `ToolAdvisor` 的循环扩展点，包括每轮调用前后的钩子；官方列出的用途包含在破坏性工具执行前暂停并等待人工确认。可据此推导：应用可以在工具执行边界加入澄清检查，但“澄清状态机”不是 Spring AI 内置成品能力，需要项目自行建模。

官方来源：

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)

### 4. OpenAI Agents SDK 证明了副作用工具可在执行前暂停、持久化并恢复

OpenAI Agents SDK 的 Human-in-the-loop 文档定义了工具审批中断：工具可以通过 `needs_approval` 声明执行前需要人工决定；运行结果通过 `interruptions` 暴露待处理项；应用可把结果转换成可序列化的 `RunState`，作出批准或拒绝后恢复原运行。SDK 对无法安全检查的参数采取 fail-closed 行为，要求人工处理。

Tool Guardrails 文档还说明，输入工具 Guardrail 在工具执行前运行，可以跳过调用、替换结果消息或触发阻断；需要时也可配置为在审批中断之前执行一次，并在批准后、真正执行前再次检查。

这些事实可以支撑本文的通用状态机设计：副作用动作无需在首次模型请求中强行完成，应用可以在执行前阻断并恢复。但需准确表述：Agents SDK 的官方 HITL 机制主要解决批准/拒绝，不等同于 MCP Elicitation 的结构化补充信息协议；把它用于“澄清后恢复”是应用层组合方案，不应写成 SDK 已内置澄清表单。

官方来源：

- [OpenAI Agents SDK：Human-in-the-loop](https://openai.github.io/openai-agents-python/human_in_the_loop/)
- [OpenAI Agents SDK：Guardrails](https://openai.github.io/openai-agents-python/guardrails/)

## 可用于文章的工程推导

以下内容是基于上述官方能力形成的应用侧设计，不应归因于任何单一框架：

### 1. 将工具调用前置为四态决策

```text
READY             参数明确且业务对象唯一，可以进入后续授权/审批
NEEDS_CLARIFY     缺失或歧义，生成澄清问题并暂停
DECLINED          用户明确拒绝补充信息，终止当前动作
CANCELLED         用户关闭或放弃交互，保留可解释的取消结果
```

不要把 `DECLINED`、`CANCELLED` 转成空字符串或默认值继续执行。

### 2. 关键字段由业务规则定义，不由模型置信度决定

例如发送邮件至少需要唯一收件人、主题、正文和发送身份；修改会议至少需要唯一会议、明确的新时间与时区。模型输出“置信度 0.95”不能代替数据库唯一解析和业务约束。

### 3. 澄清请求必须绑定原始动作快照

建议保存：`runId`、`pendingActionId`、工具名、候选参数、缺失字段、候选集合版本、用户 ID、租户 ID、创建时间和过期时间。用户补充后必须重新读取业务对象并重新校验；不能直接执行数分钟前缓存的旧候选结果。

### 4. 澄清与审批按顺序分层

推荐顺序：

```text
模型提出工具意图
  -> 参数结构校验
  -> 业务对象解析与歧义检测
  -> 必要时澄清并暂停
  -> 澄清后重新解析、重新校验
  -> 权限与策略校验
  -> 必要时风险审批
  -> 执行工具
```

先审批一个尚未明确的动作，会让用户不知道自己批准了什么；澄清完成也不代表高风险动作已经获得授权。

### 5. Java / Spring Boot 示例应保持版本中立

文章可用应用层记录表达门禁结果，避免声称 Spring AI 已提供同名 API：

```java
public record ClarificationDecision(
        Status status,
        String pendingActionId,
        List<ClarificationField> fields
) {
    public enum Status {
        READY,
        NEEDS_CLARIFICATION,
        DECLINED,
        CANCELLED
    }
}
```

执行器只接受 `READY`，其余状态必须返回上层交互流程。实际工具方法仍应做最终业务校验，防止澄清后对象状态发生变化。

## 文章应避免的错误表述

- 不要写“JSON Schema 会自动让模型向用户提问”；Schema 描述调用契约，不保证可靠澄清。
- 不要把 MCP Elicitation 描述为所有 Agent 框架通用的内置 UI；它是 MCP 客户端与服务器间的协议能力，并且需要能力协商。
- 不要把 OpenAI Agents SDK 的审批中断直接称为 Elicitation；两者解决的问题与交互数据不同。
- 不要建议模型用默认订单、最近联系人、服务器默认时区或第一条搜索结果静默补齐高影响参数。
- 不要在 Form Elicitation 中收集密码、Token、API Key 或支付凭据。
- 不要在用户澄清后跳过权限、风险审批和执行前的最新状态复核。

## 结论

官方资料共同支持三点：工具 Schema 不能替代意图澄清；运行可以在工具执行前暂停并等待用户；MCP 已提供结构化补充信息的标准交互协议。工程上应把澄清设计成确定性的应用门禁和可恢复状态，而不是依赖 Prompt 要求模型“信息不足时主动问一句”。
