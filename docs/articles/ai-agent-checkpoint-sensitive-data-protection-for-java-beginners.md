---
title: AI Agent 检查点敏感数据保护入门：任务能恢复，也别把秘密永久写进状态库
description: 面向 Java 与 Spring Boot 初学者，讲清 Agent 检查点的数据最小化、字段加密、密钥隔离、租户授权与安全恢复边界。
date: 2026-11-09
tags:
  - AI Agent
  - LLM
  - Spring AI
  - 安全
  - 检查点
  - 数据加密
category: 安全、权限与合规治理
domain: security-governance
level: L3-进阶
articleType: deep-dive
---

# AI Agent 检查点敏感数据保护入门：任务能恢复，也别把秘密永久写进状态库

长时间运行的 Agent 为了在重启后继续工作，通常会保存检查点。问题是，如果开发者把完整 Prompt、工具入参、工具结果和 `ToolContext` 一股脑序列化，数据库里就可能长期躺着客户资料、访问令牌和内部权限信息。

更稳妥的原则是：**检查点只保存恢复决策必需的业务状态；敏感字段能不落盘就不落盘，确实必须保存时再做字段级加密；恢复前重新校验主体、租户和当前权限，绝不因为“解密成功”就默认允许继续执行。**

> 版本与边界说明：本文依据 2026-11-09 可访问的 Spring AI、OWASP 与 NIST 官方资料。Spring AI 提供记忆、会话和工具上下文能力，但本文的检查点分类、字段加密封装、密钥轮换与恢复授权属于应用侧工程设计，不是 Spring AI 自动提供的安全保证。

## 一、背景：为什么检查点比普通聊天记录更危险

一个采购 Agent 可能经历以下过程：

```text
接收补货目标
  -> 查询库存与供应商报价
  -> 等待人工审批
  -> 创建采购单
  -> 通知仓库
```

为了断点续跑，系统会记录当前步骤、已完成动作和下一步所需数据。检查点往往同时具备三个特点：

1. **内容更全**：不仅有对话，还可能有工具结果、审批信息和内部标识。
2. **保留更久**：任务完成后仍可能为了审计、回放或故障分析继续保存。
3. **恢复时会重新生效**：被污染、越权读取或错误解密的数据，可能再次进入模型和工具执行链。

因此，“数据库磁盘已加密”并不能覆盖全部风险。它能降低磁盘或快照被直接拿走后的泄漏，却不能阻止一个拥有数据库查询权限的应用账号读取明文，也不能解决跨租户误查、日志泄漏和恢复时权限已经变化的问题。

## 二、小白先分清四类数据

不要先问“整个 JSON 怎么加密”，先问“恢复到底需要什么”。

| 数据类别 | 例子 | 推荐处理 |
| --- | --- | --- |
| 恢复控制状态 | `runId`、步骤编号、状态、版本号 | 明文保存，便于索引与状态机判断 |
| 业务引用 | 订单 ID、文档 ID、对象版本 | 优先保存引用，不复制完整对象 |
| 必需敏感状态 | 未提交的合同片段、受限审批说明 | 字段级加密并设置短保留期 |
| 不应进入检查点 | 密码、API Key、访问令牌、私钥 | 不落盘，恢复时从受控凭据服务重新获取 |

这里最重要的不是加密算法，而是**减少秘密出现的次数**。如果恢复只需要 `customerId`，就不要保存完整客户档案；如果工具凭据可以重新签发，就不要把旧令牌塞进状态 JSON。

## 三、适用场景与不适用场景

### 适合使用

- Agent 会跨进程、跨实例或跨天恢复；
- 检查点包含个人信息、商业秘密或受限工具结果；
- 多租户共用同一状态库，需要防止越权恢复；
- 运行状态会进入备份、只读副本或故障排查环境；
- 需要轮换密钥，并在旧任务恢复时识别历史密钥版本。

### 不适合单独依赖

- 希望用加密替代访问控制、数据脱敏和保留期限；
- 把数据库主键或可预测的 `runId` 当作授权凭证；
- 把密钥和密文放在同一张表、同一份配置或同一备份中；
- 解密后把完整状态写入日志、Trace 或异常消息；
- 恢复旧任务时不重新检查当前权限和业务事实。

## 四、工程落地：先设计最小检查点

### 1. 将可查询元数据与敏感载荷分开

元数据用于调度和授权过滤，敏感载荷只在真正恢复时解密。

```java
/**
 * Agent 检查点持久化记录。
 *
 * <p>公开元数据用于状态查询和租户隔离；加密载荷只保存恢复所必需的敏感业务状态。
 * 核心协作对象为 Agent 编排器、检查点仓库、密钥管理服务和授权服务。</p>
 *
 * @param runId Agent 运行标识
 * @param tenantId 服务端确定的租户标识
 * @param subjectId 运行所属主体标识
 * @param state 当前状态
 * @param schemaVersion 状态结构版本
 * @param keyVersion 加密密钥版本
 * @param encryptedPayload 加密后的敏感载荷
 */
public record AgentCheckpointRecord(
        String runId,
        String tenantId,
        String subjectId,
        AgentRunState state,
        int schemaVersion,
        String keyVersion,
        byte[] encryptedPayload) {
}
```

`tenantId` 和 `subjectId` 不是让前端自由提交的字段，而应来自认证后的服务端上下文。查询检查点时也必须同时带上租户条件，不能先按 `runId` 查出记录，再在内存里判断归属。

### 2. 敏感载荷只保存恢复所需字段

```java
/**
 * 检查点敏感载荷。
 *
 * <p>不包含访问令牌、数据库口令和完整工具上下文；外部对象只保留稳定引用与版本。</p>
 *
 * @param approvalId 当前审批记录标识
 * @param supplierQuoteIds 已选择的报价引用
 * @param contractDraft 尚未提交且恢复确实需要的合同片段
 */
public record SensitiveCheckpointPayload(
        String approvalId,
        List<String> supplierQuoteIds,
        String contractDraft) {
}
```

不要直接序列化整个 `AgentState`、Spring 容器对象或 `ToolContext`。Spring AI 官方文档说明，`ToolContext` 用来把租户、用户等非模型数据传给工具，并且不会发送给模型；这不代表它适合被完整持久化。恢复需要的可信信息应以最小、显式字段重新构造。

### 3. 使用带认证的字段级加密

检查点需要同时防止明文泄漏和密文被悄悄篡改，因此应使用经过评审的带认证加密方案，并把租户、运行和状态版本绑定为附加认证数据。下面示例刻意只展示业务接口，不手写底层密码学实现。

```java
/**
 * Agent 检查点保护服务。
 *
 * <p>负责序列化最小敏感载荷，并委托企业密钥管理能力执行带认证加密。
 * 具体算法、随机数、数据密钥生成与轮换由经过评审的密码组件负责。</p>
 */
@Service
public class AgentCheckpointProtectionService {

    private final ObjectMapper objectMapper;
    private final CheckpointCryptoService checkpointCryptoService;

    /**
     * 加密检查点敏感载荷。
     *
     * @param metadata 不含秘密的检查点元数据
     * @param payload 恢复所必需的敏感载荷
     * @return 包含密钥版本与密文的加密结果
     */
    public EncryptedCheckpointPayload encrypt(AgentCheckpointMetadata metadata,
                                              SensitiveCheckpointPayload payload) {
        try {
            byte[] plaintext = objectMapper.writeValueAsBytes(payload);

            // MAIN：将租户、运行和结构版本绑定到密文，防止密文被搬到其他运行后仍能通过校验。
            CheckpointEncryptionContext context = new CheckpointEncryptionContext(
                    metadata.tenantId(), metadata.runId(), metadata.schemaVersion());

            return checkpointCryptoService.encrypt(plaintext, context);
        } catch (JsonProcessingException exception) {
            throw new IllegalStateException("检查点敏感载荷序列化失败", exception);
        }
    }
}
```

`CheckpointCryptoService` 应连接 KMS、HSM 或企业统一密码服务，并返回 `keyVersion`。不要在业务代码里固定密钥，不要把密钥写入数据库，也不要用“Base64 编码”冒充加密。

### 4. 采用信封加密与密钥版本

常见做法是：

```text
主密钥（KMS/HSM，不离开受控边界）
  -> 生成或解封数据密钥
  -> 数据密钥加密单个检查点载荷
  -> 数据库保存：密文 + 被包装的数据密钥 + keyVersion
```

密钥版本解决“旧任务如何恢复”的问题。轮换主密钥时，新检查点使用新版本；旧检查点可以在授权范围内按原版本解密，再按策略惰性重加密。若密钥版本不存在或已被销毁，应明确失败并进入人工处置，不能换一个默认密钥继续尝试。

## 五、安全恢复：解密成功不等于允许继续

恢复流程建议固定为：

```text
读取公开元数据
  -> 校验租户与主体归属
  -> 校验任务状态、保留期和撤销状态
  -> 按 keyVersion 解密并验证附加认证数据
  -> 校验 schemaVersion
  -> 重新读取审批、权限与外部对象版本
  -> 只把当前步骤需要的数据交给模型或工具
```

```java
/**
 * 恢复 Agent 运行。
 *
 * @param runId 待恢复的运行标识
 * @param principal 当前已认证主体
 * @return 通过授权与版本校验的运行状态
 */
public AgentState resume(String runId, AuthenticatedPrincipal principal) {
    AgentCheckpointRecord record = checkpointRepository.getRequired(
            runId, principal.tenantId(), principal.subjectId());

    // MAIN：先校验当前授权与撤销状态，再接触敏感明文。
    resumeAuthorizationService.verify(record, principal);

    SensitiveCheckpointPayload payload = checkpointProtectionService.decrypt(record);
    checkpointSchemaService.verifySupported(record.schemaVersion());

    // MAIN：旧检查点只说明过去发生过什么，继续写操作前必须重新读取权威业务事实。
    approvalService.verifyStillValid(payload.approvalId(), principal);
    supplierQuoteService.verifyVersions(payload.supplierQuoteIds());

    return agentStateMapper.restore(record, payload);
}
```

如果任务已过保留期、主体已失去权限、审批已撤销或密文认证失败，都应停止恢复。不要静默丢掉字段、填默认值或让模型“尽量继续”。

## 六、Spring AI 记忆、会话与检查点的边界

Spring AI `ChatMemory` 用于保存模型需要的会话上下文，`ChatMemoryRepository` 负责消息存取；官方文档也明确区分了 Chat Memory 与完整 Chat History。较新的 Spring AI Session 能保存更完整的消息类型和会话事件，具体能力随版本演进，使用前应核对对应版本文档。

这些能力与业务检查点并不等价：

| 能力 | 主要目的 | 是否自动完成本文安全控制 |
| --- | --- | --- |
| Chat Memory | 为模型保留相关对话上下文 | 否 |
| Session Memory | 保存完整轮次、工具消息与会话事件 | 否 |
| 业务检查点 | 恢复状态机、审批和副作用进度 | 由应用负责 |

Spring AI 还默认关闭工具参数与结果的观测导出，官方说明这是出于敏感性考虑。检查点也应采用同样的“默认不采集”思路：先白名单选择字段，再决定哪些字段加密，而不是先保存全部内容、以后再清理。

LangGraph 官方持久化文档还提供了可插拔序列化器与加密序列化器入口。这说明工作流框架可以帮助你在 checkpoint 写入前接入加密，但它仍不知道哪些业务字段根本不该保存，也不会替你完成租户授权、密钥托管、轮换和恢复时的权限复核。使用其他 Agent 编排框架时，也应按相同边界评估其 checkpointer。

## 七、常见坑

### 1. 整个状态 JSON 使用一个长期固定密钥

密钥一旦泄漏，所有历史检查点同时暴露，也无法平滑轮换。至少保存密钥版本，并把实际密钥放在独立密钥管理边界。

### 2. 只做磁盘透明加密

透明加密主要保护离线介质。应用账号、误授权查询和日志复制仍可能看到明文；高敏感字段需要额外的应用层控制。

### 3. 把哈希当成加密

恢复需要读取原值时，单向哈希无法还原。可验证但无需恢复的值适合哈希；必须恢复的敏感值才考虑加密。

### 4. 密文没有绑定租户与运行

攻击者可能把合法密文复制到另一个 `runId`。将租户、运行标识和结构版本作为附加认证数据，可以让错误上下文中的解密直接失败。

### 5. 解密后打印完整对象

日志、异常、调试器和 Trace 可能成为新的明文副本。敏感载荷类不要生成包含全部字段的 `toString()`，异常只记录运行标识、错误类型和密钥版本。

### 6. 删除任务却保留所有副本

主表删除不代表备份、搜索索引、事件流和导出文件同步消失。检查点必须纳入统一的数据保留与删除清单，并明确备份中的到期方式。

### 7. 恢复时沿用旧凭据

访问令牌和数据库口令不应进入检查点。恢复时由工具执行器按当前主体、租户和工具策略重新获取短期凭据。

## 八、实践建议

1. 先画出恢复状态机，再逐字段证明“为什么必须保存”。
2. 建立禁止落盘字段清单：密码、令牌、私钥、认证头和完整凭据响应。
3. 业务对象优先保存 ID 与版本，不复制完整快照。
4. 敏感载荷采用字段级带认证加密，密钥由 KMS/HSM 或统一密码服务管理。
5. 将 `tenantId + runId + schemaVersion` 绑定到加密上下文。
6. 在数据库查询层完成租户和主体过滤，恢复前重新授权。
7. 为检查点配置保留期、到期清理、备份生命周期和删除审计。
8. 测试错租户读取、密文调包、旧密钥版本、权限撤销、Schema 不兼容和日志泄漏。
9. 监控解密失败率和旧密钥使用量，但不要采集明文或密文载荷。

## 九、总结

可恢复执行解决的是“任务中断后从哪里继续”，敏感数据保护解决的是“为了继续，系统究竟留下了什么”。两者缺一不可。

一套可靠的 Agent 检查点方案，应从数据最小化开始：公开元数据与敏感载荷分离，凭据永不落盘，必要敏感字段使用带认证的字段级加密，密钥独立管理并可轮换；恢复时先授权、再解密、再复核当前事实。这样即使任务能跨实例、跨天恢复，也不会把每一次运行变成永久秘密仓库。

## 参考资料

1. [Spring AI：Chat Memory](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
2. [Spring AI：Session Memory](https://docs.spring.io/spring-ai/reference/2.1/api/session.html)
3. [Spring AI：Tool Calling 与 ToolContext](https://docs.spring.io/spring-ai/reference/api/tools.html)
4. [Spring AI：Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
5. [OWASP：Securing Agentic Applications Guide 1.0](https://genai.owasp.org/resource/securing-agentic-applications-guide-1-0/)
6. [OWASP：LLM02:2025 Sensitive Information Disclosure](https://genai.owasp.org/llmrisk/llm022025-sensitive-information-disclosure/)
7. [NIST SP 800-53 Rev. 5：SC-28 Protection of Information at Rest](https://csrc.nist.gov/pubs/sp/800/53/r5/upd1/final)
8. [NIST SP 800-57 Part 1 Rev. 5：Recommendation for Key Management](https://csrc.nist.gov/pubs/sp/800/57/pt1/r5/final)
9. [LangGraph：Persistence](https://docs.langchain.com/oss/python/langgraph/persistence)
10. [LangGraph：Checkpointers](https://docs.langchain.com/oss/python/langgraph/checkpointers)
