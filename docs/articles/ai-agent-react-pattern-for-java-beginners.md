---
title: AI Agent ReAct 模式入门：模型怎样边想边做
description: 面向 Java 与 Spring Boot 开发者，讲清 ReAct 的 Thought-Action-Observation 循环、它与现代 Tool Calling 的关系，以及如何手写一个最小 ReAct 循环并守住观察回填与终止边界。
date: 2026-09-25
tags:
  - AI Agent
  - LLM
  - ReAct
  - Tool Calling
  - Spring AI
category: Agent 架构与编排
domain: agent-architecture
level: L1-入门
articleType: guide
---

# AI Agent ReAct 模式入门：模型怎样边想边做

同一个模型，在有的产品里显得"会办事"：先想清楚缺什么信息，去查，拿到结果再决定下一步；在你的 Agent 里却一步到位瞎答，或者不看查询结果就急着急着调下一个工具。差别往往不在模型，而在**推理和行动是不是交替进行**。

这就是 ReAct（Reasoning + Acting）模式：让模型在"思考"和"行动"之间循环，每一步行动的观察结果成为下一步思考的依据。它由 Yao 等人在 2022 年提出（ICLR 2023 定稿），今天几乎所有 Agent 框架的工具调用循环都是它的后代。本文面向有 Java / Spring Boot 基础、刚接触 Agent 开发的读者，讲清这个模式的骨骼、它与现代 Tool Calling 的关系，以及什么时候还需要你亲手把它写出来。

## 背景：会推理的模型为什么还需要"行动"

大模型天然具备两种能力，但它们曾经是分开的：

- **推理**：思维链（Chain-of-Thought）提示让模型一步步写出推理过程。但推理只发生在参数里的知识上，知识过期或缺失时，模型会一路"编"下去。
- **行动**：让模型生成调用外部工具的指令。但不会"想"的行动者拿到结果后不知道下一步该干什么，一步错、步步错。

论文里的对比很直观：在 HotpotQA 多跳问答上，只推理的模型会基于记忆幻觉出"答案"；只行动的模型查完一条资料就直接下结论。ReAct 把两者交替起来——**推理轨迹帮助模型规划、追踪和更新行动方案、处理异常，行动让模型从外部环境获取真实信息**——幻觉与错误传播明显减少。论文在问答、事实核查和两个交互式决策任务上验证了这一点，其中两个决策任务分别比当时的方法高出 34% 和 10% 的绝对成功率。

对工程而言还有一个容易被低估的收益：**可解释性**。ReAct 的轨迹（想了什么、做了什么、看到了什么）天然就是一份排查报告。生产 Agent 出错时，你要 reconstruct 的正是这条链路——本博客《AI Agent 分布式追踪入门》讲的链路记录，本质上就是在给 ReAct 循环留证据。

## 核心概念：一个循环，三种角色

ReAct 的每一步由三部分组成：

| 角色 | 内容 | 类比 Java 开发 |
| --- | --- | --- |
| Thought | 模型的推理：现在缺什么、下一步为什么这么做 | 调试时的思路 |
| Action | 模型决定的动作：调用哪个工具、传什么参数 | 发起一次方法调用 |
| Observation | 环境返回的结果：工具输出、检索内容、执行反馈 | 方法的返回值 |

循环执行，直到模型认为可以给出最终答案：

```text
用户问题
  -> Thought：我需要先查订单状态
  -> Action：query_order(orderNo=SO2026)
  -> Observation：订单已签收，金额 1299 元
  -> Thought：符合退款政策条件，还需确认退货物流
  -> Action：query_return_logistics(orderNo=SO2026)
  -> Observation：退货在途，预计明天送达
  -> Thought：信息足够，可以给出结论
  -> Final Answer：...
```

### 现代 Tool Calling 就是内置的 ReAct

这是初学者最容易困惑的一点：**你没有在提示词里写过 "Thought:"，为什么你的 Spring AI 应用已经在跑 ReAct？**

因为原生 Tool Calling 把这个循环内置了。Spring AI 的流程是：工具定义随请求发给模型 → 模型返回工具调用请求（这是 Action）→ 应用执行工具，结果作为工具响应消息回传（这是 Observation）→ 模型基于结果继续生成（新一轮 Thought + Action，或最终答案）。循环由框架自动执行，"Thought"不再是提示词里的显式文本，而是隐含在模型生成过程中的推理。

所以今天讨论 ReAct，实际是在讨论三件事：

1. **理解内置循环**：知道框架在替你跑什么，才能解释为什么工具结果的质量直接影响下一轮决策。
2. **治理循环**：观察结果多大、循环几轮截止、动作前要不要校验——这些边界不在论文里，在工程里。
3. **手动实现**：模型没有原生工具调用能力，或需要把推理轨迹显式暴露给观测系统时，亲手把循环写出来。

## 适用场景与不适用场景

### 适用场景

- **多步任务且步骤依赖中间结果**：先查再判断、判断完再执行的任务，天然适合 ReAct 结构。
- **模型没有原生工具调用能力**：小尺寸本地模型或老模型不支持 function calling，用提示词格式的 ReAct 依然可行（本博客的 Ollama、Docker Model Runner 场景里常遇到这类模型）。
- **需要显式推理轨迹做观测或审计**：合规要求"为什么这么办"留痕时，显式 Thought 比隐式推理更容易进日志。
- **教学与调试**：手写一遍循环，是理解所有 Agent 框架内部机制的最快路径。

### 不适用场景

- **模型已支持原生 Tool Calling 的生产链路**：优先用原生能力，别在支持内置循环的模型上硬套提示词格式的 ReAct——两套协议叠加，效果反而更差。
- **单步可完成的任务**：一次调用加几个工具就能答对的问题，循环只是开销。
- **对延迟极度敏感的简单请求**：每多一轮循环就多一次模型调用。
- **动作空间巨大且无结构**：Action 如果无法收敛到有限集合，循环会发散，这类问题先治理工具边界（见本博客《Spring AI Agent 工具边界入门》）。

## 工程落地：手写一个最小 ReAct 循环

生产链路优先用 Spring AI 原生 Tool Calling。下面手写循环有两个用途：让初学者看见 ReAct 的骨骼；作为模型不支持原生工具调用时的备选实现。延续本博客的一贯边界：**动作集合、工具执行与轮次上限由 Java 代码持有**。

### 定义循环协议

```java
package com.llcode.blog.agent.react;

import java.util.List;

/**
 * 可执行动作集合。
 *
 * <p>模型只能从这个枚举中选择动作，不能发明新动作。</p>
 */
public enum ReactAction {
    QUERY_ORDER,
    QUERY_RETURN_LOGISTICS,
    FINISH
}

/**
 * 模型输出的单步决策。
 *
 * @param thought 本轮推理：缺什么信息、为什么这么选
 * @param action 选定的动作
 * @param actionInput 动作参数，如订单号；FINISH 时为空
 * @param answer action 为 FINISH 时的最终答案
 */
public record ReactStep(
    String thought,
    ReactAction action,
    String actionInput,
    String answer
) {
}

/**
 * ReAct 循环的最终产出。
 *
 * @param answer 最终答案，未收敛时为空
 * @param transcript 完整推理轨迹，用于日志与离线评估
 * @param converged 是否在步数上限内正常收敛
 */
public record ReactResult(
    String answer,
    List<String> transcript,
    boolean converged
) {
    /**
     * 构造未收敛结果：不伪造答案，如实携带已累计的轨迹。
     */
    public static ReactResult unconverged(List<String> transcript) {
        return new ReactResult(null, transcript, false);
    }
}
```

### 编排循环：思考、行动、观察回填

```java
package com.llcode.blog.agent.react;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.List;

/**
 * 手写 ReAct 循环编排器。
 *
 * <p>核心协作对象：决策解析用的 ChatClient、工具执行注册表。
 * 适用于不支持原生工具调用的模型或需要显式推理轨迹的场景。</p>
 */
@Component
public class ManualReactLoop {

    private static final int MAX_STEPS = 6;

    private final ChatClient chatClient;
    private final OrderTools orderTools;
    private final ReturnLogisticsTools logisticsTools;

    public ManualReactLoop(ChatClient chatClient, OrderTools orderTools,
                           ReturnLogisticsTools logisticsTools) {
        this.chatClient = chatClient;
        this.orderTools = orderTools;
        this.logisticsTools = logisticsTools;
    }

    /**
     * 执行 ReAct 循环直到模型给出最终答案。
     *
     * <p>业务约束：最多 {@value MAX_STEPS} 步；步数耗尽仍未收敛时
     * 显式失败，不做静默兜底。</p>
     *
     * @param question 用户问题
     * @return 最终答案与完整推理轨迹
     */
    public ReactResult run(String question) {
        List<String> transcript = new ArrayList<>();

        for (int step = 0; step < MAX_STEPS; step++) {
            ReactStep decision = ask(question, transcript);

            // MAIN：模型宣布收敛，返回最终答案与完整轨迹。
            if (decision.action() == ReactAction.FINISH) {
                return new ReactResult(decision.answer(), transcript, true);
            }

            // MAIN：动作只按后端映射执行，参数由后端组装，不接受模型提供的任意指令。
            String observation = switch (decision.action()) {
                case QUERY_ORDER -> orderTools.queryOrder(decision.actionInput());
                case QUERY_RETURN_LOGISTICS -> logisticsTools.query(decision.actionInput());
                case FINISH -> throw new IllegalStateException("FINISH 分支不应携带观察回填");
            };

            // MAIN：观察结果截断后回填，防止一份大 JSON 撑爆下一轮上下文。
            transcript.add("Thought: " + decision.thought());
            transcript.add("Action: " + decision.action() + "(" + decision.actionInput() + ")");
            transcript.add("Observation: " + truncate(observation, 500));
        }

        return ReactResult.unconverged(transcript);
    }

    /**
     * 调用模型产出下一步决策。
     *
     * @param question 用户问题
     * @param transcript 已累计的推理轨迹
     * @return 结构化的单步决策
     */
    private ReactStep ask(String question, List<String> transcript) {
        return chatClient.prompt()
            .user("""
                你是客服 Agent，通过"思考-行动-观察"循环解决问题。
                每轮只输出一步：thought 写清当前缺什么、为什么这么选；
                action 从 QUERY_ORDER、QUERY_RETURN_LOGISTICS、FINISH 中选择；
                信息足够时选择 FINISH 并在 answer 给出最终答复。
                历史轨迹：
                %s
                用户问题：%s""".formatted(transcript.isEmpty() ? "（尚无）" : transcript, question))
            .call()
            .entity(ReactStep.class);
    }

    /**
     * 观察结果截断。
     */
    private String truncate(String observation, int maxLength) {
        return observation.length() <= maxLength
            ? observation
            : observation.substring(0, maxLength) + "……（已截断）";
    }
}
```

三个值得注意的工程细节：

- **Observation 回填是循环的命门**。论文里 Observation 是一行检索摘要，工程里工具往往返回几百 KB 的 JSON。整段塞回去，上下文被撑爆，下一轮推理质量骤降——生产实现必须做字段选择与截断，完整做法见本博客《Spring AI Agent 工具输出治理入门》。
- **Action 是枚举，不是自由文本**。提示词格式 ReAct 最经典的翻车是模型"发明"一个不存在的工具名或输出一段 Shell 命令。动作收敛到枚举、参数由后端组装，这条边界与原生 Tool Calling 的工具注册机制完全同构。
- **轨迹即观测数据**。`transcript` 除了驱动循环，还应该进日志或追踪系统。它就是《AI Agent 轨迹评估入门》里说的"每一步"——离线评估时，你会庆幸当初把 Thought 存了下来。

### 与原生 Tool Calling 的关系

| | 手写 ReAct 循环 | 原生 Tool Calling |
| --- | --- | --- |
| 推理显式性 | Thought 显式存于轨迹 | 隐式在模型生成中 |
| 循环驱动者 | 你的 Java 代码 | Spring AI 框架 |
| 动作约束 | 枚举 + 后端映射 | 工具注册 + Schema |
| 适用模型 | 任意文本模型 | 支持工具调用的模型 |
| 生产建议 | 备选与观测场景 | 默认选择 |

两者不是竞争关系：手写一遍，你就知道框架在替你做什么、每个边界（截断、上限、枚举）为什么存在；生产上模型支持原生调用时，仍然回到框架内置循环。

## 与相关机制的区别：别把四件事混成一件

| 机制 | 回答的问题 | 本博客对应文章 |
| --- | --- | --- |
| ReAct 模式（本文） | 推理与行动如何交替驱动任务 | 本文 |
| Advisor 顺序与工具循环 | Spring AI 内置循环的执行与拦截顺序 | Spring AI Advisor 顺序与 Tool Calling 循环入门 |
| 工具输出治理 | Observation 太大怎么办 | Spring AI Agent 工具输出治理入门 |
| 无进展循环检测 | 循环空转怎么停 | AI Agent 无进展循环检测入门 |

ReAct 定义循环的形状，其余机制治理循环的每个环节：结果回填的质量、拦截的顺序、终止的条件。它们在同一个循环里协同，而不是互相替代。

## 常见坑

### 1. 观察结果整段塞回上下文

工具返回的完整 JSON 包含几十个无关字段，两三轮之后上下文里全是噪音，模型开始"忘了"最初的问题。**修正方式**：回填前做字段筛选与截断，只保留与决策相关的信息。

### 2. 把 Thought 原样透出给用户

模型的中间推理不是给用户看的答复：可能包含草稿式错误判断、内部系统名称，还会让用户误以为"它想的就是最终结论"。**修正方式**：Thought 进日志与观测系统，界面只展示最终答案；确需展示过程时，呈现的是工具动作与结果的摘要，不是推理原文。

### 3. 循环没有步数上限

模型在两个工具之间来回横跳，或者反复"再确认一下"，成本随轮次失控。**修正方式**：`MAX_STEPS` 由代码持有；耗尽显式失败，转人工或告警。

### 4. Action 是自由文本

模型输出 `"调用退款接口http://..."`，后端若照单执行就是一次提示注入的成功。**修正方式**：动作收敛到枚举，参数结构化，后端只按映射执行——本博客《AI Agent 计划校验入门》的原则在单步粒度上同样成立。

### 5. 以为原生 Tool Calling 没有"想"

开发者看到界面只有最终答案，以为模型是"直接答的"，于是排查问题时只看输入输出、忽略中间的工具调用序列。**修正方式**：打开框架的工具调用日志——每一次工具请求与响应都是一次 Action 与 Observation，排查链路问题从那里开始。

### 6. 给支持原生调用的模型硬套提示词格式

模型同时收到工具定义和 ReAct 格式提示，两套协议互相干扰，输出格式开始漂移。**修正方式**：模型支持原生工具调用时直接用原生能力；提示词格式 ReAct 只留给没有原生能力的模型。

## 实践建议

1. 先确认模型能力：支持原生 Tool Calling 就用内置循环，把精力放在工具定义与输出治理上。
2. 手写循环时，动作集合用枚举、参数由后端组装、轮次由代码持有，三样缺一不可。
3. Observation 回填前必做筛选与截断，把"喂给下一轮的内容"当作上下文预算来管理。
4. 把完整轨迹（Thought、Action、Observation）写入日志或追踪系统，它同时服务排查与离线评估。
5. Thought 不进用户界面；面向用户的"过程展示"用动作与结果摘要另行生成。
6. 循环结束后检查轨迹：是否有重复动作、是否一轮就收敛、哪一步的观察导致决策转向——这些是优化工具定义的直接线索。
7. 论文的优势结论（幻觉减少、成功率提升）是在它的实验设置下得出的，你的场景收益要用自己的一组评测用例验证，不要直接搬结论。

## 总结

ReAct 的本质，是让"想"和"做"交替约束彼此：推理决定下一步行动，观察校正下一步推理。论文给了模式，工程给出边界：

- 现代 Tool Calling 已经内置了这个循环，理解它、治理它，是使用任何 Agent 框架的前提。
- Observation 的质量决定循环的质量：回填前筛选与截断，别让上下文被噪音撑爆。
- Action 必须收敛到后端持有的有限集合，Thought 属于日志而非用户界面。
- 循环必须有确定性的终点：步数上限由代码持有，超限显式失败。

守住这条边界，"边想边做"才是一个可观测、可终止、可审计的工程结构，而不是一段放任模型自言自语的提示词。

## 参考资料

- [ReAct: Synergizing Reasoning and Acting in Language Models（arXiv:2210.03629）](https://arxiv.org/abs/2210.03629)
- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [OpenAI：Function Calling 指南](https://developers.openai.com/api/docs/guides/function-calling)
