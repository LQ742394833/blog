---
title: Spring AI RAG 查询分解入门：复杂问题别只做一次向量检索
description: 面向 Java 与 Spring Boot 初学者，讲清多跳问题为什么需要查询分解，并基于 Spring AI 2.0.2 给出多查询检索、权限过滤、候选合并与评测方案。
date: 2026-11-09
tags:
  - Spring AI
  - RAG
  - 查询分解
  - 多跳检索
  - Java
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI RAG 查询分解入门：复杂问题别只做一次向量检索

普通 RAG 常把用户问题编码成一个向量，只检索一次。这对“退款接口的错误码是什么”一类单跳问题通常够用，却不一定能回答“比较 A、B 两个方案的成本、能力和限制，并给出选择建议”——答案依赖多个彼此分散的证据，一次检索很容易只命中某篇概览。

查询分解的思路是：**先把复杂问题拆成多个可独立检索的子问题，分别召回证据，再合并、去重、重排，最后仍围绕原问题生成答案。**

本文以 Spring AI 2.0.2 稳定版为基线。框架提供 `MultiQueryExpander` 和模块化 RAG 组件，但默认多查询也可能只是生成同义表达；是否形成真正的查询分解，取决于提示词、约束和评测，不能只看查询数量。

## 一、背景：为什么一个长问题不等于一次检索

假设用户问：

```text
比较供应商 A 和 B 在私有化部署、Java 接入和数据合规方面的差异，
结合我们不能把客户数据传出境的要求给出建议。
```

这个问题至少需要四组证据：

1. 供应商 A 的部署与 Java 接入能力；
2. 供应商 B 的部署与 Java 接入能力；
3. 两者的数据处理与合规边界；
4. 企业自身“数据不得出境”的硬约束。

把整段问题编码一次，向量检索更容易返回“供应商选型概览”之类整体语义相近的文档，却未必能同时找齐四组证据。查询分解会把不同事实缺口显式拆开，例如：

```text
原问题
├─ 供应商 A 是否支持私有化部署，Java 接入方式是什么？
├─ 供应商 B 是否支持私有化部署，Java 接入方式是什么？
├─ 供应商 A、B 分别如何处理和存储客户数据？
└─ 哪些方案满足客户数据不得出境的约束？
```

这类需要跨文档拼接事实的问题通常称为多跳问题。ACL 2025 的一项研究采用“问题分解、分别检索、合并候选、按原问题重排”的流水线，并在其公开数据集上取得提升。这个结果说明该方向值得验证，但不代表企业私有知识库一定获得相同收益。

## 二、小白先分清三个概念

| 技术 | 目标 | 输出关系 | 示例 |
| --- | --- | --- | --- |
| 查询改写 | 消除歧义，让问题更适合检索 | 通常用一个新查询替换原查询 | 把“那个框架怎么配”改成自包含问题 |
| 多查询扩展 | 用多种表达或视角提高召回 | 多个查询可能语义近似 | 把“Spring AI MCP”扩展为配置、传输、鉴权等视角 |
| 查询分解 | 覆盖回答所需的多个独立事实 | 每个子问题解决一个证据缺口 | 分别查询两个供应商的成本、能力与限制 |

Spring AI 的 `RewriteQueryTransformer` 返回一个查询，更适合改写；`MultiQueryExpander` 返回多个查询，可以承载扩展或分解。**返回四个同义句，不等于完成了查询分解。**

判断分解是否有效，应看每个子问题是否：

- 只覆盖一个清晰的事实缺口；
- 保留原问题中的实体、时间、地区、版本等限制；
- 合起来能覆盖原问题，而不是擅自增加新目标；
- 可以独立检索，而不依赖模型猜测前一个子问题的答案。

## 三、适用场景与不适用场景

### 适合使用

- 比较多个产品、供应商或版本，需要分别取得证据；
- 答案依赖多份文档，例如先找负责人，再查其负责项目的状态；
- 一个问题同时包含成本、性能、合规等多个明确维度；
- 单次检索经常只命中概览页，遗漏组成最终答案的关键事实；
- 已有多跳评测集，能够验证每项必需证据是否被召回。

### 暂不适合

- 订单号、错误码、主键等精确查询，应优先用数据库或关键词检索；
- 简单单跳事实问题，分解只会增加一次模型调用和多次检索；
- 后一个子问题必须依赖前一个答案时，一次性静态分解不够，应使用迭代检索或工作流状态机；
- 无法在每次子查询中落实租户和权限过滤；
- 没有候选去重、重排和上下文预算，查询扇出只会放大噪声。

## 四、工程流水线：扩大覆盖面，再压回噪声

推荐把查询分解放在检索前，把重排和证据门禁放在检索后：

```text
原问题
  -> 复杂度路由
  -> 原问题 + 有上限的子问题
  -> 每个查询都带相同的权限、租户、版本过滤
  -> 合并并按稳定文档 ID 去重
  -> 根据原问题重排
  -> 检查必需证据是否齐全
  -> 在总 Token 预算内组装上下文
  -> 生成带来源的答案或明确拒答
```

这里有两个关键点。

第一，保留原问题。分解模型可能漏掉限定条件，原问题可以保留一条基础召回路径，但它不是质量保证，仍需评测。

第二，权限过滤必须发生在每一次检索时。不能先把所有租户的候选放进内存、日志或缓存，再在合并阶段过滤；那时越权数据已经进入了中间链路。

## 五、用 Spring AI 2.0.2 组装多查询 RAG

项目需要引入模块化 RAG 依赖。版本通常由 Spring AI BOM 统一管理：

```xml
<dependency>
    <groupId>org.springframework.ai</groupId>
    <artifactId>spring-ai-rag</artifactId>
</dependency>
```

下面的配置使用稳定 API 组装 `MultiQueryExpander` 与 `RetrievalAugmentationAdvisor`：

```java
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.api.Advisor;
import org.springframework.ai.rag.advisor.RetrievalAugmentationAdvisor;
import org.springframework.ai.rag.preretrieval.query.expansion.MultiQueryExpander;
import org.springframework.ai.rag.retrieval.search.VectorStoreDocumentRetriever;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * 查询分解 RAG 配置。
 *
 * <p>负责把多查询扩展器、向量检索器与模块化 RAG Advisor 组合起来。
 * 查询数量、相似度阈值和每路候选数必须通过业务评测确定。</p>
 */
@Configuration
public class QueryDecompositionRagConfiguration {

    /**
     * 创建多查询 RAG Advisor。
     *
     * @param chatClientBuilder 用于生成子查询的聊天客户端构建器
     * @param vectorStore 存储业务文档向量的向量库
     * @return 可挂载到 ChatClient 的 RAG Advisor
     */
    @Bean
    public Advisor queryDecompositionRagAdvisor(ChatClient.Builder chatClientBuilder,
                                                 VectorStore vectorStore) {
        // MAIN 保留原问题，避免只依赖模型生成的子查询。
        MultiQueryExpander queryExpander = MultiQueryExpander.builder()
                .chatClientBuilder(chatClientBuilder)
                .numberOfQueries(4)
                .includeOriginal(true)
                .build();

        VectorStoreDocumentRetriever documentRetriever = VectorStoreDocumentRetriever.builder()
                .vectorStore(vectorStore)
                .topK(4)
                .similarityThreshold(0.72)
                .build();

        return RetrievalAugmentationAdvisor.builder()
                .queryExpander(queryExpander)
                .documentRetriever(documentRetriever)
                .build();
    }
}
```

示例中的 `4`、`topK=4` 和 `0.72` 只用于展示参数位置，不是通用推荐值。不同 Embedding 模型、距离函数、文档切分方式和向量库的分数含义都可能不同，必须用自己的评测集校准。

调用时，在每个请求上加入权限过滤：

```java
/**
 * 在当前租户权限范围内回答复杂知识库问题。
 *
 * @param question 用户原始问题
 * @param tenantId 当前登录用户所属租户标识
 * @param ragAdvisor 多查询 RAG Advisor
 * @return 仅基于授权文档生成的回答
 */
public String answer(String question, String tenantId, Advisor ragAdvisor) {
    // MAIN 过滤条件随本次 RAG 请求传入，并应用于文档检索阶段。
    return chatClient.prompt()
            .advisors(ragAdvisor)
            .advisors(spec -> spec.param(
                    VectorStoreDocumentRetriever.FILTER_EXPRESSION,
                    "tenantId == '" + tenantId + "' && status == 'PUBLISHED'"))
            .user(question)
            .call()
            .content();
}
```

生产代码不要直接拼接不可信的租户值。租户标识应来自服务端认证上下文，并使用项目已有的过滤表达式构建能力完成转义和类型约束。

### 默认多查询为何还不够

`MultiQueryExpander` 的默认目标是生成语义多样的查询，它可能输出四种近义表达，也可能拆出不同子问题。若业务明确要求严格分解，应配置经过源码契约核对的自定义 `PromptTemplate`，并要求：

1. 每个子问题只解决一个事实缺口；
2. 必须继承实体、时间、地区和版本约束；
3. 不得增加原问题之外的目标；
4. 输出数量有硬上限；
5. 分解失败时显式记录，而不是伪造空查询继续执行。

自定义模板的变量名和输出格式属于框架契约，必须以项目实际使用版本的 Javadoc 或源码为准。不要把其他版本的模板直接复制到 2.0.2 项目中。

## 六、候选合并后，为什么还要重排

假设 4 个子问题各取 4 篇文档，合并前最多有 16 个候选。直接全部塞给模型会重新制造上下文噪声。

Spring AI 的模块化 RAG 支持 `DocumentJoiner` 合并多个查询结果，并通过 `DocumentPostProcessor` 接入重排、去重或压缩。工程上应注意：

- 使用稳定文档 ID 去重，不要只按整段文本比较；
- 不要默认跨子查询的向量相似度可以直接横向比较；
- 重排时使用原问题，因为最终目标是回答原问题，而不是分别回答所有子问题；
- 重排后仍要检查关键证据覆盖率，分数高不代表证据齐全；
- 最终候选受总文档数和 Token 预算双重限制。

如果当前没有可靠的重排模型，可以先用规则建立基线：每个子问题至少保留一条候选、稳定 ID 去重、限制总候选数，再通过离线评测决定是否引入额外模型调用。

## 七、常见坑

### 1. 把同义句生成当作分解

四个查询都在问同一件事，只改变措辞，并没有补齐不同证据面。应记录子问题及其对应的事实缺口，检查覆盖而不是只数数量。

### 2. 子问题丢失业务约束

原问题限定“2026 年、华东区、企业版”，子问题却只剩“产品价格是多少”，就会召回语义相关但业务错误的资料。

### 3. 每路都取很大的 Top-K

子问题数与每路 Top-K 相乘后，候选会迅速膨胀。必须同时限制子问题数、每路候选数、合并后候选数和总 Token。

### 4. 在合并后才做权限过滤

越权文档可能已经写入日志、缓存或重排请求。权限、租户、发布状态和版本过滤要下推到每次检索。

### 5. 跨查询直接比较原始分数

每个子查询的分数分布可能不同。即使都叫相似度，也不能未经校准就全局排序；应使用面向原问题的重排或经过评测的融合策略。

### 6. 所有问题都无条件分解

简单问题会白白增加延迟和成本。上线时应先用确定性规则识别多实体、比较型、多维度问题，再逐步评估是否需要模型路由。

### 7. 只看最终答案

最终答案偶尔答对，可能来自模型先验，而不是检索证据。必须分别评估分解、召回、重排和生成四个阶段。

## 八、实践建议：从可观测、可评测的小闭环开始

建议先准备一组同时包含单跳与多跳问题的评测集，并为每个多跳问题标注“必需证据集合”。至少记录：

| 指标 | 用途 |
| --- | --- |
| 子问题约束保留率 | 检查时间、实体、地区、版本是否丢失 |
| 必需证据 Recall@K | 判断各事实缺口能否被召回 |
| 合并前后候选数 | 观察扇出与去重效果 |
| 重排后证据覆盖率 | 判断压缩候选时是否删掉关键证据 |
| 最终答案有依据率 | 检查结论是否能被来源支持 |
| 模型调用数与向量检索数 | 衡量额外成本 |
| P95 延迟 | 判断复杂问题的用户体验 |

做消融对比时，至少比较四组：直接检索、只分解、只重排、分解加重排。这样才能知道收益究竟来自哪里。

上线初期还应设置明确预算：最大子问题数、单路 Top-K、合并后候选上限、总耗时和总 Token。任何一步超出预算都应暴露为可观测状态，不要静默截断后假装完整回答。

## 九、总结

查询分解解决的不是“问题太长”，而是“答案依赖多个分散证据”。可靠的实现不是让模型多写几种问法，而是建立一条受控流水线：

1. 只对真正复杂的问题启用分解；
2. 保留原问题，并让子问题继承全部业务约束；
3. 每次检索都下推租户与权限过滤；
4. 合并去重后，依据原问题重排并执行证据门禁；
5. 用必需证据集合评测召回覆盖，而不是只看最终答案；
6. 对查询数、候选数、延迟和 Token 设置硬预算。

Spring AI 2.0.2 已提供搭建这条链路的稳定组件，但“分得对不对、证据齐不齐、成本值不值”仍是应用团队必须用真实数据回答的问题。

## 参考资料

- [Spring AI 2.0.2：Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/2.0/api/retrieval-augmented-generation.html)
- [Spring AI 2.0.2 API：MultiQueryExpander](https://docs.spring.io/spring-ai/docs/2.0.x/api/org/springframework/ai/rag/preretrieval/query/expansion/MultiQueryExpander.html)
- [Spring AI 2.0.2 API：RetrievalAugmentationAdvisor.Builder](https://docs.spring.io/spring-ai/docs/2.0.x/api/org/springframework/ai/rag/advisor/RetrievalAugmentationAdvisor.Builder.html)
- [Spring AI：Vector Databases](https://docs.spring.io/spring-ai/reference/2.0/api/vectordbs.html)
- [Spring AI 2.0.2 Release](https://github.com/spring-projects/spring-ai/releases/tag/v2.0.2)
- [ACL 2025：Question Decomposition for Retrieval-Augmented Generation](https://aclanthology.org/2025.acl-srw.32/)
- [论文作者公开实现：qd_rag](https://github.com/Wecoreator/qd_rag)
