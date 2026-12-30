---
title: Spring AI GraphRAG 入门：向量检索连不起来的那类问题，用知识图谱补上
description: 面向 Java 与 Spring Boot 开发者，讲清 GraphRAG 解决的两类向量检索失灵问题、官方流水线与查询模式，以及如何用 Spring AI 结构化输出组合出轻量版实体邻域检索。
date: 2026-11-03
tags:
  - Spring AI
  - GraphRAG
  - RAG
  - 知识图谱
  - Java
category: RAG 与知识库检索
domain: rag-retrieval
level: L3-进阶
articleType: deep-dive
---

# Spring AI GraphRAG 入门：向量检索连不起来的那类问题，用知识图谱补上

到今天为止，本站已经写了十几篇 RAG 工程化文章：检索质量有[查询改写](/articles/spring-ai-query-rewrite-and-expansion-for-beginners)、[混合检索](/articles/spring-ai-hybrid-search-for-beginners)、[重排](/articles/spring-ai-rag-reranking-for-beginners)；检索行为有[查询路由](/articles/spring-ai-query-routing-for-beginners)；分块有[父子分块](/articles/spring-ai-parent-child-retrieval-for-beginners)；主动性有[Agentic RAG](/articles/spring-ai-agentic-rag-for-beginners)。但有一个方向的空白一直没填：**当问题本身是关于"关系"或"全局"的，Top-K 相似度检索从原理上就不够用**。

这就是 GraphRAG 要解决的问题。Microsoft 在 2024 年提出这套方法并持续维护官方实现，核心思想一句话就能说清：**从文档里抽出实体和关系，构建知识图谱，再对图谱做社区聚类和摘要，让"跨片段关联"和"全局总结"这两类问题有结构可查**。本文讲清它的流水线与查询模式，并用 Spring AI 的结构化输出组合出一个可落地的轻量版——同时如实说明 Java 生态的现状。

## 一、背景与问题：向量 RAG 的两类原理性失灵

先看两个具体问题，它们在标准的向量检索 RAG 里都答不好：

**问题一（连点问题）**："供应商 A、物流公司 B 和去年那起数据泄露事件之间有什么关联？"——假设答案散落在三份不同的文档里：供应商审计报告提到 A 和 B 的股权关系；安全事件报告提到 B 的司机作案。向量检索按"与问题的相似度"取 Top-K，这三份文档可能只有一份被命中，另外两份因为措辞与问题不像而落选。**相似度检索找的是"像答案的片段"，不是"与答案相关的所有线索"**。

**问题二（全局总结问题）**："这批几百份工单主要在抱怨什么？"——正确做法是通读全部材料再归纳。而 Top-K 检索只取最相似的几段，用局部片段代表整体，总结结果天然有偏。Microsoft 官方文档把 baseline RAG 的短板归纳为 precisely 这两条：难以"连接点"（跨片段综合推理），以及难以对大规模语料做总结性的语义理解。

这两类失灵不是检索参数能调好的——它们是"用片段匹配回答结构问题"的原理性缺陷。

## 二、核心概念：GraphRAG 的流水线与查询模式

### 1. 四步索引流水线

Microsoft GraphRAG 官方定义的索引流水线分四步：

| 步骤 | 做什么 | 小白类比 |
| :--- | :--- | :--- |
| ① TextUnit 切分 | 把语料切成可分析、可引用的文本单元 | 把书拆成一页页卡片 |
| ② 实体与关系抽取 | 用 LLM 从每个单元抽出实体、关系和关键声明 | 从每页卡片里摘出"谁、哪里、什么组织，谁和谁有什么关系" |
| ③ 社区检测 | 用 Leiden 算法对图谱做层次聚类 | 把关系密切的人名自动分成一个个"圈子" |
| ④ 社区摘要 | 自底向上为每个圈子生成摘要，逐层向上汇总 | 给每个圈子写一段"这个圈子是干嘛的"简介 |

关键洞察在第③④步：**社区摘要天然就是"全局视图"**。回答"这批文档主要在讨论什么"时，不需要重读全部原文，读几个高层社区的摘要就够了——这正是 Top-K 检索给不了的东西。

### 2. 四种查询模式

| 模式 | 适用问题 | 工作方式 |
| :--- | :--- | :--- |
| Global Search | 全局性问题（"这批文档的核心主题"） | 对社区摘要做 map-reduce 式汇总推理 |
| Local Search | 实体相关问题（"供应商 A 涉及哪些事件"） | 从实体出发，扩展到邻居节点和关联概念 |
| DRIFT Search | 介于两者之间 | Local Search 基础上引入社区信息作上下文 |
| Basic Search | 适合普通事实问答的查询 | 回落到基线 Top-K 向量检索 |

注意最后一行：**GraphRAG 并不取代向量检索，而是把它收编为四种模式之一**。日常的"退货政策是什么"继续走 Basic Search，只有结构类问题才动用图谱。

## 三、适用场景与不适用场景

**适合引入 GraphRAG：**

- **答案藏在关系里**：供应商与子公司的股权链、人员与项目的参与网、系统间的依赖图——检索"提到 A 的段落"容易，检索"A 和 C 通过谁产生联系"只能靠图；
- **全局总结类需求明确**：尽调报告、舆情分析、事故复盘、语料主题梳理；
- **语料相对静态**：图谱可以离线重建，增量压力小；
- **问题成本高、值得花索引钱**：一次分析的价值远超建图成本（安全调查、合规审计是典型）。

**不适合：**

- **单点事实问答为主的知识库**：FAQ、政策查询走向量检索更快更便宜，图谱是纯负担；
- **高频更新的语料**：文档天天变，实体抽取和社区检测就要跟着重跑，成本失控；
- **小语料**：几份文档直接[全量塞上下文](/articles/spring-ai-long-context-vs-rag-for-beginners)即可；
- **没有评测能力就想"试试看"**：图谱质量无法直觉判断，没有多跳问题评测集就无法知道建出来的图有没有用。

## 四、工程落地：用 Spring AI 组合一个轻量版

先如实说明生态现状：**Microsoft GraphRAG 官方实现是 Python 生态，Java/Spring AI 侧目前没有开箱即用的等价框架**（以各项目官方文档为准）。但它的流水线每一步都能用 Spring AI 已有能力组合出来——本文实现一个"轻量版 Local Search"：LLM 抽取实体关系存入 PostgreSQL，检索时先定位种子实体、扩展一跳邻居、把邻域信息并入提示词。这个规模已经能解决"连点"类问题的大部分场景，且全部构建在可核实的 Spring AI 原语上。

### 1. 第一步：用结构化输出抽取实体与关系

Spring AI 的 `.entity()` 基于目标类型生成 JSON Schema 并反序列化，是抽取环节的正确入口：

```java
/**
 * 实体关系抽取记录：对应一次 LLM 结构化抽取的完整输出。
 * entities 为文档中出现的实体列表，relations 为实体间的有向关系列表。
 */
public record EntityExtraction(
        List<ExtractedEntity> entities,
        List<ExtractedRelation> relations) {

    /** 抽取出的实体：名称规范化为单数形式，类型受控，避免自由文本导致对齐困难 */
    public record ExtractedEntity(String name, String type, String description) {}

    /** 抽取出的关系：source/target 必须引用 entities 中已存在的 name */
    public record ExtractedRelation(String source, String target, String relationType,
            String evidence) {}
}

/**
 * 文档实体关系抽取服务：把一份文本单元交给 LLM，抽回结构化的实体与关系。
 */
@Component
public class EntityExtractionService {

    private final ChatClient chatClient;

    public EntityExtractionService(ChatClient.Builder chatClientBuilder) {
        this.chatClient = chatClientBuilder.build();
    }

    /**
     * MAIN：抽取主流程。
     * 关键业务约束：抽取提示词必须给出受控的类型枚举和"只按原文抽取"的纪律，
     * 并要求关系必须引用实体列表中的名称——这是后续实体对齐能做的前提。
     */
    public EntityExtraction extract(String textUnit) {
        return chatClient.prompt()
                .user(u -> u.text("""
                        从下面的文本中抽取实体和关系。

                        实体 type 只允许：PERSON、ORGANIZATION、SYSTEM、EVENT、CONCEPT。
                        要求：
                        1. 实体名称使用原文中的规范写法，同一实体只用一个名字；
                        2. 只抽取原文明确支持的内容，不确定就跳过，禁止推测；
                        3. 每条关系的 source 和 target 必须是 entities 中出现的名称；
                        4. evidence 字段摘录原文中最能支持该关系的短句。

                        文本内容：
                        """ + textUnit))
                .call()
                .entity(EntityExtraction.class);
    }
}
```

### 2. 第二步：入库 PostgreSQL（参数绑定，不拼 SQL）

图数据用两张表就能表达——实体表 + 关系表。**所有外部来源的字段（实体名、关系类型都来自 LLM 输出）必须走参数绑定**，这是安全底线，也是本文所有 SQL 的写法：

```java
/**
 * 图谱存储服务：把抽取结果写入 PostgreSQL 的实体表与关系表。
 */
@Component
public class GraphStoreService {

    private final NamedParameterJdbcTemplate jdbc;

    public GraphStoreService(NamedParameterJdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * MAIN：保存一次抽取结果。
     * 关键业务约束：实体名以 (name, type) 做唯一约束，重复抽取做幂等更新；
     * 所有字段一律参数绑定，禁止拼接——实体名来自 LLM 输出，属于不可信输入。
     */
    public void save(long textUnitId, EntityExtraction extraction) {
        for (EntityExtraction.ExtractedEntity entity : extraction.entities()) {
            jdbc.update("""
                    INSERT INTO kg_entity (name, type, description)
                    VALUES (:name, :type, :description)
                    ON CONFLICT (name, type)
                    DO UPDATE SET description = EXCLUDED.description
                    """,
                    Map.of("name", entity.name(),
                           "type", entity.type(),
                           "description", entity.description()));
        }
        for (EntityExtraction.ExtractedRelation relation : extraction.relations()) {
            jdbc.update("""
                    INSERT INTO kg_relation (source_name, target_name, relation_type,
                                             evidence, text_unit_id)
                    VALUES (:source, :target, :relationType, :evidence, :textUnitId)
                    """,
                    Map.of("source", relation.source(),
                           "target", relation.target(),
                           "relationType", relation.relationType(),
                           "evidence", relation.evidence(),
                           "textUnitId", textUnitId));
        }
    }
}
```

### 3. 第三步：轻量版 Local Search——种子实体 + 一跳邻居

检索时把用户问题同时交给向量检索（定位种子实体）和图查询（扩展邻居）：

```java
/**
 * 实体邻域检索服务：轻量版 Local Search。
 * 先按名称定位种子实体，再取一跳邻居及关系证据，拼装成图谱上下文。
 */
@Component
public class NeighborhoodSearchService {

    private final NamedParameterJdbcTemplate jdbc;

    public NeighborhoodSearchService(NamedParameterJdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * MAIN：查种子实体的一跳邻域。
     * 关键业务约束：实体名参数绑定；一跳上限由 LIMIT 控制，防止巨型节点拖垮查询。
     */
    public List<NeighborRelation> findNeighborhood(String seedEntityName) {
        return jdbc.query("""
                SELECT r.source_name, r.relation_type, r.target_name, r.evidence
                FROM kg_relation r
                WHERE r.source_name = :seedName OR r.target_name = :seedName
                LIMIT 50
                """,
                Map.of("seedName", seedEntityName),
                (rs, i) -> new NeighborRelation(
                        rs.getString("source_name"),
                        rs.getString("relation_type"),
                        rs.getString("target_name"),
                        rs.getString("evidence")));
    }
}
```

最后把图谱上下文与向量检索片段**一起**放进提示词，让模型同时拿到"相似片段"和"关系结构"：

```java
String answer = chatClient.prompt()
        .user(u -> u.text("""
                请回答用户问题。上下文包含两类资料：
                【相关片段】来自向量检索的原文片段；
                【关联图谱】来自知识图谱的实体关系（含原文证据）。
                回答涉及多方关联时，优先依据关联图谱，并引用其 evidence 字段核对。

                用户问题：""" + question + "\n\n"
                + "【相关片段】\n" + vectorChunks
                + "\n【关联图谱】\n" + graphContext))
        .call()
        .content();
```

## 五、常见坑

1. **低估全库抽取成本**。每个 TextUnit 至少一次 LLM 调用，一万份文档就是一万次起步。必须先在局部子域试点、算清单价，并用增量管道（只抽新增/变更的单元）控制稳态成本。
2. **实体对齐失控**。不同批次抽取对同一实体给出不同名字（"微软"与"Microsoft"）或不同类型，图谱会碎成孤岛。受控类型枚举 + 名称规范化要求 + 定期对齐任务，三件事缺一不可——这也是官方强调 Prompt Tuning 的原因之一：开箱即用的抽取提示词未必适配你的语料。
3. **关系不引用实体名**。LLM 抽关系时自造了一个实体表里没有的名字，边就成了悬空引用。抽取提示词里的"source/target 必须来自 entities 列表"必须配合入库前校验，不合格的关系直接拒收。
4. **把 LLM 输出直接拼进 SQL**。实体名、关系类型都是模型生成的不可信输入，拼接 SQL 等于把提示注入升级成数据库注入。本文所有 SQL 均为参数绑定写法，请保持。
5. **社区摘要只建不更**。轻量版可以暂缓社区检测，但一旦引入 Global Search 能力，社区摘要就成了"知识库的世界观"，语料更新后不同步就会系统性答偏。摘要生成时间要作为元数据记录并纳入更新流程。
6. **把 GraphRAG 当 RAG 的替代品**。官方查询模式里的 Basic Search 就是基线向量检索——日常事实问答继续走它，图谱只在结构类问题上场。全量走图谱是成本和延迟的双输。

## 六、实践建议

- **从"连点" pain point 最痛的子域试点**：选一个关系密集、问题价值高的领域（如供应商风险、系统依赖）先建局部图谱，验证价值再扩全库。
- **评测集用多跳问题**：准备 30~50 个"答案需要跨两份以上文档"的问题，对比纯向量 RAG 与图谱增强版的命中率——这是证明 GraphRAG 价值的唯一方式，参考[《RAG 检索评测入门》](/articles/spring-ai-rag-retrieval-evaluation-for-beginners)的指标体系。
- **两种上下文融合而非二选一**：向量片段管"细节和措辞"，图谱上下文管"结构和关联"，提示词里明确分工（如本文示例）。
- **抽取与入库解耦、可重跑**：抽取结果先落对象存储再入库，抽取提示词迭代后可以只重跑抽取阶段，不必重建整个管道。
- **关注 Java 生态演进**：如果未来出现成熟的 Java GraphRAG 框架或 MCP 服务化实现，迁移成本主要在存储层——本文的两表模型足够简单，替换容易。
- **成本与[预算治理](/articles/ai-agent-runtime-budget-governance-for-java-beginners)挂钩**：抽取是批处理任务，纳入统一的 token 预算与监控，避免"一次性索引"变成"每月固定大账单"。

## 七、小结

- 向量 RAG 的两类原理性失灵——**连点问题**（跨片段关联）与**全局总结问题**（Top-K 不代表整体）——不是调参能解决的，这是 GraphRAG 存在的理由。
- GraphRAG 的流水线：TextUnit 切分 → LLM 抽取实体关系 → Leiden 社区检测 → 社区摘要；查询分 Global（社区摘要汇总）、Local（实体邻域）、DRIFT、Basic（回落向量检索）四种模式，**向量检索被收编而不是被取代**。
- Java 生态现状：官方实现是 Python，Spring AI 侧无开箱框架，但"结构化输出抽取 + 两张表存图 + 一跳邻域检索"的轻量组合完全可行，且每一环都建立在已核实的 Spring AI 原语上。
- 三条工程铁律：抽取提示词受控并防幻觉（图的质量上限由抽取决定）、LLM 输出进 SQL 必须参数绑定、图谱与向量检索融合使用而非互替。

## 参考资料

- [Microsoft GraphRAG 官方文档（流水线、社区摘要与查询模式）](https://microsoft.github.io/graphrag/)
- Edge D. 等，From Local to Global: A Graph RAG Approach to Query-Focused Summarization（Microsoft Research, 2024）: [arXiv:2404.16127](https://arxiv.org/abs/2404.16127)
- [Spring AI 官方文档：ChatClient（结构化输出 entity()）](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring Data JDBC / Spring 官方文档：NamedParameterJdbcTemplate（参数绑定）](https://docs.spring.io/spring-framework/reference/data-access/jdbc/named-parameter.html)
- 本站关联文章：[Agentic RAG 入门](/articles/spring-ai-agentic-rag-for-beginners)、[混合检索入门](/articles/spring-ai-hybrid-search-for-beginners)、[结构化输出入门](/articles/spring-ai-structured-output-for-beginners)、[父子分块检索入门](/articles/spring-ai-parent-child-retrieval-for-beginners)

> 说明：文中 Java 实现为基于 Spring AI 2.0.x 官方文档 API 的组合方案，GraphRAG 的完整能力（社区检测、Global Search、DRIFT Search）需要额外的图算法与摘要管道，超出本文轻量版范围；Java 侧框架生态处于演进期，选型前请核实各项目当前状态。
