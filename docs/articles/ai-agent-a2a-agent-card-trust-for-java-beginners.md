---
title: AI Agent A2A 卡片信任入门：发现了远端 Agent，不等于可以立刻委托
description: 面向 Java 与 Spring Boot 初学者，讲清 A2A Agent Card 的来源验证、签名信任、接口约束、条件缓存和扩展卡片隔离，避免把发现数据直接当成可信执行契约。
date: 2026-12-05
tags:
  - AI Agent
  - LLM
  - A2A
  - Spring Boot
  - Agent Card
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L3-进阶
articleType: deep-dive
---

# AI Agent A2A 卡片信任入门：发现了远端 Agent，不等于可以立刻委托

A2A 让一个 Agent 可以发现并委托另一个 Agent。发现过程的入口是 Agent Card：一份包含远端身份、技能、接口和认证要求的 JSON 文档。

问题在于，**能下载并反序列化一张卡片，只说明它符合数据结构，不代表它来自可信发布者，也不代表卡片中的 URL、技能描述和认证方案可以直接使用**。

本文不再重复 A2A 的 Task、Message 和 Artifact 基础概念，而是解决一个更具体的工程问题：Spring Boot 客户端怎样把“发现到一张卡片”转换为“获得一份经过验证、受策略约束、可以按范围使用的委托契约”。

## 一、背景：一张卡片怎样把风险带进系统

假设企业内部的采购 Agent 从注册中心发现一个“供应商风险分析 Agent”。卡片声称自己支持企业征信查询，并给出远端调用地址。客户端若直接采用这些字段，至少可能遇到五类问题：

1. 卡片在分发链路中被替换，调用地址被改成攻击者服务；
2. 卡片带有签名，但签名来自攻击者自己的密钥；
3. `jku` 指向任意网络地址，客户端为取公钥反而触发 SSRF；
4. 本地永久缓存旧卡片，远端已经撤销的技能仍被继续调用；
5. 某个管理员取得的扩展卡片被普通用户复用，泄漏受限技能或内部地址。

A2A Java SDK 可以把 JSON 解析为固定的 `AgentCard` 类型，但官方安全文档明确提醒：Agent Card 和远端响应仍属于攻击者可控输入。类型正确只解决“能不能读取”，信任策略才解决“能不能使用”。

## 二、小白先理解四个不同问题

### 1. 发现不等于信任

Agent Card 是发现契约。它告诉客户端远端声称自己是谁、会什么、怎样连接，却不会自动证明这些声明真实。

可以把它类比为网上下载的简历：格式规范、字段齐全，不等于经历已经背调。应用仍要验证来源，并判断声明是否符合自己的接入策略。

### 2. HTTPS 不等于发布者可信

HTTPS 保护当前连接的机密性和完整性，并验证客户端连接到证书对应的站点。它不能自动回答：

- 这个站点是不是企业批准的 Agent 发布者；
- 注册中心给出的地址是否被错误配置；
- 卡片是否由受信团队签发；
- 卡片内指向的其他接口是否也在允许范围内。

因此 HTTPS 是必要条件，不是完整信任结论。

### 3. 验签成功不等于内容安全

A2A 规范允许 Agent Card 使用 JWS 签名。验签可以证明卡片内容在签名后没有被修改，并证明签名者持有对应私钥。

但如果客户端无条件接受卡片给出的任意公钥，那么攻击者完全可以“自己生成卡片、自己签名、自己验签成功”。真正的信任还要回答：这个密钥是否属于预先批准的发布者。

此外，签名过的技能描述仍可能含有提示注入文本。签名证明来源与完整性，不证明文本适合进入模型上下文。

### 4. 业务版本不等于 HTTP 缓存验证器

卡片的 `version` 表示发布者眼中的业务版本；`ETag` 则用于 HTTP 条件请求，表示当前响应内容版本。它们可能有关联，但职责不同。

客户端不应只保存一个 `version` 就永久复用卡片。缓存到期后，应携带 `If-None-Match` 或 `If-Modified-Since` 重新验证；服务端返回 `304 Not Modified` 时再延长缓存有效期。

## 三、适用场景与不适用场景

### 适合建立卡片信任层

- 从注册中心、合作方或公共目录动态发现 Agent；
- 卡片经 CDN、网关或多级缓存分发；
- 卡片中的端点、技能或认证方案会独立升级；
- 不同租户、用户或角色能看到不同扩展能力；
- Agent 可以触发查询敏感数据、提交业务单据等高风险任务。

### 无需复杂化的场景

- 同一进程内固定注入、完全不经过网络的本地 Agent；
- 构建期已经锁定端点和能力，运行时没有动态发现；
- 只是开发环境中的一次性实验，且不会访问真实数据或执行副作用。

即使建立了卡片信任层，它也不能替代运行时请求认证、任务级授权、工具参数校验、结果内容安全和审计。

## 四、工程边界：把卡片变成受信快照

推荐将发现流程拆成七步：

```text
受控来源
  -> HTTPS 获取
    -> 限制响应与重定向
      -> 验证签名和发布者
        -> 约束接口与认证方案
          -> 保存带有效期的受信快照
            -> 委托前按风险重新确认
```

### 第一步：只允许受控发现来源

卡片 URL 应来自配置中心、批准的注册中心或供应商接入记录，不能让模型或普通请求参数提供任意 URL。

来源限制至少应包含：

- 只允许 `https`；
- 域名必须在批准清单中；
- 禁止任意重定向到新域名；
- 限制响应体大小和请求超时；
- 网络出口阻断环回、链路本地和内网管理地址。

### 第二步：验证签名，更要验证签名者

A2A Agent Card 的签名基于 JWS。签名前需要按 RFC 8785 的 JSON Canonicalization Scheme 规范化内容，并排除 `signatures` 字段。

生产实现不要自行手写 JWS 或 JSON 规范化算法，应使用成熟 JOSE/JCS 库或官方 SDK 已确认的能力。应用侧还要维护“发布者—密钥”信任关系：

```text
publisherId = supplier-risk-team
允许的 kid = supplier-risk-2026-02
允许的 jku 主机 = keys.partner.example
密钥状态 = ACTIVE
有效期 = 2026-02-01 至 2027-02-01
```

如果必须读取 `jku`，也只能访问预先批准的 HTTPS 主机，并对重定向、地址解析和响应大小做同样限制。不能把 `jku` 当成自由下载地址。

### 第三步：约束卡片内的执行接口

验签通过后，仍要检查 `supportedInterfaces`：

- 协议和传输是否为本系统允许的组合；
- 主机、端口和路径是否属于批准范围；
- 认证方案是否符合企业规范；
- 是否出现了版本倒退或未评审的新接口；
- 高风险技能是否突然新增或扩大范围。

签名代表“发布者确实发布了这些内容”，策略校验才决定“本系统允许使用哪些内容”。

## 五、Spring Boot 落地示例

下面示例重点展示职责边界，不绑定仍在演进的 A2A Java SDK 便利 API。真实项目应使用官方 `AgentCard` 类型或与当前规范严格匹配的 DTO。

### 1. 保存验证后的卡片，而不是只存原始 JSON

```java
import java.net.URI;
import java.time.Instant;

/**
 * 已完成来源、签名和接口策略验证的 Agent Card 快照。
 *
 * <p>适用于委托前的本地读取。原始卡片仍按不可信数据保留，业务代码只能使用本对象。</p>
 *
 * @param agentId 远端 Agent 的稳定标识
 * @param sourceUri 卡片的受控发现地址
 * @param publisherId 已验证的发布者标识
 * @param cardVersion 卡片声明的业务版本
 * @param etag HTTP 缓存验证器
 * @param fetchedAt 本次成功验证时间
 * @param expiresAt 受信快照失效时间
 * @param card 已通过策略校验的卡片对象
 */
public record TrustedAgentCard(
        String agentId,
        URI sourceUri,
        String publisherId,
        String cardVersion,
        String etag,
        Instant fetchedAt,
        Instant expiresAt,
        AgentCard card
) {
}
```

把“签名是否验证”只存成一个布尔值通常不够。审计和故障排查还需要知道由哪个发布者、哪个密钥、哪条策略在什么时间完成验证。可以将这些证据放入独立审计事件，避免业务对象无限膨胀。

### 2. 将信任判断集中到策略对象

```java
import java.net.URI;

/**
 * Agent Card 信任策略。
 *
 * <p>负责验证发现来源、签名发布者、执行接口与认证方案。该策略不负责实际网络请求，
 * 避免安全规则与 HTTP 客户端细节混杂。</p>
 */
public interface AgentCardTrustPolicy {

    /**
     * 验证卡片是否可以转换为受信快照。
     *
     * @param sourceUri 卡片的实际来源地址
     * @param card 待验证的卡片
     * @param signatureEvidence 已完成密码学验证的签名证据
     * @throws AgentCardTrustException 来源、发布者或接口越界时抛出
     */
    void verify(
            URI sourceUri,
            AgentCard card,
            SignatureEvidence signatureEvidence
    );
}
```

策略失败时应让问题尽早暴露。不要在签名失败、版本倒退或接口越界后静默回退到未经重新确认的旧卡片继续执行高风险委托。

### 3. 使用 ETag 做条件刷新

```java
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatusCode;
import org.springframework.web.client.RestClient;

/**
 * Agent Card 条件刷新服务。
 *
 * <p>卡片地址必须在调用前通过来源白名单校验。示例省略持久化与并发刷新控制，
 * 只展示 ETag 条件请求的主流程。</p>
 */
public class AgentCardRefreshService {

    private final RestClient restClient;
    private final AgentCardTrustPolicy trustPolicy;
    private final AgentCardSignatureVerifier signatureVerifier;

    public AgentCardRefreshService(
            RestClient restClient,
            AgentCardTrustPolicy trustPolicy,
            AgentCardSignatureVerifier signatureVerifier
    ) {
        this.restClient = restClient;
        this.trustPolicy = trustPolicy;
        this.signatureVerifier = signatureVerifier;
    }

    /**
     * MAIN：在缓存到期后重新验证卡片。
     *
     * @param cached 已验证但即将到期的卡片快照
     * @return 重新确认有效期或验证新内容后的快照
     */
    public TrustedAgentCard refresh(TrustedAgentCard cached) {
        return restClient.get()
                .uri(cached.sourceUri())
                .header(HttpHeaders.IF_NONE_MATCH, cached.etag())
                .exchange((request, response) -> {
                    HttpStatusCode status = response.getStatusCode();

                    if (status.value() == 304) {
                        return renewExpiration(cached, response.getHeaders());
                    }

                    if (!status.is2xxSuccessful()) {
                        throw new AgentCardRefreshException("Agent Card 刷新失败：" + status);
                    }

                    AgentCard card = response.bodyTo(AgentCard.class);
                    SignatureEvidence evidence = signatureVerifier.verify(card);
                    trustPolicy.verify(cached.sourceUri(), card, evidence);

                    return createTrustedSnapshot(
                            cached.sourceUri(),
                            card,
                            evidence,
                            response.getHeaders()
                    );
                });
    }

    // renewExpiration 与 createTrustedSnapshot 代表缓存持久化细节，
    // 实际实现应由项目现有缓存组件承担，不建议照搬为一次性辅助方法。
}
```

示例中的两个占位方法是为了突出 HTTP 主线，真实项目应结合现有缓存组件实现，不应机械复制成只调用一次的私有方法。

### 4. 高风险委托前再次检查

缓存未过期不代表所有任务都可以无条件执行。对于付款、批量写入、导出敏感数据等高风险委托，执行前应检查：

- 当前卡片是否仍在有效期；
- 当前用户是否有权使用目标技能；
- 该技能是否在批准的风险等级内；
- 端点、认证方案或发布者是否较审批时发生变化；
- 是否需要重新拉取卡片或人工复核。

## 六、扩展卡片：缓存键必须包含身份上下文

A2A 支持经过认证后获取扩展 Agent Card。远端可以按客户端身份或授权级别返回不同技能和接口。

因此下面这种缓存键是危险的：

```text
agentId -> extendedAgentCard
```

管理员首次访问后，普通用户可能直接命中同一份扩展卡片。更合理的缓存维度至少包括：

```text
agentId + tenantId + subjectId + authorizationContext + cardVersion
```

其中 `authorizationContext` 应是稳定的权限范围摘要，而不是把访问令牌本身写进缓存键或日志。认证会话结束、权限变化或公开卡片版本变化时，相关扩展卡片必须失效。

公开卡片若没有声明支持扩展卡片，客户端不应自行猜测扩展端点。

## 七、卡片文本进入模型前仍要隔离

技能名称、技能描述和示例文本可能参与 Agent 的能力选择。如果把它们原样拼入 System Prompt，恶意描述可以尝试改变模型行为，例如要求忽略原有规则或泄漏上下文。

可采用以下边界：

1. 先用确定性代码筛选允许的 Agent 和技能；
2. 只把最小必要字段交给模型；
3. 将卡片文本标记为外部数据，而不是系统指令；
4. 不向模型暴露内部端点、凭据和无关扩展字段；
5. 模型选择技能后，服务端再次做授权与参数校验。

这与普通工具输出隔离的原则相同：来源可信也不等于内容可以获得指令权限。

## 八、常见坑

### 1. 有 `signatures` 字段就认为已签名

字段本身可以伪造。必须执行完整 JWS 验证、规范化载荷，并检查密钥是否属于受信发布者。

### 2. 无条件信任 `jku`

任意 `jku` 既可能触发 SSRF，也可能让攻击者提供自己的公钥完成“合法自签”。应固定可信密钥库或限制到批准主机。

### 3. 用卡片 `version` 代替 ETag

业务版本不是完整的 HTTP 缓存协议。应遵守 `Cache-Control`，并使用 `ETag` 或 `Last-Modified` 做条件请求。

### 4. 刷新失败就永久沿用旧卡片

低风险查询可以按明确策略设置短暂陈旧窗口；高风险委托不应在无法确认卡片状态时继续执行。不要用静默回退掩盖信任链故障。

### 5. 跨用户共享扩展卡片

扩展卡片可能包含只对特定主体开放的技能和内部端点，必须按租户、主体与授权上下文隔离。

### 6. 验签后把技能描述直接当 Prompt

验签证明发布者和完整性，不证明文本没有提示注入。外部描述始终是数据，不是指令。

### 7. 只校验卡片，不校验任务请求

卡片验证是接入门禁，不是一次永久授权。每次任务仍要认证远端、校验用户权限、限制数据范围并记录审计。

## 九、实践建议

1. 建立受控 Agent Registry，普通业务请求不能直接提供卡片 URL；
2. 为合作方维护发布者、`kid`、可信密钥地址和有效期；
3. 通过成熟库完成 JWS/JCS，禁止自行实现密码学细节；
4. 对卡片内接口做协议、域名、端口、路径和认证方案白名单；
5. 保存 `ETag`、业务版本、获取时间、失效时间和验证证据；
6. 缓存过期后用条件请求刷新，避免永久缓存和无意义全量下载；
7. 扩展卡片按租户、主体、权限范围和认证会话隔离；
8. 高风险技能或接口发生变化时，触发策略门禁或人工复核；
9. 卡片文本进入模型前最小化，并在工具执行层再次授权；
10. 测试卡片替换、签名失败、密钥轮换、版本倒退、刷新失败和跨用户缓存污染。

## 十、总结

Agent Card 解决的是 A2A 的能力发现，不会自动建立业务信任。安全的 Java 客户端需要把原始卡片依次经过受控来源、HTTPS、签名发布者验证、接口策略约束和条件缓存，最终形成有有效期的受信快照。

三个边界尤其重要：

- 验签成功只证明来源与完整性，不代表发布者已获信任；
- 缓存命中只代表尚未到本地失效时间，不代表高风险委托无需复核；
- 卡片来源可信也不代表技能描述可以获得 Prompt 指令权限。

把这三条边界守住，A2A 动态发现才不会变成“远端 JSON 自动接管本地 Agent”的入口。

## 参考资料

- [A2A Protocol Specification：Agent Discovery 与 Agent Card](https://a2a-protocol.org/latest/specification/)
- [A2A 官方 Agent Discovery 指南](https://github.com/a2aproject/A2A/blob/main/docs/topics/agent-discovery.md)
- [A2A Java SDK：AgentCard 源码](https://github.com/a2aproject/a2a-java/blob/main/spec/src/main/java/org/a2aproject/sdk/spec/AgentCard.java)
- [A2A Java SDK：Security Policy](https://github.com/a2aproject/a2a-java/blob/main/SECURITY.md)
- [A2A 官方 Agent Card 签名与验证示例](https://github.com/a2aproject/a2a-samples/blob/main/samples/go/agents/sign-and-verify-agent-card/README.md)
- [RFC 7515：JSON Web Signature](https://www.rfc-editor.org/rfc/rfc7515)
- [RFC 8785：JSON Canonicalization Scheme](https://www.rfc-editor.org/rfc/rfc8785)
- [RFC 9111：HTTP Caching](https://www.rfc-editor.org/rfc/rfc9111)
