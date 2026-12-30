---
title: Spring AI HyDE 检索入门：先生成一份“假文档”，再去真实知识库找答案
description: 面向 Java 与 Spring Boot 初学者，讲清 HyDE 如何用假设文档改善零样本 RAG 召回，以及如何用 Spring AI 2.0.2 隔离虚构内容、实现检索与评测。
date: 2026-11-02
tags:
  - Spring AI
  - RAG
  - HyDE
  - 向量检索
  - Java
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI HyDE 检索入门：先生成一份“假文档”，再去真实知识库找答案

用户问：“服务一启动就挂，提示连不上配置中心，怎么排查？”知识库里真正相关的章节却叫《Nacos 客户端启动阶段连接超时处理》。人能看出它们在说同一件事，普通向量检索却未必能把这两种表达拉得足够近。

HyDE（Hypothetical Document Embeddings，假设文档嵌入）提供了一种思路：先让模型根据问题生成一段“可能出现在知识库中的相关文档”，再用这段文本检索真实文档。它生成的内容可以不真实，因为它只是检索桥梁；最终答案仍必须来自知识库中的真实证据。

> 版本说明：本文以 Spring AI 2.0.2 稳定 API 为基线。HyDE 不是 Spring AI 2.0.2 内置组件，文中的 Prompt、服务类与融合策略均为项目侧实现。截至 2026-11-02，Spring AI 2.1.0-RC1 仍是预览版本，本文不依赖其预览 API。

## 一、背景：问题和文档为什么会“说不到一起”

向量检索会把文本转换成向量，再寻找距离较近的文档。它擅长语义匹配，但不意味着任何同义表达都能稳定命中。

企业知识库常见两种语言风格：

- 用户输入很短、口语化，还可能缺少领域术语；
- 手册和制度是完整陈述，包含正式名称、原因、条件与处理步骤。

直接嵌入问题时，查询向量表达的是“一个疑问”；文档向量表达的是“一个答案或说明”。两者的文本形态不同，在零样本场景下可能出现召回偏差。所谓零样本，是指没有足够的“查询—相关文档”标注数据去训练专用检索器。

HyDE 不直接修改向量模型，而是先把问题变成更像知识库文档的文本：

```text
用户问题
  -> 生成假设文档
  -> 用假设文档做向量检索
  -> 召回真实知识库文档
  -> 只根据真实文档回答原问题
```

原始论文将 HyDE 用于无相关性标注的零样本稠密检索，并在论文实验的数据集上优于其无监督基线。但这不等于它能普遍提升所有企业知识库，换用不同生成模型、嵌入模型和业务语料后，效果必须重新评测。

## 二、小白先理解三个核心概念

### 1. 假设文档不是答案

假设文档的目标不是回答正确，而是使用更接近目标语料的表达。例如：

```text
原问题：服务起来就挂了，说连不上配置中心怎么办？

假设文档：Spring Boot 应用在启动阶段连接 Nacos 配置中心失败时，
应检查服务地址、命名空间、鉴权信息、网络连通性与客户端超时配置……
```

这段文字可能写错产品名称、参数或处理顺序。HyDE 原始论文也明确指出，假设文档并不真实，可能包含错误细节。因此它只能参与检索，不能混入最终回答上下文。

### 2. HyDE 改善的是查询表示

普通检索直接嵌入用户问题；HyDE 嵌入模型生成的文档式文本。它没有给知识库增加事实，也没有证明生成内容正确，只是尝试让查询向量更接近真实文档所在的区域。

### 3. 生成模型和嵌入模型承担不同职责

生成模型负责把问题改写成假设文档，嵌入模型负责把它投影到向量空间。Spring AI 的 `VectorStoreRetriever.similaritySearch(SearchRequest)` 通常会由具体向量库实现使用配置好的 `EmbeddingModel` 对 `query` 进行嵌入，因此业务代码一般不需要先手工计算向量。

## 三、它和查询改写有什么区别

| 方案 | 生成内容 | 主要目标 | 额外成本 |
| --- | --- | --- | --- |
| 直接检索 | 不生成 | 建立基线，延迟最低 | 无 |
| 查询改写 | 更清晰的一条问题 | 补齐术语、消除歧义 | 一次生成 |
| 多查询扩展 | 多条不同角度的问题 | 提高覆盖面 | 一次或多次生成、更多检索 |
| HyDE | 一段像答案的文档 | 缩小问题与文档的表达差异 | 一次生成 |
| 双路融合 | 原问题 + 假设文档 | 兼顾原始意图和文档表达 | 两路检索与融合 |

HyDE 不是查询改写的高级替代品。对于错误码、订单号、类名、方法名等精确词项，倒排检索或混合检索往往更直接。工程上应先保留直接检索基线，再决定是否引入 HyDE。

## 四、适用场景与不适用场景

### 适用场景

- 用户问题短且口语化，知识库使用正式领域语言；
- 新领域缺少查询与相关文档标注，暂时无法训练专用检索器；
- 故障手册、制度条款、技术说明等文档具有完整叙述结构；
- 直接向量检索的 Recall@K 不理想，并允许增加一次模型调用；
- 已经具备离线评测集，可以判断优化是否真实有效。

### 不适用或应谨慎使用的场景

- 主要依赖编号、错误码、类名等精确关键词；
- 检索链路对延迟和成本极为敏感；
- 用户输入本身已是与知识库同分布的完整文档；
- 没有能力隔离假设文档与最终答案上下文；
- 已有高质量标注和成熟的有监督检索器；
- 期望用 HyDE 代替租户隔离、权限校验、重排或答案引用。

## 五、用 Spring AI 2.0.2 落地最小链路

下面的服务先生成假设文档，再从真实向量库召回证据。示例省略依赖配置，重点展示职责边界。

```java
/**
 * HyDE 检索服务。
 *
 * <p>负责把用户问题转换为假设文档，并从真实知识库召回证据。
 * 假设文档只用于构造检索查询，不允许作为最终答案依据。</p>
 */
@Service
public class HydeRetrievalService {

    private final ChatClient chatClient;
    private final VectorStoreRetriever vectorStoreRetriever;

    public HydeRetrievalService(
            ChatClient.Builder chatClientBuilder,
            VectorStoreRetriever vectorStoreRetriever) {
        this.chatClient = chatClientBuilder.build();
        this.vectorStoreRetriever = vectorStoreRetriever;
    }

    /**
     * 根据用户问题生成检索桥梁，并召回真实知识库文档。
     *
     * @param question 用户原始问题
     * @param tenantId 当前登录用户所属租户标识
     * @param knowledgeBaseId 当前业务指定的知识库标识
     * @return 通过权限与发布状态过滤后的真实文档
     */
    public List<Document> retrieve(
            String question,
            String tenantId,
            String knowledgeBaseId) {

        // MAIN：假设文档只负责贴近知识库语言，禁止承担事实回答职责。
        String hypotheticalDocument = chatClient.prompt()
                .system("""
                        你是企业技术知识库的检索改写器。
                        请根据用户问题，写一段可能出现在相关技术文档中的正文。
                        使用正式术语描述背景、原因和处理方向。
                        不要声称内容真实，不要引用不存在的来源，不要与用户对话。
                        只输出用于向量检索的文档片段。
                        """)
                .user(question)
                .call()
                .content();

        FilterExpressionBuilder filterBuilder = new FilterExpressionBuilder();
        Filter.Expression filterExpression = filterBuilder.and(
                filterBuilder.eq("tenantId", tenantId),
                filterBuilder.and(
                        filterBuilder.eq("knowledgeBaseId", knowledgeBaseId),
                        filterBuilder.eq("status", "PUBLISHED")))
                .build();

        // MAIN：只查询真实向量库，并保留原有租户、知识库和发布状态边界。
        return vectorStoreRetriever.similaritySearch(SearchRequest.builder()
                .query(hypotheticalDocument)
                .topK(10)
                .similarityThreshold(0.70)
                .filterExpression(filterExpression)
                .build());
    }
}
```

这里使用 `FilterExpressionBuilder` 构造结构化过滤条件，而不是把租户值直接拼进过滤字符串。`tenantId` 和 `knowledgeBaseId` 必须来自可信业务上下文，不能让模型或普通请求参数决定访问范围。

`topK(10)` 和 `similarityThreshold(0.70)` 只是示例，不是推荐默认值。不同向量库对相似度分数的定义和过滤支持可能不同，应基于实际实现与评测集调参。

## 六、最终回答必须建立证据隔离

检索完成后，最终回答服务只接收原问题与真实文档：

```java
/**
 * 根据真实召回文档生成最终回答。
 *
 * @param question 用户原始问题
 * @param evidenceDocuments 从知识库召回的真实文档
 * @return 有真实证据支持的回答
 */
public String answer(String question, List<Document> evidenceDocuments) {
    if (evidenceDocuments.isEmpty()) {
        return "当前知识库中没有找到足够证据，暂时无法回答。";
    }

    String evidence = evidenceDocuments.stream()
            .map(Document::getText)
            .collect(Collectors.joining("\n\n---\n\n"));

    // MAIN：最终回答上下文中不包含假设文档，避免虚构细节污染答案。
    return chatClient.prompt()
            .system("只根据提供的真实知识库证据回答；证据不足时明确说明，不要自行补全。")
            .user("问题：\n" + question + "\n\n真实证据：\n" + evidence)
            .call()
            .content();
}
```

示例中的“无文档即拒答”只是最低门槛。生产系统还应结合相关性阈值、重排结果、引用完整性和业务规则判断证据是否充分。

## 七、失败时要不要退回直接检索

不要为了“流程继续”而静默吞掉生成异常。HyDE 增加了一次模型调用，超时、限流和内容审核失败都应被观测和分类。

是否退回直接检索应是明确的业务策略：

- 面向低风险知识问答，可以记录 `HYDE_GENERATION_FAILED`，再执行可观测的直接检索；
- 面向高风险决策，如果两种路径的质量差异尚未评估，应直接失败或转人工；
- 若执行回退，指标、日志和响应元数据必须标记实际使用的检索策略，不能把回退结果算成 HyDE 成功。

这不是“捕获所有异常后返回空列表”，而是为特定失败类型定义可验证的降级路径。

## 八、怎样证明 HyDE 值得上线

至少建立以下三组实验：

1. 原始问题直接向量检索；
2. 仅使用 HyDE 假设文档检索；
3. 原始问题与 HyDE 双路检索，按文档 ID 去重后重排。

不要只比较最终答案“看起来好不好”，应先测检索本身：

| 指标 | 观察内容 |
| --- | --- |
| Recall@K | 标注的相关文档是否进入前 K 条 |
| MRR | 第一条相关文档出现得是否足够靠前 |
| nDCG@K | 多个相关文档的排序质量 |
| 生成延迟 | HyDE 额外模型调用增加多少时间 |
| Token 成本 | 每次检索多消耗多少输入、输出 Token |
| 拒答质量 | 无证据时是否错误使用假设文档作答 |

评测集应覆盖口语问题、正式问题、精确编号、歧义问题和知识库无答案问题。只有召回收益能够覆盖额外延迟与成本，才值得扩大流量。

## 九、常见坑

### 1. 把假设文档拼进最终 Prompt

这是最危险的错误。假设文档可能含有虚构细节，进入最终上下文后会被模型误当成证据。

### 2. 没有直接检索基线

如果不知道原始问题检索的效果，就无法证明多一次模型调用带来了价值。

### 3. 丢失权限和版本过滤

HyDE 只改变查询文本，不能绕过 `tenantId`、知识库 ID、文档状态和索引版本过滤。

### 4. 索引和查询使用不兼容的嵌入模型

在线查询必须与已索引文档处于兼容的向量空间。更换嵌入模型或向量维度时，通常需要重建索引。

### 5. 把论文结果当成生产保证

原论文使用特定生成模型、编码器和公开数据集。企业语料、中文术语与模型组合不同，结果可能提升，也可能下降。

### 6. 一开始就生成多份长文档

更多假设文档会增加 Token、延迟、重复召回和融合复杂度。先从一份短假设文档开始，用评测数据决定是否扩展。

## 十、实践建议

1. 先测直接检索，确认问题确实来自查询与文档的表达鸿沟；
2. 限制假设文档长度，避免生成无关背景挤占语义中心；
3. 将假设文档标记为敏感中间产物，日志默认记录摘要或哈希，而非完整内容；
4. 保留原问题，最终回答和审计记录都以原问题为准；
5. 继续执行租户、权限、版本与发布状态过滤；
6. 先灰度运行双路对比，记录每条查询选择的策略与召回指标；
7. 用业务评测集决定是否上线，不以单个演示案例下结论。

## 十一、总结

HyDE 的关键不是“让模型先编一个答案”，而是借助生成模型把短问题转换成更像知识库文档的查询表示。正确的工程边界可以概括为一句话：**假设文档负责找路，真实文档负责作证。**

对于缺少标注、用户表达口语化的 RAG 系统，HyDE 是值得评测的候选方案；对于精确词项检索、极低延迟链路或无法隔离虚构内容的系统，它未必合适。使用 Spring AI 2.0.2 时，无需等待专用组件，只要组合 `ChatClient`、`VectorStoreRetriever` 与 `SearchRequest` 就能实现，但是否有效仍要由自己的语料和指标回答。

## 参考资料

- [Precise Zero-Shot Dense Retrieval without Relevance Labels（ACL 2023）](https://aclanthology.org/2023.acl-long.99/)
- [HyDE 作者官方源码](https://github.com/texttron/hyde)
- [Spring AI Vector Databases 与 VectorStoreRetriever](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Spring AI Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [Spring AI EmbeddingModel 2.0.2 API](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/embedding/EmbeddingModel.html)
- [Spring AI 官方版本状态](https://docs.spring.io/spring-ai/reference/spring-projects.html)
- [Spring AI 官方 Releases](https://github.com/spring-projects/spring-ai/releases)
