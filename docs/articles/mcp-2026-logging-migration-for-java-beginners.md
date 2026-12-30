---
title: MCP 2026 日志迁移入门：从协议内日志转向 SLF4J 与 OpenTelemetry
description: 面向 Java 开发者解释 MCP 2026-07-28 为什么弃用协议内日志，以及如何在 Spring Boot 中迁移到应用日志、指标与链路追踪。
date: 2026-09-08
tags:
  - MCP
  - Spring Boot
  - OpenTelemetry
  - AI 工程化
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L2-实战
articleType: practice
---

# MCP 2026 日志迁移入门：从协议内日志转向 SLF4J 与 OpenTelemetry

MCP 在 `2026-07-28` 规范中正式弃用了协议内 Logging。对新的 Spring Boot MCP 服务，推荐把诊断信息写入标准错误流或应用日志，并用 Micrometer Observation、链路追踪和指标完成生产可观测性；已有的 `logging/setLevel` 与 `notifications/message` 可以在兼容旧客户端时暂时保留，但不应继续成为新系统的核心监控通道。

## 背景：一条 MCP 日志为什么会变成架构问题

旧版 MCP Logging 允许客户端调用 `logging/setLevel` 设置最低日志级别，服务端再通过 `notifications/message` 推送结构化日志。它适合让开发者在客户端界面快速观察服务端状态，却也把运行日志绑到了协议连接上：

- 客户端需要实现日志能力、过滤和展示；
- 日志生命周期依赖 MCP 连接，断线后不适合承担可靠留存；
- 多个客户端可能要求不同级别，服务端需要维护连接级状态；
- 生产日志还需要检索、告警、脱敏、留存和访问控制，协议本身并不提供完整方案。

因此，MCP `2026-07-28` 将 Roots、Sampling 和 Logging 标记为弃用。弃用不是立即删除：旧协议版本中的能力仍处于兼容窗口，但新实现不应再主动采用。规范给出的日志迁移方向是：STDIO 服务写入 `stderr`，生产可观测性使用 OpenTelemetry。

## 核心概念：协议日志、应用日志与遥测不是一回事

| 能力 | 主要消费者 | 解决的问题 | 是否适合长期留存 |
| --- | --- | --- | --- |
| MCP 协议日志 | MCP 客户端 | 在连接内向用户展示服务端消息 | 不适合 |
| SLF4J 应用日志 | 开发与运维平台 | 记录业务事件、异常和诊断信息 | 适合 |
| 指标 | 监控与告警系统 | 聚合成功率、延迟、调用量等趋势 | 适合 |
| 链路追踪 | 分布式追踪平台 | 串联一次请求经过的服务与工具 | 适合 |

迁移的关键不是把 `notifications/message` 机械替换成 `log.info()`，而是先判断一条信息属于哪种信号。单次工具失败详情应进入日志和 Span；调用耗时与失败率应进入指标；面向最终用户的进度提示应使用业务响应或仍受支持的进度机制，而不是伪装成日志。

## 版本边界：Spring AI 文档为什么还能看到 @McpLogging

截至本文写作时，Spring AI `2.0.1` 文档仍提供 `@McpLogging`、客户端日志处理器和 Java MCP SDK 的日志通知示例。这些 API 对旧协议兼容仍然有价值，但与 MCP 最新规范的推荐方向存在时间差。

工程上应同时记录三个版本：Spring AI 版本、底层 MCP Java SDK 版本、协商后的 MCP 协议版本。不要仅看到 Java API 仍可编译，就推断该能力适合新项目。升级前应通过互操作测试确认双方究竟协商到了哪个协议版本。

## 适用场景与不适用场景

下面这些场景适合迁移到标准可观测性：

- MCP 服务需要在 Kubernetes、虚拟机或云平台长期运行；
- 需要跨 MCP 客户端、业务服务和数据库关联一次调用；
- 需要基于错误率、P95 延迟或工具拒绝率告警；
- 日志需要集中脱敏、分级授权和按周期留存。

旧版协议日志仍可临时用于兼容已经部署的 `2025-11-25` 或更早客户端，以及本地调试工具。它不适合承担安全审计、计费依据、合规留存或生产告警，因为消息是否被接收和持久化取决于客户端实现与连接状态。

## 工程落地：先建立统一的观测模型

建议为每次 MCP 工具调用统一记录以下低基数字段：

| 字段 | 示例 | 用途 |
| --- | --- | --- |
| `mcp.tool.name` | `query-order-summary` | 区分工具 |
| `mcp.protocol.version` | `2026-07-28` | 排查版本兼容问题 |
| `outcome` | `success`、`error`、`denied` | 聚合结果 |
| `error.type` | `DownstreamTimeoutException` | 分类故障 |
| `trace_id` / `span_id` | 追踪系统生成 | 串联日志与链路 |

不要把用户问题、完整工具参数、模型回复、身份证号、Token 或订单详情放进指标标签。指标标签值种类过多会造成高基数；敏感正文即使进入日志，也必须经过字段白名单或脱敏。

## Spring Boot 示例：用 Observation 包住工具执行

下面示例让一次工具调用同时产生计时、结果标签和 Trace，并使用 SLF4J 记录必要事件。示例中的业务服务继续负责授权，观测代码不改变业务结果，也不吞掉异常。

```java
package com.example.ai.order;

import io.micrometer.observation.Observation;
import io.micrometer.observation.ObservationRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.ai.mcp.annotation.McpTool;
import org.springframework.ai.mcp.annotation.McpToolParam;
import org.springframework.stereotype.Component;

/**
 * 订单查询 MCP 工具，演示使用统一可观测性替代协议内诊断日志。
 */
@Component
public class ObservableOrderMcpTools {

    private static final Logger LOGGER = LoggerFactory.getLogger(ObservableOrderMcpTools.class);

    private final OrderService orderService;
    private final ObservationRegistry observationRegistry;

    public ObservableOrderMcpTools(
            OrderService orderService,
            ObservationRegistry observationRegistry) {
        this.orderService = orderService;
        this.observationRegistry = observationRegistry;
    }

    /**
     * 查询当前主体有权访问的订单摘要。
     *
     * @param orderNo 业务订单号
     * @return 已脱敏的订单摘要
     */
    @McpTool(name = "query-order-summary", description = "查询当前用户有权访问的订单摘要")
    public OrderSummary queryOrderSummary(
            @McpToolParam(description = "业务订单号", required = true) String orderNo) {
        // MAIN：工具名是低基数标签；订单号属于业务数据，不能作为指标标签。
        return Observation.createNotStarted("mcp.tool.call", observationRegistry)
                .lowCardinalityKeyValue("mcp.tool.name", "query-order-summary")
                .observe(() -> {
                    LOGGER.info("开始执行 MCP 工具，toolName=query-order-summary");
                    return orderService.findAuthorizedSummary(orderNo);
                });
    }
}
```

`Observation` 会依据项目配置生成指标或 Trace。异常应继续向上抛出，由 Observation 和统一异常处理记录失败；不要为了让监控“显示成功”而捕获异常并返回空对象。

## 基础依赖与配置

Spring Boot 使用 Micrometer Observation 统一指标和追踪。一个常见的最小依赖组合如下，具体版本由当前项目的 Spring Boot BOM 管理：

```xml
<dependency>
  <groupId>org.springframework.boot</groupId>
  <artifactId>spring-boot-starter-actuator</artifactId>
</dependency>

<dependency>
  <groupId>io.micrometer</groupId>
  <artifactId>micrometer-tracing-bridge-otel</artifactId>
</dependency>

<dependency>
  <groupId>io.opentelemetry</groupId>
  <artifactId>opentelemetry-exporter-otlp</artifactId>
</dependency>
```

不同 Spring Boot 大版本的 OTLP 属性名和自动配置范围可能变化，配置时必须对照所用版本的官方文档。尤其要注意：Spring Boot 官方文档明确说明，OpenTelemetry 日志并不会像 Trace 一样自动导出。可以让应用继续输出 JSON 日志，再由日志采集器或 OpenTelemetry Collector 接收；不要仅添加 OTLP 依赖就假设日志已经上传。

## STDIO 服务必须区分 stdout 与 stderr

STDIO 传输通常把 `stdout` 留给 JSON-RPC 协议帧。普通日志写入 `stdout` 可能污染协议流，造成客户端解析失败。应用诊断日志应写到 `stderr`，并让日志框架配置与传输方式保持一致。

这也是不能用 `System.out.println` 调试 STDIO MCP 服务的原因。Java 业务代码统一使用 SLF4J；部署侧再决定输出格式、文件滚动和采集方式。

## 从旧版 @McpLogging 平滑迁移

可以按以下顺序迁移，而不是一次性删除兼容能力：

1. 盘点客户端与服务端实际协商的协议版本，并统计 `logging/setLevel` 的使用者。
2. 先把告警、审计和故障定位迁入日志平台、指标与 Trace，确保不再依赖客户端日志。
3. 对旧协议连接保留 `@McpLogging` 处理器或日志通知，但标记为兼容路径。
4. 新客户端不再把协议日志作为必选能力，新服务端不再新增协议日志调用。
5. 通过双栈互操作测试验证旧客户端仍可用、最新协议调用也不会依赖已弃用方法。
6. 当兼容窗口和业务客户端允许时，再删除旧处理器与能力声明。

如果系统必须同时支持多版客户端，版本分支应集中在协议适配层。业务 Service 不应知道日志究竟经由旧 MCP 通知还是标准观测系统传输。

## 常见坑

- 把“弃用”理解为“今天就删除”：旧版客户端仍可能依赖它，先测版本与调用量。
- 看到 Spring AI 有 `@McpLogging` 就继续新增使用：框架 API 可用不代表最新协议推荐。
- 用客户端收到的日志做审计：连接中断、客户端过滤或未持久化都会造成缺口。
- 把所有参数放入日志和标签：容易泄露敏感信息，也会制造指标高基数。
- 只记录异常文本，不记录工具名和 Trace：跨服务排障仍然需要人工拼接。
- STDIO 服务向 `stdout` 打印日志：协议帧会被污染，应使用 `stderr`。
- 添加 OpenTelemetry 依赖后默认日志会自动导出：Spring Boot 的自动配置边界需要单独核对。

## 实践建议

- 为工具调用定义统一 Observation 名称和少量稳定标签。
- 让日志包含 `trace_id` 与 `span_id`，便于从错误日志跳转到完整链路。
- 分别为失败率、延迟和拒绝率建指标，不从日志文本临时计算核心 SLO。
- 使用字段白名单记录参数摘要，秘密、鉴权头和完整模型上下文一律排除。
- 把协议版本纳入集成测试矩阵，至少覆盖现网旧版本和目标新版本。
- 跟踪 Spring AI 与 MCP Java SDK 的发布说明；在其完整支持最新协议前，不要假设 API 行为已经同步。

## 总结

MCP `2026-07-28` 弃用协议内 Logging，传达的不是“以后不需要日志”，而是日志应该回到成熟的可观测性体系。对 Java 团队，稳妥路线是使用 SLF4J 记录事件、Micrometer Observation 产生指标与 Trace、OpenTelemetry 串联上下游，同时仅在明确的旧协议兼容期保留 `@McpLogging`。

## 参考资料

- [MCP 2026-07-28 变更日志](https://modelcontextprotocol.io/specification/2026-07-28/changelog)
- [SEP-2577：弃用 Roots、Sampling 与 Logging](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/seps/2577-deprecate-roots-sampling-and-logging.md)
- [Spring AI MCP Client Annotations](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-annotations-client.html)
- [Spring AI MCP Client Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html)
- [Spring Boot Observability](https://docs.spring.io/spring-boot/reference/actuator/observability.html)
- [OpenTelemetry Logs Data Model](https://opentelemetry.io/docs/specs/otel/logs/data-model/)
