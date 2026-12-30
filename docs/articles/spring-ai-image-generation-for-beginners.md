---
title: Spring AI 图像生成入门：让 Java / Spring Boot 应用先稳定出图，再谈多模态工作流
description: 面向有 Java 和 Spring Boot 基础、但 AI 经验较少的读者，系统讲清 Spring AI ImageModel 的核心概念、适用边界、工程接入方式、代码示例、常见坑和实践建议。
date: 2026-07-09
tags:
  - Spring AI
  - Image Generation
  - OpenAI
  - Java
  - Spring Boot
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L1-入门
articleType: guide
---

# Spring AI 图像生成入门：让 Java / Spring Boot 应用先稳定出图，再谈多模态工作流

很多 Java 团队第一次接触 AI 图像能力时，容易把重点放在“模型会不会画图”上。  
但真正进入工程落地后，更关键的问题通常是：

- 业务到底需不需要“生成图片”，还是只是“理解图片”
- 图片结果要不要落库、落对象存储、走审核、走重试
- 失败后怎么重试，避免同一请求重复扣费
- 输出是拿 URL 还是 Base64
- 后续如果从单次出图走向可编辑、多轮交互式出图，代码结构要不要重写

对 Java / Spring Boot 项目来说，Spring AI 的价值不只是“帮你调一下模型接口”，而是把图像生成能力整理成一套更符合 Spring 开发习惯的抽象，让你能先把链路搭稳，再决定是否继续往多模态工作流演进。

本文基于 **Spring AI 2.0.0 官方参考文档** 和 **OpenAI 官方图像生成文档**，截至 **2026-07-09** 讲清下面几件事：

- Spring AI 的 `ImageModel` 到底解决了什么问题
- 图像生成和多模态理解、聊天接口有什么关系
- 什么场景适合先上图像生成，什么场景不适合
- Java / Spring Boot 项目里应该怎么接入
- 代码和配置怎么写更贴近真实工程
- 常见坑、成本点和治理建议是什么

## 背景与问题

很多团队做图像生成功能时，第一版实现往往是这样的：

1. 前端传一个提示词
2. 后端直接调用模型
3. 返回图片地址
4. 结束

这个 Demo 没问题，但真实业务通常不会停在这里。常见链路更像这样：

1. 用户输入提示词，或者上传参考图
2. 服务端补全风格、尺寸、质量、业务标签等参数
3. 调用图像生成模型
4. 获取 URL 或 Base64 结果
5. 落对象存储、数据库和审计日志
6. 必要时进入内容安全审核、人工复核或异步后处理

这时问题就来了：

- 出图参数应该散落在 Controller 里，还是集中在接入层
- 业务代码是否要直接绑定某一家模型供应商
- 图片是同步返回，还是只返回任务状态
- 同一个提示词重复提交时，如何避免重复生成和重复计费
- 以后如果改成“先对话，再生成，再编辑”，现有接口还能不能复用

Spring AI 在这里的核心价值，是把“图像生成”先抽象成标准模型调用，再允许你按需下沉到供应商专属选项。

## 先把核心概念讲明白

### 1. 图像生成不等于多模态聊天

很多新手会把“支持图片的模型”理解成同一类能力，其实至少要分清三件事：

- 图像生成：输入提示词或参考图，输出新图片
- 图像理解：输入图片，输出文字描述、识别结果或推理结论
- 多轮图像工作流：在会话里一边对话，一边生成或编辑图片

如果你的场景只是“根据提示词生成营销配图、封面图、海报草稿”，本质上更接近单次图像生成，不一定要一上来就做复杂的会话式多模态系统。

### 2. `ImageModel` 是什么

Spring AI 官方文档里，图像生成的统一抽象是 `ImageModel`。  
它的目标很直接：

- 业务层依赖统一接口
- 底层可以切换不同图像模型实现
- 输入通过 `ImagePrompt` 封装
- 输出通过 `ImageResponse` 统一承接

这和 Spring 里常见的“面向接口编程”思路一致。你不应该让业务代码到处散落某家供应商 SDK 的细节，而应该先围绕抽象能力组织服务。

### 3. `ImagePrompt` 和 `ImageResponse` 分别管什么

从 Spring AI 官方 API 设计来看：

- `ImagePrompt` 负责封装输入消息和可选的图像参数
- `ImageResponse` 负责封装模型返回结果

这意味着你传给模型的不只是一个字符串提示词，还会包含：

- 正向提示词
- 尺寸、质量、张数等参数
- 可能的供应商专属选项

所以工程上不要把图像生成理解成“传个 prompt 字符串就完了”。真正需要治理的是“提示词 + 参数 + 结果处理”这一整段链路。

### 4. 统一抽象和供应商专属能力要分层

Spring AI 官方文档明确支持两层思路：

- 业务层优先依赖通用 `ImageModel`
- 需要时再通过 `OpenAiImageOptions` 之类的对象覆盖供应商专属参数

这很重要，因为真实项目里常常会经历三个阶段：

1. 先跑通一个最小可用出图链路
2. 再逐步加尺寸、质量、返回格式、用户标识等控制项
3. 最后才考虑更复杂的编辑、对话式生成或多模型切换

## 适用场景与不适用场景

## 适合优先落地的场景

### 1. 后台批量生成封面图、配图、活动图草稿

这类需求的特点是：

- 图片主要是辅助内容，不是高精度设计终稿
- 可以接受“先出草稿，再人工选图”
- 结果通常需要落到 CMS、对象存储或素材库

这种场景很适合先从 Spring Boot 服务端接 `ImageModel`，把“提示词生成图片”做成一个标准能力。

### 2. 企业内部工具型场景

例如：

- 运营活动海报草稿
- 培训课件插图
- 文章头图
- 商品文案配图初稿

这些场景的共同点是：  
先把出图链路做稳定，比一开始追求极致视觉效果更重要。

### 3. 作为更大工作流中的一个步骤

例如：

1. LLM 先生成营销文案
2. 再由图像模型生成配图
3. 最后统一进入发布审核

这时图像生成更像“工作流中的一个节点”，不是一个孤立 Demo。

## 不适合一上来就这样做的场景

### 1. 你真正需要的是图片理解，不是图片生成

如果需求是：

- 识别发票
- 看图问答
- 检测图片内容
- 识别上传图片中的问题

那本质上更接近视觉理解或多模态推理，而不是图像生成。此时不应该先去搭 `ImageModel` 出图链路。

### 2. 你需要强交互式的“边聊边改图”

OpenAI 官方图像生成文档区分了两类接口：

- 单张或少量直接生成、编辑图片，可优先用 Image API
- 如果要做会话式、可编辑的图像体验，可考虑 Responses API

所以如果你真正想做的是“用户连续几轮对话，逐步修改图片”，那么只用最简单的图像生成接口，后面很可能还要重构。

### 3. 你需要严格可控的品牌设计成品

如果业务要求是：

- 品牌规范极严格
- 必须完全遵守固定视觉模板
- 需要 PSD/可编辑设计稿级别交付

那么模型生成图更适合做草稿、灵感和初版，而不是直接替代专业设计流程。

## 工程落地思路

对 Java / Spring Boot 新手，建议按下面顺序落地，而不是一开始就做复杂多模态平台。

### 1. 先跑通“提示词 -> 出图结果”单链路

第一阶段先验证四件事：

1. API Key 和模型配置是否正确
2. 是否能稳定返回图片结果
3. 返回结果到底是 URL 还是 Base64
4. 失败时日志、重试和错误暴露是否清楚

如果这一步都还不稳定，就不要急着继续叠审核、工作流、队列和素材管理。

### 2. 业务层依赖 `ImageModel`

建议把出图逻辑放进独立服务，例如 `ArticleCoverImageService`、`PosterGenerationService`。  
服务层依赖 `ImageModel`，而不是让 Controller 直接持有供应商实现。

这样做的好处是：

- 更符合 Spring Boot 分层习惯
- 便于后续集中处理日志、审计和重试
- 便于以后切换模型或调整参数

### 3. 把供应商参数集中到接入层

比如：

- 使用哪个模型
- 返回格式用 URL 还是 Base64
- 图片尺寸和质量怎么设
- `user` 字段如何透传最终用户标识

这些都更适合集中写在配置或接入层服务里，不要散落在多个业务接口中。

### 4. 尽早决定“同步出图”还是“异步任务”

如果只是简单后台工具，单次生成一张图，同步接口通常够用。  
但如果你已经预期会出现下面这些情况，就要尽早考虑异步化：

- 一次生成多张图
- 单次请求图像较大、质量较高
- 需要先入队，再回调或轮询查询结果
- 生成后还要继续做审核、水印、存储或缩略图处理

### 5. 结果不要只返回给前端，还要考虑资产沉淀

真实工程里，图片生成结果往往不是“返回一下就结束”，而是还要考虑：

- 是否存对象存储
- 是否记录生成参数
- 是否记录模型和质量配置
- 是否保留业务单据号、文章 ID、用户 ID 等关联信息

否则后面很难排查“为什么这张图生成成这样”。

## 代码与配置示例

下面给一个贴近 Spring Boot 的最小示例，重点是说明结构，不是追求功能最全。

### 1. Maven 依赖

截至 **2026-07-09**，Spring AI 官方 OpenAI 图像生成文档展示的主流接入方式，是引入 OpenAI 的 Spring AI Starter：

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

### 2. `application.yml` 配置示例

Spring AI 官方文档显示，图像模型可以通过 `spring.ai.openai.image.*` 前缀配置；同时，图像模型启用开关已经提升到 `spring.ai.model.image`。

```yaml
spring:
  ai:
    model:
      image: openai
    openai:
      api-key: ${OPENAI_API_KEY}
      image:
        model: gpt-image-1-mini
        response_format: b64_json
        n: 1
```

这里有几个要点要注意：

- Spring AI 当前官方文档里，`spring.ai.openai.image.model` 的默认值显示为 `ImageModel.GPT_IMAGE_1_MINI.toString()`
- `response_format` 可选 `URL` 或 `b64_json`
- 文档中仍保留了不少 `dall-e-*` 相关参数说明，说明 Spring AI 这一层兼容了较长一段 OpenAI 图像模型演进历史

所以你在项目里真正落地时，要先确认自己当前使用的 **Spring AI 版本**、**OpenAI 账户能力** 和 **目标模型** 是否一致，不要机械复制旧教程配置。

### 3. 基于 `ImageModel` 的服务实现

```java
package com.llcoding.blog.ai.image;

import org.springframework.ai.image.ImageModel;
import org.springframework.ai.image.ImagePrompt;
import org.springframework.ai.image.ImageResponse;
import org.springframework.ai.openai.OpenAiImageOptions;
import org.springframework.stereotype.Service;

/**
 * 文章配图生成服务。
 * <p>
 * 负责承接业务层的配图生成请求，并通过 Spring AI 的统一图像模型接口完成出图。
 * 服务层优先依赖 ImageModel 抽象，避免业务代码直接绑定具体供应商实现，
 * 便于后续统一治理模型参数、日志审计和存储策略。
 * </p>
 */
@Service
public class ArticleCoverImageService {

    private final ImageModel imageModel;

    public ArticleCoverImageService(ImageModel imageModel) {
        this.imageModel = imageModel;
    }

    /**
     * 生成文章封面图。
     *
     * @param title 文章标题，用于帮助模型理解主题
     * @param summary 文章摘要，用于补充画面意图
     * @return 图片生成响应，交由上层决定如何提取 URL 或 Base64 并落库
     */
    public ImageResponse generateCover(String title, String summary) {
        String promptText = """
                请生成一张技术博客封面图。
                主题：%s
                摘要：%s
                风格要求：简洁、现代、偏技术感，不要在图片中渲染可读中文大段文字。
                画面要求：适合作为 Java / AI 技术文章头图，突出工程化、开发者、智能应用等元素。
                """.formatted(title, summary);

        OpenAiImageOptions options = OpenAiImageOptions.builder()
                .model("gpt-image-1-mini")
                .width(1024)
                .height(1024)
                .N(1)
                .responseFormat("b64_json")
                .user("blog-cover-generator")
                .build();

        // MAIN: 业务层只组织与业务相关的提示词，具体模型参数集中在统一 options 中管理。
        ImagePrompt imagePrompt = new ImagePrompt(promptText, options);
        return this.imageModel.call(imagePrompt);
    }
}
```

这个写法的重点不是“代码更长”，而是职责更清楚：

- 业务层负责组织业务语义
- `ImageModel` 负责统一调用抽象
- `OpenAiImageOptions` 负责承接 OpenAI 专属参数

### 4. 一个更贴近真实项目的控制器示例

```java
package com.llcoding.blog.ai.image;

import org.springframework.ai.image.ImageGeneration;
import org.springframework.ai.image.ImageResponse;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * 图像生成接口控制器。
 * <p>
 * 负责接收前端传入的出图请求，并将结果转换为前端更容易消费的响应结构。
 * 示例聚焦链路组织方式，真实项目中通常还需要补充鉴权、限流、审计和幂等控制。
 * </p>
 */
@RestController
@RequestMapping("/api/ai/images")
public class ImageGenerationController {

    private final ArticleCoverImageService articleCoverImageService;

    public ImageGenerationController(ArticleCoverImageService articleCoverImageService) {
        this.articleCoverImageService = articleCoverImageService;
    }

    /**
     * 生成文章封面图。
     *
     * @param request 出图请求
     * @return 生成后的 Base64 图片结果列表
     */
    @PostMapping("/cover")
    public List<String> generateCover(@RequestBody GenerateCoverRequest request) {
        ImageResponse imageResponse = this.articleCoverImageService.generateCover(
                request.title(),
                request.summary()
        );

        // MAIN: 这里示例选择直接返回 Base64 结果，真实项目中更常见的做法是先转存对象存储，再返回文件地址。
        return imageResponse.getResults().stream()
                .map(ImageGeneration::getOutput)
                .toList();
    }

    /**
     * 文章封面图生成请求。
     *
     * @param title 文章标题
     * @param summary 文章摘要
     */
    public record GenerateCoverRequest(String title, String summary) {
    }
}
```

### 5. 什么情况下应该优先返回 URL，而不是直接回 Base64

如果你的图片只是偶尔后台生成一张小图，直接返回 Base64 还可以接受。  
但如果进入生产场景，更常见的建议是：

1. 服务端拿到生成结果
2. 转存到对象存储
3. 数据库记录文件地址、模型、尺寸、任务号
4. 前端只拿可访问地址和状态信息

原因很简单：

- Base64 响应更大
- 不利于缓存和 CDN
- 审计、复用、下载都不方便

## 常见坑

## 1. 把图像生成和聊天能力混为一谈

OpenAI 官方文档已经明确区分：

- 单次生成、编辑图片，可以优先考虑 Image API
- 会话式、可编辑图像体验，可以考虑 Responses API

所以如果你只是做后台出图，就不要一上来把整套系统做成复杂对话工作流。

## 2. 直接把供应商参数散落到多个接口里

今天一个接口写 `1024x1024`，明天另一个接口写 `1536x1024`，再过几天第三个接口改成别的模型。  
最后你会发现：

- 参数难统一
- 成本难控制
- 效果难复盘

更合理的做法是把模型和图片参数集中治理。

## 3. 不做幂等和审计

图像生成比普通文本接口更容易出现“用户多点一次就多扣一次费”的问题。  
至少要尽早考虑：

- 同一业务单据是否允许重复生成
- 是否需要请求去重键
- 是否要记录 prompt、模型、质量、尺寸、生成时间

## 4. 把生成图直接当正式生产素材

模型生成图很适合做：

- 草图
- 配图
- 活动初版
- 文章头图

但如果业务要求非常严格，就要把它定位成“初稿能力”，而不是无人工复核的最终产物。

## 5. 忽略账户能力和模型差异

OpenAI 官方图像生成文档截至 **2026-07-09** 展示了 `gpt-image-2`、`gpt-image-1.5`、`gpt-image-1`、`gpt-image-1-mini` 等模型线索；  
而 Spring AI 当前文档中的默认值显示为 `gpt-image-1-mini`。  

这说明两个事实：

- 平台能力在持续演进
- Spring AI 抽象层和底层平台能力不一定总是同步以“最新型号默认值”呈现

所以你写文章、做项目或评估成本时，都要明确版本和日期，不要把“当前文档截图”写成永远不变的结论。

## 实践建议

### 1. 第一阶段先做“稳定单图生成”

先跑通：

1. 业务请求入参
2. 图像生成
3. 结果落存储
4. 生成记录可查询

这比一开始就堆会话、多轮编辑、审核编排更重要。

### 2. 把图片生成当成可治理的基础能力

建议最少保留这些字段：

- 业务类型
- 业务主键
- 提示词正文
- 模型名称
- 图片尺寸
- 返回格式
- 生成结果地址
- 生成状态
- 创建时间

这样后面做成本分析、失败排查和素材复用才有基础。

### 3. 同步接口只适合轻量场景

如果未来会有：

- 高质量大图
- 一次多张
- 生成后继续处理

就尽早切异步任务，不要让用户一直卡在 HTTP 请求里等结果。

### 4. 业务层保持供应商中立，接入层保留专属能力

这几乎是 Spring AI 接入里最值得保留的工程习惯：

- 业务接口尽量只依赖 `ImageModel`
- 真正供应商差异化参数，集中在一层处理

这样后续你想切模型、切账号、切调用策略，改动面会小很多。

### 5. 对“最新模型”“最新价格”始终带日期意识

图像模型、价格和接口能力变化很快。  
像 OpenAI 官方图像文档里，价格、模型代际和建议接口都可能随时间调整。  
所以正式落地前，建议至少在需求评审或技术方案里写清：

- 参考日期
- 参考文档链接
- 当前采用的模型和参数

## 总结

Spring AI 图像生成的核心价值，不是“帮你做一个会出图的 Demo”，而是把图像能力用 Spring 风格接进正式工程，让你能清楚地分层、治理和演进。

对于刚入门 AI 工程的 Java / Spring Boot 开发者，可以先记住这条顺序：

1. 先区分“图像生成”和“图像理解”
2. 先跑通 `ImageModel` 的单次出图链路
3. 业务层优先依赖统一抽象
4. 供应商参数集中治理
5. 再根据需求决定是否升级到会话式、多轮编辑式图像工作流

一句话总结：

> 对大多数 Java 团队来说，图像生成真正难的不是“让模型画出来”，而是“让出图链路稳定、可治理、可复盘”。 

## 参考资料

- [Spring AI 官方文档：Image Model API](https://docs.spring.io/spring-ai/reference/api/imageclient.html)
- [Spring AI 官方文档：OpenAI Image Generation](https://docs.spring.io/spring-ai/reference/api/image/openai-image.html)
- [Spring AI 官方文档：Upgrade Notes](https://docs.spring.io/spring-ai/reference/upgrade-notes.html)
- [OpenAI 官方文档：Image generation guide](https://developers.openai.com/api/docs/guides/image-generation)
- [OpenAI 官方文档：GPT Image 1 model](https://developers.openai.com/api/docs/models/gpt-image-1)
