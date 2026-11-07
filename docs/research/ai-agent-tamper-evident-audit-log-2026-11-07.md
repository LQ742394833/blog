# AI Agent 审计日志防篡改与证据链调研

> 调研日期：2026-11-07
>
> 调研范围：Agent 工具调用、高风险审批与执行记录的完整性保护、可信时间、敏感信息最小化和独立存储。
> 说明：本文是文章写作前的事实核对笔记，不把工程建议误写成框架原生能力。

## 一、结论摘要

1. Spring AI 能为工具调用生成 Micrometer Observation，并记录工具名、调用 ID、耗时和 Trace 上下文；工具参数与结果默认不导出，因为它们可能包含敏感信息。它解决的是可观测性采集，不等于提供不可篡改审计账本。
2. OWASP《Securing Agentic Applications Guide 1.0》建议记录 Agent 计划、校验结果、工具调用、人工审批、错误和状态变化，并传播 Trace ID；对于敏感部署，建议采用不可变日志，并可选用 HMAC（签名哈希）保护日志完整性与真实性。
3. NIST SP 800-53 Rev. 5.1 的 AU-9 要求保护审计信息和审计工具，避免未授权访问、修改与删除；增强项明确提出独立物理系统或组件存储，以及使用密码机制保护完整性。AU-9(3) 的讨论提到可用非对称密码的签名哈希。
4. NIST AU-8 要求审计时间戳采用 UTC、固定 UTC 偏移或携带本地偏移，并满足组织定义的精度；系统时间同步已由 Rev. 5 移至 SC-45。仅保存应用服务器的 `LocalDateTime` 不能证明事件的可靠先后顺序。
5. OpenTelemetry GenAI 语义约定明确警告：输入消息、输出消息、工具参数和工具结果可能包含敏感信息。Trace/Span 适合关联与诊断，但不能直接等同于长期、不可篡改的合规审计证据。

## 二、来源事实

### 1. NIST：审计信息必须防止未授权修改和删除

NIST SP 800-53 Rev. 5.1 的 AU-9 包含以下要求：

- 保护审计信息和审计日志工具，防止未授权访问、修改和删除；
- 检测到未授权访问、修改或删除时通知指定人员或角色；
- AU-9(2) 要求按组织定义的频率，将审计记录保存到与被审计系统物理分离的系统或组件；
- AU-9(3) 要求使用密码机制保护审计信息和审计工具的完整性，其讨论以非对称密码的签名哈希为例；
- AU-9(4) 要求只允许一部分特权用户管理审计功能，避免普通系统管理员既是被审计对象又能改写审计记录。

来源：

- [NIST SP 800-53 Rev. 5.1 官方发布页](https://csrc.nist.gov/pubs/sp/800/53/r5/upd1/final)
- [NIST SP 800-53 Rev. 5.1 OSCAL 派生 PDF](https://csrc.nist.gov/CSRC/media/Projects/risk-management/800-53%20Downloads/800-53r5/SP_800-53_v5_1-derived-OSCAL.pdf)

### 2. NIST：时间戳必须可映射到统一时间基准

AU-8 要求审计记录使用 UTC、固定 UTC 偏移或显式携带本地 UTC 偏移，并满足组织定义的时间粒度。Rev. 5 中与权威时间源同步的控制移至 SC-45；SC-45 的讨论说明，与权威时间源同步可让多系统、多时钟产生一致的时间戳。

来源：

- [NIST SP 800-53 Rev. 5.1 官方发布页](https://csrc.nist.gov/pubs/sp/800/53/r5/upd1/final)
- [NIST SP 800-53 Rev. 5.1 OSCAL 派生 PDF](https://csrc.nist.gov/CSRC/media/Projects/risk-management/800-53%20Downloads/800-53r5/SP_800-53_v5_1-derived-OSCAL.pdf)

### 3. OWASP：Agent 应记录完整行为链，但日志本身也需要保护

OWASP《Securing Agentic Applications Guide 1.0》在日志建议中包括：

- 记录 Agent 推理/计划、校验结果、工具调用及参数/结果、HITL 决策、错误和状态变化；
- 使用结构化日志，并通过 Trace ID 串联 Agent 步骤与工具调用；
- 不在日志中保存实际会话令牌；
- 对敏感部署使用不可变、只读日志，可选用 HMAC 保护内容的完整性与真实性；
- 按最小权限控制日志平台访问。

来源：

- [OWASP Securing Agentic Applications Guide 1.0 官方页面](https://genai.owasp.org/resource/securing-agentic-applications-guide-1-0/)
- [OWASP Securing Agentic Applications Guide 1.0 官方文档](https://genai.owasp.org/download/49059/?tmstv=1753666640)

### 4. Spring AI：工具可观测性不是防篡改审计能力

Spring AI 官方文档说明：

- 工具调用由应用程序执行，模型只是提出工具调用请求；因此真正的审计边界应位于应用的工具执行边界，而不是只记录模型文本；
- `spring.ai.tool` Observation 会测量工具执行耗时并传播 Trace 上下文；
- 可记录工具名、工具调用 ID、参数和结果等属性；
- 参数与结果默认不导出，`spring.ai.tools.observations.include-content` 默认是 `false`，官方明确提醒开启后可能泄露敏感或私密信息；
- `ToolContext` 可以把租户、用户等非模型数据直接传到工具，且不发送给模型，适合在工具边界取得可信主体信息。

官方文档没有声明 Spring AI 会提供 WORM 存储、哈希链、电子签名、可信时间戳或审计记录保留策略。因此这些能力必须由业务应用、日志管道和独立审计存储补充。

来源：

- [Spring AI Tool Calling 官方文档](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Observability 官方文档](https://docs.spring.io/spring-ai/reference/observability/index.html)

### 5. OpenTelemetry：GenAI 内容字段可能包含敏感数据

OpenTelemetry GenAI 语义约定对以下字段给出敏感信息警告：

- 输入消息与输出消息；
- 系统指令；
- `gen_ai.tool.call.arguments`；
- `gen_ai.tool.call.result`；
- 检索查询文本。

规范允许实现提供过滤或截断机制。由此可知，不能为了“审计完整”而无差别记录 Prompt、工具参数与结果全文；审计完整性应指关键事实链完整，而不是敏感正文无限复制。

来源：

- [OpenTelemetry GenAI 语义约定](https://opentelemetry.io/docs/specs/semconv/registry/attributes/gen-ai/)
- [OpenTelemetry 事件语义约定](https://opentelemetry.io/docs/specs/semconv/general/events/)

## 三、工程推导（非框架原生结论）

以下设计是根据上述控制要求形成的工程方案，不代表 NIST、OWASP、Spring AI 或 OpenTelemetry 强制指定了相同的数据表与算法。

### 1. 审计事件应覆盖四个独立事实

高风险工具至少拆成以下事件，不应只写一条“调用成功”：

1. `TOOL_REQUESTED`：模型请求了哪个工具、规范化参数摘要是什么；
2. `APPROVAL_DECIDED`：谁在何时批准或拒绝了哪个参数摘要；
3. `TOOL_EXECUTED`：应用实际执行了什么、目标资源版本是什么；
4. `TOOL_EFFECT_VERIFIED`：通过独立查询确认了什么业务结果。

每个事件都应包含 `runId`、`traceId`、`toolCallId`、可信主体、租户、工具名、风险级别、结果状态、UTC 时间和事件序号。审批与执行事件应绑定同一份规范化参数摘要，避免批准 A、执行 B。

### 2. 追加写与哈希链解决不同问题

- 追加写存储用于减少原地修改和覆盖；
- 哈希链可令删除、插入、重排或修改历史事件更容易被发现；
- HMAC 能同时验证完整性和持有密钥者身份，但验证方需要共享密钥；
- 非对称签名让验证方只持有公钥，适合跨团队或外部核验；
- 无论 HMAC 还是签名，密钥都不应与业务数据库管理员权限绑定。

一种可教学的链式摘要可定义为：

```text
payloadHash = SHA-256(canonicalJson(eventPayload))
chainHash = HMAC-SHA-256(auditKey, previousChainHash || payloadHash || sequence)
```

这里的 `canonicalJson`、密钥轮换、分区起始锚点和算法版本均需显式记录。普通 `JSON.stringify` 或 Java Map 的非稳定字段顺序不能直接作为跨版本签名输入。

### 3. 哈希链不能单独证明“没有整段被替换”

如果攻击者同时控制业务库、审计库和 HMAC 密钥，就能重算整条链。因此需要额外边界：

- 将审计事件实时或准实时发送到独立系统/组件；
- 审计写入身份只允许追加，不允许更新和删除；
- 审计读取、保留策略变更、密钥管理由不同角色负责；
- 定期把最新链头锚定到攻击者无法回写的位置，例如 WORM/对象锁定存储或外部签名服务；
- 对日志管道中断建立失败告警，不允许静默丢失高风险事件。

### 4. Trace 与审计记录应关联，但不能互相替代

Trace 适合性能分析和跨组件关联，可能受采样、保留周期和字段裁剪影响；审计记录面向责任追溯，要求关键安全事件不采样、具有明确保留期并受更严格权限控制。推荐共享 `traceId`、`runId` 和 `toolCallId`，但分别存储：

```text
业务服务 -> OpenTelemetry Collector -> 可观测平台（诊断、可采样）
        \-> 审计事件写入器 -> 独立审计库/WORM（证据、不可采样）
```

### 5. “不记录正文”不等于失去可追溯性

对于密码、令牌、身份证号、Prompt 全文、工具返回全文等内容，应优先记录：字段级脱敏结果、资源 ID、版本号、记录数、允许字段清单、内容摘要与摘要算法版本。需要长期保存正文时，应单独加密并设置更严格的访问、保留与删除流程，而不是直接塞入 Span 属性或普通应用日志。

## 四、文章可采用的边界说明

### 适用场景

- Agent 能执行付款、退款、发信、改权限、改配置等高风险工具；
- 存在人工审批，需要证明“谁批准了什么、最终执行了什么”；
- 多租户或受监管系统，需要调查越权调用和异常自动化行为；
- 多服务、多工具链路，需要跨系统重建事件顺序。

### 不适用或不应过度设计的场景

- 纯本地、无副作用的学习 Demo，可先用结构化追加日志，不必立即引入签名服务和 WORM；
- 仅为性能诊断的普通 Trace，无需把所有 Span 升级为合规证据；
- 哈希链不能代替访问控制、独立存储、密钥管理、备份与告警；
- 不应记录模型隐藏推理或无边界保存全部内容来追求所谓“完整审计”。

## 五、写作时必须避免的错误表述

1. 不要写“Spring AI 已自动生成不可篡改审计日志”；它只提供工具调用可观测性和扩展点。
2. 不要写“哈希就是签名”；无密钥哈希只能校验内容一致性，不能证明记录者身份。
3. 不要写“链尾验证通过就能证明历史绝对真实”；若锚点和密钥也被攻破，攻击者仍可能重算。
4. 不要写“Trace 一定记录每次工具调用”；采样、SDK 配置、导出失败和保留期都可能导致 Trace 缺失。
5. 不要默认记录工具参数和结果全文；Spring AI 默认关闭内容导出，OpenTelemetry 也明确提示这些字段可能敏感。
6. 不要把应用服务器本地时间直接称为可信时间；至少应记录 UTC/偏移并确保基础设施时间同步。

## 六、建议文章示例的最小实现范围

建议 Java 示例只展示以下主线，避免伪造生产级密码基础设施：

1. 在工具执行边界构造结构化审计事件；
2. 对明确允许的字段生成稳定 JSON 和 `payloadHash`；
3. 使用服务端密钥生成 `chainHash`，保存 `previousChainHash`、`sequence` 和 `keyVersion`；
4. 使用 `ToolContext` 获取可信 `userId`、`tenantId`、`runId`，而不是接受模型生成这些字段；
5. 将事件发送到独立审计端口，接口只暴露追加方法；
6. 提供离线校验器，逐条验证序号、前序摘要和 HMAC；
7. 明确示例省略了密钥托管、WORM、跨分区锚定和生产级消息可靠投递。
