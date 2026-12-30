---
title: Spring AI Recursive Advisor 入门：为什么 AI 工具调用不能只靠模型自己循环
description: 面向有 Java 和 Spring Boot 基础、但 AI 经验较少的读者，系统讲清 Spring AI Recursive Advisor 的作用、适用边界、工程落地方式，以及 ToolCallingAdvisor 和 StructuredOutputValidationAdvisor 的使用要点。
date: 2026-07-02
tags:
  - Spring AI
  - Advisor
  - Tool Calling
  - AI Agent
  - Spring Boot
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L2-实战
articleType: practice
---

# Spring AI Recursive Advisor 入门：为什么 AI 工具调用不能只靠模型自己循环

很多 Java 团队刚开始做 AI Agent 时，会天然把“循环”理解成模型内部能力：

- 模型决定要不要调工具。
- 工具执行完，把结果再喂回模型。
- 模型继续判断要不要再调下一次。

这个理解不算错，但如果你把整个循环都交给模型黑盒处理，工程上很快会遇到几个问题：

- 你看不清中间每一轮到底发生了什么。
- 你很难在循环过程中插入日志、审计、限流、观测和额外校验。
- 你无法精细控制“什么时候继续”“什么时候提前结束”“什么时候直接返回工具结果”。
- 你会把原本应该由应用层承担的治理职责，全都交给模型碰运气。

Spring AI 在官方文档里给出的一个重要思路是：**把这类“需要重复调用下游链路直到满足条件”的逻辑，显式建模为 Recursive Advisor。**

截至 **2026 年 7 月 2 日**，Spring AI 官方稳定版参考文档已经提供了 `Recursive Advisors` 章节，明确说明这类 Advisor 可以多次循环调用下游 advisor chain，典型用途包括：

- 工具调用循环，直到不再需要工具调用；
- 结构化输出校验失败后的重试；
- 带条件修改请求的评估逻辑；
- 带条件修改请求的重试逻辑。

这篇文章会重点讲清几件事：

1. `Recursive Advisor` 到底解决什么问题。
2. 它和普通 `Advisor`、和“模型自己多轮思考”有什么区别。
3. 哪些场景适合用，哪些场景不适合滥用。
4. Spring AI 内置的 `ToolCallingAdvisor`、`StructuredOutputValidationAdvisor` 分别在做什么。
5. Java / Spring Boot 项目里怎样以更可控的方式落地。

## 背景与问题

很多人第一次做工具调用，会先写出类似这样的流程：

```text
用户问题
-> 发给模型
-> 模型返回 tool call
-> 应用执行工具
-> 把工具结果再发给模型
-> 模型决定是否继续调工具
-> 最终回答
```

这个流程本身没有问题，问题出在很多人默认以为“只要模型支持工具调用，这一切自然会自己跑好”。

但真实工程里，你经常需要额外处理：

| 工程诉求 | 如果没有应用层循环控制，常见后果 |
| --- | --- |
| 记录每轮中间状态 | 只能看到最终答案，看不到中间推理和工具往返 |
| 限制循环次数 | 模型异常时可能反复调用工具，放大延迟和成本 |
| 工具结果直返前端 | 明明工具输出已经足够，却还要多走一轮模型总结 |
| 输出格式校验 | JSON 不合法时，只能在业务层报错，无法自动补救 |
| 把记忆、审计、观测插进循环里 | 难以确定该放在循环内还是循环外 |

Spring AI `Advisors API` 的核心价值，本来就是把 AI 请求前后可以复用的工程逻辑抽出来。官方文档对 `Advisors API` 的描述是：它允许你拦截、修改、增强 AI 交互，并且这些 Advisor 可以按顺序组成链路。

而 `Recursive Advisor` 相当于在这个链路体系上更进一步：

> 不是只经过一次链路，而是把“后面的那一段链路”按条件循环多次。

这就是它和普通 `Advisor` 最大的区别。

## 先把核心概念讲清楚

### 1. 普通 Advisor 是“过一遍链路”

普通 `Advisor` 更像 Servlet Filter 或 Spring 拦截器：

- 请求进来时先处理一次；
- 调下一个节点；
- 响应回来时再处理一次。

它擅长做：

- 加系统提示词；
- 注入 RAG 检索结果；
- 处理聊天记忆；
- 记录日志和监控；
- 做统一异常包装。

但它默认只过一轮。

### 2. Recursive Advisor 是“让后半段链路再跑几轮”

Spring AI 官方文档里明确指出，`CallAdvisorChain.copy(CallAdvisor after)` 是递归模式的关键工具。它会复制出一个“从当前 Advisor 之后开始”的子链路，让当前 Advisor 可以在条件满足时重复调用这段子链路。

这个设计有几个很重要的工程意义：

- 当前 Advisor 之前的逻辑不会被重复执行。
- 当前 Advisor 之后的逻辑可以在每轮迭代都参与。
- 整个链路的顺序和可观测性仍然保持一致。

换句话说，Spring AI 不是让你随手在业务代码里写一个 `while (true)`，而是把循环控制嵌进了可组合、可观测的 Advisor 机制里。

### 3. 它不等于“模型自己会思考很多步”

很多初学者会把下面三件事混在一起：

- 模型内部推理。
- 多轮对话。
- 应用层控制的循环调用。

它们不是一回事。

`Recursive Advisor` 管的是第三件事，也就是：

- 什么时候再发下一轮请求；
- 下一轮要不要改 prompt；
- 工具结果要不要直接返回；
- 校验失败后要不要带着错误信息重试；
- 哪些观测和记忆逻辑应该跟着每一轮走。

所以它更像“应用层编排机制”，而不是“模型智力增强器”。

## Spring AI 内置了什么

Spring AI 官方稳定版文档目前明确列出了两个内置递归 Advisor：

### 1. `ToolCallingAdvisor`

它负责把工具调用循环放进 Advisor Chain，而不是完全依赖模型提供方内部黑盒执行。

官方文档列出的关键信息包括：

- 它会循环执行，直到 `ToolExecutionEligibilityChecker` 判断不需要继续工具调用。
- 支持 `returnDirect`，也就是工具结果可直接返回给客户端，不必再送回模型。
- 支持 `conversationHistoryEnabled`，控制循环中对话历史如何维护。
- 支持用 `callAdvisorChain.copy(this)` 创建后续子链路做递归调用。

这里最值得初学者建立的认知是：

**工具调用不是“模型调一次函数就结束”，而是一个可能有多轮往返的应用流程。**

### 2. `StructuredOutputValidationAdvisor`

这个内置 Advisor 用来做结构化输出校验与自动重试。

官方文档说明它可以：

- 根据输出类型推导 JSON Schema，或者直接使用预先提供的 schema；
- 校验模型输出是否满足 schema；
- 校验失败时自动重试，默认最多 3 次；
- 把校验错误信息补充进下一轮请求，帮助模型修正输出。

这件事很重要，因为很多团队一边要求模型输出 JSON，一边又把非法 JSON 异常留到 Controller 或 Service 最外层才处理。那样虽然也能报错，但用户体验和稳定性都差。

## 适用场景与不适用场景

### 适合用 Recursive Advisor 的场景

- 你要做工具调用，并且中间过程需要观测、审计或插入控制逻辑。
- 你要求结构化输出必须合法，希望失败时自动补救，而不是直接抛错。
- 你要把某种“检查不通过就重试”的模式做成统一组件。
- 你想让特定 Advisor 在每轮工具调用中都能参与，而不是只包一层最终结果。

### 不适合滥用的场景

- 只是一次普通问答，没有循环、重试或校验需求。
- 只是一个很简单的 Demo，当前重点是先跑通基本 `ChatClient`。
- 你还没搞清楚普通 `Advisor` 的顺序和职责，就直接自己造复杂递归链。
- 你把一切问题都试图通过“多循环几次”解决，结果把延迟和成本越拉越高。

一句话总结：

**只有当“重复调用下游链路直到满足条件”本身是明确业务需求时，Recursive Advisor 才值得上场。**

## 工程落地思路

如果你是 Java / Spring Boot 初学者，我更建议按下面顺序理解和落地。

### 第一步：先明确循环终止条件

这是最关键的一步。

无论是工具调用还是输出校验，你都必须先定义：

- 什么情况下继续；
- 什么情况下停止；
- 最多允许几轮；
- 超过上限后返回什么错误。

如果终止条件不清楚，递归模式很容易变成“表面优雅，实际上失控”。

### 第二步：先决定哪些 Advisor 在循环外，哪些在循环内

Spring AI 官方文档特别强调了 `ToolCallingAdvisor` 和 memory advisor 的顺序关系。

在默认推荐配置下：

- `MessageChatMemoryAdvisor` 的默认顺序是 `HIGHEST_PRECEDENCE + 200`；
- `ToolCallingAdvisor` 默认是 `HIGHEST_PRECEDENCE + 300`。

这意味着默认情况下，记忆 Advisor 在工具循环外，工具循环中的对话历史由 `ToolCallingAdvisor` 自己维护。

这个默认设计的原因也很务实：官方文档明确提醒，大多数 `ChatMemoryRepository` 实现并不支持工具调用消息类型，所以一般不建议贸然把普通记忆仓库放进工具循环里。

### 第三步：把“中间轮次是否可见”作为显式设计

很多业务不是只关心最终回答，还关心中间过程是否能看到：

- 前端想展示“正在调用知识库”“正在调用订单服务”；
- 后端想记录每轮工具调用时长；
- 运维想看是不是某个工具导致循环异常变长。

Spring AI 官方文档给出了一种做法：把自定义观察型 Advisor 放在 `ToolCallingAdvisor` 之后，例如更高的 order，这样它就能在每一轮工具调用迭代中都参与。

这比你在业务代码里手写多层回调更清晰。

### 第四步：把“直接返回工具结果”当成性能优化点

官方文档中的 `returnDirect` 很值得关注。

它适合这类场景：

- 工具返回的内容本身就是最终答案；
- 不需要模型再做解释或二次加工；
- 你希望少一次 LLM 往返，降低延迟和成本。

典型例子：

- 订单状态查询；
- 精确库存查询；
- RAG 检索结果直接用于前端展示；
- 某些结构化查询接口本来就返回标准 JSON。

## Spring Boot + Spring AI 代码示例

下面给两个更贴近工程实践的示例。

说明：

- 代码以 Spring AI 官方当前稳定版 `2.0.0` 文档和 API 说明为依据撰写。
- 其中 `ToolCallingAdvisor` 更细的 builder 配置在官方 `2.0-SNAPSHOT` 页面写得更完整，但该页面同时明确标注“仍在开发中，不属于稳定版”。因此本文只采用其中与稳定版概念文档一致的部分，不把快照文档内容写成稳定结论。
- 如果你的项目仍在 Spring AI `1.1.x` 或更早版本，类名、starter 名称和默认行为可能不同，编码前要先核对对应版本文档。

### 1. 注册一个可观察工具循环的 ChatClient

```java
package com.llcoding.blog.ai.advisor;

import java.util.function.Consumer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.api.CallAdvisor;
import org.springframework.ai.chat.client.advisor.api.CallAdvisorChain;
import org.springframework.ai.chat.client.advisor.api.ChatClientRequest;
import org.springframework.ai.chat.client.advisor.api.ChatClientResponse;
import org.springframework.ai.chat.client.advisor.api.StreamAdvisor;
import org.springframework.ai.chat.client.advisor.api.StreamAdvisorChain;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.core.Ordered;
import reactor.core.publisher.Flux;

/**
 * 工具循环观察型 Advisor。
 * <p>
 * 负责在每一轮工具调用迭代时记录请求与响应，
 * 便于做日志、SSE 推送或链路观测。
 * </p>
 */
public class ToolLoopObservingAdvisor implements CallAdvisor, StreamAdvisor {

    private static final Logger log = LoggerFactory.getLogger(ToolLoopObservingAdvisor.class);

    private final Consumer<ChatClientResponse> observer;

    public ToolLoopObservingAdvisor(Consumer<ChatClientResponse> observer) {
        this.observer = observer;
    }

    /**
     * 处理普通同步调用场景。
     *
     * @param request 当前请求
     * @param chain 当前 advisor 链
     * @return 当前轮次的响应
     */
    @Override
    public ChatClientResponse aroundCall(ChatClientRequest request, CallAdvisorChain chain) {
        // MAIN: 当该 Advisor 位于 ToolCallingAdvisor 之后时，
        // 每一轮后续请求都会带上前一轮的 ToolResponseMessage，
        // 因此这里可以观测完整的中间过程。
        request.prompt().getInstructions().forEach(message -> log.info("工具循环消息：{}", message));
        ChatClientResponse response = chain.nextCall(request);
        observer.accept(response);
        return response;
    }

    /**
     * 处理流式调用场景。
     *
     * @param request 当前请求
     * @param chain 当前流式 advisor 链
     * @return 响应流
     */
    @Override
    public Flux<ChatClientResponse> aroundStream(ChatClientRequest request, StreamAdvisorChain chain) {
        return chain.nextStream(request).doOnNext(observer);
    }

    /**
     * 指定 advisor 顺序。
     * <p>
     * 该顺序必须放在 ToolCallingAdvisor 之后，
     * 才能进入工具调用循环内部并观测每一轮中间状态。
     * </p>
     *
     * @return advisor 执行顺序
     */
    @Override
    public int getOrder() {
        return Ordered.HIGHEST_PRECEDENCE + 400;
    }

    @Override
    public String getName() {
        return "toolLoopObservingAdvisor";
    }

    /**
     * 创建示例 ChatClient。
     *
     * @param chatModel 聊天模型
     * @return ChatClient
     */
    public static ChatClient createChatClient(ChatModel chatModel) {
        return ChatClient.builder(chatModel)
            .defaultAdvisors(new ToolLoopObservingAdvisor(response -> {
                // TODO: 这里可替换为 SSE 推送、链路埋点或审计记录
            }))
            .build();
    }
}
```

这段代码对应的是 Spring AI 文档里“把自定义 Advisor 放进工具循环内部做观测”的思路。它最适合解决的问题不是“让模型更聪明”，而是：

- 让工程人员看见每轮循环；
- 让前端有机会展示中间进度；
- 让运维能定位是哪一轮、哪个工具拖慢了链路。

### 2. 使用结构化输出校验 Advisor

```java
package com.llcoding.blog.ai.validation;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.chat.client.advisor.validation.StructuredOutputValidationAdvisor;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * 结构化输出校验配置类。
 * <p>
 * 负责在模型输出 JSON 结构化结果时，
 * 对结果进行 schema 校验，并在失败时触发有限次自动重试。
 * </p>
 */
@Configuration
public class StructuredOutputValidationConfig {

    /**
     * 创建带结构化输出校验的 ChatClient。
     *
     * @param chatModel 聊天模型
     * @return ChatClient
     */
    @Bean
    public ChatClient validatedChatClient(ChatModel chatModel) {
        StructuredOutputValidationAdvisor validationAdvisor = StructuredOutputValidationAdvisor.builder()
            // MAIN: 这里以输出类型推导 JSON Schema，适合后端已有明确 DTO 的场景
            .outputType(OrderSummaryResponse.class)
            .maxRepeatAttempts(3)
            .build();

        return ChatClient.builder(chatModel)
            .defaultAdvisors(validationAdvisor)
            .build();
    }
}
```

```java
package com.llcoding.blog.ai.validation;

/**
 * 订单摘要结构化输出对象。
 * <p>
 * 用于约束模型输出字段，避免出现字段缺失、
 * 类型不匹配或 JSON 结构不合法的问题。
 * </p>
 */
public record OrderSummaryResponse(
    String orderNo,
    String status,
    String deliveryTime,
    String riskComment
) {
}
```

这个场景的重点是：

- 不是只要求模型“尽量输出 JSON”；
- 而是把“输出必须符合结构”变成应用层可重复执行的治理能力。

## 常见坑

### 1. 把 Recursive Advisor 当成“自动增强正确率”的万能药

不是多循环几轮就一定更准。

如果工具本身返回错数据、prompt 设计错误、终止条件不清晰，递归只会把错误放大。

### 2. 没有限制最大重试次数

无论是工具循环还是输出校验，都要显式限制次数。否则一旦模型行为异常，成本和延迟会直接失控。

### 3. 没想清楚记忆应该放在循环内还是循环外

这个点特别容易被忽略。

Spring AI 官方文档已经明确给出默认推荐：普通 memory advisor 通常放在工具循环外，由 `ToolCallingAdvisor` 内部维护循环过程的历史。你如果要改默认顺序，必须确认底层 memory repository 是否支持工具消息。

### 4. 误把 `returnDirect` 用到需要模型解释的场景

如果工具结果还需要模型翻译、总结、压缩、改写，就不该直接返回。

否则你会得到一个技术上很正确、但对用户来说并不好读的原始工具输出。

### 5. 让观察型 Advisor 做了太多业务决策

观察型 Advisor 最好只做：

- 日志；
- 埋点；
- SSE 推送；
- 审计记录。

不要顺手在里面塞太多业务判断，否则链路职责会很快混乱。

## 实践建议

### 建议一：先用内置递归 Advisor，再考虑自定义

对大多数团队来说，先理解并用好：

- `ToolCallingAdvisor`
- `StructuredOutputValidationAdvisor`

就已经能覆盖很多真实需求。

不要一上来就自己写复杂递归链。

### 建议二：把递归次数、工具耗时、最终停止原因打到日志里

至少记录：

- 本次调用循环了几轮；
- 每轮触发了哪些工具；
- 每个工具耗时多久；
- 最终是正常结束、触发 `returnDirect`，还是达到最大重试次数。

这些信息对排障价值非常高。

### 建议三：优先把“可终止性”做好

一个能稳定终止、可观测、可回放的循环，比一个看起来更聪明、但偶尔卡死的循环更有工程价值。

### 建议四：先把模型职责和应用职责分开

更稳妥的分工通常是：

- 模型负责理解问题、决定是否调用工具、组织最终自然语言。
- 应用负责循环控制、工具执行、校验、审计、观测和边界治理。

这也是 Spring AI 用 Advisor 体系去承载这类能力的根本原因。

## 总结

`Recursive Advisor` 的价值，不在于让代码显得高级，而在于把 AI 应用里那些本来就应该被正式治理的循环逻辑，从黑盒里拿出来，放回应用层。

对 Java / Spring Boot 团队来说，这种方式尤其重要，因为你真正要上线的从来不是“模型演示效果”，而是：

- 可观测的工具调用链；
- 可限制的重试机制；
- 可验证的结构化输出；
- 可维护的职责边界。

如果你已经开始做 Spring AI 工具调用或 Agent 工作流，下一步值得补上的，不只是“再接更多工具”，而是先想清楚：

**哪些循环应该交给模型，哪些循环必须由应用来管。**

Spring AI 的 `Recursive Advisor`，正是把这件事落地的关键入口。

## 参考资料

- [Spring AI Reference: Recursive Advisors](https://docs.spring.io/spring-ai/reference/api/advisors-recursive.html)
- [Spring AI Reference: Advisors API](https://docs.spring.io/spring-ai/reference/api/advisors.html)
- [Spring AI Reference: Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference: Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI Reference: Getting Started](https://docs.spring.io/spring-ai/reference/getting-started.html)
- [Spring AI Reference: Upgrade Notes](https://docs.spring.io/spring-ai/reference/upgrade-notes.html)
- [Spring AI Reference 2.0-SNAPSHOT: ToolCallingAdvisor](https://docs.spring.io/spring-ai/reference/2.0-SNAPSHOT/api/tools/tool-calling-advisor.html)
