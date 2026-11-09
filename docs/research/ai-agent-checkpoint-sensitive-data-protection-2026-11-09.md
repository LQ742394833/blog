# AI Agent 检查点敏感数据保护：一手资料调研

## 一、选题与避重结论

建议选题：**《AI Agent 检查点敏感数据保护入门：任务能恢复，不等于状态该原样落库》**。

仓库已有内容分别讨论了运行状态 Schema 迁移、持久化会话记忆、敏感数据最小化、数据保留删除、可恢复执行与审计日志，但尚未系统说明一个更窄的工程问题：Agent 为暂停、人工审批、故障恢复而持久化 checkpoint 时，如何避免把完整 Prompt、工具结果、访问令牌、租户上下文和个人信息长期明文保存，以及恢复时如何重新建立当前身份与权限。

本文应与已有主题保持以下边界：

- 不重复讲 checkpoint 的状态迁移与 replay 语义，只把“可恢复状态会被持久化”作为风险背景；
- 不泛讲所有 AI 输入输出的数据最小化，聚焦 checkpoint / 运行状态这一持久化副本；
- 不把数据库透明加密描述成完整方案，重点讲字段最小化、应用层信封加密、密钥隔离、租户隔离和恢复重授权；
- 不宣称 Spring AI 或任意 checkpointer 会自动完成业务字段脱敏、加密和密钥轮换。

## 二、可直接引用的官方事实

### 2.1 Checkpoint 会保存可恢复状态，状态设计决定落盘内容

**来源事实：** LangGraph 的持久化机制会在图执行过程中保存状态快照，带 checkpointer 的工作流可以在中断后恢复。其官方教程明确展示：`interrupt()` 暂停执行时，checkpointer 保存状态；之后用相同 `thread_id` 恢复。教程同时建议状态只保存跨步骤确实需要的原始数据，可从其他数据推导出的值不要存储。

来源：

- [LangGraph 官方教程：Thinking in LangGraph](https://docs.langchain.com/oss/javascript/langgraph/thinking-in-langgraph)
- [LangGraph 官方文档：Persistence](https://docs.langchain.com/oss/python/langgraph/persistence)

**工程推导：** 只要邮箱正文、客户资料、工具结果或令牌被放进图状态，它们就可能随 checkpoint 形成新的持久化副本。最优先的保护不是“全部加密后照存”，而是在状态建模时仅保存恢复控制流所必需的字段；权威业务数据保存稳定引用、版本号和摘要，需要时重新从受控数据源读取。

### 2.2 加密 serializer 是能力，不等于完整的数据治理

**来源事实：** LangGraph checkpointer 文档提供序列化器扩展，并说明可使用加密 serializer 保护 checkpoint 数据。仓库已有状态迁移调研也记录了该官方能力。

来源：

- [LangGraph 官方文档：Checkpointers](https://docs.langchain.com/oss/python/langgraph/checkpointers)
- [LangGraph 官方文档：Persistence](https://docs.langchain.com/oss/python/langgraph/persistence)

**边界：** 该能力不能推出“checkpoint 自动安全”。框架无法替应用决定哪些字段不应持久化、哪些租户可以读取、密钥由谁托管、密钥如何轮换、备份是否同样受保护、恢复时当前用户是否仍有权限。文章应将这些内容明确写成应用侧责任。

### 2.3 Spring AI Chat Memory 会持久化消息，但不是完整运行检查点

**来源事实：** Spring AI 的 `ChatMemoryRepository` 负责保存和读取消息；默认内存实现也可替换成 JDBC、Cassandra、Neo4j 等持久化实现。官方区分 Chat Memory 与完整 Chat History，并说明 `JdbcChatMemoryRepository` 不支持工具调用消息；使用工具调用时应考虑 Session 项目。官方还要求显式提供 conversation ID，并建议在多用户应用中由服务端基于当前用户和会话构造唯一 ID，避免不同用户共享对话。

来源：

- [Spring AI 官方文档：Chat Memory](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
- [Spring AI 官方文档：Session ChatClient Integration](https://docs.spring.io/spring-ai/reference/2.1/api/session/chat-client.html)

**工程推导：** Chat Memory、Session Memory、业务运行表和工作流 checkpoint 是不同存储边界。文章不能把 `ChatMemoryRepository` 当作通用 checkpoint，也不能假设换成 JDBC 后内容自动加密。conversation ID 只是检索作用域，不是可靠的访问控制；读取与恢复仍需按当前认证主体和租户校验。

### 2.4 ToolContext 不发送给模型，但仍不应原样进入 checkpoint

**来源事实：** Spring AI `ToolContext` 用于把租户 ID、用户 ID、请求范围等非模型数据传给工具；这些数据不会发送给模型。官方升级说明还强调，工具只接收参数以及应用显式提供的自定义上下文，对话历史属于 Advisor 层职责。

来源：

- [Spring AI 官方文档：Tool Calling / ToolContext](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI 官方文档：Upgrade Notes](https://docs.spring.io/spring-ai/reference/upgrade-notes.html)

**工程推导：** “不发给模型”不等于“适合持久化”。`ToolContext` 中的 bearer token、API key、短期授权或 SecurityContext 派生对象不应序列化进 checkpoint。恢复时应根据 `runId + 当前主体 + 租户` 重新取得短期凭据并重新授权，而不是复用旧 checkpoint 中的权限快照。

### 2.5 敏感信息风险覆盖应用上下文，而不只是模型训练数据

**来源事实：** OWASP LLM02:2025 将敏感信息泄露的范围扩展到 LLM 及其应用上下文。其风险对象包括个人信息、凭据、商业数据以及其他受保护数据；核心缓解方向包括数据清洗、最小权限、访问控制和避免把敏感数据暴露给不需要的组件。

来源：

- [OWASP LLM02:2025 Sensitive Information Disclosure](https://genai.owasp.org/llmrisk/llm022025-sensitive-information-disclosure/)
- [OWASP GenAI Security Project](https://genai.owasp.org/)

**工程推导：** checkpoint、恢复队列、调试快照、备份和失败任务表都属于应用上下文的数据副本。只清洗发给模型的 Prompt，却把完整状态明文写入 checkpoint，不能满足敏感数据最小化目标。

### 2.6 密钥必须有独立生命周期，不能与密文放在同一配置里

**来源事实：** NIST SP 800-57 Part 1 Rev. 5 系统说明了密钥材料的生成、存储、分发、使用、备份、恢复、轮换与销毁。对于静态密钥信息，要求按相应安全强度保护，并维持密钥与算法、用途、实体及其他相关信息的关联；密钥在数据仍需解密期间还必须保持可用。

来源：

- [NIST SP 800-57 Part 1 Rev. 5 官方发布页](https://csrc.nist.gov/pubs/sp/800/57/pt1/r5/final)
- [NIST SP 800-57 Part 1 Rev. 5 PDF](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-57pt1r5.pdf)

**工程推导：** Java 示例宜采用信封加密模型：每条或每个运行使用数据加密密钥（DEK）加密敏感 payload，再由 KMS/HSM 管理的密钥加密密钥（KEK）包装 DEK；checkpoint 表只保存密文、nonce、算法标识、密钥版本与被包装的 DEK。不要把主密钥写进 `application.yml`、数据库同表或代码常量。密钥轮换时优先重包裹 DEK，而不是无条件解密重写全部业务数据。

## 三、建议的工程模型

### 3.1 先分层，再决定是否加密

建议把 checkpoint 状态分为四类：

| 数据类别 | 示例 | checkpoint 处理 |
| --- | --- | --- |
| 控制状态 | 当前节点、等待原因、重试次数、状态版本 | 可明文保存，但仍需完整性与访问控制 |
| 稳定引用 | 订单 ID、审批单 ID、工具执行记录 ID | 保存引用、租户和读取版本；恢复时重查 |
| 必需敏感状态 | 经人工编辑但尚未提交的回复、不可重建的最小业务片段 | 字段级或 payload 级加密，设置保留期限 |
| 凭据与运行时权限 | access token、API key、Session、SecurityContext | 禁止持久化；恢复时重新签发和授权 |

### 3.2 Java / Spring Boot 示例应体现的边界

文章代码可以设计如下数据结构，避免展示无法验证的框架专用 API：

```java
/**
 * Agent 检查点持久化记录。
 * 控制字段用于定位恢复位置，敏感业务状态使用信封加密后保存。
 */
public record AgentCheckpointRecord(
        String runId,
        String tenantId,
        String stateSchemaVersion,
        String currentNode,
        String encryptedPayload,
        String wrappedDataKey,
        String keyVersion,
        String nonce,
        Instant expiresAt) {
}
```

核心流程：

1. 在状态进入持久化层前按字段白名单生成最小恢复 payload；
2. 明确拒绝序列化 token、cookie、API key、完整 `SecurityContext` 与数据库连接信息；
3. 通过独立 `CheckpointCryptoService` 调用 KMS，使用 AEAD 算法加密，并把 `runId + tenantId + stateSchemaVersion` 作为附加认证数据；
4. checkpoint 表保存密文和密钥版本，不保存 KEK 明文；
5. 恢复时先以当前登录主体校验 `tenantId` 与 run 所属关系，再解密；
6. 对稳定引用重新查询权威系统，对短期凭据重新签发，对高风险写工具重新做审批有效性与业务状态校验；
7. 任务完成、取消或超过保留期后删除密文记录，并按策略处理备份与密钥材料。

### 3.3 恢复流程不能只做“解密成功”

建议把恢复门禁写成确定性顺序：

1. 校验当前主体是否有权访问该 `runId`；
2. 校验 checkpoint 的租户、状态版本、代码版本与完整性；
3. 根据 `keyVersion` 从密钥服务解包 DEK 并解密；
4. 校验 `expiresAt` 与任务当前状态；
5. 对引用的业务事实重新读取并比较版本；
6. 重新建立当前工具权限和短期凭据；
7. 只有门禁全部通过，才允许调度下一节点。

## 四、常见误区与需要明确的不确定性

1. **“数据库磁盘已加密，所以应用不用管。”** 磁盘或透明数据库加密主要保护介质丢失；一旦应用账号、查询权限或备份读取权限被滥用，明文仍可能暴露。高敏感字段仍需考虑应用层加密和字段最小化。
2. **“conversationId / threadId 就是访问控制。”** 它们是定位键，不应被当作不可猜测的授权凭证；服务端必须根据当前主体与租户校验归属。
3. **“把全部状态加密即可。”** 加密不能替代不收集、不持久化、最短保留和权限隔离；也不能阻止合法应用进程读取后误发给模型或日志。
4. **“恢复就是反序列化后继续跑。”** 恢复发生时权限、审批、订单状态和令牌可能已变化，必须重新验证。
5. **“Spring AI 会自动加密 JDBC Chat Memory 或 Session。”** 当前引用的官方文档说明了存储抽象和作用域，没有给出自动业务字段加密保证。文章必须把加密实现描述为应用或基础设施责任。
6. **“框架加密 serializer 解决密钥管理。”** serializer 只解决加解密接入点；密钥生成、托管、轮换、审计、备份与销毁仍需独立设计。

## 五、建议文章结构

1. 背景：一次人工审批暂停为何会把敏感状态长期留在数据库；
2. 核心概念：checkpoint、会话记忆、业务权威数据、凭据的区别；
3. 适用与不适用场景；
4. 四类状态分级与最小化清单；
5. Java 信封加密存储模型与中文注释示例；
6. 恢复时的身份、租户、状态、权限重新校验；
7. 密钥轮换、保留删除、备份与审计；
8. 常见坑；
9. 上线检查清单；
10. 总结与官方参考资料。

## 六、事实强度说明

- LangGraph checkpoint、interrupt、thread/state 持久化及加密 serializer 是框架官方能力；具体版本 API 应在成文时再次以项目锁定版本核对。
- Spring AI 官方文档能证明 Chat Memory / Session / ToolContext 的职责边界，但不能证明它们默认提供业务字段加密。
- OWASP 与 NIST 提供风险与密钥管理原则；本文提出的字段分层、信封格式、恢复门禁顺序属于结合 Agent 场景的工程推导，不应写成这些规范逐字要求。
- 文章若提供 AES-GCM、KMS SDK 或数据库实现代码，必须标注为示意，并避免硬编码密钥、固定 nonce 或在日志中打印明文。

## 七、主要参考资料

- [LangGraph Persistence](https://docs.langchain.com/oss/python/langgraph/persistence)
- [LangGraph Checkpointers](https://docs.langchain.com/oss/python/langgraph/checkpointers)
- [LangGraph Thinking in LangGraph](https://docs.langchain.com/oss/javascript/langgraph/thinking-in-langgraph)
- [Spring AI Chat Memory](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
- [Spring AI Tool Calling / ToolContext](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Session ChatClient Integration](https://docs.spring.io/spring-ai/reference/2.1/api/session/chat-client.html)
- [OWASP LLM02:2025 Sensitive Information Disclosure](https://genai.owasp.org/llmrisk/llm022025-sensitive-information-disclosure/)
- [NIST SP 800-57 Part 1 Rev. 5](https://csrc.nist.gov/pubs/sp/800/57/pt1/r5/final)
