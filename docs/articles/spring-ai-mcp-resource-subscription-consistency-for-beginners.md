---
title: Spring AI MCP 资源订阅一致性入门：收到 updated 通知，不等于已经拿到最新内容
description: 面向 Java 与 Spring Boot 初学者，讲清 MCP Resource 更新通知、权威重读、并发刷新合并、断线恢复与读取授权边界。
date: 2026-12-08
tags:
  - AI Agent
  - LLM
  - Spring AI
  - MCP
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L3-进阶
articleType: deep-dive
---

# Spring AI MCP 资源订阅一致性入门：收到 updated 通知，不等于已经拿到最新内容

MCP Resource 很适合暴露规则、配置、知识片段和运行状态。但资源内容发生变化时，客户端收到的更新通知通常只有 URI，并不包含最新正文。

工程上的正确理解是：**通知负责让缓存失效，`resources/read` 才负责取得权威内容。** 如果把通知当成新快照，或者收到多条通知就并发读取，很容易得到旧内容、覆盖新缓存，甚至在权限撤销后继续使用敏感数据。

> 版本说明：本文依据 2026-12-08 可访问的 MCP 与 Spring AI 官方资料。MCP `2025-11-25` 的按 URI 订阅与 `2026-07-28` 的 Modern 监听机制不同，生产实现必须以项目锁定的协议和依赖版本为准。

## 一、背景：通知到了，缓存为什么仍可能是旧的

假设风控 Agent 通过 MCP Resource 读取退款规则：

```text
mcp://risk-policy/refund
```

管理员把“单笔自动退款上限”从 500 元改成 200 元。MCP 客户端收到资源更新通知后立即刷新，但两个读取请求发生了乱序：

```text
通知 A -> 读取请求 A ----------------> 返回旧响应，最后写入缓存
通知 B ------> 读取请求 B -> 返回新响应，先写入缓存
```

如果应用只采用“最后完成的请求覆盖缓存”，旧响应反而会把新规则覆盖掉。Agent 随后可能依据过期规则作出错误决策。

问题不在模型，而在应用把三个概念混在了一起：

- 更新通知：提示某个 URI 可能变化；
- 权威读取：重新取得当前资源内容；
- 本地缓存：应用为了性能维护的内容副本。

## 二、小白先理解三个核心概念

### 1. Resource 是应用驱动的上下文

MCP 使用 URI 唯一标识 Resource。它可以是文本，也可以是二进制内容。Resource 不会因为存在就自动进入模型上下文，宿主应用需要决定何时读取、是否缓存，以及哪些内容可以交给模型。

因此，Resource 更接近“可寻址的上下文数据”，不是可靠消息队列，也不是数据库事务日志。

### 2. updated 是失效信号，不是新内容

在支持资源订阅的协议版本中，客户端可以关注资源变化。官方 SDK 文档明确说明，资源更新通知只携带 URI；客户端需要再次读取该 URI 才能获得变化后的内容。

可以把它类比为浏览器缓存收到一句话：

> 这份数据可能旧了，请重新向源站获取。

通知次数也不等于修改次数。短时间内的多次修改可能被合并，监听流断开时也可能漏掉中间变化。

### 3. 一致视图需要应用自己维护

MCP 核心通知没有替应用提供全局递增版本号，也不会自动解决并发读取响应乱序。应用至少要回答：

1. 同一个 URI 是否允许并发刷新；
2. 哪个读取结果可以写入缓存；
3. 监听断线重连后怎样恢复当前内容；
4. 权限撤销后怎样清除已缓存内容。

这些属于应用侧一致性协议，不应误写成 Spring AI 已经自动保证。

## 三、适用场景与不适用场景

### 适合使用资源订阅

- 配置、规则和知识片段等“已知 URI、内容偶尔变化”的数据；
- 希望减少固定频率轮询，但允许收到通知后重新读取；
- Agent 在多轮任务中需要较新的只读上下文；
- 客户端可以接受最终一致，并能在关键动作前再次核验。

### 不适合使用资源订阅

- 审计流水要求每一条事件都不能丢；
- 业务写入需要强事务一致性；
- 高频实时行情等每个中间状态都重要的数据流；
- 仅凭通知就必须触发不可逆副作用的业务。

前两类场景应使用数据库事务、消息队列或追加式事件日志。Resource 更新通知的目标是“提醒重读当前值”，不是“可靠交付每一次变化”。

## 四、协议版本边界：不要混用两套订阅模型

| 维度 | MCP 2025-11-25 | MCP 2026-07-28 Modern |
| :--- | :--- | :--- |
| 关注方式 | 客户端显式订阅具体资源 URI | 通过 `subscriptions/listen` 监听变化 |
| 生命周期 | 订阅状态随会话保存，会话关闭后清理 | POST-only、无会话协议，使用专用监听流 |
| Spring AI 提示 | 取决于传统客户端与服务器配置 | Modern Server 默认有订阅服务，但资源订阅需按配置开启 |

Spring AI Modern Client 可以在监听流结束后自动重试，并在重连后重新拉取当前工具、Prompt 或资源列表。但“恢复资源目录”不等于“刷新每个已缓存资源正文”。应用仍要保存自己关心的 URI，并在需要时重新读取内容。

## 五、工程落地：通知只做标脏，读取负责收敛

一个可控的刷新流程如下：

```text
收到 updated(uri)
        ↓
把 uri 标记为 dirty
        ↓
该 uri 是否已有刷新任务？── 是 ──> 等当前读取结束
        │ 否
        ↓
执行 resources/read(uri)
        ↓
重新校验授权并写入缓存
        ↓
读取期间又变 dirty？── 是 ──> 再读一次
        │ 否
        ↓
结束刷新
```

这是一种按 URI 的 single-flight：同一个 URI 同时只有一个读取任务。不同 URI 仍可并行，因此不会把整个客户端串行化。

## 六、Java 示例：合并同一 URI 的并发刷新

下面代码展示应用侧协调器。`McpResourceReader` 是项目对具体 Spring AI MCP 客户端 API 的适配接口，避免把随版本变化的 SDK 类型扩散到业务层。

```java
/**
 * MCP 资源刷新协调器。
 *
 * <p>负责把资源更新通知转换为权威重读，并合并同一 URI 的并发刷新请求。</p>
 */
@Service
public class McpResourceRefreshCoordinator {

    private static final Logger LOGGER = LoggerFactory.getLogger(McpResourceRefreshCoordinator.class);

    private final ConcurrentHashMap<String, RefreshState> refreshStates = new ConcurrentHashMap<>();
    private final McpResourceReader resourceReader;
    private final McpResourceCache resourceCache;
    private final McpResourceAuthorizer resourceAuthorizer;
    private final Executor resourceRefreshExecutor;

    public McpResourceRefreshCoordinator(McpResourceReader resourceReader,
                                         McpResourceCache resourceCache,
                                         McpResourceAuthorizer resourceAuthorizer,
                                         Executor resourceRefreshExecutor) {
        this.resourceReader = resourceReader;
        this.resourceCache = resourceCache;
        this.resourceAuthorizer = resourceAuthorizer;
        this.resourceRefreshExecutor = resourceRefreshExecutor;
    }

    /**
     * 接收资源更新信号。
     *
     * @param tenantId 当前租户标识
     * @param resourceUri MCP 资源 URI
     */
    public void onResourceUpdated(String tenantId, String resourceUri) {
        String cacheKey = tenantId + "|" + resourceUri;
        RefreshState state = refreshStates.computeIfAbsent(cacheKey, key -> new RefreshState());

        synchronized (state) {
            state.dirty = true;
            if (state.refreshing) {
                return;
            }
            state.refreshing = true;
        }

        // MAIN：通知只负责标记缓存失效，同一租户和 URI 同时只发起一个权威读取。
        CompletableFuture.runAsync(
                () -> refreshUntilClean(tenantId, resourceUri, cacheKey, state),
                resourceRefreshExecutor);
    }

    /**
     * 持续读取资源，直到读取期间没有收到新的更新信号。
     *
     * @param tenantId 当前租户标识
     * @param resourceUri MCP 资源 URI
     * @param cacheKey 租户与资源组合键
     * @param state 当前组合键对应的刷新状态
     */
    private void refreshUntilClean(String tenantId,
                                   String resourceUri,
                                   String cacheKey,
                                   RefreshState state) {
        try {
            while (true) {
                long generation;
                synchronized (state) {
                    state.dirty = false;
                    generation = ++state.startedGeneration;
                }

                // MAIN：每次权威读取都重新校验授权，订阅成功不能充当永久授权。
                resourceAuthorizer.checkReadAllowed(tenantId, resourceUri);
                McpResourceSnapshot snapshot = resourceReader.read(resourceUri);
                resourceCache.replaceIfNewer(cacheKey, generation, snapshot);

                synchronized (state) {
                    state.appliedGeneration = generation;
                    if (!state.dirty) {
                        state.refreshing = false;
                        return;
                    }
                }
            }
        } catch (AccessDeniedException exception) {
            resourceCache.evict(cacheKey);
            synchronized (state) {
                state.refreshing = false;
            }
            LOGGER.info("MCP 资源读取授权已失效，缓存已清除，resourceUri={}", resourceUri);
        } catch (RuntimeException exception) {
            synchronized (state) {
                state.refreshing = false;
            }
            LOGGER.error("MCP 资源权威重读失败，resourceUri={}", resourceUri, exception);
            throw exception;
        }
    }

    /**
     * 单个租户资源的本地刷新状态。
     */
    private static final class RefreshState {
        private boolean refreshing;
        private boolean dirty;
        private long startedGeneration;
        private long appliedGeneration;
    }
}
```

示例中的本地 `generation` 只能防止本客户端自己的并发响应乱序，不能证明服务端内容的新旧。如果业务需要严格比较资源版本，应让资源内容或 `_meta` 携带服务端版本、ETag、更新时间或内容摘要，并在缓存写入时比较。这属于双方约定的应用契约。

## 七、断线恢复：重新连上不等于没有漏变化

监听流断开期间，资源可能已经修改多次。重连后不要尝试凭空补齐每条通知，而应恢复当前权威视图：

1. 持久化或可靠保存“期望关注的 URI 集合”；
2. 连接恢复后，按协议版本重新建立关注关系；
3. 对已缓存 URI 执行一次权威读取；
4. 读取成功后替换本地缓存；
5. 高风险动作执行前再检查缓存时效或直接重读。

同时给缓存设置 TTL。通知用于降低无效轮询，TTL 和关键动作前重读用于覆盖通知缺失，两者不是互斥关系。

## 八、授权边界：订阅不是永久通行证

用户在上午有权订阅一份资源，不代表下午权限撤销后仍可继续读取。安全实现至少应做到：

- 缓存键包含租户或授权主体，不能只用 URI；
- 每次 `resources/read` 都按当前身份重新授权；
- 授权失败立即清除对应缓存；
- 不把资源正文、令牌和敏感 URI 参数写入日志；
- 资源进入模型上下文前再次执行字段脱敏与用途限制。

如果资源用于高风险工具决策，还要在工具执行层再次授权。即使资源最新，也不能替代业务权限检查。

## 九、常见坑

### 1. 把通知对象当作最新资源

通知通常只有 URI。修正方式是标记缓存失效，再调用资源读取接口。

### 2. 每条通知都启动一个异步读取

通知风暴会放大下游压力，也会造成旧响应覆盖新响应。应按 URI 合并刷新。

### 3. 把通知次数当作修改次数

通知可能合并或在断线期间缺失。审计需求应使用可靠事件日志。

### 4. 只在内存里保存期望订阅集合

应用重启或连接切换后会丢失关注关系。需要根据业务重要性持久化或从配置重建。

### 5. 重连后只刷新资源列表

列表能证明 URI 仍存在，不能证明缓存正文最新。已使用的资源需要重新读取。

### 6. 订阅建立后不再校验权限

订阅表达的是更新兴趣，不是长期授权。每次读取都要校验当前主体与租户。

## 十、实践建议与测试清单

上线前至少验证：

1. 同一 URI 连续收到十条通知时，同时只有一个读取请求；
2. 刷新期间再次收到通知时，当前读取结束后会再读一次；
3. 人为制造响应乱序时，旧代次不会覆盖新缓存；
4. 监听流断开期间修改资源，重连后缓存能收敛到当前值；
5. 应用重启后能恢复期望关注的 URI；
6. 权限撤销后，下一次读取被拒绝且旧缓存被清除；
7. 不同租户访问相同 URI 时缓存互相隔离；
8. 高风险决策前能按时效策略重新读取；
9. 资源服务器不可用时显式失败，不让 Agent 静默使用无限期旧值；
10. 日志和指标中不包含资源正文与访问凭据。

建议关注 `resource.refresh.count`、`resource.refresh.failure`、`resource.refresh.coalesced`、`resource.cache.age` 和 `resource.authorization.denied` 等指标。

## 十一、总结

MCP Resource 更新通知解决的是“客户端怎样知道某个资源可能变了”，不是“怎样可靠交付每次修改”，更不是“怎样自动维护强一致缓存”。

Java 应用应把通知当作缓存失效信号：按租户和 URI 合并刷新，重新执行权威读取，防止并发响应乱序覆盖；监听流重连后主动恢复当前视图；每次读取重新授权；对关键决策设置 TTL 或执行前重读。

记住一句话：**通知告诉你旧了，读取才能告诉你现在是什么。**

## 参考资料

- [MCP 2025-11-25：Resources](https://modelcontextprotocol.io/specification/2025-11-25/server/resources)
- [MCP Java SDK 2.2.0：Resource Subscriptions](https://java.sdk.modelcontextprotocol.io/v2.2.0/server/#resource-subscriptions)
- [MCP TypeScript SDK v2：Resources](https://ts.sdk.modelcontextprotocol.io/v2/servers/resources)
- [MCP Go SDK：Resource subscriptions](https://go.sdk.modelcontextprotocol.io/server/)
- [Spring AI：MCP Modern Server Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-modern-server-boot-starter-docs.html)
- [Spring AI：MCP Client Boot Starter Change Notifications](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-client-boot-starter-docs.html#_change_notifications)
