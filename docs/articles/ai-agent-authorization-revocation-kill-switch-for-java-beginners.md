---
title: AI Agent 授权撤销与紧急停止入门：任务已经获批，出事后怎样立刻踩刹车
description: 面向 Java 与 Spring Boot 初学者，讲清长时间 Agent 运行中的授权撤销、紧急停止、执行前复核与已发生副作用收尾。
date: 2026-11-08
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Spring Security
  - Tool Calling
  - 安全
category: 安全、权限与合规治理
domain: security-governance
level: L3-进阶
articleType: deep-dive
---

# AI Agent 授权撤销与紧急停止入门：任务已经获批，出事后怎样立刻踩刹车

一个采购 Agent 获得了“今天为华东区域补货”的审批。运行十分钟后，安全团队发现账号被盗并冻结了发起人，但 Agent 仍按照旧计划调用询价、下单和通知工具。登录账号已经失效，为什么后台任务还能继续？

原因通常是系统只在任务创建时做了一次授权，然后把“当时允许”误当成“整场运行永久允许”。更稳妥的边界是：**审批授予有限范围内的动作资格，撤销状态可以让尚未执行的资格失效；每次有副作用的工具真正执行前，都要读取权威状态重新校验。**

> 版本与边界说明：本文依据 2026-11-08 可访问的 IETF、Spring Security、Spring AI、MCP 与 OWASP 官方资料。Spring AI 负责模型与工具调用协议，Spring Security提供授权决策能力，但“运行授权版本”“紧急停止开关”和撤销事件属于应用侧工程设计，不是框架自动提供的 Agent 功能。

## 一、背景：为什么登录失效不等于 Agent 停止

普通 Web 请求通常很短：收到请求、验证身份、执行业务、返回结果。Agent 运行却可能持续几分钟甚至几小时，中间经历：

```text
用户提交任务
  -> 完成审批
  -> 模型生成计划
  -> 查询库存
  -> 等待供应商响应
  -> 创建采购单
  -> 发送通知
```

任务启动后，以下事实都可能变化：

- 发起人离职、账号冻结或角色被移除；
- 审批人发现目标范围错误，主动撤回授权；
- 某个工具被判定存在安全漏洞，需要全局停用；
- 某租户正在发生安全事件，需要暂停全部写操作；
- 系统进入事故响应状态，只允许查询，不允许产生新副作用。

如果执行器只保存一份启动时的角色列表，或者长期持有一个尚未过期的 JWT，后续动作就可能继续通过。这不是模型“太自主”，而是应用没有定义**授权如何失效**。

## 二、小白先区分四个概念

### 1. 审批有效期

审批有效期回答：“这次批准最晚可以用到什么时候？”它适合限制旧审批被长期复用，但无法处理有效期内突发的账号冻结或事故响应。

### 2. 运行取消

运行取消回答：“用户是否不再需要这次任务？”它通常是业务意愿，不一定代表安全事件，也不一定撤销同一主体在其他运行中的权限。

### 3. 授权撤销

授权撤销回答：“此前授予的动作资格是否仍然成立？”撤销可以针对用户、审批、某次运行、某类工具或某个租户。它必须由可信控制面管理，不能让模型自行关闭或恢复。

### 4. 紧急停止

紧急停止（kill switch）用于事故响应，目标是快速阻止一批尚未开始的高风险动作。它可以按全局、租户、工具或风险等级生效，并且默认由安全或运维角色操作。

| 控制 | 典型触发者 | 主要范围 | 能否撤回已发生副作用 |
| --- | --- | --- | --- |
| 审批过期 | 系统时钟 | 一次审批 | 不能 |
| 运行取消 | 用户或业务系统 | 一次运行 | 不能 |
| 授权撤销 | IAM、审批人、安全系统 | 主体或授权范围 | 不能 |
| 紧急停止 | 安全或运维控制面 | 工具、租户或全局 | 不能 |

最后一列非常重要：任何“停止”都只能阻止未来动作。已经提交的转账、邮件或采购单，需要依靠幂等、状态对账和补偿流程收尾。

## 三、适用场景与不适用场景

### 适合使用

- 运行时间长，任务期间权限可能变化；
- Agent 会调用下单、退款、发信、发布、删改数据等写工具；
- 具备人工审批、委托授权或跨系统身份代理；
- 需要在账号冻结、工具漏洞或事故期间快速止损；
- 多实例执行，不能依赖单机内存中的取消标记。

### 不适合单独依赖

- 纯只读、短请求且没有后台继续执行；
- 希望用紧急停止替代工具参数校验、最小权限或审批；
- 希望“撤销成功”自动回滚外部系统已经完成的操作；
- 下游只验证长生命周期自包含令牌，又没有在线复核或短期凭据；
- 只在 Prompt 中写“收到停止指令后不要再调用工具”。

Prompt 是模型输入，不是安全控制面。攻击者可能操纵上下文，模型也可能误解文字；真正的拒绝必须发生在确定性执行边界。

## 四、工程落地：建立可版本化的撤销状态

### 1. 保存权威授权版本

为授权主体维护单调递增的 `authorizationVersion`。角色调整、账号冻结或全局撤销时增加版本。Agent 启动时把当前版本写入运行记录；每次写工具执行前，比较运行版本和权威版本。

```java
/**
 * Agent 运行授权快照。
 *
 * <p>用于记录运行启动时获准的主体、范围和授权版本，核心协作对象为
 * 授权控制面、Agent 编排器和工具执行门禁。</p>
 *
 * @param runId Agent 运行标识
 * @param subjectId 发起主体标识
 * @param tenantId 租户标识
 * @param authorizationVersion 运行启动时的授权版本
 * @param approvedScopes 审批允许的业务范围
 */
public record AgentAuthorizationSnapshot(
        String runId,
        String subjectId,
        String tenantId,
        long authorizationVersion,
        Set<String> approvedScopes) {
}
```

版本号不是权限本身。它只负责发现“自任务启动以来，权威授权已经变化”，随后仍要读取当前账号状态、审批状态和工具策略做完整判断。

### 2. 把紧急停止放在共享控制面

多实例服务不能只用 `AtomicBoolean`。状态至少要能被所有执行器读取，并记录：作用范围、原因、操作者、生效时间和版本。

```java
/**
 * Agent 工具执行门禁。
 *
 * <p>在有副作用的工具真正执行前读取权威状态，统一处理账号冻结、授权版本变化、
 * 审批撤销和紧急停止。该门禁不接受模型提供的身份或权限字段。</p>
 */
@Component
public class AgentToolAuthorizationGate {

    private final AgentAuthorizationStateRepository stateRepository;
    private final AgentEmergencyStopRepository emergencyStopRepository;

    /**
     * 校验本次工具调用是否仍可执行。
     *
     * @param snapshot 运行启动时固化的授权快照
     * @param toolName 即将执行的工具名称
     * @param requiredScope 工具要求的业务范围
     * @throws AccessDeniedException 授权已变化、被撤销或命中紧急停止时抛出
     */
    public void verifyBeforeExecution(AgentAuthorizationSnapshot snapshot,
                                      String toolName,
                                      String requiredScope) {
        // MAIN: 先检查共享紧急停止状态，事故期间不允许旧运行绕过控制面。
        if (emergencyStopRepository.isBlocked(
                snapshot.tenantId(), toolName, requiredScope)) {
            throw new AccessDeniedException("当前工具已被紧急停止，禁止继续执行");
        }

        AgentAuthorizationState current = stateRepository.getRequired(
                snapshot.subjectId(), snapshot.tenantId());

        // MAIN: 授权版本变化代表旧快照失效，必须停止并重新申请，而不是静默刷新权限。
        if (current.authorizationVersion() != snapshot.authorizationVersion()) {
            throw new AccessDeniedException("运行授权已发生变化，请重新发起审批");
        }

        if (!current.active() || !snapshot.approvedScopes().contains(requiredScope)) {
            throw new AccessDeniedException("当前主体不再具备工具执行权限");
        }
    }
}
```

这里故意不做“自动换成最新版本继续执行”。权限扩大或缩小时，旧计划、旧审批和旧参数可能都不再适用。让任务失败并重新审批，通常比偷偷延续更符合安全预期。

### 3. 在工具真正产生副作用前再次检查

Spring AI 的工具调用边界是：模型提出调用，应用执行工具，再把结果返回模型。安全门禁应放在应用侧工具适配器或领域服务中。

```java
/**
 * 采购单工具。
 *
 * <p>模型只提供采购业务参数；主体、租户与授权版本来自可信运行上下文。</p>
 */
@Component
public class PurchaseOrderTools {

    private final AgentToolAuthorizationGate authorizationGate;
    private final PurchaseOrderService purchaseOrderService;

    /**
     * 创建采购单。
     *
     * @param request 模型生成并通过业务校验的采购参数
     * @param toolContext Spring AI 传入的可信工具上下文
     * @return 已创建采购单的业务回执
     */
    @Tool(description = "创建已审批范围内的采购单")
    public PurchaseOrderReceipt createPurchaseOrder(
            PurchaseOrderRequest request, ToolContext toolContext) {
        AgentAuthorizationSnapshot snapshot =
                (AgentAuthorizationSnapshot) toolContext.getContext().get("authorizationSnapshot");

        // MAIN: 校验必须紧邻副作用，不能只在 Agent 启动或模型规划阶段执行。
        authorizationGate.verifyBeforeExecution(
                snapshot, "createPurchaseOrder", "purchase:write");

        return purchaseOrderService.create(request, snapshot.runId());
    }
}
```

若“校验”和“写入”之间仍存在较长间隔，就还有检查后使用（TOCTOU）竞态。能控制下游时，应让领域服务在同一事务中校验授权版本，或让下游写接口同时接收授权代次并做条件写入。

### 4. 用 Spring Security 承担确定性授权，不让模型判断

Spring Security 的 `AuthorizationManager` 可以在方法调用前做授权决定，`@PreAuthorize` 也适合校验当前请求权限。但长时间后台运行不能只复用创建任务时的 `SecurityContext`：线程切换、会话失效和权限变化都会让旧认证信息失真。

工程上可以把 `AgentToolAuthorizationGate` 接入自定义 `AuthorizationManager`，也可以在领域服务中显式调用。无论采用哪种方式，都应以权威状态为准，并对高风险工具采用“无法确认即拒绝”。

### 5. 区分令牌撤销与业务授权撤销

RFC 7009 定义了 OAuth 2.0 令牌撤销端点。它要求支持撤销刷新令牌，并建议支持访问令牌撤销。但 RFC 同时指出，自包含访问令牌无需每次联系授权服务器，因此“立即撤销”需要额外的后端交互，或者使用短生命周期访问令牌限制残余有效窗口。

所以只调用 `/revoke` 并不能证明所有资源服务器立即拒绝旧 JWT。Agent 场景通常还需要：

- 高风险工具使用短期、窄范围凭据；
- 执行前在线检查业务授权版本或令牌内省结果；
- 凭据只在工具执行器中解析，不进入 Prompt；
- 将凭据撤销和 Agent 运行撤销分别记录、共同生效。

## 五、撤销后的状态机与收尾

建议把“要求停止”和“确认停止”分开：

```text
RUNNING
  -> REVOCATION_REQUESTED
  -> STOPPING
  -> REVOKED
              \-> EFFECT_UNKNOWN -> RECONCILING
```

- `REVOCATION_REQUESTED`：控制面已发布撤销，禁止开始新动作；
- `STOPPING`：执行器结束模型循环、取消可取消的等待；
- `REVOKED`：确认没有新的动作继续启动；
- `EFFECT_UNKNOWN`：撤销时某个外部请求已发出，结果尚不明确；
- `RECONCILING`：查询下游结果，必要时进入补偿或人工处置。

撤销接口返回成功，只能说明撤销请求已被权威存储接受，不能谎称所有线程和外部系统都已瞬间停止。

## 六、常见坑

### 1. 只在任务创建时鉴权

长任务会跨越权限变化。至少在每个有副作用的工具前重新检查；高风险动作还要紧邻最终提交再次校验。

### 2. 把 JWT 过期时间当成撤销机制

过期是预定时间边界，撤销是运行中状态变化。长生命周期自包含令牌会扩大撤销延迟。

### 3. 紧急停止只存在单机内存

重启后状态丢失，多实例之间也不一致。控制状态必须放在共享、可审计的权威存储中。

### 4. 让模型解释“是否应该停止”

模型可以解释拒绝原因，但不能裁决是否绕过撤销。撤销命中后应由确定性代码直接拒绝工具执行。

### 5. 紧急停止后自动恢复旧运行

恢复开关不代表旧计划仍安全。解除事故状态后，应重新加载事实、权限与工具版本；高风险运行通常需要重新审批。

### 6. 忽略已经发出的请求

HTTP 超时、线程中断或运行撤销都不能证明下游没有生效。结果未知时先对账，不要直接重试。

### 7. 控制面没有更强保护

能够开启或关闭全局工具的接口本身是高价值目标。它需要强认证、细粒度授权、双人复核（按风险决定）、不可篡改审计和告警。

## 七、实践建议

1. 列出所有写工具，标注撤销检查点和可补偿性。
2. 为用户、运行、审批和工具策略分别设计撤销范围，不要只用一个布尔值。
3. 将授权版本与审批版本固化到运行记录，变化后拒绝旧计划继续执行。
4. 高风险工具采用短期、最小范围凭据，并在执行器侧解析。
5. 撤销控制面采用共享存储，变更通过事件加速传播，执行前仍以权威查询兜底。
6. 记录谁在什么时间、因为什么原因撤销了哪个范围，以及哪些动作当时正在执行。
7. 测试账号冻结、审批撤回、全局停用、消息延迟、缓存未刷新和外部结果未知等竞态。
8. 明确事故演练指标：撤销发布到最后一次新工具启动之间的最长时间，而不只看接口响应时间。

## 八、总结

Agent 的审批不是永久通行证。生产系统要把“当时允许”和“现在仍允许”分开：审批定义范围和有效期，授权版本发现权限变化，紧急停止处理事故，执行前门禁阻止新副作用，状态机与对账流程负责收尾。

真正可靠的刹车不在 Prompt 中，而在每个高风险工具的确定性执行边界。撤销也不是时光倒流；已经发生或结果未知的动作，仍要通过幂等、对账、补偿和审计解决。

## 参考资料

1. [IETF RFC 7009：OAuth 2.0 Token Revocation](https://datatracker.ietf.org/doc/html/rfc7009)
2. [Spring Security：Authorization Architecture](https://docs.spring.io/spring-security/reference/servlet/authorization/architecture.html)
3. [Spring Security：Method Security](https://docs.spring.io/spring-security/reference/servlet/authorization/method-security.html)
4. [Spring AI：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
5. [Model Context Protocol：Tools](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)
6. [OWASP：Securing Agentic Applications Guide 1.0](https://genai.owasp.org/resource/securing-agentic-applications-guide-1-0/)
