---
title: AI Agent 模型裁判入门：让模型给模型打分前，先把它校准
description: 面向 Java 与 Spring Boot 开发者，讲清 LLM-as-a-Judge 的三种裁判形式、位置偏置、冗长偏置与自我偏好的缓解方法，以及如何用交换位置与人工校准让裁判结论可信。
date: 2026-09-27
tags:
  - AI Agent
  - LLM
  - Evaluation
  - LLM-as-a-Judge
  - Spring AI
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI Agent 模型裁判入门：让模型给模型打分前，先把它校准

评测流水线一路绿灯，上线三天用户投诉比上一版还多。回看评测记录：裁判模型给每个候选版本都打了 8 分以上。你花一周搭好的自动评测，输给了一个没被校准过的裁判。

开放性输出的质量没法用确定性断言穷举（"回答更有帮助"写不成 `assertEquals`），人工标注又贵又慢。用模型给模型打分——LLM-as-a-Judge——是当前规模化评测的主流答案，研究也支持这条路：强模型裁判与人类偏好的一致率可以超过 80%，接近人类标注员之间的共识水平。但这个"80%"有前提，论文同时发现了位置偏置、冗长偏置和自我偏好这三类系统性的坑。本文面向有 Java / Spring Boot 基础、已经在用或准备用模型裁判的读者，讲清裁判形式怎么选、偏置怎么缓解，以及上岗前必须做的校准。

## 背景：裁判不是又一个提示词，是一个待验收的组件

很多团队引入模型裁判的方式是：复制一段"请给以下回答打分"的提示词，接到评测脚本里跑分。这相当于引入了一个没有任何入职考核的评审员：

- 它给的分**可信吗**？换个答案顺序会不会改判？
- 它**偏心吗**？是不是谁的回答长就给谁高分？
- 它**和自己人熟吗**？被评对象恰好是同一家模型时还能保持中立吗？

这三个问题在 Zheng 等人 2023 年的 MT-Bench 论文（《Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena》）里都有系统性的实证回答。把裁判当成一个需要验收测试的组件来对待——先校准、再上岗——是本文的核心主张。

另外有一条本博客反复强调的边界在这里同样成立：**裁判也是模型调用，它的输出也是不可信输入**。它能替代的是"规模化打分"这个环节，替代不了"结论生效"的审批——接入门禁的裁判必须先用人工标注验收过。

## 核心概念：三种裁判形式，优先选可核实的

论文归纳了 LLM-as-a-Judge 的三种形式，可靠性和代价各不相同：

| 形式 | 做法 | 可靠性 | 适用场景 |
| --- | --- | --- | --- |
| 单答案打分 | 对单个回答按标准打分 | 最弱，受提示词措辞影响大 | 粗排、初筛 |
| 成对比较 | 在两个回答之间择优 | 一致率最高（论文结论） | 版本 A/B、回归对比 |
| 参考答案引导 | 对照标准答案评判 | 有参考答案时最可靠 | 数学、分类、抽取等有唯一解的任务 |

选型原则一句话：**能对答案就不比高低，能比高低就不打分**。有参考答案的任务（分类正确、字段抽取对不对）直接走参考引导或确定性断言；开放性任务做版本对比时用成对比较；单答案打分只用于快速粗筛，不要让它的分数直接决定发布。

## 四类偏置与缓解

### 位置偏置（Position Bias）

裁判倾向偏好固定位置的答案：成对比较中先出现的回答更容易获胜，交换顺序后结论可能翻转。**缓解**：同一个对比跑两次，交换 A/B 位置；两次结论一致才采信，不一致升级人工。这是工程上最容易落地、收益最直接的一条。

### 冗长偏置（Verbosity Bias）

更长、更详细的回答更容易被裁判青睐，即使质量并不更好。Agent 输出天然趋向冗长，这个偏置会系统性奖励"话多"的版本。**缓解**：裁判提示词明确"长度与格式不作为质量依据"；关键对比可以配合脱敏处理（去掉明显更长的那个版本的特征）复核。

### 自我偏好（Self-Enhancement Bias）

裁判倾向偏爱自己风格或同源模型生成的回答——用 GPT 系模型裁判 GPT 系输出时尤其明显。**缓解**：裁判与被评对象使用不同模型家族；同一任务定期轮换裁判，观察结论是否随裁判更替而大幅摆动。

### 推理能力有限

裁判在数学和强推理类问题上的判断可靠性下降——它自己都做不对的题，判断不了谁做得对。**缓解**：这类任务回到参考答案引导或确定性校验（数值比对、结构校验），不要让裁判"凭感觉"判。

## 校准：裁判上岗前先对答案

偏置缓解之后，还有一个必做步骤：**用一组人工标注样本测一测这个裁判，把它的判断和人的判断对一对**。

做法：选取有真实分歧的样本（不要全挑显而易见的），人工标注"哪个更好"，然后让裁判判同一批样本，统计：

- **一致率**：裁判与人工的总体吻合程度。
- **分方向错误**：裁判误判的样本里，偏向哪个版本更多——这往往暴露某个具体偏置。
- **升级率**：交换位置后两次结论不一致的比例，它决定人工复核的工作量。

业界实践的建议是先做二元"好/坏"级别的标注、用低摩擦工具攒标注，再用精确率与召回率（而非原始一致率）评估类别不平衡下的裁判质量。校准结果决定裁判的岗位：一致率达标才能进自动门禁；不达标的裁判只做辅助排序，结论必须人工确认。校准样本集本身要版本化管理——裁判、提示词、样本三者任何一个变了，校准结论就过期了。

## 适用场景与不适用场景

### 适用场景

- 版本回归对比：新提示词、新模型、新工具版本与线上一版比较，成对比较天然契合。
- 大规模粗筛：数百条输出的初筛排序，人工只复核头部与尾部。
- 开放性任务的质量跟踪：客服回复、文案生成等"没有唯一正确答案"的任务。
- 反馈闭环的辅助分诊：对差评样本聚类后预判严重程度（本博客《AI Agent 反馈闭环入门》里"模型辅助、人工批准"的位置）。

### 不适用场景

- 有唯一解的任务：分类、抽取、数值计算——直接用确定性断言或参考答案比对，裁判是绕路。
- 高风险发布的唯一门禁：裁判只能做门禁的信号之一，不能单独决定发布（本博客《AI Agent 生产发布门禁入门》的分项指标原则）。
- 没有人工标注资源的团队：无法校准的裁判结论不可信，先用反馈闭环攒标注，再上裁判。
- 裁判自己都不擅长的领域：强推理、专业计算，见上文的推理能力局限。

## 工程落地：交换位置 + 升级人工的成对裁判

用 Spring AI 实现一个带位置偏置缓解的成对裁判。延续本博客的一贯边界：**裁判输出是结构化的不可信输入，两次结论不一致时不许自动采信**。

### 成对裁判组件

```java
package com.llcode.blog.agent.judge;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.stereotype.Component;

/**
 * 带位置偏置缓解的成对裁判。
 *
 * <p>核心协作对象：裁判专用的 ChatClient。Spring AI 官方
 * LLM-as-a-Judge 指南建议使用独立评估模型并将温度设为 0，
 * 本组件按此配置构建。</p>
 */
@Component
public class SwappedPairwiseJudge {

    private final ChatClient judgeClient;

    public SwappedPairwiseJudge(ChatClient judgeClient) {
        this.judgeClient = judgeClient;
    }

    /**
     * 对两个回答做交换位置的成对评审。
     *
     * <p>业务约束：两个位置各判一次，结论一致才采信；
     * 不一致返回升级结果，转人工评审，不做静默裁决。</p>
     *
     * @param question 用户问题
     * @param answerA 候选版本回答
     * @param answerB 对照版本回答
     * @return 评审结论
     */
    public PairwiseOutcome judge(String question, String answerA, String answerB) {
        PairwiseVerdict firstRound = ask(question, answerA, answerB);
        PairwiseVerdict secondRound = ask(question, answerB, answerA);

        // MAIN：把第二论的结论换算回 A/B 框架，再与第一轮比对。
        String secondWinnerMapped = switch (secondRound.winner()) {
            case "A" -> "B";
            case "B" -> "A";
            default -> "TIE";
        };

        if (firstRound.winner().equals(secondWinnerMapped)) {
            return PairwiseOutcome.agreed(firstRound.winner(), firstRound.reason());
        }

        // MAIN：位置交换后结论翻转，说明该样本存在争议，必须升级人工。
        return PairwiseOutcome.escalated(firstRound, secondRound);
    }

    /**
     * 单次评审调用。
     */
    private PairwiseVerdict ask(String question, String answerA, String answerB) {
        return judgeClient.prompt()
            .user("""
                你是评测裁判，判断哪个回答对用户更有帮助，winner 只能填 A 或 B。
                只依据正确性、相关性与可操作性判断；回答的长度与排版不作为质量依据。
                如果两个回答实质相当，winner 填 TIE。
                问题：%s
                回答A：%s
                回答B：%s""".formatted(question, answerA, answerB))
            .call()
            .entity(PairwiseVerdict.class);
    }
}
```

### 协议定义

```java
package com.llcode.blog.agent.judge;

/**
 * 单次评审结论。
 *
 * @param winner A / B / TIE
 * @param reason 裁判理由，用于人工复核
 */
public record PairwiseVerdict(String winner, String reason) {
}

/**
 * 交换位置评审的最终结论。
 *
 * @param status AGREED（一致采信）或 ESCALATED（不一致升级人工）
 * @param winner status 为 AGREED 时的获胜方
 * @param agreedReason 采信时的裁判理由
 * @param firstRound 第一轮结论，升级时供人工参考
 * @param secondRound 第二轮结论，升级时供人工参考
 */
public record PairwiseOutcome(
    String status,
    String winner,
    String agreedReason,
    PairwiseVerdict firstRound,
    PairwiseVerdict secondRound
) {
    public static PairwiseOutcome agreed(String winner, String reason) {
        return new PairwiseOutcome("AGREED", winner, reason, null, null);
    }

    public static PairwiseOutcome escalated(PairwiseVerdict first, PairwiseVerdict second) {
        return new PairwiseOutcome("ESCALATED", null, null, first, second);
    }
}
```

### 校准 runner：上岗验收

```java
package com.llcode.blog.agent.judge;

import org.springframework.stereotype.Component;

import java.util.List;

/**
 * 裁判校准器。
 *
 * <p>用人工标注样本验收裁判，核心协作对象是 SwappedPairwiseJudge
 * 与人工标注仓储。</p>
 */
@Component
public class JudgeCalibrationRunner {

    /**
     * 对裁判执行上岗校准。
     *
     * <p>业务约束：一致率低于阈值时校准不通过，裁判不得接入
     * 自动门禁；阈值按业务风险自定，示例值为入门参考。</p>
     *
     * @param labeledSamples 人工标注的对比样本
     * @return 校准报告
     */
    public CalibrationReport calibrate(List<LabeledPair> labeledSamples) {
        int agreed = 0;
        int escalated = 0;
        for (LabeledPair sample : labeledSamples) {
            PairwiseOutcome outcome = judge().judge(
                sample.question(), sample.answerA(), sample.answerB());
            if ("ESCALATED".equals(outcome.status())) {
                escalated++;
                continue;
            }
            if (outcome.winner().equals(sample.humanChoice())) {
                agreed++;
            }
        }

        double agreement = (double) agreed / labeledSamples.size();
        // MAIN：校准不通过显式暴露，由人工决定重换裁判或调提示词，不静默放行。
        return new CalibrationReport(agreement, escalated, agreement >= 0.8);
    }

    private SwappedPairwiseJudge judge() {
        throw new UnsupportedOperationException("示例，略：由配置注入");
    }
}
```

（示例中注入方式略去，生产实现将裁判组件直接构造注入。）阈值 0.8 只是入门参考——它对应论文中"人类共识水平"的量级，但你的业务风险等级、样本难度分布都会影响合理值，务必用自有数据确定并在文档中写明依据。

## 与相关机制的区别：别把四件事混成一件

| 机制 | 回答的问题 | 本博客对应文章 |
| --- | --- | --- |
| 确定性断言 | 有唯一解的输出怎么自动验证 | AI Agent 非确定性断言入门 |
| 模型裁判（本文） | 开放性输出怎么规模化评判，且判得可信 | 本文 |
| 反馈闭环 | 人工标注从哪来、缺陷怎么变用例 | AI Agent 反馈闭环入门 |
| 评测集版本治理 | 校准集与评测集怎么管版本 | Spring AI 评测集版本治理入门 |

模型裁判处在"确定性断言覆盖不了、人工标注供不起"的中间地带。它依赖反馈闭环供给校准样本，依赖版本治理保证校准不过期，产出的信号汇入发布门禁——单独看哪个环节都不神秘，组合起来才是可信的评测体系。

## 常见坑

### 1. 单答案打分的分数直接当结论

打分最容易被位置措辞和随机性影响，8 分和 7.5 分的差异多数没有意义。**修正方式**：重要结论用成对比较；分数只做粗排，不进发布决策。

### 2. 裁判不校准就接自动门禁

一个从没和人类标注对过答案的裁判，跑出的"全绿"没有证据效力。**修正方式**：上岗前先跑校准样本集，报告存档；不达标只做辅助。

### 3. 裁判与被评对象同家族

自我偏好会让"自家模型"的版本系统性占优。**修正方式**：跨家族选裁判；换裁判做交叉复核，结论摆动大就说明问题。

### 4. 评分维度笼统

"给回答的质量打 1-10 分"会让裁判把正确性、格式、语气揉成一个数。**修正方式**：按维度分开判（正确性、相关性、可操作性），或直接改成成对比较。

### 5. 校准集泄漏

校准样本混进正式评测集，或者裁判提示词里塞了校准样本的答案——验收结论变成自欺。**修正方式**：校准集与评测集物理分离，裁判提示词进版本管理，改动需评审。

### 6. 成对比较只判一次

一次评判的结果里混着位置偏置，等于掷了一枚不均匀的硬币。**修正方式**：交换位置各判一次，一致才采信，不一致升级人工——升级率本身就是一个要监控的指标。

## 实践建议

1. 按任务选形式：有参考答案走参考引导，版本对比走成对比较，单答案打分只做粗筛。
2. 裁判用独立模型、跨家族配置，温度与确定性参数按 Spring AI 官方指南设置。
3. 上岗前必须校准：一致率、分方向错误、升级率三个指标存档，作为裁判的"验收报告"。
4. 成对比较固定使用交换位置双判，升级样本进人工队列，升级率纳入监控。
5. 裁判提示词与校准集版本化管理，任一变更后重新校准。
6. 裁判只做门禁信号之一，与确定性断言、人工评审共同构成发布依据。
7. 定期用新攒的人工标注回测裁判——用户在变、模型在变，半年前的校准报告不代表今天。

## 总结

LLM-as-a-Judge 的价值在于把人工评审的规模化瓶颈打开，它的风险在于未经校准的裁判会系统性地、隐蔽地打错分。工程上要守住四条边界：

- 形式优先可核实：能对答案不比高低，能比高低不打分。
- 偏置主动缓解：交换位置、跨家族裁判、长度脱敏，别指望提示词一句"请公正"。
- 上岗必须校准：与人工标注对齐的证据存档，不达标只做辅助。
- 结论分级采信：一致才自动采信，升级样本归人工，裁判只是门禁信号之一。

守住这条边界，模型裁判才是可信赖的规模化评审员，而不是一个打分很快的随机数生成器。

## 参考资料

- [Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena（arXiv:2306.05685）](https://arxiv.org/abs/2306.05685)
- [Spring AI Guide：LLM Response Evaluation with LLM-as-a-Judge](https://docs.spring.io/spring-ai/reference/guides/llm-as-judge.html)
- [OpenAI：Evals 指南](https://developers.openai.com/api/docs/guides/evals)
- [Hamel Husain：Your AI Product Needs Evals](https://hamel.dev/blog/posts/evals/)
