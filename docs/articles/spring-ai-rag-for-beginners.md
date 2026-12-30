---
title: Spring AI RAG 入门：让你的 Java AI 应用基于资料回答，而不是靠“猜”
description: 面向有 Java 和 Spring Boot 基础、但刚接触 AI 工程的读者，循序渐进讲清楚 RAG 的核心概念、适用边界、Spring AI 中的落地方式、常见坑与实践建议。
date: 2026-06-01
tags:
  - Spring AI
  - RAG
  - Spring Boot
  - 向量数据库
  - AI 工程化
category: RAG 与知识库检索
domain: rag-retrieval
level: L1-入门
articleType: guide
---

# Spring AI RAG 入门：让你的 Java AI 应用基于资料回答，而不是靠“猜”

很多 Java 团队第一次做 AI 问答，最容易踩的坑不是“模型太弱”，而是**把不在模型上下文里的企业知识，误以为模型天然知道**。

比如你做了一个内部知识助手，用户问：

```text
我们订单中心的退款超时规则是什么？如果退款网关重试失败，应该看哪个补偿任务？
```

如果你只是把用户问题直接发给大模型，模型很可能会：

- 按它训练时见过的通用知识回答；
- 用看起来合理的话术“补全”细节；
- 把你们公司根本不存在的流程说得像真的一样。

这类问题，单靠 Prompt 写得更长，通常解决不了。真正缺的是：**把和当前问题相关的企业资料，在提问时一起交给模型。**

这就是 RAG 的核心价值。

RAG 全称是 `Retrieval-Augmented Generation`，通常翻译成“检索增强生成”。它不是让模型变得更聪明，而是让模型**在回答前先拿到一批相关资料，再基于资料组织答案**。

如果你已经有 Java / Spring Boot 基础，但对 AI 工程还不熟，这篇文章建议你重点带着下面几个问题读：

- RAG 到底解决什么问题，为什么它比“只靠聊天接口”更适合知识问答；
- 向量、Embedding、向量库这些概念到底是什么；
- 哪些场景适合上 RAG，哪些场景不适合；
- Spring AI 里怎么做一个最小可落地的 RAG；
- 为什么很多 RAG Demo 能跑，业务上线后却并不可靠；
- 如何从一开始就把检索质量、成本和可维护性一起考虑进去。

## 背景与问题

先看一个非常典型的企业场景。

你们团队维护一套 Spring Boot 微服务，文档分散在很多地方：

- 接口设计说明在 Markdown；
- 运维手册在 Wiki；
- 退款规则在产品文档；
- 数据补偿说明在内部 SOP；
- 常见故障排查在值班手册。

现在业务方想做一个“AI 知识助手”，希望开发、测试、客服、运维都可以直接提问。

这时很多人会先做一个最简单的版本：

1. 前端输入问题；
2. 后端调用大模型聊天接口；
3. 模型直接返回答案。

这个流程的问题在于：**模型并没有自动接入你们的内部资料。**

所以它会遇到几个根本性限制：

- 不知道你们公司的私有知识；
- 不知道最近刚更新的规则；
- 不知道不同系统之间的真实实现差异；
- 即使回答得通顺，也不等于回答得对。

如果你把整套文档原文都塞进 Prompt，也会很快遇到新问题：

- 上下文太长，成本高；
- 文档越多，越难每次全量拼进去；
- 大量无关内容会干扰模型；
- 旧文档和新文档混在一起，答案反而更乱。

所以工程上更合理的做法不是“每次把所有资料都喂给模型”，而是：

1. 先把资料切分并建立向量索引；
2. 用户提问时，先检索出最相关的一小批片段；
3. 再把这些片段和用户问题一起交给模型生成答案。

这就是 RAG 的基本链路。

## 先把核心概念讲清楚

很多初学者一看到 RAG，就会同时碰到一堆新词：Embedding、向量、向量数据库、相似度检索。其实可以先用 Java 工程的视角去理解。

### 1. RAG 不是训练模型，而是“查资料后再回答”

RAG 不等于微调，也不等于重新训练模型。

它更像是给模型加了一个“查资料”步骤：

```text
用户问题
-> 检索相关资料
-> 把资料拼到上下文
-> 模型基于资料生成答案
```

所以 RAG 更适合解决这类问题：

- 企业内部知识问答；
- 需要基于最新文档回答的问题；
- 需要给答案附带出处或参考片段的场景。

如果你的目标是改变模型的语言风格、领域表达习惯，或者让它学会某种稳定输出模式，那通常不是 RAG 的主要职责。

### 2. Embedding 可以理解为“把文本变成可比较的数字表示”

大模型不擅长直接用传统 SQL 那种 `like '%关键词%'` 方式理解语义相似。

所以通常会先用 `Embedding Model` 把文本转成一组数字，也就是向量。语义相近的文本，转出来的向量往往也更接近。

比如下面两句话：

- “退款失败后会触发补偿任务”
- “退款网关异常时系统会重试并进入补偿流程”

虽然关键词不完全一样，但语义接近。Embedding 的作用，就是让系统有机会把这种“意思相近”识别出来。

### 3. 向量数据库不是魔法，本质上是“支持相似度检索的存储”

向量数据库的职责很明确：

- 存文档片段；
- 存这些片段对应的向量；
- 在用户提问时，找出和问题最相近的片段。

对 Java 团队来说，向量库不一定要理解成完全陌生的新体系。很多团队一开始会优先考虑：

- 已经熟悉的 PostgreSQL + pgvector；
- 云厂商托管的向量检索服务；
- 独立的向量数据库产品。

如果你的团队已经很熟悉 PostgreSQL，`pgvector` 往往是比较自然的起点。官方项目说明它支持精确和近似最近邻检索，也保留了 PostgreSQL 原有的事务、JOIN 等能力，这对很多业务团队比较友好。

### 4. 检索到资料，不等于答案一定正确

这是 RAG 最容易被高估的地方。

RAG 只能提高“模型拿到相关资料”的概率，但不能自动保证：

- 检索出来的资料一定是最对的；
- 文档本身一定最新；
- 模型一定严格按资料回答；
- 多段资料冲突时模型一定能正确取舍。

所以 RAG 是一个**降低幻觉风险、提高上下文相关性**的方案，不是“正确率 100%”的保证。

## RAG、关键词搜索、Tool Calling、微调分别是什么关系

初学者常常把这些概念混在一起。可以先用一个表看清楚：

| 方案 | 核心作用 | 更适合解决的问题 |
| --- | --- | --- |
| 关键词搜索 | 按词命中资料 | 关键词明确、结构固定的查找 |
| RAG | 先检索相关资料，再让模型回答 | 基于企业知识的自然语言问答 |
| Tool Calling | 让模型请求调用外部工具 | 查实时数据、触发系统动作 |
| 微调 | 改变模型行为模式或领域表达 | 风格、分类、稳定格式、专门任务适配 |

对大多数 Spring Boot 团队来说，更稳妥的认知顺序通常是：

1. 先把普通 `ChatClient` 跑通；
2. 再理解结构化输出；
3. 再做 RAG；
4. 再做 Tool Calling；
5. 最后再考虑更复杂的 Agent 流程。

原因很简单：RAG 已经会引入文档切分、Embedding、向量库、检索质量和上下文拼装等一整套新问题。如果基础链路都还没站稳，直接叠 Agent 往往只会让问题更难定位。

## 什么场景适合上 RAG

下面这些场景通常适合优先考虑 RAG：

- 企业内部知识库问答；
- 基于产品手册、运维手册、FAQ 的智能助手；
- 面向客服、售后、实施、测试的“文档问答”；
- 需要让回答尽量引用内部资料，而不是凭模型常识发挥；
- 资料更新频繁，不适合靠微调同步知识。

更贴近 Java / Spring Boot 团队的例子包括：

- 让研发询问“退款补偿任务失败后先看哪个日志和表”；
- 让测试询问“订单状态机某个状态的流转条件是什么”；
- 让客服询问“某个业务规则在哪个版本变更过”；
- 让运维询问“某个告警出现时推荐先执行哪些排查步骤”。

这些场景有一个共同点：**答案不在模型参数里，而在你们自己的资料里。**

## 什么场景不适合一上来就用 RAG

RAG 很有用，但不是所有 AI 需求都该先上它。

下面这些情况，通常不建议一开始就把问题复杂化：

- 只是做文案改写、总结、润色；
- 输入材料本来就完整，直接喂给模型即可；
- 你真正缺的是业务规则建模，而不是资料检索；
- 文档质量很差、版本混乱、没有维护责任人；
- 用户真正要查的是实时订单、库存、工单状态。

最后一种尤其容易误判。

例如用户问：

```text
订单 202606010001 现在退款到哪一步了？
```

这不是典型 RAG 问题，因为它依赖的是**实时业务数据**。这类问题更适合 Tool Calling 或直接编排后端接口，而不是从知识库里“检索文档”。

所以可以粗略记一个判断法：

- 问“规则、流程、说明、经验”，优先考虑 RAG；
- 问“当前状态、实时数据、执行动作”，优先考虑 Tool Calling 或业务接口。

## Spring AI 里的 RAG 应该怎么理解

根据 Spring AI 官方文档，当前推荐的基础做法之一，是在 `ChatClient` 上通过 `Advisor` 机制接入 RAG。文档里给出的典型实现是 `QuestionAnswerAdvisor`：先查向量库，再把检索结果追加到用户问题上下文中，让模型据此回答。

如果你只想先做一个“最小可用版本”，可以先抓住下面这条链路：

```text
文档导入
-> 文档切分
-> Embedding
-> 写入 VectorStore
-> 用户提问
-> QuestionAnswerAdvisor 检索相关片段
-> ChatClient 生成答案
```

这个流程里最重要的不是代码量，而是职责边界：

- 文档导入链路负责“把资料准备好”；
- 向量库负责“找到相似片段”；
- Advisor 负责“把检索结果放进提示上下文”；
- 模型负责“基于上下文组织最终答案”。

## 一个适合初学者的最小工程落地思路

下面用贴近 Spring Boot 的方式，演示一个简化版方案。示例重点是帮助你理解结构，不追求直接生产可用。

### 第一步：声明依赖

根据 Spring AI 官方 RAG 文档，如果你使用 `QuestionAnswerAdvisor`，需要引入 `spring-ai-advisors-vector-store`。如果你使用 PostgreSQL 的 pgvector，还需要对应的向量存储依赖。

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-advisors-vector-store</artifactId>
    </dependency>

    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-pgvector-store</artifactId>
    </dependency>

    <dependency>
        <groupId>org.postgresql</groupId>
        <artifactId>postgresql</artifactId>
        <scope>runtime</scope>
    </dependency>
</dependencies>
```

如果你后续要做更可定制的 RAG 流程，Spring AI 也提供了 `spring-ai-rag` 模块，但对于刚入门的读者，先把 `QuestionAnswerAdvisor` 跑通更合适。

### 第二步：配置 `PgVectorStore`

Spring AI 官方文档提供了 `pgvector` 的自动配置属性。下面给一个适合演示的最小配置：

```yaml
spring:
  datasource:
    url: jdbc:postgresql://localhost:5432/llcoding_ai
    username: postgres
    password: ${DB_PASSWORD}
  ai:
    vectorstore:
      pgvector:
        initialize-schema: true
        dimensions: 1536
        index-type: HNSW
        distance-type: COSINE_DISTANCE
        schema-validation: true
```

这里有几个初学者必须注意的点：

- `dimensions` 要和你实际使用的 Embedding 模型输出维度一致；
- Spring AI 文档说明，如果维度变了，通常需要重新创建对应表结构；
- 官方文档同时建议在自定义 schema 或表名时开启 `schema-validation`，以降低名称配置错误和 SQL 注入风险。

### 第三步：准备文档入库代码

真实项目里，文档可能来自 Markdown、数据库、CMS、Wiki 导出文件或接口文档。这里先用简化版示例，演示如何把知识片段写入 `VectorStore`。

```java
package com.llcoding.blog.ai.rag;

import java.util.List;
import java.util.Map;

import jakarta.annotation.PostConstruct;
import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.stereotype.Component;

/**
 * 知识库初始化器。
 *
 * <p>示例中直接写入少量文档片段，真实项目应改为从 Markdown、数据库或知识库系统批量导入。</p>
 */
@Component
public class KnowledgeBaseInitializer {

    private final VectorStore vectorStore;

    /**
     * 构造知识库初始化器。
     *
     * @param vectorStore Spring AI 向量存储组件
     */
    public KnowledgeBaseInitializer(VectorStore vectorStore) {
        this.vectorStore = vectorStore;
    }

    /**
     * 初始化演示知识片段。
     */
    @PostConstruct
    public void init() {
        List<Document> documents = List.of(
            new Document(
                "退款网关连续失败三次后，订单中心会写入退款补偿任务，由 refund_retry_job 在 5 分钟后重试。",
                Map.of("source", "refund-sop-v3", "topic", "refund")
            ),
            new Document(
                "若退款补偿任务仍失败，先检查 payment_refund_record 表和 refund_event_log 日志，再确认三方网关回调状态。",
                Map.of("source", "refund-runbook-v2", "topic", "refund")
            ),
            new Document(
                "客服场景下如果用户只询问规则说明，不要返回数据库表名，可优先返回业务解释和处理建议。",
                Map.of("source", "customer-service-faq", "topic", "service")
            )
        );

        vectorStore.add(documents);
    }
}
```

这个示例故意保留了 `metadata`，因为后面做过滤检索时会很有用。

### 第四步：在 `ChatClient` 上接入 `QuestionAnswerAdvisor`

```java
package com.llcoding.blog.ai.rag;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.QuestionAnswerAdvisor;
import org.springframework.ai.vectorstore.SearchRequest;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.stereotype.Service;

/**
 * 基于知识库的问答服务。
 */
@Service
public class KnowledgeQaService {

    private final ChatClient chatClient;

    /**
     * 构造问答服务。
     *
     * @param chatClientBuilder ChatClient 构造器
     * @param vectorStore 向量存储
     */
    public KnowledgeQaService(ChatClient.Builder chatClientBuilder,
                              VectorStore vectorStore) {
        this.chatClient = chatClientBuilder
            .defaultAdvisors(
                QuestionAnswerAdvisor.builder(vectorStore)
                    .searchRequest(
                        SearchRequest.builder()
                            .similarityThreshold(0.8d)
                            .topK(5)
                            .build()
                    )
                    .build()
            )
            .build();
    }

    /**
     * 根据知识库回答用户问题。
     *
     * @param question 用户问题
     * @return 模型基于检索结果生成的回答
     */
    public String answer(String question) {
        return chatClient.prompt()
            .system("""
                你是订单中心知识助手。
                你必须优先依据检索到的资料回答。
                如果资料不足以支持明确结论，请直接说明“当前检索到的资料不足以确认”，不要自行编造。
                回答时优先用容易理解的业务语言，再补充关键技术点。
                """)
            .user(question)
            .call()
            .content();
    }
}
```

从工程角度看，这段代码至少表达了三件重要的事：

- RAG 不是手工把所有文档拼接进 Prompt，而是交给 Advisor 在调用时做检索增强；
- `topK` 和 `similarityThreshold` 不是越大越好，需要按业务调；
- 系统提示仍然重要，因为你要明确告诉模型“资料不足时不要编造”。

### 第五步：按元数据做范围过滤

Spring AI 官方 RAG 文档提到，`QuestionAnswerAdvisor` 支持通过过滤表达式控制检索范围。对企业项目来说，这很关键。

比如一个知识库里可能同时有：

- 退款规则；
- 发货流程；
- 风控说明；
- 客服话术；
- 运维手册。

如果所有内容都混在一起检索，召回结果很容易发散。

你可以按业务场景动态传入过滤条件：

```java
public String answerRefundQuestion(String question) {
    return chatClient.prompt()
        .user(question)
        .advisors(advisorSpec -> advisorSpec.param(
            QuestionAnswerAdvisor.FILTER_EXPRESSION,
            "topic == 'refund'"
        ))
        .call()
        .content();
}
```

这类做法在真实项目里非常常见，因为“先缩小检索范围”往往比“盲目增加上下文”更有效。

## 工程落地时要重点关注什么

很多 RAG 教程只讲“怎么接起来”，但上线质量往往不是由能不能接起来决定的，而是由下面这些工程细节决定的。

### 1. 文档切分质量，通常比模型参数更先决定结果上限

如果你的文档切分做得很差，RAG 再怎么调都很难稳定。

常见坏切分包括：

- 一段切得过长，包含多个无关主题；
- 一段切得过碎，语义不完整；
- 标题和正文被拆开，导致上下文丢失；
- 表格、步骤说明、代码片段被切坏。

对 Java 团队来说，切分时最好尽量保留业务语义单元，例如：

- 一个规则说明作为一个片段；
- 一个故障排查步骤集作为一个片段；
- 一个接口说明中的“场景 + 参数 + 返回值”尽量在同片段内。

### 2. 资料脏乱旧，比“不上模型”更致命

很多团队以为问题在模型，实际上问题在资料本身。

例如：

- 同一个规则在三份文档里版本不同；
- 老 SOP 没下线；
- FAQ 写法过于口语化，没有标准字段；
- 文档标题清楚，正文却没有上下文。

RAG 不会自动帮你治理知识库。它会把你现有知识质量更直接地暴露出来。

所以真正要做长期可用的知识助手，往往要同步补齐：

- 文档版本管理；
- 来源标识；
- 过期文档下线策略；
- 文档责任人机制。

### 3. 召回多，不等于效果好

很多初学者喜欢把 `topK` 开很大，觉得“多给模型一点资料总没错”。这通常是误区。

召回过多会带来几个问题：

- 无关片段变多；
- 模型更难聚焦；
- Token 成本上涨；
- 回答更啰嗦，甚至互相冲突。

更稳妥的做法是：

1. 先从较小的 `topK` 起步；
2. 用真实问答样本观察召回质量；
3. 再逐步调阈值和召回数量。

### 4. 要能让用户知道“答案从哪来”

如果你做的是企业知识问答，强烈建议尽量给回答附带资料来源或片段摘要。

这有三个直接收益：

- 用户更容易信任答案；
- 出错时更容易回溯；
- 方便发现哪份文档有问题。

哪怕一开始不做完整引用体系，至少也建议在文档 `metadata` 里保留：

- 文档来源；
- 版本；
- 主题分类；
- 更新时间。

### 5. RAG 仍然需要“不确定性表达”

即使有检索结果，也不代表必须给出肯定答案。

更稳妥的系统提示通常会要求模型：

- 资料不足时明确说明；
- 资料冲突时指出冲突；
- 规则不明确时建议人工确认；
- 不要把推测写成结论。

这比“一定要回答得像很懂”更符合企业系统要求。

### 6. 不要把实时查询误做成知识检索

这是非常常见的架构错误。

例如下面两类问题，处理方式应该不同：

| 问题 | 更适合的方案 |
| --- | --- |
| “退款失败后一般怎么排查？” | RAG |
| “订单 A123 当前退款状态是什么？” | Tool Calling / 业务接口 |

前者问的是知识，后者问的是实时数据。两者混用，会让系统边界越来越乱。

## 一个更实用的实践建议清单

如果你准备在 Spring Boot 项目里把 RAG 真正做成可维护能力，我更建议按下面顺序推进：

1. 先选一个小而稳定的知识域，比如退款 FAQ、运维告警手册或接口接入说明。
2. 先做只读问答，不要一开始就和写操作、自动执行动作混在一起。
3. 先保证文档来源可追踪，再谈回答效果优化。
4. 先用少量高质量资料做样本验证，再扩大知识范围。
5. 先区分“知识问答”和“实时业务查询”，不要让 RAG 承担不属于它的职责。
6. 先补齐日志、监控和问答样本评估，再持续调 `topK`、阈值和切分策略。

如果后续你还要把 RAG 和会话记忆、Tool Calling、Agent 组合起来，这套基础边界会非常重要。否则链路一复杂，问题会迅速失控。

## 常见坑

### 1. 以为“接上向量库”就自然会变准

不会。

真正决定效果的，往往是：

- 文档切分是否合理；
- 文档是否过期；
- 检索范围是否收敛；
- 系统提示是否约束模型乱答。

### 2. 把所有资料都丢进一个库，不做分类过滤

这会让不同业务域互相污染，召回结果非常容易偏。

哪怕只是先按 `topic`、系统名、租户、版本分组，也比全量混检好很多。

### 3. 忽略 Embedding 维度和模型切换影响

Spring AI 的 pgvector 文档明确提到，向量维度如果变化，通常需要重新创建对应表结构。

这意味着你切换 Embedding 模型时，不能只改一行配置就假设系统仍然正常。

### 4. 把 Demo 数据初始化逻辑直接搬到生产

示例里常见 `@PostConstruct` 写入数据，只适合演示。

生产环境更合理的做法通常是：

- 独立导入任务；
- 增量同步机制；
- 失败重试与幂等控制；
- 文档变更后的重新嵌入策略。

### 5. 没有评估样本，只凭主观感觉调参数

如果没有一批真实问题样本，你很难知道：

- 是检索错了；
- 还是资料本身没有；
- 还是模型理解错了；
- 还是系统提示写得太松。

所以哪怕是最小项目，也建议准备一批“标准问答集”做回归验证。

## 总结

RAG 对 Java / Spring Boot 团队的真正价值，不在于“让聊天机器人更像 AI”，而在于：

- 让模型回答建立在企业资料之上；
- 让知识更新不必依赖重新训练模型；
- 让知识问答从“看起来会答”走向“尽量有依据地答”。

但同样要看清它的边界：

- 它不是实时数据查询方案；
- 它不是文档治理替代品；
- 它不是正确率保证器；
- 它也不是“接个向量库就自动智能化”。

如果你是 AI 工程初学者，一个很稳的起步方式是：

- 先选一个小知识域；
- 先用 Spring AI 的 `QuestionAnswerAdvisor` 跑通最小链路；
- 先把文档切分、来源、过滤和不确定性表达做好；
- 再逐步优化召回质量、成本和体验。

这样做出来的 RAG，才更像一个能进业务系统的工程能力，而不只是一个暂时跑通的演示。

## 参考资料

- [Spring AI Reference: Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [Spring AI Reference: Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI Reference: PGvector](https://docs.spring.io/spring-ai/reference/api/vectordbs/pgvector.html)
- [Spring AI Reference: AI Concepts](https://docs.spring.io/spring-ai/reference/concepts.html)
- [pgvector Official Project](https://github.com/pgvector/pgvector)
