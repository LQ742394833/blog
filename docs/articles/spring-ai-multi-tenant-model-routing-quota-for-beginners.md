---
title: Spring AI 多租户模型路由与配额隔离入门：别让一个租户拖垮所有 AI 请求
description: 面向 Java 和 Spring Boot 初学者，讲清多租户模型路由、预算配额、身份边界与失败处理的工程实现。
date: 2026-08-23
tags:
  - Spring AI
  - 多租户
  - 模型路由
  - 成本治理
  - Java
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L2-实战
articleType: practice
---

# Spring AI 多租户模型路由与配额隔离入门：别让一个租户拖垮所有 AI 请求

企业 AI 接口通常不是“所有用户共用一个模型”这么简单：开发租户可能只需要便宜模型，付费租户需要更高质量模型；不同租户还有独立的并发数、每日 token 预算和数据驻留要求。若只在 Prompt 里写“当前租户是 A”，既不能完成路由，也不能阻止越额调用。

本文从 Spring Boot 开发者熟悉的过滤器、服务和配置入手，构建一条可审计的多租户 AI 请求链路。

## 一、先理解四个概念

| 概念 | 解决的问题 | 典型实现 |
| --- | --- | --- |
| 租户身份 | 这次请求属于谁 | 登录令牌中的 tenantId，经服务端校验 |
| 模型路由 | 选择哪个模型服务 | 租户策略表 + 模型注册表 |
| 配额 | 允许消耗多少资源 | 并发令牌、日预算、单请求上限 |
| 使用量 | 实际消耗了什么 | 请求、输入/输出 token、费用估算 |

路由是“选择”，配额是“是否允许继续”。两者都必须在调用模型前完成，不能依赖模型自觉遵守。

## 二、适用与不适用场景

适合 SaaS 客服、企业知识库和内部开发平台：这些系统有明确租户边界，且模型质量、成本或地域策略不同。

不适合把单体应用简单改成多租户的第一步。若认证、数据表和日志还没有可靠的 tenantId，先完成身份隔离；模型路由不能弥补数据库查询串租户的问题。对低流量内部脚本，也可以先使用固定模型和全局限流，避免过早引入复杂策略。

## 三、推荐的请求流程

```text
认证过滤器 -> 租户策略 -> 配额预占 -> 模型路由 -> ChatClient 调用
                                      -> 使用量结算 -> 审计事件
```

1. 从已认证主体取得 tenantId，拒绝客户端自行声明的租户。
2. 读取带版本的租户策略，例如模型别名、区域、每日预算和并发上限。
3. 原子预占配额；预占失败直接返回 429 或业务错误。
4. 将模型别名解析为受控的 ChatClient/ChatModel 实例。
5. 调用结束后根据供应商返回的 usage 结算，失败请求也记录原因。

## 四、Spring Boot 中的策略对象

下面的类是应用层示例，字段和仓储可按项目替换；它不是 Spring AI 内置的多租户 API。

```java
/** 租户的模型与资源策略，由配置中心或数据库维护。 */
public record TenantAiPolicy(
        String tenantId,
        String modelAlias,
        int maxConcurrent,
        long dailyTokenLimit,
        String region) {
}
```

```java
/** 多租户 AI 请求编排服务：在 ChatClient 调用前完成身份、路由和配额检查。 */
@Service
public class TenantAiService {
    private final TenantPolicyRepository policyRepository;
    private final QuotaService quotaService;
    private final ChatClientRegistry chatClientRegistry;

    /**
     * 执行一次租户隔离的对话请求。
     * @param tenantId 已认证主体对应的租户标识
     * @param prompt 用户输入
     * @return 模型文本结果
     */
    public String chat(String tenantId, String prompt) {
        TenantAiPolicy policy = policyRepository.findActive(tenantId);
        QuotaReservation reservation = quotaService.reserve(tenantId, policy);
        try {
            ChatClient client = chatClientRegistry.get(policy.modelAlias(), policy.region());
            String answer = client.prompt(prompt).call().content();
            quotaService.settle(reservation, answer);
            return answer;
        } catch (RuntimeException ex) {
            quotaService.release(reservation);
            throw ex;
        }
    }
}
```

生产代码还应把请求 ID、策略版本和模型别名写入结构化日志。`ChatClientRegistry` 应只返回预先注册的客户端，禁止把用户传入的 URL 或模型名直接拼进 HTTP 请求。

## 五、配额怎么设计才不会失真

- **并发配额**：用 Redis Lua、数据库条件更新或专门的令牌桶保证原子性；请求结束或超时必须释放。
- **预算配额**：按日或月累计真实 usage。供应商未返回 usage 时，不要假装精确计费，可记录“估算”状态并单独对账。
- **单请求上限**：限制输入长度、最大输出 token 和工具循环次数，防止一次请求吃完全天预算。
- **预占与结算分离**：先按最大可能消耗预占，结束后退回差额；重试必须复用同一个业务请求 ID，避免重复扣费。

## 六、常见坑

### 1. 只在网关做租户校验

内部服务或异步任务可能绕过网关。服务层仍需从可信上下文读取 tenantId，并在读取策略、配额和日志时保持一致。

### 2. 用 Prompt 传递权限

“你只能访问租户 A”不是授权机制。模型输入中的租户字段只能帮助生成文本，不能决定数据库、向量库或工具访问范围。

### 3. 失败重试没有预算语义

网络超时不代表模型没有处理请求。应使用幂等键、供应商 requestId 和最终对账，避免重试造成双重扣费。

### 4. 把模型别名当作用户输入

用户只能选择业务允许的档位，例如 `standard`、`premium`；别名到真实模型的映射由服务端配置控制，并记录变更历史。

## 七、实践建议

先实现“固定模型 + 租户并发上限”，再增加模型路由和日预算。为每个租户保留策略版本、配额事件和 usage 明细，建立四个指标：拒绝率、实际 token、单位请求成本、各模型延迟。策略变更采用灰度租户，观察错误率后再扩大范围。

Spring AI 的 `ChatClient` 负责组织请求和调用模型；租户身份、配额、模型注册、计费和审计属于应用层。把这些职责放在编排服务周围，才能在升级 Spring AI 或更换供应商时保持业务规则稳定。

## 总结

多租户 AI 的关键不是“给每个租户配一个 API Key”，而是建立可验证的边界：身份决定租户，策略决定模型，配额决定能否调用，usage 决定最终结算。先在模型调用前做确定性检查，再用统一的请求 ID 串起结算和审计，系统才有可控的成本与故障半径。

## 参考资料

- [Spring AI ChatClient](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI Chat Model API](https://docs.spring.io/spring-ai/reference/api/chatmodel.html)
- [Spring Framework：缓存抽象](https://docs.spring.io/spring-framework/reference/integration/cache.html)
- [Redis：令牌桶限流示例](https://redis.io/redis-best-practices/basic-rate-limiting/)
- [OpenTelemetry：通用语义约定](https://opentelemetry.io/docs/specs/semconv/)
