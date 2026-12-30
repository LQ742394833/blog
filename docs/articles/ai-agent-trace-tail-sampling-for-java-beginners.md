---
title: AI Agent 轨迹采样入门：为什么只保留 10% 请求会漏掉最重要的失败
description: 面向 Java 与 Spring Boot 初学者，讲清 Agent 头部采样、尾部采样、敏感字段治理、Collector 容量规划与审计边界。
date: 2026-11-11
tags:
  - AI Agent
  - LLM
  - Spring AI
  - OpenTelemetry
  - Tail Sampling
  - 可观测性
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI Agent 轨迹采样入门：为什么只保留 10% 请求会漏掉最重要的失败

Agent 一次运行可能包含多轮模型调用、数据库查询、外部 API、人工审批和异步恢复。全量保存这些 Trace，存储成本和敏感数据风险都很高；但如果在请求开始时随机保留 10%，最终报错、超时或调用高风险工具的轨迹也可能被提前丢掉。

真正要解决的不是“采样率设多少”，而是：**哪些运行必须保留，什么时候才有足够信息作出决定，以及每条轨迹允许记录什么。**

本文给出一套适合 Spring Boot Agent 的分层方案：应用先做字段最小化，再把候选 Trace 送到 OpenTelemetry Collector；Collector 看到最终结果后，完整保留错误、慢运行、高风险工具和人工接管轨迹，只对普通成功运行按比例抽样。

> 版本与边界说明：本文依据 2026-11-11 可访问的 OpenTelemetry 与 Spring AI 官方资料。OpenTelemetry Collector Contrib 的 `tailsamplingprocessor` 当前标记为 Beta，配置字段和策略组合语义可能随版本变化，生产使用前必须锁定版本并核对该版本文档。

## 一、背景：Agent Trace 为什么更难采样

普通 HTTP 请求往往很快结束。Agent 运行则可能包含这样的链路：

```text
接收目标 -> 模型规划 -> 查询库存 -> 修正计划 -> 创建订单
        -> 等待审批 -> 恢复执行 -> 最终回答
```

问题通常要到后半段才暴露：工具超时、审批拒绝、模型进入循环，或者高风险写操作虽然成功，却需要保留完整排障证据。请求刚开始时，我们还不知道这些结果。

固定比例采样只能回答“随机保留多少”，不能回答“哪些重要运行绝不能漏”。

## 二、小白先分清四件事

| 概念 | 解决的问题 | 不负责什么 |
| --- | --- | --- |
| 记录 | Span 中写哪些属性和事件 | 不决定最终是否保存 |
| 采样 | 哪些 Trace 进入后续存储 | 不会自动脱敏 |
| 导出 | 数据发送到哪个 Collector 或后端 | 不保证业务审计完整性 |
| 审计 | 证明谁在何时执行了什么业务操作 | 不应依赖可丢弃的 Trace |

最关键的顺序是：**先决定能记录什么，再决定保留哪些 Trace。** 如果 Prompt、工具参数或客户数据已经写进 Span，即使采样器后来丢弃它们，敏感内容仍然经过了应用和遥测处理链。

Spring AI 默认不导出 Prompt、Completion、工具参数和工具结果正文，正是因为这些内容可能很大且敏感。不要为了排障方便直接全局打开内容记录。

## 三、头部采样与尾部采样

### 1. 头部采样：开始时就决定

头部采样在 Trace 开始时作出决定。`ParentBased` 采样器会在存在父 Span 时遵循父级决定，没有父 Span 时再委托给根采样器。

它的优点是简单、成本可预测，适合普通成功请求按固定比例采样；缺点是决策时还不知道最终状态。

```text
请求开始 -> 随机决定不采样 -> 后续发生错误 -> 已经无法恢复完整轨迹
```

### 2. 尾部采样：看到结果后再决定

尾部采样会让 Collector 暂存同一 Trace 的 Span，等待一段时间后，再根据状态、延迟和属性判断是否保留。

```text
收集同一 Trace 的 Span -> 等待决策窗口
  -> 检查错误、耗时、风险等级、审批结果
  -> 全量保留重要 Trace / 按比例保留普通成功 Trace
```

它能识别最终错误和业务结果，但 Collector 必须维护状态并占用内存。`decision_wait`、单位时间进入的 Trace 数、单条 Trace 大小和 `num_traces` 会共同影响容量。

## 四、适用场景与不适用场景

### 适合尾部采样

- 一次 Agent 运行包含多次模型调用、工具执行或异步步骤；
- 全量 Trace 成本不可接受，但错误和高风险行为必须尽量保留；
- 已部署 OpenTelemetry Collector，并能监控其容量和过早丢弃指标；
- 团队能提供稳定的结果、风险和审批属性。

### 暂时不适合

- 流量很低，全量保存的成本可以接受；
- 只是一次同步模型调用，没有工具和业务副作用；
- 无法保证同一 Trace 的 Span 进入同一个 Collector 实例；
- 目标是不可抵赖审计，而不是故障定位和性能分析。

小规模系统应优先全量记录低敏感元数据。只有真实成本或容量成为问题后，再引入尾部采样，避免过早增加 Collector 拓扑复杂度。

## 五、工程落地：先定义可采样的业务事实

HTTP 状态码不足以表达 Agent 结果。接口可能返回 `200`，业务上却进入了人工接管、审批拒绝或高风险工具执行。因此需要把确定性的业务事实写入根 Span。

| 属性 | 示例值 | 用途 |
| --- | --- | --- |
| `agent.outcome` | `success`、`error`、`handoff` | 判断最终结果 |
| `agent.risk.level` | `low`、`medium`、`high` | 保留高风险运行 |
| `agent.approval.result` | `approved`、`rejected` | 识别审批轨迹 |
| `agent.run.id` | 运行标识 | 关联业务记录 |

这些 `agent.*` 名称是本文建议的业务自定义属性，不是 OpenTelemetry 官方标准。应在项目内集中定义，避免不同服务写出不同拼写。

```java
/**
 * Agent 轨迹属性写入器。
 *
 * <p>负责把已由业务代码确认的运行结果写入当前 Span，供尾部采样策略判断。
 * 核心协作对象为 Agent 编排服务与 OpenTelemetry SDK。</p>
 */
@Component
public class AgentTraceAttributes {

    /**
     * 标记 Agent 运行结果。
     *
     * @param outcome 已确认的业务结果，只允许使用项目约定的低基数枚举值
     * @param riskLevel 本次运行实际触达的最高风险等级
     * @param approvalResult 审批结果；不需要审批时传入 not_required
     */
    public void recordResult(String outcome, String riskLevel, String approvalResult) {
        Span currentSpan = Span.current();

        // MAIN：只写入确定性的低敏感业务事实，不写 Prompt、工具参数和工具结果正文。
        currentSpan.setAttribute("agent.outcome", outcome);
        currentSpan.setAttribute("agent.risk.level", riskLevel);
        currentSpan.setAttribute("agent.approval.result", approvalResult);
    }
}
```

风险等级不能由模型自由输出后直接信任。它应来自服务端工具目录和实际执行记录，例如“转账工具”的风险等级固定为 `high`。

## 六、Collector 尾部采样配置示例

下面的 YAML 只用于表达策略结构：错误、高风险和慢 Trace 全保留，其他 Trace 再按概率抽样。

```yaml
processors:
  tail_sampling:
    decision_wait: 20s
    num_traces: 50000
    policies:
      - name: keep-errors
        type: status_code
        status_code:
          status_codes: [ERROR]
      - name: keep-high-risk-agent-runs
        type: string_attribute
        string_attribute:
          key: agent.risk.level
          values: [high]
      - name: keep-slow-agent-runs
        type: latency
        latency:
          threshold_ms: 15000
      - name: sample-normal-runs
        type: probabilistic
        probabilistic:
          sampling_percentage: 10
```

这里的 20 秒、50000 条、15 秒和 10% 都不是通用答案。上线前要用真实数据回答：

- 一条 Agent Trace 的 Span 最晚多久到达；
- 峰值期间每秒产生多少条 Trace；
- 每条 Trace 平均和 P99 有多少 Span、占多少内存；
- 错误和高风险 Trace 实际占比是多少；
- 所用 Collector 版本如何组合多条策略。

Collector 容量不足时，Trace 可能在决策前被移除。应监控尾部采样处理器的过早丢弃、接收、采样和决策延迟指标，而不是只观察后端存储量。

## 七、横向扩容：同一 Trace 必须汇聚到同一实例

尾部采样器只有看到同一 Trace 的完整 Span 集合，才能正确判断。若普通负载均衡把 Span 随机分给三个实例：

```text
Collector A：看到模型调用和成功状态
Collector B：看到高风险工具调用
Collector C：看到最终错误
```

三个实例可能作出不同决定，最终得到残缺轨迹。正确方向是在尾部采样层前增加按 Trace ID 一致性路由的 Collector，让同一 Trace 汇聚到同一尾部采样实例。

扩容也不能只修改副本数。实例增减会引起路由重分片，长任务和晚到 Span 尤其容易受影响，需要在预生产环境演练。

## 八、敏感数据与审计边界

### 1. 采样不能替代脱敏

优先记录工具名、状态、耗时、Token 用量、风险等级和内容引用 ID。完整 Prompt 或工具结果如确需保留，应进入访问受控、生命周期独立的内容存储，Trace 只保存引用。

OpenTelemetry GenAI 语义约定明确提示，输入消息、输出消息、系统指令、工具参数和工具结果都可能包含敏感信息。

### 2. Trace 不能替代审计

资金、权限、审批和外部写入等业务事件必须进入独立审计存储。Trace 会被采样、过期和脱敏，它适合回答“哪里慢、哪里错”，不保证回答“所有关键操作是否一条不漏”。

## 九、常见坑

### 坑 1：应用先丢 90%，Collector 再找错误

尾部采样无法恢复应用侧已经丢弃的数据。如果要让 Collector 根据完整结果决策，候选 Trace 必须先到达 Collector。

### 坑 2：只保留 ERROR 状态

人工接管、审批拒绝和高风险成功操作未必是错误，却同样值得完整保留。应使用显式业务属性。

### 坑 3：把模型判断当成采样事实

模型说“这是低风险”不能改变工具目录中的权威等级。采样属性必须由服务端根据真实执行结果写入。

### 坑 4：忽略长任务和晚到 Span

异步审批可能远超 `decision_wait`。应按真实 Span 到达延迟调参，并评估决策缓存；不能照抄默认值。

### 坑 5：打开所有 Spring AI 内容观测

采样比例再低，也不能消除内容在采样前已进入遥测链的事实。先做字段治理，再讨论采样率。

## 十、实践建议

1. 低流量阶段先全量保存低敏感元数据，建立延迟和 Trace 大小基线。
2. 用服务端权威枚举定义 `outcome`、`risk.level` 与 `approval.result`。
3. 先在影子环境回放采样策略，核对重要 Trace 的命中率。
4. 锁定 Collector Contrib 版本，并为尾部采样器建立自身监控。
5. 对错误、高风险、人工接管和慢运行设置确定性保留规则。
6. 将追踪、内容存储和业务审计分成三条独立的数据生命周期。

## 总结

Agent 轨迹采样的核心不是把 100% 改成 10%，而是让保留决策看到完整业务结果。

头部采样适合尽早控制普通流量；尾部采样适合保留最终错误、慢运行和高风险行为，但它引入了内存、路由和晚到 Span 的工程成本。无论采用哪种方式，都必须先限制 Span 中能记录的内容，并让业务审计独立于 Trace 存在。

## 参考资料

- [OpenTelemetry：Sampling](https://opentelemetry.io/docs/concepts/sampling/)
- [OpenTelemetry Trace SDK 规范](https://opentelemetry.io/docs/specs/otel/trace/sdk/)
- [OpenTelemetry Collector：Tail Sampling Processor](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/processor/tailsamplingprocessor/README.md)
- [OpenTelemetry：Scaling the Collector](https://opentelemetry.io/docs/collector/scaling/)
- [OpenTelemetry：Agent to Gateway 部署模式](https://opentelemetry.io/docs/collector/deploy/other/agent-to-gateway/)
- [OpenTelemetry：GenAI 语义约定](https://opentelemetry.io/docs/specs/semconv/gen-ai/)
- [Spring AI：Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
- [Spring AI：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
