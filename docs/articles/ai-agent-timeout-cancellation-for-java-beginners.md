---
title: AI Agent 超时与取消入门：给每次运行设置截止时间和资源边界
description: 面向 Java 与 Spring Boot 开发者，讲清 Agent 为什么需要超时、取消和预算边界，并用 Java 并发与 Spring Boot 代码实现可控的 Agent 执行。
date: 2026-07-28
tags:
  - AI Agent
  - LLM
  - Spring AI
  - 超时治理
category: Agent 架构与编排
domain: agent-architecture
level: L2-实战
articleType: practice
---

# AI Agent 超时与取消入门：给每次运行设置截止时间和资源边界

## 背景：Agent 不是普通的单次 HTTP 请求

一个普通的聊天接口通常是“调用一次模型，返回一次文本”。Agent 则可能经历规划、检索、调用工具、再次让模型判断等多个回合。只要其中一个工具卡住，整个请求就可能一直占用线程、连接和模型额度。

这会带来三个很实际的问题：

- 用户已经关闭页面，服务端仍在继续调用模型和业务系统；
- 某个工具超时后，Agent 盲目重试，形成重复扣款或重复写入；
- 没有总预算时，模型不断产生下一步，延迟和成本不可预测。

因此，Agent 的运行契约不应只有“输入和输出”，还应包含**截止时间、取消信号、最大回合数和最大工具调用次数**。

## 先理解三个边界

### 1. 超时是截止时间，不是“每一步都等这么久”

建议在入口计算一个绝对截止时间 `deadline`，后续每个节点都根据剩余时间计算自己的等待上限。这样即使前一步已经消耗了 8 秒，后一步也不会再重新获得完整的 10 秒。

### 2. 取消是协作信号

`Future.cancel(true)` 只能向任务发送中断请求，不能保证正在执行的网络客户端立即停止。工具实现必须主动响应中断，并将取消继续传递给 HTTP 客户端、数据库查询或消息消费端。

### 3. 预算是业务约束

超时只能限制墙上时间，不能限制 Agent 在短时间内调用几十次工具。回合数、工具次数、输入输出 Token 预算应在运行上下文中显式记录，并在每次循环前检查。

## 一个适合入门的运行上下文

下面的对象只保存本次运行的边界，不负责执行业务动作。把边界集中管理，便于日志、指标和测试复用。

```java
/**
 * Agent 单次运行的资源边界和取消状态。
 * 适用于需要跨多个模型回合、工具调用的同步或异步工作流。
 */
public final class AgentRunContext {

    private final Instant deadline;
    private final AtomicBoolean cancelled = new AtomicBoolean(false);
    private final int maxTurns;
    private final int maxToolCalls;
    private int turns;
    private int toolCalls;

    /**
     * 创建运行上下文。
     * @param timeout 允许本次 Agent 使用的总时长
     * @param maxTurns 最大模型回合数
     * @param maxToolCalls 最大工具调用次数
     */
    public AgentRunContext(Duration timeout, int maxTurns, int maxToolCalls) {
        this.deadline = Instant.now().plus(timeout);
        this.maxTurns = maxTurns;
        this.maxToolCalls = maxToolCalls;
    }

    /** 检查运行是否仍然允许继续。 */
    public void checkCanContinue() {
        if (cancelled.get()) {
            throw new CancellationException("Agent 运行已取消");
        }
        if (Instant.now().isAfter(deadline)) {
            throw new TimeoutException("Agent 已超过截止时间");
        }
        if (turns >= maxTurns) {
            throw new IllegalStateException("Agent 已达到最大回合数");
        }
    }

    /** 记录一次模型回合，并在超限时直接失败。 */
    public void beginTurn() {
        checkCanContinue();
        turns++;
    }

    /** 记录一次工具调用，并在超限时直接失败。 */
    public void beginToolCall() {
        checkCanContinue();
        if (++toolCalls > maxToolCalls) {
            throw new IllegalStateException("Agent 已达到最大工具调用次数");
        }
    }

    /** 请求取消本次运行。 */
    public void cancel() {
        cancelled.set(true);
    }

    /** 返回当前剩余时间，供下游客户端设置超时。 */
    public Duration remaining() {
        return Duration.between(Instant.now(), deadline).isNegative()
                ? Duration.ZERO : Duration.between(Instant.now(), deadline);
    }
}
```

示例中的 `TimeoutException`、`CancellationException` 需要按项目实际异常体系处理。关键点是：边界检查失败应让调用方明确知道运行被终止，而不是伪造一个“模型回答”。

## 在 Spring Boot 服务中传递截止时间

入口服务负责创建上下文，Agent 循环在每个模型回合和工具调用前检查。下面用伪造的 `modelClient` 表示模型客户端，真实项目中可替换为 Spring AI 的 `ChatClient` 或项目已有适配器。

```java
/**
 * 工单 Agent 服务，负责控制模型回合和工具执行的生命周期。
 */
@Service
public class TicketAgentService {

    /**
     * 执行一次工单分析。
     * @param ticketId 工单标识
     * @param timeout 本次运行的总截止时间
     * @return Agent 的最终结果
     */
    public TicketResult run(String ticketId, Duration timeout) {
        AgentRunContext context = new AgentRunContext(timeout, 6, 8);
        AgentState state = AgentState.start(ticketId);

        while (!state.isFinished()) {
            context.beginTurn();
            ModelDecision decision = modelClient.next(state, context.remaining());

            if (decision.isFinalAnswer()) {
                return state.finish(decision.answer());
            }

            context.beginToolCall();
            // MAIN：工具必须接收剩余时间，不能自行使用一个更长的固定超时。
            ToolResult result = toolRegistry.execute(
                    decision.toolName(), decision.arguments(), context.remaining());
            state = state.apply(result);
        }

        throw new IllegalStateException("Agent 在达到边界前未生成结果");
    }
}
```

工具层仍要设置自己的最小超时。例如剩余时间只有 300 毫秒时，不应再发起一个默认 30 秒的 HTTP 请求：

```java
/** 调用外部工单系统，并把 Agent 的截止时间传递给 HTTP 客户端。 */
public TicketDetail queryTicket(String ticketId, Duration remaining) {
    if (remaining.isZero() || remaining.isNegative()) {
        throw new TimeoutException("没有足够时间查询工单");
    }
    Duration requestTimeout = remaining.compareTo(Duration.ofSeconds(3)) > 0
            ? Duration.ofSeconds(3) : remaining;
    return ticketClient.get(ticketId, requestTimeout);
}
```

## HTTP 断开时怎样取消

对于同步 MVC 接口，客户端断开通常意味着响应写入失败，但不能自动中断已经提交给线程池的任务。可以保存运行句柄，在请求生命周期结束时发出取消信号；异步框架则应使用框架提供的取消回调。

```java
/**
 * 保存运行句柄，供断开连接或管理端主动取消。
 */
@Component
public class AgentRunRegistry {
    private final ConcurrentMap<String, AgentRunContext> runs = new ConcurrentHashMap<>();

    /** 注册运行上下文。 */
    public void register(String runId, AgentRunContext context) {
        runs.put(runId, context);
    }

    /** 取消指定运行；运行不存在时直接暴露调用错误。 */
    public void cancel(String runId) {
        AgentRunContext context = runs.get(runId);
        if (context == null) {
            throw new IllegalArgumentException("Agent 运行不存在：" + runId);
        }
        context.cancel();
    }
}
```

取消只解决“后续不再开始新步骤”。已经提交给外部系统的写操作仍需使用幂等键和业务补偿，不能把取消误认为回滚。

## 适用与不适用场景

| 场景 | 建议 |
| --- | --- |
| 客服工单、报表生成、知识库问答 | 设置总截止时间，并限制模型回合和工具次数 |
| 需要等待人工审批的流程 | 将等待拆成持久化状态，不要占用 HTTP 请求线程 |
| 秒级实时对话 | 优先使用固定工作流和流式响应，Agent 只负责少量路由 |
| 资金扣款、库存扣减等强一致写操作 | 不要依赖模型决定重试；使用确定性的业务服务、幂等键和审批 |
| 可离线运行的批量任务 | 使用队列和持久化运行记录，不把超长任务绑在浏览器请求上 |

## 常见坑

1. **只给模型请求设置超时**：工具、数据库和消息系统仍可能无限等待。
2. **每个节点重新计时**：局部超时相加后，总耗时会远超产品承诺。
3. **捕获所有异常并继续循环**：超时和取消被吞掉后，Agent 可能在错误状态上继续调用工具。
4. **把线程中断当作事务回滚**：中断不会撤销已经发送到外部系统的请求。
5. **只限制 Token，不限制回合**：短输入也可能触发大量工具调用，必须同时设置次数和时间边界。
6. **取消后仍写入最终答案**：结果应带有 `CANCELLED` 或 `TIMED_OUT` 状态，避免让用户误以为任务成功。

## 实践建议

- 先为每个 Agent 定义运行契约：总时长、最大回合、最大工具次数和允许的副作用。
- 将 `runId`、当前回合、工具名称、剩余时间和结束原因写入日志或 Trace，便于定位慢点。
- 对只读工具可以有限重试；对写工具必须先确认幂等策略，再决定是否重试。
- 超时、取消、预算耗尽应是可观测的业务状态，不要都映射成 500 错误。
- 测试至少覆盖：模型慢、工具慢、客户端取消、达到最大回合、外部写入成功后本地超时。

## 总结

可上线的 Agent 不只是“能自主调用工具”，还要能在规定时间和资源内结束。用绝对截止时间统一约束模型与工具，用取消信号停止后续步骤，用回合数和工具次数防止失控，再用幂等和持久化处理已经发生的副作用，Java / Spring Boot 团队就能把 Agent 从演示代码推进到可运营的服务。

## 参考资料

- [Spring AI 官方文档：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring Framework 官方文档：Task Execution and Scheduling](https://docs.spring.io/spring-framework/reference/integration/scheduling.html)
- [Java SE API：Future.cancel](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/concurrent/Future.html#cancel(boolean))
- [Google SRE Book：Handling Overload](https://sre.google/sre-book/handling-overload/)
