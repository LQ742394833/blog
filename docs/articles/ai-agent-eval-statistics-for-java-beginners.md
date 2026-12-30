---
title: AI Agent 评测统计入门：20 条样本跑出的 87 分，别急着当真
description: 面向 Java 与 Spring Boot 开发者，讲清评测分数的两个方差来源、成对比较为什么优于两次独立跑分、如何用多次运行与波动带做出"显著不劣于"的发布决策。
date: 2026-10-09
tags:
  - AI Agent
  - LLM
  - Evaluation
  - Data Analysis
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI Agent 评测统计入门：20 条样本跑出的 87 分，别急着当真

两个候选版本各跑一遍 20 条样本的评测集：旧版 84.2 分，新版 85.1 分。你发布新版。第二天重跑一遍：新版 83.6，旧版 84.9。你发布错了。

这个场景里没有任何人做错计算——错的是把一次运行的分数当成了确定值。评测分数是**随机变量**：模型输出有随机性，评测集是对真实请求总体的抽样，两重方差叠加之后，小样本上的小分差大多落在噪声里。本博客已有多篇文章讲评测的"执行"（Spring AI 评估测试、轨迹评估）和"判断手段"（模型裁判），本文补上最后一块：**怎么读分数、怎么做决策**。面向有 Java / Spring Boot 基础的读者；文中方法为工程化的统计常识，不涉及严格的假设检验推导。

## 背景：两个方差来源，一个决策陷阱

一次评测分数的波动来自两层：

- **运行方差**：模型输出是采样的。同一个版本跑两次评测，单条样本的分数就可能不同；裁判模型本身也有波动（《AI Agent 模型裁判入门》里的位置偏置就是波动的一种）。
- **抽样方差**：评测集是总体的样本。20 条样本上 1 分的优势，换 20 条别的样本可能变成落后 1 分——样本越小，"分数"对"真实水平"的代表性越差。

两层方差叠加的结果是一个决策陷阱：**小样本上的小分差几乎不携带信息，但它看起来像证据**。团队在 84.2 与 85.1 之间反复横跳，每次"改进"其实是噪声重排。业界评估方法论的共同建议是：把"看数据"当成主要工作（Hamel Husain 的 Evals 文章强调多看失败样本、用精确率召回率而非原始一致率做类别不平衡下的判断），而统计上的严谨性正是"看数据"的一部分——看分数的**分布**，不只是看一个点。

## 核心概念：三个基本功

### 基本功一：先测自己的噪声，再比较版本

在比较任何两个版本之前，先回答一个问题：**同一个版本自己重跑一遍，分数会差多少？**

做法：同一版本、同一评测集，连续跑 3~5 次，记录每次的总分。这组数字的波动幅度就是这个评测体系在本任务上的"噪声带"。之后的版本比较，差距小于噪声带的，一律视为"没有结论"。

这个步骤只需做一次（评测集或模型大改后重做），却能给团队建立一个关键直觉：**你们的评测到底能分辨多大的差距**。20 条样本的评测可能连 3 分的差距都分辨不了；200 条样本可能 1 分就有意义。

### 基本功二：成对比较优于两次独立跑分

比较两个版本时，**在同一条样本上对比两个版本的表现**，而不是"版本 A 跑一遍得 84，版本 B 跑一遍得 85"。原因：评测集里的样本有难有易，两次独立运行时样本组成相同（同一评测集），但逐条配对能让你看到**每条样本上是改善还是劣化**——平均分相同的情况下，"十条样本全部微升"和"五条大升五条大降"是完全不同的两个结果，后者往往意味着新版本修好了 A 类问题、弄坏了 B 类问题。

这个思路与《AI Agent 模型裁判入门》的成对评审一脉相承：模型裁判在单条样本上择优，统计层在评测集上逐样本配对。另外记得裁判本身有波动，重要结论要复评（《模型裁判入门》的交换位置原则）。

### 基本功三：用"显著不劣于"做发布决策

把前两条合起来，发布门禁的规则从"新版本分数必须更高"改成：

| 逐样本配对结果 | 决策 |
| --- | --- |
| 平均差距明显超出噪声带，且方向为正 | 可发布，仍需看回归的样本 |
| 平均差距在噪声带内 | 视为持平；默认不放行"打平"当"改进" |
| 平均差距明显超出噪声带，且方向为负 | 拒绝发布 |

"显著不劣于"（不比线上版差，超出噪声带才算差）比"必须更优"更适合作为门禁：它不会因为噪声内的微小落后卡死迭代，也不会放行噪声内的实际劣化。严格的显著性检验（配对检验、自助法）可以做，但工程上先做到"多次运行 + 逐样本配对 + 波动带"，已经胜过大多数"跑一遍看总分"的团队。

## 适用场景与不适用场景

### 适用场景

- 版本发布的门禁决策：新提示词、新模型、新工具版本是否上线。
- 评测集本身的改进评估：扩了 100 条样本，评测体系的噪声带变小了吗。
- 指标看板的解读：周报里 87 分和上周 86 分到底有没有意义。
- 模型或供应商迁移决策：切换前后质量的统计对比。

### 不适用场景

- **差距远超噪声带的悬殊对比**：87 分对 60 分不需要任何统计检验，直接下结论。
- **开放性质量的主观判断**：统计能告诉你分数稳不稳，不能告诉你"哪种回答风格用户更喜欢"——那是人工评审与反馈闭环的事。
- **全量评测**：如果评测覆盖了全部可能输入（极少见），没有抽样方差，只剩运行方差，方法相应简化。
- **样本量实在无法增加**：噪声带大到什么都分不出来时，正确的结论是"先扩充评测集"，而不是换个统计方法硬算。

## 工程落地：配对比较器与多次运行

延续本博客的一贯边界：**结论必须显式（改善/劣化/噪声内），门禁规则由代码持有**。

### 逐样本配对比较器

```java
package com.llcode.blog.agent.evalstat;

import java.util.List;

/**
 * 单条样本在基线与候选版本上的得分。
 *
 * @param caseId 评测用例标识，两次运行必须同集同序
 * @param baselineScore 基线版本得分
 * @param candidateScore 候选版本得分
 */
public record SamplePair(String caseId, double baselineScore, double candidateScore) {
}

/**
 * 配对比较结论。
 *
 * @param meanDelta 平均差值（候选 - 基线）
 * @param deltaStdDev 逐样本差值的标准差
 * @param improvements 改善样本数
 * @param regressions 劣化样本数
 * @param verdict IMPROVED / REGRESSED / NOISE
 * @param regressedCases 劣化样本清单，供逐条分析
 */
public record PairedComparison(
    double meanDelta,
    double deltaStdDev,
    int improvements,
    int regressions,
    String verdict,
    List<String> regressedCases
) {
}
```

```java
package com.llcode.blog.agent.evalstat;

import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.List;

/**
 * 逐样本配对比较器。
 *
 * <p>核心协作对象：评测 runner 的逐样本分数输出。判定规则：
 * 平均差值超出一个标准差视为真实差距，否则视为噪声。</p>
 */
@Component
public class PairedEvalComparator {

    /**
     * 对两次评测的逐样本分数做配对比较。
     *
     * <p>业务约束：两份分数必须来自同一评测集且样本一一对应；
     * 噪声带取一倍逐样本差值标准差，倍数可按业务风险调整。</p>
     *
     * @param pairs 逐样本得分对
     * @return 配对比较结论
     */
    public PairedComparison compare(List<SamplePair> pairs) {
        int n = pairs.size();
        if (n < 2) {
            throw new IllegalArgumentException("样本数不足，无法估计波动：" + n);
        }

        List<Double> deltas = new ArrayList<>();
        List<String> regressed = new ArrayList<>();
        int improvements = 0;
        int regressions = 0;
        double sum = 0;

        for (SamplePair pair : pairs) {
            double delta = pair.candidateScore() - pair.baselineScore();
            deltas.add(delta);
            sum += delta;
            if (delta > 0) {
                improvements++;
            } else if (delta < 0) {
                regressions++;
                // MAIN：劣化样本逐一登记，平均分看不到它们，逐条分析才能看到。
                regressed.add(pair.caseId());
            }
        }

        double mean = sum / n;
        double variance = 0;
        for (double d : deltas) {
            variance += (d - mean) * (d - mean);
        }
        double stdDev = Math.sqrt(variance / (n - 1));

        // MAIN：平均差距落在噪声带内即为 NOISE，不把随机波动当结论。
        String verdict = Math.abs(mean) > stdDev
            ? (mean > 0 ? "IMPROVED" : "REGRESSED")
            : "NOISE";

        return new PairedComparison(mean, stdDev, improvements, regressions, verdict, regressed);
    }
}
```

### 同版本重复运行：先量噪声

```java
package com.llcode.blog.agent.evalstat;

import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.List;

/**
 * 同版本重复运行器。
 *
 * <p>对同一版本连跑多次，输出总分的均值与波动幅度，
 * 用于确定评测体系自身的噪声带。</p>
 */
@Component
public class RepeatRunRunner {

    private final EvalRunner evalRunner;

    public RepeatRunRunner(EvalRunner evalRunner) {
        this.evalRunner = evalRunner;
    }

    /**
     * 重复执行评测并输出波动报告。
     *
     * @param version 被测版本
     * @param runs 运行次数，建议 3 到 5 次
     * @return 各次总分与均值
     */
    public NoiseReport measureNoise(String version, int runs) {
        if (runs < 2) {
            throw new IllegalArgumentException("至少运行两次才能估计噪声");
        }
        List<Double> scores = new ArrayList<>();
        for (int i = 0; i < runs; i++) {
            // MAIN：同版本重复运行，量出的是评测体系自身的波动。
            scores.add(evalRunner.run(version).totalScore());
        }
        double mean = scores.stream().mapToDouble(Double::doubleValue).average().orElse(0);
        return new NoiseReport(version, scores, mean);
    }
}
```

三个值得注意的工程细节：

- **逐样本配对要求同集同序**：两次运行的分数必须能按 `caseId` 一一对上，这就是评测集版本化（《Spring AI 评测集版本治理入门》）如此重要的原因之一——数据集变了，配对就散了。
- **劣化样本清单比结论更有用**：`regressedCases` 直接指向需要逐条分析的用例，统计负责"有没有问题"，具体问题仍要看数据（反馈闭环的入口）。
- **标准差倍数是风险参数**：示例取一倍标准差为噪声带；门禁更严格的团队可取两倍（更保守、误判更少但更迟钝），倍数应由团队明确写进门禁配置，而不是拍脑袋。

## 与相关机制的区别：六个环节组成评测决策链

| 环节 | 回答的问题 | 本博客对应文章 |
| --- | --- | --- |
| 评测集治理 | 数据从哪来、怎么管版本 | Spring AI 评测集版本治理入门 |
| 评测执行 | 怎么跑、怎么打分 | Spring AI 评估测试入门 |
| 模型裁判 | 开放输出怎么规模化评判 | AI Agent 模型裁判入门 |
| **统计解读（本文）** | **分数差是不是真的** | 本文 |
| 反馈闭环 | 差距背后的具体失败案例 | AI Agent 反馈闭环入门 |
| 生产门禁 | 结论怎么拦住坏版本 | AI Agent 生产发布门禁入门 |

统计解读不产生数据、不产生判定标准，它处在两者之间：上游给分数，下游要决策，它负责回答"这个差距算不算数"。少了这一环，前面精心搭的评测体系会在最后一步被"84.2 对 85.1"这种假精度击穿。

## 常见坑

### 1. 两次独立跑分比版本

各自跑一遍看总分，样本难度差异全部混进结论。**修正方式**：逐样本配对，看差值的分布而不是两个总分的差。

### 2. 单次运行定生死

一次运行就是一个随机采样点，拿它做发布决策等于掷骰子。**修正方式**：门禁用多次运行或逐样本配对，决策规则写进门禁配置。

### 3. 平均分掩盖结构变化

平均分持平，实际是五条大升五条大降——修好一类问题弄坏另一类。**修正方式**：统计改善/劣化样本数，劣化样本逐条归因，聚合数字永远要看破。

### 4. 小样本当全量

20 条样本的 1 分优势被当成可靠结论写进周报。**修正方式**：先量噪声带，噪声带内的差距一律不解读；样本量是评测体系的第一优先投资。

### 5. 在评测集上反复调参选优

同一个评测集既是调参依据又是验收标准，评测分数越来越高，线上表现原地踏步——评测集被"训练"了。**修正方式**：划分开发集与留出集，调参只看开发集，门禁看留出集；评测集定期从线上新样本补充（走脱敏流程，见《AI Agent 反馈闭环入门》）。

### 6. 门禁规则用"必须更高"

噪声内的微小落后被拒、噪声内的实际劣化被放行，规则与统计现实脱节。**修正方式**：门禁语义改为"显著不劣于"，配置化噪声带倍数。

## 实践建议

1. 新评测体系上线后的第一件事：同版本连跑 3~5 次量出噪声带，写进团队文档。
2. 版本比较固定用逐样本配对，比较器作为评测基础设施的一部分长期复用。
3. 发布门禁采用"显著不劣于"语义，噪声带倍数按业务风险显式配置。
4. 每次比较都输出劣化样本清单，统计结论必须能下钻到具体用例。
5. 评测集规模是分辨率：要分辨更小的差距，先扩样本，再谈统计。
6. 划分开发集与留出集，防止评测集被反复调参"训练"。
7. 裁判类分数记得叠加复评（交换位置、多次评审），把裁判自己的波动也纳入噪声带。

## 总结

评测统计的本质，是承认分数是随机变量，并用最小的统计功夫把"真差距"和"噪声"分开：先量自己的噪声带，再逐样本配对比较，最后用"显著不劣于"做门禁决策。工程上要守住四条边界：

- 结论三态显式：改善、劣化、噪声内，不存在"看起来好一点"。
- 配对优于独立：同一样本上比，劣化样本逐条登记。
- 噪声带先行：没量过自己波动的评测体系，没有资格比较版本。
- 评测集防过拟合：开发集调参、留出集验收，数据集定期补充。

守住这条边界，评测分数才从"周报里的装饰数字"变成"发布决策的可信依据"——你为评测体系搭的所有基础设施，最后都在这一步兑现价值。

## 参考资料

- [Hamel Husain：Your AI Product Needs Evals](https://hamel.dev/blog/posts/evals/)
- [Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena（arXiv:2306.05685）](https://arxiv.org/abs/2306.05685)
- [OpenAI：Evals 指南](https://developers.openai.com/api/docs/guides/evals)
