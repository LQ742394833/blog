---
title: Spring AI 评估测试入门：别让你的 Java AI 应用只会“看起来答对了”
description: 面向有 Java 和 Spring Boot 基础、但刚接触 AI 工程的读者，循序渐进讲清 Spring AI 里的评估测试为什么重要、官方 Evaluator 能做什么、如何在 RAG 与问答接口中落地自动回归验证。
date: 2026-06-02
tags:
  - Spring AI
  - AI 评估
  - Spring Boot
  - RAG
  - 测试
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L2-实战
articleType: practice
---

# Spring AI 评估测试入门：别让你的 Java AI 应用只会“看起来答对了”

很多 Java 开发者第一次做 AI 功能时，最容易误判的一件事是：

**接口能返回一段看起来通顺的话，不等于它真的答对了。**

传统 Spring Boot 接口的测试，通常比较容易下手：

- HTTP 状态码对不对；
- JSON 字段齐不齐；
- 数据库写没写成功；
- 业务规则有没有命中。

但 AI 接口不一样。下面这些情况，光靠普通断言很难覆盖：

- 模型答得很流畅，但和资料不相关；
- 回答里混入了“合理但不真实”的细节；
- RAG 检索明明拿到了资料，最终答案却没有用上；
- 同一个问题今天能答对，明天换了模型或提示词后开始漂移。

如果你准备把 AI 能力接进 Java / Spring Boot 业务系统，评估测试不是可选项，而是尽量要尽早补上的能力。

本文会面向 AI 经验较少的 Java 读者，重点讲清下面几件事：

- 为什么 AI 应用不能只做普通单元测试；
- Spring AI 官方 `Evaluator` 机制到底解决什么问题；
- `RelevancyEvaluator` 和 `FactCheckingEvaluator` 分别适合什么场景；
- 怎样在 Spring Boot 项目里写一个最小可落地的评估测试；
- 什么场景适合自动评估，什么场景不适合；
- 工程实践里最常见的误区是什么。

## 背景与问题

先看一个很典型的场景。

你做了一个基于 Spring AI 的知识问答接口，回答内部文档相关问题：

```text
退款补偿任务失败后，开发应该先检查哪些表和日志？
```

本地演示时，你看到接口返回：

```text
退款补偿任务失败后，建议优先检查 payment_refund_record 表、refund_event_log 日志，并确认三方回调状态。
```

看起来没问题，于是你觉得这条链路已经“通过测试”了。

但真实情况可能是下面几种之一：

1. 检索上下文里根本没有这几个表名，是模型自己补出来的。
2. 检索上下文里有更准确的新规则，但模型答成了旧流程。
3. 这次答对只是偶然，换一个相似问法就开始漂。
4. 模型答得和问题不相干，只是话术比较像正确答案。

这就是 AI 测试和普通接口测试的核心差异：

**你不能只验证“有没有返回”，还要验证“返回得是否相关、是否有依据、是否足够稳定”。**

Spring AI 官方文档把这件事讲得很明确：测试 AI 应用时，需要评估生成内容，避免模型产生幻觉；而且用来“做评估”的模型，不一定要和“做生成”的模型是同一个。

## 先把核心概念讲清楚

### 1. AI 评估不是传统断言的替代品，而是补充

先别走偏。AI 评估测试不是说你以后就不用写 JUnit、MockMvc、Repository 测试了。

更准确地说：

- 传统测试负责验证程序逻辑、接口契约、依赖调用和异常流程；
- AI 评估负责验证模型输出的质量。

两者关注点不同。

例如一个 `/ai/faq/ask` 接口，你仍然要测：

- 参数为空时是否返回 400；
- 权限校验是否生效；
- 检索服务异常时是否兜底；
- 返回结构是否符合前端约定。

而 AI 评估才会去看：

- 回答是否和问题相关；
- 回答是否被上下文支持；
- 回答是不是明显在编。

### 2. Spring AI 的 `Evaluator` 是什么

根据 Spring AI 官方文档，评估响应的核心接口是 `Evaluator`，输入是 `EvaluationRequest`，输出是 `EvaluationResponse`。

`EvaluationRequest` 当前主要包含三部分：

- `userText`：用户原始问题；
- `dataList`：上下文数据，例如 RAG 检索结果；
- `responseContent`：模型生成的回答。

这个设计很重要，因为它表达了一个工程上的事实：

**评估一个 AI 回答时，不能只看答案文本本身，还要结合用户问题和上下文一起看。**

### 3. `RelevancyEvaluator` 是判断“答得相不相关”

Spring AI 官方的 `RelevancyEvaluator` 适合评估：

- 回答是否和用户问题相关；
- 回答是否和提供的上下文一致；
- 一条 RAG 流程产出的结果有没有“跑偏”。

它的默认思路不是去打复杂分数，而是让模型判断回答是否符合问题和上下文，输出 `YES` 或 `NO` 这一类通过/不通过结论。

对初学者来说，可以先把它理解成：

**这条回答是不是围绕这道题，并且没有脱离当前资料。**

### 4. `FactCheckingEvaluator` 是判断“有没有依据”

`FactCheckingEvaluator` 的重点不在“相关”，而在“事实支撑”。

Spring AI API 文档说明得很直接：它是拿“文档”和“声明”做比对，判断这条声明是否被给定信息支持。它不适合做那种“不给资料、直接考模型百科知识”的闭卷判断。

换句话说，它更像是在问：

**这句话是不是能从你给我的资料里推出来。**

这对 RAG 场景尤其重要，因为很多幻觉并不是完全离题，而是“看上去相关，但细节是编的”。

### 5. 评估模型和生成模型可以分开

Spring AI 官方文档特别强调，执行评估时，可以选择更适合评估任务的模型，这个模型不一定和生成答案的模型相同。

这背后的原因很实际：

- 生成模型擅长回答；
- 评估模型擅长判断；
- 用不同模型还能降低“自己给自己打高分”的偏差。

Spring AI 的 LLM-as-a-Judge 指南里也明确建议使用单独的评估模型，并把温度降到 `0`，尽量提高评估结果的稳定性。

## 适用场景与不适用场景

### 适合做自动评估的场景

下面这些场景，很适合尽早补上 `Evaluator` 评估测试：

- 已经接了 RAG 的知识问答接口；
- 需要验证答案是否引用了正确上下文；
- 提示词、模型版本、检索策略经常调整；
- 你想把“回答质量回归”放进 CI；
- 你已经发现模型经常“看起来答对，其实答偏”。

对 Java 团队来说，最常见的就是：

- 内部知识助手；
- FAQ 问答；
- 基于文档总结的业务助理；
- 带检索上下文的客服支持接口。

### 不适合只靠自动评估的场景

下面这些情况，不要高估 `Evaluator`：

- 高风险医疗、法律、财务结论；
- 最终结果涉及人工审批责任；
- 需要非常精确的数值或强规则判断；
- 你真正要验证的是业务状态，而不是文本质量；
- 模型输出本身就是开放式创作，没有明确正确标准。

这时更合理的做法通常是：

- 自动评估做第一层筛查；
- 关键场景再加人工抽检；
- 规则性强的部分继续靠传统程序逻辑兜底。

## 一个适合小白理解的落地思路

如果你是第一次做 AI 评估，可以先按这条最小链路理解：

```text
问题样本
-> 调用真实 ChatClient
-> 拿到回答与上下文
-> 交给 Evaluator
-> 判断 pass / fail
-> 失败时回归排查
```

这条链路和普通 Java 自动化测试并不冲突，反而很适合放进 JUnit 集成测试里。

## 工程落地示例

下面的示例重点是帮助你建立结构化认知，不追求你复制后零改动就能上线。

### 示例一：先理解 `EvaluationRequest`

```java
package com.llcoding.blog.ai.evaluation;

import java.util.List;

import org.springframework.ai.document.Document;
import org.springframework.ai.evaluation.EvaluationRequest;

/**
 * 评估请求构造示例。
 */
public class EvaluationRequestExample {

    /**
     * 创建评估请求。
     *
     * @param question 用户问题
     * @param context 检索到的上下文
     * @param answer 模型回答
     * @return Spring AI 评估请求
     */
    public EvaluationRequest buildRequest(String question,
                                          List<Document> context,
                                          String answer) {
        return new EvaluationRequest(question, context, answer);
    }
}
```

这段代码本身不复杂，但它提醒你一件事：

评估最好不要只拿 `answer` 去判，而要把 `question + context + answer` 一起带上。

### 示例二：在 RAG 问答测试里使用 `RelevancyEvaluator`

Spring AI 官方文档展示了一个非常典型的用法：先跑一条 RAG 流程，再把问题、检索上下文和模型回答交给 `RelevancyEvaluator`。

下面给一个更贴近 Spring Boot 项目的写法：

```java
package com.llcoding.blog.ai.evaluation;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.evaluation.RelevancyEvaluator;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.ai.evaluation.EvaluationRequest;
import org.springframework.ai.evaluation.EvaluationResponse;
import org.springframework.ai.rag.advisor.RetrievalAugmentationAdvisor;
import org.springframework.ai.vectorstore.VectorStore;

/**
 * RAG 相关性评估测试。
 */
public class KnowledgeQaRelevancyTest {

    private final ChatClient chatClient;
    private final VectorStore vectorStore;
    private final RelevancyEvaluator relevancyEvaluator;

    /**
     * 构造测试类。
     *
     * @param chatClientBuilder ChatClient 构造器
     * @param vectorStore 向量存储
     */
    public KnowledgeQaRelevancyTest(ChatClient.Builder chatClientBuilder,
                                    VectorStore vectorStore) {
        this.chatClient = chatClientBuilder.build();
        this.vectorStore = vectorStore;
        this.relevancyEvaluator = new RelevancyEvaluator(chatClientBuilder);
    }

    /**
     * 验证回答是否和问题及上下文保持相关。
     */
    @Test
    void shouldReturnRelevantAnswer() {
        String question = "退款补偿任务失败后，应该优先检查哪些表和日志？";

        RetrievalAugmentationAdvisor ragAdvisor = RetrievalAugmentationAdvisor.builder()
            .documentRetriever(builder -> builder.vectorStore(vectorStore))
            .build();

        ChatResponse chatResponse = chatClient.prompt()
            .user(question)
            .advisors(ragAdvisor)
            .call()
            .chatResponse();

        EvaluationRequest evaluationRequest = new EvaluationRequest(
            question,
            chatResponse.getMetadata().get(RetrievalAugmentationAdvisor.DOCUMENT_CONTEXT),
            chatResponse.getResult().getOutput().getText()
        );

        EvaluationResponse evaluationResponse = relevancyEvaluator.evaluate(evaluationRequest);

        assertThat(evaluationResponse.isPass()).isTrue();
    }
}
```

这段示例想表达的重点有三个：

1. 评估不是替代真实调用，而是对真实调用结果做二次验证。
2. 你要尽量复用真实检索上下文，而不是临时手写一份假上下文。
3. `isPass()` 这种布尔结论很适合先做最小回归门槛。

### 示例三：用 `FactCheckingEvaluator` 查“看似合理的幻觉”

如果你的问题不是“答偏了”，而是“答得很像，但细节可能是编的”，更适合接 `FactCheckingEvaluator`。

```java
package com.llcoding.blog.ai.evaluation;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;

import org.junit.jupiter.api.Test;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.evaluation.FactCheckingEvaluator;
import org.springframework.ai.document.Document;
import org.springframework.ai.evaluation.EvaluationRequest;
import org.springframework.ai.evaluation.EvaluationResponse;

/**
 * 基于上下文的事实核查测试。
 */
public class KnowledgeQaFactCheckingTest {

    private final FactCheckingEvaluator factCheckingEvaluator;

    /**
     * 构造事实核查测试类。
     *
     * @param chatClientBuilder ChatClient 构造器
     */
    public KnowledgeQaFactCheckingTest(ChatClient.Builder chatClientBuilder) {
        this.factCheckingEvaluator = FactCheckingEvaluator.builder(chatClientBuilder).build();
    }

    /**
     * 验证回答中的关键事实是否被资料支持。
     */
    @Test
    void shouldRejectUnsupportedClaim() {
        List<Document> context = List.of(
            new Document("退款网关连续失败三次后，会生成退款补偿任务，并由 refund_retry_job 在 5 分钟后重试。")
        );

        String answer = "退款网关失败两次后，会由 refund_retry_job 在 1 分钟后重试。";

        EvaluationRequest request = new EvaluationRequest(
            "退款失败后系统如何补偿？",
            context,
            answer
        );

        EvaluationResponse response = factCheckingEvaluator.evaluate(request);

        assertThat(response.isPass()).isFalse();
    }
}
```

这类测试很适合抓下面这种问题：

- 数字被编了；
- 次数被编了；
- 表名、任务名、接口名被模型补错了；
- 规则条件被说反了。

### 示例四：把评估模型单独配置出来

如果你想把“生成模型”和“评估模型”拆开，可以像下面这样做一个独立配置。这里用法是工程思路示例，具体模型与参数要按你当前项目接入的提供方来定。

```java
package com.llcoding.blog.ai.evaluation;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.evaluation.RelevancyEvaluator;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * 评估模型配置。
 */
@Configuration
public class EvaluationConfig {

    /**
     * 构造相关性评估器。
     *
     * @param judgeChatModel 专门用于评估的模型
     * @return 相关性评估器
     */
    @Bean
    public RelevancyEvaluator relevancyEvaluator(ChatModel judgeChatModel) {
        return RelevancyEvaluator.builder(ChatClient.builder(judgeChatModel))
            .build();
    }
}
```

实践上建议注意两点：

- 评估模型优先选更稳定、成本更低、温度更低的配置；
- 不要默认生成模型和评估模型共用同一套“高创造性”参数。

## 什么时候用 `RelevancyEvaluator`，什么时候用 `FactCheckingEvaluator`

可以先用这张表快速判断：

| 你现在最想验证什么 | 更适合先用什么 |
| --- | --- |
| 回答有没有围绕问题和上下文 | `RelevancyEvaluator` |
| 回答中的关键信息有没有资料支撑 | `FactCheckingEvaluator` |
| RAG 检索拿到上下文后，最终答案有没有跑偏 | `RelevancyEvaluator` |
| 回答里有没有编造规则、数字、细节 | `FactCheckingEvaluator` |

如果你的链路比较关键，真实项目里这两类评估经常会组合使用，而不是二选一。

## 常见坑

### 1. 只做字符串包含断言

很多人一开始会写这种测试：

```java
assertThat(answer).contains("退款补偿");
```

这当然不是完全没用，但它只能验证“出现了某几个词”，很难验证：

- 回答是不是答偏了；
- 细节是不是错了；
- 回答是不是被上下文支持。

所以字符串断言更适合作为辅助手段，不适合作为 AI 质量测试的主手段。

### 2. 评估样本全是“最好回答”的问题

如果你的测试问题都很标准、很干净、没有歧义，最后测出来的结果通常会过于乐观。

更有价值的样本通常应该包括：

- 近义问法；
- 长问题；
- 模糊问法；
- 混合多个条件的问题；
- 容易让模型脑补的业务问题。

### 3. 用和生成完全相同的高温参数做评估

Spring AI 的 LLM-as-a-Judge 指南建议评估时尽量保证确定性，比如把温度设为 `0`。

如果你拿一个高温配置去做评估，今天判通过、明天判失败的概率会明显变高，回归测试价值就会下降。

### 4. 评估通过就当成业务绝对正确

`Evaluator` 很有用，但它本质上仍然是“模型评模型”。

所以它更像是：

- 自动化质量门槛；
- 回归测试工具；
- 幻觉筛查器；

而不是法律意义上的最终裁判。

高风险结论、强规则业务、涉及责任归属的结果，仍然要保留程序规则和人工审核。

### 5. 不保存失败样本与上下文

评估失败最有价值的不是“知道失败了”，而是“知道为什么失败”。

建议至少把下面这些信息记下来：

- 原始问题；
- 模型回答；
- 检索上下文；
- 使用的模型与参数；
- 评估结果；
- 失败样本编号。

这样你后面调提示词、换模型、调检索策略时，才能做真正的回归对比。

### 6. 以为评估只和 RAG 有关

虽然官方文档里很多示例和 RAG 结合得很紧，但评估并不只适用于 RAG。

只要你的场景满足下面条件之一，就值得考虑：

- 回答质量会直接影响用户体验；
- 输出容易漂移；
- 换模型、改提示词后需要回归保障；
- 你需要一个自动化“质量闸门”。

## 实践建议

如果你准备在 Spring Boot 项目里认真落地 AI 评估测试，我建议按下面顺序推进：

1. 先选一个业务范围小、上下文清楚的问答场景做样本集。
2. 先上 `RelevancyEvaluator`，解决“答偏”问题。
3. 再补 `FactCheckingEvaluator`，解决“看似相关但细节瞎编”问题。
4. 评估模型尽量单独配置，并把温度降到更稳定的值。
5. 失败样本要长期保留，形成你自己的 AI 回归用例库。
6. 把评估测试放进集成测试或 CI，但不要把它误当成唯一质量标准。

如果你还在做 RAG，建议顺手把向量库和模型依赖放进测试基础设施里。Spring AI 官方文档已经提供了 `spring-ai-spring-boot-testcontainers`，可以帮你把模型服务或向量存储以 Testcontainers 方式接进测试环境，这对集成测试很实用。

## 总结

对 Java / Spring Boot 团队来说，AI 评估测试的意义不是“把测试写得更时髦”，而是让你的 AI 接口从“能说话”走向“更可验证”。

你至少要先建立下面几个认知：

- AI 输出测试不能只看状态码和字符串包含；
- `Evaluator` 的价值在于把“问题、上下文、回答”放在一起判断；
- `RelevancyEvaluator` 更适合看相关性，`FactCheckingEvaluator` 更适合抓无依据细节；
- 评估模型和生成模型可以分开，通常也更稳妥；
- 自动评估很重要，但不等于高风险场景下可以完全取消人工判断。

如果你已经写完第一个 Spring AI 问答接口，那么下一步很值得补上的能力，不一定是再接一个新模型，而是先把评估测试建起来。这样你后面再改提示词、换模型、调 RAG，才不会每次都靠肉眼猜“这次是不是还行”。

## 参考资料

- [Spring AI Reference: Evaluation Testing](https://docs.spring.io/spring-ai/reference/api/testing.html)
- [Spring AI API: Evaluator](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/evaluation/Evaluator.html)
- [Spring AI API: EvaluationRequest](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/evaluation/EvaluationRequest.html)
- [Spring AI API: FactCheckingEvaluator](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/chat/evaluation/FactCheckingEvaluator.html)
- [Spring AI Guide: LLM Response Evaluation with LLM-as-a-Judge](https://docs.spring.io/spring-ai/reference/guides/llm-as-judge.html)
- [Spring AI Reference: Testcontainers](https://docs.spring.io/spring-ai/reference/api/testcontainers.html)
