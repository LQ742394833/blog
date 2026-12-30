---
title: AI Agent 证据链入门：有引用不等于结论有依据
description: 面向 Java 与 Spring Boot 开发者，讲清如何把 Agent 最终结论与实际工具证据绑定，并在输出前验证引用完整性。
date: 2026-11-17
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - MCP
category: 安全、权限与合规治理
domain: security-governance
level: L3-进阶
articleType: deep-dive
---

# AI Agent 证据链入门：有引用不等于结论有依据

给回答加几个链接，并不能证明回答有依据。

在企业 Agent 中，真正需要解决的问题是：**最终答案里的每一条关键结论，能否准确指向本次运行实际读取过的证据，而且这份证据确实支持该结论。**

本文以“运维分析 Agent 根据监控、变更记录和知识库生成故障结论”为例，介绍一套适合 Java / Spring Boot 项目的证据链设计。核心做法不是让模型自由拼接脚注，而是由应用维护证据台账，让模型只引用稳定的 `evidenceId`，最后再做确定性校验和安全渲染。

## 一、背景：链接是真的，结论仍可能是错的

假设 Agent 输出：

> 订单接口变慢是 10:15 的数据库变更导致的【E-3】。

页面上的 `E-3` 确实能打开一条数据库变更记录，但仍可能存在四类问题：

1. `E-3` 只说明发生过变更，没有说明它导致接口变慢；
2. 工具返回了多条记录，模型引用了没有参与推理的那一条；
3. 页面只保存 URL，原网页后来发生变化，历史结论无法复核；
4. 模型声称引用 `E-9`，但本次运行根本没有取得这份证据。

因此需要区分三个概念：

| 概念 | 回答的问题 | 典型字段 |
| --- | --- | --- |
| 来源 | 证据来自哪里 | `uri`、`title`、`sourceType` |
| 证据快照 | Agent 当时到底看到了什么 | `contentHash`、`capturedAt`、`excerpt` |
| 结论绑定 | 哪条证据支持哪条结论 | `claimId`、`evidenceIds`、`supportType` |

一个可点击链接只解决“来源在哪里”，没有自动解决“当时看到了什么”和“是否支持结论”。

## 二、小白先理解三个核心概念

### 1. Evidence：本次运行实际取得的证据

证据不是模型凭记忆写出的网址，而是工具在本次 Agent Run 中真实返回、并经应用登记的结果。

```json
{
  "evidenceId": "E-3",
  "sourceType": "CHANGE_RECORD",
  "uri": "change://production/order-db/8472",
  "title": "订单库索引变更 #8472",
  "capturedAt": "2026-11-17T02:18:31Z",
  "contentHash": "sha256:8f1c...",
  "excerpt": "10:15 开始创建索引，10:21 完成",
  "sensitivity": "INTERNAL"
}
```

这里的 `evidenceId` 是本次运行内部的稳定编号。模型可以引用它，但不能自行创建它。

### 2. Claim：需要验证的关键结论

不是每句话都需要引用。问候语、过渡句通常不需要，但会影响决策的事实判断应当拆成 Claim。

```json
{
  "claimId": "C-2",
  "text": "10:15 至 10:21 的索引变更与订单接口延迟上升时间重合",
  "evidenceIds": ["E-3", "E-5"],
  "supportType": "CORRELATION"
}
```

`supportType` 很重要。时间重合只能说明相关，不能自动升级为因果。让模型明确输出“事实”“相关性”“推断”或“建议”，比统一写成肯定句更可靠。

### 3. Evidence Ledger：由应用维护的证据台账

证据台账是本次运行允许引用的白名单。它至少承担四项职责：

- 给工具结果分配不可由模型伪造的 `evidenceId`；
- 保存来源、取得时间、摘要和内容哈希；
- 控制哪些字段可以进入模型上下文和最终页面；
- 在输出前验证所有引用都能在台账中找到。

它与日志不同。日志用于排障，证据台账用于回答“这条业务结论依据什么”。两者保留周期、访问权限和字段结构往往不同。

## 三、适用场景与不适用场景

### 适用场景

- 故障分析、风控、法务、财务等需要复核结论的 Agent；
- 同时查询数据库、网页、MCP Resource 和内部 API 的研究型 Agent；
- 需要把答案交给人工审批或下游自动化流程的场景；
- 需要做“引用覆盖率”“无效引用率”评测的生产系统。

### 不适用场景

- 纯创意写作、润色、头脑风暴；
- 简单计算器等结果可由确定性程序直接验证的工具；
- 引用无法带来审计或决策价值的闲聊场景。

证据链也不能替代领域校验。即使两份证据都真实存在，因果判断、权限判断和业务规则仍应由相应的确定性逻辑或人工审核负责。

## 四、工程落地：把取证、生成、校验、展示分层

```text
工具 / MCP Resource / 搜索结果
            ↓
      证据登记与快照
            ↓
   模型生成 Claim + evidenceId
            ↓
   应用校验引用并安全渲染
```

### 第一步：工具返回业务数据，同时登记证据

不要让工具只返回一大段自然语言。应用应先登记证据，再把受控摘要和 `evidenceId` 交给模型。

```java
/**
 * Agent 证据条目。
 *
 * <p>用于记录本次运行实际取得的来源与快照摘要，模型只能引用 evidenceId，
 * 不能修改来源地址、采集时间和内容哈希。</p>
 */
public record EvidenceRecord(
        String evidenceId,
        String sourceType,
        URI uri,
        String title,
        Instant capturedAt,
        String contentHash,
        String excerpt,
        String sensitivity) {
}
```

```java
/**
 * 查询生产变更记录并登记证据。
 *
 * @param changeId 变更记录编号
 * @param toolContext 由服务端注入的可信运行上下文
 * @return 提供给模型的受控证据摘要
 */
@Tool(description = "查询指定变更记录，并返回可引用的证据编号与摘要")
public EvidenceView queryChange(
        @ToolParam(description = "变更记录编号") String changeId,
        ToolContext toolContext) {

    String runId = (String) toolContext.getContext().get("runId");
    ChangeRecord change = changeRepository.getRequired(changeId);

    // MAIN：证据编号、来源与哈希由服务端生成，不能采信模型传入值。
    EvidenceRecord evidence = evidenceLedger.register(
            runId,
            "CHANGE_RECORD",
            URI.create("change://production/" + change.systemCode() + "/" + change.id()),
            change.title(),
            change.occurredAt(),
            change.summary());

    return new EvidenceView(
            evidence.evidenceId(),
            evidence.title(),
            evidence.excerpt(),
            evidence.capturedAt());
}
```

`EvidenceView` 只包含模型完成任务所需的最小字段。完整原文、敏感字段和下载凭据不应因为“方便引用”就全部进入 Prompt。

### 第二步：要求模型输出结构化 Claim

```json
{
  "claims": [
    {
      "claimId": "C-1",
      "text": "订单接口延迟从 10:16 开始明显上升",
      "evidenceIds": ["E-5"],
      "supportType": "FACT"
    },
    {
      "claimId": "C-2",
      "text": "延迟上升与索引变更时间重合",
      "evidenceIds": ["E-3", "E-5"],
      "supportType": "CORRELATION"
    }
  ],
  "summary": "现有证据显示时间相关，但不足以单独证明因果关系。"
}
```

Prompt 中应明确：只能引用给定的 `evidenceId`；证据不足时必须标记不确定性。但 Prompt 只是帮助模型遵守协议，真正的门禁仍应在 Java 代码中执行。

### 第三步：在返回用户前做确定性校验

```java
/**
 * 校验 Agent 最终结论使用的证据引用。
 *
 * @param runId 当前 Agent 运行编号
 * @param answer 模型生成的结构化答案
 * @throws IllegalStateException 引用不存在或关键结论没有证据时抛出
 */
public void validate(String runId, AgentAnswer answer) {
    Set<String> allowedEvidenceIds = evidenceLedger.findByRunId(runId).stream()
            .map(EvidenceRecord::evidenceId)
            .collect(Collectors.toSet());

    for (AgentClaim claim : answer.claims()) {
        // MAIN：关键事实不允许在没有证据的情况下进入最终答案。
        if (claim.supportType() == SupportType.FACT && claim.evidenceIds().isEmpty()) {
            throw new IllegalStateException("事实结论缺少证据：" + claim.claimId());
        }

        Set<String> unknownEvidenceIds = claim.evidenceIds().stream()
                .filter(evidenceId -> !allowedEvidenceIds.contains(evidenceId))
                .collect(Collectors.toSet());

        if (!unknownEvidenceIds.isEmpty()) {
            throw new IllegalStateException("引用了本次运行不存在的证据：" + unknownEvidenceIds);
        }
    }
}
```

这段校验能发现“伪造证据编号”和“事实结论无引用”，但不能判断证据是否真的支持结论。后者需要进一步做规则校验、人工复核，或在评测集中专门评价引用正确性。

### 第四步：页面只渲染服务端解析后的引用

最终页面不应把模型生成的 Markdown 链接直接当作可信链接。推荐流程是：

1. 模型只输出 `E-3` 之类的内部编号；
2. 服务端从证据台账解析标题和受控访问地址；
3. 服务端检查当前用户是否有权查看来源；
4. 前端将引用渲染为明显、可点击的脚注；
5. 无权查看时显示“受限来源”，而不是泄露原始 URI。

OpenAI 官方 Web Search 文档说明，搜索响应可包含 `url_citation` 注解，并要求在展示搜索信息时将内联引用显示为明显、可点击的链接。File Search 也会在消息输出中附带文件引用。应用应保留这些结构化注解，而不是只保存最终纯文本。

对于 MCP，Resource 由 URI 唯一标识，资源元数据还可以携带 `lastModified`。这些字段适合成为证据来源描述的一部分，但 URI 和修改时间仍不等于不可变快照；若业务要求事后复核，还应保存内容哈希或合规快照。

## 五、Spring AI 中放在哪里

Spring AI 的 `ToolCallingAdvisor` 会驱动工具循环，并在默认配置下保留当前循环中的模型消息、工具请求和工具响应。这能让后续模型调用看到工具结果，但不代表框架自动替你建立业务证据链。

推荐边界如下：

- 在 `ToolCallback` 或业务工具方法内部登记证据；
- 通过服务端注入的 `ToolContext` 传递 `runId`、租户等可信上下文；
- 在最终响应离开应用前执行 `EvidenceCitationValidator`；
- 使用 Micrometer Trace 记录耗时和关联标识，不把 Trace 当作证据主存储。

Spring AI 官方文档还说明，工具参数和结果默认不会作为 Span 属性导出，因为其中可能包含敏感信息。不要为了“方便追溯”直接全量开启生产环境的参数与结果导出；证据台账应执行字段最小化、访问控制和保留期限策略。

## 六、常见坑

### 1. 让模型直接生成 URL

模型可能拼错、复用旧链接，甚至生成本次运行从未访问过的地址。应让模型引用内部 `evidenceId`，再由服务端解析真实来源。

### 2. 有引用就判定答案正确

引用存在性、引用覆盖率和引用正确性是不同指标：

- 存在性：编号能否在台账中找到；
- 覆盖率：关键 Claim 是否都有引用；
- 正确性：被引证据是否真正支持 Claim。

前两项可以确定性校验，第三项通常需要规则、评测或人工抽检。

### 3. 只保存 URL，不保存取得时间和版本

网页、工单和知识库都会变化。至少应记录 `capturedAt`、版本或 `lastModified`、内容哈希。是否保存完整快照，需要结合版权、隐私与数据保留要求决定。

### 4. 把相关性写成因果性

两条时间线同时变化，不等于一方导致另一方。结构化输出中应区分 `FACT`、`CORRELATION`、`INFERENCE` 和 `RECOMMENDATION`。

### 5. 把完整工具结果写进 Trace

Trace 适合关联运行，不适合无差别保存合同、客户资料或数据库查询结果。Spring AI 默认关闭敏感参数和结果导出是合理边界，不应轻易绕过。

### 6. 忽略来源访问权限

用户能看到 Agent 答案，不代表他能读取所有底层证据。引用解析必须再次执行对象级授权，不能把内部 URI、临时下载地址或凭据直接交给前端。

## 七、实践建议

可以按以下顺序渐进落地：

1. 先为关键工具结果生成 `evidenceId`，阻止模型自由生成 URL；
2. 将最终答案改成 `Claim + evidenceIds` 的结构化输出；
3. 增加“未知引用”和“事实无引用”两项确定性门禁；
4. 保存取得时间、来源版本和内容哈希；
5. 建立引用覆盖率、无效引用率和引用正确率评测；
6. 对高风险结论增加人工复核，不把模型自评当成最终验证。

建议至少监控以下指标：

| 指标 | 含义 |
| --- | --- |
| `citation_unknown_total` | 引用了本次运行不存在的证据 |
| `claim_without_evidence_total` | 关键事实没有任何证据 |
| `citation_coverage_ratio` | 有引用的关键 Claim 占比 |
| `citation_correctness_ratio` | 抽检或评测中，引用真正支持结论的占比 |
| `evidence_access_denied_total` | 用户无权打开引用来源的次数 |

不要把 `citation_coverage_ratio = 100%` 当作质量终点。每句话都带脚注，仍可能每个脚注都不支持对应结论。

## 八、总结

生产级 Agent 的引用体系，不是“让模型在答案后面附几个链接”，而是建立一条可验证的数据链：

1. 工具真实取得来源；
2. 应用登记证据并生成稳定编号；
3. 模型把关键 Claim 绑定到证据编号；
4. 应用校验引用存在性与覆盖率；
5. 页面按权限解析并展示来源；
6. 通过评测或人工复核检查证据是否真正支持结论。

最终要守住的工程边界是：**模型可以提出结论和引用意图，但证据身份、访问权限和引用有效性必须由应用掌控。**

## 参考资料

- [OpenAI API：Web search](https://developers.openai.com/api/docs/guides/tools-web-search)
- [OpenAI API：File search](https://developers.openai.com/api/docs/guides/tools-file-search)
- [OpenAI API：Citation formatting](https://developers.openai.com/api/docs/guides/citation-formatting)
- [Model Context Protocol：Resources（2025-11-25）](https://modelcontextprotocol.io/specification/2025-11-25/server/resources)
- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference：ToolCallingAdvisor](https://docs.spring.io/spring-ai/reference/api/tools/tool-calling-advisor.html)
- [Spring AI Reference：Observability](https://docs.spring.io/spring-ai/reference/observability/)
