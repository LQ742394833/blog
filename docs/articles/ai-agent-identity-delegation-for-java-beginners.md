---
title: AI Agent 身份与委托入门：Agent 调下游接口时，它到底是谁
description: 面向 Java 与 Spring Boot 开发者，讲清 Agent 调用下游业务系统时的三种身份模式、OAuth 2.0 令牌交换的委托语义，以及如何用 Spring Security 6.3 的 Token Exchange 把"代表谁"写进每一笔调用的审计链。
date: 2026-09-23
tags:
  - AI Agent
  - LLM
  - Security
  - OAuth
  - Spring Security
category: Agent 架构与编排
domain: agent-architecture
level: L3-进阶
articleType: deep-dive
---

# AI Agent 身份与委托入门：Agent 调下游接口时，它到底是谁

用户张三对客服 Agent 说："帮我把这笔订单退了。"Agent 调用退款系统创建退款单成功。三个月后审计问：这笔退款是谁发起的？系统里的答案是 `agent-service`——一个所有用户共享的服务账号。到底是张三授权的，还是别的什么人借道 Agent 操作的？答不出来。

这就是 Agent 系统里最容易被忽略的身份问题：Agent 自己不算人，它执行的每一笔调用背后都有一个"最终受益人"。Agent 用什么身份调用下游业务系统，决定了权限边界、审计追溯和事故定责能不能成立。本文面向有 Java / Spring Boot 基础、刚接触 Agent 开发的读者，讲清三种身份模式的取舍，以及如何用 OAuth 2.0 令牌交换（RFC 8693）把"代表谁"写进每一笔调用。

## 背景：服务账号太宽，用户凭据太险

先看两个常见的错误做法，它们都有真实的生产事故原型。

**做法一：全用超级服务账号**。给 Agent 一个 `agent-service` 账号，授予它能访问订单、退款、客户资料的全部权限。问题在于：这个账号的权限是所有用户请求的并集，任何一处提示注入、一次模型误判、一个越权请求，都会以这个账号的完整权限落地。安全领域把这叫"混淆代理人"（confused deputy）：一个有权限的主体被误导，替不该办事的人办了事。OWASP 的 Agentic 应用安全框架把"身份与访问管理失效"和"过度代理"列为核心风险类别，指的正是这类场景。

**做法二：直接转发用户凭据**。把用户登录 Web 应用时的 access token 原样塞进 Agent 调下游的请求头。问题更多：这个 token 的 audience 是 Web 应用而不是下游系统，下游要么不校验（等于没鉴权），要么拒绝（调用失败）；token 的 scope 是为 Web 会话签发的，通常远超下游所需；token 在 Agent 服务里留存，泄漏面扩大。

正确思路介于两者之间：**Agent 应该拿着"限定于本次任务、代表当前用户、短时效"的凭据去调下游**——这正是 OAuth 2.0 令牌交换要解决的标准问题。

## 核心概念：Subject、Actor 与令牌交换

### 委托链里的两个角色

RFC 8693 定义的 Token Exchange 里有两个关键输入，对应委托链上的两个主体：

| 概念 | 含义 | Agent 场景对应 |
| --- | --- | --- |
| Subject（subject_token） | 被代表的人，权限的最终来源 | 发起请求的终端用户，如张三 |
| Actor（actor_token） | 实际执行动作的一方 | Agent 服务本身 |

交换的结果是一张**新 token**：audience 指向下游系统，scope 只覆盖本次任务所需，并携带委托关系（谁代表谁）。下游系统收到调用时能同时看到两层信息：这是 `agent-service` 在**代表张三**执行——审计链从"一个共享账号"变成了"用户 + 代理"双层记录。

### 三种身份模式的对比

| 模式 | 权限边界 | 审计可追溯 | 主要风险 |
| --- | --- | --- | --- |
| 共享服务账号 | 全量用户并集，最宽 | 只能追到 `agent-service` | 混淆代理人，越权放大 |
| 直传用户 token | 为 Web 会话签发，错配 | 下游只看到用户，看不到代理 | audience 错配、scope 过宽、凭据留存 |
| 令牌交换委托 | 按任务签发，最窄 | 用户与代理双层可见 | 需要下游与 IdP 配合改造 |

第三种模式多一层工程成本（IdP 要支持 token exchange，下游要校验新 token），换来的是权限和审计两条链都正确。在 Agent 场景里，这笔成本几乎总是值得的——因为模型的不确定性放大了前两种模式的风险。

### 一条硬边界：身份选择不能交给模型

无论选哪种模式，有一条边界必须由代码持有：**用谁的身份调用哪个系统，是确定性代码根据"当前登录用户是谁"决定的，绝不能由模型在对话中决定或修改**。模型可以提议"创建退款单"，但"以张三的身份、带着 refund.write scope"这件事必须发生在安全代码里。本博客《Spring AI ToolContext 入门》讲过同一原则的会话内版本：租户与用户来自后端，不来自模型。

## 适用场景与不适用场景

### 适用场景

- Agent 会在下游系统产生副作用：创建退款、提工单、改配置、发通知。
- 多租户或多人使用同一个 Agent，下游需要区分"这次是谁的操作"。
- 合规要求操作可定责到人，共享账号审计过不了关。
- 下游系统支持 OAuth 2.0 鉴权，IdP 支持令牌交换（主流 IdP 均已支持，具体能力以你的 IdP 文档为准）。

### 不适用场景

- 只读公开数据、无用户归属的调用（天气、公共知识库）：直接用 Agent 自己的低权限客户端凭据即可，不需要委托。
- 下游系统只支持静态 API Key：先解决下游的鉴权能力问题，不要退回共享大权限账号——那只是把风险攒得更大。
- 内部单人使用的工具型 Agent：身份链路可以简化，但仍要回答"权限边界在哪"这个问题。

## 工程落地：用 Spring Security 6.3 做令牌交换

Spring Security 从 6.3 版本起内置了 token exchange 授权许可的支持，核心组件是 `TokenExchangeOAuth2AuthorizedClientProvider`，通过 `setSubjectTokenResolver` 与 `setActorTokenResolver` 分别声明被代表者和执行者。下面以"退款 Agent 调用退款系统"为例。

### 注册下游客户端与授权管理器

```java
package com.llcode.blog.agent.identity;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.oauth2.client.OAuth2AuthorizedClientManager;
import org.springframework.security.oauth2.client.OAuth2AuthorizedClientProvider;
import org.springframework.security.oauth2.client.OAuth2AuthorizedClientProviderBuilder;
import org.springframework.security.oauth2.client.OAuth2AuthorizedClientService;
import org.springframework.security.oauth2.client.TokenExchangeOAuth2AuthorizedClientProvider;
import org.springframework.security.oauth2.client.registration.ClientRegistration;
import org.springframework.security.oauth2.client.registration.ClientRegistrationRepository;
import org.springframework.security.oauth2.core.AuthorizationGrantType;

/**
 * 下游系统调用客户端配置。
 *
 * <p>核心协作对象：DefaultOAuth2AuthorizedClientManager 与
 * TokenExchangeOAuth2AuthorizedClientProvider。</p>
 */
@Configuration
public class RefundServiceClientConfig {

    /**
     * 声明下游退款系统的客户端注册。
     *
     * <p>授权许可为 token-exchange；scope 只申请退款动作所需，
     * 不申请下游系统的全量权限。tokenUri、clientSecret 等参数
     * 以实际 IdP 的接入文档为准。</p>
     */
    @Bean
    public ClientRegistration refundServiceRegistration() {
        return ClientRegistration.withRegistrationId("refund-service")
            .clientId("agent-service")
            .clientSecret("{加密注入，不写死在代码里}")
            .authorizationGrantType(AuthorizationGrantType.TOKEN_EXCHANGE)
            .tokenUri("https://idp.example.com/oauth2/token")
            .scope("refund.write")
            .build();
    }

    /**
     * 组装授权管理器。
     */
    @Bean
    public OAuth2AuthorizedClientManager refundServiceClientManager(
            ClientRegistrationRepository registrations,
            OAuth2AuthorizedClientService authorizedClientService) {
        OAuth2AuthorizedClientProvider providers = OAuth2AuthorizedClientProviderBuilder.builder()
            .provider(tokenExchangeProvider(authorizedClientService))
            .build();

        DefaultRefundClientManager manager = new DefaultRefundClientManager(registrations, authorizedClientService);
        manager.setAuthorizedClientProvider(providers);
        return manager;
    }

    /**
     * 配置令牌交换提供者。
     *
     * <p>委托约束：subject token 只能来自当前登录用户的既有会话，
     * 绝不来自模型输出或请求参数。</p>
     */
    private TokenExchangeOAuth2AuthorizedClientProvider tokenExchangeProvider(
            OAuth2AuthorizedClientService authorizedClientService) {
        TokenExchangeOAuth2AuthorizedClientProvider provider =
            new TokenExchangeOAuth2AuthorizedClientProvider();

        // MAIN：被代表者 = 当前登录用户；从用户的既有会话凭据换取下游委托 token。
        provider.setSubjectTokenResolver(context -> {
            String userName = context.getPrincipal().getName();
            OAuth2AuthorizedClient userClient =
                authorizedClientService.loadAuthorizedClient("crm-web", userName);
            if (userClient == null) {
                throw new IllegalStateException("当前用户无可用的会话凭据，无法发起委托调用");
            }
            return userClient.getAccessToken();
        });

        // MAIN：执行者 = Agent 服务自身；由客户端注册信息在令牌端点完成认证。
        return provider;
    }
}
```

### 在业务服务里发起委托调用

```java
package com.llcode.blog.agent.identity;

import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.client.OAuth2AuthorizeRequest;
import org.springframework.security.oauth2.client.OAuth2AuthorizedClient;
import org.springframework.security.oauth2.client.OAuth2AuthorizedClientManager;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;

/**
 * 退款委托服务。
 *
 * <p>把"以当前用户身份创建退款"封装成确定的代码路径，核心协作
 * 对象是 OAuth2AuthorizedClientManager 与下游 RestClient。</p>
 */
@Service
public class RefundDelegationService {

    private final OAuth2AuthorizedClientManager clientManager;
    private final RestClient refundRestClient;

    public RefundDelegationService(OAuth2AuthorizedClientManager clientManager,
                                   RestClient.Builder restClientBuilder) {
        this.clientManager = clientManager;
        this.refundRestClient = restClientBuilder
            .baseUrl("https://refund-service.internal.example.com")
            .build();
    }

    /**
     * 以当前登录用户的委托身份创建退款单。
     *
     * <p>业务约束：身份来自 SecurityContext，不来自模型；委托 token
     * 每次调用前经授权管理器获取或刷新，不在本服务内缓存。</p>
     *
     * @param orderNo 订单号
     * @return 下游退款系统的响应
     */
    public String createRefund(String orderNo) {
        // MAIN：委托的前提是当前请求有真实用户上下文，匿名调用直接失败。
        Authentication userAuth = SecurityContextHolder.getContext().getAuthentication();
        if (userAuth == null || !userAuth.isAuthenticated()) {
            throw new IllegalStateException("缺少用户身份上下文，拒绝发起委托调用");
        }

        OAuth2AuthorizeRequest authorizeRequest = OAuth2AuthorizeRequest
            .withClientRegistrationId("refund-service")
            .principal(userAuth)
            .build();

        // MAIN：授权管理器负责交换、缓存与过期重换，本服务只消费结果。
        OAuth2AuthorizedClient client = clientManager.authorize(authorizeRequest);
        if (client == null || client.getAccessToken() == null) {
            throw new IllegalStateException("令牌交换未产出有效凭据");
        }

        return refundRestClient.post()
            .uri("/api/refunds")
            .headers(h -> h.setBearerAuth(client.getAccessToken().getTokenValue()))
            .body(java.util.Map.of("orderNo", orderNo))
            .retrieve()
            .body(String.class);
    }
}
```

三个值得注意的工程细节：

- **身份来源固定在 SecurityContext**：`userAuth` 来自服务端会话，模型无论如何都改变不了"这次调用代表谁"。模型工具层的职责边界（它可以提议创建退款）与身份层（必须以当前用户身份）在此分叉。
- **委托 token 由授权管理器统一管理**：交换、缓存、过期重换都发生在 `OAuth2AuthorizedClientManager` 里，业务代码只消费结果，避免手写缓存把短时效凭据变成长期凭据。
- **下游必须校验新 token**：audience 是否指向本系统、scope 是否覆盖操作、委托关系是否成立。这与本博客《MCP 授权入门》里资源服务器校验 audience 的做法一脉相承——委托链的强度取决于最薄弱的一环。

## 与相关机制的区别：别把四件事混成一件

| 机制 | 身份链路 | 回答的问题 | 本博客对应文章 |
| --- | --- | --- | --- |
| 身份委托（本文） | 用户 → Agent → 下游业务系统 | Agent 调下游时代表谁 | 本文 |
| MCP 授权 | Agent 应用 → MCP 服务器 | Agent 凭什么访问 MCP 资源 | MCP 授权入门 |
| ToolContext | 会话内 → 工具执行 | 工具执行时如何拿到可信的用户与租户 | Spring AI ToolContext 入门 |
| 运行时能力授权 | 任务运行期内 | 一次登录能换多长的权限窗口 | AI Agent 运行时能力授权入门 |

四层各管一段：ToolContext 解决"工具执行时信谁"，运行时能力授权解决"权限窗口多长"，MCP 授权解决"怎么进 MCP 生态"，身份委托解决"怎么以正确身份落到下游业务系统"。生产系统通常四者并用，身份委托处在最外层的出口。

## 常见坑

### 1. 用全量权限服务账号跑所有用户请求

账号权限是所有用户请求的并集，任何一次误判都以最大权限落地，审计也只能追到账号名。**修正方式**：改用令牌交换，scope 按动作申请，调用带双层身份。

### 2. 用户 token 原样转发下游

audience 错配、scope 过宽、凭据在 Agent 侧留存，下游还无法区分"用户本人"和"Agent 代操作"。**修正方式**：进下游前先交换成面向下游的新 token，原 token 不出 Agent 服务边界。

### 3. 委托凭据长期缓存

把交换来的 token 存进应用级缓存，短时效凭据变成了长期凭据，用户权限变更也感知不到。**修正方式**：交给 `OAuth2AuthorizedClientManager` 统一管理过期与重换，业务层不自建缓存。

### 4. 下游只认调用方不认委托

下游校验了"是 `agent-service` 来的"，却不校验"代表谁"，审计链在最后一步断裂。**修正方式**：下游按标准校验 audience、scope 与委托声明，把"用户 + 代理"双双写进业务审计。

### 5. 让模型决定身份

模型在工具参数里"填"用户 ID，或者提示词被注入后改变了调用目标——身份就随对话漂移了。**修正方式**：身份是代码行为，来自 SecurityContext；工具签名里不出现用户身份类参数。

### 6. 为省事申请全量 scope

下游给 `agent-service` 开 `all:all`，令牌交换退化为换汤不换药。**修正方式**：每个下游客户端注册只声明该动作所需 scope，权限清单进代码评审。

## 实践建议

1. 先画清身份链路图：用户、Agent、每个下游系统之间的"谁代表谁"，再动手写代码。
2. 每个下游系统单独注册客户端，scope 最小化，禁止跨系统复用注册。
3. subject token 只从服务端会话取，身份参数不进模型工具签名。
4. 委托 token 的生命周期交给授权管理器，不自建缓存、不落日志。
5. 下游把"用户 + 代理"双层身份写入业务审计，与 Agent 侧的审计日志能对上账。
6. 用越权用例做回归：换一个用户会话，断言拿不到别人的数据。
7. 定期核对 IdP 与下游对令牌交换的支持状态，能力变化时同步更新接入文档——这类依赖以各官方文档的最新说明为准。

## 总结

Agent 身份问题的本质，是给"没有身份的执行者"建立可追溯的委托链：每一笔对下游的调用都同时记录用户与代理，权限按任务签发而不是按账号批发。工程上要守住四条边界：

- 身份由代码决定：subject 来自服务端会话，模型只能提议动作，不能指定身份。
- 凭据按需交换：进下游前换成 audience 对口、scope 最小、短时效的新 token。
- 生命周期托管：交换、缓存、过期重换交给授权管理器，不自建持久化。
- 链路两端都要校验：Agent 侧不转发原 token，下游侧验 audience、scope 与委托关系。

守住这条边界，Agent 才是一个可以被信任的代理人——它办的事，既能追溯到人，也越不出这个人的权限。

## 参考资料

- [RFC 8693：OAuth 2.0 Token Exchange](https://datatracker.ietf.org/doc/html/rfc8693)
- [Spring Security API：TokenExchangeOAuth2AuthorizedClientProvider](https://docs.spring.io/spring-security/site/docs/current/api/org/springframework/security/oauth2/client/TokenExchangeOAuth2AuthorizedClientProvider.html)
- [OWASP：Agentic AI 安全风险框架](https://genai.owasp.org/)
- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
