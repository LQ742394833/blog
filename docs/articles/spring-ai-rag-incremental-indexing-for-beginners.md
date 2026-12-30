---
title: Spring AI RAG 增量更新入门：知识库变更后，如何避免新旧向量一起回答
description: 面向 Java 开发者讲清 RAG 知识库的文档标识、版本隔离、增量索引、切换与旧向量清理，并给出 Spring AI 工程示例。
date: 2026-07-25
tags:
  - Spring AI
  - RAG
  - 向量数据库
  - 知识库运维
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI RAG 增量更新入门：知识库变更后，如何避免新旧向量一起回答

RAG 第一次导入文档并不难，真正容易出问题的是第二次导入。

制度从 v1 更新到 v2 后，如果应用只把新版文档继续 `add` 到向量库，却没有识别和处理旧版切片，检索结果里就可能同时出现两种版本。模型拿到相互冲突的上下文后，不一定会主动选择新版本，最终可能把已经废止的规则回答给用户。

这篇文章面向有 Java / Spring Boot 基础、刚开始做 AI 工程的读者，重点解决下面几个问题：

1. 为什么 RAG 知识库不能只做一次性全量导入。
2. 文档、文档版本和切片分别应该如何标识。
3. 怎样判断新增、修改和删除。
4. 如何用 Spring AI 的 `VectorStore` 组织增量索引流程。
5. 如何通过版本隔离实现先写新版、再切流、最后清理旧版。
6. 哪些场景不适合直接做增量更新。

> 本文 API 示例按 2026 年 7 月 25 日可访问的 Spring AI 2.0.0 官方参考文档编写。不同向量数据库对 ID 覆盖、元数据过滤和删除操作的支持存在差异，上线前必须再核对所用 `VectorStore` 实现的官方说明。

## 背景与问题

一个最简单的 RAG 知识库通常这样构建：

```text
读取文件 -> 解析为 Document -> 文本切片 -> 生成向量 -> 写入 VectorStore
```

这个流程适合首次初始化，却没有回答知识库长期运行后的几个问题：

- 原文件修改后，旧切片由谁删除？
- 一个文件被删除后，向量库中的数据怎样同步删除？
- 切片规则改变后，原来的切片 ID 是否还能使用？
- 新版本导入一半失败时，线上查询应该读哪个版本？
- 多租户共用向量库时，怎样避免清理到其他租户的数据？

如果这些问题没有设计清楚，常见结果包括：

| 现象 | 常见原因 |
| --- | --- |
| 新旧制度同时被召回 | 新版只追加，没有删除或隔离旧版 |
| 同一段内容被重复召回 | 每次导入都生成随机切片 ID |
| 文件已下架，AI 仍能回答 | 只处理新增和修改，没有处理删除 |
| 更新期间偶发检索不到内容 | 先删除旧版，再慢慢写入新版 |
| A 租户更新影响 B 租户 | 删除条件缺少租户边界 |
| 修改切片参数后召回质量异常 | 新旧切片策略产生的数据混在一起 |

因此，知识库更新不是简单地“再执行一次 `vectorStore.add(...)`”，而是一条需要状态管理、版本控制和验证的发布流程。

## 核心概念

### 1. 原始文档、版本与切片不是同一个标识

先把三个层级分开：

| 层级 | 示例 | 作用 |
| --- | --- | --- |
| 业务文档 | `employee-handbook` | 表示同一份逻辑资料 |
| 文档版本 | `2026-07-25T09:30:00Z` | 表示某次确定的内容快照 |
| 文档切片 | `employee-handbook:版本:0003` | 表示真正写入向量库的检索单元 |

一个可维护的切片至少应携带这些元数据：

```text
tenantId       租户边界
knowledgeBase  知识库标识
sourceId       业务文档稳定标识
sourceVersion  文档内容版本
indexVersion   本次索引发布版本
chunkIndex     切片序号
contentHash    内容摘要
```

其中最关键的区别是：

- `sourceId` 在文档改名或内容更新后仍应稳定。
- `sourceVersion` 随原文内容变化。
- `indexVersion` 表示一次完整的知识库发布，可包含多份文档。
- 切片 ID 唯一定位某个版本下的某个切片。

不要把文件路径直接当成唯一业务标识。文件移动、重命名或对象存储地址变化后，路径可能改变，但它仍然是同一份业务文档。

### 2. 增量更新不只是“新增和修改”

一次同步至少需要识别三类差异：

| 差异类型 | 处理方式 |
| --- | --- |
| 新增 | 解析、切片、向量化并写入 |
| 修改 | 写入新版切片，并让查询停止读取旧版 |
| 删除 | 让查询停止读取对应文档，再清理旧向量 |

判断内容是否修改时，可以比较原文件的可靠版本号，或者比较规范化内容的摘要。不要只比较更新时间，因为部分文件系统、同步工具和内容平台可能重写时间戳。

### 3. 幂等不等于“重复调用 add 就没事”

幂等的含义是：同一个索引任务重复执行，最终状态仍然一致。

要做到这一点，通常需要稳定的切片 ID、明确的索引版本和可重复计算的差异。不同向量库对相同 ID 的写入行为可能是覆盖、更新或报错，Spring AI 的统一 `VectorStore` 接口并不意味着所有底层产品具有完全相同的写入语义。

因此，不能凭经验假设 `add` 一定会覆盖旧数据，必须核对当前向量库实现。

## 适用场景与不适用场景

### 适合增量更新的场景

- 企业制度、产品手册、帮助中心等持续变化的知识库。
- 文档数量较多，全量重建成本明显高于差异更新。
- 内容来源能提供稳定文档 ID、版本号或变更事件。
- 需要保留发布记录，并能回滚到上一版索引。

### 不适合直接增量更新的场景

- 首次导入，尚未建立稳定标识规则。
- 更换了 Embedding 模型或向量维度。
- 文本解析器、切片算法或关键清洗规则发生全局变化。
- 元数据结构大幅调整，旧数据无法满足新的过滤要求。
- 底层向量库不支持项目需要的删除或过滤能力。

这些场景更适合构建一个全新的 `indexVersion`，验证后整体切换，而不是在旧索引上局部修补。

## 两种常见更新策略

### 策略一：原地替换

流程是先定位旧文档，再删除旧切片并写入新切片：

```text
定位旧版本 -> 删除旧切片 -> 写入新切片 -> 验证
```

优点是实现简单、存储占用较少。缺点是删除和写入通常不是一个跨系统事务：如果删除成功但写入失败，线上会暂时缺少这份文档。

它更适合：

- 数据量小。
- 更新期间允许暂停查询。
- 可以快速全量重试。
- 业务风险较低。

### 策略二：版本隔离后切换

更稳妥的发布流程是：

```text
生成新 indexVersion
        ↓
写入全部新版切片
        ↓
校验数量、抽样召回和权限过滤
        ↓
业务侧把 activeIndexVersion 切到新版
        ↓
观察稳定后清理旧版本
```

查询时始终带上激活版本：

```text
tenantId == 当前租户 AND indexVersion == 当前激活版本
```

这样即使新版只写入了一半，线上查询仍然读取完整旧版。它本质上是知识库索引的蓝绿发布。

代价是切换期间需要同时保存两个版本，并维护一个可靠的激活版本状态。对于企业知识库，这个代价通常比新旧内容混答更容易接受。

## Spring AI 工程落地思路

下面用一个简化示例演示版本隔离。示例省略文件读取、数据库持久化和任务调度，只突出索引发布主线。

### 1. 为切片建立稳定身份

```java
package com.llcoding.blog.ai.rag;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.Map;
import org.springframework.ai.document.Document;
import org.springframework.stereotype.Component;

/**
 * RAG 文档切片转换组件。
 *
 * <p>该组件负责为同一文档版本下的切片生成稳定标识，并补充知识库隔离所需的元数据。</p>
 */
@Component
public class KnowledgeChunkConverter {

    /**
     * 将文本切片转换为 Spring AI 文档。
     *
     * @param tenantId 租户标识
     * @param knowledgeBase 知识库标识
     * @param sourceId 业务文档稳定标识
     * @param sourceVersion 原始文档版本
     * @param indexVersion 索引发布版本
     * @param chunkIndex 切片序号
     * @param chunkText 切片正文
     * @return 带稳定标识和隔离元数据的文档
     */
    public Document convert(String tenantId, String knowledgeBase, String sourceId,
            String sourceVersion, String indexVersion, int chunkIndex, String chunkText) {
        String chunkId = sourceId + ":" + sourceVersion + ":" + chunkIndex;

        try {
            String contentHash = HexFormat.of().formatHex(
                MessageDigest.getInstance("SHA-256").digest(chunkText.getBytes(StandardCharsets.UTF_8))
            );

            return Document.builder()
                .id(chunkId)
                .text(chunkText)
                .metadata(Map.of(
                    "tenantId", tenantId,
                    "knowledgeBase", knowledgeBase,
                    "sourceId", sourceId,
                    "sourceVersion", sourceVersion,
                    "indexVersion", indexVersion,
                    "chunkIndex", chunkIndex,
                    "contentHash", contentHash
                ))
                .build();
        } catch (NoSuchAlgorithmException exception) {
            throw new IllegalStateException("当前 Java 运行环境不支持 SHA-256", exception);
        }
    }
}
```

这里故意没有用随机 UUID。相同输入重跑时，切片 ID 仍然相同，更容易排查重复数据和实现幂等。

示例使用了 Java 17 的 `HexFormat`。如果项目仍运行在 Java 8，可以使用项目已有的摘要与十六进制工具类替代；这不影响标识设计本身。

### 2. 写入新索引版本

```java
package com.llcoding.blog.ai.rag;

import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.stereotype.Service;

/**
 * 知识库索引发布服务。
 *
 * <p>该服务负责写入完整的新索引版本；激活版本切换由业务状态仓储统一管理。</p>
 */
@Service
public class KnowledgeIndexPublishService {

    private static final Logger LOGGER = LoggerFactory.getLogger(KnowledgeIndexPublishService.class);

    private final VectorStore vectorStore;
    private final KnowledgeIndexVersionRepository indexVersionRepository;

    public KnowledgeIndexPublishService(VectorStore vectorStore,
            KnowledgeIndexVersionRepository indexVersionRepository) {
        this.vectorStore = vectorStore;
        this.indexVersionRepository = indexVersionRepository;
    }

    /**
     * 发布并激活一个已经完成切片的新索引版本。
     *
     * @param tenantId 租户标识
     * @param knowledgeBase 知识库标识
     * @param indexVersion 新索引版本
     * @param documents 新版本的全部文档切片
     */
    public void publish(String tenantId, String knowledgeBase, String indexVersion,
            List<Document> documents) {
        // MAIN: 新版未完整写入并通过校验前，不改变线上正在使用的激活版本。
        vectorStore.add(documents);

        long indexedCount = indexVersionRepository.countIndexedDocuments(
            tenantId, knowledgeBase, indexVersion
        );
        if (indexedCount != documents.size()) {
            throw new IllegalStateException("索引写入数量校验失败，禁止切换激活版本");
        }

        indexVersionRepository.activate(tenantId, knowledgeBase, indexVersion);
        LOGGER.info("知识库索引版本切换完成，tenantId={}，knowledgeBase={}，indexVersion={}，chunkCount={}",
            tenantId, knowledgeBase, indexVersion, documents.size());
    }
}
```

`KnowledgeIndexVersionRepository` 代表业务侧的版本状态仓储，不是 Spring AI 内置接口。实际项目可以用关系数据库记录：

- 当前激活版本。
- 发布时间和发布人。
- 预期切片数与实际切片数。
- 发布状态：构建中、待验证、已激活、已废弃。

仅靠向量库通常不足以可靠管理整条发布状态。

### 3. 查询必须绑定激活版本

```java
/**
 * 在当前激活索引版本中检索资料。
 *
 * @param tenantId 租户标识
 * @param knowledgeBase 知识库标识
 * @param question 用户问题
 * @return 当前版本命中的知识片段
 */
public List<Document> search(String tenantId, String knowledgeBase, String question) {
    String activeVersion = indexVersionRepository.getActiveVersion(tenantId, knowledgeBase);

    // MAIN: 租户、知识库和激活版本共同构成检索边界，禁止跨边界召回旧数据。
    return vectorStore.similaritySearch(
        SearchRequest.builder()
            .query(question)
            .topK(6)
            .filterExpression(
                "tenantId == '" + tenantId
                    + "' AND knowledgeBase == '" + knowledgeBase
                    + "' AND indexVersion == '" + activeVersion + "'"
            )
            .build()
    );
}
```

为了突出核心流程，示例直接拼接过滤表达式。真实系统中，标识应来自受控的内部数据，并优先使用 Spring AI 的类型化过滤表达式构造能力，避免把用户原始输入直接拼进表达式。

### 4. 清理旧版本

Spring AI 官方 `VectorStore` 文档给出了按文档 ID 和按过滤表达式删除的 API。版本隔离方案适合按明确边界清理：

```java
/**
 * 清理已经废弃的索引版本。
 *
 * @param tenantId 租户标识
 * @param knowledgeBase 知识库标识
 * @param obsoleteVersion 已废弃索引版本
 */
public void deleteObsoleteVersion(String tenantId, String knowledgeBase, String obsoleteVersion) {
    String activeVersion = indexVersionRepository.getActiveVersion(tenantId, knowledgeBase);
    if (activeVersion.equals(obsoleteVersion)) {
        throw new IllegalStateException("禁止删除当前激活的知识库索引版本");
    }

    // MAIN: 删除条件必须同时限定租户、知识库和废弃版本，避免扩大清理范围。
    vectorStore.delete(
        "tenantId == '" + tenantId
            + "' AND knowledgeBase == '" + knowledgeBase
            + "' AND indexVersion == '" + obsoleteVersion + "'"
    );
}
```

删除是高风险操作。执行前至少应记录待删除版本、预估切片数量和当前激活版本；删除后再做数量验证。不同向量库是否支持过滤删除、表达式语法如何转换，应以对应实现文档为准。

## 如何识别文档变化

一个常见做法是在业务数据库维护文档清单：

| 字段 | 说明 |
| --- | --- |
| `source_id` | 稳定业务文档标识 |
| `source_version` | 来源系统版本号 |
| `content_hash` | 规范化全文摘要 |
| `status` | 有效、已删除、待同步 |
| `indexed_version` | 最近成功进入的索引版本 |
| `indexed_at` | 最近成功索引时间 |

同步时按下面的顺序比较：

1. 来源清单有、索引清单无：新增。
2. 两边都有，但 `sourceVersion` 或 `contentHash` 不同：修改。
3. 来源清单无、索引清单有：删除。
4. 版本与摘要都相同：跳过向量化。

如果来源系统本身提供可靠的变更事件或递增版本号，应优先使用；定时扫描和全文摘要比较可以作为明确设计的同步方式，但不要同时启用多条没有去重机制的写入链路。

## 发布前怎样验证

只验证“写入没有报错”远远不够。至少应覆盖四层检查：

### 1. 数量检查

- 预期文档数是否等于实际文档数。
- 预期切片数是否等于实际切片数。
- 每份文档是否至少产生一个有效切片。

### 2. 元数据检查

- 是否每条数据都有 `tenantId`、`sourceId` 和 `indexVersion`。
- 是否存在意外的空版本或跨租户数据。
- 切片序号是否连续不重复。

### 3. 召回检查

- 用一组固定问题验证新版能召回预期文档。
- 用已删除内容的关键词验证新版不再召回旧文档。
- 验证租户、权限和版本过滤确实生效。

### 4. 回答检查

- 对关键问答集执行回归评估。
- 检查引用是否来自当前版本。
- 对新旧版本有冲突的制度问题做重点抽样。

只有这些检查通过后，才应该切换激活版本。

## 常见坑

### 1. 每次切片都使用随机 ID

随机 ID 会让同一批内容重跑后变成另一批新数据，旧数据无法自然对齐，重复内容也更难发现。

切片 ID 应从稳定业务标识、文档版本和切片序号中确定性生成。

### 2. 只更新文档，不处理已删除来源

知识库同步必须有“删除检测”。否则文件虽然已经从内容平台下架，模型仍可能从向量库召回它。

### 3. 先删除线上旧版，再构建新版

向量生成和批量写入可能失败或耗时很久。先删会制造不可用窗口，版本隔离可以避免这个问题。

### 4. 修改 Embedding 模型后继续局部更新

不同 Embedding 模型的向量空间通常不可直接混用，向量维度也可能不同。更换模型时应新建完整索引版本，并重新生成所有向量。

### 5. 忽略切片策略版本

调整切片大小、重叠长度或解析规则后，即使原文没变，生成的检索单元也已经变了。可以把切片策略版本纳入 `indexVersion` 的构建依据。

### 6. 认为统一接口等于统一能力

Spring AI 统一了常用调用方式，但不同 `VectorStore` 在过滤表达式、删除、批量大小、事务性和索引配置方面仍有差异。抽象减少了业务代码耦合，不会抹平底层产品差异。

### 7. 更新索引却不失效其他缓存

如果系统还使用了 RAG 结果缓存或语义缓存，激活版本切换后必须让缓存键包含新的知识库版本，或显式清理旧缓存。否则向量库已经更新，用户仍可能拿到旧答案。

## 实践建议

### 建议一：先建立文档清单，再谈增量

如果系统连“有哪些源文档、当前是什么版本”都说不清，就无法可靠计算差异。业务数据库中的文档清单是增量更新的基础。

### 建议二：把索引当成可发布制品

为每次索引构建分配版本，记录构建参数、Embedding 模型、切片策略和数据范围。这样才能审计、比较和回滚。

### 建议三：删除动作延后执行

先让新版完成构建和验证，再切换查询，观察稳定后才清理旧版。不要把“节省一份存储”放在“可回滚”之前。

### 建议四：小批量写入并记录进度

大型知识库不要把全部切片塞进一次 `add`。批量大小应根据 Embedding 服务限制、向量库能力和实际压测结果确定，并在业务数据库记录批次状态，方便失败重试。

### 建议五：让检索日志带上版本信息

至少记录 `tenantId`、`knowledgeBase`、`indexVersion`、命中文档的 `sourceId` 与得分。出现错误回答时，才能追溯模型到底看到了哪个版本的资料。

## 总结

RAG 知识库上线后，最重要的问题不再是“能不能写入向量”，而是“内容变化时能不能稳定、可追溯地发布新版本”。

对 Java / Spring Boot 团队来说，可以先记住下面这条主线：

1. 用稳定 `sourceId` 识别同一份业务文档。
2. 用 `sourceVersion` 和内容摘要识别变化。
3. 用确定性切片 ID 避免重复写入失控。
4. 用 `indexVersion` 隔离新旧知识库。
5. 新版完整写入并验证后，再切换激活版本。
6. 查询始终限定租户、知识库和激活版本。
7. 最后才清理旧向量和旧缓存。

增量更新不是一个单独的 Spring AI API，而是一套围绕 `VectorStore` 建立的知识库发布机制。把身份、版本、验证和清理边界设计清楚，才能避免新旧资料混答，并为后续回滚、审计和成本治理打下基础。

## 参考资料

- [Spring AI Reference：Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Spring AI Reference：ETL Pipeline](https://docs.spring.io/spring-ai/reference/api/etl-pipeline.html)
- [Spring AI API：Document](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/document/Document.html)
- [Spring AI Reference：Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [Spring AI API：VectorStore](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/vectorstore/VectorStore.html)
