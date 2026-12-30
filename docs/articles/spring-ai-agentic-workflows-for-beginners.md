---
title: Spring AI Agentic Workflow 入门：别一上来就做全自主 Agent
description: 面向有 Java 和 Spring Boot 基础、但 AI 工程经验较少的读者，系统讲清 Workflow 与 Agent 的区别、适用边界、Spring AI 落地方式、常见误区与实践建议。
date: 2026-06-11
tags:
  - Spring AI
  - AI Agent
  - Workflow
  - Spring Boot
  - AI 工程化
category: Agent 架构与编排
domain: agent-architecture
level: L1-入门
articleType: guide
---

# Spring AI Agentic Workflow 入门：别一上来就做全自主 Agent

这两年很多团队一接触 AI 应用，就很容易把目标设成“做一个 Agent”。  
但对大多数 Java / Spring Boot 团队来说，真正应该先解决的问题通常不是“怎么让模型更自主”，而是：

- 这件事到底需不需要 Agent？
- 能不能先用更简单、更可控的工作流完成？
- 出错、超时、成本上升时，系统还能不能排查和收敛？

如果你现在刚从“单次 Chat 接口”往更复杂的 AI 应用演进，这篇文章更适合你的目标不是“追概念”，而是先把工程判断做对。

本文会循序渐进讲清：

- 什么是 Workflow，什么是 Agent；
- 为什么很多场景不该一上来就上全自主 Agent；
- 哪些业务更适合用固定编排，哪些才适合给模型更多决策权；
- 在 Spring AI 里，怎样先搭一个简单、可控、能上线的 agentic workflow；
- 常见误区、风险点和更稳妥的实践建议。

## 背景与问题

很多初学者对 Agent 的第一印象，是“模型会自己规划、自己调工具、自己完成任务”。  
这听起来很强，但真正落到业务系统里，问题会马上出现：

- 一次请求里到底执行了几步，开发者不清楚；
- 某一步调用外部工具失败后，系统会不会继续胡乱往下走；
- 明明只是一个“查资料并总结”的需求，却做成了高成本、多轮循环的复杂系统；
- 调试时只能看到最终答案，看不到中间决策过程；
- 一旦接入写操作工具，风险会迅速放大。

这也是为什么 Anthropic 在 2024 年 12 月发布的《Building effective agents》中明确强调：成功的实现通常不是从复杂框架起步，而是先用简单、可组合的模式，再在确有必要时增加复杂度。OpenAI 当前的 Agents 指南也给出了类似思路：如果“一次模型调用 + 工具 + 应用层逻辑”就够，就先不要把问题升级成更重的代理编排系统。

这背后的核心判断非常重要：

> 不要先问“我能不能做 Agent”，而要先问“我是不是非得做 Agent”。

## 先把概念讲清：Workflow 不等于 Agent

### 1. 什么是 Workflow

可以先把 Workflow 理解成：

> 由应用程序预先写好步骤，模型只负责其中某些环节的判断或生成。

例如一个最常见的知识问答流程：

```text
用户提问
-> 程序先做参数校验
-> 程序检索知识库
-> 程序把检索结果拼进提示词
-> 模型生成答案
-> 程序做结果过滤和落日志
```

这里每一步是谁决定的？  
是你的应用代码，而不是模型自己临场发挥。

这种方式的特点是：

- 路径固定，可预测；
- 容易做权限控制、超时控制和审计；
- 容易定位到底是哪一步出了问题；
- 更适合大多数“输入明确、步骤明确、结果边界明确”的企业需求。

### 2. 什么是 Agent

Anthropic 对 Agent 的描述更接近下面这层含义：

> 模型在执行过程中，不只是输出内容，还会自己决定下一步做什么、调什么工具、何时停止，以及是否继续迭代。

比如一个更开放的问题：

```text
“帮我检查这个仓库里的问题，修改代码，并验证测试结果。”
```

这类任务的步骤数、所需工具、处理顺序，往往很难在编码时完全写死。  
此时模型不再只是“填一个步骤里的文本”，而是开始参与“任务怎么拆、下一步怎么走”的决策。

这就是 Agent 比 Workflow 更重的地方。

### 3. 两者的关键区别

| 维度 | Workflow | Agent |
| --- | --- | --- |
| 步骤控制权 | 主要在应用代码 | 更多交给模型 |
| 可预测性 | 高 | 相对低 |
| 调试难度 | 较低 | 更高 |
| 成本与时延 | 通常更低 | 通常更高 |
| 适合场景 | 步骤明确、规则明确 | 步骤开放、需要动态决策 |
| 风险控制 | 更容易做 | 更依赖护栏与审批 |

对小白最重要的一句话是：

**Workflow 更像“程序带着模型做事”，Agent 更像“模型带着程序做事”。**

## 什么时候适合用 Workflow，什么时候才适合上 Agent

### 更适合 Workflow 的场景

如果你的需求符合下面这些特点，通常不要一上来就做 Agent：

- 任务步骤本来就清晰，比如“检索资料后总结”“分类后走不同模板”“抽取结构化字段”；
- 你已经知道需要哪些工具，以及工具调用顺序；
- 每一步都希望可审计、可复现；
- 出错时希望快速定位具体环节；
- 业务对成本、响应时间和稳定性比较敏感。

典型例子包括：

- 企业知识问答；
- 工单分类与流转；
- 文档摘要、信息抽取、结构化输出；
- 根据问题类型路由到不同 Prompt 或不同模型；
- 先做安全检查，再做主回答的双路处理。

这些场景里，Spring AI 的 `ChatClient`、Advisor、RAG、Structured Output、Tool Calling 往往已经够用。

### 更适合 Agent 的场景

当业务具备下面这些特征时，Agent 才更有价值：

- 你无法在开发时准确预知任务会拆成几步；
- 不同输入需要不同的工具组合和执行路径；
- 模型需要基于环境反馈反复尝试；
- 任务存在明确的外部“真值”可以校验，比如测试结果、工具返回值、网页状态；
- 允许更高时延与更高成本，换更强的任务完成度。

典型例子包括：

- 多文件代码修改与测试迭代；
- 复杂资料搜集与交叉比对；
- 浏览器自动化任务；
- 多轮计划执行，并在每一步根据结果继续决策的任务。

### 不适合强上 Agent 的场景

下面这些情况，强行做 Agent 往往是过度设计：

- 本质只是单轮问答或单轮生成；
- 业务规则比模型推理更重要；
- 结果必须强一致、强可控；
- 外部工具很多，但其中大部分不该暴露给模型直接挑选；
- 团队还没有做过基础的日志、观测、成本治理和测试评估。

一句话概括：

**如果你还能把主流程清楚写在代码里，就优先写在代码里，不要偷懒交给模型。**

## Spring AI 里可以怎样理解“Agentic Workflow”

对于 Java / Spring Boot 团队，更稳妥的入门方式通常不是直接做“全自主 Agent”，而是先做一套可控的 agentic workflow。

可以先把 Spring AI 里的能力理解成下面几层：

```text
ChatClient
-> 负责发起模型调用

Advisor
-> 负责把记忆、检索、日志等能力按顺序接入调用链

Tools
-> 让模型可以请求外部能力，但执行权仍在应用程序

应用层服务
-> 负责真正的业务编排、权限控制、失败处理和结果校验
```

这里最容易被忽视的一点是：  
Spring AI 的 Tool Calling 并不是“模型直接拥有外部系统权限”。官方文档明确说明，模型只能请求工具调用并给出参数，真正执行工具的是客户端应用，这本身就是一个非常关键的安全边界。

这意味着，很多所谓“Agent”场景，其实可以先设计成：

```text
程序决定大步骤
-> 某一步允许模型选工具或补充决策
-> 程序执行工具并校验结果
-> 程序决定是否继续下一步
```

这比把整条链路完全交给模型更适合多数业务系统。

## 一个适合小白落地的工程方案

下面给一个更适合 Spring Boot 初学者理解的方案：  
需求是“根据用户问题，决定是否查知识库、是否调内部工具，最后输出结构化答复”。

整体思路：

```text
Controller
-> OrchestrationService
   -> 先做输入分类
   -> 决定是否走知识检索
   -> 决定是否允许模型调用工具
   -> 用 ChatClient 生成最终结果
   -> 返回结构化响应
```

这里的重点不是“让模型全程自主”，而是：

- 由程序掌握主流程；
- 只把适合交给模型的局部决策交给模型；
- 每一步都有明确边界。

### 第一步：准备依赖

下面示例强调的是依赖结构，具体版本请以你项目当前采用的 Spring AI BOM 和官方文档为准。

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-vector-store-pgvector</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
</dependencies>
```

如果你不做 RAG，可以先不接向量库。  
如果你还没确定是否真的需要工具调用，也不要为了“看起来像 Agent”就先把所有工具接口全接进去。

### 第二步：定义结构化返回对象

Spring AI 的 `entity()` 和 `responseEntity()` 适合把模型输出映射为 Java 类型。  
对企业应用来说，这通常比直接返回一大段松散文本更容易接前端和做后续处理。

```java
package com.llcoding.blog.ai.workflow;

import java.util.List;

/**
 * AI 助手返回结果。
 *
 * @param answer 面向用户的最终回答
 * @param needManualReview 是否需要人工复核
 * @param references 本次回答依赖的资料来源
 */
public record AiAssistantResult(
    String answer,
    boolean needManualReview,
    List<String> references
) {
}
```

### 第三步：定义只读工具

入门阶段建议优先提供“只读工具”，例如查询产品文档、查询工单状态、查询配置说明。  
不要一开始就把“发通知”“改数据”“执行审批”这类写操作能力直接开放给模型。

```java
package com.llcoding.blog.ai.workflow;

import org.springframework.ai.tool.annotation.Tool;
import org.springframework.stereotype.Component;

/**
 * 产品资料查询工具。
 * <p>
 * 该工具只负责按关键词返回内部资料摘要，不执行任何写操作，
 * 适合作为小白阶段的安全工具接入示例。
 * </p>
 */
@Component
public class ProductDocTools {

    /**
     * 按主题查询产品资料摘要。
     *
     * @param topic 用户当前关注的主题，例如“限流”或“配额”
     * @return 与主题相关的资料摘要
     */
    @Tool(description = "根据主题查询产品资料摘要，只返回只读信息，不进行任何写操作")
    public String findProductDoc(String topic) {
        if ("限流".equals(topic)) {
            return "系统支持按租户、接口和用户维度配置限流规则，默认策略以网关配置为准。";
        }
        if ("配额".equals(topic)) {
            return "配额按租户维度控制，超额后接口会返回业务限额错误码。";
        }
        return "当前资料库未找到完全匹配的产品摘要，请结合知识库检索结果继续判断。";
    }
}
```

### 第四步：写一个业务编排服务

这个服务的关键不是炫技，而是把“哪些环节由代码决定，哪些环节允许模型参与”写清楚。

更贴近真实项目的写法如下：

```java
package com.llcoding.blog.ai.workflow;

import java.util.List;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.ChatClientResponse;
import org.springframework.ai.chat.client.advisor.MessageChatMemoryAdvisor;
import org.springframework.ai.chat.client.advisor.SimpleLoggerAdvisor;
import org.springframework.ai.chat.client.advisor.vectorstore.QuestionAnswerAdvisor;
import org.springframework.ai.chat.memory.ChatMemory;
import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.SearchRequest;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.stereotype.Service;

/**
 * 面向生产实现的 AI 工作流服务。
 * <p>
 * 该服务演示一种更适合企业项目起步阶段的 agentic workflow：
 * 主流程由程序控制，模型负责在给定边界内完成回答与工具调用。
 * </p>
 */
@Service
public class AiWorkflowService {

    private final ChatClient chatClient;
    private final VectorStore vectorStore;
    private final ProductDocTools productDocTools;
    private final ChatMemory chatMemory;

    public AiWorkflowService(ChatClient.Builder chatClientBuilder,
                             VectorStore vectorStore,
                             ProductDocTools productDocTools,
                             ChatMemory chatMemory) {
        this.chatClient = chatClientBuilder.build();
        this.vectorStore = vectorStore;
        this.productDocTools = productDocTools;
        this.chatMemory = chatMemory;
    }

    /**
     * 执行可控问答工作流，并返回结构化结果与完整响应。
     *
     * @param conversationId 会话标识
     * @param question 用户问题
     * @return 包含完整模型响应和结构化实体的结果
     */
    public ChatClient.ResponseEntity<AiAssistantResult> ask(String conversationId, String question) {
        List<Document> documents = vectorStore.similaritySearch(
            SearchRequest.builder()
                .query(question)
                .topK(3)
                .similarityThreshold(0.75d)
                .build());

        String context = documents.stream()
            .map(Document::getText)
            .reduce((left, right) -> left + "\n\n---\n\n" + right)
            .orElse("当前未检索到可靠知识片段。");

        return chatClient.prompt()
            .tools(productDocTools)
            .advisors(advisorSpec -> advisorSpec
                .advisors(
                    MessageChatMemoryAdvisor.builder(chatMemory).build(),
                    QuestionAnswerAdvisor.builder(vectorStore).build(),
                    new SimpleLoggerAdvisor()
                )
                .param(ChatMemory.CONVERSATION_ID, conversationId))
            .system("""
                你是企业 AI 助手。
                回答必须优先依据检索片段和工具结果。
                如果资料不足，请明确说明资料不足，不要猜测。
                结果请输出为结构化对象，并明确标记是否需要人工复核。
                """)
            .user("""
                用户问题：
                %s

                当前检索到的知识片段：
                %s
                """.formatted(question, context))
            .call()
            .responseEntity(AiAssistantResult.class);
    }
}
```

这里真正要学会的是两个工程原则：

1. 主流程由程序控制，不要把“是否检索、是否调工具、是否允许继续”全部放给模型。
2. 先把每一步结果做成可观测、可调试、可校验，再考虑更高自主性。

## 一个更稳妥的落地顺序

如果你现在准备在 Spring Boot 项目里尝试 agentic 系统，建议按下面顺序推进：

1. 先把单轮问答做稳定。
2. 再把结构化输出做稳定。
3. 再接 RAG，让模型回答“有依据”。
4. 再接只读工具，让模型具备有限外部能力。
5. 再做固定编排的 workflow。
6. 最后才评估是否真的需要更自主的 Agent 循环。

这条顺序的好处是：

- 每一步都能独立验证；
- 问题定位范围小；
- 成本增长比较平滑；
- 团队更容易建立正确心智模型。

对多数企业项目来说，做到第 4 步或第 5 步，已经能覆盖大量真实场景。

## 常见坑

### 1. 把“多轮调用”误认为“Agent 成熟了”

很多系统只是把一次请求拆成了三四次模型调用，就自称做了 Agent。  
这其实不重要，关键要看：

- 步骤是谁控制的；
- 是否有环境反馈；
- 是否有停止条件；
- 是否有失败保护；
- 是否真的提升了结果质量。

如果没有这些，只是“调用次数变多了”。

### 2. 工具一接上，就让模型自己随便调

Spring AI 官方文档已经明确，工具执行权在应用程序，不在模型。  
这说明工具本来就应该被视为受控能力，而不是“开放权限”。

入门阶段建议：

- 先只接只读工具；
- 工具描述写清楚输入、用途和限制；
- 对高风险工具增加人工审批；
- 记录工具调用日志和参数摘要；
- 给工具调用设置超时和失败兜底。

### 3. 没有停止条件

Agent 或类 Agent 工作流如果没有停止条件，很容易出现：

- 连续重试；
- 工具循环调用；
- 成本异常上升；
- 响应时间不可控。

因此即使你真的进入多轮执行，也要明确：

- 最大迭代次数；
- 总超时时间；
- 某类错误是否直接终止；
- 是否需要人工介入。

### 4. 一开始就做写操作自动化

“查资料”与“改数据”不是一个风险等级。  
对多数团队来说，正确顺序应该是：

```text
只读问答
-> 只读工具
-> 半自动建议
-> 人工确认后的写操作
-> 极少数受控自动写操作
```

不要把权限治理的问题交给提示词解决。

### 5. 看不到中间过程

如果你只能看到最终回复，看不到：

- 检索到了什么资料；
- 调了哪些工具；
- 工具返回了什么摘要；
- 哪一步耗时最长；
- 哪一步导致模型偏航；

那么你的系统很快就会变成一个难维护的黑盒。

Spring AI 的 Advisor、Tool Calling、Observability 能力，本质上就是为了避免这种黑盒化。

## 实践建议

### 建议一：先把 Workflow 做好，再谈 Agent

很多业务其实并不需要“高度自治”，而需要“高度可控”。  
程序明确编排 + 模型局部参与，往往比全自主方案更容易上线。

### 建议二：优先选择有外部真值的任务

如果一个任务天然有可验证结果，比如：

- 检索是否命中目标文档；
- 测试是否通过；
- 输出是否满足结构化约束；
- 工具是否返回成功状态；

那么它比纯开放式创作更适合演进成 agentic 系统。

### 建议三：工具设计本身也要做“提示词工程”

Anthropic 在文章里专门强调了工具文档的重要性。  
在真实项目里，工具是否好用，很多时候不取决于工具数量，而取决于：

- 工具命名是否清晰；
- 描述是否明确；
- 参数是否简单；
- 返回值是否稳定；
- 是否容易让模型理解“什么时候该用、什么时候不该用”。

### 建议四：把高风险决策留给程序或人工

模型擅长做的是：

- 归纳；
- 路由；
- 解释；
- 生成；
- 候选方案建议。

但真正涉及权限、金额、审批、删除、发布等高风险动作时，更稳妥的做法仍然是程序规则和人工确认。

### 建议五：不要把框架抽象当成能力本身

Anthropic 也提醒过，框架虽然能让你更快上手，但额外抽象层也会遮住底层 prompt、response 和执行细节。  
Spring AI 很适合作为 Java 团队的工程落地层，但使用它时依然要清楚：

- 模型到底收到了什么；
- 工具到底怎么被调用；
- Advisor 顺序会如何影响结果；
- 哪些能力是框架帮你做的，哪些责任仍然在应用层。

## 总结

对 Java / Spring Boot 初学者来说，理解 Agent 的最好方式，不是马上造一个“全自主智能体”，而是先学会区分三件事：

- 哪些事情程序自己更适合控制；
- 哪些事情可以让模型辅助决策；
- 哪些事情只有在固定工作流不够用时，才值得升级成更自主的 Agent。

如果你现在正准备把 Spring AI 用到真实业务里，一个更务实的目标应该是：

**先做出一条可控、可观察、可复盘的 agentic workflow，而不是一上来追求全自主 Agent。**

做到这一步，你的系统通常已经比“只有一个聊天接口”的初级形态前进很多了，而且也更接近真正能长期维护的企业工程方案。

## 参考资料

- [Spring AI Reference 1.1.7: Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI Reference 1.1.7: Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference 1.1.7: Advisors API](https://docs.spring.io/spring-ai/reference/api/advisors.html)
- [Spring AI Reference 1.1.7: Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
- [Anthropic: Building effective agents（2024-12-19）](https://www.anthropic.com/engineering/building-effective-agents)
- [OpenAI Docs: Agents SDK](https://developers.openai.com/api/docs/guides/agents)
