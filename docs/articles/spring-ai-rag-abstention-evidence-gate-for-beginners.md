---
title: Spring AI RAG 拒答与证据门禁入门：检索不到可靠资料时，别让模型硬答
description: 从相似度阈值、证据数量、知识状态到回答核验，构建一条由后端控制的 RAG 拒答链路。
date: 2026-08-19
tags:
  - Spring AI
  - RAG
  - Java
  - 证据门禁
  - AI 安全
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI RAG 拒答与证据门禁入门：检索不到可靠资料时，别让模型硬答

很多团队完成 RAG 的第一版后，会得到一个看似合理的流程：用户提问，向量库返回若干文档片段，模型根据片段生成答案。

真正上线时却会遇到更棘手的问题：向量库总能返回“最相似”的内容，但“最相似”不等于“足以回答”。当知识库没有答案、文档已经过期，或者只命中一个含义相近却无关的片段时，模型仍可能把零散内容组织成一段流畅结论。

这时需要的不是再加一句“请勿编造”，而是一条由后端掌握的**拒答与证据门禁**：证据不满足业务条件时，根本不进入自由生成；答案无法被证据支持时，不把它当作正常结果返回。

本文面向有 Java / Spring Boot 基础、刚接触 RAG 的读者，说明这条门禁应该检查什么、如何用 Spring AI 落地，以及哪些判断不能交给模型自行决定。

## 一、背景：为什么 RAG 仍然会“有资料也乱答”

RAG 只能把外部资料送入模型上下文，不能自动保证以下前提成立：

1. 检索到的片段确实与问题相关。
2. 片段包含回答所需的完整事实。
3. 文档仍在有效期内，并且允许当前用户访问。
4. 模型生成的每个关键结论都能从片段中找到依据。

向量检索通常按相似度排序。即使所有候选都很差，数据库仍可能返回其中分数最高的几个。它回答的是“谁更像”，不是“谁足够可靠”。

例如用户问“退款到账需要几天”，知识库只有“退款申请入口”和“订单取消规则”。这两个片段包含“退款”“订单”等相近词，可能被召回，但都没有到账时效。若应用直接把它们交给模型，模型可能依据常识补出“3 到 5 个工作日”。这句话也许在某些平台成立，却不是当前企业知识库能够证明的事实。

因此，RAG 的成功条件不能只写成“检索返回非空”，而应写成：**检索结果达到可回答标准，并且最终答案受到这些证据支持。**

## 二、核心概念：拒答不是报错，而是一种正常结果

拒答表示系统知道自己的知识边界。它与异常有本质区别：

| 结果 | 含义 | 推荐处理 |
| --- | --- | --- |
| `ANSWERED` | 证据满足门禁，答案通过核验 | 返回答案与引用 |
| `INSUFFICIENT_EVIDENCE` | 检索成功，但证据不足以回答 | 提示补充问题或转人工 |
| `KNOWLEDGE_UNAVAILABLE` | 知识库无可用版本或正在重建 | 明确告知知识暂不可用 |
| `FORBIDDEN` | 存在资料，但当前主体无权访问 | 返回权限错误，不泄露资料是否存在 |
| `SYSTEM_ERROR` | 向量库、模型或业务依赖异常 | 按异常链路处理和告警 |

不要把这些状态都压缩成一句“抱歉，我不知道”。结构化结果能让前端选择不同交互，也能让监控区分知识缺口、权限拒绝和系统故障。

证据门禁则是生成前后的确定性检查集合。一个实用的最小版本通常分为四层：

1. **检索门禁**：过滤低于阈值的候选片段。
2. **业务门禁**：检查文档状态、租户、权限、有效期和所需来源数量。
3. **生成约束**：要求模型只依据给定上下文作答，并输出引用标识。
4. **答案门禁**：检查引用是否真实存在，必要时对高风险答案做事实一致性评估。

前两层决定“能不能生成”，第四层决定“生成结果能不能发布”。

## 三、适用场景与不适用场景

### 适用场景

- 企业制度、产品手册、客服知识库等要求答案有明确来源的问答。
- 医疗、金融、法务等错误答案代价较高的辅助系统。
- 文档频繁更新，需要区分草稿、已发布、已下架状态的知识库。
- 多租户或分级权限系统，需要在检索阶段强制限制证据范围。
- 需要统计“知识库缺什么”，并据此安排内容补齐的运营流程。

### 不适用场景

- 开放式创作、头脑风暴和文案润色，这些任务本来就不要求答案完全来自检索资料。
- 纯数据库精确查询。订单状态、账户余额等确定性数据应调用业务工具，不应先向量化再让模型解释。
- 把拒答门禁当作内容安全、权限校验或提示注入防护的替代品。它只解决证据是否足够，不能覆盖所有安全风险。

最重要的判断是：业务是否要求“没有证据就不能给结论”。若答案允许模型使用通用知识，应把通用知识与企业知识分别标记，不能让用户误以为所有内容都来自内部资料。

## 四、工程落地：先定义可回答契约

在写 Spring AI 调用代码前，先把业务契约固定下来。下面的 Java 类型刻意保持简单，让主流程能够直接表达门禁判断。

```java
/** RAG 问答的业务结果，明确区分正常回答与证据不足。 */
public record RagAnswer(
        RagAnswerStatus status,
        String answer,
        List<String> sourceIds) {
}

/** RAG 问答结果状态。 */
public enum RagAnswerStatus {
    ANSWERED,
    INSUFFICIENT_EVIDENCE,
    KNOWLEDGE_UNAVAILABLE
}
```

文档写入向量库时，应至少保存可用于业务过滤的元数据：

| 元数据 | 作用 |
| --- | --- |
| `sourceId` | 生成可验证的引用标识 |
| `tenantId` | 隔离租户数据 |
| `status` | 只允许检索已发布资料 |
| `effectiveFrom`、`effectiveTo` | 排除未生效或已过期资料 |
| `knowledgeVersion` | 保证一次回答使用同一发布版本 |

元数据不是给模型看的装饰字段，而是后端执行门禁的依据。权限、状态和版本过滤应在向量查询时完成，不能先召回越权文档，再要求模型“不要使用”。

## 五、用 Spring AI 实现生成前门禁

Spring AI 的 `SearchRequest` 支持 `topK`、`similarityThreshold` 和过滤表达式。下面以客服知识库为例，先取回候选文档，再由业务代码判断证据是否足够。

```java
/** 基于已发布知识执行检索，并在证据不足时直接拒答。 */
public RagAnswer answer(String tenantId, String question) {
    SearchRequest searchRequest = SearchRequest.builder()
            .query(question)
            .topK(6)
            .similarityThreshold(0.78)
            .filterExpression("tenantId == '" + tenantId
                    + "' && status == 'PUBLISHED'")
            .build();

    List<Document> documents = vectorStore.similaritySearch(searchRequest);

    // MAIN 证据未达到业务要求时，不调用模型，避免模型用常识补全缺失事实。
    if (documents.size() < 2) {
        return new RagAnswer(
                RagAnswerStatus.INSUFFICIENT_EVIDENCE,
                "当前知识库没有足够资料回答该问题，请补充问题或联系人工处理。",
                List.of());
    }

    String documentContext = documents.stream()
            .map(document -> "[" + document.getMetadata().get("sourceId") + "]\n"
                    + document.getText())
            .collect(Collectors.joining("\n\n"));

    String answer = chatClient.prompt()
            .system("你只能依据提供的资料回答。每个关键结论必须引用 [sourceId]；"
                    + "资料不能支持问题时，仅返回 INSUFFICIENT_EVIDENCE。")
            .user(user -> user.text("资料：\n{context}\n\n问题：{question}")
                    .param("context", documentContext)
                    .param("question", question))
            .call()
            .content();

    List<String> sourceIds = documents.stream()
            .map(document -> (String) document.getMetadata().get("sourceId"))
            .toList();
    return new RagAnswer(RagAnswerStatus.ANSWERED, answer, sourceIds);
}
```

示例中的 `0.78` 和“至少 2 个片段”只是演示策略，不是 Spring AI 推荐的通用数值。不同嵌入模型、距离度量、文档切分方式和向量数据库会产生不同分数分布。阈值必须用本项目的标注问题集校准，不能从其他项目复制。

示例为了突出主线，直接展示了过滤表达式拼接。生产代码不应让用户输入直接进入过滤表达式；`tenantId` 应来自认证上下文，并通过项目当前采用的过滤表达式构造方式生成。

## 六、`QuestionAnswerAdvisor` 与手动检索怎么选

Spring AI 官方提供 `QuestionAnswerAdvisor`，也提供更模块化的 `RetrievalAugmentationAdvisor`。它们适合把检索上下文接入 `ChatClient` 调用链，并支持配置搜索请求、查询转换、文档检索和后处理。

若项目只需要“检索后直接生成”，Advisor 能减少样板代码：

```java
/** 配置带相似度阈值的基础 RAG Advisor。 */
QuestionAnswerAdvisor questionAnswerAdvisor = QuestionAnswerAdvisor.builder(vectorStore)
        .searchRequest(SearchRequest.builder()
                .topK(6)
                .similarityThreshold(0.78)
                .build())
        .build();
```

但当业务要求在模型调用前检查“至少两个独立来源”“知识版本必须一致”“文档状态必须有效”等规则时，显式检索通常更容易读懂和测试。也可以实现自定义检索或文档后处理组件，再接入 `RetrievalAugmentationAdvisor`。

选型原则很直接：

- 只有通用相似度检索与上下文注入时，优先使用官方 Advisor。
- 存在重要业务门禁时，让门禁在 Java 主流程中可见，或封装成具有完整业务语义的独立组件。
- 不要为了“统一走 Advisor”而把权限、版本和拒答状态隐藏在难以追踪的回调中。

## 七、生成后门禁：引用存在不等于结论可信

模型输出了 `[DOC-1024]`，只能证明它生成了一段像引用的文本。后端至少应校验：

1. 引用标识是否属于本次实际检索结果。
2. 答案中的关键结论是否都有引用。
3. 引用文档是否仍处于本次请求锁定的知识版本。
4. 高风险答案是否需要额外事实一致性评估或人工复核。

Spring AI 提供 `FactCheckingEvaluator`，用于评估回答是否受到给定上下文支持；`RelevancyEvaluator`则用于判断回答是否与问题相关。它们很适合离线测试、发布前回归和生产抽样评估。

不建议默认把第二次模型评估当作每个请求的唯一在线门禁。原因是评估器本身仍依赖模型，会增加延迟和成本，也可能出现误判。在线链路应先执行引用集合、文档状态和业务规则等确定性检查；高风险场景再叠加模型评估或人工复核。

## 八、如何校准阈值，而不是拍脑袋

准备一份小而真实的标注集，至少包含三类问题：

- 知识库能完整回答的问题。
- 只有部分相关资料、但不能得出结论的问题。
- 完全不在知识库范围内的问题。

对每个问题保存期望状态、正确来源和允许的关键结论。随后记录不同阈值下的结果：

| 指标 | 关注点 |
| --- | --- |
| 可回答召回率 | 本来能回答的问题是否被错误拒答 |
| 不可回答拦截率 | 没有证据的问题是否被成功挡住 |
| 来源准确率 | 返回的引用是否确实支持结论 |
| 错误回答率 | 系统是否在证据不足时仍输出确定结论 |

阈值越高，通常拒答越多；阈值越低，弱相关内容更容易进入上下文。最终选择应依据业务错误成本，而不是只追求“尽量回答”。对于高风险业务，宁可明确转人工，也不要用流畅但无依据的答案提高表面回答率。

## 九、常见坑

### 1. 把 `topK > 0` 当作有证据

`topK`只限制最多返回多少条，不保证任何一条达到可回答标准。应同时设置经过校准的相似度阈值和业务门禁。

### 2. 只在 Prompt 中要求“不知道就说不知道”

模型可能遵循，也可能根据预训练知识补全。证据不足时应由后端跳过生成，Prompt 只负责约束已经通过门禁的生成过程。

### 3. 相似度阈值写死后长期不复测

更换嵌入模型、切分策略、距离度量或向量数据库后，分数分布可能变化。每次索引或模型迁移都应重跑标注集。

### 4. 用片段数量代替独立来源数量

同一文档切出的三个相邻片段不等于三个来源。需要多来源佐证时，应按 `sourceId` 去重后判断。

### 5. 检索失败时偷偷退回纯模型回答

这会让同一个接口在故障前后拥有完全不同的可信边界。若业务要求基于企业资料回答，向量库故障就应暴露为系统异常或知识不可用，而不是静默降级。

### 6. 将模型评估器当作绝对裁判

评估器适合辅助发现问题，不是数学证明。确定性规则、标注集回归、生产抽样和人工复核应共同构成质量体系。

## 十、实践建议

- 为每次回答记录检索阈值、候选分数、最终来源、知识版本和拒答原因。
- 分别监控“无候选”“候选不足”“引用校验失败”和“事实评估失败”，不要合并成一个失败数。
- 从真实用户问题中持续补充不可回答样本，防止测试集只包含顺利案例。
- 对权限、租户、发布状态和有效期使用查询前过滤，不让不合格文档进入模型上下文。
- 让前端把拒答展示为正常业务状态，并提供改写问题、查看可用主题或转人工入口。
- 定期分析高频拒答，区分“用户问法不清楚”和“知识库确实缺内容”，形成知识运营闭环。

## 总结

RAG 的工程目标不是“无论问什么都返回一段话”，而是“有可靠证据时给出可验证答案，没有证据时明确停下”。

一条可落地的拒答链路应由后端控制：先用相似度阈值过滤明显弱相关内容，再检查权限、状态、版本和证据数量；通过门禁后才调用模型；生成后继续验证引用，并通过离线评测和生产抽样校准策略。

Spring AI 提供了检索、Advisor 和 Evaluator 等基础能力，但“什么证据足以回答”仍是业务规则。把这条规则写清楚、测出来并持续观测，才能让 RAG 从“看起来会回答”走向“知道什么时候不该回答”。

## 参考资料

- [Spring AI：Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [Spring AI：Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Spring AI：AI Model Evaluation](https://docs.spring.io/spring-ai/reference/api/testing.html)

