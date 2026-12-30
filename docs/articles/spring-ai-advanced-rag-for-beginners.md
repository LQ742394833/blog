---
title: Spring AI 高级 RAG 优化入门：为什么检索命中了，答案还是不对
description: 面向有 Java 和 Spring Boot 基础、但 AI 工程经验较少的读者，系统讲清基础 RAG 为什么常常上线后仍然答偏，以及如何用 Spring AI 的 Modular RAG 能力做查询改写、检索过滤、结果后处理和可控落地。
date: 2026-06-17
tags:
  - Spring AI
  - RAG
  - Spring Boot
  - 向量检索
  - AI 工程化
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI 高级 RAG 优化入门：为什么检索命中了，答案还是不对

很多 Java 团队第一次做 RAG 时，通常会先把流程跑通：

1. 文档切片并向量化入库。
2. 用户提问时做相似度检索。
3. 把检索结果拼进 Prompt。
4. 交给模型生成答案。

这个流程没有错，但它只解决了“系统能不能回答”的问题，没有解决“系统为什么会答偏、答散、答得不稳定”的问题。

很多看起来像“模型不聪明”的问题，根子其实不在模型，而在 RAG 链路太粗糙：

- 用户的问题本身很口语化，拿去做向量检索并不理想。
- 检索命中了相似片段，但不一定命中了真正能回答问题的片段。
- 检索结果太多、太杂，模型被无关上下文干扰。
- 多轮对话里的追问没有被改写成独立问题，导致检索方向跑偏。

如果你已经做过最基础的 Spring AI RAG，这篇文章的目标不是再带你重复一遍“如何接一个向量库”，而是带你往前走一步：**把 RAG 从“能跑”升级到“更稳、更准、更可控”。**

## 背景与问题

先看一个很常见的企业问答场景。

用户在内部客服系统里连续提问：

1. “我们套餐的限流规则是什么？”
2. “那超额之后怎么算？”

对人来说，第二句话很清楚，指的是“上一个问题里的套餐限流规则”。  
但对一个简单 RAG 系统来说，第二句话只有“超额之后怎么算”这几个字，信息不完整，拿它去做向量检索，极有可能检到配额说明、计费规则、合同条款甚至完全无关的 FAQ。

这时候即使你看到“检索命中了几条文档”，也不能说明答案一定靠谱。因为 RAG 的质量至少受四层影响：

| 层次 | 典型问题 | 常见表现 |
| --- | --- | --- |
| 提问前处理 | 原始问题不完整、不清晰 | 检索方向一开始就偏 |
| 检索 | `topK`、阈值、过滤条件不合适 | 命中太少或噪音太多 |
| 检索后处理 | 文档顺序、冗余、长文本噪音 | 模型抓不到真正重点 |
| 生成 | Prompt 约束不足、空上下文策略不清楚 | 编造成分增加 |

Spring AI 官方参考文档现在已经不只提供“简单把向量检索接进来”的方式，还给出了 **Modular RAG** 的拆分思路，把 RAG 拆成可组合的几个模块，例如：

- Query Transformation：查询改写、压缩、翻译。
- Document Retrieval：真正的检索执行。
- Document Post-Processing：重排、去噪、压缩。
- Query Augmentation：把检索到的上下文拼装进最终提示词。

这套拆分的价值很大，因为它让你可以精确回答一个工程问题：

> 当前回答变差，到底是“问得不好、查得不好、还是喂给模型的上下文不好”？

## 先把核心概念讲清楚

### 1. 基础 RAG 不等于高质量 RAG

基础 RAG 可以理解为：

```text
用户问题
-> 相似度检索
-> 把文档片段拼到 Prompt
-> 模型生成答案
```

它的优点是简单，适合最早期验证。  
它的局限也很明显：每个环节都比较“直给”，对真实业务中的口语问题、多轮对话、噪音文档和长上下文不够友好。

### 2. QueryTransformer 是“先把问题改成更适合检索的样子”

Spring AI 官方文档里的 `QueryTransformer` 用来在检索前处理查询。文档明确说明，它适合应对：

- 问题表达不佳。
- 术语含糊。
- 词汇复杂。
- 目标检索系统不支持当前语言。

这一步非常像传统搜索系统里的“查询改写”，只不过现在可以借助大模型来完成。

对小白最容易理解的两个场景是：

- 用户一句话太口语：需要重写成更明确的检索问句。
- 用户在多轮对话里追问：需要把“这件事”“那个配置”“它为什么失败”压缩成独立问题。

### 3. CompressionQueryTransformer 不是压文档，而是压问题

这个名字很容易误解。  
`CompressionQueryTransformer` 处理的是“会话历史 + 当前追问”，目标是生成一个**可独立检索的查询**。

例如：

```text
历史：
- 系统支持按租户、接口和用户维度配置限流。
- 默认策略以网关配置为准。

追问：
- 那超额之后怎么算？
```

压缩后的独立问题可能更接近：

```text
系统按租户、接口和用户维度限流时，超过配额后的处理规则是什么？
```

这一步对于多轮问答极其重要。

### 4. DocumentPostProcessor 是“查到了以后先别急着喂给模型”

Spring AI 官方文档对 `DocumentPostProcessor` 的定义很直接：它用于在文档进入模型前做后处理，解决的问题包括：

- `lost-in-the-middle`
- 上下文长度限制
- 噪音和冗余

这背后的工程含义是：

- 命中的文档并不等于应该全部塞给模型。
- 文档顺序也很重要。
- 重复信息、弱相关信息、过长原文都可能伤害最终答案。

所以“查到了”不是结束，而是另一个开始。

### 5. RetrievalAugmentationAdvisor 是把这些模块组装起来的入口

如果你已经用过 Spring AI 的 `QuestionAnswerAdvisor`，可以把 `RetrievalAugmentationAdvisor` 理解成一个更模块化、可定制空间更大的 RAG 入口。

它的意义不是让你“写更多代码”，而是让你能清楚地决定：

- 检索前要不要改写问题。
- 检索时用什么阈值、什么过滤条件。
- 检索后要不要重排、裁剪、压缩。
- 空上下文时，到底允许模型自由发挥，还是明确要求它不要回答。

## 适用场景与不适用场景

### 适合做高级 RAG 优化的场景

- 你的基础 RAG 已经跑通，但回答稳定性不够。
- 用户问题很口语化，或者多轮追问很多。
- 知识库文档数量上来后，噪音明显增大。
- 你开始关心 token 成本、响应时间和错误复盘。
- 你需要给业务方一个更可解释的回答链路。

### 暂时不适合上来就做复杂 RAG 编排的场景

- 你还没有跑通最基础的向量检索链路。
- 文档量很小，查询模式也非常固定。
- 当前主要问题是知识源本身不全，而不是检索质量。
- 团队还没有任何日志、评估、成本观测手段。

一句话概括：

**先把基础 RAG 跑通，再在“回答已经能用、但还不够稳”的地方做高级优化。**

## 工程落地思路

下面给一条更适合 Java / Spring Boot 团队理解的落地顺序。

### 第一步：继续保留一个“最小可用版本”

不要一上来就把所有高级能力全接进去。更稳妥的方式是同时保留：

- 一个基础 RAG 路径：用于对照、回归和兜底排查。
- 一个增强 RAG 路径：逐步增加查询改写、过滤和后处理。

这样做的好处是：你能比较清楚地知道，某次效果提升到底来自哪一层优化。

### 第二步：先优化查询，再优化文档

很多团队一看到答案不准，就先调整切片大小、改 embedding 模型、换向量库。  
这些当然可能有帮助，但很多时候，问题在更前面：

- 用户问题本来就不适合直接检索。
- 追问没有还原成独立问题。
- 检索范围没有按租户、业务线、文档类型过滤。

所以更推荐的顺序是：

1. 先做查询改写或压缩。
2. 再做好检索阈值、`topK`、元数据过滤。
3. 最后再做文档重排和裁剪。

### 第三步：对“空上下文”给出明确策略

Spring AI 参考文档指出，`RetrievalAugmentationAdvisor` 和 `ContextualQueryAugmenter` 默认都**不允许空上下文直接回答**。这其实是一个很重要的默认值。

很多新手系统的问题恰恰出在这里：

- 没查到可靠资料。
- 但模型还是顺着常识继续编。

如果你的业务强调“基于知识库回答”，那就应该优先保留这个严格策略，让系统在资料不足时明确说“不知道”或“未检索到可靠依据”。

### 第四步：把过滤条件前置到检索层

如果你的知识库已经混合了很多类型的数据，例如：

- 产品文档
- 运维手册
- 法务条款
- 公告通知

那就不要把“只查哪一类文档”的责任交给模型理解。  
更好的方式是在 `DocumentRetriever` 层直接做元数据过滤。

这样做的价值是：

- 先缩小搜索空间。
- 降低噪音。
- 减少 token 消耗。
- 让答案更可解释。

## Spring AI 代码示例

下面的示例以 Spring AI 官方文档当前提供的 Modular RAG API 概念为基础，演示一个更贴近工程实践的组装方式。  
**注意：不同 Spring AI 版本的 starter、包名和 builder 细节可能会有差异，实际编码前请以你项目当前版本的官方文档为准。**

### 1. 依赖思路

如果你已经有基础 Spring AI 项目，通常至少会涉及：

```xml
<dependencyManagement>
    <dependencies>
        <dependency>
            <groupId>org.springframework.ai</groupId>
            <artifactId>spring-ai-bom</artifactId>
            <version>2.0.0</version>
            <type>pom</type>
            <scope>import</scope>
        </dependency>
    </dependencies>
</dependencyManagement>

<dependencies>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-vector-store-pgvector</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
</dependencies>
```

这里的版本号写法来自 Spring AI 当前官方 Getting Started 文档，但如果你的项目还在 1.x 线，请不要机械照搬，先确认你项目实际使用的 Spring Boot 和 Spring AI 版本组合。

### 2. 定义一个更清晰的返回结构

```java
package com.llcoding.blog.rag;

import java.util.List;

/**
 * RAG 问答结果。
 *
 * @param answer 最终返回给用户的答案
 * @param retrievedReferences 本次回答实际依赖的参考片段标识
 * @param needManualReview 是否建议进入人工复核
 */
public record RagAnswerResult(
    String answer,
    List<String> retrievedReferences,
    boolean needManualReview
) {
}
```

相比直接返回一段字符串，这种结构更方便你后面做：

- 前端展示“参考资料”。
- 记录命中的文档 ID。
- 对高风险回答做人工复核。

### 3. 组装一个增强版 RAG Advisor

```java
package com.llcoding.blog.rag;

import java.util.List;
import java.util.stream.Collectors;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.document.Document;
import org.springframework.ai.rag.advisor.RetrievalAugmentationAdvisor;
import org.springframework.ai.rag.postretrieval.document.DocumentPostProcessor;
import org.springframework.ai.rag.preretrieval.query.transformation.CompressionQueryTransformer;
import org.springframework.ai.rag.preretrieval.query.transformation.RewriteQueryTransformer;
import org.springframework.ai.rag.retrieval.search.VectorStoreDocumentRetriever;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * 高级 RAG 组件配置。
 * <p>
 * 该配置演示如何把查询改写、追问压缩、向量检索和文档后处理组装到同一条 RAG 调用链中。
 * </p>
 */
@Configuration
public class AdvancedRagConfig {

    /**
     * 构建增强版 RAG Advisor。
     *
     * @param chatClientBuilder 用于查询改写和压缩的 ChatClient 构建器
     * @param vectorStore 向量存储
     * @return 可注入到 ChatClient 调用链中的 RetrievalAugmentationAdvisor
     */
    @Bean
    public RetrievalAugmentationAdvisor retrievalAugmentationAdvisor(
        ChatClient.Builder chatClientBuilder,
        VectorStore vectorStore
    ) {
        return RetrievalAugmentationAdvisor.builder()
            .queryTransformers(
                RewriteQueryTransformer.builder()
                    .chatClientBuilder(chatClientBuilder.mutate())
                    .build(),
                CompressionQueryTransformer.builder()
                    .chatClientBuilder(chatClientBuilder.mutate())
                    .build()
            )
            .documentRetriever(VectorStoreDocumentRetriever.builder()
                .vectorStore(vectorStore)
                .similarityThreshold(0.65d)
                .topK(6)
                .build())
            .documentPostProcessors(trimRedundantDocuments())
            .build();
    }

    /**
     * 文档后处理器。
     * <p>
     * 这里演示一个最小化思路：按内容去重，并裁剪过长片段，减少无效上下文进入模型。
     * </p>
     *
     * @return 文档后处理器
     */
    @Bean
    public DocumentPostProcessor trimRedundantDocuments() {
        return (query, documents) -> documents.stream()
            // MAIN: 先按文本内容去重，避免多个近似切片重复挤占上下文窗口
            .collect(Collectors.toMap(
                Document::getText,
                document -> document,
                (left, right) -> left
            ))
            .values()
            .stream()
            // MAIN: 再限制单片段长度，避免超长原文把真正重要的信息淹没
            .map(document -> new Document(
                truncate(document.getText(), 1200),
                document.getMetadata()))
            .toList();
    }

    /**
     * 截断文本，控制单片段长度。
     *
     * @param text 原始文本
     * @param maxLength 允许保留的最大字符数
     * @return 截断后的文本
     */
    private String truncate(String text, int maxLength) {
        if (text.length() <= maxLength) {
            return text;
        }
        return text.substring(0, maxLength);
    }
}
```

这个示例想强调的不是“这几个参数一定最优”，而是下面几个工程判断：

- 查询改写和追问压缩是**检索前优化**。
- 阈值、`topK` 是**检索层优化**。
- 去重、裁剪是**检索后优化**。
- 这些责任要分层表达，不要全部揉进一个巨大的 Prompt 里。

### 4. 在业务服务里使用它

```java
package com.llcoding.blog.rag;

import java.util.List;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.ai.chat.metadata.Usage;
import org.springframework.ai.rag.advisor.RetrievalAugmentationAdvisor;
import org.springframework.stereotype.Service;

/**
 * 企业知识问答服务。
 * <p>
 * 该服务负责调用增强版 RAG 链路，并记录 token 用量等工程信息。
 * </p>
 */
@Service
public class KnowledgeQaService {

    private final ChatClient chatClient;
    private final RetrievalAugmentationAdvisor retrievalAugmentationAdvisor;

    public KnowledgeQaService(
        ChatClient.Builder chatClientBuilder,
        RetrievalAugmentationAdvisor retrievalAugmentationAdvisor
    ) {
        this.chatClient = chatClientBuilder.build();
        this.retrievalAugmentationAdvisor = retrievalAugmentationAdvisor;
    }

    /**
     * 执行知识问答。
     *
     * @param question 用户问题
     * @return 问答结果
     */
    public RagAnswerResult ask(String question) {
        ChatResponse response = chatClient.prompt()
            .advisors(retrievalAugmentationAdvisor)
            .system("""
                你是企业内部知识问答助手。
                回答必须优先依据检索到的资料。
                如果资料不足，请明确说明“未检索到足够依据”，不要自行猜测。
                回答尽量使用分点结构，并说明结论的依据范围。
                """)
            .user(question)
            .call()
            .chatResponse();

        Usage usage = response.getMetadata().getUsage();

        // MAIN: 真实项目中，这里通常应把模型名、token 用量、检索命中文档数、耗时等信息一起落日志或指标系统
        Integer totalTokens = usage == null ? null : usage.getTotalTokens();
        boolean needManualReview = totalTokens != null && totalTokens > 12000;

        return new RagAnswerResult(
            response.getResult().getOutput().getText(),
            List.of("请在真实项目中替换为命中的文档 ID 或标题"),
            needManualReview
        );
    }
}
```

这里还有两个很值得注意的点：

1. 代码里使用 `chatResponse()` 而不是只拿 `content()`，因为后者不方便顺手拿 usage、metadata 等工程信息。
2. “资料不足时不要猜”这件事，不应只靠业务方口头约定，应该写进系统提示词和链路策略里。

## 常见坑

### 1. 把“高级 RAG”理解成“参数调大一点”

很多人遇到答不准，会直接：

- `topK` 从 4 改成 10。
- 文档切片从 500 改成 1500。
- 相似度阈值一顿乱试。

这有时能改善，有时会更糟。因为真正的问题可能是：

- 用户问题没有被改写。
- 追问没有被压缩成独立问题。
- 检索结果缺少业务过滤。
- 噪音文档没有被后处理。

如果方向错了，参数调得再细也只是“更稳定地错”。

### 2. 把所有命中文档都塞给模型

这是基础 RAG 最常见的问题之一。  
命中的文档多，不代表都应该给模型看。

风险包括：

- token 成本上升。
- 重要信息被淹没。
- 模型在多个相似片段之间来回摇摆。
- `lost-in-the-middle` 更明显。

更合理的策略通常是：

1. 检索时先控制 `topK`。
2. 检索后做去重、裁剪、重排。
3. 再把真正需要的上下文交给模型。

### 3. 多轮对话里还用原始追问直接检索

“那这个呢？”、“它为什么失败？”、“这个配置要改哪里？”  
这类问题在人类看来有上下文，但对向量检索并不友好。

如果不做压缩或改写，检索很容易漂移。

### 4. 没有元数据过滤，导致知识库互相串台

当一个向量库里混合多业务线、多租户或多文档类型数据时，如果不加过滤，检索命中“语义相近但业务不相干”的内容非常常见。

这不是模型幻觉，而是检索范围管理失败。

### 5. 评估时只看“好像答对了”

RAG 最容易陷入的误区是主观评估。  
如果没有样例集和对比维度，你很难判断某次优化到底有没有收益。

至少建议对比下面几项：

| 维度 | 建议观察内容 |
| --- | --- |
| 检索质量 | 是否命中正确文档、是否命中过多噪音 |
| 回答质量 | 是否回答核心问题、是否引用错资料 |
| 成本 | prompt tokens、completion tokens、总耗时 |
| 稳定性 | 同类问题是否容易波动 |

## 实践建议

### 建议一：从“追问改写”开始做第一步优化

如果你的系统有多轮问答，这通常是性价比最高的一步。  
原因很简单：检索方向一旦错了，后面所有优化几乎都很难补回来。

### 建议二：先用业务规则做过滤，再谈智能检索

不要把“文档类型”“租户范围”“产品线范围”这种确定性边界交给模型猜。  
越确定的边界，越应该前置到检索层。

### 建议三：把文档后处理当成正式模块，而不是临时小技巧

很多人愿意花很多时间调 Prompt，却忽略了检索后处理。  
但真实项目里，去重、裁剪、重排常常直接影响：

- 成本
- 速度
- 稳定性
- 可解释性

### 建议四：严格区分“没检索到”和“检索到了但模型没答好”

这两个问题的处理方式完全不同：

- 没检索到：补知识、补过滤、补查询改写。
- 检索到了但没答好：调 Prompt、控上下文、调模型。

不要把所有问题都笼统归因到“大模型不稳定”。

### 建议五：上线前准备一组固定问题做回归

建议至少准备三类样例：

- 直接问句
- 多轮追问
- 边界模糊、容易串台的问题

每次你改：

- chunk 策略
- 检索阈值
- QueryTransformer
- DocumentPostProcessor
- Prompt 模板

都应该回归这组样例。

## 总结

对很多刚入门的 Java / Spring Boot 团队来说，RAG 的第一个门槛不是“怎么接向量库”，而是：

**为什么明明检索命中了，答案还是不稳定。**

理解了 Spring AI 的 Modular RAG 拆分后，你会更容易建立正确心智：

- 不要只盯模型，要先看查询是否适合检索。
- 不要只盯检索命中数，要看命中的上下文是否干净、是否排序合理。
- 不要只追求“回答能出来”，要追求“链路可解释、可调优、可复盘”。

如果你已经完成了基础 RAG，下一步最值得补上的，通常不是更复杂的 Agent，而是把 RAG 做得更像一个真正的工程系统：

- 查询前可优化
- 检索时可约束
- 检索后可处理
- 生成时可审计

做到这里，你的 Spring AI RAG 才算真正开始从 Demo 走向可维护的业务能力。

## 参考资料

- [Spring AI Reference: Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [Spring AI API: QueryTransformer](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/rag/preretrieval/query/transformation/QueryTransformer.html)
- [Spring AI API: RewriteQueryTransformer](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/rag/preretrieval/query/transformation/RewriteQueryTransformer.html)
- [Spring AI API: CompressionQueryTransformer](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/rag/preretrieval/query/transformation/CompressionQueryTransformer.html)
- [Spring AI API: VectorStoreDocumentRetriever](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/rag/retrieval/search/VectorStoreDocumentRetriever.html)
- [Spring AI API: DocumentPostProcessor](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/rag/postretrieval/document/DocumentPostProcessor.html)
- [Spring AI Getting Started](https://docs.spring.io/spring-ai/reference/getting-started.html)
