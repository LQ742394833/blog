---
title: Spring AI 文本切分入门：别让 RAG 在第一步就把文档切坏
description: 面向有 Java 和 Spring Boot 基础、但刚接触 AI 工程的读者，系统讲清 Spring AI 文本切分为什么决定 RAG 上限、应该怎么做、什么时候不该做复杂切分。
date: 2026-07-07
tags:
  - Spring AI
  - RAG
  - Chunking
  - Java
  - Spring Boot
category: RAG 与知识库检索
domain: rag-retrieval
level: L1-入门
articleType: guide
---

# Spring AI 文本切分入门：别让 RAG 在第一步就把文档切坏

很多 Java 团队刚开始做 RAG 时，注意力往往都放在向量库、Embedding 模型、重排模型和提示词上，但真正把效果拉开的，常常是更早的一步：

**你是怎么把原始文档切成一块一块的。**

这一步通常叫做 **文本切分**，也常被叫做 **Chunking**。  
如果切得太粗，检索时很容易把一大段无关内容一起带回来；如果切得太碎，语义上下文又会断裂，模型拿到的信息像散页笔记，能检到也不一定能答对。

对于刚入门的读者，可以先记住一句话：

> RAG 不是“先把文档塞进向量库就行”，而是“先把文档切对，再谈检索效果”。

本文结合 **Spring AI 官方文档** 和工程实践，专门讲清下面几件事：

- 为什么文本切分会直接影响 RAG 质量
- Spring AI 当前怎么做文本切分
- 什么场景适合简单切分，什么场景需要更精细的策略
- Java / Spring Boot 项目里应该怎么落地
- 初学者最常踩的坑是什么

## 背景与问题

先看一个典型场景。

假设你有一份企业内部知识文档，内容大概是：

1. 产品介绍
2. 计费规则
3. 开票流程
4. 退款条件
5. 客服联系方式

如果你把整篇文档直接作为一个大块写入向量库，会有几个问题：

- 一次检索返回的内容太大，噪音很多
- 不同主题被混在一起，相关性会被冲淡
- 后续拼接进提示词时，会浪费上下文窗口和 token 预算

但如果你反过来，每 30 个字切一块，也会出问题：

- 一个完整规则被拆散
- 标题和正文被切开
- 检索命中的是半句、残句，模型难以稳定组织答案

所以文本切分的本质不是“把大文本切小”，而是：

**在“可检索”与“保语义”之间找平衡。**

Spring AI 官方在 ETL Pipeline 文档中把 `TextSplitter` 定义为一个帮助文档适配模型上下文窗口的抽象基类，而 `TokenTextSplitter` 是其常见实现，用 token 数来控制切分粒度。这说明在 Spring AI 里，文本切分本来就不是附属功能，而是文档摄入链路里的核心步骤。

## 先把核心概念讲明白

### 1. 什么是 Chunk

`Chunk` 就是一段被切出来、可以单独参与 embedding、索引和检索的小文本。

一个 chunk 通常会进入这样的链路：

1. 原始文档被读取出来
2. 文档被切成多个 chunk
3. 每个 chunk 生成向量
4. 向量与原文一起存入向量库
5. 用户提问时，系统检索最相关的 chunk
6. 把这些 chunk 作为上下文交给大模型生成答案

所以你最终喂给模型的，通常不是“整篇文档”，而是“若干个被检索出来的 chunk”。

### 2. 为什么不能只看字符数

很多初学者会先想：“那我就每 1000 个字切一段不就好了？”

问题在于，大模型和 embedding 模型真正受限的往往不是“字数”，而是 **token 数**。  
同样长度的中文、英文、代码、JSON、表格文本，token 分布可能差异很大。

Spring AI 官方文档里提供的 `TokenTextSplitter`，就是按 token 粒度切分，并支持不同编码类型，例如：

- `CL100K_BASE`
- `P50K_BASE`
- `O200K_BASE`

这意味着在工程实践里，**优先按 token 维度设计切分策略，通常比只按字符数更靠谱**。

### 3. 什么是 overlap

`overlap` 可以理解为“相邻 chunk 之间保留一部分重叠内容”。

它的作用是避免一个重要语义点刚好落在边界上，被硬生生切断。例如：

- chunk A 末尾有“退款前提”
- chunk B 开头有“需在支付后 7 天内发起申请”

如果没有重叠，这个规则会被分成两半；有一定 overlap 后，检索命中其中一块时，更容易把完整语义一起带回来。

但 overlap 也不是越大越好，因为它会带来：

- 重复存储
- 重复检索
- 提示词里重复上下文增多

所以 overlap 是一个典型的“够用就好”的参数。

## Spring AI 当前怎么做文本切分

截至 **2026-07-07**，Spring AI 官方参考文档在 ETL Pipeline 中给出的文本切分能力，最直接的是 `TokenTextSplitter`。

官方示例显示，它支持通过 builder 进行参数配置，常见参数包括：

- `withChunkSize`
- `withMinChunkSizeChars`
- `withMinChunkLengthToEmbed`
- `withMaxNumChunks`
- `withKeepSeparator`
- `withEncodingType`

对初学者来说，可以先这样理解这些参数：

| 参数 | 作用 | 适合先怎么理解 |
| --- | --- | --- |
| `withChunkSize` | 控制单个 chunk 的目标 token 大小 | 最核心的粒度开关 |
| `withMinChunkSizeChars` | 控制过短文本不要被切得太零碎 | 防止碎片化 |
| `withMinChunkLengthToEmbed` | 太短的内容不值得进入 embedding | 减少噪音块 |
| `withMaxNumChunks` | 限制单文档最多切出多少块 | 防止极端文档炸裂 |
| `withKeepSeparator` | 是否保留分隔符 | 有助于保留原文结构 |
| `withEncodingType` | 指定 token 编码方式 | 尽量与实际模型生态一致 |

这类参数没有“全场景唯一最佳值”，它们本质上是为了让你根据文档类型做权衡。

## 适用场景与不适用场景

### 适合重点做文本切分优化的场景

#### 1. 文档明显偏长

比如：

- 产品手册
- API 文档
- 运维手册
- 制度规范
- 招投标文件

这类文档主题跨度大、层级深，如果不切分，检索几乎一定会把很多无关信息一起带回来。

#### 2. 文档结构天然分层

比如有明确的：

- 标题
- 小节
- 列表
- 表格说明
- FAQ

这类内容非常适合围绕语义边界切分，而不是机械按固定长度乱切。

#### 3. 你已经遇到“检到了但答不准”

这往往不是只有模型问题，也可能是 chunk 本身的问题，例如：

- 检索命中的块太大，噪音太多
- 检索命中的块太碎，关键上下文缺失
- 同一问题需要的规则被拆到两个块里

### 不适合一上来就做复杂切分的场景

#### 1. 数据集很小

如果你只是做一个几十条 FAQ 的知识问答，先别急着引入复杂切分策略。  
这时更应该先验证：

- 基础检索能不能跑通
- 文档清洗是否干净
- metadata 过滤是否合理

#### 2. 文档本身已经很短

例如每条数据本来就是一段独立说明、一个工单摘要、一条知识卡片。  
这时强行再切，只会把原本完整的信息切坏。

#### 3. 你当前的问题出在别处

如果真正的问题是：

- OCR 识别质量差
- PDF 解析错位
- metadata 丢失
- 检索阈值设置不合理

那单靠调 chunk size 并不能解决根因。

## 一个适合小白理解的工程落地思路

对于 Java / Spring Boot 团队，我更建议按下面顺序落地，而不是一开始就追求“最先进策略”。

### 第一步：先按文档类型分层

不要把所有内容都用一套切分参数处理。

最少也应该先区分：

- 纯说明文档
- API / 技术文档
- 规则制度类文档
- 表格导出或半结构化文本

因为它们的自然边界完全不同。

### 第二步：先用简单、可解释的策略起步

初期建议优先使用：

- 基于 token 大小的切分
- 配合少量 overlap
- 保留分隔符

原因很简单：

- 容易理解
- 容易调参
- 容易复盘

先把基础效果做稳定，比一开始上复杂语义切分更重要。

### 第三步：用“问答效果”而不是“感觉”调参数

不要靠主观印象决定 chunk size。  
正确做法应该是准备一批真实问题，然后比较不同参数下的：

- 检索命中率
- 回答准确率
- 上下文长度
- 成本和延迟

如果没有评测集，你很容易陷入“看起来更高级，所以应该更好”的错觉。

## Java / Spring Boot 代码示例

下面给一个贴近 Spring AI 的最小示例，重点展示如何在文档摄入阶段进行文本切分。

### 1. Maven 依赖

如果你已经在做 Spring AI 的基础 RAG，这类依赖通常是常见组合：

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter</artifactId>
    </dependency>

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
        <artifactId>spring-ai-tika-document-reader</artifactId>
    </dependency>
</dependencies>
```

上面只是演示一个常见组合。  
如果你的项目用的不是 OpenAI 或 PGvector，而是别的模型和向量库，切分思路本身并不变。

### 2. application.yml 示例

```yaml
spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      embedding:
        options:
          model: text-embedding-3-small
    vectorstore:
      pgvector:
        initialize-schema: false
  datasource:
    url: jdbc:postgresql://localhost:5432/blog_ai
    username: postgres
    password: postgres
```

这里故意不把重点放在向量库配置细节上，因为本文关注的是“切分”，不是完整 RAG 搭建。

### 3. 文档切分与写库示例

```java
package com.llcoding.blog.rag;

import java.util.List;

import org.springframework.ai.document.Document;
import org.springframework.ai.reader.tika.TikaDocumentReader;
import org.springframework.ai.transformer.splitter.TokenTextSplitter;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.core.io.Resource;
import org.springframework.stereotype.Service;

/**
 * 知识库文档摄入服务。
 * <p>
 * 负责读取原始文档、执行文本切分，并将切分后的文档块写入向量库。
 * 这里的重点不是一次性做复杂抽象，而是先把文档切分这一步稳定落地，
 * 便于后续围绕命中率和回答质量持续调优。
 * </p>
 */
@Service
public class KnowledgeIngestionService {

    private final VectorStore vectorStore;

    public KnowledgeIngestionService(VectorStore vectorStore) {
        this.vectorStore = vectorStore;
    }

    /**
     * 读取并导入单个知识文档。
     *
     * @param resource 原始知识文档资源
     */
    public void ingest(Resource resource) {
        TikaDocumentReader reader = new TikaDocumentReader(resource);
        List<Document> originalDocuments = reader.read();

        TokenTextSplitter splitter = TokenTextSplitter.builder()
                // MAIN: 控制单个块的目标 token 大小，先从中等粒度开始更容易调参。
                .withChunkSize(800)
                // MAIN: 防止切出过短碎片，避免检索结果像“半句摘要”。
                .withMinChunkSizeChars(350)
                // MAIN: 太短的块通常缺乏检索价值，没有必要进入 embedding。
                .withMinChunkLengthToEmbed(20)
                // MAIN: 极端文档需要限制最多切块数量，避免一次摄入产生失控数据量。
                .withMaxNumChunks(2000)
                // MAIN: 保留分隔符有助于维持原始结构和阅读连贯性。
                .withKeepSeparator(true)
                .build();

        List<Document> chunks = splitter.apply(originalDocuments);

        this.vectorStore.add(chunks);
    }
}
```

这段代码最重要的不是“参数值本身”，而是它体现了一种工程姿势：

- 先把切分步骤显式放进摄入流程
- 参数先取保守值
- 后续围绕实际问答结果做调优

### 4. 一个更贴近业务的调参思路

如果你的文档是“制度规则 + 条件说明”，可以先尝试：

- chunk size 稍微小一点，减少噪音
- 保留标题和分隔符
- 加少量 overlap

如果你的文档是“产品说明书 + 连续正文”，可以先尝试：

- chunk size 稍微大一点，保留上下文
- 避免切得过碎

所以不要问“800 一定对不对”，而要问：

> 对我这类文档，检索回来的一块文本，是否刚好足够支撑回答？

## 常见坑

## 1. 把 chunk size 当成越大越好

大块文本的确能保留更多上下文，但它也会把更多无关内容一起带回来。  
检索像是“找段落”，不是“搬全文”。块太大，相关性分数会被噪音稀释。

Pinecone 在 chunking 相关文章里也强调，chunking 的目标之一，是让返回内容既足够表达语义，又不要夹带太多无关信息。这和很多团队的直觉正好相反。

## 2. 把 chunk 切得过碎

另一个极端是过度碎片化。  
表面上看，块越小越精准；但块太小以后：

- 标题和正文分离
- 条件和结论分离
- 步骤和前提分离

最终模型拿到的是一堆零散碎片，不是能支撑回答的上下文。

## 3. 忽略文档结构

如果原文里已经有：

- 一级标题
- 二级标题
- 编号列表
- 表格标题

那这些结构本身就是很重要的语义边界。  
完全机械地按固定长度切分，通常会比“沿结构边界切”更容易造成语义损伤。

## 4. 没做真实问题回放

很多团队只看“切了多少块”“写库成功没”，却不看真实问答效果。  
这会导致参数调整缺少反馈闭环。

更靠谱的做法是维护一组真实问题，例如：

- 退款时限是多少
- 发票类型支持哪些
- 某接口鉴权失败该怎么处理

每次调参后用这批问题回放，观察命中块和回答质量。

## 5. 误以为切分是一次性工作

文本切分不是项目初始化时调一次就永远结束。

只要下面任意一个条件发生变化，就值得重新评估：

- 文档类型变了
- embedding 模型变了
- 检索策略变了
- 业务问题分布变了

## 实践建议

### 1. 新手先从“中等块 + 少量重叠”起步

不要一开始就做极端参数实验。  
先从易理解、易复盘的策略开始，更利于建立正确判断。

### 2. 按文档类型维护不同切分方案

FAQ、制度文档、API 文档、日志汇总，最好不要共用完全一样的参数。  
这通常比你在一套参数上疯狂微调更有效。

### 3. 把切分结果可视化

最简单的做法就是把 chunk 导出几条看看：

- 每块有多长
- 是否在奇怪位置断开
- 是否把标题和正文拆散了
- 是否存在大量只有一句话的碎片

很多问题肉眼一看就能发现。

### 4. 让评测和切分联动

如果你已经在项目里做了问答评测，就把切分参数也纳入评测维度。  
不要只评模型，不评数据摄入策略。

### 5. 不确定时，优先选择更容易解释的方案

对工程团队来说，能解释、能复现、能稳定迭代，通常比“看起来更高级”更重要。

## 总结

文本切分看起来只是 RAG 里的一个小环节，但它其实决定了后续很多事情的上限：

- 检索能不能命中真正相关的信息
- 提示词上下文会不会混入太多噪音
- 大模型能不能拿到完整、连贯、可回答的材料

对于 Java / Spring Boot 初学者，可以先记住这条落地顺序：

1. 先把文档读取和切分明确放进摄入链路
2. 先用 Spring AI 的 `TokenTextSplitter` 跑通基本流程
3. 再围绕真实问题逐步调 chunk size、最短长度和重叠策略
4. 最后再考虑更复杂的结构化或语义化切分

一句话总结：

> **RAG 效果差，别只怀疑模型和向量库，先看看你是不是在第一步就把文档切坏了。**

## 参考资料

- [Spring AI 官方文档：ETL Pipeline](https://docs.spring.io/spring-ai/reference/api/etl-pipeline.html)
- [Spring AI 官方文档：Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Pinecone：Chunking Strategies for LLM Applications](https://www.pinecone.io/learn/chunking-strategies/)
