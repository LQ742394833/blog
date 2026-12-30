---
title: AI Agent 防篡改审计入门：日志写下来了，怎么证明后来没被改过
description: 面向 Java 与 Spring Boot 初学者，讲清 Agent 高风险工具审计记录如何通过追加写、哈希链、密钥隔离与外部锚定形成可验证证据链。
date: 2026-11-07
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - 审计日志
  - 安全
category: 安全、权限与合规治理
domain: security-governance
level: L3-进阶
articleType: deep-dive
---

# AI Agent 防篡改审计入门：日志写下来了，怎么证明后来没被改过

Agent 调用退款、提权或生产发布工具后，数据库里留下了一条“执行成功”。但如果掌握数据库权限的人可以修改这条记录，事后看到的日志还可信吗？

上一篇审计日志文章解决的是“应该记录哪些业务事实”，本文继续解决更窄也更难的问题：**如何让历史记录被删除、插入、重排或修改时能够被发现。**工程上不能只给表加一个 `hash` 字段，而要同时考虑追加写、密码完整性、密钥隔离、独立存储、时间基准和外部锚定。

> 版本与边界说明：本文依据 2026-11-07 可访问的 NIST、OWASP、Spring AI 与 OpenTelemetry 官方资料。Spring AI 提供工具执行边界和可观测性，但不原生提供不可篡改审计账本。文中的表结构、哈希链和存储拓扑属于工程设计，不是框架内置能力。

## 一、背景：普通审计表为什么仍可能失真

假设付款 Agent 的执行链是：

```text
模型提出付款 -> 规则校验 -> 人工审批 -> 工具执行 -> 下游回执
```

应用把每一步写入 `agent_audit_event`。这已经比只打印一行应用日志可靠，但仍可能发生：

- 管理员把审批人从 A 改成 B；
- 攻击者删除一次失败调用，只保留成功重试；
- 程序用 `UPDATE` 覆盖原状态，丢失“当时结果未知”的事实；
- 日志、业务数据和签名密钥都由同一个账号管理；
- 多台服务器时间不一致，无法还原真实先后顺序。

NIST SP 800-53 AU-9 要求保护审计信息和审计工具，防止未授权访问、修改与删除，并提出独立存储和密码完整性保护等增强控制。OWASP 的 Agent 安全指南也建议记录工具调用、人工审批和状态变化，并在敏感部署中采用不可变日志，可选择 HMAC 保护完整性与真实性。

所以问题不是“有没有日志”，而是：

> 日志由谁写入、谁能修改、修改后能否发现，以及验证依据是否也在攻击者控制范围内？

## 二、小白先理解六个概念

### 1. 追加写

事件发生后只允许新增事实，不原地修改旧记录。工具超时后先写 `TOOL_RESULT_UNKNOWN`，后来对账成功再追加 `TOOL_EFFECT_VERIFIED`，而不是把旧记录更新成成功。

追加写保留了系统认知变化，但数据库管理员仍可能直接改表，所以它只是第一层边界。

### 2. 载荷摘要

先把允许进入审计的字段按稳定规则序列化，再计算 SHA-256：

```text
payloadHash = SHA-256(canonicalJson(eventPayload))
```

摘要可以发现内容变化，但普通哈希不能证明“是谁写的”。攻击者若能改内容，也可能重新计算哈希。

### 3. HMAC 与数字签名

HMAC 使用服务端密钥计算认证码，能同时校验内容完整性和持有密钥者身份。非对称签名则由私钥签名、公钥验证，更适合跨团队核验。

二者都要求密钥与业务数据库权限隔离。把 HMAC 密钥写在同一张配置表里，攻击者仍可改完日志后重算。

### 4. 哈希链

每条事件把前一条链值纳入计算：

```text
chainHash = HMAC-SHA-256(
  auditKey,
  previousChainHash || payloadHash || sequence
)
```

这样修改、删除、插入或重排中间事件会使后续链值不匹配。`sequence` 必须由可信写入端单调分配，不能让模型生成。

### 5. 链头锚定

哈希链不能证明“整条链从未被替换”。如果攻击者同时控制审计库和密钥，他可以重算全部记录。因此要定期把最新链头写入无法回写的位置，例如启用对象锁定的存储或独立签名服务。

锚定的价值是给攻击者控制范围之外留下一个校验点。

### 6. 统一时间基准

NIST AU-8 要求审计时间戳能映射到 UTC 或明确的 UTC 偏移，并满足所需精度。应用应使用 `Instant` 保存 UTC 时间，并保证基础设施时钟同步。仅保存没有时区的 `LocalDateTime`，不能可靠比较跨服务器事件顺序。

## 三、适用场景与不适用场景

### 适用场景

- Agent 能付款、退款、发信、改权限或修改生产配置；
- 流程包含人工审批，需要证明“批准内容”和“执行内容”一致；
- 多租户或受监管系统需要调查越权与异常自动化行为；
- 多服务、多工具共同执行任务，需要重建完整事件顺序；
- 审计记录可能被高权限内部人员接触。

### 不适用或不应过度设计的场景

- 纯本地、无副作用的学习 Demo，可先采用结构化追加日志；
- 只为查看延迟和错误率的普通 Trace，不必全部升级为合规证据；
- 哈希链不能代替访问控制、备份、保留策略和安全告警；
- 不要为了“证据完整”保存模型隐藏推理或无限期复制全部 Prompt；
- 如果业务系统已有受控审计账本，Agent 层应关联其业务回执，不要重复建设第二套真相源。

## 四、审计事件应该记录什么

高风险动作至少拆成四个事实：

| 事件 | 记录重点 |
| --- | --- |
| `TOOL_REQUESTED` | 工具名、规范化参数摘要、策略版本 |
| `APPROVAL_DECIDED` | 审批主体、决定、被批准的参数摘要 |
| `TOOL_EXECUTED` | 实际动作、目标资源版本、执行主体 |
| `TOOL_EFFECT_VERIFIED` | 下游业务回执、最终状态、对账时间 |

公共字段建议包含 `eventId`、`runId`、`traceId`、`toolCallId`、`tenantId`、可信主体、UTC 时间、序号、算法版本和密钥版本。

审批与执行事件必须引用同一份规范化参数摘要。模型说“已审批”不算证据，审批主体和租户应从认证上下文取得。

## 五、Spring AI 的接入边界

Spring AI 官方文档说明，模型提出工具调用请求，实际工具由应用执行。因此最合适的审计点是应用控制的工具执行边界：

- 使用 `ToolContext` 传递 `userId`、`tenantId`、`runId` 等可信数据，不把它们作为模型参数；
- 在调用真实下游前追加 `TOOL_EXECUTED` 或“执行已开始”事件；
- 下游返回稳定业务回执后追加结果事件；
- 使用 `traceId` 关联 Spring AI Observation，但独立保存审计事件。

Spring AI 的 `spring.ai.tool` Observation 适合诊断耗时和关联调用。工具参数与结果默认不导出，因为它们可能包含敏感信息。Trace 还可能采样、裁剪或短期保留，所以不能直接充当防篡改审计账本。

```text
业务服务 -> OpenTelemetry -> 可观测平台（诊断，可采样）
        \-> 审计写入端 -> 独立审计存储（证据，不采样）
                              \-> 外部链头锚定
```

## 六、Java 最小实现：生成可验证的链式认证码

下面示例假设上游已经产生稳定字段顺序的 UTF-8 JSON。生产系统应明确规范化 JSON 规则，记录算法与密钥版本，并通过 KMS、HSM 或独立密钥服务管理密钥。

```java
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.util.Base64;

/**
 * Agent 审计链认证码计算器。
 *
 * <p>用于为已经完成字段白名单过滤和稳定序列化的审计事件生成链式认证码，
 * 适用于高风险工具调用、审批和结果核验事件。核心协作对象是独立审计写入端
 * 与受控密钥服务，本类不负责保存密钥或修改历史记录。</p>
 */
public class AuditChainAuthenticator {

    private static final String HMAC_ALGORITHM = "HmacSHA256";

    /**
     * 计算当前审计事件的链式认证码。
     *
     * @param canonicalPayload 已按固定字段顺序生成的 UTF-8 JSON
     * @param previousChainHash 前一条事件的链式认证码，分区首条使用约定起始值
     * @param sequence 当前分区内由服务端分配的单调序号
     * @param auditKey 从受控密钥服务取得的当前版本密钥
     * @return Base64 编码的链式认证码
     */
    public String calculate(String canonicalPayload,
                            String previousChainHash,
                            long sequence,
                            byte[] auditKey) {
        try {
            // MAIN：将前序链值、稳定载荷和序号共同纳入认证，历史变化会影响后续链值。
            String authenticatedData = previousChainHash
                    + "\n"
                    + canonicalPayload
                    + "\n"
                    + sequence;

            Mac mac = Mac.getInstance(HMAC_ALGORITHM);
            mac.init(new SecretKeySpec(auditKey, HMAC_ALGORITHM));
            byte[] chainHash = mac.doFinal(authenticatedData.getBytes(StandardCharsets.UTF_8));
            return Base64.getEncoder().encodeToString(chainHash);
        } catch (Exception exception) {
            // 密码算法或密钥初始化失败属于系统配置错误，必须立即暴露，禁止静默降级为普通日志。
            throw new IllegalStateException("审计链认证码计算失败", exception);
        }
    }
}
```

工具边界不应自己随意拼接操作者信息，而应从 `ToolContext` 取得可信上下文：

```java
/**
 * 执行已经完成审批的生产配置变更。
 *
 * @param request 模型提出的配置变更业务参数
 * @param toolContext 应用注入的可信运行上下文
 * @return 下游系统返回的稳定业务回执
 */
@Tool(description = "执行已经完成审批的生产配置变更")
public ChangeReceipt changeProductionConfig(ChangeRequest request, ToolContext toolContext) {
    String runId = (String) toolContext.getContext().get("runId");
    String userId = (String) toolContext.getContext().get("userId");
    String tenantId = (String) toolContext.getContext().get("tenantId");

    // MAIN：审计端只接受追加事件；参数正文先按字段白名单规范化并计算摘要。
    auditEventAppender.appendExecutionStarted(runId, userId, tenantId, request);
    ChangeReceipt receipt = configurationGateway.change(request);
    auditEventAppender.appendEffectVerified(runId, userId, tenantId, receipt);
    return receipt;
}
```

示例刻意没有把密钥写进配置文件，也没有声称两次 `append` 与远程操作天然具备原子性。生产环境还需要可靠消息投递、链分区并发控制、密钥轮换、链头锚定和失败告警。

## 七、存储与验证流程

建议按以下顺序落地：

1. 业务服务构造经过白名单过滤的结构化事件；
2. 审计写入端分配分区序号，读取前一条链值；
3. 使用当前 `keyVersion` 生成链式认证码；
4. 以只追加身份写入独立审计存储；
5. 定期把链头、分区、序号和时间写入外部锚点；
6. 离线校验器从可信起点逐条重算，并核对外部锚点；
7. 发现断链、序号缺口、锚点不一致或写入中断时立即告警。

同一运行中的事件可以共享 `runId` 和 `traceId`，但哈希链通常应按租户、日期或审计分区组织，避免全局单链成为并发瓶颈。分区策略一旦确定，应纳入可审计配置，不能悄悄变化。

## 八、常见坑

### 坑一：只算 SHA-256 就叫“防篡改”

攻击者能改正文时，通常也能重算无密钥哈希。普通摘要适合内容寻址，不能证明记录者身份。

### 坑二：直接对 Java `Map` 的 JSON 结果签名

字段顺序、空值、数字格式和序列化库升级都可能改变字节结果。必须先定义稳定序列化规则，并记录 `schemaVersion` 与 `algorithmVersion`。

### 坑三：审计库、密钥和业务库归同一个管理员

这会让攻击者同时拥有改记录、重算链和删除锚点的能力。写入、读取、保留策略与密钥管理应按职责分离。

### 坑四：把 Trace 当审计证据

Trace 可能采样、导出失败或较早过期。它适合排障，审计事件则要求关键安全事实不采样并按明确期限保存。

### 坑五：为了完整记录全部参数与结果

OpenTelemetry 明确提醒，GenAI 输入输出、工具参数和结果可能包含敏感信息。优先保存资源标识、版本、记录数、字段白名单和内容摘要；确需保存正文时，应单独加密并施加更严格权限。

### 坑六：审计写失败后继续执行高风险工具

如果系统要求高风险动作必须可追溯，那么执行前审计事件写入失败应让动作尽早失败，而不是退化为普通日志后继续。具体失败策略应由风险等级明确规定。

## 九、实践建议

- 先从一类高风险工具试点，不要一次性给所有日志加签；
- 把事件字段白名单和规范化规则当作版本化契约；
- 使用 `ToolContext` 获取可信身份，拒绝模型传入审批人和租户；
- 让审计写入账号只有追加权限，查询和管理权限由不同角色持有；
- 定期自动校验整条链，并演练删除一条记录后能否触发告警；
- 将链头锚定到独立边界，保留锚定失败和恢复记录；
- 对工具参数、结果和 Prompt 坚持数据最小化，避免审计系统成为新的敏感数据仓库。

## 十、总结

防篡改审计不是给日志多加一个哈希字段，而是一组相互配合的工程边界：

1. 用追加事件保留事实变化；
2. 用稳定序列化、HMAC 或签名发现内容变化；
3. 用哈希链发现删除、插入和重排；
4. 用独立存储、密钥隔离和外部锚定缩小攻击者控制范围；
5. 用 UTC 时间、稳定标识和业务回执还原真实执行链；
6. 用数据最小化避免审计带来新的泄露风险。

对 Agent 而言，真正重要的不只是“系统记录了什么”，而是当记录受到质疑时，系统能否给出独立、可验证的证据。

## 参考资料

- [NIST SP 800-53 Rev. 5.1](https://csrc.nist.gov/pubs/sp/800/53/r5/upd1/final)
- [OWASP Securing Agentic Applications Guide 1.0](https://genai.owasp.org/resource/securing-agentic-applications-guide-1-0/)
- [Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
- [OpenTelemetry GenAI 语义约定](https://opentelemetry.io/docs/specs/semconv/registry/attributes/gen-ai/)
