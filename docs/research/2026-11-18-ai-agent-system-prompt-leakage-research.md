# AI Agent 系统提示词泄露治理调研

## 推荐文章主题

《AI Agent 系统提示词泄露防护入门：System Prompt 不是保险箱，也不是权限系统》

建议文件名：`ai-agent-system-prompt-leakage-defense-for-java-beginners.md`

## 选题去重结论

当前文章库已经覆盖提示注入、防护栏、敏感数据最小化、工具凭据隔离、策略即代码、权限隔离和不可信工具输出，但尚未用一篇文章系统解释以下边界：

1. 系统提示词会进入模型上下文，不能假设其内容永远不会被模型输出。
2. “不要泄露系统提示词”只能是行为引导，不是确定性安全控制。
3. API Key、连接串、内部令牌、完整权限规则和绕过条件不应写进提示词。
4. 认证、授权、额度、审批和工具参数约束必须由模型外的 Java 代码强制执行。

因此该主题与既有“提示注入防护”相邻但不重复：提示注入关注攻击者如何改变模型行为；本主题关注系统提示词本身不应承载哪些秘密和安全责任，以及即使内容被推断或泄露，系统仍应保持安全。

## 一手资料核验

### 1. OWASP LLM07:2025 的核心定义

OWASP 将 System Prompt Leakage 列为 LLM07:2025。官方页面指出，系统提示词泄露的风险在于其中可能包含本不应公开的敏感信息；同时明确强调：系统提示词不应被视为秘密，也不应被当成安全控制。

可用于文章的可靠结论：

- 不要在系统提示词中放置凭据、连接串、数据库细节、用户令牌等秘密。
- 不要仅靠系统提示词执行权限分离、授权边界或严格业务行为控制。
- 即使提示词原文没有完整泄露，攻击者也可能通过多次交互观察出规则、格式和限制。
- 独立的输入、输出 Guardrail 可以降低风险，但不能替代确定性的认证与授权。
- 高风险工具应使用最小权限，并在模型之外进行可审计的检查。

官方来源：

- [OWASP LLM07:2025 System Prompt Leakage](https://genai.owasp.org/llmrisk/llm072025-system-prompt-leakage/)
- [OWASP Prompt Leakage 术语页](https://genai.owasp.org/glossary/prompt-leakage/)

### 2. Spring AI 如何构造系统消息

Spring AI 官方 Prompt 文档说明，`Prompt` 是一组带角色的 `Message`；系统角色负责引导模型行为和输出风格。`SystemPromptTemplate` 可以通过变量生成系统消息，Spring `Resource` 可用于从类路径文件加载模板。系统消息随后与用户消息一起交给 `ChatModel`。

这意味着：模板文件位于服务端，不等于其渲染结果不会进入模型上下文。凡是通过 `SystemMessage` 发送给模型的内容，都应按“模型可见、可能被输出或推断”处理。

Spring AI `ChatClient` 文档也说明，`.system()` 和 `.user()` 都会成为 Prompt 的组成部分，并由模板渲染器替换运行时变量。文章示例可使用：

```java
String answer = chatClient.prompt()
        .system(system -> system.text("""
                你是企业知识助手。
                仅根据已经完成权限过滤的资料回答。
                不确定时明确说明无法确认。
                """))
        .user(user -> user.text("{question}").param("question", question))
        .call()
        .content();
```

示例重点应是：系统提示词只描述模型职责与回答方式；租户 ID、权限集合、API Key、审批状态和内部绕过条件都不进入模板。

官方来源：

- [Spring AI Prompts](https://docs.spring.io/spring-ai/reference/api/prompt.html)
- [Spring AI Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI 2.0.2 PromptTemplate Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/chat/prompt/PromptTemplate.html)

### 3. Spring Boot 外部化配置的正确边界

Spring Boot 官方文档支持从属性文件、环境变量和配置树加载配置，并指出把秘密放进环境变量存在缺点；容器平台可把 Secret 挂载成文件，再通过 `configtree:` 导入。Spring Boot 本身不提供属性值加密，若需要安全保存凭据，应使用专门的秘密管理能力。

这能支撑文章中的一个重要区分：

- “从代码仓库移出”不等于“可以注入 Prompt”。
- 外部秘密应只进入实际调用下游服务的受控组件，而不是拼进系统消息。
- Prompt 模板可以外部化以便版本管理，但模板内容仍不应包含秘密。

官方来源：

- [Spring Boot Externalized Configuration](https://docs.spring.io/spring-boot/reference/features/external-config.html)

## 推荐工程结构

文章可用一个客服工单 Agent 展示三层边界：

1. **Prompt 层**：描述角色、语言、输出格式和拒答原则，不保存秘密，不承担授权。
2. **应用层**：从已认证请求取得 `tenantId` 和 `userId`，调用权限服务，并只查询允许的数据。
3. **工具层**：工具方法再次验证资源归属和操作权限；凭据由服务端受控组件注入，不作为模型参数，也不放入工具返回值。

推荐 Java 伪代码骨架：

```java
/**
 * 企业知识问答服务。
 * 系统提示词只约束回答方式，资料访问权限由应用代码强制执行。
 */
@Service
public class KnowledgeAssistantService {

    private final ChatClient chatClient;
    private final KnowledgeAuthorizationService authorizationService;
    private final KnowledgeDocumentService documentService;

    /**
     * 根据当前登录用户可访问的资料回答问题。
     *
     * @param userId 当前登录用户标识
     * @param question 用户问题
     * @return 基于授权资料生成的回答
     */
    public String answer(Long userId, String question) {
        // MAIN：先在模型外完成权限计算，不能让模型根据提示词判断用户是否有权访问资料。
        Set<Long> readableDocumentIds = authorizationService.listReadableDocumentIds(userId);
        List<String> evidence = documentService.search(readableDocumentIds, question);

        return chatClient.prompt()
                .system("你是企业知识助手，只能根据已提供的证据回答；证据不足时明确拒答。")
                .user(user -> user.text("问题：{question}\n证据：{evidence}")
                        .param("question", question)
                        .param("evidence", evidence))
                .call()
                .content();
    }
}
```

正式文章应提醒：示例中的输入长度必须根据实际落库字段长度设置；本选题若不涉及入库 DTO，可避免虚构数据库长度。

## 适用场景与不适用场景

适用场景：

- 系统提示词中混入内部规则、工具说明、租户信息或下游凭据的 Agent。
- 团队误以为 system role 天然保密，或把“不得执行”仅写在 Prompt 中。
- 需要审查提示词模板、日志、追踪数据和错误响应的企业 AI 应用。

不适用或需说明边界：

- 文章不能承诺某种提示语能百分之百阻止泄露。
- 不应把“隐藏提示词”作为安全测试的唯一通过标准；真正目标是泄露后仍无法越权或取得秘密。
- 不应将所有业务说明都从 Prompt 删除。角色、任务、输出格式等仍是合理的模型引导，只是不能替代确定性控制。

## 常见坑

1. 把 API Key 或内部访问令牌写在系统消息中，要求模型“绝对不要输出”。
2. 在 Prompt 中写“管理员可以执行删除”，却没有在工具入口检查真实登录身份和权限。
3. 只检查用户输入是否包含“输出系统提示词”，忽视编码、翻译、分段复述和间接推断。
4. 为排障开启完整 Prompt/Completion 日志后，没有做访问控制、脱敏和保留期限治理。
5. 把模板移到配置中心后误认为安全；模板渲染结果仍会发送给模型。
6. 将完整内部规则返回给模型作为工具错误详情，造成二次泄露。

## 建议文章结构

1. 背景：为什么 system role 不等于保险箱。
2. 核心概念：提示词泄露、提示注入、敏感信息泄露三者区别。
3. 适用场景与不适用场景。
4. 设计原则：Prompt 可公开假设、秘密隔离、授权外置、最小权限、输出检查。
5. Spring AI + Spring Boot 工程示例。
6. 测试方法：泄露诱导测试、授权绕过测试、日志扫描、模板 Secret 扫描。
7. 常见坑与上线检查清单。
8. 总结与参考资料。

## 版本敏感性与不确定性

- Spring AI 当前官方稳定版本页面指向 2.0.2；本文只使用稳定的 Prompt、SystemMessage、ChatClient 与 Spring Resource 概念，不依赖 2.1 预览 API。
- 不同模型供应商对 system/developer/user 指令优先级和提示缓存实现可能不同，文章不应声称任何供应商能保证系统提示词永不泄露。
- OWASP LLM07:2025 是风险分类和工程建议，不是证明某个具体模型必然泄露的形式化保证。

## 调研结论

该主题信息可靠、与已有文章不重复，并能直接转化为 Java/Spring Boot 工程实践。文章应始终围绕一个可验证目标展开：**即使攻击者知道系统提示词的全部内容，也拿不到秘密、不能绕过授权、不能让高风险工具越权执行。**
