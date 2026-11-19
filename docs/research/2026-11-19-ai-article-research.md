# 2026-11-19 AI 技术文章调研：Spring AI DecisionModel

## 推荐主题

**推荐标题：**《Spring AI 2.1 DecisionModel 入门：分类和打分别再绕一圈 ChatClient》

**推荐文件名：** `spring-ai-decision-model-for-beginners.md`

**一句话定位：** 面向熟悉 Spring Boot、刚接触 AI 的开发者，解释当业务只需要“是/否、固定类别、有限等级”时，为什么应使用有类型、有概率输出的决策模型，而不是让通用聊天模型自由生成一段 JSON，再由业务代码猜测结果。

## 为什么与已有文章不重复

项目中已有文章覆盖了结构化输出、工具调用、模型路由、查询路由、RAG 重排、RAG 证据门禁与 Agent 策略治理，但未出现 `DecisionModel`、`YesNoQuestion`、`ChoiceQuestion`、`ScoreQuestion` 或“决策模型”主题。

本文不重复介绍：

- 结构化输出：结构化输出解决“按 Schema 生成对象”，DecisionModel 解决“从预先给定的有限结果中作选择，并返回概率”。
- 模型路由：模型路由决定调用哪个生成模型；本文示例用决策模型完成工单分类和人工复核门禁。
- RAG 重排：现有文章讲通用重排原理；本文仅把 `DecisionDocumentReranker` 作为框架内置应用举例，不展开重排算法。
- LLM-as-Judge：评测文章关注离线质量判断；本文关注在线业务分类与阈值决策。

## 已核实的关键事实

### 1. 版本状态必须醒目标注

- Spring AI 官方版本导航在本次调研时将 `2.0.2` 列为 Stable，将 `2.1.0-RC2` 列为 Preview。
- `DecisionModel` 是 Spring AI `2.1.0` 新增 API，Javadoc 的 `Since` 为 `2.1.0`。
- GitHub 官方 Release 将 `v2.1.0-RC2` 标为 Pre-release；该版本新增 `DecisionModel`、`OllamaDecisionModel`、`SystemOneDecisionModel`、`DecisionToolIndex` 和基于决策模型的 RAG 文档后处理器。
- 因此正文必须明确：示例基于 `2.1.0-RC2` 预览能力，接口、配置名和供应商实现仍可能变化；生产项目不应只因本文就从稳定版强行升级。

来源：

- [Spring AI Decision Models 官方文档](https://docs.spring.io/spring-ai/reference/2.1/api/decision.html)
- [Spring AI DecisionModel Javadoc](https://docs.spring.io/spring-ai/docs/2.1.x/api/org/springframework/ai/decision/DecisionModel.html)
- [Spring AI 官方 Releases](https://github.com/spring-projects/spring-ai/releases/tag/v2.1.0-RC2)

### 2. DecisionModel 的职责不是生成文本

- `DecisionModel` 继承 `Model<DecisionPrompt, DecisionResponse>`，官方定义是：针对输入回答有类型的问题，而不是生成文本；每个答案携带模型分配的概率，最终如何处置由应用决定。
- 官方提供三类问题：
  - `YesNoQuestion`：是/否，返回“是”的概率；
  - `ChoiceQuestion`：在给定选项中选择，供应商支持时返回各选项概率；
  - `ScoreQuestion`：在有限等级上评分。
- 输入可以是纯文本、字段集合、对话，或由 `MessagePart` 组成的多模态内容；并非每个供应商都支持全部输入类型。

来源：

- [Spring AI Decision Models：Questions 与 Inputs](https://docs.spring.io/spring-ai/reference/2.1/api/decision.html)
- [DecisionModel Javadoc](https://docs.spring.io/spring-ai/docs/2.1.x/api/org/springframework/ai/decision/DecisionModel.html)

### 3. 概率不能直接当成正确率

- 官方明确说明，答案概率不保证结果正确，不能跨模型比较，也不应在不同问题措辞之间直接比较。
- 阈值必须用真实业务样本校准；更换模型或问题措辞后要重新测试。
- `ChoiceAnswer` 和 `ScoreAnswer` 的 provider confidence 可能为 `null`；供应商不报告时不能假定存在。
- 供应商可以只拒绝回答其中一个问题，而继续回答其他问题。被拒绝的问题返回 `RefusalAnswer`；直接调用 `getYesNo(name)` 等类型方法会抛 `IllegalStateException`，所以业务代码应先检查 `response.isRefused(name)`。

来源：[Spring AI Decision Models：Probabilities、Confidence 与 Refusals](https://docs.spring.io/spring-ai/reference/2.1/api/decision.html)

### 4. Spring AI 已在 RAG 与工具搜索中复用该抽象

- `DecisionDocumentReranker` 针对每个候选文档询问“它能否回答查询”，然后按决策分数排序。
- `DecisionDocumentFilter` 在文档进入生成 Prompt 前判断提示注入、与查询前提冲突、相关性和是否含回答证据。
- 官方文档说明，重排 20 个候选文档意味着 20 次决策调用，默认并发为 4；这说明决策调用仍有延迟与成本，不能把它理解为免费的本地 `if`。
- `DecisionToolIndex` 可在工具搜索中选择能处理请求的工具，或报告没有合适工具。

来源：

- [Spring AI RAG：DecisionDocumentReranker 与 DecisionDocumentFilter](https://docs.spring.io/spring-ai/reference/2.1/api/retrieval-augmented-generation.html)
- [Spring AI Decision Models：Usage in Spring AI](https://docs.spring.io/spring-ai/reference/2.1/api/decision.html)

### 5. 可观测性与用量信息已有框架入口

- 决策模型调用使用 `gen_ai.client.operation` observation，operation name 为 `decision`。
- `DecisionResponse` metadata 包含调用 token usage；供应商提供时还包含 response id 与实际模型。
- 文章实践建议应记录：问题名、模型版本、阈值版本、选中结果、概率、拒答状态、耗时和 token 用量，但不要记录完整敏感输入。

来源：[Spring AI Decision Models：Metadata 与 Observability](https://docs.spring.io/spring-ai/reference/2.1/api/decision.html)

### 6. 供应商实现与自动配置存在边界

- Spring AI 2.1 RC2 官方列出 `OpenAiDecisionModel`、`OllamaDecisionModel`、`SystemOneDecisionModel` 三种实现。
- OpenAI 实现使用独立于 Chat Completions 的 Decisions API；Spring Boot starter 仍为 `spring-ai-starter-model-openai`，通过 `spring.ai.model.decision` 与 `spring.ai.openai.decision.*` 配置。
- 供应商、默认模型名和端点是高度易变信息；主文示例应尽量注入通用 `DecisionModel` 接口，配置示例注明“以 2.1.0-RC2 官方文档为准”，不要把默认模型名写成长期承诺。

来源：

- [Spring AI OpenAI Decision Models](https://docs.spring.io/spring-ai/reference/2.1/api/decision/openai-decision.html)
- [Spring AI DecisionModel Javadoc](https://docs.spring.io/spring-ai/docs/2.1.x/api/org/springframework/ai/decision/DecisionModel.html)

## 建议的工程落地示例

推荐使用“售后工单分流”作为完整示例，读者容易理解，且能同时展示固定类别、概率阈值与人工复核：

1. 输入只传工单正文和必要订单状态，不传整份用户档案。
2. 用 `ChoiceQuestion` 在 `DELIVERY`、`PRODUCT`、`ACCOUNT`、`OTHER` 中分类。
3. 用 `YesNoQuestion` 判断是否报告商品故障。
4. 应用代码读取概率：高于经验证阈值才自动建维修单；低于阈值或拒答时进入人工队列。
5. 将问题文本与阈值作为有版本的业务配置，模型或措辞变化后跑回归数据集。
6. 记录决策审计字段，不记录不必要的用户原文。

建议代码主线保持线性，不额外抽取一次性 `buildXXX` 方法：

```java
DecisionResponse response = decisionModel.call(
        "左耳机到货后没有声音，我想换货",
        Map.of(
                "topic", ChoiceQuestion.of(
                        "工单属于哪一类？",
                        "delivery", "product", "account", "other"),
                "defect", YesNoQuestion.builder()
                        .text("用户是否明确报告商品故障？")
                        .whenYes("商品部件无法按预期工作")
                        .whenNo("商品正常，问题与物流或账户有关")
                        .build()));

if (response.isRefused("defect")) {
    return ReviewResult.manual("模型拒绝判断");
}

YesNoAnswer defect = response.getYesNo("defect");
return defect.isYes(0.90)
        ? ReviewResult.autoRepair(defect.getProbability())
        : ReviewResult.manual("置信概率未达到自动处理阈值");
```

说明：示例 API 形状来自 2.1.0-RC2 官方文档；最终正文编写时应再次以对应版本 Javadoc 校对 import 与方法名。

## 适用场景与不适用场景

适合：

- 固定标签的工单分类、内容路由、风险等级、是否需要人工复核；
- 希望业务层明确持有阈值，而不是让模型自己决定是否执行；
- 需要统一观察与替换供应商实现的 Spring AI 项目。

不适合：

- 结果空间开放、需要生成解释文本或复杂对象；
- 法律、医疗、授信等高风险决定中完全自动代替确定性规则和人工审核；
- 没有真实标注样本，却打算直接采用示例阈值；
- 只需简单、稳定、可解释规则即可完成的判断。

## 正文必须强调的常见坑

1. 把 `0.9` 当成“90% 正确率”。它只是当前模型对当前问题给出的概率值。
2. 修改问题措辞或更换模型后沿用旧阈值。
3. 用 `isYes()` 的默认 `0.5` 直接驱动高风险副作用。
4. 忽略单个问题的拒答，直接取类型答案导致异常。
5. 一次发送整段对话或完整用户档案，增加噪声和隐私暴露。
6. 把决策调用当成本地判断，忽略网络延迟、限流、成本和超时。
7. 依赖 RC API，却没有锁定版本和升级回归测试。

## 参考资料清单

1. [Spring AI Decision Models](https://docs.spring.io/spring-ai/reference/2.1/api/decision.html)
2. [Spring AI DecisionModel Javadoc](https://docs.spring.io/spring-ai/docs/2.1.x/api/org/springframework/ai/decision/DecisionModel.html)
3. [Spring AI OpenAI Decision Models](https://docs.spring.io/spring-ai/reference/2.1/api/decision/openai-decision.html)
4. [Spring AI Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/2.1/api/retrieval-augmented-generation.html)
5. [Spring AI v2.1.0-RC2 Release](https://github.com/spring-projects/spring-ai/releases/tag/v2.1.0-RC2)
