---
title: Spring AI MCP HTTP 入口安全入门：只绑定 localhost，为什么仍要校验 Origin 和 Host
description: 从 DNS 重绑定讲清 MCP HTTP 服务的 Origin、Host、CORS、认证与业务授权边界，并给出 Spring Boot 分层防护方案。
date: 2026-11-30
tags:
  - Spring AI
  - MCP
  - Spring Security
  - HTTP 安全
  - DNS 重绑定
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L3-进阶
articleType: deep-dive
---

# Spring AI MCP HTTP 入口安全入门：只绑定 localhost，为什么仍要校验 Origin 和 Host

把 MCP Server 监听在 `127.0.0.1`，是不是就只有本机程序能访问？

直觉上似乎如此，但浏览器中的恶意网页可能借助 DNS 重绑定，把攻击者控制的域名重新解析到环回地址或内网地址。若本地 MCP HTTP 服务没有校验请求的 `Origin` 和 `Host`，一次来自网页的请求就可能抵达工具入口。

更危险的是，MCP 工具往往不只是“查天气”，还可能读文件、访问数据库或触发业务操作。本文从一个明确的工程问题出发：**Spring Boot 暴露 MCP HTTP 端点时，怎样把来源校验、主机校验、认证与业务授权分层做好。**

> 本文只讨论 HTTP 传输。纯 STDIO MCP 的边界是启动它的本地进程、环境变量和操作系统权限，不需要机械套用浏览器的 `Origin` 校验。

## 一、背景：localhost 不是浏览器无法触达的安全边界

假设你在开发机上启动了一个 MCP Server：

```text
http://127.0.0.1:8080/mcp
```

服务只监听环回地址，团队因此没有配置认证，也没有检查 `Origin` 和 `Host`。此时用户打开了攻击者控制的网页。攻击者可以让一个域名先解析到自己的服务器，再改变 DNS 结果，使它指向 `127.0.0.1` 或内网地址。

浏览器仍认为自己在访问攻击者域名，但实际 TCP 连接可能已经落到本地 MCP 服务。这类攻击就是 DNS 重绑定。

MCP HTTP 入口因此至少要回答四个不同问题：

| 问题 | 对应控制 | 不能替代什么 |
| --- | --- | --- |
| 请求来自哪个浏览器页面 | `Origin` 允许列表 | 不能证明用户身份 |
| 请求希望访问哪个主机 | `Host` 允许列表 | 不能判断工具权限 |
| 当前调用者是谁 | Bearer Token、mTLS 等认证 | 不能代替来源校验 |
| 调用者能否执行该工具 | 业务授权 | 不能只靠工具描述或 Prompt |

只做其中一层，不能覆盖其他层的职责。

## 二、小白先理解四个核心概念

### 1. Origin 表示浏览器脚本的来源

浏览器发起跨源请求时通常会携带 `Origin`，例如：

```http
Origin: https://ai.example.com
```

服务端可以把它与可信来源列表比较。不在列表中的浏览器页面应在进入 MCP JSON-RPC 处理前被拒绝。

但命令行、IDE 或服务间调用通常不带 `Origin`。因此，“没有 Origin”不能等同于“已经认证”，它只说明请求可能不是浏览器发起的。

### 2. Host 表示请求要访问的主机

HTTP 请求会携带目标主机：

```http
Host: mcp.example.com
```

DNS 重绑定攻击中，域名解析到哪里可以改变，但请求中的域名仍可能是攻击者控制的主机名。校验 `Host` 可以阻止服务接受一个不属于自身部署的域名。

如果服务经过反向代理，应用最终看到的 `Host` 是否被保留、是否使用转发头，取决于代理和容器配置。不能只看架构图，需要用集成测试验证真实行为。

### 3. CORS 是浏览器策略，不是认证

CORS 主要决定浏览器是否允许前端脚本读取跨源响应。它不负责确认调用者身份，也不能作为工具执行授权。

更重要的是，即使浏览器最终不允许 JavaScript 读取响应，请求仍可能已经到达服务端。对带副作用的工具来说，“前端看不到结果”并不等于“操作没有执行”。

### 4. 认证与授权必须继续存在

合法 `Origin` 和 `Host` 只说明请求入口符合预期，不能证明用户是谁。非浏览器客户端通常没有 `Origin`，尤其需要 Bearer Token、mTLS 或其他身份机制。

认证完成后，还要在工具执行前判断当前主体是否有权读取某个租户、某条订单或执行某个动作。模型生成的 `userId`、工具参数和工具描述都不是可信授权依据。

## 三、版本边界：Legacy 与 Modern 的默认行为不同

截至 2026 年 11 月 30 日，Spring AI `2.1.0` 是稳定版，并同时涉及 Legacy 与 Modern 两代 MCP 协议。Modern 对应 `2026-07-28` 规范，采用无握手、无协议会话的请求/响应模型；它不能与 Legacy 客户端直接互通。

MCP Java SDK 文档给出的 HTTP 安全默认值并不完全相同：

| 传输代际 | Origin 默认行为 | Host 默认行为 | 工程建议 |
| --- | --- | --- | --- |
| Legacy Streamable HTTP、Stateless、SSE | 默认不校验 | 默认不校验 | 显式配置允许列表 |
| Modern `2026-07-28` | 无 Origin 的请求通过；携带 Origin 默认拒绝 | 默认不校验 | 浏览器来源与部署 Host 都要显式配置 |

Modern 的默认拒绝浏览器 Origin 可以减少误暴露，但它仍不是完整安全方案：CLI 请求没有 Origin，Host 也仍需配置，认证和工具授权更不能省略。

另外，MCP Java SDK `2.2.0` 文档提示 Modern API 在 `3.0` 前仍可能于小版本中演进。下面代码表达的是配置思路，具体包名、构造器和 Spring AI 自动配置扩展点应以项目锁定版本的官方文档为准。

## 四、适用场景与不适用场景

### 适合使用

- Spring Boot MCP Server 通过 WebMVC 或 WebFlux 提供 HTTP 入口。
- 浏览器扩展、MCP App 或 Web 页面会直接访问 MCP 端点。
- 服务部署在反向代理、Ingress、API Gateway 或多租户域名之后。
- 本机 MCP 服务具有文件、数据库或业务系统访问能力。

### 不适合直接套用

- 纯 STDIO MCP，应重点控制启动进程、工作目录、环境变量和本地权限。
- 完全不接受浏览器请求的服务，不必允许任何浏览器 Origin，但仍需校验 Host、认证和授权。
- 已由可信网关严格验证 Host 与 Origin 的系统，可以把校验放在网关层，但必须有配置证据和回归测试，不能只凭口头约定。

## 五、工程落地：建立五层入口防线

推荐按请求流向建立以下边界：

```text
网络暴露范围
  → Origin / Host 传输入口校验
  → Spring Security 身份认证
  → MCP 协议处理
  → 工具业务授权
  → 安全审计
```

### 1. 网络层：先缩小可达范围

生产环境只向必要网络暴露 MCP 端点；远程 HTTP 使用 TLS；反向代理限制合法域名。网络隔离能减少攻击面，但不要把它当成应用层校验的替代品。

### 2. 传输层：在解析业务消息前校验 Origin 和 Host

对于 Legacy Servlet Streamable HTTP，MCP Java SDK 文档提供了 `DefaultServerTransportSecurityValidator`。核心配置思路如下：

```java
/**
 * 创建 MCP HTTP 传输安全校验器。
 *
 * <p>允许列表必须来自受控配置，禁止为了联调使用通配符。</p>
 *
 * @return 同时校验浏览器来源与目标主机的安全校验器
 */
@Bean
public DefaultServerTransportSecurityValidator mcpTransportSecurityValidator() {
    return DefaultServerTransportSecurityValidator.builder()
            .allowedOrigin("https://ai.example.com")
            .allowedHost("mcp.example.com")
            .build();
}

/**
 * 创建受入口头校验保护的 MCP Streamable HTTP 传输。
 *
 * @param validator MCP HTTP 传输安全校验器
 * @return MCP Servlet 传输提供者
 */
@Bean
public HttpServletStreamableServerTransportProvider mcpTransportProvider(
        DefaultServerTransportSecurityValidator validator) {
    // MAIN：在 JSON-RPC 请求进入 MCP 处理流程前拒绝不可信 Origin 与 Host。
    return HttpServletStreamableServerTransportProvider.builder()
            .mcpEndpoint("/mcp")
            .httpHeaderValidator(validator)
            .build();
}
```

这里故意没有编造 `application.yml` 属性。Spring AI 是否提供对应自动配置属性或 customizer 会随版本变化；若项目采用 Starter 自动配置，应先核对锁定版本的扩展点，再决定是提供显式 transport Bean，还是通过官方 customizer 注入校验器。

### 3. 身份层：用 Spring Security 保护 MCP 端点

下面示例把 `/mcp/**` 作为 OAuth2 Resource Server 保护资源：

```java
/**
 * 配置 MCP HTTP 端点的身份认证边界。
 *
 * @param http Spring Security HTTP 配置对象
 * @return MCP 端点专用安全过滤链
 * @throws Exception 安全规则构建失败时抛出
 */
@Bean
@Order(1)
public SecurityFilterChain mcpSecurityFilterChain(HttpSecurity http) throws Exception {
    http
            .securityMatcher("/mcp/**")
            .authorizeHttpRequests(authorize -> authorize
                    .anyRequest().hasAuthority("SCOPE_mcp.invoke"))
            .oauth2ResourceServer(resourceServer -> resourceServer.jwt());
    return http.build();
}
```

生产配置还应校验 Token 的签发者、受众、过期时间和最小 scope。不要把上游 Token 原样交给模型，也不要把模型生成的用户标识当成当前主体。

### 4. 业务层：在工具内部做对象级授权

即使调用者拥有 `mcp.invoke`，也不代表可以读取任意租户订单：

```java
/**
 * MCP 订单查询工具。
 *
 * <p>当前主体来自 Spring Security 认证上下文，订单号才由模型作为业务参数提供。</p>
 */
@Component
public class OrderQueryTools {

    private final OrderQueryService orderQueryService;
    private final OrderAuthorizationService orderAuthorizationService;

    public OrderQueryTools(OrderQueryService orderQueryService,
                           OrderAuthorizationService orderAuthorizationService) {
        this.orderQueryService = orderQueryService;
        this.orderAuthorizationService = orderAuthorizationService;
    }

    /**
     * 查询当前用户有权访问的订单摘要。
     *
     * @param orderNo 模型从用户问题中提取的订单号
     * @return 已授权订单摘要
     */
    @Tool(description = "查询当前用户有权访问的订单摘要")
    public OrderSummary queryOrder(String orderNo) {
        Authentication authentication = SecurityContextHolder.getContext()
                .getAuthentication();

        // MAIN：授权依据来自可信认证上下文，不接收模型传入的 userId 或 tenantId。
        orderAuthorizationService.checkReadable(authentication.getName(), orderNo);
        return orderQueryService.querySummary(orderNo);
    }
}
```

真实项目若异步执行工具，需要显式处理安全上下文传播，不能默认 `ThreadLocal` 会自动跨线程保留。

### 5. 审计层：记录拒绝原因，不记录秘密

建议区分以下指标：

- `origin_rejected`
- `host_rejected`
- `authentication_failed`
- `authorization_denied`
- `tool_execution_failed`

日志可以记录工具名、认证主体、traceId 和拒绝原因类别，但不要记录 Bearer Token、Cookie 或完整敏感参数。

## 六、浏览器客户端还需要正确配置 CORS

如果确实有浏览器 MCP 客户端，应同时配置：

1. MCP transport 的 allowed Origin 与 allowed Host。
2. Spring MVC 或 Spring Security 的 CORS 规则。
3. Spring Security 认证。
4. 工具级业务授权。

这些规则可以读取同一份受控来源配置，但不能把它们混成一个概念。CORS 允许浏览器读取响应；transport 校验在入口拒绝不可信来源和主机；认证与授权决定谁可以做什么。

## 七、用验证矩阵代替“应该没问题”

反向代理、转发头和框架过滤器顺序都可能改变实际行为。上线前至少覆盖以下集成测试：

| 请求条件 | 预期结果 |
| --- | --- |
| 无 Token、合法 Host、无 Origin | `401` |
| 合法 Token、非法 Host、无 Origin | `403` |
| 合法 Token、合法 Host、非法 Origin | `403` |
| 合法 Token、合法 Host、可信 Origin | 进入 MCP 处理 |
| 合法 Token、合法 Host、无 Origin 的 CLI | 进入 MCP 处理 |
| 浏览器预检 `OPTIONS` | 只对受控来源、方法和请求头放行 |

还要确认拒绝发生在工具执行之前。只断言 HTTP 状态码不够，测试应同步验证带副作用的工具没有被调用。

## 八、常见坑

### 1. 绑定 127.0.0.1 后不做任何校验

环回地址限制了直接网络连接，却不能消除浏览器与 DNS 重绑定风险。

### 2. 配了 CORS 就认为安全

CORS 不是身份认证，也不能保证副作用请求没有执行。

### 3. 为了联调允许任意 Origin 和 Host

同时放开两者会让入口校验失去意义。开发环境也应列出真实的前端来源与服务主机。

### 4. 有登录就不校验 Origin 和 Host

登录解决主体身份；DNS 重绑定、跨站来源和错误路由属于不同攻击路径。

### 5. 拒绝所有携带 Origin 的请求

这适用于明确禁止浏览器访问的服务，却会误伤合法 MCP App 或 Web 客户端。存在浏览器场景时，应配置精确允许列表。

### 6. 把一代传输的默认行为套到所有版本

Legacy 与 Modern 的默认 Origin 行为不同，Modern API 在 `3.0` 前也仍可能变化。升级 Spring AI 或 MCP Java SDK 时要重新执行入口验证矩阵。

## 九、实践建议

1. 明确服务使用 Legacy 还是 Modern MCP，并锁定 Spring AI 与 MCP Java SDK 版本。
2. 列出真实部署域名、浏览器来源和非浏览器客户端，不使用无依据的通配符。
3. 在读取 MCP JSON-RPC 请求体前校验 `Origin` 与 `Host`。
4. 为 `/mcp/**` 建立独立认证规则，并校验 issuer、audience、过期时间和最小 scope。
5. 在工具内部按当前主体、租户、资源和动作执行对象级授权。
6. 对代理后的真实请求执行允许/拒绝矩阵，确认过滤器顺序和转发头行为。
7. 为拒绝原因建立可观测指标，但不把 Token、Cookie 和敏感参数写入日志。
8. 每次升级框架或 SDK 后重新核对官方安全默认值。

## 十、总结

MCP HTTP 入口安全不能归结为“监听 localhost”或“打开 CORS”。可靠的边界应当分层建立：网络层缩小可达范围；传输层校验 `Origin` 与 `Host`；Spring Security 认证调用者；工具内部执行对象级授权；审计层记录原因而不泄露秘密。

对 Spring AI 项目来说，还要特别注意 Legacy 与 Modern MCP 的默认行为差异。默认值只能作为起点，不能代替基于真实部署域名、客户端类型和业务权限设计出的明确策略。

## 参考资料

- [Spring AI：MCP Server Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-server-boot-starter-docs.html)
- [Spring AI：Model Context Protocol](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/mcp/index.html)
- [MCP Java SDK 2.2.0：Modern Server HTTP Security](https://java.sdk.modelcontextprotocol.io/2.2.0/server-modern/)
- [MCP Java SDK：Legacy Server HTTP Transport Security](https://java.sdk.modelcontextprotocol.io/latest-snapshot/server/)
- [MCP TypeScript SDK：Origin Validation](https://ts.sdk.modelcontextprotocol.io/v2/api/%40modelcontextprotocol/server/server/middleware/originValidation.html)
- [MCP 官方博客：2026-07-28 Specification](https://blog.modelcontextprotocol.io/posts/2026-07-28/)
- [Spring Security：OAuth2 Resource Server JWT](https://docs.spring.io/spring-security/reference/servlet/oauth2/resource-server/jwt.html)
- [Spring Framework：Web MVC CORS](https://docs.spring.io/spring-framework/reference/web/webmvc-cors.html)
