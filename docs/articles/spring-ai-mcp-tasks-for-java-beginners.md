---
title: Spring AI MCP Tasks 入门：把长时间 AI 任务变成可查询的状态
description: 面向 Java 开发者解释 MCP Tasks 的任务生命周期、轮询与取消边界，并给出 Spring Boot 应用落地长任务的工程方案。
date: 2026-08-24
tags:
  - Spring AI
  - MCP
  - Java
  - Agent 工程化
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L2-实战
articleType: practice
---

# Spring AI MCP Tasks 入门：把长时间 AI 任务变成可查询的状态

当 AI 工具需要生成报告、批量处理文件或等待人工审批时，一次 HTTP 请求很容易超过网关超时。MCP Tasks 提供了一种协议层的任务句柄：调用方先拿到任务状态，再通过查询、获取结果或取消来管理后续过程。

本文面向有 Java / Spring Boot 基础、但刚接触 MCP 的读者。重点不是复制一个“万能 Agent”，而是理解协议状态与应用任务系统之间的边界。

## 一、背景：为什么不能一直阻塞一次请求

同步调用适合几十秒内能完成的查询。长任务则会遇到三个问题：

1. 反向代理和负载均衡器通常有响应超时，连接断开后服务端仍可能继续消耗模型和 CPU。
2. 客户端无法区分“服务端正在处理”和“任务已经失败”，重试可能造成重复执行。
3. 任务结果可能很大，直接塞进一次响应会放大内存、上下文和网络压力。

MCP Tasks 的思路是把“执行”与“读取结果”拆开：先创建任务，之后根据任务 ID 查询状态，任务完成后再获取结果。

## 二、核心概念：任务不是线程，也不是消息队列

在 MCP 规范中，任务通常经历 `working`、`input_required`、`completed`、`failed`、`cancelled` 等状态。具体状态和可用操作以所采用的 MCP 版本为准，客户端必须通过能力协商确认服务端是否支持 Tasks。

可以把它理解为一张协议层状态表：

| 概念 | 含义 | 应用侧对应物 |
| --- | --- | --- |
| Task ID | 客户端后续操作使用的稳定标识 | 数据库中的 `task_id` |
| 状态 | 当前生命周期阶段 | 状态机字段 |
| 状态消息 | 供客户端展示或决策的简短信息 | 进度事件或审批提示 |
| 结果 | 任务完成后的工具输出 | 结果表、对象存储地址或摘要 |
| 取消 | 请求停止尚未完成的工作 | `Future.cancel`、作业取消标记 |

协议状态只描述“对方如何观察任务”。真正的重试、租约、幂等键、权限和持久化，仍然需要你的 Spring Boot 应用负责。

## 三、适用与不适用场景

适合使用 Tasks 的场景：

- 批量读取多个文件并生成汇总报告；
- 需要等待人工确认后才能继续的工具调用；
- 调用外部系统，耗时可能跨越网关超时，但结果可稍后读取。

不适合的场景：

- 纯查询且能在短时间内返回；
- 只需要逐字输出的对话流，此时 SSE 或 WebSocket 更直接；
- 没有持久化、取消和权限设计，却想靠协议自动获得可靠任务执行。

## 四、Spring Boot 落地：先设计状态机

建议先建立最小任务表，而不是把状态藏在内存线程里：

```sql
CREATE TABLE ai_task (
    task_id VARCHAR(64) PRIMARY KEY,
    tenant_id VARCHAR(64) NOT NULL,
    status VARCHAR(32) NOT NULL,
    request_hash VARCHAR(128) NOT NULL,
    result_uri VARCHAR(512),
    error_code VARCHAR(64),
    created_at TIMESTAMP NOT NULL,
    updated_at TIMESTAMP NOT NULL
);
```

`request_hash` 用于幂等判断，`tenant_id` 用于数据隔离。状态变更必须由服务端控制，不能接受模型直接传入的目标状态。

下面是一个简化的服务接口示例：

```java
/**
 * AI 长任务服务：负责创建任务、查询状态和取消执行。
 * 任务状态持久化在数据库中，具体执行交给受控的后台执行器。
 */
public interface AiTaskService {

    /**
     * 创建或复用幂等任务。
     *
     * @param command 已通过认证和参数校验的任务请求
     * @return 可供客户端后续查询的任务摘要
     */
    TaskSnapshot submit(SubmitTaskCommand command);

    /**
     * 查询当前租户可见的任务状态。
     *
     * @param taskId 任务标识
     * @param tenantId 当前登录租户
     * @return 任务快照
     */
    TaskSnapshot get(String taskId, String tenantId);

    /**
     * 请求取消任务。取消是协作式的，不能承诺已经开始的外部调用立即停止。
     *
     * @param taskId 任务标识
     * @param tenantId 当前登录租户
     */
    void cancel(String taskId, String tenantId);
}
```

提交任务时，事务只负责写入 `working` 记录和投递可靠的后台事件；执行器读取任务后再调用模型或外部工具。这样即使 Web 请求断开，任务仍有可追踪的生命周期。

## 五、客户端轮询、结果读取与取消

客户端拿到 Task ID 后，应采用带退避的轮询，并设置总截止时间：

```java
Duration delay = Duration.ofSeconds(1);
Duration maxDelay = Duration.ofSeconds(15);
Instant deadline = Instant.now().plus(Duration.ofMinutes(10));

while (Instant.now().isBefore(deadline)) {
    TaskSnapshot snapshot = taskClient.get(taskId);
    if (snapshot.isTerminal()) {
        return snapshot;
    }
    Thread.sleep(delay.toMillis());
    delay = delay.multipliedBy(2).compareTo(maxDelay) > 0 ? maxDelay : delay.multipliedBy(2);
}
throw new TimeoutException("任务超过客户端等待截止时间");
```

生产代码应使用异步调度器而不是占用 Servlet 线程；示例只用于说明状态转换。轮询间隔要结合服务端负载，不能因为“实时”而每几十毫秒查询一次。

取消流程也要分层处理：先把数据库状态改为取消请求，再让执行器检查取消标记；已经发出的不可取消外部请求，需要通过幂等和结果对账避免重复副作用。

## 六、与 Spring AI、MCP 和后台作业的边界

- Spring AI 提供 MCP 客户端和服务端集成能力，但具体 Tasks 支持取决于使用的版本、传输方式和对端实现，不能仅凭依赖名称推断全部 API。
- MCP Tasks 是跨客户端与服务端的协议语义；Spring 的 `@Async`、消息队列或 Quartz 是应用内部执行机制，两者可以组合但不是同一层。
- 如果只是把长任务放进线程池，却没有数据库状态、权限校验和幂等控制，断电或重复提交仍会造成不可追踪的执行。

## 七、常见坑

### 1. 把 `working` 当成进度百分比

协议状态表示生命周期，不代表精确百分比。需要进度时，使用明确的业务事件或阶段字段，并允许“无法估算”。

### 2. 取消接口返回成功就认为任务停止

取消通常是请求，不是强杀。必须在执行器、外部调用和结果落库处分别检查取消状态。

### 3. 任务 ID 可猜测或不做租户校验

任务查询和结果读取必须绑定认证主体、租户和资源权限。Task ID 不是授权凭证。

### 4. 只在内存保存任务

单实例演示可以这样做，生产环境扩容、重启或故障转移后会丢状态。至少要持久化状态和幂等键。

## 八、实践建议

1. 先定义终态集合和允许的状态转移，再实现 API；非法转移直接失败并记录日志。
2. 为提交、查询、取消分别设计权限，而不是只保护提交接口。
3. 结果优先保存为可过期的对象或摘要，避免把大结果长期放在任务表和模型上下文中。
4. 记录任务创建者、模型版本、工具版本和失败原因，便于重放与审计。
5. 用集成测试覆盖断线、重复提交、取消竞态、执行器重启和租户越权读取。

## 九、总结

MCP Tasks 解决的是“长时间 MCP 操作如何被观察和管理”的协议问题。对 Java / Spring Boot 应用来说，可靠落地仍要依靠持久化状态机、幂等提交、后台执行器、权限隔离和协作式取消。先把任务生命周期设计清楚，再决定使用 Spring AI MCP 集成、消息队列还是定时调度，系统会更容易演进。

## 参考资料

- [Model Context Protocol Tasks 规范（2025-11-25）](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/tasks)
- [Spring AI MCP 概览](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-overview.html)
- [Spring AI MCP Client Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html)
- [Spring Framework Task Execution and Scheduling](https://docs.spring.io/spring-framework/reference/integration/scheduling.html)
