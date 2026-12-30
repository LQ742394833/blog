---
title: AI Agent 出站网络工具安全入门：别让模型把任意 URL 变成内网探测器
description: 面向 Java 和 Spring Boot 初学者，讲清 Agent 使用 HTTP、浏览器和 Webhook 工具时如何防范 SSRF、危险重定向与数据外发。
date: 2026-08-25
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - SSRF
  - 安全
category: 安全、权限与合规治理
domain: security-governance
level: L3-进阶
articleType: deep-dive
---

# AI Agent 出站网络工具安全入门：别让模型把任意 URL 变成内网探测器

给 Agent 增加“读取网页”工具看起来很简单：模型给出 URL，Java 后端发起 HTTP 请求，再把正文交回模型。但只要 URL 能被用户、网页内容或模型间接影响，这个工具就不再只是一个爬虫，它还可能成为攻击者借用你服务器网络身份的代理。

典型后果包括访问云环境元数据地址、扫描内网管理端口、携带服务端凭据访问受保护接口，或把敏感数据发送到攻击者控制的域名。这类问题在 Web 安全中通常归入服务端请求伪造（SSRF）。Agent 让风险更隐蔽，是因为 URL 可能不是用户直接提交的，而是模型从邮件、搜索结果或另一项工具输出中提取出来的。

本文解决一个明确的工程问题：**怎样为 Spring AI Agent 提供联网能力，同时把“模型建议访问哪里”和“系统实际允许访问哪里”分开。**

## 一、为什么 Agent 的联网工具更容易踩坑

传统业务接口通常只调用代码中预先配置的下游地址，例如订单服务或支付网关。Agent 的通用 HTTP 工具却可能接收任意目标：

```text
用户任务
  -> 模型读取外部内容
  -> 模型生成 URL
  -> HTTP 工具从服务器网络发起请求
  -> 响应内容再次进入模型
```

这里至少存在三条不可信链路：

1. 用户可以直接要求访问一个地址；
2. 网页、邮件或文档中的间接提示注入可以诱导模型访问另一个地址；
3. 已允许的公网地址可以通过 HTTP 重定向或 DNS 变化转向内网地址。

因此，系统提示词里的“不要访问内网”只能帮助模型理解意图，不能充当安全边界。Spring AI 官方文档说明，模型返回的是工具调用请求，工具真正由应用侧执行；应用还可以接管工具调用循环。**执行权在 Java 应用手中，网络策略也必须在执行前由确定性代码和基础设施强制落实。**

## 二、小白先掌握四个核心概念

### 1. SSRF

SSRF 是攻击者让服务端替自己发起请求。危险不只来自 `localhost`，还包括 RFC 1918 私网地址、链路本地地址、云元数据服务、集群内部域名以及只对服务器开放的管理接口。

### 2. 域名白名单

白名单是明确列出业务允许访问的域名，例如只允许读取公司帮助中心和指定供应商文档。与“拒绝几个危险 IP”的黑名单相比，白名单更容易回答一个重要问题：这个 Agent 为什么需要访问这里？

域名判断必须按完整标签处理。允许 `example.com` 时，可以按业务决定是否允许 `docs.example.com`，但绝不能用简单的 `endsWith("example.com")`，否则 `evil-example.com` 也可能通过。

### 3. 地址解析与重定向复核

URL 中写的是域名，真正连接的是 DNS 解析出的 IP。校验域名之后，还要检查所有解析结果是否属于允许的公网地址范围。收到 `301`、`302`、`307` 或 `308` 时，新目标必须重新走完整策略，不能让 HTTP 客户端自动跟随。

### 4. DNS 重绑定与检查后使用时间差

应用先解析并检查 IP，HTTP 客户端稍后再次解析域名时，结果可能已经变化，这就是检查与使用之间的时间差。只在 Java 代码里调用一次 `InetAddress.getAllByName()` 并不能彻底消除风险。生产环境应让出口代理、服务网格或防火墙执行最终网络限制，并确保实际连接的是已经验证的目标。

## 三、适用场景与不适用场景

### 适合使用受控联网工具

- Agent 需要读取少量、已知供应商的公开文档；
- 企业研究助手需要访问经过审批的新闻或资料站点；
- Agent 需要调用固定 SaaS API，但具体资源路径由任务决定；
- Webhook 工具只允许向租户预先登记并验证过的端点发送事件。

### 不适合提供通用 HTTP 工具

- 任务只需要访问两个固定业务 API，此时应分别设计语义明确的工具；
- 运行环境能访问数据库管理网、云控制面或其他高价值内网；
- 业务无法维护允许域名、响应大小、内容类型和数据分级策略；
- 需求是完整浏览互联网，但尚未建设隔离浏览器、出口代理和恶意内容处理能力。

如果工具的真实能力只是“查询物流”，就提供 `queryShipment`，不要提供可以访问任意 URL 的 `httpGet`。工具越具体，权限边界越容易审计。

## 四、工程落地：用四层边界约束一次请求

| 层次 | 主要职责 | 不能替代什么 |
| --- | --- | --- |
| 工具契约 | 暴露业务语义，减少模型可选目标 | 不能阻止底层网络绕行 |
| 应用策略 | 校验协议、域名、端口、解析地址和重定向 | 不能彻底解决 DNS 时间差 |
| 网络出口 | 代理或防火墙仅允许批准目标，阻断内网与元数据网段 | 不能判断业务数据是否应该外发 |
| 响应治理 | 限制状态码、类型、大小、时长，并把正文标为不可信数据 | 不能把恶意网页变成可信指令 |

推荐的执行顺序如下：

```text
模型提出工具调用
  -> 根据当前任务选择允许域名集合
  -> 解析并规范化 URI
  -> 校验协议、用户信息、域名、端口
  -> 校验全部 DNS 解析结果
  -> 通过受控出口发起请求
  -> 每次重定向重新执行完整校验
  -> 限制响应类型、大小和读取时间
  -> 将结果作为不可信观察返回模型
```

## 五、Java 示例：策略判断放在工具执行边界

下面的示例展示应用层第一道门禁。它只允许 HTTPS 和明确域名，并拒绝常见的本机、私网、链路本地、多播及 IPv6 唯一本地地址。

```java
/**
 * Agent 出站请求目标策略。
 *
 * <p>适用于模型能够建议外部 URL 的 HTTP 工具。该策略负责应用层预检，
 * 核心协作对象是受控网络出口；它不能替代出口代理或防火墙。</p>
 */
public class AgentOutboundTargetPolicy {

    private final Set<String> allowedDomains;

    public AgentOutboundTargetPolicy(Set<String> allowedDomains) {
        this.allowedDomains = allowedDomains;
    }

    /**
     * 校验并返回允许访问的 HTTPS 目标。
     *
     * @param rawUrl 模型提出的原始目标地址
     * @return 通过协议、域名和解析地址校验的 URI
     * @throws IOException 域名解析失败时抛出
     * @throws IllegalArgumentException 目标不符合出站策略时抛出
     */
    public URI requireAllowed(String rawUrl) throws IOException {
        URI uri = URI.create(rawUrl).normalize();
        if (!"https".equalsIgnoreCase(uri.getScheme())) {
            throw new IllegalArgumentException("联网工具仅允许访问 HTTPS 地址");
        }
        if (uri.getUserInfo() != null || uri.getHost() == null) {
            throw new IllegalArgumentException("联网工具不允许 URL 携带用户信息，且必须包含有效域名");
        }
        if (uri.getPort() != -1 && uri.getPort() != 443) {
            throw new IllegalArgumentException("联网工具仅允许使用 HTTPS 默认端口");
        }

        String host = IDN.toASCII(uri.getHost()).toLowerCase(Locale.ROOT);
        boolean domainAllowed = allowedDomains.stream()
                .map(domain -> IDN.toASCII(domain).toLowerCase(Locale.ROOT))
                .anyMatch(domain -> host.equals(domain) || host.endsWith("." + domain));
        if (!domainAllowed) {
            throw new IllegalArgumentException("目标域名未进入当前任务的访问白名单");
        }

        // MAIN：所有解析结果都必须通过，不能只挑选其中一个看起来安全的地址。
        for (InetAddress address : InetAddress.getAllByName(host)) {
            byte[] bytes = address.getAddress();
            boolean ipv6UniqueLocal = bytes.length == 16 && (bytes[0] & 0xfe) == 0xfc;
            if (address.isAnyLocalAddress()
                    || address.isLoopbackAddress()
                    || address.isLinkLocalAddress()
                    || address.isSiteLocalAddress()
                    || address.isMulticastAddress()
                    || ipv6UniqueLocal) {
                throw new IllegalArgumentException("目标域名解析到了禁止访问的网络地址");
            }
        }
        return uri;
    }
}
```

这段代码故意不负责真正发送请求。生产环境中，HTTP 客户端应通过受控出口网关连接，并关闭自动重定向。出口网关还要设置连接超时、总时限、最大响应体、允许的媒体类型，以及最终可达网段。否则应用层校验和实际连接仍可能不是同一个目标。

Spring AI 工具可以把策略放在业务调用之前：

```java
/**
 * Agent 公共资料读取工具。
 *
 * <p>只读取当前任务批准域名中的公共文本资料，响应正文始终按不可信内容处理。</p>
 */
public class PublicDocumentTools {

    private final AgentOutboundTargetPolicy targetPolicy;
    private final ControlledOutboundGateway outboundGateway;

    public PublicDocumentTools(
            AgentOutboundTargetPolicy targetPolicy,
            ControlledOutboundGateway outboundGateway) {
        this.targetPolicy = targetPolicy;
        this.outboundGateway = outboundGateway;
    }

    /**
     * 读取经过出站策略批准的公共页面。
     *
     * @param url 待读取的公开 HTTPS 页面
     * @return 限制大小后的纯文本页面内容
     * @throws IOException 目标解析或网络请求失败时抛出
     */
    @Tool(description = "读取批准域名中的公开文本页面，不可用于访问内网或提交数据")
    public String readPublicPage(String url) throws IOException {
        URI target = targetPolicy.requireAllowed(url);
        // MAIN：网关关闭自动重定向，并对每一跳重新调用同一目标策略。
        return outboundGateway.getText(target, targetPolicy, 2 * 1024 * 1024);
    }
}
```

`ControlledOutboundGateway` 是这里的业务基础设施边界，不是为了形式完整而添加的一次性包装。它需要集中保证实际连接目标、重定向复核、响应上限和审计一致，通常还会对接企业出口代理。不同 HTTP 客户端的 DNS 固定与重定向配置差异较大，应按项目实际依赖实现并做安全测试。

## 六、别忽略数据外发方向

SSRF 关注“Agent 能访问哪里”，数据外发还要关注“Agent 能向那里发送什么”。即使目标域名合法，也不代表可以把会话全文、访问令牌或客户资料放入查询参数、请求头和请求体。

建议把读取与写入拆成不同工具：

- 公共页面读取工具只允许 `GET`，不接受自定义请求头；
- SaaS API 工具由服务端注入固定凭据，模型不能传入 `Authorization`；
- Webhook 工具只发送结构化白名单字段，不转发整段 Prompt 或工具轨迹；
- 凭据按目标服务绑定，禁止把 A 服务令牌带到重定向后的 B 域名；
- URL、域名、策略结果和响应摘要可以审计，敏感请求头与正文不得原样记录。

## 七、常见坑

### 1. 只拒绝 `localhost`

内网目标有多种表示方式，IPv4、IPv6、整数或混合编码都可能绕过字符串匹配。应使用标准 URI 和 IP 地址解析能力，并在网络出口层再次阻断。

### 2. 校验原始 URL 后允许自动重定向

初始域名安全，不代表 `Location` 指向的目标安全。每一跳都要重新规范化、解析和授权，并限制最大跳数。

### 3. 先请求，再检查最终地址

此时危险请求已经发生。策略必须在建立连接前执行，实际出口还要保证连接目标没有偏离已批准地址。

### 4. 用公共搜索工具代替访问控制

搜索 API 返回某个链接，不代表该链接已经通过你的网络策略。搜索结果和网页正文都属于不可信数据。

### 5. 把完整响应塞回上下文

超大响应会增加成本，也可能携带间接提示注入内容。应限制媒体类型和字节数，只提取任务所需文本，并在提示结构中明确标记为外部观察，而不是系统指令。

### 6. 日志记录完整 URL

URL 查询参数可能包含签名、令牌或个人信息。审计时优先记录规范化域名、路径模板、策略版本、响应状态和内容摘要，对查询参数做最小化处理。

## 八、实践建议与测试清单

上线前至少覆盖以下测试：

- 正常白名单域名可以访问；
- 相似恶意域名和白名单域名后缀欺骗被拒绝；
- `127.0.0.1`、`::1`、私网、链路本地和 IPv6 唯一本地地址被拒绝；
- 公网地址重定向到内网时，请求在第二跳建立连接前终止；
- DNS 返回多个地址且其中一个受限时，整体拒绝；
- 非 HTTPS、自定义端口、URL 用户信息和无效主机被拒绝；
- 超大响应、二进制内容、超时和过多重定向得到明确错误；
- 工具失败不会被模型解释成“页面不存在”或继续换编码绕过策略；
- 出口防火墙独立阻断元数据地址和内部网段，即使应用校验被错误修改也无法访问。

策略拒绝应该是确定性的终止或转人工原因，而不是提示模型“换一种 URL 写法再试”。安全规则不能变成模型反复试探的谜题。

## 总结

Agent 联网工具的核心边界不是“模型会不会乖乖访问正确网站”，而是“应用和网络是否只允许它访问必要目标”。一套可落地的方案应同时做到：工具能力具体化、域名白名单、DNS 与逐跳重定向复核、受控网络出口、响应限制和数据外发最小化。

对于只有固定下游的业务，优先提供语义明确的专用工具。确实需要通用联网能力时，把模型的 URL 当作候选参数，而不是执行命令；最终决定必须由 Java 策略与基础设施共同完成。

## 参考资料

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [OWASP Cheat Sheet Series：Server-Side Request Forgery Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)
- [Model Context Protocol：Security Best Practices](https://modelcontextprotocol.io/specification/2025-06-18/basic/security_best_practices)
- [RFC 9110：HTTP Semantics](https://www.rfc-editor.org/rfc/rfc9110.html)
