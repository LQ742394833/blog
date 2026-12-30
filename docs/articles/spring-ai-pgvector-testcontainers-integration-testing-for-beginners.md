---
title: Spring AI + Testcontainers 向量检索集成测试入门：别让 Mock 掩盖 PGvector 差异
description: 面向 Java 开发者讲清如何用真实 PostgreSQL/PGvector 容器验证 Spring AI 的建表、向量维度、相似度检索与 Metadata Filter。
date: 2026-09-09
tags:
  - Spring AI
  - Testcontainers
  - PGvector
  - 集成测试
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI + Testcontainers 向量检索集成测试入门：别让 Mock 掩盖 PGvector 差异

RAG 单元测试全部通过，不代表向量检索真的能工作。最容易漏掉的故障往往发生在数据库边界：扩展没有安装、向量维度不一致、距离类型配错、Metadata Filter 翻译结果不符合预期，或者测试数据在用例之间互相污染。

对使用 Spring AI 和 PGvector 的 Java 项目，一个实用做法是：**单元测试继续验证业务分支，少量关键集成测试使用 Testcontainers 启动真实 PGvector，并用可重复的测试 EmbeddingModel 验证数据库契约。** 这样既不依赖外部模型网络，也不会用 Mock 绕开最需要验证的部分。

## 背景：为什么 Mock VectorStore 不够

Mock 很适合回答“查询服务有没有传入 tenantId”或“没有结果时是否拒答”，但它无法发现下面这些问题：

- 测试环境没有 `vector`、`hstore` 或 `uuid-ossp` 扩展；
- `embedding vector(1536)` 与模型实际输出维度不一致；
- HNSW 索引使用的操作符类与距离类型不匹配；
- Spring AI 的过滤表达式转换为 PostgreSQL JSON Path 后行为有差异；
- schema、table 或初始化配置只在本地开发库中“碰巧存在”；
- 数据清理不完整，导致测试顺序改变后结果漂移。

因此，向量检索测试通常需要三层：

| 层级 | 主要对象 | 是否访问真实数据库 | 目标 |
| --- | --- | --- | --- |
| 单元测试 | 查询编排、权限判断、拒答逻辑 | 否 | 快速覆盖业务分支 |
| PGvector 集成测试 | `PgVectorStore`、SQL、扩展、过滤器 | 是 | 验证数据库契约 |
| 端到端评测 | 真实 Embedding、检索、生成模型 | 是 | 验证整体答案质量 |

本文聚焦第二层。它不能替代离线检索评测，也不应该在每个测试中调用付费模型。

## 核心概念：固定数据库，固定向量，固定断言

一个可重复的集成测试需要控制三个变量。

第一，数据库版本和扩展版本必须固定。Testcontainers 每次从同一个镜像创建隔离实例，避免开发机已有表结构掩盖初始化问题。第二，EmbeddingModel 必须确定性输出：同一文本每次产生同一向量，并明确返回维度。第三，断言业务不变量，而不是过度绑定近似索引返回的每一位小数。

Spring AI `PgVectorStore` 当前支持 HNSW、IVFFlat 和精确检索，并默认不自动初始化 schema；如果改变 embedding 维度，需要重建向量表。官方文档还说明 Metadata Filter 会转换为 PostgreSQL JSON Path 表达式。这些正是容器集成测试应覆盖的契约。

## 适用场景与不适用场景

适合使用 Testcontainers 的场景包括：

- CI 中需要验证 Flyway/Liquibase 脚本与 PGvector 扩展；
- 升级 Spring AI、PostgreSQL 或 pgvector 前执行回归测试；
- 使用 Metadata Filter 做租户、状态、文档类型过滤；
- 自定义 schema、表名、距离类型或索引类型；
- 曾出现“本地正常、测试或生产环境报维度错误”的问题。

它不适合验证模型语义质量、生产数据规模下的 P95 延迟或 HNSW 参数调优。容器中的十几条固定数据无法代表百万级索引；相关工作需要独立的评测集、基准数据和性能环境。

## 依赖准备：让版本由 BOM 管理

下面只展示关键依赖。Spring AI 与 Spring Boot 的具体版本应由项目现有 BOM 统一管理，不要在每个依赖上分别手写版本。

```xml
<dependency>
    <groupId>org.springframework.ai</groupId>
    <artifactId>spring-ai-starter-vector-store-pgvector</artifactId>
</dependency>

<dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-testcontainers</artifactId>
    <scope>test</scope>
</dependency>

<dependency>
    <groupId>org.testcontainers</groupId>
    <artifactId>postgresql</artifactId>
    <scope>test</scope>
</dependency>

<dependency>
    <groupId>org.testcontainers</groupId>
    <artifactId>junit-jupiter</artifactId>
    <scope>test</scope>
</dependency>
```

`PostgreSQLContainer` 可以使用兼容 PostgreSQL 的替代镜像。示例固定 `pgvector/pgvector:0.8.6-pg17`，因为 pgvector 官方当前提供该版本化标签；实际项目应选择与生产 PostgreSQL 主版本一致、并经过团队验证的标签，不要长期依赖浮动的 `latest`。

## 工程落地：启动真实 PGvector 容器

Spring Boot 的 `@ServiceConnection` 可以从容器生成 JDBC 连接信息，测试代码无需手工拼接动态端口。替代镜像需要显式声明它兼容 `postgres`。

```java
package com.example.ai.rag;

import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * PGvector 集成测试容器基类，统一固定数据库与扩展版本。
 */
@Testcontainers
abstract class PgVectorIntegrationTestSupport {

    private static final DockerImageName PGVECTOR_IMAGE = DockerImageName
            .parse("pgvector/pgvector:0.8.6-pg17")
            .asCompatibleSubstituteFor("postgres");

    /**
     * 为当前测试类提供隔离的 PostgreSQL 与 PGvector 实例。
     */
    @Container
    @ServiceConnection
    static final PostgreSQLContainer<?> POSTGRESQL = new PostgreSQLContainer<>(PGVECTOR_IMAGE)
            .withDatabaseName("ai_test")
            .withUsername("test")
            .withPassword("test");
}
```

不要写死 `localhost:5432`。Testcontainers 会映射随机宿主机端口；硬编码端口不仅容易冲突，也会让并行 CI 失败。

## 测试配置：显式初始化与固定维度

集成测试可以让 Spring AI 初始化 schema，用来验证自动配置是否完整。生产环境通常更适合用迁移脚本管理结构，二者要分别测试。

```yaml
# src/test/resources/application-pgvector-test.yml
spring:
  ai:
    vectorstore:
      pgvector:
        initialize-schema: true
        dimensions: 4
        index-type: HNSW
        distance-type: COSINE_DISTANCE
        schema-validation: true
```

这里故意使用四维测试向量，使测试快速且容易理解。测试用的 EmbeddingModel 也必须声明四维；不要把生产模型的 1536、3072 等维度想当然地复制进测试。

一个简单的确定性模型可以按测试词汇返回固定向量。它只服务于数据库契约测试，不是在模拟真实模型的语义能力。

```java
package com.example.ai.rag;

import java.util.List;
import java.util.stream.Collectors;
import org.springframework.ai.document.Document;
import org.springframework.ai.embedding.Embedding;
import org.springframework.ai.embedding.EmbeddingModel;
import org.springframework.ai.embedding.EmbeddingRequest;
import org.springframework.ai.embedding.EmbeddingResponse;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;

/**
 * 向量检索测试配置，为固定文本生成可重复的四维向量。
 */
@TestConfiguration(proxyBeanMethods = false)
class DeterministicEmbeddingTestConfiguration {

    /**
     * 创建仅用于集成测试的确定性 EmbeddingModel。
     *
     * @return 固定输出四维向量的测试模型
     */
    @Bean
    EmbeddingModel embeddingModel() {
        return new EmbeddingModel() {
            @Override
            public EmbeddingResponse call(EmbeddingRequest request) {
                List<Embedding> embeddings = request.getInstructions().stream()
                        .map(this::vectorOf)
                        .map(vector -> new Embedding(vector, 0))
                        .collect(Collectors.toList());
                return new EmbeddingResponse(embeddings);
            }

            @Override
            public float[] embed(Document document) {
                return vectorOf(document.getText());
            }

            @Override
            public int dimensions() {
                return 4;
            }

            /**
             * 按测试语义生成固定向量，未知文本直接暴露测试样本错误。
             *
             * @param text 待向量化文本
             * @return 四维测试向量
             */
            private float[] vectorOf(String text) {
                // MAIN：测试映射保持显式，避免哈希碰撞使断言偶发失败。
                if (text.contains("退款") || text.contains("退货")) {
                    return new float[] {1.0F, 0.0F, 0.0F, 0.0F};
                }
                if (text.contains("发票")) {
                    return new float[] {0.0F, 1.0F, 0.0F, 0.0F};
                }
                throw new IllegalArgumentException("测试文本未配置固定向量：" + text);
            }
        };
    }
}
```

如果当前 Spring AI 小版本中的 `EmbeddingRequest` API 有变化，应以项目锁定版本的 Javadoc 为准调整测试夹具。测试夹具也属于代码，升级依赖时必须编译验证，不能从博客片段盲目复制。

## 编写第一条检索与过滤集成测试

下面的测试同时验证四件事：容器可连接、扩展与表可初始化、相似度排序能工作、租户过滤不会返回其他租户文档。

```java
package com.example.ai.rag;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.SearchRequest;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;

/**
 * 使用真实 PGvector 验证向量检索与租户元数据过滤。
 */
@SpringBootTest
@ActiveProfiles("pgvector-test")
@Import(DeterministicEmbeddingTestConfiguration.class)
class KnowledgeVectorStoreIntegrationTest extends PgVectorIntegrationTestSupport {

    @Autowired
    private VectorStore vectorStore;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    /**
     * 清理测试表，保证每个用例不依赖执行顺序。
     */
    @BeforeEach
    void cleanVectorStore() {
        jdbcTemplate.update("DELETE FROM vector_store");
    }

    /**
     * 验证退款问题只命中当前租户的退款文档。
     */
    @Test
    void shouldRetrieveRefundDocumentOnlyFromCurrentTenant() {
        vectorStore.add(List.of(
                new Document("退款申请可在订单页发起", Map.of("tenantId", "tenant-a")),
                new Document("退货完成后自动退款", Map.of("tenantId", "tenant-b")),
                new Document("电子发票可在开票中心下载", Map.of("tenantId", "tenant-a"))));

        List<Document> results = vectorStore.similaritySearch(SearchRequest.builder()
                .query("如何退款")
                .topK(5)
                .similarityThreshold(0.8D)
                .filterExpression("tenantId == 'tenant-a'")
                .build());

        assertThat(results)
                .extracting(Document::getText)
                .containsExactly("退款申请可在订单页发起");
        assertThat(results)
                .allSatisfy(document -> assertThat(document.getMetadata().get("tenantId"))
                        .isEqualTo("tenant-a"));
    }
}
```

权限类过滤要同时断言“该出现的出现”和“不该出现的绝不出现”。只断言第一名文本正确，可能漏掉后续结果中的跨租户数据。

## 还应该补哪些契约测试

建议至少保留以下用例：

1. **扩展与列维度**：查询 `pg_extension` 和系统目录，确认扩展已安装、列维度符合配置。
2. **Metadata Filter**：覆盖等值、集合、组合条件，以及业务真正使用的字段类型。
3. **删除与更新**：验证文档删除后不可检索，更新流程不会残留旧向量。
4. **空结果**：过滤条件排除全部文档时必须返回空集合，由上层执行拒答，而不是放宽权限。
5. **迁移脚本**：生产关闭自动建表时，先运行真实迁移，再启动 Spring 上下文验证 schema。

索引存在不代表查询计划一定使用它。若业务对索引有明确要求，可使用足够规模的专用基准数据检查 `EXPLAIN`；不要在三条测试数据上断言优化器必须选择 HNSW。

## 常见坑

### 1. 测试仍然调用远程 Embedding API

这会引入密钥、网络、限流、费用和模型漂移。PGvector 契约测试使用确定性模型；真实模型质量放到独立端到端评测中。

### 2. 使用浮动镜像标签

同一个测试昨天通过、今天失败，可能只是镜像内容变化。固定 pgvector 与 PostgreSQL 主版本，并通过依赖更新流程主动升级。

### 3. 开启容器复用后忘记清理数据

Testcontainers 的 reusable containers 仍是实验能力，而且官方明确不建议在 CI 使用。即使本地开启复用，也必须让每条测试自行建立数据边界。

### 4. 断言近似检索的完整顺序

HNSW 和 IVFFlat 以部分召回率换取速度，索引参数与数据量都可能影响后续名次。测试应断言关键文档、权限边界和最低质量，不要把全部排序写成脆弱快照。

### 5. 用 `remove-existing-vector-store-table=true` 清理测试

该配置会在启动时删除已有向量表，风险远高于普通数据清理。生产配置绝不能复用；集成测试也优先使用隔离数据库和显式清理。

### 6. 测试与生产距离类型不一致

余弦距离、欧氏距离和负内积含义不同，索引操作符类也不同。测试配置应复制生产的距离策略，仅缩小向量维度和数据规模。

## 实践建议

- 将 PGvector 集成测试单独打标签，提交时运行关键用例，夜间流水线运行完整集合；
- 把镜像、Spring AI 和数据库迁移版本一起纳入升级清单；
- 单元测试检查过滤条件是否构造正确，集成测试检查过滤条件在 PostgreSQL 中是否真的生效；
- 每个测试类使用固定小数据集，并在用例前清理，避免依赖顺序；
- CI 失败时保留容器日志、Spring 启动日志和实际 SQL 错误，但不要输出数据库密码或敏感文档正文；
- 为端到端评测另建任务，记录真实 embedding 模型、维度、评测集版本和质量指标。

## 总结

向量检索不是一个可以完全 Mock 的普通接口。真正的风险集中在 Spring AI、JDBC、PostgreSQL 扩展、向量列、索引与 JSON Metadata 交界处。

最小可行方案是：固定版本的 PGvector 容器、四维确定性测试模型、真实 `PgVectorStore`、显式数据清理，以及针对排序和租户过滤的双向断言。先用这组测试守住数据库契约，再用独立评测回答“真实模型搜得好不好”，测试职责才不会混在一起。

## 参考资料

- [Spring AI PGvector 官方文档](https://docs.spring.io/spring-ai/reference/api/vectordbs/pgvector.html)
- [Spring Boot Testcontainers 与 Service Connections](https://docs.spring.io/spring-boot/reference/testing/testcontainers.html)
- [Testcontainers for Java PostgreSQL 模块](https://java.testcontainers.org/modules/databases/postgres/)
- [Testcontainers reusable containers 说明](https://java.testcontainers.org/features/reuse/)
- [pgvector 官方仓库与 Docker 镜像说明](https://github.com/pgvector/pgvector)
