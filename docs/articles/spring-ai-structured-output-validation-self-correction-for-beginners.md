---
title: Spring AI 结构化输出自纠错入门：JSON 不合格时，让模型带着错误重试
description: 面向 Java 与 Spring Boot 初学者，讲清 Spring AI 2.0 的 Schema 校验、自纠错重试、成本边界与工程落地方式。
date: 2026-10-27
tags:
  - Spring AI
  - Structured Output
  - JSON Schema
  - Java
  - AI 工程化
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L2-实战
articleType: practice
---

# Spring AI 结构化输出自纠错入门：JSON 不合格时，让模型带着错误重试

`.entity(OrderReview.class)` 能把模型回答转换成 Java 对象，但“能生成 Schema”不等于“每次回答都符合 Schema”。当模型漏字段、类型错误或在 JSON 外多写解释时，普通转换会直接失败。

Spring AI 2.0 提供了 `validateSchema()`：它在收到完整回答后执行 JSON Schema 校验；校验失败时，把具体错误追加到提示词，再让模型纠正。本文重点讲清这条响应侧可靠性链路，以及它为什么不能替代业务校验、幂等控制和成本治理。

> 版本说明：本文示例以 Spring AI `2.0.2` 的公开文档与 API 为依据。`2.0.2` 修复了 `StructuredOutputValidationAdvisor` 在工具调用场景重复请求的问题；使用更早的 2.0.x 版本前，应先核对发布说明并完成回归测试。

## 一、背景：反序列化失败只是最后一声报警

假设客服系统让模型输出订单风险判断：

```json
{
  "riskLevel": "HIGH",
  "reasons": ["收货地址短期内多次变化"],
  "manualReviewRequired": true
}
```

对应的 Java 类型如下：

```java
/**
 * 订单风险判断结果，用于承接模型生成的结构化数据。
 *
 * @param riskLevel 风险等级
 * @param reasons 风险原因列表
 * @param manualReviewRequired 是否需要人工复核
 */
public record OrderRiskResult(
        RiskLevel riskLevel,
        List<String> reasons,
        boolean manualReviewRequired
) {
}
```

模型可能返回合法 JSON，却仍不符合目标结构：

- 把 `reasons` 返回成一个字符串；
- 漏掉必填字段；
- 返回未知枚举值；
- 在 JSON 前后附加解释文字；
- 添加 Schema 不允许的字段。

如果只调用 `.entity()`，Spring AI 会根据 Java 类型生成格式说明并尝试转换，但模型并不因此获得强制约束。失败到达业务代码时，通常只剩一次解析异常，应用也失去了让模型根据具体错误改正的机会。

## 二、小白先理解三道不同的门

结构化输出的可靠性不是一个开关，而是三层职责：

| 层次 | 解决的问题 | Spring AI 中的典型能力 |
| --- | --- | --- |
| 请求侧约束 | 尽量让模型第一次就按结构回答 | `.entity()` 的格式说明、`useProviderStructuredOutput()` |
| 响应侧校验 | 判断实际回答是否符合 JSON Schema | `validateSchema()`、`StructuredOutputValidationAdvisor` |
| 业务规则校验 | 判断数据在当前业务中是否合理 | Bean Validation、领域服务、人工审批 |

例如 `riskLevel=LOW`、`manualReviewRequired=true` 在 JSON Schema 上可能完全合法，但是否矛盾取决于业务规则。Schema 只能验证结构，不能证明模型判断正确，更不能证明输入事实真实。

## 三、`validateSchema()` 到底做了什么

最小用法只需要在结构化输出参数中开启校验：

```java
OrderRiskResult result = chatClient.prompt()
        .user("分析订单 A10086 的风险，只依据已提供的订单事实")
        .call()
        .entity(OrderRiskResult.class, spec -> spec.validateSchema());
```

根据 Spring AI 官方文档，这会自动注册一个递归的 `StructuredOutputValidationAdvisor`。完整流程是：

```text
第一次模型回答
      ↓
按目标类型生成的 JSON Schema 校验
      ↓
通过 ─────────────→ 转换成 Java 对象
  │
  └─ 失败 → 把具体校验错误追加到提示词 → 再次调用模型
                                      ↓
                                再校验，直到成功或耗尽次数
```

这里不是盲目重试。同一个错误请求重新发送三次，模型可能仍然犯同样的错；自纠错重试会告诉模型“缺少哪个字段”或“哪个字段类型不对”，让下一次回答有明确修正目标。

官方当前说明的默认上限是最多 3 次重试，校验使用 JSON Schema Draft 2020-12。达到上限仍不合格时，异常会继续暴露，不应在业务层静默构造默认对象。

## 四、适用场景与不适用场景

### 适合使用

- 文档抽取、工单分类、内容标签等机器消费结果；
- 输出要进入数据库、消息队列或下游接口；
- 偶发格式错误可以通过再次生成纠正；
- 业务可以接受额外模型调用带来的延迟和费用；
- 最终调用是完整响应，而不是边生成边展示。

### 不适合直接依赖

- 聊天打字机效果等必须使用 `.stream()` 的场景；
- 支付、发货、删库等有副作用的工具调用流程；
- 超低延迟接口，不能接受最坏情况下多次模型调用；
- 要验证事实正确性、权限或跨字段业务规则；
- 输入本身不完整，重试多少次也无法补足真实事实。

官方文档明确说明：开启 `validateSchema()` 时不支持流式响应，因为 Advisor 必须拿到完整回答才能校验。若产品既要流式展示又要强类型结果，可以把“展示文本”和“生成机器契约”拆成两个明确阶段，而不是把文本分片边到达边反序列化。

## 五、Spring Boot 工程落地示例

下面用“工单分流”展示一条完整但不过度封装的主流程。

```java
/**
 * 工单分流结果，约束模型必须返回的机器可读字段。
 *
 * @param category 工单分类
 * @param priority 处理优先级
 * @param reason 分类理由
 */
public record TicketRoutingResult(
        TicketCategory category,
        TicketPriority priority,
        String reason
) {
}
```

```java
/**
 * 工单智能分流服务，负责生成并校验模型返回的结构化结果。
 *
 * <p>该服务只负责 AI 输出契约，不负责工单持久化、权限校验或最终派单。</p>
 */
@Service
public class TicketRoutingService {

    private final ChatClient chatClient;

    /**
     * 创建工单智能分流服务。
     *
     * @param chatClient Spring AI 对话客户端
     */
    public TicketRoutingService(ChatClient chatClient) {
        this.chatClient = chatClient;
    }

    /**
     * 根据工单正文生成结构化分流结果。
     *
     * @param ticketContent 已完成长度校验和敏感信息处理的工单正文
     * @return 通过 JSON Schema 校验的分流结果
     */
    public TicketRoutingResult route(String ticketContent) {
        // MAIN：请求侧使用提供商原生约束，响应侧继续执行 Schema 校验与自纠错。
        return chatClient.prompt()
                .system("你是工单分流助手，只能依据工单正文分类，不得虚构事实。")
                .user(ticketContent)
                .call()
                .entity(TicketRoutingResult.class, spec -> spec
                        .useProviderStructuredOutput()
                        .validateSchema());
    }
}
```

`useProviderStructuredOutput()` 与 `validateSchema()` 不是二选一：前者把 Schema 作为提供商 API 的请求侧约束，尽量减少坏结果；后者在响应侧发现残余问题并触发纠正。前提是当前模型和 Spring AI 适配器支持原生结构化输出；不同提供商支持的 JSON Schema 子集仍需按实际模型测试。

如果还要拿到累计 Token 用量和原始响应，可使用 `responseEntity()`：

```java
ResponseEntity<ChatResponse, TicketRoutingResult> result = chatClient.prompt()
        .user(ticketContent)
        .call()
        .responseEntity(TicketRoutingResult.class, spec -> spec.validateSchema());

TicketRoutingResult routingResult = result.entity();
long totalTokens = result.response()
        .getMetadata()
        .getUsage()
        .getTotalTokens();
```

官方文档说明，多次校验尝试的 Token 会累计到最终 `ChatResponse`。因此监控和计费不能只把这次业务请求当成“一次模型调用”。

## 六、什么时候需要自定义 Advisor

默认 3 次并不适合所有系统。低延迟接口可能只允许 1 次纠正，离线抽取任务则可能允许更多尝试。可以显式创建 Advisor：

```java
@Configuration
public class StructuredOutputConfiguration {

    /**
     * 创建工单结构化输出校验 Advisor。
     *
     * @return 限制为一次纠错重试的校验 Advisor
     */
    @Bean
    public StructuredOutputValidationAdvisor ticketValidationAdvisor() {
        return StructuredOutputValidationAdvisor.builder()
                .outputType(TicketRoutingResult.class)
                .maxRepeatAttempts(1)
                .build();
    }
}
```

显式注册的 Advisor 会替代自动注册的实例。`outputType` 与 `outputJsonSchema` 用于两种不同配置路径，官方文档要求二者互斥：要么由 Java 类型派生 Schema，要么传入预先定义的 Schema。

不要为了“更稳”机械地把次数调高。更合理的上限来自接口的总超时、单次调用 P95 时延、Token 预算和失败后的业务处理策略。

## 七、常见坑

### 1. 把 Schema 合法当成事实正确

`priority=HIGH` 的结构可以完全合法，分类结论却可能是错的。高风险业务仍需规则引擎、可信数据源或人工复核。

### 2. 让重试重复执行有副作用的工具

结构化输出校验可能重新调用模型。如果同一条链中包含创建订单、发送短信等工具，必须先完成幂等设计，并核对所用 Spring AI 版本的工具调用修复情况。纯分类、纯抽取场景更适合直接启用。

### 3. 只统计最终一次 Token

自纠错会增加输入与输出 Token、延迟和费用。应记录业务请求的总尝试次数、累计 Token、最终成功率与耗尽率，而不是只观察 HTTP 200。

### 4. 自定义 Converter 却没有提供 Schema

Spring AI 2.0 的自定义 `StructuredOutputConverter` 需要通过 `getJsonSchema()` 提供 Schema，才能参与原生结构约束和响应校验。若使用默认实现而没有可用 Schema，这两个可靠性开关可能不会产生预期效果。

### 5. 用兜底对象吞掉最终失败

耗尽重试意味着输出契约没有满足。返回一个字段齐全但内容虚假的默认对象，会把明显故障伪装成正常业务数据。应让异常进入明确的失败队列、人工复核或可观测告警。

## 八、实践建议

1. 先用小而稳定的 Java record，减少深层嵌套、复杂联合类型和递归结构。
2. 同时测试正常样本、缺字段、错类型、额外文字和未知枚举等失败样本。
3. 把校验重试纳入接口总超时和 Token 预算，不单独无限放大重试次数。
4. 对结构校验通过后的对象继续执行 Bean Validation 与领域规则校验。
5. 有副作用的工具调用必须具备幂等键，不能假设自纠错只会重写文本。
6. 升级 Spring AI 或模型供应商版本后，重新跑结构化输出契约测试。

## 九、总结

`validateSchema()` 解决的不是“如何把 JSON 转成 Java”，而是“模型第一次没有遵守契约时，如何把具体错误反馈给它并有限次纠正”。它最适合机器消费、完整响应、允许有限重试的结构化输出场景。

一条可靠链路应该是：请求侧尽量约束，响应侧严格校验，失败有限次纠正，成功后继续做业务校验，耗尽后明确失败。不要把 Schema 校验当成事实验证，也不要用无限重试或默认对象掩盖问题。

## 参考资料

- [Spring AI：Structured Output](https://docs.spring.io/spring-ai/reference/api/structured-output.html)
- [Spring AI：Schema Validation & Self-Correction](https://docs.spring.io/spring-ai/reference/api/structured-output/validation.html)
- [Spring AI：Provider-Native Structured Output](https://docs.spring.io/spring-ai/reference/api/structured-output/native.html)
- [Spring AI：Output Converters](https://docs.spring.io/spring-ai/reference/api/structured-output/converters.html)
- [Spring AI 2.0.2 Release Notes](https://github.com/spring-projects/spring-ai/releases/tag/v2.0.2)
