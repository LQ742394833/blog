---
title: AI Agent 事件流契约入门：别让前端把模型流片段当成业务状态
description: 面向 Java 和 Spring Boot 开发者，讲清 Agent 事件流如何区分模型增量、工具调用、审批、失败和完成状态，并设计可演进的事件契约。
date: 2026-10-19
tags:
  - AI Agent
  - LLM
  - Spring AI
  - 事件流
  - SSE
category: Agent 架构与编排
domain: agent-architecture
level: L3-进阶
articleType: deep-dive
---

# AI Agent 事件流契约入门：别让前端把模型流片段当成业务状态

很多 Agent Demo 都有一个看起来很简单的接口：后端把模型生成的文本片段通过 SSE 推给前端，前端收到什么就显示什么。

这个做法在“问一句、答一句”的聊天场景里勉强可用，但一旦 Agent 开始调用工具、等待审批、重试、暂停或异步执行，问题就会出现：前端看到了一段文本，并不代表业务动作已经完成；收到工具名称，也不代表工具真的执行成功；连接断开，更不代表任务失败。

本文用一个 Spring Boot Agent 任务作为例子，设计一份面向业务的事件流契约，让模型输出和业务状态各自承担清晰职责。

## 一、先看真实问题：流式输出不是业务状态

假设用户要求 Agent 查询订单并生成售后建议。运行过程可能是：

1. 模型开始输出解释文本。
2. 模型请求调用 `getOrder` 工具。
3. 后端执行工具并返回订单事实。
4. Agent 发现需要修改地址，进入人工审批。
5. 用户批准后，后端调用写操作工具。
6. Agent 生成最终建议，任务完成。

如果接口只返回字符串片段，前端很难可靠地回答以下问题：

| 问题 | 只看文本流能否判断 |
| --- | --- |
| 工具是否真的执行过 | 不能，模型可能只是在描述工具 |
| 当前是否等待用户审批 | 不能，文本不是状态机 |
| 写操作是否已经提交 | 不能，提交结果应该来自业务服务 |
| 断线后能否继续 | 不能，缺少事件编号和任务状态 |
| 最终结果是否可以展示为完成 | 不能，必须经过业务验收 |

因此，事件流要解决的不是“怎么把字传得更快”，而是“客户端如何观察一条 Agent 运行”。

## 二、小白先记住三个层次

### 1. 模型增量是表现层数据

模型流式返回的文本片段适合用于改善交互体验，例如逐字显示“我正在查询订单”。它不能直接成为订单状态、审批状态或工具执行状态。

### 2. 工具调用是执行请求

Spring AI 官方文档明确区分了模型请求和应用执行：模型只能请求调用工具，真正识别工具、校验参数并执行工具的是应用程序。这个边界意味着，事件中的 `tool.requested` 只能表达“模型提出请求”，不能表达“业务动作已成功”。

### 3. 业务状态是服务端事实

`approval.required`、`tool.succeeded`、`run.completed` 等状态应由后端根据真实执行结果发布。前端可以展示它们，但不应该根据一段自然语言自行推断。

可以把链路记成：

```text
模型增量 ──> 展示提示
模型工具请求 ──> 服务端校验与执行
业务执行结果 ──> 领域事件
领域事件 ──> 客户端状态机
```

## 三、设计一份最小事件契约

对于入门项目，不需要一开始就把所有内部日志暴露给浏览器。建议先定义少量稳定事件：

```json
{
  "eventId": "evt_01J9...",
  "runId": "run_01J9...",
  "sequence": 12,
  "type": "tool.succeeded",
  "occurredAt": "2026-10-19T10:15:30Z",
  "payload": {
    "toolName": "getOrder",
    "businessKey": "order_10086",
    "summary": "已读取订单基础信息"
  }
}
```

字段职责建议如下：

| 字段 | 作用 | 约束 |
| --- | --- | --- |
| `eventId` | 事件唯一标识 | 重放时不能变化 |
| `runId` | 关联一次 Agent 运行 | 不使用会话 ID 代替 |
| `sequence` | 同一运行内的顺序 | 服务端分配，客户端不要自造 |
| `type` | 稳定的事件类型 | 不要用自然语言标题充当类型 |
| `occurredAt` | 事件发生时间 | 使用带时区的标准时间 |
| `payload` | 类型对应的数据 | 不同类型不要共享一堆可空字段 |

### 推荐的事件类型

```text
run.started
text.delta
tool.requested
tool.succeeded
tool.failed
approval.required
run.paused
run.completed
run.failed
```

其中 `text.delta` 可以丢失或合并，`tool.succeeded` 和 `run.completed` 则必须可审计、可重放。事件可靠性要按类型区分，不要把所有事件都当成同一种消息。

## 四、Spring Boot 中如何发布事件

下面的代码只演示事件边界，不实现完整的模型循环。真实项目中，`AgentEventPublisher` 应位于 Agent 编排层和 SSE 适配层之间。

```java
/**
 * Agent 对外事件的最小结构。
 *
 * 该对象只承载客户端需要观察的运行事实，不直接暴露模型原始响应、内部异常堆栈或敏感工具参数。
 */
public record AgentEvent(
        String eventId,
        String runId,
        long sequence,
        String type,
        Instant occurredAt,
        Map<String, Object> payload) {
}
```

```java
/**
 * Agent 事件发布接口。
 *
 * 编排层通过该接口发布业务事件，SSE、WebSocket 或消息队列可以分别实现传输适配，避免业务代码绑定某一种连接方式。
 */
public interface AgentEventPublisher {

    /**
     * 发布一次 Agent 运行事件。
     *
     * @param event 已经完成脱敏和顺序分配的事件
     */
    void publish(AgentEvent event);
}
```

编排代码应该明确区分“请求工具”和“工具成功”：

```java
// MAIN：模型提出工具请求时，只发布请求事件，不提前宣称业务动作成功。
eventPublisher.publish(eventFactory.create(
        runId, "tool.requested", Map.of("toolName", toolName)));

ToolResult result = toolExecutor.execute(validatedArguments);

if (result.isSuccess()) {
    // MAIN：只有实际执行成功后，才发布成功事件。
    eventPublisher.publish(eventFactory.create(
            runId,
            "tool.succeeded",
            Map.of("toolName", toolName, "summary", result.summary())));
} else {
    eventPublisher.publish(eventFactory.create(
            runId,
            "tool.failed",
            Map.of("toolName", toolName, "errorCode", result.errorCode())));
}
```

这里没有把原始工具结果直接放进事件。工具结果可能包含个人资料、数据库字段或内部错误信息，应该先转换成客户端确实需要的摘要；完整事实保存在受控的运行记录中。

## 五、SSE 只是运输方式，不是契约本身

SSE 很适合服务器向浏览器推送单向事件，但它只解决连接和传输问题，不会自动解决以下工程问题：

- 事件是否落库后再发送；
- 客户端断线后如何补发；
- 重复事件如何去重；
- 事件类型如何兼容升级；
- 运行结束后是否还能查询最终状态。

一个较稳妥的实现是：

```text
Agent 编排器
   │
   ├─ 写入运行事件表（eventId、runId、sequence、payload）
   │
   └─ 发布到实时通道 ──> SSE 客户端

断线重连 ──> 根据 runId + sequence 补发 ──> 继续实时订阅
```

如果项目规模很小，也可以先使用内存发布器，但要明确它不具备断线恢复能力。不要把“当前连接没报错”误认为“事件已经可靠保存”。

## 六、客户端要按状态机处理事件

前端不应根据事件到达顺序随意修改按钮状态，而应定义可接受的状态迁移。例如：

```text
RUNNING
  ├─ approval.required ─> WAITING_APPROVAL
  ├─ run.completed      ─> COMPLETED
  ├─ run.failed         ─> FAILED
  └─ run.paused         ─> PAUSED

WAITING_APPROVAL
  ├─ approval.approved  ─> RUNNING
  └─ approval.rejected  ─> FAILED
```

收到旧事件时，客户端可以依据 `sequence` 丢弃已处理事件；收到未知的未来事件时，应该保留运行记录并提示需要升级，而不是把它当成完成事件。事件协议的演进优先考虑新增类型和新增字段，慎重修改已有字段含义。

## 七、哪些场景适合，哪些场景不适合

### 适合使用事件流契约

- Agent 需要展示工具调用、审批和长时间运行进度；
- 用户可能关闭页面后再回来查看任务；
- 一个运行需要被多个客户端或后台消费者观察；
- 需要审计“什么时候请求了工具、什么时候真正成功”。

### 不适合一开始就做复杂事件平台

- 只有同步问答，没有工具和异步状态；
- 事件只服务于单个页面，且没有断线恢复需求；
- 团队还没有明确哪些是业务事实，哪些只是模型表现层输出。

这时可以先返回最终结果和简单的加载状态，等出现真实的异步和审计需求后再引入持久化事件流。

## 八、常见坑

### 1. 用模型文本判断“已完成”

模型可以说“已经提交”，但提交事实应该来自工具执行结果和业务数据库。完成事件必须由后端验收条件触发。

### 2. 把原始异常推给浏览器

异常堆栈既可能泄露内部实现，也不适合指导用户操作。对外事件使用稳定错误码和可行动提示，内部日志保留关联 ID。

### 3. 只给事件加时间戳，不给顺序号

同一毫秒内可能有多个事件，分布式时钟也不能替代单次运行内的顺序号。客户端重放需要 `sequence` 或等价游标。

### 4. 把 `text.delta` 当成必须保存的审计记录

增量文本可以合并、丢弃或重新生成；工具成功、审批决定和完成状态才是需要稳定保存的业务事件。两者应使用不同的保留策略。

### 5. 开启观测内容导出却没有做敏感数据评估

Spring AI 的工具观测默认不导出工具参数和结果内容；如果为了排障打开内容导出，需要重新评估个人信息、业务机密和访问控制风险。

## 九、落地检查清单

1. 先列出客户端真正需要观察的运行状态。
2. 为每个状态定义唯一事件类型和最小 payload。
3. 将模型请求、工具执行结果和业务验收分开建模。
4. 为每次运行分配 `runId`，为每个事件分配不可变 `eventId` 和顺序号。
5. 决定哪些事件需要持久化、重放和审计。
6. 在 SSE 或 WebSocket 之外保留查询最终状态的 REST 接口。
7. 用断线、重复、乱序、未知事件和敏感数据测试客户端与服务端。

## 总结

Agent 的流式体验不应建立在“前端猜测模型想做什么”之上。模型增量用于展示，工具请求用于触发服务端校验，业务结果用于发布事实，事件状态机用于驱动客户端。

对 Java / Spring Boot 项目来说，最小可行路径是：先定义稳定的 `AgentEvent`，再把编排层与传输层解耦，最后根据断线恢复和审计需求决定是否持久化事件。这样即使将 SSE 换成 WebSocket 或消息队列，业务事件契约仍然可以保持稳定。

## 参考资料

- [Spring AI Tool Calling 官方文档](https://docs.spring.io/spring-ai/reference/1.0/api/tools.html)
- [Spring AI ToolCallingAdvisor 官方文档](https://docs.spring.io/spring-ai/reference/api/tools/tool-calling-advisor.html)
- [Spring AI Observability 官方文档](https://docs.spring.io/spring-ai/reference/observability/)
- [Spring AI ChatClient Streaming 官方文档](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Server-Sent Events，WHATWG HTML 标准](https://html.spec.whatwg.org/multipage/server-sent-events.html)

