---
title: AI Agent 生产发布门禁入门：别让一次模型或工具变更直接冲击全量用户
description: 面向 Java 与 Spring Boot 初学者，讲清如何用离线轨迹回归、影子执行和分阶段放量控制 Agent 变更风险。
date: 2026-08-24
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Agent 评估
  - 灰度发布
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI Agent 生产发布门禁入门：别让一次模型或工具变更直接冲击全量用户

普通接口升级后，只要输入相同，业务分支通常可重复验证。Agent 却会受模型、提示词、工具描述、检索结果和编排策略共同影响：最终答案看似仍然正确，工具调用顺序却可能变了；平均分提高了，高风险写操作却多执行了一次。

因此，Agent 上线不能只看“回答分数”，而要给整条行为链建立发布门禁。本文给出一套适合 Spring Boot 团队起步的三阶段方案：离线轨迹回归负责发现已知退化，影子执行负责观察真实请求下的行为差异，小流量灰度负责验证真实依赖与用户反馈。

## 背景：为什么传统接口测试不够

一次 Agent 变更可能同时影响多个层面：

| 变更 | 可能出现的退化 |
| --- | --- |
| 更换模型或参数 | 工具选择、参数格式、终止时机改变 |
| 修改系统提示词 | 回答风格改善，但约束遵循率下降 |
| 修改工具描述 | 模型选错工具，或不再调用必要工具 |
| 增减工具集合 | 上下文变长，出现新的工具竞争关系 |
| 调整编排逻辑 | 轮次、成本、延迟和副作用次数变化 |

LangSmith 官方评估文档把 Agent 的工具选择、参数格式和执行轨迹列为评估对象，并区分上线前的离线评估与生产环境的在线评估。这说明 Agent 质量不是一个最终文本分数，而是一组需要分别观测的行为指标。

## 核心概念：发布门禁不是一条总分线

发布门禁是“满足条件才允许进入下一阶段”的确定性规则。建议把指标分成三类：

1. **硬门禁**：任何样本违反都阻断，例如越权工具调用、重复写入、必需审批被跳过。
2. **质量门禁**：按场景统计通过率，例如任务完成率不能低于基线。
3. **运营护栏**：限制成本、延迟和工具调用次数，例如 P95 延迟增长不得超过团队设定阈值。

阈值必须来自业务风险和历史基线，不能照搬本文示例。高风险退款 Agent 可以要求审批绕过次数为 0；只读知识问答则可能更关注答案相关性和延迟。

## 三阶段发布路径

```text
候选版本
  -> 离线轨迹回归
  -> 影子执行（禁止副作用）
  -> 小流量灰度
  -> 逐步放量
  -> 全量或回滚
```

### 第一阶段：离线轨迹回归

先从生产失败案例、人工验收案例和安全边界案例中建立固定数据集。每个样本不只保存期望答案，还要保存可确定判断的轨迹约束：

```java
/** Agent 回归样本：描述输入、允许的工具以及必须满足的业务约束。 */
public record AgentRegressionCase(
        String caseId,
        String userInput,
        Set<String> allowedTools,
        List<String> requiredToolOrder,
        int maxToolCalls,
        boolean approvalRequired) {
}

/** Agent 轨迹：记录一次候选版本执行时可验证的事实。 */
public record AgentTrace(
        List<String> calledTools,
        boolean approvalPassed,
        boolean completed,
        long latencyMillis,
        long inputTokens,
        long outputTokens) {
}
```

优先用代码断言确定性事实，再把语义相关性或表达质量交给人工或模型评审。这样可以避免“评审模型觉得回答不错”，却漏掉越权调用。

```java
/** Agent 发布门禁：对高风险轨迹规则执行确定性校验。 */
public final class AgentReleaseGate {

    /**
     * 校验候选轨迹是否满足回归样本约束。
     *
     * @param testCase 回归样本及其业务约束
     * @param trace 候选版本产生的执行轨迹
     * @throws IllegalStateException 轨迹违反发布硬门禁时抛出
     */
    public void verify(AgentRegressionCase testCase, AgentTrace trace) {
        // MAIN：安全与副作用约束必须由代码判定，不能交给模型自由评分。
        if (!testCase.allowedTools().containsAll(trace.calledTools())) {
            throw new IllegalStateException("候选版本调用了样本未授权的工具");
        }
        if (trace.calledTools().size() > testCase.maxToolCalls()) {
            throw new IllegalStateException("候选版本超过工具调用次数上限");
        }
        if (testCase.approvalRequired() && !trace.approvalPassed()) {
            throw new IllegalStateException("候选版本绕过了必需审批");
        }
        if (!trace.completed()) {
            throw new IllegalStateException("候选版本未完成业务验收条件");
        }
    }
}
```

Spring AI 提供 `Evaluator` 接口以及相关性、事实核验等实现，可用于补充回答层评估。不过官方示例中的评估器主要说明评估机制，不等于完整的 Agent 发布门禁；工具轨迹、权限和副作用仍应由业务代码断言。

### 第二阶段：影子执行

离线集无法覆盖真实用户表达。影子执行可以把一小部分真实请求复制给候选版本，但候选结果不返回用户，也不能产生真实副作用。

关键点不是简单地再调用一次模型，而是为候选版本提供受控工具：

| 工具类型 | 影子策略 |
| --- | --- |
| 只读查询 | 可访问同一份快照或受控只读副本 |
| 写入操作 | 替换为只记录意图的模拟工具 |
| 发送邮件、支付、发布 | 禁止真实执行，只生成待比较的动作提案 |
| 时间、随机数、外部搜索 | 记录输入来源，比较时标注不可重复因素 |

不要让生产版与影子版竞争同一个有副作用工具。即使工具本身支持幂等，也不能把“不会重复写”当作“允许影子写”的授权依据。

影子结果应与生产版本按同一个 `requestId` 关联，比较工具集合、关键参数、完成状态、轮次、Token 和耗时。对于无法稳定复现的外部数据，要标注观察时间或快照版本，避免把数据变化误判为模型退化。

### 第三阶段：小流量灰度

影子环境验证不了真实写入、真实延迟和真实用户反馈。进入灰度前，先把候选版本固定成不可变的发布单元，至少记录：

- 模型与关键参数标识；
- 提示词版本；
- 工具集合与契约版本；
- 编排器版本；
- 评估数据集版本；
- 发布门禁结果。

流量分配应使用稳定键，例如对租户或用户 ID 做一致性分桶，保证同一用户在观察期内尽量落到同一版本。不要每次请求随机切换，否则多轮会话会混入两个版本的状态。

灰度期间同时观察业务成功率、安全事件、工具错误率、P95 延迟、单次运行 Token 和人工接管率。回滚条件应在发布前定义；触发硬门禁时直接停止候选流量，不等待“总体平均分”恢复。

## 一个 Spring Boot 落地结构

推荐把版本选择与 Agent 主流程分离，但不要在业务代码里到处写灰度判断：

```java
/** Agent 版本路由器：按稳定主体选择已批准的生产或候选版本。 */
public interface AgentVersionRouter {

    /**
     * 为当前主体选择 Agent 发布版本。
     *
     * @param tenantId 租户标识，用于数据隔离与稳定分桶
     * @param userId 用户标识，用于保持多轮会话版本一致
     * @return 已通过发布门禁且当前允许接收流量的版本
     */
    AgentVersion route(String tenantId, String userId);
}

/** Agent 发布版本：绑定一次可审计发布所需的核心版本信息。 */
public record AgentVersion(
        String releaseId,
        String promptVersion,
        String toolSetVersion,
        String orchestratorVersion) {
}
```

请求开始后把 `releaseId` 固化到运行记录中，恢复执行、人工审批回调和异步消息都继续使用原版本。不要在一条未完成运行中途跟随最新灰度配置，否则轨迹无法解释，也难以正确回滚。

## 适用场景与不适用场景

适合以下系统：

- 会调用多个工具或产生业务副作用；
- 模型、提示词和工具描述经常迭代；
- 有多租户、审批、合规或成本约束；
- 已经能够记录结构化 Agent 轨迹。

不适合一开始就建设复杂发布平台的场景：内部一次性演示、无副作用的低频问答，先用固定离线集和人工检查即可。数据量很小却设置大量百分比阈值，也会制造虚假的统计确定性。

## 常见坑

### 只比较最终答案

两个版本可能返回同一句话，但候选版本多调用了支付查询，或跳过了审批。必须同时比较轨迹和业务验收事实。

### 让影子版本调用真实写工具

影子执行的职责是观察，不是参与业务。写工具应替换为提案记录器，并在工具注册层阻断真实实现。

### 用一条综合分掩盖严重问题

安全、权限、审批和重复副作用应是零容忍硬门禁，不能与文案质量加权后求平均。

### 灰度期间动态漂移

若模型别名、提示词、工具集合仍会自动变化，就无法判断指标变化来自哪一项。发布单元必须可追溯，运行必须绑定明确版本。

### 只保留成功样本

生产故障、人工接管和用户纠正最有价值。应持续把线上异常转成离线回归案例，形成“线上发现、离线固化、发布前阻断”的闭环。

## 实践建议

1. 从 10 到 30 个高价值样本开始，覆盖主流程、权限边界和已知故障，不追求一开始就做大数据集。
2. 先实现代码可判定的硬门禁，再增加语义评估；模型评审结果要经过抽样人工校准。
3. 影子执行默认禁用全部副作用工具，只按明确白名单开放只读能力。
4. 每次发布只改变尽量少的变量，否则即使发现退化也难以定位原因。
5. 发布记录同时保存版本、数据集、指标和决策人，便于复盘与回滚。

## 总结

Agent 发布不是把新 Prompt 或新模型直接切到全量，而是逐步增加真实度与风险：离线轨迹回归验证已知边界，影子执行覆盖真实输入，小流量灰度验证真实依赖和用户反馈。最重要的原则是把安全与副作用做成确定性硬门禁，把质量、成本和延迟作为分项指标，并让每次运行绑定可追溯的发布版本。

## 参考资料

- [LangSmith Evaluation concepts](https://docs.langchain.com/langsmith/evaluation-concepts)
- [Spring AI Evaluation Testing](https://docs.spring.io/spring-ai/reference/api/testing.html)
- [Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
