# AI Agent 高风险工具职责分离：一手资料调研

> 调研日期：2026-11-06
>
> 调研范围：NIST SP 800-53 Rev. 5.1、OWASP GenAI、Spring AI 官方文档
> 说明：本文将“来源事实”与“工程推导”明确分开；工程推导不是上述规范的原文要求。

## 一、问题定义

当 Agent 能够发起付款、批量删除、生产发布、权限变更等高风险动作时，只增加一个“确认按钮”仍可能留下明显缺口：发起请求的人可能同时成为审批人，审批结果可能只是一段可伪造的模型上下文，执行工具也可能继续使用发起人的长期高权限凭据。

本次调研要回答三个问题：

1. 为什么高风险动作需要把发起、审批、执行和审计职责拆开？
2. Spring AI 能提供哪些工具执行控制点，哪些业务约束必须由应用自己实现？
3. Java/Spring Boot 项目应如何设计可验证的职责分离门禁？

## 二、来源事实

### 2.1 NIST SP 800-53 AC-5 要求识别职责并用授权支持职责分离

NIST SP 800-53 Rev. 5.1 的 AC-5（Separation of Duties）控制要求组织：

- 识别并记录需要分离的职责；
- 定义系统访问授权，以支持这些职责的分离。

AC-5 的讨论说明，职责分离用于降低授权权限被滥用的可能性，以及在没有串通的情况下发生恶意活动的风险。它举出的边界包括：把业务职能分配给不同个人或角色，以及避免让管理访问控制的人同时管理审计职能。NIST 同时提醒，职责分离违规可能跨越多个系统和应用域，因此不能只检查某一个页面或服务。

官方来源：

- [NIST SP 800-53 Rev. 5 Update 1 发布页](https://csrc.nist.gov/pubs/sp/800/53/r5/upd1/final)
- [NIST SP 800-53 Rev. 5.1 OSCAL 派生 PDF（AC-5）](https://csrc.nist.gov/CSRC/media/Projects/risk-management/800-53%20Downloads/800-53r5/SP_800-53_v5_1-derived-OSCAL.pdf)

### 2.2 OWASP 要求对高影响动作采用人工审批，并在下游继续授权

OWASP LLM06:2025 Excessive Agency 将过多功能、过大权限和过度自主性列为损害性动作的重要成因。其缓解措施明确包括：

- 跟踪用户授权与安全范围；
- 代表用户执行时，在下游系统中使用该用户上下文和最小必要权限；
- 对高影响动作采用 human-in-the-loop，由人类在动作发生前审批；
- 审批可以位于 LLM 应用之外的下游系统，也可以位于工具实现内部。

OWASP《Securing Agentic Applications Guide 1.0》进一步把 API/Agent Gateway 视为工具调用的安全边界，要求它验证 Agent 身份并确认 Agent 是否有权以给定参数调用具体工具，同时记录和审计工具交互。该指南还指出，关键决策和高风险动作需要在执行前接受明确的人类复核与审批。

这些来源支持“审批不能只靠 Prompt 中一句已同意”“下游仍须独立授权”的结论，但没有规定所有系统必须采用固定的两人审批人数或某个具体数据库表结构。

官方来源：

- [OWASP LLM06:2025 Excessive Agency](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/)
- [OWASP Securing Agentic Applications Guide 1.0](https://genai.owasp.org/resource/securing-agentic-applications-guide-1-0/)

### 2.3 Spring AI 明确由应用负责执行工具，模型只提出调用请求

Spring AI Tool Calling 官方文档明确区分：模型提出工具调用请求并提供参数，应用负责实际执行工具并返回结果；模型不会直接取得工具背后的 API。这意味着权限检查和审批门禁应放在应用控制的工具执行边界，而不是依赖模型自律。

Spring AI 当前文档提供了几类相关控制点：

- 可以按单次请求通过 `.tools(...)` 暴露工具；文档特别提示，风险分级或破坏性工具通常应按请求添加，而不是作为默认工具暴露；
- 可以关闭 `ToolCallingAdvisor` 的自动注册，由应用自己检查模型返回的工具调用，再通过 `ToolCallingManager` 执行；官方将“外部审批门禁”列为用户控制工具执行的典型场景；
- `ToolContext` 可以把租户 ID、用户 ID、请求范围等不应交给模型的数据直接传给工具；这些数据不会发送给模型；
- 工具调用可产生 `spring.ai.tool` Micrometer observation，但工具参数和结果默认不会写入观测属性，因为它们可能包含敏感信息；
- 工具解析回退默认关闭。官方警告：若开启回退，解析器中所有工具都可能仅凭模型给出名称而被执行，包括高风险和破坏性工具。

Spring AI 提供的是执行控制点，不会自动验证“申请人与审批人必须不同”、审批是否绑定本次业务对象、审批是否已被使用等领域规则。

官方来源：

- [Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)

## 三、工程推导

以下内容是基于上述规范和框架能力形成的工程设计，不是 NIST、OWASP 或 Spring AI 的逐字规定。

### 3.1 把职责拆成四个独立主体

对高风险工具，建议至少区分：

| 职责 | 主要动作 | 不应同时拥有的能力 |
| --- | --- | --- |
| 发起者 | 提交业务目标与参数 | 批准自己的请求 |
| 审批者 | 核对影响范围并批准或拒绝 | 修改已审批参数、代替执行器绕过门禁 |
| 执行器 | 校验审批凭证并调用下游 | 自行生成审批结论 |
| 审计者 | 检索不可抵赖事件并复核 | 修改审批或执行记录 |

“主体”不一定都是真人。执行器通常是服务身份，审计者可能是安全团队角色。关键是授权集合不重叠，而不是仅在界面上显示不同名称。

### 3.2 审批必须是服务端权威状态，而不是模型上下文

模型消息、自然语言回复和工具参数都属于可操控输入，不能作为权威审批凭证。审批记录应由应用在可信存储中维护，并至少绑定：

- `approvalId`：审批记录标识；
- `requesterId`：发起主体；
- `approverId`：审批主体；
- `action`：具体动作；
- `resourceScope`：业务对象范围；
- `payloadDigest`：待执行参数摘要；
- `expiresAt`：过期时间；
- `status`：待审批、已批准、已拒绝、已消费、已过期；
- `policyVersion`：做出审批判断时使用的策略版本。

工具执行前必须从服务端读取该记录，检查 `requesterId != approverId`、动作与资源一致、参数摘要一致、未过期且未消费。不能相信模型传来的 `approved=true`。

### 3.3 审批和执行仍需独立授权

审批表示某个独立主体同意特定动作，并不等于工具可以越过下游授权。执行器仍需：

1. 校验调用者是否有资格发起该动作；
2. 校验审批者是否有资格批准该动作及其金额/环境范围；
3. 使用专门的服务身份调用下游；
4. 让下游再次校验动作范围和最小权限；
5. 把审批凭证与实际执行结果关联到不可修改的审计事件中。

### 3.4 Spring AI 的落点

建议的调用链如下：

```text
用户请求
  -> 模型生成高风险工具调用建议
  -> 应用暂停自动工具循环
  -> 创建待审批请求（服务端计算参数摘要）
  -> 独立审批者批准
  -> 应用恢复运行
  -> 工具执行边界读取 ToolContext 中的可信主体信息
  -> 服务端重新读取并消费审批记录
  -> 使用最小权限服务身份调用下游
  -> 写入审批与执行关联的审计事件
```

`ToolContext` 适合承载由应用注入的 `requesterId`、`runId` 和 `approvalId`，但它只是传递容器，不会替应用完成授权。高风险工具不应默认暴露给每次对话，且不应启用会让所有已注册工具都可被名称解析的宽泛回退。

## 四、可验证的 Java 领域规则

实现时可以把确定性约束集中在工具执行边界：

```java
/**
 * 校验并消费高风险操作审批，确保审批主体独立且审批内容未发生漂移。
 */
@Transactional
public Approval consumeApproval(String approvalId,
                                String requesterId,
                                String action,
                                String resourceScope,
                                String payloadDigest) {
    Approval approval = approvalRepository.lockById(approvalId);

    if (requesterId.equals(approval.getApproverId())) {
        throw new IllegalStateException("发起人不能审批自己的高风险操作");
    }
    if (!action.equals(approval.getAction())
            || !resourceScope.equals(approval.getResourceScope())
            || !payloadDigest.equals(approval.getPayloadDigest())) {
        throw new IllegalStateException("实际执行内容与已审批内容不一致");
    }
    if (!approval.isApproved() || approval.isExpired() || approval.isConsumed()) {
        throw new IllegalStateException("审批记录当前不可用于执行");
    }

    approval.markConsumed();
    return approval;
}
```

该示例只表达业务不变量。生产实现还应由数据库行锁、条件更新或唯一约束保证“检查并消费”的原子性，避免两个执行器同时消费同一审批。

## 五、测试清单

至少验证以下反例：

1. 发起人与审批人为同一主体时拒绝执行；
2. 只有模型消息写着“已批准”、但服务端无审批记录时拒绝执行；
3. 金额、收款方、资源 ID 或环境变化后拒绝执行；
4. 审批过期、撤销或已消费后拒绝执行；
5. 审批人不具备目标范围的审批权限时拒绝执行；
6. 两个执行器并发消费同一审批时只允许一个成功；
7. 审批服务可用但下游授权失败时不伪造成功；
8. 审计查询角色不能修改审批和执行记录。

## 六、边界与不确定性

- NIST AC-5 是通用安全控制，不是专为 AI Agent 编写；将其映射到 Agent 的发起、审批、执行和审计，是本文的工程推导。
- OWASP 要求高影响动作采用人工审批，但并不意味着所有只读工具都必须两人审批。应按业务风险分级。
- Spring AI 文档会随版本变化。本文核对的是 2026-11-06 可访问的官方参考页面；实现前应以项目锁定版本的参考文档和 Javadoc 为准。
- 职责分离不能替代最小权限、参数校验、幂等、审批有效期、预演确认和下游授权，它只解决其中“谁有权提出、批准、执行和复核”的边界。

## 七、结论

高风险 Agent 工具的安全边界不应是“模型询问了一次用户是否确认”，而应是可验证的权限关系：发起者不能批准自己的请求，审批必须绑定不可漂移的动作与参数，执行器必须在工具边界消费服务端权威审批，并继续接受下游最小权限授权，审计角色则与授权管理分离。

Spring AI 提供了按请求暴露工具、用户控制工具循环、`ToolContext` 和工具观测等落点；职责分离本身仍是应用必须明确建模、持久化并测试的业务安全规则。
