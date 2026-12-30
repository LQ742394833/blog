---
title: AI Agent SLO 与错误预算入门：别只盯 200，让模型服务可衡量、可发布
description: 面向 Java / Spring Boot 初学者，建立 AI Agent 的成功、时延与质量 SLO，并用错误预算约束模型、提示词和工具变更。
date: 2026-10-10
tags:
  - AI Agent
  - SLO
  - Spring AI
  - 可观测性
  - 工程治理
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI Agent SLO 与错误预算入门：别只盯 200，让模型服务可衡量、可发布

传统接口返回 HTTP 200，通常就算“成功”；但 AI Agent 即使返回 200，也可能超时、没有调用必要工具、给出无依据答案，或者消耗过多 Token。要把它当成线上服务运营，必须先定义用户真正感知的成功，再以 **SLO（服务等级目标）** 和 **错误预算** 来决定能否继续发布模型、提示词和工具变更。

本文以 Spring Boot + Spring AI 为例，介绍可从一个聊天或知识库问答接口开始落地的最小方案。

## 背景：为什么 AI 接口不能只看 HTTP 状态码

假设客服 Agent 返回了下面的响应：

```json
{
  "code": 200,
  "answer": "您的订单已经退款成功。"
}
```

如果它没有查订单工具、答案也没有引用知识库，`200` 并不等于业务成功。AI 服务至少有四类彼此独立的失败：

| 失败类型 | 例子 | 仅看 HTTP 能发现吗 |
| --- | --- | --- |
| 可用性失败 | 模型、向量库或工具调用报错 | 通常可以 |
| 体验失败 | 首字节或完整回答过慢 | 部分可以 |
| 任务失败 | 没有完成已定义的业务动作 | 不可以 |
| 质量失败 | 有答案但与证据冲突、格式不合约 | 不可以 |

因此，先不要急着定一个“99.99% AI 成功率”。先为一个具体用户旅程回答三个问题：**用户期待什么、怎样观测、失败后谁来处理**。

## 核心概念：SLI、SLO 与错误预算

- **SLI（服务等级指标）**：可计算的测量值，例如“最近 28 天内，获得有效答案的请求比例”。
- **SLO**：SLI 在一个时间窗口内应达到的目标，例如 `99.0%`。
- **错误预算**：允许未达标的空间，等于 `1 - SLO`。若 28 天有 100,000 次请求、SLO 为 99.0%，预算就是 1,000 次失败。

错误预算不是“允许故障”的借口，而是一个发布开关：预算充足时可做小流量试验；预算耗尽时，应暂停高风险变更，把精力放在可靠性和质量修复上。

### 先划清统计边界

不要把所有请求塞进一个分母。以“知识库问答”为例，可采用以下约定：

| 维度 | 建议定义 |
| --- | --- |
| 统计对象 | 已通过鉴权、进入业务处理的用户请求；健康检查和压测流量排除 |
| 成功 | 有效响应、未超时、且命中证据门禁；无可靠证据时按产品约定拒答也可成功 |
| 失败 | 模型/工具错误、网关超时、无证据却声称事实、结构化输出校验失败 |
| 窗口 | 起步可用滚动 28 天；告警同时看短窗口和长窗口 |
| 分组 | 至少按场景、模型路由和是否流式分组；**不要**把用户 ID 放进指标标签 |

“拒答”是否成功，取决于产品承诺。对要求有证据才能回答的 RAG 场景，正确拒答保护了用户，应该计为成功；对“必须完成订单查询”的工具任务，则不能把拒答当成功。

## 哪些场景适合，哪些不适合

适合优先建立 SLO 的场景：

- 已面向用户或内部员工的聊天、检索问答、工单分流、报告生成服务；
- 有清晰的完成条件，例如“返回通过 DTO 校验的字段”或“答案引用至少一条可见证据”；
- 模型、提示词、检索策略或工具会持续迭代，需要发布依据。

不适合一开始承诺严格质量 SLO 的场景：

- 纯探索型创作、头脑风暴，且没有可接受输出的判定标准；
- 离线实验还没有真实用户流量或人工标注样本；
- 指标只能从提示词全文、用户隐私或工具结果中计算，却尚未完成脱敏和访问控制。

这并不意味着不用监控，而是先记录可用性、时延和成本，积累样本后再把“质量”写进 SLO。

## 一套适合起步的 AI Agent SLO

从三类目标开始即可，不要把所有仪表盘都变成发布门槛。

| 目标 | 示例 SLI | 起步 SLO（示例，不是行业标准） | 业务含义 |
| --- | --- | --- | --- |
| 有效完成率 | `有效完成数 / 已受理请求数` | 28 天 ≥ 99.0% | 用户拿到合约允许的结果或正确拒答 |
| 端到端时延 | `95%` 请求从接收至完整响应的耗时 | 28 天 P95 ≤ 8 秒 | 用户不必长时间等待 |
| 任务质量 | 抽样评测中满足评分规则的比例 | 每周 ≥ 95% | 结果符合领域规则，不只是不报错 |

表中的数值必须由产品承诺、基线数据和成本共同决定。不能直接照搬：对异步报告生成，8 秒没有意义；对实时客服，8 秒可能又太慢。

## 工程落地：把业务结果变成低基数指标

Spring AI 已为 `ChatClient`、`ChatModel`、工具调用和向量库提供 Micrometer Observation；例如模型调用可产生 `gen_ai.client.operation`，Token 用量可由 `gen_ai.client.token.usage` 观测。它们适合分析模型层时延和用量，但“订单是否真的查到”“RAG 是否有证据”仍应由业务层明确记录。

### 1. 开启 Actuator 与 Prometheus 端点

```yaml
# application.yml
management:
  endpoints:
    web:
      exposure:
        include: health,info,metrics,prometheus
  metrics:
    distribution:
      percentiles-histogram:
        ai.agent.request.duration: true

# 默认不要开启 Prompt、Completion 或工具入参/结果的可观测性内容导出，
# 其中可能包含用户隐私和业务敏感数据。
spring:
  ai:
    chat:
      observations:
        log-prompt: false
        log-completion: false
```

依赖以项目实际 Spring Boot、Micrometer Registry 与 Spring AI 版本为准；不能只因配置存在就假设 Prometheus 注册表已加入。

### 2. 在业务边界记录完成结果

下面的示例把“已通过证据门禁的回答”与“正确拒答”都作为成功。`scene` 和 `outcome` 是有限枚举，避免高基数标签拖垮监控系统。

```java
/**
 * 知识库问答的服务等级指标记录器。
 *
 * <p>只记录有限枚举的业务结果，不向指标标签写入用户、会话、问题文本或模型响应。</p>
 */
@Component
public class AiAgentSloMetrics {

    private final MeterRegistry meterRegistry;

    /**
     * 创建指标记录器。
     *
     * @param meterRegistry Spring Boot 注入的指标注册表
     */
    public AiAgentSloMetrics(MeterRegistry meterRegistry) {
        this.meterRegistry = meterRegistry;
    }

    /**
     * 记录一次已结束的问答请求。
     *
     * @param scene 固定业务场景，例如 knowledge_qa
     * @param outcome 固定结果枚举：answered、refused、failed、invalid
     * @param duration 请求端到端耗时
     */
    public void record(String scene, String outcome, Duration duration) {
        // MAIN：结果标签必须来自服务端枚举，不能直接使用异常消息或用户输入。
        Tags tags = Tags.of("scene", scene, "outcome", outcome);
        Counter.builder("ai.agent.request.completed")
                .tags(tags)
                .register(meterRegistry)
                .increment();
        Timer.builder("ai.agent.request.duration")
                .tags(tags)
                .register(meterRegistry)
                .record(duration);
    }
}
```

业务服务中应在**最终业务判定处**调用它：工具调用成功不代表整个任务成功，模型返回文本也不代表证据门禁通过。异常应继续抛给统一异常处理，不要为了“指标好看”吞掉异常并伪装为成功。

### 3. 用 PromQL 写出可审计的 SLI

以下查询假设 `failed` 与 `invalid` 消耗完成率预算。`answered`、`refused` 是否都成功，应与前面的产品约定保持一致。

```promql
# 28 天有效完成率
1 - (
  sum(increase(ai_agent_request_completed_total{scene="knowledge_qa",outcome=~"failed|invalid"}[28d]))
  /
  sum(increase(ai_agent_request_completed_total{scene="knowledge_qa"}[28d]))
)
```

```promql
# 过去 1 小时内的错误预算消耗速度：以 1% 月度预算为例
sum(increase(ai_agent_request_completed_total{scene="knowledge_qa",outcome=~"failed|invalid"}[1h]))
/
sum(increase(ai_agent_request_completed_total{scene="knowledge_qa"}[1h]))
/
0.01
```

第二个查询得到的是“当前一小时失败率相对于 1% 总预算的倍数”，不是完整告警规则。生产告警应结合短窗口/长窗口、最小请求量和 on-call 能力设计，避免低流量的单次失败造成误报。

## 错误预算如何约束发布

将模型、系统提示词、RAG 切分器、工具描述和路由策略视为同一种“可改变用户结果的版本”。每次发布均携带版本号，并建立最小闭环：

1. **离线门禁**：固定评测集通过率、结构化输出校验率和安全测试不得回退。
2. **小流量灰度**：新版本只接收一小部分可回滚流量，按版本比对完成率、P95 与单位请求 Token。
3. **预算决策**：当长期 SLO 或快速消耗告警触发，停止扩大灰度；预算耗尽时冻结非修复性变更。
4. **复盘与修复**：区分模型供应商、检索、工具、代码和评测误判，补充可复现样本后再发布。

> 不要把错误预算当成自动化“封禁按钮”。紧急安全修复、明确隔离的实验和第三方全局故障是否计入，需要在 SLO 文档中预先说明，避免事故发生后临时改口径。

## 常见坑

### 1. 用模型自评直接当质量 SLI

模型裁判可用于辅助评测，却会随提示词、模型版本和评测提示而漂移。关键业务应保留人工标注集、可验证规则或证据覆盖检查，并定期校准裁判结果。

### 2. 将用户 ID、会话 ID、Prompt 放进 Prometheus 标签

指标标签的取值必须有限。用户和会话 ID 应放在日志或 Trace 中，通过 `traceId` 关联；Prompt、Completion、工具参数默认不导出，确需调试时也应走脱敏、采样与受控存储。

### 3. 只测模型调用，不测完整用户旅程

`ChatModel` 的时延不能覆盖鉴权、检索、工具、审批、流式传输和后处理。对用户承诺的 P95，应从 HTTP 接收或任务受理开始，到完整响应或可查询任务状态结束。

### 4. 把拒答和故障混为一谈

“缺少可靠证据，无法回答”可能是正确结果；“工具超时后假装无法回答”则是依赖失败。二者需要不同 `outcome`，否则既误导产品，也无法定位预算被谁消耗。

## 实践建议：从一页 SLO 文档开始

为每个 AI 用户旅程维护一页文档，至少包含：用户旅程、分子分母、排除项、窗口、目标值、数据源、负责人、预算耗尽动作和复盘链接。先选一个流量稳定的场景，连续观察两到四周基线，再收紧目标；不要在没有数据时凭感觉写出苛刻数字。

Spring AI 的内建 Observation 能帮你看到模型、工具和向量库层的调用情况；业务指标则负责回答“用户是否真的完成目标”。两者合在一起，才能让 AI 系统既可排障，也可治理。

## 总结

AI Agent 的可靠性不等于 API 可达。把 SLO 建立在明确的业务完成定义上，用低基数指标记录结果，以 Trace 追查单次请求，以错误预算管理变更节奏，才能避免“接口全绿、用户仍然不满意”。

最小可行路径是：先定义一个场景的成功/失败口径，记录完成率和端到端时延，积累基线，再把质量抽样和灰度发布接入错误预算策略。

## 参考资料

- [Spring AI Observability 官方文档](https://docs.spring.io/spring-ai/reference/observability/index.html)
- [Spring AI AI Metadata 官方文档](https://docs.spring.io/spring-ai/reference/api/aimetadata.html)
- [Google SRE：SLO 文档示例](https://sre.google/workbook/slo-document/)
- [Google SRE：错误预算策略示例](https://sre.google/workbook/error-budget-policy/)
