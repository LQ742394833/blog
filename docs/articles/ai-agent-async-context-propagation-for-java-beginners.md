---
title: AI Agent 异步上下文传播入门：别让 traceId、租户和取消信号在 CompletableFuture 里丢失
description: 面向 Java 与 Spring Boot 开发者，讲清 AI Agent 异步编排中 ThreadLocal、Reactor Context 和显式任务上下文的边界，建立可追踪、可隔离、可取消的执行链路。
date: 2026-10-18
tags:
  - AI Agent
  - Spring Boot
  - Spring AI
  - 异步编程
  - 可观测性
  - 工程化
category: Agent 架构与编排
domain: agent-architecture
level: L3-进阶
articleType: deep-dive
---

# AI Agent 异步上下文传播入门：别让 traceId、租户和取消信号在 CompletableFuture 里丢失

一个 Agent 请求通常不会只调用一次模型：它可能先检索，再调用工具，再把结果交给模型总结。为了降低接口延迟，我们很容易把这些步骤放进线程池、`CompletableFuture` 或 Reactor 流中。

问题也随之出现：主线程里明明有 `traceId`、租户 ID 和用户权限，异步任务一换线程就找不到；日志无法串联，工具可能读错租户数据，客户端已经断开后模型调用还在继续消耗成本。

这篇文章不讨论“怎样把所有变量自动塞进线程池”，而是建立一个更可靠的边界：**追踪上下文用于关联观测，业务上下文用于授权隔离，取消信号用于停止工作；三者可以协同，但不能混成一个万能的 `ThreadLocal`。**

## 一、背景：Agent 的一次请求为什么会跨越很多线程

典型的 Spring Boot Agent 链路可能是：

```text
HTTP 请求线程
  ├─ 异步检索知识库
  ├─ 调用模型
  ├─ 并行调用两个只读工具
  └─ 汇总结果并流式返回
```

在同步代码里，`ThreadLocal` 看起来很好用。日志框架、链路追踪组件也常用它保存“当前请求”的信息。但线程池会复用线程，`CompletableFuture.supplyAsync` 默认还可能使用公共线程池；因此，不能假设提交任务的线程和执行任务的线程相同。

Spring Framework 文档也明确指出：`ThreadLocal` 在同一线程内可以自然工作，跨异步线程则需要额外传播；对于 Reactor 链，应该使用 Reactor `Context`。Micrometer Context Propagation 提供了跨 `ThreadLocal`、Reactor Context 等上下文机制的桥接能力。

## 二、先分清三种上下文

| 上下文 | 典型内容 | 主要用途 | 是否适合直接决定权限 |
| --- | --- | --- | --- |
| 追踪上下文 | traceId、spanId、采样标记 | 日志、链路追踪、耗时分析 | 不适合 |
| 业务上下文 | tenantId、userId、requestId、数据区域 | 数据隔离、审计、业务关联 | 可以，但应由服务端可信来源建立 |
| 控制上下文 | deadline、取消标记、预算 | 超时、取消、资源边界 | 只能控制执行，不代表身份 |

最危险的设计是：把 `tenantId`、权限列表、取消标记和 trace 信息都塞进一个自定义 `ThreadLocal`，然后认为“传过去就安全”。实际上，传播解决的是可见性，不解决真实性、授权和生命周期。

## 三、推荐的工程边界：任务上下文显式传，追踪上下文交给基础设施

业务层可以定义一个只包含本次运行必要信息的不可变对象：

```java
/**
 * AI Agent 单次运行的业务上下文。
 *
 * 该对象只携带服务端已经确认的租户、用户和截止时间，供异步步骤显式传递。
 * 它不承担链路追踪，也不替代 Spring Security 的认证授权上下文。
 */
public record AgentRunContext(
        String runId,
        String tenantId,
        String userId,
        Instant deadline
) {
}
```

工具执行时仍然要在服务端完成授权，而不是相信模型传入的租户字段：

```java
/**
 * 只读订单工具。
 *
 * 工具使用服务端传入的 AgentRunContext 进行租户隔离，模型只能提供订单号，
 * 不能通过参数选择任意租户。
 */
@Component
public class OrderQueryTool {

    private final OrderRepository orderRepository;

    public OrderQueryTool(OrderRepository orderRepository) {
        this.orderRepository = orderRepository;
    }

    /**
     * 查询当前 Agent 运行所属租户下的订单。
     *
     * @param orderNo 模型从用户问题中提取的订单号
     * @param context 服务端确认的运行上下文
     * @return 当前租户可见的订单摘要
     */
    public OrderSummary query(String orderNo, AgentRunContext context) {
        return orderRepository.findSummaryByTenantIdAndOrderNo(
                context.tenantId(), orderNo);
    }
}
```

这里的关键点是：`tenantId` 不出现在模型可控的工具参数里；工具把它作为服务端上下文使用。

## 四、`CompletableFuture` 中怎么传播

对于阻塞式 Spring MVC 或普通线程池任务，建议显式传递业务上下文，并使用经过配置的任务执行器。不要直接依赖公共线程池：

```java
/**
 * Agent 异步编排服务。
 *
 * 负责并行执行独立的只读步骤，并在每个步骤开始前检查截止时间。
 */
@Service
public class AgentWorkflowService {

    private final Executor agentExecutor;
    private final KnowledgeSearchService knowledgeSearchService;
    private final OrderQueryTool orderQueryTool;

    /**
     * 并行执行检索和订单查询。
     *
     * @param question 用户问题
     * @param orderNo 订单号
     * @param context 本次运行的服务端业务上下文
     * @return 两个步骤的结果
     */
    public CompletableFuture<AgentFacts> collectFacts(
            String question, String orderNo, AgentRunContext context) {
        CompletableFuture<String> documents = CompletableFuture.supplyAsync(() -> {
            checkDeadline(context);
            return knowledgeSearchService.search(context.tenantId(), question);
        }, agentExecutor);

        CompletableFuture<OrderSummary> order = CompletableFuture.supplyAsync(() -> {
            checkDeadline(context);
            return orderQueryTool.query(orderNo, context);
        }, agentExecutor);

        return documents.thenCombine(order, AgentFacts::new);
    }

    /**
     * 在外部调用开始前检查本次运行是否已经超过服务端截止时间。
     *
     * @param context 本次运行的控制边界
     */
    private void checkDeadline(AgentRunContext context) {
        if (Instant.now().isAfter(context.deadline())) {
            throw new AgentRunTimeoutException(context.runId());
        }
    }
}
```

注意：截止时间检查只能阻止“下一步开始”，不能自动中断已经发出的 HTTP 请求。真正的取消还需要把取消信号传给下游客户端，并在模型、检索和工具客户端支持的地方调用取消机制。

## 五、Reactor 链中不要把业务数据藏进 `ThreadLocal`

如果使用 `Flux`、`Mono` 或流式 ChatClient，Reactor `Context` 更适合承载与响应式链绑定的上下文：

```java
public Flux<String> streamAnswer(String question, AgentRunContext context) {
    return chatClient.prompt()
            .user(question)
            .stream()
            .content()
            .doOnEach(signal -> {
                if (signal.isOnNext()) {
                    log.debug("Agent 流式片段已生成，runId={}", context.runId());
                }
            })
            .contextWrite(reactorContext -> reactorContext
                    .put("agent.runId", context.runId())
                    .put("agent.tenantId", context.tenantId()));
}
```

`contextWrite` 影响的是 Reactor 链，不等于把值写入当前线程的 `ThreadLocal`。如果某个日志组件只从 `ThreadLocal` 取 trace 信息，应使用 Micrometer 的上下文传播机制完成桥接，并先确认项目中的 tracing 配置，而不是在每个回调里手工复制 traceId。

## 六、Spring AI 观测为什么依赖这条边界

Spring AI 会为 `ChatClient`、Advisor、ChatModel、EmbeddingModel 和 VectorStore 记录 Micrometer observation。工具调用也有 `spring.ai.tool` 观测，并可传播追踪信息。

因此，一次 Agent 运行至少应能回答：

1. 哪个用户、哪个租户发起了运行？
2. 哪个 trace 下发生了模型调用和工具调用？
3. 哪一步耗时最长，是否在截止时间后仍继续工作？
4. 客户端断开后，后台任务是否被取消或进入明确的收尾状态？

日志中只放低敏业务标识，例如 `runId`、脱敏后的租户标识和工具名。不要默认打开 Prompt、Completion 或工具参数的完整导出；Spring AI 文档说明这些内容可能包含敏感信息，相关记录默认关闭。

## 七、常见坑

### 1. 只在入口设置 `ThreadLocal`

异步线程不一定继承入口线程状态。即使使用 `InheritableThreadLocal`，线程池复用也会让旧值残留或新值不更新。它不能替代明确的任务上下文。

### 2. 把模型传入的 tenantId 当成授权依据

模型输出是非可信输入。租户、用户和权限应来自认证后的服务端上下文，工具再用它拼接查询条件或调用下游接口。

### 3. 只设置超时，不处理取消

`orTimeout` 或网关超时可能只让调用方先返回，后台模型请求仍在消耗资源。要区分“调用方超时”和“执行任务已停止”，并把状态写入可查询的运行记录。

### 4. 为了排查问题打开完整 Prompt 日志

完整 Prompt 可能包含个人信息、内部文档和密钥片段。优先记录哈希、版本号、token 用量和长度；确需采样原文时，也要做脱敏、访问控制和保留期限限制。

### 5. 在异步回调里重复创建 Span

如果 Spring Boot、Micrometer Tracing 和 Spring AI 已经配置好观测，先确认已有 observation 的父子关系，再决定是否新增自定义 Span。重复包裹会让链路变长但信息变少。

## 八、落地检查清单

- 为每次 Agent 运行生成不可变 `runId`，并持久化状态、截止时间和最终结果。
- 将 `tenantId`、`userId` 等业务上下文作为方法参数或不可变任务对象显式传递。
- 使用专用 `TaskExecutor`，设置队列、并发和拒绝策略，不使用公共线程池承载生产 Agent。
- 对模型、检索和工具调用分别设置超时，并定义取消后的状态转移。
- 用 Spring AI/Micrometer observation 关联模型、工具和向量库调用，不把完整内容默认写入日志。
- 用集成测试验证“切换线程后租户不变、客户端取消后任务可观察、旧任务不会复用新请求上下文”。

## 总结

AI Agent 的异步问题，本质不是“少传了一个 traceId”，而是没有区分不同信息的责任边界：追踪上下文交给观测基础设施，业务上下文显式传递并由服务端建立，取消和预算作为执行控制信号单独管理。

这样设计后，Agent 才能在并行检索、工具调用和流式输出之间保持可追踪、可隔离、可停止，而不是靠线程池里碰巧还存在的几个变量维持正确性。

## 参考资料

- [Spring Framework：异步请求与 Context Propagation](https://docs.spring.io/spring-framework/reference/web/webmvc/mvc-ann-async.html)
- [Spring Framework：WebFlux WebClient Context](https://docs.spring.io/spring-framework/reference/web/webflux-webclient/client-context.html)
- [Micrometer Context Propagation](https://docs.micrometer.io/context-propagation/reference/)
- [Spring AI：Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
- [Spring AI：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
