---
title: Spring AI Tool Calling 入门：让你的 Java AI 应用真正会调用工具
description: 面向有 Java 和 Spring Boot 基础、但 AI 工程经验较少的读者，循序渐进讲清 Spring AI Tool Calling 的核心概念、适用边界、工程落地方式与常见误区。
date: 2026-05-29
tags:
  - Spring AI
  - Tool Calling
  - Function Calling
  - Spring Boot
  - AI 工程化
category: 工具调用与执行边界
domain: tool-calling-execution
level: L1-入门
articleType: guide
---

# Spring AI Tool Calling 入门：让你的 Java AI 应用真正会调用工具

很多 Java 开发者第一次接触大模型时，最先完成的通常是一个“聊天接口”：

- 用户提问；
- 后端把问题发给模型；
- 模型返回一段文本；
- 前端把结果展示出来。

这个阶段很容易产生一种错觉：**AI 应用的核心就是“把字生成出来”**。

但只要你想把 AI 接进真实业务，需求很快就会升级：

- 帮用户查询订单状态；
- 根据工单号读取内部系统信息；
- 调用天气、日历、搜索等外部服务；
- 让模型先查资料，再组织答案；
- 让模型根据上下文决定下一步动作。

这时，单纯返回一段文本就不够了。你真正需要的是：**让模型有机会“建议调用工具”，再由你的 Spring Boot 应用决定是否执行、如何执行、把结果如何返回给模型继续处理。**

这正是 `Tool Calling` 的价值所在。

本文会尽量面向 AI 初学者，用 Java / Spring Boot 熟悉的工程视角讲清楚几个问题：

- Tool Calling 到底是什么；
- 它和结构化输出、RAG、Agent 分别是什么关系；
- 什么场景适合用，什么场景不适合一上来就用；
- 在 Spring AI 里怎么做最小可用落地；
- 工程上最容易踩的坑是什么；
- 如何避免把“能演示”做成“难上线”。

## 背景与问题

先看一个很多团队都会遇到的需求。

你有一个客服后台，希望用户输入：

```text
帮我查一下工单 T20260529001 的处理状态，并告诉我下一步应该联系谁。
```

如果你只有普通聊天能力，那么模型最多只能：

- 根据训练语料“猜”一个回答；
- 或者根据你事先拼进去的上下文编一个看起来像真的答案。

这显然不可靠。因为工单状态属于**实时业务数据**，不在模型参数里，也不应该靠猜。

传统后端的直觉是：

1. 先调用工单系统接口；
2. 拿到真实状态；
3. 再交给模型做解释和润色。

这当然能做，但一旦业务稍复杂，你就会发现问题：

- 用户表达方式很多，意图不固定；
- 有时要先判断是否真的需要查工单；
- 有时还要先补齐参数，例如缺少工单号；
- 有时需要多个步骤串联，而不是单次查询。

换句话说，模型擅长“理解意图、组织语言、决定下一步问什么”，但不擅长直接持有真实业务数据；后端系统擅长“按规则调用工具、返回真实结果”，但不擅长理解自然语言。

**Tool Calling 本质上就是把这两类能力接起来。**

## 先理解核心概念：Tool Calling 不是“模型直接执行代码”

这是初学者最容易误解的地方。

很多人看到“函数调用（Function Calling）”“工具调用（Tool Calling）”这些词，会以为模型像脚本引擎一样，直接在服务器里执行了某个 Java 方法。严格来说，不是这样。

更准确地说，流程通常是：

1. 你的应用把“有哪些工具可用、每个工具需要什么参数”告诉模型；
2. 模型根据用户问题，决定“是否需要调用工具”；
3. 如果需要，模型返回一个**工具调用请求**，里面包含工具名和参数；
4. Spring AI 拦截这个请求，并在应用侧执行对应工具；
5. 工具执行结果再回传给模型；
6. 模型基于工具结果生成最终自然语言答案。

所以，真正执行工具的是你的应用，不是模型本身。

你可以把它理解成：

- 模型负责“提建议”；
- Spring AI 负责“转发请求”；
- 你的 Spring Boot 应用负责“真正落地执行”。

这也是为什么 Tool Calling 既很强大，也必须谨慎：**模型可以建议调用什么，但权限边界仍然必须由你的应用控制。**

## Tool Calling、结构化输出、RAG、Agent 到底是什么关系

这几个概念经常一起出现，很容易混淆。

| 概念 | 核心作用 | 解决的主要问题 |
| --- | --- | --- |
| Tool Calling | 让模型可以请求调用外部工具 | 让模型拿到实时数据或触发动作 |
| 结构化输出 | 让模型按固定结构返回结果 | 让下游程序更容易解析 |
| RAG | 给模型补充外部知识上下文 | 让回答基于资料而不是纯猜测 |
| Agent | 让模型在多步流程中做规划、调用工具、处理结果 | 解决更复杂的多步骤任务 |

对 Java 初学者来说，最稳妥的理解顺序通常是：

1. 先会普通 `ChatClient`；
2. 再理解结构化输出；
3. 再理解 Tool Calling；
4. 最后再谈 Agent。

原因很简单：

- 结构化输出主要解决“返回格式稳定”；
- Tool Calling 主要解决“怎么接外部能力”；
- Agent 则是在 Tool Calling 之上，把多步决策进一步放大。

如果你连工具边界、参数校验、异常处理都没想清楚，就直接做 Agent，后面通常会非常难控。

## 适合使用 Tool Calling 的场景

下面这些场景，通常比较适合引入 Tool Calling：

- 需要读取实时业务数据，例如订单、工单、库存、审批状态；
- 需要查询外部服务，例如天气、搜索、知识库检索结果；
- 需要模型先判断“要不要查”，而不是每次都固定查；
- 需要模型根据返回结果继续组织解释性答案；
- 需要把自然语言理解和后端接口能力结合起来。

举几个更贴近 Spring Boot 团队的例子：

- 智能客服查询工单状态；
- 内部知识助手查询某个服务的发布记录；
- OA 助手查询会议室预订情况；
- 运维助手读取监控摘要并给出解释；
- AI 助手根据用户表达决定是否查询数据库或调用内网接口。

这些场景的共同点是：**模型不直接拥有答案，但可以帮助决定“什么时候调用什么工具”。**

## 不适合一上来就用 Tool Calling 的场景

并不是所有 AI 接口都要加 Tool Calling。

下面这些情况，通常不必一开始就上：

- 只是做简单文案润色、摘要、改写；
- 输入内容已经足够，且不需要实时外部数据；
- 业务动作有很强副作用，但你还没有做好权限设计；
- 团队还没建立基础日志、审计、异常处理能力；
- 你当前最核心的问题其实是 Prompt 写不清，不是工具调用。

尤其要注意一种误区：  
**“既然 Tool Calling 很强，那我所有 AI 接口都接上工具。”**

这通常不是工程优化，而是复杂度升级。

工具一多，随之增加的还有：

- 权限边界问题；
- 超时与重试问题；
- 参数校验问题；
- 提示注入（Prompt Injection）风险；
- 结果可观测性和审计问题。

所以更推荐的做法是：**只在确实需要外部能力时，再引入 Tool Calling。**

## Spring AI 里的 Tool Calling 怎么理解

Spring AI 官方文档把工具调用作为独立能力提供。当前文档中，`ChatClient` 和底层模型交互都可以和工具能力结合，Spring AI 会负责把模型发出的工具调用请求映射到应用侧工具，再把执行结果送回模型继续处理。

对 Spring Boot 开发者来说，可以先抓住两个重点：

### 1. 工具首先是“应用侧能力”

也就是说，工具不是凭空存在的，它通常对应的是：

- 一个查询方法；
- 一个服务调用封装；
- 一个只读的数据访问动作；
- 一个有明确入参和返回值的业务能力。

所以你不应该先问“模型能不能调工具”，而应该先问：

**我到底愿意让模型间接触达哪些能力？**

### 2. 工具暴露的不是实现细节，而是受控能力边界

一个好工具不是“把整个 Service 都暴露出去”，而是暴露一个足够小、足够清晰的动作。

例如：

- 好的设计：`queryTicketStatus(ticketNo)`
- 不好的设计：`operateTicket(action, payload)`

前者能力单一、风险可控；后者过于宽泛，后续几乎一定难管。

## 一个适合初学者的最小落地思路

对大多数 Java 团队，我更推荐按下面这个顺序推进：

```text
先做只读工具
-> 工具方法职责单一
-> 工具参数简单明确
-> 工具结果可预测
-> 异常可控
-> 日志和审计可追踪
-> 再考虑更复杂的多工具流程
```

这条路线的重点不是“尽快做出最炫的 Agent”，而是先把基础工程边界立起来。

## 代码示例：用 Spring AI 做一个只读工单查询工具

下面给一个贴近 Spring Boot 的最小示例。代码重点是帮助你理解调用链，不追求可直接运行到生产。

### 第一步：定义工具

```java
package com.llcoding.blog.ai.tool;

import org.springframework.ai.tool.annotation.Tool;
import org.springframework.stereotype.Component;

/**
 * 工单查询工具。
 *
 * <p>该工具只提供只读查询能力，不执行任何修改动作。
 * 这样做的目的，是先把工具调用控制在低风险范围内，便于初学者理解和落地。</p>
 */
@Component
public class TicketTools {

    /**
     * 根据工单编号查询当前状态。
     *
     * @param ticketNo 工单编号
     * @return 工单状态摘要信息
     */
    @Tool(description = "根据工单编号查询工单当前状态，仅用于只读查询")
    public String queryTicketStatus(String ticketNo) {
        if (ticketNo == null || ticketNo.trim().isEmpty()) {
            return "工单编号不能为空";
        }

        return "工单 " + ticketNo + " 当前状态为：处理中，当前责任组为：支付平台组。";
    }
}
```

这个例子里，工具做得很克制：

- 只读；
- 单一职责；
- 参数只有一个；
- 返回值是可解释文本。

对于初学者，这种粒度最容易先跑通。

### 第二步：把工具注册给 `ChatClient`

```java
package com.llcoding.blog.ai.service;

import com.llcoding.blog.ai.tool.TicketTools;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.stereotype.Service;

/**
 * 工单智能助手服务。
 *
 * <p>该服务负责把用户自然语言问题交给模型，
 * 并允许模型在需要时调用只读工单工具。</p>
 */
@Service
public class TicketAssistantService {

    private final ChatClient chatClient;

    /**
     * 构造智能助手服务。
     *
     * @param chatClientBuilder Spring AI 提供的客户端构造器
     * @param ticketTools 工单工具
     */
    public TicketAssistantService(ChatClient.Builder chatClientBuilder,
                                  TicketTools ticketTools) {
        this.chatClient = chatClientBuilder
            .defaultTools(ticketTools)
            .build();
    }

    /**
     * 处理用户提问。
     *
     * @param userQuestion 用户问题
     * @return 模型结合工具结果后的最终回答
     */
    public String answer(String userQuestion) {
        return chatClient.prompt()
            .system("""
                你是企业内部工单助手。
                当用户询问工单当前状态时，可以使用已授权的只读工具进行查询。
                如果用户没有提供明确工单编号，请先提示用户补充工单编号。
                不要编造不存在的工单状态。
                """)
            .user(userQuestion)
            .call()
            .content();
    }
}
```

这个示例体现了一个很重要的工程原则：

- 工具负责拿真实数据；
- 模型负责理解意图和组织回答；
- 应用负责决定工具是否可用。

### 第三步：通过接口暴露能力

```java
package com.llcoding.blog.ai.controller;

import com.llcoding.blog.ai.service.TicketAssistantService;
import lombok.RequiredArgsConstructor;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import javax.validation.constraints.NotBlank;

/**
 * 工单智能问答接口。
 *
 * <p>这里为了演示简单起见，使用查询参数接收问题。
 * 实际项目中更推荐使用 DTO 作为入参，并结合统一鉴权、限流和审计能力。</p>
 */
@Validated
@RestController
@RequiredArgsConstructor
public class TicketAssistantController {

    private final TicketAssistantService ticketAssistantService;

    /**
     * 处理用户问题。
     *
     * @param question 用户问题
     * @return 智能问答结果
     */
    @GetMapping("/ai/ticket-assistant")
    public String answer(@RequestParam("question") @NotBlank(message = "问题不能为空") String question) {
        return ticketAssistantService.answer(question);
    }
}
```

虽然这只是演示代码，但有几个习惯很值得保留：

- Controller、Service、Tool 分层清楚；
- 入参有校验；
- 不把工具实现细节直接塞进 Controller；
- 先从只读场景切入。

## 再往前一步：什么时候该返回结构化结果，而不是纯文本

很多人做 Tool Calling 时，只关注“工具能不能被调用”，却忽略了另一个问题：**工具结果怎么被业务系统继续使用。**

如果你的场景只是“查到结果后给用户解释一下”，字符串返回通常够用。

但如果你的下游还有业务判断，例如：

- 查到工单后决定是否升级优先级；
- 判断是否需要转人工；
- 识别缺失字段并给出补充项；
- 触发后续审批流程；

那就更适合让模型输出结构化结果，而不是一段松散自然语言。

一个常见组合是：

- Tool Calling 负责拿数据；
- 结构化输出负责把最终结论收敛成固定对象。

也就是说，这两者不是替代关系，而是互补关系。

## 工程落地时最值得重视的 6 个点

### 1. 先从只读工具开始，不要一开始就做写操作

这是最重要的一条。

如果一上来就让模型间接触发：

- 创建工单；
- 修改库存；
- 发消息；
- 执行退款；
- 调运维脚本；

那你的风险会陡增。

更稳妥的路径是：

1. 先做只读查询；
2. 再做低风险写操作；
3. 高风险动作必须增加人工确认或二次校验。

### 2. 工具方法一定要小，不要“一个工具包打天下”

错误示例通常像这样：

```text
operateBusiness(action, params)
```

这类设计看上去灵活，实际问题很多：

- 参数含义不稳定；
- 模型更容易传错；
- 日志难审计；
- 失败定位困难；
- 权限边界不清晰。

更好的方式是把能力拆小：

- `queryTicketStatus`
- `queryOrderDetail`
- `searchReleaseNote`
- `listAvailableMeetingRooms`

拆小之后，不但更安全，也更容易观察模型到底在用什么能力。

### 3. 工具入参要尽量简单、明确、强约束

模型不是传统调用方，它的参数组织不一定稳定。

所以工具入参设计应尽量满足：

- 字段名语义清楚；
- 必填项少而明确；
- 避免复杂嵌套；
- 避免一个字段多义。

如果你的工具必须接收复杂结构，建议再增加应用侧校验，不要默认相信模型给出的参数一定合法。

### 4. 不要把工具调用当成权限系统

这是一个很危险的误区。

系统提示词里写一句：

```text
只有管理员才能调用删除工具
```

这不等于真正的权限控制。

真正的权限判断应该放在应用层，例如：

- 当前登录用户是谁；
- 他有什么角色；
- 当前租户是否允许该动作；
- 该接口是否需要人工审批；
- 当前请求是否命中风控规则。

**模型可以辅助判断，但不能替代权限系统。**

### 5. 要考虑超时、异常和降级

只要接工具，就意味着你不再是单次模型请求，而是“模型 + 工具 + 结果回传”的链路。

这条链路上很容易出现：

- 工具超时；
- 下游接口 500；
- 参数不合法；
- 工具结果为空；
- 返回内容过大，导致模型二次处理成本上升。

所以生产落地时，你至少要想清楚：

- 超时时间是多少；
- 工具失败时给用户什么提示；
- 是否允许模型在失败后继续自然语言解释；
- 是否要给用户返回“未查到，请稍后重试”而不是瞎猜答案。

### 6. 要补齐日志与审计，不要只看最终回答

如果你只看最终返回给用户的那段话，很多问题是定位不出来的。

你更应该知道：

- 模型是否发起了工具调用；
- 调用了哪个工具；
- 传了什么关键参数；
- 工具是否成功；
- 工具返回结果摘要是什么；
- 最终回答是否和工具结果一致。

这也是为什么 Spring AI 的可观测性能力很重要。只要你的 AI 接口开始“碰工具”，问题排查成本就会明显上升。

## 常见坑

### 1. 以为 Tool Calling 一定比手写流程高级

不是。

有些业务流程本来就是固定的：

1. 先查数据库；
2. 再查缓存；
3. 最后拼装响应。

这时直接手写流程可能更简单、更稳、更可控。

只有当“是否调用、调用哪个、参数如何理解”这部分自然语言决策很重要时，Tool Calling 的优势才会明显。

### 2. 一次暴露太多工具

工具越多，模型决策空间越大，错误概率通常也会增大。

对于初学者，建议每个接口先只开放极少数工具，甚至只开放一个。

先验证清楚：

- 模型会不会误调；
- 参数是否稳定；
- 工具结果是否足够可解释；
- 失败路径是否可控。

### 3. 把工具结果原样塞回模型，却不做边界说明

如果工具返回的是外部文本、数据库拼接结果、搜索内容或第三方响应，仍然要把它视为潜在不可信内容。

尤其当你后续又把这些结果交给模型继续总结时，仍要考虑提示注入风险，不要默认“只要是我工具拿回来的就是可信指令”。

### 4. 用 Tool Calling 解决其实该由程序决定的逻辑

例如：

- 用户是否有权限看数据；
- 是否允许执行删除动作；
- 是否超过金额阈值；
- 是否需要审批流；

这些规则本质上是确定性业务规则，应该由程序控制，而不是让模型“顺便判断一下”。

### 5. 只验证成功路径，不验证失败路径

很多演示代码只在“模型正确识别、工具调用成功、结果正常返回”这条路径上测试。

但真实项目里更常见的问题是：

- 用户没给全参数；
- 模型提取错参数；
- 工具接口抖动；
- 工具返回空数据；
- 用户问题本身不适合调用工具。

这些失败路径不提前验证，上线后会非常难受。

## 一套更稳妥的实践建议

如果你准备在 Spring Boot 项目里认真落地 Tool Calling，我建议按下面顺序做：

1. 先从只读场景开始，例如查询状态、搜索信息、读取摘要。
2. 每个接口只暴露最少数量的工具，不要一开始全开。
3. 工具粒度保持单一职责，参数语义清晰。
4. 把权限判断、风控规则、参数校验放在应用层，不要交给模型兜底。
5. 对工具失败、超时、空结果设计明确降级策略。
6. 补齐日志、监控和调用审计，至少能看见“调用了什么工具、是否成功”。
7. 高风险动作必须加人工确认，不要让模型直接形成强副作用闭环。

对 Java 团队来说，Tool Calling 最值得学的不是“会不会调工具”，而是：

**如何把模型能力放进现有分层架构里，并且不破坏原本的工程边界。**

## 总结

Tool Calling 是大模型应用从“只能聊天”走向“能接真实系统”的关键一步。

它真正解决的问题不是“让模型更聪明”，而是：

- 让模型有机会获取实时数据；
- 让自然语言理解和后端能力结合起来；
- 让 AI 应用从 Demo 走向可落地业务能力。

但与此同时，它也会带来新的工程复杂度：

- 工具边界；
- 参数校验；
- 权限控制；
- 异常降级；
- 提示注入风险；
- 调用链可观测性。

如果你是有 Spring Boot 基础、刚进入 AI 工程化的开发者，最推荐的路径不是一上来就做复杂 Agent，而是先把 Tool Calling 这一步做扎实：

- 先只读；
- 先少量工具；
- 先清晰边界；
- 先补齐日志与校验。

这样你做出来的 AI 应用，才更像一个能维护、能审计、能上线的 Java 系统，而不只是一个偶尔跑通的演示页面。

## 参考资料

- [Spring AI Reference: Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference: Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI Reference: Structured Output Converter](https://docs.spring.io/spring-ai/reference/api/structured-output-converter.html)
- [Spring AI Reference: Advisors API](https://docs.spring.io/spring-ai/reference/api/advisors.html)
- [OpenAI Docs: Function calling](https://platform.openai.com/docs/guides/function-calling)
- [OpenAI Docs: Building agents](https://platform.openai.com/docs/guides/agents)
