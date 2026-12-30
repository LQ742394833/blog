---
title: Spring AI RAG 权限隔离入门：别让向量相似度绕过文档访问控制
description: 面向 Java 与 Spring Boot 初学者，讲清 RAG 检索中的租户、用户和文档权限边界，以及 Spring AI、Spring Security 与 PostgreSQL 的分层落地方式。
date: 2026-08-03
tags:
  - Spring AI
  - RAG
  - 权限隔离
  - Spring Security
  - PGvector
category: 安全、权限与合规治理
domain: security-governance
level: L3-进阶
articleType: deep-dive
---

# Spring AI RAG 权限隔离入门：别让向量相似度绕过文档访问控制

RAG 会从知识库中找出与问题最相似的文档片段，再把它们交给模型生成答案。问题是：**语义相似不等于用户有权查看**。

如果向量库里同时存放多个租户、部门或密级的资料，仅设置 `topK` 和相似度阈值，可能把无权访问的片段送进模型。即使最终回答没有逐字复述，日志、引用、缓存和后续工具调用也可能留下敏感信息。

本文不重复介绍“怎样让检索更准”，而是集中解决一个安全问题：怎样让无权访问的文档从一开始就不进入 RAG 上下文。

> 本文依据当前 Spring AI、Spring Security 和 PostgreSQL 官方文档编写。截至 2026-08-03，不同向量数据库对元数据过滤的表达式、索引和性能支持并不完全相同，落地前必须用项目锁定版本做集成测试。

## 一、背景与问题：传统权限为什么会在 RAG 中失效

传统文档接口通常按主键查询，并在业务层或 SQL 中加入权限条件：

```sql
SELECT id, title, content
FROM knowledge_document
WHERE id = :documentId
  AND tenant_id = :tenantId;
```

RAG 的入口却是一段自然语言。向量搜索会在大量片段中计算相似度，再返回最接近的若干条。如果检索条件只有问题向量，数据库并不知道当前用户能看哪些文档。

```text
用户问题
  -> 生成查询向量
  -> 全库相似度搜索
  -> 命中其他租户或未授权文档
  -> 片段进入模型上下文
  -> 模型生成答案、引用或摘要
```

这里真正的泄露点不是“模型回答以后”，而是**越权片段被检索出来并进入应用进程时**。

### 一个容易忽略的例子

同一套知识库中有两份标题相似的资料：

| 文档 | 权限 | 内容 |
| --- | --- | --- |
| 员工报销制度 | 全员可见 | 普通差旅标准 |
| 高管差旅补贴方案 | 仅管理层可见 | 特殊补贴额度 |

普通员工提问“公司出差住宿标准是多少”，第二份文档可能因为语义更接近而获得更高分。Prompt 中写“不要泄露机密”不能撤销已经发生的越权读取。

## 二、核心概念：把相关性与授权分开理解

### 1. 相似度回答“像不像”

Embedding 把文本转换为向量，相似度搜索解决的是“哪些片段与问题语义接近”。它不认识登录用户、组织关系、文档密级或临时授权。

### 2. 授权回答“能不能看”

授权条件应来自受信任的后端上下文，例如：

- 已验证令牌中的租户与用户标识；
- Spring Security 中的角色和权限；
- 业务权限服务计算出的部门、项目或文档范围；
- 文档自身的租户、状态、密级和有效期。

用户问题、前端隐藏字段和模型生成参数都不是可信权限来源。

### 3. 安全检索是集合的交集

可以把一次安全检索理解为：

```text
最终候选片段 = 语义相关片段 ∩ 当前主体可访问片段 ∩ 当前有效数据
```

三类条件缺一不可：

| 条件 | 典型内容 | 主要来源 |
| --- | --- | --- |
| 相关性 | 查询向量、`topK`、阈值 | Spring AI 与向量库 |
| 身份范围 | 租户、用户、角色、部门 | Spring Security 与权限服务 |
| 数据状态 | 已发布、未过期、当前版本 | 文档业务模型 |

## 三、适用场景与不适用场景

### 适合重点建设的场景

- 多租户 SaaS 共用一个向量数据库；
- 企业知识库包含部门、项目、密级或人员范围；
- 文档权限会随组织、岗位或项目成员变化；
- RAG 结果会进入引用、缓存、评测集或审计日志；
- 同一份源文档被拆成多个片段并独立检索。

### 不适合过度设计的场景

- 全部资料本来就是公开内容；
- 单用户本地 Demo，数据不会共享或发布；
- 业务只需要租户级硬隔离，不存在文档级动态 ACL，此时按租户拆库或拆表可能更直接；
- 权限规则还没有业务定义，只想靠向量元数据临时补救。

不适用并不代表可以忽略权限，而是应选择与真实风险相匹配的隔离粒度。

## 四、工程落地：建立三层权限边界

推荐将控制分成三层：

```text
Spring Security 认证主体
  -> 权限服务计算允许范围
  -> Spring AI 检索时加入强制过滤
  -> PostgreSQL RLS 作为数据库防线
  -> 返回片段与来源再次核对
  -> 仅授权内容进入模型
```

### 第一层：在检索请求中落实业务权限

租户、发布状态等稳定边界适合直接作为向量元数据。文档级 ACL 如果数量较小，也可以把可访问范围转换为过滤条件；如果一个用户能访问数万份文档，不应生成超长的 `IN` 表达式，应改用数据库关联、权限投影表或按安全域拆分索引。

### 第二层：数据库执行不可绕过的隔离

应用过滤可能因新接口、批处理任务或代码遗漏而失效。使用 PostgreSQL 时，可以评估 Row-Level Security（RLS）作为纵深防御，让数据库对每条 SQL 强制执行租户策略。

### 第三层：进入模型前复核来源

复核不能替代查询前授权，但可以捕获数据标注错误、索引延迟和权限变更竞态。应用至少应确认每个片段都属于当前租户、文档仍有效，并且源文档仍在授权范围内。

## 五、数据模型：权限必须跟着每个片段走

源文档拆分为 Chunk 后，每个片段都要保留授权所需的稳定元数据：

| 字段 | 示例 | 用途 |
| --- | --- | --- |
| `tenantId` | `tenant-a` | 租户硬边界 |
| `sourceId` | `doc-20260803-01` | 回查源文档与权限 |
| `visibility` | `DEPARTMENT` | 可见级别 |
| `departmentId` | `finance` | 部门范围 |
| `status` | `PUBLISHED` | 排除草稿和废弃数据 |
| `permissionVersion` | `12` | 识别权限投影是否过期 |

不要只给第一段保存权限元数据，也不要把自然语言权限描述塞进正文后交给模型判断。

## 六、Spring Boot 与 Spring AI 代码示例

下面示例使用“当前租户 + 权限服务给出的文档集合”构建检索条件。类型名与 API 以当前 Spring AI Reference 中的 `SearchRequest` 和过滤表达式 DSL 为依据。

```java
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;

import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.SearchRequest;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.ai.vectorstore.filter.Filter;
import org.springframework.ai.vectorstore.filter.FilterExpressionBuilder;
import org.springframework.stereotype.Service;

/**
 * 授权知识检索服务。
 *
 * <p>负责在向量相似度检索前合并租户、文档权限和发布状态，适用于共享向量库中的企业 RAG。
 * 核心协作对象是向量存储、当前登录主体与文档权限服务。</p>
 */
@Service
public class AuthorizedKnowledgeSearchService {

    private static final int SEARCH_TOP_K = 6;
    private static final double SIMILARITY_THRESHOLD = 0.72D;

    private final VectorStore vectorStore;
    private final CurrentUserProvider currentUserProvider;
    private final DocumentPermissionService documentPermissionService;

    /**
     * 创建授权知识检索服务。
     *
     * @param vectorStore Spring AI 向量存储
     * @param currentUserProvider 当前登录主体提供者
     * @param documentPermissionService 文档权限服务
     */
    public AuthorizedKnowledgeSearchService(
            VectorStore vectorStore,
            CurrentUserProvider currentUserProvider,
            DocumentPermissionService documentPermissionService) {
        this.vectorStore = vectorStore;
        this.currentUserProvider = currentUserProvider;
        this.documentPermissionService = documentPermissionService;
    }

    /**
     * 在当前用户权限范围内执行语义检索。
     *
     * @param question 用户问题
     * @return 已通过租户、文档权限和发布状态校验的片段
     * @throws IllegalStateException 当前用户没有任何可访问文档时抛出
     */
    public List<Document> search(String question) {
        LoginUser loginUser = currentUserProvider.getRequiredUser();
        Set<String> allowedSourceIds = documentPermissionService.findReadableSourceIds(
                loginUser.tenantId(), loginUser.userId());

        if (allowedSourceIds.isEmpty()) {
            throw new IllegalStateException("当前用户没有可检索的知识文档");
        }

        FilterExpressionBuilder builder = new FilterExpressionBuilder();
        Filter.Expression permissionFilter = builder.and(
                builder.eq("tenantId", loginUser.tenantId()),
                builder.and(
                        builder.eq("status", "PUBLISHED"),
                        builder.in("sourceId", allowedSourceIds.toArray(new String[0]))))
                .build();

        // MAIN: 权限条件必须与相似度查询一起下推到向量库，禁止全库召回后再做内存过滤。
        List<Document> documents = vectorStore.similaritySearch(
                SearchRequest.builder()
                        .query(question)
                        .topK(SEARCH_TOP_K)
                        .similarityThreshold(SIMILARITY_THRESHOLD)
                        .filterExpression(permissionFilter)
                        .build());

        Set<String> returnedSourceIds = documents.stream()
                .map(document -> (String) document.getMetadata().get("sourceId"))
                .collect(Collectors.toSet());

        // MAIN: 返回前复核用于发现索引权限投影过期，不能替代查询前的权限过滤。
        documentPermissionService.checkReadable(
                loginUser.tenantId(), loginUser.userId(), returnedSourceIds);
        return documents;
    }
}
```

示例中的 `CurrentUserProvider`、`LoginUser` 和 `DocumentPermissionService` 是业务侧类型，不是 Spring AI 内置 API。它们的职责是复用现有登录态与文档权限体系，而不是为 AI 单独建立一套身份系统。

`allowedSourceIds` 为空时直接终止，不返回全库结果或公开默认知识，因为“无授权范围”不是“不过滤”。

### 将检索结果交给 ChatClient

为了清楚展示安全边界，主流程可以显式组织上下文：

```java
import java.util.List;
import java.util.stream.Collectors;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.document.Document;
import org.springframework.stereotype.Service;

/**
 * 授权 RAG 问答服务。
 *
 * <p>只将授权检索服务返回的片段交给模型，适用于需要严格文档权限的问答接口。</p>
 */
@Service
public class AuthorizedRagService {

    private final AuthorizedKnowledgeSearchService searchService;
    private final ChatClient chatClient;

    /**
     * 创建授权 RAG 问答服务。
     *
     * @param searchService 授权知识检索服务
     * @param chatClient 模型调用入口
     */
    public AuthorizedRagService(
            AuthorizedKnowledgeSearchService searchService,
            ChatClient chatClient) {
        this.searchService = searchService;
        this.chatClient = chatClient;
    }

    /**
     * 基于当前用户有权访问的知识回答问题。
     *
     * @param question 用户问题
     * @return 模型基于授权上下文生成的回答
     */
    public String answer(String question) {
        List<Document> documents = searchService.search(question);
        String context = documents.stream()
                .map(Document::getText)
                .collect(Collectors.joining("\n\n"));

        return chatClient.prompt()
                .system("只能依据已授权的参考资料回答；资料不足时明确说明无法确认。")
                .user(user -> user.text("问题：{question}\n\n参考资料：\n{context}")
                        .param("question", question)
                        .param("context", context))
                .call()
                .content();
    }
}
```

Prompt 中的限制仍然有价值，但它只控制回答方式。真正的权限边界已经在 `searchService.search(question)` 中完成。

## 七、用 Spring Security 守住服务入口

RAG 服务应复用普通业务接口的认证和方法授权：

```java
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.stereotype.Service;

/**
 * 企业知识问答应用服务。
 *
 * <p>负责校验知识问答功能权限，并委托授权 RAG 服务生成回答。</p>
 */
@Service
public class KnowledgeAssistantApplicationService {

    private final AuthorizedRagService authorizedRagService;

    /**
     * 创建企业知识问答应用服务。
     *
     * @param authorizedRagService 授权 RAG 问答服务
     */
    public KnowledgeAssistantApplicationService(AuthorizedRagService authorizedRagService) {
        this.authorizedRagService = authorizedRagService;
    }

    /**
     * 执行企业知识问答。
     *
     * @param question 用户问题
     * @return 授权范围内生成的回答
     */
    @PreAuthorize("hasAuthority('knowledge:assistant:query')")
    public String ask(String question) {
        return authorizedRagService.answer(question);
    }
}
```

`@PreAuthorize` 解决“能否使用知识问答功能”，文档权限服务解决“能查看哪些资料”。两者不能互相替代。

## 八、PostgreSQL RLS：让数据库承担第二道防线

如果使用 PGvector 并让多个租户共享表，可以评估 PostgreSQL Row-Level Security。下面 SQL 仅用于解释机制，真实表名、数据库角色和会话变量必须按项目设计调整：

```sql
ALTER TABLE vector_store ENABLE ROW LEVEL SECURITY;

CREATE POLICY vector_store_tenant_policy
ON vector_store
USING (metadata ->> 'tenantId' = current_setting('app.tenant_id', true));
```

每个事务开始后，由受控的数据访问层设置当前租户：

```sql
SET LOCAL app.tenant_id = 'tenant-a';
```

RLS 落地时必须注意：

1. 应用连接角色不要拥有绕过 RLS 的权限；
2. 表所有者通常会绕过行级策略，应单独设计迁移角色与运行角色；
3. 连接池复用连接，必须使用事务级 `SET LOCAL`，并验证事务边界；
4. RLS 先解决租户硬隔离，复杂文档 ACL 仍应由权限模型和查询设计承担；
5. 策略字段需要合适的表达式索引，否则过滤可能拖慢相似度查询。

RLS 不是 Spring AI 的功能，而是数据库层的纵深防御。它不能修复错误的文档权限数据，也不能替代应用层授权。

## 九、权限变更与向量索引同步

文档权限不是静态元数据。员工调岗、项目关闭、资料降密或租户迁移后，旧 Chunk 可能仍保留旧权限。

建议把权限变化设计为可追踪流程：

```text
源文档权限变更
  -> 权限版本递增
  -> 更新或重建相关 Chunk 元数据
  -> 验证向量库中的 permissionVersion
  -> 切换为新版本
  -> 清理旧版本
```

高风险场景不能只等待异步索引最终一致。权限收紧时，可以先在权限服务中立即拒绝旧版本，再异步更新向量索引；这也是为什么返回前复核仍有意义。

## 十、常见坑

### 1. 从请求体接收 `tenantId`

前端提交的租户标识可以被篡改。租户和用户必须来自已经验证的认证上下文。

### 2. 先全库召回，再在 Java 中过滤

越权数据已经离开数据库，可能进入链路日志、调试输出或观测系统。过滤必须尽可能下推到检索查询。

### 3. 把权限写进 Prompt

“只回答当前用户有权查看的内容”无法告诉模型真实 ACL，也不能让模型忘掉已经看到的片段。

### 4. 只保护最终答案，不保护引用和缓存

引用标题、片段摘要、语义缓存、评测样本和失败日志都可能泄露内容。它们必须继承与原文档相同的安全边界。

### 5. 把所有文档 ID 塞进超长 `IN` 条件

这会增加 SQL 解析、网络传输和查询计划压力。大规模 ACL 应使用权限投影表、数据库关联、安全域分片或独立索引。

### 6. 假设所有向量库过滤语义一致

Spring AI 提供统一抽象，但不同后端支持的操作符、数据类型、索引方式和执行计划存在差异。必须使用真实向量库验证。

### 7. 权限收紧后只更新源表

向量库中的旧 Chunk 仍可能被检索。源文档、权限投影、向量元数据和缓存必须有明确的失效链路。

## 十一、测试：证明“看不到”比证明“能回答”更重要

至少覆盖下面几组集成测试：

| 测试场景 | 预期结果 |
| --- | --- |
| 两个租户存在语义完全相同的文档 | 只能召回当前租户文档 |
| 同租户不同部门存在相似文档 | 只能召回授权部门文档 |
| 用户没有任何可访问文档 | 明确拒绝，不执行无过滤检索 |
| 文档权限刚被收回、索引尚未更新 | 返回前复核阻止片段进入模型 |
| 请求体伪造其他租户标识 | 不影响认证上下文中的真实租户 |
| 引用、缓存和日志处理命中文档 | 不记录或返回越权来源 |

还应保留数据库执行计划与性能测试，观察过滤后候选数量、召回质量和延迟。安全过滤可能改变召回结果，不能只测 HTTP 状态码。

## 十二、实践建议

1. 先定义文档权限模型，再设计 Chunk 元数据；
2. 租户和用户身份只从后端认证体系取得；
3. 在向量查询阶段同时执行相关性与授权过滤；
4. 高风险共享库增加 PostgreSQL RLS 等数据库防线；
5. 权限收紧优先立即生效，不等待异步索引完成；
6. 引用、缓存、评测和日志继承原文档权限；
7. 使用跨租户、跨部门和权限变更测试验证隔离；
8. 对超大 ACL 选择权限投影或物理分区，不生成无限增长的过滤表达式。

## 十三、总结

RAG 权限隔离的核心不是再写一条安全 Prompt，而是让检索链路遵守现有业务授权：

- 相似度只负责找到相关内容；
- Spring Security 和权限服务提供可信主体与可访问范围；
- Spring AI 把授权条件下推到向量检索；
- PostgreSQL RLS 可以提供数据库级纵深防御；
- 返回前复核处理权限变化与索引延迟；
- 引用、缓存和日志不能脱离原文档权限。

判断方案是否安全，可以问一个简单问题：**无权访问的片段，是否有机会离开数据库并进入模型上下文？** 如果答案是“有”，权限链路还没有真正闭合。

## 参考资料

- [Spring AI Reference：Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Spring AI Reference：PGvector](https://docs.spring.io/spring-ai/reference/api/vectordbs/pgvector.html)
- [Spring Security Reference：Method Security](https://docs.spring.io/spring-security/reference/servlet/authorization/method-security.html)
- [PostgreSQL Documentation：Row Security Policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
- [OWASP GenAI Security Project：Vector and Embedding Weaknesses](https://genai.owasp.org/llmrisk/llm08-vector-and-embedding-weaknesses/)

> 资料核验说明：前四个官方链接在 2026-08-03 检查时返回 HTTP 200；OWASP 官方页面本次检查出现连接中断，因此本文未引用该页面中的具体编号、数据或逐字结论，使用时请再次核对其最新内容。
