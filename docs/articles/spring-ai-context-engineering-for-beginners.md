---
title: Spring AI 上下文工程入门：别只会堆 Prompt，要先把信息送对地方
description: 面向有 Java 和 Spring Boot 基础、但 AI 经验较少的读者，系统讲清上下文工程是什么、为什么它比单纯写 Prompt 更重要，以及如何用 Spring AI 把上下文控制做扎实。
date: 2026-06-12
tags:
  - Spring AI
  - Context Engineering
  - Prompt Engineering
  - Spring Boot
  - AI 工程化
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L1-入门
articleType: guide
---

# Spring AI 上下文工程入门：别只会堆 Prompt，要先把信息送对地方

很多 Java 开发者刚开始做 AI 功能时，最容易把注意力放在“Prompt 怎么写更像高手”。

这当然重要，但项目一旦进入真实业务，很快会发现真正影响效果的，往往不是某一句提示词写得够不够华丽，而是：**你到底把哪些信息、按什么顺序、在什么边界内送给了模型。**

这件事，现在更常被叫作“上下文工程（Context Engineering）”。

如果你已经会写 Spring Boot 接口，但对 AI 应用还比较陌生，这篇文章的目标不是带你追新概念，而是帮你先建立一个更实用的工程认知：

- 为什么很多 AI 项目不是输在模型不够强，而是输在上下文喂得太乱。
- 上下文工程和 Prompt 工程是什么关系，差别在哪里。
- 在 Spring AI 项目里，哪些能力会直接影响上下文质量。
- 哪些场景应该补上下文，哪些场景反而应该少给。
- 怎样用一套小而稳的方式，把 AI 接口从“偶尔答对”推进到“更稳定、更可控”。

## 背景与问题

先看一个很常见的业务需求：

> 用户上传一段需求说明，系统自动生成开发任务拆解、风险提示和下一步建议。

很多团队第一版会这样做：

1. 把用户原文直接丢给模型。
2. 在 `system prompt` 里写一大段角色设定。
3. 如果结果不稳定，就继续往 prompt 里追加规则。
4. 如果还是不稳定，再把历史对话、检索结果、工具结果一股脑塞进去。

短期看，这种方式有时也能跑通 Demo；但真实系统很快会出现几个问题：

| 问题 | 表现 | 根因 |
| --- | --- | --- |
| 回答忽好忽坏 | 同类问题输出风格和准确度不稳定 | 上下文来源太多，优先级不清 |
| 成本上升很快 | token 用量不断放大 | 把不必要的历史、检索片段、工具结果全塞进去了 |
| 幻觉变多 | 模型把旧信息、噪音信息当真 | 缺少可信资料边界与冲突控制 |
| 调试困难 | 你知道“答错了”，但不知道错在检索、记忆还是提示词 | 没有把上下文分层管理 |
| 安全风险升高 | 敏感数据、内部规则、用户原文可能被过度暴露 | 没有控制哪些信息该进入模型 |

这也是为什么 Anthropic、OpenAI、Spring AI 这些官方资料都在不断强调：**模型能力很重要，但真正决定应用质量的，经常是上下文组织方式。**

## 先讲清楚：什么是上下文工程

如果用最适合小白理解的话来说：

> 上下文工程，就是围绕“模型本次调用到底该看到什么信息”做设计、筛选、裁剪、排序和约束。

它不只包括 prompt 文本本身，还包括：

- `system` 指令里定义的角色和规则。
- `user` 输入里的原始问题。
- 历史对话和会话记忆。
- RAG 检索出来的资料片段。
- 工具调用返回的数据。
- 结构化输出约束。
- 模型选择、温度、最大输出长度等生成边界。

### 它和 Prompt 工程的关系

很多人会把上下文工程和 Prompt 工程混在一起，其实可以这样理解：

| 概念 | 更关注什么 |
| --- | --- |
| Prompt 工程 | 你怎么写提示词，让模型更容易理解任务 |
| 上下文工程 | 你到底给模型什么信息，以及这些信息怎么组合 |

换句话说：

- Prompt 工程更像“表达方式”。
- 上下文工程更像“喂料方式”。

如果喂进去的信息本身就杂乱、冲突、冗余，Prompt 写得再漂亮，效果也很难稳定。

## 为什么上下文工程比“堆 Prompt”更重要

对于 Java / Spring Boot 团队来说，上下文工程的重要性主要体现在四个方面。

### 1. 它直接影响回答质量

模型不是从你的数据库、代码仓库、接口文档里“自动知道”事实，它只能基于当前上下文做推断。

如果上下文里：

- 混入了过期知识；
- 同时出现互相冲突的规则；
- 给了太多无关历史消息；
- 检索片段顺序混乱；

那么模型再强，也很容易答偏。

### 2. 它直接影响成本

输入越长，通常 token 越多，调用成本和延迟也越高。

很多团队的成本问题，不是模型单价太贵，而是：

- 把整段历史对话都带上了；
- 把 RAG 检索前 20 条结果全塞进去了；
- 工具返回大段原始 JSON，又没有做摘要；
- 每次都附带一整套冗长规则。

### 3. 它直接影响可控性

业务系统不是聊天玩具。你更关心的是：

- 回答为什么这么生成；
- 哪段资料影响了结论；
- 哪个工具结果被引用了；
- 出错时应该改哪一层。

如果没有上下文分层，你只能“继续调 Prompt”，但这通常不是根治。

### 4. 它直接影响安全和合规

并不是所有数据都应该进入模型。

例如下面这些内容，就要非常谨慎：

- 用户隐私字段；
- 内部审批规则；
- 原始订单、合同、病历、工单全文；
- 没有脱敏的知识库原文；
- 工具返回的敏感系统信息。

AI 应用的一个常见误区，就是把“能拿到的数据”误当成“适合送给模型的数据”。

## Spring AI 项目里，哪些能力会直接影响上下文质量

Spring AI 并没有把“上下文工程”做成一个单独功能点，但它的很多核心能力，本质上都在解决上下文组织问题。

### 1. `ChatClient` 是上下文拼装入口

在 Spring AI 里，大多数对话式调用最终都会经过 `ChatClient`。

你通常会在这里决定：

- `system` 指令是什么；
- `user` 输入怎么传；
- 是否启用顾问链；
- 是否带工具；
- 是否要求结构化输出。

一个最小示例：

```java
package com.llcoding.blog.ai.context;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.stereotype.Service;

/**
 * 面向需求摘要场景的 AI 服务。
 * <p>
 * 该示例的重点不是“让模型自由发挥”，而是先把本次调用需要的上下文边界控制清楚。
 * </p>
 */
@Service
public class RequirementSummaryService {

    private final ChatClient chatClient;

    public RequirementSummaryService(ChatClient.Builder chatClientBuilder) {
        this.chatClient = chatClientBuilder.build();
    }

    /**
     * 基于给定需求原文生成摘要。
     *
     * @param requirementText 用户提交的需求原文
     * @return 适合项目经理和开发人员阅读的结构化摘要文本
     */
    public String summarize(String requirementText) {
        return chatClient.prompt()
            .system("""
                你是企业内部需求分析助手。
                你的任务是提炼业务目标、关键约束和潜在风险。
                如果输入信息不足，请明确指出缺失项，不要猜测。
                """)
            .user("""
                请阅读下面的需求原文，并输出：
                1. 需求目标
                2. 关键约束
                3. 实施风险
                4. 建议补充确认的问题

                需求原文：
                %s
                """.formatted(requirementText))
            .call()
            .content();
    }
}
```

这个例子看起来很简单，但它已经隐含了一个重要原则：

**先把本次任务真正需要的信息定义清楚，再调用模型。**

### 2. Advisors 用来控制“额外上下文怎么接进来”

Spring AI 官方文档把 Advisors 描述为一类可复用的调用链增强机制。对初学者来说，可以把它理解成：

> 在模型真正执行前后，帮你按顺序接入记忆、检索、日志、改写等能力。

这意味着上下文并不一定只来自 `system` 和 `user` 文本，很多时候还来自 Advisor 链。

典型影响包括：

- 会话记忆把历史消息补进来。
- 检索顾问把知识库片段补进来。
- 观测顾问记录本次调用上下文。

如果这些顾问没有控制好，就会出现典型问题：

- 本来只需要当前问题，却把整段历史都带上了。
- 本来只需要 3 条检索结果，却带进了 10 条长文档。
- 本来只需要摘要，却带入了工具原始结果全文。

### 3. Chat Memory 解决“该记什么，不该记什么”

很多小白一听“记忆”就会兴奋，觉得“越能记住越智能”。

但真实工程里，更重要的是：

**记忆不是越多越好，而是越相关越好。**

适合保留记忆的内容通常是：

- 当前会话中的用户偏好；
- 已确认的业务约束；
- 连续多轮对话必须共享的上下文；

不适合长期保留的内容通常是：

- 过期的临时指令；
- 大段无关闲聊；
- 噪音很多的中间推理文本；
- 体积很大的原始资料内容。

### 4. RAG 解决“模型不知道的事实从哪里来”

如果问题依赖企业内知识、产品规则、接口文档、项目资料，那么只靠 prompt 不够。

这时正确做法通常不是继续“写更狠的 Prompt”，而是：

1. 从可信知识源中检索资料。
2. 只选最相关的少量片段。
3. 明确告诉模型应优先依据这些资料作答。

RAG 的价值，不只是“补知识”，更是给上下文建立可信来源边界。

### 5. Structured Output 解决“输出边界不清”

很多人把上下文工程只理解成“输入怎么给”，其实输出约束同样重要。

因为模型如果输出边界不清，往往会反过来放大上下文噪音。例如：

- 你只想要风险列表，它却生成一大段发散分析；
- 你只要 JSON 字段，它却掺了说明文字；
- 你只要结论，它却把不确定内容写得像定论。

所以工程上经常要把“给什么上下文”和“允许输出成什么样”配套考虑。

## 一个适合小白理解的上下文分层模型

建议你把一次 Spring AI 调用，先拆成下面五层：

| 层级 | 作用 | 常见来源 |
| --- | --- | --- |
| 角色层 | 定义模型扮演什么角色、遵守什么原则 | `system prompt` |
| 任务层 | 定义本次要完成什么事 | `user prompt` 或应用层模板 |
| 事实层 | 提供客观资料和业务事实 | RAG、数据库查询结果、接口文档 |
| 记忆层 | 补充与当前会话强相关的历史上下文 | Chat Memory |
| 边界层 | 约束输出格式、长度、工具权限、失败策略 | Structured Output、Tool Calling、参数配置 |

这个分层最大的好处，是你出问题时能更快定位：

- 角色错了，改 `system prompt`。
- 事实不够，改检索或资料源。
- 历史太多，改 memory 策略。
- 输出跑偏，改输出约束。

而不是所有问题都靠“再改一版 Prompt”。

## 适用场景与不适用场景

### 适合重点做上下文工程的场景

- 企业知识问答。
- 需求理解、文档总结、工单分析。
- 接口文档解释、规则比对、合规审查提示。
- 需要结合内部资料、历史对话、工具结果做回答的场景。
- 成本和稳定性都比较敏感的 AI 接口。

### 不适合一开始就做很重上下文编排的场景

- 你还在写第一个 Hello World 聊天接口。
- 只是做开放式灵感生成，对事实准确度要求不高。
- 没有稳定知识源，也没有明确业务边界。
- 还没确认需求是否值得长期工程化投入。

这类场景先做轻量验证就够了，不要一上来就把记忆、RAG、工具、工作流全部接满。

## 一个更贴近 Spring Boot 实战的落地思路

下面给一个更贴近工程实践的方案：做一个“内部知识问答 + 需求说明建议”的 AI 接口。

目标不是最花哨，而是先做到：

- 上下文来源清楚；
- 检索内容有限；
- 记忆范围有限；
- 输出结构稳定；
- 不确定时明确说不确定。

### 第一步：定义结构化输出对象

```java
package com.llcoding.blog.ai.context;

import java.util.List;

/**
 * AI 需求分析结果。
 *
 * @param summary 对需求的简要总结
 * @param risks 识别出的主要风险点
 * @param followUpQuestions 建议继续确认的问题
 * @param confidence 对当前结论把握程度的文字说明
 */
public record RequirementAnalysisResult(
    String summary,
    List<String> risks,
    List<String> followUpQuestions,
    String confidence
) {
}
```

这样做的价值是：先把输出边界定住，避免模型每次自由发挥成不同格式。

### 第二步：限制检索数量，而不是贪多

```java
package com.llcoding.blog.ai.context;

import java.util.List;

import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.SearchRequest;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.stereotype.Service;

/**
 * 需求知识检索服务。
 * <p>
 * 该服务只负责按问题获取少量高相关资料，避免把大量低价值文本塞入模型上下文。
 * </p>
 */
@Service
public class RequirementKnowledgeService {

    private final VectorStore vectorStore;

    public RequirementKnowledgeService(VectorStore vectorStore) {
        this.vectorStore = vectorStore;
    }

    /**
     * 查询与问题最相关的知识片段。
     *
     * @param question 用户问题
     * @return 高相关知识片段列表
     */
    public List<Document> searchRelevantDocuments(String question) {
        return vectorStore.similaritySearch(
            SearchRequest.builder()
                .query(question)
                .topK(3)
                .similarityThreshold(0.75d)
                .build());
    }
}
```

这里最关键的思路不是 API 本身，而是：

- `topK` 不要默认开太大。
- 先保留高相关、少量片段。
- 如果检索质量不够，优先改知识切片和召回策略，而不是简单追加更多文本。

### 第三步：把上下文按职责拼装，而不是混成一坨

```java
package com.llcoding.blog.ai.context;

import java.util.List;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.document.Document;
import org.springframework.stereotype.Service;

/**
 * 需求分析编排服务。
 * <p>
 * 该服务负责把用户问题、检索资料和输出约束按固定职责拼装到一次模型调用中，
 * 是上下文工程在应用层最直接的落地点。
 * </p>
 */
@Service
public class RequirementAnalysisService {

    private final ChatClient chatClient;
    private final RequirementKnowledgeService requirementKnowledgeService;

    public RequirementAnalysisService(ChatClient.Builder chatClientBuilder,
                                      RequirementKnowledgeService requirementKnowledgeService) {
        this.chatClient = chatClientBuilder.build();
        this.requirementKnowledgeService = requirementKnowledgeService;
    }

    /**
     * 分析用户需求并返回结构化结果。
     *
     * @param question 用户提交的问题或需求描述
     * @return 结构化分析结果
     */
    public RequirementAnalysisResult analyze(String question) {
        List<Document> documents = requirementKnowledgeService.searchRelevantDocuments(question);

        String references = documents.stream()
            .map(Document::getText)
            .reduce((left, right) -> left + "\n\n---\n\n" + right)
            .orElse("当前没有检索到足够可靠的内部资料。");

        return chatClient.prompt()
            .system("""
                你是企业内部需求分析助手。
                你的结论必须优先依据提供的参考资料。
                如果资料不足或存在冲突，请明确说明不确定，不要猜测。
                回答请保持简洁、结构清晰、适合 Java 项目团队评审。
                """)
            .user("""
                用户问题：
                %s

                参考资料：
                %s

                请输出：
                1. summary：一句话总结需求重点
                2. risks：列出主要风险
                3. followUpQuestions：列出建议补充确认的问题
                4. confidence：说明当前结论把握程度
                """.formatted(question, references))
            .call()
            .entity(RequirementAnalysisResult.class);
    }
}
```

这一段里最值得你学的不是代码长什么样，而是上下文设计原则：

1. `system` 负责定义行为原则。
2. `user` 负责描述当前任务。
3. 检索资料单独放进“参考资料”区域。
4. 明确要求资料不足时说不确定。
5. 用结构化实体限制输出边界。

这比“所有信息乱序拼成一大段文本”稳定得多。

### 第四步：会话记忆只在确实需要时再加

如果你做的是多轮需求澄清、连续咨询、表单补全式问答，会话记忆是有价值的。

但要记住两个原则：

- 不是所有接口都需要记忆。
- 记忆越长，越要防止旧上下文污染当前任务。

一个更稳妥的做法，是只在多轮场景启用记忆顾问，并给每个会话显式传入会话标识。

```java
ChatClient.ChatClientRequestSpec requestSpec = chatClient.prompt()
    .advisors(advisorSpec -> advisorSpec.param("conversationId", conversationId))
    .system("你是企业内部需求分析助手。")
    .user(question);
```

具体可用参数和实现方式，请以你当前采用的 Spring AI 版本官方文档为准，因为相关 API 会随版本演进。

## 常见坑

### 1. 把“更多上下文”误当成“更好效果”

这是最常见的误区。

事实上，更多上下文经常意味着：

- 更多噪音；
- 更高 token 成本；
- 更慢响应；
- 更高冲突概率。

正确思路不是“尽量多给”，而是“只给这次任务真正需要的那一部分”。

### 2. 把历史对话整段带上，导致旧信息污染新任务

比如用户上一轮在聊“技术方案 A”，这一轮已经切到“技术方案 B”，如果你还把整段历史照搬进去，模型很容易混淆。

所以记忆机制一定要和业务会话边界配套，而不是默认无限追加。

### 3. RAG 检索太多，但没有排序和裁剪

很多项目的问题不在“没检索到”，而在“检索太多、拼接太乱”。

常见后果是：

- 关键信息被淹没；
- 互相矛盾的片段同时进入上下文；
- 成本和延迟快速升高。

### 4. 工具返回原始大对象，直接塞回模型

例如某个内部接口返回了完整 JSON、长日志或整段 HTML，你直接把原文交给模型，这通常不是好主意。

更合理的方式是：

1. 在应用层先裁剪出关键字段。
2. 必要时先做摘要。
3. 明确标注字段语义，再进入模型上下文。

### 5. 不区分“事实”和“指令”

很多人会把知识资料、用户目标、输出格式、系统规则混写在一起，结果模型不容易分辨什么是必须遵守的规则，什么只是参考事实。

因此上下文最好分块表达，例如：

- 任务目标
- 参考资料
- 输出要求
- 不确定性处理规则

## 实践建议

如果你准备在 Spring Boot 项目里认真落地 AI，上下文工程可以按下面顺序推进：

1. 先把最小可用 `ChatClient` 调用跑通。
2. 明确区分角色层、任务层、事实层和输出边界。
3. 先接少量高质量资料，不要急着做“大而全”的 RAG。
4. 只在多轮业务里接入记忆，并明确会话范围。
5. 工具结果先裁剪、再进入模型，不要直接回灌原始大对象。
6. 逐步记录 token、响应时间、检索命中情况，观察上下文调整带来的影响。

对于大多数 Java 团队来说，真正应该形成的习惯不是“继续堆 Prompt”，而是每次都先问自己这几个问题：

- 这次调用到底需要哪些信息？
- 哪些信息是事实，哪些只是规则？
- 哪些上下文是必须的，哪些其实可以删掉？
- 如果模型答错，我能不能定位是记忆、检索、工具还是提示词的问题？

## 总结

上下文工程并不神秘，它本质上是在解决一个很朴素但很关键的问题：

**模型这一次到底该看到什么，不该看到什么。**

对 Java / Spring Boot 初学者来说，最容易走偏的方向，是以为 AI 应用优化主要靠“提示词技巧”；但真实工程里，更稳的路线通常是：

- 先控制上下文来源；
- 再控制上下文体积；
- 再控制上下文优先级；
- 最后才去打磨提示词表达。

如果你把这条顺序做对了，即使模型不变，很多 AI 接口的稳定性、准确度、成本表现也会明显改善。

## 参考资料

- [Spring AI Reference: Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI Reference: Advisors API](https://docs.spring.io/spring-ai/reference/api/advisors.html)
- [Spring AI Reference: Chat Memory](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
- [Spring AI Reference: RAG](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [Spring AI Reference: Structured Output Converter](https://docs.spring.io/spring-ai/reference/api/structured-output-converter.html)
- [Anthropic Docs: Prompt engineering overview](https://docs.anthropic.com/en/docs/build-with-claude/prompt-engineering/overview)
- [OpenAI Docs: Prompt engineering](https://platform.openai.com/docs/guides/prompt-engineering)
