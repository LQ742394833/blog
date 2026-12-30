---
title: Spring AI 语音合成入门：让 Java / Spring Boot 应用先把文本稳定说出来，再谈语音助手
description: 面向有 Java / Spring Boot 基础但 AI 经验较少的读者，系统讲清 Spring AI + OpenAI Text-to-Speech 的定位、核心概念、适用边界、工程落地方式与常见误区。
date: 2026-07-13
tags:
  - Spring AI
  - Text-to-Speech
  - OpenAI
  - Spring Boot
  - 语音合成
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L1-入门
articleType: guide
---

# Spring AI 语音合成入门：让 Java / Spring Boot 应用先把文本稳定说出来，再谈语音助手

很多 Java 团队第一次做语音能力时，脑子里想到的往往是“做一个能说能听的 AI 助手”。  
但真正落地时，最容易先做成、也最容易产生业务价值的，通常不是全双工语音 Agent，而是更基础的一步：

> 把已经生成好的文本，稳定地转换成可播放、可下载、可缓存、可审计的语音文件。

这一步就是 **TTS（Text-to-Speech，文本转语音）**。

如果你已经有 Spring Boot 基础，但对 AI 语音链路还不熟，这篇文章重点帮你搞清楚：

1. TTS 到底解决什么问题，和“语音助手”“实时通话”有什么边界。
2. Spring AI 在这条链路里扮演什么角色。
3. 什么场景适合先做 TTS，什么场景不适合。
4. 如何用 Spring Boot + Spring AI 落一个可维护的最小实现。
5. 生产环境里最容易踩的坑是什么。

## 背景与问题

先看一个很常见的业务需求：

- 文章详情页增加“朗读本文”
- 知识库回答页增加“语音播报”
- 老年人或驾驶场景提供“听内容”能力
- 客服或外呼系统生成固定话术语音

很多团队会下意识把它想成“我要接入一个完整语音 AI”。  
但这类需求的核心，其实并不是“实时多轮对话”，而是：

- 已有文本怎样稳定转成语音
- 输出音频怎么保存、复用和分发
- 成本和时延怎么控制
- 如何避免每次播放都重新调用模型

如果一上来就按“实时语音助手”设计，通常会过早引入：

- WebRTC 或 WebSocket 长连接
- 语音输入、转写、工具调用、状态管理
- 实时中断、打断恢复、音频帧处理

这对刚入门的 Java 团队来说，复杂度往往过高。

所以更稳的路径通常是：

1. 先把 **文本转语音** 跑通。
2. 再考虑是否需要 **实时音频流式输出**。
3. 最后才决定要不要升级为 **语音 Agent**。

## 先把核心概念讲清楚

## 1. TTS 是“把已有文本说出来”，不是“边听边聊”

TTS 的输入是文本，输出是音频。  
它很适合下面这类场景：

- 文章朗读
- 回答播报
- 固定文案播报
- 无障碍辅助

它不直接解决这些问题：

- 用户说一句，系统立刻听懂并回复
- 低延迟语音打断
- 一边听用户说话一边调用工具
- 持续会话状态管理

如果你的目标是“电话机器人”“语音客服”“实时语音助理”，那通常已经不只是 TTS，而是 **语音输入 + 推理 + 语音输出** 的完整链路。

## 2. Spring AI 提供的是统一模型接口，不是整套语音产品逻辑

根据 Spring AI 当前稳定版文档，TTS 统一抽象已经是：

- `TextToSpeechModel`
- `StreamingTextToSpeechModel`
- `TextToSpeechPrompt`
- `TextToSpeechResponse`

这意味着你在业务代码里，优先面向“通用 TTS 接口”开发，而不是把代码直接绑死在某一家 SDK 的具体调用细节上。

这对 Java 项目很重要，因为你真正想稳定下来的通常是：

- Service 层的调用方式
- 音频落盘或上传对象存储的流程
- 缓存与审计逻辑
- 对外暴露的下载接口

而不是“每次换一个模型，就重写一遍业务层”。

## 3. 同步 TTS 和流式 TTS 是两类工程问题

Spring AI 文档说明，`TextToSpeechModel` 和 `StreamingTextToSpeechModel` 都已纳入统一接口；OpenAI Speech API 也支持实时流式返回音频。

你可以先把两类需求分开理解：

| 方式 | 更适合什么 | 主要特点 |
| --- | --- | --- |
| 同步生成音频文件 | 文章朗读、知识卡片播报、固定结果下载 | 简单、稳定、便于缓存 |
| 流式生成音频 | 边生成边播报、对首包时延更敏感的页面 | 更快听到声音，但前端和音频处理更复杂 |

对大多数 Spring Boot 初学项目，**先做同步生成** 往往更稳。

## 4. TTS 不等于 Realtime 语音会话

OpenAI 的音频文档把常见语音任务分得很清楚：

- Speech to text：把语音转成文字
- Text to speech：把文字转成语音
- Speech to speech：听、推理、再说出来

所以如果你的业务只是“把回答播报给用户”，不要一上来就引入 Realtime 会话。  
先把“文本生成完成后，再转一段音频”这个链路做稳，复杂度会低很多。

## 截至 2026-07-13，需要特别注意的几个事实

这部分信息比较容易变化，所以我只写到当前能从官方资料确认的内容：

1. Spring AI 稳定版参考文档已经提供了通用 TTS 接口，并为 OpenAI 提供了 `spring-ai-starter-model-openai` 方式的自动配置。
2. Spring AI OpenAI Speech 文档当前默认模型写的是 `gpt-4o-mini-tts`，并说明还可配置 `gpt-4o-tts`、`tts-1`、`tts-1-hd`。
3. OpenAI 当前 TTS 指南把 `gpt-4o-mini-tts` 作为主推模型，支持通过 `instructions` 控制语气、口吻、语速风格等。
4. OpenAI 当前模型页同时给出了别名 `gpt-4o-mini-tts` 和快照 `gpt-4o-mini-tts-2025-12-15`。如果你希望线上行为更稳定，建议优先考虑固定快照名，而不是永远依赖别名。
5. OpenAI TTS 指南和 Java API 参考页展示的内置 voice 数量、Spring AI 属性表中展示的 voice 列表并不完全一致，说明这部分能力在不同文档页面之间存在更新时差。实际可用 voice，请以调用当日官方文档和接口表现为准。

这也是为什么语音相关文章不能只靠记忆写。

## 适用场景与不适用场景

## 适合优先做 TTS 的场景

### 1. 你已经有文本结果，只缺“播报能力”

例如：

- LLM 已经给出知识问答结果
- CMS 已经有文章正文
- 报表系统已经有结论摘要

这时 TTS 的价值非常直接：让文字内容多一个“听”的出口。

### 2. 你需要无障碍或弱视觉支持

这类需求不一定追求复杂推理，而更看重：

- 内容能否稳定播报
- 声音是否自然
- 是否支持下载与重复播放

### 3. 你希望把生成结果做成可缓存资源

例如文章朗读、通知播报、固定 FAQ 语音。  
这些内容一旦生成完成，完全可以：

- 保存到本地文件系统
- 上传到 OSS / S3 / MinIO
- 通过 CDN 分发

这样就不需要用户每次点击播放都重新调用模型。

## 不适合只靠 TTS 解决的场景

### 1. 低延迟实时语音对话

如果你的目标是：

- 用户一边说，系统一边听
- 系统需要低延迟直接回话
- 需要语音中断、继续说、状态保持

那么重点已经不是 TTS，而是 Realtime 语音架构。

### 2. 需要强交互的语音 Agent

例如：

- 语音下单
- 工单办理
- 语音问数
- 语音控制外部系统

这类系统除了“说出来”，还要处理：

- 语音输入
- 工具调用
- 会话状态
- 审计与权限

TTS 只是其中一个输出环节。

### 3. 超长文本一次性整段直出

OpenAI Java API 参考当前写明 `input` 最大长度为 4096 字符；模型页又给出 `gpt-4o-mini-tts` 最大输入 2000 tokens。  
这说明长文本不能想当然地一把塞进去，尤其是中文长文章场景，更稳妥的做法通常是：

- 按段落切分
- 分片生成
- 再按顺序拼接音频或前端顺序播放

## 工程落地思路

对 Java / Spring Boot 项目，我更建议按下面四层来做：

```text
Controller
-> Application Service（表达业务语义）
-> TTS Gateway / Model Service（只关心语音生成）
-> 存储层（本地文件 / 对象存储 / CDN）
```

这里最关键的原则是：

> 不要让每个业务模块都自己直接生成语音文件。

否则后面你一旦想统一处理：

- voice 选择
- 语速控制
- 文件命名
- 缓存命中
- 上传对象存储
- 调用日志
- 成本统计

就会发现代码散得到处都是。

## 一个适合初学者的最小实现

下面这个示例聚焦于“把文本生成 MP3 并返回下载地址”。

## 1. Maven 依赖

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

如果项目已经统一用 Spring AI BOM，请继续按项目现有方式管理版本。  
这里不手写死版本号，避免文章发布日期之后造成误导。

## 2. application.yml 配置示例

```yaml
spring:
  ai:
    model:
      audio:
        speech: openai
    openai:
      api-key: ${OPENAI_API_KEY}
      audio:
        speech:
          # MAIN: 如果你希望线上行为更稳定，建议优先评估快照名。
          model: gpt-4o-mini-tts-2025-12-15
          voice: alloy
          response-format: mp3
          speed: 1.0
```

这里有三点需要先想清楚：

1. `model` 是不是要用别名，还是固定快照。
2. `response-format` 是直接产出 `mp3`，还是为了前端播放器或后处理改成 `wav` / `pcm`。
3. `speed` 是不是允许业务侧动态传入。

对首版项目，我更建议：

- 先统一固定一种 `voice`
- 先固定 `mp3`
- `speed` 先只允许少量可选值

不要一开始就把所有可选能力放给前端。

## 3. 语音生成服务

```java
package com.llcoding.blog.ai.tts;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.util.UUID;
import org.springframework.ai.audio.tts.TextToSpeechModel;
import org.springframework.ai.audio.tts.TextToSpeechPrompt;
import org.springframework.ai.audio.tts.TextToSpeechResponse;
import org.springframework.ai.openai.OpenAiAudioSpeechOptions;
import org.springframework.ai.openai.api.OpenAiAudioApi;
import org.springframework.stereotype.Service;
import org.springframework.util.Assert;

/**
 * 文本转语音应用服务。
 * <p>
 * 负责把业务文本转换成音频文件，并落到本地目录。
 * 这里故意保持实现简单，便于初学者先看清楚 TTS 的最小链路。
 * </p>
 */
@Service
public class ArticleSpeechService {

    private final TextToSpeechModel textToSpeechModel;

    public ArticleSpeechService(TextToSpeechModel textToSpeechModel) {
        this.textToSpeechModel = textToSpeechModel;
    }

    /**
     * 生成文章朗读音频。
     *
     * @param articleId 文章 ID
     * @param articleTitle 文章标题
     * @param articleContent 文章正文或摘要
     * @return 生成后的音频文件路径
     * @throws IOException 文件写入失败时抛出异常
     */
    public Path generateArticleSpeech(Long articleId, String articleTitle, String articleContent) throws IOException {
        Assert.notNull(articleId, "articleId 不能为空");
        Assert.hasText(articleTitle, "articleTitle 不能为空");
        Assert.hasText(articleContent, "articleContent 不能为空");

        // MAIN: 首版不要把整篇超长文章无脑丢给 TTS。
        // 这里示例只生成摘要式播报，真实项目里更推荐按段切分后逐段生成。
        String narrationText = """
            下面开始朗读文章：《%s》。
            %s
            """.formatted(articleTitle, articleContent);

        OpenAiAudioSpeechOptions speechOptions = OpenAiAudioSpeechOptions.builder()
            .model("gpt-4o-mini-tts-2025-12-15")
            .voice(OpenAiAudioApi.SpeechRequest.Voice.ALLOY)
            .responseFormat(OpenAiAudioApi.SpeechRequest.AudioResponseFormat.MP3)
            .speed(1.0)
            .build();

        TextToSpeechPrompt prompt = new TextToSpeechPrompt(narrationText, speechOptions);
        TextToSpeechResponse response = textToSpeechModel.call(prompt);
        byte[] audioBytes = response.getResult().getOutput();

        Path outputDir = Path.of("data", "audio", LocalDate.now().toString());
        Files.createDirectories(outputDir);

        Path outputFile = outputDir.resolve(articleId + "-" + UUID.randomUUID() + ".mp3");
        Files.write(outputFile, audioBytes);
        return outputFile;
    }
}
```

这个示例最关键的价值，不是“能不能生成声音”，而是让你先看清四个边界：

1. 业务层传入的是“文章内容”，不是某家 SDK 的底层请求对象。
2. TTS 参数收敛在一个地方，便于统一治理。
3. 输出是明确的文件路径，后面好接对象存储。
4. 长文本问题没有被假装忽略，而是明确提示要分段。

## 4. 暴露一个下载接口

```java
package com.llcoding.blog.ai.tts;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/**
 * 文章朗读控制器。
 */
@RestController
public class ArticleSpeechController {

    private final ArticleSpeechService articleSpeechService;

    public ArticleSpeechController(ArticleSpeechService articleSpeechService) {
        this.articleSpeechService = articleSpeechService;
    }

    /**
     * 生成文章朗读音频并直接返回文件。
     *
     * @param request 请求参数
     * @return MP3 文件响应
     * @throws IOException 语音生成或文件读取失败时抛出异常
     */
    @PostMapping("/api/articles/speech")
    public ResponseEntity<Resource> generate(@RequestBody GenerateArticleSpeechRequest request) throws IOException {
        Path audioFile = articleSpeechService.generateArticleSpeech(
            request.articleId(),
            request.articleTitle(),
            request.articleContent()
        );

        Resource resource = new FileSystemResource(audioFile);
        return ResponseEntity.ok()
            .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"" + audioFile.getFileName() + "\"")
            .contentLength(Files.size(audioFile))
            .contentType(MediaType.parseMediaType("audio/mpeg"))
            .body(resource);
    }

    /**
     * 生成文章朗读请求。
     *
     * @param articleId 文章 ID
     * @param articleTitle 文章标题
     * @param articleContent 需要播报的文本内容
     */
    public record GenerateArticleSpeechRequest(
        Long articleId,
        String articleTitle,
        String articleContent
    ) {
    }
}
```

真实项目里，我通常不建议每次都直接同步返回二进制，而会进一步演进成：

1. 先生成任务
2. 异步产出音频
3. 上传对象存储
4. 返回可访问 URL

但对入门阶段来说，先把同步链路跑通更容易理解。

## 5. 如果你需要更快首包，可以再看流式 TTS

Spring AI 文档明确提到 `OpenAiAudioSpeechModel` 同时实现了流式能力，能够返回 `Flux<TextToSpeechResponse>`，也可以直接流出音频字节。

这更适合：

- 边生成边播报
- 用户愿意先听到开头，不必等整段文件生成完

但要注意，流式 TTS 的难点往往不在“模型会不会调”，而在：

- 前端播放器如何连续吃流
- 服务端如何处理中途取消
- 音频 chunk 如何拼接或转发
- 失败时前端怎么恢复

所以对初学者的建议还是那句：**先做同步，再做流式。**

## 常见坑

## 1. 把 TTS 当成完整语音助手方案

TTS 只能解决“说出来”。  
如果你的问题本质是“实时听懂并交互”，那就不能只盯着 TTS。

## 2. 长文本不切分，直接整篇发送

这会同时踩中三个问题：

- 输入长度限制
- 单次调用成本升高
- 某一段失败后整篇重做

更稳的做法通常是：

- 按段落切分
- 每段独立生成
- 保存段级元数据
- 支持断点重试

## 3. 每次播放都重新生成音频

如果是文章朗读、通知播报、FAQ 播报这类内容稳定的场景，重复生成通常是在白白烧钱。

更合理的方式是：

- 对“文本内容 + voice + speed + model”生成缓存键
- 命中缓存就直接返回已有音频
- 文本变更后再重新生成

## 4. 把 voice 选择权完全开放给前端

这会带来两个问题：

- 成本和风格失控
- 历史资源不可复用

更务实的做法是只给前端很少几个选项，甚至首版只固定一个 voice。

## 5. 忽略“这是 AI 生成语音”的披露要求

OpenAI TTS 指南当前明确要求：终端用户应被清楚告知，他们听到的是 AI 生成语音，而不是真人声音。

这类要求不要只看成“法务问题”，它会直接影响产品文案、播放器提示和业务合规设计。

## 6. 只看模型能不能生成，不看音频落地链路

很多 Demo 到这一步就停了，但真正上线时你还要想：

- 文件存哪里
- 保留多久
- 是否走 CDN
- 是否允许下载
- 是否需要审计
- 是否需要内容审核

AI 能生成声音，不代表你的系统已经具备“可运营的语音能力”。

## 实践建议

如果你是 Java / Spring Boot 初学者，我建议按下面顺序推进：

1. 先做“回答结果播报”或“文章摘要播报”，不要一开始做完整语音助手。
2. 先使用 Spring AI 的通用 `TextToSpeechModel` 接口，保持业务层稳定。
3. 首版固定 `voice`、`response-format` 和少量 `speed` 选项，不要过度开放。
4. 对长文本按段落切分，做段级缓存，不要整篇一次性生成。
5. 如果业务需要稳定回放效果，优先评估固定模型快照名。
6. 只有在首包时延真的成为问题时，再升级到流式 TTS。

## 总结

对大多数 Java 团队来说，TTS 真正值得做的，不是“看起来很炫”，而是它能把已经存在的文本能力，变成可播放、可下载、可缓存的语音能力。

你可以先记住一句话：

> **TTS 适合解决“把文本稳定说出来”，Realtime 语音更适合解决“边听边聊边执行”。**

如果你当前的 Spring Boot 项目已经有：

- AI 问答结果
- 文章内容
- 摘要输出
- 固定播报文案

那么 `Spring AI + Text-to-Speech` 往往是非常适合入门、也很容易做出业务价值的一步。

## 参考资料

- [Spring AI Text-To-Speech API](https://docs.spring.io/spring-ai/reference/api/audio/speech.html)
- [Spring AI OpenAI Text-to-Speech](https://docs.spring.io/spring-ai/reference/api/audio/speech/openai-speech.html)
- [OpenAI Text to speech Guide](https://developers.openai.com/api/docs/guides/text-to-speech)
- [OpenAI Audio and speech Guide](https://developers.openai.com/api/docs/guides/audio)
- [OpenAI GPT-4o mini TTS Model](https://developers.openai.com/api/docs/models/gpt-4o-mini-tts)
- [OpenAI Audio Speech Java API Reference](https://developers.openai.com/api/reference/java/resources/audio/subresources/speech/methods/create/)
