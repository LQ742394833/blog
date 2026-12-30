---
title: Spring AI 调用限流与重试入门：别让 429 和超时拖垮你的 Java AI 接口
description: 面向有 Java 和 Spring Boot 基础、但 AI 工程经验较少的读者，系统讲清 Spring AI 调用为什么容易遇到 429、超时和雪崩，以及如何用 Spring AI 与 Resilience4j 做分层重试、限流和熔断治理。
date: 2026-06-14
tags:
  - Spring AI
  - Spring Boot
  - Resilience4j
  - 限流
  - 重试
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L2-实战
articleType: practice
---

# Spring AI 调用限流与重试入门：别让 429 和超时拖垮你的 Java AI 接口

很多 Java 开发者第一次把 Spring AI 接进业务系统时，最先跑通的往往不是最难的部分。

真正到了联调、压测、上线阶段，问题才会集中暴露出来：

- 用户一多就开始报 `429 Too Many Requests`
- 某次模型响应慢，接口线程被长时间占住
- 上游模型服务偶发超时，结果你这边连续重试把问题放大了
- Controller 里直接调 `ChatClient`，一旦外部服务抖动，整个应用都跟着抖

这类问题和传统 HTTP 下游治理很像，但 AI 调用又有几个额外特点：

- 单次请求更贵，失败重试的成本更高
- 提示词和上下文更大，超时与限流更容易出现
- 流式输出、工具调用、RAG 检索会把一次“问答”变成一串外部动作
- 模型提供商的限额通常和账号、项目、模型、并发、Token 都有关，不是一个固定阈值能概括

所以，AI 接口绝对不能只停留在“能调通模型”这一步。  
你还要考虑：**什么时候该重试，什么时候不该重试，系统每秒最多放行多少调用，连续失败后要不要临时熔断。**

本文面向有 Java / Spring Boot 基础、但 AI 工程经验较少的读者，重点讲清：

- 为什么 AI 调用特别容易遇到限流和超时问题
- Spring AI 自带的重试能力适合解决什么问题
- 为什么工程上还需要额外的限流、熔断和超时治理
- 如何用 Spring AI + Resilience4j 做一套适合新手落地的方案
- 常见误区是什么，哪些失败不能盲目重试

## 背景与问题

先看一个非常常见的业务场景。

你做了一个基于 Spring Boot 的问答接口：

1. 前端把用户问题传进来。
2. 后端补充系统提示词、上下文、可能还有检索结果。
3. `ChatClient` 调模型生成回答。
4. 再把结果返回给前端。

在单机自测时，它通常工作正常；但一旦进入真实流量，马上会出现三类问题。

### 1. 上游限流

模型服务通常都会做使用配额和速率限制。  
OpenAI 官方帮助中心明确说明，API 使用受到速率限制；并且这些限制可能按更短时间片执行，例如“按分钟看似够用，但按秒突发仍会被限流”。

这意味着什么？

- 不是只有“总量超了”才会报错
- 瞬时突发也会触发 `429`
- 失败请求本身也可能继续占用你的限额

如果你的后端在一秒内突然并发发出很多模型请求，即使平均值看起来没超，也可能被拦住。

### 2. 上游慢响应

大模型的响应时间通常比传统数据库查询、缓存读取更长。

尤其在下面这些场景里更明显：

- Prompt 很长
- 带了较多检索片段
- 开启了工具调用
- 模型本身正处于繁忙时段
- 输出内容很长，或者使用了流式生成

如果你没有做超时和隔离，调用线程会被长时间占住，Tomcat 或业务线程池很快就会被拖慢。

### 3. 错误重试放大

很多开发者一看到失败，就本能地“多试几次”。

问题在于，不是所有错误都适合重试：

- `429` 有时适合退避后重试，但不适合无限重试
- `500`、`502`、`503`、`504` 一般可以有限重试
- `400`、`401`、`403`、`404`、`422` 这类错误，很多时候是参数、权限或请求格式问题，重试通常没有意义
- 提示词本身写错、工具参数构造错误、业务前置数据缺失，也不该用重试掩盖

AI 系统里最危险的不是“失败”，而是**把本来偶发的问题，靠错误重试放大成持续雪崩**。

## 先讲清楚几个核心概念

很多初学者会把“超时、重试、限流、熔断”混成一件事。  
实际上它们解决的是不同层面的问题。

| 概念 | 解决什么问题 | 典型信号 | 常见误区 |
| --- | --- | --- | --- |
| 超时 | 单次调用太慢 | 请求长期不返回 | 只配超时，不做后续治理 |
| 重试 | 短暂性失败 | 429、5xx、偶发网络错误 | 把所有异常都重试 |
| 限流 | 控制请求进入速度 | 瞬时并发过高 | 只看分钟总量，不看秒级突发 |
| 熔断 | 连续失败时临时拒绝新请求 | 错误率或慢调用率过高 | 熔断后还继续大规模请求 |
| 隔离 / 舱壁 | 防止下游故障拖垮整个应用 | 线程或并发资源被占满 | 以为有重试就不需要隔离 |

你可以这样理解它们的关系：

- **超时** 是给单次调用设边界
- **重试** 是判断这次失败要不要再试一次
- **限流** 是控制系统每秒最多放多少请求进去
- **熔断** 是当下游明显不健康时，暂时别再打它

## Spring AI 已经提供了什么

截至 **2026-06-14** 我查阅的 Spring AI 官方稳定文档，Spring AI 的 `ChatClient` 仍然是当前最推荐的调用入口之一，适合按 Spring 开发者熟悉的方式组织提示词、顾问链和模型请求。

同时，Spring AI 官方 OpenAI Chat 文档也明确给出了 **`spring.ai.retry`** 这一组重试配置属性，包括：

- `max-attempts`
- `backoff.initial-interval`
- `backoff.multiplier`
- `backoff.max-interval`
- `on-client-errors`
- `on-http-codes`
- `exclude-on-http-codes`

这说明一个很重要的事实：

**Spring AI 本身就考虑到了模型调用的瞬时失败与退避重试问题。**

但这还不够。

因为 `spring.ai.retry` 主要解决的是“**某一次模型调用失败后，底层要不要按规则再试几次**”；  
它并不等价于完整的应用治理，尤其不等价于：

- 入口限流
- 熔断
- 调用隔离
- 基于业务优先级做配额控制
- 统一监控整个 AI 调用链

所以更合适的工程思路是：

1. **用 Spring AI 处理模型调用本身。**
2. **用应用层治理组件处理限流、熔断、超时、指标和异常边界。**

对 Spring Boot 团队来说，这一层通常用 Resilience4j 最顺手。

## 适用场景与不适用场景

### 适合做限流与重试治理的场景

- 你的 AI 接口已经面向真实用户，不再只是本地 Demo
- 你有并发流量，或者计划接入多个业务入口
- 你的模型调用成本较高，不能允许随意重试
- 你需要和传统 Spring Boot 监控、Actuator、Prometheus 体系对齐
- 你已经遇到过 429、超时、偶发 5xx 或上游慢响应

### 不适合一上来就堆满所有治理组件的场景

- 你还在做本地单人实验，只是验证 Prompt 是否有效
- 你连失败类型都还没分类，就想先加 5 层防护
- 你准备通过“兜底默认文案”掩盖真实故障

对小白来说，最稳妥的顺序不是“一次上全套”，而是：

1. 先把失败分类搞清楚。
2. 再补最关键的超时、有限重试和入口限流。
3. 最后根据压测和线上指标决定是否引入熔断、隔离和更细粒度配额。

## 一套适合 Spring Boot 新手的落地思路

如果你要做第一版治理，我建议按下面的思路分层。

### 第一层：先用 Spring AI 自带重试，解决短暂性失败

如果你使用 OpenAI 适配器，可以先配置一版保守的 `spring.ai.retry`。

```yaml
spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      chat:
        model: gpt-4o-mini
    retry:
      max-attempts: 3
      backoff:
        initial-interval: 2s
        multiplier: 2
        max-interval: 10s
      on-http-codes:
        - 429
        - 500
        - 502
        - 503
        - 504
      exclude-on-http-codes:
        - 400
        - 401
        - 403
        - 404
        - 422
```

这段配置想表达的不是“官方推荐固定数值”，而是两个原则：

- **把重试范围收窄到明显更像瞬时故障的错误**
- **让重试次数尽量小，避免把成本和延迟叠上去**

这里要特别注意：

1. 不同提供商、不同账号层级、不同模型的限额不同，不能照抄别人的数字。
2. 只要你开始重试，就要把“额外延迟”和“额外成本”算进去。
3. 如果你的应用外层还会再重试，就不能把这里配得太激进。

### 第二层：在应用层加限流、熔断和监控

Spring AI 负责“怎么调模型”，应用层还要负责“放多少请求进去、连续失败时怎么办”。

对 Spring Boot 3 项目，Resilience4j 官方文档提供了 `resilience4j-spring-boot3` Starter，并支持通过 `application.yml` 配置 `Retry`、`RateLimiter`、`CircuitBreaker` 等组件。

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>
    <dependency>
        <groupId>io.github.resilience4j</groupId>
        <artifactId>resilience4j-spring-boot3</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-actuator</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-aop</artifactId>
    </dependency>
</dependencies>
```

然后可以先给 AI 问答服务准备一组最小治理配置：

```yaml
resilience4j:
  ratelimiter:
    instances:
      aiChatRateLimiter:
        limitForPeriod: 5
        limitRefreshPeriod: 1s
        timeoutDuration: 0
        registerHealthIndicator: true
  circuitbreaker:
    instances:
      aiChatCircuitBreaker:
        slidingWindowType: COUNT_BASED
        slidingWindowSize: 20
        minimumNumberOfCalls: 10
        failureRateThreshold: 50
        slowCallRateThreshold: 50
        slowCallDurationThreshold: 8s
        waitDurationInOpenState: 30s
        registerHealthIndicator: true
  retry:
    instances:
      aiChatRetry:
        maxAttempts: 2
        waitDuration: 500ms
        enableExponentialBackoff: true
        exponentialBackoffMultiplier: 2

management:
  health:
    circuitbreakers:
      enabled: true
    ratelimiters:
      enabled: true
  endpoints:
    web:
      exposure:
        include: health,metrics,prometheus
```

这组配置的核心思路是：

- `RateLimiter` 先挡住秒级突发流量
- `CircuitBreaker` 在持续失败或持续慢调用时主动降压
- `Retry` 只做极小范围补偿，不做长链路赌博

### 第三层：把模型调用收口到独立服务，不要在 Controller 里散着写

这是很多新手最容易忽略的结构问题。

如果你在多个 Controller、多个业务类里直接拼 `ChatClient.prompt()`，后面想统一限流、统一打点、统一异常分类会非常痛苦。

更稳妥的做法是：**把模型调用集中到一个明确的应用服务里。**

```java
package com.llcoding.blog.ai.service;

import io.github.resilience4j.circuitbreaker.annotation.CircuitBreaker;
import io.github.resilience4j.ratelimiter.annotation.RateLimiter;
import io.github.resilience4j.retry.annotation.Retry;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.stereotype.Service;

/**
 * AI 问答应用服务。
 * <p>
 * 该服务负责集中封装大模型调用入口，便于统一接入限流、重试、熔断和监控能力。
 * </p>
 */
@Service
public class AiAnswerService {

    /**
     * Spring AI 聊天客户端。
     */
    private final ChatClient chatClient;

    /**
     * 基于 ChatClient.Builder 构造统一的模型调用入口。
     *
     * @param chatClientBuilder Spring AI 提供的聊天客户端构造器
     */
    public AiAnswerService(ChatClient.Builder chatClientBuilder) {
        this.chatClient = chatClientBuilder.build();
    }

    /**
     * 根据用户问题生成回答。
     * <p>
     * 这里通过 Resilience4j 注解对模型调用增加限流、有限重试和熔断保护。
     * 对于无法恢复的异常，应直接向上抛出，由上层统一映射为合适的 HTTP 状态。
     * </p>
     *
     * @param question 用户输入的问题
     * @return 模型返回的文本答案
     */
    @RateLimiter(name = "aiChatRateLimiter")
    @CircuitBreaker(name = "aiChatCircuitBreaker")
    @Retry(name = "aiChatRetry")
    public String answer(String question) {
        return this.chatClient.prompt()
            .user(question)
            .call()
            .content();
    }
}
```

这段代码里最重要的不是注解本身，而是**把 AI 出口收口**。

一旦收口，你后面才能继续做这些事：

- 对不同业务接口设置不同配额
- 针对高价值请求开更高优先级
- 统一记录模型名、耗时、异常类型
- 后续切换模型提供商时减少改动面

### 第四层：把“失败暴露”交给上层，不要假装成功

很多人喜欢在 AI 调用失败时直接返回：

- “系统繁忙，请稍后再试”
- “抱歉我现在无法回答”
- “这里给你一个默认答案”

最后看起来系统没报错，实际上用户得到的是不可靠结果，排障也更困难。

更合理的做法是：**在服务层让异常暴露出来，在 Web 层做明确映射。**

```java
package com.llcoding.blog.ai.web;

import io.github.resilience4j.circuitbreaker.CallNotPermittedException;
import io.github.resilience4j.ratelimiter.RequestNotPermitted;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/**
 * AI 接口异常映射处理器。
 * <p>
 * 该处理器负责把治理组件抛出的异常转换为对前端可理解的 HTTP 语义，
 * 避免在业务代码里散落重复的异常转换逻辑。
 * </p>
 */
@RestControllerAdvice
public class AiExceptionHandler {

    /**
     * 处理限流异常。
     *
     * @param exception 限流异常
     * @return 对前端公开的错误信息
     */
    @ResponseStatus(HttpStatus.TOO_MANY_REQUESTS)
    @ExceptionHandler(RequestNotPermitted.class)
    public Map<String, Object> handleRateLimit(RequestNotPermitted exception) {
        return Map.of(
            "code", "AI_RATE_LIMITED",
            "message", "AI 服务当前请求过多，请稍后重试");
    }

    /**
     * 处理熔断开启后的拒绝请求异常。
     *
     * @param exception 熔断拒绝异常
     * @return 对前端公开的错误信息
     */
    @ResponseStatus(HttpStatus.SERVICE_UNAVAILABLE)
    @ExceptionHandler(CallNotPermittedException.class)
    public Map<String, Object> handleCircuitOpen(CallNotPermittedException exception) {
        return Map.of(
            "code", "AI_TEMPORARILY_UNAVAILABLE",
            "message", "AI 服务暂时不可用，请稍后重试");
    }
}
```

这样做有两个直接好处：

- 前端能区分“太多请求”和“下游暂时不可用”
- 你保留了真实失败信号，方便监控和告警

## 新手最容易踩的几个坑

### 坑 1：Spring AI 已经会重试了，外层再重试一次，结果重试倍增

这是最常见的坑之一。

假设你这样配置：

- Spring AI 内层重试 3 次
- Resilience4j 外层重试 2 次

那一次用户请求，最坏情况下可能触发的真实模型调用次数，会比你直觉想得更多。

所以要记住：

- **内层重试** 更适合处理底层瞬时错误
- **外层重试** 更适合按业务策略决定是否再试

如果两个层次都要保留，就一定要把次数配得非常保守。  
很多场景下，保留其中一层作为主重试策略会更简单。

### 坑 2：把 400、401、403 也纳入重试

这类错误往往说明：

- API Key 有问题
- 权限不对
- 请求参数不合法
- 模型名或能力不匹配

这不是“网络抖了”，而是“你的请求本身错了”。  
继续重试只会白白消耗额度和时间。

### 坑 3：只看 RPM，不看秒级突发

OpenAI 官方帮助中心明确提到，速率限制可能是量化执行的。  
也就是说，哪怕你按分钟看总量没超，短时间突发仍然会触发限流。

这也是为什么应用侧 `RateLimiter` 不能省。  
它的作用不是替代提供商限流，而是**把你自己的突发流量先压平**。

### 坑 4：限流只配一个全局值，不分业务优先级

如果你后面有多个 AI 场景：

- 用户聊天
- 后台批量摘要
- 定时离线分析

它们不应该抢同一份完全相同的实时配额。

更成熟的做法是分桶：

- 实时用户请求一组配额
- 后台批处理一组配额
- 高优先级业务单独保留余量

第一版可以先不复杂，但心里要有这个方向。

### 坑 5：为了“体验好”而吞掉异常

如果重试失败、熔断开启、上游被限流，你应该让问题暴露到监控和日志里。  
不要靠“默认答案”“兜底文案”“静默成功”把故障藏起来。

AI 接口和普通文本接口不一样。  
它给出的不是一个容易校验的固定值，越是错误兜底，越容易制造“看起来像对的假答案”。

## 实践建议

如果你是第一次在 Spring Boot 项目里做 AI 调用治理，可以直接按下面这套顺序推进。

### 1. 先记录你真实遇到的失败类型

至少区分清楚：

- 429
- 5xx
- 连接超时 / 读取超时
- 参数错误
- 权限错误
- 安全或内容策略拒绝

没有这一步，后面的重试配置大概率会拍脑袋。

### 2. 第一版只保留“有限重试 + 秒级限流”

对大多数刚上线的 AI 场景，这已经能解决一批问题。

建议优先做：

- 小次数指数退避
- 非 2xx 失败分类
- 每秒限流
- 统一异常映射

### 3. 有了压测或线上指标，再补熔断和隔离

如果你已经能观测到：

- 连续失败率
- 慢调用比例
- 被限流次数
- 平均响应时间

这时再配熔断阈值会更靠谱。

### 4. 监控里同时看 Spring AI 和 Resilience4j 指标

Spring AI 官方文档说明，`ChatClient` 和 `Advisor` 会参与可观测性体系；同时提示默认不会导出 Prompt 和 Completion 内容。  
这点非常重要，因为 AI 请求往往包含敏感文本，不适合无脑全量打印。

而 Resilience4j 官方文档也说明，其组件指标会通过 Actuator Metrics 暴露出来。

所以比较推荐的组合是：

- 用 Spring AI 观察模型调用耗时、顾问链行为
- 用 Resilience4j 观察重试次数、熔断状态、限流拒绝次数
- 用业务日志补充用户维度、接口维度和场景维度

### 5. 记住一个基本原则：AI 接口治理的目标不是“永不失败”

目标应该是：

- 失败时系统边界清楚
- 下游抖动时自己不被拖垮
- 对用户返回合理、真实、可观测的结果

如果一个系统“表面上都成功”，但背后靠大量重试、长时间等待和错误兜底撑着，那它其实并不健康。

## 总结

对 Java / Spring Boot 新手来说，Spring AI 最容易让人兴奋的部分是“几行代码就能调用大模型”；  
但真正决定你能不能把 AI 接口稳定上线的，往往是后面这些基础治理能力：

- 哪些错误能重试，哪些不能
- 突发流量怎么压平
- 连续失败后要不要主动熔断
- 调用失败时如何对前端和监控暴露真实状态

你可以先记住本文最重要的四句话：

1. `spring.ai.retry` 解决的是模型调用层面的有限重试，不等于完整治理。
2. `429` 和部分 `5xx` 可以考虑退避重试，但 `4xx` 很多场景不该重试。
3. AI 服务很容易受秒级突发影响，应用侧限流通常是必需的。
4. 不要用默认答案和静默分支掩盖 AI 调用失败。

如果你先把这一层打牢，后面无论是接 RAG、工具调用、Agent 还是多模型路由，系统都会稳很多。

## 参考资料

- [Spring AI Reference: Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI Reference: OpenAI Chat](https://docs.spring.io/spring-ai/reference/api/chat/openai-chat.html)
- [Spring AI Reference: Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
- [Resilience4j 官方文档：Spring Boot 2&3 Getting Started](https://resilience4j.readme.io/docs/getting-started-3)
- [Resilience4j 官方文档：RateLimiter](https://resilience4j.readme.io/docs/ratelimiter)
- [OpenAI Help Center：Is API usage subject to any rate limits?](https://help.openai.com/en/articles/5955598-is-api-usage-subject-to-any-rate-limits)
- [OpenAI Help Center：What are the best practices for managing my rate limits in the API?](https://help.openai.com/en/articles/6891753-what-are-the-best-practices-for-managing-my-rate-limits-in-the-api)
- [OpenAI Help Center：How can I solve 429: 'Too Many Requests' errors?](https://help.openai.com/en/articles/5955604-how-can-i-solve-429-too-many-requests-errors)
