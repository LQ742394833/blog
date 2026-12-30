---
title: Spring AI + Docling 文档解析入门：别让双栏 PDF 和复杂表格毁掉你的 RAG 知识库
description: 面向有 Java 与 Spring Boot 基础的开发者，讲清传统 PDFBox/Tika 解析为何在复杂排版和表格场景下拖垮 RAG 效果，解析 Docling 的版面分析与表格识别原理，并给出 Spring AI 接入 docling-java 与 Arconia DoclingDocumentReader 的工程落地示例。
date: 2026-12-15
tags:
  - Spring AI
  - RAG
  - Docling
  - 文档解析
  - Spring Boot
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI + Docling 文档解析入门：别让双栏 PDF 和复杂表格毁掉你的 RAG 知识库

很多 Java 开发者在用 Spring AI 搭建第一个企业知识库问答（RAG）系统时，都会遇到一个令人困惑的现象：

向量数据库选了 PGvector，Embedding 模型也用了主流版本，检索逻辑也写对了，但上线一测公司真实文档（比如产品报价单 PDF、双栏排版的行业白皮书、带合并单元格的制度文档、扫描件合同），大模型却频频答非所问，甚至把 A 产品的价格安到 B 产品头上。

排查到最后往往会发现：**问题根本不在大模型，也不在向量检索，而在最上游的“文档解析（Document Parsing）”把原始语义切碎了。**

Spring AI 自带的 `PagePdfDocumentReader`（基于 Apache PDFBox）和 `TikaDocumentReader`（基于 Apache Tika）非常适合处理纯文本型、单栏排版的简单文档；但面对双栏布局、复杂表格和扫描图像时，它们提取出来的往往是“跨栏串行、表格错位”的纯文本流——模型从第一步拿到的就是错乱资料。

**Docling**（最初由 IBM Research 开源，现由 LF AI & Data 托管维护）正是专门解决“非结构化复杂文档转高质量结构化数据”的开源文档解析引擎。通过官方的 **Docling Java（`docling-java`）** 或 **Arconia** 提供的 `DoclingDocumentReader`，Java / Spring Boot 应用不需要在 JVM 里硬塞 Python 环境，就能把复杂 PDF、Word、PPT 和扫描件还原成结构清晰的 Markdown 再喂给 Spring AI 的 RAG 管道。

> **版本与边界说明**：本文示例涉及的 `docling-java`（`ai.docling:docling-bom`）截至 2026 年公开最新稳定版本为 `0.8.0`；`docling-serve` 服务端通过标准 Docker 镜像部署（默认端口 `5001`）。文中同时介绍的生态组件 `arconia-ai-docling-document-reader`（`io.arconia:arconia-bom:0.34.0`）对齐 **Spring AI 2.0.x** 体系，而基于 `docling-serve-client` + Spring AI 原生 `MarkdownDocumentReader` 的方案可同时适配 Spring AI 1.x 与 2.x。社区项目仍在持续迭代，实际接入前请以所锁定版本的官方文档与源码为准。

---

## 一、背景与问题：为什么“能把字抽出来”不等于“RAG 能答对”？

在传统 Java 后台开发中，我们平时处理 PDF 或 Word，诉求大多只是“提取全文做关键字全文检索”或“统计字数”，只要文字能读出来就算成功。但在 RAG 场景下，文档切块后会直接送给大模型做语义理解，**文档的排版结构本身就是关键语义**。

用传统纯文本抽取工具处理复杂企业文档时，最常出现四类“隐性毁损”：

| 常见文档特征 | 传统抽取器（PDFBox / Tika）典型表现 | 对 RAG 检索与回答的直接伤害 |
| --- | --- | --- |
| **双栏 / 多栏排版**（论文、产品白皮书、宣传册） | 按页面坐标从左到右横向扫描，把左栏第一行和右栏第一行直接拼成同一句话 | 切块后的文本语无伦次，向量语义完全失真 |
| **复杂表格**（报价单、参数对比表、带合并单元格的财务表） | 丢失行列边界，所有单元格按空格或换行散落成一长串数字 | 模型分不清某个数值属于哪一行、哪一列，出现张冠李戴 |
| **标题层级丢失**（大纲、章节归属） | 一级标题、二级标题和正文变成同级纯文本 | 切分后的片段不知道自己属于“标准版”还是“企业版”章节 |
| **扫描件 / 图片型 PDF** | 页面本质是图片，常规文本提取直接返回空字符串 | 整份文档零字符入库，知识库直接“失明” |

一句话概括：**Garbage In, Garbage Out（垃圾进，垃圾出）。** 如果在文档摄入（ETL）第一关就把表格和阅读顺序破坏了，后续再怎么调优提示词、换更贵的模型或上重排模型（Reranker），也很难把丢失的结构重新猜回来。

---

## 二、核心概念：什么是 Docling，它为什么适合 RAG？

### 1. 面向 Java 开发者的类比

如果把一份复杂的 PDF 比作浏览器渲染出来的网页：

- 传统的 **PDFBox / Tika** 像是“把页面上的文字按坐标硬抠出来”，不关心哪个区块是导航栏、哪个区块是两栏正文、哪个区块是 `<table>`。
- **Docling** 则更像是“先看懂页面视觉版面，再还原出语义 DOM 树（`DoclingDocument`）”的智能解析引擎。它能分清哪里是标题、哪里是正文段落、哪里是左栏与右栏、哪里是表头与跨行单元格，最后统一导出为对大模型和文本切分最友好的 **Markdown** 或结构化 JSON。

### 2. Docling 内部是怎么工作的？

Docling 针对不同复杂度的输入源，采用了两条不同的处理流水线，并统一输出中间数据模型 `DoclingDocument`：

```text
输入文档（PDF / 扫描图片 / DOCX / PPTX / XLSX / HTML）
  │
  ├──▶ [结构化原生格式：DOCX / PPTX / XLSX / HTML]
  │       └─▶ SimplePipeline：直接读取原生 XML/DOM 标签结构，速度快、无须视觉模型
  │
  └──▶ [视觉排版格式：PDF / 扫描图片]
          └─▶ PdfPipeline（AI 视觉流水线）：
                1. 版面分析（Layout Analysis）：识别标题、正文、页眉页脚、图片、公式、表格区域
                2. 阅读顺序重建（Reading Order）：把双栏/多栏区域按人类自然阅读顺序排好
                3. 表格结构识别（TableFormer）：还原跨行、跨列、无边框表格的行列网格关系
                4. OCR 识别（可选/按需）：通过 RapidOCR / EasyOCR / Tesseract 识别扫描图像文字
  │
  ▼
统一中间表示：DoclingDocument（保留章节层级、元素类型、页码与边界框溯源）
  │
  ▼
标准化导出：Markdown（管道表格 + # 层级标题） / JSON / HTML / DocTags
```

对 RAG 来说，导出成 **规范的 Markdown** 价值极大：
- 标题天然变成 `#`、`##`、`###`，后续切片可以直接知道“当前这段文字隶属于哪个标题”；
- 表格天然还原成标准 Markdown 管道表格（`| 列1 | 列2 |`），大模型能准确对齐行与列；
- 列表、代码块、公式得以保留，不再和普通正文混成一团。

### 3. Spring AI 常见 `DocumentReader` 方案横向对比

| 对比维度 | `PagePdfDocumentReader`（PDFBox） | `TikaDocumentReader`（Apache Tika） | Docling（`docling-serve` + Java 客户端） |
| --- | --- | --- | --- |
| **运行方式** | JVM 内嵌纯 Java 库 | JVM 内嵌纯 Java 库 | 独立服务（Docker/GPU/CPU 服务）+ Java 客户端调用 |
| **支持格式** | 仅 PDF | 极广泛（Office/PDF/HTML/文本等） | PDF、图片、DOCX、PPTX、XLSX、HTML、Markdown 等 |
| **多栏排版顺序** | 弱（易跨栏串行） | 弱（纯文本流提取） | **强（AI 版面分析 + 阅读顺序重建）** |
| **复杂表格还原** | 极弱（结构易丢失） | 弱 | **强（TableFormer 模型还原行列结构）** |
| **扫描件 OCR** | 不支持（需额外集成 OCR） | 需外部配置 Tesseract | **原生插拔支持（RapidOCR / EasyOCR / Tesseract）** |
| **解析耗时与资源** | 毫秒级，几乎不占额外算力 | 毫秒~秒级，轻量 | 秒级~分钟级（PDF 视觉推理较吃 CPU/内存或 GPU） |
| **适用阶段** | 单栏电子版简单 PDF | 简单多格式文本提取 | **企业级复杂 PDF、表格密集型文档、扫描件** |

---

## 三、适用场景与不适用场景

引入一个独立文档解析服务会增加部署与运维成本，切忌“不管什么文件全走一遍 AI 视觉解析”。

### 适用场景

1. **企业级知识库包含大量复杂 PDF**：例如招投标文件、财务年报、医疗/法规标准、技术白皮书（双栏）、设备参数手册（大量跨页表格）。
2. **多格式混合文档需要统一成高质量 Markdown**：同时需要接入 PDF、Word、PPT、Excel 和网页，希望下游统一用基于标题层级的切片策略（可结合 [Spring AI ETL 文档摄入管道入门](/articles/spring-ai-etl-pipeline-for-beginners) 与 [Spring AI 文本切分入门](/articles/spring-ai-text-splitting-for-beginners)）。
3. **存在扫描件或图片内嵌文字的合同、票据类文档**：传统 PDFBox 读出来是空白，需要版面理解 + OCR 联合还原。

### 不适用场景

1. **本来就是纯 Markdown、HTML 或结构化文本**：例如接口文档仓库、Git Wiki、JSON/CSV 数据，直接用 Spring AI 的 `MarkdownDocumentReader` 或 `TextReader` 即可，绕一圈 Docling 纯属浪费算力。
2. **格式极其简单的单栏电子版纯文本 PDF**：如果文档里没有多栏和复杂表格，Apache PDFBox 几十毫秒就能抽完且不依赖外部容器，没必要为了“看起来高级”而引入视觉模型服务。
3. **用户上传后要求 200ms 内同步完成入库的实时请求**：AI 版面分析和表格识别属于计算密集型任务，大文档耗时可能达到数十秒，不适合放在同步 HTTP 接口里让前端干等，应改为异步任务队列处理。

---

## 四、工程落地思路：Java 应用如何优雅接入 Docling？

Docling 核心推理引擎基于 Python 与 PyTorch/ONNX，但**千万不要在 Java 业务应用里通过 `Runtime.exec()` 硬调本地 Python 脚本**——这会导致镜像臃肿、进程失控、并发阻塞和错误难以追踪。

推荐的标准云原生架构是**“服务化隔离 + Java 官方客户端调用”**：

1. **服务端独立部署 `docling-serve`**：使用官方容器镜像运行文档解析服务（默认暴露 `5001` 端口），根据文档体量与吞吐量独立分配 CPU/内存或 GPU 资源，与 Spring Boot 业务进程完全隔离。
2. **Java 接入两条可选路径**：
   - **路径 A（官方 `docling-java` + Spring AI 原生 `MarkdownDocumentReader`）**：直接引入 `ai.docling:docling-serve-client` 调用 `docling-serve` 把原文件转为 Markdown，再喂给 Spring AI 内置的 `MarkdownDocumentReader` 和 `TokenTextSplitter`。**优点是不绑定额外生态框架，Spring AI 1.x / 2.x 全版本通用，排障边界极其清晰。**
   - **路径 B（Arconia `DoclingDocumentReader` + Dev Services）**：如果你的项目已经处于 **Spring AI 2.0+** 体系，可以引入社区生态 **Arconia** 提供的 `io.arconia:arconia-ai-docling-document-reader`。它直接实现了 Spring AI `DocumentReader` 接口，原生支持调用 Docling 后端的 `HierarchicalChunker`（层级切片）或 `HybridChunkerOptions`（结合 Embedding Tokenizer 的混合切片），并可通过 `arconia-dev-services-docling` 在本地开发时自动拉起 Testcontainers 容器。

---

## 五、代码与配置示例

### 第一步：启动 `docling-serve` 服务端

在本地开发或测试环境，最简单的启动方式是用 Docker Compose 运行官方镜像（CPU 版示例如下，生产环境有 GPU 可切换对应 CUDA 镜像）：

```yaml
# docker-compose.yml
services:
  docling-serve:
    image: ghcr.io/docling-project/docling-serve-cpu:latest
    container_name: docling-serve
    restart: unless-stopped
    ports:
      - "5001:5001"
    environment:
      # 开发调试阶段可开启 Web UI（访问 http://localhost:5001/ui），生产环境建议关闭
      - DOCLING_SERVE_ENABLE_UI=1
```

启动后，可以访问 `http://localhost:5001/docs` 查看交互式 OpenAPI 文档。

---

### 方案 A：Spring AI + 官方 `docling-java`（1.x / 2.x 通用，可控性最高）

#### 1. 引入 Maven 依赖

使用 `docling-bom` 统一管理 `docling-serve-api` 和 `docling-serve-client` 版本：

```xml
<dependencyManagement>
    <dependencies>
        <dependency>
            <groupId>ai.docling</groupId>
            <artifactId>docling-bom</artifactId>
            <version>0.8.0</version>
            <type>pom</type>
            <scope>import</scope>
        </dependency>
    </dependencies>
</dependencyManagement>

<dependencies>
    <!-- Docling Java 官方接口与轻量 HttpClient 实现 -->
    <dependency>
        <groupId>ai.docling</groupId>
        <artifactId>docling-serve-api</artifactId>
    </dependency>
    <dependency>
        <groupId>ai.docling</groupId>
        <artifactId>docling-serve-client</artifactId>
    </dependency>
    <!-- Spring AI Markdown 读取器（具体 artifactId 随 Spring AI 版本而定，通常包含在 spring-ai-markdown-document-reader） -->
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-markdown-document-reader</artifactId>
    </dependency>
</dependencies>
```

#### 2. 配置 `application.yml`

```yaml
llcoding:
  docling:
    base-url: http://localhost:5001
    # 复杂 PDF 解析耗时较长，生产环境需显式配置合理超时时间
    read-timeout: PT3M
    do-ocr: false
```

#### 3. 编写客户端配置与 Spring AI `DocumentReader` 适配器

下面代码展示了如何把 `docling-java` 封装成一个标准的 Spring AI `DocumentReader`：先通过 `DoclingServeApi` 把 PDF/Word 转换为保留标题和表格的 Markdown，再交给 Spring AI 的 `MarkdownDocumentReader` 按标题拆成 `Document` 列表并附带来源元数据。

```java
package com.llcoding.rag.docling;

import ai.docling.serve.api.DoclingServeApi;
import ai.docling.serve.api.convert.request.ConvertDocumentRequest;
import ai.docling.serve.api.convert.request.options.ConvertDocumentOptions;
import ai.docling.serve.api.convert.request.options.OutputFormat;
import ai.docling.serve.api.convert.request.source.FileSource;
import ai.docling.serve.api.convert.request.target.InBodyTarget;
import ai.docling.serve.api.convert.response.ConvertDocumentResponse;
import ai.docling.serve.api.convert.response.InBodyConvertDocumentResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.ai.document.Document;
import org.springframework.ai.document.DocumentReader;
import org.springframework.ai.reader.markdown.MarkdownDocumentReader;
import org.springframework.ai.reader.markdown.config.MarkdownDocumentReaderConfig;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.core.io.Resource;
import org.springframework.stereotype.Service;
import org.springframework.ai.transformer.splitter.TokenTextSplitter;
import org.springframework.ai.vectorstore.VectorStore;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Base64;
import java.util.List;

/**
 * Docling 服务连接配置属性。
 *
 * @param baseUrl     docling-serve 服务端地址（如 http://localhost:5001）
 * @param readTimeout 文档解析读取超时时间
 * @param doOcr       是否开启 OCR（纯电子版文档建议设为 false 以提升吞吐）
 */
@ConfigurationProperties(prefix = "llcoding.docling")
public record DoclingProperties(
        String baseUrl,
        Duration readTimeout,
        boolean doOcr
) {
}

/**
 * Docling Java 客户端装配配置。
 */
@Configuration
@EnableConfigurationProperties(DoclingProperties.class)
public class DoclingClientConfig {

    /**
     * 构建 DoclingServeApi 客户端 Bean。
     *
     * @param properties Docling 连接配置
     * @return 线程安全的 DoclingServeApi 实例
     */
    @Bean
    public DoclingServeApi doclingServeApi(DoclingProperties properties) {
        return DoclingServeApi.builder()
                .baseUrl(properties.baseUrl())
                .readTimeout(properties.readTimeout())
                .build();
    }
}

/**
 * 基于 Docling 与 Spring AI MarkdownDocumentReader 的文档摄入服务。
 *
 * <p>核心思路：先由 Docling 负责版面理解、双栏阅读顺序重建与表格还原并输出 Markdown，
 * 再利用 Spring AI 原生 MarkdownDocumentReader 提取标题层级元数据并切片入库。</p>
 */
@Service
public class DoclingRagIngestionService {

    private static final Logger log = LoggerFactory.getLogger(DoclingRagIngestionService.class);

    private final DoclingServeApi doclingServeApi;
    private final DoclingProperties properties;
    private final VectorStore vectorStore;

    public DoclingRagIngestionService(
            DoclingServeApi doclingServeApi,
            DoclingProperties properties,
            VectorStore vectorStore) {
        this.doclingServeApi = doclingServeApi;
        this.properties = properties;
        this.vectorStore = vectorStore;
    }

    /**
     * 解析本地文件资源，转换为 Markdown 后切片并写入向量数据库。
     *
     * @param resource 待入库的文档资源（支持 PDF、DOCX、PPTX、图片等）
     * @param docId    业务侧文档唯一标识，用于后续溯源与增量更新删除
     */
    public void ingest(Resource resource, String docId) throws IOException {
        String filename = resource.getFilename() != null ? resource.getFilename() : "document.pdf";
        byte[] fileBytes = resource.getContentAsByteArray();

        // MAIN：通过 FileSource 将本地文件以 Base64 方式提交给 Docling Serve；
        // 若文件存放在对象存储（如 OSS/S3）且体积较大，生产环境建议改用 HttpSource 传递预签名 URL。
        ConvertDocumentRequest request = ConvertDocumentRequest.builder()
                .source(FileSource.builder()
                        .filename(filename)
                        .base64String(Base64.getEncoder().encodeToString(fileBytes))
                        .build())
                .options(ConvertDocumentOptions.builder()
                        .toFormat(OutputFormat.MARKDOWN)
                        .doOcr(properties.doOcr())
                        .build())
                .target(InBodyTarget.builder().build())
                .build();

        log.info("开始调用 Docling 解析文档：filename={}, docId={}, doOcr={}",
                filename, docId, properties.doOcr());

        ConvertDocumentResponse rawResponse = doclingServeApi.convertSource(request);
        if (!(rawResponse instanceof InBodyConvertDocumentResponse bodyResponse)
                || bodyResponse.getDocument() == null
                || bodyResponse.getDocument().getMarkdownContent() == null) {
            throw new IllegalStateException("Docling 返回结果缺少 Markdown 内容，filename=" + filename);
        }

        String markdown = bodyResponse.getDocument().getMarkdownContent();

        // MAIN：利用 Spring AI MarkdownDocumentReader 按标题/段落结构解析，并注入业务元数据用于引用溯源
        Resource markdownResource = new ByteArrayResource(markdown.getBytes(StandardCharsets.UTF_8));
        MarkdownDocumentReaderConfig markdownConfig = MarkdownDocumentReaderConfig.builder()
                .withHorizontalRuleCreateDocument(true)
                .withIncludeCodeBlock(true)
                .withIncludeBlockquote(true)
                .withAdditionalMetadata("doc_id", docId)
                .withAdditionalMetadata("source", filename)
                .build();

        DocumentReader reader = new MarkdownDocumentReader(markdownResource, markdownConfig);
        List<Document> structuredDocs = reader.get();

        // 对超长章节再按 Token 上限进行二次切分，避免超出 Embedding 模型上下文窗口
        TokenTextSplitter splitter = new TokenTextSplitter();
        List<Document> chunks = splitter.apply(structuredDocs);

        vectorStore.accept(chunks);
        log.info("文档解析与向量入库完成：docId={}, 原始结构块={}, 最终切片数={}",
                docId, structuredDocs.size(), chunks.size());
    }
}
```

---

### 方案 B：Spring AI 2.0+ 生态下直接使用 Arconia `DoclingDocumentReader`

如果你的项目已经升级到 **Spring AI 2.0+**，且希望少写胶水代码、直接使用 Docling 服务端原生的结构化分块（`HierarchicalChunker` 或 `HybridChunkerOptions`），可以引入 **Arconia** 提供的集成模块：

```xml
<dependencyManagement>
    <dependencies>
        <dependency>
            <groupId>io.arconia</groupId>
            <artifactId>arconia-bom</artifactId>
            <!-- 请确认所选 Arconia BOM 版本与你的 Spring Boot / Spring AI 版本基线匹配 -->
            <version>0.34.0</version>
            <type>pom</type>
            <scope>import</scope>
        </dependency>
    </dependencies>
</dependencyManagement>

<dependencies>
    <!-- 直接实现 Spring AI DocumentReader 的 Docling 读取器 -->
    <dependency>
        <groupId>io.arconia</groupId>
        <artifactId>arconia-ai-docling-document-reader</artifactId>
    </dependency>
    <!-- 可选：本地开发或测试时自动通过 Testcontainers 拉起 Docling 容器 -->
    <dependency>
        <groupId>io.arconia</groupId>
        <artifactId>arconia-dev-services-docling</artifactId>
        <scope>test</scope>
    </dependency>
</dependencies>
```

在 `application.yml` 中配置外部 Docling 服务地址与轮询参数（若本地启用了 Dev Services 则无需手动填写 `api-url`）：

```yaml
arconia:
  docling:
    # api-url: http://localhost:5001
    async-poll-interval: 2s
    async-timeout: 5m
```

Java 中直接注入自动装配好的 `DoclingServeApi`，用 `DoclingDocumentReader` 读取本地文件或远程 URL：

```java
package com.llcoding.rag.docling;

import ai.docling.serve.api.DoclingServeApi;
import ai.docling.serve.api.convert.request.options.ConvertDocumentOptions;
import io.arconia.ai.docling.DoclingDocumentReader;
import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Service;

import java.util.List;

/**
 * 基于 Arconia DoclingDocumentReader 的开箱即用文档摄入示例。
 */
@Service
public class ArconiaDoclingIngestionService {

    private final DoclingServeApi doclingServeApi;
    private final VectorStore vectorStore;

    public ArconiaDoclingIngestionService(DoclingServeApi doclingServeApi, VectorStore vectorStore) {
        this.doclingServeApi = doclingServeApi;
        this.vectorStore = vectorStore;
    }

    /**
     * 通过 DoclingDocumentReader 直接解析并按结构化分块写入向量库。
     */
    public void ingestSample() {
        List<Document> documents = DoclingDocumentReader.builder()
                .doclingServeApi(doclingServeApi)
                .files(new ClassPathResource("documents/product-catalog.pdf"))
                .convertOptions(ConvertDocumentOptions.builder()
                        .doOcr(false)
                        .build())
                // 默认使用 Docling HierarchicalChunker；如需按 Embedding 模型 Token 上限切分，
                // 可进一步配置 .chunkerOptions(HybridChunkerOptions.builder()...)
                .build()
                .get();

        vectorStore.accept(documents);
    }
}
```

---

## 六、常见坑与避坑清单

1. **坑 1：拿处理普通文本的 HTTP 超时（5~10 秒）去调 Docling**
   - **现象**：十来页带表格的 PDF 还没解析完，Java 端就抛出 `HttpTimeoutException` 或前端报 `504 Gateway Timeout`。
   - **做法**：文档入库本来就是异步后台作业。一方面调大 `DoclingServeApi` 的超时配置（或采用 Docling Serve 的异步任务接口轮询结果），另一方面千万不要让用户上传接口同步阻塞等待解析完成，应写入任务队列（MQ/数据库任务表）由后台消费。
2. **坑 2：不管是不是扫描件，全量无脑开启 `doOcr(true)`**
   - **现象**：纯电子版 PDF（原本就内嵌了准确的文字流）开启 OCR 后，不仅单页耗时翻倍甚至数倍，还可能把原本清晰的代码、专有名词识别错字（如把 `0` 识别成 `O`）。
   - **做法**：默认对电子版文档关闭 OCR，仅对无文本层或文字极少的扫描 PDF 开启 OCR。
3. **坑 3：用 Docling 还原出了完整表格，转头被粗暴的固定字符数切分“腰斩”**
   - **现象**：Docling 辛苦把报价表转成了漂亮的 20 行 Markdown 表格，结果下游用一个按每 500 字符硬切的 `TextSplitter` 从第 8 行中间直接切断，后半张表失去表头语义。
   - **做法**：在方案 A 中尽量配合标题结构切分并适当放宽单块 Token 容量；在方案 B 中可结合 Docling 原生 `HybridChunkerOptions`，它会尽量保持同一结构单元与表头上下文不被破坏。
4. **坑 4：几十 MB 的 PDF 全用 `FileSource` 转 Base64 塞进内存**
   - **现象**：Base64 编码会使体积膨胀约 33%，并发上传几个大 PDF 直接触发 Spring Boot 进程内存抖动或 JSON 请求体超限。
   - **做法**：大文件优先落盘到对象存储（MinIO / S3 / OSS），通过 `HttpSource`（受控内网预签名 URL）或 `S3Source` 让 `docling-serve` 直接拉取，同时做好单文件大小与并发度限流。
5. **坑 5：把 `docling-serve` 和 Spring Boot 业务服务部署在同一个无隔离节点**
   - **现象**：后台批量导入 100 份历史 PDF 时，`docling-serve` 吃满所有 CPU 核心和内存，把同机器上的核心业务接口一起拖慢甚至 OOM。
   - **做法**：`docling-serve` 必须有独立的容器资源配额（CPU/Memory limits）和独立线程池/队列限流；大批量历史数据导入应错峰限速执行。
6. **坑 6：解析入库时忘了带上 `doc_id`、版本号和页码等元数据**
   - **现象**：文档更新后，没法把旧版本对应的切片从 `VectorStore` 里精准删掉，导致新旧文档一起被召回（可进一步参考 [Spring AI RAG 增量更新入门](/articles/spring-ai-rag-incremental-indexing-for-beginners) 与 [Spring AI RAG 引用溯源入门](/articles/spring-ai-rag-citations-for-beginners)）。
   - **做法**：在构建 `Document` 时必须统一注入 `doc_id`、`source`、`version` 等元数据，入库前先按 `doc_id` 清理旧切片再写入新切片。

---

## 七、实践建议：Java 团队接入的渐进式路线

1. **先做“抽样对比测试”，不要一上来全量替换**：挑出业务里最头疼的 5～10 份真实文档（双栏白皮书、跨页报价表、带截图的说明书），分别用 `PagePdfDocumentReader` 和 Docling 跑一遍，肉眼对比输出的纯文本与 Markdown 质量，确认收益后再决定投入部署。
2. **明确分层，按格式分流路由**：在 Java 入库网关按文件类型和特征做一次简单分流——`.md` / `.txt` 直接进原生读取器，普通小文档走轻量读取器，**复杂 PDF、Office 富排版文档和扫描件才路由给 Docling**。
3. **文档摄入异步化 + 文件哈希去重**：在入库前先计算文件 SHA-256 摘要；同一份文档未变更时不重复调用 Docling 浪费算力，大文件统一走异步作业并向前端展示“解析中 / 已就绪”状态。
4. **结合 RAG 评测闭环验证效果**：接入 Docling 后，用同一批业务测试问题跑一遍检索召回率对比，确保“表格型问题”和“跨栏长文问题”的命中率真正得到提升。

---

## 八、总结

在企业级 Java RAG 项目中，**解析质量决定了检索效果的天花板**：

- **问题根源**：传统的 `PagePdfDocumentReader` 和 `TikaDocumentReader` 只擅长抽取平铺文本，遇到双栏排版、合并单元格表格和扫描件时容易丢结构、丢顺序；
- **Docling 的价值**：通过版面分析、阅读顺序重建、TableFormer 表格识别与可插拔 OCR，把复杂文档还原成对大模型友好的结构化 Markdown 与层次切片；
- **Java 工程落地**：通过独立容器部署 `docling-serve`，Java 端既可以用官方 `docling-java`（`DoclingServeApi`）配合 Spring AI 原生 `MarkdownDocumentReader` 灵活接入，也可以在 Spring AI 2.0+ 体系中直接使用 Arconia `DoclingDocumentReader` 开箱即用；
- **生产底线**：做好超时与异步队列隔离、按需开启 OCR、保护表格切片完整性，并为所有切片打上可追溯、可清理的业务元数据。

---

## 九、参考资料

- [Docling 官方文档（Docling Documentation）](https://docling-project.github.io/docling/)
- [Docling GitHub 仓库（docling-project/docling）](https://github.com/docling-project/docling)
- [Docling Java 官方文档（docling-project/docling-java）](https://docling-project.github.io/docling-java/)
- [Docling Java GitHub 仓库与 Releases](https://github.com/docling-project/docling-java)
- [Docling Serve GitHub 仓库（服务端部署与 API）](https://github.com/docling-project/docling-serve)
- [Arconia 官方文档：Docling 集成与 DoclingDocumentReader](https://www.arconia.io/docs/arconia/latest/integrations/docling/)
- [Spring AI Reference - ETL Pipeline（DocumentReader / MarkdownDocumentReader）](https://docs.spring.io/spring-ai/reference/api/etl-pipeline.html)
