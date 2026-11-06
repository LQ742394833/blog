# 2026-11-06 AI 技术文章调研：Spring AI RAG 上下文压缩

## 推荐题目

《Spring AI RAG 上下文压缩入门：召回 20 段，不等于全都塞给模型》

推荐文件名：`spring-ai-rag-contextual-compression-for-beginners.md`

## 为什么选择这个主题

本站已经覆盖查询改写、多查询扩展、混合检索、RRF、重排、父子分块、结果去重、引用溯源、拒答门禁和会话上下文压缩，但尚未单独解释 **RAG 后检索上下文压缩**：向量库或混合检索先扩大候选集，再在送入生成模型前按当前问题删掉文档中的无关段落，并保留证据身份。

这个主题适合有 Java / Spring Boot 基础、AI 经验较少的读者，因为它能自然回答三个常见问题：

1. 检索 Top-K 越大，为什么回答不一定越好；
2. “重排文档”和“压缩文档内容”有什么区别；
3. 为什么不能让压缩模型自由总结后就丢掉原始证据。

## 一手资料核验结论

### 1. Spring AI 已为后检索处理提供正式扩展点

Spring AI 的 Modular RAG 文档把流程分为 Pre-Retrieval、Retrieval、Post-Retrieval 和 Generation。官方明确说明，Post-Retrieval 的 `DocumentPostProcessor` 可根据查询对已召回文档做处理，包括重排、移除无关或重复文档，以及压缩每份文档内容以减少噪声和冗余。

`DocumentPostProcessor` 在 2.0.x Javadoc 中继承 `BiFunction<Query, List<Document>, List<Document>>`，核心方法是：

```java
List<Document> process(Query query, List<Document> documents);
```

该接口自 Spring AI 1.0.0 起存在，因此文章不需要依赖 2.1 预览 API。官方 Javadoc 同样把它的目标描述为应对 lost-in-the-middle、模型上下文长度限制以及噪声与冗余。

来源：

- [Spring AI Retrieval Augmented Generation：Document Post-Processing](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html#_document_post_processing)
- [Spring AI 2.0.x `DocumentPostProcessor` Javadoc](https://docs.spring.io/spring-ai/docs/2.0.x/api/org/springframework/ai/rag/postretrieval/document/DocumentPostProcessor.html)

### 2. 稳定版本边界

Spring AI 官方参考文档当前将 2.0.2、1.1.8、1.0.9 列为 Stable，将 2.1.0-RC1 列为 Preview；官方 GitHub Releases 也列出了 v2.0.2 正式发布记录。文章应以 2.0.2 稳定版 API 为基线，不把 2.1 预览能力写成稳定事实。

需要提醒主文作者：官方 GitHub Releases 页面在 2026-11-06 已出现 2.1.0-RC2 条目，但 Spring AI 参考文档版本导航仍可能存在更新时差。本文实现完全不依赖 2.1，因此无需追逐预览版本；版本事实应表述为“本文以 2.0.2 稳定版为基线”。

来源：

- [Spring AI RAG 官方文档版本导航](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [Spring AI 官方 GitHub Releases](https://github.com/spring-projects/spring-ai/releases)

### 3. `Document` 必须继续承载证据身份

Spring AI 2.0.2 Javadoc 说明，`Document` 是内容与元数据的容器，同时包含唯一 ID；文本通过 `getText()` 获取，元数据、相关性分数也属于对象的一部分。这意味着压缩后不应只返回裸字符串，而应创建新的 `Document`，保留原始文档 ID、来源、页码、租户/权限标签和原始相关性分数，并额外记录压缩信息。

工程推导：如果压缩后丢失原始 ID 与定位信息，引用、权限复核、删除一致性和线上问题回放都会失去依据。为了避免“压缩摘要被误当作原文”，可在元数据中区分 `sourceDocumentId`、`sourceChunkId`、`compressed=true`、`compressionVersion` 等字段。

来源：

- [Spring AI 2.0.2 `Document` Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/document/Document.html)

### 4. 上下文压缩有研究依据，但论文指标不能直接承诺给业务

LongLLMLingua 原始论文把长上下文的主要挑战概括为成本、无关/冗余信息造成的性能下降以及位置偏差，并提出与问题相关的粗到细压缩和文档重排。论文在其特定模型、数据集与实验设置上报告了显著的 Token、成本、延迟和效果收益。

这些数字只能作为研究背景，不能在博客中写成所有 Spring AI 项目都能获得的确定收益。生产效果取决于文档类型、压缩模型、目标生成模型、压缩比例和评测集，必须用自己的数据测量。

来源：

- [ACL 2024 LongLLMLingua 原始论文](https://aclanthology.org/2024.acl-long.91/)
- [Microsoft Research LongLLMLingua 项目页](https://www.microsoft.com/en-us/research/project/llmlingua/longllmlingua/)
- [Microsoft 官方 LLMLingua 源码仓库](https://github.com/microsoft/LLMLingua)

## 概念边界

| 能力 | 输入 | 主要动作 | 解决的问题 |
| --- | --- | --- | --- |
| 查询改写 | 用户问题 | 改写检索表达 | 问法与知识库表达不一致 |
| 重排 | 候选文档列表 | 调整文档顺序或筛掉整篇文档 | 初次召回排序不准 |
| 上下文压缩 | 问题 + 候选文档内容 | 保留与问题有关的原文片段 | 单个候选块内部噪声太多 |
| 会话压缩 | 历史消息 | 汇总或裁剪历史轮次 | 多轮对话上下文持续增长 |

主文应强调：上下文压缩位于“召回之后、生成之前”，不是压缩向量、不是压缩数据库存储，也不是会话记忆压缩。

## 建议的 Java / Spring AI 落地方案

### 方案主线

1. 检索阶段适当扩大候选窗口，例如召回 12～20 个候选块；具体数值必须通过评测确定，不能当作通用默认值。
2. 先做权限、租户、索引版本等确定性过滤；压缩模型不能替代访问控制。
3. 实现自定义 `DocumentPostProcessor`，按当前 `Query` 对每个候选文档提取“能直接支持回答的原文句子”。
4. 压缩输出使用结构化 DTO，例如 `keptSegments`、`supported`，不要让模型返回自由文本摘要。
5. `supported=false` 的候选块移除；保留块重新构造 `Document`，继承证据元数据并记录压缩版本。
6. 给整批压缩设置输入 Token 预算、超时和并发上限；只对超过长度阈值或噪声较高的块压缩，短而密集的块直接保留。
7. 将压缩后的文档交给 `ContextualQueryAugmenter` 生成最终提示上下文。

### 推荐代码骨架

主文可提供一个 `EvidenceCompressionPostProcessor`，直接实现 `DocumentPostProcessor`，避免为了形式额外拆出大量一次性辅助方法。示例应体现：

- 构造器注入专用低温 `ChatClient`；
- `process(Query, List<Document>)` 是唯一核心入口；
- 每个输入文档调用结构化输出，返回保留的原文句子列表；
- 输出 `Document` 保留原 ID/来源/页码/权限元数据；
- 不吞压缩失败异常，不以“空摘要”冒充成功；
- 生成回答时仍要求引用源文档，不把压缩器生成的解释当作证据。

`RetrievalAugmentationAdvisor` 的构建器支持配置 `documentPostProcessors(...)`；主文应以当前项目实际依赖的 2.0.2 API/Javadoc 再核对具体重载形式后编写代码，避免仅凭记忆生成方法签名。

## 风险与常见坑

1. **把压缩写成摘要**：摘要可能改写数字、否定词和条件。更安全的入门实现是抽取原文句子，而不是重新叙述。
2. **先压缩后鉴权**：压缩器已经看到了不该访问的内容。权限过滤必须发生在压缩之前。
3. **丢失来源元数据**：最终答案有引用文字却无法定位原文，也无法处理删除与审计。
4. **压缩所有文档**：额外模型调用可能比节省的生成 Token 更贵、更慢。应先设长度阈值并测端到端成本。
5. **只测 Token 减少率**：压缩率高不等于回答质量高。至少同时测证据召回率、引用正确率、回答正确率、输入 Token、端到端时延和总成本。
6. **使用同一个强模型逐块串行压缩**：会制造 N 次串行调用。可批量处理，但必须保持文档 ID 与输出一一对应；也可使用本地小模型或专用压缩模型，但需要单独评测。
7. **静默回退原文**：用户要求不增加无依据兜底。压缩失败时应让错误显式暴露，或由调用方基于明确的业务策略选择“失败本次请求”还是“跳过压缩”；示例不应在内部吞异常。
8. **把论文收益当 SLA**：LongLLMLingua 的数字来自特定实验条件，不能直接套用到业务数据。

## 建议的文章结构

1. 背景：Top-K 增大后的噪声、成本与 lost-in-the-middle；
2. 小白概念：检索、重排、上下文压缩、生成的边界；
3. 适用与不适用场景；
4. Spring AI `DocumentPostProcessor` 扩展点；
5. 证据抽取式压缩的 Java 实现；
6. 接入 `RetrievalAugmentationAdvisor`；
7. 评测指标与上线门禁；
8. 常见坑与实践建议；
9. 总结与参考资料。

## 可直接用于主文的适用性判断

适合：候选块较长、内部包含大量导航/模板/重复段落，生成模型输入成本较高，且团队有离线问答集可验证证据保留率。

不适合：候选块本身已经短而密集；延迟预算极严且压缩需要额外远程模型调用；法律条款、财务数字、代码等内容无法容忍任何改写；没有评测集、无法证明压缩没有删掉关键证据。

## 参考资料清单

1. [Spring AI：Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
2. [Spring AI 2.0.x：`DocumentPostProcessor` Javadoc](https://docs.spring.io/spring-ai/docs/2.0.x/api/org/springframework/ai/rag/postretrieval/document/DocumentPostProcessor.html)
3. [Spring AI 2.0.2：`Document` Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/document/Document.html)
4. [Spring AI 官方 GitHub Releases](https://github.com/spring-projects/spring-ai/releases)
5. [LongLLMLingua：ACL Anthology 论文页](https://aclanthology.org/2024.acl-long.91/)
6. [Microsoft Research：LongLLMLingua](https://www.microsoft.com/en-us/research/project/llmlingua/longllmlingua/)
7. [Microsoft：LLMLingua 官方源码](https://github.com/microsoft/LLMLingua)

## 写作时必须保留的不确定性说明

- 不承诺固定压缩比例、固定 Token 节省率、固定延迟收益或固定质量提升。
- 不把论文在特定数据集上的最佳结果外推为生产结论。
- 不声称 Spring AI 2.0.2 内置了通用 LLM 文档压缩器；官方提供的是 `DocumentPostProcessor` 扩展点与后检索架构，业务压缩器需要自行实现或接入经过验证的组件。
- 若采用模型抽取原文片段，也仍可能漏掉否定词、时间范围、例外条款和跨段关系，因此必须保留原始文档映射并进行离线评测。
