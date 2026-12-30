---
title: Spring AI 缓存分层入门：别把 Prompt Caching、语义缓存和业务结果缓存混成一层
description: 面向有 Java 和 Spring Boot 基础、但 AI 工程经验较少的读者，系统讲清 AI 应用里三种常见缓存层的职责边界、适用场景、工程落地方式、常见误区与实践建议。
date: 2026-07-24
tags:
  - Spring AI
  - 缓存
  - Prompt Caching
  - 语义缓存
  - Java
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L2-实战
articleType: practice
---

# Spring AI 缓存分层入门：别把 Prompt Caching、语义缓存和业务结果缓存混成一层

很多 Java 团队刚开始做 AI 功能时，一看到“缓存”两个字，就容易把几类完全不同的问题混在一起：

- 请求太慢，想缓存
- 成本太高，想缓存
- 重复问题太多，想缓存
- 同一个系统提示词反复发送，想缓存

表面上都叫“缓存”，但它们解决的其实不是同一类问题。

如果你把这些缓存混成一层，常见结果通常有两个：

- 该命中时没有命中，成本和延迟都没降下来
- 不该复用时却复用了错误结果，导致答非所问、个性化串数据，甚至把旧答案错发给新用户

这篇文章要解决的，就是一个非常典型的 AI 工程认知问题：

> 在 Spring Boot / Spring AI 项目里，`Prompt Caching`、语义缓存、业务结果缓存到底分别是什么，什么时候该用，什么时候不该用，怎么组合才更稳。

文章会重点讲清 8 件事：

1. 为什么 AI 应用里的“缓存”一定要分层理解。
2. 三种缓存层各自缓存什么，不能缓存什么。
3. 它们各自适合哪些场景，不适合哪些场景。
4. 为什么很多团队只做了一个 Redis 缓存，却仍然感觉 AI 接口又慢又贵。
5. 在 Spring AI 项目里，怎样搭一个更容易维护的三层缓存思路。
6. 哪些问题适合走语义缓存，哪些问题必须直连模型。
7. 常见坑和误区是什么。
8. 新手最值得先落地的实践顺序是什么。

## 背景与问题

先看一个常见的 Spring Boot AI 接口。

你做了一个“企业知识库问答”能力，请求流程大概是：

1. 接收用户问题
2. 拼系统提示词
3. 带上历史消息
4. 从向量库检索资料
5. 调用模型生成答案
6. 返回给前端

很多项目跑起来后，很快就会出现下面这些现象：

| 现象 | 真实原因通常是什么 |
| --- | --- |
| 同样的问题第二次问还是慢 | 你没有缓存最终业务结果，或者命中条件过严 |
| 用户换一种说法，系统还是重复走完整模型调用 | 你没有做语义缓存，只有精确键缓存 |
| 系统提示词、工具定义、输出 Schema 每次都重复发送 | 你没有利用模型提供方的前缀缓存能力 |
| 命中了缓存，但答案却串租户、串用户 | 业务缓存键设计错了 |
| 语义缓存命中了，但答的是过期数据 | 把不稳定数据也放进了语义缓存 |

很多人这时会说：

> “那我在 Redis 里把问题和答案存一下，不就行了吗？”

这只能解决其中一部分问题，而且很容易带来新的问题。

因为 AI 应用里的缓存，至少有三种完全不同的复用目标：

| 缓存层 | 复用的是什么 |
| --- | --- |
| 业务结果缓存 | 复用最终答案或中间业务结果 |
| 语义缓存 | 复用“语义足够相近”的问答结果 |
| Prompt Caching / Context Caching | 复用模型侧已处理过的稳定输入前缀 |

这三层的命中条件、收益来源和风险点都不同。

如果不拆开理解，后面基本一定会越做越乱。

## 先把三个核心概念讲清楚

## 1. 业务结果缓存是什么

业务结果缓存，是最传统、最好理解的一层。

你可以把它理解成：

> 同一个业务请求，如果输入完全一致，而且结果在业务上允许短时间复用，就直接返回上次已经生成好的结果。

例如：

- 同一个租户、同一个知识库版本、同一个标准化问题，5 分钟内直接返回上次答案
- 同一个文档总结任务，文档内容没变时直接复用上次摘要

它的特点是：

- 命中条件通常是“精确键”或“标准化后精确键”
- 收益最大，因为可以直接跳过模型调用
- 风险也最大，因为一旦键设计错，最容易复用错答案

所以业务结果缓存不是 AI 特有能力，而是传统后端缓存思路在 AI 场景下的延伸。

## 2. 语义缓存是什么

语义缓存不是看“字符串是否完全一样”，而是看：

> 当前问题和历史问题在语义上是否足够接近，且答案是否可以安全复用。

例如：

- “怎么重置管理员密码？”
- “管理员密码忘了怎么处理？”
- “后台账号密码丢了，怎么找回？”

这三句话字面不同，但在某些 FAQ 场景里，可能可以复用同一个回答模板。

语义缓存通常会借助向量化和相似度检索实现。  
这一点和 RAG 很像，但目标不一样：

- RAG 是“找资料给模型参考”
- 语义缓存是“找历史答案看能不能直接复用”

所以不要把语义缓存和 RAG 混成一回事。

## 3. Prompt Caching / Context Caching 是什么

这一层缓存的不是最终答案，也不是历史问答对，而是：

> 模型提供方对“重复出现的稳定输入前缀”进行复用，从而降低成本和延迟。

例如下面这些内容，经常是稳定前缀：

- 系统提示词
- 工具定义
- 输出 Schema
- 固定 few-shot 示例
- 同一批长文档上下文

这类缓存的核心特点是：

- 它通常发生在模型提供方一侧
- 你不一定直接拿到缓存内容本身
- 它优化的是“重复输入处理成本”，不是“最终答案复用”

截至 **2026 年 7 月 24 日**，OpenAI、Anthropic、Google Gemini、Amazon Bedrock 都提供了不同形式的提示词或上下文缓存能力，但触发方式和使用边界并不完全一样。  
因此，真正上线前一定要再看一次当天官方文档，不要把任何博客里的规则当成长期不变的结论。

## 三层缓存的区别，一次看懂

| 对比项 | 业务结果缓存 | 语义缓存 | Prompt / Context Caching |
| --- | --- | --- | --- |
| 复用对象 | 最终答案或中间业务结果 | 历史相似问答结果 | 稳定输入前缀 |
| 命中依据 | 精确键 | 相似度阈值 | 提供方规则、前缀复用规则 |
| 是否跳过模型调用 | 通常是 | 通常是 | 否 |
| 主要收益 | 速度最快、成本最低 | 减少重复问答调用 | 降低重复前缀处理成本与延迟 |
| 主要风险 | 串数据、过期数据 | 语义误判、答非所问 | 误以为能复用最终答案 |
| 更适合谁实现 | 业务服务层 | 业务服务层 + 向量检索 | 模型提供方 + 客户端调用设计 |

如果你只记一句话，可以记这句：

> 业务结果缓存复用“答案”，语义缓存复用“相似问题的答案”，Prompt Caching 复用“模型处理过的稳定前缀”。

## 适用场景与不适用场景

## 一、业务结果缓存适合什么场景

### 适合

- FAQ、公告解释、制度问答这类短期内变化不大的结果
- 文档摘要、分类、标签抽取这类“输入完全一致，输出可复用”的任务
- 对延迟非常敏感，希望命中后直接返回的接口

### 不适合

- 强个性化回答
- 强实时数据回答
- 包含用户身份、权限、订单状态、库存、余额等动态业务条件的回答
- 会调用外部工具并可能产生副作用的场景

如果答案跟“当前人是谁、当前时间是什么、当前数据是否已更新”强相关，业务结果缓存就要非常谨慎。

## 二、语义缓存适合什么场景

### 适合

- FAQ、帮助中心、运维 SOP、固定制度说明
- 同义问法很多，但答案变化不频繁的知识问答
- 希望减少“同类问题反复调用模型”的成本

### 不适合

- 个性化问答
- 实时行情、库存、工单状态、审批状态这类变化快的数据
- 对答案精确性要求极高、不能接受“语义差不多但条件不同”的场景
- 高风险决策场景，例如财务、法务、医疗建议

语义缓存不是“问题差不多就直接返回”。  
它必须建立在一个前提上：

> 这个领域里的“相似问题”，在业务上确实允许复用同类答案。

## 三、Prompt / Context Caching 适合什么场景

### 适合

- 系统提示词很长、长期稳定
- 工具定义很多，但大部分请求都共用
- 结构化输出 Schema 固定
- 长文档、代码库、图片等上下文会被重复引用
- 多轮对话里会不断携带相同前缀

### 不适合单独解决的问题

- 最终答案复用
- 业务正确性问题
- RAG 召回质量问题
- 强实时数据问题

它能优化的是“重复输入成本”，但不会自动替你决定“这个答案业务上能不能复用”。

## 一个更适合 Java / Spring Boot 新手理解的三层落地思路

可以把 AI 调用链先拆成下面三层：

```text
L1：业务结果缓存
如果业务输入完全一致且允许复用，直接返回答案

L2：语义缓存
如果问题语义足够接近且答案可安全复用，直接返回近似答案

L3：模型调用
真正调大模型；同时通过稳定 Prompt 结构争取命中提供方 Prompt Caching
```

这三层不是互斥关系，而是按顺序兜住不同复用机会。

## 工程落地示例

下面给一个贴近 Spring Boot / Spring AI 的示例思路。

场景设定：

- 你在做企业内部知识助手
- 只回答制度、流程、操作手册类问题
- 同一租户下经常重复提问
- 使用 Spring AI + 向量库

## 1. 先定义一条最重要的规则

不是所有问题都允许走语义缓存。

先做业务分流：

- FAQ / 制度说明 / 操作步骤：允许语义缓存
- 实时业务状态 / 个性化问答 / 工具查询：禁止语义缓存

如果这一步不做，后面的缓存命中率越高，风险反而越大。

## 2. L1 业务结果缓存示例

```java
package com.llcoding.blog.ai.cache;

import org.springframework.cache.annotation.Cacheable;
import org.springframework.stereotype.Service;

/**
 * AI 问答应用服务。
 *
 * <p>该服务演示三层缓存中的第一层：对可安全复用的最终结果做精确键缓存。</p>
 */
@Service
public class KnowledgeAnswerApplicationService {

    private final SemanticAnswerCacheService semanticAnswerCacheService;

    public KnowledgeAnswerApplicationService(SemanticAnswerCacheService semanticAnswerCacheService) {
        this.semanticAnswerCacheService = semanticAnswerCacheService;
    }

    /**
     * 回答知识库问题。
     *
     * @param tenantId 租户标识
     * @param question 用户问题
     * @param knowledgeVersion 知识库版本
     * @return 问答结果
     */
    @Cacheable(
        cacheNames = "knowledgeAnswer",
        key = "#tenantId + ':' + #knowledgeVersion + ':' + T(org.springframework.util.DigestUtils).md5DigestAsHex(#question.trim().toLowerCase().getBytes())"
    )
    public AnswerResult answer(String tenantId, String question, String knowledgeVersion) {
        return semanticAnswerCacheService.answerWithSemanticCache(tenantId, question, knowledgeVersion);
    }
}
```

这层的重点不是 `@Cacheable` 本身，而是缓存键必须至少包含：

- 租户边界
- 知识库版本边界
- 标准化后问题文本

如果你把这些边界丢掉，就很容易出现“同一个问题在不同租户下命中同一个答案”的事故。

## 3. L2 语义缓存示例

```java
package com.llcoding.blog.ai.cache;

import java.util.List;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.SearchRequest;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.stereotype.Service;

/**
 * 语义缓存服务。
 *
 * <p>该服务先检索历史缓存问答；只有在未命中时，才继续走模型调用。</p>
 */
@Service
public class SemanticAnswerCacheService {

    private static final double SEMANTIC_CACHE_THRESHOLD = 0.92D;

    private final VectorStore semanticCacheVectorStore;

    private final ChatClient chatClient;

    public SemanticAnswerCacheService(VectorStore semanticCacheVectorStore, ChatClient chatClient) {
        this.semanticCacheVectorStore = semanticCacheVectorStore;
        this.chatClient = chatClient;
    }

    /**
     * 基于语义缓存回答问题。
     *
     * @param tenantId 租户标识
     * @param question 用户问题
     * @param knowledgeVersion 知识库版本
     * @return 问答结果
     */
    public AnswerResult answerWithSemanticCache(String tenantId, String question, String knowledgeVersion) {
        List<Document> cachedAnswers = semanticCacheVectorStore.similaritySearch(
            SearchRequest.builder()
                .query(question)
                .topK(1)
                .similarityThreshold(SEMANTIC_CACHE_THRESHOLD)
                .filterExpression("tenantId == '" + tenantId + "' && knowledgeVersion == '" + knowledgeVersion + "'")
                .build()
        );

        if (!cachedAnswers.isEmpty()) {
            Document cachedDocument = cachedAnswers.get(0);
            // MAIN: 只有在租户和知识版本都匹配时，才允许复用语义缓存答案。
            return new AnswerResult(cachedDocument.getText(), true, "semantic-cache");
        }

        String answer = chatClient.prompt()
            .system("""
                你是企业知识助手。
                只允许基于提供的知识库资料回答。
                如果资料中没有，必须明确说明无法确认。
                输出使用中文。
                """)
            .user(question)
            .call()
            .content();

        semanticCacheVectorStore.add(List.of(new Document(
            answer,
            java.util.Map.of(
                "tenantId", tenantId,
                "knowledgeVersion", knowledgeVersion,
                "question", question,
                "cacheType", "faq-answer"
            )
        )));

        return new AnswerResult(answer, false, "model");
    }
}
```

这里要特别注意两个原则：

### 原则一：语义缓存要比 RAG 更保守

RAG 的目标是“找参考资料”，允许多拿几段文档给模型判断。  
语义缓存的目标是“直接复用历史答案”，所以阈值和过滤条件必须更保守。

### 原则二：一定要带业务过滤条件

即使两个问题在语义上很像，也不能跨下面这些边界乱复用：

- 租户
- 知识库版本
- 产品线
- 语言
- 权限等级

否则命中率越高，事故越大。

## 4. L3 Prompt Caching 的落地关键

这层往往不是你在 Spring Boot 里“自己写一个缓存类”就能实现的，而是要把请求结构设计对。

对 Spring AI 项目来说，最重要的是这三件事：

1. 稳定内容前置
2. 动态内容后置
3. 不要让随机值污染前缀

例如下面这种写法，就更容易破坏提供方的前缀复用收益：

```text
当前时间：2026-07-24 10:31:27
当前用户：张三
traceId：6f1b...
系统规则...
工具定义...
输出 Schema...
```

更合理的思路应该是：

```text
系统规则
工具定义
输出 Schema
固定示例
本次用户问题
本次业务参数
```

如果你在 Spring AI 项目里使用 `ChatClient`，建议把稳定前缀集中管理，而不是在 Controller 里随手拼字符串。

```java
package com.llcoding.blog.ai.cache;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.stereotype.Component;

/**
 * 稳定提示词调用组件。
 *
 * <p>该组件用于集中管理稳定前缀，提升提供方 Prompt Caching 的命中机会。</p>
 */
@Component
public class StablePromptInvoker {

    private final ChatClient chatClient;

    public StablePromptInvoker(ChatClient chatClient) {
        this.chatClient = chatClient;
    }

    /**
     * 执行知识问答。
     *
     * @param question 用户问题
     * @param retrievedContext 检索到的知识片段
     * @return 模型回答
     */
    public String ask(String question, String retrievedContext) {
        return chatClient.prompt()
            .system("""
                你是企业知识助手。
                你的职责是根据提供的资料片段回答问题。
                不允许编造制度、流程或结论。
                如果资料不足，必须明确说明无法确认。
                输出使用中文。
                """)
            .user("""
                资料片段：
                %s

                用户问题：
                %s
                """.formatted(retrievedContext, question))
            .call()
            .content();
    }
}
```

这段代码并不会直接“开启某家供应商缓存”，但它符合一个重要原则：

> 先把稳定前缀写稳，再去吃供应商的 Prompt / Context Caching 红利。

## 什么时候不该做语义缓存

这是初学者最容易踩的大坑之一。

下面这些问题，通常不建议直接做语义缓存复用：

### 1. 需要实时查状态的问题

例如：

- “我的工单现在到哪一步了？”
- “这笔订单今天能不能发货？”
- “审批单现在是谁卡住了？”

这种问题即使昨天问过、今天问法很像，也不能直接复用旧答案。

### 2. 会调用工具查询实时数据的问题

例如：

- 查数据库
- 查 CRM
- 查库存
- 查支付状态

这种场景更适合做工具级缓存或查询级缓存，而不是直接语义缓存最终答案。

### 3. 包含强个性化上下文的问题

例如：

- “根据我的角色，我能不能看这个报表？”
- “我这个账号为什么没有导出权限？”

这类问题的答案依赖当前用户身份和权限，不适合做宽松复用。

### 4. 风险较高的问题

例如法律、财务、医疗、合规建议。  
这些场景即使内容看起来相近，也不应该轻易直接复用历史答案。

## 常见坑

## 1. 用一个 Redis 缓存想解决全部问题

这是最常见的误区。

Redis 可以很好地承接业务结果缓存，但它不能天然替代：

- 语义检索
- 模型提供方前缀缓存
- RAG 召回

## 2. 把 RAG 命中结果当语义缓存命中结果

RAG 找的是“资料”，语义缓存找的是“旧答案”。  
这两个东西的风险边界不同，不能直接混用。

## 3. 语义缓存阈值设置过低

阈值一低，命中率会好看，但错误复用会明显增加。  
AI 工程里很多问题不是“命中率越高越好”，而是“错误命中率够不够低”。

## 4. 没有版本边界

知识库更新后，如果语义缓存和业务结果缓存不带版本号，就会继续回答旧内容。

所以至少要考虑：

- 知识库版本
- Prompt 模板版本
- 规则版本

## 5. 把随机值放进稳定前缀

这会破坏 Prompt / Context Caching 的收益。

常见污染项包括：

- 当前时间
- traceId
- requestId
- 用户昵称
- 每次顺序都不同的工具列表

## 6. 只看命中率，不看命中后的正确率

缓存不是越多越好。

至少应该观测：

- 业务结果缓存命中率
- 语义缓存命中率
- 语义缓存人工抽检正确率
- 模型调用比例
- 平均耗时
- 平均 token 消耗

## 实践建议

## 建议一：先从最稳的一层开始做

优先顺序建议是：

1. 先做精确业务结果缓存
2. 再做提供方 Prompt / Context Caching 友好的请求结构
3. 最后再引入语义缓存

因为语义缓存的业务风险最大，最不适合一上来就做。

## 建议二：先限定可复用问题集合

不要一开始就对“所有 AI 问题”做语义缓存。  
先只放开 FAQ、制度问答、帮助文档这类稳定场景。

## 建议三：缓存键里一定要有业务边界

至少要考虑下面这些维度：

- 租户
- 语言
- 知识库版本
- 产品线
- 权限范围

少一个边界，就可能多一种串数据风险。

## 建议四：把“缓存是否可复用”当业务规则，不要只当技术规则

一个问题是否可以缓存，不只是技术问题，更是业务问题。

同样一句“怎么处理审批失败”，在不同系统、不同租户、不同权限下，答案可能完全不同。

## 建议五：上线前对供应商缓存规则再确认一次

因为这类能力变化快，尤其是：

- 哪些模型支持缓存
- 是自动缓存还是显式缓存
- 是否支持上下文缓存对象
- 价格、最小前缀长度、保留策略如何变化

这些内容都应该以上线当天的官方文档为准。

## 总结

如果你是 Java / Spring Boot 开发者，做 AI 接口时最值得尽早建立的一条认知是：

> AI 应用里的“缓存”不是一个开关，而是一套分层复用策略。

真正更稳的理解方式是：

- 业务结果缓存，解决“完全一样的问题别再算一遍”
- 语义缓存，解决“同义问题别总让模型重新回答”
- Prompt / Context Caching，解决“稳定前缀别让模型每次都重新处理”

三层各有收益，也各有边界。

对新手来说，最危险的不是“没做缓存”，而是：

> 在不该复用答案的时候复用了答案。

所以实践顺序一定要稳：

1. 先识别哪些场景允许复用结果
2. 再把缓存边界按租户、版本、权限拆清楚
3. 最后再追求更高命中率和更低成本

这样做出来的缓存体系，才更像企业级 AI 工程，而不是一个容易误命中的“省钱捷径”。

## 参考资料

- [Spring AI Reference: Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI Reference: Chat Memory](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
- [Spring AI Reference: Advisors](https://docs.spring.io/spring-ai/reference/api/advisors.html)
- [Spring AI Reference: Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Spring AI Reference: Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [OpenAI Prompt Caching Guide](https://developers.openai.com/api/docs/guides/prompt-caching)
- [Anthropic Prompt Caching](https://docs.anthropic.com/en/docs/build-with-claude/prompt-caching)
- [Google Gemini Context Caching](https://ai.google.dev/gemini-api/docs/caching)
- [Amazon Bedrock Prompt Management](https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-management-create.html)
