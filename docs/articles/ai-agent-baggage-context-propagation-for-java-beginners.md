---
title: AI Agent Baggage 上下文传播入门：跨服务传递运行信息，别把秘密塞进请求头
description: 面向 Java 与 Spring Boot 初学者，讲清 W3C Baggage、Trace Context、Span 属性和业务授权的边界，并给出 Agent 跨服务传播运行标识的安全实践。
date: 2026-11-12
tags:
  - AI Agent
  - Spring Boot
  - Micrometer Tracing
  - OpenTelemetry
  - 可观测性
  - 安全
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI Agent Baggage 上下文传播入门：跨服务传递运行信息，别把秘密塞进请求头

一个 AI Agent 请求可能依次经过网关、编排服务、检索服务和工具服务。`traceId` 能把调用链串起来，却不会自动告诉下游“这是哪个 Agent 运行”“使用哪个 Prompt 版本”。把这些信息全部塞进业务方法参数，又会让接口层层膨胀。

W3C Baggage 提供了一种跨进程传播少量应用上下文的标准方式。但它只是**传播载体**，不是身份凭据、安全边界或业务对象通道。正确用法是传播少量、低敏感、长度受控的关联信息；权限仍由下游根据可信认证上下文判断。

## 一、背景：只有 traceId 为什么还不够

假设一次 Agent 运行经过以下链路：

```text
用户请求
  -> Agent 编排服务
  -> 知识检索服务
  -> 订单查询工具
  -> 模型服务
```

排查问题时，我们不仅想知道这些调用是否属于同一条 Trace，还可能需要回答：

- 它们是否属于同一个 `agentRunId`；
- 使用的是哪个已发布 Prompt 版本；
- 是否处于某个有限枚举的实验分组；
- 内部服务是否错误地把租户提示传给了第三方模型供应商。

`traceparent` 负责传播追踪标识和采样信息，不负责携带这些应用字段。自定义 HTTP Header 可以做到，但如果每个团队各自定义、复制和清理，就容易出现命名冲突、漏传与泄露。

## 二、核心概念：四种信息不要混在一起

| 概念 | 解决的问题 | 是否自动跨服务 | 能否直接用于授权 |
| --- | --- | --- | --- |
| Trace Context | 一次分布式调用属于哪条 Trace | 可由追踪组件传播 | 不能 |
| Baggage | 随调用传播少量应用键值 | 取决于传播器和客户端插桩 | 不能 |
| Span 属性 | 让当前 Span 可查询、可聚合 | 不会自动传播给下游 | 不能 |
| 认证与业务上下文 | 用户是谁、能访问哪些数据 | 由安全体系和业务代码建立 | 可以 |

### 1. Baggage 与 Trace Context 相互独立

W3C 将 `baggage` 定义为与分布式请求或工作流关联的应用自定义键值。它和 `traceparent`、`tracestate` 使用不同的 Header，也承担不同职责。

因此，有 Trace 不代表下游自然拥有 Agent 运行号；有 Baggage 也不代表它一定属于当前 Trace，更不代表它可信。

### 2. Baggage 不会自动成为 Span 属性

OpenTelemetry 把 Baggage 与 Span、Metric、Log 属性分开管理。把 `agent.run.id` 放入 Baggage，只表示该值可以随上下文传播，不代表可观测平台一定能用它查询 Trace。

如需查询，应在受控位置把允许的字段显式写入当前 Span 或日志 MDC。不要把所有 Baggage 自动复制成指标标签：运行号、用户号等高基数字段会迅速放大时序数量。

### 3. 传播不等于信任

外部调用方也能自己构造 `baggage` Header。Baggage 没有替应用完成身份认证或完整性校验，所以 `tenant.id=vip-customer` 只能是一个未经确认的输入，不能直接决定数据权限。

## 三、适用场景与不适用场景

### 适合传播的内容

| 字段 | 建议 | 原因 |
| --- | --- | --- |
| `agent.run.id` | 适合 | 服务端生成的短标识，可关联一次运行 |
| `prompt.version` | 适合 | 传播版本号或哈希，不传播 Prompt 正文 |
| `experiment.group` | 适合 | 使用有限枚举，便于灰度对比 |
| `tenant.id` | 谨慎 | 仅作关联提示，必须在下游重新授权 |

### 不适合传播的内容

- `Authorization`、Cookie、API Key 等凭据；
- 完整 Prompt、模型输出、用户问题和工具参数；
- 身份证号、手机号等个人敏感信息；
- 权限列表、完整业务对象或大段 JSON；
- 由模型生成、却被服务端当成可信事实的字段。

W3C 规范要求实现在成员不超过 64 个、总大小不超过 8192 字节时至少能够完整传播；超过限制后可以丢弃条目，且没有统一的丢弃顺序。这个下限是互操作边界，不是建议把 Header 用满。

## 四、Spring Boot 工程落地

下面以 Spring Boot Actuator 和 Micrometer Tracing 为例。具体配置项会随 Spring Boot 版本调整，应以项目所用版本的官方参考文档为准。

### 1. 配置传播白名单

```yaml
management:
  tracing:
    propagation:
      type: w3c
    baggage:
      remote-fields:
        - agent.run.id
        - prompt.version
      correlation:
        fields:
          - agent.run.id
```

`remote-fields` 表示允许跨进程传播的字段，`correlation.fields` 表示需要关联到日志上下文的字段。二者都应使用固定白名单。

使用 W3C propagation 时，Baggage 可以按 W3C 格式传播；使用 B3 时，不能想当然地认为 W3C Baggage 会自动同行，应显式核对 `remote-fields` 配置和真实请求 Header。

### 2. 在运行作用域内创建 Baggage

```java
import io.micrometer.tracing.BaggageInScope;
import io.micrometer.tracing.Tracer;
import org.springframework.stereotype.Service;

/**
 * Agent 运行上下文传播服务。
 *
 * <p>负责在调用内部下游服务时传播低敏感运行标识和提示词版本，
 * 不负责用户认证、租户授权或完整业务参数传输。</p>
 */
@Service
public class AgentExecutionService {

    private final Tracer tracer;
    private final KnowledgeClient knowledgeClient;

    public AgentExecutionService(Tracer tracer, KnowledgeClient knowledgeClient) {
        this.tracer = tracer;
        this.knowledgeClient = knowledgeClient;
    }

    /**
     * 执行一次需要访问内部知识服务的 Agent 任务。
     *
     * @param agentRunId 服务端生成的 Agent 运行标识
     * @param promptVersion 已发布的提示词版本号
     * @param question 用户问题，作为业务请求体传递，不进入 Baggage
     * @return 内部知识服务返回的检索结果
     */
    public KnowledgeResult execute(
            String agentRunId,
            String promptVersion,
            String question) {
        // MAIN：只在当前调用作用域传播已确认、低敏感且长度受控的关联字段。
        try (BaggageInScope runScope = tracer.createBaggageInScope(
                "agent.run.id", agentRunId);
             BaggageInScope promptScope = tracer.createBaggageInScope(
                     "prompt.version", promptVersion)) {
            return knowledgeClient.search(question);
        }
    }
}
```

`BaggageInScope` 必须关闭。`try-with-resources` 会在方法结束时恢复之前的上下文，避免线程复用后把上一个 Agent 运行号带给下一次请求。

不要手工拼接 `baggage` Header。由追踪组件统一编码，才能正确处理转义、多个成员和上下文生命周期。

### 3. 使用经过自动配置的 HTTP 客户端

```java
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

/**
 * 内部知识服务客户端。
 *
 * <p>使用 Spring Boot 自动配置的构建器创建客户端，使 Micrometer Observation
 * 能够参与追踪上下文传播。</p>
 */
@Component
public class KnowledgeClient {

    private final RestClient restClient;

    public KnowledgeClient(RestClient.Builder restClientBuilder) {
        this.restClient = restClientBuilder
                .baseUrl("http://knowledge-service")
                .build();
    }

    /**
     * 调用内部知识检索接口。
     *
     * @param question 用户问题
     * @return 检索结果
     */
    public KnowledgeResult search(String question) {
        return restClient.post()
                .uri("/internal/search")
                .body(new KnowledgeQuery(question))
                .retrieve()
                .body(KnowledgeResult.class);
    }
}
```

Spring Boot 官方文档提醒：如果应用自行创建 `RestTemplate`、`RestClient` 或 `WebClient`，而不是使用自动配置的 Builder，自动追踪传播可能无法生效。是否覆盖某个客户端还取决于具体库、版本与插桩方式，必须通过集成测试验证。

## 五、入口与出口要建立不同的信任边界

### 1. 入口：不要照单全收

来自公网的 `baggage` Header 属于用户输入。正确流程是：

1. 只读取允许接收的固定键；
2. 校验长度、字符范围和业务格式；
3. 对 `tenant.id` 等字段，用认证结果重新确认或直接覆盖；
4. 由服务端生成权威的 `agent.run.id`；
5. 不把未知字段继续转发到内部链路。

如果租户隔离是强制要求，Repository 查询条件必须来自 Spring Security 或服务端业务上下文，而不是来自 Baggage。

### 2. 出口：内部字段不要泄露给第三方

自动传播很方便，也意味着 Baggage 可能跟随 HTTP 请求到达模型供应商、搜索服务或 SaaS 工具。内部租户号、运行号和实验标记即使不是密码，也可能泄露系统结构和客户关系。

推荐把客户端分为两类：

- 内部服务客户端：只传播经过批准的白名单；
- 外部供应商客户端：默认不传播内部 Baggage，只发送供应商明确要求的认证与业务字段。

清理动作应在统一出站拦截器或客户端配置中完成，不能依赖每个业务方法“记得删除”。

## 六、怎么验证传播真的正确

不要只在本地日志中看到 `agentRunId` 就宣布完成。至少需要以下集成测试：

1. 内部 HTTP 服务收到允许的两个 Baggage 键；
2. 作用域结束后，下一次请求看不到上一次的值；
3. 外部客户端请求不携带内部 Baggage；
4. 伪造 `tenant.id` 不会改变授权结果；
5. 切换 W3C/B3 配置后，测试能暴露传播差异；
6. 超长或非法值在入口被拒绝，而不是静默截断后继续使用。

可以在测试环境使用 MockWebServer 或 WireMock 读取请求 Header。断言只检查允许字段及其值，不应把真实令牌和用户数据写入测试日志。

## 七、常见坑

### 坑一：把 Baggage 当成认证信息

传播成功只说明字段到达下游，不说明字段由可信主体签发。授权仍必须基于认证令牌、服务端会话和业务数据权限。

### 坑二：认为 Baggage 会自动出现在可观测平台

Baggage 与 Span 属性是两套数据。只把少量、确实需要查询的字段显式写入 Span；高基数运行号更适合 Trace 或日志，不适合 Metric 标签。

### 坑三：把完整 Prompt 放进去方便排障

采样率再低，也改变不了内容先进入 Header 和中间代理的事实。传播版本号、哈希和长度即可，正文应进入受控的调试存储，并设置脱敏、权限和保留期限。

### 坑四：忘记关闭 Scope

线程池会复用线程。未关闭的 Scope 可能让旧运行号污染后续请求，形成难以复现的串号问题。

### 坑五：自建客户端后误以为仍会自动传播

手工 `new` 出来的客户端可能绕过 Observation 插桩。客户端创建方式属于可观测基础设施，应统一封装并用真实 HTTP 集成测试验证。

### 坑六：一次塞入几十个字段

Baggage 会占用请求 Header 空间，还可能经过网关、代理和多个服务。字段越多，泄露面、解析成本和跨组件兼容风险越大。

## 八、实践建议

- 建立 Baggage 字段注册表，记录名称、来源、敏感级别、允许的出口和负责人；
- 键名保持稳定，值使用短 ID、版本号或有限枚举；
- 入口不信任、内部按白名单传播、外部默认清空；
- `tenant.id` 只用于关联，数据权限始终由可信认证上下文重新判断；
- Baggage、Span 属性、日志字段和 Metric 标签分别设计，不做无差别复制；
- 用 `try-with-resources` 管理作用域，用自动配置 Builder 创建 HTTP 客户端；
- 在网关和服务间做集成测试，验证 Header、线程复用与第三方出站边界。

## 总结

Baggage 解决的是“少量应用上下文如何跟随分布式调用”，不是“如何把业务对象藏进请求头”。

在 AI Agent 系统中，`agent.run.id`、Prompt 版本和有限实验分组可以帮助跨服务关联运行；租户、用户和权限则必须回到认证授权体系。只要坚持白名单、短值、作用域关闭、内部与外部客户端隔离这四条原则，就能获得跨服务可观测性，而不把 Baggage 变成新的数据泄露通道。

## 参考资料

- [W3C：Propagation format for distributed context: Baggage](https://www.w3.org/TR/baggage/)
- [OpenTelemetry：Baggage](https://opentelemetry.io/docs/concepts/signals/baggage/)
- [OpenTelemetry：Baggage API Specification](https://opentelemetry.io/docs/specs/otel/baggage/api/)
- [OpenTelemetry：Java API](https://opentelemetry.io/docs/languages/java/api/)
- [Spring Boot：Tracing](https://docs.spring.io/spring-boot/reference/actuator/tracing.html)
- [Micrometer Tracing：Using Micrometer Tracing Directly](https://docs.micrometer.io/tracing/reference/api.html)
