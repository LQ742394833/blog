---
title: Spring AI RAG 元数据增强入门：给切片补上关键词和上下文，再决定它怎样参与检索
description: 面向 Java 与 Spring Boot 初学者，讲清 Spring AI 关键词与摘要元数据增强、向量化边界、过滤治理和离线评测方法。
date: 2026-11-10
tags:
  - Spring AI
  - RAG
  - 元数据增强
  - 向量检索
  - Java
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI RAG 元数据增强入门：给切片补上关键词和上下文，再决定它怎样参与检索

RAG 入库时，文档通常会被切成几百个 Token 的小块。切片方便检索，却也可能丢掉标题、章节位置和前后文。Spring AI 提供 `KeywordMetadataEnricher` 与 `SummaryMetadataEnricher`，可以用模型为切片生成关键词和摘要。

但最容易误解的一点是：**把内容写进 metadata，不等于它会自动进入 embedding。** 元数据可以用于过滤、引用和治理；如果希望关键词或摘要改善向量召回，应显式设计向量化文本，并用自己的评测集证明有效。

> 版本说明：本文以 2026-11-10 官方标记为稳定版的 Spring AI 2.0.2 为代码基线。Spring AI 2.1 仍处于预览阶段，相关增强器的包名已发生迁移，升级时请以对应版本文档为准。

## 一、背景：切片之后丢了什么

假设原文结构如下：

```text
第三章 退款规则
  3.1 企业版退款窗口
  3.2 退款接口错误码
  3.3 跨境订单限制
```

切分后的某个片段可能只剩：

```text
申请必须在付款完成后的七个自然日内提交……
```

正文语义仍在，但“企业版”“退款窗口”等定位信息可能不在片段中。用户搜索“企业版退款期限”时，裸切片的召回效果就可能变差。与此同时，系统还需要保存租户、权限、文档版本和来源页码，保证检索正确且可追溯。

因此，一个可治理的 RAG 文档至少要区分四部分：

| 部分 | 例子 | 主要用途 |
| --- | --- | --- |
| 原始正文 | 切片的真实文本 | 回答依据与引用 |
| 确定性元数据 | `tenantId`、版本、来源、页码 | 过滤、权限和治理 |
| AI 生成元数据 | 关键词、当前段摘要、相邻段摘要 | 辅助理解、调试或构造检索文本 |
| 向量化文本 | 实际交给 Embedding 模型的字符串 | 决定向量语义 |

这四者可以关联，但不能混为一谈。

## 二、小白先理解两个增强器

### 1. KeywordMetadataEnricher

它使用 `ChatModel` 从文档正文提取指定数量的关键词，并在 Spring AI 2.0.2 中写入 `excerpt_keywords` 元数据。每个文档都会产生模型调用，因此关键词数量、批次规模、费用和失败处理都需要明确设计。

### 2. SummaryMetadataEnricher

它可以为当前、前一和后一片段生成摘要，对应元数据键为：

- `section_summary`
- `prev_section_summary`
- `next_section_summary`

相邻摘要依赖输入顺序。如果把不同源文档的切片混在同一个列表中处理，模型可能把 A 文档末尾与 B 文档开头误认成邻居。

## 三、适用场景与不适用场景

### 适合使用

- 切片较短，标题、章节或企业术语经常落在相邻片段中；
- 希望在检索结果页展示关键词、摘要和来源定位；
- 需要比较“裸正文向量”与“语义增强文本向量”的召回效果；
- 入库是离线任务，可以承担额外模型调用成本；
- 已有检索评测集，能够量化增强是否真正有效。

### 不适合使用

- 让模型生成 `tenantId`、权限、发布状态或文档版本；
- 把模型摘要当作原文事实，丢弃原始正文；
- 假设任意 VectorStore 都会自动把 metadata 拼进 embedding；
- 在线请求时临时为大量文档生成摘要，导致延迟和费用不可控；
- 没有保持同一源文档的切片顺序，却启用相邻摘要。

## 四、Spring AI 2.0.2 工程落地

建议把入库流程设计为：

```text
读取源文档
  -> 文本切分
  -> 写入可信业务元数据
  -> 按源文档顺序生成关键词与摘要
  -> 校验增强结果
  -> 构造向量化文本
  -> 写入 VectorStore
```

### 1. 配置元数据增强器

```java
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.model.transformer.KeywordMetadataEnricher;
import org.springframework.ai.model.transformer.SummaryMetadataEnricher;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.util.List;

/**
 * RAG 文档元数据增强配置。
 *
 * <p>负责创建关键词与相邻片段摘要增强器，供离线文档入库任务使用。
 * 核心协作对象为 ChatModel、文档切分器和向量库写入服务。</p>
 */
@Configuration
public class RagMetadataEnrichmentConfiguration {

    /**
     * 创建关键词增强器。
     *
     * @param chatModel 用于提取关键词的聊天模型
     * @return 每个切片提取五个关键词的增强器
     */
    @Bean
    public KeywordMetadataEnricher keywordMetadataEnricher(ChatModel chatModel) {
        return KeywordMetadataEnricher.builder(chatModel)
                .keywordCount(5)
                .build();
    }

    /**
     * 创建切片摘要增强器。
     *
     * @param chatModel 用于生成摘要的聊天模型
     * @return 同时生成前一、当前和后一片段摘要的增强器
     */
    @Bean
    public SummaryMetadataEnricher summaryMetadataEnricher(ChatModel chatModel) {
        return new SummaryMetadataEnricher(
                chatModel,
                List.of(
                        SummaryMetadataEnricher.SummaryType.PREVIOUS,
                        SummaryMetadataEnricher.SummaryType.CURRENT,
                        SummaryMetadataEnricher.SummaryType.NEXT));
    }
}
```

这里的 `5` 只是示例参数，不是通用答案。企业术语密度、切片长度和模型能力不同，应该通过评测确定。

### 2. 先写可信业务字段，再做 AI 增强

```java
/**
 * 增强同一源文档的有序切片。
 *
 * @param orderedChunks 已按原文顺序排列的切片
 * @param tenantId 当前租户标识，来自服务端可信上下文
 * @param documentVersion 文档业务版本
 * @return 包含可信字段、关键词与上下文摘要的切片
 */
public List<Document> enrich(List<Document> orderedChunks,
                             String tenantId,
                             String documentVersion) {
    orderedChunks.forEach(document -> {
        // MAIN：权限与版本字段必须来自可信业务系统，禁止交给模型推断。
        document.getMetadata().put("tenantId", tenantId);
        document.getMetadata().put("documentVersion", documentVersion);
    });

    List<Document> keywordDocuments = keywordMetadataEnricher.apply(orderedChunks);
    return summaryMetadataEnricher.apply(keywordDocuments);
}
```

增强失败时，应让该批次进入明确的失败状态并重试或人工处理。不要把一部分已增强、一部分未增强的数据静默写入同一索引，否则同一版本的检索行为会变得不可解释。

### 3. 明确构造向量化文本

Spring AI 官方向量库文档说明，写入时文档文本会被转换为向量，而 metadata 主要承载附加信息和过滤条件。默认批处理策略还可能使用 `MetadataMode.NONE`。因此，若决定让关键词与摘要参与向量化，应在应用层显式构造：

```java
/**
 * 构造用于向量化的语义文本。
 *
 * @param document 已完成元数据增强的文档
 * @return 包含关键词、当前段摘要和原始正文的向量化文本
 */
public String toEmbeddingText(Document document) {
    String keywords = (String) document.getMetadata().get("excerpt_keywords");
    String summary = (String) document.getMetadata().get("section_summary");

    // MAIN：原始正文始终保留为事实来源，AI 生成内容只能作为检索提示。
    return "关键词：" + keywords + "\n"
            + "本段摘要：" + summary + "\n"
            + "原始正文：" + document.getText();
}
```

这是一种应用设计，不是 Spring AI 自动完成的行为。真正写库时，还应保留稳定文档 ID、原始正文和来源定位，不能只保存生成后的组合字符串。

## 五、过滤元数据与语义增强不要混用

检索时，租户、权限、发布状态和版本应通过 metadata 过滤下推到向量库：

```java
SearchRequest request = SearchRequest.builder()
        .query(question)
        .topK(8)
        .filterExpression("tenantId == 'tenant-001' && documentVersion == 'v3'")
        .build();
```

生产代码中的租户值应来自认证上下文，并使用项目已有的过滤表达式构建能力处理类型和转义。不要把用户自由输入直接拼进过滤表达式。

关键词和摘要则属于概率性内容：它们可能遗漏、概括错误或随模型版本变化。它们可以帮助检索，但不能承担权限与数据隔离职责。

## 六、常见坑

### 1. 以为 metadata 自动参与 embedding

metadata 能否进入向量化取决于具体写入链路与 `MetadataMode` 等配置。必须检查实际送入 Embedding 模型的字符串，而不是只看数据库里有没有字段。

### 2. 把模型生成字段用于权限过滤

权限、租户和发布状态必须来自可信业务系统。模型输出不稳定，也无法作为授权依据。

### 3. 不分源文档生成相邻摘要

必须先按 `sourceId` 分组，再按页码或切片序号排序。跨文档相邻关系会制造错误上下文。

### 4. 每次重建都无条件重新生成

模型升级、提示词变化会使增强结果漂移。建议用 `原文哈希 + 模型标识 + 提示词版本` 作为缓存键，并将增强版本写入索引元数据。

### 5. 增强内容挤占正文

关键词和摘要过长，可能让向量过度代表模型概括，而不是原文。要限制长度，并通过消融实验验证。

### 6. 只看最终回答是否顺眼

模型可能凭自身知识答对。应单独评测检索阶段，确认必需证据是否真的被召回。

## 七、实践建议：用对照实验决定是否上线

至少准备两组索引：

- 基线组：只对原始切片正文向量化；
- 实验组：对“关键词 + 当前摘要 + 原始正文”向量化。

在相同查询集、Embedding 模型、Top-K 和过滤条件下，比较：

| 指标 | 关注点 |
| --- | --- |
| Recall@K | 必需证据是否进入候选集 |
| MRR / nDCG | 正确证据是否更靠前 |
| 无答案误召回率 | 增强文本是否制造了虚假相关性 |
| 权限泄漏数 | 过滤是否始终为零泄漏 |
| 入库模型调用量 | 增强成本是否可接受 |
| 索引体积与耗时 | 运维成本是否增长过快 |

还应记录增强模型、提示词版本和索引版本。只有实验组在核心查询类型上稳定提升，且无答案误召回、成本和权限边界可接受，才值得发布。

## 八、总结

Spring AI 的关键词与摘要增强器解决的是“为切片补充可用信息”，不是“一加 metadata，检索自然变好”。可靠的工程方案需要把边界拆清：

1. 原始正文是最终事实依据；
2. 租户、权限、版本等确定性字段来自可信业务系统；
3. AI 生成关键词与摘要只能作为辅助信息；
4. 希望增强内容参与 embedding 时，要显式构造向量化文本；
5. 用检索指标、无答案样本和权限测试证明收益；
6. 将模型、提示词和增强版本绑定到索引生命周期。

先知道每个字段由谁生成、在哪里使用，再决定是否让它参与检索，RAG 入库链路才会真正可解释、可评测、可治理。

## 参考资料

1. [Spring AI：版本状态](https://docs.spring.io/spring-ai/reference/spring-projects.html)
2. [Spring AI：ETL Pipeline](https://docs.spring.io/spring-ai/reference/api/etl-pipeline.html)
3. [Spring AI：Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
4. [Spring AI API：KeywordMetadataEnricher](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/model/transformer/KeywordMetadataEnricher.html)
5. [Spring AI API：SummaryMetadataEnricher](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/model/transformer/SummaryMetadataEnricher.html)
6. [Spring AI 2.1 Upgrade Notes](https://docs.spring.io/spring-ai/reference/2.1/upgrade-notes.html)
