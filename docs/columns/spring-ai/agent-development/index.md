---
title: Agent 开发
description: SpringAI 知识技术专栏下的 Agent 开发分类，整理 Agent Loop、Planning、Tool Use、Memory 和多步骤任务。
date: 2026-05-21
tags:
  - AI Agent
  - Spring AI
category: SpringAI 知识技术专栏/专题深化/Agent 开发
---

# Agent 开发

Agent 不是一个更长的 Prompt，而是一种任务执行架构。普通聊天通常是“一问一答”，Agent 则会围绕一个目标多次规划、调用工具、观察结果、继续执行，直到任务完成或触发终止条件。

它位于菜鸟教程之后，适合在掌握 ChatClient、Prompt、Function Calling 和 RAG 之后学习。

## 和菜鸟教程的关系

- 菜鸟教程：先掌握模型调用、工具调用和知识库问答这些 Agent 的基础能力。
- Agent 开发：把这些能力组合成可规划、可执行、可观察、可重试的任务循环。

## Agent Loop

典型循环：

```text
Goal
  -> Plan
  -> Act
  -> Observe
  -> Reflect
  -> Done / Continue
```

Java 后端里可以把它理解成一个状态机，而不是单纯的聊天接口。

## 最小 Agent 状态对象

```java
public record AgentState(
    String goal,
    List<String> steps,
    List<String> observations,
    int round,
    boolean finished
) {
}
```

每轮执行时，都把目标、已执行步骤、观察结果和轮次传给模型，让模型决定下一步。

## 简化版 Agent Loop 示例

```java
public String runAgent(String goal) {
    AgentState state = new AgentState(goal, new ArrayList<>(), new ArrayList<>(), 0, false);

    while (!state.finished() && state.round() < 5) {
        String nextAction = chatClient.prompt()
            .system("""
                你是任务规划 Agent。
                请根据目标和观察结果决定下一步。
                只能返回 SEARCH_KB、CALL_TOOL、FINAL_ANSWER 三种动作之一。
                """)
            .user("""
                目标：%s
                已执行步骤：%s
                观察结果：%s
                """.formatted(state.goal(), state.steps(), state.observations()))
            .call()
            .content();

        state = executeNextAction(state, nextAction);
    }

    return buildFinalAnswer(state);
}
```

这个示例只是说明结构。生产实现要把动作类型、参数、工具结果和异常都结构化。

## 工具调用和 RAG 的组合

Agent 常见能力组合：

```text
用户目标：帮我分析订单异常并给处理建议
  -> RAG 检索订单处理规范
  -> Tool Calling 查询订单状态
  -> Tool Calling 查询物流信息
  -> 模型综合规范和实时数据
  -> 输出处理建议
```

Agent 的价值在于多步骤组合，而不是只调用一个工具。

## Memory 设计

Agent 需要记忆，但记忆不能无限增长。

常见类型：

- 短期记忆：当前会话中的最近消息。
- 任务记忆：当前任务的步骤和观察结果。
- 长期记忆：用户偏好、历史任务摘要、知识库。

Java 应用里建议把任务记忆持久化：

```java
public record AgentRunRecord(
    String runId,
    String userId,
    String goal,
    String status,
    String currentStep,
    String summary
) {
}
```

这样失败后可以重试，也方便审计。

## 终止条件

Agent 必须有明确终止条件：

- 达到最大轮次。
- 工具调用失败次数超过阈值。
- 模型输出 `FINAL_ANSWER`。
- 用户取消任务。
- 超过时间限制。
- 触发安全策略。

不要让 Agent 无限循环。

## Multi-Agent 协作

多 Agent 不是越多越好。只有当任务确实需要角色分工时才引入。

常见模式：

- Planner：拆解任务。
- Executor：执行工具调用。
- Reviewer：检查结果是否满足要求。
- Researcher：负责资料检索。

多 Agent 会增加成本、延迟和调试复杂度。入门阶段先做好单 Agent。

## 常见误区

- 把 Agent 当成一个超长 Prompt。
- 没有最大轮次，导致循环失控。
- 工具权限不受控。
- 没有记录每一步观察结果。
- 没有失败重试和人工接管。
- 多 Agent 过早引入，复杂度超过收益。

<!-- AUTO-ARTICLES:START -->

## 专栏收录文章（共 51 篇）

> 本清单由 `npm run docs:sync` 根据文章 Frontmatter 自动按深度分级生成，无需手工维护。

### L1-入门（8 篇）

- [AI Agent Plan-and-Execute 入门](/articles/ai-agent-plan-and-execute-for-java-beginners) `概念入门` · 2026-12-14
- [AI Agent 代码组织入门](/articles/ai-agent-code-organization-for-java-beginners) `概念入门` · 2026-10-10
- [AI Agent ReAct 模式入门](/articles/ai-agent-react-pattern-for-java-beginners) `概念入门` · 2026-09-25
- [AI Agent 长期记忆入门](/articles/ai-agent-long-term-memory-for-java-beginners) `概念入门` · 2026-09-21
- [AI Agent 反思循环入门](/articles/ai-agent-reflection-loop-for-java-beginners) `概念入门` · 2026-09-16
- [Spring AI 持久化会话记忆入门](/articles/spring-ai-persistent-chat-memory-for-beginners) `概念入门` · 2026-06-18
- [Spring AI Agentic Workflow 入门](/articles/spring-ai-agentic-workflows-for-beginners) `概念入门` · 2026-06-11
- [Spring AI 会话记忆入门](/articles/spring-ai-chat-memory-for-beginners) `概念入门` · 2026-05-22

### L2-实战（23 篇）

- [Spring AI Agent 长期记忆与后台整理入门](/articles/spring-ai-auto-memory-and-auto-dream-for-java-beginners) `工程实战` · 2026-12-29
- [JetBrains Koog + Spring AI 入门](/articles/jetbrains-koog-spring-ai-agent-for-java-beginners) `工程实战` · 2026-12-28
- [Restate + Spring AI 入门](/articles/restate-spring-ai-durable-agent-for-beginners) `工程实战` · 2026-12-25
- [Spring AI Agent 交互澄清与运行控制入门](/articles/spring-ai-agent-interaction-and-loop-control-for-java-beginners) `工程实战` · 2026-12-23
- [Spring AI Alibaba Agent Framework 入门](/articles/spring-ai-alibaba-react-agent-and-workflow-for-java-beginners) `工程实战` · 2026-12-22
- [Temporal + Spring AI 入门](/articles/temporal-spring-ai-durable-agent-for-beginners) `工程实战` · 2026-12-21
- [LangChain4j Agentic + Spring Boot 入门](/articles/langchain4j-agentic-spring-boot-for-java-beginners) `工程实战` · 2026-12-19
- [Google ADK for Java + Spring AI 入门](/articles/google-adk-java-spring-ai-workflow-agents-for-beginners) `工程实战` · 2026-12-18
- [Embabel + Spring AI 入门](/articles/embabel-spring-ai-goap-agent-for-java-beginners) `工程实战` · 2026-12-16
- [LangGraph4j + Spring AI 入门](/articles/langgraph4j-spring-ai-state-graph-for-java-beginners) `工程实战` · 2026-12-12
- [Spring AI Agent Skills 入门](/articles/spring-ai-agent-skills-progressive-disclosure-for-beginners) `工程实战` · 2026-12-12
- [Spring AI 2.1 会话召回入门](/articles/spring-ai-session-recall-for-beginners) `工程实战` · 2026-12-10
- [Spring AI Agent 0.8 入门](/articles/spring-ai-agent-type-safe-graph-for-beginners) `工程实战` · 2026-12-05
- [Spring AI 2.1 会话压缩入门](/articles/spring-ai-session-memory-token-compaction-for-beginners) `工程实战` · 2026-10-28
- [AI Agent 长报告生成入门](/articles/ai-agent-long-form-generation-for-java-beginners) `工程实战` · 2026-10-11
- [AI 网关入门](/articles/ai-agent-model-gateway-for-java-beginners) `工程实战` · 2026-10-05
- [OpenAI Agents SDK 入门](/articles/ai-agent-openai-agents-sdk-for-java-beginners) `工程实战` · 2026-10-04
- [AI Agent 模型降级链入门](/articles/ai-agent-model-fallback-chain-for-java-beginners) `工程实战` · 2026-09-29
- [AI Agent 主管编排入门](/articles/ai-agent-supervisor-orchestration-for-java-beginners) `工程实战` · 2026-09-17
- [AI Agent 暂停与恢复入门](/articles/ai-agent-pause-resume-human-handoff-for-java-beginners) `工程实战` · 2026-09-02
- [AI Agent 上下文压缩入门](/articles/ai-agent-context-compaction-for-java-beginners) `工程实战` · 2026-08-29
- [AI Agent 事件驱动等待入门](/articles/ai-agent-event-driven-waiting-for-java-beginners) `工程实战` · 2026-08-17
- [AI Agent 超时与取消入门](/articles/ai-agent-timeout-cancellation-for-java-beginners) `工程实战` · 2026-07-28

### L3-进阶（20 篇）

- [Java Agent 编排与持久化选型对比](/articles/java-agent-orchestration-frameworks-comparison) `选型对比` · 2026-12-31
- [AI Agent 递归委派治理入门](/articles/ai-agent-recursive-delegation-governance-for-java-beginners) `进阶治理` · 2026-11-25
- [AI Agent 运行状态机入门](/articles/ai-agent-run-state-machine-for-java-beginners) `进阶治理` · 2026-11-21
- [AI Agent 澄清门禁入门](/articles/ai-agent-clarification-gate-for-java-beginners) `进阶治理` · 2026-11-19
- [AI Agent 工具执行账本入门](/articles/ai-agent-command-outbox-ledger-for-java-beginners) `进阶治理` · 2026-11-14
- [AI Agent 时间语义入门](/articles/ai-agent-time-semantics-for-java-beginners) `进阶治理` · 2026-10-28
- [AI Agent 运行状态版本迁移入门](/articles/ai-agent-state-schema-migration-for-java-beginners) `进阶治理` · 2026-10-27
- [AI Agent 事件流契约入门](/articles/ai-agent-event-stream-contract-for-java-beginners) `进阶治理` · 2026-10-19
- [AI Agent 异步上下文传播入门](/articles/ai-agent-async-context-propagation-for-java-beginners) `进阶治理` · 2026-10-18
- [AI Agent 身份与委托入门](/articles/ai-agent-identity-delegation-for-java-beginners) `进阶治理` · 2026-09-23
- [AI Agent 事务边界入门](/articles/ai-agent-transaction-boundary-for-java-beginners) `进阶治理` · 2026-09-09
- [AI Agent 多 Agent 结果仲裁入门](/articles/ai-agent-multi-agent-result-arbitration-for-java-beginners) `进阶治理` · 2026-08-27
- [Spring AI 会话并发控制入门](/articles/spring-ai-conversation-concurrency-control-for-beginners) `进阶治理` · 2026-08-25
- [AI Agent 执行租约与围栏令牌入门](/articles/ai-agent-execution-lease-fencing-token-for-java-beginners) `进阶治理` · 2026-08-18
- [AI Agent 完成条件验证入门](/articles/ai-agent-completion-verification-for-java-beginners) `进阶治理` · 2026-08-14
- [AI Agent 补偿事务入门](/articles/ai-agent-compensating-actions-for-java-beginners) `进阶治理` · 2026-08-05
- [AI Agent 上下文交接入门](/articles/ai-agent-handoff-context-contract-for-java-beginners) `进阶治理` · 2026-08-03
- [AI Agent 计划校验入门](/articles/ai-agent-plan-validation-for-java-beginners) `进阶治理` · 2026-08-03
- [AI Agent 无进展循环检测入门](/articles/ai-agent-no-progress-loop-detection-for-java-beginners) `进阶治理` · 2026-08-01
- [AI Agent 可恢复执行入门](/articles/ai-agent-durable-execution-for-java-beginners) `进阶治理` · 2026-07-27

<!-- AUTO-ARTICLES:END -->
