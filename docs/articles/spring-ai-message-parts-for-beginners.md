---
title: Spring AI 2.1 Message Parts 入门：别把推理、工具调用和多模态内容压成一个字符串
description: 面向 Java 与 Spring Boot 初学者，讲清 Spring AI 2.1 有序消息部件、完整会话持久化、流式聚合与供应商私有负载边界。
date: 2026-10-30
tags:
  - Spring AI
  - Message Parts
  - Tool Calling
  - 多模态
  - Java
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L1-入门
articleType: guide
---

# Spring AI 2.1 Message Parts 入门：别把推理、工具调用和多模态内容压成一个字符串

很多聊天系统保存消息时只有三个字段：`conversationId`、`role` 和 `content`。在纯文本问答里，这种设计足够简单；但模型开始推理、调用工具、接收图片后，一条消息已经不再等于一段字符串。

Spring AI 2.1 引入有序的 `MessagePart` 列表，用不同部件表达文本、推理、工具调用、工具结果、媒体和框架暂未识别的供应商内容。它最重要的价值不是“类型更多”，而是让应用能够**完整保存并按原顺序恢复一个模型回合**。

> 版本说明：截至本文写作时，Spring AI 最新稳定版为 2.0.2，2.1.0-RC1 仍是预发布版本。`MessagePart` API 自 2.1.0 起提供，2.0.x 项目不能直接复制本文代码；正式版发布前，类名和访问器仍可能调整，升级时应再次核对官方文档与 Javadoc。

## 一、背景：`role + content` 为什么不够了

假设用户问：“读取这张发票图片，查询订单，再说明是否需要退款。”模型的一次助手回合可能按顺序包含：

1. 推理摘要；
2. 对 `queryOrder` 的工具调用；
3. 一段解释文字；
4. 对 `calculateRefund` 的第二次工具调用。

如果只保存最终文本，至少会丢失：

- 工具调用名称、参数和调用标识；
- 推理模型要求后续回放的签名或加密负载；
- 图片、音频、文档等媒体；
- 各部件原本的先后顺序；
- 当前框架版本尚未建模、但供应商下一轮仍需要的内容块。

页面展示最终答案时，`getText()` 仍然很方便；但需要恢复对话、继续工具循环或审计完整回合时，它只是完整消息的一个视图。

## 二、小白先理解三个层次

### 1. Message：一条角色消息

`UserMessage`、`AssistantMessage`、`ToolResponseMessage` 都属于消息。它们描述“谁在这一轮说了什么”。

### 2. MessagePart：消息中的一个有类型片段

一条消息可以由多个部件组成。Spring AI 2.1 官方文档列出的主要类型如下：

| 部件类型 | 表达内容 | 工程关注点 |
| --- | --- | --- |
| `TextPart` | 普通文本 | 可用于最终展示，但不是完整消息 |
| `ReasoningPart` | 推理文本、摘要、脱敏标志或供应商负载 | 不等于允许展示完整思维链 |
| `ToolCallPart` | 助手请求调用工具 | 需要保留调用标识、名称、参数与顺序 |
| `ToolResultPart` | 工具执行结果 | 结果也可能包含非文本部件 |
| `MediaPart` | 图片、音频、视频或文档 | 关注存储位置、授权和生命周期 |
| `UnknownPart` | 框架当前尚未建模的供应商内容 | 不理解也不能随意丢弃 |

### 3. 完整回合：按原顺序组合的语义

部件顺序不是排版细节。下面两种消息并不必然等价：

```text
推理摘要 → 工具调用 → 文本 → 第二次工具调用
文本 → 两个工具调用 → 推理摘要
```

因此，持久化时不能先按类型分组，再在恢复时重新拼接。系统必须保留原始顺序。

## 三、旧访问器还能不能用

可以，但要知道它们解决的是“读取某类内容”，不是“保存完整消息”。

Spring AI 2.1 的兼容访问器可以理解为有序部件列表上的视图：

- `getText()` 连接消息中的文本部件；
- `getMedia()` 选择媒体部件；
- `AssistantMessage.getToolCalls()` 选择工具调用部件；
- `AssistantMessage.getReasoning()` 选择推理部件。

选择方式应由业务目标决定：

| 业务目标 | 推荐读取方式 |
| --- | --- |
| 聊天窗口展示最终文字 | `getText()` |
| 记录工具调用审计事件 | 遍历 `getParts()` 并识别工具调用部件 |
| 恢复下一轮模型请求 | 保存完整消息和有序部件 |
| 构建搜索索引 | 提取允许索引的文本，不索引私有负载 |

## 四、适用场景与不适用场景

### 适用场景

- 需要持久化并恢复包含工具调用的会话；
- 使用推理模型，供应商要求回放 reasoning signature 或 encrypted reasoning；
- 流式完成后还要继续工具循环或下一轮对话；
- 需要审计文本、推理摘要、工具调用和媒体的原始顺序；
- 希望框架升级后仍保留旧版本不认识的供应商内容。

### 不适用场景

- 只展示一次性最终文本，之后不恢复、不重放也不审计完整回合；
- 想借它直接展示模型完整思维链：`ReasoningPart` 可能只有摘要、签名、加密内容或脱敏块；
- 想自动实现跨供应商无损迁移：私有负载与未知内容通常绑定原供应商；
- 只需要定义稳定的业务事件协议：模型消息结构不能替代业务领域事件。

## 五、Spring Boot 工程落地思路

### 1. 先锁定 2.1 预发布版本

如果只是学习或验证，可以在隔离分支使用 2.1.0-RC1。生产项目仍需结合团队的预发布依赖策略决定是否采用：

```xml
<properties>
    <java.version>17</java.version>
    <spring-ai.version>2.1.0-RC1</spring-ai.version>
</properties>

<dependencyManagement>
    <dependencies>
        <dependency>
            <groupId>org.springframework.ai</groupId>
            <artifactId>spring-ai-bom</artifactId>
            <version>${spring-ai.version}</version>
            <type>pom</type>
            <scope>import</scope>
        </dependency>
    </dependencies>
</dependencyManagement>
```

Spring AI 2.x 的官方基线是 Spring Boot 3.4.x 和 Java 17。仍在 Java 8 的项目不能只升级一个依赖，需要先规划运行时与 Spring Boot 升级。

### 2. 展示文本与保存原消息分开处理

```java
/**
 * 处理一次完整的助手消息。
 *
 * <p>用户界面只消费文本视图；会话仓储保存完整消息，避免工具调用、媒体、
 * 推理负载和部件顺序在下一轮恢复时丢失。</p>
 *
 * @param conversationId 会话标识
 * @param message Spring AI 返回的完整助手消息
 * @return 可直接展示给用户的文本
 */
public String handleAssistantMessage(String conversationId, AssistantMessage message) {
    // MAIN：完整消息用于恢复，不能用 getText() 的结果代替。
    conversationMessageRepository.save(conversationId, message);

    // 文本视图只负责界面展示，不承担会话恢复职责。
    return message.getText();
}
```

这里故意没有把消息转换为只有 `role` 和 `content` 的 DTO。具体仓储格式可以是 JSON、关系表或事件日志，但必须经过真实的序列化往返测试，证明部件类型、顺序、属性和私有负载都能恢复。

### 3. 审计时只提取允许记录的信息

```java
/**
 * 为消息部件生成最小化审计记录。
 *
 * <p>示例仅记录部件类型和位置，不记录推理正文、媒体内容或供应商私有负载。</p>
 *
 * @param conversationId 会话标识
 * @param message 完整助手消息
 */
public void auditMessageParts(String conversationId, AssistantMessage message) {
    List<MessagePart> parts = message.getParts();

    for (int index = 0; index < parts.size(); index++) {
        MessagePart part = parts.get(index);

        // MAIN：审计保留原始位置，但不输出 payload，避免私有或加密内容进入日志。
        log.info("助手消息部件已接收，conversationId={}, index={}, partType={}",
                conversationId, index, part.getClass().getSimpleName());
    }
}
```

这个示例没有为了“看起来完整”而解析所有部件。真正需要审计工具名或媒体类型时，再按当前锁定版本的 Javadoc 对相应类型做显式分支，并为敏感字段制定访问规则。

### 4. 持久化模型至少要表达这些信息

```text
conversation_message
├── conversation_id
├── sequence_no
├── role
├── provider
├── model
├── message_payload
├── payload_format_version
└── created_at
```

`message_payload` 应保存完整有序结构，而不是拼接文本。`provider` 很重要，因为 opaque payload 和 unknown content 往往只能交回原供应商适配器。`payload_format_version` 用于在框架或序列化格式升级时执行显式迁移。

如果当前仓储无法完整保存部件，应让能力验收失败或明确禁止恢复这类会话，不要静默降级为纯文本。

## 六、`OpaquePayload` 与 `UnknownPart` 的边界

### `OpaquePayload`：应用不应解释的供应商数据

`MessagePart.payload()` 可以携带供应商拥有的数据，例如 thinking signature 或 encrypted reasoning。应用的职责通常是：

1. 原样保存；
2. 只回放给生成它的同一供应商；
3. 不把它默认写入日志或展示给用户；
4. 不修改、不拼接，也不假设其内部格式稳定。

### `UnknownPart`：当前不认识，不代表可以删除

当框架遇到当前版本尚未建模的供应商内容时，可以用 `UnknownPart` 保留。它是一种前向兼容容器，不是“无用垃圾”。

如果持久化层为了字段整洁而删掉它，可能出现一种隐蔽故障：当前页面仍能展示文本，但下一轮交回供应商时缺少继续推理或恢复工具流程所需的数据。

## 七、流式响应不能只靠字符串拼接

流式调用返回的是增量分片。2.1 的流式契约中，分片可携带带索引的 partial parts 和响应标识，框架的 `MessageAggregator` 负责重建完整部件。

有两条边界尤其重要：

- 只关心页面文字时，可以继续消费文本增量；
- 需要保存可恢复消息时，应保存框架聚合后的完整消息，不能把文本分片手工连接后伪造完整 `AssistantMessage`。

官方升级说明还指出，默认情况下工具调用会缓冲后以完整调用到达；partial parts 本身不是可执行的工具调用。不要在分片尚未完整时提前执行工具，否则可能拿到不完整参数或重复执行。

## 八、常见坑

### 1. 把 `getText()` 当作完整消息

它适合展示，不足以恢复工具调用、推理负载和媒体。

### 2. 自定义 DTO 只有 `role` 与 `content`

这类 DTO 会在序列化边界悄悄丢数据。问题往往要到下一轮模型调用才暴露。

### 3. 按类型重新排序部件

“先放文本，再放工具”看似整齐，却改变了供应商返回的原始语义。

### 4. 丢弃 `UnknownPart`

当前业务代码不理解，不代表同一供应商的后续请求不需要。

### 5. 把 payload 打进日志

私有、加密或签名数据不应默认进入日志平台。日志应记录类型、位置和关联标识，而不是原文。

### 6. 在流式分片阶段执行工具

分片不是完整工具调用。应等待框架产出完整调用，并沿用既有工具调用管理流程。

### 7. 把 2.1 示例复制到 2.0.x

`MessagePart` 是 2.1 能力。版本不匹配时应升级或维持 2.0.x 的消息模型，不能用反射或自定义兜底伪造兼容。

### 8. 宣称可以跨模型无损回放

统一抽象降低了适配成本，但 opaque payload 与 unknown content 仍可能只有原供应商理解。

## 九、建议的测试清单

至少准备以下自动化测试：

1. 文本 + 工具调用消息序列化后，类型和顺序保持不变；
2. 同一条消息包含两个工具调用时，调用标识和参数不丢失；
3. 带媒体的用户消息恢复后，媒体引用和授权信息仍有效；
4. 带供应商 payload 的推理消息往返后字节或结构保持不变；
5. `UnknownPart` 经仓储往返后仍存在；
6. 流式聚合后的完整消息可以继续下一轮调用；
7. 日志、指标和异常信息中不出现 payload、媒体原文或不应展示的推理内容；
8. 切换供应商时显式拒绝不兼容的私有部件，而不是静默删除。

## 十、实践建议

1. 明确区分“展示文本”“审计事件”和“可恢复消息”三种数据用途；
2. 保存完整有序部件，同时给持久化格式设置版本号；
3. 将 provider 与消息一起保存，避免私有负载被发给错误供应商；
4. 对推理、媒体和 opaque payload 设置更严格的数据保留、授权与脱敏规则；
5. 用真实供应商响应做序列化往返测试，不只测试手工构造的纯文本消息；
6. 采用 2.1.0-RC1 时锁定版本，并在正式版发布后进行 API 与持久化兼容性回归。

## 十一、总结

现代模型的一条消息，可能同时包含文本、推理、工具调用、工具结果、媒体和供应商私有内容。把它压成一个字符串，表面上数据库更简单，代价却是会话无法可靠恢复、工具循环缺少上下文、流式结果难以重放。

Spring AI 2.1 的 `MessagePart` 用有序类型列表保留这些语义。工程上最重要的原则是：**文本视图用于展示，完整消息用于恢复；不认识的部件也要保留，供应商私有负载只做原样回放。**

## 参考资料

- [Spring AI 2.1 Chat Model API：Message Parts](https://docs.spring.io/spring-ai/reference/2.1/api/chatmodel.html)
- [Spring AI 2.1 Upgrade Notes](https://docs.spring.io/spring-ai/reference/2.1/upgrade-notes.html)
- [Spring AI 2.1 MessagePart Javadoc](https://docs.spring.io/spring-ai/docs/2.1.x/api/org/springframework/ai/chat/messages/part/MessagePart.html)
- [Spring AI 2.1 OpenAI Responses API](https://docs.spring.io/spring-ai/reference/2.1-SNAPSHOT/api/chat/openai-responses-chat.html)
- [Spring AI 官方 Releases](https://github.com/spring-projects/spring-ai/releases)
