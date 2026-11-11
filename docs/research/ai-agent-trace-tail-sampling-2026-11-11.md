# 2026-11-11 AI Agent 技术文章调研：轨迹采样与尾部采样

## 推荐主题

**推荐标题：**《AI Agent 轨迹采样入门：为什么只保留 10% 请求会漏掉最重要的失败》

这个主题与已有《AI Agent 分布式追踪入门》不重复。已有文章解决“如何用 Trace 串起模型、工具和异步任务”，本文继续解决生产环境的下一步问题：Agent 轨迹通常比普通 HTTP Trace 更长、更贵且更敏感，不能长期无差别全量保存；但如果只在请求开始时随机保留 10%，又可能漏掉最终才暴露的越权工具调用、长延迟、人工接管和模型失败。

建议面向 Java / Spring Boot 初学者讲清“先决定记录什么，再决定保留哪些 Trace”，并用 OpenTelemetry SDK 头部采样与 Collector 尾部采样组成分层方案。

## 一手资料结论

### 1. 头部采样与尾部采样的决策时点不同

- OpenTelemetry SDK 通常在 Trace 开始时做采样决定，并把决定沿上下文传播给下游服务。
- `ParentBased` 会在存在父 Span 时遵循父级决定；没有父 Span 时委托给根采样器。固定比例采样适合控制遥测量并保持分布式 Trace 的一致性。
- 头部采样的局限来自决策时点：请求开始时还不知道后面是否会超时、报错、触发高风险工具或进入人工接管。
- 尾部采样会等待整条或大部分 Trace 到达后，再依据 Span 状态、延迟和属性决定是否保留。因此它适合“错误全保留、慢请求全保留、高风险工具全保留、普通成功请求按比例保留”的策略。

来源：

- https://opentelemetry.io/docs/concepts/sampling/
- https://opentelemetry.io/docs/specs/otel/trace/sdk/
- https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/processor/tailsamplingprocessor/README.md

### 2. OpenTelemetry Collector 尾部采样处理器仍是 Beta 且有状态

- 官方 `tailsamplingprocessor` README 当前把 Trace 稳定性标记为 `beta`，文章不应把它描述为无风险、完全稳定的黑盒能力。
- 处理器按 `trace_id` 聚合 Span，在 `decision_wait` 到期后评估策略；默认 `decision_wait` 为 30 秒，默认在内存保留的 Trace 数 `num_traces` 为 50000。这些是当前文档默认值，不应写成永久不变的标准。
- 处理器会在等待决策期间把 Span 保存在内存中，因此 `decision_wait`、到达速率、Trace 大小和 `num_traces` 共同决定内存压力。
- 若容量不足，旧 Trace 可能在决策前被移除。官方提供 `otelcol_processor_tail_sampling_sampling_trace_dropped_too_early` 等指标用于监控过早丢弃。
- 晚到 Span 可能在原 Trace 已决策后到达；决策缓存可让晚到 Span 继承先前决定，但缓存也需要容量规划。

来源：

- https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/processor/tailsamplingprocessor/README.md
- https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/processor/tailsamplingprocessor/documentation.md

### 3. 横向扩容必须让同一 Trace 的 Span 汇聚到同一实例

- 尾部采样只有看到同一 Trace 的完整 Span 集合，才能正确判断是否保留。
- 官方明确要求同一 Trace 的所有 Span 进入同一个 Collector 实例。若普通负载均衡把 Span 拆到多个实例，不同实例可能作出不同决定，最终得到缺失 Span 的 Trace。
- OpenTelemetry 官方扩容文档建议在尾部采样 Collector 前增加一层带 `loadbalancing` exporter 的 Collector，并按 Trace ID 一致性路由。
- 扩容、实例增减和路由重分片会影响汇聚与缓存一致性，不能只把 Deployment 副本数调大就认为完成扩容。

来源：

- https://opentelemetry.io/docs/collector/scaling/
- https://opentelemetry.io/docs/collector/deploy/other/agent-to-gateway/
- https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/processor/tailsamplingprocessor/README.md

### 4. Spring AI 已提供模型与工具观察，但敏感内容默认关闭

- Spring AI 的可观测性覆盖 `ChatClient`、Advisor、`ChatModel`、`EmbeddingModel`、`ImageModel`、`VectorStore` 和 Tool Calling 等核心组件。
- `spring.ai.tool` Observation 会记录工具名、执行时长并传播追踪上下文；工具调用 ID 属于高基数属性。
- Prompt、Completion、工具参数和工具结果可能很大且包含敏感数据，因此 Spring AI 默认不导出这些内容。
- `spring.ai.chat.client.observations.log-prompt` 与 `log-completion` 默认均为 `false`；`spring.ai.tools.observations.include-content` 默认也是 `false`。
- 文章应明确：采样决定“保留哪些 Trace”，字段治理决定“每条 Trace 能记录什么”。敏感数据不应先写入 Span，再寄希望于采样器把大多数 Trace 丢掉；因为数据已在应用、Agent Collector 或处理链中出现。

来源：

- https://docs.spring.io/spring-ai/reference/observability/index.html
- https://docs.spring.io/spring-ai/reference/api/tools.html

### 5. GenAI 语义约定中的内容字段有明确敏感性警告

- OpenTelemetry GenAI 语义约定对 `gen_ai.input.messages`、`gen_ai.output.messages`、`gen_ai.system_instructions`、`gen_ai.tool.call.arguments` 和 `gen_ai.tool.call.result` 都提示可能包含敏感信息。
- 工具定义可能很大，官方不建议默认填充非必需属性。
- 因此 Agent 追踪应优先保留低风险事实：运行 ID、工具名、结果状态、延迟、Token 用量、模型标识、审批状态和风险级别；完整内容进入单独受控存储时只在 Trace 中保存引用 ID。
- GenAI 语义约定仍在持续演进，文章示例中的自定义属性建议使用业务命名空间（例如 `agent.risk.level`），并集中封装，避免把实验性字段散落在业务代码中。

来源：

- https://opentelemetry.io/docs/specs/semconv/gen-ai/
- https://opentelemetry.io/docs/specs/semconv/registry/attributes/gen-ai/

## 推荐工程方案

### 分层策略

1. **字段层：先做数据最小化。** 默认不记录 Prompt、Completion、工具参数和结果正文；记录工具名、状态、耗时、Token、风险等级和内容引用 ID。
2. **SDK 层：保持跨服务一致性。** 开发和低流量环境可全量；生产环境若使用头部比例采样，应采用 `ParentBased` 组合，避免一条 Trace 的上下游决定不一致。
3. **Collector 层：按最终结果做尾部采样。** 错误、超时、审批拒绝、高风险工具、人工接管等 Trace 全保留，普通成功 Trace 再按比例保留。
4. **治理层：保留审计数据独立性。** Trace 采样不能替代业务审计。资金、权限、审批和外部写入等不可抵赖事件应进入独立审计存储，不随 Trace 被丢弃。

### 建议的 Agent 采样属性

| 属性 | 用途 | 建议基数 |
| --- | --- | --- |
| `agent.run.id` | 关联运行与业务记录 | 高基数，仅 Trace |
| `agent.outcome` | `success`、`error`、`handoff`、`cancelled` | 低基数 |
| `agent.risk.level` | `low`、`medium`、`high` | 低基数 |
| `agent.approval.result` | `not_required`、`approved`、`rejected` | 低基数 |
| `spring.ai.tool.definition.name` | 工具名称 | 受控枚举 |
| `agent.content.ref` | 指向受控内容存储 | 高基数，仅 Trace |

属性名中只有 Spring AI / OpenTelemetry 已定义的字段可写成框架事实；`agent.*` 是文章建议的业务自定义命名，不应声称是官方标准。

## 建议文章中的 Collector 配置边界

可以展示一份教学型 YAML，表达以下策略：

- `status_code: ERROR` 全保留；
- `agent.risk.level=high` 全保留；
- 超过业务阈值的慢 Trace 全保留；
- 其他 Trace 使用概率策略抽样。

配置必须注明：

- 具体字段、延迟阈值和采样比例由业务基线决定，不存在通用最优值；
- `decision_wait` 必须覆盖大多数 Span 到达延迟，但过大会增加内存占用；
- Collector Contrib 版本必须锁定并在预生产环境验证，不能直接复制博客配置上线；
- 策略组合的最终决策规则应以所用 Collector 版本 README 为准。

## 适用场景与不适用场景

### 适用

- Agent 一次运行包含多次模型调用、工具执行或异步恢复；
- 全量 Trace 成本不可接受，但错误、高风险行为和长延迟必须尽量保留；
- 已部署 OpenTelemetry Collector，并有能力监控 Collector 自身容量和丢弃指标；
- 团队已建立低基数风险、结果和审批属性。

### 不适用

- 请求量很低、全量 Trace 成本可接受：先全量更简单；
- 单次同步模型调用且没有工具或副作用：固定比例头部采样通常足够；
- 需要满足不可抵赖审计：应使用独立审计日志，不能依赖采样 Trace；
- 无法保证同一 Trace 的 Span 路由到同一 Collector：先解决汇聚拓扑，再启用尾部采样。

## 常见坑

1. **只按错误状态采样。** Agent 可能返回 HTTP 200，但业务上发生审批拒绝、人工接管或高风险工具调用；这些事实必须成为显式属性。
2. **把敏感数据治理交给采样器。** 采样发生前内容已经进入遥测链，字段最小化和脱敏必须更早执行。
3. **SDK 先丢 90%，Collector 再想找错误。** 已在头部被丢弃且未记录的 Span，尾部采样器无法恢复。要做完整尾部判断，应用侧必须把候选 Trace 送到 Collector，并在 Collector 决策后控制导出量。
4. **直接横向扩容尾部采样实例。** 同一 Trace 被拆分后会出现残缺轨迹或不一致决定。
5. **忽略晚到 Span 和长任务。** Agent 的异步审批、队列恢复可能超过 `decision_wait`，需要用真实到达延迟分布调参，并监控晚到 Span。
6. **把 Trace 当审计记录。** Trace 以排障和性能分析为目标，可能被采样、过期或脱敏；业务审计有不同的完整性和保留要求。

## 建议文章结构

1. 背景：Agent Trace 为什么比普通接口更长、更贵、更敏感。
2. 核心概念：记录、采样、导出、审计四件事的边界。
3. 头部采样：决策早、成本低，但不知道最终结果。
4. 尾部采样：决策晚、能看结果，但需要内存和有状态路由。
5. Agent 策略：错误、风险、审批、人工接管、慢运行全保留，普通成功按比例。
6. Spring Boot：为根 Span 写入确定性的风险与结果属性；Spring AI 内容默认关闭。
7. Collector YAML：教学型尾部策略与容量参数。
8. 适用 / 不适用场景。
9. 常见坑：敏感内容、双重采样、扩容、晚到 Span、审计混用。
10. 实践建议、总结和官方参考资料。

## 建议引用清单

1. OpenTelemetry Sampling：https://opentelemetry.io/docs/concepts/sampling/
2. OpenTelemetry Trace SDK：https://opentelemetry.io/docs/specs/otel/trace/sdk/
3. Tail Sampling Processor：https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/processor/tailsamplingprocessor/README.md
4. Scaling the Collector：https://opentelemetry.io/docs/collector/scaling/
5. Agent-to-gateway deployment：https://opentelemetry.io/docs/collector/deploy/other/agent-to-gateway/
6. OpenTelemetry GenAI semantic conventions：https://opentelemetry.io/docs/specs/semconv/gen-ai/
7. Spring AI Observability：https://docs.spring.io/spring-ai/reference/observability/index.html
8. Spring AI Tool Calling：https://docs.spring.io/spring-ai/reference/api/tools.html
