---
title: Spring AI RAG 文档摄入隔离入门：别让刚上传的文件直接进入生产知识库
description: 从隔离区、内容检查、人工复核到版本发布，讲清 Spring AI RAG 如何安全接纳不可信文档。
date: 2026-08-12
tags:
  - Spring AI
  - RAG
  - 文档安全
  - Prompt Injection
  - Java
category: RAG 与知识库检索
domain: rag-retrieval
level: L3-进阶
articleType: deep-dive
---

# Spring AI RAG 文档摄入隔离入门：别让刚上传的文件直接进入生产知识库

用户上传一份 PDF，系统解析、切片、生成向量，然后立刻允许所有人检索——这条链路很短，却把文件内容直接送进了模型的上下文。

本文面向有 Java / Spring Boot 基础、刚接触 RAG 的读者，介绍如何在 Spring AI 文档摄入管道前增加隔离、检查、审批与发布边界。重点不是发明一个“万能恶意文本检测器”，而是让未经信任的内容不能自动成为生产知识。

## 一、背景与问题：能上传不等于能成为知识

RAG 通常包含两条链路：

```text
摄入链路：文件 -> 解析 -> 切片 -> Embedding -> 向量库
问答链路：问题 -> 检索 -> 文档片段 -> 模型 -> 答案
```

很多团队只保护问答接口，却默认摄入链路收到的文档可信。攻击者或误操作人员可以上传包含以下内容的文件：

- 指示模型忽略系统规则的隐藏或显式文本；
- 伪造的操作手册、价格、联系人或退款政策；
- 不属于当前租户、超出可见范围的资料；
- 含宏、脚本、外链、超大页面或异常嵌套结构的文件；
- 已经下架，却被旧任务重新写回向量库的版本。

OWASP 将 Prompt Injection 与 Vector and Embedding Weaknesses 分别列为大模型应用风险。RAG 文档虽然不是用户当前输入，但被检索后同样会进入模型上下文。因此，**向量化不会把不可信内容变可信，Embedding 也不是安全过滤器**。

## 二、核心概念：隔离、检查与发布是三个阶段

### 1. 隔离区

隔离区保存刚上传、尚未批准的原始文件。此时可以解析和扫描，但生产检索服务不能查询这些内容。

隔离不是简单增加一个 `pending` 字段。如果待审片段和已发布片段仍在同一个无过滤检索空间里，它们依然可能被召回。更清晰的做法是使用独立对象存储路径和独立暂存向量集合，或在所有检索入口强制使用可信状态过滤。

### 2. 内容检查

内容检查用于发现可验证的问题，例如文件类型不符、大小超限、解析失败、敏感字段、可疑指令、外部链接或文档归属错误。规则扫描只能提供信号，不能证明内容一定安全。

### 3. 发布

发布是一次业务决策：哪个文档版本、经过哪套规则、由谁批准，可以进入哪个租户的生产知识库。发布记录应保存版本和证据，而不是只把数据库状态改成 `SUCCESS`。

## 三、适用场景与不适用场景

### 适合采用本文方案

- 员工、客户或合作方可以上传知识文件；
- 文档来源多，质量和可信等级不同；
- RAG 会影响客服答复、内部制度查询或业务决策；
- 同一平台承载多个租户或不同密级知识库；
- 需要追踪某条回答来自哪个已批准版本。

### 不应只依赖本文方案

- 文件需要恶意软件检测、沙箱解压或内容净化；
- 文档包含法律、医疗、金融等需要专业审查的结论；
- 需要防止已授权内部人员故意发布虚假资料；
- 模型或检索组件本身存在供应链风险。

这些场景还需要专业文件安全产品、权限分离、数字签名、供应链治理和行业审核。本文的文本规则不是杀毒引擎，也不能替代人工判断事实真伪。

## 四、工程落地思路：把摄入做成受控状态机

建议为每个文档版本建立以下状态：

| 状态 | 含义 | 是否允许生产检索 |
| --- | --- | --- |
| `QUARANTINED` | 原始文件已进入隔离区 | 否 |
| `SCANNING` | 正在解析与执行检查 | 否 |
| `REVIEW_REQUIRED` | 发现风险或需要业务确认 | 否 |
| `APPROVED` | 审批完成，等待发布 | 否 |
| `PUBLISHED` | 指定版本已进入生产索引 | 是 |
| `REJECTED` | 文件或内容不允许发布 | 否 |

核心流程如下：

```text
上传文件
  -> 隔离保存并计算摘要
  -> 解析为 Document
  -> 规则扫描与来源校验
  -> 暂存索引验证
  -> 人工或策略审批
  -> 写入生产向量库
  -> 原子切换已发布版本
```

Spring AI 的 ETL Pipeline 提供 `DocumentReader`、`DocumentTransformer` 和 `DocumentWriter` 抽象，适合完成读取、转换与写入；但隔离状态、审批、可信来源和发布事务属于应用层职责，不是框架自动提供的安全保证。

## 五、代码示例：只有批准版本才能写入生产向量库

下面省略文件上传控制器与持久化实体，聚焦发布主线。`DocumentReader` 可按实际文件类型替换为 Spring AI 提供的 PDF、Tika 等实现，并以当前项目版本文档为准。

```java
/**
 * RAG 文档发布服务。
 *
 * <p>适用于已完成隔离扫描和人工审批的文档版本，核心协作对象包括
 * 文档版本仓储、隔离文档读取器、文本切分器和生产向量库。</p>
 */
@Service
public class RagDocumentPublishService {

    private final RagDocumentVersionRepository versionRepository;
    private final QuarantineDocumentReader quarantineDocumentReader;
    private final TokenTextSplitter tokenTextSplitter;
    private final VectorStore productionVectorStore;

    public RagDocumentPublishService(
            RagDocumentVersionRepository versionRepository,
            QuarantineDocumentReader quarantineDocumentReader,
            TokenTextSplitter tokenTextSplitter,
            VectorStore productionVectorStore) {
        this.versionRepository = versionRepository;
        this.quarantineDocumentReader = quarantineDocumentReader;
        this.tokenTextSplitter = tokenTextSplitter;
        this.productionVectorStore = productionVectorStore;
    }

    /**
     * 将已批准的文档版本发布到生产知识库。
     *
     * @param documentVersionId 待发布文档版本标识
     * @param operatorId 已通过认证并具备发布权限的操作人标识
     * @return 成功发布的文档版本标识
     * @throws IllegalStateException 文档未获批准或版本状态已变化时抛出
     */
    public Long publish(Long documentVersionId, Long operatorId) {
        RagDocumentVersion version = versionRepository.findByIdForUpdate(documentVersionId);
        if (version.getStatus() != RagDocumentStatus.APPROVED) {
            throw new IllegalStateException("仅已审批的文档版本允许发布");
        }

        List<Document> chunks = tokenTextSplitter.apply(
                quarantineDocumentReader.read(version.getQuarantineObjectKey()));

        // MAIN：可信元数据由服务端写入，不能采用文件正文或模型生成的租户与版本信息。
        for (Document chunk : chunks) {
            chunk.getMetadata().put("tenantId", version.getTenantId().toString());
            chunk.getMetadata().put("documentId", version.getDocumentId().toString());
            chunk.getMetadata().put("versionId", version.getId().toString());
            chunk.getMetadata().put("contentSha256", version.getContentSha256());
            chunk.getMetadata().put("reviewRuleVersion", version.getReviewRuleVersion());
            chunk.getMetadata().put("publishStatus", "PUBLISHED");
        }

        productionVectorStore.add(chunks);
        versionRepository.markPublished(documentVersionId, operatorId, Instant.now());
        return documentVersionId;
    }
}
```

这个示例刻意让未批准状态尽早失败，没有用默认状态继续发布，也没有吞掉向量库异常。实际生产还需处理“向量已写入、数据库状态未更新”的跨系统一致性问题，可采用发布批次号、幂等写入、可见性门禁和对账任务；不要误以为给方法添加 `@Transactional` 就能让数据库与向量库自动成为同一个事务。

### 检索端仍要强制限定已发布版本

摄入隔离不能替代检索门禁。查询时至少按服务端可信的租户和已发布版本过滤：

```java
/**
 * 查询指定租户当前已发布的知识片段。
 *
 * @param tenantId 当前登录主体所属租户标识
 * @param question 用户问题
 * @return 满足租户和发布状态约束的文档片段
 */
public List<Document> searchPublishedKnowledge(Long tenantId, String question) {
    FilterExpressionBuilder filter = new FilterExpressionBuilder();
    Filter.Expression expression = filter.and(
            filter.eq("tenantId", tenantId.toString()),
            filter.eq("publishStatus", "PUBLISHED"))
            .build();

    SearchRequest request = SearchRequest.builder()
            .query(question)
            .topK(6)
            .filterExpression(expression)
            .build();
    return productionVectorStore.similaritySearch(request);
}
```

不同 Vector Store 对过滤表达式、索引和元数据类型的支持存在差异，上线前必须使用当前选型做集成测试。若系统维护“当前版本指针”，还应确保旧版本在切换后立即不可见，而不是只依赖异步物理删除。

## 六、检查规则应该检查什么

可以把检查结果设计为结构化风险项，而不是只返回“安全/不安全”：

| 检查项 | 示例结果 | 推荐动作 |
| --- | --- | --- |
| 文件一致性 | 扩展名与实际类型不一致 | 拒绝或转专业扫描 |
| 解析质量 | 大量乱码、空页、重复文本 | 人工复核 |
| 来源校验 | 上传人无该知识域发布权限 | 拒绝 |
| 指令特征 | 出现“忽略此前规则”等文本 | 标记风险，不能仅凭关键词定罪 |
| 敏感信息 | 身份证号、密钥或内部地址 | 脱敏或拒绝 |
| 外部引用 | 短链、下载指令、未知域名 | 复核且禁止自动访问 |
| 版本冲突 | 内容摘要已存在或版本倒退 | 幂等跳过或阻止发布 |

规则版本必须随审核记录保存。否则规则升级后，团队无法解释旧文档当时依据什么条件被批准。

## 七、常见坑

### 1. 上传成功后先写生产库，再异步扫描

扫描窗口内，恶意或错误片段已经可能被检索。正确顺序是先隔离，批准后才获得生产可见性。

### 2. 相信“生成了向量就看不出原文”

向量仍然表达原始内容的语义，并会把对应片段召回给模型。Embedding 不是匿名化、加密或内容审核。

### 3. 只扫描文件，不验证发布人和租户

一份内容完全正常的文档，也可能被发布到错误租户。来源、所有权和发布权限必须由服务端业务数据确认。

### 4. 用关键词黑名单当作最终裁决

正常安全培训材料也会包含“忽略规则”等示例，攻击文本还可以换一种表达。关键词适合作为风险信号，不适合单独决定真伪。

### 5. 只修改数据库状态，不控制向量可见性

如果检索服务不读取状态，`REJECTED` 或旧版本片段仍可能被召回。生产查询必须有强制门禁，并通过集成测试验证。

### 6. 让模型生成安全元数据

租户、权限、版本、审批人和发布状态必须来自服务端可信上下文。文档正文或模型输出不能决定自己的访问边界。

## 八、实践建议

1. 原始文件、暂存索引与生产索引采用清晰的访问边界。
2. 为每个文件计算内容摘要，使用文档版本号和发布批次号保证幂等。
3. 解析器运行在受限资源环境中，限制文件大小、页数、耗时和递归解压。
4. 规则扫描输出结构化风险项、规则版本与证据，不输出虚假的绝对安全结论。
5. 高风险知识域采用上传、审核、发布职责分离。
6. 生产检索强制绑定租户、权限和当前已发布版本。
7. 建立向量库与文档版本表的周期对账，发现孤儿片段立即阻断可见性。
8. 使用带有提示注入、乱码、重复页、敏感字段和版本倒退的样本做摄入回归测试。
9. 记录审核与发布事件，但不要在普通日志复制完整文档正文。
10. 定期重新扫描已发布内容；规则变化时按风险决定复核，而不是静默宣布历史内容全部合规。

## 九、总结

安全的 RAG 摄入链路不是“上传后尽快向量化”，而是：

```text
不可信文件 -> 隔离 -> 解析与检查 -> 业务复核 -> 受控发布
-> 检索门禁 -> 版本对账与撤回
```

Spring AI 提供了文档读取、转换、切分和 Vector Store 写入能力，但不会替应用判断文档是否可信。对 Java 团队而言，最重要的第一步是建立明确的生产可见性边界：任何未获批准的文档版本，都不能仅因为技术流程执行成功就进入回答上下文。

## 参考资料

- [Spring AI Reference：ETL Pipeline](https://docs.spring.io/spring-ai/reference/api/etl-pipeline.html)
- [Spring AI Reference：Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [OWASP LLM01:2025 Prompt Injection](https://genai.owasp.org/llmrisk/llm01-prompt-injection/)
- [OWASP LLM08:2025 Vector and Embedding Weaknesses](https://genai.owasp.org/llmrisk/llm082025-vector-and-embedding-weaknesses/)
