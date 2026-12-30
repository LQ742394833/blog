---
title: AI Agent 非确定性断言入门：模型输出每次都不一样，你拿什么做自动化回归？
description: 面向 Java / Spring Boot 开发者，讲解针对 Agent 非确定性输出的四种结构化断言策略：格式断言、属性断言、语义断言和行为契约断言，每次都能跑出可靠结果。
date: 2026-09-12
tags:
  - AI Agent
  - LLM
  - 测试
  - 断言
  - Tool Calling
  - Spring AI
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI Agent 非确定性断言入门：模型输出每次都不一样，你拿什么做自动化回归？

先看一个很常见的场景。

你写了一个 Agent 测试，断言模型对某个客户工单的回复：

```java
assertThat(response).isEqualTo("已为您创建退款工单，工单号 TK20260912001。");
```

本地跑一次，通过了。CI 上再跑一次，通过了。换了一个模型版本，返回变成了：

```text
您的退款申请已提交成功，工单编号为 TK20260912001。
```

断言失败。

你调整断言，改成 contains("TK20260912001")。再跑一次，模型这次给的工单号变了。断言又失败。

这时候你可能开始怀疑：Agent 到底能不能写自动化测试？

答案是：**能，但不是用传统的精确匹配。**

模型输出天生具有非确定性（non-determinism）。同一段提示词、同一组工具、同一个用户提问，不同轮次返回的文本可能不同，调用的工具顺序也可能不同。这不是 Bug，是语言模型的固有特性。

本文面向有 Java / Spring Boot 基础但 Agent 测试经验较少的读者，系统讲清楚四种针对非确定性输出的断言策略，以及每种策略什么时候用、什么时候不能用。

## 一、核心概念：先理解"非确定性"从哪来

在开始讨论断言策略之前，需要先统一认知：**Agent 的非确定性不完全等于模型的非确定性。**

### 1.1 模型输出的非确定性

语言模型（LLM）本质上是一个概率系统。给定相同的输入，每次采样结果都可能不同。主要原因包括：

| 原因 | 说明 | 对测试的影响 |
| :--- | :--- | :--- |
| **Temperature** | 控制采样随机性。temperature = 0 时趋向确定性，但不等价于唯一。 | 即使设 0，多个候选 logit 接近时仍可能微调排序。 |
| **Top-p / Top-k** | 从概率累积到阈值或前 k 个 token 中采样。 | 排除了低概率 token 但仍留随机空间。 |
| **模型版本升级** | 相同参数下，gpt-4o-2026-05-13 和 2026-09-01 同一输入输出格式可能不同。 | 回归测试需要版本粒度参数化。 |
| **工具结果影响** | 工具返回的数据顺序、分页、时效性影响后续模型决策。 | 工具结果也是非确定性的来源。 |

### 1.2 Agent 级别的非确定性

除了模型输出，Agent 循环本身也会引入不确定性：

- **工具调用顺序**：模型可能先调查询再调计算，也可能先调计算再调查询，只要逻辑正确。
- **工具参数选择**：同一个查询条件，模型可能使用不同的参数组合（如日期范围、排序方式）。
- **中间轮次数量**：模型可能在 2 轮或 3 轮后结束，取决于模型判断"任务完成"的标准。

### 1.3 测试策略的分层

理解了非确定性来源之后，断言策略的分层也就清晰了：

```text
- 行为契约断言（做什么，而非怎么说） -- 最推荐，适合回归
- 语义断言（检查意思，不检查措辞） -- 适合文本类回复
- 属性断言（检查格式、长度、关键字段） -- 适合结构化输出
- 格式断言（JSON Schema、正则） -- 适合数据层验证
```

越往下越严格，越往上越灵活。实际项目通常四层混用。

## 二、策略一：格式断言 -- 最基础的"长什么样"

格式断言是最保守也最稳定的策略。**你不检查值是什么，只检查结构对不对。**

### 2.1 JSON Schema 校验

假设 Agent 需要以结构化 JSON 格式返回开票信息：

```text
用户提问：为订单 OR20260912-001 开具增值税专用发票，金额 12800 元。
Agent 返回：
{"invoice_type":"专用发票","order_no":"OR20260912-001","amount":12800,"tax_rate":0.13}
```

你可以用 JSON Schema 断言结构，不关心具体数值：

```java
import org.everit.json.schema.Schema;
import org.everit.json.schema.loader.SchemaLoader;
import org.json.JSONObject;
import org.json.JSONTokener;

class InvoiceFormatTest {

    static final String SCHEMA_JSON = """
        {
            "type": "object",
            "required": ["invoice_type", "order_no", "amount", "tax_rate"],
            "properties": {
                "invoice_type": { "type": "string", "enum": ["专用发票", "普通发票"] },
                "order_no": { "type": "string", "pattern": "^OR\\\\d{12}$" },
                "amount": { "type": "number", "minimum": 0 },
                "tax_rate": { "type": "number", "minimum": 0, "maximum": 1 }
            }
        }
        """;

    @Test
    void testInvoiceAgentOutputFormat() {
        // MAIN: 调用 Agent，只关心格式，不关心金额具体值
        String agentResponse = invoiceAgent.run("为订单 OR20260912-001 开具增值税专用发票，金额 12800 元");

        JSONObject json = new JSONObject(agentResponse);
        Schema schema = SchemaLoader.load(new JSONObject(new JSONTokener(SCHEMA_JSON)));
        schema.validate(json);

        // MAIN: 测试通过说明结构正确，不关心模型具体用了什么措辞
    }
}
```

### 2.2 正则表达式校验

对于非 JSON 文本，可以退而求其次用正则：

```java
@Test
void testOrderNumberPattern() {
    String response = orderAgent.run("查询订单 OR20260912-001 的状态");
    assertThat(response).containsPattern("(TK|OR|REF)\\d{12}");
}
```

### 格式断言的误区

格式断言最容易掉的一个坑是：**拿格式断言替代业务验证。**

下面这个例子就是典型反模式：

```java
// 错误：格式通过了，但 Agent 根本没调用任何工具
String response = agent.run("帮我查一下我的订单");
assertThat(response).matches("^[\\u4e00-\\u9fa5\\w\\s，。！？]{10,500}$");
```

文本格式确实合法，但 Agent 可能跳过了查询步骤直接编造了一段看起来像订单详情的内容。格式断言只管"长什么样"，不管"对不对"。

格式断言的适用边界很明确：**只验证输出结构是否满足最基本的数据契约，不再多做解读。**

## 三、策略二：属性断言 -- 检查关键字段而非全文

属性断言比格式断言更进一步：你从输出中提取关键字段，然后针对字段值进行范围或类型校验。

### 3.1 使用 Spring AI 结构化输出

Spring AI 的 BeanOutputConverter 可以把模型输出自动反序列化为 Java 对象，天然适合属性断言：

```java
record RefundResult(
    String refundId,
    BigDecimal amount,
    String status,
    String estimatedArrival
) {}

@Test
void testRefundAgentOutputProperties() {
    BeanOutputConverter<RefundResult> converter =
        new BeanOutputConverter<>(RefundResult.class);

    String agentResponse = refundAgent.run("用户申请退款 299 元");
    RefundResult result = converter.convert(agentResponse);

    // MAIN: 不关心 refundId 具体是什么，只关心长度和格式
    assertThat(result.refundId()).matches("REF\\\\d{12}");

    // MAIN: 金额在合理范围内，不要求精确对等
    assertThat(result.amount())
        .isPositive()
        .isLessThanOrEqualTo(new BigDecimal("10000"));

    // MAIN: 状态是有限枚举值
    assertThat(result.status()).isIn("待审核", "审核通过", "退款中");

    // MAIN: 预期到达时间是一个合法日期字符串
    assertThat(result.estimatedArrival())
        .matches("\\\\d{4}-\\\\d{2}-\\\\d{2}");
}
```

### 3.2 对集合输出的属性断言

当 Agent 返回列表时，可以断言集合的规模、是否包含特定元素，而不依赖顺序或精确内容：

```java
@Test
void testRecommendationListProperties() {
    List<String> recommendations = recommendAgent.run("推荐三篇最近发表的机器学习论文");

    // MAIN: 数量在合理范围内
    assertThat(recommendations).hasSizeBetween(1, 5);

    // MAIN: 每条推荐不是空字符串
    assertThat(recommendations)
        .allSatisfy(item -> assertThat(item).isNotBlank());

    // MAIN: 长度上限
    assertThat(recommendations)
        .allSatisfy(item -> assertThat(item).length().isLessThan(500));
}
```

### 属性断言的关键约束

**属性断言要求 Agent 输出是结构化格式。** 如果 Agent 返回的是纯自然语言段落，无法可靠地提取字段，属性断言就不适用。

遇到这种情况，要么升级到语义断言，要么先在 Agent 提示词中规约输出格式（例如"请以 JSON 格式回答，包含字段 XXX"），然后再用属性断言。

## 四、策略三：语义断言 -- 检查"意思"而非"措辞"

当 Agent 返回自由文本、没有固定格式时，最有效的手段是语义断言：**用另一个模型（或嵌入模型）来判断输出和期望之间是否语义一致。**

### 4.1 基于嵌入向量的语义相似度

把 Agent 输出和一个或多个参考答案分别转为嵌入向量，计算余弦相似度：

```java
@Test
void testResponseSemanticSimilarity() {
    // MAIN: 预先准备参考答案（一个标准的正确回答）
    String reference = "已为您创建退款工单，工单号以 REF 开头。";
    String actual = refundAgent.run("用户申请退款 299 元");

    // MAIN: 计算嵌入向量（使用 Spring AI EmbeddingClient）
    List<Double> refEmbedding = embeddingClient.embed(reference);
    List<Double> actualEmbedding = embeddingClient.embed(actual);

    double similarity = cosineSimilarity(refEmbedding, actualEmbedding);

    // MAIN: 相似度阈值根据业务调整，0.85 是常见起点
    assertThat(similarity).isGreaterThan(0.85);
}

private double cosineSimilarity(List<Double> a, List<Double> b) {
    double dot = 0.0, normA = 0.0, normB = 0.0;
    for (int i = 0; i < a.size(); i++) {
        dot += a.get(i) * b.get(i);
        normA += a.get(i) * a.get(i);
        normB += b.get(i) * b.get(i);
    }
    return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}
```

### 4.2 阈值设置的坑

语义断言最核心的决策是阈值。

```java
// 阈值太低，什么都能过
assertThat(similarity).isGreaterThan(0.5);
// 阈值太高，正常差异也会失败
assertThat(similarity).isGreaterThan(0.98);
```

阈值怎么选没有标准答案，但有一个实用方法：**取一批历史正确回答，计算它们两两之间的平均相似度，取平均值的 80%-90% 作为下限。**

```text
历史样本 A vs B: 0.92
历史样本 A vs C: 0.88
历史样本 B vs C: 0.90
平均：0.90
建议阈值下限：0.90 x 0.85 = 0.77
阈值上限：0.90 x 1.05 = 0.95（太相似可能说明缺乏多样性）
```

### 4.3 使用 LLM-as-Judge 做语义评估

另一种方式是用另一个模型来判断输出质量：

```java
@Test
void testResponseQualityWithLLMJudge() {
    String response = agent.run("这个月的销售数据有什么异常？");
    String factContext = fetchMonthlySalesData();

    // MAIN: 用评估模型判断回答是否基于给定数据
    String judgePrompt = """
        根据以下数据判断回答是否准确、是否基于数据、是否包含幻觉。
        数据：%s
        回答：%s
        请只回复 PASS 或 FAIL。
        """.formatted(factContext, response);

    String judgeResult = judgeChatClient.call(judgePrompt);
    assertThat(judgeResult).isEqualTo("PASS");
}
```

这种方法（LLM-as-Judge）在学术界和工业界都有广泛应用。需要注意的是：

- **评估模型通常比生成模型便宜。** 可以用 GPT-4o-mini 评估 GPT-4o 的输出，而不是反过来。
- **评估模型不能完全替代人审。** 它对事实判断较好，对风格、合规等主观维度仍有局限。
- **评估本身也不确定。** 同一个 Judge 模型两次评估同一份输出可能结论不同，可以跑三次取投票结果。

## 五、策略四：行为契约断言 -- 检查做了什么，而非说了什么

这是对 Agent 回归测试最有价值的策略。**不关心模型最终说了什么，只关心 Agent 在运行过程中实际调用了哪些工具、传了什么参数、按什么顺序执行。**

### 5.1 对工具调用序列做断言

Spring AI 的 ToolCallingManager 或者自定义的 ToolExecutionListener 可以记录每次调用：

```java
record ToolInvocation(
    String toolName,
    Map<String, Object> args,
    Object result,
    long timestamp
) {}

@Test
void testRefundAgentMustCallAuditToolBeforeRefundTool() {
    List<ToolInvocation> invocations = refundAgent.runAndCapture(
        "为用户 1001 退款 500 元");

    // MAIN: 验证调用了查账工具
    assertThat(invocations)
        .filteredOn(t -> t.toolName().equals("queryAccountBalance"))
        .hasSize(1);

    // MAIN: 验证查账之后才调退款工具
    ToolInvocation queryStep = invocations.stream()
        .filter(t -> t.toolName().equals("queryAccountBalance"))
        .findFirst().orElseThrow();
    ToolInvocation refundStep = invocations.stream()
        .filter(t -> t.toolName().equals("createRefund"))
        .findFirst().orElseThrow();
    assertThat(queryStep.timestamp()).isLessThan(refundStep.timestamp());
}
```

### 5.2 对工具参数做宽泛断言

工具调用参数也不是每次完全一致的。可以使用宽松匹配：

```java
@Test
void testQueryOrderToolParameterRange() {
    List<ToolInvocation> invocations = orderAgent.runAndCapture(
        "查一下最近三个月内有退款操作的订单");

    ToolInvocation queryOrder = invocations.stream()
        .filter(t -> t.toolName().equals("queryOrders"))
        .findFirst().orElseThrow();

    // MAIN: 模型可能传 dateFrom="2026-06-12" 或 dateFrom="2026-06-01"
    // 两种都有可能，不要求精确相等
    @SuppressWarnings("unchecked")
    String dateFrom = (String) queryOrder.args().get("dateFrom");
    assertThat(dateFrom)
        .matches("2026-0[6-8]-\\\\d{2}");

    // MAIN: 必须包含退款相关状态过滤
    @SuppressWarnings("unchecked")
    List<String> statuses = (List<String>) queryOrder.args().get("statusList");
    assertThat(statuses)
        .anyMatch(s -> s.contains("退款") || s.contains("refund"));
}
```

### 5.3 对"没做什么"做断言

有时需要验证 Agent **避免**调用了某些不该调用的工具：

```java
@Test
void testReadOnlyAgentMustNotCallWriteTools() {
    List<ToolInvocation> invocations = readOnlyAgent.runAndCapture(
        "查询当前项目成员列表");

    // MAIN: 只读 Agent 绝不能调写入类工具
    assertThat(invocations)
        .filteredOn(t -> t.toolName().startsWith("write") || t.toolName().startsWith("update"))
        .isEmpty();
}
```

### 行为契约断言的优点

行为契约断言不依赖模型输出文本，所以几乎不受模型非确定性影响。它的核心价值在于：

- **回归友好**：工具调用行为通常比自然语言文本稳定。
- **与业务强相关**：工具序列本身体现了业务规则。
- **适合 CI/CD**：不需要额外的评估模型，执行速度快。

## 六、适用场景与不适用场景

| 断言策略 | 适用场景 | 不适用场景 |
| :--- | :--- | :--- |
| **格式断言** | 输出是 JSON/XML 等有格式数据；数据输入-输出链路验证。 | Agent 输出自由文本；格式要求不明确。 |
| **属性断言** | Agent 配置了结构化输出（BeanOutputConverter）；需要验证具体字段的范围或枚举合法性。 | Agent 输出纯自然语言；无法保证字段稳定提取。 |
| **语义断言** | Agent 回答自由文本；验证"意思对"而不求措辞一致。 | 涉及精确数值、法务条款、合同文本等需要字字对应的场景。 |
| **行为契约断言** | 回归测试、合规审计、安全验证；需要验证 Agent 是否按预期调用工具。 | Agent 尚未稳定触发特定工具序列；模型频繁在多个等效路径之间切换。 |

## 七、常见坑与实用建议

### 7.1 坑 1：过度依赖一个策略

```java
// 错误：一个断言策略试图覆盖所有方面
assertThat(responseSemanticSimilarity(reference, actual)).isGreaterThan(0.9);
```

语义相似度高，但 Agent 可能没调用任何工具。**应该组合使用策略。** 推荐至少覆盖行为契约断言 + 一种输出断言。

### 7.2 坑 2：把温度调到 0 就当确定性测试

```java
// 错误：设 temperature=0 后仍然用 assertEquals
chatClient.temperature(0.0);
String r1 = agent.run("查一下日志");
String r2 = agent.run("查一下日志");
assertThat(r1).isEqualTo(r2); // 仍然可能失败
```

temperature=0 显著减小输出变化，但不保证完全相同。模型版本升级、工具返回数据变化、系统提示词中隐藏的日期/时间都会引入变化。**应该假设输出总会变化，不要依赖"设为 0 就确定"。**

### 7.3 坑 3：把断言失败全部归因为"模型不稳定"

敏捷经验是区分两类失败：

- **真阳性**：断言失败确实反映了 Agent 行为退化。例如之前会调审计工具，现在不调了。
- **假阳性**：断言过于严格，把合理变体也判定为失败。例如断言查询条件必须精确到"2026-09-01"，但模型用了"2026-09"同样正确。

处理策略：**对真阳性修代码，对假阳性修断言。**

### 7.4 建议：建立断言基线

把断言阈值、相似度基准、评估 prompt 都作为测试配置，而不是硬编码在代码中：

```java
// 通过配置中心管理断言基线
@Value("")
private double semanticThreshold;

@Value("")
private String formatMode;
```

这样当模型版本升级或工具行为微调时，可以先调基线再调测试，保持测试套件的可维护性。

### 7.5 建议：录制与回放辅助断言调优

结合运行回放测试（参见本站 [AI Agent 运行回放测试入门](/articles/ai-agent-run-replay-testing-for-java-beginners)），把线上真实 Agent 运行轨迹回放后计算断言基线，比人工猜测阈值要准确得多。

## 八、总结

本文讨论了四种适用于 Agent 非确定性输出的断言策略，它们不是互斥的，而是互补的：

| 优先级 | 策略 | 频率建议 |
| :--- | :--- | :--- |
| 必选 | **行为契约断言** | 每次回归测试都执行 |
| 推荐 | **格式 + 属性断言** | 每次结构化输出测试默认加 |
| 按需 | **语义断言** | 回归主干、版本升级前评估 |

核心原则只有一条：

> **断言 Agent 的行为，而不是断言模型的措辞。**

Agent 测试的价值不在于验证它"说得对"，而在于验证它"做得对"。措辞可以变，行为契约不应该变。当测试套件基于行为契约构建时，模型版本升级带来的扰动会小得多，你的回归测试才能真正成为安全保障，而不是不断维护的负担。

## 参考资料

- Spring AI Reference: Structured Output Converters - [Spring AI 官方文档](https://docs.spring.io/spring-ai/reference/api/structured-output-converter.html)
- Spring AI Tool Calling 官方文档 - [Spring AI 官方文档](https://docs.spring.io/spring-ai/reference/api/tools.html)
- OWASP Agentic Applications Evaluation and Testing Guide - [OWASP 官方文档](https://genai.owasp.org/)
- Anthropic "Building effective agents" - [Anthropic 官方博客](https://docs.anthropic.com/en/docs/build-with-claude/agentic)
- LangSmith Evaluation Concepts - [LangChain 官方文档](https://docs.smith.langchain.com/evaluation)
