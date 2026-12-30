---
title: A2A 推送通知入门：长任务完成后，怎样安全地接住 Agent 回调
description: 面向 Java 与 Spring Boot 初学者，讲清 A2A 推送通知的投递语义、SSRF 防护、Webhook 认证、幂等收件箱与任务对账。
date: 2026-12-07
tags:
  - AI Agent
  - A2A
  - Spring Boot
  - Webhook
  - 安全治理
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L3-进阶
articleType: deep-dive
---

# A2A 推送通知入门：长任务完成后，怎样安全地接住 Agent 回调

一个报表 Agent 把“分析全年合同并生成风险清单”交给远端 Agent。任务需要运行二十分钟，调用方不想一直保持 SSE 连接，也不想每隔几秒轮询一次，于是登记了一个 Webhook：任务有进展时，由远端 Agent 主动回调。

这条链路看似只是一次 HTTP POST，真正上线时却同时面对两类风险：

- 发送方会访问客户端提供的 URL，若不限制目标，可能被利用访问内网或云元数据服务；
- 接收方会处理来自网络的任务状态，若不验证来源、归属和重复投递，可能更新错任务或重复触发业务。

A2A 推送通知不是可靠消息队列，也不是完整任务快照。更准确的理解是：**它是一条至少尝试投递一次的状态变化通知通道；客户端收到通知后，仍应通过幂等收件箱和 `GetTask` 对账获得最终事实。**

## 一、为什么长任务需要推送通知

A2A 的异步任务通常有三种观察方式：

| 方式 | 优点 | 代价 | 适合场景 |
| --- | --- | --- | --- |
| SSE 流式订阅 | 延迟低，可连续接收更新 | 需要长期维持连接 | 逐步展示生成过程、交互式界面 |
| 定时轮询 `GetTask` | 简单、由客户端控制节奏 | 有空请求，轮询间隔影响实时性 | 任务少、内部系统、运维简单优先 |
| HTTP 推送通知 | 客户端可断开，状态变化时才接收 | 需要公网或双方可达的安全回调入口 | 分钟级长任务、Serverless、跨组织协作 |

推送通知不适合逐 Token 展示，也不适合没有稳定 HTTPS 入口、无法安全保存凭据或无法做幂等处理的系统。对于任务量很小的内部工具，受控轮询有时反而更容易维护。

使用推送前，还要确认远端 Agent 的 Agent Card 声明了 `capabilities.pushNotifications: true`。能力声明只表示协议支持，不代表回调 URL 已被信任，也不代表运行时认证已经自动配置完成。

## 二、先看清四个核心对象

### 1. `TaskPushNotificationConfig`

客户端可以在创建任务时附带推送配置，也可以为已有任务调用 `CreateTaskPushNotificationConfig`。配置主要包含：

- `url`：远端 Agent 发送通知的目标地址；
- `token`：用于关联或验证配置的可选秘密；
- `authentication`：远端 Agent 调用 Webhook 时使用的认证信息。

这里的 `authentication` 描述的是“Agent Server 怎样认证到客户端 Webhook”，不要和“客户端怎样调用 Agent Server”混为一谈。

### 2. `StreamResponse`

Webhook 的媒体类型是 `application/a2a+json`，载荷与流式响应使用相同的 `StreamResponse` 模型。一次载荷只会包含以下分支之一：

- `task`；
- `message`；
- `statusUpdate`；
- `artifactUpdate`。

所以回调不能被默认当成完整 Task 快照。它更像“任务发生了某种变化”的信号，接收端通常要提取 `taskId`，再查询完整、最新的 Task 和 Artifact。

### 3. Webhook 接收端

接收端负责验证来源、任务归属和请求新鲜度，把通知可靠落入本地收件箱，然后尽快返回 2xx。耗时业务不应阻塞 HTTP 回调线程。

### 4. `GetTask` 对账通道

推送失败达到阈值后，发送方可以停止重试；“至少尝试一次”并不等于必达。因此系统仍要保留主动查询能力：收到通知后查询一次，长时间没有通知时也可由定时任务补偿查询。

```text
创建任务并登记推送配置
  -> 远端 Agent 执行任务
  -> POST StreamResponse 到 Webhook
  -> 接收端认证、验新鲜度、校验任务归属
  -> 幂等收件箱落库
  -> 快速返回 204
  -> 后台消费者调用 GetTask
  -> 按合法状态迁移更新本地任务
```

## 三、投递语义：为什么必须建立幂等收件箱

A2A 允许发送方在投递失败时使用退避策略重试，所以同一变化可能到达多次。网络中还有一个经典的不确定性：发送方已经成功投递，但没有收到客户端返回的 204，于是再次发送。

正确顺序不是“处理完业务再返回”，也不是“先返回再想办法保存”，而是：

1. 验证请求；
2. 在本地事务中插入收件箱记录；
3. 依赖唯一约束识别重复通知；
4. 提交后立即返回 204；
5. 后台消费者异步处理。

协议没有承诺一个统一的全局事件 ID。工程实现需要根据实际载荷构造稳定事件键，例如组合推送配置、任务、事件类型、状态时间戳或 Artifact 版本。不要只对整个 JSON 求哈希：字段顺序、无关元数据或重试时的合法变化，都可能让同一业务事件产生不同哈希。

```sql
CREATE UNIQUE INDEX uk_a2a_notification_inbox_event
    ON a2a_notification_inbox (agent_id, task_id, event_key);
```

这条 SQL 只展示唯一约束思路。真实建表时，字段类型与长度必须依据项目数据库设计确定，不能照搬示例猜测长度。

## 四、Spring Boot 接收端：先落盘，再确认

下面的代码刻意停留在业务边界，不冒充某个版本 SDK 的完整反序列化 API。传输适配层应把 A2A `StreamResponse` 映射为项目自己的通知对象。

```java
/**
 * A2A 推送通知请求，只保留收件箱主流程真正需要的协议事实。
 *
 * @param taskId A2A 任务标识
 * @param eventType 通知分支类型，例如 STATUS_UPDATE 或 ARTIFACT_UPDATE
 * @param eventKey 根据真实协议字段生成的稳定事件键
 * @param payload 原始载荷的受控存储内容，不包含认证请求头
 */
public record A2aNotificationCommand(
        String taskId,
        String eventType,
        String eventKey,
        String payload) {
}
```

```java
/**
 * 接收 A2A 推送通知，负责认证后的任务归属校验与幂等落库。
 */
@RestController
@RequestMapping("/callbacks/a2a")
public class A2aNotificationController {

    private final A2aTaskRegistry taskRegistry;
    private final A2aNotificationInboxRepository inboxRepository;

    public A2aNotificationController(A2aTaskRegistry taskRegistry,
                                     A2aNotificationInboxRepository inboxRepository) {
        this.taskRegistry = taskRegistry;
        this.inboxRepository = inboxRepository;
    }

    /**
     * 持久化已通过网关认证的 A2A 通知。
     *
     * @param agentId Spring Security 解析出的远端 Agent 身份
     * @param tenantId 当前回调入口绑定的租户标识
     * @param command 已完成协议反序列化和新鲜度校验的通知
     * @return 204 表示通知已可靠接收，不表示后台业务已经处理完成
     */
    @PostMapping(consumes = "application/a2a+json")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Transactional
    public void receive(@AuthenticationPrincipal(expression = "name") String agentId,
                        @RequestHeader("X-Tenant-Id") String tenantId,
                        @RequestBody A2aNotificationCommand command) {
        // MAIN：认证成功仍不等于有权更新任意任务，必须核对任务创建方和租户归属。
        A2aTaskRegistration registration = taskRegistry.find(command.taskId());
        if (!registration.agentId().equals(agentId)
                || !registration.tenantId().equals(tenantId)) {
            throw new AccessDeniedException("当前 Agent 无权更新该任务");
        }

        // MAIN：唯一约束是并发重复投递下的最终幂等边界，不能只依赖先查后插。
        inboxRepository.insertIfAbsent(
                agentId,
                command.taskId(),
                command.eventKey(),
                command.eventType(),
                command.payload());
    }
}
```

示例假设 Spring Security 或网关已经完成认证和请求新鲜度校验。真实项目不要直接信任客户端可随意填写的 `X-Tenant-Id`；租户应来自认证主体、回调路由绑定或服务端保存的推送配置。

`insertIfAbsent` 必须由数据库唯一约束支撑。若使用“先 `SELECT`、不存在再 `INSERT`”，两个并发请求仍可能同时通过查询并重复写入。

## 五、后台消费：回调是信号，Task 才是事实

后台消费者拿到收件箱记录后，应调用对应 Agent 的 `GetTask`，再按本地状态机更新任务。

```java
/**
 * 消费已入库的 A2A 通知，并以远端最新 Task 完成状态对账。
 */
@Service
public class A2aNotificationConsumer {

    private final A2aClientRegistry clientRegistry;
    private final LocalTaskService localTaskService;

    public A2aNotificationConsumer(A2aClientRegistry clientRegistry,
                                   LocalTaskService localTaskService) {
        this.clientRegistry = clientRegistry;
        this.localTaskService = localTaskService;
    }

    /**
     * 根据通知关联的 Agent 查询最新 Task，并执行合法状态迁移。
     *
     * @param notification 已可靠落库的通知记录
     */
    public void consume(A2aNotification notification) {
        // MAIN：不直接把回调片段覆盖成本地完整状态，而是向任务事实源对账。
        A2aTaskSnapshot latestTask = clientRegistry
                .get(notification.agentId())
                .getTask(notification.taskId());

        localTaskService.applyLatestSnapshot(latestTask);
    }
}
```

状态迁移要拒绝明显倒退，例如本地已经确认 `COMPLETED`，迟到的旧 `WORKING` 通知不能把任务改回执行中。若协议或实现提供可靠版本号，应优先比较版本；否则至少结合终态不可逆规则、状态时间和主动查询结果处理乱序。

## 六、接收方安全：认证成功还不够

### 1. 使用 HTTPS 和单用途凭据

每个推送配置应使用唯一、可轮换、只用于该回调的凭据。`token`、`authentication.credentials`、`Authorization` 都属于秘密，不应出现在 URL、普通日志、异常详情或可随意读取的管理接口中。

静态 Bearer Token 只能证明请求者持有秘密，不能天然证明请求是刚刚生成的。生产环境可由双方网关约定以下机制之一：

- 带时间戳和请求体摘要的 HMAC 签名；
- 有短有效期、明确受众的 JWT；
- mTLS；
- 时间窗口 + nonce + 幂等事件键。

这些是部署层安全方案，不是 A2A 1.0 规定的一组统一签名头。文章或代码不能假装所有 A2A 实现都会发送某个自定义头。

### 2. 校验任务归属

即便凭据正确，也必须确认 `taskId`：

- 由本系统创建或登记；
- 属于当前租户；
- 来自预期 Agent；
- 尚处于允许接收更新的生命周期。

否则，一个合法 Agent 的凭据可能被用于污染另一个租户或另一个 Agent 的任务。

### 3. 限流并最小化日志

Webhook 应按 Agent、租户和任务限流，避免重复通知或恶意流量耗尽线程、数据库连接与对账配额。解析失败时只记录请求 ID、来源身份、错误类型和脱敏后的任务线索，不记录完整请求头或原始请求体。

## 七、发送方安全：回调 URL 是不可信输入

对于 Agent Server，客户端提交的 URL 本质上类似一个“让服务器替我访问这里”的指令，必须防范 SSRF：

- 只允许 `https`，必要的受控开发环境才允许 `http`；
- 拒绝环回、RFC 1918 私网、链路本地地址和 IPv4-mapped IPv6 绕过；
- 使用客户域名允许列表或完成域名所有权验证；
- 回调 POST 不跟随重定向，避免先通过校验再 30x 跳到内网；
- 通过出口防火墙阻止访问云元数据服务和内部管理网段；
- DNS 解析后再次核对目标地址，考虑 DNS 结果变化。

A2A Java SDK 1.3.0.Final 起加入了推送 URL 的 SSRF 校验、关闭重定向、回调头 CR/LF 拒绝和单任务配置数量限制等加固。本文调研时，官方 Releases 页面显示最新依赖为 1.3.1.Final：

```xml
<dependency>
    <groupId>org.a2aproject.sdk</groupId>
    <artifactId>a2a-java-sdk-client</artifactId>
    <version>1.3.1.Final</version>
</dependency>
```

版本信息截至 2026-12-07。实际接入前应重新核对官方 Release 与安全公告。SDK 的应用层校验不能代替出口网络控制，也不能自动证明域名确实属于合法客户。

没有推送需求时，应直接关闭攻击面：

```properties
a2a.push-notifications.enabled=false
```

多实例部署还不能依赖进程内配置存储。Java SDK 提供 JPA `PushNotificationConfigStore` 扩展，用于在负载均衡环境中保存任务生命周期内的配置；它不是跨协议版本的长期审计归档格式。

## 八、常见坑

### 1. 把 204 当成业务处理成功

204 只表示通知已可靠接收。报表入库、消息发送或后续流程是否成功，应由异步消费者自己的状态和重试机制表达。

### 2. 把推送理解成必达

发送方至少尝试一次，并可在失败后退避重试，但达到阈值后仍可能停止。必须保留 `GetTask` 和定时对账。

### 3. 收到回调就覆盖完整 Task

`StreamResponse` 可能只是状态或 Artifact 的增量更新。直接覆盖容易丢字段，也可能被乱序通知回滚状态。

### 4. 只在 Java 中先查后插去重

并发请求会穿透应用层检查。幂等边界必须落到数据库唯一约束，消费者本身也要能安全重跑。

### 5. 只做 URL 字符串检查

域名可解析到私网，重定向可改变目的地，DNS 结果也可能变化。URL 校验、解析后地址检查、禁重定向和出口防火墙缺一不可。

### 6. 混用旧协议字段

A2A 1.0 已将旧 `PushNotificationConfig` 合并为 `TaskPushNotificationConfig`，`AuthenticationInfo.schemes` 数组也改为单值 `scheme`。复制旧版 0.3 示例前必须核对协议版本。

## 九、上线实践清单

### 发送方

- Agent Card 只声明真实支持的推送能力；
- 限制协议、域名、解析后地址、端口与重定向；
- 配置出口防火墙，阻断内网和云元数据地址；
- 为投递设置连接超时、响应超时、退避和最大尝试次数；
- 不在日志中记录推送凭据；
- 多实例使用共享配置存储；
- 不需要推送时关闭功能。

### 接收方

- 使用 HTTPS、单用途凭据和轮换机制；
- 校验来源身份、请求新鲜度、任务归属和租户；
- 先落幂等收件箱，再快速返回 2xx；
- 用数据库唯一约束处理并发重复；
- 后台调用 `GetTask` 获取最新事实；
- 拒绝非法状态倒退，处理乱序和迟到通知；
- 设置限流、审计和脱敏日志；
- 用定时对账覆盖最终未送达场景。

## 十、总结

A2A 推送通知解决的是“客户端断开后，远端 Agent 怎样主动告知任务变化”，并没有自动解决可靠消息、安全认证和分布式状态一致性。

把它做成可上线链路，需要双方各守一条边界：

- 发送方把回调 URL 当不可信输入，用 SSRF 校验、禁重定向和出口网络策略限制访问；
- 接收方把回调请求当不可信输入，用认证、防重放、任务归属校验和限流守住入口；
- 可靠性上用幂等收件箱接住重复通知，用 `GetTask` 和定时对账确认最终事实。

记住一句话：**Webhook 负责叫醒你，Task 查询负责告诉你真实发生了什么。**

## 参考资料

- [A2A Protocol Specification](https://github.com/a2aproject/A2A/blob/main/docs/specification.md)
- [A2A Streaming and Asynchronous Operations](https://github.com/a2aproject/A2A/blob/main/docs/topics/streaming-and-async.md)
- [A2A Protocol Releases](https://github.com/a2aproject/A2A/releases)
- [A2A Protocol Changelog](https://github.com/a2aproject/A2A/blob/main/CHANGELOG.md)
- [A2A Protocol Buffer Definition](https://github.com/a2aproject/A2A/blob/main/specification/a2a.proto)
- [A2A Java SDK Releases](https://github.com/a2aproject/a2a-java/releases)
- [A2A Java SDK Security Model](https://github.com/a2aproject/a2a-java/blob/main/SECURITY.md)
- [A2A Java JPA PushNotificationConfigStore](https://github.com/a2aproject/a2a-java/blob/main/extras/push-notification-config-store-database-jpa/README.md)

