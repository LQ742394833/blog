---
title: Spring AI Prompt Engineering Patterns 入门：把提示词从“临时字符串”变成可维护的工程资产
description: 面向有 Java 和 Spring Boot 基础、但 AI 工程经验较少的读者，系统讲清楚 Spring AI 中 PromptTemplate、提示词模式、评估与观测的落地方法，帮助你把提示词写得更稳、更可维护。
date: 2026-06-15
tags:
  - Spring AI
  - Prompt Engineering
  - Spring Boot
  - ChatClient
  - AI 工程化
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L1-入门
articleType: guide
---

# Spring AI Prompt Engineering Patterns 入门：把提示词从“临时字符串”变成可维护的工程资产

很多 Java 团队第一次做 AI 功能时，最容易低估的一件事，不是模型选型，而是 **Prompt 本身也是代码的一部分**。

常见起步方式通常是这样：

```java
String prompt = "你是一个智能助手，请总结下面内容：" + content;
```

Demo 阶段这样写似乎也能跑，但项目稍微往前走一步，问题就会集中爆发：

- 同一个接口在不同人手里越改越长，提示词版本不可追踪；
- 新增“必须输出 JSON”“必须引用资料”“不要编造”之后，旧提示词互相打架；
- 一个模型效果不错，换另一个模型后风格和稳定性明显变化；
- 线上出问题时，只知道“模型答错了”，却不知道是提示词问题、参数问题还是上下文问题。

这篇文章想解决的，就是这个很工程化、但又非常基础的问题：

**如何在 Spring AI 里，把 Prompt 从随手拼接的字符串，升级成可维护、可复用、可验证的工程资产。**

如果你已经有 Java / Spring Boot 基础，但刚开始做 AI 应用，建议重点关注下面几个问题：

- Prompt 工程到底在解决什么问题，为什么它不是“会写几句提示词”那么简单；
- Spring AI 里 `PromptTemplate`、`ChatClient`、`TemplateRenderer` 分别负责什么；
- 什么场景适合做 Prompt Pattern，什么场景不该只靠 Prompt 硬撑；
- 如何写出更适合后端项目维护的提示词结构；
- 怎样用评估、日志和版本约束把 Prompt 从“玄学”变成可迭代能力。

## 背景与问题

先看一个很典型的企业场景。

你做了一个基于 Spring Boot 的“变更摘要助手”，希望它读取发布记录后，输出一段适合发给测试同学的说明。最早的代码可能只有一条调用链：

```java
String result = chatClient.prompt()
    .user("请把以下发布记录总结成一段话：" + releaseNote)
    .call()
    .content();
```

一开始大家会觉得效果还行，但很快业务会继续提需求：

- 不能只总结，要分“变更点 / 风险点 / 回归建议”；
- 不能讲空话，要尽量保留版本号和模块名；
- 不能编造未在发布记录中出现的信息；
- 输出还要适合前端直接展示；
- 如果资料不足，要明确说明“不确定”。

这时如果你还继续在原字符串上硬拼，很容易出现下面这些问题：

- 逻辑分散：系统提示、用户提示、动态参数混在一起；
- 可读性差：改一条规则要在大字符串里找半天；
- 复用困难：同一套约束在多个接口里复制粘贴；
- 风险不可见：谁改了提示词、改完影响了什么，没有统一验证。

所以 Prompt 工程的目标，不是“把词写得更漂亮”，而是：

1. 让模型更稳定地理解你的真实意图；
2. 让提示词结构更清晰、更能维护；
3. 让输出行为可以被验证、被观测、被迭代。

## 先把核心概念讲清楚

## Prompt 工程不只是“会提问”

OpenAI 官方文档把 Prompt Engineering 定义为：通过编写更有效的指令，让模型更稳定地产生符合要求的结果。这个定义里最重要的词不是“写”，而是“稳定”。

对后端工程师来说，可以把它理解成：

- 不是追求偶尔答对；
- 而是追求在一组相似请求里，大多数时候都答得像你预期。

所以 Prompt 工程本质上更接近接口设计和行为约束，而不是聊天技巧。

## Spring AI 里的 Prompt 不是裸字符串

Spring AI 官方文档说明，`ChatClient` 内部会使用 `PromptTemplate` 处理用户消息和系统消息中的模板变量替换。也就是说，在 Spring AI 里更推荐的思路不是到处手工拼字符串，而是把 Prompt 看成“模板 + 参数”。

这和 Java Web 开发里的模板思路很像：

- 模板负责描述结构；
- 参数负责填入动态内容；
- 调用代码负责组合和发送。

## `PromptTemplate` 和 `TemplateRenderer` 的职责

根据 Spring AI 官方文档：

- `PromptTemplate` 负责把模板和参数渲染成最终 Prompt；
- 默认使用的 `TemplateRenderer` 是 `StTemplateRenderer`；
- 默认模板变量语法是 `{}`；
- 如果 Prompt 中要嵌入 JSON，Spring AI 也支持改用别的分隔符，避免和 JSON 花括号冲突。

这一点非常重要，因为很多初学者会踩下面这个坑：

```text
请按以下 JSON 输出：
{
  "summary": "...",
  "risk": "..."
}
```

如果同一个模板里又刚好用了 `{variable}` 形式的参数，占位符和 JSON 花括号就可能让模板可读性迅速下降。工程上更稳的做法是主动切换分隔符，而不是靠肉眼硬分辨。

## Prompt Pattern 不是银弹

Spring AI 新版参考文档专门提供了 `Prompt Engineering Patterns` 指南，说明提示词模式不是只停留在理论层，而是可以直接翻译成基于 `ChatClient` 的 Java 实现。

但要注意：Prompt Pattern 只能帮助模型更好地理解任务，它不等于：

- 实时数据查询；
- 业务规则引擎；
- 权限系统；
- 结构化数据校验；
- 工具调用编排。

换句话说，Prompt 很重要，但它不是所有问题都该用 Prompt 解决。

## 什么场景适合重点做 Prompt Engineering

下面这些场景，通常很适合优先提升 Prompt 质量：

- 内容总结、改写、归纳、解释；
- 知识问答中的回答风格和输出边界约束；
- 工单分类、风险识别、信息抽取前的任务定义；
- 多步骤 AI 流程里，对单一步骤的角色、目标、限制进行明确约束；
- 同一业务接口需要长期维护，且经常被多人调整提示词。

更贴近 Java / Spring Boot 团队的例子包括：

- 发布记录总结助手；
- 运维告警解释助手；
- SQL 变更风险摘要；
- 工单优先级建议；
- 面向客服或实施同学的知识说明生成。

这些场景有个共同点：**模型主要是在“理解任务并组织输出”，而不是替你查询实时系统。**

## 什么场景不适合只靠 Prompt 硬撑

下面这些情况，如果你还只想着“再补几句提示词”，通常会走偏：

- 需要查实时订单、库存、工单状态；
- 需要调用外部服务或企业内部 API；
- 需要严格 JSON、DTO、枚举值输出给下游系统消费；
- 需要稳定遵循复杂业务规则；
- 需要跨多轮自动规划和执行动作。

这类问题更适合分别用：

- Tool Calling；
- Structured Output；
- RAG；
- 明确的程序逻辑；
- Agent 工作流。

可以粗略记一个判断方式：

- 问“怎么说、怎么总结、怎么解释”，先看 Prompt；
- 问“查什么、调什么、执行什么”，先看工具和程序逻辑；
- 问“必须按什么结构返回”，先看结构化输出；
- 问“依据企业资料回答什么”，先看 RAG。

## 一个适合小白理解的 Prompt 结构

对后端工程读者来说，我更推荐把一个可维护 Prompt 拆成四部分：

| 组成部分 | 作用 | 常见内容 |
| --- | --- | --- |
| 角色 | 告诉模型你是谁 | 你是发布助手、知识助手、工单分析助手 |
| 目标 | 告诉模型这次具体要做什么 | 总结、分类、解释、抽取 |
| 约束 | 告诉模型什么能做、什么不能做 | 不要编造、资料不足要说明、不输出无关内容 |
| 输出要求 | 告诉模型结果应该长什么样 | 分点输出、按固定标题、控制字数、保留术语 |

很多团队 Prompt 不稳定，不是因为模型太差，而是这四层混在一起，甚至缺了其中两层。

## Spring AI 里的落地思路

## 第一层：先用 `ChatClient` 模板化，而不是手写字符串拼接

Spring AI 官方文档说明，`ChatClient` 的 `.user()` 和 `.system()` 都支持模板参数。对刚入门的项目，建议先从这个层级做规范化。

```java
package com.llcoding.blog.ai.prompt;

import java.util.Map;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.stereotype.Service;

/**
 * 发布记录总结服务。
 *
 * <p>该服务演示如何使用 Spring AI 的模板化提示词，
 * 将角色、任务目标和动态内容拆开表达，避免在业务代码中直接拼接长字符串。</p>
 */
@Service
public class ReleaseSummaryService {

    private final ChatClient chatClient;

    /**
     * 构造发布记录总结服务。
     *
     * @param chatClientBuilder Spring AI 提供的 ChatClient 构造器
     */
    public ReleaseSummaryService(ChatClient.Builder chatClientBuilder) {
        this.chatClient = chatClientBuilder.build();
    }

    /**
     * 总结发布记录。
     *
     * @param systemName 系统名称
     * @param releaseNote 发布记录正文
     * @return 模型生成的总结结果
     */
    public String summarize(String systemName, String releaseNote) {
        return chatClient.prompt()
            .system("""
                你是企业内部的发布说明整理助手。
                你的目标是把技术变更说明整理成测试同学能快速理解的摘要。
                如果原始材料不足以支持明确结论，请直接说明“当前材料不足以确认”，不要自行编造。
                """)
            .user(u -> u
                .text("""
                    请总结 {systemName} 的本次发布内容。

                    输出要求：
                    1. 按“变更点 / 风险点 / 回归建议”三个小节输出。
                    2. 优先保留原文中的模块名、接口名、版本号。
                    3. 不要输出原文中没有出现的上线结论。

                    原始发布记录如下：
                    {releaseNote}
                    """)
                .params(Map.of(
                    "systemName", systemName,
                    "releaseNote", releaseNote
                )))
            .call()
            .content();
    }
}
```

这个版本的重点不是“词写得多好”，而是先把结构立住：

- 系统角色在 `.system()`；
- 业务任务在 `.user()`；
- 动态数据通过参数注入；
- 约束写清楚“资料不足要说不足”。

## 第二层：用 `PromptTemplate` 把公共 Prompt 抽成可复用资产

如果一套提示词会被多个接口复用，或者你希望独立维护模板，直接使用 `PromptTemplate` 会更清晰。

```java
package com.llcoding.blog.ai.prompt;

import java.util.Map;

import org.springframework.ai.chat.prompt.Prompt;
import org.springframework.ai.chat.prompt.PromptTemplate;
import org.springframework.stereotype.Component;

/**
 * 发布记录提示词工厂。
 *
 * <p>该组件负责统一管理发布摘要场景的提示词模板，
 * 避免相同规则散落在多个 Service 中重复维护。</p>
 */
@Component
public class ReleasePromptFactory {

    /**
     * 创建发布记录总结 Prompt。
     *
     * @param systemName 系统名称
     * @param releaseNote 发布记录正文
     * @return 可直接发送给模型的 Prompt 对象
     */
    public Prompt createSummaryPrompt(String systemName, String releaseNote) {
        PromptTemplate promptTemplate = new PromptTemplate("""
            你是企业内部的发布说明整理助手。
            你的任务是根据给定材料输出测试可读的变更摘要。

            约束要求：
            1. 只能基于输入材料回答。
            2. 如果材料不足，请明确写出“当前材料不足以确认”。
            3. 不要擅自新增未出现的模块、接口或风险结论。

            输出格式：
            ### 变更点
            ### 风险点
            ### 回归建议

            系统名称：{systemName}
            发布记录：
            {releaseNote}
            """);

        return promptTemplate.create(Map.of(
            "systemName", systemName,
            "releaseNote", releaseNote
        ));
    }
}
```

这种做法更像 Java 项目里把 SQL、模板或 DSL 抽成独立资产，而不是把所有表达式都塞在业务方法里。

## 第三层：遇到 JSON 片段时，主动处理模板分隔符冲突

Spring AI 官方 `ChatClient` 文档明确提到：如果 Prompt 中要包含 JSON，默认的 `{}` 模板变量分隔符可能和 JSON 冲突，可以改成别的分隔符。

这在做结构化输出、Few-shot 示例、固定 JSON 样例时很常见。

```java
package com.llcoding.blog.ai.prompt;

import java.util.Map;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.SimpleLoggerAdvisor;
import org.springframework.ai.chat.prompt.StTemplateRenderer;
import org.springframework.stereotype.Service;

/**
 * 工单分类提示词示例服务。
 *
 * <p>该示例通过修改模板分隔符，避免 Prompt 中的 JSON 示例
 * 与默认的模板占位符语法发生冲突。</p>
 */
@Service
public class TicketClassificationService {

    private final ChatClient chatClient;

    /**
     * 构造工单分类服务。
     *
     * @param chatClientBuilder Spring AI 提供的 ChatClient 构造器
     */
    public TicketClassificationService(ChatClient.Builder chatClientBuilder) {
        this.chatClient = chatClientBuilder
            .defaultAdvisors(new SimpleLoggerAdvisor())
            .templateRenderer(StTemplateRenderer.builder()
                .startDelimiterToken('<')
                .endDelimiterToken('>')
                .build())
            .build();
    }

    /**
     * 分类工单文本。
     *
     * @param ticketContent 工单内容
     * @return 分类结果说明
     */
    public String classify(String ticketContent) {
        return chatClient.prompt()
            .user(u -> u
                .text("""
                    请阅读工单内容，并按如下 JSON 结构输出：
                    {
                      "category": "问题分类",
                      "priority": "优先级",
                      "reason": "判断依据"
                    }

                    工单内容：
                    <ticketContent>
                    """)
                .param("ticketContent", ticketContent))
            .call()
            .content();
    }
}
```

这个例子想强调的是：**Prompt 工程不仅是文案问题，也是模板系统和工程可维护性问题。**

## 第四层：把“模式”当成可复用套路，而不是每次从头写

Spring AI 官方 `Prompt Engineering Patterns` 文档给出的核心价值，是把常见提示词模式转成可工作的 Java 示例。对于初学者，我建议优先理解下面几类最实用的模式。

### 1. 角色 + 明确任务 + 明确边界

这是最基础、最通用、收益也最高的一类模式。

适合场景：

- 总结；
- 解释；
- 归纳；
- 风险识别；
- 面向不同对象改写同一份材料。

最关键的不是“角色写得多花”，而是把边界写清楚，例如：

- 不要编造；
- 材料不足要承认不足；
- 优先引用输入中已有事实；
- 输出只保留对当前用户有价值的信息。

### 2. Few-shot 示例模式

如果你的任务不是简单摘要，而是“希望输出风格尽量稳定”，Few-shot 往往比单句要求更有效。

比如你希望工单摘要始终保持“问题现象 -> 影响范围 -> 建议动作”的格式，可以在 Prompt 里提供一到两个高质量示例，让模型理解你想要的形状。

但要注意两个现实问题：

- 示例太多会抬高 Token 成本；
- 示例过旧会把过时风格一起固化进去。

所以 Few-shot 适合做“小而精”的模式锚定，不适合把几十条案例硬塞进去。

### 3. 分步骤思考，但不要把业务规则外包给模型

Prompt 里可以要求模型“先识别关键信息，再输出结果”，这对复杂摘要或分类任务通常有帮助。

但要注意边界：

- 可以让模型分步骤理解文本；
- 不要让模型代替程序做权限判断、金额阈值判断、审批规则判断。

换句话说，Prompt 可以辅助语言理解，但不能替代本该由代码保证的确定性逻辑。

### 4. 明确“不确定性表达”

这对企业项目特别关键。

很多初学者写 Prompt 时，只强调“尽量回答”，却没有明确“答不出来怎么办”。结果就是模型宁愿编，也不愿承认不知道。

更稳的约束应该明确告诉模型：

- 输入材料不足时要直接说明；
- 材料冲突时要指出冲突；
- 未确认的版本、价格、能力不要写成确定事实。

这也是为什么本文不建议只追求“语气像专家”，而更重视“是否明确承认不确定性”。

## 一个更贴近工程落地的组合示例

下面给一个更实用的示例：把 Prompt 模板、Few-shot 和输出约束组合在一起，做“发布风险摘要”。

```java
package com.llcoding.blog.ai.prompt;

import java.util.Map;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.stereotype.Service;

/**
 * 发布风险分析服务。
 *
 * <p>该服务演示在同一个 Prompt 中组合角色设定、Few-shot 示例、
 * 输出结构要求和不确定性约束，适合发布评审、测试评审等企业场景。</p>
 */
@Service
public class ReleaseRiskAnalysisService {

    private final ChatClient chatClient;

    /**
     * 构造发布风险分析服务。
     *
     * @param chatClientBuilder Spring AI 提供的 ChatClient 构造器
     */
    public ReleaseRiskAnalysisService(ChatClient.Builder chatClientBuilder) {
        this.chatClient = chatClientBuilder.build();
    }

    /**
     * 生成发布风险摘要。
     *
     * @param releaseNote 发布记录
     * @return 风险分析结果
     */
    public String analyze(String releaseNote) {
        return chatClient.prompt()
            .system("""
                你是企业内部的发布风险评审助手。
                你需要根据输入材料，帮助测试和研发快速识别上线风险。
                你只能依据输入内容判断，不能补充材料中没有出现的事实。
                如果无法判断，请明确写“当前材料不足以确认”。
                """)
            .user(u -> u
                .text("""
                    下面先给你一个示例。

                    示例输入：
                    - 新增订单导出字段：buyerLevel
                    - 修改退款回调重试机制
                    - 调整会员积分过期任务执行时间

                    示例输出：
                    风险等级：中
                    核心风险：
                    1. 退款回调重试机制变更可能影响异常补偿链路。
                    2. 导出字段新增需要验证前端、导出模板和下游接收方兼容性。
                    建议回归：
                    1. 验证退款失败、重试成功、重试失败三类路径。
                    2. 验证订单导出在旧模板和新模板下的展示结果。

                    现在请分析以下真实输入，并按同样结构输出：
                    <releaseNote>
                    """)
                .param("releaseNote", releaseNote))
            .call()
            .content();
    }
}
```

这个例子体现了几个对初学者很重要的点：

- 先定义角色；
- 再定义任务目标；
- 再用示例约束输出形状；
- 最后保留“不确定性说明”这条安全边界。

## 常见坑

## 1. 把 Prompt 当成一次性文案，而不是版本化资产

这是最常见的问题。

如果你的提示词散落在：

- Controller；
- Service；
- 配置类；
- 临时测试脚本；
- 前端字符串常量；

后面几乎一定会失控。

更稳的做法是：

- 按场景集中管理；
- 按业务语义命名；
- 和代码一起进入版本控制；
- 改动后配套回归样本验证。

## 2. 提示词越长越好

不是。

很多人一看到效果不稳定，就不断往里追加要求，结果 Prompt 越来越长，甚至互相冲突。

常见副作用包括：

- 核心任务被冗余要求淹没；
- 模型注意力分散；
- 成本上升；
- 不同约束互相打架。

更好的做法通常是：

1. 先写清核心任务；
2. 再加少量高价值约束；
3. 再用样本评估验证是否真的变好了。

## 3. 用 Prompt 替代程序逻辑

例如：

- “只有管理员才允许删除”；
- “金额超过 5 万必须二次审批”；
- “当前租户不能访问别的租户数据”。

这些都应该由程序保证，而不是写成一句“请遵守权限规则”就结束。

Prompt 是行为约束，不是权限系统。

## 4. 不做模型版本约束和评估

OpenAI 官方文档明确建议，生产应用应尽量固定到明确的模型快照，并建立测试和评估机制，用来监控 Prompt 行为在迭代或升级模型后的变化。

这条建议非常适合企业项目，因为你迟早会遇到下面这些事：

- 模型升级后输出风格变了；
- 某个供应商的兼容性发生变化；
- 原来有效的提示词，在新模型上不再是最佳写法。

如果没有固定版本和评估样本，你会很难知道到底是 Prompt 退化了，还是模型行为变了。

## 5. 日志开关一开到底，却忽略敏感信息

Spring AI Observability 文档明确提到，Prompt 和 Completion 日志默认并不会导出，因为内容通常很大，而且可能包含敏感信息。

这意味着工程上要平衡两件事：

- 没有日志，很难排查问题；
- 日志开太多，又可能暴露隐私或业务敏感数据。

所以更实际的建议是：

- 测试环境可以有选择地开启；
- 生产环境不要默认全量记录原始 Prompt；
- 对用户输入、资料片段、工具结果做好脱敏策略。

## 实践建议

如果你准备在 Spring Boot 项目里认真做 Prompt 工程，我建议按下面顺序推进：

1. 先选一个单一场景，例如发布摘要、告警解释、工单分类。
2. 先把 Prompt 从字符串拼接改成模板化写法。
3. 把角色、目标、约束、输出要求拆开表达。
4. 对关键场景补一到两个 Few-shot 示例，而不是堆很多案例。
5. 对“资料不足怎么回答”写出明确规则。
6. 准备一批真实输入样本，回归验证每次 Prompt 改动。
7. 固定模型版本，避免一边改 Prompt 一边偷偷换模型。
8. 补齐日志、指标和调用链观测，但不要忽略敏感信息风险。

## 一个容易执行的最小检查清单

每次你准备上线一个新的 Prompt，可以先问自己这几个问题：

| 检查项 | 要点 |
| --- | --- |
| 任务是否单一 | 一个 Prompt 最好只解决一个主任务 |
| 边界是否清楚 | 是否明确说明不能编造、资料不足要直说 |
| 结构是否清晰 | 角色、目标、约束、输出要求是否分层 |
| 参数是否模板化 | 是否还在手工拼接长字符串 |
| 是否有回归样本 | 改完 Prompt 后是否能批量验证 |
| 是否有观测能力 | 出问题时能否定位是 Prompt、模型还是上下文问题 |

## 总结

Prompt 工程对 Java / Spring Boot 团队真正重要的地方，不在于“把话说得更像 AI”，而在于：

- 让模型行为更稳定；
- 让提示词更可维护；
- 让 AI 接口更像一个可以迭代的工程模块。

如果你现在还处在“能跑通第一个 `ChatClient` 示例”的阶段，那么最值得补的一步，通常不是马上上更复杂的 Agent，而是先把 Prompt 管理方式做好：

- 不再手工拼长字符串；
- 用模板和参数管理动态内容；
- 把常见提示词模式固化下来；
- 用评估和观测验证 Prompt 是否真的变好了。

这样做出来的 AI 功能，才更像企业系统里的一个长期能力，而不只是一次碰巧可用的 Demo。

## 参考资料

- [Spring AI Reference: Prompt Engineering Patterns](https://docs.spring.io/spring-ai/reference/api/chat/prompt-engineering-patterns.html)
- [Spring AI Reference: Prompts](https://docs.spring.io/spring-ai/reference/api/prompt.html)
- [Spring AI Reference: Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI Reference: Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
- [Spring AI Reference: Getting Started](https://docs.spring.io/spring-ai/reference/getting-started.html)
- [OpenAI Prompt Engineering Guide](https://developers.openai.com/api/docs/guides/prompt-engineering)
