---
title: Spring AI Agent 并发工具调用治理入门：并行不是越多越快
description: 面向 Java 开发者讲清 Agent 并发工具调用的边界、幂等、超时、限流与失败隔离。
date: 2026-08-04
tags:
  - Spring AI
  - AI Agent
  - Tool Calling
  - 工程化
category: 工具调用与执行边界
domain: tool-calling-execution
level: L2-实战
articleType: practice
---

# Spring AI Agent 并发工具调用治理入门：并行不是越多越快

当模型在一次响应中提出多个独立工具调用时，服务端可以并行执行它们。但并发会放大数据库连接、第三方配额和重复执行风险。本文用 Spring Boot / Spring AI 的思路，建立一套可控的并发工具执行边界。

## 背景与问题

传统聊天接口通常是“请求模型、返回文本”。Agent 则可能先让模型选择工具，再执行工具并把结果交回模型。一个规划步骤里可能同时需要查询订单、库存和物流。如果仍然串行执行，延迟接近三个接口耗时之和；如果无上限地并行，又可能打满线程池或触发供应商 429。

并发治理要回答四个问题：哪些调用真的独立？最多同时执行多少个？失败后能否安全重试？用户取消后如何停止后续工作？

## 小白先理解三个概念

### 工具调用不等于业务提交

查询天气、读取库存是天然的读操作；创建退款、发送邮件会产生副作用。模型只能提出意图，最终是否执行仍由应用服务决定。副作用工具应经过审批、幂等键和审计。

### 并行度是资源预算

并发度不是模型参数，而是应用侧的资源策略。它同时受应用线程池、数据库连接池、下游 QPS 和单次 Agent 预算约束。建议按工具类型设置更小的信号量，而不是共享一个无限线程池。

### 部分成功是正常状态

三个工具中两个成功、一个超时，并不代表整轮必须重跑。应用应把每个调用的状态（成功、失败、取消、超时）结构化返回，让模型或业务层决定下一步。

## 适用与不适用场景

适合并行：多个只读查询之间没有数据依赖，且下游允许并发。

不适合并行：后一个调用依赖前一个结果；多个写操作更新同一聚合；调用顺序本身就是业务规则；供应商明确要求串行或严格限流。

## 工程落地思路

### 1. 先声明工具的执行属性

在代码评审或注册表中标记 `READ_ONLY`、`IDEMPOTENT_WRITE`、`NON_IDEMPOTENT_WRITE`。只有前两类允许进入并行组，最后一类默认串行并要求人工审批。

### 2. 使用受控线程池和每类信号量

下面示例展示“最多四个工具并行、库存查询最多两个并行”的基本边界。业务代码仍需在工具内部完成权限校验，不应把权限交给模型判断。

```java
@Configuration
public class AgentToolExecutorConfig {
    /** Agent 工具执行线程池，限制队列长度，避免下游变慢时无限堆积任务。 */
    @Bean("agentToolExecutor")
    public ThreadPoolTaskExecutor agentToolExecutor() {
        ThreadPoolTaskExecutor executor = new ThreadPoolTaskExecutor();
        executor.setCorePoolSize(4);
        executor.setMaxPoolSize(4);
        executor.setQueueCapacity(16);
        executor.setThreadNamePrefix("agent-tool-");
        executor.initialize();
        return executor;
    }
}
```

```java
/** 并行执行只读工具，并保留每个调用的独立结果。 */
public CompletableFuture<ToolResult> executeReadTool(
        ToolInvocation invocation,
        Executor executor,
        Semaphore inventoryLimit) {
    return CompletableFuture.supplyAsync(() -> {
        boolean inventoryTool = "queryInventory".equals(invocation.name());
        try {
            if (inventoryTool) {
                inventoryLimit.acquire();
            }
            return toolRegistry.invoke(invocation);
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("工具执行被中断", exception);
        } finally {
            if (inventoryTool) {
                inventoryLimit.release();
            }
        }
    }, executor).orTimeout(3, TimeUnit.SECONDS);
}
```

生产实现还应把 `invocationId` 作为幂等键传给写工具，并在日志中记录工具名、耗时、结果状态和追踪 ID，禁止记录完整提示词或敏感参数。

### 3. 在交回模型前做结果裁剪

工具结果应限制字段和大小，例如库存只返回 SKU、数量和更新时间。超大结果会增加上下文费用，也会让模型更难判断。失败结果使用稳定的错误码（如 `TIMEOUT`、`RATE_LIMITED`），不要把 Java 堆栈直接放进提示词。

### 4. 把取消传播到下游

HTTP 客户端、数据库查询和异步任务都要绑定请求的取消信号。用户断开 SSE 后，不应继续执行尚未开始的工具；已经提交的写操作则必须依靠幂等和补偿机制收尾。

## 常见坑

1. **把所有工具都 `parallelStream()`**：公共 ForkJoinPool 不受业务配额控制，容易与其他请求互相影响。
2. **超时后立即重试写操作**：网络超时不代表服务端未执行，必须先用幂等键查询结果。
3. **只限制 Agent 总超时**：单个工具卡住会占满线程，应该同时设置单调用超时和并发上限。
4. **让模型决定是否跳过权限**：租户、用户和数据范围必须由服务端身份上下文计算。
5. **失败后整轮重跑**：会重复执行已成功的副作用工具，应按调用状态增量恢复。

## 实践建议

- 为每个工具维护“并发上限、超时、重试策略、幂等要求、数据敏感级别”配置。
- 用 Micrometer 记录并发占用、排队时长、超时率、429 比例和部分成功率。
- 在测试中固定模型输出，覆盖依赖关系、取消、重复投递和下游限流场景。
- 先以只读工具验证并行框架，再逐步引入写工具和审批流程。

## 总结

Agent 并发的核心不是创建更多线程，而是把工具调用当作受预算约束的业务任务：先判断依赖，再限制并发，区分读写，保证幂等，传播取消，并让部分失败可观察、可恢复。

## 参考资料

- [Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring Framework Task Execution](https://docs.spring.io/spring-framework/reference/integration/scheduling.html)
- [Java CompletableFuture API](https://docs.oracle.com/en/java/javase/17/docs/api/java.base/java/util/concurrent/CompletableFuture.html)
- [Java Semaphore API](https://docs.oracle.com/en/java/javase/17/docs/api/java.base/java/util/concurrent/Semaphore.html)
- [OWASP LLM Top 10](https://owasp.org/www-project-top-10-for-large-language-model-applications/)
