# Spring AI MCP HTTP 入口安全调研：Origin、Host 与 DNS 重绑定

## 推荐文章主题

**推荐标题：**《Spring AI MCP HTTP 入口安全入门：只绑定 localhost，为什么仍要校验 Origin 和 Host》

面向已有 Spring Boot 基础、准备把 MCP Server 通过 WebMVC/WebFlux 暴露给本机客户端或远程客户端的读者。主题聚焦 HTTP 传输入口，而不是重复介绍 MCP 生命周期、工具授权或通用出站网络安全。

## 选题价值与边界

- Spring AI 官方明确提示：HTTP MCP Server 的传输层本身不等于认证授权层；默认配置可能让网络可达的客户端枚举并调用工具、资源和提示词。
- 浏览器可借助 DNS 重绑定，让恶意网页向 `localhost` 或内网 MCP 服务发送请求。仅监听环回地址并不能替代 `Origin` 与 `Host` 校验。
- `CORS`、`Origin/Host` 校验、认证、授权解决的是不同问题：CORS 是浏览器响应读取策略；入口头校验阻断不可信来源/主机；认证确认身份；授权决定某身份能否执行具体工具。
- 本主题只讨论 HTTP 传输。STDIO Server 的安全边界是启动它的本地进程，不应机械套用浏览器 Origin 校验。

## 截至 2026-11-30 的核心事实

### 1. Spring AI 稳定版本与协议代际

- Spring AI 当前参考文档把 `2.1.0` 标为最新稳定版，`2.1.1-SNAPSHOT` 仍在开发。
- Spring AI 同时支持 Legacy（`2025-11-25` 及更早）与 Modern（`2026-07-28`）两代 MCP。Modern 是无握手、无协议会话的请求/响应模型；两代不能直接互通。
- Spring AI Modern Server 依赖 MCP Java SDK `2.2.0` 系列。Java SDK 文档提示 `io.modelcontextprotocol.modern` API 在 3.0 前可能于小版本中变化，因此文章示例必须标明版本，并避免声称所有 2.x 小版本 API 永久稳定。

### 2. Spring AI HTTP MCP 端点不是自动安全边界

- Spring AI Server Boot Starter 文档说明：MCP HTTP transport 有意保持认证无关，认证与授权应由 Spring Security 等独立安全层放在端点前面。
- 文档警告，默认端点可能允许任何网络可达客户端枚举并调用已注册能力；即使仅监听 localhost，也应保护端点。
- 对 Legacy Streamable HTTP、Stateless、SSE，MCP Java SDK 文档说明 HTTP transport 默认不校验 `Origin` 或 `Host`；需要显式设置 `DefaultServerTransportSecurityValidator`。
- 对 Modern `2026-07-28` transport，Java SDK `2.2.0` 文档给出的默认行为更严格但并不完整：没有 `Origin` 的非浏览器请求通过；只要带 `Origin` 就默认返回 403；`Host` 默认仍不校验。浏览器客户端需要显式加入允许的 Origin，同时应显式加入允许的 Host。

### 3. 为什么 Origin 与 Host 必须一起考虑

- 官方 TypeScript SDK 文档指出，浏览器会为跨源请求附带 `Origin`；Origin allowlist 配合 Host 校验可防护本地/开发 MCP Server 的 DNS 重绑定与跨站请求风险。
- `Origin` 缺失通常代表非浏览器客户端，因此官方实现允许其通过；这意味着 Origin 校验不是认证，命令行客户端仍必须由 Bearer Token、mTLS 或其他身份机制保护。
- `Host` 来自请求路由目标。若允许任意 Host，攻击者控制的域名可以在不同时间解析到本机/内网地址，绕过“服务只在 localhost”这一心理边界。
- allowlist 应列出真实部署主机和可信浏览器来源。不能为了“先跑起来”使用任意 Origin/Host；通配符只应在上游代理已经可靠验证同一字段时使用，并保留清晰的信任边界说明。

### 4. CORS 不能替代 MCP 入口校验

- CORS 决定浏览器是否允许前端脚本读取跨源响应，不能被当作服务端认证。
- 即使浏览器无法读取响应，请求仍可能到达端点并触发副作用，因此写工具仍需入口校验、认证、业务授权与幂等设计。
- 若确实有浏览器 MCP 客户端，应分别配置 MCP transport 的 allowed origins/hosts 与 Spring MVC/Security 的 CORS；二者的 allowlist 应来自同一受控配置，但不能混为一个机制。

## 建议的 Spring Boot / Spring AI 落地方案

### 分层顺序

1. **网络层**：生产端点只暴露在必要网络范围；远程 HTTP 使用 TLS，反向代理限制 Host。
2. **传输入口层**：在读取 JSON-RPC body 前校验 `Origin` 和 `Host`，不可信值直接 403。
3. **身份层**：通过 Spring Security Resource Server 校验 Bearer Token；不要把 Token 透传给下游 MCP Server。
4. **业务授权层**：在工具方法执行前，按当前用户、租户、资源和动作做权限判断。工具描述不是权限策略。
5. **审计层**：记录拒绝原因类别、工具名、主体和 traceId；不记录 Token、Cookie 或完整敏感参数。

### Legacy/Streamable HTTP 示例方向

文章可展示 MCP Java SDK transport builder 的核心配置思路：

```java
DefaultServerTransportSecurityValidator validator =
        DefaultServerTransportSecurityValidator.builder()
                .allowedOrigin("https://ai.example.com")
                .allowedHost("mcp.example.com")
                .build();

HttpServletStreamableServerTransportProvider transportProvider =
        HttpServletStreamableServerTransportProvider.builder()
                .mcpEndpoint("/mcp")
                .httpHeaderValidator(validator)
                .build();
```

注意：类名、包名和 builder 细节必须以项目实际使用的 MCP Java SDK 版本为准。若项目完全交给 Spring AI 自动配置，需核对当前版本是否暴露对应 customizer/transport bean；不要编造不存在的 `application.yml` 属性。

### Spring Security 示例方向

- 为 `/mcp/**` 单独建立 `SecurityFilterChain`，要求有效 OAuth2 Resource Server JWT。
- 使用 Token 的 `iss`、`aud`、过期时间和 scope/authority 校验身份与最小权限。
- 在业务工具内部从可信的认证上下文或 MCP transport context 获取主体，不接收模型传入的 `userId` 作为授权依据。
- 认证失败返回 401，身份已确认但权限不足返回 403；Origin/Host 入口拒绝同样使用 403，但观测指标应区分原因。

## 适用场景与不适用场景

### 适用

- Spring Boot MCP Server 通过 WebMVC/WebFlux 在本机、局域网或公网提供 HTTP 入口。
- 浏览器扩展、MCP App 或 Web 前端会直接访问 MCP endpoint。
- 服务部署在反向代理、API Gateway、Ingress 或多租户域名之后。

### 不适用或需调整

- 纯 STDIO MCP：应关注启动进程、工作目录、环境变量与本地权限，不存在 HTTP Origin/Host。
- 已由可信网关完成 Host/Origin 严格验证的场景：应用层可以避免重复实现，但必须有架构证据与回归测试，不能默认为网关已经处理。
- 非浏览器客户端：通常没有 Origin，仍必须依赖认证、授权、TLS 与网络隔离。

## 常见误区

1. **“绑定 127.0.0.1 就安全”**：恶意网页可借 DNS 重绑定尝试访问环回或内网服务。
2. **“配了 CORS 就安全”**：CORS 不是认证，也不保证副作用请求没有执行。
3. **“拒绝所有 Origin 最安全”**：会误伤合法浏览器客户端；应明确列出可信来源，而不是临时关闭验证。
4. **“允许 `*` 最省事”**：会使入口校验失去意义，尤其是 Host 与 Origin 同时放开时。
5. **“有登录就不用校验 Host/Origin”**：认证解决主体身份，DNS 重绑定和跨站来源属于另一条攻击路径。
6. **“同一个配置适用于所有 Spring AI/MCP SDK 版本”**：Legacy 与 Modern transport 默认行为不同，Modern API 在 3.0 前仍有演进风险。

## 需要在成文时明确的不确定性

- Spring AI 2.1.0 是当前稳定版，但官网默认链接可能指向 2.1.1-SNAPSHOT；引用时应优先使用明确版本页或在正文标记查询日期。
- Spring AI 自动配置是否直接开放 allowed Origin/Host 属性可能随小版本变化。若官方只给出 transport builder API，文章应明确采用显式 Bean/customizer，不得虚构配置键。
- 反向代理重写 `Host` 或使用 `X-Forwarded-Host` 时，最终被 transport 看见的头取决于容器和代理配置。应通过集成测试验证允许/拒绝矩阵，不凭拓扑图推断。

## 建议验证矩阵

| 请求 | 预期 |
| --- | --- |
| 无 Token、合法 Host、无 Origin | 401 |
| 合法 Token、非法 Host、无 Origin | 403 |
| 合法 Token、合法 Host、非法 Origin | 403 |
| 合法 Token、合法 Host、可信 Origin | 进入 MCP 处理 |
| 合法 Token、合法 Host、无 Origin 的 CLI | 进入 MCP 处理 |
| 浏览器预检 OPTIONS | 仅对配置过的来源、方法、头返回允许信息 |

## 一手参考资料

1. [Spring AI：MCP Server Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-server-boot-starter-docs.html)
2. [Spring AI：Model Context Protocol 概览](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/mcp/index.html)
3. [Spring AI：Using MCP Tools（版本状态）](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/tools/mcp.html)
4. [MCP Java SDK 2.2.0：Modern Server HTTP Security](https://java.sdk.modelcontextprotocol.io/2.2.0/server-modern/)
5. [MCP Java SDK：Legacy Server HTTP Transport Security](https://java.sdk.modelcontextprotocol.io/latest-snapshot/server/)
6. [MCP TypeScript SDK：Origin Validation](https://ts.sdk.modelcontextprotocol.io/v2/api/%40modelcontextprotocol/server/server/middleware/originValidation.html)
7. [MCP 官方博客：2026-07-28 Specification](https://blog.modelcontextprotocol.io/posts/2026-07-28/)
8. [Spring Security：Servlet OAuth2 Resource Server JWT](https://docs.spring.io/spring-security/reference/servlet/oauth2/resource-server/jwt.html)
9. [Spring Framework：Web MVC CORS](https://docs.spring.io/spring-framework/reference/web/webmvc-cors.html)
