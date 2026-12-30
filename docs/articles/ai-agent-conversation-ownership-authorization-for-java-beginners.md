---
title: AI Agent 会话越权防护入门：conversationId 不是授权凭据
description: 面向 Java 与 Spring Boot 初学者，讲清 Agent 会话标识、用户认证、对象级授权、租户隔离与工具二次授权的工程边界。
date: 2026-11-10
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Spring Security
  - Chat Memory
  - 对象级授权
category: 安全、权限与合规治理
domain: security-governance
level: L3-进阶
articleType: deep-dive
---

# AI Agent 会话越权防护入门：conversationId 不是授权凭据

很多 Agent 应用允许用户带着 `conversationId` 继续对话。开发时最容易写出的代码，是直接拿这个 ID 读取 Chat Memory，再交给模型继续处理。

问题在于：**`conversationId` 只说明“想访问哪段会话”，并不能证明“当前用户有权访问它”。** 如果后端缺少归属校验，攻击者只要拿到另一个有效 ID，就可能读取他人的对话、恢复他人的任务，甚至借助历史上下文继续调用业务工具。

本文给出一条适合 Spring Boot 与 Spring AI 项目的清晰边界：先用服务端认证身份校验会话归属，再读取记忆和调用模型；进入工具层后，还要对订单、工单、文档等业务对象再次授权。

> 版本与边界说明：本文依据 2026-11-10 可访问的 Spring AI、Spring Security 与 OWASP 官方资料。Spring AI 使用 conversation ID 定位记忆，并提供 `ToolContext` 传递非模型上下文；会话归属表、联合范围查询和工具对象授权属于应用侧工程设计，不是框架自动提供的安全保证。

## 一、背景：改一个 ID，为什么可能看到别人的对话

假设客服 Agent 提供以下接口：

```http
POST /api/agent/conversations/{conversationId}/messages
```

用户 A 的浏览器发送：

```text
/api/agent/conversations/cv-a8f2/messages
```

如果用户把路径改成从日志、链接或浏览器历史中获得的 `cv-b7d3`，后端却只按 `conversationId` 查询，那么“已登录”只证明他是某个用户，并没有证明他拥有这段会话。

在 Agent 系统里，这类越权比普通聊天记录泄漏更危险，因为会话里可能包含：

- 用户输入、模型回复和企业内部知识；
- 工具参数、工具结果和业务对象标识；
- 暂停任务、审批状态与待执行计划；
- 可被模型继续利用的上下文。

因此，授权检查必须发生在读取 Chat Memory、恢复检查点和调用模型之前，而不是等响应生成后再补一次判断。

## 二、小白先分清四个概念

| 概念 | 回答的问题 | 常见载体 |
| --- | --- | --- |
| 资源标识 | 想访问哪段会话 | `conversationId`、`runId` |
| 认证 | 当前调用者是谁 | Session、JWT、OAuth Access Token |
| 对象级授权 | 这个人能否访问这段会话 | 所有者、成员、角色、租户范围 |
| 工具授权 | 会话进入后能操作哪些业务对象 | 订单权限、文档 ACL、审批策略 |

`conversationId` 与订单号、文件 ID 一样，本质上只是对象引用。即使它是很长的随机 UUID，也只能降低被猜中的概率，不能替代授权。

可以把完整链路理解为：

```text
认证当前用户
  -> 在当前租户和用户范围内查找会话
  -> 读取该会话的 Chat Memory / 检查点
  -> 调用模型
  -> 工具基于可信身份再次校验目标业务对象
```

## 三、Spring AI 的 conversation ID 负责什么

Spring AI Chat Memory 以 conversation ID 为键读取、追加和清除消息。Memory Advisor 也通过 `ChatMemory.CONVERSATION_ID` 知道当前请求属于哪段记忆。

这解决的是**记忆分区**问题：

```text
conversation-1 -> message A、B、C
conversation-2 -> message D、E、F
```

但框架不知道 `conversation-1` 属于用户张三还是李四，也不知道某个管理员能否导出它。业务系统仍需维护“租户—用户—会话”的归属关系，并在把 ID 交给 Advisor 之前完成授权。

两个结论必须同时成立：

1. 不同会话使用不同的 conversation ID，避免记忆串线；
2. 每次使用 conversation ID 时，都要在当前调用者的数据范围内重新确认归属。

## 四、适用场景与不适用场景

### 适合使用本文方案

- 多用户客服、知识助手、工单助手；
- 多租户 SaaS 中持久化 Chat Memory 或运行检查点；
- 支持会话列表、续聊、删除、导出、分享、恢复的系统；
- Agent 会访问订单、合同、文档等有明确所有者的业务对象；
- 管理员、协作者与普通所有者拥有不同会话权限。

### 不属于本文重点

- 无身份、无持久化、每次请求完全独立的公开问答；
- 离线单机实验，不读取任何用户资源；
- 用 conversation ID 代替登录 Session 或 Access Token 的设计——资源标识与身份凭据必须分开；
- 只讨论模型如何选择工具，而完全不涉及业务对象访问。

## 五、工程落地：会话元数据与 Chat Memory 分工

### 1. 建立明确的会话归属记录

Chat Memory 负责保存模型需要的消息，会话元数据表负责所有权、租户和生命周期。

```java
/**
 * Agent 会话元数据。
 *
 * <p>用于维护会话归属、租户边界和业务状态；消息正文由 Chat Memory 管理。
 * 核心协作对象为会话仓储、认证服务、Agent 编排服务和审计服务。</p>
 *
 * @param conversationId 服务端生成的外部会话标识
 * @param tenantId 会话所属租户
 * @param ownerId 会话所有者
 * @param status 会话当前业务状态
 */
public record AgentConversation(
        String conversationId,
        String tenantId,
        String ownerId,
        AgentConversationStatus status) {
}
```

创建会话时，`conversationId` 应由服务端生成。`tenantId` 与 `ownerId` 必须来自认证后的服务端上下文，不能接受客户端自报后直接入库。

### 2. 在数据范围内查询，不先全库查询再判断

```java
/**
 * Agent 会话仓储。
 *
 * <p>所有用户侧查询都同时限定会话、租户和所有者，避免先读取越权资源再做内存判断。</p>
 */
public interface AgentConversationRepository {

    /**
     * 在指定租户与所有者范围内查询会话。
     *
     * @param conversationId 候选会话标识
     * @param tenantId 当前认证用户所属租户
     * @param ownerId 当前认证用户标识
     * @return 当前用户有权访问时返回会话，否则为空
     */
    Optional<AgentConversation> findByConversationIdAndTenantIdAndOwnerId(
            String conversationId,
            String tenantId,
            String ownerId);
}
```

这种接口把授权范围直接带进查询条件。相比 `findByConversationId()` 后再判断，它更不容易在日志、缓存、审计切面或后续重构中提前暴露其他租户的数据。

### 3. 校验通过后，才读取记忆并调用模型

```java
/**
 * Agent 会话应用服务。
 *
 * <p>负责在当前认证主体范围内继续会话，并把可信身份范围传给工具执行层。</p>
 */
@Service
public class AgentConversationService {

    private final AgentConversationRepository conversationRepository;
    private final LoginUserService loginUserService;
    private final ChatClient chatClient;

    /**
     * 在当前登录用户的权限范围内继续指定会话。
     *
     * @param conversationId 客户端引用的会话标识，不作为授权凭据
     * @param userInput 用户本轮输入
     * @return Agent 最终响应
     */
    public String continueConversation(String conversationId, String userInput) {
        LoginUser loginUser = loginUserService.getCurrentUser();

        // MAIN：先在可信租户和用户范围内确认会话归属，再读取任何历史消息。
        AgentConversation conversation = conversationRepository
                .findByConversationIdAndTenantIdAndOwnerId(
                        conversationId,
                        loginUser.getTenantId(),
                        loginUser.getUserId())
                .orElseThrow(() -> new AccessDeniedException("会话不存在或无权访问"));

        return chatClient.prompt()
                .user(userInput)
                .advisors(advisor -> advisor.param(
                        ChatMemory.CONVERSATION_ID,
                        conversation.conversationId()))
                .toolContext(Map.of(
                        "tenantId", loginUser.getTenantId(),
                        "userId", loginUser.getUserId()))
                .call()
                .content();
    }
}
```

这里不做“查不到会话就自动创建”的兜底。否则用户拼错 ID 或提交越权 ID 时，系统会静默走到另一条业务路径，既掩盖错误，也让审计记录失真。

> 示例聚焦授权主线，省略依赖注入构造器等常规代码。`LoginUserService` 与会话仓储是应用侧能力，请按项目现有认证和持久化方案实现。

## 六、工具层仍要做第二次对象授权

用户有权进入自己的会话，不代表他能访问会话里出现的任意订单号。模型可能从旧消息、工具结果或恶意提示中得到其他对象 ID，所以工具必须把模型参数视为“不可信对象引用”。

Spring AI 的 `ToolContext` 适合传递 `tenantId`、`userId` 等不应由模型生成的数据，而且这些上下文不会发送给模型。

```java
/**
 * 订单查询工具。
 *
 * <p>模型只提供候选订单号；租户与用户范围由服务端通过 ToolContext 注入。</p>
 */
@Component
public class OrderQueryTools {

    private final OrderRepository orderRepository;

    /**
     * 查询当前用户有权访问的订单。
     *
     * @param orderId 模型提供的候选订单标识
     * @param toolContext 服务端构造的可信工具上下文
     * @return 已通过对象级授权的订单摘要
     */
    @Tool(description = "查询当前用户有权访问的订单摘要")
    public OrderSummary getOrder(String orderId, ToolContext toolContext) {
        String tenantId = (String) toolContext.getContext().get("tenantId");
        String userId = (String) toolContext.getContext().get("userId");

        // MAIN：订单号来自模型，只能在可信租户与用户范围内查询。
        return orderRepository.findSummaryByIdAndTenantIdAndUserId(
                        orderId, tenantId, userId)
                .orElseThrow(() -> new AccessDeniedException("订单不存在或无权访问"));
    }
}
```

这形成两道不同的门：

- 会话归属校验：决定能否进入这段 Agent 上下文；
- 工具对象授权：决定进入以后能读取或修改哪些业务对象。

两者不能互相替代。写工具还需要继续遵守审批、幂等、风险分级和审计规则。

## 七、删除、导出、分享和恢复同样要授权

常见错误是只保护“继续对话”接口，却遗漏其他操作。

| 操作 | 必须检查的范围 | 额外关注点 |
| --- | --- | --- |
| 查看/续聊 | 租户、所有者或成员 | 读取记忆前校验 |
| 删除 | 租户、删除权限、会话状态 | 同步处理消息与检查点 |
| 导出 | 租户、导出权限 | 脱敏与下载审计 |
| 分享 | 所有者、分享策略 | 明确有效期与可见范围 |
| 恢复任务 | 租户、主体、当前权限 | 重新检查审批和业务事实 |
| 管理员查看 | 管理角色、数据范围 | 不能只凭“管理员”字符串 |

Spring Security 的 `@PreAuthorize` 可以保护服务入口，也可以委托给自定义授权组件：

```java
/**
 * 导出当前用户有权访问的 Agent 会话。
 *
 * @param conversationId 待导出的会话标识
 * @return 已脱敏的会话导出结果
 */
@PreAuthorize("@conversationAuthorization.canExport(authentication, #conversationId)")
public ConversationExport exportConversation(String conversationId) {
    return conversationExportService.exportRequired(conversationId);
}
```

方法级注解适合表达服务入口规则，但数据查询仍应限定租户和用户范围。不要把“先从全库查出来，再用 `@PostAuthorize` 拦截”当作常规主流程。

## 八、拒绝响应与审计怎么设计

对于不存在和无权访问的会话，可以统一返回：

```json
{
  "code": "CONVERSATION_NOT_ACCESSIBLE",
  "message": "会话不存在或无权访问"
}
```

这样可以减少攻击者通过状态码或提示差异确认其他用户资源是否存在的机会。服务端审计日志可以保留更准确的内部原因，例如“跨租户拒绝”或“非所有者拒绝”，但不要记录完整 Prompt、工具密钥和敏感工具结果。

建议至少审计：

- 当前主体、租户和目标 conversation ID；
- 操作类型：读取、续聊、删除、导出、分享、恢复；
- 授权结果与规则版本；
- 请求追踪标识和发生时间；
- 不含敏感正文的拒绝原因代码。

## 九、怎样测试会话越权

不要只测试“用户能打开自己的会话”。至少准备用户 A、用户 B 和两个租户，覆盖以下用例：

1. A 使用自己的登录态访问 B 的 conversation ID，读取必须失败；
2. A 不能向 B 的会话追加消息；
3. A 不能删除、导出、分享或恢复 B 的会话；
4. 同名用户位于不同租户时，仍不能跨租户访问；
5. A 的合法会话中出现 B 的订单号时，订单工具必须再次拒绝；
6. 随机 UUID 不存在时，系统不能自动创建新会话继续执行；
7. 拒绝前不能产生模型调用、Token 消耗或工具副作用；
8. 管理员权限撤销后，旧会话链接不能继续使用。

测试重点不是返回文案，而是确认授权失败发生在 Chat Memory、模型和工具调用之前。

## 十、常见坑

### 1. 全站使用一个固定 conversation ID

所有用户共享同一段记忆，既会串上下文，也完全失去对象级隔离。

### 2. UUID 足够随机，所以不校验权限

UUID 可能通过日志、分享链接、前端埋点或浏览器历史泄漏。不可预测性只是纵深防御，不是授权。

### 3. 接受客户端提交 tenantId 和 ownerId

攻击者会直接改字段。可信租户和用户标识必须来自服务端认证上下文。

### 4. 查不到就创建新会话

这会把越权、拼写错误和已删除会话都伪装成“正常新会话”，问题无法尽早暴露。

### 5. 只保护读取，不保护删除和导出

对象级授权要覆盖资源的读、改、删、导出、分享、恢复与管理操作。

### 6. 会话通过授权后，工具不再授权

会话所有权不等于订单、文档、合同的访问权。每个工具都要在可信身份范围内查询目标对象。

### 7. 先读取记忆，再判断所有者

即使最终拒绝，敏感数据也可能已经进入缓存、日志、Trace 或模型请求。授权检查必须前置。

## 十一、实践建议

1. 让服务端生成 conversation ID，并显式保存 `tenantId`、`ownerId` 与状态。
2. 所有用户侧仓储方法都把可信租户与主体范围写进查询条件。
3. 在读取 Chat Memory、检查点和调用模型之前完成会话归属校验。
4. 不把 conversation ID 当作 Session、JWT 或 Access Token。
5. 用 `ToolContext` 传递服务端可信身份，不允许模型或请求体自报租户。
6. 工具对每个业务对象执行独立授权，写操作继续经过审批与幂等门禁。
7. 为查看、追加、删除、导出、分享、恢复分别编写跨用户和跨租户测试。
8. 拒绝响应避免泄露对象是否存在，内部审计保留结构化原因。
9. 监控授权拒绝率和异常枚举行为，但不要采集会话正文。

## 十二、总结

`conversationId` 是查找记忆的地址，不是打开记忆的钥匙。安全的 Agent 会话链路必须把资源标识、用户认证、会话对象授权和工具业务授权分开。

落地时，先在当前租户和用户范围内查找会话，校验成功后再把 conversation ID 交给 Spring AI；调用工具时，再通过服务端构造的 `ToolContext` 限定业务对象范围。这样即使 ID 被猜中、泄漏或出现在旧上下文中，也不会自动变成访问他人数据的通行证。

## 参考资料

1. [Spring AI：Chat Memory](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
2. [Spring AI：Tool Calling 与 ToolContext](https://docs.spring.io/spring-ai/reference/api/tools.html#tool-context)
3. [Spring Security：Method Security](https://docs.spring.io/spring-security/reference/servlet/authorization/method-security.html)
4. [OWASP：Insecure Direct Object Reference Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Insecure_Direct_Object_Reference_Prevention_Cheat_Sheet.html)
