# AI Agent 会话归属校验调研（2026-11-10）

## 推荐主题

**推荐标题：**《AI Agent 会话越权防护入门：conversationId 不是授权凭据》

这个主题聚焦一个具体且容易被忽略的 Agent 工程问题：前端提交 `conversationId` 后，后端如果直接用它读取 Chat Memory、恢复运行状态或删除会话，攻击者只要获得另一个有效标识，就可能读取或操作不属于自己的 Agent 会话。

它与现有文章的区别如下：

- 不重复“长期记忆应该记什么”，而是讨论谁有权访问某段记忆；
- 不重复“检查点敏感数据如何加密”，而是讨论读取检查点之前的对象级授权；
- 不重复“Agent 调下游时代表谁”，而是讨论调用者是否拥有目标会话；
- 不重复“运行时能力授权”，而是把权限校验落到具体的 `conversationId`、`runId` 和工具业务对象上。

## 一手资料结论

### 1. Spring AI 使用 conversation ID 定位记忆，但不会替应用完成业务归属授权

Spring AI Chat Memory 官方文档明确说明：

- 每次记忆操作都以 conversation ID 为键；`ChatMemory` 与 `ChatMemoryRepository` 据此决定读取、追加或删除哪段会话；
- conversation ID 是隔离会话的唯一作用域标识，传入哪个 ID，就会操作哪个 ID 对应的消息；
- 多用户应用应为每个用户、每段会话分配不同 ID，并建议在服务端根据当前用户或会话生成，而不是跨用户使用固定值；
- 列出或删除会话时，只应处理属于当前用户的 conversation ID；
- 当前文档还说明所有 Memory Advisor 都必须显式提供 `ChatMemory.CONVERSATION_ID`，不存在默认 conversation ID。

这些是 Spring AI 对“记忆分区键”的确定行为。文档没有宣称 conversation ID 本身是授权令牌，也没有替业务系统维护“用户—会话”的所有权关系。因此，应用仍需在调用 `chatMemory.get/add/clear` 或向 Advisor 传参之前完成归属校验。

来源：

- https://docs.spring.io/spring-ai/reference/api/chat-memory.html#_working_with_conversation_ids
- https://docs.spring.io/spring-ai/reference/api/chat-memory.html

### 2. 随机 UUID 只能降低猜测概率，不能替代对象级授权

OWASP IDOR Prevention Cheat Sheet 将 ID、UUID、Token、Slug 都视为对象引用。只要缺少对象级授权检查，拿到有效引用的用户仍可能越权访问对象。

官方建议包括：

- 每次访问对象都校验当前用户是否有权限；
- 查询时优先在“当前用户可访问的数据集”内查找目标对象，而不是先从全库按 ID 查出后再假设它属于当前用户；
- UUID 等复杂随机标识可以作为纵深防御，降低枚举难度，但即使标识不可预测，也必须执行访问控制；
- 读、建、改、删、导出和管理操作都应测试对象级授权，不能只保护查询接口。

因此，`conversationId = UUID.randomUUID()` 是合理的标识生成方式，但“足够随机”不等于“持有即授权”。

来源：

- https://cheatsheetseries.owasp.org/cheatsheets/Insecure_Direct_Object_Reference_Prevention_Cheat_Sheet.html

### 3. Spring Security 可以在服务层实施方法级授权，但数据范围查询仍应收紧

Spring Security 方法安全官方文档说明：

- `@PreAuthorize` 可以在方法执行前基于认证信息和入参授权；
- `@PostAuthorize` 可以在方法返回后检查返回对象，例如核对 `returnObject.owner == authentication.name`；
- 授权失败会抛出 `AccessDeniedException`；
- 方法安全使用 `AuthorizationManager`，可复用或扩展授权逻辑。

对于 Agent 会话，优先方案仍是让仓储查询携带可信的 `ownerId` / `tenantId`，例如 `findByIdAndOwnerId(conversationId, currentUserId)`。`@PreAuthorize` 适合保护服务入口或委托给权限组件，但不应把“先查出其他租户数据，再依靠后置校验”作为常规主流程。

来源：

- https://docs.spring.io/spring-security/reference/servlet/authorization/method-security.html

### 4. ToolContext 适合传递可信身份范围，且不会发送给模型

Spring AI Tool Calling 官方文档明确说明：

- `ToolContext` 可向工具方法传递 tenant ID、user ID、request scope 等非模型数据；
- 这些数据不会发送给模型，只供工具内部使用；
- 官方示例在调用时通过 `.toolContext(Map.of("tenantId", "acme"))` 注入租户信息，再由工具方法读取并限定仓储查询。

这为 Agent 工具授权提供了清晰边界：模型可以提出业务对象 ID，但可信的 `tenantId`、`userId`、权限范围必须从服务端认证上下文构造并通过 `ToolContext` 传入，不能由 Prompt、模型参数或用户 JSON 自报。

来源：

- https://docs.spring.io/spring-ai/reference/api/tools.html#tool-context
- https://docs.spring.io/spring-ai/reference/api/tools.html

## 工程推导

以下内容是基于上述官方事实形成的应用侧设计，不是 Spring AI 自动提供的内置能力。

### 1. 会话表应显式保存归属关系

建议为会话元数据建立独立业务表，至少包含：

- `conversation_id`：不可预测的外部标识；
- `tenant_id`：租户边界；
- `owner_id`：会话所有者；
- `status`：运行中、暂停、完成、删除中等业务状态；
- `created_at`、`updated_at`：审计和并发控制所需时间；
- 可选的 `version`：乐观锁或恢复前状态复核。

Chat Memory 存储只负责消息，不应被迫承担完整的租户授权模型。读取记忆前，先在会话元数据表中用 `conversation_id + tenant_id + owner_id` 查询并确认资源存在。

### 2. conversationId 应由服务端创建，客户端只能引用

推荐流程：

1. 用户创建会话时，服务端生成随机 conversation ID，并写入可信的租户与所有者；
2. 后续请求可以携带 conversation ID，但后端必须从认证上下文取得 tenant ID 和 user ID；
3. 仓储用三者联合查询；查不到就直接拒绝，不再读取 Chat Memory；
4. 校验通过后，才把 conversation ID 传给 `MessageChatMemoryAdvisor`；
5. 删除、导出、分享、恢复与续跑必须执行同样的归属校验。

### 3. 工具调用需要二次实施业务对象授权

通过会话归属校验，不代表该会话可以访问任意订单、工单或文档。工具层仍需：

- 从 `ToolContext` 获取可信 `tenantId`、`userId` 和权限范围；
- 把模型提供的业务对象 ID 仅视为待查询引用；
- 使用 `findByIdAndTenantId...` 或授权服务检查对象权限；
- 对写操作继续执行审批、幂等和风险门禁。

换句话说，会话授权保护“能否进入这段 Agent 上下文”，工具授权保护“进入以后能操作哪些业务对象”，二者不能互相替代。

### 4. 拒绝策略应避免泄露资源是否存在

对于不属于当前用户的 conversation ID，接口可以统一返回“会话不存在或无权访问”，避免通过响应差异帮助攻击者确认其他用户资源是否存在。服务端审计日志仍应记录真实拒绝原因，但不能记录完整提示词、密钥或敏感工具结果。

## 推荐代码边界

文章示例可使用以下主流程，保持逻辑线性，不额外抽取无业务语义的一次性方法：

```java
/**
 * 在当前登录用户的权限范围内继续指定会话。
 *
 * @param conversationId 客户端引用的会话标识，不作为授权凭据
 * @param userInput 用户本轮输入
 * @return Agent 最终响应
 */
public String continueConversation(String conversationId, String userInput) {
    LoginUser loginUser = loginUserService.getCurrentUser();

    // MAIN 先在可信租户和用户范围内确认会话归属，再读取任何历史消息。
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
                    conversation.getConversationId()))
            .toolContext(Map.of(
                    "tenantId", loginUser.getTenantId(),
                    "userId", loginUser.getUserId()))
            .call()
            .content();
}
```

代码示例需要明确：

- `conversationId` 来自请求，但只用于定位候选资源；
- `tenantId` 和 `userId` 必须来自服务端认证上下文；
- 归属校验发生在读取记忆、恢复检查点和调用模型之前；
- `ToolContext` 为每次工具执行继续传递可信身份范围；
- 不做“查不到就创建新会话”的兜底，否则拼错或越权 ID 会被静默改写成另一条业务路径。

## 适用与不适用场景

### 适用场景

- 多用户客服 Agent、企业知识助手、工单助手；
- 多租户 SaaS 中的 Chat Memory、运行历史与检查点恢复；
- 支持会话列表、删除、导出、分享、续跑的系统；
- Agent 会调用订单、文档、工单等带所有者的业务工具。

### 不适用场景

- 完全无身份、无持久化、每次请求都独立的一次性公开问答；
- 仅讨论模型如何选择工具、而不涉及用户资源访问的离线实验；
- 试图用 conversation ID 承载 OAuth Access Token 或 Session Token 的场景——资源标识与身份凭据必须分离。

## 建议文章结构

1. 背景：前端改一个 conversation ID，为什么可能看到别人的 Agent 历史；
2. 核心概念：资源标识、认证、对象级授权、租户隔离；
3. Spring AI 的 conversation ID 到底负责什么；
4. 适用与不适用场景；
5. 数据模型：会话元数据与 Chat Memory 分工；
6. Spring Boot 落地：联合归属查询、Advisor 传参、ToolContext；
7. 删除、导出、恢复和工具执行的完整授权链；
8. 常见坑：固定 ID、只用 UUID、客户端自报 tenantId、查不到就新建、只保护读取不保护删除；
9. 测试：用户 A 用自己的登录态访问用户 B 的读、改、删、导出和续跑接口，全部必须拒绝；
10. 实践建议、总结与参考资料。

## 建议引用清单

1. Spring AI Chat Memory：<https://docs.spring.io/spring-ai/reference/api/chat-memory.html>
2. Spring AI Tool Calling / ToolContext：<https://docs.spring.io/spring-ai/reference/api/tools.html#tool-context>
3. Spring Security Method Security：<https://docs.spring.io/spring-security/reference/servlet/authorization/method-security.html>
4. OWASP IDOR Prevention Cheat Sheet：<https://cheatsheetseries.owasp.org/cheatsheets/Insecure_Direct_Object_Reference_Prevention_Cheat_Sheet.html>
