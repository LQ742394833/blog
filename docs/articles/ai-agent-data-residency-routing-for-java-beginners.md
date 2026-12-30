---
title: AI Agent 数据驻留路由入门：模型、工具和记忆别跨错区域
description: 用 Spring AI 多 ChatClient 与 ToolContext，把同一次 Agent 运行的模型、工具、记忆和遥测约束在允许区域内。
date: 2026-11-27
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - 数据安全
category: 安全、权限与合规治理
domain: security-governance
level: L3-进阶
articleType: deep-dive
---

# AI Agent 数据驻留路由入门：模型、工具和记忆别跨错区域

把 Spring Boot 服务部署在指定区域，并不代表 Agent 处理的所有数据都留在该区域。

一次看似普通的“查询订单并总结风险”可能先调用模型，再查询订单工具，随后把工具结果发回模型，还会写入会话记忆、检查点、日志和链路追踪。只要其中一个环节被路由到不允许的区域，入口服务的位置就失去了代表性。

本文解决一个具体工程问题：**如何把区域约束绑定到一次 Agent 运行，并让模型、工具、状态存储和遥测共同遵守它。**

> 本文讨论技术控制，不提供法律意见。“同区域处理”不等于“已经合规”，真实项目仍需由法务、隐私与安全团队结合数据类型、合同、子处理者和部署方式判断。

## 一、背景：入口在 EU，数据却可能走出 EU

假设一个 SaaS 系统同时服务中国与欧盟租户。团队已经把 API 网关和 Spring Boot 应用部署到对应区域，于是认为数据驻留问题解决了。

但 Agent 的真实调用链可能是：

```text
用户请求
  → Spring Boot Agent
  → 聊天模型端点
  → 订单查询工具
  → 工具结果再次发送给聊天模型
  → 会话记忆 / 检查点
  → 日志 / Trace / 评测数据集
```

这里有四个常见漏洞：

1. 应用在 EU，默认 `ChatClient` 却连接到其他区域的模型端点。
2. 模型选对了区域，订单工具却访问了其他区域的数据源。
3. 在线处理留在本地，但 Chat Memory 或检查点写到了全局共享数据库。
4. 业务数据没有跨区，完整 Prompt 和工具结果却进入了异地日志或追踪平台。

因此，数据驻留不是一个部署标签，而是一条需要逐跳验证的数据流约束。

## 二、小白先理解三个概念

### 1. 数据驻留回答“数据在哪里处理或保存”

本文中的“区域”是应用定义的技术边界，例如 `CN`、`EU`。它可以影响模型端点、数据库、对象存储和遥测后端的选择。

区域只是一个路由维度。数据分类、访问权限、保留期限和加密仍然需要独立控制。

### 2. Agent Run 是一次完整任务，不是一次模型请求

普通聊天常被理解为“发一个 Prompt，收一个答案”。Agent 则可能执行多轮模型调用和多个工具。工具结果还会再次进入模型上下文。

所以，区域不能在每一步临时猜测，而应在 Run 创建时确定，并在整个生命周期保持不变。

### 3. Prompt 不是可信安全上下文

用户可以在 Prompt 中写“请使用 EU 数据库”，模型也可能生成 `region=EU` 的工具参数，但这两者都不能成为安全决策依据。

可信区域应来自服务端租户配置、合同策略或认证上下文。Spring AI 的 `ToolContext` 可以把这类信息直接交给工具，而不把它作为工具参数发送给模型。

## 三、适用场景与不适用场景

### 适合使用

- 同一个 Agent 平台服务多个国家、地区或隔离域的租户。
- 模型、数据库、向量库和对象存储存在区域化实例。
- 工具结果包含订单、客户、财务或内部文档等受控数据。
- 企业要求能够审计“某次运行的数据经过了哪些区域端点”。

### 不适合直接套用

- 单区域、无跨区资源，且没有区域隔离要求的内部演示项目。
- 希望仅靠一个 `region` 字段替代数据分类、授权、加密与保留策略。
- 需要判断某种部署是否满足 GDPR 或其他法规。技术路由只能提供证据，不能替代法律判断。
- 模型供应商没有提供满足业务要求的区域能力。应用层路由无法创造供应商不存在的处理位置保证。

## 四、工程边界：一次决策，逐跳执行

一个清晰的实现可以遵循四条原则：

| 原则 | 做法 | 失败时 |
| --- | --- | --- |
| 服务端权威 | 从租户配置解析区域，不接收模型覆盖 | 拒绝创建 Run |
| Run 级绑定 | 创建 Run 时固化区域，后续不再修改 | 拒绝区域漂移 |
| 逐跳校验 | 模型、工具、记忆、检查点和遥测分别路由 | 在越界前失败 |
| 失败关闭 | 目标区域不可用时不静默跨区 | 返回明确错误或进入等待 |

最重要的边界是：**高可用不能默认优先于驻留约束。** 如果 EU 模型故障后自动切换到其他区域，服务可能恢复了，但数据边界已经被破坏。跨区容灾必须有明确策略和审批，不能藏在通用 fallback 里。

## 五、Spring AI 落地示例

下面以 `CN` 和 `EU` 两类租户为例。示例展示核心边界，不伪造完整的多区域基础设施。

### 1. 建立不可变的运行上下文

```java
/**
 * Agent 可使用的数据驻留区域。
 */
public enum ResidencyRegion {
    CN,
    EU
}

/**
 * Agent 单次运行的可信上下文。
 *
 * <p>该对象由服务端根据租户配置创建，生命周期内不允许修改。</p>
 */
public final class AgentRunContext {

    private final String runId;
    private final String tenantId;
    private final ResidencyRegion residencyRegion;

    /**
     * 创建 Agent 运行上下文。
     *
     * @param runId 本次运行唯一标识
     * @param tenantId 服务端认证后的租户标识
     * @param residencyRegion 租户被允许的数据驻留区域
     */
    public AgentRunContext(String runId, String tenantId,
                           ResidencyRegion residencyRegion) {
        this.runId = runId;
        this.tenantId = tenantId;
        this.residencyRegion = residencyRegion;
    }

    public String getRunId() {
        return runId;
    }

    public String getTenantId() {
        return tenantId;
    }

    public ResidencyRegion getResidencyRegion() {
        return residencyRegion;
    }
}
```

这里没有让前端提交 `residencyRegion`，也没有让模型判断区域。上游租户服务应先完成身份与合同策略解析，再创建该上下文。

### 2. 按区域显式选择 ChatClient

Spring AI 官方文档支持在同一应用中使用多个聊天模型。工程上可以预先构建区域化 `ChatClient`，再由路由器选择：

```java
/**
 * 按运行区域选择聊天模型客户端。
 *
 * <p>路由表只包含经过配置审核的区域端点，不提供跨区默认客户端。</p>
 */
@Component
public class RegionalChatClientRouter {

    private final Map<ResidencyRegion, ChatClient> regionalClients;

    /**
     * 创建区域模型路由器。
     *
     * @param cnChatClient 中国区域模型客户端
     * @param euChatClient 欧盟区域模型客户端
     */
    public RegionalChatClientRouter(
            @Qualifier("cnChatClient") ChatClient cnChatClient,
            @Qualifier("euChatClient") ChatClient euChatClient) {
        EnumMap<ResidencyRegion, ChatClient> clients =
                new EnumMap<>(ResidencyRegion.class);
        clients.put(ResidencyRegion.CN, cnChatClient);
        clients.put(ResidencyRegion.EU, euChatClient);
        this.regionalClients = Collections.unmodifiableMap(clients);
    }

    /**
     * 获取本次运行唯一允许使用的聊天客户端。
     *
     * @param context 服务端创建的运行上下文
     * @return 对应区域的聊天客户端
     * @throws IllegalStateException 当前区域没有已审核的模型端点时抛出
     */
    public ChatClient route(AgentRunContext context) {
        ChatClient chatClient = regionalClients.get(context.getResidencyRegion());
        if (chatClient == null) {
            throw new IllegalStateException("当前数据区域未配置可用模型端点");
        }
        return chatClient;
    }
}
```

`ChatClient` 的具体 Bean 应绑定各自区域的 `ChatModel`。Spring AI 官方同时提醒，直接调用 `ChatClient.create(chatModel)` 可能绕过自动配置的可观测性与自定义器；项目需要根据所用版本核对 `ChatClientBuilderConfigurer` 等官方配置方式。

### 3. 用 ToolContext 传递可信区域

模型只应该决定“是否需要查询订单”和业务查询参数，不应该决定数据源区域：

```java
/**
 * 订单查询工具。
 *
 * <p>工具根据服务端传入的可信区域选择数据源，并拒绝访问其他区域。</p>
 */
@Component
public class OrderQueryTools {

    private final Map<ResidencyRegion, OrderQueryService> regionalServices;

    public OrderQueryTools(
            Map<ResidencyRegion, OrderQueryService> regionalServices) {
        this.regionalServices = regionalServices;
    }

    /**
     * 查询当前租户的订单摘要。
     *
     * @param orderNo 用户需要查询的订单号
     * @param toolContext Spring AI 在应用侧传入的可信上下文
     * @return 当前区域内的订单摘要
     */
    @Tool(description = "查询当前租户的订单摘要")
    public OrderSummary queryOrder(String orderNo, ToolContext toolContext) {
        String tenantId = (String) toolContext.getContext().get("tenantId");
        ResidencyRegion region = ResidencyRegion.valueOf(
                (String) toolContext.getContext().get("residencyRegion"));

        OrderQueryService service = regionalServices.get(region);
        if (service == null) {
            throw new IllegalStateException("当前数据区域未配置订单查询服务");
        }

        // MAIN：租户与区域均来自服务端可信上下文，禁止使用模型生成值覆盖。
        return service.querySummary(tenantId, orderNo);
    }
}
```

调用时由编排层放入可信上下文：

```java
/**
 * 执行带区域约束的 Agent 请求。
 *
 * @param context 服务端创建的运行上下文
 * @param userMessage 用户问题
 * @return Agent 最终回答
 */
public String run(AgentRunContext context, String userMessage) {
    Map<String, Object> trustedContext = new HashMap<>();
    trustedContext.put("runId", context.getRunId());
    trustedContext.put("tenantId", context.getTenantId());
    trustedContext.put("residencyRegion", context.getResidencyRegion().name());
    ToolContext toolContext = new ToolContext(trustedContext);

    return regionalChatClientRouter.route(context)
            .prompt()
            .user(userMessage)
            .tools(orderQueryTools)
            .toolContext(toolContext)
            .call()
            .content();
}
```

`ToolContext` 不作为工具参数发送给模型，但会在应用实际执行工具时提供给工具。具体构造器和调用方法可能随 Spring AI 版本演进，请以项目锁定版本的官方文档为准。

### 4. 别漏掉记忆、检查点与遥测

模型和工具路由正确，只完成了一半。生产实现至少还要维护一张数据流清单：

| 环节 | 必须核对的内容 |
| --- | --- |
| Chat Memory | 存储实例、备份、缓存与检索是否在允许区域 |
| 检查点 | Run 状态、工具结果副本和恢复节点是否同区域 |
| 向量库 | 原文、切片、Embedding 及索引备份的位置 |
| 对象存储 | 报表、图片和大结果制品的桶区域 |
| 日志与 Trace | Exporter 目标、采样内容和保留策略 |
| 评测数据 | 线上轨迹是否被复制到集中评测平台 |

不要把完整 Prompt 和工具结果当成普通调试字段。审计通常只需记录 `runId`、租户、所选区域、端点标识、工具区域、策略版本和拒绝原因；正文是否记录应按数据分类另行决定。

## 六、常见坑

### 1. 让模型生成 region

模型输出属于不可信业务建议。即使 JSON Schema 校验通过，也不能把它升级为安全上下文。

### 2. 只路由第一次模型调用

工具结果会进入后续模型调用。每一轮模型请求都必须沿用同一个 Run 区域，不能重新使用全局默认客户端。

### 3. 故障时静默跨区

“优先 EU，失败后使用默认端点”看似提高可用性，实际可能破坏驻留约束。未获得明确策略授权时应失败关闭。

### 4. 把加密等同于驻留

加密可以降低内容泄露风险，但不会改变数据实际被处理或存储的位置。

### 5. 只看云资源名称

一个资源名带 `eu` 不足以证明完整数据流。还要核对供应商条款、备份、子处理者、遥测出口和账号级配置。相关能力可能变化，不能凭旧文章或套餐名称下结论。

### 6. 区域与权限混为一谈

同区域不代表有权访问。同一 EU 区域中的两个租户仍必须做租户隔离、对象授权和最小字段披露。

## 七、实践建议

上线前可以按以下顺序检查：

1. 列出 Prompt、工具参数、工具结果、记忆、检查点、制品、日志和评测数据的完整流向。
2. 由服务端租户配置确定区域，并在 Run 创建时固化。
3. 为每个允许区域显式配置模型、工具、数据库、存储和遥测目标。
4. 工具执行时通过可信上下文再次核对租户与区域。
5. 删除所有未经审批的跨区默认值与自动 fallback。
6. 记录路由决策元数据，用测试验证每一步都没有越界。
7. 定期重新核验模型供应商、云服务与可观测平台的最新官方配置和条款。

测试时不要只断言最终答案。还应捕获模型端点、工具数据源、记忆库和 Trace Exporter 的实际目标，验证它们都与 Run 区域一致。

## 八、总结

AI Agent 的数据驻留不是“把应用部署到某个区域”这么简单。模型、工具、工具结果回传、记忆、检查点、对象存储和遥测共同组成真实数据流。

可靠的实现应做到：区域来自服务端权威配置，在 Run 创建时一次绑定；模型按区域选择 `ChatClient`；工具通过 `ToolContext` 接收可信区域并二次校验；状态存储和遥测沿用同一约束；目标区域不可用时默认失败关闭，而不是静默跨区。

最后再次强调：这些做法提供工程控制与审计证据，不自动等于满足任何特定法规。

## 参考资料

- [Spring AI Chat Client API：Working with Multiple Chat Models](https://docs.spring.io/spring-ai/reference/api/chatclient.html#_working_with_multiple_chat_models)
- [Spring AI Tool Calling：Tool Context](https://docs.spring.io/spring-ai/reference/api/tools.html#_tool_context)
- [Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [OWASP Securing Agentic Applications Guide 1.0](https://genai.owasp.org/resource/securing-agentic-applications-guide-1-0/)
- [EUR-Lex：Regulation (EU) 2016/679，Article 44–46](https://eur-lex.europa.eu/eli/reg/2016/679/oj)
