---
title: Spring AI 长上下文选型入门：上下文窗口都这么大了吗，还要不要 RAG
description: 面向 Java 与 Spring Boot 开发者，讲清长上下文直塞与 RAG 检索两条路径的成本结构、真实短板和选择框架，并用 Spring AI 给出全量上下文、检索增强与混合路由三种落地方式。
date: 2026-10-13
tags:
  - Spring AI
  - RAG
  - 长上下文
  - 选型
  - Java
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: comparison
---

# Spring AI 长上下文选型入门：上下文窗口都这么大了吗，还要不要 RAG

每次模型厂商发布新版本，社区里都会准时出现同一个问题："上下文窗口都几十万 token 了，把文档直接塞进提示词就行，还要不要 RAG？"这个问题的流行版本往往以一句轻巧的结论收场——"大窗口杀死了 RAG"或者"RAG 永远不会死"，但对真正要写代码的人来说，这两种说法都帮不上忙。

本文不站队，把两条路径放在一起算账：**各自的真实成本结构是什么、各自的短板有多致命、什么条件下该选哪条**。最后用 Spring AI 2.0.x 给出三种落地方式——全量上下文、检索增强、以及工程上最常用的混合路由。你会看到，"要不要 RAG"不是立场问题，而是知识库规模、更新频率和延迟预算的函数。

## 一、背景与问题：窗口变大改变的是"可能性"，不是"经济性"

先厘清两个被混用的概念：

- **上下文窗口（Context Window）**：模型单次请求能处理的 token 上限。近两年从 4K、8K 一路扩展到数十万 token 量级（各家模型的准确上限差异很大且持续变化，请以所用模型官方文档为准）；
- **RAG（检索增强生成）**：不依赖窗口大小，先用检索从知识库中找出与问题相关的少量片段，只把这些片段放进提示词。

窗口变大带来的是一个新**选项**：对几十页文档规模的知识，可以不走检索，直接把资料原样放进每次请求。这个选项在 4K 窗口时代根本不存在，所以老文章里"必须 RAG"的论断今天确实过时了。但"可能"不等于"划算"，两条路径的成本结构完全不同：

```text
【路径 A：长上下文直塞】
每次请求都携带全部资料
  输入 token ≈ 资料总量（每次请求都付一遍）
  100 页文档 ≈ 5 万 token → 1 万次请求 = 5 亿输入 token

【路径 B：RAG 检索】
每次请求只带检索命中的片段
  输入 token ≈ 系统提示词 + Top-K 片段（通常几千 token）
  同样 1 万次请求 ≈ 几千万输入 token，差一个数量级以上
```

路径 A 的成本与"请求数 × 资料总量"相乘，路径 B 只与"请求数 × 命中片段量"相乘。窗口大小不影响这个乘法——它只决定路径 A 在多大规模下会撞墙。这就是选型争论的经济学本质。

## 二、核心概念：两条路径的真实短板

### 1. 长上下文的三个短板

**成本与延迟线性放大**。输入 token 按量计费，每次请求都带全部资料，意味着延迟也随资料量增长——几十万 token 的输入，仅前缀处理就需要可观的时间。用户问"你们退货政策第 3 条是什么"，付出的延迟和费用与问"给我总结整本手册"完全一样。

**中间信息利用率下降（Lost in the Middle）**。Stanford 的经典研究发现：当关键信息位于长上下文的**中部**时，模型对它的利用率明显低于放在开头或结尾的位置。窗口能装下不等于窗口能用好——"塞进去"和"被注意到"是两回事。这直接挑战了"反正塞进去了模型自然会看"的直觉。

**知识更新必须重发全文**。资料改了一段话，路径 A 下没有任何"增量"可言：下一次请求仍然要携带修订后的全文。资料越接近实时变化，这条路径的浪费越严重。

### 2. RAG 的三个短板

**检索错误会传播**。检索没命中正确的片段，模型再强也答不对——RAG 把答案质量的上限从"模型"转移到了"检索"。所以 RAG 应用必须配检索评测，这是[《RAG 检索评测入门》](/articles/spring-ai-rag-retrieval-evaluation-for-beginners)反复强调的。

**多跳问题天然偏弱**。"A 公司收购的那家公司的创始人现在在做什么"需要两次检索，固定链路 RAG 只查一次就硬答。这个短板有解法（见[《Agentic RAG 入门》](/articles/spring-ai-agentic-rag-for-beginners)），但解法本身又增加了工程复杂度。

**需要维护一套索引基础设施**。向量库、Embedding 管道、增量更新、删除一致性（见[《RAG 删除一致性入门》](/articles/spring-ai-rag-deletion-consistency-for-beginners)）——这些是真实的工程负担，小团队值得掂量。

### 3. 两条路径的关系：不是替代，是分工

把两条短板清单并排看，会发现它们几乎互补：长上下文弱在"规模经济性"，RAG 弱在"检索质量与工程复杂度"。因此选型问题的正确形式不是"二选一"，而是：

> **我的知识库，处在哪条成本曲线更划算的区间？**

| 条件 | 更适合长上下文直塞 | 更适合 RAG |
| :--- | :--- | :--- |
| 资料规模 | 数万 token 以内（一份文档、几十页手册） | 数十万 token 以上 |
| 更新频率 | 低（文档基本不变） | 高（文档持续增删改） |
| 请求量 | 低（内部工具、低频使用） | 高（C 端产品、高频问答） |
| 时效要求 | 容忍版本滞后 | 需要最新内容 |
| 引用溯源 | 不强制 | 强制（答案要标注出处） |
| 团队规模 | 小团队、快速验证 | 有基础设施维护能力 |

特别说明**引用溯源**这一行：只要业务要求"答案必须标注出自哪份文档哪一段"，检索路径就有结构性优势——命中片段天然就是引用来源（见[《RAG 引用溯源入门》](/articles/spring-ai-rag-citations-for-beginners)）。全量塞入时模型自己"翻资料"给出页码，可靠性差得多。

## 三、适用场景与不适用场景

**长上下文直塞适合：**

- **单文档或小型资料集的问答**：一份合同、一份 API 文档、一个项目的规范说明；
- **任务级上下文**：一次复杂任务的背景材料（代码评审带上相关模块全文、故障分析带上最近日志）；
- **原型验证期**：还没建向量库基础设施时，用直塞快速验证产品想法，之后再迁移。

**长上下文直塞不适合：**

- 知识库持续增长、多用户共享的**产品级问答**；
- 高请求量场景（成本随请求量线性放大，无[缓存分层](/articles/spring-ai-cache-layering-for-beginners)能完全抵消）；
- 资料本身超过窗口上限的场景（需要先切分检索，回到 RAG）。

**RAG 适合：** 上表右列的所有情形，尤其是企业知识库、客服系统这类"知识规模大、请求量高、答案要溯源"的典型组合。

**RAG 不适合：** 知识总量小且稳定的场景（建索引的成本超过收益）、检索质量短期无法保障的场景（先修索引，或暂时直塞）。

## 四、工程落地：Spring AI 的三种方式

### 1. 路径 A：全量上下文直塞

适合小资料集。核心是**先计量、再决定**——不要凭感觉判断"塞得下"：

```java
/**
 * 小型资料直塞问答：把整份资料放进系统提示词。
 * 关键业务约束：资料 token 量必须在预算阈值内，由调用方先计量，
 * 超限自动降级到 RAG 路径（见混合路由一节）。
 */
@Service
public class FullContextQaService {

    private final ChatClient chatClient;
    private final TokenBudgetGuard budgetGuard;   // 项目内已有的 token 计量组件

    public FullContextQaService(ChatClient.Builder chatClientBuilder, TokenBudgetGuard budgetGuard) {
        this.chatClient = chatClientBuilder.build();
        this.budgetGuard = budgetGuard;
    }

    /**
     * MAIN：全量上下文问答主流程。
     * 关键约束：资料放系统提示词的固定区域，问题放用户消息，
     * 二者分离便于后续接入 Prompt Caching（资料前缀稳定才能命中缓存）。
     */
    public String answer(String documentText, String question) {
        budgetGuard.checkWithinBudget(documentText);   // 超预算直接抛出，由路由层降级
        return chatClient.prompt()
                .system("""
                        你是资料问答助手。只根据下面提供的资料回答问题，
                        资料中没有的内容明确说明"资料中未提及"，禁止编造。

                        ===资料开始===
                        """ + documentText + """
                        ===资料结束===
                        """)
                .user(question)
                .call()
                .content();
    }
}
```

两个细节：资料放**系统提示词**、问题放**用户消息**，这让稳定的前缀有机会命中服务商的 Prompt Caching（见[《OpenAI Prompt Caching 入门》](/articles/openai-prompt-caching-for-java-beginners)），把直塞路径的输入成本折扣掉一部分；"资料中未提及"的拒答约束配合[证据门禁](/articles/spring-ai-rag-abstention-evidence-gate-for-beginners)的思路，避免模型在长资料里"自由发挥"。

### 2. 路径 B：RAG 检索增强

用 `QuestionAnswerAdvisor` 一行接入（向量库的搭建见[《Embedding 与 PGvector 入门》](/articles/spring-ai-embedding-pgvector-for-beginners)）：

```java
@Bean
public ChatClient ragChatClient(ChatClient.Builder builder, VectorStore vectorStore) {
    return builder
            .defaultAdvisors(QuestionAnswerAdvisor.builder(vectorStore).build())
            .build();
}
// 调用侧无感知：advisor 自动检索、注入相关片段
String answer = ragChatClient.prompt().user(question).call().content();
```

这条路径的全部工程量在**摄入管道和检索质量**上，不在调用侧——这也解释了为什么"RAG 复杂"的体感来自数据侧而非模型侧。

### 3. 路径 C：混合路由（生产推荐）

同一应用里两条路径并存，按资料的 token 量自动路由：

```java
/**
 * 问答路由服务：按资料规模在"全量直塞"与"RAG 检索"之间自动选择。
 * 路由阈值是运营参数，应基于成本测算和答案质量评测校准，而不是拍脑袋。
 */
@Service
public class RoutingQaService {

    private static final int DIRECT_CONTEXT_TOKEN_LIMIT = 30_000;

    private final FullContextQaService fullContextQaService;
    private final RagQaService ragQaService;
    private final TokenBudgetGuard budgetGuard;

    // 构造器注入略

    /**
     * MAIN：按资料规模路由。
     * 小资料直塞（省去索引维护、检索质量风险），大资料走 RAG（成本可控、可溯源）。
     */
    public String answer(KnowledgeSource source, String question) {
        int tokenCount = budgetGuard.estimateTokens(source.text());
        if (tokenCount <= DIRECT_CONTEXT_TOKEN_LIMIT) {
            return fullContextQaService.answer(source.text(), question);
        }
        return ragQaService.answer(source.id(), question);
    }
}
```

路由的判定维度不止规模一个：资料的**更新频率**（高频更新的别直塞）、**是否要求溯源**（要求的走 RAG）都应进入路由条件，按业务组合。

## 五、常见坑

1. **把"窗口装得下"当成"模型记得住"**。窗口上限是输入能力，不是记忆能力。Lost in the Middle 现象意味着关键信息埋在中部的长上下文，利用率会明显下降——重要资料要么精简后置前，要么老老实实做检索。
2. **全量直塞的成本被低估**。开发期几十次请求感觉不到，上量后"每次请求 × 全量资料"的乘法会直接反映在账单上。上线前按[《Token 预算治理入门》](/articles/spring-ai-token-budgeting-for-beginners)的方法算清这笔账。
3. **两条路径的知识版本不一致**。混合架构里，同一份资料既进了向量库又进了直塞缓存，文档更新后只改了一边，用户会得到两个版本的答案。知识更新必须同时失效两条路径（直塞侧的内容缓存 + RAG 侧的删除一致性）。
4. **检索质量差就怪模型**。RAG 答错时，先看检索命中了什么再谈换模型。轨迹里"检索到了无关片段"和"模型没读懂相关片段"是两个完全不同的问题（排查思路见[《AI Agent 轨迹评估入门》](/articles/ai-agent-trajectory-evaluation-for-java-beginners)）。
5. **超长输入导致超时**。直塞路径的延迟随资料量增长，接口的超时配置要按最坏情况设置，或对超长资料直接路由到 RAG。
6. **把选型当一次性决定**。知识库会增长，今天的直塞对象明天就该迁移到 RAG。路由阈值和降级路径要在架构里长期保留，迁移时才有抓手。

## 六、实践建议

- **用 token 计量驱动路由**，而不是固定业务标签：同一份资料在不同场景（全文问答 vs 细节追问）可能适合不同路径。
- **评测两条路径的答案质量**，不要假设 RAG 一定更准或直塞一定更全：同一评测集分别跑两条路径，拿 Recall 和答案正确率说话。
- **直塞路径必须配 Prompt Caching**：稳定资料前缀 + 缓存命中，能把直塞的成本劣势缩小一大截，这是两条路径经济性差距里最值得争取的部分。
- **RAG 路径的投资优先级**：检索评测 > 摄入管道质量 > 调用侧花活。检索做不好，模型再新也救不回来。
- **引用溯源作为硬性要求时选 RAG**：这是两条路径在"能力"上少有的硬差异，而不只是成本差异。
- **持续跟踪窗口与价格的变化**：模型窗口上限和输入单价都在演进，半年前的选型结论可能已经翻转——把路由层做成可配置的，让重评估的成本足够低。

## 七、小结

- "窗口变大杀死 RAG"混淆了**可能性**与**经济性**：窗口让小资料直塞成为新选项，但"每次请求 × 资料总量"的乘法决定了大知识库场景下 RAG 的成本地位没有改变。
- 两条路径短板互补：直塞弱在成本、延迟与更新代价，RAG 弱在检索质量与工程复杂度——选型的本质是判断自己的知识库处在哪条成本曲线的划算区间。
- 决策变量有五个：资料规模、更新频率、请求量、时效要求、是否强制溯源；其中**溯源**是唯一的能力级差异，其余都是经济性权衡。
- Spring AI 侧三种方式各就各位：小资料 `ChatClient` 直塞（配 Prompt Caching）、标准 RAG 用 `QuestionAnswerAdvisor`、生产环境用**混合路由**按 token 量自动选择。
- 把选型做成可持续的运营决策：路由阈值可配置、两条路径可评测、知识更新两边同步失效——窗口和价格还在变，架构要能跟着变。

## 参考资料

- [Spring AI 官方文档：Retrieval Augmented Generation（QuestionAnswerAdvisor）](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [Spring AI 官方文档：ChatClient（系统提示词与 Advisor 链）](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- Liu N. F. 等，Lost in the Middle: How Language Models Use Long Contexts（Stanford, 2023）: [arXiv:2307.03172](https://arxiv.org/abs/2307.03172)
- [OpenAI 官方文档：Models（各模型上下文窗口上限，随版本变化）](https://platform.openai.com/docs/models)
- 本站关联文章：[RAG 入门](/articles/spring-ai-rag-for-beginners)、[上下文工程入门](/articles/spring-ai-context-engineering-for-beginners)、[Token 预算治理入门](/articles/spring-ai-token-budgeting-for-beginners)、[Agentic RAG 入门](/articles/spring-ai-agentic-rag-for-beginners)、[OpenAI Prompt Caching 入门](/articles/openai-prompt-caching-for-java-beginners)

> 说明：文中不标注具体模型的窗口上限与价格数值——这两项变化频繁，请以所用模型当时的官方文档为准；Lost in the Middle 的结论引自公开论文，不同模型世代的表现程度有所差异，关键业务场景建议用自己的评测集验证。
