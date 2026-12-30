---
title: Spring AI ETL 文档摄入管道入门：先把知识喂对，再谈 RAG 回答质量
description: 面向有 Java 和 Spring Boot 基础、但 AI 经验较少的读者，系统讲清 Spring AI ETL Pipeline 的核心概念、适用边界、工程落地方式，以及文档摄入阶段最常见的坑。
date: 2026-07-01
tags:
  - Spring AI
  - ETL
  - RAG
  - Spring Boot
  - 向量数据库
category: RAG 与知识库检索
domain: rag-retrieval
level: L1-入门
articleType: guide
---

# Spring AI ETL 文档摄入管道入门：先把知识喂对，再谈 RAG 回答质量

很多 Java 团队刚开始做 AI 问答时，注意力通常都放在“怎么提问模型”“怎么做检索”“怎么减少幻觉”上，但真正上线后才发现，系统答得不稳，往往不是检索链路本身有多复杂，而是**知识在进入向量库之前就已经被处理坏了**。

最典型的几个问题是：

- PDF 读出来全是页眉页脚和乱码，正文反而不完整。
- 切片切得太碎，检索能命中关键词，却拼不出完整语义。
- 切片切得太大，一次把很多无关内容塞进上下文，成本和噪音一起上升。
- 元数据没设计好，后面无法按租户、文档类型、业务线做过滤检索。
- 文档更新后直接重复写入，结果向量库里同一份内容越来越多。

如果把 RAG 看成“问答链路”，那 ETL 更像是“知识入库链路”。**RAG 的下限，往往由 ETL 决定。**

这篇文章会面向 Java / Spring Boot 小白，重点讲清下面几件事：

1. Spring AI 的 ETL Pipeline 到底是什么。
2. `DocumentReader`、`DocumentTransformer`、`DocumentWriter` 分别负责什么。
3. 哪些场景适合先做标准 ETL，哪些场景不适合。
4. 如何在 Spring Boot 项目里落一条可维护的文档摄入链路。
5. 文档切片、元数据、增量更新这些地方最容易踩什么坑。

## 背景与问题

很多人第一次做 RAG，会先跑通这一条最短路径：

```text
本地文件
-> 读取文本
-> 按固定长度切片
-> 生成向量
-> 写入向量库
-> 检索
-> 拼到 Prompt
-> 模型回答
```

这个流程本身没有错，但它非常容易让人误以为：

> 只要能“入库成功”，后面回答质量问题主要就靠调模型和调检索。

现实里并不是这样。文档摄入阶段至少会直接影响四件事：

| 环节 | 做错后最常见的后果 |
| --- | --- |
| 文档读取 | 正文抽取不完整、格式噪音过多、表格语义丢失 |
| 文本切分 | 检索命中率低、上下文断裂、答案引用错误 |
| 元数据设计 | 无法过滤检索、无法做权限隔离、无法增量重建 |
| 写库策略 | 重复入库、旧版本残留、索引膨胀、成本上升 |

Spring AI 官方把这一段明确抽象成 **ETL Pipeline**。截至 **2026 年 7 月 1 日**，Spring AI 参考文档将 ETL 定义为从原始数据源流向结构化向量存储的处理框架，核心由 `DocumentReader`、`DocumentTransformer`、`DocumentWriter` 三类组件组成，用来创建、转换并存储 `Document`。这也是它在 RAG 场景下的数据工程基础。来源见文末参考资料。

这套抽象的价值很大，因为它把“喂数据”从一堆零散脚本，变成了可以测试、可以治理、可以迭代的工程链路。

## 先把核心概念讲清楚

### 1. ETL Pipeline 不等于“导入文件”

很多新手把 ETL 理解成“把 PDF 导进向量库”。这个理解太窄了。

Spring AI 语境下的 ETL，至少包括三层含义：

- Extract：从 PDF、Word、HTML、Markdown 等来源提取出 `Document`。
- Transform：对 `Document` 做切分、清洗、补充元数据、过滤无效内容。
- Load：把处理后的 `Document` 写入 `VectorStore`。

Spring AI 文档给出的最基础链路就是：

```java
vectorStore.write(tokenTextSplitter.split(pdfReader.read()));
```

这行代码看起来很短，但背后表达的是明确的工程边界：

- `pdfReader.read()` 负责读。
- `tokenTextSplitter.split(...)` 负责转。
- `vectorStore.write(...)` 负责写。

### 2. `DocumentReader` 是“把原材料读出来”

Spring AI 官方文档说明，`DocumentReader` 提供文档来源，本质上是 `Supplier<List<Document>>`。

你可以把它理解成：

- 输入是某种原始载体，例如 PDF、HTML、Markdown、文件系统、对象存储。
- 输出是 Spring AI 统一理解的 `Document` 列表。

对于初学者，最容易理解的是 `TikaDocumentReader`。截至当前 Spring AI API 文档，它基于 Apache Tika，可以从 PDF、DOC/DOCX、PPT/PPTX、HTML 等格式中提取文本。

这里要特别注意一个误区：

**“能读出来”不代表“读得适合检索”。**

比如很多 PDF 的页码、页眉、页脚、版权声明、目录导航，技术上都能读出来，但它们不一定适合直接参与后续向量化。

### 3. `DocumentTransformer` 是“把原材料加工成适合检索的形状”

Spring AI 官方文档把 `DocumentTransformer` 定义为 `Function<List<Document>, List<Document>>`。这意味着它不是只做“切片”，理论上还可以做：

- 按 token 切分。
- 清理噪音文本。
- 补充业务元数据。
- 删除空文档或超短文档。
- 做统一格式化。

新手最常见、也是最重要的转换器之一，就是 `TokenTextSplitter`。

截至当前 Spring AI API 文档，`TokenTextSplitter` 按 token 数量切分文本，并提供 builder，可配置 `chunkSize`、`minChunkSizeChars`、`minChunkLengthToEmbed`、`maxNumChunks`、`keepSeparator` 等参数。这里最重要的认知不是参数本身，而是：

> 切片不是“随便切”，而是在“召回率、语义完整性、上下文成本”之间做平衡。

### 4. `DocumentWriter` 是“把加工品真正写进下游存储”

Spring AI ETL 文档明确把 `DocumentWriter` 定义为 `Consumer<List<Document>>`，而 `VectorStore` 本身就是 `DocumentWriter` 的一个实现。

这意味着你完全可以把向量库写入理解为 ETL 的最后一步，而不是额外散落在业务代码里的一个数据库调用。

这层抽象的好处在于：

- 你可以在写入前统一做校验。
- 你可以按文档批次记录日志和统计。
- 你可以替换向量库实现，而不把读取、切分逻辑全部推倒重来。

## 适用场景与不适用场景

### 适合重点建设 ETL 的场景

- 你准备做企业知识库问答、内部文档问答、政策制度问答。
- 你的数据源不止一种格式，比如 PDF、Word、网页说明文档混在一起。
- 你未来需要按租户、业务线、文档类型做过滤检索。
- 你已经意识到“入库一次”不是结束，后面还会有更新、下线、重建。

### 暂时不适合一上来就做复杂 ETL 的场景

- 你现在只是验证一个 10 篇 Markdown 文档的小 Demo。
- 你的知识源非常稳定，而且只有一种纯文本格式。
- 当前最大问题不是数据处理，而是你连最基本的向量检索链路都还没跑通。

一句话概括：

**当你开始把 RAG 当成真实系统，而不是一次性实验时，ETL 就该从“脚本”升级为“正式链路”。**

## 工程落地思路

下面给一条更适合 Java / Spring Boot 团队落地的最小工程方案。

### 第一步：先约定统一的文档元数据

在真正写代码前，先想清楚 `Document` 要带哪些元数据。常见且实用的包括：

| 字段 | 用途 |
| --- | --- |
| `documentId` | 标识一份源文档，便于增量更新和删除旧数据 |
| `sourcePath` | 记录来源路径，便于排查问题 |
| `tenantId` | 做租户隔离检索 |
| `bizType` | 按业务域过滤，例如“产品文档”“制度规范” |
| `version` | 控制新旧版本替换 |
| `chunkIndex` | 记录切片序号，便于定位上下文 |

很多团队后面检索效果不好，不是 embedding 模型不行，而是前面根本没给出足够的业务过滤条件。

### 第二步：把“读取”和“清洗”看成两个阶段

不要把 `DocumentReader` 读出来的内容直接写库。更稳妥的顺序通常是：

1. 读取原始 `Document`。
2. 清理页眉页脚、空白块、重复段落。
3. 补充统一元数据。
4. 再执行切片。
5. 最后写入向量库。

这背后的原因很简单：

- 先清洗再切片，能避免噪音被切成很多无效 chunk。
- 先补元数据再切片，能让每个 chunk 继承一致的业务上下文。

### 第三步：把切片参数当成“业务参数”，不要凭感觉写死

新手特别容易直接写：

```java
new TokenTextSplitter()
```

然后完全不管切片策略。

更稳妥的方式是把这些参数显式配置化：

- 单块目标大小。
- 最小可嵌入长度。
- 最大切片数量。
- 是否保留分隔符。

因为不同文档类型的最佳策略不同：

- FAQ、制度条款适合更小更规整的切片。
- 技术设计文档通常需要更长的上下文。
- API 文档如果切得太碎，方法说明和参数说明会被拆开。

### 第四步：把“重复写入”和“旧数据残留”当成正式问题处理

RAG 项目非常容易出现一个隐藏 bug：

同一份文档每次重建索引都重新 add 一遍，但旧向量没有删除。

最后结果是：

- 检索重复命中同一内容。
- 向量库越来越大。
- 成本变高。
- 结果越来越噪。

所以正式项目至少要明确一种策略：

- 全量重建：先删再写。
- 增量更新：按 `documentId` / `version` 定位替换。
- 软删除下线：先标记不可检索，再异步清理。

## Spring Boot + Spring AI 代码示例

下面的示例重点不是追求“大而全”，而是演示一条新手能读懂、也适合后续扩展的摄入链路。

说明：

- 代码基于 Spring AI 官方当前文档中的 ETL 抽象与 API 命名思路。
- 截至 **2026 年 7 月 1 日**，Spring AI Getting Started 文档写明 `2.0.x` 支持 Spring Boot `4.0.x` 和 `4.1.x`。
- 如果你的项目仍在 Spring Boot 3 / Spring AI 1.x 上，具体 starter 名称、包路径和 builder 细节可能有差异，编码前应以你项目实际版本文档为准。

### 1. 依赖示例

```xml
<dependencyManagement>
    <dependencies>
        <dependency>
            <groupId>org.springframework.ai</groupId>
            <artifactId>spring-ai-bom</artifactId>
            <version>2.0.0</version>
            <type>pom</type>
            <scope>import</scope>
        </dependency>
    </dependencies>
</dependencyManagement>

<dependencies>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-vector-store-pgvector</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-document-reader-tika</artifactId>
    </dependency>
</dependencies>
```

这里的重点不是“必须用 OpenAI + PGvector”，而是演示：

- 有一个 embedding / model 侧依赖。
- 有一个向量库依赖。
- 有一个文档读取器依赖。

### 2. 定义摄入配置

```java
package com.llcoding.blog.etl;

import org.springframework.ai.transformer.splitter.TokenTextSplitter;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * 文档摄入链路配置类。
 * <p>
 * 负责集中管理 ETL 中最关键的切片参数，
 * 避免切片策略散落在业务代码中，后续便于统一调优。
 * </p>
 */
@Configuration
public class KnowledgeIngestionConfig {

    /**
     * 创建基于 token 的文本切分器。
     * <p>
     * 该切分器用于把长文档拆分为适合向量化和检索的文档块。
     * 这里的参数是演示值，真实项目应结合文档类型、检索效果和成本观察持续调整。
     * </p>
     *
     * @return 文本切分器
     */
    @Bean
    public TokenTextSplitter tokenTextSplitter() {
        return TokenTextSplitter.builder()
            // MAIN: 控制单个 chunk 的目标 token 规模，避免块过大导致噪音增多
            .withChunkSize(350)
            // MAIN: 太短的文本块通常语义不完整，不值得进入向量库
            .withMinChunkLengthToEmbed(30)
            // MAIN: 为避免异常文档被切出过多 chunk，对单文档切片数量做上限约束
            .withMaxNumChunks(200)
            .withKeepSeparator(true)
            .build();
    }
}
```

### 3. 定义文档摄入服务

```java
package com.llcoding.blog.etl;

import cn.hutool.core.util.StrUtil;
import java.util.List;
import java.util.Map;
import java.util.stream.IntStream;
import org.springframework.ai.document.Document;
import org.springframework.ai.reader.tika.TikaDocumentReader;
import org.springframework.ai.transformer.splitter.TokenTextSplitter;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.core.io.FileSystemResource;
import org.springframework.stereotype.Service;

/**
 * 知识库文档摄入服务。
 * <p>
 * 负责将本地文档读取、清洗、补充元数据、切片并写入向量库。
 * 核心协作对象包括 TikaDocumentReader、TokenTextSplitter 和 VectorStore。
 * </p>
 */
@Service
public class KnowledgeDocumentIngestionService {

    private final TokenTextSplitter tokenTextSplitter;
    private final VectorStore vectorStore;

    public KnowledgeDocumentIngestionService(TokenTextSplitter tokenTextSplitter, VectorStore vectorStore) {
        this.tokenTextSplitter = tokenTextSplitter;
        this.vectorStore = vectorStore;
    }

    /**
     * 将指定文件摄入知识库。
     *
     * @param filePath 文档绝对路径
     * @param documentId 源文档唯一标识，用于后续更新、删除和排查
     * @param bizType 文档业务类型，例如 product-manual、policy、faq
     */
    public void ingest(String filePath, String documentId, String bizType) {
        TikaDocumentReader reader = new TikaDocumentReader(new FileSystemResource(filePath));

        List<Document> normalizedDocuments = reader.read().stream()
            // MAIN: 先清理无意义空白，避免空文档和超短噪音进入后续切片流程
            .map(document -> new Document(
                StrUtil.trim(document.getText()),
                Map.of(
                    "documentId", documentId,
                    "sourcePath", filePath,
                    "bizType", bizType
                )))
            .filter(document -> StrUtil.isNotBlank(document.getText()))
            .toList();

        List<Document> chunks = tokenTextSplitter.apply(normalizedDocuments);

        List<Document> enrichedChunks = IntStream.range(0, chunks.size())
            .mapToObj(index -> new Document(
                chunks.get(index).getText(),
                Map.of(
                    "documentId", documentId,
                    "sourcePath", filePath,
                    "bizType", bizType,
                    "chunkIndex", index
                )))
            .toList();

        // MAIN: 正式项目里建议在写入前先按 documentId 删除旧版本，
        // 这里为了突出摄入主线，只保留写入动作本身
        vectorStore.write(enrichedChunks);
    }
}
```

这段代码最值得初学者理解的是几个工程判断：

- 不要把读取、切片、写库全塞进 Controller。
- 不要读出来就直接写库，至少先做一次文本清洗。
- 元数据不是附属品，而是后面过滤检索和增量治理的基础。
- `chunkIndex` 这种字段看起来普通，但后面排查“为什么这个答案引用了这段话”时很有用。

### 4. 启动摄入任务示例

```java
package com.llcoding.blog.etl;

import org.springframework.boot.CommandLineRunner;
import org.springframework.stereotype.Component;

/**
 * 示例摄入任务。
 * <p>
 * 用于演示应用启动后如何触发一次文档摄入。
 * 真实项目中更常见的做法是接成后台任务、管理页面按钮或定时任务。
 * </p>
 */
@Component
public class KnowledgeIngestionRunner implements CommandLineRunner {

    private final KnowledgeDocumentIngestionService knowledgeDocumentIngestionService;

    public KnowledgeIngestionRunner(KnowledgeDocumentIngestionService knowledgeDocumentIngestionService) {
        this.knowledgeDocumentIngestionService = knowledgeDocumentIngestionService;
    }

    /**
     * 执行演示摄入。
     *
     * @param args 启动参数
     */
    @Override
    public void run(String... args) {
        knowledgeDocumentIngestionService.ingest(
            "D:/knowledge/product/退款流程说明.pdf",
            "refund-process-v1",
            "product-manual"
        );
    }
}
```

## 常见坑

### 1. 只关心“是否入库成功”，不关心“入库内容是否可检索”

这几乎是最常见的误区。

很多团队看到程序没报错、向量库条数上涨，就觉得链路成功了。但真正应该关注的是：

- 抽取后的正文是否完整。
- 切片边界是否保留了语义。
- 元数据是否足够支撑过滤。
- 检索命中的 chunk 是否真的能单独解释问题。

### 2. 所有文档都用一套切片参数

FAQ、制度文档、接口文档、长篇设计文档，很可能不适合完全相同的切片策略。

如果你把所有文档都用一个固定 `chunkSize` 处理，常见结果是：

- FAQ 被切得过大，噪音太多。
- 设计文档被切得过碎，语义断裂。

### 3. 忽略元数据，后面只能“全库盲检索”

如果你没有提前设计元数据，后面很可能无法做到：

- 按租户过滤。
- 按文档类型过滤。
- 按版本替换旧数据。
- 删除某一份源文档对应的全部 chunks。

这类问题一开始不明显，但知识库一旦变大，就会立刻暴露。

### 4. 文档更新只追加，不替换

这会让同一主题的旧版本、新版本长期并存，模型拿到的上下文相互冲突。

最终你会看到一种很难排查的现象：

> 回答不是完全错，而是“半新半旧”。

### 5. 过早追求复杂解析，而忽略最小可用链路

有些团队刚开始就想把：

- 表格结构还原
- 图片 OCR
- 多栏版面识别
- 页码引用

一次性做全。

这些方向不是不重要，但对大多数初学项目来说，先把“文本抽取稳定、切片合理、元数据完整、增量更新明确”做好，收益更高。

## 实践建议

### 建议一：先做小规模人工抽检

每次新增一种文档格式后，不要立刻全量导入。先抽 3 到 5 份文档，人工检查：

- 读取结果是否正常。
- 切片是否符合语义边界。
- 元数据是否完整。
- 检索是否能命中正确 chunk。

### 建议二：给摄入链路打日志和统计

至少记录这些信息：

- 源文档标识。
- 原始文档数。
- 切片后文档数。
- 平均 chunk 长度。
- 写库耗时。

这能帮助你快速发现“某次导入为什么突然多出几万块切片”这种异常。

### 建议三：先把文档摄入做成可重复执行

真实项目里，知识库不是一次性建完就结束，而是会持续更新。所以你最好从一开始就考虑：

- 同一文档重复导入怎么办。
- 老版本怎么清理。
- 某类文档批量失效时怎么下线。

### 建议四：把 ETL 和问答链路分开治理

不要把“摄入问题”和“问答问题”混在一起分析。

更好的排查顺序通常是：

1. 先看文档是否被正确读出。
2. 再看切片是否合理。
3. 再看检索是否命中。
4. 最后看 Prompt 和模型输出。

这样你才不会把所有问题都误判成“模型不稳定”。

## 总结

对很多刚入门的 Java / Spring Boot 团队来说，RAG 的第一个门槛并不是“怎么把模型接起来”，而是：

**怎么把企业知识以适合检索、适合治理、适合长期维护的方式送进系统。**

Spring AI 的 ETL Pipeline 之所以重要，不是因为它多高级，而是因为它把这件事拆成了清晰的工程职责：

- `DocumentReader` 负责读。
- `DocumentTransformer` 负责转。
- `DocumentWriter` 负责写。

理解了这三层边界，你后面做知识库问答时就更容易建立正确心智：

- 回答差，不一定是模型差。
- 检索差，不一定是向量库差。
- 很多问题，其实在“文档还没入库之前”就已经决定了。

如果你已经准备做 Spring AI RAG，真正值得先补的一课，通常不是更复杂的 Agent 编排，而是先把文档摄入这条基础链路做扎实。

## 参考资料

- [Spring AI Reference: ETL Pipeline](https://docs.spring.io/spring-ai/reference/api/etl-pipeline.html)
- [Spring AI Reference: Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Spring AI Reference: Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [Spring AI Getting Started](https://docs.spring.io/spring-ai/reference/getting-started.html)
- [Spring AI API: TikaDocumentReader](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/reader/tika/TikaDocumentReader.html)
- [Spring AI API: TokenTextSplitter](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/transformer/splitter/TokenTextSplitter.html)
