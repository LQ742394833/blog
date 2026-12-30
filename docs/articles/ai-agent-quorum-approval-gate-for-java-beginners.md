---
title: AI Agent 多人审批聚合入门：两个人都同意，才允许高风险工具执行
description: 面向 Java 与 Spring Boot 初学者，讲清高风险 Agent 工具如何冻结审批规则、聚合多人决议，并用原子门禁避免重复执行。
date: 2026-12-02
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - Spring Security
category: 安全、权限与合规治理
domain: security-governance
level: L3-进阶
articleType: deep-dive
---

# AI Agent 多人审批聚合入门：两个人都同意，才允许高风险工具执行

单人确认适合一般风险动作，但大额退款、批量删除、生产发布和权限授予往往需要两人甚至多个角色共同批准。

真正困难的不是多放几个“同意”按钮，而是保证：**审批人不能重复，审批规则不会中途漂移，并发提交只形成一个最终决议，满足人数的审批票也只能被工具消费一次。**

> 版本与边界说明：本文依据 2026-12-02 可访问的 Spring AI、Spring Security、Jakarta Persistence 与 NIST 官方资料。Spring AI 提供工具执行前的暂停和应用接管点，Spring Security 提供即时授权，JPA 提供并发控制基础；文中的法定人数、角色组合、拒绝规则和审批票状态机属于应用侧工程设计，不是框架原生的多人审批引擎。

## 一、背景：两个人点过同意，为什么仍可能不安全

假设财务 Agent 准备执行一笔 80 万元退款，业务规定必须由财务负责人和业务负责人共同批准。

一个只维护 `approvedCount` 的实现可能这样工作：

```text
读取 approvedCount = 0
  -> 审批人 A 点击两次，同一身份被重复计数
  -> 审批期间规则从 2 人改成 1 人
  -> 两个请求并发把状态改成 APPROVED
  -> 两个执行器又各消费一次审批结果
```

最终页面显示“已双人审批”，但系统既没有证明是两个独立主体，也没有保证只执行一次。

因此，多人审批需要回答五个工程问题：

1. 谁有资格参与这张审批票；
2. 同一主体是否只能做一次决定；
3. 需要几票，以及哪些角色必须出现；
4. 同意、拒绝、过期同时发生时如何收敛；
5. 最终批准怎样安全地交给高风险工具消费。

## 二、小白先理解三个核心概念

### 1. 审批票

审批票不是一条聊天消息，而是一份服务端权威记录。它绑定一次具体工具调用、参数摘要、资源范围、有效期和审批策略。

### 2. 法定人数

法定人数表示形成有效决议所需的最低同意数量，例如：

- `2-of-2`：两个人都必须同意；
- `2-of-3`：三名候选审批人中至少两人同意；
- “财务 1 人 + 业务 1 人”：不只看票数，还要求角色组合成立。

选择哪一种不是模型决策，而是业务风险政策。

### 3. 最终决议

个人决议是某位审批人的 `APPROVE` 或 `REJECT`；最终决议是系统根据冻结的规则聚合出的 `APPROVED` 或 `REJECTED`。模型不能自行宣布最终决议。

## 三、适用场景与不适用场景

### 适用场景

- 大额付款、退款、转账和额度调整；
- 批量删除、敏感数据导出和权限授予；
- 生产发布、基础设施变更和密钥轮换；
- 法务提交、对外发送等难以撤销的操作；
- 明确要求不同岗位共同确认的内部控制流程。

### 不适用场景

- 公开信息查询和普通知识检索等低风险只读工具；
- 强实时、低风险且等待人工会破坏业务目标的操作；
- 多个审批人实际共用一个账号的形式审批；
- 希望用多人审批替代权限校验、参数校验、幂等或下游风控的场景。

审批成本应与风险匹配。所有工具都要求多人批准，只会制造审批疲劳和绕流程行为。

## 四、Spring AI 能做什么，不能做什么

Spring AI 的 Tool Calling 由应用实际执行工具。当前官方文档中的 `requiresConfirmation` 可以在工具运行前暂停工具循环；应用也可以关闭自动工具循环，通过 `ToolCallingManager` 接管每次迭代。

这些能力提供了合适的**暂停点**，但不会自动完成：

- `K-of-N` 人数计算；
- 必需角色校验；
- 审批票持久化；
- 并发决议收敛；
- 最终批准的一次性消费。

`ToolContext` 可以把 `ticketId`、当前认证主体和租户等服务端可信信息传给工具，而且这些内容不发送给模型。但它只是传递容器，不是授权系统。

推荐链路如下：

```text
模型提出高风险工具调用
  -> 应用暂停工具循环
  -> 创建审批票并冻结策略
  -> 多名审批人分别提交决议
  -> 应用聚合法定人数与必需角色
  -> 形成唯一最终决议
  -> 工具边界原子消费 APPROVED 审批票
  -> 重新校验权限、资源版本和业务不变量
  -> 调用下游并记录审计事件
```

## 五、创建审批票时必须冻结规则

审批开始后再读取“当前最新策略”，会让同一张票的规则发生变化。例如第一位审批人操作时需要两票，第二位审批时策略已经改成一票，旧票便可能被意外放行。

创建审批票时至少保存：

| 字段 | 作用 |
| --- | --- |
| `runId`、`toolCallId` | 关联具体 Agent 运行与工具调用 |
| `toolName` | 绑定待执行动作 |
| `argumentDigest` | 绑定规范化后的关键参数 |
| `requesterId`、`tenantId` | 绑定发起主体和租户 |
| `resourceScope` | 绑定可操作对象范围 |
| `policyVersion` | 记录使用的审批策略版本 |
| `requiredApprovalCount` | 冻结所需同意人数 |
| `requiredRoles` | 冻结必需角色集合 |
| `expiresAt` | 限制批准有效期 |
| `resourceVersion` | 绑定审批时看到的业务版本 |

策略变更后，应让旧票继续按原快照完成，或显式作废并重新发起。不要静默改写旧票。

## 六、数据模型：审批票与个人决议分开保存

建议至少拆成两张表：

```text
approval_ticket
- id
- tenant_id
- run_id
- tool_call_id
- tool_name
- argument_digest
- policy_version
- required_approval_count
- required_roles_snapshot
- status
- expires_at
- version

approval_decision
- id
- ticket_id
- approver_id
- approver_role
- decision
- decided_at
- unique(ticket_id, approver_id)
```

`unique(ticket_id, approver_id)` 是关键约束：同一审批人对同一张票只能产生一条决议。不要让前端传入或模型生成 `approvedCount`；人数必须由服务端根据不可修改的决议明细聚合。

审批票状态可以设计为：

```text
PENDING -> APPROVED | REJECTED | EXPIRED | CANCELLED
APPROVED -> CONSUMED
```

这些终态不能被后来的同意票“复活”。`APPROVED` 也不等于业务动作成功，它只代表工具获得一次尝试执行的资格。

## 七、Java 落地：事务内写决议并重新聚合

下面示例聚焦主流程。审批资格来自服务端认证身份，规则来自审批票快照。

```java
/**
 * 多人审批聚合服务。
 *
 * <p>负责登记个人审批决议，并根据审批票中冻结的规则形成最终决议。
 * 适用于高风险 Agent 工具的多人复核场景，核心协作对象为审批票仓储、
 * 审批决议仓储和审批权限服务。</p>
 */
@Service
public class QuorumApprovalService {

    private final ApprovalTicketRepository ticketRepository;
    private final ApprovalDecisionRepository decisionRepository;
    private final ApprovalPermissionService permissionService;

    public QuorumApprovalService(ApprovalTicketRepository ticketRepository,
                                 ApprovalDecisionRepository decisionRepository,
                                 ApprovalPermissionService permissionService) {
        this.ticketRepository = ticketRepository;
        this.decisionRepository = decisionRepository;
        this.permissionService = permissionService;
    }

    /**
     * 提交一名审批人的决议，并重新计算审批票最终状态。
     *
     * @param ticketId 审批票唯一标识
     * @param approverId 服务端认证得到的审批主体标识
     * @param decision 个人审批决议
     * @return 提交后审批票的权威状态
     * @throws IllegalStateException 审批票不可继续、审批人无资格或违反职责分离时抛出
     */
    @Transactional
    public ApprovalStatus decide(String ticketId,
                                 String approverId,
                                 ApprovalDecisionType decision) {
        ApprovalTicket ticket = ticketRepository.findById(ticketId)
                .orElseThrow(() -> new IllegalStateException("审批票不存在"));

        if (!ticket.isPending() || ticket.isExpired()) {
            throw new IllegalStateException("审批票当前不可继续审批");
        }
        if (ticket.getRequesterId().equals(approverId)) {
            throw new IllegalStateException("发起人不能审批自己的高风险操作");
        }

        // MAIN：资格基于服务端身份与审批票快照校验，不信任模型或请求体中的角色声明。
        ApprovalRole approverRole = permissionService.checkAndGetRole(
                approverId, ticket.getTenantId(), ticket.getPolicyVersion());

        // MAIN：数据库唯一约束保证同一主体不能通过重复请求凑够审批人数。
        decisionRepository.save(new ApprovalDecision(
                ticketId, approverId, approverRole, decision));

        List<ApprovalDecision> decisions = decisionRepository.findAllByTicketId(ticketId);

        // MAIN：拒绝优先还是继续等待必须由冻结的业务策略决定，不能交给模型临时判断。
        if (ticket.isVetoedBy(decisions)) {
            ticket.reject();
            return ticket.getStatus();
        }

        if (ticket.hasRequiredCount(decisions) && ticket.hasRequiredRoles(decisions)) {
            ticket.approve();
        }
        return ticket.getStatus();
    }
}
```

实体上的 `@Version` 可以发现两个审批请求同时修改同一张票的冲突：

```java
/**
 * 多人审批票实体。
 *
 * <p>保存一次高风险工具调用的审批规则快照与最终状态。</p>
 */
@Entity
public class ApprovalTicket {

    @Id
    private String id;

    @Enumerated(EnumType.STRING)
    private ApprovalStatus status;

    private int requiredApprovalCount;

    private Instant expiresAt;

    /** 用于发现并发审批导致的状态竞争。 */
    @Version
    private long version;
}
```

`@Version` 只负责暴露并发冲突，不能替代重复审批唯一约束、角色校验和法定人数计算。出现 `OptimisticLockException` 后应重新读取权威状态；如果票已进入终态，就返回该终态，而不是拿旧实体原样重试。

## 八、工具执行前必须一次性消费

达到法定人数后，如果两个执行器都看到 `APPROVED`，仍可能执行两次。工具边界需要把“检查批准”和“取得执行权”合成一个原子动作。

```java
/**
 * 高风险退款工具。
 *
 * <p>仅消费已经满足多人审批规则的审批票，并在消费成功后执行退款。</p>
 */
@Component
public class RefundTools {

    private final ApprovalTicketRepository ticketRepository;
    private final RefundGateway refundGateway;

    public RefundTools(ApprovalTicketRepository ticketRepository,
                       RefundGateway refundGateway) {
        this.ticketRepository = ticketRepository;
        this.refundGateway = refundGateway;
    }

    /**
     * 执行已完成多人审批的退款。
     *
     * @param request 退款业务参数
     * @param toolContext 应用注入的可信工具上下文
     * @return 退款受理结果
     */
    @Tool(description = "执行已经完成多人审批的大额退款")
    public RefundResult refund(RefundRequest request, ToolContext toolContext) {
        String ticketId = (String) toolContext.getContext().get("approvalTicketId");

        // MAIN：条件更新必须只允许 APPROVED -> CONSUMED 成功一次。
        int consumed = ticketRepository.consumeApprovedTicket(
                ticketId, request.stableDigest(), Instant.now());
        if (consumed != 1) {
            throw new IllegalStateException("审批票未批准、已过期或已经被消费");
        }

        // MAIN：多人审批不替代下游权限、资源版本、幂等键和领域不变量校验。
        return refundGateway.refund(request);
    }
}
```

审批票消费与远程退款通常无法放进同一个数据库事务。生产系统仍需稳定幂等键、执行账本和结果未知对账，不能因为票已消费就把网络超时伪装成成功。

## 九、并发与拒绝规则怎样收敛

多人审批最容易在边界时刻出错：

| 并发情况 | 正确处理 |
| --- | --- |
| 同一用户重复提交 | 唯一约束拒绝第二条决议 |
| 两人同时同意 | 一个事务成功推进状态，另一个重读最终状态 |
| 同意与拒绝同时到达 | 按冻结策略决定否决优先级，终态不可逆 |
| 到期瞬间提交 | 事务内以服务端时间判断，不信任客户端时间 |
| 批准后两个执行器同时消费 | 条件更新只允许一个成功 |
| 策略版本在审批中变化 | 旧票继续使用快照，或显式取消后重建 |

建议返回稳定业务错误码，例如：

```text
APPROVAL_PENDING
APPROVAL_REJECTED
APPROVAL_EXPIRED
APPROVAL_CONFLICT
APPROVAL_ALREADY_CONSUMED
```

不要把数据库异常、SQL 或堆栈原样交给模型，再让模型自行决定是否继续。

## 十、常见坑

### 1. 把 `requiresConfirmation` 当作多人审批引擎

它提供暂停点，不提供 `K-of-N`、角色组合和持久化聚合。

### 2. 只维护一个同意计数

没有决议明细和唯一约束，重复点击、重放请求和并发提交都可能把人数算错。

### 3. 让模型填写审批人或角色

审批身份必须来自 Spring Security `Authentication` 或等价的服务端可信会话。

### 4. 审批期间动态改变人数

同一张票必须使用创建时的策略快照。策略升级不能偷偷改写历史规则。

### 5. 达到人数就直接执行

批准只形成一次执行资格。还要原子消费审批票，并校验参数摘要、资源版本和下游权限。

### 6. 拒绝后允许后续同意复活

最终拒绝、过期和取消都应是不可逆终态。重新申请应创建新票。

### 7. 捕获乐观锁异常后盲目重试

冲突说明权威状态已变化。必须重读和重新判断，不能继续使用旧对象。

## 十一、测试清单与实践建议

上线前至少验证：

1. 发起人不能审批自己的请求；
2. 同一审批人重复提交只保留一条决议；
3. 票数满足但缺少必需角色时仍保持 `PENDING`；
4. 两人并发同意只形成一个 `APPROVED` 终态；
5. 同意与拒绝竞争时符合冻结策略；
6. 到期瞬间提交不会绕过服务端时间判断；
7. 策略更新不会改变存量审批票；
8. 工具参数摘要变化后不能消费旧审批票；
9. 两个执行器并发消费时只有一个成功；
10. 退款超时进入结果未知对账，不伪造成功；
11. 日志能通过 `runId`、`toolCallId`、`ticketId` 还原全过程；
12. 指标不记录完整参数、审批意见和敏感身份信息。

落地时可以从最小的 `2-of-2` 开始，但数据模型应明确保存个人决议和策略快照。只有业务确实需要时，再扩展到 `K-of-N`、必需角色或否决权，避免一开始建设没有实际依据的通用工作流平台。

## 十二、总结

AI Agent 多人审批不是“多点几次确认”，而是一套确定性的服务端协议：

- 创建审批票时冻结工具参数、人数、角色和策略版本；
- 每个认证主体只能留下一个不可修改的个人决议；
- 事务内按快照聚合，并让并发决议收敛到唯一终态；
- 工具执行前原子消费批准结果，只允许一次取得执行权；
- 执行时继续校验权限、资源版本、幂等和业务不变量。

Spring AI 能提供暂停工具循环和传递可信上下文的入口，但多人审批规则必须由 Java 应用明确建模。最值得记住的一句话是：**模型可以提出高风险动作，最终执行权只能来自可审计、可并发验证、不可重复消费的服务端决议。**

## 参考资料

- [Spring AI：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI：ToolCallingAdvisor](https://docs.spring.io/spring-ai/reference/api/tools/tool-calling-advisor.html)
- [Spring Security：Authorization Architecture](https://docs.spring.io/spring-security/reference/servlet/authorization/architecture.html)
- [Spring Security：Method Security](https://docs.spring.io/spring-security/reference/servlet/authorization/method-security.html)
- [Jakarta Persistence：`@Version`](https://jakarta.ee/specifications/platform/11/apidocs/jakarta/persistence/version)
- [Spring Data JPA：Transactionality](https://docs.spring.io/spring-data/jpa/reference/jpa/transactions.html)
- [NIST CSRC：Separation of Duty](https://csrc.nist.gov/glossary/term/separation_of_duty)
- [NIST SP 800-53 Rev. 5 Update 1](https://csrc.nist.gov/pubs/sp/800/53/r5/upd1/final)
