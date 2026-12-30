---
title: Spring AI 内容审核入门：别把“不安全输出”全丢给模型自己判断
description: 面向有 Java 和 Spring Boot 基础、但 AI 经验不多的读者，循序渐进讲清 Spring AI 如何接入 OpenAI Moderation，理解适用边界，并在工程里建立最小可用的内容安全前置校验。
date: 2026-07-03
tags:
  - Spring AI
  - Moderation
  - Spring Boot
  - Java
  - AI 安全
category: 安全、权限与合规治理
domain: security-governance
level: L1-入门
articleType: guide
---

# Spring AI 内容审核入门：别把“不安全输出”全丢给模型自己判断

很多 Java 团队第一次做 AI 接口时，最先关注的通常是三个问题：

- 模型能不能答出来；
- 接口能不能接进 Spring Boot；
- 成本和延迟能不能接受。

但项目一旦开始面向真实用户，就会很快冒出另一类问题：

- 用户输入里带有辱骂、色情、极端暴力、自残求助内容怎么办？
- 模型虽然总体可控，但偶尔还是可能输出不适合直接展示的内容，怎么兜住？
- 管理后台、客服助手、企业知识问答这些场景，能不能把“是否允许展示”从提示词里独立出来？

这时就需要把“模型生成能力”和“内容安全判定能力”拆开看。  
**大模型会不会回答问题**，和 **这段输入/输出是否适合直接进入业务流程**，本来就是两件事。

截至 **2026 年 7 月 3 日**，Spring AI 官方文档已经提供了 `ModerationModel` 抽象，以及 OpenAI Moderation 的接入说明；OpenAI 官方文档也明确提供了 Moderation 工作流、可用模型和适用场景。本文就用偏工程落地的方式，讲清这件事应该怎么理解、什么时候该用、什么时候不该用，以及怎样在 Spring Boot 项目里先做出一个靠谱的最小方案。

## 背景与问题

很多初学者会把“安全”完全寄托在提示词上，例如：

```text
你必须拒绝回答危险内容、违法内容、仇恨内容和成人内容。
```

这样做不是完全没用，但它有三个明显问题。

### 1. 拒答逻辑和业务策略混在一起

如果安全规则只写在系统提示词里，那么它会和角色设定、业务规则、输出格式要求全部混在同一段 Prompt 中。后续一旦要调优：

- 你很难判断是业务提示词问题，还是安全提示词问题；
- 不同接口可能复制出多份近似但不一致的规则；
- 安全策略难以独立审计和复用。

### 2. 模型“会拒答”不等于你“做了审核”

模型的主任务是生成，不是做平台级内容治理。  
即使模型大部分时候会拒绝，它也不等于你的系统拥有了明确、可配置、可记录的审核结果。

对真实系统来说，很多时候你需要的是：

- 先判断是否允许继续生成；
- 生成后再判断结果是否允许展示；
- 对部分内容打回人工审核；
- 对特定类型风险做分类记录，而不只是统一返回“拒绝”。

### 3. 输入和输出都可能有风险

新手最容易只盯着“模型输出有没有问题”，却忽略：

- 用户输入本身可能已经违规；
- RAG 检索内容里可能混入不当文本；
- 工具调用返回的数据也可能包含敏感或攻击性内容；
- 即使用户输入正常，模型输出仍然可能偏题、失控或越界。

所以内容审核通常不是只放在末端，而是可以分成多层：

| 环节 | 典型目标 |
| --- | --- |
| 用户输入前置审核 | 决定是否允许继续调用模型 |
| 模型输出后置审核 | 决定是否允许直接展示给用户 |
| 高风险流程人工复核 | 对命中策略但不必直接封禁的内容进行升级处理 |

## 先把核心概念讲清楚

## 什么是 Moderation

Moderation 可以先简单理解成：

> 用一个专门的审核模型或审核能力，判断某段文本或图片是否可能包含不适合当前产品策略的内容。

它不是替代主模型，也不是替代业务风控，而是一个更靠近“内容分类与风险判定”的专门环节。

OpenAI 官方文档目前明确说明，Moderation 可用于：

- 对独立输入做分类；
- 对生成结果附带审核信号；
- 根据审核结果决定过滤、人工复核或账号处置。

这比单纯“让主模型自己拒答”更适合工程化接入。

## Spring AI 里的 `ModerationModel` 是什么

Spring AI 官方文档提供了 **Moderation Models** 抽象，用来统一接入不同提供方的审核能力。  
对初学者来说，可以先把它理解成和 `ChatModel` 类似的另一类模型接口，只不过它不负责生成答案，而是负责返回审核结果。

本文聚焦 OpenAI，因为：

- Spring AI 官方文档对 OpenAI Moderation 已有明确支持说明；
- 配置方式和 Spring Boot 集成方式相对直接；
- 对 Java / Spring Boot 初学者更容易先跑通最小示例。

## 它和“让聊天模型判断是否违规”有什么区别

区别在于目标不同：

| 方案 | 主任务 | 典型问题 |
| --- | --- | --- |
| 让聊天模型自己判断 | 一边理解问题，一边生成答案，一边决定要不要拒绝 | 成本高、职责混杂、结果不稳定 |
| 独立 Moderation | 专门做风险分类或标记 | 更适合做前置拦截和后置审核 |

对工程系统来说，**先审核，再决定是否生成；生成后再审核，再决定是否展示**，通常比“全部交给主模型临场发挥”更可控。

## 适用场景与不适用场景

## 适合使用的场景

### 1. 面向公开用户的 AI 问答或生成接口

例如：

- 智能客服；
- 文本问答助手；
- 评论生成、改写、翻译；
- AI 搜索摘要；
- 企业知识助手对外开放入口。

只要外部用户能直接输入文本，审核能力通常就值得尽早接入。

### 2. 有明确合规边界的企业内部系统

即使是内网系统，也不意味着不需要审核。比如：

- 员工助手可能处理辱骂、自残求助、极端内容；
- 工单总结助手可能把原始投诉内容重新组织输出；
- 审批、法务、客服场景会接触敏感文本。

这类系统往往更看重“可记录、可复核、可追踪”的审核结果。

### 3. 需要把安全策略从 Prompt 中拆出来的系统

如果你的项目已经开始出现这些症状：

- 系统提示词越来越长；
- 同一个拒答规则在多个接口里重复；
- 安全逻辑改一次要改很多 Prompt；
- 很难解释“为什么这次放行、那次拦截”；

那就说明安全能力应该开始独立工程化了。

## 不太适合优先上的场景

### 1. 你还在本地 Demo 阶段，只验证主流程是否跑通

如果现在连基础 `ChatClient`、提示词、工具调用都还没稳定，先把主链路跑通更重要。  
Moderation 应该尽早规划，但不一定非要在第一个 Hello World 里就堆进去。

### 2. 你把它误当成“万能安全系统”

Moderation 能解决的是“内容审核”这一层，不是全部安全问题。它**不能替代**：

- 身份认证和权限控制；
- 提示注入防护；
- 工具权限边界；
- 数据脱敏；
- 人工审核流程；
- 领域专属合规规则。

如果把它当成一把总开关，最后一定会失望。

### 3. 你需要非常细的行业规则，而官方分类不够用

例如某些金融、医疗、教育、政企合规场景，需要企业内部自定义审核标签。  
这时官方 Moderation 可以作为底层通用筛查，但往往还需要叠加：

- 关键词/规则引擎；
- 自定义分类模型；
- 人工复核工作流。

## 工程落地思路

对 Java / Spring Boot 初学者，我建议按下面这个顺序落地。

### 1. 先做“输入前置审核”

最小可用方案通常不是一上来审核所有环节，而是先拦住最明显的高风险输入：

1. 用户发起请求；
2. 先调用 Moderation；
3. 如果命中你的业务拦截策略，直接返回友好提示；
4. 未命中再继续调用聊天模型。

这样做有两个现实好处：

- 节省不必要的生成成本；
- 把明显违规内容挡在最前面。

### 2. 再做“输出后置审核”

如果你的系统面向真实用户展示生成结果，建议再补一层输出审核：

1. 主模型先生成内容；
2. 对生成结果再次调用 Moderation；
3. 如果结果不适合展示，就替换为统一安全提示，或进入人工复核流程。

这样可以避免“输入没问题，但输出越界”的情况直接暴露给用户。

### 3. 把审核结果映射为业务决策，而不是只看 `flagged`

OpenAI 文档提供的是审核分类和标记信号，但**是否拦截**仍然应该由你的业务来决定。  
也就是说，不要把系统写成：

```java
if (flagged) {
    拒绝;
}
```

更稳妥的思路是：

- 哪些命中类别直接拦截；
- 哪些命中类别进入人工复核；
- 哪些仅记录日志与审计，不立即拒绝；
- 哪些场景只审输入，不审输出。

这样你才能把审核能力真正落到业务策略层。

## 代码与配置示例

下面给一个贴近 Spring Boot 的最小示例，重点是帮助你理解接入方式，不追求覆盖全部生产细节。

## 1. Maven 依赖

根据 **Spring AI 官方 OpenAI Moderation 文档**，启用自动配置时可直接使用：

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>

    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>
</dependencies>
```

另外，Spring AI **Getting Started** 文档当前明确写到：**Spring AI 2.0.x 支持 Spring Boot 4.0.x 和 4.1.x**。如果你的项目还在较旧的 Spring Boot 体系上，落地前先核对版本兼容性，不要直接照抄新文档配置。

## 2. application.yml 配置

根据 **2026-07-03** 查阅到的 Spring AI OpenAI Moderation 文档，`spring.ai.model.moderation` 默认是 `openai`，OpenAI Moderation 默认模型是 `omni-moderation-latest`。

可以先写成：

```yaml
spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
    model:
      moderation: openai
```

如果你希望单独覆盖 Moderation 相关配置，可以继续加：

```yaml
spring:
  ai:
    openai:
      moderation:
        model: omni-moderation-latest
```

这里有两个细节要注意：

- `spring.ai.model.moderation` 用来决定启用哪个提供方的 Moderation 模型；
- `spring.ai.openai.moderation.*` 可以覆盖通用的 OpenAI 连接配置。

## 3. 定义审核服务

```java
package com.llcoding.blog.ai.safety;

import org.springframework.ai.moderation.ModerationModel;
import org.springframework.ai.moderation.ModerationPrompt;
import org.springframework.ai.moderation.ModerationResponse;
import org.springframework.stereotype.Service;

/**
 * 内容审核服务。
 * <p>
 * 负责在进入主模型之前，对用户输入执行独立的内容审核。
 * 这里的目标不是替代业务风控，而是给 AI 链路增加一层可复用的安全前置判断。
 * </p>
 */
@Service
public class ContentModerationService {

    private final ModerationModel moderationModel;

    public ContentModerationService(ModerationModel moderationModel) {
        this.moderationModel = moderationModel;
    }

    /**
     * 判断输入文本是否命中审核策略。
     *
     * @param text 待审核文本
     * @return 是否命中审核标记
     */
    public boolean isFlagged(String text) {
        ModerationResponse response = this.moderationModel.call(new ModerationPrompt(text));
        return response.getResult().isFlagged();
    }
}
```

上面这段代码故意保持简单，先帮助你建立两个认识：

- Spring AI 里审核能力是独立模型，不必混进 `ChatClient` 提示词；
- 你可以把它包装成自己的业务服务，再决定后续怎么拦截或记录。

## 4. 在聊天接口前做前置审核

```java
package com.llcoding.blog.web;

import com.llcoding.blog.ai.safety.ContentModerationService;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/**
 * AI 问答接口示例。
 * <p>
 * 演示如何在调用聊天模型之前，先执行内容审核。
 * </p>
 */
@RestController
public class AiChatController {

    private final ChatClient chatClient;
    private final ContentModerationService contentModerationService;

    public AiChatController(ChatClient chatClient,
                            ContentModerationService contentModerationService) {
        this.chatClient = chatClient;
        this.contentModerationService = contentModerationService;
    }

    /**
     * 处理用户问题。
     *
     * @param request 用户请求
     * @return 模型回答或安全提示
     */
    @PostMapping("/ai/chat")
    public String chat(@RequestBody ChatRequest request) {
        // MAIN: 先做输入审核，命中策略后直接阻断主模型调用，避免不必要的生成成本和风险扩散。
        if (this.contentModerationService.isFlagged(request.question())) {
            return "当前输入内容不适合继续处理，请调整问题后重试。";
        }

        return this.chatClient.prompt()
                .user(request.question())
                .call()
                .content();
    }

    /**
     * 聊天请求体。
     *
     * @param question 用户问题
     */
    public record ChatRequest(String question) {
    }
}
```

这个例子体现的是最小链路：

1. 收到用户问题；
2. 先审核；
3. 再决定是否进入生成。

对初学者来说，这已经比“把安全要求全堆进 Prompt”更像一个可维护系统了。

## 5. 如果你想做输出后置审核

可以进一步把生成结果再审核一次：

```java
String answer = this.chatClient.prompt()
        .user(request.question())
        .call()
        .content();

if (this.contentModerationService.isFlagged(answer)) {
    return "系统已生成结果，但内容未通过安全审核，暂不直接展示。";
}

return answer;
```

这层尤其适合：

- 用户可直接看到生成内容的场景；
- 长文本总结、改写、客服回复草稿；
- 涉及高风险投诉、辱骂、极端表达的业务。

## 常见坑

## 1. 把 Moderation 当成“万能拦截器”

它很重要，但不是全部安全能力。  
如果工具调用没有权限边界、RAG 没做来源控制、系统日志在明文打印敏感数据，单独加一层 Moderation 也救不了整体风险。

## 2. 只看 `flagged`，不结合业务语境

审核结果是信号，不是最终业务裁决。  
同样一个命中结果，在不同场景下可能对应不同策略：

- 社区公开评论：直接拦截；
- 企业内部审核台账：允许入库但限制展示；
- 心理健康求助场景：不该简单封禁，而应转人工或给帮助指引。

所以不要把审核系统写成“只要命中就一刀切”。

## 3. 只审输入，不审输出

很多人做完输入审核就觉得结束了，但真实风险并不只来自输入。  
特别是摘要、改写、自由生成类场景，输出后置审核仍然很有价值。

## 4. 以为 Spring AI 当前文档已经把所有多模态审核流程都抽象好了

这里要特别谨慎。  
截至 **2026-07-03**，OpenAI 官方 Moderation 文档明确写到 `omni-moderation-latest` 支持 **text 和 image** 输入；但 Spring AI 的 OpenAI Moderation 参考页当前介绍重点仍是“检测文本中的有害或敏感内容”。

因此，如果你要做图片审核或更复杂的多模态审核：

- 先核对你当前使用的 Spring AI 版本；
- 再确认该版本的 `ModerationModel` / provider 实现是否已经完整支持你要的输入形态；
- 没确认之前，不要把“OpenAI API 支持图片审核”直接写成“Spring AI 当前项目已经无缝支持所有图片审核用法”。

## 5. 忽略版本兼容性

Spring AI 文档当前写明 **2.0.x 支持 Spring Boot 4.0.x 和 4.1.x**。  
如果你的项目是较早的 Spring Boot 体系，接入前一定先做版本核对。否则你可能还没开始写审核逻辑，依赖层就先冲突了。

## 实践建议

## 1. 先从“输入前置审核 + 统一拦截提示”开始

这是最容易落地、收益也最直接的一步。  
不要一开始就追求复杂分类路由、审核工作台和人工复核中心，先把明显高风险输入挡住。

## 2. 把审核服务做成独立层，而不是散落在各个 Controller

推荐做法是：

- `ContentModerationService` 负责调用 Spring AI；
- 业务层负责把审核结果映射为“放行 / 拦截 / 复核”；
- 控制器层只负责组织请求和响应。

这样后续替换模型提供方、增加日志审计、补人工复核，改动都会更可控。

## 3. 对高风险场景补“输出后置审核”

如果你的系统会自动生成对外可见内容，后置审核非常值得加。  
特别是：

- 用户直接可见回复；
- 自动生成公告、评论、摘要；
- 需要对公众展示的文本内容。

## 4. 把审核结果纳入日志与审计，但不要明文乱打内容

建议记录：

- 请求编号；
- 审核阶段（输入/输出）；
- 是否命中；
- 业务动作（拦截/放行/复核）；
- 模型与版本信息。

但不要默认把完整用户原文和完整生成结果无脑打到日志平台，尤其是生产环境。

## 5. 把它看作 AI 工程治理的一部分

内容审核和这些能力是互相配合的：

- 提示注入防护；
- 工具权限边界；
- 输出结构化校验；
- 可观测性与审计；
- 人工复核流程。

单独做一项有帮助，但真正稳定的系统，往往是这些能力一起补齐。

## 总结

Spring AI 内容审核这件事，最值得初学者建立的认知不是“又多了一个模型接口”，而是：

> **安全判定最好从生成链路里独立出来，作为单独、可复用、可记录的工程能力。**

对 Java / Spring Boot 团队来说，Moderation 的价值主要体现在三点：

- 它能把明显高风险输入挡在主模型之前；
- 它能给输出再补一层是否适合展示的独立判断；
- 它能让“安全策略”从提示词里解耦出来，变成更可治理的系统能力。

如果你现在还在做 Demo，可以先把主链路跑通；  
但如果你的 AI 接口已经准备给真实用户使用，那内容审核就不该再只是 Prompt 里的一句“请安全回答”了。

## 参考资料

- [Spring AI 官方文档：Moderation Models](https://docs.spring.io/spring-ai/reference/api/moderation.html)
- [Spring AI 官方文档：OpenAI Moderation](https://docs.spring.io/spring-ai/reference/api/moderation/openai-moderation.html)
- [Spring AI 官方文档：Getting Started](https://docs.spring.io/spring-ai/reference/getting-started.html)
- [Spring AI 官方文档：Upgrade Notes](https://docs.spring.io/spring-ai/reference/upgrade-notes.html)
- [OpenAI 官方文档：Moderation Guide](https://developers.openai.com/api/docs/guides/moderation)
- [OpenAI 官方文档：Create moderation](https://developers.openai.com/api/reference/resources/moderations/methods/create/)
- [OpenAI 官方文档：Safety best practices](https://developers.openai.com/api/docs/guides/safety-best-practices)
