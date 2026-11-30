# Spring AI MCP 工具列表变更调研：通知、缓存失效与重新发现

## 推荐文章主题

**推荐标题：**《Spring AI MCP 工具列表变更入门：服务器增删工具后，客户端怎样及时重新发现》

面向已经了解 Spring AI Tool Calling / MCP 基础、但容易把工具目录当成静态配置的 Java 开发者。文章聚焦“工具列表会变化”这一工程事实，以及客户端如何通过变更通知、缓存失效、重新拉取和失败恢复维持正确视图。

## 选题价值与去重结论

- 现有文章已经覆盖动态工具发现、工具目录缓存漂移、MCP 客户端连接生命周期、MCP 能力协商和 2026 无会话架构，但尚未单独解释 MCP 的 `notifications/tools/list_changed`、Modern `subscriptions/listen` 与 Spring AI `@McpToolListChanged` 的完整闭环。
- 该主题不是“如何给模型动态筛选工具”。它解决的是 MCP Server 的真实工具集合发生增删或定义变化后，已连接客户端如何知道本地视图过期。
- 该主题也不是普通配置中心刷新。通知只是“发生变化”的电平信号，不携带完整新目录；客户端仍需重新执行 `tools/list`，并处理断线期间可能漏掉变化的问题。

## 截至 2026-12-01 的核心事实

### 1. 工具变更通知不等于新工具列表

- MCP 的工具列表变更事件表达“列表已经变化”，而不是把完整工具集合塞进通知。需要最新内容的客户端必须重新调用 `tools/list`。
- 服务端只有声明了工具列表可变能力，客户端才应依赖相应通知。通知能力是可选项，不能假设所有 MCP Server 都支持。
- Java SDK 的服务器能力构建器可通过 `tools(true)` 声明工具能力及列表变更通知支持；官方服务器文档同时给出运行时增加、移除工具的 API。

### 2. Legacy 与 Modern 的通知传输机制不同

- 到 `2025-11-25` 为止的 Legacy 协议可以由服务器主动发送 `notifications/tools/list_changed`。
- `2026-07-28` Modern 协议采用无会话请求/响应核心。客户端必须显式打开 `subscriptions/listen` 长连接，并在过滤条件中订阅 `toolsListChanged`；服务器不能向未订阅的客户端任意推送这种事件。
- Modern listen 流首先确认服务端实际接受的订阅子集。若工具变更没有被接受，客户端需要依赖 TTL 或主动刷新，不能把“流已经建立”等同于“工具变更一定可见”。
- listen 流断开期间不存在事件重放保证。重新建立流后，应把当前目录重新拉取一次，而不是只等待下一条事件。

### 3. Spring AI 2.1 的 Modern 连接提供自动化入口

- Spring AI 当前参考文档把 `2.1.0` 作为稳定代际，并提供 MCP `2026-07-28` Modern 连接支持；官网默认文档仍可能随补丁版或快照更新，成文时应标明查询日期与使用版本。
- 对通过属性配置的 Modern Streamable HTTP 连接，`spring.ai.mcp.client.streamable-http.connections.[name].listen=true` 会保持 listen 流。服务器报告工具变化后，Spring AI 会丢弃该连接已缓存的工具列表，使后续解析重新获取目录。
- Spring AI 文档说明：listen 流重新建立或已建立的流结束时，也会使保留的列表失效，因为断线区间可能漏掉变更。
- 未设置 `listen=true` 的 Modern 连接不会在启动时为了通知主动联系服务器。即使使用 listen，`ttlMs` 仍是变化最迟被发现的上界之一，不应把推送当作唯一一致性机制。
- `spring.ai.mcp.client.modern.unreachable-cool-down` 控制不可达服务器的冷却期，也约束 listen 重连退避的最长暂停；官方默认值在当前文档中为 30 秒。该默认值可能随版本变化，正文应注明“以所用 Spring AI 版本配置元数据为准”。

### 4. `@McpToolListChanged` 是应用监听入口，不应重复实现缓存刷新

- Spring AI 提供客户端注解 `@McpToolListChanged(clients = {...})`。同步方法可接收 `List<McpSchema.Tool>`；异步客户端可使用相应响应式处理方式。
- 对 Modern 连接，原始变更事件本身不带完整列表。Spring AI 会先重新列举工具，再把更新后的列表交给监听方法；应用监听器适合做审计、指标、能力重新评估或业务事件发布。
- 官方文档说明，回调在工具回调提供器丢弃旧列表之后执行。因此应用不应在监听器里再维护一份无版本、无来源的平行缓存，否则更容易制造两个“当前工具列表”。
- 只为未启用 `listen=true` 的 Modern 连接声明注解监听器不会生效，并会产生启动警告。同步客户端也不会调用返回 `Mono` 的响应式方法，客户端类型和方法签名要匹配。

### 5. 多租户/按请求过滤是最容易踩的边界

- MCP Java SDK 允许按 HTTP 请求上下文过滤 `tools/list`，例如不同用户看到不同工具。
- 但 Legacy 的 `notifications/tools/list_changed` 是没有当前请求上下文的服务器广播，无法按每位调用者的可见集合过滤。某客户端可能收到“有变化”通知，而它重新拉取后看到的集合实际上没有变化。
- Spring AI Modern 文档也提示：后台 listen 流为应用建立，并不天然携带某个业务请求调用者身份；如果服务器按调用者返回不同目录，使用 SHARED 客户端或公共监听流可能得到错误的身份视图。
- 多租户场景应让 MCP client scope、认证身份和工具目录缓存作用域保持一致。不能把 A 用户拉到的工具目录作为全局列表复用给 B 用户。

## 建议文章中的工程闭环

### 推荐主流程

1. 客户端首次解析工具时调用 `tools/list`，记录来源连接、目录版本/指纹、拉取时间和 TTL。
2. Modern 连接启用 `listen=true`；收到工具变化事件后，框架先使旧目录失效。
3. 客户端重新调用 `tools/list`，得到完整新目录，而不是在旧目录上猜测增量。
4. 对新旧目录计算确定性差异：新增、删除、Schema/描述变更；记录指标和审计摘要。
5. 正在执行的工具调用绑定“调用时看到的工具定义指纹”，目录刷新不应悄悄改写已开始执行的请求。
6. listen 断开或服务不可达时，保留明确的 `STALE/UNAVAILABLE` 状态；根据 TTL 与风险等级决定继续使用旧目录、停止高风险工具或等待恢复。

### Spring Boot 配置示例方向

文章可采用当前 Spring AI 官方文档中的 Modern 连接配置：

```yaml
spring:
  ai:
    mcp:
      client:
        streamable-http:
          connections:
            billing:
              url: https://mcp.example.com
              protocol: MODERN
              listen: true
```

说明边界：

- `listen=true` 只适用于属性配置的 Modern 连接；Legacy 连接设置该值会告警。
- 若应用自己提供 `NamedModernClientMcpTransport` Bean，当前官方文档说明不会自动启用该监听配置，需要按所用 SDK API 显式管理订阅。
- 生产示例必须同时保留认证、超时和客户端作用域配置；不能因为主题聚焦通知而让读者误以为 listen 流自带身份隔离。

### Java 监听示例方向

```java
@Component
public class McpToolCatalogObserver {

    private static final Logger LOGGER = LoggerFactory.getLogger(McpToolCatalogObserver.class);

    /**
     * 记录 billing MCP 连接刷新后的工具数量，用于观察目录变化。
     *
     * @param tools 框架重新获取后的完整工具列表
     */
    @McpToolListChanged(clients = "billing")
    public void onToolsChanged(List<McpSchema.Tool> tools) {
        // MAIN 这里只做观测与业务事件发布，不维护第二份无作用域的工具缓存
        LOGGER.info("billing MCP 工具目录已刷新，当前工具数：{}", tools.size());
    }
}
```

成文时需要按项目实际使用的 Spring AI/MCP schema 包选择 `io.modelcontextprotocol.spec.McpSchema`（Legacy）或 Modern schema 类型。Spring AI 文档允许监听方法接受两代 schema 类型之一，但不能在未核对依赖版本时编造 import。

## 适用场景与不适用场景

### 适用

- MCP Server 会在运行时启用/停用工具，或随插件、租户授权、灰度发布改变工具集合。
- Spring Boot 客户端长期运行，并缓存 MCP 工具目录供 ChatClient/Agent 使用。
- 需要在不重启客户端的情况下及时停止展示或调用已经下线的工具。

### 不适用或需要调整

- 工具集合在进程生命周期内完全固定：启动时发现即可，额外保持 listen 流可能没有收益。
- 每个请求都创建客户端并重新列举工具：目录天然短命，listen 流通常不划算。
- 按用户动态过滤目录：必须先解决 client scope、认证上下文和缓存隔离，不能直接使用应用级共享目录。
- 只想减少给模型暴露的工具数量：那属于 Tool Search、路由或运行时筛选，不是 MCP 列表变更通知。

## 常见坑

1. **把通知当成完整目录**：事件只说明“变了”，正确动作是重新列举。
2. **启用监听却忽略 TTL**：长连接可能断开；TTL/主动刷新仍是最终收敛机制。
3. **重连后不重新拉取**：断线期间可能漏事件，恢复后必须重新建立当前视图。
4. **用全局缓存保存按用户目录**：会造成跨用户工具暴露与授权错误。
5. **目录更新直接影响在途调用**：在途执行应绑定已选择的工具定义与授权快照，不能被后台刷新悄悄换约束。
6. **监听器中阻塞或执行高风险动作**：通知可能频繁或重复；处理逻辑应幂等、轻量，副作用通过受控事件流程执行。
7. **只按工具名比较**：描述、输入 Schema、输出 Schema 和注解变化也可能改变模型选择与执行契约，应计算规范化指纹。
8. **认为收到通知就证明有权限调用新工具**：目录发现不是授权；每次调用仍需在服务端做实时身份与业务权限校验。

## 建议验证用例

| 场景 | 预期结果 |
| --- | --- |
| 服务端新增工具并发布变更 | 客户端旧列表失效，重新列举后出现新工具 |
| 服务端删除工具并发布变更 | 新请求不再把该工具交给模型；在途请求按明确策略结束 |
| 工具名不变但输入 Schema 改变 | 目录指纹变化，触发契约兼容性检查 |
| listen 流中断后服务端改目录 | 重连后主动重新列举，不依赖丢失的历史通知 |
| 服务端不接受 tools 订阅 | 客户端通过 TTL/主动刷新收敛，并暴露可观测状态 |
| 两个用户的工具可见范围不同 | 目录与客户端作用域按身份隔离，不共享全局缓存 |
| 重复收到同一变化事件 | 刷新与业务事件处理保持幂等 |

## 需要在成文时明确的不确定性

- `2026-07-28` 是 MCP 当前正式规范代际，但 Spring AI 与 MCP Java SDK 的 Modern API 仍可能在补丁/小版本演进；配置名和 Java 类型必须以项目锁定版本为准。
- Spring AI 官网 `current` 页面内容会随版本移动。文章最好写明“截至 2026-12-01”，并引用明确的版本页或发布说明。
- 服务端目录 TTL、cache scope 和订阅接受情况由具体服务器决定。没有服务端证据时，不应承诺固定刷新延迟。

## 一手参考资料

1. [Spring AI：MCP Client Boot Starter（Modern 连接、listen 与 Change Notifications）](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html)
2. [Spring AI：MCP Client Annotations（`@McpToolListChanged`）](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-annotations-client.html)
3. [Spring AI 2.1.0 API：MCP package summary](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/mcp/package-summary.html)
4. [Spring AI 2.0.2 API：`McpToolListChanged` 注解](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/mcp/annotation/McpToolListChanged.html)
5. [MCP Java SDK：Modern Client Change Notifications](https://java.sdk.modelcontextprotocol.io/latest/client-modern/)
6. [MCP Java SDK：Server Tools 与按请求过滤](https://github.com/modelcontextprotocol/java-sdk/blob/main/docs/server.md)
7. [MCP Java SDK：官方仓库](https://github.com/modelcontextprotocol/java-sdk)
8. [MCP 官方博客：The 2026-07-28 Specification](https://blog.modelcontextprotocol.io/posts/2026-07-28/)
9. [MCP TypeScript SDK：Supporting protocol revision 2026-07-28](https://ts.sdk.modelcontextprotocol.io/v2/migration/support-2026-07-28)
10. [MCP Python SDK：ToolListChangedNotification 类型说明](https://py.sdk.modelcontextprotocol.io/api/mcp_types/)
