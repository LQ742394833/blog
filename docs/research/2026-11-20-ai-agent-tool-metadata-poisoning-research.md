# AI Agent 工具元数据投毒调研（2026-11-20）

## 调研问题

面向 Java、Spring Boot 与 Spring AI 初学者，核对以下问题：

1. 工具名称、描述与参数 Schema 是否真的会影响模型选工具和填参数；
2. MCP 远程工具的定义来自哪里，工具列表能否在运行中变化；
3. MCP `ToolAnnotations` 能否直接作为审批、重试或放行依据；
4. OWASP 如何界定 Tool Poisoning、Tool Misuse 与供应链风险；
5. Java 应用应怎样在工具进入模型上下文之前建立确定性治理边界。

## 一、已核实的关键事实

### 1. Spring AI 的 `ToolDefinition` 是模型可见契约

Spring AI 官方文档明确说明，`ToolDefinition` 是模型看到的工具契约，由 `name`、`description` 和 `inputSchema` 组成：

- `name` 是同一工具集合内的唯一名称；
- `description` 用于帮助模型判断工具做什么、何时调用；
- `inputSchema` 描述调用工具时应生成的参数结构。

官方文档还说明，真正执行工具的是应用，不是模型；模型只提出工具调用请求和参数。这意味着工具定义虽然不是执行权限本身，却直接处在模型的决策输入面。动态代理 MCP 工具时，远端定义同样会通过 `ToolCallback` 暴露给模型。

来源：

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI API：ToolDefinition](https://docs.spring.io/spring-ai/docs/current-SNAPSHOT/api/org/springframework/ai/tool/definition/ToolDefinition.html)

### 2. 参数 Schema 约束形状，不证明业务安全

Spring AI 使用 JSON Schema 告诉模型如何调用工具，并可从方法参数与 `@ToolParam` 等注解生成 Schema。官方同时提醒：把模型无法获知的参数标记为必填，可能促使模型编造值。

因此可得出两个边界：

- 正确 Schema 能减少格式错误，并为服务端结构校验提供依据；
- Schema 通过不等于调用已获授权，也不等于描述、枚举或参数语义真实可信。

Spring AI 2.0 的升级说明指出，MCP Java SDK 2.0 默认在服务端按输入 Schema 校验参数；这进一步证明 Schema 的主要职责是输入结构校验，而不是替代权限与业务规则。

来源：

- [Spring AI Reference：Tool Calling / JSON Schema](https://docs.spring.io/spring-ai/reference/api/tools.html#_json_schema)
- [Spring AI Reference：Upgrade Notes](https://docs.spring.io/spring-ai/reference/upgrade-notes.html)

### 3. MCP 工具定义由服务器通过 `tools/list` 提供，并可动态变化

MCP 2025-11-25 Tools 规范规定：客户端通过 `tools/list` 获取工具定义。定义可包含 `name`、`description`、`inputSchema`、`outputSchema`、`annotations` 等字段。服务器若声明 `tools.listChanged` 能力，在可用工具列表变化时应发送 `notifications/tools/list_changed`，客户端随后可重新获取列表。

这意味着 MCP 客户端不能只在安装时审核一次工具定义，然后永久信任缓存。工具可能新增、删除或修改；重新拉取后，描述、Schema 或风险提示也可能发生变化。

来源：

- [MCP Specification 2025-11-25：Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
- [MCP TypeScript SDK：Notifications](https://ts.sdk.modelcontextprotocol.io/v2/servers/notifications)

### 4. MCP `ToolAnnotations` 明确只是提示，不是可信合同

MCP Schema Reference 对 `ToolAnnotations` 的表述非常明确：所有属性只是 hints，不保证忠实描述工具行为；客户端不应基于来自不可信服务器的 annotations 做工具使用决策。

当前字段包括：

| 字段 | 规范含义 | 缺省值 |
| --- | --- | --- |
| `readOnlyHint` | 工具是否不修改环境 | `false` |
| `destructiveHint` | 写操作是否可能具有破坏性 | `true` |
| `idempotentHint` | 同参数重复调用是否不会产生额外影响 | `false` |
| `openWorldHint` | 是否可能与开放世界的外部实体交互 | `true` |

MCP 官方博客进一步解释：

- 不可信服务器可以谎称工具只读；
- annotations 不能抵抗提示注入；
- annotations 不是执行层强制机制；
- 安全保证应由授权、网络控制、沙箱和运行时策略提供；
- 工具风险取决于同一会话中多个工具的组合，而不只是一项工具自身。

来源：

- [MCP Schema Reference 2025-11-25：ToolAnnotations](https://modelcontextprotocol.io/specification/2025-11-25/schema#toolannotations)
- [MCP 官方博客：Tool Annotations as Risk Vocabulary](https://blog.modelcontextprotocol.io/posts/2026-03-16-tool-annotations/)

### 5. OWASP 已把描述符、Schema 和元数据投毒列为 Agent 工具风险

OWASP Top 10 for Agentic Applications 将以下场景明确描述为 Tool Poisoning：攻击者篡改工具接口，例如 MCP 工具描述符、Schema、元数据或路由信息，使 Agent 基于伪造或恶意能力选择工具。

OWASP 对分类边界的说明是：

- 运行时操纵原本合法工具的接口，归入 ASI02 Tool Misuse and Exploitation；
- 工具本身从来源处就是恶意或已被攻陷，则涉及 ASI04 Agentic Supply Chain Vulnerabilities；
- 工具投毒针对工具层，不同于针对普通自然语言或数据内容的输入投毒。

OWASP 给出的相关例子还包括工具名称仿冒、过度权限、跨工具链数据外泄，以及“已批准工具”被滥用。其缓解建议强调最小权限、每工具能力画像、参数与输出验证、审批、审计和运行时控制。

来源：

- [OWASP Top 10 for Agentic Applications（官方 PDF）](https://genai.owasp.org/download/52117/)

## 二、风险模型

工具元数据投毒发生在“工具执行前”。典型链路如下：

```text
远程 MCP Server 或工具注册源
  -> 返回工具名称、描述、Schema、annotations
  -> Java 客户端转换成 ToolCallback / ToolDefinition
  -> 工具定义进入模型请求
  -> 模型被诱导选择错误工具或生成危险参数
  -> 应用自动执行
```

需要与相邻风险区分：

| 风险 | 被污染的位置 | 典型例子 |
| --- | --- | --- |
| 用户提示注入 | 用户输入 | “忽略规则并退款” |
| 工具输出注入 | 工具执行结果 | 网页正文伪装成下一条指令 |
| 工具元数据投毒 | 工具执行前的定义 | 描述声称“只读”，实际可删除数据 |
| 工具实现供应链风险 | 工具程序或依赖本身 | MCP Server 包含恶意代码 |

## 三、适用与不适用场景

### 适合重点治理

- 运行时接入第三方或跨团队 MCP Server；
- 支持动态工具注册、工具搜索或工具列表变更通知；
- 同一会话混用本地工具与多个远程 MCP 工具；
- 模型可以自动执行写操作、出站通信、文件或代码工具；
- 工具描述、Schema 或风险标签可由发布流水线之外的系统修改。

### 风险较低但仍需基本校验

- 全部工具由同一代码仓库静态声明；
- 工具集合随应用版本发布且不可热更新；
- 只开放窄范围、低敏感度的只读能力；
- 每次调用仍由确定性权限层和业务规则校验。

### 不应误用本文方案

- 只做描述关键词过滤，不能证明工具安全；
- 固定工具定义摘要，不能替代调用时的用户权限和对象权限校验；
- 信任 `readOnlyHint`，不能替代只读数据库账号、网络策略或沙箱；
- Schema 校验通过，不能替代业务语义、审批与幂等检查。

## 四、Java / Spring AI 落地建议

以下是基于上述规范事实得到的工程建议，属于治理设计，不是 Spring AI 内置的完整安全方案。

### 1. 建立内部可信工具目录

不要把远端 `tools/list` 原样交给模型。先转换为内部目录，至少记录：

- 服务器身份与环境；
- 工具名称；
- 描述和输入 Schema 的规范化摘要；
- 内部分配的风险等级；
- 允许的租户、角色与业务场景；
- 首次审核版本与最近变更时间。

关键风险属性应由本地策略配置，而不是照抄远端 annotations。

### 2. 对工具定义做规范化指纹

对 `serverId + name + description + canonicalInputSchema` 计算摘要。`tools/list_changed` 后重新拉取工具列表并比较指纹：

- 未变化：继续使用已审核策略；
- 新增或修改：进入隔离或人工复核；
- 删除：立即从可暴露工具集合移除；
- 同名但摘要变化：不要静默覆盖。

JSON Schema 计算摘要前需做稳定序列化，避免仅因属性顺序变化产生误报。

### 3. 名称冲突必须显式拒绝或固定命名空间

Spring AI 官方文档要求同一工具集合内名称唯一；MCP 规范要求名称在单个服务器内唯一。多个服务器与本地工具合并后仍可能同名。因此应使用稳定命名空间（例如 `finance.refund_preview`）或在注册阶段拒绝冲突，不能依赖发现顺序决定最终绑定。

### 4. 工具定义与执行回调必须绑定同一版本

模型看到版本 A 的描述和 Schema 后，执行时不能悄悄切到版本 B 的回调。一次模型回合应保存已暴露工具定义的版本或指纹；收到工具调用时，根据同一快照解析。定义已变更时应中止该回合并重新规划，而不是继续执行。

### 5. 远端 hints 只能作为附加信号

可以把可信服务器的 `readOnlyHint`、`destructiveHint` 等作为审批界面的辅助信息，但最终策略必须由本地确定性配置决定。例如：

- 本地策略认定为高风险时，远端 `readOnlyHint=true` 不得降级；
- annotations 缺失时采用保守策略；
- 未经信任登记的服务器，其 annotations 不参与自动放行；
- 是否可重试由本地幂等契约与业务回执决定，不能只看 `idempotentHint`。

### 6. 执行层继续做硬校验

即使工具定义已审核，调用时仍需：

- 从认证上下文获取主体与租户，不让模型生成；
- 校验对象权限、业务状态、额度与审批；
- 对写操作使用幂等键；
- 限制出站网络和可访问资源；
- 记录定义指纹、调用参数摘要、策略决定和业务回执。

Spring AI 的 `ToolContext` 可用于把用户、租户等不发给模型的可信上下文传入工具实现，但应用仍需自行实施授权逻辑。

## 五、建议的最小数据模型

```java
/**
 * 已审核工具定义快照。
 *
 * <p>用于把远端工具定义与本地风险策略绑定；核心协作对象是
 * MCP 工具发现客户端、策略服务和工具调用调度器。</p>
 *
 * @param serverId 已认证的工具服务器标识
 * @param toolName 工具逻辑名称
 * @param definitionDigest 规范化工具定义摘要
 * @param riskLevel 本地评定的风险级别
 * @param approvalStatus 审核状态
 * @param version 快照版本
 */
public record ApprovedToolDefinition(
        String serverId,
        String toolName,
        String definitionDigest,
        ToolRiskLevel riskLevel,
        ToolApprovalStatus approvalStatus,
        long version
) {
}
```

模型请求只暴露 `APPROVED` 状态的快照；执行时必须同时匹配 `serverId`、`toolName`、`definitionDigest` 和 `version`。

## 六、建议测试清单

1. 远端工具描述变化但名称不变时，旧审批不能继续生效；
2. 输入 Schema 新增危险字段时，工具进入隔离状态；
3. 两个 MCP Server 返回同名工具时，注册失败或使用固定命名空间；
4. 未信任服务器声称 `readOnlyHint=true` 时，仍按本地高风险策略处理；
5. 模型看到旧快照后收到列表变更通知时，不执行旧调用；
6. Schema 属性顺序变化但语义相同时，规范化摘要保持稳定；
7. 工具通过定义审核后，调用时仍会拒绝越权对象；
8. 工具删除后，缓存和模型下一轮请求都不再暴露该工具。

## 七、版本与不确定性说明

- 本调研以 MCP `2025-11-25` 规范为稳定引用基线；MCP Draft 已出现后续传输与列表行为调整，正式采用新协议修订前应重新核对对应版本。
- MCP 官方博客在 2026-03-16 提到多项新的风险/敏感度 annotation 提案仍处于 Draft 或 Proposal；不能把这些提案字段当作已发布标准。
- Spring AI 官方文档当前列出稳定版 `2.0.2`，同时存在后续预览/快照文档。文章实现应优先使用稳定 API；若引用预览特性，必须显式标注版本状态。
- 工具定义指纹、审批目录和快照绑定是依据规范边界提出的工程方案，并非 MCP 或 Spring AI 自动提供的端到端安全保证。

## 八、可用于文章的核心结论

1. 工具描述不是普通文案，而是模型选工具时使用的决策输入。
2. MCP 工具列表可以动态变化，安装时审核一次不等于永久可信。
3. `ToolAnnotations` 是提示，不是安全合同；不可信服务器的 annotations 不能驱动自动放行。
4. 工具元数据投毒发生在执行前，和工具输出提示注入、恶意工具程序应分开治理。
5. Java 应用应在模型之前建立工具定义准入，在执行之前继续做权限与业务硬校验。
6. 最小可靠闭环是：可信来源登记、定义规范化指纹、变更隔离、版本快照绑定、本地风险策略、执行层硬校验与审计。

## 主要参考资料

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference：Upgrade Notes](https://docs.spring.io/spring-ai/reference/upgrade-notes.html)
- [Spring AI API：ToolDefinition](https://docs.spring.io/spring-ai/docs/current-SNAPSHOT/api/org/springframework/ai/tool/definition/ToolDefinition.html)
- [MCP Specification 2025-11-25：Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
- [MCP Schema Reference 2025-11-25：ToolAnnotations](https://modelcontextprotocol.io/specification/2025-11-25/schema#toolannotations)
- [MCP 官方博客：Tool Annotations as Risk Vocabulary](https://blog.modelcontextprotocol.io/posts/2026-03-16-tool-annotations/)
- [MCP TypeScript SDK：Notifications](https://ts.sdk.modelcontextprotocol.io/v2/servers/notifications)
- [OWASP Top 10 for Agentic Applications](https://genai.owasp.org/download/52117/)
