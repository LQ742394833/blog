---
title: MCP 授权入门：用 OAuth 2.1 把远程 MCP 服务器的调用管起来
description: 解释 MCP 规范中基于 OAuth 2.1 的授权机制，说明资源服务器角色、token audience 校验和发现流程，并给出 Spring Boot 服务端与客户端的落地示例。
date: 2026-09-16
tags:
  - MCP
  - OAuth
  - 安全
  - Java
  - Spring Boot
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L2-实战
articleType: practice
---

# MCP 授权入门：用 OAuth 2.1 把远程 MCP 服务器的调用管起来

当你把一个 Spring AI MCP 服务器从本地 stdio 搬到 Streamable HTTP、部署成公司内网或公网可访问的服务后，一个新的问题立刻出现：以前通过本地进程连接的 MCP 客户端天然可信，现在任何能访问到 `/mcp` 端点的 HTTP 请求都可以直接调用你的工具。MCP 规范为此定义了一套基于 OAuth 2.1 的授权机制，本文以 2025-06-18 版规范为背景，讲清楚它的角色划分、发现流程和 token 校验要求，并给出 Spring Boot 侧的服务端与客户端落地示例。

## 一、背景与问题

MCP 的传输层分两类：

- **stdio 传输**：MCP 客户端把服务器作为本地子进程启动，通过标准输入输出通信。客户端和服务器在同一台机器、同一个信任域里，凭证通过环境变量传递即可，规范也明确建议 stdio 传输不要套用 HTTP 的授权流程。
- **HTTP 传输**（Streamable HTTP / SSE）：MCP 服务器是一个独立的 HTTP 服务，可能被多个团队、多个 AI 应用共享，甚至暴露在公网。此时"谁能调用我的工具"必须由服务端说了算，而不能依赖客户端自觉。

HTTP 传输下的鉴权并不是"加一个 API Key"这么简单。MCP 客户端生态是开放和动态的：一个 IDE 或 Agent 应用今天可能要连接三个新的 MCP 服务器，明天再加两个。如果每接一个服务器都要人工注册密钥、手工分发凭证，生态就跑不起来。因此 MCP 规范把整套 OAuth 2.1 的标准机制搬了过来，解决三个问题：

1. **客户端如何发现该找谁要 token**（授权服务器发现）；
2. **客户端如何安全地拿到 token**（OAuth 2.1 授权码流程 + PKCE）；
3. **服务器如何确认 token 确实是为它签发的**（audience 校验，禁止 token 透传）。

如果你还没接触过 MCP 的 HTTP 传输，可以先读[《Spring AI MCP Streamable HTTP 入门》](/articles/spring-ai-mcp-streamable-http-transport-for-beginners)；如果关注的是"哪些工具不该暴露给模型"，可以读[《Spring AI MCP 安全入门》](/articles/spring-ai-mcp-security-for-beginners)。本文聚焦的是更底层的传输授权：调用方身份如何验证。

## 二、核心概念：把 MCP 角色放进 OAuth 2.1

### 1. 三个角色，各就各位

OAuth 2.1 里最容易被 Java 开发者混淆的是"资源服务器"这个词——它指的不是"提供资源的一方"，而是"受保护 API 的承载方"。对应到 MCP：

| OAuth 2.1 角色 | MCP 中的对应方 | 职责 |
| :--- | :--- | :--- |
| 资源服务器（Resource Server） | MCP 服务器 | 校验 Bearer token，决定是否执行工具调用 |
| 客户端（Client） | MCP 客户端（IDE、Agent 应用） | 向授权服务器申请 token，每次请求携带 token |
| 授权服务器（Authorization Server） | 独立部署的认证中心 | 与用户交互、签发 token，可以和 MCP 服务器同属一个组织 |

理解这个映射后，"MCP 服务器要做的事"就变成了一个经典问题：**把 Spring Security 的 OAuth2 Resource Server 配置好**。这正是 Spring Boot 生态最成熟的那条路径。

### 2. 客户端如何发现授权服务器（401 起步的发现流程）

MCP 客户端第一次连接一个陌生的 MCP 服务器时，手里没有任何凭证。规范规定了一个以 401 为起点的发现流程：

```text
客户端                              MCP 服务器                授权服务器
  │                                     │                        │
  │  ① 发起不带 token 的 MCP 请求         │                        │
  │ ───────────────────────────────────> │                        │
  │  ② 返回 401 + WWW-Authenticate 头     │                        │
  │ <─────────────────────────────────── │                        │
  │  ③ 请求 /.well-known/oauth-protected-resource                │
  │ ───────────────────────────────────> │                        │
  │  ④ 返回资源元数据（含授权服务器地址）    │                        │
  │ <─────────────────────────────────── │                        │
  │  ⑤ 请求 /.well-known/oauth-authorization-server               │
  │ ────────────────────────────────────────────────────────────> │
  │  ⑥ 返回授权服务器元数据（端点、支持能力）                       │
  │ <──────────────────────────────────────────────────────────── │
  │  ⑦ 执行 OAuth 2.1 授权码流程拿到 token                        │
  │ <────────────────────────────────────────────────────────────> │
  │  ⑧ 携带 Bearer token 重新发起 MCP 请求│                        │
  │ ───────────────────────────────────> │                        │
```

两个关键约定：

- **MCP 服务器必须实现 RFC 9728 受保护资源元数据**。除了提供 `/.well-known/oauth-protected-resource` 端点外，返回 401 时还必须通过 `WWW-Authenticate` 响应头告知客户端元数据的获取地址，例如：

```text
HTTP/1.1 401 Unauthorized
WWW-Authenticate: Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"
```

- **授权服务器必须提供 RFC 8414 元数据端点**。客户端从中读取授权端点、token 端点、支持的 PKCE 方法等信息，不需要硬编码任何地址。

### 3. resource 参数：token 只为一个目标服务签发

这是整套规范里安全价值最高、也最容易被忽略的一条。MCP 客户端在发起授权请求和 token 请求时，**必须**携带 RFC 8707 定义的 `resource` 参数，指明"这个 token 是为哪个 MCP 服务器申请的"：

```text
&resource=https%3A%2F%2Fmcp.example.com
```

`resource` 的值使用 MCP 服务器地址的规范化 URI：小写的 scheme 和 host、不带 fragment、一般不带末尾斜杠。授权服务器签发的 token 因此被绑定到特定资源（通常体现在 `aud` claim 中），MCP 服务器收到 token 后**必须**校验 audience 包含自己，不匹配就返回 401。

这样做的目的是防两类攻击：

- **token 混用**：攻击者拿一个为"天气服务"签发的合法 token 去调用"订单服务"。如果订单服务不校验 audience，这个 token 就能通过签名验证（它确实是真授权服务器签的），但调用方根本不是它预期的用户。
- **token 透传（Token Passthrough）**：MCP 服务器把自己收到的客户端 token 原样转发给下游 API。下游会误以为"请求来自 MCP 服务器本人"，导致权限边界失守。规范对此的措辞是 MUST NOT——MCP 服务器调用上游 API 时必须申请**单独的** token。

### 4. 授权码流程中的几个硬性要求

MCP 客户端走标准授权码流程（Authorization Code Flow）时，规范还有几条硬性要求，每条都对应一类经典攻击：

| 要求 | 目的 |
| :--- | :--- |
| 必须实现 PKCE | 防止授权码被拦截后换取 token |
| redirect URI 必须预先注册、精确匹配 | 防止开放重定向 |
| 建议使用并校验 state 参数 | 防 CSRF |
| token 只能放在 `Authorization: Bearer` 请求头，禁止放进 URL 查询串 | 防止 token 泄露到日志、代理和浏览器历史 |
| 同一会话的**每一次** HTTP 请求都要带 token | token 校验无会话粘性，服务端无状态 |
| 授权服务器建议签发短生命周期 token，公共客户端必须轮换 refresh token | 降低 token 泄露后的影响窗口 |

另外，客户端和授权服务器**建议**支持 RFC 7591 动态客户端注册：客户端第一次连接新的授权服务器时自动注册一个 client_id，这正是"开放生态不需要人工预注册"的关键。不支持的授权服务器则要提供人工获取 client_id 的途径。

## 三、适用场景与不适用场景

**适用：**

- 部署为远程 HTTP 服务的 MCP 服务器（Streamable HTTP / SSE 传输），尤其是公网或跨团队访问的；
- 企业内多个 AI 应用共享的中心化 MCP 网关；
- MCP 服务器本身还要代表用户调用第三方 API 的场景（必须用独立的下游 token，见上文透传问题）。

**不适用：**

- 本地 stdio 传输的 MCP 服务器：凭证走环境变量，规范明确不建议套用此流程；
- 传输层不是 HTTP 的自定义传输：应遵循所在协议自身的安全最佳实践；
- 纯本机、单用户、不暴露端口的实验性玩具：加不加鉴权风险都不大，不必为此引入授权服务器。

还有一点值得明确：授权在 MCP 规范中是**可选**能力，只是"如果实现了授权，基于 HTTP 的实现就应该遵循这套规范"。换句话说，你可以选择不做授权，但不能做一套"自定义却不透明"的鉴权——那会让客户端无法自动接入。

## 四、工程落地思路

下面以 Spring Boot 3.x + Spring Security 6.x 为背景，给出服务端和客户端两侧的最小可运行骨架。Spring AI 2.0.x 的 MCP Server Starter（如 `spring-ai-starter-mcp-server-webmvc`）构建在 Servlet 栈之上，鉴权部分直接交给 Spring Security 即可，MCP 协议层不需要感知 token 的存在。

### 1. 服务端：把 MCP 服务器配置成 OAuth 2.1 资源服务器

引入依赖后，核心配置是三件事：拦截请求强制认证、校验 token 的 audience、在 401 响应中返回资源元数据地址。

```xml
<dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-oauth2-resource-server</artifactId>
</dependency>
```

```java
@Configuration
@EnableWebSecurity
public class McpResourceServerSecurityConfig {

    /**
     * 将 MCP 服务器配置为 OAuth 2.1 资源服务器。
     * 所有 /mcp/** 请求必须携带有效的 Bearer token 才能通过。
     */
    @Bean
    SecurityFilterChain mcpSecurityFilterChain(HttpSecurity http,
            McpJwtDecoderFactory jwtDecoderFactory) throws Exception {
        http
            .securityMatcher("/mcp/**")
            .authorizeHttpRequests(auth -> auth.anyRequest().authenticated())
            .oauth2ResourceServer(oauth2 -> oauth2
                .jwt(jwt -> jwt.decoder(jwtDecoderFactory.createDecoder()))
                .entryPoint(mcpAuthenticationEntryPoint()));
        return http.build();
    }

    /**
     * 401 入口点：在默认行为之上，按 RFC 9728 第 5.1 节的要求，
     * 在 WWW-Authenticate 头中携带资源元数据地址，客户端据此发现授权服务器。
     */
    AuthenticationEntryPoint mcpAuthenticationEntryPoint() {
        BearerTokenAuthenticationEntryPoint delegate = new BearerTokenAuthenticationEntryPoint();
        return (request, response, authException) -> {
            delegate.commence(request, response, authException);
            // 覆盖默认的 WWW-Authenticate，补上 resource_metadata 指引
            response.setHeader("WWW-Authenticate",
                    "Bearer resource_metadata=\"https://mcp.example.com/.well-known/oauth-protected-resource\"");
        };
    }
}
```

audience 校验是这套配置的灵魂。下面的解码器工厂在默认的签名、有效期、issuer 校验之外，追加"aud 必须包含本 MCP 服务器"的校验：

```java
@Component
public class McpJwtDecoderFactory {

    /** 本 MCP 服务器的规范化 URI，与客户端 resource 参数保持一致 */
    @Value("${mcp.oauth.resource-id}")
    private String resourceId;

    /** 授权服务器地址，Spring 会自动读取其 RFC 8414 元数据完成解码器初始化 */
    @Value("${mcp.oauth.issuer-uri}")
    private String issuerUri;

    /**
     * 创建带 audience 校验的 JWT 解码器。
     * 对应 MCP 规范要求：token 必须是专门为本 MCP 服务器签发的。
     */
    public JwtDecoder createDecoder() {
        OAuth2TokenValidator<Jwt> audienceValidator = jwt -> {
            OAuth2Error error = new OAuth2Error(
                    "invalid_token", "token audience 不包含本 MCP 服务器", null);
            return jwt.getAudience().contains(resourceId)
                    ? OAuth2TokenValidatorResult.success()
                    : OAuth2TokenValidatorResult.failure(error);
        };
        OAuth2TokenValidator<Jwt> validator = new DelegatingOAuth2TokenValidator<>(
                JwtValidators.createDefaultWithIssuer(issuerUri),
                audienceValidator);
        NimbusJwtDecoder decoder = JwtDecoders.fromIssuerLocation(issuerUri);
        decoder.setJwtValidator(validator);
        return decoder;
    }
}
```

最后补上 RFC 9728 的资源元数据端点，告诉客户端"该找哪个授权服务器要 token"：

```java
@RestController
public class McpProtectedResourceMetadataController {

    /**
     * RFC 9728 受保护资源元数据：
     * authorization_servers 字段指向本 MCP 服务器对应的授权服务器。
     */
    @GetMapping("/.well-known/oauth-protected-resource")
    public Map<String, Object> metadata() {
        return Map.of(
                "resource", "https://mcp.example.com/mcp",
                "authorization_servers", List.of("https://auth.example.com"),
                "scopes_supported", List.of("mcp:tools", "mcp:read"));
    }
}
```

### 2. 客户端：按授权码流程获取 token，每次请求都带上

MCP 客户端一侧，Spring Security 的 OAuth2 Client 提供了授权码流程和 PKCE 的现成实现。先注册授权服务器：

```yaml
spring:
  security:
    oauth2:
      client:
        registration:
          mcp-gateway:
            provider: mcp-auth-server
            client-id: llcoding-mcp-client
            authorization-grant-type: authorization_code
            scope: mcp:tools
            redirect-uri: "{baseUrl}/login/oauth2/code/{registrationId}"
        provider:
          mcp-auth-server:
            authorization-uri: https://auth.example.com/oauth2/authorize
            token-uri: https://auth.example.com/oauth2/token
```

再通过 `OAuth2AuthorizedClientManager` 获取（并自动刷新）token，用拦截器保证**每个请求**都携带 `Authorization: Bearer` 头：

```java
@Component
public class McpBearerTokenInterceptor implements ClientHttpRequestInterceptor {

    private final OAuth2AuthorizedClientManager authorizedClientManager;

    public McpBearerTokenInterceptor(OAuth2AuthorizedClientManager authorizedClientManager) {
        this.authorizedClientManager = authorizedClientManager;
    }

    /**
     * 为发往 MCP 服务器的每个 HTTP 请求附加 Bearer token。
     * MCP 规范要求：同一逻辑会话内的每一次请求都必须携带 token，
     * 不存在"登录一次、后续免带"的会话粘性。
     */
    @Override
    public ClientHttpResponse intercept(HttpRequest request, byte[] body,
            ClientHttpRequestExecution execution) throws IOException {
        Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
        OAuth2AuthorizedClient client = authorizedClientManager.authorize(
                OAuth2AuthorizeRequest.withClientRegistrationId("mcp-gateway")
                        .principal(authentication)
                        .build());
        request.getHeaders().setBearerAuth(client.getAccessToken().getTokenValue());
        return execution.execute(request, body);
    }
}
```

需要如实说明的两个边界：

- **resource 参数**：MCP 规范要求授权和 token 请求都必须携带 RFC 8707 的 `resource` 参数，而通用 OAuth2 Client 默认不会发送它。如果你的授权服务器依赖该参数绑定 audience，需要自定义 token 请求（例如自定义 `OAuth2AuthorizedClientProvider` 或在网关层注入），这是当前 Java 生态接入 MCP 授权时最常见的改造点。
- **动态客户端注册**：如果你的应用要连接"陌生"的 MCP 服务器，需要实现 RFC 7591 的注册流程或为该服务器预先配置 client_id。当前主流 IDE 和 Agent 框架在 MCP 客户端授权上的支持程度不一，接入前建议先确认所用框架的现有能力。

### 3. 验证思路

配置完成后，用三组请求验证边界是否生效：

```bash
# 1. 不带 token：应返回 401，且 WWW-Authenticate 含 resource_metadata
curl -i https://mcp.example.com/mcp

# 2. 带一个为其他资源签发的 token：应返回 401（audience 校验生效）
curl -i -H "Authorization: Bearer <为其他服务签发的token>" https://mcp.example.com/mcp

# 3. 带正确 token 但 scope 不足：应返回 403
curl -i -H "Authorization: Bearer <scope不足的token>" https://mcp.example.com/mcp
```

## 五、常见坑

1. **只验签名，不验 audience**。token 签名有效只说明"这是真授权服务器签发的"，不说明"这是给你的"。不校验 aud 就等于接受了生态里所有服务的 token，这是 MCP 安全最佳实践中被明确点名的第一类漏洞。
2. **把客户端 token 透传给下游 API**。MCP 服务器代表用户调用上游服务时，必须以自己的客户端身份向上游授权服务器申请单独的 token。原样转发既放大了 token 泄露面，也会让下游产生"谁在调用我"的误判（confused deputy 问题）。
3. **401 响应缺少 resource_metadata 指引**。只返回 401 而不告诉客户端去哪拿元数据，客户端的自动发现流程就断了，最后只能靠人工配置兜底，违背了这套机制的初衷。
4. **token 出现在 URL 查询串里**。个别集成图省事用 `?token=xxx` 传参，token 会进访问日志、代理日志和浏览器历史。规范对此是明确的禁止项。
5. **redirect URI 用前缀匹配或未注册**。授权服务器必须做精确匹配校验，客户端要避免使用宽松的重定向规则，否则就是开放重定向漏洞。
6. **把 stdio 服务器也套上这套流程**。本地子进程模式没有 HTTP 端点可保护，凭证走环境变量即可；给 stdio 强加 OAuth 只会增加无意义的复杂度。

## 六、实践建议

- **授权服务器选型优先用现成的**：Keycloak、Spring Authorization Server、企业统一认证中心都满足 RFC 8414 / RFC 9728 所需的元数据能力，不要自研 token 签发逻辑。
- **token 生命周期宁短勿长**，配合 refresh token 轮换；泄露影响窗口比接入便利重要得多。
- **资源 ID（规范化 URI）作为配置项集中管理**，客户端的 `resource` 参数和服务端的 audience 校验必须引用同一个值，避免两侧各写一份漂移。
- **把 401 / 403 / 400 的矩阵纳入自动化测试**：鉴权回归不能只靠"上线点一遍"，参考[《AI Agent 非确定性断言入门》](/articles/ai-agent-non-deterministic-assertion-for-java-beginners)的思路，把这些确定性断言放进 CI。
- **升级关注点放在规范版本上**：本文基于 2025-06-18 版规范，MCP 规范仍在快速演进（如授权相关的元数据字段和客户端能力要求），落地前建议核对所用版本的最新文本。

## 七、小结

MCP 的 HTTP 授权方案本质上是"把 MCP 服务器变成一个标准的 OAuth 2.1 资源服务器"：

- 客户端通过 401 + `WWW-Authenticate` + 受保护资源元数据完成授权服务器的自动发现；
- 通过授权码流程 + PKCE + `resource` 参数获取绑定到特定 MCP 服务器的 token；
- 服务端必须校验签名、有效期、issuer 和 audience，并禁止 token 透传；
- 对 Java 开发者来说，`spring-boot-starter-oauth2-resource-server` 加上自定义 audience 校验，就能覆盖服务端的主要工作量。

理解了"token 只为一个目标签发、服务器只接受为自己的 token"这条主线，剩下的问题都是工程配置层面的。

## 参考资料

- [MCP 规范 2025-06-18：Authorization](https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization)
- [MCP 规范 2025-06-18：Security Best Practices](https://modelcontextprotocol.io/specification/2025-06-18/basic/security_best_practices)
- [OAuth 2.1（IETF 草案 draft-ietf-oauth-v2-1-13）](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-v2-1-13)
- [RFC 8707：Resource Indicators for OAuth 2.0](https://www.rfc-editor.org/rfc/rfc8707)
- [RFC 9728：OAuth 2.0 Protected Resource Metadata](https://datatracker.ietf.org/doc/html/rfc9728)
- [RFC 8414：OAuth 2.0 Authorization Server Metadata](https://datatracker.ietf.org/doc/html/rfc8414)
- [RFC 7591：OAuth 2.0 Dynamic Client Registration Protocol](https://datatracker.ietf.org/doc/html/rfc7591)
- [Spring Security 文档：OAuth2 Resource Server](https://docs.spring.io/spring-security/reference/servlet/oauth2/resource-server/index.html)

> 说明：文中服务端与客户端示例基于 Spring Boot 3.x / Spring Security 6.x 的公开稳定 API 编写；涉及 Spring AI MCP 客户端与 `resource` 参数的集成方式，各框架支持程度仍在演进，请以所用版本的官方文档为准。
