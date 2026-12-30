---
title: AI Agent 可复现运行入门：给模型、提示词和工具绑定一份配置快照
description: 用不可变运行快照记录 Agent 依赖的模型、提示词、工具和策略版本，让线上故障可以重放、比较和审计。
date: 2026-09-03
tags:
  - AI Agent
  - LLM
  - Spring AI
  - 可观测性
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI Agent 可复现运行入门：给模型、提示词和工具绑定一份配置快照

线上 Agent 出现“昨天能完成、今天却乱调用工具”时，最难回答的问题通常不是“模型为什么这么想”，而是“这次运行到底使用了哪一套配置”。模型标识、系统提示词、工具 Schema、路由策略和安全开关只要有一项漂移，重试就可能得到另一个结果。

本文介绍一种适合 Spring Boot 团队落地的做法：**运行开始时生成不可变配置快照，并让每个步骤都引用同一个快照 ID**。它不是把模型输出冻结，而是把运行所依赖的输入和执行规则固定下来，便于排障与评估。

## 一、先区分三个容易混淆的概念

| 概念 | 记录什么 | 解决的问题 |
| --- | --- | --- |
| 运行日志 | 发生过的事件和耗时 | 这次发生了什么 |
| 配置快照 | 模型、提示词、工具和策略版本 | 这次依据什么运行 |
| 运行回放 | 使用快照和录制的外部结果重放 | 能否稳定复现 |

Spring AI 的 Tool Calling 文档明确指出，模型只提出工具调用请求，应用负责匹配并执行工具；因此工具定义和执行闸门属于应用配置，必须和模型版本一起被记录，而不能只记最终回答。

## 二、快照应包含哪些字段

建议把快照设计成可寻址的 JSON 文档，并保存内容哈希：

```json
{
  "snapshotId": "sha256:7f...",
  "model": { "provider": "openai", "name": "已配置模型标识" },
  "prompt": { "systemVersion": "support-agent@2026-09-03.2" },
  "tools": [
    { "name": "queryOrder", "schemaVersion": "3", "implementation": "orders@42" }
  ],
  "policies": {
    "maxToolCalls": 8,
    "allowedCapabilities": ["order.read"]
  },
  "createdAt": "2026-09-03T10:00:00+08:00"
}
```

不要把 API 密钥、用户隐私或完整工具参数塞进快照。快照记录“使用了哪个版本”，敏感值应引用外部密钥 ID，并按最小权限读取。

## 三、Spring Boot 中的最小落地方式

先在进入 Agent 编排器时生成快照，之后通过运行上下文传递 `snapshotId`：

```java
/**
 * Agent 单次运行的不可变配置引用。
 */
public record AgentRunContext(String runId, String snapshotId, String tenantId) {}

/**
 * 创建运行上下文，并保证后续步骤使用同一份配置快照。
 */
public AgentRunContext startRun(String tenantId) {
    AgentSnapshot snapshot = snapshotRepository.createFromCurrentConfig();
    String runId = UUID.randomUUID().toString();
    runRepository.save(runId, snapshot.snapshotId(), tenantId);
    return new AgentRunContext(runId, snapshot.snapshotId(), tenantId);
}
```

工具执行前重新读取快照，而不是直接读取当前配置：

```java
/**
 * 在工具调用边界校验运行快照，防止运行中途发生配置漂移。
 */
public ToolResult execute(AgentRunContext context, ToolCallRequest request) {
    AgentSnapshot snapshot = snapshotRepository.get(context.snapshotId());
    policy.assertAllowed(snapshot.policies(), request.name(), context.tenantId());
    ToolCallback callback = toolRegistry.resolve(request.name(), snapshot.toolVersion(request.name()));
    return callback.call(request.arguments());
}
```

这里的关键不是新增一个复杂抽象，而是把“当前配置”改成“运行绑定的配置”。如果快照不存在或工具版本无法解析，应直接失败并进入人工排查，不要静默降级到最新版本。

## 四、什么时候最有价值

- **线上故障复现**：结合工具结果录制，只重放确定性输入，避免再次触发真实写操作。
- **灰度比较**：同一批请求分别使用快照 A、B，比较工具调用次数、完成率和成本。
- **合规审计**：回答某项业务动作由哪一版提示词、哪一组权限产生。
- **长时间任务恢复**：暂停后恢复仍使用原快照，避免任务途中被新策略改变。

不适合把快照当成永久缓存：模型服务可能下线、外部数据会变化、工具实现也可能存在不可回放的副作用。回放场景应使用录制结果或沙箱工具，并明确标记“模拟执行”。

## 五、常见坑与实践建议

1. **只记录模型名**：同名部署可能更换系统提示词或工具 Schema，至少记录提示词版本、工具 Schema 哈希和策略版本。
2. **运行中读取最新配置**：会导致前半段和后半段行为不可比较；配置更新应只影响新运行。
3. **把快照 ID 当安全凭证**：ID 只是寻址，不代表授权；每次工具调用仍要校验租户、用户和能力范围。
4. **哈希计算不稳定**：序列化前对 JSON 键排序，统一时区和编码，避免同内容产生不同哈希。
5. **快照无限增长**：按租户和保留期归档，审计需要的元数据与敏感正文分开保存。

## 六、小结

可复现 Agent 的起点不是保存更多日志，而是让一次运行拥有明确、不可变、可寻址的依赖集合。运行快照应覆盖模型、提示词、工具 Schema、实现版本和执行策略；运行中的每个步骤都引用同一个快照，并在工具边界重新校验。这样，故障排查、灰度评估、暂停恢复和审计才能建立在同一份事实之上。

## 参考资料

- [Spring AI Tool Calling 官方文档](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Tool Calling Observability 官方文档](https://docs.spring.io/spring-ai/reference/observability/)
- [LangGraph Persistence 官方文档](https://docs.langchain.com/oss/python/langgraph/persistence)
