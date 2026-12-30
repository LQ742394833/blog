---
title: AI Agent 输入预算入门：别让用户的一次粘贴拖垮整次会话
description: 面向 Java 与 Spring Boot 开发者，讲清用户输入这一层上下文预算的三道防线——字符入口、Token 计量与超限处置，以及为什么拒绝要带引导、绝不静默截断。
date: 2026-09-28
tags:
  - AI Agent
  - LLM
  - Context Engineering
  - Spring AI
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L2-实战
articleType: practice
---

# AI Agent 输入预算入门：别让用户的一次粘贴拖垮整次会话

用户在客服对话框里粘贴了一份 30 万字符的完整报错日志，问"帮我看看哪里错了"。下一秒：这次请求的 Token 费用是平时的五十倍，模型的注意力被无关行冲散，回答质量肉眼可见地下降；再粘一次，直接报"超出上下文窗口"。

工具返回的大 JSON 有治理、会话历史有压缩、总预算有分配，但它们的上游——**用户往对话框里塞进来的内容**——在很多系统里完全没有防线。LangChain 官方文档把超长上下文的代价说得很清楚：完整历史可能超出上下文窗口导致"上下文丢失或错误"；即使装得下，模型也会被过时或无关内容分散注意力，响应变慢、成本上升。本文面向有 Java / Spring Boot 基础、刚接触 Agent 开发的读者，讲清用户输入这一层的预算治理。

## 背景：输入是上下文预算里最失控的一层

先看一次模型调用的上下文都由什么构成：

| 组成部分 | 谁控制 | 可预测性 | 本博客对应文章 |
| --- | --- | --- | --- |
| 系统提示与工具定义 | 开发者 | 完全可控 | Spring AI Token 预算治理入门 |
| 会话历史 | 开发者 + 用户 | 可治理 | AI Agent 上下文压缩入门 |
| 检索与工具结果 | 后端 | 可截断 | Spring AI Agent 工具输出治理入门 |
| **用户当前输入** | **用户** | **最不可控** | **本文** |

其他几层都在你的代码路径里，唯独用户输入由用户的键盘决定：一次 Ctrl+V 可能是一句话，也可能是一整年的数据导出。而且这笔开销会**随会话延续**——多轮对话里，每一条历史输入都会在后续每一轮被重复计费（除非做了历史治理），一次失控的粘贴会把整个会话的成本基线抬高。

对 Agent 系统还有一层放大效应：用户粘贴的内容会成为模型推理的依据。超长输入不仅贵，还会让模型在无关细节里"找不到重点"，回答质量下降——这比多花钱更伤产品。

## 核心概念：三道防线

### 第一道：字符层入口

在最靠近用户的地方设硬上限：

- **前端**：输入控件设置 `maxlength` 并实时展示"已输入/上限"计数，超限后无法继续输入。上限值与后端、数据库字段长度对齐，两端约束必须一致。
- **后端**：对所有会进入模型上下文的字段做二次校验。前端限制可以被绕过（直接调接口），后端校验不是可选项。

字符上限是最便宜的防线，它挡住的是绝大多数无意识的超长输入。

### 第二道：Token 层计量

字符数不等于 Token 数：中文一个字通常不止一个 Token，代码和符号的密度又完全不同。入口校验之后，还需要一个 Token 估算环节，把"这条输入会占多少上下文预算"量化出来：

- **估算**：按字符数近似折算，实现简单，适合做快速预检。估算系数要用你自己的真实语料校准，不要照搬经验值。
- **精确计数**：引入分词器库（如与目标模型分词器兼容的 Java 实现）逐条精确计算，适合计费归因和贴近上限的场景。

要注意边界：**估算值永远不要当成精确值用**。多轮会话里估算误差会累积，所以估算预检的阈值要留出余量，最终是否超限以模型供应商返回为准。

### 第三道：语义层处置

超限了怎么办？只有三种正当动作，对应三种用户意图：

1. **引导分段**：用户贴了长日志但只需要问一个问题 → 提示只粘贴关键片段（报错堆栈、时间戳前后几行）。
2. **引导走文件通道**：内容确实需要全量分析 → 上传为附件，走文档摄入 + 检索的路径，模型按需取用，而不是整份进上下文。
3. **会话内摘要**：历史层已经超限 → 由历史治理机制摘要压缩，这是历史层的事（见《AI Agent 上下文压缩入门》），入口层只负责识别和转交。

**唯一被禁止的动作是静默截断**：悄悄砍掉输入的前半段或后半段再发给模型，用户以为模型看全了，模型其实没看到——答案错得莫名其妙，且无从排查。超限必须显式拒绝并说清楚怎么办。

## 适用场景与不适用场景

### 适用场景

- 面向真实用户的聊天类 Agent：粘贴行为无法预测，必须有入口防线。
- 多轮会话产品：输入会进历史被反复计费，入口失控的代价被放大。
- 按量计费的商业服务：成本归因要求每条输入可预算。
- 企业内网 Agent：员工粘贴内部大文档的冲动比消费者更强。

### 不适用场景

- 固定结构的内部工具：输入来自表单字段，长度天然受控，字符校验足矣。
- 已有完善文件上传 + 检索通道的系统：输入预算只需覆盖"对话文本"，大内容全部走文件通道。
- 纯批处理管道：输入来自上游系统而非人工粘贴，预算问题转化为上游契约问题。

## 工程落地：Spring Boot 的输入预算防线

延续本博客的一贯边界：**超限必须显式拒绝并携带引导信息，绝不静默截断**。

### 预算配置与校验器

```java
package com.llcode.blog.agent.input;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * 输入预算配置。
 *
 * <p>上限集中配置、按环境可调；字符上限与前端 maxlength、
 * 数据库字段长度三方对齐。</p>
 *
 * @param maxChars 单条输入的最大字符数
 * @param maxAttachmentBytes 单个附件的最大字节数
 * @param maxEstimatedTokens 单条输入的估算 Token 上限
 */
@ConfigurationProperties(prefix = "agent.input-budget")
public record InputBudgetProperties(
    int maxChars,
    long maxAttachmentBytes,
    int maxEstimatedTokens
) {
}
```

```java
package com.llcode.blog.agent.input;

import org.springframework.stereotype.Component;

/**
 * 用户输入预算校验器。
 *
 * <p>核心协作对象：InputBudgetProperties 与 Token 估算器。
 * 校验失败抛出携带引导信息的异常，由全局异常处理返回 400。</p>
 */
@Component
public class InputBudgetValidator {

    private final InputBudgetProperties properties;
    private final TokenEstimator tokenEstimator;

    public InputBudgetValidator(InputBudgetProperties properties, TokenEstimator tokenEstimator) {
        this.properties = properties;
        this.tokenEstimator = tokenEstimator;
    }

    /**
     * 校验一条用户输入是否可进入模型上下文。
     *
     * <p>业务约束：字符超限、Token 估算超限均为显式拒绝，
     * 拒绝信息必须包含处置引导，不做任何静默截断。</p>
     *
     * @param text 用户输入文本
     * @param attachmentBytes 附件总字节数，无附件为 0
     * @throws InputBudgetExceededException 任一预算超限时抛出
     */
    public void validate(String text, long attachmentBytes) {
        if (text.length() > properties.maxChars()) {
            throw new InputBudgetExceededException(
                "INPUT_TOO_LONG",
                "输入 " + text.length() + " 字符，超过上限 " + properties.maxChars()
                    + "。如需分析长文档，请使用附件上传；提问请粘贴关键片段。");
        }

        if (attachmentBytes > properties.maxAttachmentBytes()) {
            throw new InputBudgetExceededException(
                "ATTACHMENT_TOO_LARGE",
                "附件超过大小上限，请压缩后上传或拆分为多个文件。");
        }

        // MAIN：Token 估算是带余量的预检，最终边界以模型供应商返回为准。
        int estimated = tokenEstimator.estimate(text);
        if (estimated > properties.maxEstimatedTokens()) {
            throw new InputBudgetExceededException(
                "INPUT_TOO_LONG",
                "输入内容过长（约 " + estimated + " tokens）。请只粘贴与问题相关的片段，"
                    + "或上传文件后针对内容提问。");
        }
    }
}
```

### 在对话接口中接入

```java
package com.llcode.blog.agent.input;

import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/**
 * 对话接口。
 *
 * <p>输入预算校验在进入 Agent 主流程之前执行，核心协作对象
 * 是 InputBudgetValidator 与对话服务。</p>
 */
@RestController
public class ChatController {

    private final InputBudgetValidator validator;
    private final ChatService chatService;

    public ChatController(InputBudgetValidator validator, ChatService chatService) {
        this.validator = validator;
        this.chatService = chatService;
    }

    /**
     * 处理一次用户对话请求。
     *
     * @param request 携带输入文本与附件大小的请求体
     * @return 模型回复
     */
    @PostMapping("/api/chat")
    public String chat(@RequestBody ChatRequest request) {
        // MAIN：预算校验先于一切模型调用，超限请求不产生任何 Token 消耗。
        validator.validate(request.text(), request.attachmentBytes());
        return chatService.chat(request.text(), request.attachmentIds());
    }
}
```

三个值得注意的工程细节：

- **校验先于模型调用**：超限请求在入口就被挡下，不产生任何 Token 费用，也不用等模型返回一条昂贵的报错。
- **拒绝信息是引导，不是报错堆栈**：`INPUT_TOO_LONG` 这类错误码 + 明确的两种出路（贴片段 / 传附件），用户有路可走，体验问题就不会演变成客诉。
- **附件计入预算**：图片和多模态输入同样消耗上下文预算，`attachmentBytes` 与文本走同一条校验路径，不留例外。

## 与相关机制的区别：四层治理各管一段

| 机制 | 治理对象 | 时机 | 本博客对应文章 |
| --- | --- | --- | --- |
| 输入预算（本文） | 用户当前输入 | 进入模型前 | 本文 |
| 工具输出治理 | 工具返回结果 | 回填上下文前 | Spring AI Agent 工具输出治理入门 |
| 上下文压缩 | 会话历史 | 逼近窗口时 | AI Agent 上下文压缩入门 |
| Token 预算治理 | 全局分配 | 每次调用前 | Spring AI Token 预算治理入门 |

四层是上下游关系：输入预算守住最上游的入口，工具输出治理守住中间的回填，上下文压缩治理累积的历史，Token 预算治理负责把各层加起来不超总账。内容安全类的护栏（拦有害内容）与本层职责不同——输入预算管的是**容量**，不是**合规**。

## 常见坑

### 1. 只依赖前端限制

前端 `maxlength` 可以被绕过，直接调接口的超长请求会直达模型。**修正方式**：后端二次校验是硬要求，前端限制只是体验优化。

### 2. 静默截断用户输入

后端悄悄取前 N 个字符发给模型，用户以为模型看到了全文，答案自然"答非所问"。**修正方式**：超限显式拒绝并引导，这是不可协商的边界。

### 3. 附件与图片不算预算

文本限了 1 万字符，图片随便传 20MB——多模态输入的 Token 开销同样进上下文。**修正方式**：附件大小与预估 Token 并入同一校验路径。

### 4. 把估算当精确值

按字符折算的估算值随语料漂移，多轮累计后误差放大，在线上突然撞窗。**修正方式**：估算阈值留余量，关键路径用分词器精确计数，最终以供应商返回为准。

### 5. 超限一律硬拒绝

用户粘了超长日志，系统只回一句"输入过长"——用户换个地方继续粘，问题没解决。**修正方式**：拒绝必须带出路：关键片段引导、附件通道、分段提问。

### 6. 只管单条输入，不管会话累计

每条输入都合规，二十轮之后历史还是爆了。**修正方式**：入口预算只管单条；会话累计交给历史治理层，两层的阈值要协同设计。

## 实践建议

1. 先给输入控件加上限并展示计数，再谈其他优化——这是投入产出比最高的一步。
2. 字符上限、前端计数、数据库字段长度三方对齐，任何一侧单独放开都会造成不一致。
3. Token 估算阈值留余量，精确计数用分词器，边界以模型供应商返回为准。
4. 超限拒绝统一走结构化错误码 + 处置引导，绝不静默截断。
5. 长内容优先引导到"文件上传 + 检索"通道，让模型按需取用，而不是整份进上下文。
6. 附件、图片与文本走同一套预算路径，不留例外通道。
7. 统计输入长度的分布与超限拒绝率：超限集中在哪类场景，就为哪类场景建专门通道。

## 总结

输入预算的本质，是在上下文预算的最上游设置用户可控部分的闸门：字符层挡住无意识的超长粘贴，Token 层把开销量化，语义层给超限一个有出路的显式拒绝。工程上要守住四条边界：

- 前端与后端双重校验，上限与字段长度三方对齐。
- 估算带余量、精确计数用分词器，最终以供应商返回为准。
- 超限显式拒绝并引导出路，静默截断零容忍。
- 附件与文本同一套预算，入口层与历史层、工具层、总预算层协同。

守住这条边界，用户的一次粘贴才不会变成一次账单事故——它要么被控制在预算内，要么被引导到正确的通道。

## 参考资料

- [LangChain Docs：Short-term Memory（消息裁剪与上下文管理）](https://docs.langchain.com/oss/python/langchain/short-term-memory)
- [OpenAI：Function Calling 指南（工具定义占用上下文并计费）](https://developers.openai.com/api/docs/guides/function-calling)
- [Spring AI Reference：Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
