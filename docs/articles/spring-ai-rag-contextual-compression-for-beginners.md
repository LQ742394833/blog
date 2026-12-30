---
title: Spring AI RAG 上下文压缩入门：召回 20 段，不等于全都塞给模型
description: 面向 Java 与 Spring Boot 初学者，讲清 RAG 后检索上下文压缩与重排、会话压缩的区别，并基于 Spring AI 2.0.2 给出保留证据来源的工程实现。
date: 2026-11-06
tags:
  - Spring AI
  - RAG
  - 上下文压缩
  - DocumentPostProcessor
  - Java
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI RAG 上下文压缩入门：召回 20 段，不等于全都塞给模型

做 RAG 时，很多团队会先把 `topK` 从 5 调到 10，再调到 20，希望“多找一些，答案就更完整”。召回率可能提高了，生成模型却要同时阅读更多导航文字、页眉页脚、重复定义和无关段落。结果往往是 Token 成本增加、回答变慢，关键证据反而被淹没。

上下文压缩解决的不是“少查几篇”，而是：**候选文档已经召回之后，只保留与当前问题直接相关的原文片段，再交给生成模型。**

本文以 Spring AI 2.0.2 稳定版为基线。Spring AI 提供 `DocumentPostProcessor` 后检索扩展点，但没有替业务自动完成一套通用的 LLM 文档压缩器。示例中的压缩提示词、阈值和评测门槛都需要用自己的数据验证。

## 一、背景：Top-K 越大，为什么回答不一定越好

假设用户询问：

```text
订单支付超时后，冻结的优惠券什么时候释放？
```

检索器返回了 20 个候选块，其中真正有用的内容可能只有几句话：支付超时的判定条件、优惠券解冻的触发事件、异步任务的最长处理时间，以及人工补偿的例外条件。

其余内容可能是接口字段表、页面导航、其他订单状态和重复的通用说明。如果把 20 个完整块全部放进提示词，会带来三个问题：

1. **输入成本增加**：生成模型按完整上下文处理 Token；
2. **噪声增加**：相似但不适用的规则可能干扰回答；
3. **位置偏差**：长上下文中的关键证据不一定总能被模型稳定利用。

因此，RAG 需要区分“扩大候选集”和“扩大最终上下文”。前者有助于减少漏召回，后者却必须受证据密度和 Token 预算约束。

## 二、小白先分清四个概念

| 能力 | 处理对象 | 主要动作 | 解决的问题 |
| --- | --- | --- | --- |
| 查询改写 | 用户问题 | 改写检索表达 | 用户问法与知识库表达不一致 |
| 重排 | 候选文档列表 | 调整顺序或删掉整块 | 初次召回排序不够准 |
| RAG 上下文压缩 | 问题与候选块内容 | 保留块内相关原文 | 单个候选块内部噪声太多 |
| 会话压缩 | 历史消息 | 汇总或裁剪历史轮次 | 多轮对话持续变长 |

上下文压缩位于：

```text
用户问题 -> 查询转换 -> 文档检索 -> 权限与版本过滤
         -> 重排 -> 上下文压缩 -> 组装提示词 -> 生成回答
```

它不是压缩向量维度，不会缩小向量数据库，也不是把聊天记录做摘要。

### 为什么优先“抽取”，而不是“总结”

总结会重新组织语言，可能改写数字、否定词、时间范围和例外条件。对刚开始落地的团队，更稳妥的方式是让压缩模型**抽取能够直接支持回答的原文句子**，而不是自由生成一份摘要。

即便采用原文抽取，也不能假设模型一定不会漏证据。原始文档 ID、页码、来源地址和权限标签仍需保留，方便引用、复核和回放。

## 三、适用场景与不适用场景

### 适合使用

- 候选块较长，包含导航、模板和重复说明；
- 为提高召回率，需要先取较大的候选窗口；
- 生成模型输入成本较高，或上下文窗口有限；
- 已有离线问答集，可以验证关键证据是否被保留；
- 需要保留来源定位和引用链路。

### 暂不适合

- 文档块已经短而密集，继续压缩收益很小；
- 端到端延迟预算极严，而压缩依赖额外远程模型调用；
- 法律条款、财务数字、代码等内容无法容忍遗漏或改写；
- 没有评测集，无法判断压缩是否删掉了关键证据；
- 当前主要问题是召回不到正确文档，而不是文档内部噪声。

如果检索阶段根本没找到正确证据，压缩器无法“压”出不存在的答案。

## 四、Spring AI 的工程扩展点

Spring AI 的 Modular RAG 把流程划分为检索前、检索、检索后和生成阶段。`DocumentPostProcessor` 位于检索后阶段，其核心方法接收当前 `Query` 与候选 `Document` 列表，返回处理后的文档列表：

```java
List<Document> process(Query query, List<Document> documents);
```

它适合承载重排、去重、过滤和内容压缩等逻辑。本文实现一个证据抽取式处理器：确定性权限过滤必须已经完成；对较长候选块提取相关原文；没有证据的块直接移除；输出仍然是 `Document` 并保留证据身份；压缩失败显式抛出，不在处理器内部静默回退原文。

## 五、代码示例：保留证据身份的压缩器

下面的 DTO 使用结构化输出约束结果。`supported` 表示候选块是否包含直接证据，`keptSegments` 只允许返回逐字抽取的原文片段。

```java
import java.util.List;

/**
 * 文档证据抽取结果。
 *
 * @param supported 当前文档是否包含可直接支持回答的证据
 * @param keptSegments 从原文逐字抽取的证据片段
 */
public record EvidenceExtraction(
        boolean supported,
        List<String> keptSegments
) {
}
```

核心处理器直接实现 `DocumentPostProcessor`。为了突出主流程，示例没有把简单逻辑拆成多个一次性辅助方法。

```java
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.document.Document;
import org.springframework.ai.rag.Query;
import org.springframework.ai.rag.postretrieval.document.DocumentPostProcessor;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * 面向 RAG 的证据抽取式上下文压缩器。
 *
 * <p>适用于候选文档已完成租户、权限与索引版本过滤之后，
 * 根据当前问题提取可直接支持回答的原文片段，并保留来源元数据。</p>
 */
public class EvidenceCompressionPostProcessor implements DocumentPostProcessor {

    private static final int MIN_COMPRESSION_LENGTH = 800;

    private final ChatClient compressionChatClient;

    /**
     * 创建上下文压缩器。
     *
     * @param compressionChatClient 专用于证据抽取的低温 ChatClient
     */
    public EvidenceCompressionPostProcessor(ChatClient compressionChatClient) {
        this.compressionChatClient = compressionChatClient;
    }

    /**
     * 按当前问题压缩候选文档。
     *
     * @param query 当前 RAG 查询
     * @param documents 已完成权限过滤的候选文档
     * @return 仅包含相关证据、同时保留来源身份的文档列表
     */
    @Override
    public List<Document> process(Query query, List<Document> documents) {
        List<Document> compressedDocuments = new ArrayList<>();

        for (Document document : documents) {
            // MAIN 短文档本身证据密度通常较高，避免额外模型调用。
            if (document.getText().length() <= MIN_COMPRESSION_LENGTH) {
                compressedDocuments.add(document);
                continue;
            }

            EvidenceExtraction extraction = compressionChatClient.prompt()
                    .system("""
                            你是 RAG 证据抽取器。
                            只能逐字抽取能够直接支持回答的原文片段，不得改写、总结或补充事实。
                            若文档不包含直接证据，supported 必须为 false，keptSegments 必须为空。
                            """)
                    .user(userSpec -> userSpec.text("""
                                    用户问题：
                                    {question}

                                    候选文档：
                                    {document}
                                    """)
                            .param("question", query.text())
                            .param("document", document.getText()))
                    .call()
                    .entity(EvidenceExtraction.class);

            if (!extraction.supported()) {
                continue;
            }

            Map<String, Object> metadata = new HashMap<>(document.getMetadata());
            metadata.put("sourceDocumentId", document.getId());
            metadata.put("compressed", true);
            metadata.put("compressionVersion", "evidence-extraction-v1");

            // MAIN 压缩结果仍以原始文档 ID 和元数据关联真实证据来源。
            compressedDocuments.add(Document.builder()
                    .id(document.getId())
                    .text(String.join("\n", extraction.keptSegments()))
                    .metadata(metadata)
                    .score(document.getScore())
                    .build());
        }

        return compressedDocuments;
    }
}
```

> 示例侧重说明结构，不代表通用生产参数。`800` 字符只是演示阈值，真实项目应使用模型对应的 Token 计数和离线评测结果。结构化输出能约束 JSON 形状，但不能证明抽取内容一定正确。

## 六、接入 RetrievalAugmentationAdvisor

将处理器配置到 `RetrievalAugmentationAdvisor` 的后检索阶段：

```java
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.rag.advisor.RetrievalAugmentationAdvisor;
import org.springframework.ai.rag.retrieval.search.VectorStoreDocumentRetriever;

/**
 * 创建带证据压缩能力的 RAG ChatClient。
 *
 * @param chatClientBuilder 生成回答使用的客户端构建器
 * @param compressionPostProcessor 证据抽取式文档处理器
 * @return 已配置 RAG Advisor 的 ChatClient
 */
public ChatClient ragChatClient(
        ChatClient.Builder chatClientBuilder,
        EvidenceCompressionPostProcessor compressionPostProcessor) {
    VectorStoreDocumentRetriever retriever = VectorStoreDocumentRetriever.builder()
            .vectorStore(vectorStore)
            .similarityThreshold(0.72)
            .topK(16)
            .build();

    RetrievalAugmentationAdvisor advisor = RetrievalAugmentationAdvisor.builder()
            .documentRetriever(retriever)
            .documentPostProcessors(compressionPostProcessor)
            .build();

    return chatClientBuilder
            .defaultAdvisors(advisor)
            .build();
}
```

这里的 `topK(16)` 和 `similarityThreshold(0.72)` 只是展示候选窗口与阈值所在位置，不是推荐默认值。不同 Embedding 模型、向量库和距离函数的分数含义可能不同，必须通过自己的检索评测确定。

### 正确的权限顺序

压缩模型不能替代访问控制。正确顺序应是：

```text
向量库按 tenantId、权限标签、索引版本过滤
  -> 应用层再次校验候选文档权限
  -> 上下文压缩
  -> 生成回答
```

如果先压缩再鉴权，不该访问的正文已经发送给压缩模型，后续再删除结果也无法撤销数据暴露。

## 七、不要只看“Token 少了多少”

压缩率很高，可能只是删掉了最重要的限定条件。上线前至少同时观察：

| 指标 | 说明 |
| --- | --- |
| 证据保留率 | 标注的关键证据经过压缩后还剩多少 |
| 引用正确率 | 回答引用是否能定位并支持对应结论 |
| 回答正确率 | 最终答案是否正确、完整且没有越过证据 |
| 输入 Token | 生成模型实际接收的上下文规模 |
| 端到端时延 | 检索、压缩与生成的总耗时 |
| 总成本 | 压缩调用成本加生成调用成本 |

建议使用同一批问题做 A/B 对比：

```text
A 组：检索 -> 重排 -> 完整候选块 -> 生成
B 组：检索 -> 重排 -> 证据压缩 -> 生成
```

只有当 B 组在证据保留率和答案质量不下降的前提下，确实改善 Token、时延或总成本，压缩才有上线价值。

## 八、常见坑

### 1. 把压缩写成自由摘要

自由摘要可能把“不得退款”改成“可以申请退款”，也可能丢掉“工作日”“仅限首次”等条件。优先抽取原文，并保留回到完整文档的定位信息。

### 2. 压缩后只返回字符串

裸字符串会丢失文档 ID、页码、权限标签和索引版本。最终回答即使看起来有依据，也无法审计、删除或回放。

### 3. 每个候选块串行调用一次强模型

20 个候选块意味着额外 20 次串行请求，延迟和成本可能比节省的生成 Token 更高。可以按 Token 预算批处理、限制并发，或只压缩超过阈值的长块，但每种方案都要保证输入与输出的文档 ID 一一对应。

### 4. 在处理器里吞掉异常并回退原文

静默回退会让线上指标混合“已压缩”和“未压缩”两种路径，故障难以发现。压缩失败应显式暴露，由调用方根据明确业务策略决定失败请求、重试或跳过压缩。

### 5. 把论文结果当作业务承诺

LongLLMLingua 等研究说明长上下文压缩具有价值，但论文中的压缩比例、成本和效果来自特定模型与数据集。它们不能直接变成生产 SLA。

### 6. 认为结构化输出等于事实正确

DTO 只能约束字段和类型，不能保证片段真的逐字来自原文。生产实现应校验每个 `keptSegment` 都能在输入文档中精确匹配；不匹配应作为压缩失败处理，而不是继续生成答案。

## 九、实践建议

1. **先修检索，再做压缩**：压缩不是召回质量的补丁；
2. **先做确定性过滤**：租户、权限和索引版本必须在模型看到正文前生效；
3. **从抽取式方案开始**：少改写，保留原文与来源映射；
4. **设置整批预算**：限制压缩输入 Token、并发数、超时和最多候选数；
5. **版本化压缩策略**：记录 `compressionVersion`，支持回放和效果对比；
6. **分别记录两段成本**：压缩模型与生成模型的 Token、时延不能混成一个数；
7. **建立质量门禁**：证据保留率、引用正确率下降时停止发布。

## 十、总结

RAG 上下文压缩的核心不是“把文字变短”，而是**在生成前提高证据密度，同时保留可追溯的原始身份**。

对 Java 与 Spring AI 项目，一条稳妥的落地路径是：检索阶段扩大候选集，先完成权限与版本过滤，再通过 `DocumentPostProcessor` 抽取相关原文，保留 `Document` 的 ID 与元数据，最后用自己的评测集验证答案质量、Token、时延和总成本。

记住两个边界：压缩器不能找回未召回的证据，也不能替代鉴权和事实校验。只有当它在真实业务数据上证明“更短但不丢证据”，才值得进入生产链路。

## 参考资料

- [Spring AI：Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [Spring AI 2.0.x：DocumentPostProcessor API](https://docs.spring.io/spring-ai/docs/2.0.x/api/org/springframework/ai/rag/postretrieval/document/DocumentPostProcessor.html)
- [Spring AI：Document API](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/document/Document.html)
- [Spring AI 官方 GitHub Releases](https://github.com/spring-projects/spring-ai/releases)
- [LongLLMLingua：ACL 2024 原始论文](https://aclanthology.org/2024.acl-long.91/)
- [Microsoft Research：LongLLMLingua](https://www.microsoft.com/en-us/research/project/llmlingua/longllmlingua/)
- [Microsoft：LLMLingua 官方源码](https://github.com/microsoft/LLMLingua)
