---
title: Spring AI 2.1 模型结束原因入门：拿到文本不等于生成完整，先识别截断、拒答与工具调用
description: 面向 Java 初学者讲清 Spring AI 2.1 FinishReasonCategory，区分正常完成、截断、工具调用、安全过滤与未知状态，并给出 Spring Boot 工程落地方案。
date: 2026-12-04
tags:
  - Spring AI
  - 大模型
  - Finish Reason
  - 工具调用
  - Java
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L1-入门
articleType: guide
---

# Spring AI 2.1 模型结束原因入门：拿到文本不等于生成完整，先识别截断、拒答与工具调用

调用大模型接口返回 HTTP 200，响应里也有一段文字，应用是不是就可以把它标记为“生成成功”？

不一定。模型可能因为输出 Token 达到上限而停下，可能准备调用工具，也可能被安全策略阻断。此时字符串非空，甚至 JSON 恰好能够解析，都不能证明一次业务任务已经完整完成。

Spring AI 2.1.0 新增了跨供应商的 `FinishReasonCategory`，把不同模型的结束原因归一成六类。本文会从小白能理解的角度讲清它解决什么问题、怎样接入 Spring Boot，以及哪些质量问题仍然不能靠结束原因解决。

## 一、背景：四个“成功”不是一回事

一次 AI 请求至少经过四层判断：

| 层次 | 它回答的问题 | 常见判断 |
| --- | --- | --- |
| 传输成功 | HTTP 请求是否成功到达并返回 | 状态码、超时、网络异常 |
| 生成结束 | 模型为什么停止继续生成 | finish reason |
| 格式有效 | 返回内容能否按约定解析 | JSON Schema、Bean Validation |
| 业务合格 | 答案是否正确、有证据且允许发布 | RAG 证据、权限、领域规则、人工审核 |

HTTP 200 只说明传输层成功。下面这段 JSON 虽然语法完整，业务内容却可能已经被截断：

```json
{
  "summary": "本次故障主要由数据库连接池耗尽导致"
}
```

如果原任务还要求输出影响范围、恢复步骤和复盘措施，那么“能解析”仍不等于“任务完成”。应用必须先检查模型为何停止，再做格式与业务验收。

## 二、小白先理解 finish reason

finish reason 可以理解为模型给本次生成附带的“停笔原因”。供应商原始值并不统一，例如 `stop`、`length`、`tool_calls`、`max_tokens`、`SAFETY` 等。

如果业务代码到处直接比较这些字符串，会出现三个问题：

1. 切换模型供应商时需要改大量分支；
2. 同一语义可能有多个原始值；
3. 有些适配器需要结合完整响应才能判断拒答或工具调用，单看原始字符串会误判。

Spring AI 2.1.0 用 `FinishReasonCategory` 将它们归一为六类：

| 分类 | 含义 | 能否直接当作答案完成 |
| --- | --- | --- |
| `COMPLETED` | 模型正常完成生成 | 不能，还要通过格式与业务校验 |
| `TRUNCATED` | 因长度、Token 或上下文限制被截断 | 不能 |
| `TOOL_CALL` | 模型请求调用工具 | 不能，这是下一步工作 |
| `FILTERED` | 内容被安全策略过滤或模型拒答 | 不能 |
| `OTHER` | 供应商返回了非空但尚未识别的原因 | 不能 |
| `UNSPECIFIED` | 供应商没有提供结束原因 | 不能 |

这里最重要的原则是：`OTHER` 和 `UNSPECIFIED` 都属于未知状态，不能为了让流程继续而默认当成 `COMPLETED`。

## 三、适用场景与不适用场景

### 适合重点检查结束原因的场景

- 长报告、长代码或批量摘要，容易触及输出上限；
- 结构化输出，即使 JSON 能解析也要确认没有截断；
- RAG 问答，需要区分正常完成与未完整生成；
- Agent 工具调用，需要识别“该执行工具了”而不是发布半成品；
- 多模型路由，希望业务层不依赖供应商原始字符串；
- 流式输出，需要在最终完成事件前做统一验收。

### 它不能替代什么

- 不能判断答案是否事实正确；
- 不能证明 RAG 答案真正引用了召回证据；
- 不能替代内容审核、权限校验或敏感数据检测；
- 不能证明结构化对象满足全部业务规则；
- 不能决定截断后是否适合自动重试。

结束原因只回答“为什么停”，不回答“答案好不好”。

## 四、版本边界：这不是 Spring AI 2.0 API

`FinishReasonCategory` 从 Spring AI 2.1.0 开始提供。官方 2.1.0 GA 公告同时说明该版本基于 Spring Boot 4.2。

因此，项目仍使用 Spring Boot 3.x 或 Spring AI 2.0.x 时，不能直接复制本文 API。旧版本可以读取供应商原始 finish reason 并在项目内部归一，但应把映射集中在适配层，不要让供应商字符串散落在业务服务里。

不同模型的原始结束原因仍可能变化。Spring AI 的归一层降低了耦合，但升级模型、SDK 或供应商 API 后仍需运行合约测试。

## 五、工程落地：先保留 ChatResponse，再返回业务结果

很多入门示例直接调用 `.content()`：

```java
String answer = chatClient.prompt()
        .user(question)
        .call()
        .content();
```

这样写很简洁，却丢掉了结束原因、请求 ID、模型和 Token 用量等元数据。需要治理生成完整性时，应先取得 `ChatResponse`。

下面的服务把六类状态转换成明确的业务结果。示例刻意不添加默认放行分支，也不吞掉未知状态。

```java
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.metadata.ChatGenerationMetadata;
import org.springframework.ai.chat.metadata.FinishReasonCategory;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.ai.chat.model.Generation;
import org.springframework.stereotype.Service;

import java.util.Objects;

/**
 * AI 答案生成服务。
 *
 * <p>负责调用模型、识别生成结束原因，并在答案进入后续业务校验前阻止不完整结果流出。</p>
 */
@Service
public class AiAnswerService {

    private final ChatClient chatClient;

    public AiAnswerService(ChatClient.Builder chatClientBuilder) {
        this.chatClient = chatClientBuilder.build();
    }

    /**
     * 生成问题答案并校验模型是否正常完成。
     *
     * @param question 用户问题
     * @return 正常完成的模型文本；调用方仍需继续执行事实与业务校验
     * @throws IllegalStateException 模型截断、拒答、请求工具或结束状态未知时抛出
     */
    public String generate(String question) {
        ChatResponse response = chatClient.prompt()
                .user(question)
                .call()
                .chatResponse();

        Generation generation = Objects.requireNonNull(
                response.getResult(),
                "模型未返回生成结果"
        );

        ChatGenerationMetadata metadata = generation.getMetadata();
        FinishReasonCategory category = metadata.getFinishReasonCategory();

        // MAIN 只有明确正常完成的生成结果，才允许进入后续格式与业务验收。
        switch (category) {
            case COMPLETED:
                return generation.getOutput().getText();
            case TOOL_CALL:
                throw new IllegalStateException("模型请求调用工具，当前流程不能直接发布答案");
            case TRUNCATED:
                throw new IllegalStateException(
                        "模型输出被截断，原始结束原因：" + metadata.getFinishReason()
                );
            case FILTERED:
                throw new IllegalStateException("模型输出被安全策略阻断");
            case OTHER:
            case UNSPECIFIED:
                throw new IllegalStateException(
                        "无法确认模型是否完整结束，原始结束原因：" + metadata.getFinishReason()
                );
            default:
                throw new IllegalStateException("未处理的模型结束原因分类：" + category);
        }
    }
}
```

`Objects.requireNonNull` 不是静默兜底。业务前提是模型必须返回一个 `Generation`，一旦前提被破坏就立即失败，避免后续把空结果伪装成成功。

### 为什么 `TOOL_CALL` 不是异常答案

当模型返回 `TOOL_CALL` 时，它通常是在表达：“我需要先调用工具，拿到结果后才能继续回答。”

如果使用 Spring AI 的自动工具调用循环，框架可能已经执行工具并再次调用模型，此时应在最终响应边界检查结束原因。如果手写 `ChatModel` 或工具循环，则 `TOOL_CALL` 是状态机的下一步：校验工具、执行业务授权、调用工具，再把结果交回模型。它不是最终答案，也不应被当成普通错误盲目重试。

## 六、多结果响应：不能只检查第一个 Generation

部分模型或配置可能返回多个候选结果。`getResult()` 只取一个结果；如果业务请求了多个 generation，就应遍历 `getResults()`，分别检查结束原因。

```java
for (Generation generation : response.getResults()) {
    FinishReasonCategory category = generation.getMetadata().getFinishReasonCategory();

    // MAIN 每个候选结果都有独立的结束原因，不能用一个候选的状态代表全部结果。
    if (category != FinishReasonCategory.COMPLETED) {
        throw new IllegalStateException("存在未完整生成的候选结果：" + category);
    }
}
```

如果业务只需要一个答案，最简单的做法是不要请求多个候选；多候选还会增加成本、仲裁逻辑和观测复杂度。

## 七、流式输出：片段可展示，完成状态要等聚合

流式响应会逐块到达。供应商可能只在最后一块给出结束原因，也可能把拒答、工具调用信息分散在多个块中。因此：

1. 文本片段可以实时推送给前端；
2. 前端此时只能显示“生成中”；
3. 后端聚合完整响应并检查结束原因；
4. 只有 `COMPLETED` 且业务验收通过后，才发送“已完成”事件；
5. `TRUNCATED`、`FILTERED` 或未知状态必须发送独立终态，不能复用成功事件。

一个实用的 SSE 事件契约可以是：

```text
event: delta       # 仅表示新增文本片段
event: completed   # 结束原因和业务规则均通过
event: truncated   # 输出不完整
event: filtered    # 安全策略阻断
event: failed      # 未知状态或系统错误
```

不要因为连接正常关闭就发送 `completed`。网络流结束与模型正常完成是两个不同事实。

## 八、截断后怎样处理

发现 `TRUNCATED` 后，最危险的做法是无限增大输出上限并自动重试。更稳妥的处理顺序是：

1. 记录模型、请求 ID、原始结束原因和 Token 用量；
2. 判断输入是否塞入了过多历史消息或 RAG 文档；
3. 明确业务真正需要的输出结构与长度；
4. 长报告改为按章节生成，并为每章设置完成条件；
5. 只有请求幂等、有明确重试上限且成本预算允许时才自动重试；
6. 对外返回“结果不完整”，不要发布半截答案。

如果请求包含有副作用的工具调用，重试前还必须确认工具是否已经执行成功。否则可能重复下单、重复发消息或重复扣款。

## 九、结构化输出也必须先看结束原因

结构化输出能约束格式，却不能消除截断、拒答和内容过滤。正确顺序是：

```text
检查结束原因
    -> 校验 JSON / Schema
        -> 校验字段长度与领域规则
            -> 校验证据、权限和发布条件
```

不要反过来：如果先把半截输出映射成对象并填默认值，就可能把“不完整”伪装成“合法对象”。对于理论上应该存在的字段，应让缺失问题尽早暴露。

## 十、可观测性：同时记录归一分类与原始值

建议记录以下字段，但不要把完整 Prompt、敏感正文或模型输出直接写入日志：

| 字段 | 用途 |
| --- | --- |
| 模型与供应商 | 定位特定模型的行为变化 |
| 请求 ID | 与供应商或链路追踪对账 |
| `FinishReasonCategory` | 形成稳定的跨模型指标 |
| 原始 finish reason | 诊断 `OTHER` 与适配差异 |
| 输入、输出 Token | 分析截断与成本 |
| 业务场景 | 区分问答、报告、工具调用等流量 |

推荐按场景统计：

- `TRUNCATED` 比例及趋势；
- `FILTERED` 比例；
- `OTHER`、`UNSPECIFIED` 数量；
- 工具调用轮数；
- 正常完成后仍未通过业务验收的比例。

`OTHER` 突然增加通常意味着供应商返回了新值，或者适配器与模型行为发生变化，应触发告警，而不是静默归入成功。

## 十一、常见坑

### 1. 只调用 `.content()`

字符串方便，却丢失生成元数据。需要治理完整性时应保留 `ChatResponse`。

### 2. 把 `COMPLETED` 等同于内容正确

它只代表模型正常停笔。事实性、证据、权限和业务规则仍需独立校验。

### 3. 把 `TOOL_CALL` 当普通失败重试

模型是在请求进入工具步骤。盲目重试模型可能重复生成同一个工具调用。

### 4. 对 `OTHER` 和 `UNSPECIFIED` 默认放行

未知状态不等于成功。应记录原始值、阻止发布，并核查模型适配器或版本变化。

### 5. 截断后直接拼接“继续”

模型可能重复、遗漏或改变结构。长内容应设计章节边界、稳定编号和合并校验，而不是依赖一句模糊的“请继续”。

### 6. 把拒答缓存成普通答案

`FILTERED` 应保留独立状态和合适的缓存策略，避免把一次安全拒答长期当成正常知识答案。

### 7. 在流式最后一个文本块到达时宣布成功

必须等响应聚合、结束原因确认和业务验收完成后，再发布成功终态。

## 十二、实践建议

上线前可以按以下清单检查：

- 明确项目使用 Spring AI 2.1.0 或经过验证的后续版本；
- 先获取 `ChatResponse`，不要过早压缩成字符串；
- 对六类结束原因逐一设计业务状态；
- `OTHER`、`UNSPECIFIED` 默认阻断而不是放行；
- 工具调用由受控循环处理，不直接发布为答案；
- 截断重试必须满足幂等、次数和成本预算约束；
- 结构化输出在检查结束原因后再解析；
- 流式接口区分 `delta` 与最终完成事件；
- 同时监控归一分类和供应商原始值；
- 模型或 SDK 升级后运行结束原因合约测试。

## 十三、总结

AI 应用最容易犯的错误之一，是把“接口返回了内容”误认为“业务任务已经完成”。Spring AI 2.1.0 的 `FinishReasonCategory` 给 Java 应用提供了一套跨供应商的统一语言：正常完成、截断、工具调用、安全过滤、其他和未指定。

真正可靠的处理链路应当是：

```text
传输成功
    -> 结束原因明确且允许继续
        -> 格式校验通过
            -> 业务与证据验收通过
                -> 发布完成结果
```

结束原因不是最终质量结论，却是发布答案前不可跳过的一道门。只要应用对未知状态保持谨慎、对工具调用保留状态机语义、对截断结果拒绝伪装成功，就能避免大量“看起来有答案，实际上只生成了一半”的生产问题。

## 参考资料

- [Spring AI 2.1.0 GA 官方公告](https://spring.io/blog/2026/11/20/spring-ai-2-1-0-GA-available-now/)
- [Spring AI 2.1 升级说明](https://docs.spring.io/spring-ai/reference/upgrade-notes/upgrading-to-2.1.html)
- [Spring AI `FinishReasonCategory` Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/chat/metadata/FinishReasonCategory.html)
- [Spring AI ChatClient Responses 与结束原因分类](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/chatclient/responses.html)
- [Spring AI Chat Model API](https://docs.spring.io/spring-ai/reference/api/chatmodel.html)
- [Spring AI `ChatResponse` Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/chat/model/ChatResponse.html)
- [Spring AI `ChatGenerationMetadata` Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/chat/metadata/ChatGenerationMetadata.html)
- [OpenAI Structured Outputs 官方指南](https://developers.openai.com/api/docs/guides/structured-outputs)
- [OpenAI Reasoning 官方指南](https://developers.openai.com/api/docs/guides/reasoning#allocating-space-for-reasoning)
