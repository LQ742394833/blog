---
title: Spring AI Embedding 批量生成与缓存入门：知识库重建时别重复计算相同向量
description: 面向 Java / Spring Boot 初学者，讲清如何用批量调用、内容指纹和版本化缓存降低知识库摄入成本，并保证失败重跑结果一致。
date: 2026-08-28
tags:
  - Spring AI
  - Embedding
  - RAG
  - Spring Boot
  - Java
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI Embedding 批量生成与缓存入门：知识库重建时别重复计算相同向量

知识库第一次建立索引时，给每个文档片段生成一次 Embedding 很正常。真正容易浪费资源的是第二次：任务失败重跑、元数据调整、向量表迁移，甚至只是重新发布同一批文档，都可能让系统再次计算完全相同的向量。

更稳妥的做法是把 Embedding 当成一种**可复用但有明确版本边界的构建产物**：先用批量请求提高吞吐，再用“规范化文本 + 模型标识 + 维度 + 处理规则版本”生成缓存键。命中缓存就复用，未命中才调用模型。

## 背景与问题

典型的 RAG 摄入链路如下：

```text
原始文档 -> 解析 -> 切片 -> 生成 Embedding -> 写入向量索引
```

Embedding 服务通常按输入量计费，也受请求速率、Token 和单次输入数量限制。如果每个切片单独请求，或者失败后整批重算，常见后果包括：

- 网络往返次数过多，吞吐量低；
- 同一文本被重复计算，成本和配额被白白消耗；
- 任务在中途失败后难以从断点恢复；
- 并发重建任务对相同内容重复发起请求；
- 更换模型后误用旧向量，造成检索质量异常。

Spring AI 的 `EmbeddingModel` 提供了 `embed(List<String>)` 批量入口，也提供面向 `Document` 和 `BatchingStrategy` 的批量方法。不过，“哪些结果可以复用”“缓存键如何设计”“任务如何恢复”仍然是应用层职责。

## 核心概念

### 批量生成不是异步任务

批量生成是把多条文本放进一次模型调用，减少网络往返并提高吞吐。它不代表任务已经具备持久化状态、断点恢复或失败重试能力。

如果知识库规模很大，仍应把摄入过程设计成可恢复的后台作业；批量调用只是作业内部的一种执行方式。

### 内容指纹

内容指纹是对稳定输入计算的摘要，例如 SHA-256：

```text
contentHash = SHA-256(normalizedText)
```

它用于判断两次输入是否完全相同。指纹不是向量，也不能用于相似度检索。即使两段文本语义接近，只要字节不同，指纹通常也不同。

### 缓存键必须包含模型边界

仅使用 `contentHash` 作为缓存键是不够的。同一文本经过不同模型、不同维度或不同预处理规则后，得到的向量不能假定兼容。

推荐至少包含：

```text
cacheKey = modelProvider
         + modelName
         + dimensions
         + normalizationVersion
         + contentHash
```

这里的 `modelName` 必须使用应用实际配置的稳定标识，不能依赖类名推断。模型提供方可能在同一接口实现背后切换部署，生产环境还应记录能够追溯的部署或版本信息。

### 缓存与向量索引不是一回事

| 存储 | 主要用途 | 典型键 |
| --- | --- | --- |
| Embedding 缓存 | 避免重复计算相同向量 | 模型版本 + 内容指纹 |
| 向量索引 | 根据查询向量召回相似片段 | 租户 + 文档 + 片段标识 |

缓存可以被多个索引构建任务复用；向量索引还要保存租户、文档版本、权限和来源等检索元数据。不要因为命中缓存，就跳过这些业务元数据的重新写入。

## 适用场景与不适用场景

### 适用场景

- 大量文档需要首次建立或重建向量索引；
- 文档中存在模板、页眉页脚或重复段落；
- 摄入任务会因限流、网络故障而重跑；
- 元数据或索引结构变化，但正文与 Embedding 模型没有变化；
- 多个环境或索引版本需要复用同一批已审核内容。

### 不适用场景

- 数据量很小、只执行一次，缓存建设成本高于节省的调用；
- 文本在发送前包含随机时间、请求编号等不稳定内容；
- 提供方明确不允许长期保存模型输出，或数据合规要求禁止落盘；
- 模型、维度或文本规范化规则尚未固定；
- 期望用精确指纹发现“意思相近但写法不同”的重复内容。

最后一种场景属于近重复检测，通常需要额外的文本算法或向量聚类，不能冒充精确缓存命中。

## 工程落地思路

### 第一步：先固定输入规范

规范化规则必须保守且可版本化。例如统一换行、去除行尾空格是可解释的；机械删除全部空白、标点或大小写则可能改变代码、编号和专有名词含义。

```java
/**
 * Embedding 文本规范化器。
 *
 * <p>仅处理已经确认不会改变业务语义的换行与行尾空格，
 * 规则变化时必须同步提升版本号，避免错误复用历史向量。</p>
 */
public final class EmbeddingTextNormalizer {

    public static final String VERSION = "v1";

    private EmbeddingTextNormalizer() {
    }

    /**
     * 规范化待向量化文本。
     *
     * @param text 已完成文档解析和切片的正文
     * @return 用于生成内容指纹和 Embedding 的稳定文本
     */
    public static String normalize(String text) {
        return text.replace("\r\n", "\n")
                .lines()
                .map(String::stripTrailing)
                .collect(java.util.stream.Collectors.joining("\n"));
    }
}
```

不要对上游保证非空的切片再添加静默默认值。空切片说明解析或切分链路违反业务前提，应在进入 Embedding 作业前直接失败。

### 第二步：设计版本化缓存记录

下面是应用层缓存记录，不是 Spring AI 内置实体：

```java
/**
 * 可复用的 Embedding 缓存记录。
 *
 * @param cacheKey 模型边界与内容指纹共同组成的唯一键
 * @param modelName 应用配置的稳定模型标识
 * @param dimensions 向量维度
 * @param contentHash 规范化文本的 SHA-256 摘要
 * @param vector 模型生成的向量
 */
public record EmbeddingCacheEntry(
        String cacheKey,
        String modelName,
        int dimensions,
        String contentHash,
        float[] vector) {
}
```

数据库应对 `cache_key` 建立唯一约束。这样两个并发任务遇到同一未命中内容时，即使都完成了模型调用，也只有一个结果成为权威缓存记录；另一方在唯一键冲突后读取已存在记录，而不是覆盖或无限重试。

### 第三步：只批量计算未命中项

下面示例刻意让主流程保持线性：先规范化和计算键，批量查缓存，再把未命中内容按固定大小分批调用 `EmbeddingModel`。

```java
import org.springframework.ai.embedding.EmbeddingModel;
import org.springframework.stereotype.Service;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 知识库 Embedding 批量构建服务。
 *
 * <p>负责复用已存在向量，并仅对缓存未命中的正文调用 Spring AI EmbeddingModel。
 * 缓存仓储和向量索引仓储由应用基础设施层实现。</p>
 */
@Service
public class KnowledgeEmbeddingBuildService {

    private static final int BATCH_SIZE = 64;
    private static final String MODEL_NAME = "configured-embedding-model";

    private final EmbeddingModel embeddingModel;
    private final EmbeddingCacheRepository cacheRepository;
    private final KnowledgeVectorRepository vectorRepository;

    public KnowledgeEmbeddingBuildService(
            EmbeddingModel embeddingModel,
            EmbeddingCacheRepository cacheRepository,
            KnowledgeVectorRepository vectorRepository) {
        this.embeddingModel = embeddingModel;
        this.cacheRepository = cacheRepository;
        this.vectorRepository = vectorRepository;
    }

    /**
     * 为文档片段生成或复用向量并写入目标索引。
     *
     * @param chunks 已完成解析、审核和切分的文档片段
     * @param indexVersion 本次构建的目标索引版本
     */
    public void build(List<KnowledgeChunk> chunks, String indexVersion) {
        int dimensions = embeddingModel.dimensions();
        Map<String, PendingEmbedding> pendingByKey = new LinkedHashMap<>();

        // MAIN：缓存键同时绑定模型、维度、规范化版本和正文，禁止跨模型复用。
        for (KnowledgeChunk chunk : chunks) {
            String normalizedText = EmbeddingTextNormalizer.normalize(chunk.text());
            String contentHash;
            try {
                contentHash = HexFormat.of().formatHex(
                        MessageDigest.getInstance("SHA-256")
                                .digest(normalizedText.getBytes(StandardCharsets.UTF_8)));
            } catch (NoSuchAlgorithmException exception) {
                throw new IllegalStateException("当前 JDK 不支持 SHA-256", exception);
            }
            String cacheKey = String.join(":",
                    MODEL_NAME,
                    String.valueOf(dimensions),
                    EmbeddingTextNormalizer.VERSION,
                    contentHash);
            pendingByKey.putIfAbsent(cacheKey,
                    new PendingEmbedding(cacheKey, contentHash, normalizedText));
        }

        Map<String, EmbeddingCacheEntry> cachedByKey = cacheRepository
                .findAllByCacheKey(pendingByKey.keySet());
        List<PendingEmbedding> misses = pendingByKey.values().stream()
                .filter(item -> !cachedByKey.containsKey(item.cacheKey()))
                .toList();

        // 按受控批次调用模型；批次大小必须依据提供方限制和压测结果配置。
        for (int offset = 0; offset < misses.size(); offset += BATCH_SIZE) {
            List<PendingEmbedding> batch = misses.subList(
                    offset, Math.min(offset + BATCH_SIZE, misses.size()));
            List<float[]> vectors = embeddingModel.embed(
                    batch.stream().map(PendingEmbedding::text).toList());

            if (vectors.size() != batch.size()) {
                throw new IllegalStateException("Embedding 返回数量与请求数量不一致");
            }

            List<EmbeddingCacheEntry> entries = new ArrayList<>(batch.size());
            for (int index = 0; index < batch.size(); index++) {
                PendingEmbedding item = batch.get(index);
                float[] vector = vectors.get(index);
                if (vector.length != dimensions) {
                    throw new IllegalStateException("Embedding 返回维度与模型声明不一致");
                }
                entries.add(new EmbeddingCacheEntry(
                        item.cacheKey(), MODEL_NAME, dimensions, item.contentHash(), vector));
            }
            cacheRepository.insertAll(entries);
            entries.forEach(entry -> cachedByKey.put(entry.cacheKey(), entry));
        }

        // 命中缓存只省略模型计算，文档身份、权限和版本元数据仍要写入目标索引。
        vectorRepository.upsert(indexVersion, chunks, cachedByKey, pendingByKey);
    }

    /**
     * 待生成向量的去重输入。
     *
     * @param cacheKey 完整缓存键
     * @param contentHash 正文内容指纹
     * @param text 规范化后的正文
     */
    private record PendingEmbedding(String cacheKey, String contentHash, String text) {
    }
}
```

示例中的 `EmbeddingCacheRepository`、`KnowledgeVectorRepository` 和 `KnowledgeChunk` 是业务接口，具体实现取决于缓存数据库和向量数据库。Spring AI 通用 `VectorStore` 会负责调用其配置的 `EmbeddingModel`；如果要直接写入预计算向量，必须使用目标向量库明确支持的原生写入能力，不能假设所有 `VectorStore` 实现都提供该接口。

### 第四步：让作业具备断点恢复

大规模摄入不要只依靠一个长事务。建议按批次保存以下状态：

| 字段 | 含义 |
| --- | --- |
| `jobId` | 本次构建任务标识 |
| `indexVersion` | 目标索引版本 |
| `batchNo` | 稳定批次序号 |
| `status` | `PENDING`、`RUNNING`、`SUCCEEDED`、`FAILED` |
| `inputHash` | 批次输入摘要，用于发现内容变化 |
| `attempt` | 已执行次数 |

模型调用不要包在数据库长事务里。每批完成后再用短事务写缓存、索引记录和批次状态；失败时只重跑未成功批次。需要完整作业编排时，可以评估 Spring Batch 的 Job、Step 和重启机制，不必自行拼一个隐式状态机。

### 第五步：将限流与重试放在批次边界

批次太大可能超过提供方单次限制，太小则失去批量收益。`64` 只是示例，不是 Spring AI 或任何模型提供方的推荐通用值。应根据以下数据压测：

- 每条文本的 Token 分布；
- 提供方单请求输入条数与 Token 限制；
- 请求速率和 Token 速率配额；
- 平均延迟、P95 延迟和超时率；
- 向量数据库批量写入能力。

只对明确的瞬时错误做有上限的指数退避。参数错误、输入超限、鉴权失败和维度不一致属于确定性问题，应立即失败并修正配置。

## 常见坑

### 1. 只用正文摘要作为缓存键

这会把不同模型或不同维度的向量混在一起。即使维度恰好相同，向量空间也不一定兼容。

### 2. 先查缓存再逐条调用模型

缓存只能减少重复计算，不能解决大量首次输入的网络往返。未命中项仍应批量提交。

### 3. 为提高命中率而过度规范化

删除全部标点、空格或大小写可能改变代码、合同编号、版本号和专有名词。规范化规则必须有测试，并通过版本号进入缓存键。

### 4. 命中缓存后跳过索引元数据更新

向量相同不代表业务记录相同。租户、权限、来源、生效时间和文档版本变化后，目标索引仍需更新。

### 5. 失败后整批删除重来

这会放大模型调用和向量写入压力。批次状态、缓存唯一键和幂等索引写入应共同支持从失败点恢复。

### 6. 把缓存命中率当作质量指标

命中率只能反映复用程度。检索质量仍要使用黄金问题集、Recall@K、MRR、nDCG 或业务验收指标单独评估。

## 实践建议

1. 先记录每次构建的切片数、唯一内容数、缓存命中数和模型调用量，确认重复计算是否真实存在。
2. 把模型标识、维度、规范化版本和内容指纹写入缓存记录与构建日志。
3. 以实际 Token 分布压测批次大小，不从其他项目照搬固定数值。
4. 为缓存表建立唯一约束，为索引写入建立稳定业务键。
5. 测试同批重复片段、跨批重复片段、并发构建、批次中途失败、模型切换和规范化规则升级。
6. 将缓存命中率、批次延迟、429 次数、失败批次数和每千片段成本纳入监控。
7. 缓存清理要依据模型下线和索引引用关系执行，不能仅按最近访问时间盲删。

## 总结

Embedding 批量生成解决的是吞吐问题，版本化缓存解决的是重复计算问题，断点作业解决的是失败恢复问题。三者职责不同，但应在同一条知识库构建链路中协作。

对 Java / Spring Boot 团队，可靠的落地顺序是：固定文本规范 -> 生成绑定模型边界的内容指纹 -> 批量查询缓存 -> 批量计算未命中项 -> 幂等写缓存与向量索引 -> 记录批次状态 -> 用检索评测验证质量。这样才能在降低成本的同时，不把旧模型向量、错误元数据或半成品索引带进生产环境。

## 参考资料

- [Spring AI Reference：Embeddings](https://docs.spring.io/spring-ai/reference/api/embeddings.html)
- [Spring AI Javadoc：EmbeddingModel](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/embedding/EmbeddingModel.html)
- [Spring AI Reference：Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Spring Batch Reference](https://docs.spring.io/spring-batch/reference/)
- [OpenAI Documentation：Embeddings](https://platform.openai.com/docs/guides/embeddings)
