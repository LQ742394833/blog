# AI Agent 记忆召回授权与最小披露调研

## 推荐文章主题

《AI Agent 记忆召回授权入门：长期记忆能检索到，不等于当前任务有权看到》

建议文件名：`ai-agent-memory-retrieval-authorization-for-java-beginners.md`

## 选题去重结论

该主题可以成立，但必须把边界限定在“召回前的当前授权与用途控制”，避免重复已有文章：

- 《AI Agent 长期记忆入门》解决“什么值得跨会话保存、怎样提炼和检索”，只用 `userId` 过滤演示基础隔离；本文继续追问同一用户具有多个身份、项目、岗位或委托关系时，哪些记忆能进入当前任务。
- 《AI Agent 会话越权防护入门》保护的是一个 `conversationId` 对应的会话对象；本文保护的是长期记忆集合中的每一条记录，同一用户自己的记忆也不一定适用于所有用途。
- 《Spring AI 记忆投毒防护入门》关注恶意或错误内容被写入、随后影响推理；本文假设记忆内容本身真实，关注“真实但当前无权或无必要看到”的泄露。
- 《AI Agent 检查点敏感数据保护入门》关注落盘最小化、加密和安全恢复；本文关注在线相似度检索之前如何限定授权范围，以及最终只向模型披露任务需要的字段。
- 《AI Agent 数据保留与删除入门》关注到期或用户请求后的物理删除；本文覆盖权限撤销后立即停止召回，即使底层记录尚处于法定保留期也不能继续进入模型上下文。

推荐场景：同一员工同时属于多个项目，客服 Agent 同时服务个人账号与企业账号，或管理员临时获得委托权限。核心问题不是“向量相似度够不够高”，而是：**当前已认证主体，基于当前身份和任务用途，是否允许把这条记忆送进本次模型请求。**

## 一手资料核验

### 1. Spring AI Chat Memory 只按 conversation ID 定位，不提供业务授权

Spring AI 官方 Chat Memory 文档明确说明：所有记忆操作都以 conversation ID 为键；该 ID 是会话的唯一作用域。官方建议多用户应用为每个用户、每个会话分配不同 ID，并由服务端从当前用户或 Session 派生，而不是复用固定值。

同时，`ChatMemoryRepository` 的职责只是存取消息，`ChatMemory` 决定保留和移除哪些消息。框架不知道某个 conversation ID 属于哪个租户、项目或委托关系，也不知道某个主体的权限是否刚刚撤销。因此可以可靠写入文章的结论是：

- conversation ID 是存储分区键，不是授权凭据；
- 业务系统必须在调用 Memory Advisor 或读取消息之前完成对象级授权；
- 客户端提交的 `tenantId`、`ownerId`、`role` 或 conversation ID 不能直接成为可信过滤条件；
- Spring AI 的会话记忆与跨会话长期记忆不是同一层能力，本文不应把 `ChatMemoryRepository` 描述成通用长期画像授权系统。

官方来源：

- [Spring AI Reference：Chat Memory](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
- [Spring AI Reference：Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)

### 2. Spring AI VectorStore 支持元数据过滤，但过滤表达式不等于授权决策

Spring AI 官方 Vector Databases 文档说明，`SearchRequest` 可设置查询文本、`topK`、相似度阈值和元数据过滤表达式。过滤既可以使用字符串 DSL，也可以使用 `FilterExpressionBuilder` 构造 `Filter.Expression`；表达式支持等于、比较、`IN`、`AND`、`OR`、`NOT` 等操作，并由具体 VectorStore 转换为原生过滤条件。

这可以支撑“在相似度搜索之前限定候选集合”的实现：

```java
FilterExpressionBuilder filter = new FilterExpressionBuilder();
Filter.Expression scope = filter.and(
        filter.eq("tenantId", principal.tenantId()),
        filter.eq("subjectId", principal.subjectId()),
        filter.eq("purpose", taskPurpose.code()),
        filter.eq("active", true)
).build();

SearchRequest request = SearchRequest.builder()
        .query(question)
        .topK(5)
        .filterExpression(scope)
        .build();
```

但以下结论属于应用侧工程推导，而不是 Spring AI 自动提供：

- 谁能访问哪个租户、项目和用途，必须由 Spring Security 或业务授权服务计算；
- 元数据字段必须由可信写入链路维护，不能接受模型或客户端自报的授权标签；
- 不应先全库做相似度搜索，再在 Java 内存中过滤，因为越权正文可能已经离开存储边界、进入日志、缓存或中间结果；
- 具体向量库对过滤操作符、数据类型和性能的支持存在差异，上线前必须按所用实现做集成测试。官方文档也明确提示部分操作符并非所有 VectorStore 都已实现。

官方来源：

- [Spring AI Reference：Vector Databases 与 Metadata Filters](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Spring AI 2.0.2 API：SearchRequest.Builder](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/vectorstore/SearchRequest.Builder.html)
- [Spring AI 2.0.2 API：Filter](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/vectorstore/filter/Filter.html)

### 3. 召回结果会进入模型上下文，授权失败必须早于检索和 Prompt 组装

Spring AI 官方文档说明：`MessageChatMemoryAdvisor` 会把历史作为消息加入 Prompt；`VectorStoreChatMemoryAdvisor` 会从向量库检索记忆并追加到系统消息文本。当前 Javadoc 还说明，后者会对内容做 XML 转义、用带类型的 `memory-entry` 包裹，并提示模型把长期记忆视为历史数据而不是指令；同时明确称这仍是“约定层控制”，并未消除用户内容被插入系统消息的根因。

因此本文可以把两个维度分开：

- 结构化包裹、转义和“不是指令”的提示主要缓解角色边界混淆与注入；
- 租户、主体、项目、用途和有效期过滤决定该记忆是否可以被检索；
- 一旦越权内容进入 Prompt，事后在输出端拦截已经太晚，因为模型供应商请求、Trace、缓存或评测链路可能已经接触正文。

官方来源：

- [Spring AI 2.0.2 API：VectorStoreChatMemoryAdvisor](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/chat/client/advisor/vectorstore/VectorStoreChatMemoryAdvisor.html)
- [Spring AI Reference：Advisors API](https://docs.spring.io/spring-ai/reference/api/advisors.html)

### 4. Spring Security 提供最终授权决策入口，但数据范围仍需进入查询条件

Spring Security 官方授权架构说明，`AuthorizationManager` 负责做最终访问控制决策；方法安全支持 `@PreAuthorize`、`hasAuthority`，也允许委托自定义授权 Bean 结合方法参数做对象级判断。

可据此设计两层门禁：

1. 方法入口判断当前主体是否允许使用“长期记忆召回”能力以及当前任务用途；
2. 授权服务把租户、主体、项目、委托和用途解析成可信 `MemoryAccessScope`，该范围直接用于 VectorStore 元数据过滤。

`@PreAuthorize` 不能代替查询前的数据范围过滤。仅检查“可以调用 recall 方法”，不代表该方法可以搜索全库；先检索后用 `@PostAuthorize` 拦截也会扩大敏感数据暴露面。

官方来源：

- [Spring Security Reference：Authorization Architecture](https://docs.spring.io/spring-security/reference/servlet/authorization/architecture.html)
- [Spring Security Reference：Method Security](https://docs.spring.io/spring-security/reference/servlet/authorization/method-security.html)

### 5. OWASP 将 Agent 的记忆与向量库视为需要最小权限和访问控制的数据边界

OWASP《Securing Agentic Applications Guide 1.0》把短期和长期记忆（包括向量数据库与缓存）的未授权访问、篡改和泄露列为需要规划的风险，并建议使用标准访问控制机制与最小权限原则保护记忆。

OWASP Agentic Top 10 的 ASI06 将 summaries、embeddings、RAG stores 和长期记忆等可复用上下文纳入 Memory & Context Poisoning 的范围。虽然 ASI06 的主要焦点是完整性污染而非本文的机密性授权，但它能支持一个重要边界：记忆是跨任务复用的数据面，不应被当作模型内部、天然可信或天然私有的状态。

可用于文章的可靠建议：

- 记忆存储账号、召回服务与写入服务使用最小权限；
- 多租户和共享 Agent 的记忆必须做数据隔离与访问控制；
- 记录记忆访问决策和标识，不默认记录敏感正文；
- 高风险工具仍要依据当前权威身份重新授权，不能因为记忆中存在某个角色或审批结论就放行。

官方来源：

- [OWASP：Securing Agentic Applications Guide 1.0](https://genai.owasp.org/resource/securing-agentic-applications-guide-1-0/)
- [OWASP：Top 10 for Agentic Applications（含 ASI06）](https://genai.owasp.org/download/52117/)
- [OWASP AI Security and Privacy Guide：Runtime Application Security Threats](https://github.com/owasp/www-project-ai-security-and-privacy-guide/blob/main/content/ai_exchange/content/docs/4_runtime_application_security_threats.md)

## 推荐工程模型

### 1. 每条记忆携带授权元数据

建议至少记录：

| 字段 | 作用 | 可信来源 |
| --- | --- | --- |
| `tenantId` | 租户硬隔离 | 服务端认证上下文 |
| `subjectId` | 记忆所属主体 | 服务端用户目录 |
| `projectId` | 项目或空间范围 | 业务成员关系 |
| `purpose` | 允许用途，如客服、个人助理、合规复核 | 服务端任务定义 |
| `classification` | 数据敏感级别 | 写入策略或人工标注 |
| `active` / `revokedAt` | 当前是否仍可召回 | 权限或生命周期服务 |
| `sourceId` | 审计与删除定位 | 可信写入链路 |

`role` 不宜直接固化成长期授权结论，因为岗位和权限会变化。更稳妥的做法是记忆保存资源归属和用途标签，查询时由当前授权服务计算主体可访问范围。

### 2. 先计算范围，再执行相似度搜索

推荐调用链：

```text
认证请求
  -> 从服务端安全上下文取得 tenantId / subjectId
  -> 授权服务按当前项目、身份、委托与用途计算 MemoryAccessScope
  -> 把范围转换成 VectorStore 元数据过滤表达式
  -> 在授权候选集合内执行 Top-K 相似度搜索
  -> 只映射当前任务需要的安全字段
  -> 组装 Prompt
```

不能把 `tenantId`、`projectId` 或 `purpose` 作为模型可填写的工具参数，也不能让前端自由提交后直接进入过滤表达式。

### 3. 最小披露不止是 Top-K

`topK(5)` 只限制条数，不保证字段最小化。建议向模型提供专用的 `MemoryDisclosure`，只含完成当前任务需要的摘要、来源类型和时间，不直接透传完整 `Document` 元数据、内部 ACL、原始会话、身份证件或业务系统密钥。

敏感记忆可以进一步采用“先返回引用，再按需读取正文”的两段式方案：相似度索引只保存脱敏摘要与资源 ID，授权通过后从权威存储读取允许披露的字段。这是应用侧设计，不是 Spring AI 内置功能。

### 4. 撤权后立即失去召回资格

权限撤销不应依赖向量索引异步删除完成。建议把当前有效成员关系或授权版本作为查询前条件：

- 简单方案：记忆元数据维护 `active=false` 或 `revokedAt`，查询强制过滤；
- 更强方案：授权服务实时计算当前可访问项目集合，再使用 `projectId IN [...]` 过滤；
- 有缓存时，缓存键必须包含租户、主体、用途和授权版本，撤权事件应主动失效缓存；
- 法定保留的数据可以继续保存，但必须从在线召回路径下线。

如果向量库更新存在延迟，应用不能靠“最终会删掉”兜底；应优先用权威授权范围阻断召回。

## 适用场景与不适用场景

### 适用场景

- 多租户 SaaS 共用一套长期记忆或向量库；
- 同一用户以个人、企业、项目成员、临时委托人等多个身份使用 Agent；
- 记忆含客户偏好、项目事实、支持记录或受限摘要；
- 权限可能撤销、调岗、离职或到期；
- 多 Agent 共享记忆存储，但各 Agent 任务用途不同。

### 不适用或不能单独解决

- 本文不能替代写入侧的记忆投毒治理；真实但恶意的内容仍需来源、审核和完整性控制；
- 本文不能替代数据保留、删除、静态加密和备份治理；
- 元数据过滤不能证明内容正确，也不能授权后续工具执行；
- 单用户、纯本地、无敏感信息的演示项目可以采用更简单方案，但不应把演示配置复制到多租户生产环境。

## 常见坑

1. 只按 `userId` 过滤：同一用户的不同企业、项目和角色仍可能互相串数据。
2. 用相似度阈值当安全边界：相似度描述相关性，不描述访问权。
3. 先全库 Top-K 再过滤：越权正文已经进入应用进程或日志。
4. 让模型生成过滤表达式：模型不能决定当前主体的数据范围。
5. 固化角色到记忆：用户调岗后旧角色文本仍可能被召回；角色必须从当前权威系统读取。
6. 权限撤销只等后台删除：索引延迟期间仍可能泄露；查询必须检查当前授权。
7. 把完整 `Document` 交给模型：元数据中可能含内部 ID、ACL 和敏感来源信息。
8. 缓存不包含授权版本：撤权后旧召回结果仍从缓存返回。
9. 记忆授权通过后跳过工具授权：记忆只能提供背景，不能授予订单、文档或支付工具权限。

## 建议文章结构

1. 背景：同一用户为什么也会“看到自己的不该看记忆”。
2. 核心概念：相关性、归属、授权、用途、披露五者区别。
3. 与会话越权、记忆投毒、保留删除的边界。
4. 适用与不适用场景。
5. 元数据模型与 `MemoryAccessScope`。
6. Spring Security 计算当前范围，Spring AI `FilterExpressionBuilder` 查询前过滤。
7. `MemoryDisclosure` 最小字段映射与 Prompt 组装。
8. 撤权、缓存失效和法定保留的关系。
9. 跨租户、跨项目、跨用途和撤权测试矩阵。
10. 常见坑、实践建议、总结与参考资料。

## 版本敏感性与不确定性

- 截至本次调研，Spring AI 官方稳定文档指向 2.0.2；2.1 文档仍标注为开发版本。文章示例宜使用 2.0.2 的 `SearchRequest`、`FilterExpressionBuilder` 和 `VectorStoreRetriever`，不要依赖 2.1 的 Session Memory API。
- Spring AI 的过滤 DSL 是可移植抽象，但具体向量库支持的运算符、类型、索引策略和删除/更新一致性不同，不能声称所有实现都具有相同安全与性能特性。
- `VectorStoreChatMemoryAdvisor` 的转义与 typed memory entry 是提示注入缓解措施，不是租户授权。文章必须明确该区别。
- “用途绑定”“授权版本缓存键”“两段式正文读取”和 `MemoryDisclosure` 属于本文基于最小权限原则提出的应用侧工程方案，并非 Spring AI 内置的授权模型。

## 调研结论

该主题与现有文章有明确差异，适合落成 Java / Spring Boot 工程文章。文章应围绕一条可验证主线：**授权服务先根据当前认证身份、项目关系和任务用途计算记忆范围，VectorStore 只在该范围内做相似度搜索，应用再把最小必要字段交给模型；权限一旦撤销，底层记录即使仍保留，也不能继续被召回。**
