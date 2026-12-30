---
title: AI Agent 事务边界入门：别把模型循环包进一个长事务
description: 以 Spring Boot 为例拆分模型调用、工具执行与数据库提交，避免连接池耗尽和半成品状态。
date: 2026-09-09
tags:
  - AI Agent
  - LLM
  - Spring AI
  - 事务管理
category: Agent 架构与编排
domain: agent-architecture
level: L3-进阶
articleType: deep-dive
---

# AI Agent 事务边界入门：别把模型循环包进一个长事务

很多 Java 开发者第一次把 Agent 接入业务系统时，会在 Controller 调用的方法上直接加 `@Transactional`。这样看起来很安全，实际上可能让数据库连接一直等待模型响应、人工审批或外部 HTTP 工具，最终拖垮连接池。正确做法是：让 Agent 编排负责状态流转，让每个短小的业务写操作单独提交。

## 背景：模型思考不是数据库事务

Spring AI 的 Tool Calling 会经历“模型请求工具—Java 方法执行—结果回传模型”的往返循环。模型可能连续调用多个工具，也可能因为网络或人工确认暂停。Spring 事务则通常绑定在被代理方法的调用线程上，并在方法结束时提交或回滚。两者的生命周期并不相同。

如果把整个 `runAgent` 标成事务，常见后果包括：

- 一次慢模型调用长期占用连接，连接池耗尽；
- 前一步写入尚未提交，后续工具或异步 worker 看不到它；
- 外部系统已经成功，但数据库回滚，形成无法自动回滚的半成功；
- 重试整条 Agent 时重复执行原本已经成功的副作用。

## 先建立三个边界

| 边界 | 允许做什么 | 不应做什么 |
| --- | --- | --- |
| 编排层 | 读取状态、调用模型、决定下一步、记录事件 | 持有数据库事务等待模型 |
| 观察工具 | 查询并返回带版本的事实 | 在查询里顺便修改业务数据 |
| 命令工具 | 校验版本、执行一次短事务写入 | 依赖几分钟前的旧观察直接写入 |

一次 Agent 运行可以表示为：`读取状态 → 模型调用 → 工具命令（短事务）→ 保存事件（短事务）→ 下一轮`。每一步都能独立重试和审计。

## Spring Boot 落地示例

下面的服务让模型调用位于事务外，只有真正改变订单状态的命令进入事务。`@Transactional` 方法放在独立 Bean 上，确保通过 Spring 代理调用。

```java
/** Agent 编排服务：不持有数据库事务，负责驱动模型与工具循环。 */
@Service
public class OrderAgentService {

    private final ChatClient chatClient;
    private final OrderCommandService orderCommandService;
    private final AgentRunRepository agentRunRepository;

    public String run(String runId, String userGoal) {
        AgentRun run = agentRunRepository.load(runId);
        String decision = chatClient.prompt()
            .system("你是订单处理 Agent，只能通过已声明工具改变订单状态。")
            .user(userGoal)
            .call()
            .content();

        if ("CANCEL_ORDER".equals(decision)) {
            // MAIN：命令工具内部自行开启短事务，并用版本号防止覆盖新状态。
            orderCommandService.cancel(run.orderId(), run.expectedVersion());
        }

        agentRunRepository.appendEvent(runId, decision);
        return decision;
    }
}

/** 订单命令服务：一个业务命令对应一次短事务。 */
@Service
public class OrderCommandService {

    @Transactional
    public void cancel(String orderId, long expectedVersion) {
        Order order = orderRepository.findByIdAndVersion(orderId, expectedVersion);
        order.cancel();
        orderRepository.save(order);
    }
}
```

生产代码还应把命令参数做 Bean Validation，把 `runId`、工具名、幂等键和预期版本写入事件表。若命令因版本冲突失败，应返回结构化的 `CONFLICT`，让 Agent 重新读取事实，而不是盲目重试旧参数。

## 什么时候需要更强的一致性

如果一次任务要同时写订单库和发送消息，不要试图用一个长事务包住消息发送。可以在同一个短事务中写入 Outbox 事件，再由可靠投递器发送；消费者使用幂等键。跨多个数据库或外部支付系统时，应设计 Saga/补偿动作，并明确“已成功但结果未知”的状态。

## 不适用场景

纯只读问答、只访问内存缓存的短流程不需要为了 Agent 概念额外引入事务编排。若业务确实要求多个本地表必须原子提交，可以保留一个短事务，但仍应把模型和网络调用移到事务开始前或提交之后。

## 常见坑与检查清单

1. **自调用导致事务注解失效**：同一个类里 `this.write()` 不会经过代理，应拆分到独立服务。
2. **事务里调用模型**：用日志记录事务开始到提交的耗时，重点关注 P95 是否包含模型延迟。
3. **把观察结果当锁**：查询结果必须携带版本或时间戳，命令提交前重新校验。
4. **重试没有幂等键**：工具重试、消息重投和 Agent 恢复都要复用同一个业务幂等键。
5. **只测最终答案**：测试应断言模型调用不在事务内、命令失败会回滚、重复命令不会重复扣款。

## 实践建议

- 将 Agent 运行状态设计为显式状态机：`PLANNING`、`WAITING_TOOL`、`COMMITTING`、`DONE`、`FAILED`。
- 为每次工具调用记录事务耗时、连接池等待时间、提交结果和幂等键，但不要记录完整敏感提示词。
- 让工具返回事实版本和可重试类别，编排层据此决定重新观察、等待或人工升级。
- 使用集成测试模拟模型慢响应、数据库死锁、消息发送超时和重复投递。

## 小结

Agent 的模型循环是可暂停、可重试的流程，不是数据库事务。把事务缩小到单个业务命令，配合版本校验、Outbox 和幂等键，才能在模型不确定、工具有延迟的情况下保持业务数据可解释、可恢复。

## 参考资料

- [Spring AI Tool Calling 官方文档](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring Framework 事务管理参考](https://docs.spring.io/spring-framework/reference/data-access/transaction.html)
- [Spring Framework `@Transactional` 说明](https://docs.spring.io/spring-framework/reference/data-access/transaction/declarative/annotations.html)
