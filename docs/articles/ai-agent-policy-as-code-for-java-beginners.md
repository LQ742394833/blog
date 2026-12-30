---
title: AI Agent 策略即代码入门：别把工具授权规则散落在 Prompt 和 if-else 中
description: 面向 Java 与 Spring Boot 开发者，讲清如何把 Agent 工具授权拆成可测试、可版本化、可审计的策略决策，并在真实执行前强制落实。
date: 2026-11-16
tags:
  - AI Agent
  - LLM
  - Tool Calling
  - Spring Boot
  - Spring Security
  - OPA
category: 安全、权限与合规治理
domain: security-governance
level: L3-进阶
articleType: deep-dive
---

# AI Agent 策略即代码入门：别把工具授权规则散落在 Prompt 和 if-else 中

当 Agent 只有一个查询工具时，一条 `if` 也许够用；当它能查询订单、申请退款、直接退款，还要同时判断角色、租户、金额、审批状态和资源归属时，授权规则很快会散落到 Prompt、工具描述、Controller 和 Service 中。

这时真正的问题不是“如何再写一个判断”，而是：**如何让每一次工具调用都经过同一套可测试、可版本化、可审计的授权决策，并且由应用在执行边界强制落实。**

本文以客服 Agent 退款场景为例，介绍策略即代码（Policy as Code）的工程落地方式。示例使用 Open Policy Agent（OPA）说明外部策略决策点，但 OPA 不是必选组件；已有授权服务或应用内策略模块也能采用同样的分层思想。

## 一、背景：为什么 Prompt 不能承担授权

假设客服 Agent 拥有三个工具：

- `queryOrder`：查询订单；
- `createRefundRequest`：创建退款申请；
- `refundOrder`：执行退款。

团队最初可能把规则写进系统提示词：

> 只有客服角色可以退款；金额超过 500 元必须审批；禁止操作其他租户订单。

这段说明可以帮助模型选择工具，却不能成为安全边界。模型输出本质上只是一个建议，可能因提示注入、上下文污染或推理错误而违反说明。更麻烦的是，相同规则还会在 Java 代码里重复出现：

```java
if (user.hasRole("SUPPORT") && amount.compareTo(new BigDecimal("500")) <= 0) {
    // 执行退款
}
```

当规则散落后，会产生四类工程问题：

1. **行为不一致**：Prompt 说 500 元，代码可能已经改成 300 元；
2. **无法系统测试**：很难枚举跨租户、缺审批、金额边界等组合；
3. **难以解释历史决策**：线上放行时究竟使用了哪一版规则；
4. **发布风险高**：修改一个授权条件必须重新发布多个 Agent 或服务。

策略即代码的目标，是把授权规则变成独立、结构化、可测试的代码，同时保留应用对真实执行的最终控制权。

## 二、先理解四个核心概念

### 1. 工具意图不是工具权限

模型生成的工具名称和参数只表示 `ToolIntent`：它想做什么。主体角色、租户、资源归属、审批结果等事实必须由服务端从认证上下文、数据库和审批系统获取。

模型即使生成了下面的参数，也不能据此获得权限：

```json
{
  "orderId": "ORD-9001",
  "amount": 120,
  "tenantId": "tenant-a",
  "approved": true
}
```

其中 `tenantId` 和 `approved` 都可能是模型编造的。可信策略输入应由后端重新构造。

### 2. 策略决策点与策略执行点

OPA 官方强调将策略决策与策略执行分离：

- **策略决策点（PDP）**：根据结构化输入和策略给出允许、拒绝或需要审批等决定；
- **策略执行点（PEP）**：在真实工具执行前调用决策点，并强制落实结果。

在本文场景中，OPA 是 PDP，Spring Boot 工具执行器是 PEP。OPA 返回允许并不会自动退款；应用仍要完成认证、参数校验、业务状态校验、幂等和事务处理。

### 3. 默认拒绝

对有副作用的工具，应采用“没有明确允许就拒绝”的规则。Rego 可以用 `default allow := false` 表达默认拒绝。

本文为了展示业务分支，定义四种应用层结果：

| 决策 | 含义 | 执行器动作 |
| --- | --- | --- |
| `ALLOW` | 当前条件允许 | 继续执行业务校验和工具调用 |
| `DENY` | 明确拒绝 | 终止调用并返回稳定原因码 |
| `REQUIRE_APPROVAL` | 缺少审批 | 进入审批流程，不执行工具 |
| `REQUIRE_HUMAN_REVIEW` | 风险无法自动判断 | 转人工处理 |

这四个枚举是本文的业务设计，不是 OPA 固定返回格式。

### 4. 策略版本是决策证据的一部分

同一输入在不同时间可能因策略升级得到不同结果。只记录 `allow=true` 不足以复盘，还要记录策略版本、决策标识和稳定原因码。

## 三、适用与不适用场景

### 适合使用策略即代码

- 工具较多，授权条件横跨角色、租户、资源、金额、环境和审批；
- 多个 Agent 或微服务需要复用同一套授权规则；
- 策略需要独立测试、审计、灰度、回滚或由专门团队维护；
- 线上事故需要回答“当时为什么允许了这次工具调用”。

### 暂时不适合引入外部策略引擎

- 只有一两个简单工具，Spring Security 方法授权已经表达得很清楚；
- 团队没有维护策略、Sidecar、测试和发布链路的能力；
- 想把订单状态机、库存一致性、幂等和事务全部搬进策略语言。

策略引擎解决“当前主体能否对当前资源执行动作”，不替代领域服务。业务不变量仍应由 Java 服务和数据库约束保证。

## 四、工程链路：先决策，再执行

推荐把一次 Agent 工具调用拆成下面六步：

```text
模型产生 ToolIntent
        ↓
服务端读取认证、租户、订单和审批事实
        ↓
构造 PolicyInput（可信事实 + 待执行参数）
        ↓
策略引擎返回 PolicyDecision
        ↓
执行器强制落实决策，并复核最新业务状态
        ↓
记录脱敏审计证据，执行真实工具
```

这里有两条边界不能省略：

1. 规划阶段做过判断，不代表执行阶段可以跳过判断；
2. 授权通过，不代表订单状态、退款额度和幂等条件一定满足。

## 五、设计稳定的策略输入与输出

### 1. 策略输入只包含决策所需事实

```java
/**
 * Agent 工具授权策略输入。
 *
 * <p>主体、租户、资源归属与审批事实均由服务端可信来源构造，
 * 不允许直接采用模型参数中的同名字段。</p>
 *
 * @param subject 当前认证主体
 * @param tenantId 当前服务端租户标识
 * @param tool 待执行工具名称
 * @param resource 服务端查询得到的资源属性
 * @param arguments 本次调用中参与授权判断的参数
 * @param approval 服务端查询得到的审批事实
 */
public record PolicyInput(
        PolicySubject subject,
        String tenantId,
        String tool,
        PolicyResource resource,
        Map<String, Object> arguments,
        ApprovalFact approval) {
}
```

不要把完整 Prompt、Cookie、访问令牌或整条订单记录发送给策略引擎。输入越大，泄露面、日志风险和策略耦合越高。

### 2. 输出使用稳定原因码

```java
/**
 * 策略决策结果。
 *
 * @param outcome 决策类型
 * @param reasonCode 稳定原因码，供执行器与审计使用
 * @param decisionId 决策标识
 * @param policyRevision 策略版本
 */
public record PolicyDecision(
        PolicyOutcome outcome,
        String reasonCode,
        String decisionId,
        String policyRevision) {
}
```

不要让执行器解析自然语言理由，例如“该用户似乎没有权限”。机器分支应依赖 `CROSS_TENANT_RESOURCE`、`APPROVAL_REQUIRED` 等稳定代码；自然语言只用于展示。

## 六、用 Rego 表达最小策略

下面示例表达三条规则：跨租户拒绝、500 元以内允许、超过 500 元需要与订单绑定的有效审批。

```rego
package agent.tools.refund

import rego.v1

default allow := false

same_tenant if {
    input.tenantId == input.resource.ownerTenantId
}

is_support if {
    "SUPPORT" in input.subject.roles
}

small_refund if {
    input.arguments.amount <= 500
}

valid_approval if {
    input.approval.approved == true
    input.approval.scope == input.resource.orderId
}

allow if {
    input.tool == "refundOrder"
    same_tenant
    is_support
    small_refund
}

allow if {
    input.tool == "refundOrder"
    same_tenant
    is_support
    not small_refund
    valid_approval
}
```

真实项目还应把“为什么拒绝”建模为结构化结果。本文只展示授权主线，不写死某个 OPA 版本或镜像标签；部署时应以官方发布页和项目兼容性验证为准。

## 七、Spring Boot 在执行边界强制鉴权

OPA Data API 支持向 `POST /v1/data/<path>` 发送包含 `input` 字段的 JSON。对于 Java 应用，官方集成文档建议可将 OPA 作为同主机守护进程或 Sidecar，以降低网络延迟并改善可用性。

下面代码省略 HTTP 客户端配置，重点展示执行顺序：

```java
/**
 * 退款工具执行器。
 *
 * <p>负责在真实退款前构造可信策略输入、落实策略决策，
 * 并调用领域服务完成业务校验与事务处理。</p>
 */
@Service
public class RefundToolExecutor {

    private final PolicyClient policyClient;
    private final OrderQueryService orderQueryService;
    private final ApprovalQueryService approvalQueryService;
    private final RefundService refundService;

    /**
     * 执行订单退款。
     *
     * @param command 模型提出的退款工具参数
     * @param operator 当前已认证操作人
     * @return 退款执行结果
     * @throws AccessDeniedException 策略拒绝或策略服务无法给出完整决策时抛出
     */
    public RefundResult execute(RefundCommand command, AuthenticatedOperator operator) {
        OrderSnapshot order = orderQueryService.getRequired(command.orderId());
        ApprovalFact approval = approvalQueryService.findForOrder(command.orderId());

        // MAIN：主体、租户、资源归属和审批事实全部来自服务端可信来源。
        PolicyInput input = new PolicyInput(
                new PolicySubject(operator.userId(), operator.roles()),
                operator.tenantId(),
                "refundOrder",
                new PolicyResource(order.orderId(), order.tenantId()),
                Map.of("amount", command.amount()),
                approval);

        PolicyDecision decision = policyClient.decide(input);
        if (decision.outcome() != PolicyOutcome.ALLOW) {
            throw new AccessDeniedException(decision.reasonCode());
        }

        // MAIN：授权成功后仍由领域服务复核订单状态、额度、幂等键和事务约束。
        return refundService.refund(command, operator, decision.decisionId());
    }
}
```

Spring Security 仍然负责应用内认证和最终授权边界。可以继续使用 `@PreAuthorize` 做粗粒度方法保护，再由策略决策处理租户、资源、金额与审批等细粒度条件。OPA 不是 Spring Security 的替代品。

对于写工具，如果策略服务超时、结果缺字段或策略版本未知，应拒绝执行或转人工，不能静默放行。纯只读低风险工具是否允许有限降级，必须由具体业务明确决定，不能套用通用默认值。

## 八、策略也必须进入测试与发布流程

OPA 官方提供 `opa test`，可发现以 `test_` 开头的测试规则。最少应覆盖：

| 用例 | 预期结果 |
| --- | --- |
| 同租户客服，小额退款 | 允许 |
| 跨租户订单 | 拒绝 |
| 普通用户调用退款工具 | 拒绝 |
| 大额退款且无审批 | 需要审批或拒绝 |
| 审批绑定了其他订单 | 拒绝 |
| 策略输入缺少资源归属 | 默认拒绝 |

```rego
package agent.tools.refund_test

import data.agent.tools.refund.allow

test_cross_tenant_is_denied if {
    not allow with input as {
        "subject": {"roles": ["SUPPORT"]},
        "tenantId": "tenant-a",
        "tool": "refundOrder",
        "resource": {"orderId": "ORD-1", "ownerTenantId": "tenant-b"},
        "arguments": {"amount": 100},
        "approval": {"approved": false, "scope": ""}
    }
}
```

Java 侧还要测试执行器是否真正落实 `DENY`、策略超时是否停止写操作、审计是否记录了正确版本。只测试 Rego 而不测试 PEP，仍可能出现“策略正确、执行器绕过”的漏洞。

## 九、版本分发与审计怎么做

OPA Bundle 可以动态分发策略和数据，并支持签名验证。需要注意，远程 Bundle 在多实例之间是最终一致的：升级窗口内，不同实例可能短暂使用不同版本。

因此，高风险策略变更应具备：

1. 独立代码评审和自动化测试；
2. 明确的 Bundle revision 或等价版本号；
3. 灰度范围与回滚方案；
4. 决策日志中的策略版本关联；
5. 多实例版本不一致的监控。

建议每次工具决策记录这些脱敏字段：

```text
runId, toolCallId, toolName, decisionId,
policyRevision, outcome, reasonCode, tenantHash, resourceHash
```

OPA 决策日志可能包含查询输入和结果。官方提供日志掩码能力，用于删除或替换敏感字段。即使启用了掩码，也不应把完整 Prompt、密码、Cookie、身份证号或工具密钥放入策略输入；日志还需要明确保留期限和访问权限。

## 十、常见坑

### 1. 信任模型提供的角色或审批状态

模型参数不是身份系统。所有授权事实必须由服务端查询和绑定。

### 2. 只在规划阶段做一次授权

规划和执行之间，订单状态、审批或用户权限可能变化。真实执行前必须重新决策或复核关键事实。

### 3. 策略服务不可用时默认放行

这会把故障直接变成越权。写工具应尽早失败或转人工，并让故障可观测。

### 4. 把业务状态机全部写进 Rego

策略负责访问决策，领域服务负责业务不变量。混在一起会让事务、一致性和调试更加困难。

### 5. 只保存布尔结果

没有决策标识、策略版本和稳定原因码，就无法解释历史行为，也难以做离线回归。

### 6. Bundle 签名通过就认为策略一定正确

签名验证的是来源和完整性，不证明业务规则没有缺陷。策略仍需测试、评审和灰度。

### 7. 决策日志保存完整输入

授权输入经常含用户、订单和审批信息。应遵循最小字段原则，并在日志出口再次脱敏。

## 十一、实践建议

如果准备在现有 Spring Boot Agent 中落地，可以按风险从低到高推进：

1. 先选一个有明确授权规则、但副作用可控的工具做试点；
2. 盘点主体、资源、动作、环境与审批五类可信事实；
3. 定义稳定的 `PolicyInput`、`PolicyDecision` 和原因码；
4. 在工具执行器的统一入口接入决策，默认拒绝不完整结果；
5. 同时编写策略测试和 Java 执行器测试；
6. 记录策略版本与脱敏决策证据；
7. 最后再考虑 Bundle、Sidecar 和跨服务复用。

不要一开始就把所有业务规则迁入策略引擎。先证明一个工具的决策链可以被测试、解释和回滚，再扩大范围。

## 十二、总结

策略即代码不是给 Agent 再加一层 Prompt，而是把授权从模型的“自觉遵守”变成系统的“强制执行”。

记住四条主线：

1. 模型只产生工具意图，不能提供可信授权事实；
2. 策略决策点给出决定，Spring Boot 执行点负责强制落实；
3. 没有明确允许就拒绝，授权通过后仍要执行领域校验；
4. 策略、版本、测试和脱敏审计必须一起交付。

当规则开始跨越角色、租户、资源、金额和审批时，继续堆叠 `if-else` 只会隐藏复杂度。把策略变成独立代码，才能让 Agent 的每一次高风险工具调用都可验证、可复盘、可治理。

## 参考资料

- [Open Policy Agent 官方文档](https://www.openpolicyagent.org/docs)
- [OPA Integration：应用如何查询策略决策](https://www.openpolicyagent.org/docs/integration)
- [OPA REST API Reference](https://www.openpolicyagent.org/docs/rest-api)
- [OPA Policy Language](https://www.openpolicyagent.org/docs/policy-language)
- [OPA Policy Testing](https://www.openpolicyagent.org/docs/policy-testing)
- [OPA Bundles](https://www.openpolicyagent.org/docs/management-bundles)
- [OPA Decision Logs](https://www.openpolicyagent.org/docs/management-decision-logs)
- [Spring Security Authorization Architecture](https://docs.spring.io/spring-security/reference/servlet/authorization/architecture.html)
- [Spring Security Method Security](https://docs.spring.io/spring-security/reference/servlet/authorization/method-security.html)
