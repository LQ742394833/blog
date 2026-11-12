# 2026-11-12 AI 技术文章调研：AI Agent Baggage 上下文传播治理

## 推荐主题

**推荐标题：**《AI Agent Baggage 上下文传播入门：跨服务传递租户与运行信息，别把秘密塞进请求头》

**推荐文件名：**`ai-agent-baggage-context-propagation-for-java-beginners.md`

**选题理由：**

- 现有文章已经覆盖分布式追踪、异步上下文传播和轨迹尾部采样，但没有专门解释 Baggage；
- Java / Spring Boot 团队常把 `tenantId`、`agentRunId`、实验分组等上下文散落在方法参数或自定义请求头中；
- Baggage 能跨进程传播，但它不是认证凭据，也不会自动成为 Span 属性；使用不当会泄露敏感信息或放大指标基数；
- OpenTelemetry Baggage API 当前为稳定规范，Spring Boot 与 Micrometer Tracing 有直接可用的官方 API，适合给小白提供可运行的工程示例。

## 与近期文章的差异

- 《AI Agent 分布式追踪入门》关注 Span 拓扑与 traceId 串联；本主题关注 Trace Context 之外的应用自定义上下文。
- 《AI Agent 异步上下文传播入门》关注 ThreadLocal、Reactor Context 与 `CompletableFuture`；本主题重点是跨服务 HTTP/gRPC 边界传播。
- 《AI Agent 轨迹采样入门》关注哪些 Trace 被保留；本主题关注请求沿途携带哪些上下文及其安全边界。

## 已核验的核心事实

### 1. Baggage 与 Trace Context 是两件事

- W3C Baggage 规范将 `baggage` 定义为与分布式请求或工作流关联的应用自定义属性传播格式。
- W3C 明确说明 Baggage 独立于 Trace Context：前者传播应用属性，后者传播分布式追踪所需元数据。
- 因此 `traceparent` 能串起 Trace，并不意味着租户、Agent 运行号等业务上下文会自动可用。

来源：

- [W3C Baggage Candidate Recommendation Snapshot](https://www.w3.org/TR/baggage/)
- [OpenTelemetry Baggage 概念](https://opentelemetry.io/docs/concepts/signals/baggage/)

### 2. OpenTelemetry Baggage API 是稳定规范

- OpenTelemetry Baggage API 的规范状态标记为 Stable。
- Baggage 是应用自定义的键值集合，与分布式请求或工作流执行关联。
- Java API 提供 `Baggage.current()`、`toBuilder()`、`put()`、`makeCurrent()` 等能力；`makeCurrent()` 返回的 `Scope` 必须关闭，关闭后恢复之前的上下文。

来源：

- [OpenTelemetry Baggage API 规范](https://opentelemetry.io/docs/specs/otel/baggage/api/)
- [OpenTelemetry Java API](https://opentelemetry.io/docs/languages/java/api/)
- [OpenTelemetry 规范状态总览](https://opentelemetry.io/docs/specs/status/)

### 3. Baggage 不会自动变成 Span 属性

- OpenTelemetry 官方文档明确指出，Baggage 是与 Span、Metric、Log 属性分离的键值存储。
- 如需在遥测后端查询，应用或处理器必须显式把允许的 Baggage 项映射为 Span、Metric 或 Log 属性。
- 社区提供的 `BaggageSpanProcessor` 可以做 Span 增强，但其 Java contrib artifact 当前带 `-alpha`；入门文章不应把它写成稳定生产默认方案。

来源：

- [OpenTelemetry Baggage 概念](https://opentelemetry.io/docs/concepts/signals/baggage/)
- [OpenTelemetry Java SDK：SpanProcessor](https://opentelemetry.io/docs/languages/java/sdk/)

### 4. Spring Boot 可以通过 Micrometer Tracing 创建与传播 Baggage

- Spring Boot Actuator 的 Tracing 文档提供 `Tracer.createBaggageInScope(key, value)` 示例。
- 使用 W3C propagation 时，Baggage 可自动跨网络传播。
- 使用 B3 propagation 时不会自动传播 W3C Baggage；可用 `management.tracing.baggage.remote-fields` 配置明确的远程字段。
- Baggage 只会在受 Micrometer Observation 插桩的传输上自动传播，例如通过 Spring Boot 自动配置的客户端构建器创建的 HTTP 客户端；手工创建未经自动配置的客户端可能失去追踪传播。
- `management.tracing.baggage.correlation.fields` 可把指定字段关联到 MDC，但应只放白名单字段。

来源：

- [Spring Boot：Tracing](https://docs.spring.io/spring-boot/reference/actuator/tracing.html)
- [Micrometer Tracing：Using Micrometer Tracing Directly](https://docs.micrometer.io/tracing/reference/api.html)
- [Spring Boot：Common Application Properties](https://docs.spring.io/spring-boot/3.5/appendix/application-properties/)

### 5. Baggage 有明确的安全边界

- OpenTelemetry 文档警告：自动插桩可能把 Baggage 放进多数网络请求的 HTTP Header，敏感条目可能被传给非预期资源或第三方 API。
- Baggage 没有内置完整性校验；下游不能把来自外部请求的 Baggage 当作可信身份或授权依据。
- `tenantId` 即使进入 Baggage，也只能作为关联或路由提示；真正的数据权限仍必须来自服务端认证上下文和授权校验。
- Prompt、Token、Cookie、API Key、身份证号、完整用户问题和工具参数不应放入 Baggage。

来源：

- [OpenTelemetry Baggage：Security considerations](https://opentelemetry.io/docs/concepts/signals/baggage/)
- [W3C Baggage Specification](https://www.w3.org/TR/baggage/)

### 6. Header 容量不是无限的

- W3C Baggage 规范要求实现至少在不超过 64 个成员且总大小不超过 8192 字节时传播全部成员。
- 超过限制后，实现可以丢弃条目，具体丢弃顺序未规定。
- 文章应建议使用少量、短值、稳定命名的白名单字段，不能把 Baggage 当成业务对象传输通道。

来源：

- [W3C Baggage：Limits](https://www.w3.org/TR/baggage/#limits)

## 建议的业务字段与边界

| 字段 | 是否适合 Baggage | 说明 |
| --- | --- | --- |
| `agent.run.id` | 适合 | 用于串联一次 Agent 运行，值应短且不含业务正文 |
| `tenant.id` | 谨慎适合 | 只作关联提示，不能作为授权依据，出站到第三方前应移除 |
| `experiment.group` | 适合 | 使用有限枚举，便于对比模型或 Prompt 灰度效果 |
| `prompt.version` | 适合 | 使用版本号或哈希，不传播完整 Prompt |
| `user.id` | 通常不建议明文 | 可能属于个人信息，优先传播不可逆或受控的内部关联标识 |
| `authorization` / Cookie / API Key | 禁止 | 属于凭据，不能进入可自动传播的 Baggage |
| 完整用户问题、工具参数、模型输出 | 禁止 | 体积大且可能包含隐私或提示注入内容 |

## 建议文章工程示例

### Spring Boot 配置

文章可展示有限白名单配置，并明确不同 Spring Boot 版本的属性名称应以项目实际版本参考文档为准：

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

### Java API 示例

使用 Micrometer Tracing API，避免在业务代码里手工拼接 `baggage` Header：

```java
@Service
public class AgentExecutionService {

    private final Tracer tracer;
    private final DownstreamAgentClient downstreamAgentClient;

    public AgentExecutionService(Tracer tracer, DownstreamAgentClient downstreamAgentClient) {
        this.tracer = tracer;
        this.downstreamAgentClient = downstreamAgentClient;
    }

    /**
     * 执行 Agent 任务并在当前作用域传播运行标识。
     *
     * @param agentRunId 服务端生成的 Agent 运行标识
     * @param promptVersion 已发布的提示词版本
     */
    public void execute(String agentRunId, String promptVersion) {
        // MAIN：只传播服务端生成、低敏感、长度受控的关联字段。
        try (BaggageInScope runScope = tracer.createBaggageInScope("agent.run.id", agentRunId);
             BaggageInScope promptScope = tracer.createBaggageInScope("prompt.version", promptVersion)) {
            downstreamAgentClient.invoke();
        }
    }
}
```

代码说明重点：

- `BaggageInScope` 必须用 try-with-resources 关闭，避免上下文污染后续请求；
- 下游客户端应由 Spring Boot 自动配置的 `RestClient.Builder`、`WebClient.Builder` 或 `RestTemplateBuilder` 创建；
- 不从用户可控 Header 直接复制全部字段；入口处应使用固定键白名单，并对值做业务格式校验；
- 出站到外部模型供应商或第三方工具前，应删除内部 Baggage 或使用不携带内部传播上下文的受控客户端。

## 推荐文章结构

1. 背景：Agent 一次运行跨网关、编排器、工具服务，方法参数传递上下文很快失控。
2. 核心概念：Trace Context、Baggage、Span 属性和 MDC 的区别。
3. 适用场景与不适用场景。
4. Spring Boot + Micrometer Tracing 落地步骤。
5. 入口信任边界与出站第三方清理。
6. 指标高基数、Header 大小、作用域关闭和传播模式等常见坑。
7. 实践检查清单与总结。

## 必须明确的不确定性与版本边界

- Spring Boot 的配置属性、默认传播方式和 starter 依赖会随版本调整，文章应链接当前官方文档并要求读者以项目版本为准。
- `BaggageSpanProcessor` 属于 OpenTelemetry Java contrib alpha artifact，不应作为文章主路径。
- OpenTelemetry 自动插桩能覆盖哪些客户端取决于所用库、版本和插桩方式；不能承诺任意自建客户端都自动传播。
- Baggage 的传播成功不等于业务授权成功；所有权限判断必须回到服务端认证与授权体系。

## 主要参考资料

1. [W3C：Propagation format for distributed context: Baggage](https://www.w3.org/TR/baggage/)
2. [OpenTelemetry：Baggage](https://opentelemetry.io/docs/concepts/signals/baggage/)
3. [OpenTelemetry：Baggage API Specification](https://opentelemetry.io/docs/specs/otel/baggage/api/)
4. [OpenTelemetry：Java API](https://opentelemetry.io/docs/languages/java/api/)
5. [OpenTelemetry：Specification Status Summary](https://opentelemetry.io/docs/specs/status/)
6. [Spring Boot：Tracing](https://docs.spring.io/spring-boot/reference/actuator/tracing.html)
7. [Micrometer Tracing：Using Micrometer Tracing Directly](https://docs.micrometer.io/tracing/reference/api.html)
8. [Spring Boot：Common Application Properties](https://docs.spring.io/spring-boot/3.5/appendix/application-properties/)
9. [OpenTelemetry Java Instrumentation：Logback MDC settings](https://github.com/open-telemetry/opentelemetry-java-instrumentation/blob/main/instrumentation/logback/logback-mdc-1.0/javaagent/README.md)
