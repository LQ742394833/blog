---
title: AI Agent 运行状态版本迁移入门：新版本发布后，旧任务还能安全恢复吗
description: 面向 Java 与 Spring Boot 开发者，讲清 Agent 持久化状态、工作流代码和工具契约升级后，如何安全恢复旧任务。
date: 2026-10-27
tags:
  - AI Agent
  - LLM
  - Spring AI
  - LangGraph
  - 状态迁移
category: Agent 架构与编排
domain: agent-architecture
level: L3-进阶
articleType: deep-dive
---

# AI Agent 运行状态版本迁移入门：新版本发布后，旧任务还能安全恢复吗

给 Agent 加上检查点之后，应用重启不再意味着任务从头再来。但新的问题很快会出现：周一保存的任务状态，到了周三已经经历一次发布；字段、节点和工具参数都变了，最新代码还能直接恢复它吗？

答案是：**有 checkpoint 只代表状态被保存了，不代表新版本仍能正确解释它。** 安全恢复还需要状态结构兼容、控制流兼容、运行时代码兼容，以及工具副作用不会被重复执行。

本文以“客服 Agent 等待人工审批期间发布新版本”为例，说明 Java / Spring Boot 项目如何建立显式版本契约、逐版本迁移和恢复门禁。

## 一、背景：最危险的状态不是读不出来，而是读错了还能继续跑

假设客服 Agent 的旧流程如下：

```text
读取工单 -> 生成退款方案 -> 等待审批 -> 执行退款 -> 写回工单
```

任务暂停在“等待审批”后，团队发布了新版本：

- `refundAmount` 从分改成元；
- `APPROVED` 被拆成 `RISK_APPROVED` 和 `BUSINESS_APPROVED`；
- `executeRefund` 工具新增 `reasonCode` 参数；
- “执行退款”前增加了风险复核节点。

如果新版本只是把旧 JSON 反序列化，再给缺失字段补默认值，程序可能顺利启动，却绕过新风险节点、把 10000 分当成 10000 元，或者重复执行已经提交的退款。

因此，Agent 状态升级最重要的目标不是“尽量兼容”，而是：**只有在系统能够证明旧状态含义、恢复位置和既有副作用都明确时，才允许自动续跑。**

## 二、小白先分清四个容易混淆的版本

一次可恢复 Agent 运行至少涉及四类版本：

| 版本 | 描述什么 | 变化示例 |
| --- | --- | --- |
| 状态结构版本 | 持久化字段及其业务含义 | 金额单位变化、枚举拆分 |
| 工作流定义版本 | 节点、分支和恢复位置 | 新增复核节点、节点改名 |
| 工具目录版本 | 工具名称、参数 Schema 和执行语义 | 退款工具新增原因码 |
| 运行时版本 | 能解释上述状态的应用代码 | `support-agent@2026.10.27.1` |

模型版本和提示词版本也应进入运行快照，但它们不能替代这四个版本。模型相同，不代表旧节点仍存在；提示词相同，也不能证明某次外部退款是否已经成功。

LangGraph 官方文档把 checkpoint 描述为 thread 在 super-step 边界上的状态快照，其中不仅有业务字段，还有下一批节点和待执行任务。这意味着节点名称或调度位置变化，也可能破坏旧状态的恢复语义。

Temporal 则从另一个角度说明问题：工作流恢复依赖历史重放，新代码如果产生与历史不一致的命令，会触发非确定性错误。它提供 Worker Versioning 和 patching 两类手段，本质上都是避免旧历史被任意一版新代码解释。

## 三、适用场景与不适用场景

### 适合建立版本迁移机制的场景

- Agent 会等待人工审批、定时器或异步回调，运行跨越多次发布；
- 应用需要从数据库、事件日志或工作流引擎恢复任务；
- 流程包含退款、发消息、改订单等有副作用工具；
- 多个应用版本会并行运行，需要把旧任务路由到对应版本；
- 合规要求能够解释“哪版代码依据哪份状态执行了什么”。

### 暂时不适合的场景

- 一次请求内完成、失败后允许整体重算的只读问答；
- 没有持久化运行状态的早期原型；
- 状态只用于页面展示，不参与后续控制流和工具执行；
- 团队尚未定义稳定的运行 ID、步骤 ID 和工具幂等边界。

状态迁移也不能解决所有问题。它不能让不幂等的第三方接口自动变得安全，不能替代权限复核，也不能保证升级后的模型结论与旧版本完全一致。

## 四、把“可恢复”拆成五层兼容

恢复前应按层判断，而不是只测试 Jackson 能否读取旧 JSON。

| 兼容层 | 恢复前要回答的问题 | 不兼容时的表现 |
| --- | --- | --- |
| 存储兼容 | 新版本能否读取旧记录或 checkpoint？ | 类型缺失、反序列化失败 |
| Schema 兼容 | 旧字段能否无歧义转换为新含义？ | 单位错配、默认值伪造 |
| 控制流兼容 | 旧状态的下一节点在新流程中仍成立吗？ | 跳过新闸门、找不到节点 |
| 代码兼容 | 当前运行时能否正确解释旧历史？ | 重放分支变化、重复模型调用 |
| 副作用兼容 | 恢复后会不会重复执行写工具？ | 重复退款、重复通知 |

五层中任意一层无法证明兼容，就不应该自动恢复。正确处理是把任务转为 `MIGRATION_REQUIRED` 或 `MANUAL_REVIEW`，而不是清空状态后从头运行。

## 五、工程落地：让版本成为运行数据的一部分

### 1. 运行创建时固化版本

不要在恢复时根据“当前线上版本”猜测旧任务来源。运行记录应在创建时保存版本：

```java
/**
 * Agent 运行记录。
 *
 * <p>该记录保存恢复所需的版本契约，不保存完整提示词、密钥或用户敏感原文。</p>
 */
public record AgentRun(
        String runId,
        String runtimeVersion,
        int stateSchemaVersion,
        String workflowVersion,
        String toolCatalogVersion,
        String checkpointId,
        AgentRunStatus status) {
}
```

`runId` 用于标识一次业务运行；`checkpointId` 指向状态快照；其余版本负责回答“由谁解释、按什么结构和规则恢复”。它们职责不同，不应合并成一个模糊的 `version` 字段。

### 2. 优先把旧任务路由到旧运行时

最稳妥的路径通常不是立刻迁移，而是让旧任务继续由创建它的运行时处理：

```java
/**
 * 根据运行绑定版本选择执行器。
 *
 * @param run 待恢复的 Agent 运行
 * @return 能够解释该运行状态的执行器
 */
public AgentRuntime route(AgentRun run) {
    AgentRuntime runtime = runtimeRegistry.get(run.runtimeVersion());
    if (runtime == null) {
        throw new MigrationRequiredException("原运行时已下线，需要先迁移运行状态");
    }
    return runtime;
}
```

这与 Temporal 的 pinned Workflow 思路相似：旧执行优先固定在开始时的代码版本。这里是工程类比，并不表示普通 Spring Boot 应用自动拥有 Temporal 的版本路由能力；版本注册、流量路由和旧实例生命周期仍需团队实现。

### 3. 必须升级时，只做逐版本纯函数迁移

迁移器只转换数据，不调用模型、不查询实时业务库，也不执行工具：

```java
/**
 * Agent 状态迁移器。
 *
 * <p>每个迁移器只负责相邻版本转换，保证相同输入始终产生相同输出。</p>
 */
public interface AgentStateMigrator {

    /**
     * 返回迁移前的状态结构版本。
     *
     * @return 源版本号
     */
    int fromVersion();

    /**
     * 返回迁移后的状态结构版本。
     *
     * @return 目标版本号
     */
    int toVersion();

    /**
     * 执行无外部副作用的确定性状态转换。
     *
     * @param source 旧版本状态
     * @return 新版本状态
     */
    JsonNode migrate(JsonNode source);
}
```

例如金额单位变化时，迁移规则必须明确写出“分转元”，不能把缺失单位默认为元；旧审批状态无法映射到新的双重审批时，应迁移到“需要重新审批”，而不是自动视为全部通过。

迁移路径应严格执行 `v1 -> v2 -> v3`，不要直接从 v1 猜出 v3。每一步都要记录输入摘要、迁移器版本、输出摘要和执行时间，便于审计与回放。

### 4. Schema 迁移后还要校验控制流

状态字段迁移成功，不代表可以续跑。还要检查：

- `nextNode` 是否仍存在且职责一致；
- 旧 interrupt 是否仍位于相同风险边界；
- 新增的权限、审批或风险节点是否被覆盖；
- reducer 或并行分支合并语义是否变化；
- 未完成工具请求是否仍符合当前工具契约。

如果旧状态指向已删除的 `executeRefund` 节点，不应简单改名为新节点。只有业务语义完全等价时才可映射；否则应回退到新流程中更早、无副作用的复核节点。

### 5. 用工具执行账本保护副作用

LangGraph 的 replay 文档明确说明，历史 checkpoint 之后的节点会重新执行，其中可能包含模型和 API 请求。因此 checkpoint 不能替代工具幂等记录。

```java
/**
 * 记录一次逻辑工具操作的权威执行状态。
 */
public record ToolExecutionRecord(
        String operationId,
        String runId,
        String logicalStepId,
        String toolName,
        String toolContractVersion,
        ToolExecutionStatus status,
        String resultReference) {
}
```

`operationId` 应由 `runId + logicalStepId + operationType` 等稳定业务要素生成。执行状态至少区分：

- `NOT_STARTED`：尚未提交，可以执行；
- `SUCCEEDED`：已经成功，恢复时复用结果；
- `FAILED`：明确失败，可按策略决定是否重试；
- `UNKNOWN`：请求可能已提交但结果丢失，必须先向业务系统查证。

不要把 `UNKNOWN` 当成普通失败直接重试。对于退款、发货、发券等写操作，这正是产生重复副作用的高风险路径。

### 6. 恢复工具上下文时重新建立信任

Spring AI 文档明确指出：模型只能提出工具调用，应用负责实际执行。`ToolContext` 可传递不会发送给模型的租户、用户等可信信息。

恢复旧任务时，应由服务端根据当前认证和运行记录重新构造上下文：

```java
/**
 * 为恢复后的工具调用构造可信上下文。
 *
 * @param run 已通过版本和状态校验的运行记录
 * @param principal 当前认证主体
 * @return 供工具执行边界使用的上下文数据
 */
public Map<String, Object> createToolContext(AgentRun run, UserPrincipal principal) {
    return Map.of(
            "runId", run.runId(),
            "tenantId", principal.tenantId(),
            "userId", principal.userId(),
            "runtimeVersion", run.runtimeVersion()
    );
}
```

旧对话里出现的租户、角色或“用户已经批准”等文本都不是可信凭证。恢复时必须重新校验当前主体、授权范围、审批有效期和业务对象版本。

## 六、一条安全的恢复决策链

生产环境可以按以下顺序处理：

```text
按 runId 加载运行元数据
  -> 校验恢复权限与当前状态
  -> 查找原运行时
      -> 存在：路由到原版本恢复
      -> 不存在：执行 vN 到当前版本的逐级迁移
  -> 校验字段语义与控制流位置
  -> 校验工具目录及待执行参数
  -> 查询工具执行账本
  -> 写入迁移审计和新 checkpoint
  -> 允许执行器继续运行
```

其中任何一步失败都应停止。特别是无法确认旧版本、旧节点职责或工具结果时，不要使用默认值、静默截断、吞异常或从头重跑来“保证流程继续”。

## 七、发布前如何验证旧任务真的能恢复

只用新建任务跑通冒烟测试远远不够。建议建立脱敏的历史状态样本集，至少覆盖：

1. 每个仍受支持的状态结构版本；
2. 每个暂停点和关键分支；
3. 并行节点部分成功、部分失败的状态；
4. 工具成功、明确失败和结果未知三类记录；
5. 即将下线运行时中的最长存活任务。

测试分四步进行：

- **读取测试**：验证旧状态能完整反序列化，未知枚举不会被静默替换；
- **迁移测试**：验证相同输入总是得到相同输出，并检查关键业务不变量；
- **计划测试**：恢复到执行前，断言下一节点和待调用工具符合预期；
- **副作用测试**：使用录制结果或桩工具，确认不会访问真实写接口。

Temporal 官方建议使用 Replay Testing 判断代码变更是否仍能安全重放。即使项目没有采用 Temporal，这个原则也值得借鉴：发布门禁应使用真实旧状态，而不是只构造一份理想化 JSON。

## 八、常见坑

### 1. 只给数据库表加字段，不给状态加版本

表结构升级成功，只说明数据能存进去。没有 `stateSchemaVersion`，系统仍不知道某条旧记录应按哪套业务语义解释。

### 2. 缺失字段统一补默认值

默认值只有在业务含义明确时才安全。旧审批记录缺少“风险审批”字段，不代表风险审批已经通过。

### 3. 节点改名后直接字符串替换

名称相似不代表职责相同。新节点如果增加权限或风控检查，旧状态跳转过去可能绕过前置条件。

### 4. 把 Chat Memory 当运行状态仓库

Spring AI 官方区分 Chat Memory 与完整 Chat History；消息窗口还可能淘汰旧消息。对话记忆适合帮助模型理解上下文，不适合证明步骤提交、工具结果和状态版本。

### 5. 迁移过程中调用模型“补全缺失字段”

模型输出具有不确定性，也缺少业务权威。状态迁移必须是可测试、可重复的确定性转换；无法确定的字段应转人工处理。

### 6. 新版本发布后立即删除旧运行时

如果还有旧任务绑定该版本，强制迁移会放大风险。下线前应统计活跃运行数量、最长等待时间、迁移覆盖率和人工处理能力。

## 九、实践建议

1. 从第一版就保存 `runtimeVersion` 和 `stateSchemaVersion`，不要等第一次不兼容升级后再补。
2. 短期运行优先绑定原代码版本；长期运行在明确阶段边界生成规范化交接状态后再升级。
3. 相邻版本使用独立纯函数迁移器，并对历史样本做确定性测试。
4. 状态迁移与数据库 DDL 分开评审，额外检查节点、分支、interrupt 和 reducer。
5. 所有写工具使用稳定幂等键，并保留独立于模型消息的执行账本。
6. 恢复时重新建立身份、租户和权限上下文，不信任旧对话中的自述。
7. 将“不确定就停止”设计成正式状态，而不是异常兜底。

## 十、总结

Agent 的 checkpoint 解决“状态保存在哪里”，却不会自动解决“新代码是否仍能正确解释旧状态”。安全恢复必须同时守住存储、Schema、控制流、代码历史和副作用五层兼容。

对 Java / Spring Boot 团队来说，最实用的路径是：运行开始时固化版本；优先让旧任务回到旧运行时；必须升级时执行逐版本、无副作用的确定性迁移；迁移后重新校验下一节点、工具契约和执行账本；任何语义不明的状态都进入人工处理。

做到这些，发布新版本才不会把“可恢复任务”变成“带着旧状态执行新事故”。

## 参考资料

- [LangGraph 官方文档：Persistence](https://docs.langchain.com/oss/python/langgraph/persistence)
- [LangGraph 官方文档：Checkpointers](https://docs.langchain.com/oss/python/langgraph/checkpointers)
- [Temporal 官方文档：Workflow Definition 与确定性约束](https://docs.temporal.io/workflow-definition)
- [Temporal 官方文档：Worker Versioning](https://docs.temporal.io/production-deployment/worker-deployments/worker-versioning)
- [Temporal 官方文档：Upgrade on Continue-as-New](https://docs.temporal.io/production-deployment/worker-deployments/worker-versioning/upgrade-on-continue-as-new)
- [Spring AI 官方文档：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI 官方文档：Chat Memory](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)

> 资料核对时间：2026-10-27。Temporal 的 Upgrade on Continue-as-New 页面当日仍标注为 Public Preview；本文把它作为版本切换思路参考，不将其描述为所有 Java Agent 框架都具备的稳定能力。
