---
title: AI 模型请求对冲入门：P99 变慢时，别一开始就同时发两份请求
description: 面向 Java 与 Spring Boot 初学者，讲清如何用延迟触发的第二请求治理模型调用尾延迟，以及成本、取消、非确定性和工具副作用边界。
date: 2026-11-13
tags:
  - AI 工程
  - Spring AI
  - Spring Boot
  - 尾延迟
  - Hedged Requests
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI 模型请求对冲入门：P99 变慢时，别一开始就同时发两份请求

模型接口平均 2 秒返回，不代表用户最多等 2 秒。少量请求可能因为供应商排队、网络抖动或推理时长差异拖到十几秒；当一次 Agent 运行串联多次模型调用时，这些少量慢请求还会被逐步放大。

请求对冲（Hedged Requests）的思路是：**先正常发送主请求，只有它超过一个经过测量的延迟阈值仍未完成，才发送内容等价的第二请求，并采用第一个成功且通过校验的结果。**它治理的是尾延迟，不是普通失败重试，也不是无条件把流量翻倍。

> 版本与边界说明：本文依据 2026-11-13 可访问的 Google Research、AWS、Java 8 与 Spring AI 官方资料。Spring AI 官方当前将 2.0.2 标为稳定版、2.1.0-RC2 标为预览版；示例仅使用稳定的 `ChatModel.call(Prompt)` 抽象。对冲调度器是应用侧设计，不是 Spring AI 内置能力。

## 一、背景：平均延迟为什么会骗人

假设 100 次模型调用中：

- 50 次在 1.5 秒内完成；
- 95 次在 3 秒内完成；
- 最慢的 1 次需要 12 秒。

那么平均值看起来可能还能接受，但那 1% 的用户会明显感觉系统“卡死”。Google 的《The Tail at Scale》把这种现象称为尾延迟问题：在规模变大或系统利用率升高后，短暂的高延迟会支配整体体验。

对 Agent 更麻烦。一次运行如果顺序执行“规划、检索判断、总结”三次模型调用，只要其中一次落入慢尾部，整条链路都会被拖慢。

因此要同时观察：

| 指标 | 回答的问题 |
| --- | --- |
| P50 | 大多数请求通常多快 |
| P95 | 较慢用户通常等多久 |
| P99 | 最慢的 1% 是否已经影响体验 |
| 超时率 | 有多少请求越过业务最后期限 |
| 每个成功响应的模型调用数 | 为降低尾延迟付出了多少额外成本 |

只看平均值，无法决定是否需要对冲。

## 二、小白先理解：对冲、重试和降级不是一回事

### 1. 普通重试

主请求已经明确失败或超时后，再发下一次请求。两次请求通常不重叠。

### 2. 请求对冲

主请求还在运行，但已经慢于历史正常区间；系统延迟启动第二个等价请求。两者会短暂重叠，第一个合格结果胜出。

### 3. 模型降级

主模型不可用、超预算或不适合当前任务时，切到另一个模型。降级关注可用性、成本或能力，而对冲主要关注尾延迟。

```text
0 ms             1800 ms                         业务截止时间
| 主请求开始        | 主请求仍未完成，启动对冲请求          |
|------------------|-----------------------------|
                   |------ 对冲请求先成功 ------> 返回
                   |------ 主请求稍后结束/取消尝试
```

关键区别是“延迟启动”。如果两个请求从 0 毫秒同时发出，那是复制请求，会稳定消耗接近双倍配额，不是谨慎的尾延迟治理。

## 三、适用场景与不适用场景

### 适合尝试对冲

- 在线问答或只读分析对 P99 有明确 SLO；
- 相同输入重复调用不会产生外部业务副作用；
- 已经有足够样本计算分场景延迟分位数；
- 供应商配额和成本允许少量额外调用；
- 返回结果可以做结构、来源或业务规则校验。

### 不适合直接对冲

- 模型调用可能自动执行写工具、发邮件、下单或扣款；
- Batch、离线评测等任务不关心交互尾延迟；
- 当前主要问题是持续过载，而不是少量随机慢请求；
- 请求本身价格很高，业务无法承担额外调用；
- 不同模型输出语义不兼容，却仍想“谁先回来用谁”。

尤其要注意：**不要对包含工具执行循环的完整 `ChatClient` 调用直接做对冲。**两个分支可能各自执行一次工具。若确实需要治理 Agent 的某一步，只能对尚未产生副作用的纯模型决策阶段对冲，并在工具执行前重新进入唯一的业务主流程。

## 四、阈值怎样定：不要拍脑袋写 2 秒

对冲阈值应来自历史数据，而不是固定经验值。可以先按以下维度拆分：

- 业务场景；
- 模型与供应商；
- 是否流式；
- 输入 Token 桶与输出上限；
- 是否携带图片、工具定义或长上下文。

同一个模型，短分类请求和长报告生成的延迟分布完全不同。把它们混在一起计算 P95，得到的阈值没有业务意义。

一个保守起点是：将“同类请求过去一段时间的 P95”作为候选对冲延迟，同时保证：

```text
对冲延迟 + 对冲分支可用时间 < 业务绝对截止时间
```

随后灰度观察“对冲触发率、P99 改善、额外 Token、429 比例和供应商错误率”，再决定是否继续。若触发率持续很高，说明系统或供应商已经普遍变慢，此时继续加副本只会放大负载，应转向限流、排队、扩容或模型降级。

## 五、Spring Boot 落地：只竞争第一个成功结果

下面示例面向 Java 8，使用两个独立 `ChatModel` 和受管理线程池。主模型先发；超过阈值后，仅在主请求仍未完成时启动对冲请求。

```java
/**
 * AI 模型请求对冲服务。
 *
 * <p>适用于无工具副作用的只读模型调用，通过延迟启动第二请求降低尾延迟。
 * 核心协作对象为两个 Spring AI ChatModel、模型调用线程池和对冲调度器。</p>
 */
@Service
public class HedgedChatService {

    private final ChatModel primaryChatModel;
    private final ChatModel hedgeChatModel;
    private final Executor modelExecutor;
    private final ScheduledExecutorService hedgeScheduler;
    private final Duration hedgeDelay = Duration.ofMillis(1800);
    private final Duration requestDeadline = Duration.ofSeconds(6);

    public HedgedChatService(ChatModel primaryChatModel,
            ChatModel hedgeChatModel,
            Executor modelExecutor,
            ScheduledExecutorService hedgeScheduler) {
        this.primaryChatModel = primaryChatModel;
        this.hedgeChatModel = hedgeChatModel;
        this.modelExecutor = modelExecutor;
        this.hedgeScheduler = hedgeScheduler;
    }

    /**
     * 执行一次带延迟对冲的只读模型调用。
     *
     * @param prompt 已完成权限过滤和敏感信息处理的模型输入
     * @return 第一个成功且通过业务校验的模型响应
     */
    public ChatResponse call(Prompt prompt) {
        CompletableFuture<ChatResponse> winner = new CompletableFuture<>();

        CompletableFuture<ChatResponse> primaryFuture = CompletableFuture.supplyAsync(
                () -> primaryChatModel.call(prompt), modelExecutor);
        publishQualifiedResult("primary", primaryFuture, winner);

        ScheduledFuture<?> hedgeStart = hedgeScheduler.schedule(() -> {
            // MAIN：主请求仍未产生合格结果时，才消耗第二份模型配额。
            if (!winner.isDone()) {
                CompletableFuture<ChatResponse> hedgeFuture = CompletableFuture.supplyAsync(
                        () -> hedgeChatModel.call(prompt), modelExecutor);
                publishQualifiedResult("hedge", hedgeFuture, winner);
            }
        }, hedgeDelay.toMillis(), TimeUnit.MILLISECONDS);

        try {
            return winner.get(requestDeadline.toMillis(), TimeUnit.MILLISECONDS);
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("模型调用线程被中断", exception);
        } catch (ExecutionException | TimeoutException exception) {
            throw new IllegalStateException("业务截止时间内没有获得合格模型结果", exception);
        } finally {
            hedgeStart.cancel(false);
            // MAIN：CompletableFuture 取消不会中断底层计算，不能据此认定供应商已停止计费或生成。
            primaryFuture.cancel(true);
        }
    }

    /**
     * 将通过校验的响应发布为竞争结果。
     *
     * @param branch 当前调用分支名称
     * @param candidate 当前分支的异步响应
     * @param winner 全局唯一获胜结果
     */
    private void publishQualifiedResult(String branch,
            CompletableFuture<ChatResponse> candidate,
            CompletableFuture<ChatResponse> winner) {
        candidate.whenComplete((response, throwable) -> {
            if (throwable == null && isQualified(response)) {
                winner.complete(response);
            }
        });
    }

    /**
     * 校验模型响应是否满足当前业务最低要求。
     *
     * @param response 待校验模型响应
     * @return 响应结构和业务约束均满足时返回 true
     */
    private boolean isQualified(ChatResponse response) {
        return response != null
                && response.getResult() != null
                && StringUtils.hasText(response.getResult().getOutput().getText());
    }
}
```

示例为了讲清并发关系，保留了一个有明确业务语义的 `publishQualifiedResult`。生产实现还必须补齐一个关键分支：如果两个请求都失败或都未通过校验，应把组合失败明确完成到 `winner`，不能只等到总超时。

这里没有使用 `applyToEither`，因为它只适合“任一正常完成即可”的简单竞争；工程上通常还要区分异常、空结果和业务校验失败。

## 六、线程池和超时必须有边界

不要把模型调用交给 `ForkJoinPool.commonPool()`。对冲会额外消耗线程、连接和供应商并发配额，应该使用独立的有界线程池：

```java
/**
 * AI 模型对冲基础设施配置。
 */
@Configuration
public class HedgedChatConfiguration {

    /**
     * 创建模型调用专用线程池。
     *
     * @return 有界的模型调用执行器
     */
    @Bean
    public Executor modelExecutor() {
        return new ThreadPoolExecutor(
                8,
                16,
                60,
                TimeUnit.SECONDS,
                new ArrayBlockingQueue<>(100),
                new ThreadPoolExecutor.AbortPolicy());
    }

    /**
     * 创建对冲延迟调度器。
     *
     * @return 专用于触发对冲请求的调度器
     */
    @Bean(destroyMethod = "shutdown")
    public ScheduledExecutorService hedgeScheduler() {
        return Executors.newScheduledThreadPool(2);
    }
}
```

同时区分三层时间：

| 时间边界 | 作用 |
| --- | --- |
| HTTP 连接与读取超时 | 防止底层连接无限占用 |
| 对冲延迟 | 决定什么时候值得发第二请求 |
| 业务绝对截止时间 | 决定何时不再等待任何分支 |

AWS 关于超时与重试的工程建议强调：超时应依据下游延迟分布和可接受的误超时比例设置；重试会放大下游负载，需要限次、退避和抖动。对冲同样会制造额外负载，因此应受并发上限、租户配额和全局预算约束。

## 七、取消不等于供应商停止执行

Java `Future.cancel(true)` 的通用语义是尝试取消；但 Java 8 官方文档进一步明确，`CompletableFuture.cancel(true)` 中的 `mayInterruptIfRunning` 参数不会控制底层计算，因此本文示例连“尝试中断执行线程”都不能据此保证。它不能证明：

- HTTP 请求一定没有到达供应商；
- 供应商已经停止推理；
- Token 一定不会计费；
- 另一个分支没有生成完整响应。

所以成本计算不能只记录获胜分支。两个请求都到达供应商时，应按两个真实 Usage 统计成本；如果失败分支没有返回 Usage，也应记录“已发起但用量未知”，不要伪造为 0。

某些供应商 API 可能支持显式取消，但是否真正停止计算、何时停止计费属于供应商特定合同，接入时必须重新查阅对应官方文档。

## 八、非确定性：最快的答案不一定最好

即使两个分支使用同一模型、相同 Prompt 和低温度，也不能假定输出逐字一致。若对冲到不同供应商或不同模型，差异会更大。

因此建议把对冲限制在：

- 分类、抽取、路由等有明确结构校验的任务；
- 有引用证据或业务规则可验证的只读回答；
- 同一模型、同一参数、同一安全策略的等价部署。

如果任务需要深度推理或高质量长文，“最快返回”并不是可靠的质量标准。可以让第一个合格结果胜出，但不能让第一个字节自动胜出。

## 九、常见坑

### 坑一：从请求开始就发两份

这样会稳定接近双倍成本。正确做法是先等待主请求，只有越过经过测量的阈值才对冲。

### 坑二：对工具调用链整体对冲

两个模型分支可能分别请求并执行同一个写工具。应把对冲限定在纯模型阶段，工具执行继续走单一主流程。

### 坑三：所有场景共用一个阈值

长文生成、短分类和多模态请求的延迟分布不同。阈值必须按稳定维度分桶。

### 坑四：只统计获胜请求

失败或被取消的分支仍可能消耗 Token、连接和配额。成本、并发与错误率都要按实际请求统计。

### 坑五：主请求异常后不启动对冲

对冲调度不能只看“主 Future 是否结束”，还要看“是否已经得到合格结果”。主分支提前异常时，应立即启动备用分支或进入明确的降级流程。

### 坑六：系统过载时继续对冲

对冲适合处理少量随机慢尾部，不适合处理持续拥塞。线程池拒绝率、429 或触发率超过门槛时，应关闭对冲并执行负载保护。

## 十、实践建议与验证清单

1. 先积累至少一个完整业务周期的分场景 P50、P95、P99 数据。
2. 只对白名单中的只读、无工具副作用场景开放对冲。
3. 从很小的流量比例灰度，并设置每租户与全局并发上限。
4. 同时记录主分支延迟、对冲启动延迟、获胜分支、总调用数和真实 Token 用量。
5. 为两个分支传递同一个业务请求标识，同时保留各自独立的模型调用标识。
6. 对响应做结构和业务校验，不把“先返回”等同于“可用”。
7. 压测供应商变慢、主分支异常、两个分支都失败、线程池已满和请求被取消等场景。
8. 定期比较“P99 改善量”和“额外成本率”，收益不足时关闭该策略。

Spring AI 已为 `ChatModel.call()` 记录模型调用观测和 Token 指标。应用侧还应补充 `hedge.triggered`、`hedge.winner`、`hedge.extra.calls`、`hedge.deadline.exceeded` 等低基数指标；不要把用户 ID 或完整 Prompt 放入指标标签。

## 十一、总结

请求对冲不是“更激进的重试”，而是一种有预算的尾延迟治理手段。

记住五条边界：

1. **延迟触发**：先给主请求正常完成的机会。
2. **只读优先**：不要对可能产生工具副作用的完整 Agent 链路对冲。
3. **结果校验**：采用第一个合格结果，而不是第一个返回字节。
4. **成本如实统计**：取消是尽力而为，落到供应商的请求都可能计费。
5. **过载时关闭**：持续变慢应限流、排队或降级，不能靠复制流量解决。

当 P99 已经影响用户、平均延迟却仍看似正常时，对冲值得小流量实验；但只有把延迟、质量、配额和成本一起纳入门禁，它才是工程优化，而不是另一种流量放大器。

## 参考资料

- [Google Research：The Tail at Scale](https://research.google/pubs/the-tail-at-scale/)
- [AWS Builders' Library：Timeouts, retries, and backoff with jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/)
- [Spring AI：Chat Model API](https://docs.spring.io/spring-ai/reference/api/chatmodel.html)
- [Spring AI 2.0.2：ChatModel Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/chat/model/ChatModel.html)
- [Spring AI：Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
- [Java SE 8：Future](https://docs.oracle.com/javase/8/docs/api/java/util/concurrent/Future.html)
- [Java SE 8：CompletableFuture](https://docs.oracle.com/javase/8/docs/api/java/util/concurrent/CompletableFuture.html)
