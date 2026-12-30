---
title: MCP 2026 无会话架构入门：Spring Boot 服务如何告别 initialize 与 Mcp-Session-Id
description: 面向 Java 开发者解释 MCP 2026-07-28 的无会话协议、每请求元数据、显式业务状态与两代客户端兼容迁移。
date: 2026-10-26
tags:
  - MCP
  - Spring Boot
  - Java
  - 架构设计
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L3-进阶
articleType: deep-dive
---

# MCP 2026 无会话架构入门：Spring Boot 服务如何告别 initialize 与 Mcp-Session-Id

MCP `2026-07-28` 规范不再把一次连接当成协议会话：它移除了 `initialize`、`notifications/initialized` 和 `Mcp-Session-Id`，改为让请求携带处理它所需的协议元数据。

这对 Spring Boot 开发者最直接的意义是：MCP 请求可以像普通无状态 HTTP 请求一样落到任意实例。但“协议无会话”不等于“业务无状态”，订单、审批、长任务和幂等记录仍然必须显式持久化。

> 版本提醒：本文讨论的是已经发布的 MCP `2026-07-28` 规范。截至 2026-10-26，官方 Java SDK 对现代协议的支持仍处于里程碑版本阶段，Spring AI 文档也仍包含旧式会话语义。文中的 Java 代码重点展示工程边界，不代表当前 Spring AI Starter 已稳定暴露全部新协议能力。

## 一、背景：为什么要移除协议会话

旧式 MCP 客户端通常先完成初始化：客户端与服务端交换协议版本、身份和能力，服务端再用 `Mcp-Session-Id` 识别后续请求。它很像 Java Web 开发里的 `HttpSession`：连接之后的请求隐式依赖一段已经建立的上下文。

这套模型能工作，却会给远程 MCP 服务带来几个工程问题：

1. 请求落到另一个实例时，新实例可能没有原会话上下文。
2. 负载均衡器往往需要粘性路由，或者服务端需要共享协议会话存储。
3. 实例发布、扩缩容和故障转移时，会话恢复变得复杂。
4. 网关只看到一个 MCP 端点，不容易在不解析请求体的情况下识别具体操作。

现代协议的思路更接近 REST：每个请求都带上处理它所需的协议版本和能力信息，因此协议层不再要求“先握手，再沿用同一会话”。`server/discover` 仍可用于提前了解服务端能力，但它是可选发现，不是新的强制初始化。

## 二、小白先分清三种状态

迁移时最容易犯的错误，是看到“stateless”就删除所有状态。实际上应该分开看：

| 状态类型 | 示例 | 推荐存放位置 | 能否随协议会话一起删除 |
| --- | --- | --- | --- |
| 协议会话状态 | 初始化结果、协议会话 ID | 现代请求的协议元数据 | 可以 |
| 认证与授权上下文 | 用户、租户、访问令牌、权限 | 可信身份系统和服务端授权逻辑 | 不可以 |
| 业务流程状态 | 订单、审批、长任务、幂等结果 | 数据库、Redis 或任务系统 | 不可以 |

协议无会话只解决第一行。客户端自报的名称、版本或能力可以用于展示和调试，但不能代替 OAuth 访问令牌，也不能作为租户隔离依据。

同理，一个“生成报表”工具需要跨请求执行时，仍应返回明确的 `workflowId`。后续查询把这个 ID 作为参数传回，而不是依赖某个连接或某台实例的内存记住“刚才是谁发起的任务”。

## 三、现代请求发生了什么变化

下面是一份帮助理解的简化请求。实际项目应由支持对应协议版本的 SDK 生成，不建议业务代码手工拼接：

```http
POST /mcp HTTP/1.1
Authorization: Bearer <access-token>
MCP-Protocol-Version: 2026-07-28
Mcp-Method: tools/call
Mcp-Name: report.generate
Content-Type: application/json

{
  "jsonrpc": "2.0",
  "id": "req-1001",
  "method": "tools/call",
  "params": {
    "name": "report.generate",
    "arguments": {
      "month": "2026-09"
    }
  },
  "_meta": {
    "protocolVersion": "2026-07-28",
    "capabilities": {}
  }
}
```

这里有三个值得关注的点：

- 协议版本和客户端能力跟随请求，而不是只在初始化时交换一次。
- `Mcp-Method` 和 `Mcp-Name` 让网关可以识别方法与主要资源，例如工具名，而不必先解析 JSON 请求体。
- 请求头和 `_meta` 都来自客户端，服务端仍需按真实请求内容、认证主体和授权策略进行校验，不能因为头里写了某个工具名就直接放行。

服务端身份会随响应的 `_meta` 返回。这类自报元数据适合日志、诊断和界面展示，不应成为安全判断的唯一依据。

## 四、适用场景与不适用场景

### 适合优先评估现代无会话协议

- 新建的远程 HTTP MCP 服务，需要水平扩展或跨可用区部署。
- 多租户 AI 网关需要按方法、工具名进行限流、审计和容量统计。
- 旧服务因粘性会话、实例内缓存或重连恢复而频繁出现故障。
- 团队准备同时改造客户端、服务端、网关和互操作测试。

### 暂时不适合直接切换

- 当前 Spring AI 或 Java SDK 依赖尚未支持所需的现代协议能力。
- 仅使用本地 STDIO，远程负载均衡并不是主要问题。
- 业务仍把流程状态存在 Controller、单例 Bean 或某台实例的内存中。
- 服务依赖旧式服务端主动请求，却还没有完成 MRTR 改造。
- 旧客户端仍占较大流量，又没有协议版本识别和灰度路径。

规范更新不等于依赖升级。生产迁移必须先核对项目锁定的 Spring AI、MCP Java SDK 和客户端版本，再做互操作测试。

## 五、Spring Boot 落地：让业务状态显式化

假设“生成月报”需要几分钟。第一次调用创建任务并返回 `workflowId`，后续请求显式查询任务。这样无论请求落到哪台实例，都能从共享存储读取同一份业务状态。

```java
/**
 * 月报任务服务，负责创建任务并通过显式业务句柄查询状态。
 *
 * <p>该服务不依赖 HTTP Session、MCP 协议会话或实例内存保存跨请求状态，
 * 适用于多实例部署下的异步月报生成场景。</p>
 */
@Service
public class MonthlyReportService {

    private final ReportTaskRepository reportTaskRepository;

    /**
     * 创建月报任务服务。
     *
     * @param reportTaskRepository 月报任务持久化仓库
     */
    public MonthlyReportService(ReportTaskRepository reportTaskRepository) {
        this.reportTaskRepository = reportTaskRepository;
    }

    /**
     * 创建指定月份的月报任务。
     *
     * @param tenantId 当前已认证租户标识
     * @param month 月报月份
     * @return 后续查询必须携带的任务标识
     */
    public String start(String tenantId, YearMonth month) {
        String workflowId = UUID.randomUUID().toString();

        // MAIN：跨请求状态持久化到共享仓库，不绑定 MCP 连接或当前应用实例。
        reportTaskRepository.save(
                new ReportTask(workflowId, tenantId, month, ReportTaskStatus.PENDING)
        );
        return workflowId;
    }

    /**
     * 查询当前租户的月报任务。
     *
     * @param tenantId 当前已认证租户标识
     * @param workflowId 创建任务时返回的任务标识
     * @return 月报任务当前状态
     */
    public ReportTask get(String tenantId, String workflowId) {
        // MAIN：查询同时绑定可信租户身份，不能只凭客户端传入的任务标识读取数据。
        return reportTaskRepository.findByWorkflowIdAndTenantId(workflowId, tenantId)
                .orElseThrow(() -> new ReportTaskNotFoundException("月报任务不存在"));
    }
}
```

这个设计的关键不是 `UUID`，而是两条边界：

1. `workflowId` 是显式业务句柄，不是传输会话 ID。
2. 查询必须同时校验可信认证主体，不能只要猜到 ID 就能访问任务。

对于有副作用的工具，还应把幂等键、执行结果和“结果未知”状态一并持久化。无会话协议只让路由更自由，不会自动解决重复执行。

## 六、网关可以识别方法，但不能只信请求头

`Mcp-Method` 与 `Mcp-Name` 很适合做路由和低基数指标。Spring Boot 应用可以先用过滤器记录它们：

```java
/**
 * MCP 请求观测过滤器，记录协议方法与主要资源名称。
 *
 * <p>请求头仅用于路由候选与观测标签，授权仍由业务层根据认证主体和实际请求完成。</p>
 */
@Component
public class McpRequestObservationFilter extends OncePerRequestFilter {

    /**
     * 记录 MCP 请求的路由元数据并继续过滤器链。
     *
     * @param request HTTP 请求
     * @param response HTTP 响应
     * @param filterChain 后续过滤器链
     * @throws ServletException 过滤处理异常
     * @throws IOException 网络读写异常
     */
    @Override
    protected void doFilterInternal(
            HttpServletRequest request,
            HttpServletResponse response,
            FilterChain filterChain) throws ServletException, IOException {
        String method = request.getHeader("Mcp-Method");
        String name = request.getHeader("Mcp-Name");

        // 请求头用于观测与初步策略匹配，真正执行前仍需校验请求体和授权结果。
        request.setAttribute("mcpMethod", method);
        request.setAttribute("mcpName", name);
        filterChain.doFilter(request, response);
    }
}
```

不要直接把任意工具名作为指标标签。如果工具名由客户端任意构造，高基数标签可能拖垮监控系统。生产环境应先匹配服务端已注册的有限工具集合，再记录规范化标签。

## 七、MRTR：服务端需要更多输入时怎么办

旧协议允许服务端在处理中主动向客户端请求采样、补充输入或根目录。现代协议用 Multi Round-Trip Requests（MRTR）替代这类中途反向请求：

```text
客户端发起原始请求
        ↓
服务端返回 input_required
        ↓
客户端收集用户输入或本地信息
        ↓
客户端重试原始请求，并带上 inputResponses
```

如果服务端返回 `requestState` 让客户端在下一轮带回，必须把它视为不可信数据。服务端至少要验证：

- 内容未被篡改，可通过签名或服务端存储实现。
- 状态绑定当前用户或租户。
- 状态绑定原始方法与关键参数。
- 状态没有过期，也没有被重复消费。

不要把数据库主键、内部权限或可修改的流程状态裸放进 `requestState`，再相信客户端原样送回。

## 八、订阅流不是消息重放日志

现代协议把工具、提示词、资源列表变化和资源更新统一到客户端主动开启的 `subscriptions/listen` 流。服务端只发送客户端明确订阅的通知类型。

需要注意：订阅确认后才开始传递变化，断线期间的事件不会自动排队等待重放。因此客户端恢复连接后，稳妥流程是：

1. 重新获取当前工具、资源或提示词状态。
2. 用当前快照替换本地旧缓存。
3. 再建立新的订阅流接收后续变化。

把订阅流当作 Kafka 消费位点或数据库变更日志，会导致断线后永久漏掉变化。

## 九、两代客户端共存时怎么迁移

不要在发布现代服务端的同一天直接关闭所有旧会话路径。更稳妥的顺序是：

1. **建立版本指标**：统计真实请求使用的协议版本、客户端实现和失败类型。
2. **清点隐式依赖**：搜索 `Mcp-Session-Id`、初始化缓存、实例内任务状态和粘性路由规则。
3. **先迁移业务状态**：把跨请求状态改为显式句柄，并存入共享系统。
4. **隔离两代流量**：旧客户端保留所需的会话与粘性路由，现代请求按请求处理。
5. **完成互操作测试**：覆盖工具调用、鉴权、多实例路由、订阅恢复和 MRTR。
6. **观察后再下线**：只有旧协议流量归零且回滚窗口结束后，才移除旧路径。

版本矩阵应以项目真实依赖为准。下面只说明截至本文日期的边界：

| 层次 | 截至 2026-10-26 的状态 | 生产建议 |
| --- | --- | --- |
| MCP 规范 | `2026-07-28` 已正式发布 | 可作为目标架构 |
| MCP Java SDK | `v2.2.0-M1` 提供现代无状态服务端起步支持，现代客户端、Tasks 与部分请求头能力尚未完整覆盖 | 视为预发布，先做实验和一致性验证 |
| Spring AI | 官方 MCP 安全文档仍描述初始化和 `Mcp-Session-Id` 等旧式会话语义 | 按项目锁定版本与依赖矩阵验证，不要推断自动支持 |

## 十、常见坑

### 1. 把无协议会话理解成无业务状态

任务、订单、审批和幂等结果仍然存在。只是它们必须有明确的业务标识，并存放在共享系统中。

### 2. 用客户端自报身份做鉴权

`clientInfo` 或响应 `_meta` 适合诊断，不是可信身份。权限判断必须来自经过验证的令牌、服务身份和服务端数据。

### 3. 直接信任 `requestState`

它经过客户端往返，可能被篡改、重放或换到另一个用户。必须做完整性、主体、参数和时效绑定。

### 4. 现代服务上线后立刻取消粘性路由

如果旧客户端仍需要协议会话，取消粘性路由会先让旧流量故障。应按协议版本分流并渐进下线。

### 5. 根据规范猜框架 API

规范定义“应该怎样通信”，框架决定“当前版本提供什么 API”。里程碑版本的类名、配置项和支持范围可能继续变化，应以锁定版本的官方文档和测试结果为准。

### 6. 认为普通轮询能自动保证业务一致性

请求能落到任意实例，只说明协议处理不依赖原会话。数据库事务、任务并发、幂等和租户隔离仍要由业务系统保证。

## 十一、实践检查清单

- [ ] 记录并统计客户端实际使用的 MCP 协议版本。
- [ ] 确认 Spring AI 与 MCP Java SDK 的真实支持矩阵。
- [ ] 删除业务代码对 `Mcp-Session-Id` 的身份或流程依赖。
- [ ] 将长任务、幂等结果和审批状态迁移到共享存储。
- [ ] 让每个跨请求流程返回显式、不可猜测的业务句柄。
- [ ] 用可信认证主体约束句柄访问范围。
- [ ] 对网关请求头做白名单、请求体一致性和高基数控制。
- [ ] 对 MRTR 的 `requestState` 做签名、绑定和过期校验。
- [ ] 订阅恢复后先拉取当前快照，再监听新变化。
- [ ] 用旧客户端与现代客户端分别完成多实例互操作测试。

## 总结

MCP `2026-07-28` 的核心变化不是少了两个请求和一个请求头，而是把协议从“连接建立一段隐式上下文”改成“每个请求携带处理所需信息”。这让普通负载均衡、弹性扩容和网关治理更自然。

真正稳妥的 Spring Boot 迁移要把三件事分开：协议会话可以移除，认证授权必须保留，业务状态必须显式持久化。再加上两代客户端分流、MRTR 状态保护和订阅恢复，才能把规范的新能力变成可靠的生产架构。

## 参考资料

- [MCP 官方博客：The 2026-07-28 Specification](https://blog.modelcontextprotocol.io/posts/2026-07-28/)
- [MCP 2026 架构规范](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/architecture/index.mdx)
- [MCP TypeScript SDK：Supporting protocol revision 2026-07-28](https://ts.sdk.modelcontextprotocol.io/v2/migration/support-2026-07-28)
- [MCP Ruby SDK：Subscriptions](https://ruby.sdk.modelcontextprotocol.io/server/subscriptions/)
- [MCP Java SDK 官方 Releases](https://github.com/modelcontextprotocol/java-sdk/releases)
- [Spring AI：MCP Security](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-security.html)
