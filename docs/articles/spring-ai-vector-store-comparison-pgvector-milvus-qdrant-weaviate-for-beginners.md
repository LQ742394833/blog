---
title: Spring AI 向量数据库选型实战：从 PGvector 到 Milvus、Qdrant 与 Weaviate 的集成对比
description: 面对 Spring AI 支持的多种向量数据库实现，你的 Java 应用应该选哪个？本文从集成方式、功能特性、运维复杂度与迁移策略四个维度给出选择依据。
date: 2026-09-12
tags:
  - Spring AI
  - 向量数据库
  - PGvector
  - Milvus
  - Qdrant
  - Weaviate
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: comparison
---

# Spring AI 向量数据库选型实战：从 PGvector 到 Milvus、Qdrant 与 Weaviate 的集成对比

**一句话结论**：如果团队已有 PostgreSQL 运维经验且数据量在千万级以内，PGvector 是最低摩擦的选择；如果预期数据量过亿、需要 GPU 索引或分布式部署，Milvus 更合适；Qdrant 在单机高吞吐场景下表现优异；Weaviate 在混合搜索与 GraphQL 生态上独具优势。不存在"最好的向量数据库"，只有"最适合你当前阶段"的选择。

## 背景

Spring AI 从 1.0 开始就提供了统一的 `VectorStore` 抽象接口，让开发者可以在不改变业务代码的前提下切换不同的向量数据库实现。截至目前，Spring AI 官方支持以下向量数据库实现：

| 向量数据库 | Starter 依赖 | 最小版本支持 | 核心特性 |
| :--- | :--- | :--- | :--- |
| PGvector | `pgvector-store-spring-boot-starter` | 0.8.x | PostgreSQL 扩展，SQL 与向量查询同库 |
| Milvus | `milvus-store-spring-boot-starter` | 0.8.x | 分布式向量数据库，GPU 加速索引 |
| Qdrant | `qdrant-store-spring-boot-starter` | 0.8.x | Rust 实现的专用向量数据库，单机性能高 |
| Weaviate | `weaviate-store-spring-boot-starter` | 0.8.x | 附带 GraphQL 接口的多模态向量数据库 |
| Redis | `redis-store-spring-boot-starter` | 1.0.0 | 基于 Redis Stack 的向量搜索模块 |
| Chroma | `chroma-store-spring-boot-starter` | 0.8.x | 轻量级嵌入式向量数据库 |
| Pinecone | `pinecone-store-spring-boot-starter` | 0.8.x | 全托管 SaaS 向量数据库 |
| Neo4j | `neo4j-store-spring-boot-starter` | 1.0.0 | 图数据库 + 向量索引 |
| Oracle | `oracle-store-spring-boot-starter` | 1.0.0 | Oracle 23ai 向量搜索 |
| Typesense | `typesense-store-spring-boot-starter` | 1.0.0 | 开源全文搜索 + 向量检索 |

本文聚焦 PGvector、Milvus、Qdrant 和 Weaviate 这四种在生产环境中使用最广泛的开源自托管方案，从集成代码、功能对比、运维策略到迁移方案做系统对比。

## 什么是 VectorStore 抽象

Spring AI 的 `VectorStore` 接口定义了一组标准操作，**抽象了向量数据库的底层差异**，让业务代码只需要面向接口编程：

```java
// MAIN: VectorStore 核心接口方法
public interface VectorStore {
    // MAIN: 存储向量
    void add(List<Document> documents);

    // MAIN: 相似度检索，返回 Top-K
    List<Document> similaritySearch(SearchRequest request);

    // MAIN: 删除文档
    void delete(List<String> idList);

    // MAIN: 获取数据库类型
    String getDatabase();
}
```

通过这个接口，你的业务代码不需要关心底层是 PGvector 还是 Milvus——只管 `vectorStore.similaritySearch(...)`，切换数据库时只需要换 Starter 依赖和配置。

## 四种向量数据库的集成详解

### 1. PGvector：PostgreSQL 扩展方案

PGvector 是 PostgreSQL 的向量检索扩展，**不需要额外部署独立的向量数据库服务**，因为数据直接存在 PostgreSQL 表中。

**Maven 依赖：**

```xml
<dependency>
    <groupId>org.springframework.ai</groupId>
    <artifactId>spring-ai-pgvector-store-spring-boot-starter</artifactId>
</dependency>
```

**application.yml 配置：**

```yaml
spring:
  ai:
    vectorstore:
      pgvector:
        # MAIN: 必须先在数据库中创建 pgvector 扩展
        initialize-schema: true  # 自动建表
        index-type: ivfflat      # 索引类型：ivfflat 或 hnsw
        distance-type: cosine    # 距离度量：cosine / euclidean / inner_product
        dimensions: 1536         # 向量维度，必须与 Embedding 模型匹配
        # MAIN: 创建 HNSW 索引时的参数（推荐生产环境选用 HNSW）
        # create-index: true
        # hnsw:
        #   m: 16               # HNSW 最大连接数
        #   ef-construction: 64 # 构建时的动态列表大小
```

**核心优缺点：**

| 维度 | PGvector |
| :--- | :--- |
| 运维 | ✅ 零额外服务，复用 PostgreSQL 备份/主从 |
| 数据量 | ⚠️ 千万级以内表现好，上亿级需谨慎 |
| 索引构建 | 支持 IVFFlat 和 HNSW，HNSW 精度更高 |
| SQL 联合查询 | ✅ 直接在 WHERE 中组合结构化条件 |
| 事务支持 | ✅ 完全支持 ACID |
| 扩展性扩展性扩展性 | ⚠️ 单机写，只读副本可水平扩展 |

**典型适用场景：** 中小规模 RAG 系统，已有 PostgreSQL 基础设施，数据量不超过千万级。

### 2. Milvus：分布式向量数据库

Milvus 是专门为向量检索设计的分布式数据库，**天然支持分片、副本和 GPU 加速索引**。

**Maven 依赖：**

```xml
<dependency>
    <groupId>org.springframework.ai</groupId>
    <artifactId>spring-ai-milvus-store-spring-boot-starter</artifactId>
</dependency>
```

**application.yml 配置：**

```yaml
spring:
  ai:
    vectorstore:
      milvus:
        host: localhost
        port: 19530
        database: default
        # MAIN: Collection 名，类似关系数据库的表
        collection-name: my_vectors
        # MAIN: 索引类型
        index-type: ivf_flat     # IVF_FLAT / IVF_SQ8 / HNSW / GPU_IVF_FLAT 等
        metric-type: cosine      # COSINE / IP / L2
        dimensions: 1536
        # MAIN: 自动建集（Collection），生产建议手动管理 Schema
        initialize-schema: true
```

```java
// MAIN: Milvus 特有的连接客户端配置
@Configuration
public class MilvusVectorStoreConfig {

    @Bean
    public MilvusServiceClient milvusClient() {
        // 连接到 Milvus 集群
        return new MilvusServiceClient(
            ConnectParam.newBuilder()
                .withHost("localhost")
                .withPort(19530)
                .build()
        );
    }
}
```

**核心优缺点：**

| 维度 | Milvus |
| :--- | :--- |
| 运维 | 🔴 需要独立部署，建议使用 Kubernetes 或 Docker Compose |
| 数据量 | ✅ 亿级以上规模，支持分片和分区 |
| 索引构建 | ✅ 最丰富：IVF、HNSW、DiskANN、GPU 索引 |
| SQL 联合查询 | 🔴 位图标量索引，不如 PG SQL 灵活 |
| 事务支持 | ⚠️ 单行事务 |
| 扩展性 | ✅ 原生分布式，写读均可扩展 |

**典型适用场景：** 大规模检索系统，数据量过亿，需要 GPU 加速索引或分布式部署。

### 3. Qdrant：Rust 实现的专用向量引擎

Qdrant 使用 Rust 编写，**单机性能极高，Filter 能力在专用向量数据库中属于第一梯队**。

**Maven 依赖：**

```xml
<dependency>
    <groupId>org.springframework.ai</groupId>
    <artifactId>spring-ai-qdrant-store-spring-boot-starter</artifactId>
</dependency>
```

**application.yml 配置：**

```yaml
spring:
  ai:
    vectorstore:
      qdrant:
        host: localhost
        port: 6334       # gRPC 端口
        api-key:         # 可选：API Key 认证
        collection-name: my_collection
        # MAIN: Qdrant 在创建 Collection 时设定向量配置
        initialize-schema: true
```

```java
// MAIN: Qdrant 的 Payload（元数据）过滤天然强大
SearchRequest request = SearchRequest.query(topK)
    .withSimilarityThreshold(0.75)
    .withFilterExpression("category == 'documentation' && version >= 2.0");

List<Document> results = vectorStore.similaritySearch(request);
```

**核心优缺点：**

| 维度 | Qdrant |
| :--- | :--- |
| 运维 | ✅ 单二进制文件部署，Docker 一行启动 |
| 数据量 | ✅ 单机千万至亿级，集群扩展也成熟 |
| 索引构建 | HNSW，参数可控 |
| Filter 能力 | ✅ 专用向量数据库中最强的元数据过滤 |
| 事务支持 | ⚠️ 单点写入时保证一致性 |
| 扩展性 | ✅ 支持多节点集群 |

**典型适用场景：** 中等规模 RAG 系统，对元数据过滤有较高要求，部署环境有限但需要高性能。

### 4. Weaviate：多模态与 GraphQL 生态

Weaviate 的特色是**将向量化、检索和 GraphQL 查询统一到一个服务中**，并且原生支持多模态数据的投递。

**Maven 依赖：**

```xml
<dependency>
    <groupId>org.springframework.ai</groupId>
    <artifactId>spring-ai-weaviate-store-spring-boot-starter</artifactId>
</dependency>
```

**application.yml 配置：**

```yaml
spring:
  ai:
    vectorstore:
      weaviate:
        host: localhost:8080
        api-key:
        scheme: http
        # MAIN: Weaviate 的 Class 概念，对应 Collection
        class-name: Document
        # MAIN: 可选的 Weaviate 特有配置
        consistency-level: ONE   # ONE / QUORUM / ALL
```

```java
// MAIN: Weaviate 原生支持混合搜索（向量 + 关键词）
SearchRequest request = SearchRequest.query("什么是向量数据库")
    .withTopK(5)
    .withSimilarityThreshold(0.75)
    // Weaviate 的 hybrid 搜索开关
    .withFilterExpression("alpha == 0.75");  // alpha=1 纯向量，alpha=0 纯关键词
```

**核心优缺点：**

| 维度 | Weaviate |
| :--- | :--- |
| 运维 | ✅ Docker Compose，单机部署简单 |
| 数据量 | ✅ 亿级，支持多租户和分片 |
| 索引构建 | HNSW，自动构建 |
| 混合搜索 | ✅ 原生支持向量+关键词混合检索 |
| GraphQL 接口 | ✅ 直接通过 GraphQL 查询 |
| 模块化 | ✅ 集成了生成式/聚合模块 |

**典型适用场景：** 需要开箱即用的混合搜索，团队熟悉 GraphQL，或者涉及多模态数据的管理。

## 选型决策：四个问题帮你确定方向

架构选型不能只看功能列表，需要结合团队现状。以下四个问题可以帮助你快速缩小范围：

### 问题一：团队是否已经有 PostgreSQL 运维能力？

```
┌─────────────────────────────┐
│ 已有 PostgreSQL 团队能力？   │
├──────────┬──────────────────┤
│   是     │   否             │
│  ↓       │   ↓              │
│ PGvector │ 看问题二          │
│ (最低摩擦)│                  │
└──────────┴──────────────────┘
```

如果团队已经有 DBA、已有 PostgreSQL 集群、已有备份恢复流程，PGvector 是最低门槛的选择——**不需要学习新的运维工具，不需要部署新服务**。

### 问题二：数据规模预期在哪里？

| 数据量级 | 推荐方案 | 理由 |
| :--- | :--- | :--- |
| < 100 万 | 四种均可，PGvector 最省事 | 这个量级 HNSW 索引足够快 |
| 100 万 ~ 1000 万 | PGvector / Qdrant | PG 可用，Qdrant 单机抗压 |
| 1000 万 ~ 1 亿 | Qdrant / Milvus / Weaviate | PG 压力较大 |
| > 1 亿 | Milvus / Weaviate | 需要分片和分布式能力 |

### 问题三：需要什么样的过滤和查询能力？

- **需要复杂 SQL 关联查询**：→ PGvector（向量和数据在同一数据库，JOIN 无压力）
- **需要高性能元数据过滤**：→ Qdrant（Filter 性能优于大多数专用向量库）
- **需要混合搜索（向量 + 全文）**：→ Weaviate（开箱即用）
- **纯向量检索，不需要复杂条件**：→ 四种都可以

### 问题四：团队运维能力如何？

- **有 Kubernetes 和 DBA 团队**：→ Milvus（发挥分布式优势）
- **无专职运维，只有 1~2 个后端**：→ PGvector 或 Qdrant
- **需要托管服务免运维**：→ 考虑 Pinecone（SaaS）

## 迁移策略：从一种向量数据库切换到另一种

Spring AI 的 VectorStore 抽象让迁移代码层面的改动最小，但**数据迁移是需要认真规划的部分**。

### 场景一：开发阶段从 PGvector 切换到 Qdrant

这是最顺畅的场景——数据可以重新生成。

```java
// MAIN: 只需要换 Bean，业务代码不动
@Configuration
@Profile("dev")
public class DevVectorStoreConfig {
    // 开发环境用内存或轻量 Qdrant
    // @Bean public VectorStore qdrantVectorStore(...) { ... }
}

@Configuration
@Profile("prod")
public class ProdVectorStoreConfig {
    // 生产环境用 PGvector
    // @Bean public VectorStore pgVectorStore(...) { ... }
}
```

**改动范围：**
- 替换 pom.xml 中的 Starter 依赖
- 更新 application.yml 配置
- Spring Boot 的 `@ConditionalOnClass` 自动装配换 Bean
- 业务代码：**零改动**

### 场景二：生产环境在线迁移

生产环境的向量数据不能重新生成（例如已经积累了 500 万条知识库文档），需要**双写并行 + 渐进切换**。

```java
// MAIN: 双写模式——写入两个向量库
@Component
public class DualWriteVectorStore implements VectorStore {

    private final VectorStore primary;    // 旧库
    private final VectorStore secondary;  // 新库

    @Override
    public void add(List<Document> documents) {
        // MAIN: 写入旧库（生产正常运行）
        primary.add(documents);
        // MAIN: 同步写入新库（异步也可）
        secondary.add(documents);
    }

    @Override
    public List<Document> similaritySearch(SearchRequest request) {
        // MAIN: 读流量逐步切换到新库
        return secondary.similaritySearch(request);
    }
    // ... delete 等类似
}
```

**迁移步骤：**
1. 部署 DualWriteVectorStore，写流量写入新旧两库
2. 使用后台脚本从旧库批量导出 + 重新嵌入到新库（召回一致性检查）
3. 读流量迁移：先在 10%、50%、100% 三个阶梯验证召回率一致
4. 确认新库召回率不低于旧库 95%，切换读流量 100%
5. 保留 DualWrite 一周，然后下线旧库

### 场景三：迁移前后的召回一致性验证

迁移后不能用"感觉差不多"来评估，必须量化验证：

```java
// MAIN: 用同一组评估查询对比两个库的召回差异
public class RecallComparisonEvaluator {

    public Report evaluate(VectorStore oldStore, VectorStore newStore,
                           List<String> testQueries) {
        int totalHits = 0;
        int overlapHits = 0;

        for (String query : testQueries) {
            SearchRequest request = SearchRequest.query(query).withTopK(10);
            Set<String> oldIds = toIdSet(oldStore.similaritySearch(request));
            Set<String> newIds = toIdSet(newStore.similaritySearch(request));

            // MAIN: 计算新旧结果的重叠率
            Set<String> intersection = new HashSet<>(oldIds);
            intersection.retainAll(newIds);

            totalHits += oldIds.size();
            overlapHits += intersection.size();
        }

        double overlapRate = (double) overlapHits / totalHits;
        // MAIN: 如果重叠率低于 80%，说明迁移存在显著差异
        return new Report(overlapRate, overlapRate >= 0.80);
    }
}
```

**关键原则：** 迁移前后使用**相同的 Embedding 模型**，避免维度不同或 Embedding 分布差异导致对比失效。

## 常见坑

### 坑一：Embedding 维度不匹配

每个向量数据库的 Collection/Table 初始化时都会固定维度。如果后续切换了 Embedding 模型（比如从 1536 维换成 1024 维），**不会自动重建索引**，写入时会直接报错或静默截断。

**解决：** 维度变更需要重建 Collection / Table，并重新做全量 Embedding 与写入。

### 坑二：Metadata Filter 语法不通用

虽然 Spring AI 提供了 `SearchRequest.withFilterExpression()` 的统一方式，但其 Filter Expression 语法在各实现中表现不一致：

```java
// PGvector 的过滤是 SQL WHERE 子句
.withFilterExpression("category = 'doc' AND version >= 2")

// Qdrant 的过滤语法类似 JSON 路径
// Spring AI 会尝试转换，但复杂条件可能丢精度

// Weaviate 的过滤使用 Where 过滤器
// 部分操作符与其他实现不兼容
```

**解决：** 如果涉及复杂的 Metadata 过滤逻辑，建议封装一个 Filter 适配层，或者提前确认目标数据库的过滤能力覆盖你的所有查询模式。

### 坑三：忽略距离度量的差异

PGvector 默认使用 `cosine` 距离，Milvus 默认使用 `L2`，Qdrant 默认使用 `Cosine`，Weaviate 默认使用 `cosine`。

不同距离度量下的阈值不能直接类比。例如 `similarityThreshold = 0.7` 在 Cosine 距离下可能召回合理，但在 L2 距离下可能完全不同。

**解决：** 迁移后重新标定相似度阈值，不要复用旧库的阈值。

### 坑四：自动建表/建 Collection 的风险

`initialize-schema: true` 在开发环境很方便，但**生产环境强烈建议手动管理 Schema**。因为：

- 自动建表可能使用不适合生产负载的默认参数
- 索引类型、参数（如 HNSW 的 M 和 efConstruction）需要根据数据分布调优
- 生产环境的 DDL 变更应该走数据库迁移脚本

```yaml
# 生产环境配置
spring:
  ai:
    vectorstore:
      pgvector:
        initialize-schema: false  # 手动管理，不走自动
```

## 实践建议

1. **MVP 阶段无脑选 PGvector**：你大概率已经有 PostgreSQL，不需要多部署一个服务。如果应用的数据量在百万级，PGvector + HNSW 足够。

2. **持续监控数据量和查询延迟**：当向量搜索耗时 > 200ms 或召回准确率下降时，再考虑迁移。不要在 1 万条数据时就开始纠结选哪个向量库。

3. **统一 Embedding 维度**：决定使用哪种 Embedding 模型后，尽量固定维度。维度迁移（如从 1536 维改为 1024 维）会触发全量数据重建，Cost 不小。

4. **Metadata Filter 驱动选择**：如果你的应用大量依赖复杂的元数据过滤（多条件组合、范围查询、嵌套结构），**优先用 Qdrant 或 PGvector**，这两种的过滤能力最成熟。

5. **运维复杂度也要算成本**：一个多部署的 Milvus 集群（3 个 Worker + 3 个 Query Node + Mix Coord + Root Coord + Proxy）的维护成本，可能比向量数据库本身的 License 成本更高。

## 总结

| 比较维度 | PGvector | Milvus | Qdrant | Weaviate |
| :--- | :--- | :--- | :--- | :--- |
| 部署难度 | ★☆☆（复用 PostgreSQL） | ★★★（K8s 推荐） | ★★☆（单二进制） | ★★☆（Docker） |
| 查询性能 | ★★☆（千万级够用） | ★★★（GPU 加速） | ★★★（单机高吞吐） | ★★☆（混合搜索均衡） |
| 过滤能力 | ★★★（SQL） | ★★☆（位图索引） | ★★★（Payload 过滤） | ★★☆（Where 过滤器） |
| 分布式扩展 | ★☆☆（只读副本） | ★★★（原生） | ★★☆（支持集群） | ★★☆（支持分片） |
| 混合搜索 | ⚠️ 需组合插件 | ⚠️ 需配合其他方案 | ⚠️ 需配合其他方案 | ✅ 原生支持 |
| 生态集成 | ★★★（Spring AI + JDBC） | ★★☆（独立 SDK） | ★★☆（gRPC/REST） | ★★☆（GraphQL） |

**选型没有银弹**：PGvector 适合"先跑起来"，Qdrant 适合"中等规模 + 高性能过滤"，Milvus 适合"亿级 + 分布式 + GPU 索引"，Weaviate 适合"混合搜索 + GraphQL 生态"。选最合适你**当下**阶段的那一个，并且在迁移时做好召回一致性验证。

## 参考资料

- [Spring AI Vector Stores 官方文档](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [PGvector GitHub 仓库](https://github.com/pgvector/pgvector)
- [Milvus 官方文档](https://milvus.io/docs)
- [Qdrant 官方文档](https://qdrant.tech/documentation/)
- [Weaviate 官方文档](https://weaviate.io/developers/weaviate)
- [Spring AI PGvector Store Starter](https://docs.spring.io/spring-ai/reference/api/vectordbs/pgvector.html)
- [Spring AI Milvus Store Starter](https://docs.spring.io/spring-ai/reference/api/vectordbs/milvus.html)
- [Spring AI Qdrant Store Starter](https://docs.spring.io/spring-ai/reference/api/vectordbs/qdrant.html)
- [Spring AI Weaviate Store Starter](https://docs.spring.io/spring-ai/reference/api/vectordbs/weaviate.html)
