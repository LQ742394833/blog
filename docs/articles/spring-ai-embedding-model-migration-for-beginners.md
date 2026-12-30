---
title: Spring AI Embedding 模型迁移入门：用双索引切换避免知识库停机与召回错乱
description: 面向 Java 开发者讲清更换 Embedding 模型时为何必须重建向量索引，以及如何用 Spring AI、PGvector、影子评测和双索引完成可回滚迁移。
date: 2026-08-10
tags:
  - Spring AI
  - RAG
  - Embedding
  - PGvector
  - 向量数据库
  - 模型迁移
category: RAG 与知识库检索
domain: rag-retrieval
level: L3-进阶
articleType: deep-dive
---

# Spring AI Embedding 模型迁移入门：用双索引切换避免知识库停机与召回错乱

RAG 系统更换 Embedding 模型，不是把配置里的模型名改掉再重启。正确做法通常是：保留旧索引对外服务，为新模型建立独立索引，完整回填后做影子评测，再把查询流量切到新索引，并保留一段可回滚窗口。

本文面向有 Java / Spring Boot 基础、刚接触向量检索的读者，重点解释迁移为什么危险、双索引如何工作，以及 Spring AI 与 PGvector 项目怎样落地。

## 背景与问题

知识库上线一段时间后，你可能因为以下原因更换 Embedding 模型：

- 原模型对中文、代码或行业术语的召回效果不理想；
- 模型提供方调整了生命周期，旧模型不再适合长期使用；
- 希望切换到本地部署，降低数据外发或网络依赖；
- 新模型能以更合适的向量维度、延迟或成本满足业务要求。

最危险的操作，是只修改查询侧模型：

```yaml
spring:
  ai:
    openai:
      embedding:
        options:
          model: 新的向量模型
```

此时库中仍是旧模型生成的文档向量，而用户问题已经被新模型转换到另一套向量空间。即使新旧向量维度碰巧相同，数值坐标的含义也没有可比性；维度不同则可能直接触发表结构或查询错误。

因此，**模型名、模型版本、预处理规则**应当共同构成一个可追踪的索引版本，而不是只记录“这是一个向量”。

## 核心概念

### 1. Embedding 是一套坐标系

Embedding 模型把文本映射成浮点数向量。语义接近的内容，通常会在该模型定义的向量空间中更接近。

可以把不同 Embedding 模型理解为两套不同地图：两个地点在 A 地图上的坐标，不能拿去和 B 地图上的坐标直接计算距离。维度相同只代表两张地图都用了相同数量的数字，不代表坐标含义相同。

Spring AI 的 `EmbeddingModel` 接口提供 `dimensions()`，用于得到模型输出维度。但维度校验只能发现“数组长度不同”，不能证明两个模型的向量可以混用。

### 2. 索引版本不只是模型名

一个可复现的向量索引版本至少应记录：

| 组成项 | 为什么必须记录 |
| --- | --- |
| Embedding 提供方与模型标识 | 决定向量空间 |
| 输出维度 | 决定向量列和索引能否接收数据 |
| 文档切分规则版本 | 决定一条向量对应哪段文本 |
| 文本清洗与标准化版本 | 决定实际送入模型的内容 |
| 距离函数 | 决定相似度排序方式 |
| 业务过滤字段版本 | 决定租户、权限、状态等检索范围 |

只更换模型却沿用旧索引，会失去这一组条件的一致性。

### 3. 双索引是什么

双索引迁移期间同时存在两个完整索引：

```text
在线查询 -> 活跃索引 v1（旧模型）
                 |
原始文档 --------+----> 回填索引 v2（新模型）
                              |
测试查询 --------------------> 影子检索与评测
```

旧索引负责稳定服务，新索引负责回填和验证。切换时只改变“当前活跃索引版本”，不在原表中混写新旧向量。

## 适用场景与不适用场景

双索引适合以下场景：

- 线上知识库不能长时间停止检索；
- 文档量较大，重新生成向量需要数小时或数天；
- 新模型效果需要通过真实业务样本验证；
- 切换失败后必须快速回滚；
- 迁移期间文档仍会持续新增或修改。

以下场景不必引入完整双索引机制：

- 本地演示项目只有少量可随时重建的数据；
- 系统允许停机，并且能在维护窗口内完成全量重建与验收；
- 向量仅用于一次性离线实验，没有稳定在线入口。

双索引也不能替代评测。它提供可切换和可回滚的工程边界，但不能自动证明新模型更好。

## 工程落地思路

### 第一步：冻结并描述旧索引

迁移前先保存旧索引的模型、维度、切分规则、距离函数、文档总数和评测基线。若这些信息无法确认，先补齐元数据和样本，不要直接开始回填。

同时准备一组能代表真实业务的问题，至少覆盖：精确术语查询、同义改写、跨段落问题、无答案问题，以及带租户、权限和文档状态过滤的问题。

### 第二步：为新模型建立独立 VectorStore

Spring AI 的 PGvector 集成可以为不同 `PgVectorStore` 指定不同表名。下面示例省略两个 `EmbeddingModel` 的提供方配置，因为 OpenAI、Ollama 或其他提供方的 Bean 创建方式不同；核心边界是每个表只能由与之匹配的模型写入和查询。

```java
package com.llcoding.blog.ai.rag;

import org.springframework.ai.embedding.EmbeddingModel;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.ai.vectorstore.pgvector.PgVectorStore;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.JdbcTemplate;

import static org.springframework.ai.vectorstore.pgvector.PgVectorStore.PgDistanceType.COSINE_DISTANCE;
import static org.springframework.ai.vectorstore.pgvector.PgVectorStore.PgIndexType.HNSW;

/**
 * 向量索引迁移配置。
 *
 * <p>分别绑定旧模型与新模型，确保两个向量空间在物理表和 Spring Bean 层面均不混用。</p>
 */
@Configuration
public class VectorIndexMigrationConfiguration {

    /**
     * 创建继续承载线上流量的旧版向量库。
     *
     * @param jdbcTemplate PostgreSQL 数据访问组件
     * @param legacyEmbeddingModel 旧索引对应的向量模型
     * @return 旧版向量库
     */
    @Bean("legacyVectorStore")
    public VectorStore legacyVectorStore(
            JdbcTemplate jdbcTemplate,
            @Qualifier("legacyEmbeddingModel") EmbeddingModel legacyEmbeddingModel) {
        return PgVectorStore.builder(jdbcTemplate, legacyEmbeddingModel)
                .dimensions(legacyEmbeddingModel.dimensions())
                .distanceType(COSINE_DISTANCE)
                .indexType(HNSW)
                .schemaName("public")
                .vectorTableName("knowledge_vector_v1")
                .initializeSchema(false)
                .build();
    }

    /**
     * 创建用于离线回填和影子评测的新版向量库。
     *
     * @param jdbcTemplate PostgreSQL 数据访问组件
     * @param targetEmbeddingModel 新索引对应的向量模型
     * @return 新版向量库
     */
    @Bean("targetVectorStore")
    public VectorStore targetVectorStore(
            JdbcTemplate jdbcTemplate,
            @Qualifier("targetEmbeddingModel") EmbeddingModel targetEmbeddingModel) {
        return PgVectorStore.builder(jdbcTemplate, targetEmbeddingModel)
                .dimensions(targetEmbeddingModel.dimensions())
                .distanceType(COSINE_DISTANCE)
                .indexType(HNSW)
                .schemaName("public")
                .vectorTableName("knowledge_vector_v2")
                .initializeSchema(false)
                .build();
    }
}
```

示例使用 `initializeSchema(false)`，表示生产表结构应由受控数据库迁移流程创建。实际列维度必须来自已确认的新模型输出，不能凭经验填写；若使用 HNSW，还要核对当前 PGvector 与 Spring AI 文档对维度和索引类型的限制。

### 第三步：从原始文档回填，不要从旧向量转换

新索引必须重新读取原始文本或规范化后的 Chunk，再调用新模型生成向量。旧向量不是可逆文本，也不存在通用可靠的“向量格式转换”。

回填任务建议按稳定主键分页，并保存进度：

```java
/**
 * 将一批已切分文档写入目标索引。
 *
 * @param documents 使用确定切分规则生成的文档批次
 */
public void backfillBatch(List<Document> documents) {
    // MAIN: 目标 VectorStore 已绑定新模型，写入时会生成目标向量空间中的向量。
    targetVectorStore.add(documents);
}
```

工程上还要保证：

1. 每个 Chunk 有稳定的业务 ID，回填重试不会制造重复记录。
2. 回填进度记录“最后成功游标”和索引版本，不只记录一个百分比。
3. 失败批次明确报错并进入重试或人工处理，不静默跳过。
4. 对源文档进行总数、状态和内容摘要对账。

### 第四步：处理迁移期间的增量变更

全量回填期间，线上文档仍可能新增、修改或删除。常见做法有两种：

| 方案 | 优点 | 风险 |
| --- | --- | --- |
| 写入时双写新旧索引 | 新索引追赶及时 | 写入链路更复杂，两个索引可能部分成功 |
| 通过事务事件表或 CDC 重放变更 | 可追踪、可重试、容易对账 | 有同步延迟，需要维护消费位点 |

对重要知识库，更推荐把数据库中的原始文档作为事实源，通过可重放事件同步两个索引。不要让向量库成为唯一数据源，也不要在某次写入失败时假装两个索引已经一致。

### 第五步：做影子检索与离线评测

影子检索是指线上请求仍使用旧索引回答，同时异步把同一检索条件发送给新索引，只记录候选结果和指标，不让新结果影响用户。

建议比较以下指标：

| 指标 | 关注点 |
| --- | --- |
| Recall@K | 标准答案相关文档是否进入前 K 条 |
| MRR | 第一条相关结果出现得是否足够靠前 |
| 无答案误召回率 | 无依据问题是否仍返回高相似度噪声 |
| 过滤正确率 | 租户、权限、状态过滤是否与旧链路一致 |
| P95 检索延迟 | 新模型和新索引是否满足接口预算 |
| 单文档向量化成本 | 全量回填与日常增量成本是否可接受 |

向量相似度分数不能跨模型直接比较。旧模型的 `0.82` 不等于新模型的 `0.82`，阈值需要在新索引上重新标定。

PGvector 的 HNSW、IVFFlat 属于近似检索索引，会用一部分召回率换取速度。评测时要把模型变化和索引参数变化拆开，否则无法判断效果变化来自哪里。

### 第六步：通过版本指针切换查询

验证通过后，查询入口只读取一个受控的“活跃索引版本”，再选择对应的 `VectorStore`。版本应由发布配置或配置中心管理，不能让模型从 Prompt 中决定。

```java
/**
 * 按已发布的索引版本执行相似度检索。
 *
 * @param request 已完成权限过滤条件组装的检索请求
 * @param activeVersion 当前发布的索引版本
 * @return 当前活跃索引返回的候选文档
 */
public List<Document> search(SearchRequest request, String activeVersion) {
    // MAIN: 版本选择来自可信发布配置，查询向量与文档向量始终由同一个模型生成。
    VectorStore vectorStore = switch (activeVersion) {
        case "v1" -> legacyVectorStore;
        case "v2" -> targetVectorStore;
        default -> throw new IllegalStateException("未配置的向量索引版本：" + activeVersion);
    };
    return vectorStore.similaritySearch(request);
}
```

切换后继续观察一段时间。若核心指标恶化，回滚版本指针即可恢复旧索引；不要在回滚时临时重新生成旧向量。

### 第七步：延迟下线旧索引

只有同时满足以下条件，才考虑删除旧索引：

- 新索引已完成全量与增量对账；
- 线上观察窗口结束，业务指标稳定；
- 回滚窗口已按变更制度关闭；
- 审计记录能说明模型、切分规则、评测结果和切换时间；
- 旧模型相关的数据保留与合规要求已经确认。

下线是单独的高风险变更，不应和首次切换放在同一个发布步骤中。

## 常见坑

### 1. 维度相同就直接复用旧表

维度相同不代表向量空间相同。模型或模型版本变化后，仍应重新生成全部文档向量。

### 2. 在同一列混写新旧向量

这会让近邻结果失去统一语义，且后续很难判断一条记录属于哪个模型。物理隔离的表、集合或命名空间更容易验证和回滚。

### 3. 新模型只向量化文档，查询仍用旧模型

索引和查询必须使用同一个 Embedding 模型。Spring Bean 命名和版本路由应把这条约束固化下来。

### 4. 只比平均相似度

不同模型的分数分布不同，平均分没有直接可比性。应使用带相关性标注的问题集比较排序质量，并重新标定拒答阈值。

### 5. 回填完成就立即删旧索引

数据齐全不代表线上效果达标。应先影子评测、灰度或受控切换，再保留明确的回滚窗口。

### 6. 迁移时顺便改变所有参数

同时更换模型、切分方式、距离函数和 HNSW 参数，会让结果不可归因。优先一次改变一个主要变量，再用评测数据决定下一步。

### 7. 忽略删除和权限变更

新增数据同步成功，不代表两个索引一致。删除、撤权、文档下线和租户迁移也必须进入增量事件与对账范围。

## 实践建议

1. 把 `模型 + 维度 + 切分规则 + 清洗规则 + 距离函数` 作为不可变索引版本记录。
2. 让原始文档库成为事实源，向量索引始终可以重建。
3. 先用小规模代表性数据验证新模型，再决定是否承担全量回填成本。
4. 为回填任务设置并发、速率和预算上限，避免影响在线模型调用与数据库负载。
5. 切换条件写成可检查的发布门禁，例如文档对账率、Recall@K、P95 延迟和无答案误召回率。
6. 日志记录索引版本、模型标识、Chunk 规则版本和查询链路，但避免记录完整敏感文档内容。
7. 在预发布环境演练切换与回滚，确认旧索引在整个回滚窗口内保持可用。

## 总结

Embedding 模型迁移的本质，是从一套语义坐标系迁移到另一套坐标系。只改模型配置，会让查询向量和历史文档向量失去可比性；只看维度相同，也无法证明两个空间兼容。

更可靠的路径是：描述并冻结旧索引，为新模型建立独立索引，从原始文档全量回填，持续同步增量变化，通过离线与影子评测验证效果，再用可信版本指针切换，最后在回滚窗口结束后下线旧索引。Spring AI 提供了 Embedding 与 VectorStore 的基础抽象，双索引状态、对账、评测和发布门禁仍需要应用层明确设计。

## 参考资料

- [Spring AI 官方文档：Embeddings](https://docs.spring.io/spring-ai/reference/api/embeddings.html)
- [Spring AI 官方文档：PGvector Vector Store](https://docs.spring.io/spring-ai/reference/api/vectordbs/pgvector.html)
- [PGvector 官方仓库：索引与距离函数说明](https://github.com/pgvector/pgvector)
- [Ollama 官方文档：Embeddings](https://docs.ollama.com/capabilities/embeddings)
