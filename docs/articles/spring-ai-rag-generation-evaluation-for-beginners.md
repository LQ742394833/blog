---
title: Spring AI RAG 生成质量评测入门：相关不等于有依据，别用一个分数判断整条链路
description: 面向 Java / Spring Boot 开发者，拆分 RAG 回答相关性、忠实度与完整性，并用 Spring AI Evaluator 构建可复现的生成质量回归测试。
date: 2026-09-14
tags:
  - Spring AI
  - RAG
  - AI 评测
  - LLM-as-a-Judge
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI RAG 生成质量评测入门：相关不等于有依据，别用一个分数判断整条链路

RAG 接口能返回一段流畅文字，并不代表它真的答对了。检索器可能找错资料，模型也可能在正确资料上补出不存在的细节。若只问“这段回答看起来好吗”，最终得到的分数很难告诉你应该修检索、提示词还是生成模型。

更可执行的做法是把 RAG 评测拆成多个问题：**资料是否与问题相关、回答是否回应问题、回答中的主张是否有资料支持、关键信息是否遗漏**。本文聚焦生成阶段，并用 Spring AI 的 `RelevancyEvaluator` 与 `FactCheckingEvaluator` 搭一条适合 Java 团队的回归测试链路。

## 一、背景：为什么普通单元测试不够

传统业务方法通常有确定输入与确定输出，可以直接比较字段。大模型输出允许多种正确措辞，同一问题两次回答也可能不同，因此逐字比较既脆弱又没有诊断价值。

另一方面，只检查 HTTP 200、答案非空或包含关键词又太宽松。例如资料写着“退款在审核通过后 5 个工作日原路退回”，下面两段回答都包含“退款”和“5 个工作日”：

```text
回答 A：审核通过后，退款将在 5 个工作日内原路退回。
回答 B：提交申请后一定会在 5 个工作日到账，并额外获得补偿。
```

回答 B 相关，但把条件改成了“提交申请后”，还编造了补偿。关键词测试无法识别这种错误。

## 二、先把四个概念分开

RAGAS 论文把 RAG 看作“检索 + 生成”两个模块，并强调应从多个维度评估，而不是压成一个模糊的总分。工程上可以先建立下面的最小模型：

| 维度 | 要回答的问题 | 主要定位哪类问题 |
| :--- | :--- | :--- |
| 上下文相关性 | 检索资料真的有助于回答问题吗 | 查询改写、切片、召回、重排 |
| 回答相关性 | 回答是否直接回应用户问题 | 提示词、模型理解与表达 |
| 忠实度 / 有依据性 | 回答中的主张能否由资料支持 | 幻觉、错误推断、条件丢失 |
| 完整性 | 资料里的必要要点是否都被回答覆盖 | 内容遗漏、上下文过长、生成截断 |

Spring AI 官方 `RelevancyEvaluator` 会结合用户问题、模型回答与上下文判断回答是否相关；`FactCheckingEvaluator` 则判断回答中的主张是否被给定资料支持。后者是“开卷核对”，不是让模型凭自身知识回答冷门事实。

要注意：这两个评估器并不能完整覆盖上表全部维度。尤其是“检索是否召回了应该出现的资料”，仍需要带标准答案或相关文档标注的检索评测集。本站已有[Spring AI RAG 检索评测入门](/articles/spring-ai-rag-retrieval-evaluation-for-beginners)，可与本文组合使用。

## 三、适用场景与不适用场景

### 适合使用

- 企业制度、产品手册、客服知识库等“答案必须以指定资料为准”的场景；
- 模型、提示词、切片策略或重排器升级前的离线回归；
- 需要区分“没答到点”和“没有证据”的质量门禁；
- 已能记录用户问题、检索文档和最终回答的 RAG 链路。

### 不适合直接使用

- 数学计算、规则校验等有确定结果的任务，应优先写普通断言；
- 没有参考资料的开放创作，无法用忠实度判断创意质量；
- 医疗、法律、财务等高风险结论，模型评委不能替代专家审核；
- 在线请求的唯一安全门禁。评估模型同样可能误判，不能把一次 `pass=true` 当作执行高风险写操作的授权。

## 四、用 Spring AI 建立最小评测闭环

Spring AI 的核心接口是 `Evaluator`。输入 `EvaluationRequest` 包含用户问题、支撑资料列表与模型回答，输出 `EvaluationResponse`。下面以“退款规则问答”为例。

### 4.1 保留真实检索上下文

使用 `RetrievalAugmentationAdvisor` 时，官方示例从 `ChatResponse` 元数据中的 `RetrievalAugmentationAdvisor.DOCUMENT_CONTEXT` 取得本次实际送给模型的文档：

```java
@Test
void 回答必须相关且有资料依据() {
    String question = "退款审核通过后多久能到账？";

    ChatResponse response = ChatClient.builder(answerChatModel).build()
        .prompt(question)
        .advisors(ragAdvisor)
        .call()
        .chatResponse();

    // MAIN：评测必须使用本次真实检索上下文，不能换成整份知识库。
    List<Content> context = response.getMetadata()
        .get(RetrievalAugmentationAdvisor.DOCUMENT_CONTEXT);
    String answer = response.getResult().getOutput().getText();

    EvaluationRequest request = new EvaluationRequest(question, context, answer);

    RelevancyEvaluator relevancyEvaluator =
        new RelevancyEvaluator(ChatClient.builder(judgeChatModel));
    FactCheckingEvaluator factCheckingEvaluator =
        FactCheckingEvaluator.builder(ChatClient.builder(judgeChatModel)).build();

    EvaluationResponse relevancy = relevancyEvaluator.evaluate(request);
    EvaluationResponse faithfulness = factCheckingEvaluator.evaluate(request);

    assertThat(relevancy.isPass())
        .as("回答应直接回应用户问题：%s", relevancy.getFeedback())
        .isTrue();
    assertThat(faithfulness.isPass())
        .as("回答中的主张应被检索资料支持：%s", faithfulness.getFeedback())
        .isTrue();
}
```

示例重点不在“一次调用两个模型”，而在于保留三元组：`问题 + 实际检索上下文 + 实际回答`。如果测试时把整份正确文档塞给评估器，即使线上检索根本没有召回它，评测也可能得到虚假的通过结果。

> Spring AI API 会随版本演进。本文示例按当前 2.0.x 官方参考与 Javadoc 编写；落地时请以项目锁定版本的构造器、Builder 和包名为准。

### 4.2 让评估模型与回答模型解耦

回答模型负责生成，评估模型负责判断，两者应该使用独立配置：

```java
@Configuration
class RagEvaluationConfiguration {

    /**
     * 创建专用于离线评测的聊天客户端。
     *
     * @param judgeChatModel 团队固定版本并完成校准的评估模型
     * @return 评测客户端构建器
     */
    @Bean
    ChatClient.Builder judgeChatClientBuilder(
            @Qualifier("judgeChatModel") ChatModel judgeChatModel) {
        // MAIN：评估模型独立升级，避免回答链路配置变化同时污染基准。
        return ChatClient.builder(judgeChatModel);
    }
}
```

不要默认“更便宜的模型一定适合做评委”。模型选择要通过人工标注集校准：先由业务专家给一批样本标出相关、不相关、有依据和无依据，再比较候选 Judge 与人工结论的一致性、漏报率、误报率和成本。

### 4.3 为每个维度保留独立结果

不要只保存 `overallScore=0.82`。至少记录：

```json
{
  "caseId": "refund-001",
  "answerModel": "内部固定版本标识",
  "judgeModel": "内部固定版本标识",
  "relevancyPass": true,
  "faithfulnessPass": false,
  "feedback": "回答增加了资料未说明的补偿承诺"
}
```

这样失败时才能直接定位生成问题。模型名称、提示词版本、知识库快照和评估模板版本也应一并记录，否则下一次分数变化无法复现。

## 五、完整性怎么补上

相关且有依据的回答仍可能漏掉关键条件。最稳定的方法不是再问 Judge 一个笼统问题，而是给关键业务样本维护“必须覆盖的事实点”：

```java
record EvaluationCase(
    String caseId,
    String question,
    List<String> requiredFacts
) {
}

@Test
void 退款回答必须覆盖到账条件和时间() {
    String answer = ragService.answer("退款审核通过后多久能到账？");

    // MAIN：确定性业务事实优先用普通断言，不交给模型评委猜测。
    assertThat(answer).contains("审核通过");
    assertThat(answer).contains("5 个工作日");
    assertThat(answer).contains("原路退回");
}
```

若允许大量同义表达，可以把“必要事实点”写成结构化清单，让 Judge 逐项返回 `SUPPORTED / MISSING / CONTRADICTED`，但应固定 JSON Schema，并保留原始判定理由供抽查。

## 六、从测试样本到发布门禁

一套可落地的流程可以分四层：

1. **确定性测试**：接口、Schema、权限过滤、引用 ID、金额和日期等硬规则；
2. **检索评测**：Recall@K、MRR、nDCG，定位召回与排序问题；
3. **生成评测**：相关性、忠实度、完整性，定位回答问题；
4. **人工抽检**：覆盖高风险、边界样本以及 Judge 与规则冲突的案例。

发布时比较候选版本与当前基线，而不是规定一个适用于所有业务的神奇阈值。门禁应同时关注平均通过率与关键样本：普通问答整体上升，但“退款条件”这类关键样本从通过变为失败，仍应阻止发布。

## 七、常见坑

### 1. 让同一个模型生成并评价自己

自评容易继承相同偏好和盲点。离线回归优先使用独立 Judge，并用人工样本校准；资源有限时至少固定 Judge 配置，不要随回答模型一起升级。

### 2. 把相关性当成忠实度

一段回答可以非常切题，却包含资料没有支持的承诺。相关性回答“有没有答题”，忠实度回答“有没有证据”，两项必须分开。

### 3. 只看一次评测结果

Judge 也是概率模型。关键版本可以重复评测并观察结论稳定性，但不要用多数投票掩盖模糊标准。若同一案例频繁翻转，应先改写评估规则或交给人工，而不是无限增加投票次数。

### 4. 用生产知识库代替当次上下文

忠实度只应检查模型当时真正看到的资料。否则评估器可能从“模型没有拿到的证据”中替错误回答辩护。

### 5. 只保留通过率，不保留证据

没有问题、上下文、回答、Judge 配置和反馈的分数不可审计，也很难复现。评测记录应按运行快照归档，敏感资料则按权限和保留期治理。

### 6. 让 LLM Judge 代替全部断言

订单号、金额、权限范围、工具调用和引用来源都有确定性检查方式。能用代码精确判断的规则，应优先用代码；Judge 留给语义相关性和自然语言支持关系。

## 八、实践建议

- 从 30～50 条真实高价值问题起步，覆盖正常、边界、拒答和冲突资料；
- 每个案例保存知识库快照或文档版本，避免基准随内容更新悄悄漂移；
- 将检索指标与生成指标分开报表，先定位模块再调整参数；
- 评估模板进入版本管理，修改模板等同修改测试逻辑；
- 对 Judge 的误报和漏报定期抽样复核，建立与人工标注的一致性基线；
- 线上可做低比例异步评测用于发现漂移，但高风险动作仍由确定性规则和人工审批控制；
- 预算有限时先评关键样本和变更影响范围，不必每次全量调用 Judge。

## 九、总结

RAG 评测最重要的不是找到一个万能分数，而是把故障拆到可修复的层次：检索资料不相关，去修召回和重排；回答没有回应问题，去修提示词或模型；回答没有资料依据，去修生成约束与拒答；关键事实遗漏，补确定性事实点或结构化完整性评测。

Spring AI 的 `Evaluator`、`RelevancyEvaluator` 和 `FactCheckingEvaluator` 提供了一个轻量入口，但工程质量来自评测集版本、真实上下文、独立 Judge、人工校准与分维度报告。把这些基础打稳，模型升级才会从“凭感觉上线”变成可解释、可回归的工程流程。

## 参考资料

- [Spring AI 官方文档：Evaluation Testing](https://docs.spring.io/spring-ai/reference/api/testing.html)
- [Spring AI 官方指南：LLM Response Evaluation with LLM-as-a-Judge](https://docs.spring.io/spring-ai/reference/guides/llm-as-judge.html)
- [Spring AI 2.0.x Javadoc：Evaluator](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/evaluation/Evaluator.html)
- [Spring AI 2.0.x Javadoc：FactCheckingEvaluator](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/chat/evaluation/FactCheckingEvaluator.html)
- [RAGAS: Automated Evaluation of Retrieval Augmented Generation](https://arxiv.org/abs/2309.15217)
- [ARES: An Automated Evaluation Framework for Retrieval-Augmented Generation Systems](https://arxiv.org/abs/2311.09476)
