---
title: Spring AI MCP 客户端连接生命周期入门：别把一次断线当成一次业务失败
description: 面向 Java 开发者解释 MCP 客户端从初始化、能力协商、工具调用到关闭的生命周期，并用 Spring Boot 设计可观测、可恢复的连接边界。
date: 2026-10-22
tags:
  - Spring AI
  - MCP
  - Java
  - 可靠性
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L2-实战
articleType: practice
---

# Spring AI MCP 客户端连接生命周期入门：别把一次断线当成一次业务失败

很多 Java 开发者第一次接入 MCP 时，会把它理解成“配置一个 URL，然后像调用普通方法一样调用工具”。这个理解在 Demo 阶段够用，但到了生产环境，连接初始化、协议协商、工具目录变化、网络断开和应用关闭都会影响业务结果。

本文不把重连写成一个万能的 `while (true)`，而是先把 MCP 客户端的生命周期拆开，再讨论 Spring AI 中哪些事情由 Starter 管理，哪些事情仍然属于业务层的责任。

## 一、背景：工具调用失败，不一定是业务失败

一次 Agent 请求通常包含两段通信：应用先请求模型决定是否调用工具，再由 MCP 客户端把工具请求发送给远端 MCP Server。如果 MCP Server 临时不可达，失败点可能发生在：

1. 应用启动时，客户端无法完成初始化。
2. 初始化成功后，远端连接中断。
3. 工具目录已经变更，但本地仍持有旧的工具描述。
4. 工具已经执行，但响应在网络断开时丢失。
5. 应用正在关闭，后台任务仍在提交新的工具调用。

这些情况不能都按“重新调用一次”处理。尤其是有副作用的工具，响应丢失并不等于工具没有执行，盲目重试可能造成重复扣款、重复发货或重复写入。

## 二、小白先理解四个生命周期阶段

可以把 MCP 客户端看成一个有状态的协议客户端，而不是一个普通的 HTTP 工具类。

| 阶段 | 主要动作 | 业务上要关心什么 |
| --- | --- | --- |
| 初始化 | 建立传输并发送初始化请求 | 协议版本、客户端能力和服务端能力是否兼容 |
| 服务中 | 发现工具、资源或提示词，并执行请求 | 请求超时、目录变化、错误分类和观测 |
| 恢复 | 连接断开后重新建立会话 | 哪些请求可重试，哪些请求必须转人工或查询结果 |
| 关闭 | 应用上下文停止，释放连接和进程 | 不再接收新任务，等待中的任务如何结束 |

MCP 的初始化不是装饰步骤。客户端和服务端要在初始化阶段交换协议版本与能力，初始化完成后才进入正常操作阶段。Spring AI 的 MCP Client Starter 可以自动初始化客户端，但“自动初始化”不等于“业务请求永远可用”。

## 三、适用场景与不适用场景

### 适合做连接生命周期治理的场景

- Spring Boot 应用连接远程 Streamable HTTP MCP Server。
- 一个应用配置了多个 MCP Server，需要分别观察和隔离故障。
- Agent 会调用查询、文件、工单等外部能力。
- MCP Server 部署在可能重启或发布的独立进程中。

### 不适合简单重连的场景

- 工具会创建订单、扣款、发送消息等不可逆副作用。
- 请求已经发出但结果未知，系统没有幂等键或结果查询接口。
- MCP Server 的协议或工具契约发生不兼容变化。
- 连接失败的根因是认证失败、权限不足或参数错误。

这些场景需要先完成业务层的幂等、状态查询或人工审批设计，不能靠连接层重试掩盖问题。

## 四、Spring AI 的最小客户端配置

Spring AI 当前提供标准 MCP Client Starter，也提供面向 WebFlux 的客户端 Starter。远程 HTTP 场景可以先从 Streamable HTTP 开始：

```xml
<dependency>
    <groupId>org.springframework.ai</groupId>
    <artifactId>spring-ai-starter-mcp-client</artifactId>
</dependency>
```

```yaml
spring:
  ai:
    mcp:
      client:
        enabled: true
        name: blog-agent
        version: 1.0.0
        initialized: true
        request-timeout: 20s
        type: SYNC
        streamable-http:
          connections:
            ticket-server:
              url: https://mcp.example.com/mcp
```

`type` 需要在同步和异步之间作出一致选择，不能在同一个客户端配置中混用。生产环境使用 WebFlux 客户端时，应根据现有应用模型选择对应 Starter，而不是仅仅把同步调用改成异步方法名。

## 五、不要在启动阶段主动拉取所有工具

Spring AI 文档特别提醒：MCP 工具回调不会默认注册到 `ChatClient`。原因是主动列举工具可能在应用启动时对每个 MCP Server 发起网络往返，导致启动被远程依赖拖慢。

可以把工具提供者显式交给一次调用：

```java
/**
 * MCP 工具调用入口，负责把本次请求显式绑定到指定的工具提供者。
 */
@Service
public class TicketAgentService {

    private final ChatClient chatClient;
    private final ToolCallbackProvider ticketTools;

    /**
     * 创建工单 Agent 服务。
     *
     * @param chatClient 模型对话客户端
     * @param ticketTools 工单 MCP 服务提供的工具回调
     */
    public TicketAgentService(ChatClient chatClient, ToolCallbackProvider ticketTools) {
        this.chatClient = chatClient;
        this.ticketTools = ticketTools;
    }

    /**
     * 处理用户的工单查询请求。
     *
     * @param question 用户问题
     * @return 模型最终回答
     */
    public String answer(String question) {
        return chatClient.prompt()
                .user(question)
                .tools(ticketTools)
                .call()
                .content();
    }
}
```

这样做的价值不是“代码更长”，而是把远程能力的使用范围表达清楚：某个请求需要工单工具时才绑定它，其他请求不会因为默认工具集合过大而产生额外网络依赖。

## 六、把重连拆成三类结果

连接断开后，建议先判断失败发生在哪个阶段：

```java
/**
 * MCP 调用失败后的业务处理示例。
 */
public String queryTicket(String question, String requestId) {
    try {
        return ticketAgentService.answer(question);
    } catch (McpTransportException ex) {
        // MAIN：传输层失败只说明本次调用没有得到可靠响应，不能直接推断工具未执行。
        auditService.recordUnknownResult(requestId, ex.getMessage());
        throw new ServiceUnavailableException("工单服务暂时不可用，请稍后重试");
    } catch (McpToolException ex) {
        // 工具已经返回业务错误时，不应把它当成网络断线重复执行。
        throw new BusinessException(ex.getMessage());
    }
}
```

实际项目中的异常类型要以所使用的 Spring AI 与 MCP Java SDK 版本为准。上面的重点是分类原则：

- **可确定的传输失败**：可以在没有副作用、且请求仍未发送时考虑有限重试。
- **业务拒绝或参数错误**：修正输入或提示用户，不做连接重试。
- **结果未知**：先查询业务状态或依靠幂等键恢复，不能直接重放写操作。

如果客户端库已经负责连接资源管理，就不要在业务 Service 中重复创建和关闭客户端。业务层应记录请求 ID、MCP Server 名称、工具名称、耗时和结果分类，把重连策略放在连接适配层或基础设施层。

## 七、工具目录变化要当成契约事件

MCP Server 可能新增、删除或修改工具。旧的工具描述仍在模型上下文中时，模型可能继续生成过时参数。工程上至少应做到：

1. 为每个 MCP 连接使用稳定且唯一的名称。
2. 记录工具目录版本或抓取时间。
3. 收到工具列表变化通知后，清理受影响的本地缓存。
4. 对关键工具在调用前再次检查参数契约。
5. 目录变化期间，不让旧版本任务无条件调用新版本工具。

工具描述是模型的输入契约，不是权限系统。即使工具目录中出现了某个工具，真正执行前仍要经过用户、租户和业务权限校验。

## 八、关闭阶段必须停止接收新任务

Spring AI Starter 会随应用上下文关闭清理客户端资源，但业务任务也要配合应用关闭顺序。建议在关闭流程中遵循：

```text
停止接收新 Agent 请求
        ↓
等待已进入执行状态的只读调用
        ↓
标记未完成任务为可恢复或结果未知
        ↓
关闭 MCP 客户端与底层传输
```

不要在 `@PreDestroy` 中启动新的 MCP 调用，也不要把长时间等待无限期交给 Spring 容器关闭。对于写操作，应把任务状态持久化到数据库，由新的执行实例按状态恢复，而不是依赖旧进程“关机前再试一次”。

## 九、常见坑

### 1. 把连接成功当成工具可用

连接建立只说明传输通道可用，还要经过初始化、能力协商和工具发现。启动健康检查应区分“进程存活”“连接可达”和“关键工具可调用”。

### 2. 所有异常都自动重试

超时、认证失败、参数错误、业务拒绝和结果未知的风险完全不同。重试次数越多不一定越可靠，可能只是把一次故障放大成多次副作用。

### 3. 在每次用户请求中创建 MCP 客户端

客户端连接通常属于应用级资源。每次请求创建客户端会增加握手、资源和连接管理成本，也容易导致关闭遗漏。优先使用 Starter 管理的生命周期。

### 4. 只记录模型响应，不记录工具边界

只看最终答案无法判断是模型判断错误、工具返回错误还是网络结果未知。至少记录 server、tool、requestId、耗时、状态和是否发生重试。

### 5. 忽略版本变化

Spring AI 2.0 及后续版本涉及 MCP Java SDK 和传输实现的升级，直接使用底层 MCP 类型的项目需要按升级说明核对依赖坐标、包名和 API。只依赖 Boot Starter 的项目通常改动较少，但仍应锁定并验证版本。

## 十、实践建议：先做一张状态表

小项目可以先用下面这张表作为实现清单：

| 状态 | 是否允许自动重试 | 下一步 |
| --- | --- | --- |
| 初始化失败 | 有限，且仅限临时网络错误 | 标记连接不可用并告警 |
| 只读工具超时且未发送 | 可以有限重试 | 记录重试次数 |
| 写工具结果未知 | 不直接重试 | 查询状态或转人工 |
| 参数校验失败 | 不重试 | 修正调用参数或契约 |
| 认证/权限失败 | 不重试 | 检查凭据和授权配置 |
| 应用关闭中的调用 | 不启动新调用 | 持久化可恢复状态 |

这张表比“统一重试三次”更接近真实业务，因为它把技术故障和业务语义放在了同一条执行链上。

## 总结

MCP 客户端的可靠性不在于有没有一个重连循环，而在于是否正确区分了初始化、服务中、恢复和关闭四个阶段。

对于 Spring Boot 应用，可以先让 Spring AI MCP Starter 管理客户端资源，再在业务边界补上三件事：显式绑定工具提供者、按结果类型分类失败、为副作用工具设计幂等或状态查询。这样一次网络断线才不会被错误地放大成一次重复业务操作。

## 参考资料

- [Spring AI：MCP Client Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html)
- [Spring AI：Tool Calling 与 MCP 工具回调](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI：MCP 概览与 Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-overview.html)
- [Spring AI：Getting Started with Model Context Protocol](https://docs.spring.io/spring-ai/reference/guides/getting-started-mcp.html)
- [Model Context Protocol：生命周期与初始化规范](https://modelcontextprotocol.io/specification/2025-06-18/basic/lifecycle)
- [Spring AI：Upgrade Notes](https://docs.spring.io/spring-ai/reference/upgrade-notes.html)
