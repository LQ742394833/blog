---
title: AI Agent 分布式追踪入门：用 OpenTelemetry 串起模型、工具与异步任务
description: 为 Spring Boot Agent 建立可检索的 Trace，把模型调用、工具执行和异步恢复放进同一条工程链路。
date: 2026-08-23
tags:
  - AI Agent
  - LLM
  - Spring AI
  - OpenTelemetry
  - 可观测性
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L2-实战
articleType: practice
---

# AI Agent 分布式追踪入门：用 OpenTelemetry 串起模型、工具与异步任务

当 Agent 只调用一次模型时，日志还能勉强帮助排查问题。进入多轮规划后，一次用户请求可能经历多次模型调用、并行工具、消息队列和人工审批。此时最重要的问题不是“最终回答是什么”，而是“哪一轮、哪个工具、在什么上下文中做了什么”。

本文用 OpenTelemetry（简称 OTel）设计一条最小可用的 Agent Trace，并以 Spring Boot 伪代码说明埋点边界。示例关注工程思路，具体 Spring AI 与 OTel starter 的版本、属性名应以项目锁定版本的官方文档为准。

## 背景：为什么普通日志不够

日志通常按服务或线程切分，Agent 的一次运行却跨越多个边界：

| 边界 | 需要回答的问题 |
| --- | --- |
| 模型调用 | 使用了哪个模型、哪版提示词、消耗多少 Token？ |
| 工具调用 | 模型提出了什么参数，工具实际是否执行成功？ |
| 异步任务 | 消息出队后，是否仍属于同一条运行？ |
| 用户请求 | 哪个租户、哪个主体触发了这次运行？ |

Trace 用一个 `traceId` 表示整次 Agent 运行，用 `span` 表示阶段。日志保留详细文本，Trace 保存可聚合的低基数属性和耗时；二者通过 `traceId` 关联，而不是把完整 Prompt 复制进每条日志。

## 先理解三层数据

### 1. Trace 是运行边界

入口收到用户请求时创建根 Span，例如 `agent.run`。根 Span 的生命周期应覆盖计划、工具执行和最终验收，而不是只覆盖第一次 HTTP 请求。

### 2. Span 是可定位的步骤

建议至少划分：

```text
agent.run
├── agent.model_call (第 1 轮)
├── agent.tool_call (查询订单)
├── agent.model_call (第 2 轮)
└── agent.completion_check
```

每个 Span 记录开始/结束时间、状态和稳定属性。工具参数、模型输出等高基数或敏感内容应放到受控事件存储，并只在 Span 中记录引用 ID。

### 3. Context 是跨线程和消息的连接

OTel Context 不等于业务 `runId`，但二者应建立明确映射。同步调用通过当前线程上下文传播；异步消息则需要在生产端注入、消费端提取，并在消费完成后结束子 Span。不要把 `traceId` 直接拼进业务消息后就当作完整传播方案，应使用所选消息客户端的 OTel instrumentation 或标准 propagator。

## Spring Boot 中的最小实现

下面的代码展示边界，不绑定某个具体 starter 版本。`Tracer` 由项目使用的 OTel/Spring Boot 集成提供。

```java
/** Agent 运行编排器：负责建立运行级 Trace，并为模型与工具步骤创建子 Span。 */
public class AgentRunner {
    private final Tracer tracer;
    private final ChatClient chatClient;
    private final OrderTool orderTool;

    /** 执行一次 Agent 任务，并返回经过完成条件校验的结果。 */
    public String run(String runId, String tenantId, String goal) {
        Span runSpan = tracer.spanBuilder("agent.run").startSpan();
        try (Scope ignored = runSpan.makeCurrent()) {
            runSpan.setAttribute("agent.run_id", runId);
            runSpan.setAttribute("tenant.id", tenantId);
            Span modelSpan = tracer.spanBuilder("agent.model_call").startSpan();
            try (Scope scope = modelSpan.makeCurrent()) {
                modelSpan.setAttribute("gen_ai.operation.name", "chat");
                modelSpan.setAttribute("gen_ai.request.model", "configured-model");
                String decision = chatClient.prompt().user(goal).call().content();
                modelSpan.setStatus(StatusCode.OK);
                return decision;
            } catch (RuntimeException ex) {
                modelSpan.recordException(ex);
                modelSpan.setStatus(StatusCode.ERROR);
                throw ex;
            } finally {
                modelSpan.end();
            }
        } finally {
            runSpan.end();
        }
    }
}
```

生产实现应为每次工具执行再创建 `agent.tool_call` 子 Span，并记录有限枚举的工具名、调用 ID、结果状态和耗时。模型响应中的 `usage`（若供应商返回）可转换为输入/输出 Token 属性；缺失时不要伪造为 0。

## 异步任务如何续上同一条链路

审批或长任务提交消息时注入当前 Context，消费时提取并创建 `agent.resume` Span。具体 API 随消息客户端 instrumentation 变化，核心流程如下：

```java
Context context = Context.current();
propagator.inject(context, message.headers(), HeaderSetter.INSTANCE);
queue.send(message);

Context extracted = propagator.extract(Context.current(), message.headers(), HeaderGetter.INSTANCE);
try (Scope scope = extracted.makeCurrent();
     Span span = tracer.spanBuilder("agent.resume").setSpanKind(SpanKind.CONSUMER).startSpan()) {
    resumeAgent(message.runId());
}
```

消息可能重复、延迟或乱序，因此 Trace 关联不能替代业务幂等键、租约和状态版本校验。跨服务追踪成功但业务状态拒绝，仍应记录为一次有价值的失败 Span。

## 适用与不适用场景

适合多轮 Tool Calling、跨服务 Agent、异步审批/队列恢复，以及需要按租户和模型统计延迟与成本的系统。不适合只有一次模型调用的内部脚本，或不能接受任何遥测数据离开进程的高敏环境；后者可保留本地结构化事件和指标。

## 常见坑与实践建议

1. 不要把完整 Prompt、Token、Cookie 或业务对象写入 Span 属性；应脱敏、截断，或只记录内容哈希与外部引用。
2. 不要只埋模型 Span；工具名、调用 ID、结果状态和耗时才是解释副作用与延迟的关键。
3. 异步消费应传播消息 Context，并用 `agent.resume` 标注恢复阶段；Trace 不替代幂等与状态校验。
4. 错误、超时和高风险工具调用可强制保留，普通成功运行按比例采样。
5. 优先参考 OpenTelemetry GenAI 语义约定；对尚未稳定的字段集中封装并注明版本。

## 小结

Agent 可观测性的最小闭环是：根 Span 表示一次运行，模型和工具 Span 表示可定位步骤，消息 Context 负责跨异步边界传播，业务审计和 Trace 各司其职。先建立稳定边界和低基数属性，再按成本与合规要求决定采样和内容保留策略。

## 参考资料

- [OpenTelemetry GenAI 语义约定](https://opentelemetry.io/docs/specs/semconv/gen-ai/)
- [OpenTelemetry Context 传播](https://opentelemetry.io/docs/concepts/context-propagation/)
- [Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI MCP 概览](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-overview.html)
- [Model Context Protocol Architecture](https://modelcontextprotocol.io/docs/concepts/architecture)
