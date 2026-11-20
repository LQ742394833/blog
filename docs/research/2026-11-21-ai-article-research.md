# 2026-11-21 AI 技术文章调研：Spring AI 2.1 DecisionToolIndex

## 推荐主题

**推荐标题：**《Spring AI 2.1 决策式工具检索入门：没有合适工具时，别硬选一个》

**推荐文件名：** `spring-ai-decision-tool-index-for-beginners.md`

**一句话定位：** 面向已有 Spring Boot 基础、刚接触 Agent 工具治理的读者，解释 Spring AI 2.1 如何用 `DecisionToolIndex` 在动态工具发现阶段同时判断“哪个工具最合适”和“是否存在合适工具”，并把不适用请求挡在真实工具执行之前。

## 为什么与已有文章不重复

项目已有《Spring AI 动态工具发现入门：别让 50 个工具先把上下文塞满》，它介绍 `ToolSearchToolCallingAdvisor`、渐进式工具暴露以及 Regex、Lucene、Vector 三类索引，但写作时间为 2026-06-30，当时尚未覆盖 Spring AI 2.1 新增的 `DecisionToolIndex`。

项目也已有《Spring AI 2.1 DecisionModel 入门：分类和打分别再绕一圈 ChatClient》，正文只把工具搜索列为框架应用场景，没有讲工具索引的会话作用域、适用性阈值、最小相关性、拒答语义、逐步工具暴露或索引选型。

本主题的独立问题是：

- 关键词索引和向量索引总能找出“最接近”的候选，但“最接近”不等于“能够处理”；
- 工具调用造成的真实副作用不能靠搜索排名兜底；
- 大工具目录需要先缩小暴露范围，但决策模型本身也会增加一次模型调用与成本；
- “未找到工具”应成为可观察、可评测的正常结果，而不是异常或随便挑一个工具。

## 已核实的关键事实

### 1. Spring AI 2.1.0 已经 GA

- Spring 官方于 2026-11-20 发布 Spring AI `2.1.0` GA，并说明构件已经进入 Maven Central。
- Spring AI 2.1 基于 Spring Boot 4.2；文章依赖示例应使用 2.1.0，并提醒从 2.0 升级时同步升级 Spring Boot。
- `DecisionModel`、`DecisionToolIndex`、会话内工具搜索和新的工具治理能力均已进入 2.1 稳定线，不应再把 RC2 写成当前稳定版本。

来源：

- [Spring AI 2.1.0 GA and 2.0.3 GA Available Now](https://spring.io/blog/2026/11/20/spring-ai-2-1-0-GA-available-now/)
- [Spring AI：Upgrading to 2.1.0](https://docs.spring.io/spring-ai/reference/2.1/upgrading/spring-ai-2-1.html)

### 2. Tool Search Advisor 做的是渐进式工具暴露

- `ToolSearchToolCallingAdvisor` 会替换默认 `ToolCallingAdvisor` 的工具循环实现。
- 会话开始时，已注册工具被写入当前会话的 `ToolIndex`；第一次模型请求只携带内建的 `toolSearchTool` 定义，而不是全部业务工具定义。
- 模型先用自然语言调用 `toolSearchTool`，索引返回候选工具；候选工具定义在下一轮进入对话，之后模型才能发起真实工具调用。
- 官方建议工具达到 10 个以上、定义超过约 10K Token、多 MCP Server 聚合或出现工具选择准确率问题时评估该方案；工具很少且每次都会使用时，默认 `ToolCallingAdvisor` 更简单。

来源：[Spring AI：Tool Search Tool](https://docs.spring.io/spring-ai/reference/2.1/api/tools/tool-search-tool.html)

### 3. DecisionToolIndex 与相似度检索的关键差异是可以返回空结果

- `RegexToolIndex`、`LuceneToolIndex` 和 `VectorToolIndex` 根据模式、关键词或向量相似度返回候选；它们会返回最接近的匹配，即使目录中没有真正适用的工具。
- `DecisionToolIndex` 使用 `DecisionModel`，一次搜索同时询问两个问题：哪个工具最适合，以及是否存在任何适用工具。
- 当“存在适用工具”的概率低于 `applicabilityThreshold` 时，索引返回空结果，不把业务工具暴露给后续模型轮次。
- 模型拒绝回答时也返回空结果；未知会话或空会话不会调用决策模型，直接返回空结果。

来源：

- [Spring AI：Tool Search Tool—DecisionToolIndex](https://docs.spring.io/spring-ai/reference/2.1/api/tools/tool-search-tool.html#_decisiontoolindex_decision)
- [DecisionToolIndex Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/tool/toolsearch/index/decision/DecisionToolIndex.html)

### 4. 两个阈值解决不同问题

- `applicabilityThreshold` 默认值为 `0.5`，控制“是否至少有一个工具适用”。提高它适合“调错工具比不调用更危险”的场景。
- `minimumRelevance` 默认值为 `0.0`，控制单个工具至少要达到多高概率才进入候选集合。
- 返回结果先放模型选中的工具，其后按概率降序排列其他候选；候选仍受 Advisor 的 `maxResults` 限制。
- 示例阈值不能直接当生产答案。阈值应使用真实业务查询、无工具可用的负样本以及误选成本校准；更换决策模型、工具描述或目录结构后需要重新评测。

来源：

- [Spring AI：Tool Search Tool—DecisionToolIndex 配置](https://docs.spring.io/spring-ai/reference/2.1/api/tools/tool-search-tool.html#_decisiontoolindex_decision)
- [ToolSearchAdvisorProperties.Decision Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/chat/client/advisor/toolsearch/autoconfigure/ToolSearchAdvisorProperties.Decision.html)

### 5. Spring Boot 可以自动配置 decision 索引

- 使用 `spring-ai-starter-tool-search-advisor` 并设置 `spring.ai.chat.client.tool-search-advisor.enabled=true` 可启用自动配置。
- `spring.ai.chat.client.tool-search-advisor.tool-index-type=decision` 会选择 `DecisionToolIndex`，前提是容器中存在 `DecisionModel` Bean。
- 可通过以下属性配置阈值：
  - `spring.ai.chat.client.tool-search-advisor.decision.applicability-threshold`
  - `spring.ai.chat.client.tool-search-advisor.decision.minimum-relevance`
- 应用声明自定义 `ToolIndex` Bean 时会优先于自动配置。

来源：[Spring AI：Tool Search Tool—Spring Boot Auto-Configuration](https://docs.spring.io/spring-ai/reference/2.1/api/tools/tool-search-tool.html#_spring_boot_auto_configuration)

### 6. 每次决策搜索仍有真实成本，不能用它扫描无限工具目录

- `DecisionToolIndex` 每次搜索会把当前会话中的工具信息交给决策模型。官方明确指出，它适合几十个工具，但工具达到数百个时 Prompt 仍会增长。
- 数百工具场景应先用更便宜的 `VectorToolIndex` 等方式做候选集缩小，再让 `DecisionToolIndex` 在候选集中作决策；这属于应用自定义组合，不是仅改一个属性即可自动获得的两阶段检索。
- 决策模型调用具有 Token 用量、网络时延、限流和拒答可能性。“减少主模型工具定义 Token”不等于整体调用完全免费。

来源：

- [Spring AI：Tool Search Tool—DecisionToolIndex](https://docs.spring.io/spring-ai/reference/2.1/api/tools/tool-search-tool.html#_decisiontoolindex_decision)
- [Spring AI：Decision Models—Metadata and Observability](https://docs.spring.io/spring-ai/reference/2.1/api/decision.html)

### 7. 会话隔离与索引淘汰是工程边界，不是附属细节

- 工具索引按 session 作用域隔离。调用方必须在 Advisor Context 中提供会话 ID，默认键为 `MemoryAdvisor.CONVERSATION_ID`。
- 可用 `sessionIdKeyName` 或相应配置属性更换键名，但把 `tenantId` 直接当会话 ID 会让同一租户所有对话共享一个工具目录，需要按真实隔离要求设计组合标识。
- 默认 LRU 策略保留最多 1000 个活跃会话；还可以配置 TTL，并可在登出等时机调用 `evictSession(sessionId)` 主动释放。
- 会话索引隔离只决定“哪些工具可被搜索”，不替代真实工具执行前的租户授权、对象级授权、审批和参数语义校验。

来源：[Spring AI：Tool Search Tool—Session Scoping and Index Eviction](https://docs.spring.io/spring-ai/reference/2.1/api/tools/tool-search-tool.html)

## 建议的文章主线

建议使用“企业服务台 Agent”示例，工具目录包含订单查询、退款申请、发票开具、知识库搜索和账号解锁：

1. 用户问“帮我查订单物流”时，决策索引返回订单查询工具。
2. 用户问“秘鲁首都是什么”时，没有任何服务台工具适用，索引返回空结果，模型直接回答或按业务规则拒答。
3. 用户说“把上个月费用开票给甲公司”时，即使措辞与 `createInvoice` 没有相同关键词，决策模型仍可依据语义选择工具。
4. 退款、发票等写工具即使被检索出来，执行前仍要走权限、参数语义校验和人工确认；检索结果不是授权决定。

推荐工程示例：

```yaml
spring:
  ai:
    chat:
      client:
        tool-search-advisor:
          enabled: true
          tool-index-type: decision
          max-results: 3
          decision:
            applicability-threshold: 0.75
            minimum-relevance: 0.10
          eviction:
            lru-max-sessions: 1000
            ttl: 30m
```

```java
@Bean
ToolIndex decisionToolIndex(DecisionModel decisionModel) {
    // MAIN：先判断目录中是否存在适用工具，再返回达到相关性门槛的候选工具。
    return DecisionToolIndex.builder(decisionModel)
            .applicabilityThreshold(0.75)
            .minimumRelevance(0.10)
            .build();
}
```

正文应说明：配置属性与手工 Bean 二选一展示主线即可，避免同时配置后让读者误以为两者叠加生效；自定义 Bean 会覆盖自动选择。

## 适用场景与不适用场景

适合：

- 已经使用 `ToolSearchToolCallingAdvisor`，但关键词或向量检索经常“硬返回”不适用工具；
- 工具数量在几十个量级，用户说法与工具名称/描述词面差异较大；
- 错选工具的成本明显高于多一次决策调用，希望把“无工具可用”变成正常结果；
- 需要通过正样本、负样本和阈值评测治理工具发现质量。

不适合：

- 只有少量且边界清晰的工具；
- 只靠简单命名规则就能可靠匹配，额外模型调用得不偿失；
- 有数百或数千工具，却打算每次全部交给 DecisionModel；
- 希望用工具检索替代真实授权、审批、幂等和副作用控制；
- 没有负样本与误选指标，却直接照抄示例阈值。

## 正文必须强调的常见坑

1. 把“相关工具第一名”当成“工具一定适用”。
2. 把 DecisionModel 的概率直接理解为生产正确率。
3. 只测应该命中哪个工具，不测“一个都不该命中”的负样本。
4. 用租户 ID 代替会话 ID，造成跨会话目录污染或错误累积。
5. 忽略决策搜索本身的 Token、时延、限流和拒答。
6. 数百工具全部交给决策模型，没有先做便宜的候选集缩小。
7. 把搜索门禁当成授权门禁；工具被找到后仍需执行侧强制校验。
8. 同时声明自定义 `ToolIndex` Bean 与自动配置属性，却误判实际生效实现。

## 建议的评测指标

- `Top-1 Accuracy`：应该命中工具的请求中，第一名是否正确。
- `No-tool Precision/Recall`：不应调用工具的请求能否返回空结果，返回空结果时是否真的无工具适用。
- `Wrong-tool Rate`：最终暴露或执行了错误工具的比例。
- `Search Token/Latency`：决策搜索增加的 Token 和延迟。
- `End-to-end Success Rate`：不能只测搜索结果，还要测真实工具执行和最终业务完成。

建议把工具描述、目录版本、决策模型、两个阈值和评测集版本一起记录，任何一项变化都重新跑回归。

## 参考资料清单

1. [Spring AI 2.1.0 GA and 2.0.3 GA Available Now](https://spring.io/blog/2026/11/20/spring-ai-2-1-0-GA-available-now/)
2. [Spring AI Tool Search Tool](https://docs.spring.io/spring-ai/reference/2.1/api/tools/tool-search-tool.html)
3. [Spring AI Dynamic Tool Discovery Guide](https://docs.spring.io/spring-ai/reference/2.1/guides/dynamic-tool-search.html)
4. [Spring AI Decision Models](https://docs.spring.io/spring-ai/reference/2.1/api/decision.html)
5. [DecisionToolIndex Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/tool/toolsearch/index/decision/DecisionToolIndex.html)
6. [ToolSearchAdvisorProperties.Decision Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/chat/client/advisor/toolsearch/autoconfigure/ToolSearchAdvisorProperties.Decision.html)
7. [Spring AI Upgrading to 2.1.0](https://docs.spring.io/spring-ai/reference/2.1/upgrading/spring-ai-2-1.html)
