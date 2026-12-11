# MCP CIMD 客户端注册迁移研究笔记

> 调研时间：2026-12-11（Asia/Shanghai）
>
> 候选文章：**《MCP CIMD 客户端注册入门：DCR 退场后，用一个 HTTPS URL 连接多个授权服务器》**
> 读者：有 Java / Spring Boot 基础、正在接入远程 MCP OAuth 的开发者

## 一、为什么这个选题值得写

仓库已有《MCP 授权入门》，其中讲过 OAuth 角色、PKCE、`resource`、受保护资源发现和 DCR，但尚无文章专门解释 MCP `2026-07-28` 之后的客户端注册选择与迁移。现有文章中也未发现标题或正文专题覆盖 Client ID Metadata Documents（CIMD）。

这一主题对应一个明确的工程问题：远程 MCP 客户端要连接多个互不相识的授权服务器时，过去往往向每个授权服务器执行一次动态客户端注册（DCR），产生各自的 `client_id`、可能的客户端凭据和清理负担；新规范优先让客户端在稳定 HTTPS URL 发布一份元数据文档，并直接把该 URL 当作 `client_id`。

文章应把重点放在“怎样选、怎样迁、怎样安全托管元数据”，不要重复讲完整 OAuth 授权码流程。

## 二、已核验的规范事实

### 1. MCP 支持三种注册机制，并规定客户端选择优先级

MCP `2026-07-28` 客户端注册规范列出三种方式：预注册、CIMD、DCR。支持全部方式的客户端应依次：优先使用已经持有的预注册信息；授权服务器声明支持时使用 CIMD；否则在授权服务器提供 `registration_endpoint` 时回退 DCR；仍不可用则提示用户手工输入客户端信息。

来源：[MCP 2026-07-28 Client Registration](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/basic/authorization/client-registration.mdx)

### 2. DCR 已在 MCP 2026-07-28 中弃用，但仍用于向后兼容

官方授权教程明确说明：DCR 从协议版本 `2026-07-28` 起被弃用，新实现应采用 CIMD；现有客户端仍可在授权服务器不支持 CIMD时回退 DCR。弃用不等于当下立即移除，因此迁移期不能把“不支持 CIMD”直接当成协议错误。

来源：[MCP Authorization Tutorial（Client Registration Approaches）](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/docs/2026-07-28/tutorials/security/authorization.mdx)、[MCP 2026-07-28 发布说明](https://blog.modelcontextprotocol.io/posts/2026-07-28/)

### 3. CIMD 把 HTTPS 元数据 URL 本身作为 `client_id`

客户端在一个稳定 HTTPS URL 发布 JSON 文档，授权服务器收到 URL 形式的 `client_id` 后获取并校验文档。MCP 要求 URL 使用 HTTPS 且包含非根路径；文档至少包含 `client_id`、`client_name`、`redirect_uris`，其中 `client_id` 必须与文档 URL 做精确字符串匹配。授权服务器通过元数据字段 `client_id_metadata_document_supported: true` 宣告支持。

来源：[MCP 2026-07-28 Client Registration](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/basic/authorization/client-registration.mdx)、[OAuth Client ID Metadata Document draft-03](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-client-id-metadata-document-03)

### 4. CIMD 文档是公开元数据，不能放客户端秘密或私钥

IETF 草案规定，公开文档不得包含 `client_secret`、`client_secret_expires_at` 或基于共享对称秘密的客户端认证方式，也不得包含私钥；如需非对称客户端认证，只能发布 `jwks` 或 `jwks_uri` 等公钥材料。文章示例应使用公共客户端 + PKCE，或解释 `private_key_jwt`，不能把 secret 写进 JSON。

来源：[OAuth Client ID Metadata Document draft-03，第 4.1 节](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-client-id-metadata-document-03#section-4.1)

### 5. 重定向 URI 必须精确匹配，文档内容不能由请求输入动态拼接

授权服务器必须把授权请求中的重定向 URI 与元数据文档登记值精确比较；客户端不能让请求头、Cookie、路径或查询参数等不可信输入影响文档中的协议 URI、显示名称或其他安全敏感元数据。工程实现应提供静态、可审计的 JSON，而不是根据访问者动态生成不同内容。

来源：[OAuth Client ID Metadata Document draft-03，第 4.2、4.5 节](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-client-id-metadata-document-03)

### 6. 授权服务器获取 CIMD 会引入 SSRF 风险

IETF 草案要求授权服务器不得获取解析到特殊用途 IP 地址的 CIMD URL 或文档内引用 URL，生产环境不能为 loopback 放宽；获取文档时不得自动跟随 HTTP 重定向。授权服务器还应采用网络出口策略、协议白名单、超时与响应大小限制等措施。由此可推导：CIMD 简化客户端注册，却把“获取客户端声明”变成了授权服务器的新出站边界。

来源：[OAuth Client ID Metadata Document draft-03，第 6、10.7 节](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-client-id-metadata-document-03)

### 7. 授权服务器应按 HTTP 缓存语义缓存，但要限制有效缓存期

草案允许缓存已验证的客户端元数据，建议遵守 `Cache-Control`，同时由授权服务器设置最大与最小有效缓存期；错误、无效或畸形文档不得缓存。文档变更并非即时全网生效，迁移文章应提醒先并行兼容旧回调地址，再等待缓存窗口，而不是直接覆盖后立即下线旧地址。

来源：[OAuth Client ID Metadata Document draft-03，第 6.2 节](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-client-id-metadata-document-03#section-6.2)

### 8. Spring AI 当前 MCP Security 能力必须谨慎表述

Spring AI 当前参考文档把 MCP Security 标记为社区驱动、仍在演进，并明确写有“文档和 API 未来可能变化”。其授权服务器模块当前重点描述 DCR 和 Resource Indicators，且有 WebFlux 不支持、每个客户端支持所有 `resource` 标识等已知限制。文章不应虚构一个已经稳定存在的 Spring AI CIMD 配置属性；更稳妥的 Java 示例是展示元数据文档的静态托管、能力发现与注册策略接口，并把具体身份提供商配置标为需按产品版本核验。

来源：[Spring AI MCP Security](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-security.html)

## 三、建议文章结构

1. 场景：一个桌面/CLI Agent 要连接多家 MCP 服务，DCR 留下大量注册记录与凭据。
2. 小白概念：预注册、DCR、CIMD 分别是谁保存什么。
3. 选择顺序：预注册优先，CIMD 次之，DCR 仅作兼容回退，最后人工配置。
4. Spring Boot 落地：
   - 托管固定的 `/oauth/client-metadata.json`；
   - `client_id` 与公开 URL 完全一致；
   - 声明固定回调地址、授权码 + PKCE；
   - 客户端读取授权服务器元数据并按能力选择注册方式；
   - 注册与 token 缓存按授权服务器 issuer、资源和 client ID 隔离。
5. 安全边界：公开文档不放 secret；精确回调 URI；授权服务器防 SSRF；缓存与变更窗口；域名信任与同意页展示。
6. 迁移步骤：盘点 DCR 凭据 → 发布 CIMD → 验证 AS 支持字段 → 灰度优先 CIMD/保留 DCR 回退 → 观察回调与缓存 → 再清理旧注册。
7. 不适用：企业固定客户端优先预注册；纯服务账号可能继续使用管理员预注册的机密客户端；授权服务器不支持 CIMD 时不能强行切换。

## 四、建议代码边界

- 可给出 Spring MVC `@RestController` 返回固定 `Map<String, Object>` 或直接托管静态 JSON 的示例；生产更推荐静态、版本受控、带明确 `Cache-Control` 的文档。
- 可定义 `ClientRegistrationMode` 与一个线性的能力选择代码片段，但避免为了示例制造复杂策略层。
- 不应声称 Spring AI 2.1 已有某个未经官方文档确认的 CIMD 自动配置键。
- 不应把 IETF Internet-Draft 写成已发布 RFC；应明确截至 2026-12-11 仍是工作草案，字段和安全细节可能继续调整。

## 五、查重结论

该选题与现有《MCP 授权入门》存在基础概念衔接，但工程问题不同：旧文解释“远程 MCP 怎样做 OAuth 授权”，新文只解决“陌生客户端怎样被多个授权服务器识别，以及 DCR 弃用后怎样迁移”。只要正文不重复展开资源服务器、token audience 和完整授权码流程，即可形成独立文章。
