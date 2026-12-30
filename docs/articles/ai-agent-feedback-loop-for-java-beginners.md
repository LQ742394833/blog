---
title: AI Agent 反馈闭环入门：别让线上差评只躺在评论区
description: 面向 Java 与 Spring Boot 开发者，讲清 Agent 用户反馈闭环的四个环节——采集、归因、分诊、转化，以及如何把线上失败案例沉淀成版本化评测集并接入发布门禁。
date: 2026-09-24
tags:
  - AI Agent
  - LLM
  - Evaluation
  - Spring AI
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L2-实战
articleType: practice
---

# AI Agent 反馈闭环入门：别让线上差评只躺在评论区

用户对 Agent 的回答点了"不满意"，写了两行描述：金额算错了。这条反馈进入数据库，再也没人看过。三个月后，同样的金额计算错误出现在另一个用户的会话里，又有一个人点了"不满意"。

大多数 AI 应用都有反馈按钮，很少有反馈闭环。差评被收集、被统计、被做成周报里的"NPS 下降"，却从未阻止同一个错误第二次发生。而业界评估方法论里有一条被反复验证的经验：**线上失败案例本身就是新测试的最好来源**——单元测试想不出来的时候，去检查你的运行轨迹和失败模式。本文面向有 Java / Spring Boot 基础、刚接触 Agent 开发的读者，讲清从"一条差评"到"一条回归用例"的完整工程链路。

## 背景：反馈和评测之间断了一条链

先看一条断链的反馈数据的旅程：

```text
用户点击"不满意" -> 反馈表落库 -> 周报里出现"差评 43 条" -> 结束
```

它缺的不是数据，是四个环节：

1. **归因**：这条差评绑定的那次运行，用了哪个模型、哪个版本的提示词、调用了哪些工具？不知道这些，就无法复现。
2. **分诊**：差评一定是对的吗？用户可能误解了答案，也可能拿错了场景。未经人工确认的反馈不能直接变成"缺陷"。
3. **转化**：确认的缺陷如何变成可执行的断言？"回答不礼貌"要翻译成什么样的检查？
4. **回流**：转化出的用例进入评测集后，有没有人在每次发布前真的跑它？

本博客已经覆盖了这条链的下半段：评测集要版本化治理（《Spring AI 评测集版本治理入门》）、评测要有确定性执行（《Spring AI 评估测试入门》）、发布要过门禁（《AI Agent 生产发布门禁入门》）。本文补上缺失的上半段——从线上反馈到评测集的采集线。没有这条线，下半段的那些机制只能靠"拍脑袋想用例"来喂。

## 核心概念：闭环的四个环节

一个可运转的反馈闭环由四个环节组成，每个环节都有明确的输入输出：

```text
[采集] 用户反馈 + 隐式信号，每条必须绑定 runId
   -> [归因] 按 runId 关联运行轨迹：模型、提示词版本、工具调用
   -> [分诊] 人工确认：缺陷 / 符合预期 / 重复
   -> [转化] 确认的缺陷写成断言，进版本化评测集，接发布门禁
```

### 采集：显式反馈与隐式信号

显式反馈是用户主动给出的：点赞/点踩、纠错文本、评分。隐式信号是行为数据：连续重新生成、立刻追问同一个问题、中途放弃会话。隐式信号量更大但噪声更高——"重新生成"可能意味着答案错了，也可能只是用户想换个说法。

无论哪种，**每条反馈必须绑定运行标识（runId）**。没有 runId 的反馈无法归因，只能变成统计数字，这是整条闭环的第一道硬约束。

### 归因：反馈要连到轨迹

runId 对应的那次运行，应该能查到完整的轨迹：输入、模型输出、工具调用序列、当时的提示词版本与模型配置（本博客《AI Agent 可复现运行入门》讲的配置快照在这里派上用场）。分诊的人看到的是"发生了什么"，而不是只有一句"用户不满意"。

### 分诊：二元起步，人工确认

分诊建议从最简单的二元判断开始：这是缺陷，还是符合预期。不要一上来就设计五级评分体系——标注成本越高，分得越慢，反馈堆积得越久。模型可以辅助预分类和聚类（把相似的差评聚在一起提高分诊效率），但**确认权在人工**：让模型自己批准缺陷用例，等于让被测系统自己写考卷。

### 转化：把失败模式写成断言

一条确认的缺陷要翻译成评测用例。OpenAI 官方评估指南把评测定义为"数据结构（含人工标注的正确答案）+ 判定标准"的组合，这个结构在自建系统里同样适用：

- **输入**：触发问题的真实用户输入（脱敏后）。
- **断言**：失败模式对应的检查。金额算错 → 数值比对；答案引用了不存在的条款 → 依据校验；同类断言写法可参考本博客《AI Agent 轨迹评估入门》与《Spring AI 评估测试入门》。
- **溯源**：用例必须记录来源 runId 与反馈 ID，证明"它来自一次真实的线上事故"，而不是某人的想象。

## 适用场景与不适用场景

### 适用场景

- Agent 已有真实用户，反馈量足以形成失败模式的聚集。
- 团队已有版本化评测集和发布门禁，缺"进料口"。
- 失败模式会复发：同类错误在多个用户的会话中重复出现。
- 产品在快速迭代，提示词、模型、工具频繁变更，需要回归保护。

### 不适用场景

- 内部试用期的 Demo：反馈量太少，先把基本的轨迹记录做好，等有真实流量再建闭环。
- 反馈分诊没人力投入：闭环的每个环节都可以自动化，唯独"确认"不能省人；没有分诊人力时先只做归因存储，不要伪自动化。
- 系统连轨迹都没记录：没有 runId 和运行记录，闭环无从谈起，先补可观测性（《AI Agent 分布式追踪入门》）。

## 工程落地：Spring Boot 反馈闭环骨架

下面给出闭环上半段的 Spring Boot 实现：采集接口、归因查询、分诊流转、用例转化。延续本博客的一贯边界：**反馈的转化与入集由确定性代码和人工确认控制，模型只做辅助聚类，不做批准**。

### 定义协议与采集接口

```java
package com.llcode.blog.agent.feedback;

import java.time.Instant;

/**
 * 用户反馈记录。
 *
 * <p>业务约束：runId 必填，无法归因的反馈不允许落库。</p>
 *
 * @param feedbackId 反馈唯一标识
 * @param runId 关联的运行标识，用于归因到完整轨迹
 * @param verdict 显式结论：POSITIVE / NEGATIVE；null 表示仅隐式信号
 * @param comment 用户补充描述，可为空
 * @param signalType 信号类型：EXPLICIT（显式）或 IMPLICIT（隐式）
 */
public record FeedbackRecord(
    String feedbackId,
    String runId,
    String verdict,
    String comment,
    String signalType,
    Instant createdAt
) {
}
```

```java
package com.llcode.blog.agent.feedback;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 反馈采集接口。
 *
 * <p>示例为演示用途使用内存存储，生产实现替换为数据库仓储。</p>
 */
@RestController
public class FeedbackController {

    private final Map<String, FeedbackRecord> store = new ConcurrentHashMap<>();

    /**
     * 采集一条绑定运行的用户反馈。
     *
     * @param runId 运行标识
     * @param request 用户反馈内容
     * @return 采集结果
     */
    @PostMapping("/api/runs/{runId}/feedback")
    public ResponseEntity<Map<String, String>> submit(
            @PathVariable String runId,
            @RequestBody Map<String, String> request) {
        // MAIN：无 runId 的反馈直接拒绝，不让无法归因的数据进入闭环。
        if (runId == null || runId.isBlank()) {
            return ResponseEntity.badRequest().body(Map.of("error", "反馈必须绑定运行标识"));
        }

        String feedbackId = UUID.randomUUID().toString();
        FeedbackRecord record = new FeedbackRecord(
            feedbackId,
            runId,
            request.get("verdict"),
            request.get("comment"),
            "EXPLICIT",
            Instant.now()
        );
        store.put(feedbackId, record);
        return ResponseEntity.accepted().body(Map.of("feedbackId", feedbackId));
    }
}
```

### 分诊流转与用例转化

```java
package com.llcode.blog.agent.feedback;

import java.util.List;

/**
 * 分诊结论。
 *
 * @param feedbackId 对应的反馈
 * @param outcome 分诊结果：CONFIRMED_DEFECT（确认缺陷）/
 *                WORKS_AS_INTENDED（符合预期）/ DUPLICATE（重复反馈）
 * @param reviewer 分诊人
 */
public record TriageOutcome(
    String feedbackId,
    String outcome,
    String reviewer
) {
}

/**
 * 由反馈转化出的评测用例。
 *
 * @param evalCaseId 用例标识
 * @param input 脱敏后的用户输入
 * @param assertionType 断言类型，如 NUMERIC_MATCH、CITATION_REQUIRED
 * @param assertionPayload 断言参数，例如期望的金额
 * @param sourceRunId 溯源：来源运行
 * @param sourceFeedbackId 溯源：来源反馈
 */
public record AgentEvalCase(
    String evalCaseId,
    String input,
    String assertionType,
    String assertionPayload,
    String sourceRunId,
    String sourceFeedbackId
) {
}
```

```java
package com.llcode.blog.agent.feedback;

import org.springframework.stereotype.Component;

/**
 * 评测用例转化器。
 *
 * <p>把人工确认的缺陷反馈转化为候选评测用例，核心协作对象是
 * 运行轨迹仓储与版本化评测集。</p>
 */
@Component
public class EvalCasePromoter {

    /**
     * 把一条确认缺陷转化为候选评测用例。
     *
     * <p>转化约束：只处理人工确认的缺陷；用例必须携带运行与反馈
     * 双溯源标识；产出进入候选区，经评审后并入正式评测集。</p>
     *
     * @param outcome 人工分诊结论
     * @param trace 触发缺陷的运行轨迹摘要
     * @return 候选评测用例
     */
    public AgentEvalCase promote(TriageOutcome outcome, RunTraceSummary trace) {
        // MAIN：未经人工确认的反馈不得转化为用例，防止把用户误解当缺陷。
        if (!"CONFIRMED_DEFECT".equals(outcome.outcome())) {
            throw new IllegalArgumentException("仅确认缺陷可转化为评测用例：" + outcome.feedbackId());
        }

        return new AgentEvalCase(
            "EVAL-" + outcome.feedbackId(),
            trace.userInput(),
            resolveAssertionType(trace),
            trace.failureDetail(),
            trace.runId(),
            outcome.feedbackId()
        );
    }

    /**
     * 按失败模式选择断言类型。
     */
    private String resolveAssertionType(RunTraceSummary trace) {
        // 失败模式决定断言：金额错误走数值比对，编造依据走引用校验。
        return "AMOUNT_MISMATCH".equals(trace.failureMode())
            ? "NUMERIC_MATCH"
            : "CITATION_REQUIRED";
    }
}
```

示例中的 `RunTraceSummary` 是运行轨迹仓储的查询结果（输入、失败模式、失败细节、runId），由轨迹系统提供——本博客《AI Agent 分布式追踪入门》的链路记录在这里成为分诊的数据底座。

三个值得注意的工程细节：

- **转化是代码路径，不是提示词**：分诊结论是枚举，断言类型按失败模式映射，用例结构固定。模型可以帮你聚类相似差评、预填断言草稿，但"什么算缺陷、用什么断言"的批准与落库必须是确定性流程。
- **候选区隔离**：转化出的用例先入候选区，经评审后并入正式评测集——避免把分诊失误直接写进回归资产。这与《Spring AI 评测集版本治理入门》的版本化机制衔接：候选区的内容走一次小版本发布。
- **闭环要接到门禁**：用例并入正式集后，发布门禁的回归检查自然会覆盖它（《AI Agent 生产发布门禁入门》）。转化了却不接门禁，等于把差评从评论区搬进了仓库。

## 与相关机制的区别：五件事组成一条流水线

| 机制 | 在闭环中的位置 | 本博客对应文章 |
| --- | --- | --- |
| 轨迹记录 | 提供归因数据底座 | AI Agent 分布式追踪入门 |
| **反馈闭环（本文）** | **从差评到候选用例的采集线** | 本文 |
| 评测集版本治理 | 候选用例的入集与版本管理 | Spring AI 评测集版本治理入门 |
| 评估测试 | 用例的批量执行与判定 | Spring AI 评估测试入门 |
| 生产发布门禁 | 评测结果阻止坏版本上线 | AI Agent 生产发布门禁入门 |

反馈闭环不替代其中任何一层，它是给整套评估体系"喂真实弹药"的进料口。没有它，评测集会随时间与真实用户脱节；没有它们，反馈闭环转出来的用例无处安放。

## 常见坑

### 1. 反馈不绑定运行标识

用户说"金额错了"，但查不到那次运行的输入输出，分诊无从下手，最终只能按统计处理。**修正方式**：`runId` 作为落库硬约束，采集接口对缺失直接拒绝。

### 2. 只采集不分诊

差评堆积三个月，团队看到的是一片红色数字，而不是可执行的失败模式清单。**修正方式**：设定分诊节奏（例如每周一次），二元判断起步，先消化再优化。

### 3. 让模型自己批准缺陷

模型聚类、模型预判、模型生成用例都没问题，唯独"确认这是缺陷"不能只由模型决定——被测系统给自己的输出判死刑，结论不可信。**修正方式**：模型辅助、人工批准，分诊人字段必填。

### 4. 转化用例直接进正式评测集

分诊失误、输入脱敏遗漏、断言写错，任何一处都会污染回归资产。**修正方式**：候选区加评审，双溯源标识（runId + feedbackId）强制携带。

### 5. 把隐式信号直接当缺陷

用户连续三次"重新生成"可能是答案错了，也可能只是想让语气活泼一点。**修正方式**：隐式信号只用于排序和聚类（提高分诊效率），缺陷确认仍以显式反馈加人工判断为准。

### 6. 闭环停在"转化完成"

用例进了评测集，但发布流程不跑评测，或者跑了没人看结果——差评只是换了个地方躺着。**修正方式**：把"新增用例是否进入门禁回归"作为闭环的验收标准，转化的最后一步指向发布流程。

## 实践建议

1. 采集先行：上线反馈按钮之前，先保证每次运行都有可查询的轨迹和 runId。
2. 反馈落库强制绑定运行标识，这是整个闭环最便宜也最不可妥协的约束。
3. 分诊按周期批量做，二元判断起步；相似差评先聚类再分诊，效率远高于逐条处理。
4. 模型做辅助（聚类、预填草稿），人工做批准；分诊记录带处理人。
5. 转化出的用例带双溯源标识进候选区，评审后经小版本并入正式评测集。
6. 统计闭环指标：反馈到分诊的时滞、缺陷确认率、用例拦下的回归次数——最后一个数字是闭环价值的直接证明。
7. 评估方法论可以借鉴业界经验（失败案例即测试来源、先简后繁的标注策略），但工具链不必绑定特定平台——平台型工具会更替，OpenAI Evals 平台就已宣布将在 2026 年底关闭，自建的轻量链路价值正在于数据与流程都长在自己手里。

## 总结

反馈闭环的本质，是把"用户在告诉你哪里错了"变成"发布门禁在拦截同样的错误"：采集绑轨迹、分诊靠人工、转化走代码、回流进门禁。工程上要守住四条边界：

- 反馈必须绑定 runId，无法归因的数据不进闭环。
- 确认权在人工，模型只做聚类和草稿辅助。
- 用例转化是确定性代码路径，候选区评审后才入正式集。
- 闭环的终点是发布门禁的回归检查，不是评测集的入库记录。

守住这条边界，每一条线上差评都会变成评测资产，同样的错误至多发布一次。

## 参考资料

- [Hamel Husain：Your AI Product Needs Evals](https://hamel.dev/blog/posts/evals/)
- [OpenAI：Evals 指南](https://developers.openai.com/api/docs/guides/evals)
- [Spring AI Reference：Evaluations](https://docs.spring.io/spring-ai/reference/api/evaluation.html)
