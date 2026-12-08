# MCP 资源订阅一致性研究笔记

## 推荐选题

《Spring AI MCP 资源订阅一致性入门：收到 updated 通知，不等于已经拿到最新内容》

建议文章文件名：`spring-ai-mcp-resource-subscription-consistency-for-beginners.md`

## 与现有文章的边界

- 仓库已有《Spring AI MCP Resources 入门》，侧重资源与工具的定位、资源读取和 URI 设计。
- 仓库已有《Spring AI MCP 工具列表变更入门》，侧重工具目录增删后的重新发现。
- 仓库已有《Spring AI MCP 客户端连接生命周期入门》，侧重断线、重连与业务失败的区分。
- 本选题只讨论“某个已知资源的内容变化”：更新通知为何只是失效信号、客户端为何必须重新读取、并发重读如何避免旧响应覆盖新响应，以及断线重连后如何恢复一致视图。

## 可核验的官方事实

### 1. MCP Resource 是应用侧决定如何使用的上下文数据

MCP 2025-11-25 规范将 Resource 定义为服务器向客户端暴露数据的标准方式，每个资源由 URI 唯一标识；资源的交互模型是 application-driven，即宿主应用决定怎样选择和纳入上下文，而不是协议自动把资源塞进模型上下文。

来源：

- [MCP 2025-11-25 Resources 规范](https://modelcontextprotocol.io/specification/2025-11-25/server/resources)

### 2. 2025 时代协议需要显式订阅具体 URI

MCP Java SDK 2.2.0 官方文档说明：服务器声明 `resources.subscribe` 能力后，客户端可以订阅具体资源 URI，并在资源变化时接收 `notifications/resources/updated`；只有订阅了该 URI 的会话应收到通知。SDK 文档还说明，会话关闭时订阅状态会被清理。

来源：

- [MCP Java SDK 2.2.0 Server：Resource Subscriptions](https://java.sdk.modelcontextprotocol.io/v2.2.0/server/#resource-subscriptions)

### 3. 更新通知只携带 URI，不携带新的资源内容

MCP Go SDK 官方文档明确指出：资源更新通知只携带 URI，不携带新内容；客户端若要获得变化后的内容，必须再次读取资源。由此可以确定，`updated` 是缓存失效/重新读取信号，不是新的资源快照。

来源：

- [MCP Go SDK Server：Resource subscriptions](https://go.sdk.modelcontextprotocol.io/server/)

### 4. 订阅状态必须与连接或监听流的生命周期匹配

MCP TypeScript SDK v2 官方文档指出：在 2025 时代，订阅记账属于服务器实现职责，应按连接保存 URI 集合，只向实际订阅者发送更新。若在无状态 HTTP 回退形态中每次 POST 都创建新实例，`resources/subscribe` 虽可能成功，但订阅集合会随请求实例一起丢失，后续无法投递更新。

来源：

- [MCP TypeScript SDK v2：Serve per-resource subscriptions](https://ts.sdk.modelcontextprotocol.io/v2/servers/resources#serve-per-resource-subscriptions)

### 5. MCP 2026-07-28 使用 `subscriptions/listen` 承载变化通知

Spring AI 当前官方文档将 MCP 2026-07-28 称为 Modern 协议：它是无会话、POST-only 的协议版本，列表变化和资源更新通过专用的 `subscriptions/listen` 长连接流交付。Spring AI Modern Server 默认启用订阅服务，但 `resource-subscribe` 默认值为 `false`，需要按实际需求开启。

来源：

- [Spring AI MCP Modern Server Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-modern-server-boot-starter-docs.html)

### 6. Spring AI 的监听流会重连，但断线期间的变化不会逐条补发

Spring AI MCP Client Boot Starter 官方文档说明：Modern 连接设置 `listen=true` 后会维护监听流；流结束或无法打开时会自动重试并指数退避。连接重新建立后，Spring AI 会重新拉取当前工具、Prompt 或资源列表，因为断线期间的变化没有被报告。

这里必须区分两类通知：

- `resources/list_changed` 表示资源目录发生变化，重连后重新列举可以恢复当前目录视图；
- `resources/updated` 表示某个资源内容发生变化，客户端仍需重新读取该 URI 才能恢复内容视图。

来源：

- [Spring AI MCP Client Boot Starter：Change Notifications](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html#_change_notifications)

## 应用侧工程推导（不是 MCP 或 Spring AI 原生保证）

以下方案是根据上述协议语义推导的 Java 应用实现，不应写成框架已经自动提供的能力。

### 1. 把通知处理成失效事件，而不是内容事件

收到 `resource updated(uri)` 后，仅将本地缓存标记为过期并触发 `resources/read(uri)`。不要把通知到达时间当成资源更新时间，也不要认为通知次数等于实际修改次数。

### 2. 合并同一 URI 的并发刷新

短时间内连续收到多个相同 URI 的通知时，可以采用 per-URI single-flight：同一 URI 同时只允许一个刷新请求执行，后续通知只设置 `dirty=true`。当前刷新完成后若仍为 dirty，再读一次。这样可避免通知风暴造成并发读取放大。

### 3. 防止旧响应覆盖新响应

协议通知本身没有提供全局有序版本号。客户端可以维护本地刷新代次 `refreshGeneration`：每次开始读取时分配递增代次，只允许不小于当前已应用代次的结果写入缓存。但该代次只能防止本客户端并发响应乱序，不能证明服务端内容版本。

若业务需要严格的新旧判断，资源内容或 `_meta` 应由应用协议携带服务端版本、ETag、更新时间或内容摘要，并在缓存写入时比较；这是应用自定义契约，不是 MCP Resource 核心规范自动保证。

### 4. 将通知缺失视为正常故障模式

监听流可能断开，应用不应依赖“每次修改都一定收到一条通知”。建议在以下时点做权威重读：

- 监听流重新建立后；
- 资源即将用于高风险决策前；
- 本地缓存 TTL 到期后；
- 用户显式刷新时。

如果客户端框架只能自动恢复资源列表而不能自动重读每个已订阅资源，应用需保存“期望订阅 URI 集合”，重连后重新建立订阅并逐个读取当前值。

### 5. 授权必须在每次 read 时重新校验

订阅成功只代表当时建立了更新兴趣，不应视为长期读取授权。`resources/read` 每次请求都应按当前调用者、租户和资源 URI 重新做对象级授权；权限撤销后，应拒绝重读并清除本地缓存。该要求属于安全工程设计，不是通知机制本身提供的授权保证。

## 建议文章中的 Java/Spring 落地骨架

可以用一个应用侧协调器解释主流程，不要声称它是 Spring AI 内置类：

```java
/**
 * MCP 资源缓存协调器，负责把更新通知转换为权威重读。
 */
public class McpResourceRefreshCoordinator {

    /**
     * 接收资源更新信号并合并同一 URI 的并发刷新。
     *
     * @param resourceUri MCP 资源唯一标识
     */
    public void onResourceUpdated(String resourceUri) {
        // MAIN 同一 URI 同时只执行一次权威读取，通知只负责标记缓存失效。
    }
}
```

文章可继续展示一个 `ConcurrentHashMap<String, RefreshState>`，状态只保留 `refreshing`、`dirty` 和客户端刷新代次。为了符合项目代码风格，不必为每一步再抽取一次性 `buildXXX`、`resolveXXX` 方法。

## 适用与不适用场景

适合：

- 配置、规则、知识片段、部署状态等“已知 URI、内容会变化”的 MCP Resource；
- 希望降低轮询频率，但允许通知后再重新读取的场景；
- 客户端需要维护本地缓存或向模型提供较新的上下文。

不适合：

- 必须逐条消费、不能丢事件的审计流水；应使用消息队列或事件日志，而非 Resource 更新通知；
- 需要强事务一致性的业务写入；Resource 订阅不是事务协议；
- 资源内容变化极快且每个中间状态都重要的实时流；应选用专用流协议。

## 常见误区

1. 收到 `updated` 就把通知对象当作新资源内容。
2. 把通知次数当作业务修改次数，忽略通知合并、丢失和重连窗口。
3. 在无状态请求实例里保存订阅集合，导致订阅调用成功但永远收不到通知。
4. 多个刷新并发执行，较慢的旧响应最后返回并覆盖较新的缓存。
5. 订阅建立后永久信任读取权限，忽略租户切换与权限撤销。
6. 把 Resource 更新通知当作可靠消息队列或审计事件流。

## 版本与不确定性说明

- 2025-11-25 与 2026-07-28 的订阅入口和生命周期不同，文章必须明确标注协议版本，避免把 `resources/subscribe` 与 `subscriptions/listen` 混为一谈。
- Spring AI Modern MCP 文档要求 MCP Java SDK 2.2.0 及以上；具体注解、监听器类型和配置项可能随 Spring AI 版本继续调整，示例发布前应再次对照当前官方参考文档。
- MCP 核心通知只提供 URI。服务端版本号、ETag、内容摘要、客户端 single-flight 和对象级授权均属于应用侧契约或工程实现。

## 主要参考资料

1. [MCP 2025-11-25 Resources 规范](https://modelcontextprotocol.io/specification/2025-11-25/server/resources)
2. [MCP Java SDK 2.2.0 Server](https://java.sdk.modelcontextprotocol.io/v2.2.0/server/)
3. [MCP TypeScript SDK v2 Resources](https://ts.sdk.modelcontextprotocol.io/v2/servers/resources)
4. [MCP Go SDK Server](https://go.sdk.modelcontextprotocol.io/server/)
5. [Spring AI MCP Modern Server Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-modern-server-boot-starter-docs.html)
6. [Spring AI MCP Client Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html)
