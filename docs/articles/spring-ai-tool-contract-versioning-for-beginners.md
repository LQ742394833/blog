---
title: Spring AI 工具契约版本治理入门：参数改名时，别让旧任务调用新接口
description: 从工具名、JSON Schema、业务语义和兼容窗口出发，讲清 Spring AI Tool Calling 如何安全演进与灰度发布。
date: 2026-08-14
tags:
  - Spring AI
  - Tool Calling
  - AI Agent
  - JSON Schema
  - 版本治理
category: 工具调用与执行边界
domain: tool-calling-execution
level: L3-进阶
articleType: deep-dive
---

# Spring AI 工具契约版本治理入门：参数改名时，别让旧任务调用新接口

给普通 Java 方法改参数，编译器通常会指出调用方哪里需要修改；给 Agent 工具改参数却不同：调用方是模型，参数来自运行时生成的 JSON，旧任务还可能保存着旧计划。一次看似普通的字段改名，可能在灰度发布期间变成大量工具调用失败。

本文以“创建售后工单”工具为例，介绍如何把工具名、输入 Schema、返回结果和业务语义当成一个需要版本治理的契约。示例使用 Spring AI 的 `@Tool`，但版本路由、兼容窗口和运行绑定属于应用层设计，不是 Spring AI 自动提供的发布系统。

## 一、背景与问题：工具调用没有 Java 编译器替你兜底

假设第一版工具接收订单号和问题描述：

```java
@Tool(description = "为指定订单创建售后工单")
public TicketResult createAfterSalesTicket(String orderNo, String description) {
    // 省略业务实现
}
```

后来团队把 `description` 改成 `problemDescription`，并增加必填的 `problemType`。Java 代码可以正常编译，单元测试也可能通过，但线上仍存在四类旧调用方：

1. 已经生成计划、尚未执行工具的长任务。
2. 灰度期间仍在运行旧代码的应用实例。
3. 缓存了旧工具定义或旧提示词的会话。
4. 通过 MCP 或其他网关转发工具定义的外部客户端。

Spring AI 官方文档将工具调用描述为一个循环：应用把工具定义提供给模型，模型返回工具名和参数，应用执行工具，再把结果交回模型。模型生成的参数并不受 Java 编译器静态检查，因此契约变更必须在运行时显式治理。

## 二、核心概念：什么才是完整的工具契约

工具契约不只是方法参数。至少应包含以下四层：

| 契约部分 | 示例 | 变更风险 |
| --- | --- | --- |
| 工具标识 | `create_after_sales_ticket_v1` | 改名后旧计划找不到工具 |
| 输入契约 | 字段、类型、必填项、枚举 | 模型生成的旧 JSON 无法绑定 |
| 输出契约 | 状态、工单号、错误码 | 后续规划误读结果 |
| 业务语义 | “创建一张工单” | 同名工具行为变化导致重复或越权 |

JSON Schema 可以描述对象属性、必填字段和校验约束。它能告诉模型与执行器“数据长什么样”，但不能完整表达订单归属、幂等、权限、状态流转等业务规则。这些约束仍要由后端确定性执行。

### 兼容变更与破坏性变更

可以先用一个简单判断：旧调用按照原有含义发送后，新实现是否仍能得到等价结果？

| 变更 | 通常判断 | 说明 |
| --- | --- | --- |
| 改进工具描述，不改变语义 | 兼容 | 仍需回归模型选用行为 |
| 返回结果新增可选字段 | 通常兼容 | 下游若拒绝未知字段则例外 |
| 输入新增必填字段 | 破坏性 | 旧计划无法提供 |
| 字段改名或类型变化 | 破坏性 | 旧 JSON 无法直接绑定 |
| 枚举删除成员 | 破坏性 | 旧任务可能仍持有该值 |
| 同名工具从“查询”改为“创建” | 严重破坏性 | Schema 相似也不能复用 |

Semantic Versioning 为公共 API 提供了主版本、次版本和补丁版本的通用语义。工具契约不必机械照搬其所有规则，但可以借用核心思想：不兼容变化必须获得新的主版本身份，而不是覆盖旧契约。

## 三、适用场景与不适用场景

### 适合建立版本治理

- Agent 任务可能跨分钟、小时甚至跨版本继续执行。
- 多个应用实例采用滚动或灰度发布。
- 工具有写入、副作用、审批或资金影响。
- 工具通过 MCP、插件市场或跨团队平台提供给多个客户端。
- 团队需要回放历史轨迹、复现旧任务或审计当时使用的能力。

### 不必过度建设

- 工具只在单实例开发环境临时使用，没有持久化任务和外部消费者。
- 只是修正文案错别字，且已验证不会改变模型的工具选择语义。
- 内部纯查询工具可以停机升级，所有旧会话也能明确失效。

版本治理不是要求永久保留所有旧版本。它的目标是让破坏性变化可识别、可灰度、可回滚，并在旧任务退出后有计划地下线。

## 四、先为每次 Agent 运行绑定契约版本

不要让一个运行中的任务在每一轮都读取“当前最新工具”。如果部署过程中工具集合发生变化，同一个任务前半程可能使用 V1，后半程却突然看到 V2。

建议在运行创建时保存工具集快照标识：

```java
/**
 * Agent 运行记录。
 *
 * <p>用于固定一次运行使用的工具契约集合，核心协作对象为运行调度器与工具注册表。</p>
 */
public class AgentRun {

    /** 运行唯一标识。 */
    private String runId;

    /** 本次运行绑定的不可变工具集版本。 */
    private String toolSetVersion;

    /** 当前运行状态。 */
    private AgentRunStatus status;
}
```

运行时的主线应保持稳定：

```text
创建任务
  -> 解析当前已发布工具集版本
  -> 写入 AgentRun.toolSetVersion
  -> 后续每轮只加载该版本工具
  -> 任务结束后解除运行引用
```

`toolSetVersion` 不应由模型生成，也不能因为服务重启自动刷新。它是编排器保存的发布事实。

## 五、破坏性变更采用并行版本，不要原地覆盖

下面把 V1 与 V2 注册成两个不同工具。V2 增加明确的问题类型，并将描述字段改名：

```java
/**
 * 售后工单工具。
 *
 * <p>负责向 Agent 暴露受版本控制的工单创建能力，核心协作对象为售后工单服务。</p>
 */
@Component
public class AfterSalesTools {

    private final AfterSalesTicketService ticketService;

    public AfterSalesTools(AfterSalesTicketService ticketService) {
        this.ticketService = ticketService;
    }

    /**
     * 按 V1 契约创建售后工单，仅供兼容窗口内的旧运行使用。
     *
     * @param orderNo 订单编号
     * @param description 用户问题描述
     * @return 已创建工单的稳定结果
     */
    @Tool(name = "create_after_sales_ticket_v1", description = "按旧契约为订单创建售后工单")
    public TicketResult createTicketV1(String orderNo, String description) {
        // MAIN：V1 的缺失字段由确定性的旧契约映射规则处理，不交给模型猜测。
        return ticketService.create(orderNo, ProblemType.OTHER, description);
    }

    /**
     * 按 V2 契约创建售后工单，要求调用方明确问题类型。
     *
     * @param request V2 工单创建请求
     * @return 已创建工单的稳定结果
     */
    @Tool(name = "create_after_sales_ticket_v2", description = "为订单创建售后工单，必须明确问题类型和问题描述")
    public TicketResult createTicketV2(CreateTicketV2Request request) {
        return ticketService.create(
                request.orderNo(),
                request.problemType(),
                request.problemDescription());
    }
}
```

V2 请求对象显式声明字段与长度。实际项目中的文本长度必须以数据库字段长度为准，不能照抄示例数字：

```java
/**
 * V2 售后工单创建请求。
 *
 * @param orderNo 订单编号
 * @param problemType 问题类型
 * @param problemDescription 问题描述，长度上限应与数据库字段保持一致
 */
public record CreateTicketV2Request(
        @NotBlank(message = "订单编号不能为空") String orderNo,
        @NotNull(message = "请选择问题类型") ProblemType problemType,
        @NotBlank(message = "问题描述不能为空")
        @Size(max = 1000, message = "问题描述不能超过1000个字符") String problemDescription) {
}
```

这里保留 V1 的前提是业务上存在唯一、可信的映射规则：旧描述统一归入 `OTHER`。如果新增字段无法确定，例如必须由用户选择退款原因，就不能伪造默认值；旧任务应暂停并重新向用户收集信息。

## 六、按工具集版本暴露工具，而不是把 V1、V2 全交给模型

若模型同时看到两个语义接近的工具，它可能选错版本。应用应根据 `AgentRun.toolSetVersion` 只提供该运行允许的工具集合。

```java
/**
 * 根据运行绑定版本选择工具回调。
 *
 * @param agentRun 当前 Agent 运行
 * @return 该运行唯一允许使用的工具回调集合
 */
public List<ToolCallback> selectToolCallbacks(AgentRun agentRun) {
    // MAIN：工具版本由服务端运行记录决定，不允许模型在 V1 与 V2 之间自行切换。
    if ("after-sales-2026-08-v1".equals(agentRun.getToolSetVersion())) {
        return List.of(createTicketV1ToolCallback);
    }
    if ("after-sales-2026-08-v2".equals(agentRun.getToolSetVersion())) {
        return List.of(createTicketV2ToolCallback);
    }
    throw new IllegalStateException("未注册的工具集版本：" + agentRun.getToolSetVersion());
}
```

示例故意让未知版本立即失败，没有回退到“最新版本”。静默回退会掩盖部署或数据错误，并让历史任务在未知契约上继续执行。

在 Spring AI 中，可以通过方法工具、`ToolCallback` 或工具提供者向 `ChatClient` 提供工具。无论采用哪种注册方式，版本选择都应发生在模型调用之前。

## 七、发布流程：双版本、灰度、排空、下线

一套可落地的发布顺序如下：

1. 注册 V2，同时继续保留 V1 执行能力。
2. 为 V2 建立契约测试和典型模型轨迹评测。
3. 只让一小部分新任务绑定 V2，旧任务继续使用 V1。
4. 观察参数绑定失败率、业务拒绝率、工具选择率和任务完成率。
5. 将全部新任务切换到 V2，停止创建新的 V1 运行。
6. 等待 V1 运行排空，或按业务规则迁移、终止剩余任务。
7. 确认没有运行引用、没有外部消费者后，再删除 V1。

发布状态可以由配置中心或数据库维护，但一次任务最终选择了哪个版本，必须写入运行记录。只保留“当前发布版本”无法解释历史调用。

### 不要只按时间删除旧版本

“V2 发布七天后删除 V1”不是充分条件。下线至少应同时满足：

- 新任务不再绑定 V1。
- V1 活跃运行数为零，或剩余任务已有明确处置。
- 外部客户端已经完成迁移。
- 历史回放不再依赖在线执行 V1，或已保留可复现制品。
- V2 回滚方案已经验证。

## 八、契约测试：别只测试 Java 方法能不能调用

至少建立三层测试：

| 测试层 | 验证内容 | 失败时说明 |
| --- | --- | --- |
| Schema 快照测试 | 工具名、字段、必填项、枚举是否意外变化 | 代码改动影响了公开契约 |
| 执行契约测试 | 合法 JSON 能否绑定并得到稳定结果 | Schema 与实现不一致 |
| 模型轨迹评测 | 典型用户请求是否选对工具并填对参数 | 描述或模型行为发生漂移 |

Schema 快照不能替代业务测试，但能把无意的字段改名变成显式审查项。对于写工具，还要验证同一幂等键在 V1 与 V2 之间是否保持同一业务操作身份，避免升级过程中重复创建工单。

建议持续统计：

- 每个工具版本的调用量与成功率。
- JSON 绑定失败、Schema 校验失败和业务拒绝的分布。
- 模型请求不存在工具名的次数。
- 活跃运行按 `toolSetVersion` 的数量。
- V1 排空速度与最长运行年龄。

## 九、MCP 场景下还要关注工具列表变化通知

MCP 工具规范同样使用工具名称、描述、`inputSchema`，并允许服务端在能力协商后通知客户端工具列表发生变化。这有助于客户端重新获取列表，但“收到列表变化”不等于正在运行的任务可以无条件切换版本。

跨系统提供工具时，应把以下内容写进发布约定：

1. 工具名是否包含主版本标识。
2. 旧版本保留多长时间，以及下线信号如何发布。
3. 客户端何时刷新工具列表。
4. 已开始运行的任务是固定旧版本还是允许显式迁移。
5. 服务端如何拒绝已经下线的版本，并返回可识别错误。

不要依赖工具描述中的一句“请使用新版”完成迁移。描述是给模型的提示，不是强制路由规则。

## 十、常见坑

### 1. 只改 Java 方法名，以为工具名不会受影响

工具名可能由方法名推导。重构前应检查最终暴露的工具定义，并对名称建立快照测试；稳定公共工具最好显式声明名称。

### 2. 新增必填字段，却继续沿用原工具名

旧计划会立刻失败。破坏性输入变化应创建新版本，或者先发布可选字段、完成迁移后再收紧，但后者必须符合真实业务语义。

### 3. 同时把 V1 和 V2 暴露给模型

两个描述相似的工具会增加选择歧义。版本路由应由编排器根据运行绑定结果完成。

### 4. 用默认值伪装兼容

只有存在明确业务映射时才能转换。退款原因、审批意见、收款账户等信息缺失时，应补充采集或停止执行，不能让模型或后端随意猜测。

### 5. 只版本化输入，不版本化输出和语义

下游步骤依赖工具结果。字段含义改变、状态码重用或副作用扩大，同样属于契约变化。

### 6. 删除 V1 前只看代码流量

持久化队列、暂停任务和外部 MCP 客户端可能仍引用 V1。下线判断应基于运行引用和消费者清单，而不只是最近几分钟请求量。

### 7. 未知版本自动回退到最新版

这会把数据错误变成不可追踪的行为漂移。未知版本应明确失败并告警。

## 十一、实践建议

1. 为有副作用或长任务使用的工具显式声明稳定名称。
2. 把工具名、输入、输出和业务语义一起纳入契约审查。
3. 破坏性变化创建新主版本，并在兼容窗口内并行运行。
4. 创建任务时绑定不可变工具集版本，运行中不自动追随最新版。
5. 只向模型暴露当前运行对应的版本，减少工具选择歧义。
6. 对 Schema 建立快照测试，对典型请求建立轨迹评测。
7. 依据活跃运行和外部消费者完成排空，不按固定日期盲目删除旧版。
8. 对无法可靠映射的新增字段立即要求补充信息，不填默认值掩盖缺失。

## 十二、总结

Agent 工具是运行时 API。它没有编译器替模型发现字段改名，也不会自动照顾已经持有旧计划的长任务。

可靠的演进方式是：将工具名、Schema、输出和业务语义视为完整契约；破坏性变化使用并行版本；在任务创建时绑定工具集；由编排器确定性路由；经过灰度、观测和排空后再下线旧版。

Spring AI 提供工具定义与执行机制，JSON Schema 提供结构化描述，但版本发布、兼容映射、运行绑定和下线门禁仍是应用团队需要建设的工程能力。

## 参考资料

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [JSON Schema Draft 2020-12：Core Specification](https://json-schema.org/draft/2020-12/json-schema-core.html)
- [JSON Schema Draft 2020-12：Validation Specification](https://json-schema.org/draft/2020-12/json-schema-validation.html)
- [Semantic Versioning 2.0.0](https://semver.org/)
- [Model Context Protocol 2025-06-18：Tools](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)
