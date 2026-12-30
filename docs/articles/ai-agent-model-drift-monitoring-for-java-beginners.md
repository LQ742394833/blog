---
title: AI Agent 模型漂移监控入门：供应商悄悄升级了模型，你怎么第一个知道
description: 面向 Java 与 Spring Boot 开发者，讲清模型漂移的来源、把评测从发布门禁升级为定时哨兵的方法，以及如何用噪声带告警、分维度下钻与基线重锚定守住质量下限。
date: 2026-11-04
tags:
  - AI Agent
  - LLM
  - Evaluation
  - Observability
  - Spring AI
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI Agent 模型漂移监控入门：供应商悄悄升级了模型，你怎么第一个知道

周报里的评测分数从 87 掉到了 79。没人改过代码、提示词、评测集，模型名也没变。两周后供应商发公告："我们已于 X 月 X 日对该模型完成了一次升级。"你回头查日期——分数下跌的那一周，正是升级上线的那一周。

你依赖的模型不是编译产物，而是一个**会自己变的远程服务**：供应商会升级权重、调整默认参数、把别名指向新版本——大多数时候不问你，也不通知你。如果评测只在发布时跑一次，发布间隔有几周，漂移就会在无人知晓的状态下持续几周。本文面向有 Java / Spring Boot 基础、已经搭起评测体系的读者，讲清如何把评测从"发布门禁"升级为"定时哨兵"，让模型漂移在第一次定时检查中就被发现。文中关于供应商版本策略的部分因厂商而异，以各自官方文档为准。

## 背景：模型漂移是依赖侧的静默变更

先分清本文讨论的漂移是什么。工具清单变了、工具输出格式变了，属于工具侧漂移（本博客《AI Agent 工具目录缓存漂移入门》讨论过工具目录的一致性）；本文说的是**模型行为漂移**：调用方式一个字没改，模型输出分布却变了。常见来源有三类：

- **供应商静默升级**：同一个模型名背后的权重被更新，行为缓慢偏移。
- **别名重定向**：应用使用的模型别名被供应商重新指向新版本。
- **运行环境变化**：推理基础设施调整带来的输出分布变化，严格说不是模型变了，但对你的系统效果一样。

漂移最阴险的地方在于**没有错误信号**：不报 429、不抛异常、返回格式一切正常，只是回答的质量悄悄偏了。等你从用户投诉里发现时，漂移已经持续了整个发布间隔。所以监控它不能靠错误日志，只能靠**定期主动度量**——这正是评测体系的第二种身份。

## 核心概念：门禁与哨兵，一套评测两种用途

《AI Agent 评测统计入门》确立了噪声带的概念：同一版本连跑多次的分数波动幅度，是判断"差距是否算数"的基准。那个场景里评测在**发布时**跑，是门禁；本文给评测加第二个身份——**哨兵**：

| | 门禁（发布时） | 哨兵（定时） |
| --- | --- | --- |
| 触发 | 版本发布流程 | 固定周期（每日/每周） |
| 回答的问题 | 新版本比线上版差吗 | 线上版还和基线一样吗 |
| 比较对象 | 候选版本 vs 线上版本 | 当前运行 vs 历史基线 |
| 变化原因 | 你的变更 | 供应商的变更 |

两个身份共享同一套评测基础设施（数据集、执行器、评分），但哨兵有三个专属设计：

### 设计一：金丝雀评测集必须冻结

哨兵用的评测集（金丝雀集）规模小（几十条以内）、代表核心能力、**一经冻结不再修改**。它不是用来提升质量的开发集（那个可以随反馈闭环持续补充），而是度量基准——基准本身一动，历史分数就失去可比性。想测新能力，另建评测集；金丝雀集只回答一个问题："和基线相比，模型还是原来那个模型吗？"

### 设计二：告警用噪声带，单次波动不告警

《评测统计》的结论直接复用：单次运行的分数是随机变量，金丝雀跑一遍掉了 2 分不说明任何问题。告警规则应为"**连续 N 次运行的总分均值超出基线噪声带**"（N 取 2~3）。噪声带来自哨兵上线时的同版本重复运行测量——先量噪声，再设阈值，顺序不能反。

### 设计三：总分告警必须可下钻

总分掉了 8 分，值班同学第一个问题一定是"哪种能力掉了"。金丝雀集的每条样本应带能力维度标签（拒答、格式合规、事实性、特定任务类型），告警明细按维度拆分：格式合规率掉了 20 个点，和事实性分数掉了 8 分，指向完全不同的处理路径（前者查结构化输出配置，后者查模型升级影响）。

### 基线重锚定：告警之后的收尾动作

确认漂移（对照供应商公告、逐条复核金丝雀样本）之后，要做两件事：把当前版本的表现**重锚定为新基线**（记录切换事件与原因），并把受影响的评测结论标注版本背景。不重锚定的哨兵会对着旧基线永远报警，最终被团队静音。

## 适用场景与不适用场景

### 适用场景

- 依赖托管模型 API 且不固定权重快照的生产 Agent。
- 发布间隔较长（周级以上）的团队：发布之间的漂移只有哨兵能覆盖。
- 已有评测基础设施的团队：哨兵是复用而非新建，边际成本低。
- 多供应商接入：每个模型一条独立的漂移曲线。

### 不适用场景

- 已锁定固定版本快照且供应商承诺不变更的组合：漂移风险大幅降低，哨兵频率可以放宽（例如每月），但不必取消——快照也可能被供应商修正。
- 评测基础设施尚未建立的团队：先做门禁再做哨兵，顺序不能倒。
- 输出高度不稳定的实验性任务：噪声带大到吞掉一切漂移信号时，先解决评测的分辨率。

## 工程落地：金丝雀哨兵与漂移检测

延续本博客的一贯边界：**告警规则由代码持有，结论显式三态，不做静默判断**。

### 漂移检测器

```java
package com.llcode.blog.agent.drift;

import java.util.List;

/**
 * 漂移检测结论。
 *
 * @param meanScore 本轮多次运行的总分均值
 * @param baselineScore 基线均值
 * @param noiseBand 基线噪声带（一倍标准差）
 * @param verdict STABLE / DRIFTED
 * @param dimensionBreakdown 分维度得分明细，供告警下钻
 */
public record DriftVerdict(
    double meanScore,
    double baselineScore,
    double noiseBand,
    String verdict,
    List<DimensionScore> dimensionBreakdown
) {
}
```

```java
package com.llcode.blog.agent.drift;

import org.springframework.stereotype.Component;

import java.util.List;

/**
 * 模型漂移检测器。
 *
 * <p>核心协作对象：金丝雀评测执行器与基线仓储。判定规则：
 * 多次运行均值偏离基线超过噪声带才判漂移，单次波动不告警。</p>
 */
@Component
public class DriftDetector {

    /**
     * 对当前模型执行金丝雀评测并与基线比较。
     *
     * <p>业务约束：至少连续运行 {@code runs} 次取均值；噪声带来自
     * 哨兵上线时的同版本重复测量；判漂移后由调用方触发告警与重锚定流程。</p>
     *
     * @param baseline 持久化的基线（均值与噪声带）
     * @param runs 本轮金丝雀运行次数
     * @return 漂移检测结论
     */
    public DriftVerdict detect(Baseline baseline, int runs) {
        // MAIN：多次运行取均值，单次波动不进入判定。
        List<Double> runScores = new java.util.ArrayList<>();
        for (int i = 0; i < runs; i++) {
            runScores.add(evalCanary());
        }
        double mean = runScores.stream().mapToDouble(Double::doubleValue).average().orElse(0);

        // MAIN：均值偏离超过噪声带才算漂移，噪声带倍数按业务风险配置。
        boolean drifted = Math.abs(mean - baseline.meanScore()) > baseline.noiseBand();

        List<DimensionScore> breakdown = evalRunner().dimensionScores();
        String verdict = drifted ? "DRIFTED" : "STABLE";
        return new DriftVerdict(mean, baseline.meanScore(), baseline.noiseBand(), verdict, breakdown);
    }

    /**
     * 执行一次金丝雀评测。
     */
    private double evalCanary() {
        return evalRunner().runCanary().totalScore();
    }

    /**
     * 金丝雀评测执行器，由装配注入。
     */
    private CanaryEvalRunner evalRunner() {
        throw new UnsupportedOperationException("示例，略：由配置注入");
    }
}
```

### 定时调度与基线管理

```java
package com.llcode.blog.agent.drift;

import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * 金丝雀哨兵调度器。
 *
 * <p>定时执行漂移检测，判漂移即告警并等待人工确认重锚定，
 * 核心协作对象是 DriftDetector、基线仓储与告警通道。</p>
 */
@Component
public class CanarySentinelScheduler {

    private final DriftDetector detector;
    private final BaselineStore baselineStore;
    private final AlertChannel alertChannel;

    public CanarySentinelScheduler(DriftDetector detector, BaselineStore baselineStore,
                                   AlertChannel alertChannel) {
        this.detector = detector;
        this.baselineStore = baselineStore;
        this.alertChannel = alertChannel;
    }

    /**
     * 每日执行一次金丝雀漂移检测。
     */
    @Scheduled(cron = "0 30 7 * * *")
    public void patrol() {
        Baseline baseline = baselineStore.current();
        DriftVerdict verdict = detector.detect(baseline, 3);

        if ("DRIFTED".equals(verdict.verdict())) {
            // MAIN：告警携带分维度明细，值班同学可直接下钻到掉分的能力项。
            alertChannel.send("模型漂移告警：总分 " + verdict.meanScore()
                + "，基线 " + verdict.baselineScore()
                + "，分维度明细：" + verdict.dimensionBreakdown());
        }
        // MAIN：重锚定必须人工确认后执行，哨兵不自动改基线。
    }
}
```

三个值得注意的工程细节：

- **哨兵不自动重锚定**：基线切换意味着"接受新表现为新常态"，这是人工决策——供应商公告、样本复核、业务影响评估之后执行，并留下切换记录。
- **分维度明细随告警一起发出**：值班第一分钟就能判断漂移的性质与影响面。
- **告警文案带绝对值与基线值**："79 对 87"比"下降了 8 分"信息量大，写进告警模板。

## 与相关机制的区别：评测体系的两班岗

| 机制 | 何时运行 | 回答的问题 | 本博客对应文章 |
| --- | --- | --- | --- |
| 评测统计 | 门禁运行时 | 分数差是不是真的 | AI Agent 评测统计入门 |
| 生产门禁 | 发布时 | 坏版本能不能上线 | AI Agent 生产发布门禁入门 |
| **模型漂移监控（本文）** | **定时** | **线上版还是基线那个版本吗** | 本文 |
| 反馈闭环 | 持续 | 用户感知到的质量问题 | AI Agent 反馈闭环入门 |
| 工具目录缓存漂移 | 定时/运行时 | 工具清单一致性 | AI Agent 工具目录缓存漂移入门 |
| 模型降级链 | 故障时 | 主模型不可用怎么办 | AI Agent 模型降级链入门 |

漂移监控填补的是时间轴上的空档：门禁只看发布那一刻，反馈闭环等用户先受影响，哨兵在两次发布之间持续值守。三者覆盖的时段互不重叠，合起来才是完整的质量时间线。

## 常见坑

### 1. 评测只在发布时跑

发布间隔即盲区时长，供应商升级后最多漂移一个发布周期。**修正方式**：金丝雀哨兵按日或按周定时运行，间隔短于你能容忍的漂移持续时间。

### 2. 单次分数下降就告警

采样噪声内的正常波动触发告警，两周后团队学会无视告警。**修正方式**：连续多次运行均值超噪声带才告警，噪声带由同版本重复测量得出。

### 3. 告警不可下钻

总分告警没有分维度明细，值班只能重跑整个评测定位问题。**修正方式**：金丝雀样本带能力维度标签，告警自带维度分解。

### 4. 漂移确认后不重锚定

基线永远停在一年前，哨兵天天报假警最终被静音。**修正方式**：人工确认后重锚定，切换事件（时间、原因、新旧基线）入档。

### 5. 假设模型名不变等于模型不变

别名重定向与静默升级都会让"名字没变"失效。**修正方式**：哨兵就是为这种假设失效设计的；同时评估是否可改用供应商提供的固定版本快照——各供应商的版本固定与别名策略不同，以官方文档为准。

### 6. 金丝雀集被反复优化

哨兵集顺手也跟着改进，历史分数失去可比性，漂移信号被基准漂移淹没。**修正方式**：金丝雀集冻结管理，新增能力用独立评测集测。

## 实践建议

1. 哨兵上线第一步：同版本连跑多次量出金丝雀噪声带，作为告警阈值写进配置。
2. 金丝雀集控制在几十条以内，覆盖核心能力维度，冻结管理、变更走评审。
3. 告警三要素齐备：当前均值、基线值、分维度明细，缺一个都算不可值班。
4. 重锚定是人工流程：确认漂移原因、评估业务影响、更新基线并记录事件。
5. 每个模型供应商一条独立漂移曲线，多供应商接入时不要混在一条基线里。
6. 评估改用固定版本快照的可行性——能锁定就锁定，锁不住就靠哨兵。
7. 演练一次完整漂移处置：人为替换一个劣化的假模型端点，验证哨兵告警、下钻、重锚定全链路。

## 总结

模型漂移监控的本质，是承认"模型是一个会自己变的依赖"，并让评测体系在两次发布之间持续值守：冻结的金丝雀集、噪声带控制的告警、可下钻的分维度明细、人工确认的重锚定。工程上要守住四条边界：

- 哨兵与门禁共用基础设施，但触发时机与比较对象完全不同。
- 告警以多次运行均值超出噪声带为准，单次波动一律不告警。
- 金丝雀集冻结管理，它是度量基准不是开发素材。
- 重锚定是人工决策，哨兵只报告不拍板。

守住这条边界，供应商的下次静默升级，你会在第二天的哨兵报告里看到它——而不是在三周后的用户投诉里。

## 参考资料

- [Hamel Husain：Your AI Product Needs Evals](https://hamel.dev/blog/posts/evals/)
- [Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena（arXiv:2306.05685）](https://arxiv.org/abs/2306.05685)
- [Spring AI Reference：Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
