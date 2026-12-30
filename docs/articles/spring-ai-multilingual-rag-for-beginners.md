---
title: Spring AI 多语言 RAG 入门：中文知识库遇到英文问题，别先假设向量模型都懂
description: 面向 Java 与 Spring Boot 初学者，讲清跨语言向量检索、查询翻译、双路召回与按语言分组评测的工程落地方法。
date: 2026-11-23
tags:
  - Spring AI
  - RAG
  - Embedding
  - 多语言检索
  - 向量数据库
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI 多语言 RAG 入门：中文知识库遇到英文问题，别先假设向量模型都懂

企业知识库大多以中文为主，但用户可能会输入英文产品名、错误码、中英混合短句，甚至完整英文问题。例如知识库写着“订单支付后 30 分钟内可以申请取消”，用户却问：

```text
Can I cancel a paid order?
```

关键词检索几乎没有字面交集。多语言 Embedding 可能直接把两句话映射到相近位置，也可能因为语言对、领域术语或模型能力不足而漏召回。

本文不推荐某个“万能模型”，而是解决一个可验证的工程问题：**怎样在 Spring AI 中判断跨语言检索是否可靠，并在直接检索、查询翻译和双路召回之间做选择。**

## 一、背景：多语言支持不等于业务可用

Spring AI 的 `EmbeddingModel` 负责把文本转换成向量，`VectorStore` 负责保存和检索向量。它们提供统一接口，但不会自动保证：

- 英文问题一定能召回中文文档；
- 自动翻译一定保留产品名、否定词和数字；
- 公共榜单高分一定适合企业内部语料；
- 两个维度相同的 Embedding 模型可以混用。

跨语言效果主要由 Embedding 模型的训练方式、目标语言、领域语料和检索任务决定。框架让调用方式统一，业务评测才决定方案能否上线。

## 二、小白先理解三个核心概念

### 1. 同语言语义检索

中文问题检索中文文档，或者英文问题检索英文文档。两边语言一致，通常是最容易建立的基线。

### 2. 跨语言语义检索

不翻译问题，直接用英文查询中文文档。支持跨语言对齐的 Embedding 模型会尝试把语义相近的不同语言文本放进相近的向量区域。

### 3. 查询翻译检索

先把英文问题翻译成中文，再对中文知识库检索。它复用了单语言索引，但新增了翻译延迟、费用和语义偏移风险。

还有一条必须守住的底线：**文档向量与查询向量必须来自兼容的同一向量空间。** 用模型 A 建索引、再用模型 B 生成查询向量，即使维度碰巧相同，也不代表向量之间可以比较。

## 三、四种方案怎样选择

| 方案 | 优点 | 主要风险 | 适合场景 |
| --- | --- | --- | --- |
| 多语言模型直接检索 | 链路短，没有翻译请求 | 特定语言对或领域可能效果不足 | 目标语言明确，离线评测已达标 |
| 查询翻译后检索 | 可复用成熟的中文索引 | 翻译可能改变术语、否定和数字 | 直接跨语言检索明显不足 |
| 原查询与译文双路召回 | 兼顾原始专有名词和中文语义 | 成本、去重与融合更复杂 | 高价值知识库，评测证明有稳定增益 |
| 按语言分索引 | 语言治理和发布边界清晰 | 文档同步、路由和跨语言查询更复杂 | 各语言文档独立维护 |

如果只有中文用户和中文文档，不要为了“将来可能国际化”提前增加翻译链路。法律、医疗或高风险操作场景，也不应让未经验证的自动翻译成为唯一证据通道。

## 四、工程落地：先建立直接检索基线

以下示例使用 Spring AI 2.0.2 的稳定 API。服务分别执行原问题和已经完成术语保护的译文检索，故意不把翻译藏进检索方法中。

```java
/**
 * 多语言知识库检索服务。
 *
 * <p>用于对比原始查询与翻译查询的召回结果，核心协作对象是 Spring AI 向量检索器。</p>
 */
@Service
public class MultilingualRetrievalService {

    private final VectorStoreRetriever vectorStoreRetriever;

    public MultilingualRetrievalService(VectorStoreRetriever vectorStoreRetriever) {
        this.vectorStoreRetriever = vectorStoreRetriever;
    }

    /**
     * 使用用户原始问题直接检索，建立跨语言召回基线。
     *
     * @param question 用户原始问题
     * @return 最相近的知识库文档
     */
    public List<Document> retrieveDirectly(String question) {
        // MAIN：保留原始语言，不让翻译步骤掩盖模型真实的跨语言能力。
        return vectorStoreRetriever.similaritySearch(SearchRequest.builder()
                .query(question)
                .topK(10)
                .build());
    }

    /**
     * 使用经过术语保护和质量验证的中文译文检索。
     *
     * @param translatedQuestion 翻译后的中文问题
     * @return 最相近的知识库文档
     */
    public List<Document> retrieveTranslated(String translatedQuestion) {
        return vectorStoreRetriever.similaritySearch(SearchRequest.builder()
                .query(translatedQuestion)
                .topK(10)
                .build());
    }
}
```

生产环境中的翻译应当是独立、可观测、可评测的步骤，并保存：

- 用户原问题与译文；
- 翻译模型及版本；
- 术语表版本；
- 检索使用的 Embedding 模型与索引版本；
- 最终命中的文档标识与排序。

这样出现漏召回时，才能区分是翻译失真、Embedding 能力不足，还是索引发布错误。

## 五、双路召回不是简单拼接

直接检索能保留 `SKU-8842`、类名和英文缩写，译文检索更容易匹配中文业务表达。双路召回可以同时获得两组候选，但不能把列表直接连接后交给模型。

建议按以下顺序处理：

1. 原问题和译文使用同一知识库版本与相同权限过滤条件；
2. 分别召回固定数量的候选；
3. 使用稳定文档 ID 去重；
4. 采用 RRF 等不依赖两路原始分数可比性的方式融合排序；
5. 只把经过权限校验的真实文档交给生成模型；
6. 在评测证明确有增益后再启用双路方案。

不要直接比较两路相似度分数。查询文本不同会改变分数分布，`0.82` 和 `0.79` 未必能跨查询公平比较。

## 六、怎样建立多语言评测集

只看最终回答是否流畅，会被模型自身知识误导。检索评测应直接检查预期文档有没有进入 Top-K。

每条样本至少记录：

```java
/**
 * 多语言检索评测样本。
 *
 * @param queryLanguage 查询语言
 * @param documentLanguage 目标文档语言
 * @param question 评测问题
 * @param expectedDocumentIds 预期命中的文档标识集合
 */
public record MultilingualRetrievalCase(
        String queryLanguage,
        String documentLanguage,
        String question,
        Set<String> expectedDocumentIds) {
}
```

评测集应覆盖：

- 中文问题检索中文文档；
- 英文问题检索中文文档；
- 中文问题检索英文文档；
- 中英混输、产品名、缩写和错误码；
- 包含否定、时间、金额和数量的问题；
- 知识库中没有答案的问题。

对直接检索、翻译检索和双路召回分别计算 `Recall@K`、MRR、nDCG，并按 `queryLanguage -> documentLanguage` 分组展示。不要只看一个混合平均值，否则大量表现良好的中文样本会掩盖英文到中文方向完全失效。

## 七、模型与索引治理

供应商文档中的“支持多语言”和 MMTEB 总分适合筛选候选模型，不是上线验收结论。正式切换 Embedding 模型时，应当：

1. 新建索引版本，不覆盖现有索引；
2. 用新模型重新嵌入全部目标文档；
3. 记录模型标识、维度、输入类型和索引版本；
4. 在相同评测集上对比旧索引与新索引；
5. 灰度切换查询流量，保留快速回滚能力；
6. 切换稳定后再按数据保留策略清理旧索引。

部分供应商会区分查询与文档输入类型，例如 `query` / `document` 或 `search_query` / `search_document`。这不是两个模型混用，而是同一模型定义的配对编码方式，应严格遵循对应官方文档。

## 八、常见坑

### 1. 看到 multilingual 就直接上线

语言覆盖声明只能说明“可以进入候选名单”。目标语言对、企业术语和长短文本分布仍需真实样本验证。

### 2. 索引和查询使用不同模型

维度不同通常会直接报错，维度相同却来自不同空间更危险，因为系统可能正常返回毫无意义的排序。

### 3. 查询与文档输入类型配置错误

如果供应商区分 query/document 输入类型，两侧都使用默认类型可能降低检索质量。应把参数配置纳入索引版本记录。

### 4. 翻译后丢弃原问题

产品名、错误码、Java 类名和英文缩写可能被翻译器改写。应保留原文；是否使用双路召回由评测决定。

### 5. 把语言过滤当权限过滤

`language == "zh"` 只能限定语料语言。租户、角色、文档密级和数据范围仍需独立的服务端权限条件。

### 6. 换模型却不重建索引

Embedding 空间变化后，旧文档向量不能继续与新查询向量比较。应建立新索引并重新嵌入。

### 7. 只看答案，不看召回

生成模型可能绕过文档，凭参数知识写出看似正确的答案。检索阶段必须独立检查预期证据是否进入候选集。

## 九、实践建议

1. 先用单一多语言模型做直接检索，建立最短链路基线；
2. 按语言方向拆分评测指标，不使用一个总平均值掩盖问题；
3. 直接检索不达标时，再对比查询翻译，不要默认翻译一定更好；
4. 为产品名、缩写、错误码和否定表达建立专门测试集；
5. 原问题、译文、模型版本、索引版本和召回结果都要可追溯；
6. 翻译和双路召回带来的延迟、费用必须纳入发布门槛；
7. 供应商型号和语言支持会变化，上线前再次核对官方文档；
8. 多语言检索仍需执行租户和文档权限过滤，不能依赖模型自觉。

## 十、总结

多语言 RAG 的关键不是找到一个写着“支持 100 多种语言”的模型，而是证明它能处理你的语言方向和业务语料：

- Spring AI 提供 Embedding 与向量检索抽象，不替业务承诺跨语言质量；
- 查询与文档必须位于兼容的同一向量空间；
- 直接检索、查询翻译和双路召回都应使用同一套业务评测集比较；
- 指标必须按语言方向拆分，并直接检查真实证据是否进入 Top-K；
- 更换 Embedding 模型意味着新建索引、重新嵌入、灰度验证和可回滚切换。

先用数据回答“英文问题能不能找到中文证据”，再决定是否增加翻译和融合链路。**多语言是一项需要验收的检索能力，不是一条可以直接相信的模型标签。**

## 参考资料

- [Spring AI Reference：Embeddings Model API](https://docs.spring.io/spring-ai/reference/api/embeddings.html)
- [Spring AI Reference：Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Spring AI API：EmbeddingModel](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/embedding/EmbeddingModel.html)
- [Cohere 官方文档：Embeddings](https://docs.cohere.com/v2/docs/embeddings)
- [Voyage AI 官方文档：Text Embeddings](https://docs.voyageai.com/docs/embeddings)
- [MMTEB：ICLR 2025 论文页](https://proceedings.iclr.cc/paper_files/paper/2025/hash/fc0e3f908a2116ba529ad0a1530a3675-Abstract-Conference.html)
- [MTEB 官方文档：Available Benchmarks](https://docs.mteb.org/overview/available_benchmarks/)
- [MTEB 原始论文](https://arxiv.org/abs/2210.07316)
