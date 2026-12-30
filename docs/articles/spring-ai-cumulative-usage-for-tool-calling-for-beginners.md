---
title: Spring AI 多步调用成本计量入门：别只记录 Agent 最后一次模型请求
description: 面向 Java 与 Spring Boot 初学者，讲清工具调用循环的累计 Token、缓存 Token、原生 Usage 边界与成本落库方式。
date: 2026-10-29
tags:
  - Spring AI
  - Tool Calling
  - Token
  - 成本治理
  - Java
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L2-实战
articleType: practice
---

# Spring AI 多步调用成本计量入门：别只记录 Agent 最后一次模型请求

一个带工具调用的 Agent，看起来只回答了一次，背后却可能请求模型多次。如果系统只记录最终 `ChatResponse` 对应的“最后一步成本”，账单、租户配额和性能分析都会被低估。

Spring AI 2.1 文档明确说明：经过工具调用循环等多步流程后，最终响应的标准 `Usage` 是各次模型调用的累计值。本文从 Java 工程视角解释这套语义，并给出可落库、可监控、不会误导业务的实现方式。

> 版本说明：截至本文写作时，Spring AI 最新稳定版为 2.0.2，2.1.0-RC1 仍是预发布版本。本文涉及的累计 Usage 与统一缓存指标以 2.1 官方文档为准，正式版前 API 仍可能调整，生产升级前应再次核对发布说明。

## 一、背景：一次业务请求不等于一次模型调用

用户问：

> 查询订单 A100 的物流状态，并告诉我是否已经超时。

典型工具调用流程是：

1. 第一次请求模型，模型决定调用 `queryLogistics`；
2. Java 方法查询物流系统，把结果交还模型；
3. 第二次请求模型，模型结合工具结果生成最终答复。

如果模型还需要补查承诺送达时间，就会继续循环。对用户而言仍是一条请求，对模型供应商而言却是多次计费调用。

因此必须分清三个口径：

| 口径 | 含义 | 适合解决的问题 |
| --- | --- | --- |
| 单次模型调用 Usage | 某一次 HTTP 模型请求的输入、输出用量 | 调试某一步为什么昂贵 |
| 一次 Agent 交换的累计 Usage | 从用户输入到最终答复的多次模型调用总量 | 计费、配额、接口成本统计 |
| 业务任务累计 Usage | 一个长任务跨多轮、重试、异步恢复后的总量 | 项目预算、租户月度账单 |

Spring AI 的最终 `ChatResponse.getMetadata().getUsage()` 能帮助处理第二层，但第三层仍需业务系统按 `taskId` 或 `runId` 自己汇总。

## 二、小白先理解 `Usage` 中的几个数字

不同供应商对字段命名和缓存能力的支持并不完全相同。Spring AI 用统一接口提供常见指标：

- `promptTokens`：发送给模型的输入 Token；
- `completionTokens`：模型生成的输出 Token；
- `totalTokens`：本次统计口径下的总 Token；
- `cacheReadInputTokens`：从供应商提示缓存中读取的输入 Token；
- `cacheWriteInputTokens`：写入供应商提示缓存的输入 Token；
- `nativeUsage`：供应商特有的原始用量对象。

这里有两个重要边界。

第一，**缺失不等于零**。供应商或模型没有返回某项指标时，不应把“未知”伪装成“没有消耗”。业务表可以允许对应字段为空，并额外记录 `usageAvailable`。

第二，**Token 不是金额**。同样的 Token 数量，在不同模型、输入输出方向、缓存命中状态和服务等级下，价格可能不同。金额应由“实际 Usage + 当时生效的价格快照”计算，而不是把一个固定单价写死在代码里。

## 三、累计 Usage 为什么容易被误读

Spring AI 2.1 官方文档说明，多步流程的最终标准 `Usage` 会累计每次模型调用的用量。也就是说，工具循环执行两次模型请求后：

```java
ChatResponse response = chatClient.prompt()
        .user("查询订单 A100 的物流状态，并判断是否超时")
        .tools(new LogisticsTools())
        .call()
        .chatResponse();

Usage usage = response.getMetadata().getUsage();
int totalTokens = usage.getTotalTokens();
```

这里的 `totalTokens` 表示整次工具调用交换的累计值，而不是只表示最终生成答案那一次模型请求。

框架内部通过 `UsageCalculator` 合并标准 Token 数量，也会累计统一的缓存读取、缓存写入指标。这对业务计量很方便，但也带来一个常见错误：

```java
// 错误示意：每个中间步骤都落库，最后又把累计值落库，会重复计费。
saveUsage(firstModelCallUsage);
saveUsage(finalAccumulatedUsage);
```

如果已经记录每一步，就不能再把最终累计值当作一条新的增量。反过来，如果只需要业务请求总成本，直接记录最终累计值即可，不必重新相加。

## 四、适用场景与不适用场景

### 适用场景

- 一个 `ChatClient` 调用内部自动完成多轮工具调用；
- 需要按接口、用户、租户或 Agent 运行统计总 Token；
- 需要为配额扣减、成本告警和模型路由提供统一数据；
- 需要区分普通输入 Token 与缓存读写 Token。

### 不适用场景

- 需要定位每一步 Prompt 到底膨胀了多少：应采集单次模型调用级别的数据；
- 工具循环由应用手工驱动且跨进程恢复：应把每次调用作为事件持久化，再按 `runId` 汇总；
- 需要供应商特有的详细用量字段：聚合后的 `nativeUsage` 可能不可用；
- 需要精确财务结算：还必须保存模型版本、价格生效时间、币种和计价规则。

## 五、Spring Boot 工程落地

### 1. 定义清晰的业务计量对象

不要直接把框架对象序列化进业务表。框架升级、供应商切换后，字段结构可能变化。更稳妥的做法是定义自己的稳定契约：

```java
/**
 * 一次 AI 业务交换的累计用量快照。
 *
 * <p>该对象只保存跨供应商可比较的标准字段，不把供应商原生对象直接持久化。</p>
 *
 * @param runId Agent 运行标识，用于关联业务请求与后续审计
 * @param model 模型标识，用于匹配价格快照
 * @param promptTokens 累计输入 Token
 * @param completionTokens 累计输出 Token
 * @param totalTokens 累计总 Token
 * @param cacheReadInputTokens 累计缓存读取输入 Token
 * @param cacheWriteInputTokens 累计缓存写入输入 Token
 * @param usageAvailable 供应商是否返回了可用的标准 Usage
 */
public record AiUsageSnapshot(
        String runId,
        String model,
        Long promptTokens,
        Long completionTokens,
        Long totalTokens,
        Long cacheReadInputTokens,
        Long cacheWriteInputTokens,
        boolean usageAvailable) {
}
```

这里使用可空的 `Long`，是为了保留“未知”与“真实为 0”的区别。是否允许为空应根据当前供应商的真实返回契约确定，不应静默补零。

### 2. 在交换完成后记录累计值

```java
/**
 * 执行带物流工具的问答，并记录整次交换的累计模型用量。
 *
 * @param runId 本次 Agent 运行标识
 * @param question 用户问题
 * @return 模型最终答复
 */
public String answerWithLogisticsTool(String runId, String question) {
    ChatResponse response = chatClient.prompt()
            .user(question)
            .tools(logisticsTools)
            .call()
            .chatResponse();

    Usage usage = response.getMetadata().getUsage();

    // MAIN 最终响应中的标准 Usage 已覆盖本次自动工具循环的多次模型调用，不再重复累加中间值。
    AiUsageSnapshot snapshot = new AiUsageSnapshot(
            runId,
            response.getMetadata().getModel(),
            (long) usage.getPromptTokens(),
            (long) usage.getCompletionTokens(),
            (long) usage.getTotalTokens(),
            usage.getCacheReadInputTokens(),
            usage.getCacheWriteInputTokens(),
            true);
    aiUsageRepository.save(snapshot);

    return response.getResult().getOutput().getText();
}
```

示例突出累计语义，省略了项目实体映射和事务实现。实际编码前应以项目锁定的 Spring AI 版本核对 `Usage` 与响应元数据的具体返回类型。

### 3. 金额计算必须绑定价格快照

建议把价格配置设计为带生效时间的业务数据：

```text
model_price_snapshot
├── provider
├── model
├── effective_from
├── input_price
├── output_price
├── cache_read_price
├── cache_write_price
├── currency
└── price_unit
```

计算时使用调用发生时的快照，而不是当前最新价格：

```text
本次金额 = 输入 Token × 输入单价
         + 输出 Token × 输出单价
         + 缓存读取 Token × 缓存读取单价
         + 缓存写入 Token × 缓存写入单价
```

具体供应商可能采用不同规则，甚至不提供缓存写入计费项。价格和能力都可能变化，应以供应商当期官方价格页为准；本文不写死任何价格数字。

## 六、为什么聚合后 `nativeUsage` 可能为空

标准 Token 数量可以相加，供应商原生对象却未必能安全合并。原生对象可能包含：

- 某次请求的模态细分；
- 某个响应独有的缓存详情；
- 服务等级、推理 Token 或供应商扩展字段；
- 只对单次请求有意义的标识。

Spring AI 2.1 文档因此规定：一旦多个模型响应被聚合，`getNativeUsage()` 返回 `null`；只有单次调用时才保留原生对象。

这不是数据丢失 Bug，而是框架避免伪造“可合并语义”。如果业务确实需要每一步原生数据，应在单次 `ChatModel` 调用层采集，并按运行事件保存：

```text
ai_model_call_usage
├── run_id
├── step_no
├── provider
├── model
├── standard_usage
├── native_usage_json
└── occurred_at
```

原生 JSON 可能随供应商变更，只适合审计或诊断，不宜成为跨模型报表的唯一数据源。

## 七、监控与告警应该看什么

至少建立以下指标：

| 指标 | 作用 |
| --- | --- |
| 每次业务交换累计 Token | 发现 Agent 循环或上下文突然膨胀 |
| 模型调用次数 | 区分“单次很贵”与“循环太多” |
| 缓存读取比例 | 判断稳定前缀是否真正复用 |
| 每个工具后的新增输入 Token | 发现工具结果过大 |
| 按租户累计金额 | 配额、预算与成本归属 |
| Usage 缺失率 | 识别供应商或 SDK 元数据异常 |

告警不要只看 `totalTokens`。例如工具返回一份巨大 JSON，下一次模型请求的输入会暴涨；此时应缩减工具结果契约，而不是简单降低输出上限。

## 八、常见坑

### 1. 把最终累计值当成最后一步增量

结果是多步流程成本被重复累加。必须在字段和事件名称中写清 `cumulative` 或 `delta`。

### 2. 只在 Controller 成功返回时记账

模型已产生 Token 后，工具可能超时或最终回答可能失败。只记录成功请求会系统性低估失败成本。应在模型调用观测层记录每一步，在业务结束时再形成成功或失败的运行汇总。

### 3. 用 Token 数直接比较不同模型成本

不同模型的输入、输出、缓存和服务等级单价不同。Token 是用量，不是统一货币。

### 4. 把缺失值补成 0

“供应商未返回”与“实际没有消耗”含义不同。补零会让报表看似完整，实际掩盖采集问题。

### 5. 依赖聚合后的 `nativeUsage`

多步聚合后它可能为 `null`。跨供应商报表应使用标准字段，供应商专项诊断应采集单步原生 Usage。

### 6. 忘记重试与自纠错同样会产生用量

结构化输出重试、限流后的重新请求、人工恢复和模型降级链都可能增加调用。业务任务总账必须以稳定的 `runId` 串起这些事件。

## 九、实践建议

1. 先决定需要“最终累计值”还是“逐步明细”，不要混用两种口径；
2. 为计量记录绑定 `runId`、租户、模型和价格快照版本；
3. 将未知 Usage 保持为未知，并监控缺失率；
4. 对工具输出设置明确的数据契约与体积预算；
5. 同时记录调用次数、Token、耗时和业务完成状态；
6. Spring AI 2.1 正式发布前，使用 RC 能力的项目要锁定版本并准备升级回归测试。

## 十、总结

Agent 成本治理最容易犯的错误，是把“一次用户请求”想象成“一次模型请求”。工具调用、重试和自纠错都会让模型调用次数增加。

Spring AI 2.1 提供的累计 `Usage` 能直接表达一次多步交换的标准总量，并统一累计缓存 Token；但业务仍需负责跨轮次汇总、价格快照、失败成本和租户归属。记住两个边界：**最终标准 Usage 可以累计，供应商原生 Usage 不一定能合并；Token 可以衡量用量，但不能脱离价格版本直接代表金额。**

## 参考资料

- [Spring AI 2.1：Using Chat/Embedding Response Usage](https://docs.spring.io/spring-ai/reference/2.1/api/usage-handling.html)
- [Spring AI 2.1：Tool Calling](https://docs.spring.io/spring-ai/reference/2.1/api/tools.html)
- [Spring AI 2.1：Getting Started](https://docs.spring.io/spring-ai/reference/2.1/getting-started.html)
- [Spring AI 官方 Releases](https://github.com/spring-projects/spring-ai/releases)
