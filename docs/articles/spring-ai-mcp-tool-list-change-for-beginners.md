---
title: Spring AI MCP 工具列表变更入门：服务器增删工具后，客户端怎样及时重新发现
description: 从 MCP 工具变更通知讲清 Spring AI 客户端的目录失效、重新列举、断线恢复与多租户隔离。
date: 2026-12-01
tags:
  - Spring AI
  - MCP
  - Tool Calling
  - 缓存一致性
  - Spring Boot
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L2-实战
articleType: practice
---

# Spring AI MCP 工具列表变更入门：服务器增删工具后，客户端怎样及时重新发现

MCP Server 启动时有 20 个工具，运行一段时间后下线了一个高风险工具。已经连接的 Spring Boot 客户端会立刻知道吗？

答案不是简单的“会”。客户端必须具备接收变更信号的通道，让旧目录失效，再重新调用 `tools/list` 获取完整目录；长连接断开时，还要靠重连刷新或 TTL 最终收敛。否则，模型可能继续看到已经下线的工具，或者迟迟看不到刚发布的新能力。

本文面向有 Spring Boot 基础、刚开始使用 Spring AI 与 MCP 的读者，重点讲清一条工程闭环：**变更通知不是新目录，而是让客户端重新发现工具的失效信号。**

> 本文资料核对时间为 2026 年 12 月 1 日。Spring AI 2.1 与 MCP `2026-07-28` Modern API 仍可能继续演进，配置名和 Java 类型应以项目锁定版本的官方文档为准。

## 一、背景：为什么工具目录不是静态配置

在 Demo 中，工具通常随应用一起启动，名称和参数 Schema 很少变化。生产环境却可能因为以下原因动态变化：

- 插件安装、卸载或灰度发布；
- 某个外部系统故障，相关工具临时停用；
- 租户购买了新能力，工具可见范围发生变化；
- 安全团队紧急关闭高风险写操作；
- 工具名称不变，但描述、输入 Schema 或输出契约已经升级。

如果客户端只在启动时执行一次 `tools/list`，本地目录就会逐渐偏离服务器真实状态。

这种偏离会产生两类错误：

| 目录状态 | 直接后果 | 潜在风险 |
| --- | --- | --- |
| 仍保留已删除工具 | 模型继续选择旧工具，调用时失败 | 高风险工具下线不及时 |
| 缺少新增工具 | 模型不知道新能力存在 | 用户请求被错误拒绝或绕远路 |
| Schema 仍是旧版本 | 模型生成旧参数 | 参数校验失败，甚至语义错位 |
| 目录作用域错误 | A 用户目录被 B 用户复用 | 跨租户能力泄露 |

因此，“能连接 MCP Server”只是开始。长期运行的客户端还要维护工具目录的时效性和作用域。

## 二、小白先理解四个核心概念

### 1. `tools/list` 才是完整目录的事实来源

客户端要获得当前工具集合，需要调用 MCP 的 `tools/list`。响应中包含工具名称、描述和输入 Schema 等定义。

工具变更事件通常只表达“列表变了”，不会把新的完整工具集合放在通知里。正确流程是：

```text
收到变更信号
  → 标记本地目录过期
  → 再次调用 tools/list
  → 原子替换本地目录快照
```

不要根据“新增”或“删除”的猜测，在旧列表上自行打补丁。通知可能重复、合并或在断线期间丢失，只有重新列举才能恢复完整视图。

### 2. 缓存失效与重新拉取是两个动作

收到通知后，客户端首先应让旧缓存失效。真正需要工具时，再重新拉取目录，可以避免通知处理线程执行耗时工作。

这与普通缓存的 Cache-Aside 思路相似：通知负责宣告旧值不再可信，`tools/list` 负责取得新值。

### 3. TTL 是最终收敛机制，不是多余配置

长连接可能中断，服务端也可能不支持或不接受工具变更订阅。因此仍需要 TTL 或主动刷新作为兜底：即使一次通知没有到达，目录也会在限定时间后重新获取。

TTL 越短，变化发现越及时，但列举请求越多；TTL 越长，请求更少，但旧目录保留时间更长。它应由工具风险、变化频率和服务容量共同决定，不能照抄一个通用数字。

### 4. 工具发现不等于工具授权

客户端看见一个工具，不代表当前用户有权调用它。目录刷新后，每次执行仍要由 MCP Server 根据认证主体、租户、资源和动作重新授权。

工具列表解决的是“有哪些候选能力”，授权解决的是“这次调用能不能执行”。两者不能互相替代。

## 三、Legacy 与 Modern 的变更机制不同

截至本文写作时间，MCP 存在两代需要区分的机制：

| 协议代际 | 工具变化怎样到达客户端 | 关键边界 |
| --- | --- | --- |
| Legacy（截至 `2025-11-25`） | 服务端发送 `notifications/tools/list_changed` | 依赖已有协议连接与能力声明 |
| Modern（`2026-07-28`） | 客户端建立 `subscriptions/listen`，订阅 `toolsListChanged` | 服务端只能向已接受该订阅的监听流推送 |

Modern 采用无会话的请求/响应核心，服务器不能假设任意请求之间存在一条可主动推送的会话。客户端若要接收变化，必须显式建立 listen 流。

listen 建立后，服务端还会确认实际接受的订阅子集。流建立成功，不等于 `toolsListChanged` 一定被接受。若该订阅未被接受，客户端只能依靠 TTL 或主动刷新收敛。

另一个重要边界是：**listen 流断开期间没有历史事件重放保证。** 恢复连接后不能只等待下一次事件，应重新列举一次当前目录。

## 四、适用场景与不适用场景

### 适合启用变更监听

- MCP Server 会运行时增删工具或修改工具 Schema；
- Spring Boot 客户端长时间运行并缓存工具目录；
- 工具会因插件、灰度发布或故障隔离发生变化；
- 已下线工具需要尽快从模型候选工具中消失。

### 不适合直接套用

- 工具集合在整个进程生命周期固定，启动时发现已经足够；
- 每个请求都创建短命客户端并重新列举，维持监听流收益很小；
- 只是想减少传给模型的工具数量，这属于 Tool Search、路由或运行时筛选；
- 工具目录按用户动态过滤，但客户端、认证身份和缓存仍是全局共享，此时应先解决作用域隔离。

## 五、Spring AI 工程落地：建立完整刷新闭环

### 1. 为 Modern 连接启用 listen

Spring AI 2.1 的 MCP Client Boot Starter 支持为属性配置的 Modern Streamable HTTP 连接开启监听：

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

`listen: true` 的作用不是把事件直接交给模型。Spring AI 在收到工具变化后，会丢弃该连接已缓存的工具列表，使后续解析重新获取目录。listen 流重新建立或已有流结束时，框架也会使列表失效，因为断线区间可能漏掉变化。

注意以下版本边界：

- 该配置面向 Modern 连接，不能机械套到 Legacy；
- 如果应用自行提供 `NamedModernClientMcpTransport` Bean，需要按锁定版本的 SDK API 管理订阅；
- listen 不替代认证、请求超时、TTL 和客户端作用域配置；
- 不可达冷却与重连退避的默认值可能变化，应查看当前版本配置元数据。

### 2. 用 `@McpToolListChanged` 做观测，而不是维护第二份缓存

Spring AI 提供 `@McpToolListChanged` 应用监听入口。对于 Modern 连接，框架会先重新列举，再把更新后的完整列表交给监听方法。

```java
@Component
public class McpToolCatalogObserver {

    private static final Logger LOGGER = LoggerFactory.getLogger(McpToolCatalogObserver.class);

    /**
     * 记录 billing MCP 连接刷新后的工具目录规模。
     *
     * <p>该方法只承担观测职责，不额外维护一份全局工具缓存。</p>
     *
     * @param tools 框架重新获取后的完整工具列表
     */
    @McpToolListChanged(clients = "billing")
    public void onToolsChanged(List<McpSchema.Tool> tools) {
        // MAIN：框架已经完成旧目录失效与重新列举，这里只记录可观测信息。
        LOGGER.info("billing MCP 工具目录已刷新，当前工具数：{}", tools.size());
    }
}
```

示例省略了 import，因为 Legacy 与 Modern 使用的 Schema 类型会随依赖组合不同。Spring AI 官方文档允许监听方法接收对应代际的 Schema 类型，实际开发时必须根据项目锁定依赖选择，不能混用包名。

监听器适合做以下事情：

- 记录工具数量与目录指纹；
- 发布轻量、幂等的内部事件；
- 触发能力兼容性检查；
- 统计新增、删除和契约变化。

不建议在监听器中执行阻塞调用、高风险业务操作，或再维护一份没有连接与租户作用域的平行缓存。

### 3. 比较完整定义，而不只比较工具名

工具名没变，输入 Schema、描述或注解变化仍会改变模型选择和调用契约。目录指纹至少应覆盖：

```text
连接标识 + 工具名称 + 描述 + 输入 Schema + 输出 Schema + 工具注解
```

计算前要对 JSON 属性顺序等非语义差异做规范化，避免同一份 Schema 仅因序列化顺序不同而产生误报。

目录刷新后可以得到以下差异：

- 新增工具：进入兼容性检查后对新请求可见；
- 删除工具：不再交给新的模型请求；
- 契约变化：检查参数生成、调用适配和权限规则是否兼容；
- 仅描述变化：重新评估模型选错工具的风险。

### 4. 在途调用绑定旧快照，新请求使用新快照

假设模型已经依据目录版本 `v17` 选择了 `refundOrder`，此时后台刷新到 `v18`。不能在执行前悄悄用 `v18` 的 Schema 替换参数含义。

更稳妥的做法是：

```text
模型选择工具时：绑定连接标识 + 工具定义指纹
后台目录刷新：原子发布新快照
已开始的调用：按原快照完成或明确失败
新的模型请求：只读取新快照
服务端执行前：始终重新做实时授权与参数校验
```

目录快照保证一次调用内部语义稳定，服务端实时校验保证已撤销权限或已下线工具不会被旧快照绕过。

### 5. 为目录状态建模

不要只保存一个 `List<Tool>`。至少要能区分：

| 状态 | 含义 | 建议行为 |
| --- | --- | --- |
| `FRESH` | 在 TTL 内且监听正常 | 正常提供给模型 |
| `STALE` | TTL 已过或监听刚恢复，正在刷新 | 低风险场景可等待；高风险工具暂停暴露 |
| `UNAVAILABLE` | 无法从服务器取得可信目录 | 不把未知旧目录伪装成最新状态 |

具体是否允许短时间使用旧目录，要按业务风险决定。本文不建议为了“流程继续”统一返回旧值或吞掉刷新异常。

## 六、多租户场景：目录缓存必须与身份同作用域

MCP Server 可以根据请求身份返回不同的 `tools/list`。例如，管理员能看到 `refundOrder`，普通客服只能看到 `queryOrder`。

此时一个应用级共享客户端和全局目录缓存会产生严重问题：

```text
管理员拉取目录 → 全局缓存包含 refundOrder
普通客服发起对话 → 复用同一份全局目录
模型看到本不应出现的工具
```

即使服务端最终拒绝执行，目录本身也可能泄露内部能力名称、参数与业务结构。

正确约束是让以下三者保持一致：

1. MCP 客户端或连接的认证身份；
2. 工具目录缓存的作用域；
3. ChatClient / Agent 使用目录时的业务主体。

Legacy 广播通知没有某个业务请求的上下文；Modern 后台 listen 流也不天然代表当前用户。因此，收到通知可以让对应作用域的缓存失效，但不能据此把某个身份拉取的目录发布成全局目录。

## 七、验证方案：不要只测“能收到事件”

建议建立以下集成验证矩阵：

| 场景 | 预期结果 |
| --- | --- |
| 服务端新增工具并发布变更 | 旧目录失效，重新列举后新请求能看到新工具 |
| 服务端删除工具并发布变更 | 新请求不再暴露该工具，旧调用按明确策略结束 |
| 工具名不变但输入 Schema 改变 | 目录指纹变化并触发契约检查 |
| listen 中断期间服务器修改目录 | 重连后主动重新列举，不等待下一次事件 |
| 服务器不接受工具变更订阅 | TTL 或主动刷新最终发现变化 |
| 重复收到同一事件 | 刷新和内部事件处理保持幂等 |
| 两个用户可见工具不同 | 目录按身份隔离，不复用全局缓存 |

观测指标至少包括：

- 目录刷新成功、失败次数；
- 通知到重新列举完成的延迟；
- listen 连接状态与重连次数；
- 当前目录年龄和指纹；
- 新增、删除、契约变化的工具数量。

日志中可以记录连接名、工具名、指纹和 traceId，但不要记录 Token、Cookie 或敏感工具参数。

## 八、常见坑

### 1. 把变更通知当成完整目录

通知只表示“发生变化”。客户端仍要调用 `tools/list`。

### 2. 启用 listen 后取消 TTL

监听流可能断开，服务端也可能不接受订阅。TTL 仍是最终收敛边界。

### 3. 重连后只等待下一次通知

断线期间可能已经发生变化。恢复后应主动重新列举。

### 4. 只比较工具名

描述和 Schema 变化同样会改变模型行为与执行契约。

### 5. 在监听器里再建一份全局缓存

这会制造两个“当前目录”，并丢失连接、身份与租户作用域。

### 6. 目录刷新直接改写在途调用

在途调用应绑定选择时的定义快照，不能在执行中途悄悄换约束。

### 7. 收到新工具就认为可以调用

发现不是授权。服务端每次执行都必须做实时身份、租户和对象级权限校验。

## 九、实践建议

1. 先确认项目使用 Legacy 还是 Modern MCP，并锁定 Spring AI 与 MCP Java SDK 版本。
2. 长期运行且目录可变的 Modern 连接显式启用 `listen: true`。
3. 把通知视为缓存失效信号，始终通过 `tools/list` 获取完整新目录。
4. 保留 TTL 或主动刷新，重连后立即重新列举。
5. 目录指纹覆盖名称、描述、Schema 和注解，而不是只看工具数量。
6. 使用不可变快照：新请求读取新目录，在途调用绑定原定义指纹。
7. 客户端身份、目录缓存与业务主体保持同一作用域。
8. `@McpToolListChanged` 监听器只做轻量、幂等观测，不复制框架缓存。
9. 每次工具执行仍由服务器实时做参数校验和业务授权。
10. 用断线、漏通知、重复通知和多租户用例验证最终收敛。

## 十、总结

MCP 工具列表变更不是一个“收到事件就结束”的功能，而是一套目录一致性机制。

可靠的 Spring AI 客户端应当做到：首次通过 `tools/list` 建立目录；用 Legacy 通知或 Modern listen 获得失效信号；收到信号和重连后丢弃旧缓存；重新列举完整工具集合；用 TTL 处理漏事件；用目录快照稳定在途调用；用客户端和缓存作用域保护多租户边界。

最值得记住的一句话是：**通知只负责告诉你旧答案过期，`tools/list` 才负责给出当前答案。**

## 参考资料

- [Spring AI：MCP Client Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html)
- [Spring AI：MCP Client Annotations](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-annotations-client.html)
- [Spring AI：MCP Package API](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/mcp/package-summary.html)
- [MCP Java SDK：Modern Client Change Notifications](https://java.sdk.modelcontextprotocol.io/latest/client-modern/)
- [MCP Java SDK：Server Tools 与请求上下文过滤](https://github.com/modelcontextprotocol/java-sdk/blob/main/docs/server.md)
- [MCP 官方博客：The 2026-07-28 Specification](https://blog.modelcontextprotocol.io/posts/2026-07-28/)
- [MCP TypeScript SDK：Supporting protocol revision 2026-07-28](https://ts.sdk.modelcontextprotocol.io/v2/migration/support-2026-07-28)
