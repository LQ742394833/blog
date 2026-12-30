---
title: Spring AI 查询改写与多查询扩展入门：别让用户一换说法，RAG 就开始答偏
description: 面向有 Java 和 Spring Boot 基础、但 AI 经验较少的读者，系统讲清 Spring AI 查询改写与多查询扩展为什么重要、适合什么场景、怎样在 RAG 链路里落地，以及成本、风险和常见误区。
date: 2026-07-22
tags:
  - Spring AI
  - RAG
  - Query Rewrite
  - Query Expansion
  - Java
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI 查询改写与多查询扩展入门：别让用户一换说法，RAG 就开始答偏

很多 Java 团队第一次做 RAG 时，容易把重点全部放在“接哪个向量库”“切多大 chunk”“topK 设多少”这些问题上。

这些都重要，但真实项目里还有一个更容易被忽略的问题：

> 你的知识库里明明有答案，为什么用户换一种问法，系统就搜不出来了？

这往往不是模型“变笨”了，而是**检索入口本身不稳定**。  
用户的问题可能很短、很口语化、缺上下文、夹杂业务简称，甚至把一个复杂问题揉成一句话。直接拿原始问题去检索，召回质量经常不稳。

这时就要引入两个很重要的能力：

- **查询改写（Query Rewrite）**：先把用户原问题改写成更适合检索的表达。
- **多查询扩展（Query Expansion / Multi Query）**：围绕同一问题生成多个检索视角，再把多路召回结果合并。

截至 **2026 年 7 月 22 日**，Spring AI 官方 RAG 文档已经把这类能力明确放进模块化检索增强流程里，包括 `RewriteQueryTransformer`、`MultiQueryExpander`、`RetrievalAugmentationAdvisor` 等组件。对 Java / Spring Boot 团队来说，这意味着你不必把“问题改写”和“多路召回”全都手搓一遍，可以先站在官方抽象之上做一个可维护的版本。

这篇文章重点讲清 8 件事：

1. 为什么只接向量库还不够。
2. 查询改写和查询扩展分别解决什么问题。
3. 什么场景适合上，什么场景不适合上。
4. Spring AI 官方抽象在 RAG 链路里怎么分工。
5. Spring Boot 项目里怎么接起来。
6. 为什么这件事会显著影响成本和延迟。
7. 最容易踩的坑是什么。
8. 小白应该按什么顺序落地。

## 背景与问题

先看一个很典型的企业知识库场景。

你的 Spring Boot 项目里有一套内部问答系统，知识来源包括：

- 接口接入文档
- 退款与补偿 SOP
- 定时任务说明
- 配置中心操作手册
- 故障复盘与值班文档

用户提问可能是下面几类：

```text
退款失败以后系统会不会自动补偿？
哪个配置会影响知识库召回条数？
为什么审批流会重复回调？
夜间任务卡住了怎么恢复？
```

这些问题看起来都不复杂，但对检索系统并不友好。原因在于：

- 用户表达往往是口语，而文档表达是书面化的。
- 用户说“自动补偿”，文档里写的可能是“失败重试任务”。
- 用户问“召回条数”，文档里写的可能是“topK”“最大检索片段数”。
- 用户把多个意图揉在一个句子里，直接检索会把噪声一起带进去。

于是就会出现一种很常见的现象：

| 现象 | 表面看起来像什么 | 实际更可能是什么 |
| --- | --- | --- |
| 知识库里有答案，但没搜出来 | 向量库效果差 | 原始问题不适合直接检索 |
| 回答能沾边，但不稳定 | 模型幻觉 | 召回片段不准或不全 |
| 同一问题换个说法就答偏 | 模型随机性大 | 检索入口没有做查询优化 |

很多团队一看到召回不稳，第一反应就是：

- 换 embedding 模型
- 调大 topK
- 切更细的 chunk
- 堆更多文档进去

这些动作有时有效，但**它们解决的是“库里怎么存、怎么查”的问题，不完全解决“用户这句话怎么变成更适合检索的请求”的问题**。

## 先把核心概念讲清楚

## 什么是查询改写

查询改写可以先理解成一句很朴素的话：

> 不直接拿用户原话去检索，而是先把它整理成更适合搜资料的表达。

例如用户问：

```text
退款失败以后系统会不会自己补？
```

对人来说，这句话很好懂；但对检索系统来说，它可能不够稳定。因为文档里更可能使用下面这些词：

- 退款失败
- 补偿任务
- 重试机制
- 定时补偿作业

如果做一次查询改写，改写后可能更接近：

```text
退款失败后系统是否会触发自动补偿或重试任务？
```

它的价值不是“让语句更优美”，而是：

- 补全业务术语
- 去掉口语噪声
- 让问题更聚焦
- 让检索词和文档表述更接近

## 什么是多查询扩展

多查询扩展可以理解成：

> 同一个问题，不只搜一次，而是从多个角度分别去搜。

还是刚才的问题，如果只搜一句，可能会漏掉一部分文档；但如果扩展成多个检索视角，就可能把不同表述方式的资料都召回出来。

例如围绕“退款失败以后系统会不会自己补”，系统可能扩展出下面几类查询：

```text
退款失败后自动补偿机制
退款失败后的重试任务
退款异常补偿流程
退款失败后是否存在定时补偿作业
```

这些扩展查询不是为了“让问题变复杂”，而是为了覆盖：

- 同义词
- 业务简称
- 文档里的正式术语
- 相关实现路径

## 查询改写和查询扩展是什么关系

两者经常一起出现，但职责并不完全相同：

| 能力 | 主要目标 | 更适合解决什么问题 |
| --- | --- | --- |
| 查询改写 | 把原问题变得更适合检索 | 口语化、模糊化、上下文缺失 |
| 多查询扩展 | 给同一问题增加多个检索视角 | 单次检索容易漏召回 |

你可以把它理解成两步：

1. 先把问题说清楚。
2. 再从多个角度去搜。

## Spring AI 在这里扮演什么角色

Spring AI 官方 RAG 文档把检索增强拆成了多个可组合环节，核心思路不是“只有一个万能 Advisor”，而是把链路拆成：

- 查询转换
- 查询扩展
- 文档检索
- 文档合并
- 文档后处理
- 最终增强到提示词

这点非常重要，因为它意味着：

> **RAG 不是“向量库 + Prompt”这么简单，而是一条可以逐段治理的工程链路。**

截至 **2026 年 7 月 22 日**，Spring AI 官方文档中明确给出了下面这些相关组件：

- `RetrievalAugmentationAdvisor`
- `RewriteQueryTransformer`
- `MultiQueryExpander`
- `ConcatenationDocumentJoiner`
- `VectorStoreDocumentRetriever`

对小白来说，先记住一件事就够了：

**Spring AI 已经把“问题重写”和“多查询扩展”纳入官方检索增强抽象，不建议再把所有逻辑都堆在手写 Prompt 和 if-else 里。**

不过这里要补一句很重要的话：

> 官方文档明确展示了 `RewriteQueryTransformer` 和 `MultiQueryExpander` 的独立用法；至于你所在项目版本里，是否直接通过某个 Builder 一步装配成完整链路，需要以你实际依赖版本的 API 为准。

因此，下面的代码示例会优先采用**已经在官方文档中能够直接核对思路的写法**：  
先给出“查询改写版 Advisor”，再给出“独立的多查询扩展编排”。

## 适用场景与不适用场景

## 适合优先考虑查询改写与多查询扩展的场景

- 用户提问很口语，文档写法很正式。
- 同一业务概念存在多种叫法，例如“补偿”“重试”“恢复任务”。
- 知识库文档来自不同团队，术语不统一。
- 你已经接了向量库，但发现“有时搜得到、有时搜不到”。
- 你已经确认主要瓶颈在召回，不是模型生成能力本身。

## 不适合一上来就上的场景

- 你连最基础的单路 RAG 都还没跑通。
- 当前知识库规模很小，且问答表达高度统一。
- 用户问题大多是实时数据查询，不是知识库问答。
- 当前真正的问题是文档脏乱差，而不是检索入口。
- 你对延迟和成本极其敏感，暂时承受不了额外模型调用。

最后两点尤其容易误判。

### 不是所有“答不准”都要靠查询扩展解决

如果文档本身过期、冲突、缺字段，或者 chunk 切分已经严重失真，那么先补“查询改写”通常也救不回来。

### 不是所有问题都适合做 RAG

比如：

```text
订单 A202607220019 当前退款到哪一步了？
```

这类问题本质上是**实时业务状态查询**，更适合查业务数据库、调用内部接口或走工具调用，而不是让知识库“猜”。

## 一个适合小白理解的工程落地思路

如果你是第一次在 Spring Boot 项目里做这件事，建议按下面这条链路理解：

```text
用户问题
-> Query Rewrite：把口语问题整理成更适合检索的表达
-> Multi Query Expansion：生成多个检索视角
-> Retriever：每个查询分别去查向量库
-> Joiner：把多路结果合并、去重、截断
-> ChatClient：基于增强后的上下文生成答案
```

这套链路最重要的不是“组件名记全”，而是职责清楚：

- 改写负责把问题说清楚。
- 扩展负责把召回覆盖做广。
- 检索器负责查资料。
- 合并器负责收敛结果。
- 模型负责基于资料组织答案。

## Spring Boot / Spring AI 代码示例

下面给一套贴近 Java 团队理解方式的最小示例。代码重点放在链路分工，不追求把所有参数一次性写满。

## 1. Maven 依赖

如果你已经有一个最基础的 Spring AI RAG 项目，通常至少会看到类似依赖：

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>

    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-advisors-vector-store</artifactId>
    </dependency>

    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-vector-store-pgvector</artifactId>
    </dependency>
</dependencies>
```

如果你不是用 OpenAI 模型，模型 Starter 可以换成其他 Spring AI 官方支持的模型接入。  
这篇文章的重点不在模型供应商，而在检索增强链路。

## 2. 基础配置

下面用 `application.yml` 示意最基础配置：

```yaml
spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      chat:
        options:
          model: gpt-4.1-mini
    vectorstore:
      pgvector:
        initialize-schema: false

app:
  rag:
    top-k: 6
```

这里有两个工程注意点：

- `initialize-schema` 是否开启，要看你是否准备让应用自动初始化向量表结构。
- 模型名、向量库参数、`topK` 都是**环境相关配置**，不要硬编码在业务类里。

## 3. 先配置一个带查询改写能力的 Advisor

```java
package com.llcoding.blog.ai.rag;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.api.Advisor;
import org.springframework.ai.rag.advisor.RetrievalAugmentationAdvisor;
import org.springframework.ai.rag.preretrieval.query.transformation.RewriteQueryTransformer;
import org.springframework.ai.rag.retrieval.search.VectorStoreDocumentRetriever;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * RAG 检索增强配置。
 *
 * <p>这个配置类先演示官方文档已经明确展示过的查询改写链路，
 * 让系统在进入向量检索前，先把用户问题整理成更适合检索的表达。</p>
 */
@Configuration
public class RagAdvisorConfig {

    /**
     * 构建带查询改写能力的检索增强 Advisor。
     *
     * @param vectorStore Spring AI 向量存储组件
     * @param chatClientBuilder ChatClient 构建器
     * @return 可直接挂到 ChatClient 上的 Advisor
     */
    @Bean
    public Advisor retrievalAugmentationAdvisor(VectorStore vectorStore,
                                                ChatClient.Builder chatClientBuilder) {
        RewriteQueryTransformer queryTransformer = RewriteQueryTransformer.builder()
            // MAIN：官方文档建议查询转换使用更低温度，避免改写结果过于发散。
            .chatClientBuilder(chatClientBuilder.build().mutate())
            .build();

        VectorStoreDocumentRetriever documentRetriever = VectorStoreDocumentRetriever.builder()
            .vectorStore(vectorStore)
            .similarityThreshold(0.70d)
            .topK(6)
            .build();

        return RetrievalAugmentationAdvisor.builder()
            .queryTransformers(queryTransformer)
            .documentRetriever(documentRetriever)
            .build();
    }
}
```

这段代码想表达的重点不是“参数必须照抄”，而是链路职责：

- `RewriteQueryTransformer`：先改写问题。
- `VectorStoreDocumentRetriever`：再用改写后的问题去查向量库。
- `RetrievalAugmentationAdvisor`：把这一整条流程挂到聊天调用链里。

另外，Spring AI 官方文档对 `QueryTransformer` 还有一个很值得记住的建议：

- 查询转换尽量使用**较低温度**，例如 `0.0`
- 目标是让改写更稳定、更确定，而不是更有创造力

这和普通聊天型提示词正好相反。  
查询改写更像“检索前处理”，不是“创意写作”。

## 4. 独立演示多查询扩展

下面这段示例对应的是 Spring AI 官方文档里可以直接核对的 `MultiQueryExpander` 用法：

```java
package com.llcoding.blog.ai.rag;

import java.util.List;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.rag.Query;
import org.springframework.ai.rag.preretrieval.query.expansion.MultiQueryExpander;
import org.springframework.stereotype.Component;

/**
 * 多查询扩展组件。
 *
 * <p>该组件负责把一个用户问题扩展成多个检索视角，
 * 用于提升召回覆盖率。</p>
 */
@Component
public class MultiQueryExpansionService {

    private final MultiQueryExpander queryExpander;

    /**
     * 构造多查询扩展服务。
     *
     * @param chatClientBuilder ChatClient 构建器
     */
    public MultiQueryExpansionService(ChatClient.Builder chatClientBuilder) {
        this.queryExpander = MultiQueryExpander.builder()
            .chatClientBuilder(chatClientBuilder.build().mutate())
            .numberOfQueries(3)
            .includeOriginal(true)
            .build();
    }

    /**
     * 把用户问题扩展为多个检索查询。
     *
     * @param question 用户原始问题
     * @return 扩展后的查询列表
     */
    public List<Query> expand(String question) {
        return queryExpander.expand(new Query(question));
    }
}
```

这里有两个很关键的理解点：

- `numberOfQueries(3)` 不代表“越多越好”，而是一个起步值。
- `includeOriginal(true)` 可以保留用户原始问题，避免扩展查询把原意带偏。

## 5. 在应用层编排多路检索

如果你当前项目版本里没有直接把查询扩展一步装配进 `RetrievalAugmentationAdvisor` 的现成方式，也完全可以先在应用层编排。  
这对很多 Java 团队反而更容易理解，也更方便做日志和调试。

```java
package com.llcoding.blog.ai.rag;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.springframework.ai.document.Document;
import org.springframework.ai.rag.Query;
import org.springframework.ai.vectorstore.SearchRequest;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.stereotype.Service;

/**
 * 多查询检索编排服务。
 *
 * <p>该服务负责执行查询扩展、逐路检索、结果去重与收敛，
 * 适合作为团队第一次落地多查询扩展时的可观察版本。</p>
 */
@Service
public class ExpandedRetrievalService {

    private final VectorStore vectorStore;
    private final MultiQueryExpansionService multiQueryExpansionService;

    /**
     * 构造多查询检索编排服务。
     *
     * @param vectorStore Spring AI 向量存储组件
     * @param multiQueryExpansionService 多查询扩展服务
     */
    public ExpandedRetrievalService(VectorStore vectorStore,
                                    MultiQueryExpansionService multiQueryExpansionService) {
        this.vectorStore = vectorStore;
        this.multiQueryExpansionService = multiQueryExpansionService;
    }

    /**
     * 基于多查询扩展执行多路召回。
     *
     * @param question 用户问题
     * @return 去重后的候选文档列表
     */
    public List<Document> retrieve(String question) {
        List<Query> expandedQueries = multiQueryExpansionService.expand(question);
        Map<String, Document> mergedDocuments = new LinkedHashMap<>();

        for (Query expandedQuery : expandedQueries) {
            List<Document> documents = vectorStore.similaritySearch(
                SearchRequest.builder()
                    .query(expandedQuery.text())
                    .topK(4)
                    .build()
            );

            // MAIN：这里先按文档 ID 去重，便于第一次落地时把多路结果稳定收敛。
            for (Document document : documents) {
                Object documentId = document.getMetadata().get("documentId");
                mergedDocuments.putIfAbsent(String.valueOf(documentId), document);
            }
        }

        return new ArrayList<>(mergedDocuments.values());
    }
}
```

这段代码故意保持“先能看懂、再逐步增强”的写法。  
它没有一上来就做复杂重排，而是先把多路召回、去重和收敛这条主线立住。

## 6. 在业务服务里使用 Advisor

```java
package com.llcoding.blog.ai.rag;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.api.Advisor;
import org.springframework.stereotype.Service;

/**
 * 面向知识库问答的应用服务。
 *
 * <p>该服务演示如何把检索增强链路接入业务问答入口，
 * 让模型优先基于召回资料回答问题，而不是自由发挥。</p>
 */
@Service
public class KnowledgeQaService {

    private final ChatClient chatClient;
    private final Advisor retrievalAugmentationAdvisor;

    /**
     * 构造知识库问答服务。
     *
     * @param chatClientBuilder ChatClient 构建器
     * @param retrievalAugmentationAdvisor RAG 检索增强 Advisor
     */
    public KnowledgeQaService(ChatClient.Builder chatClientBuilder,
                              Advisor retrievalAugmentationAdvisor) {
        this.chatClient = chatClientBuilder.build();
        this.retrievalAugmentationAdvisor = retrievalAugmentationAdvisor;
    }

    /**
     * 基于知识库内容回答用户问题。
     *
     * @param question 用户问题
     * @return 最终回答内容
     */
    public String answer(String question) {
        return chatClient.prompt()
            .system("""
                你是企业内部知识助手。
                你必须优先依据检索到的资料回答。
                如果当前资料不足以支持确定结论，请明确说明“当前检索结果不足以确认”，不要自行编造。
                回答时优先给结论，再说明依据。
                """)
            .user(question)
            .advisors(retrievalAugmentationAdvisor)
            .call()
            .content();
    }
}
```

这个写法很适合初学者建立正确分层意识：

- 查询改写放在可配置 Advisor 链路里。
- 多查询扩展可以先在应用层编排，后续再按版本能力继续收敛。
- 业务服务只关心“问答入口”和“回答约束”。
- 不把查询改写、多路召回、结果合并全都塞进一个 Service 方法里。

## 7. 如果你暂时不想一步到位

不是每个团队都要第一天就把完整链路上满。更稳妥的演进方式通常是：

1. 先做最基础的单路向量检索。
2. 明确确认问题主要出在召回表达，而不是文档质量。
3. 先上查询改写。
4. 观察召回质量和成本。
5. 再决定是否加多查询扩展。

这个顺序很重要，因为**多查询扩展通常会放大检索成本和延迟**。如果只靠一次查询改写就能把大部分问题解决，就没有必要一上来扩成三路、五路甚至更多路。

## 常见坑

## 1. 把查询改写当成“更漂亮的 Prompt”

查询改写的目标不是润色，而是提高检索有效性。  
如果你让改写模型输出一大段解释、背景和推理过程，反而可能把检索噪声带大。

更合理的目标是：

- 更聚焦
- 更接近文档术语
- 更适合检索系统消费

## 2. 扩展查询过多，召回变广但答案更乱

多查询扩展不是越多越好。查询数一多，通常会带来：

- 更多模型调用
- 更多向量检索请求
- 更多无关片段
- 更长上下文
- 更高成本和延迟

如果你的知识库本来就术语很统一，盲目扩成很多路，收益往往不明显，反而更乱。

## 3. 只盯着 topK，不看总上下文长度

很多团队会这样配：

- 每个扩展查询 `topK = 6`
- 一共扩 4 路

看起来每路不多，但最后可能变成几十段候选内容。即使合并后去重，送进模型的上下文也可能明显膨胀。

这时候问题就从“召回不够”变成“上下文太多、成本太高、答案开始漂”。

## 4. 没有保留原始问题和改写后问题

如果线上效果不好，而你只记录“最终回答”，不记录下面这些信息，后续几乎没法排查：

- 用户原始问题
- 改写后的问题
- 扩展出的多个查询
- 每路检索召回了什么
- 最终送进模型的上下文是什么

**RAG 可观测性不是锦上添花，而是后续调优的基本盘。**

## 5. 文档质量差，却误以为是查询问题

如果源文档：

- 已经过期
- 同一问题多份文档互相冲突
- chunk 切分把关键上下文拆断
- metadata 丢失

那你把查询改写做得再漂亮，也只能更快地召回“质量一般的资料”。

## 6. 把实时业务查询也塞进这条链路

查询改写与多查询扩展主要解决的是**知识检索**问题，不是实时事务数据问题。  
订单状态、库存、审批节点、余额这类问题，更适合走业务查询接口或工具调用。

## 实践建议

如果你准备在真实 Spring Boot 项目里落地，我更建议按下面顺序推进：

## 建议一：先用少量真实问题做对比实验

不要一上线就凭感觉判断是否有效。  
先准备 20 到 50 个真实问题样本，对比下面几组效果：

- 原始查询 + 单路检索
- 查询改写 + 单路检索
- 查询改写 + 多查询扩展 + 多路检索

观察的重点不是“模型文笔”，而是：

- 是否更容易召回正确资料
- 是否更稳定
- 成本是否明显上升
- 延迟是否还能接受

## 建议二：优先把查询改写做稳，再决定要不要扩展

对很多企业知识库来说，查询改写已经能解决一大半问题。  
因为很多失败场景，本质上是“用户说法”和“文档术语”不一致，而不是必须多路召回。

## 建议三：把扩展查询数控制在小范围

第一次落地时，建议从 **2 到 3 路**开始，而不是一上来就做很激进的多路扩展。  
这样更容易平衡：

- 召回覆盖
- 结果噪声
- 上下文长度
- 成本和响应时间

## 建议四：为检索链路补日志和审计字段

至少建议记录：

- 原始问题
- 改写问题
- 扩展查询列表
- 每路召回文档 ID
- 最终上下文长度
- 模型耗时

如果没有这些观测数据，你后续几乎只能靠“感觉调参”。

## 建议五：把问题分类，而不是所有问题都走同一条链路

更实用的做法往往是：

- 规范 FAQ：单路检索即可
- 口语化、模糊化问题：加查询改写
- 术语多、别名多、跨文档问题：再考虑多查询扩展
- 实时数据问题：走接口 / 工具调用，不走知识库召回

这样比“所有请求统一最重链路”更符合工程现实。

## 建议六：对容易变化的信息坚持查官方文档

Spring AI、模型能力、依赖命名、默认行为、兼容版本都可能变化。  
例如当前官方文档对 RAG 已经采用模块化组件说明，对 PGvector 也单独说明了配置与初始化方式。真正落地前，仍然应该以你当天查到的官方文档为准，不要把博客文章当成静态真理。

## 总结

Spring AI 查询改写与多查询扩展，真正解决的不是“怎么把 RAG 写得更花”，而是一个非常现实的工程问题：

> 用户的问题表达，经常不是最适合检索系统消费的表达。

你可以记住下面这几点：

- 只接向量库，不代表召回就一定稳。
- 查询改写解决“怎么把问题说清楚”。
- 多查询扩展解决“怎么从多个角度把资料搜全”。
- 两者都不是越重越好，要看成本、延迟和噪声。
- Spring AI 已经给出了可组合的官方 RAG 抽象，优先基于这些组件搭链路，比把逻辑散落在手写 Prompt 里更稳。
- 对 Java / Spring Boot 团队来说，最务实的路线通常是：先单路 RAG，再上查询改写，最后视情况增加多查询扩展。

如果你最近正在做 Spring Boot 知识库问答，并且已经遇到“知识明明在库里，用户换个说法就答偏”的问题，那么下一步最值得补上的能力，往往不是换一个更贵的模型，而是：

**先把检索入口变得更适合真实用户问题。**

## 参考资料

- [Spring AI 官方文档：Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [Spring AI 官方文档：Advisors API](https://docs.spring.io/spring-ai/reference/api/advisors.html)
- [Spring AI 官方文档：Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Spring AI 官方文档：PGvector](https://docs.spring.io/spring-ai/reference/api/vectordbs/pgvector.html)
- [Spring AI 官方文档：Upgrading to 2.0](https://docs.spring.io/spring-ai/reference/upgrade-notes.html)
