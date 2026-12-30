---
title: Spring AI MCP Progress 入门：让长时间工具调用可见、可控
description: 面向 Java 开发者介绍 MCP Progress Notification 的工作原理，以及如何在 Spring AI 中处理长任务进度、超时和取消。
date: 2026-09-03
tags:
  - Spring AI
  - MCP
  - AI Agent
  - 工程化
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L2-实战
articleType: practice
---

# Spring AI MCP Progress 入门：让长时间工具调用可见、可控

## 背景：工具没失败，用户却以为它卡死了

AI Agent 经常要调用导出报表、扫描代码、批量同步等工具。这些操作可能持续几十秒甚至几分钟。若客户端只能等待最终响应，就会出现三个问题：用户重复点击、网关误判超时，以及运维无法区分“仍在执行”和“已经失联”。

MCP Progress Notification 用一条独立的通知消息报告阶段性进度。它不替代最终结果，也不等同于链路追踪，而是面向调用方的实时状态信号。Spring AI MCP Server 可以从 exchange 发送进度，MCP Client 则通过 progress consumer 或 `@McpProgress` 接收。

## 先理解三个核心概念

| 概念 | 含义 | 小白类比 |
| --- | --- | --- |
| progressToken | 一次调用的关联标识 | 快递单号 |
| progress | 当前已完成的数值 | 已处理件数 |
| total | 总量，可选 | 总件数 |

`progress` 不强制要求是百分比。服务端可以发送 `3/10`，也可以发送 `0.3/1.0`。客户端必须根据是否存在 `total` 决定展示“3/10”还是“30%”，不能擅自把任意数值当成百分比。

## 什么时候适合使用

适合：批量文件处理、分页同步、长时间计算、需要展示阶段状态的异步工具。

不适合：几十毫秒即可完成的查询、把进度当作业务完成凭证、用通知承载大结果或敏感数据。最终业务状态仍应由工具响应和服务端持久化状态决定。

## 服务端：在 Spring AI MCP 工具中发送进度

下面示例展示同步服务器处理 10 个分片，并在每个分片完成后通知客户端。实际项目中应把分片处理设计成可重试且幂等的业务操作。

```java
/**
 * MCP 长任务工具示例：处理批量分片并主动报告进度。
 */
@Component
public class ReportTool {

    /**
     * 生成报表文件。
     *
     * @param exchange MCP 请求上下文，用于发送进度通知
     * @param request 报表请求参数
     * @return 最终生成结果，进度通知不会替代该返回值
     */
    @McpTool(description = "生成报表文件")
    public ReportResult generate(McpSyncServerExchange exchange, ReportRequest request) {
        int total = 10;
        for (int completed = 1; completed <= total; completed++) {
            reportRepository.processShard(request, completed);
            exchange.progressNotification(ProgressNotification.builder(
                    "report-" + request.reportId(), completed)
                .total(total)
                .message("已处理第 " + completed + " 个分片")
                .build());
        }
        return reportRepository.finish(request);
    }
}
```

进度 token 应来自当前请求或框架提供的 token，不能把用户可猜测的业务编号当成跨请求共享状态。若任务会跨进程运行，进度还应写入任务表，通知只是加速 UI 更新的“瞬时信号”。

## 客户端：把通知接到日志、指标和界面

程序化配置可以注册进度消费者：

```java
@Bean
McpClientCustomizer<McpSyncClient.SyncSpec> progressCustomizer() {
    return (serverName, spec) -> spec.progressConsumer(progress -> {
        double value = progress.progress();
        Double total = progress.total();
        log.info("MCP进度 server={} token={} progress={} total={} message={}",
                serverName, progress.progressToken(), value, total, progress.message());
        progressTracker.update(serverName, progress.progressToken(), value, total);
    });
}
```

如果使用注解方式，Spring AI 提供 `@McpProgress` 处理器。处理器要快速返回，避免在通知回调里执行数据库慢查询或再次调用模型；需要持久化时，可投递到受控队列。

## 工程落地：进度、超时与取消要分层

1. **调用超时**：HTTP/MCP 请求超时只表示客户端不再等待，不代表服务端已经停止。
2. **业务截止时间**：把 deadline 传入工具，在每个分片前检查；超过截止时间就停止后续工作并记录明确状态。
3. **取消语义**：通知本身不是取消协议。需要取消时，应提供独立的取消接口或任务状态，并让执行器检查取消标记。
4. **最终对账**：任务表记录 `RUNNING、SUCCEEDED、FAILED、CANCELLED`，最终状态以服务端落库为准。

推荐的状态流转如下：

```text
QUEUED -> RUNNING -> SUCCEEDED
                  -> FAILED
                  -> CANCELLED
```

客户端收到进度倒退、token 不匹配或超过截止时间的通知时，应记录异常并等待最终响应或查询任务状态，而不是继续把旧进度展示为最新状态。

## 常见坑

- 只发送进度、不返回最终结果：客户端无法获得业务产物。
- 进度频率过高：每条记录都通知会放大网络和日志开销，应按时间或批次节流。
- 把 `total=100` 写死：不同任务总量变化时会导致错误百分比。
- 断线后从零开始执行：重连应查询任务状态，不能盲目再次调用非幂等工具。
- 用进度日志替代审计：进度是可丢失的通知，不能证明谁在什么时间完成了什么业务动作。

## 实践建议

- 为每次工具调用生成唯一 token，并在日志、指标、任务表中统一关联。
- 进度消息只放阶段、计数和简短提示，不携带原始文件、用户隐私或模型提示词。
- 对通知做采样和限频，最终失败必须有结构化错误和可查询任务状态。
- 为“通知丢失、重复、乱序、客户端断线”编写集成测试。
- 生产部署优先选择支持长连接的 MCP 传输，并在网关配置空闲超时、最大请求时长和连接数上限。

## 总结

MCP Progress Notification 解决的是“长任务正在做什么”的可见性问题。Spring AI 负责把通知发送和接收接入 MCP 生命周期，但不会替你设计任务状态机、取消机制、幂等策略和权限边界。把进度当作实时提示，把最终响应与持久化状态当作业务事实，才能让 Agent 的长时间工具调用既可观察又可控。

## 参考资料

- [Spring AI MCP Server Boot Starter：Progress](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-streamable-http-server-boot-starter-docs.html)
- [Spring AI MCP Client Annotations：@McpProgress](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-annotations-client.html)
- [Spring AI MCP Client Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html)
- [MCP 2025-06-18 Specification：Progress tracking](https://modelcontextprotocol.io/specification/2025-06-18/index)
