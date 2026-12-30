---
title: Spring AI 多模态 RAG 入门：让知识库看懂截图、图表和表格图片
description: 面向 Java 与 Spring Boot 开发者，讲清图片进知识库的三种模式，重点落地"描述索引"方案：用 Spring AI 多模态消息生成图片描述、检索命中后把原图交给模型回答。
date: 2026-10-12
tags:
  - Spring AI
  - 多模态
  - RAG
  - Java
  - 向量数据库
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI 多模态 RAG 入门：让知识库看懂截图、图表和表格图片

按[《Spring AI RAG 入门》](/articles/spring-ai-rag-for-beginners)搭建的知识库有一个隐含假设：**知识都能转成文字**。但企业知识库的真实形态往往不是这样——产品手册里的架构图和流程图、季度报告里的数据表格截图、故障工单里贴的报错弹窗、测试报告里的性能曲线。这些图片在纯文本 RAG 管道里会以三种方式失败：摄入时被忽略、只留下文件名和一句标题、或者检索命中后模型面对"用户问题和一张它没见过的图"答不出内容。

[《Spring AI 多模态入门》](/articles/spring-ai-multimodal-for-beginners)已经讲过如何把图片放进**单次**对话请求让模型"看懂"，本文往前走一步：把图片作为**可检索的知识**放进向量库——用户用自然语言提问，系统检索到相关图片，再把原图连同问题交给模型回答。这就是多模态 RAG，本文以 Spring AI 2.0.x 为背景，讲清三种实现模式，重点落地其中 Java 生态最成熟的"描述索引"方案。

## 一、背景与问题：图片在文本 RAG 管道里的三种下场

先看纯文本管道对图片的处理现状：

```text
文档摄入管道（ETL）
  → 读 PDF / Markdown / 网页
  → 提取文本、切分
  → 嵌入、入库
       ↑ 图片在这一路上被丢掉，或者只留下 alt 文本和文件名
```

后果按严重程度排列：

1. **信息彻底丢失**：架构图、流程图承载的"系统怎么工作"的知识完全进不了知识库，用户问"这个系统的部署拓扑是什么"，检索不到任何相关内容；
2. **描述太弱，检索不到**：只剩"图 3-2 系统架构图"这种标题，用户换任何自然语言的问法都匹配不上；
3. **检索到了也答不出**：即使命中了包含图片的文档，回答环节模型看到的仍是文字片段，图表里的关键数字（增长率、阈值、耗时）无从得知。

问题的本质是：**检索的键是文本，而知识的载体是像素**。多模态 RAG 要解决的就是把这两者接起来。

## 二、核心概念：图片进知识库的三种模式

### 1. 描述索引（Caption-based）：索引描述，回答看原图

这是 Java 生态最成熟、本文重点落地的模式。分两个阶段：

```text
【摄入阶段（离线）】
图片 → 多模态模型生成"检索友好"的文字描述
     → 嵌入描述文本
     → 向量库入库（描述作为正文，原图存储地址放进 metadata）

【回答阶段（在线）】
用户问题 → 向量检索命中图片条目
         → 从 metadata 取回原图
         → 把原图 + 用户问题一起交给多模态模型 → 回答
```

理解这个模式的关键是一句话：**索引的是描述，回答时看的是原图**。描述不需要事无巨细——它只承担"让用户的问法能匹配上这张图"的职责；图表里的具体数字、布局细节，回答阶段由模型直接看原图获得。这样描述生成的一次性成本换来持续的检索能力，精度问题则不依赖描述的质量。

### 2. 图文联合嵌入：直接用向量找图片

CLIP 类模型把图片和文本映射到同一个向量空间，理论上可以"文本向量直接搜图片向量"，省掉描述环节。需要如实说明现状：**主流大模型服务商目前不提供通用的图片 Embedding API，Spring AI 的 `EmbeddingModel` 抽象也以文本嵌入为主**，Java 生态要自部署 CLIP 类模型并自建检索层，工程成本明显更高。这条路线值得关注，但以当前生态，不建议作为 Java 团队的首选。

### 3. 结构化抽取：表格转文字

表格截图是特殊的一类：它的信息密度高、行列关系强，用自然语言描述容易丢失结构。更合适的做法是摄入时用多模态模型把表格**转成 Markdown 表格或结构化 JSON**（配合[结构化输出](/articles/spring-ai-structured-output-for-beginners)），以文本形式入库。检索命中后，模型阅读的是还原出来的表格文本，数字精度有保障。

### 三种模式对比

| 模式 | 摄入成本 | 检索质量 | 回答精度 | Java 生态成熟度 |
| :--- | :--- | :--- | :--- | :--- |
| 描述索引 | 每图一次多模态调用 | 取决于描述质量 | 高（模型直接看原图） | 高，纯 Spring AI 可落地 |
| 图文联合嵌入 | 自部署模型 | 中，取决于模型 | 中 | 低，需自建基础设施 |
| 结构化抽取 | 每表一次多模态调用 | 高（表格文本天然可检索） | 高（数字保真） | 高 |

三者不互斥：一个文档里图表用描述索引、数据表用结构化抽取，是常见的组合。

## 三、适用场景与不适用场景

**适合多模态 RAG：**

- **图文混排的知识库**：产品手册、运维文档、培训材料里图片承载不可替代的信息；
- **截图类工单与案例库**：报错截图、配置界面截图是排查问题的核心线索；
- **图表问答需求明确**："上一季度增长率是多少""哪个版本延迟最高"这类问题的答案在图表里；
- **图片规模可控**（数千到数十万张）：摄入成本一次性可预算。

**不适合：**

- **纯文本知识库**：没有图片就别为图片建管道，文本 RAG 加[文本切分优化](/articles/spring-ai-text-splitting-for-beginners)收益更直接；
- **图片无信息量**：logo、装饰图、背景图，生成了描述也检索不到，白白花调用费；
- **实时视频流或超大规模图片库**（千万级以上）：摄入成本和描述质量都会失控；
- **对图片隐私极度敏感且无法脱敏的场景**：截图里的个人信息会被写进描述文本，先做脱敏再谈入库。

## 四、工程落地：Spring AI 描述索引方案

落地分两段：离线的**摄入管道**和在线的**检索回答**。整体架构：

```text
对象存储（原图，稳定 URI）
      ↕ metadata 记录 URI
向量库（描述文本的向量 + 图片元数据）
      ↕ 检索命中
多模态模型（回答时看原图）
```

### 1. 摄入管道：生成"检索友好"的描述

```java
/**
 * 图片知识摄入服务：用多模态模型生成检索友好的描述，
 * 描述文本作为向量入库内容，原图存储地址与图片类型放入 metadata。
 */
@Component
public class ImageKnowledgeIngestor {

    private final ChatClient chatClient;
    private final VectorStore vectorStore;

    public ImageKnowledgeIngestor(ChatClient.Builder chatClientBuilder, VectorStore vectorStore) {
        this.chatClient = chatClientBuilder.build();
        this.vectorStore = vectorStore;
    }

    /**
     * MAIN：摄入一张图片知识。
     * 关键约束：描述提示词必须要求"图表类型 + 关键数字 + 核心结论"，
     * 并禁止模型编造读不清的内容——描述会进索引，一次幻觉就是永久污染。
     *
     * @param imageUri   原图在对象存储中的稳定 URI
     * @param imageBytes 图片内容
     * @param mimeType   图片 MIME 类型，如 image/png
     */
    public void ingest(String imageUri, byte[] imageBytes, String mimeType) throws IOException {
        ByteArrayResource imageResource = new ByteArrayResource(imageBytes) {
            @Override
            public String getFilename() {
                return imageUri.substring(imageUri.lastIndexOf('/') + 1);
            }
        };

        // 用多模态消息让模型"看图写描述"
        String description = chatClient.prompt()
                .user(u -> u.text("""
                        请为知识库检索写一段这张图片的文字描述，要求：
                        1. 说明图片类型（架构图/流程图/表格截图/报错截图/曲线图等）；
                        2. 图表类必须包含关键数字和结论（如增长率、阈值、耗时）；
                        3. 读不清的内容写"无法辨认"，禁止猜测编造；
                        4. 不写"这张图显示了"之类的元话语，直接陈述内容。
                        """)
                        .media(MimeTypeUtils.parseMimeType(mimeType), imageResource))
                .call()
                .content();

        Document doc = Document.builder()
                .text(description)                       // 向量化的是描述文本
                .metadata("imageUri", imageUri)          // 回答阶段取原图的地址
                .metadata("docType", "image")
                .metadata("mimeType", mimeType)
                .build();
        vectorStore.add(List.of(doc));
    }
}
```

这段代码的两个 API 要点（以 Spring AI 2.0.x 官方文档为准）：`media(...)` 只能挂在**用户消息**上；`ByteArrayResource` 需要重写 `getFilename()`，部分模型实现依赖文件名判断格式。

### 2. 检索与回答：把原图交回给模型

```java
/**
 * 多模态知识问答服务：检索命中图片条目后，取回原图与用户问题一起交给模型。
 */
@Service
public class MultimodalKnowledgeService {

    private final ChatClient chatClient;
    private final VectorStore vectorStore;

    public MultimodalKnowledgeService(ChatClient.Builder chatClientBuilder, VectorStore vectorStore) {
        this.chatClient = chatClientBuilder.build();
        this.vectorStore = vectorStore;
    }

    /**
     * MAIN：多模态 RAG 问答主流程。
     * 关键业务约束：只把命中的原图交给模型，不要把整个会话的历史图片都带上，
     * 否则 token 成本随轮次膨胀得比纯文本对话快得多。
     */
    public String answer(String question) throws IOException {
        List<Document> hits = vectorStore.similaritySearch(SearchRequest.builder()
                .query(question)
                .topK(3)
                .similarityThreshold(0.5)
                .build());

        if (hits.isEmpty()) {
            return "知识库中没有找到相关资料。";
        }

        Document best = hits.get(0);
        String imageUri = (String) best.getMetadata().get("imageUri");
        String mimeType = (String) best.getMetadata().get("mimeType");
        UrlResource imageResource = new UrlResource(imageUri);

        return chatClient.prompt()
                .user(u -> u.text("""
                        请回答用户问题。回答时结合检索描述和图片内容，\
                        引用图片中的具体数字时以图片为准，看不清就说明看不清。

                        用户问题：""" + question)
                        .media(MimeTypeUtils.parseMimeType(mimeType), imageResource))
                .call()
                .content();
    }
}
```

### 3. 表格图片走结构化抽取

表格截图不建议走描述索引，建议在摄入阶段就转成 Markdown 表格文本入库，回答阶段模型阅读的是保真的表格文本：

```java
String markdownTable = chatClient.prompt()
        .user(u -> u.text("把这张表格截图完整转成 Markdown 表格，不要遗漏行列，"
                + "数字必须与原图一致，读不清的单元格写 [无法辨认]。")
                .media(MimeTypeUtils.IMAGE_PNG, tableImageResource))
        .call()
        .content();
// markdownTable 作为 Document 正文入库，可再加"表格标题/主题"的描述字段辅助检索
```

## 五、常见坑

1. **描述提示词太弱**。生成的描述是"这是一张系统截图"级别的，用户的任何问法都匹配不上它。描述必须结构化：图片类型 + 关键实体 + 关键数字 + 结论。这是描述索引方案里决定成败的第一个参数。
2. **描述幻觉进索引**。描述文本会被嵌入并长期参与检索，模型看错了数字，未来每次命中都把错误当事实引用。提示词必须显式要求"读不清就写无法辨认"，并对描述抽样人工审核（描述是文本，审核成本远低于审核图片）。
3. **原图 URI 不稳定**。摄入时存了带签名的临时 URL，回答时签名过期拿不到图。metadata 里必须存**长期稳定的存储标识**（对象存储 key 或固定路径），访问时再按需生成临时凭证。
4. **把 base64 塞进 metadata**。向量库一行几十 KB 的 base64 会让存储和索引性能双双恶化。原图永远放对象存储，向量库只存指针。
5. **成本只算了一半**。摄入时每张图一次多模态调用，回答时每次命中又是一次带图调用——带图请求的 token 计费远高于纯文本。上线前按"图片量 × 摄入单价 + 日均命中量 × 回答单价"算总账，并用[语义缓存](/articles/spring-ai-semantic-cache-for-beginners)兜住高频的图问答。
6. **表格用描述硬扛**。表格的行列关系在自然语言描述里必然失真，"Q3 比 Q2 增长多少"这类问题会答错。表格走结构化抽取，是本文方案里最重要的一条分流规则。
7. **隐私未脱敏**。工单截图里的手机号、姓名会被模型写进描述文本并长期存储。摄入管道里加一道脱敏（提示词约束 + 出库抽检双保险），比事后删除便宜得多。

## 六、实践建议

- **先盘点再立项**：统计知识库里图片的占比、类型分布（架构图/表格/截图/曲线图）和问答需求，表格占比高就优先做结构化抽取，这往往比描述索引的收益更快。
- **描述即文档**：把生成的描述当作一份"图片摘要文档"存档（不只在向量库里），既是人工审核的抓手，也是检索效果调优的素材。
- **用固定的评测图集验证管道**：挑 50 张代表性图片，标注"期望检索到的问法"，每次调整描述提示词后回归——参考[《RAG 检索评测入门》](/articles/spring-ai-rag-retrieval-evaluation-for-beginners)的指标思路。
- **回答时引用来源**：命中图片时在答案里标注"依据：某图"，让用户能点开原图核对，与[《RAG 引用溯源入门》](/articles/spring-ai-rag-citations-for-beginners)的思路一致。
- **摄入管道复用 ETL 骨架**：图片摄入本质是 ETL 管道里多了一种"文档类型"，抽取、加载的工程结构与文本一致，参考[《Spring AI ETL 文档摄入管道入门》](/articles/spring-ai-etl-pipeline-for-beginners)。

## 七、小结

- 多模态 RAG 解决的问题是"检索的键是文本，知识的载体是像素"，纯文本管道对图片的三种失败模式（丢失、弱描述、答不出）都源于此。
- 三种模式各有位置：**描述索引**是 Java 生态的默认起点（索引描述、回答看原图）；**结构化抽取**是表格类图片的正确处理方式；**图文联合嵌入**方向值得关注但生态尚不成熟，不建议作为首选。
- Spring AI 的落地面很窄也很好用：摄入用 `.user(u -> u.text(...).media(...))` 生成描述并入库，回答时从 metadata 取回原图再次走多模态消息——两个阶段共用了[《多模态入门》](/articles/spring-ai-multimodal-for-beginners)里的同一套 API。
- 三条红线：描述禁止编造（幻觉会永久进索引）、原图地址必须长期稳定（临时 URL 会毁掉回答阶段）、表格必须走结构化抽取（描述必然失真）。

## 参考资料

- [Spring AI 官方文档：Multimodality（media 仅用户消息可用、MimeType 与 Resource 用法）](https://docs.spring.io/spring-ai/reference/api/multimodality.html)
- [Spring AI 官方文档：ETL Pipeline（文档摄入管道结构）](https://docs.spring.io/spring-ai/reference/api/etl-pipeline.html)
- [Spring AI 官方文档：Vector Stores（Document 与 metadata 约定）](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [OpenAI Docs：Images and vision（图片输入计费与限制）](https://platform.openai.com/docs/guides/images-vision)
- 本站关联文章：[Spring AI 多模态入门](/articles/spring-ai-multimodal-for-beginners)、[RAG 入门](/articles/spring-ai-rag-for-beginners)、[ETL 文档摄入管道入门](/articles/spring-ai-etl-pipeline-for-beginners)、[RAG 引用溯源入门](/articles/spring-ai-rag-citations-for-beginners)

> 说明：文中代码基于 Spring AI 2.0.x 官方文档的多模态消息 API 编写；各底层模型对 MimeType、图片大小和计费方式的约束差异较大，接入前请查阅所用模型的多模态章节。图文联合嵌入路线的生态现状（主流服务商未提供通用图片 Embedding API）为撰写时的观察，请以各服务商最新能力为准。
