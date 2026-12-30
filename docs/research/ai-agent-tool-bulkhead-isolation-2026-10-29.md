# AI Agent 工具舱壁隔离：面向 Java / Spring Boot 初学者的一手资料调研

> 核验日期：2026-10-29
>
> 调研范围：仅使用 Spring AI 官方 Tool Calling 文档、Resilience4j 官方 Bulkhead / Retry / CircuitBreaker / TimeLimiter 文档，以及 Java SE 官方并发 API 文档。
>
> 标注规则：**来源事实**表示官方资料直接陈述或 API 语义可直接确认；**工程推导**表示基于来源事实应用到 AI Agent 工具执行场景后的设计判断，不代表 Spring AI、Resilience4j 或 Java 官方承诺。

## 一、结论先行

**工程推导：AI Agent 的每一种外部工具都应被视为一个可能耗尽资源的下游依赖，并在真正执行 `ToolCallback` 的边界实施隔离。** 只在 Controller、模型调用入口或提示词中限制“少调用工具”，无法阻止某个已经被调用的慢工具长期占用线程、数据库连接、HTTP 连接或第三方并发配额。

建议把保护职责拆开：

| 机制 | 回答的问题 | 不负责什么 |
| --- | --- | --- |
| 容量拒绝 / Bulkhead | “当前还能不能再接一个并发工具调用？” | 不判断下游是否持续故障，不终止已运行调用 |
| 超时 / TimeLimiter 或客户端超时 | “调用者最多等多久？” | 不保证底层任务或远端请求已停止 |
| 重试 / Retry | “哪些短暂失败允许再次尝试？” | 不增加系统容量，不适合不可幂等写操作 |
| 熔断 / CircuitBreaker | “近期失败率或慢调用率是否表明应暂时停止访问？” | 不限制关闭状态下的并发数 |

**工程推导：推荐的默认保护顺序是先取得舱壁容量，再执行单次受超时约束的下游调用；仅对明确可重试且具备幂等性的失败做有限重试；让熔断器观察真实的最终调用结果。** 装饰器顺序会改变“每次重试是否重新竞争舱壁”“熔断器统计每个尝试还是一次逻辑请求”，必须通过测试固定语义，不能只把四个注解机械叠加。

## 二、为什么一个慢工具会拖垮整个 Agent 服务

### 2.1 Spring AI 的工具最终由应用线程执行

- **来源事实：** Spring AI 明确说明，模型只负责请求工具调用并给出参数，工具调用逻辑归应用所有；应用负责执行工具并把结果返回给模型，模型不会直接访问工具背后的 API。[Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- **来源事实：** 在 Spring AI 2.0 的 `ChatClient` 工具循环中，`ToolCallingAdvisor` 把模型返回的工具请求交给 `ToolCallingManager`，后者查找匹配的 `ToolCallback` 并执行；随后工具结果被加入会话，再次发送给模型。[Spring AI Tool Calling：The Tool Calling Loop](https://docs.spring.io/spring-ai/reference/api/tools.html#_the_tool_calling_loop)
- **来源事实：** `ToolCallback` 的执行入口是同步返回 `String` 的 `call(String)` 或 `call(String, ToolContext)`；Spring AI 的方法工具不支持把 `CompletableFuture`、`Future`、`Mono`、`Flux` 等异步或响应式类型直接作为工具方法参数或返回值。[Spring AI Tool Calling：ToolCallback 与 Method Tool Limitations](https://docs.spring.io/spring-ai/reference/api/tools.html#_toolcallback)
- **工程推导：** 如果工具方法同步调用一个耗时 30 秒的 HTTP、数据库或 MCP 下游，执行该 `ToolCallback` 的线程通常会被占用到调用返回、失败或超时。Spring AI 的工具抽象不会自动为每个工具创建隔离线程池，也不会自动替应用限制数据库连接或第三方并发配额。

### 2.2 耗尽的资源不只有线程

- **来源事实：** Java 官方说明，线程池既用于降低大量异步任务的调用开销，也用于限制和管理执行任务所消耗的线程等资源。[Java SE 8 `ThreadPoolExecutor`](https://docs.oracle.com/javase/8/docs/api/java/util/concurrent/ThreadPoolExecutor.html)
- **来源事实：** `ThreadPoolExecutor` 使用无界队列时，如果任务到达速度长期高于处理速度，工作队列可能无限增长；使用有限线程数与有界队列时，饱和后新任务会被拒绝。[Java SE 8 `ThreadPoolExecutor`：Queuing 与 Rejected tasks](https://docs.oracle.com/javase/8/docs/api/java/util/concurrent/ThreadPoolExecutor.html)
- **工程推导：** 一个慢工具的典型资源链是“请求线程 → 工具执行槽位 → HTTP 连接池连接或数据库连接 → 下游并发配额”。只限制其中一层不等于保护了其他层。例如，允许 50 个工具并发，但数据库连接池只有 10 个连接，其余 40 个线程仍可能阻塞等待连接。
- **工程推导：** Agent 工具循环可能在一次用户请求中连续或并行产生多次工具调用，因此容量应按“实际工具调用并发数”计算，而不是只按“HTTP 请求数”计算。Spring AI 的每轮工具调用次数上限可防止失控循环，但它与同一时刻可运行多少工具不是同一个维度。[Spring AI Tool Calling：Tool Call Limits](https://docs.spring.io/spring-ai/reference/api/tools.html#_tool_call_limits)

### 2.3 一个简单的耗尽过程

假设 Web 容器可用 200 个请求线程，Agent 暴露三个工具：

- `queryOrder`：正常 100 毫秒；
- `searchKnowledge`：正常 800 毫秒；
- `generateReport`：下游异常时等待 30 秒。

**工程推导：** 若没有按工具隔离，20 个并发 Agent 各触发多个 `generateReport`，就可能长期占住大部分请求线程和 HTTP 连接。此时本来健康的 `queryOrder` 也无法及时获得线程或连接，故障从一个工具扩散到整个 Agent 服务。舱壁的目标不是让慢工具变快，而是把它最多能占用的并发资源限制在一个可承受范围内。

## 三、信号量舱壁与固定线程池舱壁

### 3.1 官方定义

- **来源事实：** Resilience4j 提供两种限制并发执行数的 Bulkhead 实现：基于信号量的 `SemaphoreBulkhead`，以及使用有界队列和固定线程池的 `FixedThreadPoolBulkhead`。[Resilience4j Bulkhead](https://resilience4j.readme.io/docs/bulkhead)
- **来源事实：** 信号量舱壁的 `maxConcurrentCalls` 限制并行执行数，`maxWaitDuration` 限制线程在饱和时尝试进入舱壁所等待的最长时间；官方默认值分别为 25 和 0。[Resilience4j Bulkhead：Create and configure a Bulkhead](https://resilience4j.readme.io/docs/bulkhead)
- **来源事实：** 线程池舱壁可配置 `coreThreadPoolSize`、`maxThreadPoolSize`、`queueCapacity` 和 `keepAliveDuration`，其队列容量是显式有界的。[Resilience4j Bulkhead：Create and configure a ThreadPoolBulkhead](https://resilience4j.readme.io/docs/bulkhead)
- **来源事实：** Java `Semaphore` 维护许可计数；没有许可时，`acquire()` 会阻塞，`tryAcquire()` 可立即失败，带超时的 `tryAcquire` 最多等待指定时间。[Java SE 8 `Semaphore`](https://docs.oracle.com/javase/8/docs/api/java/util/concurrent/Semaphore.html)

### 3.2 核心差异

| 对比项 | 信号量舱壁 | 固定线程池舱壁 |
| --- | --- | --- |
| 执行线程 | 使用调用者当前线程 | 把任务提交到专用线程池 |
| 排队位置 | `maxWaitDuration` 大于 0 时，调用线程等待许可 | 任务进入有界队列等待工作线程 |
| 上下文传播 | 原线程上的 ThreadLocal、日志上下文通常仍在 | 跨线程后需要显式传播安全上下文与追踪上下文 |
| 隔离强度 | 限制并发，但不隔离线程池 | 同时隔离并发、工作线程和排队容量 |
| 调用模型 | 适合同步、低开销边界 | 更适合需要独立工作线程与有界排队的阻塞型任务 |
| 饱和表现 | 无许可且等待超时后拒绝 | 线程与队列均满后拒绝 |

- **工程推导：** 对普通 Spring MVC + 同步 Spring AI `ToolCallback`，信号量舱壁通常更容易落地：它不切线程，工具上下文、SecurityContext、MDC 和追踪上下文不需要额外跨线程传播。
- **工程推导：** 信号量舱壁不是线程隔离。慢工具获得许可后，仍会占用调用者线程；它只能保证该工具最多同时占用 N 个调用者线程。
- **工程推导：** 固定线程池舱壁能把慢工具工作限制在专用线程池中，但同步 `ToolCallback.call()` 最终仍要等待异步结果才能返回字符串。因此它可以隔离“实际工具工作线程”，却不自动把整个 Spring MVC 请求变成非阻塞；等待结果的调用线程是否被占用，取决于上层调用方式。
- **工程推导：** 固定线程池舱壁的队列不是越大越安全。大队列会让请求在真正执行前积累排队延迟；当工具结果对当前 Agent 回合有时效要求时，过长排队可能让任务开始执行时已经没有业务价值。

### 3.3 如何选择

**工程推导：优先选择信号量舱壁的情况：**

1. 工具接口是同步的，调用时长已有严格的 HTTP / JDBC 超时；
2. 需要保留当前线程上的认证、租户、MDC 或追踪上下文；
3. 只需要限制某工具的并发数，不需要专用工作线程；
4. 希望饱和时快速失败，而不是排长队。

**工程推导：考虑固定线程池舱壁的情况：**

1. 工具是明显的阻塞型 I/O，且必须与其他请求线程池隔离；
2. 可以接受并监控一个很小的有界队列；
3. 已明确处理跨线程的认证、租户、MDC、OpenTelemetry / Micrometer 上下文传播；
4. 上层链路能够正确处理 `CompletionStage`，或接受同步等待其结果的代价。

## 四、在 Spring AI 工具执行边界落地

### 4.1 边界应该放在哪里

- **来源事实：** Spring AI 的 `ToolCallback` 同时携带模型可见的 `ToolDefinition`、工具元数据和实际 `call` 执行逻辑；直接实现 `ToolCallback` 可获得完整控制权。[Spring AI Tool Calling：ToolCallback](https://docs.spring.io/spring-ai/reference/api/tools.html#_toolcallback)
- **来源事实：** `ToolContext` 可把租户 ID、用户 ID、请求范围等不发送给模型的数据直接传到工具执行处。[Spring AI Tool Calling：Tool Context](https://docs.spring.io/spring-ai/reference/api/tools.html#_tool_context)
- **工程推导：** 最清晰的隔离点是“模型参数已解析、可信上下文已注入之后，真实下游调用之前”。可以在业务工具方法上用 Resilience4j AOP 注解，也可以包装 `ToolCallback`；关键是每条实际执行路径都必须经过同一个保护边界，不能让某些调用绕过舱壁。
- **工程推导：** 舱壁实例应按资源池或故障域命名，而不一定机械地按 Java 方法命名。两个工具若共享同一个只有 10 个连接的下游连接池，分别配置 10 个并发会合计放大到 20；它们应共享预算，或把总预算按业务优先级拆分。

### 4.2 信号量舱壁包装 `ToolCallback` 示例

下面示例展示最小执行边界。它只负责容量隔离，不把重试、超时和熔断混进同一个类，便于初学者看清职责。

```java
import io.github.resilience4j.bulkhead.Bulkhead;
import io.github.resilience4j.bulkhead.BulkheadFullException;
import org.springframework.ai.tool.ToolCallback;
import org.springframework.ai.tool.ToolContext;
import org.springframework.ai.tool.definition.ToolDefinition;
import org.springframework.ai.tool.metadata.ToolMetadata;

/**
 * 为单个 Spring AI 工具增加信号量舱壁保护。
 *
 * <p>该包装器保留原工具定义与元数据，只在真实工具调用前竞争容量。</p>
 */
public final class BulkheadToolCallback implements ToolCallback {

    private final ToolCallback delegate;
    private final Bulkhead bulkhead;

    public BulkheadToolCallback(ToolCallback delegate, Bulkhead bulkhead) {
        this.delegate = delegate;
        this.bulkhead = bulkhead;
    }

    /**
     * 返回模型可见的原始工具定义。
     *
     * @return 原工具的名称、描述与输入结构
     */
    @Override
    public ToolDefinition getToolDefinition() {
        return delegate.getToolDefinition();
    }

    /**
     * 返回原工具元数据。
     *
     * @return 原工具元数据
     */
    @Override
    public ToolMetadata getToolMetadata() {
        return delegate.getToolMetadata();
    }

    /**
     * 在舱壁许可范围内执行工具。
     *
     * @param toolInput 模型生成并由框架传入的 JSON 参数
     * @return 工具执行结果
     * @throws BulkheadFullException 当前工具容量已满时抛出
     */
    @Override
    public String call(String toolInput) {
        // MAIN 许可必须覆盖真实下游调用的完整生命周期。
        return bulkhead.executeSupplier(() -> delegate.call(toolInput));
    }

    /**
     * 在舱壁许可范围内执行携带可信上下文的工具。
     *
     * @param toolInput 模型生成并由框架传入的 JSON 参数
     * @param toolContext 服务端注入的可信工具上下文
     * @return 工具执行结果
     * @throws BulkheadFullException 当前工具容量已满时抛出
     */
    @Override
    public String call(String toolInput, ToolContext toolContext) {
        // MAIN 不改写 ToolContext，确保租户与授权信息继续传给真实工具。
        return bulkhead.executeSupplier(() -> delegate.call(toolInput, toolContext));
    }
}
```

配套配置可使用 Resilience4j Spring Boot Starter 的实例配置：

```yaml
resilience4j:
  bulkhead:
    instances:
      report-tool:
        maxConcurrentCalls: 8
        maxWaitDuration: 0
```

- **来源事实：** Resilience4j Spring Boot Starter 支持在 `application.yml` 中配置 Bulkhead、Thread pool bulkhead、Retry、CircuitBreaker 与 TimeLimiter；Bulkhead 注解默认使用信号量实现，也可将类型切换为线程池实现。[Resilience4j Spring Boot Getting Started](https://resilience4j.readme.io/docs/getting-started-3)
- **工程推导：** 对在线 Agent 请求，`maxWaitDuration: 0` 是更容易推理的起点：没有容量就立即拒绝，避免把 Web 请求线程变成第二条不可见等待队列。只有在确认短暂排队有价值且总延迟预算允许时，才增加一个很小的等待时间。

### 4.3 固定线程池舱壁的落地注意点

```yaml
resilience4j:
  thread-pool-bulkhead:
    instances:
      report-tool:
        coreThreadPoolSize: 4
        maxThreadPoolSize: 4
        queueCapacity: 8
```

- **来源事实：** Resilience4j 的线程池 Bulkhead 注解要求异步返回类型，官方示例使用 `CompletableFuture<String>`；其默认 Bulkhead 类型是信号量，需显式指定 `Bulkhead.Type.THREADPOOL` 才切换到线程池实现。[Resilience4j Spring Boot Getting Started：Annotations](https://resilience4j.readme.io/docs/getting-started-3)
- **工程推导：** 由于 Spring AI 方法工具不支持 `CompletableFuture` 作为工具方法返回值，不应直接把“返回 `CompletableFuture` 的注解方法”暴露成 `@Tool`。更稳妥的做法是在工具内部调用一个受线程池舱壁保护的异步业务服务，再在工具边界按总超时预算等待结果；或者自定义 `ToolCallback`，显式桥接 `CompletionStage` 与同步字符串结果。
- **工程推导：** 若桥接时直接调用 `join()` 且没有 TimeLimiter 或 `Future.get(timeout)`，调用线程仍可能无限等待。线程池舱壁的“有界线程数”不能替代执行超时。

## 五、容量拒绝、超时、重试、熔断的边界

### 5.1 容量拒绝：保护当前资源上限

- **来源事实：** Resilience4j Bulkhead 的核心配置是最大并发执行数与等待进入舱壁的最长时间；线程池舱壁还额外限制线程数与队列容量。[Resilience4j Bulkhead](https://resilience4j.readme.io/docs/bulkhead)
- **工程推导：** `BulkheadFullException` 表示“本实例此刻没有容量”，不是“下游业务失败”。它通常不应计为下游故障率，也不应立即在同一实例内无等待重试，否则只会放大竞争。
- **工程推导：** 对 Agent，容量拒绝应转成结构化、可分类的工具错误，例如 `TOOL_CAPACITY_EXHAUSTED`，附带工具名和可否稍后重试；不要伪造一个正常业务结果，也不要把原始线程池信息暴露给模型。

### 5.2 超时：限制等待时间，不等于终止副作用

- **来源事实：** Resilience4j `TimeLimiter` 可配置超时时长以及是否对正在运行的 `Future` 调用取消；它通过装饰 `CompletionStage` 或 `Future` 来限制执行时间，阻塞变体本质上使用带超时的 `Future.get`。[Resilience4j TimeLimiter](https://resilience4j.readme.io/docs/timeout)
- **来源事实：** Java `Future` 表示异步计算；`get()` 可阻塞等待完成，取消由 `cancel` 发起。任务一旦完成就不能再取消。[Java SE 8 `Future`](https://docs.oracle.com/javase/8/docs/api/java/util/concurrent/Future.html)
- **工程推导：** 调用者收到超时，只能证明“在截止时间前没有拿到结果”，不能证明远端没有收到请求、数据库没有提交、线程已经停止或副作用没有发生。
- **工程推导：** HTTP 连接超时、读取超时、数据库查询超时和 Agent 工具总超时应分层设置，并满足“底层超时小于上层总预算”。否则上层先超时返回后，底层工作仍可能占着舱壁许可和连接继续运行。

### 5.3 重试：重新执行，不是继续原调用

- **来源事实：** Resilience4j Retry 可配置最大尝试次数、尝试间等待时间、按结果或异常判断是否重试的谓词，以及应重试或忽略的异常；默认最大尝试次数包含第一次调用。[Resilience4j Retry](https://resilience4j.readme.io/docs/retry)
- **工程推导：** 每次重试都是一次新的下游调用，会再次消耗线程、连接、配额和时间预算。慢工具饱和时盲目重试会形成重试风暴。
- **工程推导：** 只对明确的短暂技术失败重试，例如连接建立失败、可识别的临时服务错误；参数校验失败、权限拒绝、业务冲突、容量拒绝通常不应在当前节点立即重试。
- **工程推导：** 写工具只有在具备稳定幂等键、可查询执行结果或下游明确提供幂等语义时才适合自动重试。发生超时且结果未知时，应先查询状态，不能直接再次执行扣款、发信或创建记录。

### 5.4 熔断：根据近期结果暂停访问，不限制并发

- **来源事实：** Resilience4j CircuitBreaker 使用计数或时间滑动窗口聚合调用结果；失败率达到阈值可从 CLOSED 转为 OPEN，慢调用率也可以触发打开。[Resilience4j CircuitBreaker](https://resilience4j.readme.io/docs/circuitbreaker)
- **来源事实：** CircuitBreaker 不把被保护函数调用放进同步临界区。在 CLOSED 状态下，20 个并发线程都可获准调用，即使滑动窗口大小只有 15；官方明确指出，如需限制并发应使用 Bulkhead，并可组合两者。[Resilience4j CircuitBreaker：线程安全与并发边界](https://resilience4j.readme.io/docs/circuitbreaker)
- **工程推导：** 熔断器处理“下游近期是否不健康”，舱壁处理“当前有多少调用能同时进入”。两者不可互相替代。
- **工程推导：** 容量拒绝若被熔断器统计为下游失败，可能造成错误开路：实际下游也许健康，只是本地预算已满。应依据装饰顺序和异常分类明确忽略 `BulkheadFullException` 等本地拒绝。

### 5.5 四者的推荐判断顺序

以下是工程建议，不是 Resilience4j 官方规定的唯一顺序：

1. **先检查整体 Agent 截止时间与取消状态。** 已无剩余时间时不再发起工具调用。
2. **申请舱壁容量。** 没有容量就快速拒绝，不进入下游。
3. **执行一次带底层超时的下游调用。** HTTP / JDBC 客户端自身必须有超时。
4. **只对明确可重试失败做有限重试。** 每次尝试都应受剩余总预算约束。
5. **让熔断器记录选定范围内的失败与慢调用。** 明确忽略业务异常和本地容量拒绝。
6. **把最终结果分类返回给 Agent。** 区分容量不足、超时且结果未知、下游开路、业务拒绝和确定失败。

**工程推导：** 装饰器嵌套决定统计和容量语义。例如，Retry 在 Bulkhead 外层时，每次重试会重新竞争许可；Retry 在 Bulkhead 内层时，一个逻辑请求会在整个重试期间持续占用一个许可。前者释放容量更及时，后者可防止单个逻辑请求在竞争中反复插队，但会更久占用许可。必须结合目标语义选择并做并发测试。

## 六、容量如何估算

- **来源事实：** Resilience4j 只提供并发、等待时间、线程数和队列容量等配置能力，并未替具体业务给出通用的 Agent 工具容量数值。[Resilience4j Bulkhead](https://resilience4j.readme.io/docs/bulkhead)
- **工程推导：** `maxConcurrentCalls` 的上限应同时受以下最小值约束：下游允许的并发配额、客户端连接池可分配连接数、数据库连接预算、应用可接受的阻塞线程数，以及本实例在集群中的份额。
- **工程推导：** 可用 Little 定律做初始估算：稳定状态下平均并发约等于到达率乘平均耗时。例如每秒 5 次、平均 0.8 秒，平均在途约 4；但配置不能只看平均值，还要用压测覆盖 P95 / P99 延迟、突发流量和下游降速。
- **工程推导：** 集群有 4 个实例且第三方只允许总并发 40 时，每实例配置 40 会把理论总量放大到 160。单机 Bulkhead 不能自动提供集群全局并发上限；需要按实例分配预算，或由网关 / 分布式协调层实施全局限制。
- **工程推导：** 线程池舱壁容量是“运行线程 + 排队任务”，但只有运行线程会立即执行。队列容量应由可接受排队时间反推，而不是为了少报错随意增大。

## 七、错误分类与 Agent 行为建议

| 错误类型 | 可确认事实 | Agent 建议行为 |
| --- | --- | --- |
| `TOOL_CAPACITY_EXHAUSTED` | 本地当前无容量，工具未开始执行 | 可提示稍后再试；不要在当前回合紧密循环 |
| `TOOL_TIMEOUT_UNKNOWN` | 截止时间前未拿到结果，副作用状态可能未知 | 查询执行状态或转人工；不可直接重放写操作 |
| `TOOL_CIRCUIT_OPEN` | 熔断器当前拒绝访问下游 | 使用允许的替代工具或停止；等待恢复窗口 |
| `TOOL_TRANSIENT_FAILURE` | 单次调用明确失败且规则允许重试 | 在剩余预算内有限重试并退避 |
| `TOOL_BUSINESS_REJECTED` | 下游已处理并明确拒绝业务请求 | 不重试；向用户解释业务原因 |

- **来源事实：** Spring AI 在工具抛出异常时会包装为 `ToolExecutionException` 并交给 `ToolExecutionExceptionProcessor`；处理器可以把错误消息反馈给模型，也可以重新抛出给调用者。默认配置对运行时异常把消息发回模型，对受检异常和 `Error` 重新抛出。[Spring AI Tool Calling：Exception Handling](https://docs.spring.io/spring-ai/reference/api/tools.html#_exception_handling)
- **工程推导：** 生产环境不应把 `BulkheadFullException`、连接串、线程名或下游堆栈原样反馈给模型。应在工具边界把技术异常映射为有限的结构化错误码，同时把完整异常留在受控日志与指标中。
- **工程推导：** 对高风险写工具，建议让容量拒绝和熔断开路直接结束本次工具尝试；对“超时且结果未知”进入状态核验流程。不要依赖模型自行判断异常是否适合重试。

## 八、可观测性与验证清单

- **来源事实：** Spring AI 为工具调用发出名为 `spring.ai.tool` 的 Micrometer observation，包含工具名称、定义元数据、执行时长和可用的追踪上下文；工具参数与结果默认不导出，因为可能包含敏感信息。[Spring AI Tool Calling：Observability](https://docs.spring.io/spring-ai/reference/api/tools.html#_observability)
- **来源事实：** Resilience4j Spring Boot Starter 可把 CircuitBreaker、Retry、Bulkhead 与 TimeLimiter 指标发布到 Actuator metrics 端点，并提供相应事件端点。[Resilience4j Spring Boot Getting Started：Metrics 与 Events](https://resilience4j.readme.io/docs/getting-started-3)
- **工程推导：** 至少监控每个工具的在途数、可用许可、拒绝数、线程池活跃线程、队列深度、排队时长、执行时长、超时数、重试次数、熔断状态，以及下游连接池使用量。只看平均耗时会掩盖尾延迟与饱和。

上线前建议验证：

1. 用可控的慢工具模拟超过正常 P99 的延迟，确认其他工具仍可用；
2. 压满舱壁，确认新请求快速得到容量拒绝，且没有进入下游；
3. 压满线程池与有界队列，确认没有无界增长或静默丢弃；
4. 触发超时，确认底层客户端也能在更短时间内结束，并检查副作用未知状态；
5. 触发可重试异常，确认总尝试次数包含首次调用且不超过总时间预算；
6. 触发业务异常，确认不会重试也不会计入熔断失败；
7. 验证 `ToolContext`、认证、租户、MDC 与 trace 在信号量和线程池方案中的传播差异；
8. 在多实例环境验证总并发不会超过下游全局配额。

## 九、常见误区

| 误区 | 为什么不成立 |
| --- | --- |
| 配了熔断器就限制了并发 | 官方明确说明 CLOSED 状态下并发调用都会获准；并发限制属于 Bulkhead |
| 配了超时，任务一定停止 | 超时只证明调用者没有按时拿到结果；取消能否终止底层工作取决于实现 |
| 重试能提高所有工具成功率 | 重试会增加负载；不可幂等写操作还可能重复产生副作用 |
| 信号量舱壁能隔离线程池 | 它只限制许可数，工具仍在调用者线程执行 |
| 固定线程池舱壁让同步 Spring AI 工具完全非阻塞 | `ToolCallback` 仍需同步返回字符串，上层若等待结果仍可能占线程 |
| 队列越大越不容易失败 | 大队列把拒绝变成长排队，增加尾延迟与过期任务 |
| 每个工具各配一个最大并发即可 | 共享同一连接池或下游配额的工具可能合计超额 |
| Agent 自己看到异常后决定重试即可 | 模型无法可靠判断幂等性、剩余预算和副作用是否已发生 |

## 十、最终工程建议

1. **按下游资源和故障域建立舱壁。** 不要只按 Controller 或会话隔离。
2. **同步 Spring AI 工具优先从信号量舱壁起步。** 设置 `maxWaitDuration: 0`，先获得可预测的快速拒绝行为。
3. **必须同时配置底层客户端超时。** Agent 总超时、工具超时、HTTP / JDBC 超时从外到内逐层缩短。
4. **把重试当成新增负载。** 只重试瞬态失败；写操作依赖稳定幂等键和结果查询能力。
5. **熔断器与舱壁同时存在时明确异常分类。** 不把本地容量拒绝误算为下游故障。
6. **固定线程池舱壁只使用有界小队列。** 显式处理跨线程上下文，并验证同步 `ToolCallback` 的等待成本。
7. **结构化反馈工具失败。** 容量不足、超时未知、熔断开路、瞬态失败和业务拒绝必须区分。
8. **用压测决定容量。** 根据连接池、下游配额、实例数、P95 / P99 耗时和可接受排队时间调整，不照抄默认值。

## 十一、来源与核验状态

以下链接均为官方或项目维护方的一手资料，核验日期均为 **2026-10-29**：

### Spring AI 官方

- [Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI ToolCallingAdvisor](https://docs.spring.io/spring-ai/reference/api/tools/tool-calling-advisor.html)

### Resilience4j 官方

- [Resilience4j Bulkhead](https://resilience4j.readme.io/docs/bulkhead)
- [Resilience4j Retry](https://resilience4j.readme.io/docs/retry)
- [Resilience4j CircuitBreaker](https://resilience4j.readme.io/docs/circuitbreaker)
- [Resilience4j TimeLimiter](https://resilience4j.readme.io/docs/timeout)
- [Resilience4j Spring Boot Getting Started](https://resilience4j.readme.io/docs/getting-started-3)

### Java 官方

- [Java SE 8 `Semaphore`](https://docs.oracle.com/javase/8/docs/api/java/util/concurrent/Semaphore.html)
- [Java SE 8 `ThreadPoolExecutor`](https://docs.oracle.com/javase/8/docs/api/java/util/concurrent/ThreadPoolExecutor.html)
- [Java SE 8 `Future`](https://docs.oracle.com/javase/8/docs/api/java/util/concurrent/Future.html)

## 十二、不确定性与版本边界

- **来源事实：** 本次核验时 Spring AI 官方参考页显示 2.0.2，并明确说明 2.0 的工具循环架构替代了 1.x 中各 `ChatModel` 内部执行工具的方式。[Spring AI Tool Calling：Architecture Overview](https://docs.spring.io/spring-ai/reference/api/tools.html#_architecture_overview)
- **来源事实：** Resilience4j 官方入门页说明 Resilience4j 2 需要 Java 17；本文引用的 Java 并发原语语义来自 Java SE 8 API，但示例所需的 Resilience4j 主版本仍应与项目实际 JDK 和 Spring Boot 版本核对。[Resilience4j Introduction](https://resilience4j.readme.io/docs/getting-started)
- **工程推导：** 本文没有假设当前仓库已经使用特定 Resilience4j 版本，也没有验证项目依赖中的具体 API 签名。正式实现前应先检查项目 `pom.xml` 或 Gradle 依赖锁定版本，再以对应版本 Javadoc 和编译结果为准。
- **工程推导：** Spring AI 文档说明了工具执行边界和同步 `ToolCallback` 契约，但没有给出“Spring AI 工具应使用多少舱壁容量”的官方数值；文中的容量估算、错误分类、装饰顺序和默认选择均属于工程推导。
- **工程推导：** TimeLimiter 的取消配置不构成对任意 JDBC 驱动、HTTP 客户端、MCP 服务器或第三方 API 的强制终止保证。必须单独核验实际客户端和下游对中断、取消与幂等的支持。
