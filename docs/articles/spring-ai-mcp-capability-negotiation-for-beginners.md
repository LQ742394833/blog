---
title: Spring AI MCP 能力协商入门：别让 Agent 把“能连上”误当成“能安全调用”
description: 通过 MCP 初始化、协议版本和能力协商，为 Spring Boot Agent 建立可验证的工具兼容边界。
date: 2026-10-15
tags:
  - AI Agent
  - LLM
  - MCP
  - Spring AI
  - Tool Calling
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L3-进阶
articleType: deep-dive
---

# Spring AI MCP 能力协商入门：别让 Agent 把“能连上”误当成“能安全调用”

很多 Java 开发者第一次接入 MCP 时，会把“连接建立成功”当成“工具可以直接交给模型”。这两个判断并不等价：MCP 客户端还需要完成初始化、协议版本协商、能力协商和工具发现，应用才能知道远端支持什么、自己是否允许使用什么。

本文用 Spring AI 的 MCP Client 为例，解决一个实际问题：**远程 MCP Server 升级或能力变化后，如何阻止 Agent 在不兼容或未经批准的能力上继续运行？**

## 一、先理解四个阶段

MCP 是基于 JSON-RPC 的协议。一次连接通常可以拆成四个阶段：

| 阶段 | 要回答的问题 | Agent 工程动作 |
| --- | --- | --- |
| 初始化 | 对方是不是一个 MCP Server？ | 校验实现信息和初始化结果 |
| 协议版本协商 | 双方使用哪个协议版本？ | 不兼容时停止本次运行 |
| 能力协商 | 对方是否支持工具、资源或提示？ | 只启用已声明且本地允许的能力 |
| 工具发现 | 具体有哪些工具和输入模式？ | 建立工具白名单与契约快照 |

协议协商不是权限控制。Server 声明支持 `tools`，只代表“协议层可以提供工具”，不代表你的业务允许调用其中每一个工具。

## 二、为什么“连接成功”仍然可能出错

常见故障有三类：

1. **协议不兼容**：客户端和服务端没有共同版本，初始化应当失败，而不是继续猜测字段含义。
2. **能力漂移**：服务端新增了写工具，客户端自动发现后直接暴露给模型，扩大了实际权限。
3. **契约漂移**：工具名称或输入 Schema 改变，旧的 Agent 运行记录恢复后仍按旧参数调用。

因此，生产 Agent 应把“协商结果”视为运行配置的一部分，和模型版本、Prompt 版本一样记录下来。

## 三、Spring AI 客户端的最小接入

Spring AI 提供 MCP Client Boot Starter。官方文档说明，客户端可以通过 STDIO、SSE 或 Streamable HTTP 连接 MCP Server，并把发现到的工具适配为 `ToolCallbackProvider`。下面只展示配置骨架，具体传输方式应按部署环境选择。

```xml
<!-- Spring Boot 依赖：版本由项目的 Spring AI BOM 统一管理 -->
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
        name: blog-agent-client
        version: 1.0.0
        initialized: true
        request-timeout: 20s
        toolcallback:
          enabled: false
```

这里故意关闭自动工具回调注册。Spring AI 文档提示，MCP 工具不会默认自动注册到 `ChatClient`，因为启动时枚举所有远端工具会产生网络往返；生产应用应注入 Provider，经过本地策略筛选后再显式传给某次调用。

```java
/**
 * MCP 工具白名单配置，负责把远端发现结果收敛为本地允许的工具集合。
 */
@Configuration
public class McpToolPolicyConfiguration {

    /**
     * 仅把只读工具交给查询型 Agent，避免远端新增写工具后自动扩大权限。
     *
     * @param mcpTools Spring AI 创建的 MCP 工具提供者
     * @return 经过策略筛选的工具回调数组
     */
    @Bean
    public ToolCallback[] readOnlyMcpTools(SyncMcpToolCallbackProvider mcpTools) {
        return Arrays.stream(mcpTools.getToolCallbacks())
            .filter(callback -> Set.of("search_docs", "get_order").contains(
                callback.getToolDefinition().name()))
            .toArray(ToolCallback[]::new);
    }
}
```

```java
/**
 * 查询型 Agent 门面，显式绑定经过策略筛选的 MCP 工具。
 */
@Service
public class OrderAgentService {

    private final ChatClient chatClient;
    private final ToolCallback[] readOnlyMcpTools;

    /**
     * 创建查询 Agent。
     *
     * @param chatClient Spring AI 对话客户端
     * @param readOnlyMcpTools 本地策略允许的 MCP 工具
     */
    public OrderAgentService(ChatClient chatClient, ToolCallback[] readOnlyMcpTools) {
        this.chatClient = chatClient;
        this.readOnlyMcpTools = readOnlyMcpTools;
    }

    /**
     * 使用只读工具回答订单问题；写操作不属于本 Agent 的能力边界。
     *
     * @param question 用户问题
     * @return Agent 最终回答
     */
    public String answer(String question) {
        return chatClient.prompt()
            .user(question)
            .tools(readOnlyMcpTools)
            .call()
            .content();
    }
}
```

## 四、把协商结果变成工程门禁

建议在应用层维护一份“远端 Server 指纹”，至少包含：

- 协议版本；
- Server 名称和版本；
- 已声明能力；
- 允许使用的工具名称及输入 Schema 摘要；
- 获取时间和配置版本。

启动或首次使用时，将实际发现结果与本地期望比较：

```text
协议版本不在支持集合 -> 拒绝启动该连接
缺少必需能力         -> 标记依赖不可用
出现未批准工具         -> 不暴露给 ChatClient，记录告警
工具 Schema 变化       -> 阻止恢复旧任务，要求重新规划
```

注意：这些规则不能只写在 Prompt 中。Prompt 是模型输入，不是后端授权层；真正的工具筛选、参数校验和身份校验必须在 Java 代码中执行。

## 五、适用与不适用场景

适合使用能力协商门禁的场景：

- 连接多个团队维护的远程 MCP Server；
- Server 会独立发布，客户端不能与其同步升级；
- Agent 同时包含查询工具和高风险写工具；
- 需要恢复历史任务或进行合规审计。

不适合把它当成万能方案的场景：

- 只有一个进程内的固定函数，直接调用 Java 服务接口更简单；
- 需要解决业务权限、租户隔离或数据脱敏；能力协商本身不提供这些授权能力；
- 需要保证业务事务一致性；这仍要由事务、幂等和补偿机制负责。

## 六、常见坑

### 1. 只检查 HTTP 200

HTTP 层成功只说明传输可达，不能证明 JSON-RPC 初始化和协议版本兼容。

### 2. 自动把所有发现工具交给模型

工具发现是事实，工具授权是策略。两者之间必须有显式筛选层。

### 3. 只按工具名称做兼容判断

同名工具也可能修改输入字段、必填项或返回结构。至少要比较 Schema 摘要，并在变化时重新评测 Agent。

### 4. 把版本号写死却不记录实际版本

客户端配置版本是“我声明自己是谁”，Server 指纹是“我实际连到了谁”。两者都要记录，才能定位漂移。

## 七、落地建议

1. 先为每个 MCP Server 建立允许的协议版本和能力集合。
2. 把工具白名单放在后端配置或策略代码中，不让模型决定权限。
3. 将协商结果写入 Agent 运行快照，恢复任务时重新核对。
4. 对工具 Schema 变化设置阻断门禁，而不是静默兼容。
5. 将协议错误、能力缺失、工具未批准和 Schema 漂移分别记录，便于告警与审计。

## 总结

MCP 能力协商解决的是“双方如何理解协议和能力”，而 Agent 工程还需要继续完成“本应用允许做什么”。Spring AI 负责连接和工具适配，业务代码负责白名单、版本快照和恢复门禁。把这两层分开，远程 MCP Server 才不会因为一次独立升级，就悄悄改变 Agent 的实际行为边界。

## 参考资料

- [Spring AI Tool Calling 官方文档](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI MCP Client Boot Starter 官方文档](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html)
- [Spring AI MCP 概览](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-overview.html)
- [Model Context Protocol 官方文档](https://modelcontextprotocol.io/)
