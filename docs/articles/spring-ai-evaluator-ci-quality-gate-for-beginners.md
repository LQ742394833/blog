---
title: Spring AI Evaluator 入门：把 RAG 质量门禁接进 CI
description: 用 Spring AI Evaluator 检查相关性与事实一致性，把“看起来能答”变成可回归的质量门禁。
date: 2026-10-15
tags:
  - Spring AI
  - RAG
  - 评测
  - CI
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L2-实战
articleType: practice
---

# Spring AI Evaluator 入门：把 RAG 质量门禁接进 CI

RAG 应用最容易出现一种错觉：接口返回了 200，答案也像人话，于是大家就以为它“工作正常”。真正上线后，问题往往来自检索上下文不相关、回答超出证据，或者一次 Prompt 改动让旧问题集整体退化。

本文用 Spring AI 的 `Evaluator`、`EvaluationRequest` 和 `RelevancyEvaluator` 设计一条面向 Java 初学者的最小评测流水线：先固定样本，再让评测器输出结构化结果，最后把失败样本变成 CI 的质量门禁。评测器本身也会调用模型，因此它不是数学证明，而是需要校准和抽样复核的工程信号。

## 一、背景：为什么“接口能返回”不等于质量合格

一个典型 RAG 请求大致经历三步：用户提问、向量库召回资料、模型根据资料生成回答。任何一步变化都可能改变最终质量：

- 切分策略或 Embedding 模型变化，导致召回上下文不再相关。
- Prompt 变化，让模型忽略了资料中的限制条件。
- 模型版本变化，回答更流畅，却更容易补充未经证实的内容。

单元测试擅长验证 Java 代码的确定性逻辑，却无法直接判断一句自然语言回答是否“有依据”。因此需要单独的评测层，把用户问题、检索上下文和模型回答一起交给评测器检查。

## 二、先理解三个对象

### 1. EvaluationRequest：一次评测的输入

Spring AI 官方评测 API 使用 `EvaluationRequest` 携带三类信息：原始用户问题 `userText`、检索得到的资料列表 `dataList`，以及待检查的回答 `responseContent`。

### 2. Evaluator：评测策略的接口

`Evaluator` 是一个函数式接口，输入评测请求并返回 `EvaluationResponse`。这让业务代码可以替换评测策略，而不必把评测提示词散落在测试类中。

### 3. RelevancyEvaluator 与 FactCheckingEvaluator

`RelevancyEvaluator` 关注回答是否围绕问题和上下文；`FactCheckingEvaluator` 关注回答中的陈述是否能被给定资料支持。两者解决的问题不同：相关，不代表事实正确；事实有依据，也不代表回答完整回答了用户问题。

## 三、什么时候适合做评测，什么时候不要强行做

适合：

- RAG 知识库会持续更新，需要比较索引或切分策略。
- Prompt、模型或检索参数经常变更，需要回归检查。
- 有一批真实用户问题，可以脱敏后形成固定评测集。

不适合直接依赖评测器的场景：

- 财务、医疗、合规等高风险结论。评测只能做辅助信号，仍要人工或规则审核。
- 没有明确参考资料的问题。没有上下文时，事实性评测无法判断“依据是什么”。
- 只跑一两个样本就决定发布。小样本容易把随机性误当趋势。

## 四、最小 Spring Boot 示例

下面的代码展示如何把一条 RAG 结果交给 `RelevancyEvaluator`。示例假设 `ChatClient` 已按项目现有方式配置，评测模型可以与生成模型相同，但生产环境更建议单独选择成本和稳定性合适的评测模型。

```java
package com.example.ai.evaluation;

import java.util.List;
import java.util.stream.Collectors;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.evaluation.EvaluationRequest;
import org.springframework.ai.evaluation.EvaluationResponse;
import org.springframework.ai.evaluation.Evaluator;
import org.springframework.ai.evaluation.relevancy.RelevancyEvaluator;
import org.springframework.ai.document.Document;
import org.springframework.stereotype.Service;

/**
 * RAG 回答评测服务：将用户问题、检索资料和生成回答交给评测器。
 */
@Service
public class RagEvaluationService {

    private final Evaluator relevancyEvaluator;

    /**
     * 创建相关性评测器。
     *
     * @param evaluationChatClient 用于执行评测提示词的 ChatClient
     */
    public RagEvaluationService(ChatClient evaluationChatClient) {
        this.relevancyEvaluator = new RelevancyEvaluator(evaluationChatClient);
    }

    /**
     * 评测一次 RAG 回答是否与问题及上下文相关。
     *
     * @param question 用户原始问题
     * @param documents 检索得到的上下文资料
     * @param answer RAG 生成的最终回答
     * @return 包含通过状态、评分和反馈信息的评测结果
     */
    public EvaluationResponse evaluate(String question, List<Document> documents, String answer) {
        EvaluationRequest request = new EvaluationRequest(question, documents, answer);
        return relevancyEvaluator.evaluate(request);
    }
}
```

`EvaluationResponse` 中的通过状态和反馈应被记录到测试报告，而不是直接当成线上用户可见的答案。评测调用失败时，测试应失败并暴露原因，不要悄悄把它当成“通过”。

## 五、把评测变成 CI 质量门禁

推荐把评测集放在版本库中，例如 `src/test/resources/evaluation/rag-cases.jsonl`。每行包含问题、期望覆盖的资料标识和待测回答输入。测试流程可以按下面的顺序实现：

1. 固定测试集版本，并记录模型、Prompt、检索参数。
2. 调用真实检索链路，得到上下文和回答。
3. 调用 `Evaluator`，保存通过状态、分数和反馈。
4. 统计整体通过率，并检查关键样本是否全部通过。
5. 低于门槛时让 CI 失败，同时保留失败样本供人工复核。

```java
@Test
void ragQualityGate() {
    List<EvaluationCase> cases = evaluationCaseRepository.load("v2026-10-15");
    List<EvaluationResponse> responses = cases.stream()
            .map(this::runAndEvaluate)
            .collect(Collectors.toList());

    long passed = responses.stream().filter(EvaluationResponse::isPass).count();
    double passRate = (double) passed / responses.size();

    assertThat(passRate)
            .as("RAG 评测通过率")
            .isGreaterThanOrEqualTo(0.85D);
}
```

这里的 `0.85` 只是示例，不是 Spring AI 的默认标准。团队应根据业务风险、样本规模和人工复核结果确定门槛，并同时设置“关键问题不得失败”的硬规则。

## 六、常见坑

### 把评测模型当成绝对裁判

模型裁判会受到提示词、模型版本和上下文顺序影响。应保留人工标注的小样本，定期计算评测器与人工结论的一致性。

### 只测最终答案，不保存上下文

没有上下文就无法解释失败来自召回还是生成。评测记录至少要包含文档标识、检索分数、Prompt 版本和模型版本。

### 把通过率当成唯一指标

通过率可能掩盖少数高风险失败。建议组合使用相关性、事实一致性、关键样本通过率、延迟和成本等指标。

### 在 CI 中无限调用线上模型

评测集应控制规模，并为 CI 使用固定环境或预算上限。大型评测可以异步运行，合并请求只跑小型冒烟集。

## 七、实践建议

- 从 20～50 条脱敏真实问题开始，先建立人工基线，再设置门槛。
- 将评测集、Prompt、检索参数和模型标识一起版本化。
- 对失败结果保存可复现信息，避免只在日志里打印一句“评测失败”。
- 评测器通过不代表可以绕过安全、权限和业务规则校验。
- 当评测结果与人工判断长期偏离时，优先修正评测提示词和样本，而不是盲目调高阈值。

## 总结

Spring AI 的 `Evaluator` 提供了一个清晰的评测边界：用 `EvaluationRequest` 统一输入，用专门的评测器检查相关性或事实一致性，再把结果接入测试和 CI。它不能替代人工验收，也不能证明模型“永远正确”，但能让 Prompt、模型和 RAG 参数的变化留下可比较、可回归的质量信号。

## 参考资料

- [Spring AI Evaluation Testing 官方文档](https://docs.spring.io/spring-ai/reference/api/testing.html)
- [Spring AI Concepts：Evaluating AI responses](https://docs.spring.io/spring-ai/reference/concepts.html)
- [Spring AI Evaluator API 文档](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/evaluation/Evaluator.html)
