---
title: Spring AI 评测集版本治理入门：别让测试样本边改边测
description: 面向 Java 与 Spring Boot 初学者，讲清 AI 评测样本如何冻结版本、划分数据集并接入 Spring AI Evaluator，避免指标不可复现和测试数据泄漏。
date: 2026-09-01
tags:
  - Spring AI
  - AI 评测
  - LLM
  - Spring Boot
  - 测试工程
  - 数据治理
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L2-实战
articleType: practice
---

# Spring AI 评测集版本治理入门：别让测试样本边改边测

团队第一次给 AI 应用做评测，常见做法是维护一份 JSON：答错一道就改一道，模型升级后再运行一次。几轮之后，分数可能越来越高，却没人能回答：这次与上次测的是不是同一批问题？提示词作者是否已经看过全部答案？生产用户的新问法是否被覆盖？

解决办法不是先引入复杂平台，而是把评测集当成代码制品治理：**样本有稳定身份，发布版本不可变，开发集与保留测试集分离，每次结果都绑定数据集、模型、提示词和知识库版本。** Spring AI 的 `Evaluator` 可以执行相关性或事实性判断，但样本生命周期、版本和发布门禁仍应由应用负责。

## 背景与问题：为什么同一个百分比不能直接比较

假设上周 `prompt-v7` 在 100 条样本上通过 82 条，本周 `prompt-v8` 通过 88 条。只有同时满足以下条件，`82% -> 88%` 才有比较意义：

- 使用相同且未被偷偷修改的样本版本；
- 模型、参数、检索索引与工具集合可追溯；
- 评分规则和 Judge 模型没有变化；
- 超时、限流和解析失败没有被当成“不参与统计”；
- 样本分布与真实业务场景仍大致一致。

如果一边改提示词，一边删除失败样本或补充更容易的问题，指标上涨只是测试基准发生了变化。AI 输出又具有非确定性，即使温度较低，也不应把单次通过当成绝对事实。

## 核心概念：先把四类对象分清

| 对象 | 典型内容 | 是否允许原地修改 |
| --- | --- | --- |
| 样本 | 用户问题、上下文、期望约束、标签 | 草稿阶段可以 |
| 数据集版本 | 一组已确定样本 ID 与内容哈希 | 发布后不允许 |
| 运行配置 | 模型、提示词、知识库、Judge、参数版本 | 每次运行固定 |
| 评测结果 | 每条样本的状态、得分、理由、耗时 | 只追加，不覆盖 |

这里最重要的是“版本”不是文件名上的日期，而是一份不可变清单。修正错别字也会改变模型输入，因此应发布新版本，而不是悄悄覆盖旧版本。

### 开发集、验证集和保留测试集

- **开发集**：开发者可以查看并反复运行，用于定位问题、调提示词和写规则。
- **验证集**：用于选择候选方案，可以定期运行，但不应针对单条答案反复调参。
- **保留测试集**：仅在发布门禁执行，尽量限制内容可见范围，防止团队把方案优化成“只会做这套题”。

生产失败案例可以经过脱敏、审核和去重后进入下一版数据集，但不能直接回填到当前版本再重算旧分数。

## 适用场景与不适用场景

### 适合使用

- 模型、Prompt、RAG 切分或检索参数需要升级；
- AI 功能进入 CI、灰度发布或生产门禁；
- 多个团队需要比较实验结果；
- 需要复盘某次质量回退是模型变化还是数据变化；
- 医疗、金融、政务等场景需要保留评测证据。

### 暂时不必建设完整平台

- 只有几条探索性 Prompt，尚未形成稳定业务目标；
- 一次性的内部演示，没有发布决策；
- 纯规则逻辑已经能用普通单元测试精确验证。

即使处于原型期，也建议至少保留样本 ID、输入、期望和运行配置。不要只在聊天窗口里凭印象比较答案。

## 工程落地：一条可追溯的评测链路

推荐把流程拆成七步：

1. 从真实业务分类、历史问题和风险场景中整理候选样本。
2. 完成脱敏、去重、标签和预期约束审核。
3. 发布不可变的数据集版本，保存样本清单与内容哈希。
4. 创建评测运行，固定生成模型、Prompt、知识库和 Judge 配置。
5. 对每条样本记录通过、失败或基础设施错误，不能静默丢弃错误。
6. 按场景标签分别统计，不只看一个总平均数。
7. 发布决策引用完整运行记录；新增失败案例进入下一个数据集版本。

### 最小数据模型

```java
/**
 * AI 评测样本。
 *
 * @param sampleId 样本稳定标识
 * @param question 用户问题
 * @param context 经过审核的参考上下文
 * @param expectedFact 必须被上下文支持的关键事实
 * @param scene 业务场景标签
 */
public record EvaluationSample(
        String sampleId,
        String question,
        String context,
        String expectedFact,
        String scene) {
}

/**
 * 一次评测运行使用的不可变配置。
 *
 * @param datasetVersion 数据集发布版本
 * @param datasetDigest 数据集清单内容摘要
 * @param modelId 生成模型标识
 * @param promptVersion 提示词版本
 * @param knowledgeVersion 知识库或索引版本
 * @param judgeModelId 评分模型标识
 */
public record EvaluationRunConfig(
        String datasetVersion,
        String datasetDigest,
        String modelId,
        String promptVersion,
        String knowledgeVersion,
        String judgeModelId) {
}
```

不要只保存 `modelId`。模型别名可能由供应商更新，能取得固定快照或具体版本时应一并记录；无法固定时，应明确记录请求时间和供应商返回的模型标识，不要伪造精确版本。

## 使用 Spring AI Evaluator 执行单条评测

截至 2026 年 9 月，Spring AI 2.0.1 官方文档提供统一的 `Evaluator` 接口，以及 `RelevancyEvaluator` 和 `FactCheckingEvaluator`。前者判断回答是否与问题及上下文相关，后者判断声明能否被上下文支持。它们解决“怎样评分一次响应”，不负责“怎样管理一套评测集”。

下面示例展示如何把生成与评估分开。为便于阅读，省略 Bean 配置和持久化代码：

```java
import java.util.List;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.document.Document;
import org.springframework.ai.evaluation.EvaluationRequest;
import org.springframework.ai.evaluation.EvaluationResponse;
import org.springframework.ai.evaluation.RelevancyEvaluator;
import org.springframework.stereotype.Service;

/**
 * 基于 Spring AI 执行单条评测。
 * 生成客户端与评分客户端分离，避免把同一个客户端配置误当作固定评测环境。
 */
@Service
public class AiEvaluationService {

    private final ChatClient generationClient;
    private final RelevancyEvaluator relevancyEvaluator;

    /**
     * 创建评测服务。
     *
     * @param generationClient 被测应用使用的生成客户端
     * @param judgeClientBuilder 专用于评分的客户端构建器
     */
    public AiEvaluationService(
            ChatClient generationClient,
            ChatClient.Builder judgeClientBuilder) {
        this.generationClient = generationClient;
        this.relevancyEvaluator = new RelevancyEvaluator(judgeClientBuilder);
    }

    /**
     * 执行一条相关性评测。
     *
     * @param sample 已发布数据集中的样本
     * @return Spring AI 评测响应，包含是否通过等结果
     */
    public EvaluationResponse evaluate(EvaluationSample sample) {
        String answer = generationClient.prompt()
                .system("只能依据给定资料回答；资料不足时明确说明无法确认。")
                .user(userSpec -> userSpec.text("""
                        资料：
                        {context}

                        问题：
                        {question}
                        """)
                        .param("context", sample.context())
                        .param("question", sample.question()))
                .call()
                .content();

        EvaluationRequest request = new EvaluationRequest(
                sample.question(),
                List.of(new Document(sample.context())),
                answer);

        // MAIN：评分失败与模型调用异常必须进入结果记录，不能从分母中消失。
        return relevancyEvaluator.evaluate(request);
    }
}
```

示例中的系统提示词只是演示约束，不等于事实校验。高风险业务应同时增加确定性规则、人工复核或领域验证器。LLM Judge 也可能有偏差，尤其可能偏好与自身风格相似的答案。

## 在 JUnit 中固定版本并拒绝“脏数据集”

数据集发布后，CI 应先验证清单摘要，再执行成本更高的模型评测：

```java
import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.List;

import org.junit.jupiter.api.Test;

/**
 * AI 数据集版本一致性测试。
 */
class EvaluationDatasetTest {

    /**
     * 验证发布清单未被原地修改。
     *
     * @throws Exception 摘要算法不可用时直接暴露环境错误
     */
    @Test
    void shouldMatchPublishedDatasetDigest() throws Exception {
        List<EvaluationSample> samples = EvaluationDatasetLoader.load("rag-support-v12.jsonl");
        String canonicalContent = EvaluationDatasetSerializer.toCanonicalJsonLines(samples);
        String actualDigest = HexFormat.of().formatHex(
                MessageDigest.getInstance("SHA-256")
                        .digest(canonicalContent.getBytes(StandardCharsets.UTF_8)));

        // MAIN：摘要变化说明样本内容已经变化，应发布新版本而不是覆盖旧基线。
        assertThat(actualDigest)
                .isEqualTo("由发布流程生成并登记的 SHA-256 摘要");
    }
}
```

`EvaluationDatasetLoader` 和 `EvaluationDatasetSerializer` 表达的是项目内的数据集读取与规范化职责，不是 Spring AI 内置 API。实际项目应复用已有 JSON 工具并固定字段顺序、换行和字符编码；否则相同语义也可能得到不同摘要。示例摘要是占位说明，不能原样用于生产。

## 指标设计：总通过率远远不够

至少同时观察以下维度：

| 指标 | 回答的问题 |
| --- | --- |
| 场景通过率 | 订单、售后、权限等场景是否出现局部退化 |
| 严重缺陷数 | 是否生成越权建议、虚构事实或危险动作 |
| 拒答准确性 | 有答案时是否误拒答，无答案时是否硬答 |
| 基础设施错误率 | 超时、限流、解析错误是否污染质量结论 |
| 成本与延迟分位数 | 质量提升是否换来不可接受的成本或响应时间 |
| 多次运行稳定性 | 同一配置重复运行时波动是否过大 |

发布门禁应先定义业务底线，例如“权限场景严重缺陷必须为 0，售后场景通过率不得低于当前生产基线”。不要等看到结果后再临时选择最有利的阈值。

## 常见坑

### 1. 答错就修改当前样本

修复错误标注没有问题，但必须发布新版本，并保留旧版本的运行结果。否则历史指标无法复现。

### 2. 把生产日志直接变成评测集

日志可能包含个人信息、密钥、内部指令和恶意输入。进入评测集前必须脱敏、去重、审核授权与保留期限；不能把生产数据整包复制到开发环境。

### 3. 调 Prompt 的人看过全部保留答案

这会让测试集逐渐变成开发集。应限制保留集权限，由独立流程运行，并定期引入未见过的新样本。

### 4. 只用 LLM-as-a-Judge

精确字段、金额、状态码、工具参数和权限规则更适合确定性断言。LLM Judge 适合处理相关性、完整性和表达质量，但要记录 Judge 模型与提示词版本，并抽样人工校准。

### 5. 把异常样本从分母删除

超时、限流和响应解析失败也是发布风险。它们应单独归类为 `INFRA_ERROR` 或 `PARSE_ERROR`，并计入运行完整性指标，而不是静默跳过。

### 6. 只保留一个总分

总分可能掩盖低频高风险场景。每个样本都应带稳定标签，并按场景、语言、用户类型和风险等级分层统计。

### 7. 认为固定温度就能完全复现

模型服务、检索结果和后端实现仍可能变化。固定参数只能降低随机性，不能替代运行配置、知识库快照和多次采样记录。

## 实践建议

1. 先从 20～50 条高价值样本开始，覆盖正常问题、无答案问题和危险边界。
2. 为样本分配稳定 ID；内容修改时保留 ID 的演进关系，但发布新数据集版本。
3. 使用 JSONL、数据库或对象存储均可，关键是发布后只读、可校验摘要。
4. 把数据集版本、Prompt 版本、生成模型、Judge 模型和知识库版本写入同一运行记录。
5. 同时使用确定性断言与 Spring AI `Evaluator`，不要用一个 Judge 包办全部质量判断。
6. 把基础设施错误单独统计，并设置运行完整性门槛。
7. 对高风险失败保留样本级证据，但只保存必要字段并执行脱敏与访问控制。
8. 定期检查样本分布是否仍接近生产流量；旧基准可以保留，但不能代表永远有效。

## 总结

AI 评测的可信度，首先取决于“测了什么”，其次才是“怎样打分”。一套可用的工程方案应该做到：样本有稳定身份、数据集版本不可变、开发集与保留集分离、每次运行绑定完整配置、异常不从分母消失、指标按业务风险分层。

Spring AI 的评估器适合成为执行层的一部分，但不会替你完成数据集治理。对 Java / Spring Boot 团队，最稳妥的起点是把数据集清单和运行配置纳入现有 Git、数据库与 CI 流程，再根据规模决定是否建设专用评测平台。

## 参考资料

- [Spring AI Reference：Evaluation Testing](https://docs.spring.io/spring-ai/reference/api/testing.html)
- [Spring AI API：Evaluator](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/evaluation/Evaluator.html)
- [Spring AI Reference：LLM Response Evaluation with LLM-as-a-Judge](https://docs.spring.io/spring-ai/reference/guides/llm-as-judge.html)
- [NIST AI Resource Center](https://airc.nist.gov/)
- [NIST AI 600-1：Generative Artificial Intelligence Profile](https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.600-1.pdf)
