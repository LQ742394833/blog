---
title: 向量模型的使用
description: 学习 Spring AI EmbeddingModel、向量模型选择、语义相似度、批量向量化和向量模型在 RAG 中的作用。
date: 2026-05-21
tags:
  - Spring AI
  - Embedding
  - 向量模型
category: SpringAI 教程
---

# 向量模型的使用

向量模型，也叫 Embedding Model，作用是把文本转换成一组浮点数。这个浮点数组就是“向量”。

```text
"Spring AI 可以帮助 Java 应用接入大模型"
  -> EmbeddingModel
  -> [0.012, -0.033, 0.104, ...]
```

向量本身不是给人看的，而是给程序计算的。两个文本语义越接近，它们的向量距离通常越近。

## 向量模型能做什么

常见用途：

- 语义搜索：用户搜“怎么接入大模型”，能匹配“Spring AI 快速开始”。
- 相似推荐：根据一篇文章推荐相近文章。
- 文本去重：判断两段话是否表达相近。
- 文档聚类：把相似文档自动分组。
- RAG：把文档和问题都转成向量，先检索相关文档，再让 Chat 模型回答。

注意：向量模型通常不负责生成自然语言回答。它负责“把文本变成可检索、可比较的数字表示”。

## Chat 模型和向量模型的区别

| 模型类型 | 输入 | 输出 | 典型用途 |
| --- | --- | --- | --- |
| Chat Model | 用户问题、Prompt、上下文 | 文本回答或结构化对象 | 问答、总结、生成、工具调用 |
| Embedding Model | 文本或文档 | 向量数组 | 搜索、相似度、推荐、RAG 检索 |

一句话：

```text
Chat Model 负责回答，Embedding Model 负责检索和匹配。
```

## 模型选择建议

入门阶段可以从 OpenAI Embedding 开始：

| 模型 | 特点 | 适合场景 |
| --- | --- | --- |
| `text-embedding-3-small` | 成本较低、速度较快 | 入门、普通语义搜索、RAG 原型 |
| `text-embedding-3-large` | 效果更强，成本更高 | 对召回质量要求高的知识库 |
| `text-embedding-ada-002` | 老一代常用模型 | 旧项目兼容 |

如果你使用 OpenAI 兼容服务，要确认服务商是否支持这些模型名。有些平台会提供自己的 embedding 模型名称。

## 添加依赖和配置

如果前面已经加入了 OpenAI starter，通常可以直接注入 `EmbeddingModel`：

```xml
<dependency>
    <groupId>org.springframework.ai</groupId>
    <artifactId>spring-ai-starter-model-openai</artifactId>
</dependency>
```

配置：

```yaml
spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      embedding:
        options:
          model: text-embedding-3-small
          dimensions: 1536
```

`dimensions` 只对支持自定义维度的模型有效，例如 `text-embedding-3` 系列。入门阶段可以不写，让模型使用默认维度。

如果希望 Chat 和 Embedding 使用不同 endpoint 或 Key，可以单独配置：

```yaml
spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      base-url: ${OPENAI_BASE_URL:https://api.openai.com}
      chat:
        options:
          model: gpt-4o-mini
      embedding:
        api-key: ${OPENAI_EMBEDDING_API_KEY:${OPENAI_API_KEY}}
        base-url: ${OPENAI_EMBEDDING_BASE_URL:${OPENAI_BASE_URL:https://api.openai.com}}
        options:
          model: ${OPENAI_EMBEDDING_MODEL:text-embedding-3-small}
```

## 最小接口：把文本转向量

Service：

```java
package com.llcode.springai.service;

import org.springframework.ai.embedding.EmbeddingModel;
import org.springframework.stereotype.Service;

@Service
public class EmbeddingDemoService {

    private final EmbeddingModel embeddingModel;

    public EmbeddingDemoService(EmbeddingModel embeddingModel) {
        this.embeddingModel = embeddingModel;
    }

    public int dimensions(String text) {
        float[] vector = embeddingModel.embed(text);
        return vector.length;
    }
}
```

Controller：

```java
package com.llcode.springai.controller;

import com.llcode.springai.service.EmbeddingDemoService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class EmbeddingDemoController {

    private final EmbeddingDemoService embeddingDemoService;

    public EmbeddingDemoController(EmbeddingDemoService embeddingDemoService) {
        this.embeddingDemoService = embeddingDemoService;
    }

    @GetMapping("/ai/embedding/dimensions")
    public int dimensions(@RequestParam String text) {
        return embeddingDemoService.dimensions(text);
    }
}
```

请求：

```bash
curl "http://localhost:8080/ai/embedding/dimensions?text=Spring%20AI%20是什么"
```

如果返回一个整数，例如 `1536`，说明向量模型已经调用成功。

## 计算两段文本的相似度

最常见的相似度计算是 cosine similarity。

```java
package com.llcode.springai.service;

import org.springframework.ai.embedding.EmbeddingModel;
import org.springframework.stereotype.Service;

@Service
public class SimilarityService {

    private final EmbeddingModel embeddingModel;

    public SimilarityService(EmbeddingModel embeddingModel) {
        this.embeddingModel = embeddingModel;
    }

    public double similarity(String left, String right) {
        float[] leftVector = embeddingModel.embed(left);
        float[] rightVector = embeddingModel.embed(right);
        return cosineSimilarity(leftVector, rightVector);
    }

    private double cosineSimilarity(float[] a, float[] b) {
        if (a.length != b.length) {
            throw new IllegalArgumentException("向量维度不一致");
        }

        double dot = 0;
        double normA = 0;
        double normB = 0;

        for (int i = 0; i < a.length; i++) {
            dot += a[i] * b[i];
            normA += a[i] * a[i];
            normB += b[i] * b[i];
        }

        if (normA == 0 || normB == 0) {
            return 0;
        }

        return dot / (Math.sqrt(normA) * Math.sqrt(normB));
    }
}
```

Controller：

```java
@GetMapping("/ai/embedding/similarity")
public double similarity(@RequestParam String left, @RequestParam String right) {
    return similarityService.similarity(left, right);
}
```

请求：

```bash
curl "http://localhost:8080/ai/embedding/similarity?left=Spring%20AI%20快速入门&right=如何在Java项目中接入大模型"
```

相似度通常越接近 `1`，语义越接近。不同模型的分数分布不完全一样，不要机械地认为 `0.8` 就一定相关，阈值需要结合你的数据调试。

## 批量向量化

单条文本一个请求会比较慢，也更容易浪费调用次数。实际项目中通常批量处理。

```java
package com.llcode.springai.service;

import org.springframework.ai.embedding.EmbeddingModel;
import org.springframework.stereotype.Service;

import java.util.List;

@Service
public class BatchEmbeddingService {

    private final EmbeddingModel embeddingModel;

    public BatchEmbeddingService(EmbeddingModel embeddingModel) {
        this.embeddingModel = embeddingModel;
    }

    public List<Integer> batchDimensions(List<String> texts) {
        return embeddingModel.embed(texts)
            .stream()
            .map(vector -> vector.length)
            .toList();
    }
}
```

Controller：

```java
package com.llcode.springai.controller;

import com.llcode.springai.service.BatchEmbeddingService;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

@RestController
public class BatchEmbeddingController {

    private final BatchEmbeddingService batchEmbeddingService;

    public BatchEmbeddingController(BatchEmbeddingService batchEmbeddingService) {
        this.batchEmbeddingService = batchEmbeddingService;
    }

    @PostMapping("/ai/embedding/batch-dimensions")
    public List<Integer> batchDimensions(@RequestBody List<String> texts) {
        return batchEmbeddingService.batchDimensions(texts);
    }
}
```

请求：

```bash
curl -X POST "http://localhost:8080/ai/embedding/batch-dimensions" \
  -H "Content-Type: application/json" \
  -d '["Spring AI 入门", "ChatClient 示例", "RAG 增强检索"]'
```

## 返回完整 EmbeddingResponse

如果你需要查看响应元数据，可以使用 `embedForResponse`：

```java
package com.llcode.springai.service;

import org.springframework.ai.embedding.EmbeddingResponse;
import org.springframework.ai.embedding.EmbeddingModel;
import org.springframework.stereotype.Service;

import java.util.List;

@Service
public class EmbeddingResponseService {

    private final EmbeddingModel embeddingModel;

    public EmbeddingResponseService(EmbeddingModel embeddingModel) {
        this.embeddingModel = embeddingModel;
    }

    public int responseSize(List<String> texts) {
        EmbeddingResponse response = embeddingModel.embedForResponse(texts);
        return response.getResults().size();
    }
}
```

多数业务只需要 `embed(...)` 返回的向量。只有在调试、统计或需要 provider 元数据时，才需要完整响应。

## 运行时覆盖模型参数

有些项目会在不同场景使用不同 embedding 模型。可以通过 `EmbeddingRequest` 和 `OpenAiEmbeddingOptions` 覆盖本次调用参数。

```java
package com.llcode.springai.service;

import org.springframework.ai.embedding.EmbeddingModel;
import org.springframework.ai.embedding.EmbeddingRequest;
import org.springframework.ai.embedding.EmbeddingResponse;
import org.springframework.ai.openai.OpenAiEmbeddingOptions;
import org.springframework.stereotype.Service;

import java.util.List;

@Service
public class RuntimeEmbeddingService {

    private final EmbeddingModel embeddingModel;

    public RuntimeEmbeddingService(EmbeddingModel embeddingModel) {
        this.embeddingModel = embeddingModel;
    }

    public int embedWithLargeModel(String text) {
        EmbeddingResponse response = embeddingModel.call(
            new EmbeddingRequest(
                List.of(text),
                OpenAiEmbeddingOptions.builder()
                    .model("text-embedding-3-large")
                    .dimensions(1024)
                    .build()
            )
        );

        return response.getResult().getOutput().length;
    }
}
```

这类写法适合实验阶段。生产环境里更建议把模型选择固定在配置中，避免同一个接口行为不稳定。

## 简单语义搜索示例

下面不用向量数据库，先用内存列表演示“语义搜索”的本质。

定义文档：

```java
package com.llcode.springai.dto;

public record SimpleDoc(
    String id,
    String title,
    String content,
    float[] vector
) {
}
```

Service：

```java
package com.llcode.springai.service;

import com.llcode.springai.dto.SimpleDoc;
import org.springframework.ai.embedding.EmbeddingModel;
import org.springframework.stereotype.Service;

import jakarta.annotation.PostConstruct;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

@Service
public class SimpleSemanticSearchService {

    private final EmbeddingModel embeddingModel;
    private final List<SimpleDoc> docs = new ArrayList<>();

    public SimpleSemanticSearchService(EmbeddingModel embeddingModel) {
        this.embeddingModel = embeddingModel;
    }

    @PostConstruct
    void init() {
        addDoc("1", "Spring AI 入门", "介绍 Spring AI 的定位、依赖配置和第一个 ChatClient 示例。");
        addDoc("2", "提示词工程", "讲解 system message、user message、模板变量和结构化输出。");
        addDoc("3", "RAG 增强检索", "介绍 Embedding、VectorStore、Document 和 QuestionAnswerAdvisor。");
    }

    public List<String> search(String query) {
        float[] queryVector = embeddingModel.embed(query);

        return docs.stream()
            .sorted(Comparator.comparingDouble(doc -> -cosineSimilarity(queryVector, doc.vector())))
            .limit(3)
            .map(doc -> doc.title() + " - " + doc.content())
            .toList();
    }

    private void addDoc(String id, String title, String content) {
        docs.add(new SimpleDoc(id, title, content, embeddingModel.embed(title + "\n" + content)));
    }

    private double cosineSimilarity(float[] a, float[] b) {
        double dot = 0;
        double normA = 0;
        double normB = 0;
        for (int i = 0; i < a.length; i++) {
            dot += a[i] * b[i];
            normA += a[i] * a[i];
            normB += b[i] * b[i];
        }
        return dot / (Math.sqrt(normA) * Math.sqrt(normB));
    }
}
```

Controller：

```java
@GetMapping("/ai/embedding/search")
public List<String> search(@RequestParam String query) {
    return simpleSemanticSearchService.search(query);
}
```

请求：

```bash
curl "http://localhost:8080/ai/embedding/search?query=怎么做知识库问答"
```

即使文档标题里没有“知识库问答”，也可能匹配到 `RAG 增强检索`。这就是语义搜索和关键词搜索的区别。

## 和 VectorStore 的关系

上面的内存搜索只适合理解原理。真实项目不会自己维护 `List<float[]>`，而是把文档交给 `VectorStore`：

```text
Document -> EmbeddingModel -> 向量 -> VectorStore
用户问题 -> EmbeddingModel -> 查询向量 -> VectorStore 相似度检索
```

Spring AI 的 `VectorStore` 会负责：

- 调用向量模型生成向量。
- 存储文档内容和 metadata。
- 根据问题做相似度检索。
- 支持 `topK`、相似度阈值、metadata filter。

后面的 RAG 章节会使用：

```java
vectorStore.add(documents);
vectorStore.similaritySearch(searchRequest);
```

以及：

```java
QuestionAnswerAdvisor.builder(vectorStore).build();
```

## 文本切分建议

向量模型一次处理的是文本片段，不是越长越好。

入门建议：

- 一段文档控制在 300 到 800 个中文字符。
- 每段只表达一个主题。
- 保留标题、来源、版本等 metadata。
- 代码和表格单独处理，避免切得太碎。
- 文档更新后要重新向量化。

如果片段太长，检索结果会混入太多无关内容；如果片段太短，语义不完整，模型回答时缺上下文。

## 常见问题

### 向量能不能存数据库？

可以。生产环境通常存到向量数据库或支持向量索引的数据库，例如 PgVector、Milvus、Qdrant、Redis、Elasticsearch、OpenSearch 等。

### 能不能用 Chat 模型做向量？

不建议。Chat 模型负责生成回答，Embedding 模型负责生成向量。两者是不同模型类型。

### 换 embedding 模型会怎样？

通常需要重新向量化已有文档。不同模型生成的向量空间不同，旧向量和新向量混用会导致检索质量下降。

### 相似度阈值怎么定？

没有固定答案。建议用真实问题做测试集，观察命中结果，再调整阈值。RAG 初期可以从 `0.4` 到 `0.6` 试起。

## 学习练习

按顺序完成：

1. 注入 `EmbeddingModel`，把一句话转成向量并返回维度。
2. 写 cosine similarity，比较两段文本相似度。
3. 批量向量化 3 到 5 段文章摘要。
4. 实现一个内存版语义搜索。
5. 把文档改成 `Document`，为后面接入 `VectorStore` 做准备。
6. 更换 `text-embedding-3-large`，比较维度、成本和检索效果。

## 小结

向量模型是 RAG 的地基。你需要先理解：

- 文本如何变成向量。
- 相似度如何计算。
- 为什么语义搜索不同于关键词搜索。
- 为什么换模型后要重新向量化。
- `EmbeddingModel` 和 `VectorStore` 如何配合。

下一节进入提示词工程。向量模型负责“找到相关资料”，提示词工程负责“让模型按规则使用资料和输出答案”。
