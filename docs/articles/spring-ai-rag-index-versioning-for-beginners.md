---
title: Spring AI RAG 索引版本治理入门：文档更新后，别让新旧内容一起被召回
description: 面向 Java 与 Spring Boot 初学者，讲清 RAG 文档更新、删除和重建时的索引版本、切换顺序、失败恢复与 Spring AI VectorStore 落地方式。
date: 2026-11-01
tags:
  - Spring AI
  - RAG
  - Vector Store
  - 数据一致性
  - Java
category: RAG 与知识库检索
domain: rag-retrieval
level: L3-进阶
articleType: deep-dive
---

# Spring AI RAG 索引版本治理入门：文档更新后，别让新旧内容一起被召回

很多 RAG 教程只演示“读取文件、切分、写入向量库、开始问答”。真正上线后，知识却会持续变化：产品手册发布新版本、制度文件被废止、租户删除资料、Embedding 模型需要升级。此时如果继续简单地 `add`，旧分块不会自动消失，检索可能同时召回互相矛盾的新旧内容。

解决这类问题的关键不是再调一次 Prompt，而是给索引建立明确的**版本、状态和切换协议**。本文用 Spring AI `VectorStore` 说明一种容易落地的工程方案：新版本先完整写入，校验成功后再切换读取指针，旧版本最后清理。

> 版本说明：本文以 Spring AI 2.0.2 的 `VectorStore` API 为基线。不同向量数据库对过滤表达式、批量写入、删除性能和事务的支持并不完全相同，落地前应核对所用实现的官方文档。文中的业务版本表与状态机属于应用层设计，不是 Spring AI 自动提供的功能。

## 一、背景：为什么直接覆盖并不可靠

假设知识库中有一份《退款规则》，原内容是“签收后 7 天内可申请”，新版本改为“签收后 15 天内可申请”。一次天真的更新可能是：

1. 重新读取新文件；
2. 生成新的分块和向量；
3. 调用 `vectorStore.add(newDocuments)`；
4. 认为更新已经完成。

问题在于，向量库通常把新分块当成新记录。只要旧记录没有被明确删除，检索就可能同时找到“7 天”和“15 天”。模型面对冲突上下文时，可能任选其一，也可能把两条规则拼成一个看似合理但错误的答案。

另一种做法是“先删旧数据，再写新数据”，它也有明显风险：

- 新文档解析失败时，知识库已经出现空窗；
- Embedding 服务超时后，只写入了部分分块；
- 应用进程在删除和写入之间重启；
- 多实例同时更新同一资料，后完成的旧任务覆盖了新任务；
- 删除条件缺少租户边界，误删了其他知识库的数据。

因此，文档更新不是一次普通的 CRUD，而是一个跨越源文件、解析器、Embedding 模型、向量库与业务数据库的发布流程。

## 二、小白先理解三个核心概念

### 1. 业务文档、分块与向量记录不是一回事

一份 PDF 是业务文档，切分后会产生多个 `Document`，每个分块又会对应一条向量记录。删除业务文档时，必须能定位它派生出的全部分块。

建议每个分块至少携带这些元数据：

| 元数据 | 作用 | 示例 |
| --- | --- | --- |
| `tenantId` | 隔离租户 | `tenant-1001` |
| `knowledgeBaseId` | 隔离知识库 | `kb-product` |
| `sourceId` | 标识原始业务文档 | `refund-policy` |
| `sourceVersion` | 标识本次发布版本 | `20261101-001` |
| `chunkNo` | 标识分块顺序 | `3` |
| `contentHash` | 判断内容是否变化 | SHA-256 摘要 |

不要只依赖文件名。文件可能重命名，同名文件也可能属于不同租户或知识库。

### 2. 文档 ID解决“这一块是谁”，版本解决“现在该读哪一批”

稳定的分块 ID可以帮助幂等重试，例如由租户、知识库、源文档、版本和分块序号共同确定。版本号则把一次发布产生的所有分块归为一组。

```text
tenant-1001 / kb-product / refund-policy / 20261101-001 / chunk-0003
```

如果重试同一发布任务，应复用同一个版本号和分块 ID；如果文档内容发生变化，应创建新版本，而不是悄悄复用旧版本身份。

### 3. “写入完成”不等于“已经对查询生效”

新版本写入向量库后，还应经过数量、元数据和抽样检索校验。只有校验通过，业务数据库里的“当前可读版本”才切到新版本。这个动作类似一次小型发布：构建产物先准备好，验收后再让流量进入。

## 三、适用场景与不适用场景

### 适用场景

- 企业制度、产品手册和帮助中心会频繁修订；
- RAG 服务有多租户或多个知识库；
- 文档需要删除、下线或满足数据保留要求；
- Embedding 模型、向量维度或切分策略需要迁移；
- 不能接受重建索引期间完全不可查询；
- 需要审计某个答案当时使用了哪一版知识。

### 不适用场景

- 一次性演示项目，数据只导入一次且不会变化；
- 数据规模很小，可以在维护窗口整体停机重建；
- 强监管场景要求删除请求立即完成且可证明，此时不能只依赖延迟清理；
- 希望用版本治理代替源文件权限控制、内容审核或检索结果鉴权；
- 向量库不支持所需的元数据过滤，又没有在应用层建立等价隔离能力。

## 四、推荐的发布状态机

可以在关系数据库中为每次索引发布保存一条记录：

```text
PREPARING -> WRITING -> VERIFYING -> ACTIVE -> RETIRED -> DELETED
                    \-> FAILED
```

各状态的职责如下：

| 状态 | 含义 | 查询是否使用 |
| --- | --- | --- |
| `PREPARING` | 已创建发布任务，尚未写向量 | 否 |
| `WRITING` | 正在生成并写入分块 | 否 |
| `VERIFYING` | 写入结束，正在校验 | 否 |
| `ACTIVE` | 当前对外提供检索的版本 | 是 |
| `RETIRED` | 已被新版本替代，等待清理 | 否 |
| `FAILED` | 本次发布失败，保留原因用于排查 | 否 |
| `DELETED` | 对应向量已完成物理删除 | 否 |

核心顺序是：

1. 为新内容创建唯一 `sourceVersion`；
2. 解析、切分并为每个分块补齐隔离元数据；
3. 写入新版本向量；
4. 校验分块数量、元数据与抽样检索；
5. 在业务数据库事务中把新版本设为 `ACTIVE`，旧版本设为 `RETIRED`；
6. 查询只过滤当前 `ACTIVE` 版本；
7. 后台任务分批删除旧版本向量，再将其标记为 `DELETED`。

这是一种“先扩后缩”的切换方式。写入阶段会短暂占用双份存储，但不会因为新版本构建失败而让旧版本提前消失。

## 五、Spring Boot 工程落地思路

### 1. 为新版本构造分块元数据

下面假设上游已经完成读取和文本切分。示例直接在主流程中构造 Spring AI `Document`，避免把简单逻辑拆成一次性辅助方法。

```java
/**
 * RAG 索引发布服务。
 *
 * <p>负责把业务文档的新版本写入向量库，并与业务版本记录协作完成发布切换。</p>
 */
@Service
public class RagIndexPublishService {

    private final VectorStore vectorStore;
    private final KnowledgeVersionRepository knowledgeVersionRepository;

    public RagIndexPublishService(
            VectorStore vectorStore,
            KnowledgeVersionRepository knowledgeVersionRepository) {
        this.vectorStore = vectorStore;
        this.knowledgeVersionRepository = knowledgeVersionRepository;
    }

    /**
     * 发布业务文档的新索引版本。
     *
     * @param tenantId 租户标识
     * @param knowledgeBaseId 知识库标识
     * @param sourceId 原始业务文档标识
     * @param sourceVersion 本次发布的唯一版本号
     * @param chunks 已完成切分的文本列表
     */
    public void publish(
            String tenantId,
            String knowledgeBaseId,
            String sourceId,
            String sourceVersion,
            List<String> chunks) {

        knowledgeVersionRepository.createWritingVersion(
                tenantId, knowledgeBaseId, sourceId, sourceVersion, chunks.size());

        List<Document> documents = IntStream.range(0, chunks.size())
                .mapToObj(chunkNo -> {
                    String content = chunks.get(chunkNo);
                    String documentId = tenantId + ":" + knowledgeBaseId + ":"
                            + sourceId + ":" + sourceVersion + ":" + chunkNo;

                    Map<String, Object> metadata = Map.of(
                            "tenantId", tenantId,
                            "knowledgeBaseId", knowledgeBaseId,
                            "sourceId", sourceId,
                            "sourceVersion", sourceVersion,
                            "chunkNo", chunkNo,
                            "contentHash", DigestUtils.sha256Hex(content));

                    return Document.builder()
                            .id(documentId)
                            .text(content)
                            .metadata(metadata)
                            .build();
                })
                .toList();

        // MAIN：新版本完整写入并校验前，旧版本仍继续对外提供检索。
        vectorStore.add(documents);
        knowledgeVersionRepository.markVerifying(
                tenantId, knowledgeBaseId, sourceId, sourceVersion);

        // MAIN：这里应执行数量核对和抽样检索；校验失败必须让发布进入 FAILED。
        knowledgeVersionRepository.activateVersion(
                tenantId, knowledgeBaseId, sourceId, sourceVersion);
    }
}
```

`DigestUtils` 来自 Apache Commons Codec；如果项目已经有统一摘要工具，应优先复用。示例中的 `activateVersion` 应在关系数据库本地事务中完成“新版本激活、旧版本退役”，并通过唯一约束保证同一业务文档只有一个活动版本。

需要注意：`vectorStore.add` 与关系数据库更新通常不在同一个本地事务里。即使方法上添加 `@Transactional`，也不能自动回滚已经写入外部向量库的数据。因此失败恢复必须依靠状态、幂等 ID和补偿清理，而不是假设存在跨系统原子事务。

### 2. 检索时始终带上当前版本过滤条件

业务数据库先查出当前活动版本，再把隔离条件传给向量检索：

```java
/**
 * 在指定业务文档的当前活动版本中执行相似度检索。
 *
 * @param tenantId 租户标识
 * @param knowledgeBaseId 知识库标识
 * @param sourceId 原始业务文档标识
 * @param question 用户问题
 * @return 仅来自当前活动版本的相关分块
 */
public List<Document> searchCurrentVersion(
        String tenantId,
        String knowledgeBaseId,
        String sourceId,
        String question) {

    String sourceVersion = knowledgeVersionRepository.requireActiveVersion(
            tenantId, knowledgeBaseId, sourceId);

    FilterExpressionBuilder builder = new FilterExpressionBuilder();
    Filter.Expression filter = builder.and(
            builder.eq("tenantId", tenantId),
            builder.eq("knowledgeBaseId", knowledgeBaseId),
            builder.eq("sourceId", sourceId),
            builder.eq("sourceVersion", sourceVersion)).build();

    // MAIN：租户、知识库、源文档和版本四个边界必须同时进入检索条件。
    return vectorStore.similaritySearch(SearchRequest.builder()
            .query(question)
            .topK(5)
            .filterExpression(filter)
            .build());
}
```

如果一次查询需要覆盖知识库中的许多业务文档，不应先逐个查询活动版本再拼出超长过滤表达式。更常见的做法是给一次知识库快照分配统一的 `indexVersion`，所有文档完成构建后整体切换；或者把活动版本映射同步到向量库支持的别名、命名空间或集合机制中。具体能力取决于所选向量数据库。

### 3. 新版本激活后再删除旧版本

Spring AI 2.0.2 的 `VectorStore` 提供按 ID列表和按过滤表达式删除的方式。已知精确 ID时，优先分批按 ID删除；需要按业务维度删除一整版数据时，可以使用元数据过滤：

```java
/**
 * 删除已退役的文档版本。
 *
 * @param tenantId 租户标识
 * @param knowledgeBaseId 知识库标识
 * @param sourceId 原始业务文档标识
 * @param retiredVersion 已退役版本号
 */
public void deleteRetiredVersion(
        String tenantId,
        String knowledgeBaseId,
        String sourceId,
        String retiredVersion) {

    FilterExpressionBuilder builder = new FilterExpressionBuilder();
    Filter.Expression filter = builder.and(
            builder.eq("tenantId", tenantId),
            builder.eq("knowledgeBaseId", knowledgeBaseId),
            builder.eq("sourceId", sourceId),
            builder.eq("sourceVersion", retiredVersion)).build();

    // MAIN：删除条件必须包含完整隔离边界，禁止只按 sourceId 模糊删除。
    vectorStore.delete(filter);
    knowledgeVersionRepository.markDeleted(
            tenantId, knowledgeBaseId, sourceId, retiredVersion);
}
```

官方文档明确指出，过滤删除是否需要扫描索引由具体实现决定，大规模删除应分批执行。因此生产系统还应记录待删除分块 ID，控制单批大小、重试次数和删除速率，避免清理任务影响在线检索。

## 六、删除业务文档时怎么处理

“文档更新”和“用户要求删除”不能完全共用延迟策略。

普通版本替换可以先把旧版本标记为 `RETIRED`，让查询立即不可见，再低优先级物理清理。涉及隐私、合同或监管要求的删除，则应建立可审计流程：

1. 先把业务文档状态改为 `DELETING`，检索入口立即拒绝使用；
2. 枚举并删除所有版本的向量记录；
3. 删除解析缓存、对象存储副本和派生摘要；
4. 校验不能再通过检索找到相关内容；
5. 记录删除时间、范围和结果，但日志中不保留被删正文；
6. 全部完成后再标记为 `DELETED`。

向量记录不是唯一副本。只删向量库而保留原文件、缓存或日志，不等于完成了数据删除。

## 七、怎样校验一次发布真的可用

至少应做四类检查：

| 检查 | 要回答的问题 |
| --- | --- |
| 数量校验 | 预期分块数与成功写入数是否一致 |
| 元数据校验 | 每个分块是否都有租户、知识库、来源和版本 |
| 抽样检索 | 用代表性问题能否命中新版本内容 |
| 隔离校验 | 使用旧版本或其他租户过滤时是否无法误命中 |

不要只检查 `vectorStore.add` 没有抛异常。一次写入调用成功，并不能证明每个分块的内容正确、过滤字段可用，也不能证明召回质量达到上线标准。

可以为发布任务记录这些指标：

- `rag_index_publish_duration_seconds`：各阶段耗时；
- `rag_index_chunks_expected` 与 `rag_index_chunks_written`：预期和实际分块数；
- `rag_index_publish_failed_total`：按失败阶段统计；
- `rag_index_retired_chunks`：等待清理的旧分块量；
- `rag_search_version_mismatch_total`：检索结果版本不符合预期的次数。

## 八、常见坑

### 1. 只在 Prompt 里写“优先使用最新资料”

如果旧资料仍进入上下文，模型不一定能稳定判断谁更新。版本选择应在检索阶段完成，而不是交给模型猜。

### 2. 先删后写

这种顺序会制造知识空窗。除非业务明确允许停机重建，否则应先准备新版本，再切换读取，最后清理旧版本。

### 3. 以为 `@Transactional` 能覆盖向量库

关系数据库事务不会天然覆盖远程向量数据库和 Embedding 服务。跨系统流程需要状态机、幂等键、重试和补偿任务。

### 4. 用随机 ID重试同一批分块

每次重试都生成新 ID会造成重复记录。分块 ID应由稳定业务身份和版本确定，重试同一版本时保持不变。

### 5. 删除过滤条件不完整

只写 `sourceId == 'manual'` 可能跨租户误删。查询和删除都必须带上相同的隔离边界，并为这些路径编写集成测试。

### 6. 把开发环境的重建配置带到生产

以 PGvector 为例，Spring AI 提供 `remove-existing-vector-store-table` 配置，官方说明它会在启动时删除已有向量表。它不应作为生产更新方案，也不能替代版本化发布。

### 7. 更换 Embedding 模型却继续写原索引

向量维度或语义空间变化后，新旧向量通常不应混在同一检索空间。应构建独立索引或表，完成质量验证后整体切换。PGvector 官方页面也提示，维度变化需要重建对应向量表结构。

## 九、实践建议

1. 把租户、知识库、源文档、版本和分块序号定义为统一元数据契约；
2. 同一版本的任务重试必须幂等，不要生成第二批随机身份记录；
3. 发布状态和当前版本指针放在可事务更新的业务数据库中；
4. 新版本校验通过前，查询继续使用旧版本；
5. 查询与删除复用相同的隔离维度，并用跨租户测试验证；
6. 对大量旧分块采用限速、分批、可恢复的后台清理；
7. 保存切分策略版本、Embedding 模型标识和内容摘要，方便审计与迁移；
8. 对强合规删除建立单独 SLA，不把“查询不可见”误当成“物理删除完成”。

## 十、总结

RAG 的可靠性不只取决于模型和召回算法，还取决于知识如何更新、切换和退出。最重要的工程原则可以浓缩为一句话：**新版本先准备并校验，读取指针后切换，旧版本再清理。**

Spring AI `VectorStore` 提供了写入、检索过滤和删除的统一入口，但版本状态、并发控制、失败恢复和审计仍是应用职责。只要从第一天就给分块补齐稳定身份与版本元数据，后续的更新、删除、Embedding 迁移和问题追踪都会清晰很多。

## 参考资料

- [Spring AI：Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Spring AI：ETL Pipeline](https://docs.spring.io/spring-ai/reference/api/etl-pipeline.html)
- [Spring AI：PGvector Vector Store](https://docs.spring.io/spring-ai/reference/api/vectordbs/pgvector.html)
- [Spring AI 2.0.2 API：VectorStore](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/vectorstore/VectorStore.html)
