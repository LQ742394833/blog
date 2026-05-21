---
title: 多模态模型选择和使用
description: 学习 Spring AI 中多模态模型的选择、图片输入、文件上传、典型场景和注意事项。
date: 2026-05-21
tags:
  - Spring AI
  - 多模态
  - ChatClient
category: SpringAI 教程
---

# 多模态模型选择和使用

上一节我们已经用 `ChatClient` 完成了纯文本问答。多模态模型在这个基础上进一步支持“文本 + 图片”等输入，让模型可以看图片、读截图、分析票据、理解界面。

Spring AI 的多模态能力主要体现在 `UserMessage` 的 `media` 字段上。简单理解：

```text
文本问题 + 图片/音频/视频等媒体输入 -> 多模态 Chat Model -> 文本回答
```

在 Spring AI 当前的通用 Chat API 中，多模态输入通常仍然返回文本。如果要生成图片、语音等非文本结果，需要使用对应的单模态模型 API。

## 什么时候需要多模态

适合使用多模态模型的场景：

- 分析一张系统截图，判断哪里报错。
- 读取一张表格截图，提取关键字段。
- 根据产品图片生成描述。
- 分析 UI 设计稿，给出改进建议。
- 判断图片中是否包含某类对象。
- 对票据、发票、物流单做初步识别。

不适合直接使用多模态的场景：

- 大批量 OCR 识别，专业 OCR 服务通常更便宜、更稳定。
- 高精度图像检测，例如医疗影像、工业缺陷检测。
- 要求确定性很强的表单识别。
- 图片内容涉及隐私或敏感数据，但没有权限和脱敏流程。

## 模型选择建议

选择多模态模型时，不要只看“能不能传图片”，还要看图片理解质量、成本、延迟和上下文长度。

| 场景 | 推荐选择 | 关注点 |
| --- | --- | --- |
| 入门和日常图片问答 | GPT-4o、GPT-4.1 mini 等 OpenAI 兼容视觉模型 | 接入简单、效果稳定 |
| 成本敏感的图片摘要 | 轻量视觉模型 | 成本和延迟 |
| 私有化或本地实验 | Ollama + LLaVA、BakLLaVA、Llama 3.2 Vision | 数据不出本地，但效果和性能依赖机器 |
| 云厂商生态 | Azure OpenAI、Vertex AI Gemini、AWS Bedrock Converse | 企业账号、权限、区域和合规 |

入门阶段建议先选一个 OpenAI 兼容视觉模型，例如 `gpt-4o-mini`、`gpt-4o` 或你使用的平台提供的视觉模型。确认链路跑通后，再比较成本和效果。

## 配置示例

如果使用 OpenAI 或 OpenAI 兼容服务，配置仍然放在 `application.yml`：

```yaml
spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      base-url: ${OPENAI_BASE_URL:https://api.openai.com}
      chat:
        options:
          model: ${OPENAI_VISION_MODEL:gpt-4o-mini}
          temperature: 0.3
```

注意：不是所有 Chat 模型都支持图片输入。模型名必须以服务商文档为准。

## 从 classpath 读取图片

先把测试图片放到：

```text
src/main/resources/images/demo.png
```

Service 示例：

```java
package com.llcode.springai.service;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Service;
import org.springframework.util.MimeTypeUtils;

@Service
public class VisionService {

    private final ChatClient chatClient;

    public VisionService(ChatClient.Builder builder) {
        this.chatClient = builder
            .defaultSystem("""
                你是一个图片分析助手。
                回答要先说明图片主要内容，再列出关键细节。
                如果无法判断，请明确说无法判断，不要编造。
                """)
            .build();
    }

    public String describeDemoImage() {
        return chatClient.prompt()
            .user(user -> user
                .text("请描述这张图片，并列出你能看到的关键信息。")
                .media(MimeTypeUtils.IMAGE_PNG, new ClassPathResource("images/demo.png")))
            .call()
            .content();
    }
}
```

Controller：

```java
package com.llcode.springai.controller;

import com.llcode.springai.service.VisionService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class VisionController {

    private final VisionService visionService;

    public VisionController(VisionService visionService) {
        this.visionService = visionService;
    }

    @GetMapping("/ai/vision/demo")
    public String demo() {
        return visionService.describeDemoImage();
    }
}
```

请求：

```bash
curl http://localhost:8080/ai/vision/demo
```

## 上传图片并分析

实际项目里更常见的是用户上传图片。下面用 `MultipartFile` 接收图片。

Service：

```java
package com.llcode.springai.service;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.stereotype.Service;
import org.springframework.util.MimeType;
import org.springframework.util.MimeTypeUtils;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;

@Service
public class UploadVisionService {

    private final ChatClient chatClient;

    public UploadVisionService(ChatClient.Builder builder) {
        this.chatClient = builder.build();
    }

    public String analyze(MultipartFile file, String question) throws IOException {
        MimeType mimeType = resolveImageMimeType(file);
        ByteArrayResource imageResource = new ByteArrayResource(file.getBytes()) {
            @Override
            public String getFilename() {
                return file.getOriginalFilename();
            }
        };

        return chatClient.prompt()
            .system("""
                你是图片分析助手。
                只根据图片中能看到的信息回答。
                如果图片里没有答案，请说明图片中没有相关信息。
                """)
            .user(user -> user
                .text(question)
                .media(mimeType, imageResource))
            .call()
            .content();
    }

    private MimeType resolveImageMimeType(MultipartFile file) {
        String contentType = file.getContentType();
        if (MimeTypeUtils.IMAGE_JPEG_VALUE.equals(contentType)) {
            return MimeTypeUtils.IMAGE_JPEG;
        }
        if (MimeTypeUtils.IMAGE_PNG_VALUE.equals(contentType)) {
            return MimeTypeUtils.IMAGE_PNG;
        }
        throw new IllegalArgumentException("只支持 PNG 或 JPEG 图片");
    }
}
```

Controller：

```java
package com.llcode.springai.controller;

import com.llcode.springai.service.UploadVisionService;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;

@RestController
public class UploadVisionController {

    private final UploadVisionService uploadVisionService;

    public UploadVisionController(UploadVisionService uploadVisionService) {
        this.uploadVisionService = uploadVisionService;
    }

    @PostMapping("/ai/vision/analyze")
    public String analyze(
        @RequestParam MultipartFile file,
        @RequestParam(defaultValue = "请分析这张图片") String question
    ) throws IOException {
        return uploadVisionService.analyze(file, question);
    }
}
```

请求：

```bash
curl -X POST "http://localhost:8080/ai/vision/analyze" \
  -F "file=@demo.png" \
  -F "question=请提取图片里的文字和关键字段"
```

Windows PowerShell 可以使用：

```powershell
curl.exe -X POST "http://localhost:8080/ai/vision/analyze" `
  -F "file=@demo.png" `
  -F "question=请提取图片里的文字和关键字段"
```

## 多图片输入

有些场景需要对比两张图片，例如“修改前”和“修改后”的 UI 截图。

```java
public String compareImages(MultipartFile before, MultipartFile after) throws IOException {
    ByteArrayResource beforeResource = toResource(before);
    ByteArrayResource afterResource = toResource(after);

    return chatClient.prompt()
        .user(user -> user
            .text("请比较两张图片的差异，按界面布局、文字变化、视觉问题三个部分回答。")
            .media(resolveImageMimeType(before), beforeResource)
            .media(resolveImageMimeType(after), afterResource))
        .call()
        .content();
}

private ByteArrayResource toResource(MultipartFile file) throws IOException {
    return new ByteArrayResource(file.getBytes()) {
        @Override
        public String getFilename() {
            return file.getOriginalFilename();
        }
    };
}
```

多图输入会增加 token 和成本。入门阶段建议先限制图片数量，例如一次最多 2 到 4 张。

## 结构化提取示例

多模态常见任务是“看图并提取字段”。可以结合 `.entity()` 返回 Java 对象。

```java
package com.llcode.springai.dto;

import java.math.BigDecimal;

public record ReceiptInfo(
    String merchant,
    String date,
    BigDecimal totalAmount,
    String currency,
    String note
) {
}
```

```java
public ReceiptInfo extractReceipt(MultipartFile file) throws IOException {
    ByteArrayResource resource = toResource(file);

    return chatClient.prompt()
        .system("""
            你是票据识别助手。
            只提取图片中明确出现的信息。
            无法识别的字段使用空字符串，金额无法确定时使用 0。
            """)
        .user(user -> user
            .text("请从这张票据图片中提取商户、日期、总金额、币种和备注。")
            .media(resolveImageMimeType(file), resource))
        .call()
        .entity(ReceiptInfo.class);
}
```

结构化提取要注意：模型输出不是强校验的 OCR 结果。涉及财务、合规、报销审批时，最好增加人工确认或专业 OCR 交叉校验。

## 提示词写法建议

图片分析 Prompt 不要只写“看看这张图”。更好的写法是告诉模型你要什么。

示例：

```text
请分析这张系统报错截图。
输出格式：
1. 识别到的错误信息
2. 可能原因
3. 建议排查步骤
如果截图中文字不清晰，请明确说明。
```

再比如 UI 走查：

```text
请从产品体验角度分析这张页面截图。
重点关注：
- 页面层级是否清晰
- 按钮和表单是否容易理解
- 是否存在文字拥挤或对齐问题
- 移动端可能有什么风险
```

## 性能和安全注意事项

- 限制上传文件大小，例如 5MB 或 10MB。
- 限制图片格式，只允许 PNG、JPEG。
- 对用户上传图片做权限校验和审计。
- 不要把包含隐私、证件、密钥的图片直接发送给第三方模型。
- 图片越大、越多，延迟和成本越高。
- 多模态分析结果要允许“不确定”，不要强迫模型给确定答案。

## 学习练习

按顺序完成：

1. 放一张本地图片到 `resources/images/demo.png`，调用 `/ai/vision/demo`。
2. 改成上传图片接口，支持 PNG 和 JPEG。
3. 写一个截图错误分析 Prompt。
4. 写一个票据字段提取对象 `ReceiptInfo`。
5. 尝试输入两张图片，让模型比较差异。
6. 换不同视觉模型，比较回答质量、速度和成本。

## 小结

多模态模型让 Spring Boot 应用具备“看图回答”的能力。入门阶段先掌握三件事：

- 选择支持图片输入的 Chat 模型。
- 使用 `.media(...)` 把图片传入 `ChatClient`。
- 用明确 Prompt 和结构化对象控制输出。

下一节进入向量模型。多模态模型解决“看图片”，向量模型解决“计算文本语义相似度”，它是后面 RAG 的基础。
