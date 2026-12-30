---
title: MCP CIMD 客户端注册入门：DCR 退场后，用一个 HTTPS URL 连接多个授权服务器
description: 面向 Java 与 Spring Boot 初学者，讲清 MCP 客户端注册从 DCR 迁移到 CIMD 的选择顺序、元数据托管、安全边界与灰度步骤。
date: 2026-12-11
tags:
  - AI Agent
  - LLM
  - MCP
  - OAuth
  - Spring Boot
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L3-进阶
articleType: deep-dive
---

# MCP CIMD 客户端注册入门：DCR 退场后，用一个 HTTPS URL 连接多个授权服务器

远程 MCP 客户端在发起 OAuth 授权前，授权服务器必须先知道“你是谁、允许回调到哪里”。过去常见的做法是动态客户端注册（Dynamic Client Registration，DCR）：客户端每连接一家授权服务器，就注册一次并保存一套 `client_id`。

从 MCP `2026-07-28` 起，DCR 已被弃用，新实现优先采用 Client ID Metadata Documents（CIMD）：客户端在稳定的 HTTPS 地址发布公开元数据，并直接把这个 URL 当作 `client_id`。这样，一份身份文档可以被多个支持 CIMD 的授权服务器识别。

> 版本边界：本文依据 2026-12-11 可访问的 MCP `2026-07-28` 规范和 IETF CIMD draft-03。IETF 文档仍是工作草案，字段与安全要求可能继续变化；Spring AI MCP Security 也明确处于演进阶段。落地前必须按锁定版本重新核对，本文不会虚构尚未确认的 Spring AI 自动配置项。

## 一、背景：DCR 为什么会成为运维负担

假设一个 Java 桌面 Agent 要连接代码仓库、工单和知识库三家远程 MCP 服务。若三家各自使用不同的授权服务器，DCR 模式通常会产生：

1. 三次注册请求；
2. 三个不同的 `client_id`；
3. 可能存在的客户端凭据；
4. 三套凭据保存、轮换和注销流程；
5. 授权服务器中的大量临时注册记录。

当客户端实例、租户和授权服务器数量增加时，注册记录会快速膨胀。更麻烦的是，DCR 端点本身也是需要认证、限流、审计和防滥用的写入口。

CIMD 改变了身份建立方式：客户端不再先向每家授权服务器创建记录，而是公开一份可验证的 JSON 文档。授权服务器看到 URL 形式的 `client_id` 后，主动读取文档并校验回调地址等信息。

## 二、小白先理解三种注册方式

| 方式 | 谁提前配置 | 适合场景 | 主要代价 |
| --- | --- | --- | --- |
| 预注册 | 管理员在授权服务器登记客户端 | 企业内部固定系统、机密客户端 | 每家授权服务器都要人工管理 |
| CIMD | 客户端在 HTTPS URL 发布公开元数据 | 同一公共客户端连接多个陌生授权服务器 | 需要稳定域名，授权服务器需安全获取文档 |
| DCR | 客户端调用注册端点动态创建记录 | 兼容旧授权服务器 | 注册记录和凭据生命周期复杂 |

MCP 规范给出的选择顺序不是“永远使用 CIMD”，而是：

```text
已有预注册信息？
  ├─ 是：使用预注册
  └─ 否：授权服务器声明支持 CIMD？
          ├─ 是：使用 CIMD
          └─ 否：提供 registration_endpoint？
                  ├─ 是：兼容回退 DCR
                  └─ 否：提示用户手工配置
```

DCR 被弃用不等于立刻删除。迁移期内，授权服务器不支持 CIMD 时仍可回退 DCR；客户端不能把这种情况直接当成协议错误。

## 三、CIMD 到底怎样工作

客户端把元数据发布在一个稳定、非根路径的 HTTPS URL，例如：

```text
https://agent.example.com/oauth/client-metadata.json
```

这个完整 URL 同时就是 OAuth `client_id`。文档可以写成：

```json
{
  "client_id": "https://agent.example.com/oauth/client-metadata.json",
  "client_name": "LLCoding Desktop Agent",
  "redirect_uris": [
    "https://agent.example.com/oauth/callback"
  ],
  "grant_types": [
    "authorization_code"
  ],
  "response_types": [
    "code"
  ],
  "token_endpoint_auth_method": "none"
}
```

授权服务器至少要核对：

- `client_id` 与文档 URL 完全一致；
- 授权请求的 `redirect_uri` 与登记值精确匹配；
- 元数据字段合法，且客户端认证方式符合策略；
- URL、解析后的地址和文档引用没有触发 SSRF 风险。

授权服务器通过自身元数据中的以下字段声明支持 CIMD：

```json
{
  "client_id_metadata_document_supported": true
}
```

## 四、Spring Boot 怎样托管元数据

生产环境更适合把文档作为版本受控的静态资源，由网关或静态站点提供。下面用 Spring MVC 展示核心字段，重点是内容固定、可审计，不能根据请求头、Cookie 或查询参数动态拼接。

```java
package com.llcoding.agent.oauth;

import java.util.List;
import java.util.Map;

import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * MCP 客户端公开元数据控制器。
 *
 * <p>适用于公共客户端通过 CIMD 向授权服务器声明固定身份、名称和回调地址的场景。
 * 元数据属于公开信息，不得包含客户端密钥、私钥或用户凭据。</p>
 */
@RestController
public class McpClientMetadataController {

    private static final String CLIENT_ID =
            "https://agent.example.com/oauth/client-metadata.json";

    /**
     * 返回固定且可审计的 CIMD 文档。
     *
     * @return 包含客户端标识、名称、回调地址与授权类型的公开元数据
     */
    @GetMapping("/oauth/client-metadata.json")
    public ResponseEntity<Map<String, Object>> metadata() {
        // MAIN：文档内容必须保持稳定，client_id 必须与公开访问 URL 完全一致。
        Map<String, Object> metadata = Map.of(
                "client_id", CLIENT_ID,
                "client_name", "LLCoding Desktop Agent",
                "redirect_uris", List.of("https://agent.example.com/oauth/callback"),
                "grant_types", List.of("authorization_code"),
                "response_types", List.of("code"),
                "token_endpoint_auth_method", "none"
        );

        return ResponseEntity.ok()
                .cacheControl(CacheControl.noCache())
                .body(metadata);
    }
}
```

示例选择公共客户端和授权码 + PKCE 的方向，因此认证方式是 `none`。真实授权流程仍必须生成高熵 `state`、使用 PKCE，并按 MCP 授权规范传递资源标识；CIMD 只解决客户端如何被识别，不替代 OAuth 的其他安全机制。

如果使用 Java 8，`Map.of` 和 `List.of` 不可用，应换成项目已有的集合构造方式。本文使用它们只是让示例集中表达协议字段，不代表 Spring AI 已提供相同 DTO。

## 五、客户端如何选择注册模式

客户端发现授权服务器元数据后，可以在主流程中线性选择，不必为简单判断制造复杂策略层：

```java
/**
 * 选择 MCP OAuth 客户端注册方式。
 *
 * @param preRegisteredClientId 已由管理员配置的客户端标识，没有时为 null
 * @param metadata 授权服务器元数据
 * @return 当前授权服务器应使用的注册方式
 */
public ClientRegistrationMode selectRegistrationMode(
        String preRegisteredClientId,
        AuthorizationServerMetadata metadata) {
    // MAIN：预注册信息具有最高优先级，不能被远端能力发现结果覆盖。
    if (preRegisteredClientId != null) {
        return ClientRegistrationMode.PRE_REGISTERED;
    }
    if (metadata.isClientIdMetadataDocumentSupported()) {
        return ClientRegistrationMode.CIMD;
    }
    if (metadata.getRegistrationEndpoint() != null) {
        return ClientRegistrationMode.DCR;
    }
    return ClientRegistrationMode.MANUAL;
}
```

这里不应给缺失能力“猜一个默认值”。进入 `MANUAL` 后应明确暂停授权流程，请用户或管理员提供注册信息，而不是静默使用错误的 `client_id`。

注册结果、授权码状态和令牌缓存还要按授权服务器、资源与客户端标识隔离。不能因为多个服务器都认识同一个 CIMD URL，就把不同服务器签发的 Token 混用。

## 六、适用场景与不适用场景

### 适用场景

- 桌面端、CLI 或 Web 公共客户端需要连接多家远程 MCP 服务；
- 客户端拥有稳定 HTTPS 域名，能够长期维护回调地址；
- 希望减少每个授权服务器上的动态注册记录；
- 授权服务器明确声明支持 CIMD。

### 不适用场景

- 企业内部固定服务：管理员预注册通常更可控；
- 纯后端机密客户端：可能更适合预注册并使用安全的非对称认证；
- 没有稳定 HTTPS 地址的本地实验客户端；
- 授权服务器尚未支持 CIMD，且仍只提供 DCR；
- 需要把客户端秘密藏在元数据文档中的场景——公开文档根本不适合保存秘密。

## 七、最重要的安全边界

### 1. 公开文档绝不能保存 secret 或私钥

CIMD URL 可被任何人访问。文档不能包含 `client_secret`、`client_secret_expires_at`、对称共享密钥认证方式或私钥。如需非对称客户端认证，只能发布 `jwks` 或 `jwks_uri` 指向的公钥材料。

### 2. 回调 URI 必须精确匹配

不要做前缀匹配、通配域名或“同域即可”的宽松判断。攻击者一旦把授权码导向自己控制的路径，就可能接管授权结果。

### 3. 授权服务器获取文档时必须防 SSRF

CIMD 把“注册写入口”变成了“授权服务器主动访问 URL”。授权服务器至少应：

- 只允许 HTTPS；
- 拒绝解析到特殊用途、内网和回环地址的目标；
- 生产环境不为 loopback 放宽；
- 不自动跟随 HTTP 重定向；
- 限制连接时间、读取时间和响应大小；
- 对文档引用的 `jwks_uri` 等 URL 重新执行同等校验；
- 通过受控网络出口访问外部地址。

### 4. 元数据不能由不可信请求动态决定

不能根据 `Host`、`X-Forwarded-Host`、Cookie 或查询参数生成 `client_id` 与回调地址。错误的代理头信任配置可能让攻击者改变授权服务器看到的客户端身份。

### 5. 缓存意味着变更不会瞬时生效

授权服务器可以按 HTTP 缓存语义保存已验证元数据，并设置自己的最大、最小缓存期。因此修改回调地址时，应先让新旧地址并行可用，等待缓存窗口和访问日志稳定后再下线旧地址。

## 八、从 DCR 迁移到 CIMD 的落地步骤

1. 盘点现有授权服务器、DCR `client_id`、回调地址和凭据保存位置。
2. 在稳定 HTTPS 非根路径发布固定 CIMD 文档。
3. 验证 `client_id` 与文档 URL 完全一致，回调 URI 可用且精确登记。
4. 读取授权服务器元数据，只对明确声明支持 CIMD 的服务器启用新方式。
5. 灰度调整客户端选择顺序：预注册 → CIMD → DCR → 人工配置。
6. 保留 DCR 回退并分别观测注册方式、授权成功率、回调错误和 Token 隔离情况。
7. 修改元数据时保留新旧回调地址，覆盖授权服务器缓存窗口。
8. 确认旧客户端和旧授权服务器不再使用后，再按各服务器流程清理 DCR 记录与凭据。

不要先删除旧 DCR 记录再发布 CIMD。授权服务器支持度、缓存和客户端版本都可能让这种“一刀切”迁移中断现有授权。

## 九、常见坑

### 坑 1：看到 DCR 被弃用，就立即删除兼容逻辑

弃用代表新实现不再优先采用，不代表所有服务已经支持替代机制。应以授权服务器元数据为准。

### 坑 2：把任意 URL 当成 client_id

CIMD 要求稳定 HTTPS URL，并且 `client_id` 字段必须与文档 URL精确一致。短链、会跳转的地址和根路径都不适合作为身份锚点。

### 坑 3：把 client_secret 写进 JSON

这是公开文档，秘密写进去就不再是秘密。公共客户端使用 PKCE；需要机密客户端时优先考虑管理员预注册和合适的客户端认证方式。

### 坑 4：为了多租户动态改 redirect_uris

同一 URL 针对不同访问者返回不同安全元数据，会破坏可审计性并引入缓存混乱。租户边界应在明确的客户端身份设计中解决。

### 坑 5：CIMD 相同就共用 Token

Token 仍属于特定授权服务器和资源。缓存键至少要包含授权服务器身份、资源和客户端身份，不能跨服务器复用。

### 坑 6：宣称 Spring AI 已自动完成 CIMD

当前 Spring AI MCP Security 文档仍标记为演进中的社区能力，重点描述的注册能力仍包含 DCR。没有核验到稳定 API 前，应把能力发现与注册选择放在自己的适配层。

## 十、实践建议

1. 将 CIMD 文档纳入代码审查、版本控制和安全扫描。
2. 使用稳定域名与非根 HTTPS 路径，避免重定向和短链。
3. 为文档变更建立发布窗口，不要假设缓存立即失效。
4. 在日志中记录注册模式和授权服务器标识，但不要记录授权码、Token 或 PKCE verifier。
5. 为预注册、CIMD、DCR 回退和人工配置四条分支分别编写测试。
6. 授权服务器侧把 CIMD 抓取视为高风险出站访问，实施 SSRF 防护。
7. 升级 MCP 规范、身份提供商或 Spring AI 版本时，重新核对能力字段和 API。

## 十一、总结

CIMD 的价值不是“把 DCR 换个接口”，而是把客户端身份变成一个公开、稳定、可验证的 HTTPS 文档：

1. 已有预注册信息时仍优先使用；
2. 授权服务器明确支持时使用 CIMD；
3. 不支持时保留 DCR 兼容回退；
4. 文档只放公开元数据，绝不保存秘密或私钥；
5. 授权服务器必须把文档获取纳入 SSRF 防护；
6. 迁移要考虑缓存、回调并行期和旧注册清理时机。

对于需要连接多家远程 MCP 服务的公共客户端，CIMD 能显著简化注册生命周期。但它没有消除安全责任，只是把风险从“动态创建客户端”转移到了“公开身份文档的真实性、稳定性和安全获取”。

## 参考资料

- [MCP 2026-07-28 Client Registration](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration)
- [MCP Authorization Tutorial](https://modelcontextprotocol.io/docs/tutorials/security/authorization)
- [MCP 2026-07-28 Release](https://blog.modelcontextprotocol.io/posts/2026-07-28/)
- [OAuth Client ID Metadata Document draft-03](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-client-id-metadata-document-03)
- [Spring AI MCP Security](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-security.html)
