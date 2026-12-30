---
title: Spring AI 父子分块检索入门：小块负责命中，大块负责回答
description: 面向 Java 和 Spring Boot 开发者，讲清 Parent–Child Retrieval 如何把小粒度召回与完整上下文结合起来，并用 Spring AI VectorStore 与元数据关联实现可维护的 RAG 检索链路。
date: 2026-10-20
tags:
  - Spring AI
  - RAG
  - 向量检索
  - 文档分块
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI 父子分块检索入门：小块负责命中，大块负责回答

很多 RAG（Retrieval-Augmented Generation，检索增强生成）项目都会在“分块大小”上反复调参：块太小，关键词容易命中，但模型拿到的上下文不完整；块太大，语义上下文比较完整，却可能因为无关内容太多而降低召回精度。

一个实用的折中方案是 **父子分块检索（Parent–Child Retrieval）**：

- 用较小的子块建立向量索引，负责精准召回；
- 子块命中后，根据 `parentId` 找回较大的父块，负责给模型提供完整上下文；
- 最终只把去重、限量后的父块送进提示词。

本文不依赖某个特定向量数据库，示例使用 Spring AI 的 `Document`、`VectorStore` 和元数据过滤接口，帮助有 Java / Spring Boot 基础的读者理解这条链路。

## 背景与问题：一个 chunk 大小很难同时满足两件事

假设知识库里有一份“退款异常处理手册”，其中一节包含：错误码、触发条件、查询 SQL、补偿步骤和注意事项。

如果按 200 个 token 切块，用户问“`ORDER_REFUND_409` 的补偿步骤是什么”时，错误码很容易被召回，但补偿步骤可能在相邻块里；如果按 1500 个 token 切块，步骤通常在同一个块里，却会带入大量无关章节，增加上下文长度和模型误判机会。

父子分块把两个目标拆开：**子块优化检索，父块优化阅读**。这不是让模型“自动理解层级”，而是应用在检索结果上执行一次确定性的父块回溯。

## 核心概念：两张逻辑表、一条回溯链

可以把索引想成两类记录：

| 记录 | 典型大小 | 是否参与向量检索 | 作用 |
| --- | ---: | --- | --- |
| 子块（child） | 200～400 token | 是 | 捕捉精确术语和局部语义 |
| 父块（parent） | 800～1600 token | 通常否 | 提供回答所需的连续上下文 |

每个子块至少需要保存这些元数据：

```text
documentId：原始文档标识
parentId：父块标识
chunkLevel：child
sectionPath：章节路径
version：知识库版本
tenantId：租户标识（多租户时必须有）
```

一次查询的流程如下：

1. 对用户问题做 embedding，在子块集合中进行相似度搜索。
2. 取前 `k` 个子块，并按 `parentId` 去重。
3. 用 `parentId` 从父块存储中批量读取父块。
4. 按相似度、章节顺序和上下文预算排序，截断到允许的 token 数。
5. 将父块作为引用上下文交给模型生成答案。

这里最重要的边界是：**子块是召回证据，父块是生成上下文**。不要把所有命中的子块和父块重复拼接，否则很快会浪费 token。

## 什么时候适合，什么时候不适合

适合的场景：

- API 文档、SOP、规章制度这类“命中一个术语，还需要读完整段落”的资料；
- 表格或代码按局部字段命中、但回答需要同一小节上下文的资料；
- 文档章节结构稳定、父块可以被稳定标识和版本化的知识库。

不适合直接使用的场景：

- 每条记录本身已经是完整事实，例如 FAQ 一问一答；
- 父块过大且章节边界混乱，回溯后会带入大量无关内容；
- 需要严格逐条权限控制，但父块没有继承子块的权限标签。

父子检索不是“召回越多越好”。如果父块仍然太大，应先改善章节切分，或在父块回溯后增加一次轻量重排，而不是无限提高 `k`。

## 工程落地：Spring AI 中如何组织数据

Spring AI 的 `VectorStore` 可以保存 `Document` 的内容、向量和元数据，并提供可移植的元数据过滤表达式。下面的示例展示子块入库；父块可以放在关系库、对象存储，或者同一个 VectorStore 中但使用独立的 `chunkLevel` 标记。

### 1. 写入父块和子块

```java
/**
 * 父子分块索引服务：建立子块向量索引，并保存可回溯的父块内容。
 * 适用场景：需要小粒度召回、但生成回答依赖完整章节上下文的 RAG 知识库。
 */
@Service
public class ParentChildIndexService {

    private final VectorStore vectorStore;
    private final ParentChunkRepository parentChunkRepository;

    public ParentChildIndexService(VectorStore vectorStore,
                                   ParentChunkRepository parentChunkRepository) {
        this.vectorStore = vectorStore;
        this.parentChunkRepository = parentChunkRepository;
    }

    /**
     * 保存一组父子块。
     *
     * @param parentChunks 已完成切分的父块及其子块
     */
    @Transactional
    public void index(List<ParentChunk> parentChunks) {
        List<Document> childDocuments = new ArrayList<>();
        for (ParentChunk parentChunk : parentChunks) {
            parentChunkRepository.save(parentChunk.parentId(), parentChunk.content(), parentChunk.metadata());
            for (String childContent : parentChunk.children()) {
                Map<String, Object> metadata = new HashMap<>(parentChunk.metadata());
                metadata.put("parentId", parentChunk.parentId());
                metadata.put("chunkLevel", "child");
                childDocuments.add(new Document(childContent, metadata));
            }
        }
        vectorStore.add(childDocuments);
    }
}
```

示例中的 `ParentChunkRepository` 只负责保存父块正文和元数据，实际项目可以用 JPA、MyBatis 或对象存储实现。关键不是仓储技术，而是 `parentId` 必须稳定、可唯一定位，并与版本、租户和权限信息绑定。

### 2. 查询子块，再批量回溯父块

```java
/**
 * 父子检索器：先搜索子块，再回溯父块并控制上下文预算。
 */
@Service
public class ParentChildRetriever {

    private final VectorStore vectorStore;
    private final ParentChunkRepository parentChunkRepository;

    /**
     * 检索可供模型阅读的父块上下文。
     *
     * @param query 用户问题
     * @param tenantId 当前租户标识
     * @param maxParents 最多返回的父块数量
     * @return 去重后的父块列表
     */
    public List<ParentChunk> retrieve(String query, String tenantId, int maxParents) {
        String filter = "chunkLevel == 'child' && tenantId == '" + tenantId + "'";
        List<Document> children = vectorStore.similaritySearch(
                SearchRequest.builder().query(query).topK(12).similarityThreshold(0.72).filterExpression(filter).build());

        LinkedHashSet<String> parentIds = children.stream()
                .map(document -> String.valueOf(document.getMetadata().get("parentId")))
                .collect(Collectors.toCollection(LinkedHashSet::new));

        return parentChunkRepository.findByIds(new ArrayList<>(parentIds)).stream()
                .limit(maxParents)
                .toList();
    }
}
```

真实项目不要直接拼接未经校验的租户值到过滤表达式中。应使用项目已有的过滤表达式构造器或严格校验后的枚举值，避免元数据过滤注入；同时，父块查询必须再次执行租户和权限校验，不能因为子块已过滤就跳过授权。

## 与 `QuestionAnswerAdvisor` 如何组合

如果直接使用 Spring AI 的 `QuestionAnswerAdvisor`，它会把向量检索结果注入提示词。父子方案通常需要自定义一个检索步骤：先调用上面的 `ParentChildRetriever`，再把父块转换成 `Document` 列表，交给 `ChatClient` 或自定义 Advisor。

```java
String context = retriever.retrieve(question, tenantId, 4).stream()
        .map(ParentChunk::content)
        .collect(Collectors.joining("\n\n---\n\n"));

String answer = chatClient.prompt()
        .system("只能依据以下资料回答；资料不足时明确说不知道。\n\n" + context)
        .user(question)
        .call()
        .content();
```

上下文拼接前应做长度预算、父块去重和敏感字段脱敏。若项目已经采用 Advisor 链，可以把父子检索封装成一个 Advisor，但要明确它位于查询改写之后、生成之前，避免与另一个检索 Advisor 重复查询。

## 常见坑

### 1. 子块和父块没有版本绑定

重新切分文档后，旧子块可能仍指向旧父块，导致“检索命中了新内容，回答却来自旧版本”。索引更新时应使用同一个 `documentVersion`，并以版本为单位原子切换或清理。

### 2. 权限只过滤了子块

父块回溯是一次新的读取操作。父块表、对象存储和缓存都要检查租户、文档 ACL 和有效期，不能只相信 `parentId`。

### 3. 一个父块被重复拼接多次

多个子块命中同一个父块时必须去重，否则上下文长度会按命中数膨胀。`LinkedHashSet` 保留首次命中顺序，是一个简单而清晰的实现。

### 4. 把 `topK` 当成最终父块数量

`topK=12` 表示最多取 12 个子块，不等于最终应该发送 12 个父块。应分别设置子块候选数、父块上限和 token 上限，并通过评测集调整。

### 5. 只看最终回答，不看回溯链

排障时至少记录：问题、子块 ID、相似度、父块 ID、过滤条件、最终上下文长度和文档版本。否则很难判断问题出在 embedding、切块、权限还是生成阶段。

## 一套适合小项目的实践建议

1. 先用固定的父块/子块比例建立离线评测集，不要一开始就引入复杂的自动合并策略。
2. 把 `parentId`、`documentVersion`、`tenantId`、`sectionPath` 作为必备元数据，并为它们建立可查询索引。
3. 评测至少区分“子块命中率”“父块上下文完整率”“答案引用正确率”和“平均上下文 token 数”。
4. 对高风险知识库增加证据门禁：没有达到相似度阈值或没有可用父块时，明确拒答。
5. 文档变更采用版本化重建，确认新版本可检索后再切换 `activeVersion`，避免半成品索引在线。

## 小结

父子分块检索的核心不是再造一种向量数据库，而是把检索职责拆成两步：**子块负责找到“哪一处相关”，父块负责提供“足够完整的上下文”**。在 Spring AI 中，可以用 `Document` 元数据记录父子关系，用 `VectorStore` 完成子块召回，再通过自己的仓储批量取回父块。

落地时优先关注三个工程边界：父子 ID 和版本是否一致、回溯读取是否重新做权限校验、上下文是否有明确的数量和 token 预算。只要这三点可观测、可测试，父子检索就能从一个分块技巧，变成可维护的 RAG 组件。

## 参考资料

- [Spring AI Vector Store API](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Spring AI Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [Spring AI API Reference](https://docs.spring.io/spring-ai/reference/api/)
- [LlamaIndex Hierarchical Node Parser](https://docs.llamaindex.ai/en/stable/api_reference/node_parsers/hierarchical/)
