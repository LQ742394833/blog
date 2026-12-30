---
title: Spring AI RAG 删除一致性入门：文档下架后，别让向量库继续回答
description: 面向 Java 开发者讲清 RAG 文档删除中的逻辑下架、Outbox、向量清理、检索门禁与周期对账，并给出 Spring AI 工程示例。
date: 2026-08-10
tags:
  - Spring AI
  - RAG
  - 向量数据库
  - 数据一致性
category: RAG 与知识库检索
domain: rag-retrieval
level: L3-进阶
articleType: deep-dive
---

# Spring AI RAG 删除一致性入门：文档下架后，别让向量库继续回答

在普通内容系统里，一篇文档从数据库中被标记为“已下架”，列表页不再展示，事情似乎就结束了。

但在 RAG 系统里，原文、解析结果、文本切片、Embedding、向量记录、检索缓存可能分散在不同存储中。只删除业务表中的一行，向量库里的旧切片仍可能被召回，模型也就可能继续引用已经撤回、过期甚至依法要求删除的内容。

这类残留可以叫作“幽灵知识”：业务系统认为它不存在，AI 却仍然知道它。

本文面向有 Java / Spring Boot 基础、刚开始做 AI 工程的读者，讲清楚怎样把文档删除设计成一条可重试、可审计、可对账的流程。

> 本文 API 示例按 2026 年 8 月 10 日可访问的 Spring AI 2.0.0 官方文档编写。状态机、Outbox、检索门禁和对账任务是应用层工程设计，不是 Spring AI 自动提供的能力。不同 `VectorStore` 实现的过滤、删除可见性和批量限制可能不同，上线前必须核对所用向量数据库的官方说明。

## 背景与问题

一份知识库文档通常会产生多份派生数据：

```text
原始文档
  -> 解析后的正文
  -> 多个文本切片
  -> 每个切片的 Embedding
  -> 向量库记录
  -> 检索结果或答案缓存
```

删除请求却往往只落在最前面的业务系统。下面这些失败都会留下残余：

| 现象 | 根因 |
| --- | --- |
| 原文已下架，AI 仍能引用 | 只更新业务表，没有删除向量切片 |
| 删除任务偶尔永久丢失 | 数据库提交后才发送内存事件，进程恰好宕机 |
| 一份文档只删掉部分切片 | 批量删除超时，任务又被错误标记为成功 |
| A 租户的清理影响 B 租户 | 删除条件只有 `sourceId`，缺少租户与知识库边界 |
| 删除后短时间仍能搜到 | 底层存储、缓存或副本存在可见性延迟 |
| 恢复文档时出现新旧内容混用 | 恢复时复用了旧索引状态，没有重新发布确定版本 |

真正的问题不是“有没有调用一次 `delete`”，而是：从业务下架开始，到所有派生数据不可检索并完成物理清理为止，系统能否证明每一步最终完成。

## 核心概念

### 1. 逻辑下架与物理删除是两件事

逻辑下架的目标是立即阻止内容继续参与回答；物理删除的目标是清理向量、对象、缓存等派生数据。

两者不应该倒过来：

```text
推荐：先逻辑下架 -> 立即禁止检索 -> 异步物理删除
危险：先物理删除 -> 最后才更新业务状态
```

如果先删向量，业务事务随后回滚，原文仍是启用状态，但检索数据已经不完整。如果先下架，即使物理清理暂时失败，检索门禁仍能阻止内容进入模型上下文。

### 2. 删除一致性通常是最终一致性

业务数据库和向量数据库通常不共享同一个本地事务。下面的写法看似直观，却存在两个方向的不一致：

```java
knowledgeDocumentRepository.markDeleted(documentId);
vectorStore.delete(chunkIds);
```

- 数据库提交、向量删除失败：业务已下架，但向量仍残留。
- 向量删除成功、数据库事务回滚：业务仍启用，但知识残缺。

因此，工程目标不应是假装存在一个跨系统原子事务，而应是：业务状态先可靠提交，删除意图不丢失，后台任务可以重复执行，最终完成物理清理。

### 3. 删除任务必须可幂等重试

同一个删除任务执行两次，最终结果仍应是“目标切片不存在”。这要求删除范围由稳定业务标识描述，例如：

```text
tenantId + knowledgeBaseId + sourceId + sourceVersion
```

不要只依赖一次导入时临时生成、之后无法找回的随机切片 ID。Spring AI 的 `VectorStore` 支持按 ID 列表删除，也支持按元数据过滤表达式删除；具体选择取决于底层实现能力和你的数据规模。

### 4. “任务成功”必须有业务定义

调用方法没有抛异常，只能说明本次调用被底层实现接受，不能自动证明以下事实：

- 所有目标切片都已不可检索。
- 检索缓存和答案缓存已经失效。
- 对象存储中的解析副本已经删除。
- 所有副本或节点都已观察到删除结果。

可靠流程需要记录预期删除范围、每个派生存储的处理状态、重试次数、最后错误和最终核验结果。

## 适用场景与不适用场景

### 适合采用本文方案

- 企业制度、产品手册、客服知识等会下架或撤回的知识库。
- 多租户系统，需要证明删除范围没有越界。
- 删除失败允许后台重试，但内容必须立即停止回答。
- 有合规、审计或数据保留期限要求。
- 原文与向量数据位于不同存储中。

### 不适合只做异步最终一致性

- 法规或合同要求在确定时间点完成所有副本的物理删除。
- 删除后的任何短暂可见都不可接受，且底层存储无法提供所需保证。
- 系统没有稳定的文档标识、租户边界或可核验的派生数据清单。
- 向量库实现不支持所需的删除或过滤能力。

这些场景需要先暂停相关知识库查询，完成同步清理和独立核验后再恢复服务。不能用“后台稍后会删”替代明确的合规承诺。

## 工程落地思路

### 1. 建立删除状态机

一个足够实用的最小状态机可以是：

| 状态 | 含义 | 是否允许进入检索 |
| --- | --- | --- |
| `ACTIVE` | 当前版本可用 | 允许 |
| `RETIRING` | 已收到下架请求，正在清理 | 禁止 |
| `DELETED` | 派生数据已清理并核验 | 禁止 |
| `DELETE_FAILED` | 清理多次失败，等待人工处理 | 禁止 |

关键规则是：只有 `ACTIVE` 能进入检索。`DELETE_FAILED` 不能因为后台任务失败而重新开放，这符合“问题尽早暴露”的原则。

### 2. 在同一事务中写入业务状态和 Outbox

Outbox 是业务数据库中的一张待处理事件表。下架事务同时更新文档状态并插入删除任务，两者要么一起提交，要么一起回滚。

```java
package com.llcoding.blog.ai.rag;

import java.time.Instant;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 知识文档下架服务。
 *
 * <p>该服务负责在同一个本地事务中关闭文档检索资格，并登记后续物理清理任务。</p>
 */
@Service
public class KnowledgeDocumentRetireService {

    private final KnowledgeDocumentRepository documentRepository;
    private final RagDeleteOutboxRepository outboxRepository;

    public KnowledgeDocumentRetireService(KnowledgeDocumentRepository documentRepository,
            RagDeleteOutboxRepository outboxRepository) {
        this.documentRepository = documentRepository;
        this.outboxRepository = outboxRepository;
    }

    /**
     * 下架指定知识文档版本。
     *
     * @param tenantId 当前租户标识
     * @param knowledgeBaseId 知识库标识
     * @param sourceId 业务文档稳定标识
     * @param sourceVersion 待下架的确定版本
     */
    @Transactional
    public void retire(String tenantId, String knowledgeBaseId,
            String sourceId, String sourceVersion) {
        // MAIN：先关闭检索资格，再可靠登记物理删除意图，避免出现“事件丢了但文档仍可回答”。
        int updatedRows = documentRepository.markRetiring(
            tenantId, knowledgeBaseId, sourceId, sourceVersion, Instant.now()
        );
        if (updatedRows != 1) {
            throw new IllegalStateException("知识文档不存在、版本不匹配或已进入下架流程");
        }

        outboxRepository.insertDeleteTask(
            tenantId, knowledgeBaseId, sourceId, sourceVersion, Instant.now()
        );
    }
}
```

这里不使用“提交后发一个普通内存事件”作为唯一可靠通道。因为数据库提交成功后、事件被消费者接收前，进程可能退出。Spring 的事务绑定事件适合让监听动作与事务阶段关联，但官方文档也明确要求理解监听阶段和事务上下文；需要可靠投递时，仍应使用可持久化的 Outbox 或消息基础设施。

### 3. 后台任务按完整边界删除向量

下面示例使用 Spring AI 的元数据过滤删除。它突出业务主线，任务领取、并发锁和重试调度应复用项目已有基础设施。

```java
package com.llcoding.blog.ai.rag;

import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.ai.vectorstore.filter.FilterExpressionBuilder;
import org.springframework.stereotype.Component;

/**
 * RAG 向量删除任务处理器。
 *
 * <p>该处理器根据租户、知识库、文档和版本四个边界删除对应切片，避免误删其他数据。</p>
 */
@Component
public class RagVectorDeleteTaskHandler {

    private final VectorStore vectorStore;
    private final RagDeleteOutboxRepository outboxRepository;
    private final KnowledgeDocumentRepository documentRepository;

    public RagVectorDeleteTaskHandler(VectorStore vectorStore,
            RagDeleteOutboxRepository outboxRepository,
            KnowledgeDocumentRepository documentRepository) {
        this.vectorStore = vectorStore;
        this.outboxRepository = outboxRepository;
        this.documentRepository = documentRepository;
    }

    /**
     * 执行一条待处理的向量删除任务。
     *
     * @param task 已被当前工作节点可靠领取的删除任务
     */
    public void handle(RagDeleteTask task) {
        FilterExpressionBuilder builder = new FilterExpressionBuilder();

        // MAIN：删除条件必须包含完整数据隔离边界，不能只按 sourceId 删除。
        vectorStore.delete(builder.and(
            builder.eq("tenantId", task.tenantId()),
            builder.eq("knowledgeBaseId", task.knowledgeBaseId()),
            builder.eq("sourceId", task.sourceId()),
            builder.eq("sourceVersion", task.sourceVersion())
        ).build());

        // 只有删除调用和核验流程都满足业务标准后，才允许完成任务并推进文档状态。
        documentRepository.markDeleted(
            task.tenantId(), task.knowledgeBaseId(), task.sourceId(), task.sourceVersion()
        );
        outboxRepository.markCompleted(task.id());
    }
}
```

示例中的 `markDeleted` 与 `markCompleted` 应在一个业务数据库事务中执行。向量删除不在这个本地事务中，因此任务如果在向量删除后、状态提交前崩溃，会再次执行删除。这正是删除操作必须幂等的原因。

还要注意：并非所有向量数据库都以完全相同的方式实现过滤删除。数据量很大时，优先评估底层产品的原生批量删除、分页限制、任务状态和可见性语义，不要假设统一接口抹平了所有差异。

### 4. 让检索门禁独立于物理删除

仅依赖后台删除不够。文档进入 `RETIRING` 后，查询链路必须立即拒绝它。

可以采用两道门禁：

1. 检索前：只允许查询当前启用的知识库版本和租户范围。
2. 检索后：把召回文档的 `sourceId + sourceVersion` 与业务库中的 `ACTIVE` 状态复核，再交给模型。

第二道门禁能挡住尚未物理删除的残留向量。代价是可能需要适度扩大初始召回数量，再过滤后取最终 `topK`。如果被过滤数据过多导致不足，应明确返回“可用资料不足”或继续执行受控补充检索，不能把已下架内容重新塞回上下文。

对于强合规场景，还应在下架期间暂停目标知识库回答，直到物理删除和核验完成。

### 5. 清理缓存与其他派生数据

向量不是唯一副本。删除任务清单通常还应包括：

- 文档解析后的中间文本。
- OCR 结果和图片描述。
- 检索结果缓存、语义缓存和最终答案缓存。
- 对象存储中的切片文件或临时文件。
- 搜索索引、重排索引等其他检索副本。

缓存键应包含稳定的知识库版本或内容版本，这样下架时可以按版本精确失效。不要依赖一个无法枚举、无法按来源定位的纯 Prompt 哈希缓存。

### 6. 用对账发现漏删

事件驱动负责及时处理，对账任务负责发现遗漏。两者不能互相替代。

周期对账至少检查：

- `RETIRING` 超过时限但任务仍未完成的文档。
- `DELETE_FAILED` 的任务及最后错误。
- 非 `ACTIVE` 文档是否仍能在向量库中被定位。
- 已完成任务的预期切片数与实际残留数是否一致。
- 缓存和对象存储是否仍存在对应版本数据。

如果统一 `VectorStore` 接口不能提供精确计数或按条件枚举，就通过 `getNativeClient()` 获取底层客户端，或建立独立的切片清单表做核验。使用原生客户端会引入实现耦合，但比伪造“已删除”的结论更可靠。

## 删除与恢复流程

### 删除主流程

```text
接收下架请求
  -> 校验租户、知识库、sourceId、sourceVersion
  -> 事务内：ACTIVE 改为 RETIRING + 写入 Outbox
  -> 查询链路立即禁止该版本
  -> 后台清理向量、缓存和其他派生数据
  -> 核验无残留
  -> 状态改为 DELETED，Outbox 完成
```

### 恢复不要直接撤销删除状态

如果业务允许恢复，建议把它当成一次新的发布：重新读取权威原文、生成新的 `sourceVersion` 或索引版本、完成写入与评测后再切为 `ACTIVE`。

不要简单把 `DELETED` 改回 `ACTIVE`。物理数据可能已经只删除了一部分，直接改状态会把不完整知识重新开放。

## 常见坑

### 1. 只删原始文件

原始文件消失不代表向量记录消失。必须维护原文与所有派生数据之间的稳定关联。

### 2. 只按 sourceId 删除

在多租户、多个知识库或版本并存时，`sourceId` 可能不全局唯一。删除条件必须带完整隔离边界。

### 3. 把 `@TransactionalEventListener` 当成可靠消息队列

它可以把监听器绑定到事务阶段，但单纯的进程内监听并不能自动提供跨宕机的持久投递保证。可靠删除意图应持久化。

### 4. 捕获异常后仍把任务标记成功

删除失败必须保留错误和重试状态。不能为了让调度流程继续而吞掉异常，更不能默认回填“成功”。

### 5. 删除任务与新增任务并发

同一 `sourceId` 的旧版本删除与新版本发布可能交错。任务必须携带确定的 `sourceVersion`，并通过版本校验避免旧删除任务误伤新版本。

### 6. 只测数据库状态，不测真实召回

验收测试应该在下架后执行一次真实检索，确认旧切片不会进入最终模型上下文。只断言业务表状态无法覆盖整个 RAG 链路。

### 7. 承诺无法证明的删除时限

不同向量数据库对删除确认、后台优化、副本同步和备份保留的语义不同。涉及合规承诺时，要以实际产品文档、部署配置和验证结果为准。

## 实践建议

1. 为每个切片保存 `tenantId`、`knowledgeBaseId`、`sourceId`、`sourceVersion` 和 `chunkId`。
2. 先逻辑下架，再异步物理删除，不让物理清理失败重新开放内容。
3. 业务状态与删除 Outbox 必须在同一个本地事务中提交。
4. 删除处理器按稳定边界设计为可重复执行，不吞异常。
5. 检索结果进入模型前，再以权威业务状态复核一次。
6. 把向量、缓存、解析副本和对象存储纳入同一删除清单。
7. 为 `RETIRING` 超时、连续失败和残留对账建立告警。
8. 用真实召回测试验证“不可回答”，不要只检查方法返回值。
9. 明确底层向量库的批量限制、删除可见性、副本与备份保留策略。
10. 恢复文档时走重新发布流程，不直接复活已删除索引。

## 总结

RAG 删除不是一次 `vectorStore.delete(...)` 调用，而是一条跨越业务数据库、向量库、缓存和对象存储的数据生命周期流程。

对大多数 Spring Boot 应用，一个可落地的基线是：

```text
先下架 -> 持久化删除意图 -> 幂等清理 -> 检索复核 -> 周期对账
```

其中最重要的原则是把“立即停止回答”和“最终完成物理清理”分开设计。前者依靠权威业务状态和检索门禁，后者依靠 Outbox、重试、核验和告警。只有这两条线都闭环，文档下架才真正意味着 AI 不再使用它。

## 参考资料

1. [Spring AI Reference：Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
2. [Spring AI 2.0.0 API：VectorStore](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/vectorstore/VectorStore.html)
3. [Spring AI Reference：PGvector](https://docs.spring.io/spring-ai/reference/api/vectordbs/pgvector.html)
4. [Spring Framework Reference：Transaction-bound Events](https://docs.spring.io/spring-framework/reference/data-access/transaction/event.html)
5. [Qdrant Documentation：Points（包含删除点说明）](https://qdrant.tech/documentation/concepts/points/#delete-points)
