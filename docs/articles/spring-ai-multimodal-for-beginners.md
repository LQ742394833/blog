---
title: Spring AI 多模态入门：让你的 Java 应用先“看懂图片”，再谈复杂 AI 场景
description: 面向有 Java 和 Spring Boot 基础、但 AI 经验较少的开发者，系统讲清 Spring AI 多模态能力的概念、适用边界、工程落地方式、常见坑与实践建议。
date: 2026-06-09
tags:
  - Spring AI
  - Multimodal
  - Spring Boot
  - AI 工程化
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L1-入门
articleType: guide
---

# Spring AI 多模态入门：让你的 Java 应用先“看懂图片”，再谈复杂 AI 场景

很多 Java 开发者第一次接触 AI 时，最先做通的通常是文本问答：传一段文字，拿一段回答。这一步很重要，但项目一旦进入真实业务，很快就会遇到新的需求：

- 用户上传一张报错截图，希望系统直接解释问题；
- 运营上传商品图片，希望自动生成标题、卖点和标签；
- 财务上传票据或对账单截图，希望先抽取关键信息再进入流程；
- 客服上传设备现场照片，希望先做初步识别，再决定是否转人工。

这些需求有一个共同点：**输入不再只有文本，模型需要同时理解文字和图片。**

这就是多模态能力开始真正有工程价值的地方。

本文不追求把多模态吹成“万能 AI”。相反，我会从 Java / Spring Boot 小白更容易落地的角度，讲清下面几件事：

- 什么叫多模态，它到底解决什么问题；
- Spring AI 里怎么把图片输入接给模型；
- 什么场景适合上多模态，什么场景不适合硬上；
- 代码怎么组织更稳；
- 上线前最容易踩哪些坑。

## 背景与问题

先看一个典型误区。

很多团队一听到“多模态”，就会默认理解成“系统更高级了”。但工程上真正重要的不是“高级”，而是：**它能不能解决单纯文本模型解决不好的问题。**

例如下面几类需求，用纯文本模型就天然吃亏：

| 业务场景 | 纯文本方案的问题 | 多模态方案的价值 |
| --- | --- | --- |
| 分析报错截图 | 需要用户先手工描述截图内容，信息容易漏 | 模型可直接观察界面、提示词、按钮、报错区域 |
| 识别发票或票据截图 | 用户描述不完整，字段顺序混乱 | 模型可结合版式和文字位置理解内容 |
| 商品图文生成 | 只给标题很难生成准确卖点 | 模型可同时参考图片和商品说明 |
| 运维或设备巡检照片分析 | 文本无法还原现场情况 | 模型能先做视觉层面的初步判断 |

但与此同时，多模态也不是“只要有图片就一定更好”。它会带来新的工程成本：

- 请求体更大；
- 延迟通常更高；
- 成本通常更高；
- 图片质量、格式、大小都会影响结果；
- 不同模型对图片、文件、PDF 的支持边界并不一致。

所以我们真正要解决的问题不是“要不要用多模态”，而是：

> 当业务里同时存在文本信息和视觉信息时，什么时候应该让 Spring AI 接入多模态模型，什么时候又应该坚持走纯文本链路？

## 先理解核心概念：什么叫多模态

对初学者来说，可以先用一句最朴素的话理解：

**多模态，就是模型不只接收文本，还能接收图片、文件或其他媒体输入，并把这些输入一起用于理解和生成结果。**

在 Spring AI 的语境里，最常见的是：

- 文本 + 图片输入；
- 文本 + 图片 +结构化输出；
- 文本 + 图片 + 工具调用。

这里先不要一上来就把范围想得太大。对大多数 Spring Boot 项目来说，第一步最值得做通的其实是：

```text
用户提问 + 上传图片 -> 模型理解 -> 返回说明或结构化结果
```

也就是“先让系统看懂图片”，而不是一开始就做复杂 Agent。

## Spring AI 里的多模态能力应该怎么理解

根据 Spring AI 官方文档，`ChatModel` 统一抽象支持多模态消息，消息里可以携带 `Media` 内容；`ChatClient` 的用户消息构建器也提供了 `media(...)` 方法，可以把指定 `MimeType` 和 `Resource` 作为媒体输入传给模型。

这意味着，Spring AI 在应用层给你的思路非常自然：

```text
Controller
  -> Service
      -> ChatClient
          -> user(text + media)
              -> 多模态模型
```

它的重点不是“让你学一个完全不同的框架”，而是仍然沿用 Spring Boot 熟悉的分层方式，只是在请求模型时，把媒体资源一起带进去。

### 一个很重要的现实：不是所有模型都等价支持多模态

这点必须说清楚。

Spring AI 提供的是统一 API，但**统一 API 不等于所有底层模型都具备完全相同的多模态能力。**

你至少要区分下面几层：

| 关注点 | 需要确认什么 |
| --- | --- |
| 模型是否支持图片输入 | 不是所有聊天模型都支持视觉理解 |
| 是否支持 PDF 或文件输入 | 很多场景依赖具体供应商 API，而不是 Spring AI 统一层自动兜底 |
| 是否支持流式返回 | 有的模型支持，有的能力组合下不一定稳定 |
| 是否支持结构化输出 | 需要看模型能力和平台支持 |
| 成本与速率限制 | 图片输入通常比纯文本更贵，也更容易触发配额问题 |

例如 OpenAI 当前官方文档明确说明，Responses API 支持文本和图片输入；图片输入需要满足文件类型、大小和数量限制。与此同时，官方也把“图片输入”“文件输入”“图片生成”分成了不同能力维度，而不是笼统地说“多模态全都一样”。  
这就提醒我们：**工程实现时不要把“能看图”误写成“天然支持所有媒体格式和所有视觉场景”。**

## 适用场景与不适用场景

### 适合使用多模态的场景

- 截图分析：报错截图、页面截图、控制台截图、表单截图；
- 图文联合理解：根据商品图和文案生成描述；
- 票据或表格图片的初步信息提取；
- 设备、工地、门店、仓储等现场照片的辅助判断；
- 需要把视觉信息转成结构化字段，再交给后续业务流程处理。

### 不适合硬上多模态的场景

- 明明是纯文本任务，例如摘要、分类、标签提取、知识问答；
- 图片只是装饰，不包含真正决策信息；
- 图片质量极差，模糊、裁剪严重、关键信息被遮挡；
- 业务对准确率要求极高，但又没有人工复核；
- 你其实需要 OCR、版面分析或专门的文档解析服务，而不是通用视觉模型。

一句话总结：

**多模态最适合“视觉信息本身就是业务输入的一部分”的场景，而不是为了炫技强行给接口加一个上传图片按钮。**

## 一个适合小白理解的最小落地方案

建议先从下面这条链路入手：

```text
前端上传图片 + 文字说明
-> Spring Boot 接收 MultipartFile
-> 转成 Resource
-> ChatClient 通过 user(...).media(...) 发送
-> 模型返回文本说明或结构化结果
```

这条链路的优势是：

- 容易理解；
- 贴近真实业务；
- 不需要先引入复杂 Agent；
- 能快速验证多模态是否真的带来收益。

## 代码示例：用 Spring AI 分析报错截图

下面给一个偏工程化、但仍适合初学者理解的示例。重点不是演示某个特定厂商私有能力，而是说明 Spring AI 的组织方式。

### 第一步：准备依赖

依赖名称应以你当前使用版本的 Spring AI 官方文档为准。下面给出常见思路：

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
</dependencies>
```

这里需要特别注意：

- `starter` 名称可能会随 Spring AI 版本演进调整；
- 具体模型名、供应商配置项也可能变化；
- 真正写项目时，要回到你当前版本的官方文档核对。

### 第二步：编写 Service

```java
package com.llcoding.blog.ai.multimodal;

import java.io.IOException;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.stereotype.Service;
import org.springframework.util.MimeTypeUtils;
import org.springframework.web.multipart.MultipartFile;

/**
 * 多模态截图分析服务。
 * <p>
 * 该服务负责把用户问题与截图一起发送给多模态模型，
 * 用于生成适合初学者阅读的故障解释与排查建议。
 * </p>
 */
@Service
public class ScreenshotAnalysisService {

    private final ChatClient chatClient;

    /**
     * 构造多模态截图分析服务。
     *
     * @param chatClientBuilder Spring AI 提供的 ChatClient 构造器
     */
    public ScreenshotAnalysisService(ChatClient.Builder chatClientBuilder) {
        this.chatClient = chatClientBuilder.build();
    }

    /**
     * 分析用户上传的报错截图。
     *
     * @param question 用户补充说明，例如“这是启动时报错，帮我判断大致原因”
     * @param imageFile 上传的截图文件
     * @return 模型返回的分析结论
     * @throws IOException 当读取上传文件失败时抛出异常
     */
    public String analyzeErrorScreenshot(String question, MultipartFile imageFile) throws IOException {
        ByteArrayResource imageResource = new ByteArrayResource(imageFile.getBytes()) {
            @Override
            public String getFilename() {
                return imageFile.getOriginalFilename();
            }
        };

        return chatClient.prompt()
            .system("""
                你是一个面向 Java 与 Spring Boot 初学者的故障排查助手。
                你需要结合用户文字和截图内容给出解释。
                如果截图信息不足，请明确指出无法确认的部分，不要把猜测写成确定结论。
                回答要优先输出：
                1. 你从截图中看到了什么；
                2. 最可能的原因；
                3. 建议先检查哪 3 个地方。
                """)
            .user(userSpec -> userSpec
                .text(question)
                .media(MimeTypeUtils.IMAGE_PNG, imageResource))
            .call()
            .content();
    }
}
```

这段代码有几个关键点：

1. `ChatClient` 仍然是主入口，没有因为多模态就换一套完全不同的写法。
2. 用户消息里同时包含了文本和图片。
3. 系统提示词明确要求“看不清就说不确定”，这是非常重要的工程约束。

### 第三步：提供接口

```java
package com.llcoding.blog.ai.multimodal;

import java.io.IOException;

import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

/**
 * 多模态截图分析接口。
 */
@RestController
@RequestMapping("/ai/multimodal")
public class ScreenshotAnalysisController {

    private final ScreenshotAnalysisService screenshotAnalysisService;

    /**
     * 构造截图分析接口。
     *
     * @param screenshotAnalysisService 截图分析服务
     */
    public ScreenshotAnalysisController(ScreenshotAnalysisService screenshotAnalysisService) {
        this.screenshotAnalysisService = screenshotAnalysisService;
    }

    /**
     * 接收用户问题与截图，返回多模态分析结果。
     *
     * @param question 用户问题说明
     * @param image 用户上传的截图
     * @return 分析结果文本
     * @throws IOException 当读取图片失败时抛出异常
     */
    @PostMapping(value = "/analyze-screenshot", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public String analyzeScreenshot(@RequestParam("question") String question,
                                    @RequestParam("image") MultipartFile image) throws IOException {
        return screenshotAnalysisService.analyzeErrorScreenshot(question, image);
    }
}
```

这就是一个非常适合入门的最小版本：  
**前端传问题和截图，后端把图文一起交给模型。**

## 再进一步：什么时候应该返回结构化结果

如果你的场景只是“给用户解释一下截图里可能发生了什么”，直接返回文本通常就够了。

但如果后续系统还要继续处理，就更适合返回结构化结果。例如：

- 是否需要转人工；
- 问题严重等级；
- 疑似模块；
- 建议标签；
- 是否命中已知问题库。

这种场景下，可以把多模态和结构化输出结合起来：

```java
package com.llcoding.blog.ai.multimodal;

/**
 * 多模态分析结果对象。
 *
 * @param summary 问题概述
 * @param severity 严重等级
 * @param suspectedModule 疑似问题模块
 * @param needHumanSupport 是否建议转人工
 * @param uncertainty 是否存在明显不确定性
 */
public record ScreenshotTriageResult(
    String summary,
    String severity,
    String suspectedModule,
    boolean needHumanSupport,
    boolean uncertainty
) {
}
```

配合 `entity()` 使用：

```java
ScreenshotTriageResult result = chatClient.prompt()
    .system("""
        你是一个截图分诊助手。
        无法确认时请把 uncertainty 设为 true。
        """)
    .user(userSpec -> userSpec
        .text("请分析这张截图，并输出故障分诊结果")
        .media(MimeTypeUtils.IMAGE_PNG, imageResource))
    .call()
    .entity(ScreenshotTriageResult.class);
```

这样的好处是，后续业务流程就可以直接判断：

- `needHumanSupport` 是否为 `true`；
- `severity` 是否需要升级；
- `suspectedModule` 是否命中某个责任团队。

## 工程落地思路

### 1. 先把多模态当成“增强输入”，不要当成“万能判断器”

多模态的主要价值，是补足视觉信息，而不是替代所有业务规则。

更稳妥的做法是：

- 模型负责理解截图和生成候选结论；
- 程序负责权限控制、规则判断、流程编排；
- 高风险结论保留人工复核。

例如：

- 模型可以判断“截图里像是数据库连接失败”；
- 但是否自动创建高优先级事故单，应该由程序规则决定。

### 2. 对图片输入做前置校验

不要把任何上传文件都直接丢给模型。至少应检查：

- 文件类型；
- 文件大小；
- 是否为空文件；
- 是否超过接口允许数量；
- 是否为明显无效图片。

一个简单的校验思路如下：

```java
package com.llcoding.blog.ai.multimodal;

import org.springframework.stereotype.Component;
import org.springframework.web.multipart.MultipartFile;

/**
 * 多模态图片校验器。
 */
@Component
public class ImageInputValidator {

    private static final long MAX_IMAGE_SIZE = 5 * 1024 * 1024;

    /**
     * 校验上传图片是否满足最小要求。
     *
     * @param image 上传图片
     */
    public void validate(MultipartFile image) {
        if (image == null || image.isEmpty()) {
            throw new IllegalArgumentException("图片不能为空");
        }
        if (image.getSize() > MAX_IMAGE_SIZE) {
            throw new IllegalArgumentException("图片大小不能超过 5MB");
        }
        if (image.getContentType() == null || !image.getContentType().startsWith("image/")) {
            throw new IllegalArgumentException("仅支持图片类型文件");
        }
    }
}
```

这样做的价值不是“代码更长了”，而是避免把很多无效请求直接烧到模型账单里。

### 3. 模型选择要按任务，不要按流行度

有的任务需要高质量图像理解，有的任务只需要粗粒度识别。

更贴近工程现实的做法是：

- 简单截图归类：优先考虑成本和速度；
- 复杂页面分析：优先考虑视觉理解能力；
- 结构化提取：优先考虑输出稳定性；
- 图文结合解释：优先考虑整体推理能力。

不要因为某个模型“最近很火”，就把所有多模态场景全压上去。

### 4. 把不确定性显式写进结果

这是多模态场景尤其重要的一条。

因为图片经常会有这些问题：

- 文字太小；
- 屏幕反光；
- 截图不完整；
- 关键区域被裁掉；
- 图片与用户问题不匹配。

所以比起追求“每次都给出很自信的答案”，更重要的是让系统明确区分：

- 这是看到证据后的结论；
- 这是低置信度推测；
- 这是无法确认的信息。

如果你在业务里要继续消费模型结果，建议预留诸如 `uncertainty`、`confidenceLevel`、`evidenceSummary` 这类字段。

### 5. 结合日志和成本观测

多模态通常比纯文本更贵，也更慢。

因此上线前至少应记录：

- 哪个接口触发了多模态；
- 上传了几张图；
- 图片大小大概是多少；
- 使用了哪个模型；
- 调用耗时；
- 是否成功；
- 是否转入人工兜底。

这会直接影响你后面做：

- 成本治理；
- 限流；
- 超时排查；
- 失败回放。

## 常见坑

### 1. 把 OCR 问题全交给通用多模态模型

如果你的核心诉求是：

- 高精度表格识别；
- 固定版式票据抽取；
- 合同段落定位；
- 大批量文档解析；

那么多模态模型不一定是第一选择。很多时候应该优先评估：

- 专门 OCR 服务；
- 文档解析服务；
- 版面分析工具；
- RAG 或规则提取组合方案。

多模态模型适合补足“理解”和“解释”，不一定最适合承担所有精细识别任务。

### 2. 只测试清晰图片，不测试脏数据

演示时大家通常上传的是：

- 清晰；
- 完整；
- 重点明显；
- 没有遮挡；
- 内容和提问完全一致。

但真实线上更常见的是：

- 模糊图；
- 截图截了一半；
- 图片和问题对不上；
- 一次上传多张无关图片；
- 用户根本没说想解决什么问题。

如果这些情况不提前验证，上线后会非常难受。

### 3. 忽略隐私与合规风险

图片里可能包含：

- 姓名；
- 手机号；
- 工号；
- 邮箱；
- 地址；
- 财务信息；
- 内部系统界面。

所以多模态接口比纯文本接口更容易踩到敏感数据问题。至少要考虑：

- 是否需要脱敏；
- 是否允许把这类图片发到外部模型；
- 是否需要内网模型或专有部署；
- 是否要做图片留存策略控制。

### 4. 把模型输出当成最终裁决

多模态模型可以辅助判断，但不应该自动替代高风险决策。

例如：

- 医疗影像结论；
- 财务票据真实性判定；
- 安全事故责任认定；
- 合规审查最终结论。

这些都属于高风险场景，模型更适合作为“辅助分析”，而不是最终裁决者。

### 5. 以为“能传图片”就等于“所有格式都支持”

这一点一定要反复提醒。

Spring AI 的统一 API 很方便，但底层供应商能力边界依然存在。涉及下面这些内容时，都要查当前官方文档：

- 支持哪些图片格式；
- 单次请求允许多大图片；
- 是否支持多张图；
- 是否支持 PDF；
- 是否支持文件 URL、文件 ID 或直接二进制输入；
- 不同接口模式下的差异。

## 实践建议

如果你准备在 Spring Boot 项目里认真落地多模态，我建议按下面顺序推进：

1. 先挑一个图片确实有业务价值的场景，例如报错截图分析或商品图文生成。
2. 先做“图 + 文本 -> 文本解释”的最小版本，不要一上来就做复杂 Agent。
3. 补图片大小、格式、数量校验，避免无效成本。
4. 再考虑把结果结构化，接入工单分诊、标签路由或人工审核流程。
5. 最后再补成本观测、限流、失败重试和合规策略。

对 Java 团队来说，多模态最值得学的不是“模型终于能看图了”，而是：

**如何把视觉输入稳妥地接入现有 Spring Boot 分层体系，而不是把整个系统写成一个不可控的 AI 黑盒。**

## 总结

Spring AI 多模态能力的核心价值，不是让你的接口“更炫”，而是让应用在确实需要视觉信息时，能把图片也纳入理解链路。

你只要先抓住这几个关键点，就不容易走偏：

- 多模态适合视觉信息本身影响结论的场景；
- Spring AI 可以通过 `ChatClient` 的 `media(...)` 能力自然接入图片；
- 统一 API 不代表所有模型都支持相同的多模态边界；
- 多模态要比纯文本更重视成本、延迟、图片质量和合规问题；
- 先把“看懂图片”做稳，再考虑结构化输出、工具调用和更复杂流程。

如果你已经写过文本版 `ChatClient` 示例，那么下一步非常值得补上的能力之一，就是多模态。它会让你的 Java AI 应用更接近真实业务，而不是只停留在“能聊天”的阶段。

## 参考资料

- [Spring AI Reference: Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI Reference: Chat Model API](https://docs.spring.io/spring-ai/reference/api/chatmodel.html)
- [Spring AI Reference: API Overview](https://docs.spring.io/spring-ai/reference/2.0/api/index.html)
- [Spring AI API: ChatClient.PromptUserSpec](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/chat/client/ChatClient.PromptUserSpec.html)
- [Spring AI API: Media](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/content/Media.html)
- [OpenAI Docs: Images and vision](https://platform.openai.com/docs/guides/images-vision)
- [OpenAI API Reference: Responses](https://platform.openai.com/docs/api-reference/responses/create?api-mode=responses)
