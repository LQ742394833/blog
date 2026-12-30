---
title: AI Agent 工具风险分级入门：别让并行、重试和审批规则散落在 Prompt 中
description: 面向 Java 与 Spring Boot 开发者，讲清如何为 Agent 工具建立权威风险分级，并统一控制并行、重试、审批、审计与隔离。
date: 2026-10-30
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - MCP
category: 工具调用与执行边界
domain: tool-calling-execution
level: L3-进阶
articleType: deep-dive
---

# AI Agent 工具风险分级入门：别让并行、重试和审批规则散落在 Prompt 中

同一个 Agent 既能查询订单，也能退款、发邮件、执行脚本。若所有工具都共用一套并行、重试和审批规则，系统迟早会在异常路径上出问题。

可靠的边界是：**模型只提出工具调用，应用根据本地审核过的工具策略决定能否执行、如何执行。** MCP 注解和工具描述可以提供风险线索，但不能代替权限与执行策略。

本文以“售后 Agent 查询订单并申请退款”为例，介绍 Java / Spring Boot 项目如何建立工具风险分级，并把规则落实到 Spring AI 的工具执行边界。

## 一、背景：一句 Prompt 不是安全策略

不少 Agent 会在系统提示词中写：

```text
查询工具可以并行调用。
退款工具必须先得到用户确认，失败后不要重复执行。
```

这段文字有助于模型规划，却无法强制保证：

- 模型一定不会把退款与其他写操作并行执行；
- 超时后任务消费者不会自动重试；
- 另一名 Agent 不会绕过同一条提示词直接调用工具；
- 所谓“用户确认”确实来自审批系统，且仍在有效期内；
- 新接入的远程 MCP 工具不会用错误注解把自己伪装成低风险工具。

Prompt 是概率性的行为指导，权限、并发和重试则必须是确定性的应用规则。

## 二、小白先分清三层信息

| 层次 | 典型内容 | 能否作为执行依据 |
| --- | --- | --- |
| 模型可见定义 | 工具名称、描述、输入 JSON Schema | 只能帮助模型选择工具和生成参数 |
| 协议风险提示 | MCP 的只读、破坏性、幂等、开放世界提示 | 只能作为线索，来源不可信时不能直接采信 |
| 应用权威策略 | 风险级别、审批、重试、并行、审计、隔离规则 | 可以，由服务端审核并强制执行 |

Spring AI 的 `ToolDefinition` 负责向模型描述工具，`ToolCallback` 负责把定义连接到执行入口，`ToolContext` 可以把租户、用户和审批信息等非模型数据交给工具。

这些抽象不会自动完成业务授权、审批防重放、资源互斥和安全审计。它们提供了工具调用机制，治理规则仍由应用负责。

## 三、MCP 四类注解到底表达什么

MCP 2025-06-18 版工具规范定义了四类常见提示：

| 注解 | 含义 | 未声明时的保守理解 |
| --- | --- | --- |
| `readOnlyHint` | 工具是否不修改环境 | 可能写入 |
| `destructiveHint` | 写操作是否可能产生破坏性更新 | 可能破坏 |
| `idempotentHint` | 相同参数重复调用是否不会增加环境影响 | 不可假定幂等 |
| `openWorldHint` | 是否可能与开放外部世界交互 | 可能访问外部世界 |

规范明确说明这些属性只是提示。除非工具服务器可信，否则客户端不能根据自报注解作出安全决策。

即使服务器可信，也不能把四个布尔值直接等同于业务风险：

- 只读工资、病历或密钥仍然是高风险操作；
- 发送邮件属于追加式写入，但影响可能不可撤回；
- 幂等工具仍可能计费，也可能在超时后处于“结果未知”；
- 网页搜索会接触开放世界，结果可能携带间接提示注入内容。

因此，MCP 注解适合做风险发现和界面提示，不适合直接提升权限。

## 四、适用场景与不适用场景

### 适用场景

- 同时接入本地 Tool Calling 与多个远程 MCP Server；
- 工具包含数据库写入、退款、发信、文件系统或云资源操作；
- Agent 支持并行调用、自动重试、异步恢复或多 Agent 协作；
- 系统存在多租户、敏感数据、人工审批或审计要求；
- 需要稳定回答“这个工具为什么被允许执行”。

### 不适合过度设计的场景

- 所有工具都是无外部状态的本地纯函数；
- 一次性原型只处理公开数据，不产生副作用；
- 没有并行、重试、跨服务和长期凭据。

简单场景可以减少策略字段，但仍应保留工具白名单和参数校验，不能根据模型返回的函数名直接反射执行。

## 五、先建立一张可执行的风险矩阵

下面是一套工程基线，不是 MCP 或 Spring AI 的官方统一分级：

| 等级 | 典型工具 | 并行 | 自动重试 | 审批与隔离 |
| --- | --- | --- | --- | --- |
| `R0` 纯计算 | 格式转换、无状态计算 | 允许 | 有限重试 | 无需审批，进程内执行 |
| `R1` 受限读取 | 当前租户的普通业务查询 | 按资源允许 | 仅瞬时错误 | 只读凭据、记录查询范围 |
| `R2` 敏感读取或开放世界 | 病历查询、网页搜索、第三方 API | 按配额控制 | 谨慎 | 数据域审计、出站白名单、结果净化 |
| `R3` 可恢复写入 | 创建草稿、可撤销变更 | 按资源串行 | 有幂等键才允许 | 条件审批、降权凭据、补偿机制 |
| `R4` 高影响写入 | 退款、发布、删除、发信、权限变更 | 禁止并行 | 默认禁止 | 强制审批、短时凭据、完整审计 |
| `R5` 系统控制 | Shell、任意代码、广泛文件写入 | 禁止 | 禁止 | 每次审批或禁用，强沙箱隔离 |

风险不能只看读写。至少还要考虑数据机密性、影响范围、是否可撤销、是否访问外部世界、工具持有什么权限，以及失败后能否确认结果。

## 六、用本地注册表保存权威策略

策略键不能只有工具名。不同 MCP Server 可能存在同名工具，工具定义升级后风险也可能变化。建议把来源、服务端、工具名和版本摘要一起作为身份。

```java
/**
 * 工具的稳定身份，用于区分不同来源和版本的同名工具。
 */
public record ToolIdentity(
        String sourceType,
        String serverId,
        String toolName,
        String definitionDigest) {
}

/**
 * 应用审核后的工具执行策略。
 *
 * <p>该对象是执行侧权威规则，远端工具注解不能直接覆盖它。</p>
 */
public record ToolPolicy(
        ToolRiskLevel riskLevel,
        boolean parallelAllowed,
        RetryMode retryMode,
        ApprovalMode approvalMode,
        AuditLevel auditLevel,
        IsolationLevel isolationLevel) {
}

/**
 * 工具策略注册表，负责提供审核后的权威策略。
 */
public interface ToolPolicyRegistry {

    /**
     * 获取指定工具的必需执行策略。
     *
     * @param toolIdentity 可信来源解析出的工具身份
     * @return 已审核的工具策略
     * @throws IllegalArgumentException 工具未登记或版本不匹配时抛出
     */
    ToolPolicy getRequiredPolicy(ToolIdentity toolIdentity);
}
```

这里故意不返回宽松默认值。未登记工具意味着系统尚未理解它的风险，应尽早拒绝，而不是为了让流程继续执行就按低风险工具处理。

## 七、在 Spring AI 工具执行边界强制策略

Spring AI 的工具描述会发给模型，模型返回工具名与参数后，应用再查找并执行对应 `ToolCallback`。策略应在工具暴露前和真实执行前各检查一次：

```text
构造模型请求
  -> 按用户与场景筛选可见工具
  -> 模型提出工具调用
  -> 解析可信工具身份
  -> 读取本地权威策略
  -> 校验身份、参数、资源和审批
  -> 获取并发许可与短时凭据
  -> 执行 ToolCallback
  -> 按策略决定是否重试
  -> 记录审计结果
```

下面用简化代码表达执行次序。示例中的策略类型和服务均为业务代码，不是 Spring AI 内置 API：

```java
import org.springframework.ai.tool.ToolCallback;
import org.springframework.ai.tool.ToolContext;

/**
 * 统一执行工具策略，确保所有模型调用经过同一套确定性门禁。
 */
public final class PolicyEnforcedToolExecutor {

    private final ToolPolicyRegistry policyRegistry;
    private final ToolAuthorizationService authorizationService;
    private final ToolApprovalService approvalService;
    private final ToolAuditService auditService;

    public PolicyEnforcedToolExecutor(
            ToolPolicyRegistry policyRegistry,
            ToolAuthorizationService authorizationService,
            ToolApprovalService approvalService,
            ToolAuditService auditService) {
        this.policyRegistry = policyRegistry;
        this.authorizationService = authorizationService;
        this.approvalService = approvalService;
        this.auditService = auditService;
    }

    /**
     * 按权威策略执行一次工具调用。
     *
     * @param identity 可信工具身份
     * @param callback Spring AI 工具回调
     * @param toolInput 模型生成并经过 Schema 解析的工具参数
     * @param toolContext 服务端注入的可信执行上下文
     * @return 工具执行结果
     */
    public String execute(
            ToolIdentity identity,
            ToolCallback callback,
            String toolInput,
            ToolContext toolContext) {
        ToolPolicy policy = policyRegistry.getRequiredPolicy(identity);

        // MAIN：身份、租户和资源权限必须从可信上下文校验，不能接受模型自报。
        authorizationService.checkRequired(identity, toolInput, toolContext);

        // MAIN：审批必须绑定工具身份和关键参数摘要，防止审批后替换执行内容。
        approvalService.checkRequired(policy, identity, toolInput, toolContext);

        auditService.recordDecision(identity, policy, toolInput, toolContext);
        return callback.call(toolInput, toolContext);
    }
}
```

生产实现还要在执行器外围接入资源锁、并发舱壁、短时凭据、超时、结果状态和重试预算。不要把这些职责拆成只调用一次、没有业务语义的零散辅助方法；它们应形成明确的执行策略边界。

## 八、远端注解与本地策略冲突时怎么处理

推荐采用“只能自动收紧，不能自动放宽”的合并规则：

| 远端信号 | 应用处理 |
| --- | --- |
| 没有注解 | 使用保守画像，仍以本地策略为准 |
| 声明可能写入或破坏 | 临时提高限制并触发复核 |
| 未声明幂等 | 不因网络失败自动重试 |
| 声明访问开放世界 | 启用出站控制、数据外传检查和结果净化 |
| 远端比本地更宽松 | 不放宽，记录策略漂移告警 |
| 远端比本地更严格 | 先执行更严格规则，再重新审核 |

例如，本地把某工具审核为 `R1` 只读查询，但升级后的 MCP 定义声明 `readOnlyHint=false`。系统不应继续按 `R1` 静默运行，也不应自动永久修改策略；应先拒绝或提升限制，并要求人工复核工具版本。

## 九、并行、重试和审批的具体边界

### 1. 并行不只看工具，还要看资源

两个查询工具通常可以并行，但若它们共享昂贵的下游配额，仍需限流。两个写工具即使各自允许并发，操作同一订单时也可能发生状态竞争。

因此，并发许可至少应包含资源键，例如 `tenantId + orderId`。关闭模型侧并行调用只能限制一次模型响应，不能阻止多 Agent、消息重投和多实例消费者并发执行。

### 2. 幂等提示不等于可以盲目重试

自动重试至少要同时满足：

1. 本地策略允许重试；
2. 错误属于明确的瞬时故障；
3. 写操作具备稳定业务幂等键，或能证明上一次没有执行；
4. 审批仍然有效；
5. 没有超过次数、时间和成本预算。

连接超时经常表示“结果未知”，不是“执行失败”。退款请求可能已经成功，只是响应没有到达。此时应先按幂等键查询结果，而不是直接再次退款。

### 3. 审批必须是可验证状态

对话里出现“用户同意了”不能替代审批记录。审批至少应绑定：

- 工具身份和版本；
- 关键参数摘要；
- 资源范围与租户；
- 审批人、有效期和使用次数；
- 对应的 Agent 运行和工具调用。

参数、工具版本或资源范围变化后，应重新审批。

## 十、常见坑

### 1. 把 `readOnlyHint=true` 当成安全证明

只读工具也可能越权批量读取敏感数据。读取权限和数据范围必须由业务服务校验。

### 2. 把工具描述当访问控制

“仅管理员可用”写进描述，只会影响模型选择，不会阻止普通用户调用执行端。

### 3. 默认暴露全部工具

Spring AI 文档提醒，默认工具会对共享客户端的每次请求可用。风险工具应按请求添加，并保持工具解析范围最小化。

### 4. 信任任意 MCP Server 的自报注解

规范明确要求把不可信服务器的工具注解视为不可信信息。接入新服务器时应先登记、审核和固定版本。

### 5. 只在模型请求层禁止并行

执行端仍可能被其他 Agent、队列消费者或恢复任务同时调用，必须保留资源级互斥和配额控制。

### 6. 把 `ToolContext` 当成安全框架

`ToolContext` 负责传递非模型数据，不负责证明身份、校验审批和实施授权。上下文内容必须来自可信服务端流程。

### 7. 审计日志保存完整敏感参数

审计需要可追溯，不等于复制全部隐私数据。应记录资源引用、字段级脱敏摘要或哈希，并限制审计系统访问权限。

## 十一、实践建议

1. 先盘点所有工具，记录来源、版本、数据范围、凭据和副作用。
2. 从 `R0` 到 `R5` 建立适合本业务的风险矩阵，并接受代码审查。
3. 用稳定工具身份查询本地策略；未登记或版本漂移时直接拒绝。
4. 按请求最小化模型可见工具，高风险工具不要配置为全局默认工具。
5. 在统一执行边界校验身份、参数、资源、审批、并发和重试资格。
6. 远端注解只允许触发收紧和告警，不允许自动提升权限。
7. 为 `R3` 以上工具准备幂等键、结果查询、人工接管与审计记录。
8. 为 `R4`、`R5` 使用短时凭据和隔离执行环境，并限制网络与文件系统。
9. 用测试覆盖未登记工具、策略漂移、审批过期、同资源并发和超时结果未知。

## 十二、总结

工具风险分级解决的不是“如何让模型更听话”，而是“当模型不可靠、任务会重试、工具来自多个来源时，应用如何守住执行边界”。

可以记住四条主线：

- 工具描述和 MCP 注解是提示，不是授权；
- 本地 `ToolPolicyRegistry` 才是并行、重试、审批和隔离的权威来源；
- 模型提出调用，服务端在真实执行前重新校验；
- 远端信号可以让策略更严格，但不能自动放宽权限。

这样，即使模型、编排方式或 MCP 工具不断变化，关键业务规则仍然由可测试、可审计的 Java 代码掌握。

## 参考资料

- [Model Context Protocol：Tools 规范（2025-06-18）](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)
- [Model Context Protocol：ToolAnnotations Schema（2025-06-18）](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2025-06-18/schema.mdx)
- [Spring AI 官方文档：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI API：ToolCallback](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/tool/ToolCallback.html)
- [OpenAI API 官方文档：Function Calling](https://developers.openai.com/api/docs/guides/function-calling)
- [OpenAI API 官方文档：Programmatic Tool Calling](https://developers.openai.com/api/docs/guides/tools-programmatic-tool-calling)
- [OWASP：Securing Agentic Applications Guide 1.0](https://genai.owasp.org/download/49059/)

> 资料核对时间：2026-10-30。MCP、Spring AI 和模型工具调用接口仍在持续演进，落地时应以项目实际依赖版本和对应官方文档为准。
