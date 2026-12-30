---
title: Spring AI Agent 0.8 入门：用类型安全图编排 Java Agent，实验项目先看清边界
description: 面向 Java 开发者讲清 Spring AI Agent 0.8.0 的 Agent、类型安全图、运行事件与检查点，并说明它与 Spring AI 2.1 ChatClient 的关系和生产边界。
date: 2026-12-05
tags:
  - Spring AI
  - AI Agent
  - Java
  - 工作流编排
  - 类型安全
category: Agent 架构与编排
domain: agent-architecture
level: L2-实战
articleType: practice
---

# Spring AI Agent 0.8 入门：用类型安全图编排 Java Agent，实验项目先看清边界

2026 年 12 月 3 日，Spring 团队发布了实验项目 Spring AI Agent 0.8.0。它不是给 `ChatClient` 换一个名字，而是在 Spring AI 2.1 之上增加统一的 `Agent<I, O>` 抽象、类型安全图、多 Agent 编排、运行事件、暂停恢复和检查点。

这套能力很新，也很容易被过度解读。本文先讲它解决什么问题，再用 Java 示例解释怎样渐进接入，最后说明哪些“企业级能力”仍然要由业务系统自己补齐。

## 一、背景：工具循环不等于完整工作流

Spring AI 2.1 的 `ChatClient` 已经能完成模型调用、Advisor、结构化输出和工具调用循环。对于“问模型一个问题”“让模型查一次订单”这类任务，它通常已经够用。

但企业 Agent 往往还要处理确定性步骤：

```text
接收调研请求
    -> 模型调用工具生成报告
        -> Java 规则检查合规性
            -> 有问题时等待人工审批
                -> 审批通过后发布
```

如果这些步骤散落在多个 Service、回调和 `if-else` 中，会遇到几个问题：

- 上一步输出与下一步输入只能在运行时才发现不匹配；
- 暂停、恢复、并行分支和失败状态缺少统一契约；
- 多 Agent 之间谁先执行、谁能看到哪些上下文不够清楚；
- 为了恢复任务，业务代码需要自行保存大量中间状态。

Spring AI Agent 的目标，是把 Agent 的输入输出、运行过程和编排关系提升为显式 API。

## 二、先认清版本与项目关系

| 项目 | 当前定位 | 主要职责 |
| --- | --- | --- |
| Spring AI 2.1 | Spring AI 主项目的 GA 版本 | 模型、`ChatClient`、工具调用、RAG、Session 等基础能力 |
| Spring AI Agent 0.8.0 | `spring-projects-experimental` 下的孵化项目 | Agent 抽象、类型安全图、多 Agent 编排、运行与恢复 |

Spring AI Agent 0.8.0 构建在 Spring AI 2.1 之上。官方计划在继续收集反馈后，于 2027 年 5 月随 Spring AI 3.0 合并进主项目；这是路线图，不是已经完成的事实。

因此当前更合适的态度是：

1. 用隔离的验证项目学习它的模型；
2. 评估它能否简化真实工作流；
3. 将依赖和框架 API 封装在适配层；
4. 不把 0.8.0 的 API 当作长期稳定契约。

## 三、小白先理解三个核心概念

### 1. `Agent<I, O>`：明确输入与输出

Spring AI Agent 用两个泛型表达 Agent 边界：

```java
Agent<ResearchRequest, ResearchReport>
```

它表示这个 Agent 接收 `ResearchRequest`，最终产生 `ResearchReport`。输入输出通常使用 Java `record` 或普通领域对象，而不是到处传递无结构的字符串。

官方 API 同时区分四种操作：

```java
AgentRunResult<O> result(I input);
<R> AgentRunResult<O> resumeResult(RunIdentification id, R answer);

AgentRun<O> run(I input);
<R> AgentRun<O> resumeRun(RunIdentification id, R answer);
```

- `result`：等待本次运行得到结果；
- `run`：立即取得运行句柄，并观察后续事件；
- `resumeResult`：提供人工回答等恢复数据，并等待结果；
- `resumeRun`：恢复后仍通过运行句柄观察过程。

### 2. 类型安全图：让编译器检查连线

图由有类型的节点和边组成。假设一个节点是：

```java
Node<ResearchRequest, ResearchReport>
```

那么它的下一节点必须能接收 `ResearchReport`，或者边上提供明确的转换函数。把它直接连到只接受 `PaymentCommand` 的节点，IDE 或编译器就能发现类型错误。

这种类型安全解决的是“数据形状和连线是否匹配”，并不保证模型生成的报告事实正确，也不会自动完成权限、幂等或领域校验。

### 3. Run 与事件：执行和观察分开

`AgentRun<O>` 表示一次正在进行的运行。调用方可以通过 `Source<AgentEvent>` 观察模型片段、节点进度和中断等事件。

事件是观察通道，不应被当作唯一的业务状态库。前端断线重连、审计查询和任务列表仍需要业务系统保存稳定状态。

## 四、它与 ChatClient 怎么协作

Spring AI Agent 没有要求现有项目重写全部模型代码。官方提供了双向桥梁：

- `ChatClientAgent`：把现有 `ChatClient` 包装成 `Agent<String, O>`；
- `AgentTools`：把一个 Agent 暴露成 `ChatClient` 可以调用的工具。

这意味着迁移可以从边缘开始：先保留已经验证过的 Prompt、Advisor 和工具，只把需要暂停恢复或固定编排的流程放入图中。

### 什么时候继续使用 ChatClient

- 单轮问答或简单结构化输出；
- 一个工具循环就能完成的任务；
- 没有跨节点恢复、并行编排和人工中断；
- 团队当前更重视稳定 API，而不是新编排能力。

### 什么时候值得试验 Spring AI Agent

- 模型步骤与确定性 Java 校验交替执行；
- 需要多个 Agent 按固定规则协作；
- 工作流要在人工审批时暂停，之后继续；
- 希望对节点输入输出做编译期约束；
- 需要研究崩溃后的运行恢复。

## 五、工程落地：先做一个最小类型安全图

下面用“生成报告后进行合规审核”的流程说明图的结构。示例锁定 Spring AI Agent 0.8.0；实验 API 后续可能变化，实际使用前应再次核对对应版本源码。

### 1. 定义领域对象

```java
import java.util.List;

/**
 * 调研请求。
 *
 * @param topic 调研主题
 * @param months 关注的未来月份数
 */
public record ResearchRequest(String topic, int months) {
}

/**
 * 调研报告。
 *
 * @param summary 报告摘要
 * @param sources 证据来源
 */
public record ResearchReport(String summary, List<String> sources) {
}

/**
 * 合规审核结果。
 *
 * @param passed 是否通过审核
 * @param report 被审核的报告
 * @param issues 待处理问题
 */
public record ReviewResult(
        boolean passed,
        ResearchReport report,
        List<String> issues
) {
}
```

### 2. 组合模型、Java 校验与人工中断

```java
import org.springframework.ai.agent.graph.Graph;
import org.springframework.ai.agent.graph.Node;

// 具体包名和构建器签名应以 0.8.0 源码为准。
var research = AgentNodes.subgraph(
        "research",
        ToolCallLoop.builder()
                .inputType(
                        ResearchRequest.class,
                        request -> "调研主题：%s，时间范围：未来 %d 个月"
                                .formatted(request.topic(), request.months())
                )
                .outputType(ResearchReport.class)
                .build()
);

Node<ResearchReport, ReviewResult> review = Node.builder("review")
        .inputType(ResearchReport.class)
        .outputType(ReviewResult.class)
        .action(complianceService::review)
        .build();

var approval = AgentNodes.interrupt(
        "approval",
        ReviewResult.class,
        ResearchReport.class,
        result -> "报告存在问题，是否仍批准发布：" + result.issues()
);

var graph = Graph.builder()
        .inputType(ResearchRequest.class)
        .outputType(ResearchReport.class)
        .build(builder -> builder
                .edge(builder.start, research)
                .edge(research, review)
                .edge(review, builder.end, ReviewResult::passed, ReviewResult::report)
                .conditionalEdge(review, approval, result -> !result.passed())
                .edge(approval, builder.end));

var agent = ModelGraphAgent.builder(graph, chatModel)
        .instructions("你是企业技术调研助手，结论必须附证据来源")
        .tools(new ResearchTools())
        .build();
```

这里有两条业务路径：审核通过时直接输出报告；审核不通过时进入人工中断节点。`ResearchReport`、`ReviewResult` 等类型使主流程更清晰，也避免把结构化数据反复压成字符串。

示例只展示编排主线。真实项目仍要对 `months`、报告字段、来源可信度和用户权限做业务校验，不能把类型正确等同于内容合格。

## 六、异步运行与事件观察

官方的 `stream-source` 提供命令式流读取方式。在支持虚拟线程的 JDK 上，它可以使用虚拟线程；Java 17 环境则退回平台线程池。

```java
try (AgentRun<ResearchReport> run = agent.run(request)) {
    Source<AgentEvent> events = run.events();

    while (events.receiveNext()) {
        AgentEvent event = events.next();
        eventPublisher.publish(run.identification(), event);
    }
}
```

这段代码适合把进度事件转成 SSE 或 WebSocket 消息，但要注意：

- 阻塞读取不等于可以无限创建并发任务；
- 虚拟线程降低线程等待成本，不会扩大数据库连接池和模型配额；
- 客户端取消观察，不代表外部工具副作用已经撤销；
- 事件推送失败，不应直接改变 Agent 的业务状态。

## 七、暂停、恢复与 CheckpointFeature

人工审批发生时，运行会带着 `RunIdentification` 暂停。业务系统收到审批结果后，再调用恢复入口：

```java
AgentRunResult<ResearchReport> result = agent.resumeResult(
        runIdentification,
        approvedReport
);
```

`RunIdentification` 不是可以公开信任的“密码”。恢复前仍要校验当前用户、租户、任务状态、审批权限和版本，避免其他人只凭运行 ID 恢复任务。

启用 `CheckpointFeature` 后，框架会在节点之后以及 `ChatClientAgent` 的每轮工具调用之后保存检查点，子图和子 Agent 也包含在内：

```java
var agent = GraphAgent.builder(graph)
        .enable(new CheckpointFeature(checkpointStore))
        .build();
```

0.8.0 当前只明确提供内存和文件检查点存储，而且每个 run 默认只保留最新快照。它不自动等于：

- 多实例之间具备一致的任务租约；
- 检查点内容已经加密或完成租户隔离；
- 保存了完整历史，可回到任意时间点；
- 模型或工具的外部副作用实现 exactly-once；
- 数据库事务和检查点写入属于同一个原子操作。

## 八、最重要的生产边界：恢复不等于副作用只执行一次

假设某个节点调用支付工具：支付已经成功，但应用在保存下一检查点前崩溃。恢复后，框架看到的仍可能是“该节点尚未完成”，于是再次调用支付工具。

因此有副作用的工具必须单独设计：

```text
稳定 operationId
    -> 工具端按 operationId 幂等执行
        -> 查询真实业务结果
            -> 检查点记录结果引用
                -> 恢复时先对账，再决定是否重试
```

检查点解决“从哪里继续”，幂等和对账解决“外部世界到底发生了什么”。两者不能混为一谈。

## 九、多 Agent 编排怎样选择

Spring AI Agent 提供两种容易混淆的方式：

| 方式 | 下一步由谁决定 | 适合场景 |
| --- | --- | --- |
| Agent 作为工具 | 模型决定是否调用 | 工具选择确实需要语义判断 |
| Agent 作为图节点 | 图的边决定执行顺序 | 合规、结算、审批等确定性流程 |

`GraphAgent` 可以把多个 Agent 作为节点；`AgentNodes.parallel(...)` 可以并行运行分支，并通过 `SelectionPolicy` 选择 `first()`、`all()`、`firstMatching(...)` 或 `atLeast(...)` 的结果。

并行取消仍只是协作式控制。已发出的邮件、订单或远程请求不会因为分支未被选中而自动回滚，所以并行分支更适合只读检索，写操作则必须额外治理。

## 十、常见坑

### 1. 把实验项目写成 Spring AI 2.1 内置稳定功能

Spring AI Agent 0.8.0 位于独立实验仓库。它依赖 Spring AI 2.1，但不等于已经并入 Spring AI 2.1。

### 2. 为简单聊天强行建图

只有一个模型调用或一个工具循环时，`ChatClient` 往往更直接。图不是层数越多越专业。

### 3. 认为泛型能保证模型答案正确

泛型只能约束 Java 数据形状。事实核验、证据覆盖和业务规则仍需评测与校验。

### 4. 把事件流当作状态库

事件用于观察运行。任务状态、审计和断线恢复应写入明确的业务存储。

### 5. 把检查点当成 exactly-once

节点恢复可能重复触发已经发生的外部副作用。稳定幂等键、结果查询和对账流程仍然必需。

### 6. 忽略检查点里的敏感数据

Prompt、工具结果、审批意见和会话上下文都可能进入检查点。上线前要设计字段最小化、访问控制、加密和保留期限。

### 7. 假设并行分支取消等于回滚

取消信号只能阻止愿意响应取消的后续执行，不能撤回已经完成的远程操作。

## 十一、实践建议

当前阶段建议按以下顺序试验：

1. 建立独立 PoC，锁定 `0.8.0`，不要直接替换核心生产链路；
2. 选一个“模型生成 + Java 校验 + 人工审批”的低风险流程；
3. 用领域 `record` 定义 Agent、节点和边的输入输出；
4. 先通过 `ChatClientAgent` 复用现有 `ChatClient`；
5. 为每个中断和恢复动作设计租户、用户与状态校验；
6. 检查 checkpoint 是否包含 Prompt、密钥或个人信息；
7. 对所有写工具实现幂等键、结果查询与对账；
8. 测试节点前后崩溃、重复恢复、超时和并行取消；
9. 在适配层隔离实验 API，为后续升级保留空间；
10. 只有 PoC 证明收益明显，再评估生产化所需的存储、租约和审计能力。

## 十二、总结

Spring AI Agent 0.8.0 为 Java/Kotlin Agent 带来了一个值得关注的新方向：用 `Agent<I, O>` 明确边界，用类型安全图组合模型、工具和确定性代码，再用 Run、事件、中断与检查点描述长时间执行。

它最适合解决“流程已经超出单个 ChatClient 工具循环”的问题，但当前仍是刚发布的实验项目。类型安全不等于答案正确，检查点不等于 exactly-once，运行事件也不等于业务状态存储。

对于已有 Spring AI 应用，最稳妥的路径不是重写，而是选一个低风险流程，通过 `ChatClientAgent` 渐进接入，用真实故障和恢复测试验证收益。先理解抽象，再评估稳定性，最后才决定是否进入生产主链路。

## 参考资料

- [Spring 官方公告：Introducing Spring AI Agent](https://spring.io/blog/2026/12/03/spring-ai-agent-announcement/)
- [Spring AI Agent 官方实验仓库](https://github.com/spring-projects-experimental/spring-ai-agent)
- [Spring AI Agent v0.8.0 Release](https://github.com/spring-projects-experimental/spring-ai-agent/releases/tag/v0.8.0)
- [Spring AI Agent v0.8.0 `Agent` 源码](https://github.com/spring-projects-experimental/spring-ai-agent/blob/v0.8.0/spring-ai-agent/src/main/java/org/springframework/ai/agent/Agent.java)
- [Spring AI 2.1.0 GA 官方公告](https://spring.io/blog/2026/11/20/spring-ai-2-1-0-GA-available-now/)
- [Spring AI 官方文档：Building Effective Agents](https://docs.spring.io/spring-ai/reference/api/effective-agents.html)
