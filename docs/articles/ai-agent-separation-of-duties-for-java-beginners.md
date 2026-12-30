---
title: AI Agent 职责分离入门：别让同一个人发起、审批并执行高风险操作
description: 面向 Java 与 Spring Boot 初学者，讲清高风险 Agent 工具如何分离发起、审批、执行与审计职责，并在 Spring AI 工具边界落实确定性门禁。
date: 2026-11-06
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - 安全
category: 安全、权限与合规治理
domain: security-governance
level: L3-进阶
articleType: deep-dive
---

# AI Agent 职责分离入门：别让同一个人发起、审批并执行高风险操作

当 Agent 能发起付款、批量删除、生产发布或权限变更时，一个“确认执行”按钮并不等于安全。

如果任务发起人可以批准自己的请求，模型可以在上下文里伪造“已审批”，执行服务又持有长期高权限凭据，那么所谓审批只是流程装饰。真正的工程边界应是：**发起、审批、执行和审计由不同授权主体承担，并由服务端在工具执行前验证。**

> 版本与边界说明：本文依据 NIST SP 800-53 AC-5、OWASP GenAI 安全资料以及 2026-11-06 可访问的 Spring AI 官方文档。NIST 的职责分离是通用安全控制；将它映射到 Agent 工具流程，是本文的工程设计。Spring AI 提供执行控制点，但不会自动实现“发起人与审批人必须不同”等业务规则。

## 一、背景：为什么“用户确认过”还不够

假设财务 Agent 收到任务：

```text
把供应商 A 的 80 万元付款单提交并执行。
```

模型可能生成 `executePayment` 工具调用。应用弹出确认框，当前用户点击同意，然后工具开始付款。表面上有人确认，实际上仍有三个问题：

1. 当前用户可能就是付款申请人，相当于自己审批自己；
2. “已同意”可能只存在于模型消息里，不是服务端权威状态；
3. 审批后收款方、金额或付款单可能变化，执行内容已不再是原审批内容。

NIST SP 800-53 的 AC-5 要求识别需要分离的职责，并通过系统访问授权支持这种分离。OWASP 也建议高影响动作在执行前进行人工审批，同时继续在下游系统实施最小权限和独立授权。

因此，Agent 的确认流程不能只问“有没有人点过同意”，还要回答：

> 谁发起、谁审批、批准了什么、谁执行，以及谁能独立复核？

## 二、小白先理解：职责分离是什么

职责分离可以类比企业网银的双人复核：制单员创建付款，复核员检查并批准，银行系统按已批准内容执行，审计人员事后查看记录。

在 Agent 系统中，可以拆成四类主体：

| 职责 | 主要动作 | 不应同时拥有的能力 |
| --- | --- | --- |
| 发起者 | 提交业务目标与参数 | 批准自己的请求 |
| 审批者 | 核对影响范围并批准或拒绝 | 修改已审批内容后直接执行 |
| 执行器 | 校验并消费审批，调用下游 | 自行生成审批结论 |
| 审计者 | 查询证据并独立复核 | 修改审批与执行记录 |

这里的“主体”不一定都是真人。执行器通常是 Spring Boot 服务身份，审计者可能是安全团队角色。关键不是页面上显示了四个名称，而是它们的授权集合确实被系统隔离。

## 三、适用场景与不适用场景

### 适用场景

- 付款、退款、转账和额度调整；
- 批量删除、数据导出和敏感信息解密；
- 生产发布、配置变更和基础设施操作；
- 用户提权、角色授权和密钥轮换；
- 法务提交、对外发送或其他不可轻易撤销的动作。

### 不适用场景

- 普通知识查询、公开信息检索等低风险只读工具，通常不必强制双人审批；
- 职责分离不能代替参数校验、最小权限、幂等、审批有效期或预演确认；
- 同一账号换两个浏览器点击，不构成真正的主体分离；
- 把 `approved=true` 写进 Prompt、模型回复或工具参数，不构成可信审批；
- 仅在前端隐藏按钮，不能阻止直接调用后端接口。

应先按工具和业务影响做风险分级，只对高风险动作增加相称的审批成本。

## 四、核心原则：审批是服务端权威状态

模型上下文、自然语言回复和工具参数都是可操控输入。权威审批记录必须保存在应用可信存储中，并至少绑定：

| 字段 | 作用 |
| --- | --- |
| `approvalId` | 唯一标识一次审批 |
| `requesterId` | 记录发起主体 |
| `approverId` | 记录审批主体 |
| `action` | 绑定具体业务动作 |
| `resourceScope` | 绑定业务对象范围 |
| `payloadDigest` | 绑定待执行参数摘要 |
| `expiresAt` | 限制批准结果有效期 |
| `status` | 标识待审批、批准、拒绝、消费或过期 |
| `policyVersion` | 记录审批时使用的策略版本 |

执行前必须重新读取这条记录，不能相信模型传来的审批状态。

推荐调用链如下：

```text
用户提交任务
  -> 模型提出高风险工具调用建议
  -> 应用暂停自动工具循环
  -> 服务端创建待审批请求并计算参数摘要
  -> 独立审批者批准
  -> 应用恢复任务
  -> 工具边界读取可信主体与审批标识
  -> 原子校验并消费审批
  -> 最小权限服务身份调用下游
  -> 写入审批与执行关联的审计事件
```

## 五、Spring AI 在哪里接入

Spring AI Tool Calling 的边界很重要：模型只提出工具调用请求，实际工具由应用执行。因此职责分离应落在应用控制的执行边界。

可以使用以下控制点：

- 通过单次请求的 `.tools(...)` 暴露高风险工具，不把破坏性工具默认开放给所有对话；
- 让应用检查模型返回的工具调用，再决定何时交给 `ToolCallingManager` 执行；
- 通过 `ToolContext` 传递 `requesterId`、`runId`、`approvalId` 等可信上下文，避免把它们交给模型填写；
- 使用 `spring.ai.tool` Observation 记录执行指标，但不要默认采集敏感参数和结果。

`ToolContext` 只是可信数据传递容器，不会替应用完成授权。即使模型说“财务总监已经批准”，工具仍必须查询服务端审批记录。

## 六、Java 最小实现：在工具边界原子消费审批

下面示例聚焦职责分离的核心不变量。审批查询必须加锁，避免两个执行器同时消费同一条批准记录。

```java
/**
 * 高风险工具审批服务。
 *
 * <p>负责在工具实际执行前校验并消费服务端权威审批记录，适用于付款、
 * 批量删除、生产变更等需要独立复核的操作。核心协作对象包括审批仓储、
 * 权限服务与高风险工具执行器。</p>
 */
@Service
public class HighRiskApprovalService {

    private final ApprovalRepository approvalRepository;
    private final ApprovalPermissionService approvalPermissionService;

    public HighRiskApprovalService(ApprovalRepository approvalRepository,
                                   ApprovalPermissionService approvalPermissionService) {
        this.approvalRepository = approvalRepository;
        this.approvalPermissionService = approvalPermissionService;
    }

    /**
     * 校验并消费一条高风险操作审批。
     *
     * @param approvalId 审批记录唯一标识
     * @param requesterId 任务发起主体标识
     * @param action 待执行的业务动作
     * @param resourceScope 待操作的业务对象范围
     * @param payloadDigest 待执行参数的稳定摘要
     * @return 已通过校验并标记为已消费的审批记录
     * @throws IllegalStateException 审批主体不独立、内容不一致或状态不可用
     */
    @Transactional
    public Approval consumeApproval(String approvalId,
                                    String requesterId,
                                    String action,
                                    String resourceScope,
                                    String payloadDigest) {
        // MAIN：通过数据库行锁读取，保证检查状态与消费审批处于同一事务。
        Approval approval = approvalRepository.lockById(approvalId);

        if (requesterId.equals(approval.getApproverId())) {
            throw new IllegalStateException("发起人不能审批自己的高风险操作");
        }

        // MAIN：审批必须绑定实际动作、资源范围和参数摘要，任一变化都需要重新审批。
        if (!action.equals(approval.getAction())
                || !resourceScope.equals(approval.getResourceScope())
                || !payloadDigest.equals(approval.getPayloadDigest())) {
            throw new IllegalStateException("实际执行内容与已审批内容不一致");
        }

        if (!approval.isApproved() || approval.isExpired() || approval.isConsumed()) {
            throw new IllegalStateException("审批记录当前不可用于执行");
        }

        approvalPermissionService.checkApprovalScope(
                approval.getApproverId(), action, resourceScope);
        approval.markConsumed();
        return approval;
    }
}
```

工具入口只接收业务参数，不允许模型直接决定发起人和审批人：

```java
/**
 * 付款工具。
 *
 * <p>仅在应用完成独立审批后执行付款，调用下游时仍使用最小权限服务身份。</p>
 */
@Component
public class PaymentTools {

    private final HighRiskApprovalService highRiskApprovalService;
    private final PaymentGateway paymentGateway;

    public PaymentTools(HighRiskApprovalService highRiskApprovalService,
                        PaymentGateway paymentGateway) {
        this.highRiskApprovalService = highRiskApprovalService;
        this.paymentGateway = paymentGateway;
    }

    /**
     * 执行已经独立审批的供应商付款。
     *
     * @param request 模型提出的付款业务参数
     * @param toolContext 应用注入的可信运行与审批上下文
     * @return 下游付款受理结果
     */
    @Tool(description = "执行已经完成独立审批的供应商付款")
    public PaymentResult executePayment(PaymentRequest request, ToolContext toolContext) {
        String requesterId = (String) toolContext.getContext().get("requesterId");
        String approvalId = (String) toolContext.getContext().get("approvalId");
        String payloadDigest = request.stableDigest();

        highRiskApprovalService.consumeApproval(
                approvalId,
                requesterId,
                "PAY_SUPPLIER",
                request.supplierId(),
                payloadDigest);

        // MAIN：审批通过不等于绕过下游授权，网关仍使用最小权限服务身份。
        return paymentGateway.pay(request);
    }
}
```

示例没有对缺失审批做默认放行，也没有吞掉授权异常。违反安全前提时必须尽早失败。

## 七、摘要绑定为什么不可省

审批人看到的是“向供应商 A 支付 80 万元”。如果执行前金额被改成 800 万元，而系统只检查 `approvalId`，审批就失去了意义。

应对待执行内容做规范化后计算摘要：

```text
payloadDigest = SHA-256(
  action + supplierId + amount + currency + invoiceIds + policyVersion
)
```

摘要字段必须覆盖会影响风险判断的全部业务参数，并使用稳定序列化规则。不要直接对随字段顺序变化的普通 JSON 字符串计算摘要。

若参数发生变化，应创建新审批，而不是悄悄更新旧记录。

## 八、常见坑

### 1. 让模型判断是否已审批

Prompt 可能被注入，模型也可能误读上下文。审批状态只能由服务端查询。

### 2. 发起人和审批人使用同一业务账号

两个页面、两个会话不代表两个主体。服务端必须比较稳定主体标识，并校验审批角色范围。

### 3. 审批只绑定动作名

只批准 `executePayment` 过于宽泛。还要绑定资源、金额、环境等影响风险的参数。

### 4. 审批记录可重复消费

重试或并发恢复可能让同一批准结果执行两次。检查与消费必须通过行锁、条件更新或等价机制实现原子性。

### 5. 审批后直接使用超级管理员凭据

审批不是万能通行证。执行器和下游仍需最小权限，并再次限制具体动作与资源范围。

### 6. 审计角色可以修改审批记录

能改证据的人无法独立复核。审计查询权限应与审批、执行和授权管理权限分离。

### 7. 所有工具都强制双人审批

低风险只读工具也走重审批，会导致流程绕行和审批疲劳。应按风险分级配置策略。

## 九、实践建议与测试清单

上线前至少验证：

1. 发起人与审批人为同一主体时拒绝执行；
2. 只有模型消息声称“已批准”时拒绝执行；
3. 金额、收款方、资源或环境变化后拒绝执行；
4. 审批过期、撤销或已消费后拒绝执行；
5. 审批人超出其可批准金额或资源范围时拒绝执行；
6. 两个执行器并发消费同一审批时只允许一个成功；
7. 审批通过但下游授权失败时，不伪造成功结果；
8. 审计查询角色无法修改审批和执行记录；
9. 审批、消费、下游请求和结果可以通过同一 `runId` 关联；
10. 高风险工具未被本次请求显式开放时，模型无法通过名称解析绕过策略。

## 十、总结

AI Agent 的高风险审批，不是让模型问一句“是否确认”，而是建立可验证的权力边界：

- 发起者不能批准自己的请求；
- 审批必须保存在服务端并绑定具体动作、资源和参数；
- 执行器在工具边界原子消费审批；
- 审批通过后，下游仍执行最小权限授权；
- 审计角色独立复核且不能修改证据。

Spring AI 能提供工具暴露、用户控制工具循环、`ToolContext` 和观测等接入点；职责分离本身仍是应用必须明确建模、持久化和测试的业务安全规则。

## 参考资料

- [NIST SP 800-53 Rev. 5 Update 1](https://csrc.nist.gov/pubs/sp/800/53/r5/upd1/final)
- [NIST SP 800-53 Rev. 5.1 OSCAL 派生 PDF（AC-5）](https://csrc.nist.gov/CSRC/media/Projects/risk-management/800-53%20Downloads/800-53r5/SP_800-53_v5_1-derived-OSCAL.pdf)
- [OWASP LLM06:2025 Excessive Agency](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/)
- [OWASP Securing Agentic Applications Guide 1.0](https://genai.owasp.org/resource/securing-agentic-applications-guide-1-0/)
- [Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
