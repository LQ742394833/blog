---
title: AI Agent 工具凭据隔离入门：别把 API Key 交给模型保管
description: 面向 Java 与 Spring Boot 开发者，讲清 Agent 调用外部工具时如何隔离 API Key、访问令牌和数据库口令，并用 Spring AI ToolContext 与受控凭据解析避免密钥进入模型上下文。
date: 2026-10-31
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - 安全
category: 安全、权限与合规治理
domain: security-governance
level: L3-进阶
articleType: deep-dive
---

# AI Agent 工具凭据隔离入门：别把 API Key 交给模型保管

Agent 要查询工单、发送邮件或调用支付接口，通常需要访问令牌。初学者很容易把问题理解成：**怎样把令牌告诉模型，让模型调用接口？**

方向恰好反了。

模型只需要决定“调用哪个工具、提供哪些业务参数”，凭据应由应用在工具执行边界内部取得。否则，一段提示注入、一次调试日志或一条工具错误消息，就可能把原本只属于服务端的秘密带进模型上下文。

本文以“按租户查询工单”为场景，讲清 Java / Spring Boot Agent 的凭据隔离边界。

## 一、问题是怎样产生的

下面两种实现看似省事，实际都在扩大凭据暴露面：

```java
// 错误示例：密钥进入 Prompt，模型和会话历史都可能看到它
String prompt = "请使用令牌 " + apiToken + " 查询工单 " + ticketId;

// 错误示例：密钥成为模型可生成的工具参数
@Tool(description = "查询工单")
public Ticket queryTicket(String ticketId, String apiToken) {
    return ticketClient.query(ticketId, apiToken);
}
```

这会形成至少四条泄漏路径：

1. Prompt、会话记忆或运行回放保存了密钥。
2. 工具参数被日志、Trace 或监控平台采集。
3. 模型在最终回答、错误恢复或后续工具调用中复述密钥。
4. 间接提示注入诱导 Agent 输出或转发密钥。

Spring AI 官方文档强调：模型提出工具调用，真正执行工具的是应用；模型不会直接获得工具背后的 API。这正是凭据隔离应利用的架构边界。

## 二、小白先理解三个概念

### 1. 业务参数

业务参数是模型完成任务必须提供的数据，例如工单编号、查询范围和目标邮箱。它们会出现在工具 JSON Schema 中，也可能进入模型上下文。

### 2. 可信执行上下文

租户 ID、登录用户 ID、请求 ID 等信息来自应用认证链路，不应让模型自行填写。Spring AI 的 `ToolContext` 可以把这类数据直接传给工具，不发送给模型。

### 3. 凭据

API Key、OAuth Access Token、数据库口令和私钥都属于凭据。凭据不仅不应成为业务参数，也不宜直接放进 `ToolContext`。更稳妥的链路是：

```text
模型可见：ticketId
        ↓
应用可信上下文：tenantId、userId
        ↓
凭据解析器：根据 tenantId 找到 credentialRef
        ↓
密钥服务：在执行瞬间返回短期凭据
        ↓
工具客户端：携带凭据调用下游
```

`ToolContext` 解决的是“数据不经过模型”，并不自动解决日志、内存转储、生命周期和最小权限问题。因此传递凭据引用或主体信息，通常比传递明文凭据更容易治理。

## 三、适用场景与不适用场景

### 适用场景

- Agent 需要调用 CRM、工单、邮件、支付或云平台 API。
- 多租户系统需要为不同租户选择不同凭据。
- 工具代表用户执行操作，需要短期委托令牌。
- 凭据必须轮换，且不能因为轮换而修改 Prompt 或工具 Schema。
- 需要证明模型、会话记忆和观测数据从未接触明文密钥。

### 不适用场景

- 工具只访问公开、无需认证的数据。
- 浏览器端必须由用户直接完成 OAuth 授权，后端不持有令牌；这时应采用标准授权流程，而不是把令牌转交给模型。
- 希望模型“判断某个 API Key 是否正确”；应由确定性代码验证，模型不应接触真实值。
- 下游只有长期共享管理员密钥，没有租户或用户级权限边界。凭据隔离能减少泄漏，却不能修复权限过大的根因。

## 四、工程落地：工具只接收业务参数

### 1. 工具请求对象不包含凭据

```java
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/**
 * 工单查询请求。
 *
 * <p>该对象会生成模型可见的工具输入结构，因此只能包含业务参数，
 * 禁止加入访问令牌、密钥引用和内部租户标识。</p>
 */
public class TicketQueryRequest {

    /** 工单编号，最大长度应与实际数据库或下游接口约束保持一致。 */
    @NotBlank(message = "工单编号不能为空")
    @Size(max = 64, message = "工单编号长度不能超过 64 个字符")
    private String ticketId;

    public String getTicketId() {
        return ticketId;
    }

    public void setTicketId(String ticketId) {
        this.ticketId = ticketId;
    }
}
```

这里的 `64` 只是示例约束。真实项目必须先核对下游接口或落库字段长度，不能照抄。

### 2. `ToolContext` 只传可信身份

```java
String answer = chatClient.prompt()
        .user("查询工单 T-20261031-001 的处理进度")
        .tools(ticketTools)
        .toolContext(Map.of(
                "tenantId", authenticatedTenantId,
                "userId", authenticatedUserId))
        .call()
        .content();
```

`tenantId` 和 `userId` 必须来自认证后的服务端上下文，不能从用户自然语言中提取后直接信任。模型可以表达“我要查哪个工单”，但不能决定“我属于哪个租户”。

### 3. 在工具内部解析凭据

```java
import org.springframework.ai.chat.model.ToolContext;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.stereotype.Component;

/**
 * 工单查询工具。
 *
 * <p>该工具在服务端可信边界内完成租户鉴权、凭据解析和下游调用，
 * 模型只能提供工单编号，无法接触或指定访问凭据。</p>
 */
@Component
public class TicketTools {

    private final CredentialProvider credentialProvider;
    private final TicketClient ticketClient;
    private final TicketPermissionService ticketPermissionService;

    public TicketTools(CredentialProvider credentialProvider,
                       TicketClient ticketClient,
                       TicketPermissionService ticketPermissionService) {
        this.credentialProvider = credentialProvider;
        this.ticketClient = ticketClient;
        this.ticketPermissionService = ticketPermissionService;
    }

    /**
     * 查询当前租户有权访问的工单。
     *
     * @param request 模型提供的工单查询参数
     * @param toolContext 应用注入的可信租户与用户上下文
     * @return 已过滤敏感字段的工单摘要
     */
    @Tool(description = "查询当前用户有权访问的工单状态与处理摘要")
    public TicketSummary queryTicket(TicketQueryRequest request, ToolContext toolContext) {
        String tenantId = (String) toolContext.getContext().get("tenantId");
        String userId = (String) toolContext.getContext().get("userId");

        // MAIN：权限校验基于可信身份和目标资源，不能依赖模型自行声明权限。
        ticketPermissionService.checkReadable(tenantId, userId, request.getTicketId());

        // MAIN：凭据仅在下游调用前解析，不写入工具参数、Prompt 或返回结果。
        AccessCredential credential = credentialProvider.getTicketApiCredential(tenantId);
        Ticket ticket = ticketClient.query(request.getTicketId(), credential);

        // MAIN：只返回模型完成回答所需字段，避免敏感数据回流模型。
        return new TicketSummary(ticket.getId(), ticket.getStatus(), ticket.getProgressSummary());
    }
}
```

`CredentialProvider` 应屏蔽凭据来源细节。开发环境可以绑定外部配置；生产环境更适合连接专用密钥服务，或换取短期、最小权限令牌。

```java
/**
 * 工具凭据提供器。
 *
 * <p>实现类负责从受控配置或密钥服务获取凭据，并承担租户隔离、轮换和有效期管理。</p>
 */
public interface CredentialProvider {

    /**
     * 获取指定租户访问工单系统所需的凭据。
     *
     * @param tenantId 已认证的租户标识
     * @return 仅供本次下游调用使用的访问凭据
     */
    AccessCredential getTicketApiCredential(String tenantId);
}
```

## 五、配置与密钥服务怎么选

| 方式 | 适合场景 | 主要边界 |
| --- | --- | --- |
| 外部环境变量 | 本地开发、小型单租户服务 | 进程级可见，轮换与审计能力有限 |
| 挂载 Secret / `configtree:` | 容器化部署、平台统一注入 | 需要控制文件权限和挂载范围 |
| Vault 或云密钥服务 | 多租户、强审计、频繁轮换 | 增加网络依赖，需要缓存与失效策略 |
| OAuth 短期令牌 | 代表用户或服务委托调用 | 必须正确校验受众、范围、过期时间 |

Spring Boot 支持外部化配置和 `configtree:`，也明确指出环境变量保存秘密存在缺点，并给出挂载 Secret 的配置树方式。它同时说明 Spring Boot 本身不提供属性加密；需要安全保存凭据时，可接入专门的密钥管理能力。

```yaml
spring:
  config:
    import: "configtree:/run/secrets/ticket-api/"
```

即使使用密钥服务，也不要让 Agent 自己选择任意 `secretName`。凭据引用应由服务端根据已认证租户和固定工具策略决定，否则模型可能从“看不到密钥”升级为“可以枚举任意密钥引用”。

## 六、MCP 场景还要多一道边界

本地工具与远程 MCP 工具的凭据责任不同：

- 调用 MCP 服务器的令牌，用于证明客户端可以访问该 MCP 服务器。
- MCP 服务器调用第三方 API 的令牌，用于访问真正的业务资源。

两种令牌不能因为“都是 Bearer Token”就混用。MCP 官方安全资料强调凭据隔离，并反对把客户端收到的令牌直接透传给上游 API。远程 MCP 服务器需要第三方授权时，应建立独立授权关系或令牌交换，而不是让模型把令牌塞进工具参数。

```json
{
  "ticketId": "T-20261031-001"
}
```

工具输入不应变成：

```json
{
  "ticketId": "T-20261031-001",
  "authorization": "Bearer ..."
}
```

## 七、日志、异常与可观测性同样会泄密

1. **禁止记录请求头。** HTTP 客户端日志不得输出 `Authorization`、Cookie 或签名参数。
2. **异常不要拼接凭据。** 下游 401 应转换为稳定错误码，不要把完整请求对象塞进异常消息。
3. **不要依赖 `toString()` 脱敏。** 凭据类型应避免生成包含真实值的 `toString()`。
4. **工具结果必须裁剪。** 下游响应中的刷新令牌、临时下载地址和内部调试信息不能原样返回模型。
5. **谨慎开启观测正文。** Spring AI 默认不导出工具参数和结果到 Span，原因正是数据敏感；确需开启时必须先做字段级白名单与脱敏。
6. **失败时立即暴露配置问题。** 凭据缺失、过期或租户映射不存在时应明确失败，不能静默改用共享管理员密钥。

## 八、常见坑

### 坑 1：密钥没进 Prompt，但进了工具参数

工具参数同样由模型生成并进入调用轨迹，本质上仍是模型可见数据。

### 坑 2：把完整凭据放进 `ToolContext`

它确实不会发送给模型，但仍可能被调试器、拦截器或内存转储看到。优先传身份与引用，在执行点解析短期凭据。

### 坑 3：所有租户共用一个管理员令牌

这会把一次 Agent 越权放大为全局数据泄漏。凭据权限应与租户、用户、工具动作和资源范围匹配。

### 坑 4：为了排错临时打印完整 HTTP 请求

生产事故中常见的泄漏往往不是模型主动输出，而是“临时”调试日志被长期保存。

### 坑 5：轮换后旧凭据继续被缓存

缓存必须受有效期和版本约束；下游明确返回凭据失效时，应让缓存失效并按既定策略重新获取，不能无限重试旧值。

### 坑 6：把脱敏当成授权

日志显示 `****` 只降低展示风险，不代表调用者有权访问资源。工具执行前仍要做主体、动作与资源校验。

## 九、实践建议

- [ ] 工具 Schema 中只包含模型完成任务必需的业务参数。
- [ ] 租户、用户和权限上下文来自服务端认证链路。
- [ ] 模型不能指定凭据值、凭据名称或任意密钥路径。
- [ ] 凭据在工具执行边界按需解析，权限与生命周期尽可能小。
- [ ] Prompt、会话记忆、运行回放和工具结果不保存凭据。
- [ ] HTTP 日志、异常、Trace 和指标不会采集认证头或密钥值。
- [ ] 凭据缺失或映射错误时明确失败，不降级到共享高权限账号。
- [ ] MCP 服务令牌与第三方业务 API 令牌相互隔离。
- [ ] 轮换、吊销和缓存失效都有可验证测试。

测试时不需要真实密钥。可以注入一个只记录“被请求过哪个租户”的假 `CredentialProvider`，断言模型可见工具结构中不存在 `token`、`secret`、`password`、`authorization` 等字段，并验证越权租户在凭据解析前就被拒绝。

## 十、总结

Agent 工具凭据隔离的核心不是“把密钥藏得更巧”，而是让模型从架构上没有接触密钥的必要：

1. 模型只生成业务参数。
2. 应用通过可信上下文确定主体和租户。
3. 工具在执行边界完成权限校验。
4. 凭据提供器按需解析短期、最小权限凭据。
5. 日志、异常、观测和工具结果继续执行数据最小化。

只要密钥进入 Prompt 或工具参数，后续再多脱敏规则都只是补救。正确的起点，是把模型当成不持有凭据的决策者，把应用当成唯一的执行与授权边界。

## 参考资料

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference：Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
- [Spring Boot Reference：Externalized Configuration](https://docs.spring.io/spring-boot/reference/features/external-config.html)
- [Model Context Protocol Blog：One Year of MCP](https://blog.modelcontextprotocol.io/posts/2025-11-25-first-mcp-anniversary/)
- [MCP PHP SDK：Authorization Security Considerations](https://php.sdk.modelcontextprotocol.io/run/authorization/)
- [OWASP Agentic AI：AIVSS Scoring System](https://aivss.owasp.org/)
