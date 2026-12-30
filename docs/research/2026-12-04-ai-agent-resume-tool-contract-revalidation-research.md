# AI Agent 恢复前工具契约复核研究

## 研究目标

为文章“AI Agent 从检查点恢复时，旧计划引用的工具定义已经变化，怎样在恢复前复核工具契约并决定继续、迁移或重新规划”核对一手资料。本文档区分“官方资料明确说明的事实”和“基于这些事实形成的应用侧工程方案”。

## 一、与既有选题的边界

- “可恢复执行”主要回答状态怎样持久化、任务怎样从检查点继续。
- “工具契约版本治理”主要回答工具输入输出 Schema 怎样演进。
- “工具目录缓存漂移”主要回答运行中的工具发现结果怎样刷新。
- 本选题只讨论三者交叉处：**恢复动作发生时，检查点依赖的旧工具契约与当前可执行工具集不一致，能否继续执行旧计划。**

## 二、官方事实

### 1. LangGraph 检查点用于保存线程状态并支持中断恢复

LangGraph 官方 Persistence 文档说明，checkpointer 保存线程的图状态快照，可用于会话连续性、人工介入、时间旅行和容错；持久化使 Agent 能在中断或失败后继续。官方文档没有声明检查点会自动保存并复核外部工具的定义版本。

来源：

- [LangGraph Persistence](https://docs.langchain.com/oss/python/langgraph/persistence)

文章可据此陈述：“检查点能恢复状态”是框架能力；“恢复时工具还是不是原来的工具”需要应用额外管理。后一句属于工程推导，不能写成 LangGraph 内置保证。

### 2. Spring AI 的工具契约由名称、描述和输入 Schema 组成

Spring AI 官方 Tool Calling 文档把 `ToolDefinition` 定义为模型可见的工具契约，核心字段是 `name()`、`description()`、`inputSchema()`；`ToolCallback` 同时携带工具定义与实际执行逻辑。Spring AI 支持通过 `ToolCallbackResolver` 按名称动态解析工具，也支持本地工具与 MCP 工具组合。

官方资料还说明：

- 工具名称在提供给模型的工具集合中必须唯一；
- MCP 工具由 `ToolCallbackProvider` 动态提供，客户端需要显式接入；
- 自行组合本地与 MCP 工具、绕过 `ChatClient` 时，应自行调用 `ToolCallingChatOptions.validateToolCallbacks(...)` 检查合并结果；
- 名称解析回退默认关闭，开启后解析器中可见的工具可能被按名称执行，因此需要谨慎控制暴露范围。

来源：

- [Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)

这些事实说明“只把工具名写进检查点”不足以证明恢复后的执行目标与原来一致：名称未变时，描述、输入 Schema 或实现仍可能变化。

### 3. MCP 明确定义工具发现、Schema 和工具列表变更通知

MCP 2025-11-25 Tools 规范规定：

- `tools/list` 返回工具名称、描述、`inputSchema`，还可包含 `outputSchema`、annotations 和 execution 等信息；
- 工具输入 Schema 必须是有效 JSON Schema；
- 声明 `tools.listChanged=true` 的服务器在工具列表变化时应发送 `notifications/tools/list_changed`；
- 收到变更通知的客户端需要重新获取工具列表，通知本身不携带完整的新工具定义；
- 如果工具提供 `outputSchema`，服务端必须返回符合 Schema 的结构化结果，客户端应校验该结果。

来源：

- [MCP 2025-11-25：Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
- [MCP TypeScript SDK：Notifications](https://ts.sdk.modelcontextprotocol.io/v2/servers/notifications)

版本提醒：截至 2026-12-04，可访问的 MCP 2026-07-28 新版本资料已引入新的无状态协议与列表缓存语义；博客若以 2025-11-25 为示例，应明确版本。无论协议版本如何，恢复门禁不应只依赖“是否收到通知”，因为 Agent 可能在离线期间错过通知，恢复时仍应主动读取当前工具定义。

### 4. OWASP 建议约束工具、使用类型化契约并监控 Schema 等不变量

OWASP Agentic Applications 资料建议对每个工具实施最小权限、限制能力与数据范围；近期 Agentic Top 10 材料还建议使用完全限定的工具名和版本固定、类型化且版本化的消息 Schema，并持续监控包括 Schema 在内的不变量。OWASP 的安全指南也建议对工具参数与输出实施严格 Schema 校验。

来源：

- [OWASP ASI02：Tool Misuse and Exploitation](https://genai.owasp.org/agentic-applications-2026/asi02-tool-misuse-and-exploitation/)
- [OWASP Top 10 for Agentic Applications 2026](https://genai.owasp.org/wp-content/uploads/2026/11/OWASP-Top-10-for-Agentic-Applications-2026-12.6-1-1.pdf)
- [OWASP Securing Agentic Applications Guide 1.0](https://genai.owasp.org/download/49059/?tmstv=1753666640)

## 三、应用侧工程推导

以下方案不是 Spring AI、LangGraph 或 MCP 的标准内置字段，而是根据上述事实形成的工程设计。

### 1. 检查点应保存“依赖快照”，而不只是工具名

建议在每次形成待执行计划或进入可恢复等待状态时，保存：

- 工具来源标识：本地 Bean、MCP 服务器规范化标识等；
- 工具完全限定名称；
- 输入 Schema；
- 若业务依赖结构化结果，则保存输出 Schema；
- 影响模型选工具语义的描述、annotations 或风险等级；
- 对上述字段稳定规范化后的 SHA-256 指纹。

不应把工具实现类的内存地址、JSON 属性输出顺序、抓取时间等非语义字段加入指纹，否则会产生无意义漂移。

### 2. 恢复门禁必须在任何待执行工具调用之前完成

推荐顺序：

1. 读取检查点及其工具契约指纹；
2. 从当前 `ToolCallback` 集合或 MCP `tools/list` 主动获取最新定义；
3. 以相同规则规范化并计算当前指纹；
4. 对计划尚未执行的工具逐一比较；
5. 完全一致才允许继续原计划；不一致则进入“重新规划、显式迁移或人工复核”状态；
6. 重新规划后生成新的计划版本和契约快照，不能覆盖旧审计记录。

恢复检查应放在执行层门禁，而不能只写进 Prompt 让模型自行判断。

### 3. 漂移处理应按语义分级

| 变化 | 默认处理建议 | 原因 |
| --- | --- | --- |
| 工具被删除、来源改变、风险级别提高 | 阻止恢复，重新规划或人工处理 | 原计划目标已不可证明 |
| 必填参数新增、字段类型或枚举收紧 | 阻止旧调用，重新规划 | 旧参数可能不再合法 |
| 输出 Schema 改变且后续节点依赖旧字段 | 阻止继续，迁移状态或重新规划 | 后续状态读取可能错误 |
| 仅标题、图标等展示字段变化 | 可按明确白名单忽略 | 不影响调用语义 |
| 描述变化 | 默认重新规划 | 描述影响模型何时选择该工具，不能一律视为无害 |

“向后兼容”不能仅通过 JSON Schema 结构自动推断。工具业务语义、权限和副作用可能在 Schema 不变时变化，因此高风险工具更适合显式版本与人工审核。

### 4. `list_changed` 只能触发失效，不能替代恢复时复核

变更通知适合让在线客户端标记工具目录缓存失效，但不能作为恢复安全证明：进程重启、网络中断、跨实例部署或通知丢失都可能使客户端没有观察到变化。因此恢复时应主动重新读取当前定义；通知是优化机制，不是正确性前提。

### 5. 最小 Java 数据模型建议

文章可以用下列对象表达边界，不需要声称是框架 API：

```java
/**
 * Agent 检查点依赖的工具契约快照。
 *
 * <p>该对象由应用持久化，用于恢复前复核，不是 Spring AI 内置类型。</p>
 *
 * @param qualifiedName 工具完全限定名称
 * @param sourceId 工具来源标识
 * @param inputSchema 输入参数 Schema
 * @param outputSchema 输出结果 Schema；没有时为空
 * @param contractHash 稳定规范化后的 SHA-256 指纹
 */
public record ToolContractSnapshot(
        String qualifiedName,
        String sourceId,
        String inputSchema,
        String outputSchema,
        String contractHash) {
}
```

Java 示例应强调：读取 `ToolCallback.getToolDefinition()` 得到当前名称、描述和输入 Schema；MCP 工具还要从 provider 获取当前回调集合。JSON 规范化与哈希属于应用实现，Spring AI 不会自动为检查点生成契约指纹。

## 四、适用与不适用边界

### 适用

- Agent 会暂停数分钟到数天，期间可能发生部署或 MCP 工具更新；
- 检查点中保存了尚未执行的工具计划；
- 工具有副作用，错误恢复可能产生退款、发信、删改数据等后果；
- 多实例或远程 MCP 环境无法保证变更通知绝不丢失。

### 不适用或可简化

- 单次同步、只读、无检查点的短流程；
- 检查点恢复后必定从头重新规划，且不会复用任何旧工具调用；
- 完全封闭、不可热更新且发布时会清空所有旧运行的实验环境。

## 五、常见误区

1. **只比较工具名。** 同名工具的 Schema、描述、权限或副作用仍可能变化。
2. **收到过 `list_changed` 就认为目录最新。** 通知只表示列表失效，客户端仍需重新执行 `tools/list`。
3. **Schema 兼容就直接继续。** Schema 不表达全部业务语义和授权边界。
4. **让模型自己决定旧计划是否还能执行。** 模型不应成为恢复安全门禁的权威判断者。
5. **漂移后静默替换参数或返回默认值。** 这会掩盖契约冲突，应显式重新规划或失败。
6. **哈希原始 JSON 字符串。** 属性顺序和格式差异会造成伪漂移，应先稳定规范化。

## 六、文章可采用的核心结论

> 检查点只能证明“状态保存过”，不能证明“状态依赖的工具今天仍与当时相同”。可恢复 Agent 在继续任何旧计划前，应把检查点中的工具契约快照与当前工具定义重新对账；发现语义漂移时，默认停止旧计划并重新规划，而不是让旧参数勉强适配新工具。

