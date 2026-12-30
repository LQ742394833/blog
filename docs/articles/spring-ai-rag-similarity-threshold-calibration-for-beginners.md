---
title: Spring AI RAG 相似度阈值校准入门：别把示例里的 0.8 当成通用答案
description: 面向 Java 与 Spring Boot 初学者，讲清 RAG 相似度阈值、Top-K 与距离的区别，并用标注数据校准可发布、可监控的检索门槛。
date: 2026-11-08
tags:
  - Spring AI
  - RAG
  - 向量检索
  - 相似度阈值
  - 检索评测
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI RAG 相似度阈值校准入门：别把示例里的 0.8 当成通用答案

复制一段 Spring AI 示例，把 `similarityThreshold(0.8)` 放进 RAG 检索器，看起来只是加了一道质量门槛。上线后却可能出现两个极端：有答案的问题一篇都搜不到，或者不相关片段仍然进入 Prompt。

问题通常不在 API，而在于 **0.8 只是一个数字，不是跨模型、跨语料、跨向量库通用的质量标准**。相似度阈值必须用自己的查询和文档校准，并绑定 Embedding 模型、切分策略、距离度量和索引版本一起发布。

> 版本说明：本文以 2026-11-08 可查到的 Spring AI 2.0.2 稳定版 API 为基线。Spring AI 2.1 当时仍处于预览阶段。示例中的 `0.72` 仅用于展示配置结构，不是推荐阈值。

## 一、背景：阈值到底在拦什么

RAG 的检索阶段会把用户问题转换成向量，再从知识库中寻找相近的文档块。即使要求返回前 8 条，数据库通常也总能找出“最接近”的 8 条——哪怕它们都不真正相关。

例如知识库只有报销制度，用户却问：

```text
如何申请数据库生产权限？
```

向量检索仍可能返回“差旅申请权限”“报销审批流程”等片段。它们只是这批文档中相对更近，不代表足以支持回答。

相似度阈值就是一道检索后质量门槛：低于门槛的候选不进入后续上下文。门槛太低会放进噪声，太高则会漏掉原本可回答的问题。

## 二、小白先分清四个概念

### 1. 距离

距离通常是“越小越近”。以 pgvector 为例，`<=>` 返回余弦距离；若需要余弦相似度，官方示例使用 `1 - cosine distance` 转换。

因此，数据库里看到距离为 `0.2`，不能直接拿它和 Spring AI 的 `similarityThreshold(0.8)` 比较。前者是距离，后者是面向相似度的过滤下界，比较方向相反。

### 2. 相似度

相似度通常是“越大越相关”。Spring AI 的 `SearchRequest` 将阈值限定在 `[0, 1]`：

- `0.0` 接受所有相似度结果，相当于关闭阈值过滤；
- `1.0` 要求精确匹配；
- 结果分数大于或等于阈值时才保留。

这是一层统一的 API 语义。底层向量库可能采用余弦、点积或欧氏距离，分数分布也会随实现和模型变化。

### 3. Top-K

`topK` 控制“最多取多少个候选”，阈值控制“候选是否够资格留下”。二者不是同一个旋钮。

```text
向量库候选：0.91、0.83、0.76、0.69、0.61
topK = 5，threshold = 0.75
最终结果：0.91、0.83、0.76
```

阈值过滤后，结果可以少于 K 条，也可以是 0 条。`topK(8)` 从来不等于“至少返回 8 条”。

### 4. 拒答边界

检索结果为空是一个业务信号：当前知识库没有达到门槛的证据。系统此时应明确拒答、转人工或改用确定性工具，而不是让模型凭常识补全。

Spring AI 的模块化 RAG Advisor 默认不允许检索上下文为空，并会指示模型不要回答。`allowEmptyContext(true)` 会改变这条边界，应由业务明确决定，不能只为避免空结果就打开。

## 三、适用场景与不适用场景

### 适合校准阈值的场景

- 企业知识库问答需要阻止低相关证据进入 Prompt；
- 系统需要在“回答”和“拒答”之间建立可测试门槛；
- Embedding 模型、切分策略或向量库即将迁移；
- 不同租户、产品线或知识域的分数分布差异明显；
- 已有代表性问题，可以标注哪些文档真正相关。

### 不适合只靠阈值解决的场景

- 订单号、政策编号、主键等确定性查询，应优先使用关键词或结构化检索；
- 阈值不能替代租户和权限过滤，未授权文档即使分数很高也不能返回；
- 阈值不能修复错误切分、缺失文档或质量差的 Embedding；
- 阈值不能代替重排、引用核验和端到端答案评测；
- 没有代表性标注集时，不能声称某个数字已经得到可靠校准。

## 四、工程落地：先收集完整分布，再选门槛

### 第一步：固定一次实验的版本

每轮校准至少记录：

| 项目 | 示例 |
| --- | --- |
| Embedding 模型 | 模型名称与版本 |
| 切分策略 | 块大小、重叠长度、切分器版本 |
| 向量库 | 产品、版本、距离度量 |
| 索引 | 索引版本与参数 |
| 评测集 | 数据集版本 |
| 检索配置 | Top-K、权限过滤条件 |

任何一项变化，都可能让旧分数分布失效。阈值不是独立配置，而是检索策略版本的一部分。

### 第二步：建立最小校准集

校准集应同时包含：

1. **可回答问题**：为每个问题标记一个或多个相关文档 ID；
2. **困难改写**：口语、缩写、同义表达和跨段问题；
3. **无答案问题**：知识库明确不包含答案的问题；
4. **高风险问题**：错误证据比拒答代价更高的财务、权限或合规问题。

只准备正样本会把阈值调得过低，因为实验从未测过“系统应该什么都不返回”的情况。

### 第三步：关闭阈值采样

采样阶段要先看到完整候选分布，不能先用高阈值把低分段裁掉：

```java
import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.SearchRequest;
import org.springframework.ai.vectorstore.VectorStore;

import java.util.List;

/**
 * RAG 相似度校准样本采集服务。
 *
 * <p>用于离线采集查询与候选文档的相关性分数，适用于阈值首次校准
 * 或 Embedding、切分和索引版本变更后的重新校准。核心协作对象是
 * VectorStore 与离线评测结果存储。</p>
 */
public class SimilarityCalibrationSampler {

    private final VectorStore vectorStore;

    public SimilarityCalibrationSampler(VectorStore vectorStore) {
        this.vectorStore = vectorStore;
    }

    /**
     * 采集指定问题的未过滤候选文档。
     *
     * @param question 用于校准的真实业务问题
     * @return 包含原始相关性分数的候选文档
     */
    public List<Document> sample(String question) {
        SearchRequest request = SearchRequest.builder()
                .query(question)
                .topK(20)
                .similarityThresholdAll()
                .build();

        List<Document> candidates = vectorStore.similaritySearch(request);

        // MAIN：校准依赖真实分数；实现不返回分数时必须暴露问题，不能用 0.0 伪造。
        for (Document candidate : candidates) {
            if (candidate.getScore() == null) {
                throw new IllegalStateException("当前向量库实现未返回相关性分数");
            }
        }
        return candidates;
    }
}
```

离线结果只需保存 `queryId`、`documentId`、分数、相关性标签和版本信息。查询正文与文档全文可能含敏感数据，不应为了调试默认全部写入日志。

### 第四步：遍历候选阈值

可以从 `0.00` 到 `1.00` 按固定步长遍历，对每个阈值计算：

- **相关片段召回率**：应该通过的相关片段有多少被保留；
- **通过结果精度**：通过门槛的片段中有多少真正相关；
- **无答案误放行率**：无答案问题仍返回片段的比例；
- **空召回率**：所有问题中没有任何候选通过的比例；
- **答案有依据率**：最终回答是否能被返回证据支持。

不要只追求一个最高 F1。对内部搜索，“漏掉一篇可能相关文档”或许可接受；对财务制度问答，“把错误制度送给模型”的代价可能远高于拒答。阈值应由错误成本决定。

### 第五步：按数据选择是否分域

如果人事、财务和技术文档的分数分布明显不同，可以按知识域分别校准。但不要先凭感觉配置十几个阈值。只有分域评测证明单一阈值无法满足目标时，才增加策略数量。

## 五、把校准结果接入 Spring AI

生产配置应读取经过审核的策略，而不是把实验数字散落在代码里：

```yaml
app:
  rag:
    retrieval:
      top-k: 8
      similarity-threshold: 0.72 # 仅表示“校准后配置”，不是通用推荐值
      strategy-version: hr-policy-v3
```

```java
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.vectorstore.QuestionAnswerAdvisor;
import org.springframework.ai.vectorstore.SearchRequest;
import org.springframework.ai.vectorstore.VectorStore;

/**
 * 企业知识库问答服务。
 *
 * <p>使用已经完成离线校准的检索策略构造 RAG 请求，适用于需要控制
 * 低相关证据进入模型上下文的业务问答场景。</p>
 */
public class KnowledgeAnswerService {

    private final ChatClient chatClient;

    /**
     * 创建知识库问答服务。
     *
     * @param chatClientBuilder Spring AI 对话客户端构建器
     * @param vectorStore 已完成权限隔离设计的向量存储
     * @param topK 校准策略规定的最大候选数
     * @param similarityThreshold 校准策略规定的相似度下界
     */
    public KnowledgeAnswerService(ChatClient.Builder chatClientBuilder,
                                  VectorStore vectorStore,
                                  int topK,
                                  double similarityThreshold) {
        SearchRequest searchRequest = SearchRequest.builder()
                .topK(topK)
                .similarityThreshold(similarityThreshold)
                .build();

        // MAIN：检索参数与模型客户端一起装配，保证一次发布使用同一策略版本。
        this.chatClient = chatClientBuilder
                .defaultAdvisors(QuestionAnswerAdvisor.builder(vectorStore)
                        .searchRequest(searchRequest)
                        .build())
                .build();
    }

    /**
     * 根据知识库证据回答用户问题。
     *
     * @param question 用户提交的问题
     * @return 由检索证据支持的回答
     */
    public String answer(String question) {
        return chatClient.prompt()
                .user(question)
                .call()
                .content();
    }
}
```

真实多租户系统还必须在相似度比较前限定授权候选范围。权限过滤是安全边界，不能依赖阈值“顺便过滤掉”。若使用动态过滤表达式，应通过 Spring AI 的过滤表达式 API 构造，而不是拼接用户输入。

## 六、上线与监控建议

阈值校准完成后，建议按以下顺序发布：

1. 将阈值、Top-K、模型和索引版本组成一份不可变策略快照；
2. 用固定评测集生成基线报告，并保留无答案误放行率；
3. 先在影子流量或小比例流量中记录新旧策略差异；
4. 监控空召回率、低分命中率、引用正确率和用户纠错率；
5. 发现分布漂移时回滚整份策略，不只单独改一个数字；
6. Embedding、切分、度量或索引变化后重新校准。

Spring AI 官方可观测性资料提供了向量查询阈值、Top-K 和相似度度量等观测方向，但具体字段随版本可能变化。若项目使用 2.0.2，应以该版本实际导出的 Observation 为准，不要把 2.1 预览文档字段直接当成稳定契约。

## 七、常见坑

### 坑一：把官方示例数字当推荐值

官方文档中的 `0.5`、`0.7` 或 `0.8` 用于演示 API，不是对你的模型和数据做出的质量保证。

### 坑二：把距离和相似度写反

pgvector 的余弦距离越小越近，而 Spring AI 阈值语义是相似度越大越相关。排查时必须先确认当前字段的真实含义。

### 坑三：先设高阈值再采样

低分结果已经消失，无法观察正负样本交叠区域，也就无法比较其他候选阈值。

### 坑四：只调阈值，不固定其他变量

模型、切分、索引和度量同时变化时，即使指标提高，也无法判断是哪项修改产生了效果。

### 坑五：一个全局阈值覆盖所有知识域

不同领域可能需要分域策略，但前提是数据证明其分布和错误成本确实不同。

### 坑六：把阈值当权限控制

相似度高不等于有权访问。租户、角色和文档状态过滤必须在检索边界内强制执行。

### 坑七：阈值变高就认为幻觉会消失

阈值只控制检索候选，不能保证生成模型忠实使用证据。仍需引用核验、答案评测和必要的拒答规则。

### 坑八：记录全文观察分数

查询和返回文档可能包含个人信息或内部资料。优先记录匿名查询 ID、文档 ID、分数和版本，正文采用受控的离线评测存储。

## 八、实践建议

- 第一次校准先用少量但真实的问题，保证正样本、困难样本和无答案样本都存在；
- 把“错误回答”和“拒答”的业务代价写出来，再选择指标与阈值；
- 同时评估 Top-K 与阈值，但一次实验只改变明确变量；
- 保留每次校准的分数分布，模型迁移时比较分布漂移；
- 高风险场景优先保证错误证据不被放行，并提供转人工路径；
- 把阈值当成需要评测、灰度、监控和回滚的发布物，而不是魔法常量。

## 九、总结

Spring AI 的 `similarityThreshold` 很容易配置，真正困难的是决定该填什么。可靠做法不是寻找网上最常见的数字，而是：

1. 分清底层距离与 Spring AI 相似度语义；
2. 用自己的可回答与无答案问题采集完整分数分布；
3. 根据召回、精度、误放行和业务错误成本选择门槛；
4. 将阈值与模型、切分、度量、索引和评测集版本绑定；
5. 上线后监控分布漂移，并在检索链路变化时重新校准。

阈值不是越高越专业。能用数据说明“为什么是这个值”，并知道什么时候必须重测，才是可维护的 RAG 工程。

## 参考资料

- [Spring AI：Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Spring AI：SearchRequest.Builder API](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/vectorstore/SearchRequest.Builder.html)
- [Spring AI：Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [Spring AI：Document API](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/document/Document.html)
- [Spring AI：版本与支持状态](https://docs.spring.io/spring-ai/reference/spring-projects.html)
- [pgvector 官方仓库：距离与相似度运算](https://github.com/pgvector/pgvector)
- [Qdrant：Collections 与距离度量](https://qdrant.tech/documentation/manage-data/collections/)
