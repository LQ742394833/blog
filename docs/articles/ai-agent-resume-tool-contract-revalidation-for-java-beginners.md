---
title: AI Agent 恢复前工具契约复核入门：检查点还在，旧计划还能继续执行吗
description: 面向 Java 与 Spring Boot 初学者，讲清 Agent 从检查点恢复时如何复核工具名称、来源与 Schema 指纹，避免旧计划误调用已经变化的新工具。
date: 2026-12-04
tags:
  - AI Agent
  - LLM
  - Spring AI
  - MCP
  - 检查点
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI Agent 恢复前工具契约复核入门：检查点还在，旧计划还能继续执行吗

可恢复执行解决了“任务中断后从哪里继续”，却没有自动解决“恢复时外部工具还是不是原来的工具”。如果 Agent 暂停期间发生应用发布、MCP Server 升级或工具 Schema 变更，直接执行检查点里的旧计划，可能把旧参数交给一个同名但语义已经不同的新工具。

本文给出一个适合 Spring Boot Agent 的最小方案：**形成待执行计划时保存工具契约快照，恢复时主动读取当前工具定义并比较指纹；存在语义漂移时停止旧计划，转入重新规划、显式迁移或人工复核。**

> 版本与边界说明：本文依据 2026-12-04 可访问的 Spring AI、LangGraph、MCP 2025-11-25 与 OWASP 官方资料。框架和协议提供状态持久化、工具定义及工具列表变更通知；文中的 `ToolContractSnapshot`、契约指纹和恢复门禁属于应用侧工程设计，不是这些框架已经内置的统一 API。

## 一、背景：恢复的是旧状态，面对的却是新环境

假设退款 Agent 的运行过程如下：

```text
10:00  Agent 生成计划：调用 refund_order(orderId, reason)
10:01  等待人工审批，运行状态写入检查点
14:00  MCP Server 发布新版本，refund_order 新增必填参数 approvalCode
15:00  审批通过，Agent 从检查点恢复
15:01  执行检查点中保存的旧工具调用
```

检查点本身没有损坏，审批也是真实的，但旧调用已经不再符合当前契约。更危险的情况是：参数结构没有变化，工具权限、资金上限或副作用语义却变了。

LangGraph 的持久化能力可以保存线程状态、支持中断恢复和容错，但其官方文档没有承诺自动保存并复核外部工具定义。Spring AI 则把工具名称、描述和输入 Schema 暴露为 `ToolDefinition`。两者结合后会得到一个重要边界：

> 检查点能证明“状态保存过”，不能证明“状态依赖的工具今天仍与当时相同”。

## 二、小白先理解三个对象

### 1. 检查点

检查点保存 Agent 的可恢复状态，例如消息、计划、已完成步骤、等待原因和业务上下文。它回答的是：“任务应该从哪一步继续？”

### 2. 工具契约

工具契约描述模型和执行层如何认识一个工具。Spring AI 的 `ToolDefinition` 核心包含：

- `name`：工具名称；
- `description`：工具用途与使用条件；
- `inputSchema`：输入参数 JSON Schema。

MCP 的 `tools/list` 还可以返回 `outputSchema`、annotations 和 execution 等信息。描述也属于契约的一部分，因为它会影响模型何时选择工具，不能只比较参数字段。

### 3. 契约指纹

契约指纹是应用对稳定规范化后的关键契约字段计算的摘要，例如 SHA-256。它用于快速判断“检查点依赖的契约”和“恢复时看到的契约”是否一致。

摘要只能发现内容变化，不能证明工具发布者身份。工具来源仍应由受信配置、服务身份和连接认证保证。

## 三、适用场景与不适用场景

### 适用场景

- Agent 会暂停数分钟到数天，期间可能发布新版本；
- 检查点保存了尚未执行的工具调用或计划；
- 工具具有退款、发信、删改数据等副作用；
- 工具来自可独立升级的远程 MCP Server；
- 多实例部署无法保证每个实例都收到工具变更通知。

### 可以简化的场景

- 单次同步、只读且没有检查点的短流程；
- 恢复后必定丢弃旧计划并从头规划；
- 封闭实验环境中的工具不可热更新，发布时也会终止全部旧运行。

这套门禁不是所有聊天请求都需要的通用中间件。它针对的是“跨时间恢复 + 复用旧计划 + 外部工具可变化”这一组合风险。

## 四、检查点应该保存哪些工具信息

不要只保存 `refund_order` 这个名称。最小快照建议包含：

| 字段 | 作用 |
| --- | --- |
| `qualifiedName` | 避免不同服务器出现同名工具 |
| `sourceId` | 标识本地 Bean 或受信 MCP Server |
| `description` | 识别模型选择语义变化 |
| `inputSchema` | 识别参数结构和约束变化 |
| `outputSchema` | 识别后续节点依赖的结果结构变化 |
| `riskLevel` | 识别权限或副作用等级变化 |
| `contractHash` | 对规范化契约进行快速比较 |

```java
/**
 * Agent 检查点依赖的工具契约快照。
 *
 * <p>用于恢复前复核尚未执行的工具计划。该对象由应用持久化，
 * 不是 Spring AI 或 MCP 的内置检查点类型。</p>
 *
 * @param qualifiedName 工具完全限定名称
 * @param sourceId 工具来源标识
 * @param description 影响模型选用工具的说明
 * @param inputSchema 输入参数 Schema
 * @param outputSchema 输出结果 Schema；工具未声明时为空
 * @param riskLevel 工具风险等级
 * @param contractHash 稳定规范化后的 SHA-256 指纹
 */
public record ToolContractSnapshot(
        String qualifiedName,
        String sourceId,
        String description,
        String inputSchema,
        String outputSchema,
        String riskLevel,
        String contractHash) {
}
```

工具实现类的内存地址、抓取时间、JSON 空白和属性输出顺序不应进入指纹，否则重启或格式化就会制造虚假漂移。

## 五、工程落地：恢复前先过契约门禁

恢复流程应当是：

```text
读取检查点和未执行计划
  -> 读取检查点中的工具契约快照
  -> 从当前 ToolCallback 或 MCP tools/list 获取最新定义
  -> 使用相同规则规范化并计算指纹
  -> 逐个复核未执行工具
  -> 一致：允许继续旧计划
  -> 不一致：停止执行，重新规划、迁移或人工复核
```

门禁必须发生在任何待执行工具调用之前，并由执行层强制实施。Prompt 可以告诉模型发生了什么，但模型不能成为是否放行旧调用的权威判断者。

### 1. 从 Spring AI 读取当前工具定义

Spring AI 的 `ToolCallback` 同时持有工具定义与执行逻辑。应用可以从当前允许暴露的回调集合中读取定义，而不是从检查点里的旧工具名直接解析后执行。

```java
/**
 * Agent 恢复前工具契约门禁。
 *
 * <p>核心协作对象是当前发布实际允许使用的 ToolCallback 集合与检查点存储。</p>
 */
@Service
public class ResumeToolContractGate {

    /**
     * 校验检查点依赖的工具契约是否仍与当前定义一致。
     *
     * @param snapshots 检查点保存的工具契约快照
     * @param currentCallbacks 当前发布允许执行的工具回调
     * @throws IllegalStateException 工具缺失、来源变化或契约指纹不一致时抛出
     */
    public void verify(List<ToolContractSnapshot> snapshots,
                       List<ToolCallback> currentCallbacks) {
        Map<String, ToolCallback> currentByName = currentCallbacks.stream()
                .collect(Collectors.toMap(
                        callback -> callback.getToolDefinition().name(),
                        Function.identity()));

        for (ToolContractSnapshot snapshot : snapshots) {
            ToolCallback current = currentByName.get(snapshot.qualifiedName());
            if (current == null) {
                throw new IllegalStateException("恢复失败：计划依赖的工具已不存在："
                        + snapshot.qualifiedName());
            }

            ToolDefinition definition = current.getToolDefinition();
            String currentHash = calculateCanonicalHash(
                    snapshot.sourceId(),
                    definition.name(),
                    definition.description(),
                    definition.inputSchema(),
                    snapshot.outputSchema(),
                    snapshot.riskLevel());

            // MAIN：契约不一致时禁止旧计划进入工具执行器，不能静默适配参数。
            if (!snapshot.contractHash().equals(currentHash)) {
                throw new IllegalStateException("恢复失败：工具契约已经变化："
                        + snapshot.qualifiedName());
            }
        }
    }
}
```

示例中的 `calculateCanonicalHash` 代表项目统一的规范化与摘要能力。它应直接复用项目现有 JSON 工具和摘要工具，不要在多个门禁中各写一套规则。若当前项目没有规范化能力，应建立一个明确可测试的公共实现，而不是对原始 JSON 字符串直接求哈希。

### 2. MCP 工具必须主动重新读取

MCP 2025-11-25 规范允许服务器在声明 `tools.listChanged=true` 后发送 `notifications/tools/list_changed`。这个通知只表示工具列表已经变化，客户端仍要重新调用 `tools/list` 获取完整定义。

Agent 恢复时不能只问“运行期间是否收到过通知”。进程重启、网络中断、实例切换或通知丢失都可能让答案失真。正确做法是主动获取当前工具定义，再进行复核。通知可以及时清除在线缓存，但不是恢复正确性的前提。

## 六、契约变化后怎样处理

不要把所有变化都粗暴归类为“兼容”或“不兼容”。建议采用明确规则：

| 变化 | 默认处理 |
| --- | --- |
| 工具删除、来源改变、风险等级提高 | 阻止恢复，重新规划或人工复核 |
| 新增必填参数、类型变化、枚举收紧 | 阻止旧调用，重新规划 |
| 输出 Schema 改变且后续节点依赖旧字段 | 迁移状态或重新规划 |
| 描述变化 | 默认重新规划，因为选用语义已变化 |
| 仅标题、图标等展示信息变化 | 经明确白名单后可忽略 |

“JSON Schema 看起来向后兼容”不等于业务语义兼容。高风险工具即使 Schema 不变，只要权限、金额上限或副作用改变，也应使用显式版本和人工审核。

契约漂移后有三条合法路径：

1. **重新规划**：丢弃尚未执行的旧步骤，用当前工具重新生成计划；
2. **显式迁移**：由确定性的迁移代码转换旧状态，并记录迁移前后版本；
3. **人工复核**：对高风险或无法自动判断的变化重新审批。

不能静默补默认值、截断参数或吞掉异常后继续执行。新计划和新快照应创建新版本，旧记录必须保留用于审计。

## 七、常见坑

### 1. 只比较工具名

同名工具的描述、Schema、来源、权限和副作用都可能变化。名称只能用于查找候选项，不能作为一致性证明。

### 2. 对原始 JSON 字符串求哈希

属性顺序或空白变化会得到不同摘要。应先按固定规则规范化，只纳入影响执行语义的字段。

### 3. 把 `list_changed` 当成可靠变更日志

它是在线失效通知，不是持久化审计记录。恢复时仍要主动读取当前定义。

### 4. 让模型判断能否继续

模型可以解释差异或协助生成新计划，但放行决定必须由确定性的执行层门禁完成。

### 5. 认为 Schema 兼容就一定安全

Schema 不表达全部业务语义、授权边界和副作用。高风险工具需要额外比较来源、风险等级与显式业务版本。

### 6. 契约漂移后就地覆盖检查点

覆盖会丢失“旧计划依赖了什么”的证据。应保留旧快照，并把迁移或重新规划记录为新的计划版本。

## 八、实践建议

可以按下面的顺序落地：

1. 先为可暂停流程记录工具完全限定名称、来源、描述和输入 Schema；
2. 建立唯一的契约规范化与指纹算法，并用固定样例测试其稳定性；
3. 把复核门禁放在恢复入口与工具执行器之间；
4. 对 MCP 恢复主动执行工具发现，不依赖历史通知；
5. 默认对语义变化失败关闭，只有展示字段可按白名单忽略；
6. 为重新规划、状态迁移和人工复核分别定义显式状态；
7. 在审计日志中记录旧指纹、新指纹、处理结论和操作者，但不记录凭据。

测试至少覆盖：工具被删除、同名工具来源变化、新增必填参数、描述变化、JSON 属性顺序变化、恢复期间 MCP 不可用，以及重新规划后是否生成新的快照版本。

## 九、总结

可恢复 Agent 不只要保存状态，还要保存状态所依赖的外部契约。一个可靠的恢复流程应做到：

- 检查点记录未执行计划依赖的工具契约快照；
- 恢复时主动读取当前 Spring AI 或 MCP 工具定义；
- 对规范化后的名称、来源、描述和 Schema 计算并比较指纹；
- 契约发生语义变化时停止旧计划；
- 通过重新规划、显式迁移或人工复核继续，而不是静默适配；
- 保留新旧计划与契约快照，形成可追溯审计链。

最值得记住的一句话是：**恢复检查点之前先恢复对外部世界的认识；旧状态能够读出来，不代表旧动作今天仍然可以安全执行。**

## 参考资料

- [Spring AI：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [LangGraph：Persistence](https://docs.langchain.com/oss/python/langgraph/persistence)
- [Model Context Protocol 2025-11-25：Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
- [MCP TypeScript SDK：Notifications](https://ts.sdk.modelcontextprotocol.io/v2/servers/notifications)
- [OWASP ASI02：Tool Misuse and Exploitation](https://genai.owasp.org/agentic-applications-2026/asi02-tool-misuse-and-exploitation/)
- [OWASP：Securing Agentic Applications Guide 1.0](https://genai.owasp.org/download/49059/?tmstv=1753666640)
