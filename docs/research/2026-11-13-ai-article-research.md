# AI 模型请求对冲与尾延迟治理调研

调研日期：2026-11-13

候选文章主题：**AI 模型请求对冲入门：首请求变慢时，何时才值得并发第二次模型调用**。

## 结论摘要

请求对冲（hedged request）不是普通重试，也不是模型降级。它先发出主请求；只有主请求超过预先校准的延迟阈值仍未完成，才发出语义等价的副请求；随后接收第一个**正常且通过校验**的结果，并尽力取消另一个在途请求。

这个模式可以缩短偶发慢请求造成的尾延迟，但会增加模型调用次数、Token 成本和配额压力。对于大模型，输出通常不是字节级确定的；因此“语义等价请求”只能保证输入、模型、参数、权限和业务意图一致，不能保证两个响应文本相同。文章应明确把它限定在无副作用的纯推理阶段，不对工具调用循环、写操作、会话状态推进和流式响应盲目启用。

## 1. 原始理论：为什么对冲能改善尾延迟

Google 论文《The Tail at Scale》把对冲定义为：先向首选副本发送请求，经过一个短暂延迟仍未返回时，再发送第二请求，并在第一个结果返回后取消其余请求。论文同时指出，朴素地同时向多个副本发送请求会带来不可接受的额外负载；一种控制方式是等到该类请求的第 95 百分位延迟后再发副请求，这样理论上的额外请求比例约为 5%。论文中的 BigTable 基准展示了显著改善，但该数值属于特定工作负载，不能直接套用到模型 API。[Google Research 页面](https://research.google/pubs/the-tail-at-scale/)；[论文 PDF，第 69—71 行对应 Hedged/Tied Requests](https://barroso.org/publications/TheTailAtScale.pdf)

可落到 AI 模型调用的核心不是论文中的具体毫秒数，而是三个原则：

1. **延迟发送**：超过动态阈值才创建副请求，避免每个请求都双倍消耗。
2. **同一业务意图**：主、副请求使用同一不可变请求快照，避免参数漂移。
3. **胜者唯一**：只接受一个通过校验的结果；败者即使取消失败，也不能再次推进业务状态。

## 2. 对冲、重试和模型降级的区别

| 机制 | 触发时刻 | 是否与首请求重叠 | 主要目标 | 主要风险 |
| --- | --- | --- | --- | --- |
| 对冲 | 首请求超过尾延迟阈值但仍在执行 | 是 | 缩短成功请求的长尾 | 双份成本、配额放大、取消不彻底 |
| 重试 | 首请求明确失败或超时后 | 通常否 | 恢复瞬态失败 | 重试风暴、重复副作用 |
| 模型降级 | 主模型不可用、超预算或不满足 SLO | 可串行也可并行 | 保持可用性或控制成本 | 能力、上下文窗、输出契约变化 |

AWS Builders' Library 强调，重试是“自私”的：客户端为了提高自身成功率会让服务承受更多负载；应使用超时、退避、抖动、重试上限和令牌桶等机制限制放大效应。该结论同样适用于对冲，甚至更严格，因为对冲主动制造重叠请求。[Timeouts, retries, and backoff with jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/)

AWS 关于幂等 API 的文章说明：网络超时后客户端无法知道操作是否已经生效，盲目重试可能制造重复资源；安全方案通常需要调用方提供唯一请求标识，由服务端维护语义等价与“至多一次”契约。[Making retries safe with idempotent APIs](https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/)

对 AI 应用的直接推论是：如果模型响应可能触发工具写入，就不能把整个 Agent 调用当成可对冲的纯读取。可安全对冲的边界应收缩到“尚未执行工具、尚未写入会话、尚未产生外部副作用”的单次模型推理。

## 3. Spring AI 的落地点与版本边界

Spring AI 的 `ChatModel` 提供统一的 `call(Prompt)` 和 `stream(Prompt)` 抽象。官方文档说明，直接调用 `ChatModel.call()` 时，`Prompt` 中的运行时选项会整体覆盖模型启动时的默认选项；因此主、副请求必须共享同一个完整 `Prompt` 快照，不能分别临时拼接选项。[Spring AI Chat Model API](https://docs.spring.io/spring-ai/reference/2.1/api/chatmodel.html)

Spring AI 2.0 起，`ChatModel.call()` 和 `stream()` 返回原始模型响应，不再自动执行工具调用；工具循环由调用方或 `ChatClient` 中的 `ToolCallingAdvisor` 负责。这让“只对单次无工具模型调用做对冲”的边界更容易表达，也意味着如果直接对整个 `ChatClient` 工具链做对冲，可能执行两遍工具。[Spring AI ChatModel Tool Calling](https://docs.spring.io/spring-ai/reference/2.1/api/tools/chatmodel-tool-calling.html)；[Spring AI Upgrade Notes](https://docs.spring.io/spring-ai/reference/upgrade-notes.html)

版本提示：当前官方参考站已经包含 2.1 文档。文章示例若面向 Java 8，应避免使用 Java 9 才加入的 `CompletableFuture.orTimeout()`；可用 `ScheduledExecutorService` 延迟启动副请求，并用一个单独的结果 `CompletableFuture` 实现“首个正常结果胜出”。

## 4. Java 并发 API 的关键事实

Java 8 `CompletableFuture.applyToEither()` 只会在任一阶段**正常完成**时应用函数；`anyOf()` 则在任一阶段完成时结束，包括异常完成。若直接使用 `anyOf()`，主请求快速失败可能过早结束整个流程，而副请求本来可能成功。因此文章代码应显式实现：

- 任一请求成功且响应通过校验时，尝试完成最终结果；
- 单个请求失败只记录失败，两个请求都失败才让最终结果失败；
- 到达整体截止时间时统一失败；
- 副请求只在主请求尚未完成且容量门禁允许时启动。

官方 API 参考：[Java 8 CompletableFuture](https://docs.oracle.com/javase/8/docs/api/java/util/concurrent/CompletableFuture.html)

必须特别提醒：`CompletableFuture.cancel(true)` 只是让该 Future 以 `CancellationException` 完成；在 `CompletableFuture` 实现中，`mayInterruptIfRunning` 没有效果，因为它不使用线程中断控制底层计算。因此取消败者 Future 不代表 HTTP 请求、服务端推理和计费已经停止。是否能真正中止请求，取决于实际 HTTP 客户端、响应体订阅、连接和供应商端的取消语义，必须单独验证。[Java 8 CompletableFuture.cancel 官方说明](https://docs.oracle.com/javase/8/docs/api/java/util/concurrent/CompletableFuture.html#cancel-boolean-)

Resilience4j `TimeLimiter` 可以限制 `CompletionStage` 或 `Future` 的执行时间，并配置是否对运行中的 Future 调用 `cancel`；但它也不能改变上述 `CompletableFuture` 与底层 I/O 解耦的事实。[Resilience4j TimeLimiter](https://resilience4j.readme.io/docs/timeout)

## 5. 建议的安全启用条件

只有同时满足以下条件时，才建议启用模型请求对冲：

1. 调用是无外部副作用的单次模型生成，不包含工具执行、写数据库、发消息或状态机推进。
2. 主、副请求来自同一个不可变 `Prompt` 与完整模型选项快照。
3. 对冲阈值来自该模型、区域、输入规模和流量层级的近期延迟分布，不写死为通用常量。
4. 有独立的对冲并发上限或令牌桶；系统已过载、供应商限流或剩余配额不足时禁止创建副请求。
5. 整体截止时间仍然有效，副请求不能把用户请求无限延长。
6. 业务接受非确定性响应，只消费一个胜者；不要比较两份文本后临时“挑更喜欢的”。
7. 成本统计同时记录主请求与副请求，即使败者结果被丢弃；失败的取消也要计入观测。
8. 已验证底层客户端的真实取消行为；未验证时，容量和成本估算应按两次完整调用计算。

## 6. 不适用场景

- 模型可以直接执行写工具或由 `ChatClient` 自动推进工具循环。
- 流式响应已经向用户发送部分内容；此时切换胜者会破坏文本连续性和事件契约。
- 请求包含一次性凭据、消费型令牌或不可重复读取的输入流。
- 供应商已经持续返回 429/限流；对冲会进一步放大压力。
- 批处理、离线评测等不追求交互尾延迟的任务。
- 两个请求落到同一供应商、同一区域、同一拥塞路径，且没有证据表明慢请求具有独立性。

## 7. 文章示例建议

建议实现一个单一业务类 `HedgedChatService`，避免拆出大量一次性辅助函数：

1. 使用显式的有界 `ThreadPoolExecutor` 执行阻塞的 `ChatModel.call(prompt)`。
2. 立即提交主请求。
3. 使用 `ScheduledExecutorService` 在 `hedgeDelay` 后检查主请求与最终结果；只有都未完成且 `Semaphore` 获取成功时才提交副请求。
4. 主、副请求分别在 `whenComplete` 中竞争完成 `result`；单路异常只累计，双路失败才结束。
5. 胜者产生后调用败者的取消句柄，并记录取消是否成功；注释明确“Future 取消不等于供应商停止推理”。
6. 给整个调用设置绝对截止时间，最终超时不能被副请求重置。

示例应使用纯文本生成，显式禁止工具，且把 `temperature`、模型名、提示词和输出约束固定为同一快照。观测指标至少包括：

- `ai.model.hedge.started`
- `ai.model.hedge.won`
- `ai.model.hedge.cancel.attempted`
- `ai.model.hedge.cancel.effective`（只能在确有底层证据时记录）
- 主请求与副请求各自延迟、状态码、Token 用量
- 额外请求比例、额外 Token 比例、429 比例、p95/p99 延迟

## 8. 需要在正文中明确标注的推论与不确定性

- Google 论文的数据来自分布式存储基准，不是大模型 API；它证明机制可能有效，但不证明某个模型供应商上一定有效。
- 客户端通常不能选择供应商内部副本。向同一模型 API 再发一次请求是否具有足够独立的延迟分布，需要用真实流量实验验证。
- 模型供应商的计费、限流和服务端取消规则可能变化。正文不写固定价格，不承诺取消一定免计费。
- 同一提示词和参数不代表响应文本相同；对冲胜者选择可能改变用户最终看到的答案。因此应同时评估质量指标，而不只看延迟。

## 参考资料

1. Google Research, [The Tail at Scale](https://research.google/pubs/the-tail-at-scale/)
2. Jeffrey Dean, Luiz André Barroso, [The Tail at Scale PDF](https://barroso.org/publications/TheTailAtScale.pdf)
3. AWS Builders' Library, [Timeouts, retries, and backoff with jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/)
4. AWS Builders' Library, [Making retries safe with idempotent APIs](https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/)
5. Oracle, [Java 8 CompletableFuture](https://docs.oracle.com/javase/8/docs/api/java/util/concurrent/CompletableFuture.html)
6. Resilience4j, [TimeLimiter](https://resilience4j.readme.io/docs/timeout)
7. Spring AI, [Chat Model API](https://docs.spring.io/spring-ai/reference/2.1/api/chatmodel.html)
8. Spring AI, [ChatModel Tool Calling](https://docs.spring.io/spring-ai/reference/2.1/api/tools/chatmodel-tool-calling.html)
9. Spring AI, [Upgrade Notes](https://docs.spring.io/spring-ai/reference/upgrade-notes.html)
