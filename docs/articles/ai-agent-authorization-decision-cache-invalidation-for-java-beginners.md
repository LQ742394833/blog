---
title: AI Agent 授权决策缓存失效入门：权限已经撤销，旧 ALLOW 为什么还在生效
description: 面向 Java 与 Spring Boot 初学者，讲清 Agent 工具授权缓存的版本化键、撤销事件、短 TTL 与失败关闭边界。
date: 2026-11-30
tags:
  - AI Agent
  - LLM
  - Spring Security
  - 授权缓存
category: 安全、权限与合规治理
domain: security-governance
level: L3-进阶
articleType: deep-dive
---

# AI Agent 授权决策缓存失效入门：权限已经撤销，旧 ALLOW 为什么还在生效

采购 Agent 在上午 10 点获准为订单 `PO-1001` 下单。为了减少远程策略服务调用，应用把“允许下单”缓存了 30 分钟。10 点 05 分，审批人撤回授权；10 点 10 分，Agent 因重试再次调用下单工具，却命中了旧缓存并继续执行。

问题不在模型是否“听话”，而在应用把一个有时效、有对象范围的授权决定，缓存成了可长期复用的布尔值。

本文讨论一个具体工程问题：**当 Agent 为了降低授权延迟而缓存 PDP（策略决策点）的结果时，怎样保证权限、策略、审批、资源或关键参数变化后，旧 `ALLOW` 不再生效。**

> 版本与边界说明：本文依据 2026-11-30 可访问的 Spring Security、IETF 与 OWASP 官方资料。Spring Security 提供授权决策与执行接口，但文中的授权版本、缓存键、Outbox 失效事件和 TTL 组合属于应用侧工程设计，不是框架自动提供的 Agent 功能。

## 一、背景：Agent 为什么更容易踩中授权缓存问题

普通 HTTP 请求通常很短：鉴权、执行业务、返回结果。Agent 任务却可能持续几分钟甚至几小时，并反复调用同一个工具：

1. 模型查询订单；
2. 模型生成采购计划；
3. 人工审批；
4. Agent 等待库存确认；
5. Agent 重试或恢复后再次下单。

在这段时间里，角色、审批、账号状态、策略版本和资源归属都可能改变。若应用只在第一次调用时得到 `ALLOW`，之后一直复用，授权就从“这一次调用当前允许”悄悄变成了“整场运行永久允许”。

OWASP 的授权建议是默认拒绝，并在每个请求上验证权限。放到 Agent 场景中，可以理解为：**每次工具调用都是一次新的受保护操作。缓存可以优化验证过程，但不能取消验证的语义。**

## 二、小白先理解四个核心概念

### 1. PEP 与 PDP

- **PEP（策略执行点）**：守在工具真正执行之前，负责落实允许或拒绝；
- **PDP（策略决策点）**：根据主体、动作、资源、环境和策略计算授权结果。

Spring Security 的 `AuthorizationManager` 可以承担应用内授权决策或执行接口。它不会自动理解你的审批表、策略版本和授权缓存失效协议，这部分仍由业务系统定义。

### 2. 缓存的是“决定”，不是“事实”

`ALLOW` 只是在一组确定输入和某个时间点下计算出的结果。它至少依赖：

```text
主体 + 运行 + 动作 + 资源 + 关键参数 + 策略版本 + 授权版本
```

任何参与决策的事实变化，都可能让旧结果失效。

### 3. TTL 不是撤销机制

TTL 只能保证缓存最终过期。若 TTL 是 30 分钟，权限撤销后的危险窗口最长仍可能接近 30 分钟。它不能回答“怎样立即停止复用旧许可”。

### 4. 令牌有效不等于业务授权仍有效

Spring Security 对 JWT 的本地校验通常关注签名、`exp`、`nbf` 和 `iss` 等令牌声明。一个 JWT 尚未过期，只说明它通过了这些校验，不代表数据库中的角色、审批或账号状态没有变化。

RFC 7662 定义的 Token Introspection 可以查询令牌当前是否 `active`，但业务授权是否改变，仍可能需要在线策略决策或服务端授权版本复核。

## 三、适用场景与不适用场景

### 适合引入授权决策缓存

- Agent 会高频重复调用相同的查询或工具；
- PDP 是远程服务，延迟或调用成本已经成为瓶颈；
- 系统是多实例部署，权限、审批和策略会在运行期间变化；
- 授权输入能够被稳定规范化和版本化。

### 不适合缓存，或应非常谨慎

- 单次、低频且高风险的转账、删除、发布等写操作；
- 授权依赖实时余额、设备风险、资源状态等高度动态事实；
- 团队还没有测量 PDP 延迟，缓存收益只是猜测；
- 无法可靠读取当前授权版本。

对这些场景，直接查询权威 PDP 往往更简单。不要为了“架构完整”先加缓存，再补一套复杂失效协议。

## 四、工程落地：让旧 ALLOW 自然失效

### 1. 先设计完整的缓存键

最危险的写法是：

```text
subjectId + toolName -> ALLOW
```

它会把“用户可操作订单 A”错误复用于订单 B，也无法区分退款 100 元和 10000 元。

一个更可靠的缓存键可以建模为：

```java
import java.util.Objects;

/**
 * Agent 工具授权缓存键。
 *
 * <p>用于限定一次授权决定可复用的精确范围，核心协作对象为工具执行门禁、
 * 授权版本仓储和策略决策服务。</p>
 */
public final class AgentAuthorizationCacheKey {

    private final String tenantId;
    private final String subjectId;
    private final String runId;
    private final String toolName;
    private final String resourceId;
    private final String argumentDigest;
    private final long policyVersion;
    private final long subjectAuthorizationVersion;

    /**
     * 创建授权缓存键。
     *
     * @param tenantId 租户标识
     * @param subjectId 已认证主体标识
     * @param runId Agent 运行标识
     * @param toolName 工具名称
     * @param resourceId 目标资源标识
     * @param argumentDigest 影响授权的规范化参数摘要
     * @param policyVersion 当前策略版本
     * @param subjectAuthorizationVersion 当前主体授权版本
     */
    public AgentAuthorizationCacheKey(String tenantId,
                                      String subjectId,
                                      String runId,
                                      String toolName,
                                      String resourceId,
                                      String argumentDigest,
                                      long policyVersion,
                                      long subjectAuthorizationVersion) {
        this.tenantId = tenantId;
        this.subjectId = subjectId;
        this.runId = runId;
        this.toolName = toolName;
        this.resourceId = resourceId;
        this.argumentDigest = argumentDigest;
        this.policyVersion = policyVersion;
        this.subjectAuthorizationVersion = subjectAuthorizationVersion;
    }

    /**
     * 按全部授权维度比较缓存键，避免不同资源或版本错误复用同一决定。
     *
     * @param object 待比较对象
     * @return 全部授权维度一致时返回 true
     */
    @Override
    public boolean equals(Object object) {
        if (this == object) {
            return true;
        }
        if (!(object instanceof AgentAuthorizationCacheKey)) {
            return false;
        }
        AgentAuthorizationCacheKey that = (AgentAuthorizationCacheKey) object;
        return policyVersion == that.policyVersion
                && subjectAuthorizationVersion == that.subjectAuthorizationVersion
                && Objects.equals(tenantId, that.tenantId)
                && Objects.equals(subjectId, that.subjectId)
                && Objects.equals(runId, that.runId)
                && Objects.equals(toolName, that.toolName)
                && Objects.equals(resourceId, that.resourceId)
                && Objects.equals(argumentDigest, that.argumentDigest);
    }

    /**
     * 计算覆盖全部授权维度的哈希值。
     *
     * @return 缓存键哈希值
     */
    @Override
    public int hashCode() {
        return Objects.hash(tenantId, subjectId, runId, toolName, resourceId,
                argumentDigest, policyVersion, subjectAuthorizationVersion);
    }
}
```

这里有三个关键点：

- 租户、主体和 `runId` 必须来自服务端可信上下文，不能采用模型参数；
- `argumentDigest` 只覆盖真正影响授权的参数，并基于规范化后的真实执行参数计算；
- 策略版本和授权版本必须先读取权威状态，再参与构造缓存键。

如果资源归属或敏感级别会独立变化，还应增加 `resourceAuthorizationVersion`。

### 2. 用版本化键切断旧决定

为主体维护单调递增的 `subjectAuthorizationVersion`。当角色、账号状态或授权范围变化时，先在同一事务中更新业务状态并增加版本。

```text
撤销前缓存键：user-7 + purchase + PO-1001 + policy-v12 + authz-v41
撤销后查询键：user-7 + purchase + PO-1001 + policy-v12 + authz-v42
```

即使旧缓存还留在 Redis，新的工具调用也不会命中它。这比“只靠删除缓存”更稳，因为删除消息可能延迟、重复或丢失。

需要注意：版本号不是权限本身。读取到新版本后，仍要由 PDP 根据当前事实重新计算；不能看到版本变化就自动允许。

### 3. 版本、事件和 TTL 各司其职

| 机制 | 解决的问题 | 不能解决的问题 |
| --- | --- | --- |
| 版本化缓存键 | 新请求不再命中旧决定 | 不能主动清理旧数据 |
| 失效事件 | 加速删除相关缓存、回收空间 | 事件可能延迟或丢失 |
| 短 TTL | 为异常情况提供最终过期上界 | TTL 窗口内不是立即撤销 |

推荐顺序是：

1. 在权威数据库事务中提交权限变化并增加版本；
2. 同一事务写入 Outbox 事件；
3. 事件消费者幂等删除旧缓存；
4. 每次工具调用仍读取当前版本构造键；
5. TTL 只负责兜底，不承担正确性主线。

这个顺序避免“缓存先删了，但权限事务最后回滚”造成状态倒置，也避免数据库已撤销、事件未送达时继续命中旧版本。

### 4. 在工具副作用之前执行门禁

下面的示例强调调用顺序，不绑定特定缓存产品：

```java
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;

/**
 * Agent 工具授权门禁。
 *
 * <p>在工具产生真实副作用前读取权威版本、查询缓存或调用 PDP，
 * 核心协作对象为授权版本仓储、决策缓存和策略决策服务。</p>
 */
@Service
public class AgentToolAuthorizationGate {

    private final AuthorizationVersionRepository versionRepository;
    private final AuthorizationDecisionCache decisionCache;
    private final PolicyDecisionService policyDecisionService;

    /**
     * 校验一次 Agent 工具调用。
     *
     * @param request 服务端组装的真实工具调用请求
     * @throws AccessDeniedException 当前授权不允许执行时抛出
     */
    public void check(TrustedToolRequest request) {
        // MAIN：先读取权威版本，再构造缓存键，避免撤销后继续命中旧 ALLOW。
        AuthorizationVersions versions = versionRepository.getCurrentVersions(
                request.getTenantId(), request.getSubjectId());

        AgentAuthorizationCacheKey cacheKey = request.toCacheKey(versions);
        AuthorizationDecision cachedDecision = decisionCache.get(cacheKey);

        if (cachedDecision != null) {
            verifyAllowed(cachedDecision);
            return;
        }

        AuthorizationDecision currentDecision = policyDecisionService.decide(request, versions);

        // 只有结构完整且版本一致的决定才允许进入缓存。
        decisionCache.put(cacheKey, currentDecision);
        verifyAllowed(currentDecision);
    }

    /**
     * 落实授权决定。
     *
     * @param decision 当前调用对应的结构化授权决定
     * @throws AccessDeniedException 决定不是允许时抛出
     */
    private void verifyAllowed(AuthorizationDecision decision) {
        if (!decision.isAllowed()) {
            throw new AccessDeniedException(decision.getReasonCode());
        }
    }
}
```

版本存储不可用、PDP 超时、缓存值缺少版本或参数摘要不一致时，高风险写工具应拒绝或转人工，不能拿旧 `ALLOW` 兜底。公开只读工具是否允许有限降级，需要按真实业务风险单独决定。

### 5. 不要给 ALLOW 和 DENY 套同一条 TTL

- 高风险写工具的 `ALLOW` 应使用极短 TTL，甚至完全不缓存；
- `DENY` 也不能无限缓存，否则新审批或新授权生效后，用户仍会持续被拒绝；
- TTL 应从“最大可接受撤销延迟”反推，并结合 PDP 延迟、可用性和流量实测确定。

本文不提供一个通用秒数，因为不同工具的影响面差异很大。查询公开天气和执行生产发布，不应共享同一缓存策略。

## 五、缓存值也要结构化

不要只保存 `true` 或 `false`。至少记录：

```json
{
  "outcome": "ALLOW",
  "reasonCode": "PURCHASE_APPROVED",
  "decisionId": "dec-20261130-001",
  "policyVersion": 12,
  "subjectAuthorizationVersion": 41,
  "decidedAt": "2026-11-30T02:10:00Z",
  "expiresAt": "2026-11-30T02:10:30Z"
}
```

这些字段既能在读取时进行一致性检查，也能帮助审计回答“当时为什么放行”。日志中只记录必要的资源摘要和稳定原因码，不要写入完整 Prompt、密钥或敏感业务参数。

## 六、常见坑

### 1. 缓存键只有用户和工具名

结果会跨租户、跨资源或跨金额复用。缓存键必须覆盖所有影响决策的维度。

### 2. 先发失效事件，再提交权限变更

消费者可能先删除缓存，随后又有请求按旧权威状态重新写入 `ALLOW`。应先提交状态与版本，再通过 Outbox 可靠发布事件。

### 3. 把 Pub/Sub 当成唯一正确性机制

消息可能丢失或延迟。事件负责加速，版本化键负责阻止旧决定被复用，TTL 负责最终清理。

### 4. JWT 没过期就继续放行

JWT 通过本地校验不代表当前审批和业务权限仍有效。高风险工具还要检查服务端权威授权状态。

### 5. PDP 故障时返回最近一次 ALLOW

这会把可用性故障变成越权执行。对高风险副作用，无法确认当前授权时应失败关闭。

### 6. 只测试缓存命中率

高命中率不代表安全。更重要的指标包括撤销传播时间、旧版本命中次数、版本读取失败率和 PDP 故障下的拒绝行为。

## 七、建议的测试矩阵

至少覆盖以下场景：

1. 主体、工具、资源、参数和版本完全一致时可以命中；
2. 资源 ID 或影响授权的参数变化时不得命中；
3. `policyVersion` 增加后，旧 `ALLOW` 不得命中；
4. `subjectAuthorizationVersion` 增加后，旧 `ALLOW` 不得命中；
5. 失效事件重复消费时保持幂等；
6. 失效事件丢失时，版本化键仍能阻止旧决定复用；
7. PDP 或版本存储不可用时，高风险工具失败关闭；
8. JWT 尚未过期但服务端授权版本已变化时，工具门禁仍拒绝。

## 八、实践建议

1. 先测量 PDP 的 P50、P95 延迟和调用量，确认缓存确有收益；
2. 从只读、低风险且授权事实稳定的工具开始试点；
3. 建立“决策依赖字段清单”，据此设计缓存键，而不是凭经验拼字符串；
4. 权限、审批和策略变化都要有可比较的权威版本；
5. 版本更新和 Outbox 写入放在同一事务中，事件消费者保持幂等；
6. 对写工具采用默认拒绝，禁止用旧 `ALLOW` 作为 PDP 故障兜底；
7. 审计记录决策 ID、稳定原因码和版本，不记录不必要的敏感内容；
8. 用故障注入验证消息延迟、丢消息、缓存故障和版本存储不可用。

## 九、总结

Agent 授权缓存的正确问题不是“缓存多久”，而是“这个决定依赖哪些事实，以及事实变化后怎样保证旧决定不可复用”。

可靠的主线是：

- 用主体、运行、工具、资源、关键参数和版本构造精确缓存键；
- 先提交权威状态与版本，再用 Outbox 事件加速失效；
- 用短 TTL 提供最终上界，但不把 TTL 当作撤销机制；
- 在真实工具副作用之前落实授权；
- 无法确认当前权限时，高风险工具失败关闭。

模型负责提出工具意图，缓存负责优化授权计算，真正的安全边界仍然属于服务端确定性执行代码。

## 参考资料

- [Spring Security：Authorization Architecture](https://docs.spring.io/spring-security/reference/servlet/authorization/architecture.html)
- [Spring Security：OAuth 2.0 Resource Server Opaque Token](https://docs.spring.io/spring-security/reference/servlet/oauth2/resource-server/opaque-token.html)
- [Spring Security：OAuth 2.0 Resource Server JWT](https://docs.spring.io/spring-security/reference/servlet/oauth2/resource-server/jwt.html)
- [RFC 7662：OAuth 2.0 Token Introspection](https://www.rfc-editor.org/rfc/rfc7662.html)
- [OWASP Authorization Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)
- [OWASP AI Agent Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/AI_Agent_Security_Cheat_Sheet.html)
