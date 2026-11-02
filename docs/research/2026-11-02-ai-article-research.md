# Spring AI HyDE 检索：一手资料调研

> 调研日期：2026-11-02
>
> 面向读者：具备 Java / Spring Boot 基础、刚接触 RAG 工程实践的开发者
>
> 推荐文章主题：《Spring AI HyDE 检索入门：先生成一份“假文档”，再去真实知识库找答案》
>
> 调研范围：HyDE 原始论文与作者源码、Spring AI 2.0.2 稳定版 Embedding / VectorStore API、Spring AI 2.1.0-RC1 预览状态

## 一、选题结论

近期文章已经覆盖 RAG 索引版本治理、父子分块、查询改写与多查询扩展、Agentic RAG、引用溯源和评测门禁，但尚未介绍 **Hypothetical Document Embeddings（HyDE，假设文档嵌入）**。HyDE 适合作为新的独立主题，因为它解决的是另一类召回问题：用户问题往往很短、很口语，而知识库文档是完整陈述，两者在向量空间中的表达形态可能不一致。

HyDE 的核心流程是：先让生成模型根据查询写出一段“看起来像相关文档”的假设文本，再对这段文本做向量化，用它检索真实语料，而不是把模型生成的文本当成事实答案。原始论文明确提醒，假设文档并不真实，可能包含错误细节；最终依据必须来自召回到的真实文档。[HyDE 原始论文（ACL Anthology）](https://aclanthology.org/2023.acl-long.99/)

这个主题适合 Java / Spring Boot 初学者：实现只需组合 Spring AI 已有的 `ChatModel` / `ChatClient`、`EmbeddingModel` 与 `VectorStoreRetriever`，不要求采用 Spring AI 2.1 的预览 API。[Spring AI EmbeddingModel 2.0.2 API](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/embedding/EmbeddingModel.html) [Spring AI Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)

## 二、来源事实

### 2.1 HyDE 到底做了什么

原始论文把 HyDE 定义为一种不依赖相关性标注的零样本稠密检索方法。给定查询后，它先用遵循指令的生成模型产生假设文档，再用无监督对比学习得到的编码器将该文档编码成向量，最后在语料向量空间中寻找邻近的真实文档。[HyDE 原始论文摘要与正文](https://aclanthology.org/2023.acl-long.99/)

作者公开源码的说明与论文一致：先生成 fictional document，再用 Contriever 编码并检索；官方仓库提供了论文实验与演示 Notebook。[HyDE 作者官方源码](https://github.com/texttron/hyde)

论文的目标场景是 **fully zero-shot dense retrieval**：没有可用于训练检索器的大规模查询—相关文档标注。论文报告 HyDE 在多种任务和语言上优于其无监督 Contriever 基线，并达到可与部分有监督稠密检索器比较的结果；这些是论文实验结论，不应外推成“任何企业知识库都必然提升”。[HyDE 原始论文](https://aclanthology.org/2023.acl-long.99/)

### 2.2 “假设文档”允许虚构，但不能直接进入答案

论文明确说明，生成的假设文档是 unreal，并且 may contain false details。其设计假设是：文档编码器的稠密瓶颈可以保留与相关性有关的模式，并削弱部分错误细节，然后用该向量定位真实文档。[HyDE 原始论文摘要](https://arxiv.org/abs/2212.10496)

因此，工程上必须把两个阶段严格分开：

1. 假设文档只用于构造检索查询；
2. 最终回答只使用真实知识库召回结果作为上下文；
3. 若没有召回到足够可信的真实证据，应返回“证据不足”，不能把假设文档补进答案。

后两点是基于论文风险边界作出的工程推导，不是 Spring AI 自动提供的保证。

### 2.3 Spring AI 稳定 API 足以实现

Spring AI 2.0.2 的 `EmbeddingModel` 是通用嵌入模型接口，并自 1.0.0 起存在；它可以把文本或文档转换为嵌入结果。[EmbeddingModel 2.0.2 Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/embedding/EmbeddingModel.html)

Spring AI 的 `VectorStoreRetriever` 是只读检索接口，核心方法为 `similaritySearch(SearchRequest)`；`VectorStore` 在其基础上增加写入和删除能力。只做在线召回的 HyDE 服务应优先依赖只读接口，以缩小权限面。[Spring AI Vector Databases：API Overview](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)

`SearchRequest` 支持 `query`、`topK`、`similarityThreshold` 与元数据 `filterExpression`。因此，最小实现可以把生成的假设文档放进 `query`，并继续使用租户、知识库版本、文档状态等过滤条件。[Spring AI Vector Databases：SearchRequest Builder](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)

Spring AI 各 `VectorStore` 通常会在 `similaritySearch` 内部用配置的 `EmbeddingModel` 对 `query` 做嵌入。例如官方 Chroma 实现从 `SearchRequest` 取出查询文本，调用 `embeddingModel.embed(query)`，再执行向量库查询。[Spring AI ChromaVectorStore 官方源码](https://github.com/spring-projects/spring-ai/blob/main/vector-stores/spring-ai-chroma-store/src/main/java/org/springframework/ai/chroma/vectorstore/ChromaVectorStore.java)

这意味着一般业务代码不必先显式调用 `EmbeddingModel` 再传向量；将假设文档作为 `SearchRequest.query` 交给 `VectorStoreRetriever` 即可。若未来采用“直接按预计算向量查询”的 2.1 新能力，必须单独核对目标向量库支持情况，因为 Spring AI 2.1.0-RC1 仍是预览版。[Spring AI 官方版本列表](https://docs.spring.io/spring-ai/reference/spring-projects.html) [Spring AI v2.1.0-RC1 Release](https://github.com/spring-projects/spring-ai/releases/tag/v2.1.0-RC1)

## 三、版本状态与不确定性

截至 2026-11-02，Spring 官方版本页将 **2.0.2** 标为 Stable，将 **2.1.0-RC1** 标为 Preview；GitHub Releases 同样把 2.0.2 标为 Latest、把 2.1.0-RC1 标为 Pre-release。[Spring AI 官方版本列表](https://docs.spring.io/spring-ai/reference/spring-projects.html) [Spring AI Releases](https://github.com/spring-projects/spring-ai/releases)

建议正式文章以 2.0.2 稳定接口为基线：`ChatClient` 或 `ChatModel` 生成假设文档，`VectorStoreRetriever.similaritySearch(SearchRequest)` 执行检索。不要为了展示新 API 强行依赖 2.1 的 query-embedding search；若提及，只能放在版本提示中。

HyDE 不是 Spring AI 内置的统一 `HydeRetriever`。本次核对的官方 Spring AI 文档与 2.0.2 API 提供的是可组合基础能力，而不是开箱即用的 HyDE 组件。因此文章中的服务类、Prompt 和融合策略必须明确标注为“项目侧实现”，不能写成框架自带功能。[Spring AI Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html) [Spring AI RAG](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)

HyDE 原始实验使用 InstructGPT 与 Contriever。将其替换为任意聊天模型和任意商用嵌入模型，是常见工程迁移，但效果不由原论文直接保证，必须使用本项目语料做离线评测。[HyDE 作者官方源码](https://github.com/texttron/hyde) [HyDE 原始论文](https://aclanthology.org/2023.acl-long.99/)

## 四、适用场景与不适用场景

### 4.1 适用场景

- 用户查询短、口语化，而知识库文档使用完整、正式的领域语言；
- 新领域缺少查询—文档相关性标注，暂时无法训练或微调专用检索器；
- 直接向量检索召回率不足，且允许为每次检索多付出一次生成模型调用；
- 知识库文档具有较强叙述性，例如故障手册、制度条款、技术说明和问答知识。

这些是根据 HyDE 的零样本检索目标与处理流程作出的工程归纳。[HyDE 原始论文](https://aclanthology.org/2023.acl-long.99/)

### 4.2 不适用或应谨慎使用的场景

- 精确编号、订单号、错误码、类名等关键词检索占主导：BM25、倒排索引或混合检索通常更直接；
- 对延迟和成本极敏感：HyDE 在检索前增加一次模型生成；
- 查询已经是一段与语料同分布的完整文档，额外生成可能反而引入偏移；
- 高风险事实问答却没有严格的真实文档隔离：假设文档中的虚构细节可能污染最终回答；
- 已有高质量相关性标注与成熟检索器：应先比较有监督检索、重排和混合检索，不应默认 HyDE 更优。

## 五、建议的工程落地主线

### 5.1 最小链路

```text
用户问题
  -> 生成“可能出现在知识库中的相关文档片段”
  -> 仅把假设文档作为向量检索 query
  -> 从真实 VectorStore 召回文档
  -> 真实文档经过阈值、租户和版本过滤
  -> 用“用户原问题 + 真实文档”生成最终答案
```

最终回答阶段不要携带假设文档。它是检索中间产物，不是证据。

### 5.2 Java / Spring AI 伪代码边界

下面代码只表达稳定 API 的组合方式，类名与 Prompt 属于项目侧实现：

```java
/**
 * HyDE 检索服务，负责生成假设文档并从真实知识库召回证据。
 * 假设文档只参与检索，不允许直接作为最终回答依据。
 */
public class HydeRetrievalService {

    private final ChatClient chatClient;
    private final VectorStoreRetriever vectorStoreRetriever;

    /**
     * 根据用户问题生成检索桥梁并召回真实文档。
     *
     * @param question 用户原始问题
     * @param tenantId 当前租户标识
     * @return 从真实知识库召回的文档
     */
    public List<Document> retrieve(String question, String tenantId) {
        // MAIN 假设文档只负责靠近语料表达，不承担事实回答职责。
        String hypotheticalDocument = chatClient.prompt()
                .system("请写一段可能出现在企业技术知识库中的相关文档。不要回答用户，只生成用于检索的文档片段。")
                .user(question)
                .call()
                .content();

        return vectorStoreRetriever.similaritySearch(SearchRequest.builder()
                .query(hypotheticalDocument)
                .topK(10)
                .similarityThreshold(0.7)
                .filterExpression("tenantId == '" + tenantId + "' && status == 'PUBLISHED'")
                .build());
    }
}
```

`VectorStoreRetriever`、`SearchRequest.query/topK/similarityThreshold/filterExpression` 都可在 Spring AI 2.0.2 稳定文档中核对。[Spring AI Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)

正式文章需要提醒：示例中的过滤表达式不能直接拼接不可信输入；租户和状态应来自可信业务上下文，并按项目现有方式构造过滤条件。这是业务安全约束，不是 HyDE 本身的能力。

### 5.3 推荐基线与评测方式

至少比较三组：

1. 原始问题直接向量检索；
2. 仅用 HyDE 假设文档检索；
3. 原始问题与 HyDE 各检索一路，再按文档 ID 去重或重排。

评测应使用人工标注的查询—相关文档集合，关注 Recall@K、MRR 或 nDCG，同时记录每次额外生成的延迟与 Token 成本。原始论文使用多数据集检索指标验证方法，但企业项目仍需基于自己的语料重新评测。[HyDE 原始论文实验部分](https://aclanthology.org/2023.acl-long.99/)

## 六、常见坑

1. **把假设文档当答案。** 论文明确允许它包含虚构细节；只能把它用作检索桥梁。
2. **没有直接检索基线。** 若不与原始问题检索比较，就无法证明额外一次模型调用有价值。
3. **只看最终回答，不看召回。** HyDE 首先是检索方法，应先测相关文档是否进入 Top K。
4. **忽略嵌入模型一致性。** 索引文档和在线查询必须位于兼容的向量空间；更换嵌入模型通常需要重建索引。
5. **丢失租户与版本过滤。** HyDE 只改变查询文本，不应绕过原有元数据隔离条件。
6. **把论文结论写成普遍保证。** 论文证明的是特定模型、数据集与实验设置；换成企业语料后结果可能下降。
7. **追逐 2.1 预览 API。** 本主题使用 2.0.2 稳定接口即可完成，预计算向量查询不是必要条件。

## 七、建议文章结构

1. 用“用户只说一句口语，知识库却是正式长文”解释查询—文档表达鸿沟；
2. 用小白可理解的流程图区分“假设文档”和“真实证据”；
3. 对照直接检索、查询改写、多查询扩展和 HyDE 的差异；
4. 使用 Spring AI 2.0.2 稳定 API 实现最小链路；
5. 增加租户、知识库版本、发布状态过滤；
6. 设计直接检索 / HyDE / 双路融合三组离线评测；
7. 强调幻觉隔离、延迟成本与失败降级边界；
8. 总结“HyDE 改善的是查询表示，不是凭空创造事实”。

## 八、主要参考资料

以下均为原始论文、作者官方源码或框架官方资料：

1. [Gao 等：Precise Zero-Shot Dense Retrieval without Relevance Labels（ACL 2023）](https://aclanthology.org/2023.acl-long.99/)
2. [HyDE 论文 arXiv 页面](https://arxiv.org/abs/2212.10496)
3. [HyDE 作者官方源码仓库](https://github.com/texttron/hyde)
4. [Spring AI 2.0.2：EmbeddingModel API](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/embedding/EmbeddingModel.html)
5. [Spring AI：Vector Databases / VectorStoreRetriever / SearchRequest](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
6. [Spring AI：Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
7. [Spring AI 官方源码：ChromaVectorStore](https://github.com/spring-projects/spring-ai/blob/main/vector-stores/spring-ai-chroma-store/src/main/java/org/springframework/ai/chroma/vectorstore/ChromaVectorStore.java)
8. [Spring AI 官方版本状态](https://docs.spring.io/spring-ai/reference/spring-projects.html)
9. [Spring AI 官方 Releases](https://github.com/spring-projects/spring-ai/releases)

## 九、最终判断

该主题与近期文章重复度低，具备明确的一手论文依据，也能使用 Spring AI 2.0.2 稳定 API 给出可运行的 Java 工程方案。正式写作时应把“假设文档可能虚构”和“必须以真实召回文档为证据”放在主线位置，并将效果表述为需要离线评测验证的候选优化，而不是必然提升召回率的通用结论。
