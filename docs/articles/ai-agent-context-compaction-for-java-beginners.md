---
title: AI Agent 上下文压缩入门：摘要不是删日志
description: 面向 Java 开发者讲清 Agent 上下文为什么会膨胀，以及如何用可验证的压缩策略控制成本和记忆丢失。
date: 2026-08-29
tags:
  - AI Agent
  - 上下文工程
  - Spring AI
category: Agent 架构与编排
domain: agent-architecture
level: L2-实战
articleType: practice
---

# AI Agent 上下文压缩入门：摘要不是删日志

Agent 运行几轮后，提示词会同时包含用户对话、工具参数、工具结果和中间计划。上下文变长会推高延迟与费用，更危险的是超过模型窗口后不得不粗暴截断。上下文压缩的目标不是“删掉旧消息”，而是在预算内保留下一步决策真正需要的事实。

## 背景与问题

一个客服 Agent 先查订单，再查物流，最后发起退款。若每一轮都把完整 JSON 原样拼回提示词，几十轮后会出现三个问题：

- 模型输入 token 持续增长，延迟和成本不可预测。
- 截断通常按时间顺序丢弃内容，可能把退款金额、权限结论一起删掉。
- 压缩由模型自由总结，可能把“已批准”和“待批准”混为一谈。

因此，压缩应当是有边界、有结构、可回放的工程步骤。

## 先理解三个概念

### 上下文窗口不是长期记忆

上下文窗口是一次模型请求可读取的输入和输出总量；长期记忆则是应用保存、按需检索的数据。扩大窗口只能延后问题，不能替代数据库中的订单事实或审计记录。

### 压缩与摘要的区别

摘要是内容形式，压缩是决策流程。合格的压缩流程还要决定保留哪些原文、哪些字段必须结构化保存、何时触发，以及压缩失败时如何停止继续调用。

### 可丢弃信息与不可丢弃信息

思考草稿、重复的工具回显通常可丢弃；用户目标、约束条件、工具错误、授权结果、业务主键和未完成动作通常不可丢弃。分类应由业务定义，而不是让模型自行猜测。

## 适用与不适用场景

适合长流程 Agent、需要多次工具调用的运营助手、代码分析任务和多轮客服会话。不适合把压缩结果当作财务或合规事实来源，也不适合替代完整审计日志、原始消息存储和数据库状态。

## 工程落地思路

### 1. 先设预算，再决定触发点

应用应为输入、输出和保留安全余量分别设预算。不要等服务端返回“context length exceeded”才处理。实际 token 计算应使用目标模型提供的 tokenizer 或 API 用量字段；不同模型的估算值不能直接混用。

### 2. 把上下文分成四层

| 层 | 内容 | 默认策略 |
| --- | --- | --- |
| 当前回合 | 用户最新问题、待执行动作 | 原样保留 |
| 任务状态 | 目标、约束、已确认事实、待办项 | 结构化保留 |
| 工具证据 | 参数、状态码、关键返回字段 | 摘要并保留引用 ID |
| 历史对话 | 已解决的问答和重复解释 | 可压缩或按需检索 |

### 3. 在模型调用前执行确定性压缩

下面的服务只负责整理“可压缩历史”，不修改订单状态，也不把摘要写回业务表。核心字段使用中文注释说明业务约束。

```java
/**
 * Agent 上下文压缩服务：在模型调用前生成受控摘要，避免上下文无限增长。
 * 摘要仅用于后续推理，原始消息和业务事实仍由持久化层保存。
 */
@Service
public class AgentContextCompactionService {

    /**
     * 当估算输入超过预算时压缩历史消息。
     * @param messages 当前会话消息，顺序必须与原始对话一致
     * @param inputTokenBudget 输入 token 预算
     * @return 用于下一次模型调用的消息列表
     */
    public List<Message> compactIfNeeded(List<Message> messages, int inputTokenBudget) {
        int estimatedTokens = messages.stream()
                .mapToInt(message -> message.getText().length() / 2)
                .sum();
        if (estimatedTokens <= inputTokenBudget) {
            return messages;
        }

        // MAIN：只压缩已完成的历史回合，当前用户问题和未完成工具调用必须保留。
        List<Message> recent = messages.subList(Math.max(0, messages.size() - 8), messages.size());
        String summary = "历史摘要：保留用户目标、约束、授权结论、业务主键和未完成待办；" +
                "原始证据仍以消息 ID 保存，不把摘要当作业务事实。";
        return List.of(new SystemMessage(summary), recent.toArray(new Message[0]));
    }
}
```

示例中的字符数除法只是演示触发流程，生产环境必须替换为目标模型 tokenizer，并覆盖多语言、工具 JSON 和系统提示词。Spring AI 的 `ChatMemory` / `MessageChatMemoryAdvisor` 可以管理消息窗口，但“哪些事实不可丢失”仍属于应用业务规则，不能交给通用窗口策略决定。

### 4. 为摘要建立版本和证据引用

每次压缩生成 `summaryVersion`，记录覆盖的消息 ID 范围、模型版本、提示词版本和创建时间。摘要中的关键事实应带 `evidenceIds`，需要追溯时从原始消息或业务表重新读取，而不是继续相信摘要。

### 5. 压缩后做门禁校验

至少检查：用户目标是否存在、租户和权限是否一致、待办动作是否仍有依据、关键金额和主键是否可追溯。校验失败时停止 Agent 并要求重新加载原始证据，不能静默生成“看起来完整”的摘要。

## 常见坑

1. **只保留最近 N 条消息**：时间窗口无法识别跨轮次的重要约束。
2. **把工具结果全文塞进摘要**：大 JSON 仍会膨胀，应保存关键字段和证据 ID。
3. **摘要覆盖原始记录**：压缩是推理优化，不是数据归档；必须保留可审计的原文。
4. **忽略并发压缩**：同一会话的两个请求可能同时生成摘要，应使用会话版本号做条件更新。
5. **用摘要直接执行写操作**：高风险动作执行前重新读取权威业务状态，并重新校验权限。

## 实践建议

- 先做“结构化任务状态 + 最近窗口”，再引入模型摘要，便于定位问题。
- 把压缩前后 token、事实丢失率、工具重放率和人工接管率纳入监控。
- 用固定对话回放集测试：正常完成、工具超时、权限变化、用户改口和跨语言输入。
- 对摘要模型设置独立预算和超时；压缩本身失败时应暂停任务，而不是无限重试。
- 将模型摘要视为不可信派生数据，关键事实始终回到数据库或原始工具证据。

## 总结

上下文压缩解决的是“模型每次该看到什么”，不是“系统记住了什么”。Java / Spring Boot Agent 可以用消息窗口控制规模，再用结构化状态、证据引用、版本校验和回放评测保证可靠性。真正上线前，先定义不可丢失事实和失败门禁，再选择摘要算法与模型。

## 参考资料

- [Spring AI Chat Memory](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
- [Spring AI MessageChatMemoryAdvisor Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/chat/client/advisor/MessageChatMemoryAdvisor.html)
- [Spring AI Token Usage](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [OpenAI Responses API：上下文与输入输出](https://platform.openai.com/docs/guides/text)
- [Anthropic：上下文窗口与长上下文最佳实践](https://docs.anthropic.com/en/docs/build-with-claude/context-windows)
