---
title: Spring AI Agentic RAG 入门：把检索变成工具，让模型自己决定查不查、查什么
description: 面向 Java 与 Spring Boot 开发者，讲清 Agentic RAG 与固定链路 RAG 的区别、适用边界，以及如何用 Spring AI 的 @Tool 机制把向量检索交给模型自主调度，并控制好循环成本。
date: 2026-10-10
tags:
  - Spring AI
  - RAG
  - Tool Calling
  - AI Agent
  - Java
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI Agentic RAG 入门：把检索变成工具，让模型自己决定查不查、查什么

[《Spring AI RAG 入门》](/articles/spring-ai-rag-for-beginners)里搭建的检索增强链路是固定顺序的：用户问题进来，先检索，把结果塞进提示词，再调用模型回答。这个模式上线简单、行为可预测，但跑一段时间后你会遇到三类尴尬：用户说"你好"时它也去查一遍向量库；用户问"对比 A 和 B 两个方案的售后政策"时它只检索了一次就开始硬答；检索结果明明不相关，它还是基于这些内容编了一个答案。

Agentic RAG（代理式 RAG）换了一个思路：**不再由代码写死"先检索再回答"，而是把检索包装成工具交给模型，让模型自己决定要不要查、查什么关键词、查几次、什么时候停下来作答**。本文以 Spring AI 2.0.x 为背景，讲清它与固定链路 RAG 的本质区别、适用边界，并给出基于 `@Tool` 机制的落地实现与成本控制方法。

## 一、背景与问题：固定链路的三个结构性缺陷

先看固定链路 RAG 的执行流程：

```text
用户问题 → 向量检索（无条件执行） → 拼提示词 → 调用模型 → 返回答案
```

这个流程把"是否需要检索"这个决策从模型手里拿走了，由代码无条件执行。它带来三个结构性问题：

1. **闲聊也检索**。"你好""谢谢"这类不需要任何知识的输入，也会触发一次向量检索和 Embedding 计算——纯浪费钱和时间，还会拖慢首字延迟。
2. **一次检索对付所有问题**。多跳问题（"A 公司 2024 年收购的那家公司的创始人现在在做什么"）需要先查 A 的收购记录，再查那家公司，再查创始人；复合问题（对比两个产品的政策）需要对每个对象分别检索。固定链路只查一次，模型只能基于不完整的信息硬答。
3. **检索结果不好也硬答**。相似度阈值挡住了完全无关的内容，但挡不住"沾边但不够"的内容。固定链路把检索结果无条件塞进提示词，模型即便觉得资料不对题，也倾向于"基于给定资料"作答。

[《Spring AI 高级 RAG 优化入门》](/articles/spring-ai-advanced-rag-for-beginners)和[《查询改写与多查询扩展入门》](/articles/spring-ai-query-rewrite-and-expansion-for-beginners)解决的是"检索质量"本身——改写查询、扩展多路、重排结果。但它们依然是**代码预先编排**的固定流程：改写几路、检索几次，都是写死的。Agentic RAG 把这个决策权交还给模型，用模型的理解力代替代码里的猜测。

## 二、核心概念：检索即工具

### 1. 从"流水线"到"工具箱"

Agentic RAG 的核心动作只有一句话：**把检索函数注册成 Tool Calling 的工具**。之后执行流程变成：

```text
用户问题 → 模型判断：需要检索吗？
             ├── 不需要（闲聊、常识问题）→ 直接回答
             └── 需要 → 调用检索工具
                        ↓
                 模型阅读检索结果，判断：够回答吗？
                     ├── 够 → 作答，结束
                     └── 不够 → 换个关键词再查 / 换一个工具查 → 重新判断
```

注意循环里的两次"判断"都是模型在做，而不是代码在做。这正是它与固定链路的本质区别：

| 维度 | 固定链路 RAG | Agentic RAG |
| :--- | :--- | :--- |
| 是否检索由谁决定 | 代码，无条件执行 | 模型，按需决定 |
| 检索几次 | 一次 | 零次到多次，按问题复杂度 |
| 检索什么 | 原样使用用户问题 | 模型改写的关键词、多路查询 |
| 结果不好怎么办 | 照样进提示词 | 模型可换词重查或如实拒答 |
| 行为可预测性 | 高，路径固定 | 低，路径随问题变化 |
| 单次请求成本 | 可预估（一次 Embedding + 一次模型调用） | 浮动（循环 N 轮就是 N 次模型调用） |

### 2. 它和 Tool Calling、Agentic Workflow 的关系

不需要把 Agentic RAG 想得很神秘：它就是 Tool Calling 的一个应用模式——工具箱里放的不是"查订单""发邮件"，而是各种检索函数。它也不要求一步到位做全自主 Agent：[《Spring AI Agentic Workflow 入门》](/articles/spring-ai-agentic-workflows-for-beginners)强调"别一上来就做全自主 Agent"，Agentic RAG 恰好是一个合适的切入点——决策空间小（只有"查不查、怎么查"）、工具无副作用（只读检索）、错了也不写坏数据，是风险最低的"让模型自己做决策"的练手场景。

### 3. 框架已经替你兜住了循环失控

很多开发者不敢让模型"自己决定循环"，怕它无限查下去。这一点 Spring AI 在框架层面有明确的保护：`ChatClient` 会自动注册 `ToolCallingAdvisor` 驱动工具循环，`DefaultToolCallingManager` 对调用次数有内置上限（默认每个工具最多 40 次、总计最多 150 次，均可配置），超限默认抛出 `ToolCallLimitExceededException`，也可以配置为返回错误响应让会话继续。换句话说，循环的"笼子"是现成的，你要做的是理解并按业务收紧它。

## 三、适用场景与不适用场景

**适合 Agentic RAG：**

- **问题形态多样且不可枚举**：客服、内部知识助手里既有闲聊、又有单跳事实问题、又有多跳对比问题，无法用一条固定链路覆盖；
- **知识源不止一个**：产品手册、售后政策、FAQ 各有各的库，需要模型按问题选对库、甚至跨库组合；
- **多跳与对比类问题占比高**：这类问题固定链路基本答不好；
- **愿意用成本换回答质量**：循环多轮意味着 token 花费浮动，业务上接受"难的问题多花点钱"。

**不适合：**

- **问题高度收敛的 FAQ**：如果 80% 的问题都能映射到标准答案，固定链路 + [语义缓存](/articles/spring-ai-semantic-cache-for-beginners)更便宜、更可控，没必要引入决策循环；
- **对延迟和成本极度敏感的高并发场景**：每多一轮循环就多一次完整模型调用，P99 延迟会显著恶化；
- **合规要求行为完全可预期的场景**：金融、医疗等需要"每次执行路径一致"的接口，固定链路的确定性是优点而不是缺陷；
- **检索质量本身很差的知识库**：模型再怎么换词重查，烂索引也查不出好结果。先做检索评测（见[《RAG 检索评测入门》](/articles/spring-ai-rag-retrieval-evaluation-for-beginners)），把地基打好再谈代理式调度。

一个实用的判断方法：把线上真实问题抽样 100 条，人工标注"需要检索吗？需要几次？"如果分布集中在"0 次或 1 次"，固定链路足够；如果存在可观的多跳、对比、跨库需求，Agentic RAG 才有收益空间。

## 四、工程落地：用 Spring AI 把检索交给模型

Spring AI 2.0.x 的 `@Tool` 注解就是为这个场景准备的：方法加上注解即成为工具，`ChatClient` 的工具循环会自动驱动"模型请求工具 → 执行 → 结果回传 → 模型继续"的循环。落地分三步：把检索做成职责清晰的工具、写好系统提示词里的检索纪律、收紧循环上限。

### 1. 把检索函数做成工具

```java
@Component
public class KnowledgeSearchTools {

    private static final Logger log = LoggerFactory.getLogger(KnowledgeSearchTools.class);

    private final VectorStore productStore;   // 产品手册库
    private final VectorStore policyStore;    // 售后政策库

    public KnowledgeSearchTools(VectorStore productStore, VectorStore policyStore) {
        this.productStore = productStore;
        this.policyStore = policyStore;
    }

    /**
     * 通用产品资料检索工具：模型按需改写关键词调用。
     * 返回带来源编号的结果片段，并明确"未找到"信号，供模型决定下一步。
     */
    @Tool(description = "在产品知识库中检索资料。当用户询问产品功能、参数、使用方法等问题时调用。"
            + "若首次检索未命中，可尝试更换关键词再次调用。")
    public String searchProductDocs(
            @ToolParam(description = "检索关键词或短句，使用与资料一致的语言，不要输入完整长句") String query) {
        List<Document> docs = productStore.similaritySearch(SearchRequest.builder()
                .query(query)
                .topK(4)
                .similarityThreshold(0.55)
                .build());
        if (docs.isEmpty()) {
            // MAIN：空结果是有效信号，如实返回，让模型决定换词重查还是拒答
            return "未检索到相关资料。";
        }
        return formatWithSources(docs);
    }

    /**
     * 售后政策专用检索工具：用元数据过滤把范围限定在政策文档，
     * 避免模型拿产品手册的内容回答政策问题。
     */
    @Tool(description = "在售后政策库中检索退换货、保修、发票等政策条款。涉及政策类问题时必须调用此工具，"
            + "不要凭记忆回答。")
    public String searchPolicy(
            @ToolParam(description = "政策主题，如：退货、换货、保修、发票") String topic) {
        List<Document> docs = policyStore.similaritySearch(SearchRequest.builder()
                .query(topic)
                .topK(3)
                .similarityThreshold(0.6)
                .filterExpression("docType == 'policy'")
                .build());
        if (docs.isEmpty()) {
            return "政策库中未找到该主题的条款。";
        }
        return formatWithSources(docs);
    }

    /**
     * 拼接检索结果：每条带来源编号，控制单条长度，
     * 防止一次检索的返回值撑爆上下文。
     */
    private String formatWithSources(List<Document> docs) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < docs.size(); i++) {
            Document doc = docs.get(i);
            String text = doc.getText();
            if (text.length() > 600) {
                text = text.substring(0, 600);
            }
            sb.append("[").append(i + 1).append("] ").append(text)
              .append("（来源：").append(doc.getMetadata().getOrDefault("source", "未知")).append("）\n");
        }
        return sb.toString();
    }
}
```

两个值得注意的 API 细节（以 Spring AI 2.0.x 官方文档为准）：`@ToolParam` 默认所有参数必填，可选参数需显式声明 `required = false`；工具方法的参数和返回值不能使用 `Optional`、`CompletableFuture`、`Mono`/`Flux` 等类型，返回普通 `String` 是最稳妥的选择。

### 2. 注册工具并写好"检索纪律"

```java
@Bean
public ChatClient chatClient(ChatClient.Builder builder, KnowledgeSearchTools tools) {
    return builder
            .defaultSystem("""
                    你是产品客服助手，回答必须基于检索到的资料，并标注来源编号。

                    检索纪律：
                    1. 问候、感谢等无需知识的输入，直接回答，不要调用检索工具；
                    2. 涉及产品或政策的问题，先选择对应工具检索，政策问题只用 searchPolicy；
                    3. 检索结果足以回答时立即作答，不要为了"更保险"重复检索同一关键词；
                    4. 检索未命中时最多换一次关键词重查，仍未命中则如实告知用户，不要编造。
                    """)
            .defaultTools(tools)
            .build();
}
```

系统提示词里的"检索纪律"不是装饰，它直接决定三件事的发生率：该查不查、不该查乱查、无限换词重查。这几条要与业务验收标准一起维护和评测，做法可以参考[《Prompt Engineering Patterns 入门》](/articles/spring-ai-prompt-engineering-patterns-for-beginners)里"提示词是工程资产"的思路。

`ChatClient` 会自动注册工具循环 Advisor（链中只允许存在一个，重复注册会报错）；`defaultTools` 注册的工具每次请求都可用，单次请求还可以通过 `.tools(...)` 追加临时工具——两者是追加关系。

### 3. 收紧循环上限

框架默认的上限（每工具 40 次、总计 150 次）对检索场景太宽松了——一个客服问题查三次已经很多。`DefaultToolCallingManager` 支持自定义这些上限，超出后默认抛出 `ToolCallLimitExceededException`，也可以配置为返回错误响应让会话以"抱歉，查询失败"收场。检索类应用建议把上限压到个位数（如总计 5 次），并按业务决定超限行为。具体的配置方式请以所用版本的官方文档为准，此处不展开具体参数名。

### 4. 验证思路

用四类探针问题验证行为边界：

```text
① "你好"                          → 期望：不调用任何工具，直接回答
② "退货政策是什么"                 → 期望：只调用 searchPolicy 一次
③ "对比 A 和 B 的保修时长"          → 期望：分别检索两次后作答
④ "你们公司的股票代码是什么"        → 期望：检索未命中后如实拒答，不编造
```

把这四类做成自动化评测用例（做法参考[《AI Agent 评测》系列](/articles/spring-ai-evaluation-testing-for-beginners)），每次改动提示词或工具描述后回归。

## 五、常见坑

1. **循环成本失控**。每轮工具调用都携带全部历史上下文重新调用模型，多轮循环的成本是线性叠加的。必须用框架的调用上限兜底，并在监控里拆出"每请求平均工具调用轮次"这个指标——它是 Agentic RAG 成本的放大器。
2. **工具描述写得太含糊**。`search(String query)` 加一句"检索数据"，模型既不知道何时该用、也不知道 query 该放什么，结果是乱调用或从不调用。工具描述要写清楚"什么时候用、参数放什么、返回什么"，这是 Agentic RAG 里性价比最高的优化点（见[《工具选择策略入门》](/articles/spring-ai-tool-choice-strategy-for-beginners)）。
3. **检索结果原样塞回上下文**。向量库里的切片动辄上千字，Top-4 直接回传就是几千 token。工具返回值要做长度控制（截断、摘要、只返回必要字段），参考[《工具输出治理入门》](/articles/spring-ai-tool-output-governance-for-beginners)。
4. **空结果处理不当**。工具在没查到时返回空字符串或抛异常，模型可能把"空"理解成"没有资料"以外的含义，甚至编造。正确做法是返回明确的"未检索到相关资料"文本信号，配合提示词规定"未命中最多重查一次"。
5. **把 QuestionAnswerAdvisor 和检索工具混用**。`QuestionAnswerAdvisor` 是固定链路的自动检索，检索工具是模型自主检索，两者同时挂在一条链上会造成双重检索、上下文重复。选一种，不要都要。
6. **只评答案、不评轨迹**。同样的正确答案，可能来自"查对了地方"，也可能来自"瞎蒙对了"。只看最终答案会让检索决策的退化长期潜伏，参考[《AI Agent 轨迹评估入门》](/articles/ai-agent-trajectory-evaluation-for-java-beginners)把"调用了什么工具、传了什么参数"纳入评测。

## 六、实践建议

- **混合架构，而不是全盘替换**：高频标准问题走固定链路（便宜、可预测），长尾复杂问题走 Agentic RAG。可以先用固定链路 + 置信度判断做分流，不必一步到位。
- **一个职责一个工具**：产品库和政策库分开成两个工具，比塞一个大工具加一堆参数说明更容易被模型正确使用；配合 `filterExpression` 在工具内部再做一层范围硬约束。
- **把"检索纪律"写进系统提示词并纳入评测**：何时检索、最多查几次、未命中怎么办，这三条规则用真实问题回归验证，而不是写完就完。
- **监控每请求的检索轮次和 token 消耗**：这两个指标是 Agentic RAG 区别于固定链路的核心成本变量，上线第一天就要有基线（成本观测的整体框架见[《可观测性与成本治理入门》](/articles/spring-ai-observability-cost-governance-for-beginners)，长期预算约束见[《运行时预算治理入门》](/articles/ai-agent-runtime-budget-governance-for-java-beginners)）。
- **拒答是功能，不是失败**：检索不到就如实说"资料里没有"，比编一个答案好得多；证据门槛的完整做法见[《RAG 拒答与证据门禁入门》](/articles/spring-ai-rag-abstention-evidence-gate-for-beginners)。

## 七、小结

- Agentic RAG 的本质是**把检索变成工具**：是否检索、检索什么、查几次、何时停止，由模型在工具循环中按需决定，代替代码写死的固定链路。
- 它解决固定链路的三个结构性缺陷（闲聊也检索、一次检索不够、结果不好硬答），代价是行为可预测性下降和成本浮动。
- Spring AI 2.0.x 的 `@Tool`/`@ToolParam` + `ChatClient` 自动工具循环已经把基础设施准备好了，框架还内置了调用次数上限（默认每工具 40 次、总计 150 次）防止循环失控。
- 落地的三件事：检索工具职责清晰且带"未找到"信号、系统提示词写明检索纪律、按业务收紧循环上限。
- 它不是固定链路的替代品，而是补充：收敛的 FAQ 用固定链路加语义缓存，多样的长尾问题才交给模型调度。

## 参考资料

- [Spring AI 官方文档：Tool Calling（@Tool/@ToolParam、工具循环与调用上限）](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI 官方文档：ChatClient（defaultTools 与 Advisor 自动注册）](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI 官方文档：Vector Stores（SearchRequest 构建与元数据过滤）](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Spring AI 官方文档：Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- 本站关联文章：[RAG 入门](/articles/spring-ai-rag-for-beginners)、[高级 RAG 优化入门](/articles/spring-ai-advanced-rag-for-beginners)、[Tool Calling 入门](/articles/spring-ai-tool-calling-for-beginners)、[Agentic Workflow 入门](/articles/spring-ai-agentic-workflows-for-beginners)

> 说明：文中关于工具调用上限的默认值（每工具 40 次、总计 150 次）来自 Spring AI 2.0.x 官方文档的当前描述，各版本的默认值与配置方式可能调整，落地前请以所用版本的官方文档为准。
