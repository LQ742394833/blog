---
title: AI Agent 长报告生成入门：大纲先行、分段撰写、逐段过关
description: 面向 Java 与 Spring Boot 开发者，讲清长报告生成的三阶段流水线——结构化大纲、逐章撰写、逐段门禁，以及为什么每章只携带前文摘要而不是全文。
date: 2026-10-11
tags:
  - AI Agent
  - LLM
  - Workflow
  - Spring AI
  - Planning
category: Agent 架构与编排
domain: agent-architecture
level: L2-实战
articleType: practice
---

# AI Agent 长报告生成入门：大纲先行、分段撰写、逐段过关

让 Agent 一次生成一份 50 页的尽调报告，通常有三种死法：输出超过单次调用的 Token 上限，写到一半被硬生生截断；就算勉强装下，后半段开始重复前文、格式漂移、口吻突变；最气人的是生成完才发现第三章整体跑题——改吧，全篇重来。

解法不是更好的提示词，而是**别让一次调用扛一份长报告**。Anthropic 在《Building Effective Agents》里把这类任务归入 prompt chaining（提示链）工作流：把任务分解为固定子步骤，每一步的输出作为下一步的输入，并在步骤之间加程序化检查点（gate）。官方给的例子直白得像为本文定制的：**先生成文档大纲、检查大纲是否满足特定标准，然后基于大纲撰写全文**。本文面向有 Java / Spring Boot 基础的读者，讲清长报告生成的三阶段流水线。

## 背景：一次性生成的三个硬约束

长报告必须分段，是因为单次生成撞上三重约束：

- **输出上限是硬边界**：单次调用的输出 Token 有上限，50 页报告根本装不下，这不是"优化问题"而是"物理问题"。
- **长输出质量衰减**：上下文拉得越长，模型对全局结构的把控越弱——实际使用中普遍能观察到后半段重复、格式漂移、前后口径不一致的现象。分而治之让每次调用只扛一章，质量下限显著抬升。
- **一次性生成无法纠偏**：第 3 章跑题时报告已经生成完，重试是全篇重来。分段之后，每章都是独立的修复单元。

同时要记住这条模式的名字叫"提示链"而不是"提示瀑布"：它适用于**能被轻松、干净地分解为固定子任务**的场景，用延迟与成本换准确率。Anthropic 同时提醒：如果子任务边界模糊、无法预先定义，该考虑的是其他工作流——报告的结构恰恰是可预先定义的，所以它站在链条这一边。

## 核心概念：三阶段流水线，每一阶段有一道门

| 阶段 | 模型做什么 | 代码做什么 | 门禁（Gate） |
| --- | --- | --- | --- |
| 一：大纲 | 生成结构化大纲（章节、要点、字数配额） | 解析结构化输出 | 确定性校验：覆盖必答主题、配额合计不超总预算 |
| 二：撰写 | 逐章撰写（输入=大纲+本章要点+前情摘要） | 传递上下文、记录成本 | 章节评审：确定性检查 + 模型裁判评分 |
| 三：合成 | —— | 拼装、术语一致性检查 | 全局一致性终检 |

三个阶段的关键分工：**大纲与撰写由模型完成，门禁与合成由代码完成**。链式结构的价值一半在"分解"，另一半在"门禁"——每一步的输出先过确定性检查再放行，跑题在第一章就被拦下，而不是传染到全文。

### 上下文传递：前情摘要，不是前文全文

逐章撰写时，第 N 章需要知道前文讲了什么，但把前 N-1 章全文塞进去是典型的反模式：上下文成本随章节数平方增长，注意力还会被无关细节稀释。正确做法是传递**前情摘要**（每章完成后由代码提取一段固定长度的摘要）加上**术语表**（专有名词、口径约定），保证章节间衔接而不拖累上下文。这与《AI Agent 上下文交接入门》的原则同源：移交的是裁剪过的上下文，不是整段历史。

## 适用场景与不适用场景

### 适用场景

- 结构可预先定义的长报告：尽调报告、事故复盘、合规审查、周期性经营分析。
- 输出体量超出单次调用上限的任务。
- 需要中途审查或部分重写：只改某一章，不动全文。
- 报告有硬性格式要求（章节、模板、字数配额），需要确定性约束。

### 不适用场景

- **结构无法预先定义的任务**：Anthropic 明确警告分解必须"固定且清晰"——开放式研究、边写边发现边调整的内容，硬套大纲反而把不确定性锁死在错误的结构里。
- 短输出任务：一段话内能完成的回答，链式流水线纯属浪费。
- 极低延迟场景：串行多段调用天然更慢。

## 工程落地：Spring Boot 报告流水线

延续本博客的一贯边界：**大纲是结构化输出，门禁是确定性代码，撰写与修订由编排控制**。

### 大纲协议与门禁

```java
package com.llcode.blog.agent.report;

import java.util.List;

/**
 * 报告章节计划。
 *
 * @param title 章节标题
 * @param keyPoints 本章必须覆盖的要点
 * @param wordBudget 本章字数配额
 */
public record SectionPlan(
    String title,
    List<String> keyPoints,
    int wordBudget
) {
}

/**
 * 报告结构化大纲。
 *
 * @param title 报告标题
 * @param sections 章节计划，按撰写顺序排列
 */
public record ReportOutline(
    String title,
    List<SectionPlan> sections
) {
}
```

```java
package com.llcode.blog.agent.report;

import org.springframework.stereotype.Component;

import java.util.Set;

/**
 * 大纲确定性门禁。
 *
 * <p>大纲在进入撰写阶段前必须通过本校验：必答主题全覆盖、
 * 字数配额合计不超总预算。核心协作对象是报告流水线。</p>
 */
@Component
public class OutlineGate {

    private final Set<String> requiredTopics;

    public OutlineGate(Set<String> requiredTopics) {
        this.requiredTopics = requiredTopics;
    }

    /**
     * 校验大纲是否可进入撰写阶段。
     *
     * @param outline 模型生成的大纲
     * @param totalBudget 全篇总字数预算
     * @throws IllegalArgumentException 覆盖不全或配额超总预算时抛出
     */
    public void check(ReportOutline outline, int totalBudget) {
        // MAIN：必答主题逐个核对覆盖，跑题从大纲阶段就拦下。
        String joined = String.join("|",
            outline.sections().stream().flatMap(s -> s.keyPoints().stream()).toList());
        for (String topic : requiredTopics) {
            if (!joined.contains(topic)) {
                throw new IllegalArgumentException("大纲未覆盖必答主题：" + topic);
            }
        }

        int total = outline.sections().stream()
            .mapToInt(SectionPlan::wordBudget)
            .sum();
        if (total > totalBudget) {
            throw new IllegalArgumentException("章节配额合计超出总预算：" + total);
        }
    }
}
```

### 撰写循环：逐章生成、逐章过关

```java
package com.llcode.blog.agent.report;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.List;

/**
 * 报告撰写流水线。
 *
 * <p>核心协作对象：大纲与撰写共用的 ChatClient、章节裁判与
 * OutlineGate。每章独立生成、独立评审，只重写不过关的章节。</p>
 */
@Component
public class ReportPipeline {

    private static final int MAX_SECTION_REWRITES = 1;

    private final ChatClient chatClient;
    private final SectionJudge sectionJudge;
    private final OutlineGate outlineGate;

    public ReportPipeline(ChatClient chatClient, SectionJudge sectionJudge, OutlineGate outlineGate) {
        this.chatClient = chatClient;
        this.outlineGate = outlineGate;
    }

    /**
     * 生成完整报告。
     *
     * @param request 用户需求描述
     * @param totalBudget 全篇字数预算
     * @return 报告全文
     */
    public String generate(String request, int totalBudget) {
        ReportOutline outline = askOutline(request);
        // MAIN：第一道门——大纲不过关直接退回，不带病撰写。
        outlineGate.check(outline, totalBudget);

        StringBuilder report = new StringBuilder();
        String previousSummary = "（本报告开篇）";

        for (SectionPlan section : outline.sections()) {
            String body = writeSection(outline.title(), section, previousSummary);

            // MAIN：第二道门——逐章评审，只重写不过关的章节，不推翻全文。
            for (int attempt = 0; attempt <= MAX_SECTION_REWRITES; attempt++) {
                if (sectionJudge.approve(section, body)) {
                    break;
                }
                body = writeSection(outline.title(), section, previousSummary);
            }

            report.append("## ").append(section.title()).append("\n\n").append(body).append("\n\n");
            // MAIN：只传递本章摘要而非全文，控制上下文成本随章节线性而非平方增长。
            previousSummary = summarize(section.title(), body);
        }
        return report.toString();
    }

    /**
     * 请求模型生成结构化大纲。
     */
    private ReportOutline askOutline(String request) {
        return chatClient.prompt()
            .user("""
                请根据需求为一份报告制定大纲：列出每个章节的标题、
                必须覆盖的要点与字数配额。要求：要点具体可核查，配额合计不超过总预算。
                需求：%s""".formatted(request))
            .call()
            .entity(ReportOutline.class);
    }

    /**
     * 按大纲撰写单个章节，只携带前情摘要。
     */
    private String writeSection(String reportTitle, SectionPlan section, String previousSummary) {
        return chatClient.prompt()
            .user("""
                报告《%s》正在逐章撰写。本章为"%s"，需覆盖要点：%s，字数配额 %d。
                前文摘要（用于衔接，不要重复其内容）：%s
                只输出本章正文。""".formatted(
                    reportTitle, section.title(), section.keyPoints(),
                    section.wordBudget(), previousSummary))
            .call()
            .content();
    }

    /**
     * 提取章节摘要，供后续章节衔接。
     */
    private String summarize(String title, String body) {
        // MAIN：摘要为截断实现，生产可替换为模型摘要，但长度上限必须由代码持有。
        return title + "：" + (body.length() > 200 ? body.substring(0, 200) + "……" : body);
    }
}
```

三个值得注意的工程细节：

- **两道门，两层拦截**：大纲门禁在撰写前拦下结构问题（成本几乎为零），章节评审在每章后拦下内容问题（只重写该章）。门禁失败是显式异常或评审不通过，没有静默放行。
- **字数配额是代码分发的**：配额写进大纲协议、合计由门禁核算，"每章写多长"不靠模型自觉。
- **评审不过关只重写该章**：`MAX_SECTION_REWRITES` 限制单章重写次数；超限章节显式标记"待人工复核"返回，而不是悄悄把不合格内容塞进报告。章节裁判的实现可复用《AI Agent 模型裁判入门》的结构化评审协议。

## 与相关机制的区别：别把三件事混成一件

| 机制 | 分解方式 | 适用任务 | 本博客对应文章 |
| --- | --- | --- | --- |
| 提示链（本文流水线） | **固定**子步骤 | 结构可预先定义 | 本文 |
| 编排者-工作者 | **动态**拆解 | 子任务无法预知 | AI Agent 主管编排入门 |
| 评估者-优化者 | 单步生成+循环评审 | 有明确评价标准 | AI Agent 反思循环入门 |

Anthropic 对三者的适用判断是递进的：子任务固定用提示链，无法预知用编排者，质量打磨用评估者循环。长报告生成里三者可以同框：链是骨架，章级评审借用了评估者思路——但骨架必须是链，因为报告结构是写需求时就知道的。

## 常见坑

### 1. 把前文全文塞进每章调用

上下文成本随章节数平方增长，注意力被无关细节稀释。**修正方式**：只传前情摘要与术语表，长度上限由代码持有。

### 2. 大纲不过门禁直接写

跑题从第一章开始传染，写完全篇才发现结构错误。**修正方式**：大纲先过确定性校验（覆盖、配额），不过关退回重出大纲，且重出次数有限制。

### 3. 章节之间各自为文

每章独立生成、互不知晓，术语与口径漂移，指代断裂。**修正方式**：前情摘要 + 全局术语表随章节传递；合成阶段做一遍术语一致性检查。

### 4. 字数配额靠模型自觉

配额写进提示词但没有核算，章节长短全凭随机。**修正方式**：配额进大纲协议，合计由门禁校验，撰写提示词里再次明确本章配额。

### 5. 一章不过关就全篇重写

门禁的价值是"局部修复"，全篇重写等于退回一次性生成，成本和不确定性全部回归。**修正方式**：只重写不过关的章节，重写次数由代码限制，超限显式标记待人工复核。

### 6. 对结构模糊的任务硬套大纲

开放式探索任务被锁死在一个错的大纲里，产出结构正确但内容空洞的报告。**修正方式**：先判断子任务能否预先定义——不能就走编排者-工作者或其他工作流，不硬上链条。

## 实践建议

1. 先写报告结构模板（章节骨架与必答主题），再让模型在大纲阶段填内容——模板越明确，链越稳。
2. 大纲、撰写、评审用各自独立的提示词，每步只做一件事。
3. 前情摘要的长度上限由代码持有；重要口径（术语、数字规范）用全局术语表传递。
4. 大纲门禁与章节评审都设重试上限，超限显式转人工，不静默降级。
5. 统计每章一次通过率：某章类型反复不过关，说明该章的要点描述或配额需要调整。
6. 输出前做全局终检：章节齐全、术语一致、格式统一——链的最后一环仍是确定性代码。
7. 用 Anthropic 的适用判断自查：子任务能"轻松、干净地"预先分解，才值得用链；否则先解决结构问题。

## 总结

长报告生成的本质，是把一次扛不动的调用拆成一条带门禁的链：大纲先行、逐章撰写、逐段过关，模型负责每一步的内容，代码负责步骤的顺序与每道门的裁决。工程上要守住四条边界：

- 分解必须固定：结构可预先定义才用链，模糊任务交给其他工作流。
- 上下文递减传递：前情摘要与术语表进调用，前文全文不进。
- 门禁先于传播：大纲不过不写、章节不过不拼，重写是局部的且有上限的。
- 配额与终检是代码的事：字数、结构、术语一致性全部由确定性检查收口。

守住这条边界，50 页的报告才能一章一章稳定地长出来——而不是在第五十次重试里赌一个完美的单次生成。

## 参考资料

- [Anthropic：Building Effective Agents](https://www.anthropic.com/engineering/building-effective-agents)
- [Spring AI Reference：Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI Reference：Structured Outputs](https://docs.spring.io/spring-ai/reference/api/structured-output-converter.html)
