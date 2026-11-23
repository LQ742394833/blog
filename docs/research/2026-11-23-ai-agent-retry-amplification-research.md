# AI Agent 重试放大治理研究笔记

## 研究目标

为《AI Agent 重试放大治理入门：模型、工作流和工具都重试，故障会被放大多少倍》提供可靠依据。文章面向有 Java / Spring Boot 基础、刚接触 Agent 工程的读者，重点回答：一次 Agent Run 为什么会在模型客户端、Agent 循环、工具客户端和下游 SDK 之间形成乘法重试，以及怎样用“单一重试责任层 + 运行级重试预算”收口。

## 与现有文章的边界

- 不重复“Spring AI 调用限流与重试”：后者主要讨论一次模型 API 调用的限流响应与退避。
- 不重复“AI Agent 工具幂等键”：幂等解决重复执行副作用，不能限制重复请求消耗的线程、连接、Token 和下游容量。
- 不重复“AI Agent 工具熔断”：熔断根据一段时间内的失败状态阻止调用；本文关注一次 Run 内多个重试层叠加，以及每次 Run 能消耗多少额外尝试。
- 不重复“AI Agent 运行时预算治理”：本文只聚焦重试这一类放大行为，并给出尝试次数的可计算边界。

## 官方事实

### 1. Spring AI 的工具调用本身是多轮循环

Spring AI 2.0 当前文档将工具调用循环放在 `ChatClient` 的 `ToolCallingAdvisor` 中：模型返回工具请求，应用执行工具，将结果追加到会话，再次调用模型，直到模型不再请求工具。一次用户请求因此天然可能包含多次模型调用和多次工具调用。

来源：[Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)

可用于文章的准确表述：

- 模型只是提出工具调用请求，应用负责真正执行工具。
- 每轮“模型 -> 工具 -> 模型”都会新增远程调用机会；重试次数应按整个 Run 汇总，而不能只看最后一轮。
- 当前文档属于 Spring AI 2.x；若项目仍使用 1.x，需要按对应版本文档核对工具循环位置，不能直接照搬 2.x API。

### 2. Spring AI 的模型重试配置因集成方式而异

Spring AI 2.1 的 Retry 文档明确说明：部分模型集成使用 Spring AI 的 `RetryTemplate`，另一些使用供应商 SDK 自带的重试。OpenAI 集成使用 OpenAI Java SDK 的重试支持，通过 `spring.ai.openai.max-retries` 或模型级属性设置；Anthropic、Amazon Bedrock 等也各有自己的机制。也就是说，不能看到 `spring.ai.retry.*` 就假定它统一控制所有供应商。

来源：[Spring AI Retry 2.1](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/resilience/retry.html)

版本注意：检索时该页面显示 2.1.1-SNAPSHOT，并提示 2.1.0 为稳定版。文章应只把“不同集成可能使用不同重试机制”写成确定事实；具体默认次数必须提示读者以所用 Spring AI 稳定版本和供应商页面为准。

OpenAI 集成当前参考页同时列出 `spring.ai.openai.max-retries`，默认值显示为 3，并列出请求超时配置。该值可能随 Spring AI 或 SDK 版本变化，文章不应把它当作永久默认值。

来源：[Spring AI OpenAI Chat](https://docs.spring.io/spring-ai/reference/api/chat/openai-chat.html)

### 3. 多层独立重试会产生乘法放大

AWS Builders' Library 给出的经典示例是五层调用栈，每层最多尝试三次，最底层数据库在故障时可能承受 `3^5 = 243` 倍调用。AWS 的建议是：对于低成本的控制面和数据面操作，通常在调用栈的单一位置负责重试，避免各层独立重试。

来源：[Timeouts, retries, and backoff with jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/)

对 Agent 场景的直接启示：若一次 Run 的编排层重跑一次完整步骤，步骤内部的模型 SDK又重试，模型重新规划后工具客户端也重试，下游 SDK还自带重试，实际请求数不是相加，而可能相乘。

### 4. 退避、抖动和最大次数只能缓解，不能替代全局预算

AWS 文档指出，重试会给已经过载的依赖增加负载；指数退避用于拉开尝试间隔，抖动用于避免大量客户端在同一时刻再次请求，且重试次数必须有上限。AWS SDK 的标准模式还使用重试配额（令牌桶）：重试会消耗令牌，配额耗尽后快速失败，避免在故障期继续制造无效流量。

来源：

- [AWS Builders' Library：Timeouts, retries, and backoff with jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/)
- [AWS SDKs and Tools：Retry behavior](https://docs.aws.amazon.com/sdkref/latest/guide/feature-retry-behavior.html)

### 5. 只有暂态失败才适合重试

Spring AI 2.1 Retry 文档区分 `TransientAiException` 与 `NonTransientAiException`：暂态异常和资源访问异常可进入重试，无效请求等非暂态异常应立即结束。AWS SDK 文档也将错误区分为暂态、限流和不可重试，并对不同类型采用不同退避。

来源：

- [Spring AI Retry 2.1](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/resilience/retry.html)
- [AWS SDK Retry behavior](https://docs.aws.amazon.com/sdkref/latest/guide/feature-retry-behavior.html)

可用于文章的错误分类：

| 类型 | 示例 | 建议 |
| --- | --- | --- |
| 暂态 | 连接重置、短暂超时、部分 5xx | 在预算内退避重试 |
| 限流 | 429、供应商节流错误 | 尊重服务端提示并使用更长退避 |
| 永久错误 | 参数校验失败、无权限、资源不存在 | 立即失败，不用相同参数重试 |
| 结果未知的副作用 | 发送邮件超时、创建工单超时 | 先按幂等键或查询接口对账，不能盲目重试 |

### 6. Resilience4j 能限制局部尝试，但默认配置不是运行级预算

Resilience4j Retry 官方文档支持最大尝试次数、等待时长、按结果或异常决定是否重试，以及指数退避和随机等待。其 `maxAttempts` 包含第一次调用。它适合实现某个依赖客户端的局部重试，但若模型、编排和工具分别创建各自的 Retry，仍会形成多层放大。

来源：[Resilience4j Retry](https://resilience4j.readme.io/docs/retry)

## 工程推导

以下内容不是 Spring AI 内置契约，而是基于上述官方机制推导出的应用侧设计。

### 推导一：建立 Run 级重试账本

为每个 Agent Run 保存可信的服务端上下文：

```text
runId
retryBudgetTotal
retryBudgetRemaining
modelRetryCount
toolRetryCount
workflowRetryCount
deadline
```

任何应用层重试前先原子扣减 `retryBudgetRemaining`。预算耗尽后直接返回明确的 `RETRY_BUDGET_EXHAUSTED`，而不是继续进入模型或工具。该预算只约束应用能控制的重试；供应商 SDK 内部尝试仍需单独核对并尽量关闭或压低，否则账本无法反映真实放大倍数。

### 推导二：只保留一个“重试所有者”

建议先画出调用链并列出每层默认行为：

```text
HTTP 入口
  -> Agent 编排循环
    -> Spring AI / 供应商 SDK
    -> Tool Service
      -> HTTP / 数据库 / 云 SDK
```

对同一个失败边界指定一个责任层。典型选择是：

- 模型网络暂态错误由模型客户端负责少量重试，Agent 编排层不重新执行整轮。
- 只读工具的网络暂态错误由工具客户端负责少量重试，模型不要看到错误后再次调用同一工具。
- 有副作用工具默认不做透明重试；仅在具备幂等键、可查询执行状态或明确未送达时重试。
- 整个步骤重新执行属于恢复流程，不应与底层网络重试同时无限叠加。

### 推导三：计算最坏调用上界

若模型层最多尝试 `M` 次、工作流步骤最多执行 `W` 次、工具客户端最多尝试 `T` 次、下游 SDK 最多尝试 `S` 次，最坏下游调用量可按 `W × M × T × S` 做保守估算。真实流程还取决于每轮工具数量和并行度，因此上线前应把“每 Run 最大模型请求数、工具请求数、额外重试数”分别列为容量约束。

### 推导四：预算应与截止时间共同判断

还有重试次数，不代表还有时间完成。每次重试前同时判断：

```text
remainingBudget > 0
并且 now + nextBackoff + estimatedCallDuration < deadline
```

否则应停止重试，让 Run 进入可解释的失败或等待人工处理状态。这样可避免 HTTP 请求已经超时，后台线程仍继续消耗模型 Token 和工具容量。

### 推导五：观测“额外尝试”而非只看最终成功率

建议记录：

- `agent.retry.attempts`：按 `layer=model|workflow|tool|sdk` 分类；
- `agent.retry.budget.remaining`：运行结束时剩余预算；
- `agent.retry.exhausted`：预算耗尽次数；
- `agent.retry.recovered`：重试后成功次数；
- `agent.retry.amplification_ratio`：实际远程调用数 / 逻辑调用数；
- `runId`、工具名、错误类别和重试策略版本，不记录 Prompt、Token、密码等敏感值。

核心告警不能只看最终失败率：如果成功率不变但放大比持续上升，系统已在用更多成本和容量掩盖依赖退化。

## 推荐文章结构

1. 场景：一个“创建工单并通知”的 Agent，在模型限流和工单超时时突然打爆下游。
2. 核心概念：逻辑调用、实际尝试、暂态失败、退避/抖动、重试预算。
3. 乘法示例：`2 × 3 × 3` 不是 8 次而是最坏 18 次，再叠加多个工具和多轮模型调用。
4. 适用与不适用场景。
5. 盘点 Spring AI、供应商 SDK、Resilience4j 与工具 SDK 的实际重试层。
6. Java 8 可实现的 `RetryBudget` 与工具执行门禁示例；不要依赖 Spring Framework 7 的新 `@Retryable`，因为项目给定运行环境为 JDK 8。
7. 有副作用工具结合幂等键与结果对账，不把重试预算误当成幂等保障。
8. 常见坑：次数定义混淆、SDK 默认重试被忽略、4xx 全重试、退避超过截止时间、指标只看最终结果。
9. 实践清单与总结。

## 示例实现边界

- 示例应使用普通 Java 8 类表达 Run 级预算，避免声称 Spring AI 已内置此能力。
- 可以展示 Resilience4j 的局部 Retry 配置，但需强调它只负责一个依赖边界。
- 不应给出未经当前依赖版本核实的 Spring AI 默认值作为推荐配置。
- 不建议“失败就把错误喂回模型让模型自己决定是否重试”；模型决策不能替代服务端错误分类、预算、幂等和权限门禁。
- 不添加无业务依据的静默兜底。预算耗尽、永久错误、结果未知都应以明确状态暴露。

## 主要参考资料

1. Spring AI，Tool Calling：https://docs.spring.io/spring-ai/reference/api/tools.html
2. Spring AI，Retry 2.1：https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/resilience/retry.html
3. Spring AI，OpenAI Chat：https://docs.spring.io/spring-ai/reference/api/chat/openai-chat.html
4. AWS Builders' Library，Timeouts, retries, and backoff with jitter：https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/
5. AWS SDKs and Tools，Retry behavior：https://docs.aws.amazon.com/sdkref/latest/guide/feature-retry-behavior.html
6. Resilience4j，Retry：https://resilience4j.readme.io/docs/retry
