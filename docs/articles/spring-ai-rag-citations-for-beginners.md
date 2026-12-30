---
title: Spring AI RAG 引用溯源入门：让答案告诉用户依据来自哪里
description: 面向 Java 开发者讲清 RAG 引用溯源的证据边界、Spring AI 工程实现、来源 DTO、编号映射、常见坑与验证方法。
date: 2026-07-27
tags:
  - Spring AI
  - RAG
  - 引用溯源
  - Java
  - Spring Boot
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI RAG 引用溯源入门：让答案告诉用户依据来自哪里

RAG 能让模型基于企业资料回答，但“回答得像真的”还不够。用户通常还会追问：这句话来自哪份制度、哪一页、哪个版本？

如果系统只返回一段模型文本，即使内部已经检索到正确文档，用户仍然无法核对依据，开发人员也很难定位错误答案究竟来自检索、上下文拼装还是模型生成。

这篇文章面向有 Java / Spring Boot 基础、刚开始做 AI 工程的读者，重点讲清：

1. RAG 引用与普通超链接有什么区别。
2. 为什么引用编号必须由程序维护，不能完全交给模型。
3. 如何用 Spring AI 显式检索文档、组织上下文并返回来源列表。
4. 哪些元数据要在文档入库时保存。
5. 如何处理无证据、重复来源、版本变化和权限隔离。

> 本文示例按 2026 年 7 月 27 日可访问的 Spring AI 2.0.0 官方参考文档与 API 文档编写。不同 `VectorStore` 对检索得分和元数据类型的支持可能不同，应以所用实现的官方说明为准。

## 背景与问题

一个常见的 RAG 接口只有字符串返回值：

```java
String answer = chatClient.prompt()
        .user(question)
        .call()
        .content();
```

这种接口适合演示，却没有暴露生成答案时使用的证据。真实业务中会出现几个问题：

| 问题 | 后果 |
| --- | --- |
| 用户看不到出处 | 无法判断答案是否来自正式制度 |
| 开发人员拿不到命中文档 | 错误回答难以复盘 |
| 模型自行编写链接或页码 | 可能生成不存在的来源 |
| 文档更新后仍展示旧链接 | 答案和证据版本不一致 |
| 引用列表未做权限控制 | 可能泄露不可见文档的标题或地址 |

因此，引用溯源不是在答案末尾随手拼几个 URL，而是 RAG 响应协议的一部分。

## 核心概念

### 1. 检索证据不等于模型结论

一次可追溯的 RAG 请求可以拆成三层：

```text
用户问题
   ↓
检索证据：程序从 VectorStore 取回的 Document
   ↓
生成结论：模型依据证据组织出的自然语言答案
```

只有中间层是应用实际检索到的资料。模型在答案里输出的 `[1]`，只是文本，不自动证明它真的引用了第一份文档。

工程上应该同时保存两类数据：

- `answer`：模型生成的答案。
- `sources`：程序根据本次检索结果构造的来源列表。

前端点击来源时使用 `sources` 中的受控地址，不解析模型临时生成的 URL。

### 2. 引用至少需要哪些元数据

Spring AI 的 `Document` 包含文本和元数据，向量检索结果还可能带有得分。为了生成可用引用，文档入库时至少应保存：

| 元数据 | 作用 |
| --- | --- |
| `sourceId` | 稳定识别业务文档 |
| `title` | 展示来源标题 |
| `sourceUrl` | 指向用户可访问的详情页 |
| `sourceVersion` | 说明引用的是哪个版本 |
| `pageNumber` 或 `section` | 帮助用户定位原文位置 |
| `tenantId`、`visibility` | 建立检索和展示权限边界 |

不要等到回答阶段再从切片正文猜标题和页码。解析 PDF、Word 或网页时就应把可靠的来源信息写进元数据。

### 3. 引用编号应由程序分配

假设本次检索得到三条证据，程序可以按最终上下文顺序编号：

```text
[1] 员工手册，第 12 页
[2] 请假管理制度，第 3.2 节
[3] 考勤常见问题，问题 8
```

传给模型的上下文和返回给前端的 `sources` 必须共用同一份编号映射。否则经过重排、去重或过滤后，模型看到的 `[2]` 可能已经不是前端展示的第二项。

## 适用场景与不适用场景

### 适合使用引用溯源

- 企业制度、产品手册、运维知识库等需要人工核对的问答。
- 法务、财务、医疗等高风险辅助场景，但引用不能替代专业复核。
- 客服助手，需要让客服快速打开原文确认。
- RAG 评测与故障排查，需要记录一次回答使用过的证据。

### 不适合把引用当成充分保证

- 闲聊、改写、翻译等没有外部知识检索的任务。
- 用户要求创作，不存在可核对的事实来源。
- 文档本身不可靠、过期或相互冲突。
- 模型答案包含复杂推断，仅靠“附近有引用”不能证明每个结论都被资料支持。

引用提升的是可核对性，不代表答案自动正确。高风险业务仍需权限校验、有效期判断、置信度治理和人工复核。

## 工程落地思路

下面采用一条容易理解和调试的显式流程：

```text
校验用户权限
  -> 检索 Document
  -> 按最终顺序编号
  -> 拼装带编号的上下文
  -> 调用模型生成答案
  -> 返回 answer + sources
```

Spring AI 也提供 `QuestionAnswerAdvisor` 和模块化 RAG 能力，适合把检索接入 Advisor 链。本文显式执行检索，是为了让初学者看清证据从哪里产生，并让业务接口稳定拿到同一批来源。

### 1. 定义响应对象

```java
package com.llcoding.blog.ai.rag;

import java.util.List;

/**
 * 可追溯 RAG 回答。
 *
 * <p>该对象同时返回模型答案与应用确认过的检索来源，适用于知识库问答接口。</p>
 *
 * @param answer 模型基于检索上下文生成的答案
 * @param sources 本次回答使用的来源列表
 */
public record RagAnswer(String answer, List<RagSource> sources) {
}
```

```java
package com.llcoding.blog.ai.rag;

/**
 * RAG 引用来源。
 *
 * <p>该对象只暴露当前用户有权查看的来源信息，编号与模型上下文中的引用编号一致。</p>
 *
 * @param number 引用编号
 * @param sourceId 业务文档标识
 * @param title 来源标题
 * @param location 原文位置，例如页码或章节
 * @param sourceUrl 受控的原文访问地址
 * @param version 来源版本
 */
public record RagSource(int number, String sourceId, String title,
        String location, String sourceUrl, String version) {
}
```

这里没有把整段切片正文直接返回前端。是否展示摘要应根据业务敏感性单独决定，不应因为向量检索命中就默认公开全文。

### 2. 显式检索并建立编号映射

```java
package com.llcoding.blog.ai.rag;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.document.Document;
import org.springframework.ai.vectorstore.SearchRequest;
import org.springframework.ai.vectorstore.VectorStore;
import org.springframework.stereotype.Service;

/**
 * 可追溯知识库问答服务。
 *
 * <p>该服务负责检索用户有权访问的文档、建立稳定引用编号，并将答案和来源一并返回。</p>
 */
@Service
public class TraceableRagService {

    private final VectorStore vectorStore;
    private final ChatClient chatClient;

    public TraceableRagService(VectorStore vectorStore, ChatClient.Builder chatClientBuilder) {
        this.vectorStore = vectorStore;
        this.chatClient = chatClientBuilder.build();
    }

    /**
     * 基于当前租户知识库回答问题，并返回本次使用的来源。
     *
     * @param tenantId 当前登录用户所属租户标识
     * @param question 用户问题
     * @return 包含答案和受控来源列表的响应
     */
    public RagAnswer ask(String tenantId, String question) {
        // MAIN: 检索条件必须包含业务隔离边界，禁止先跨租户召回再在展示阶段过滤。
        List<Document> documents = vectorStore.similaritySearch(
                SearchRequest.builder()
                        .query(question)
                        .topK(6)
                        .similarityThreshold(0.72)
                        .filterExpression("tenantId == '" + tenantId + "' AND status == 'PUBLISHED'")
                        .build());

        // MAIN: 没有证据时直接返回明确结果，不允许模型绕过知识库凭自身记忆作答。
        if (documents.isEmpty()) {
            return new RagAnswer("当前知识库中没有找到足够依据，暂时无法回答。", List.of());
        }

        Map<String, Document> uniqueSources = new LinkedHashMap<>();
        for (Document document : documents) {
            String sourceId = document.getMetadata().get("sourceId").toString();
            uniqueSources.putIfAbsent(sourceId, document);
        }

        List<RagSource> sources = new ArrayList<>();
        StringBuilder context = new StringBuilder();
        int number = 1;
        for (Document document : uniqueSources.values()) {
            Map<String, Object> metadata = document.getMetadata();
            String location = metadata.get("location").toString();

            sources.add(new RagSource(
                    number,
                    metadata.get("sourceId").toString(),
                    metadata.get("title").toString(),
                    location,
                    metadata.get("sourceUrl").toString(),
                    metadata.get("sourceVersion").toString()));

            context.append("[").append(number).append("] ")
                    .append(metadata.get("title")).append("，位置：").append(location).append("\n")
                    .append(document.getText()).append("\n\n");
            number++;
        }

        String answer = chatClient.prompt()
                .system("""
                        你是企业知识库助手。只能依据给定资料回答。
                        每个事实结论后使用对应的 [编号] 标注依据。
                        资料不足或相互冲突时必须明确说明，不得补写资料中不存在的事实。
                        不得生成资料列表之外的编号、标题、页码或链接。
                        """)
                .user(user -> user.text("""
                        用户问题：
                        {question}

                        可用资料：
                        {context}
                        """)
                        .param("question", question)
                        .param("context", context.toString()))
                .call()
                .content();

        return new RagAnswer(answer, List.copyOf(sources));
    }
}
```

示例直接拼接过滤表达式，只是为了突出引用主线。`tenantId` 应来自登录态中的受控身份，不应直接信任请求参数；动态条件较复杂时，可使用 Spring AI 的类型化过滤表达式 API。

`similarityThreshold(0.72)` 只是演示值，不是通用最佳值。不同 Embedding 模型、向量库和语料的得分分布不同，必须通过自己的评测集确定阈值。

### 3. 为什么先去重再编号

一份原始文档可能有多个切片同时命中。如果直接把每个切片都展示成一个来源，用户会看到多条相同标题。

示例用 `sourceId` 保留第一次出现的文档，实现来源级去重。但这是一种简化：如果同一文档的两个切片分别支撑不同结论，生成上下文时不应丢掉其中一个切片。

更完整的实现可以采用两层结构：

- 证据层保留全部有效切片，供模型生成。
- 展示层按 `sourceId + sourceVersion` 合并来源，供前端展示。

此时还需要维护“证据编号到展示来源”的明确映射，不能只用一个 `putIfAbsent` 解决全部问题。

### 4. Controller 只返回业务响应

```java
package com.llcoding.blog.ai.rag;

import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 知识库问答接口。
 *
 * <p>该接口从认证上下文取得租户边界，并返回答案与结构化来源。</p>
 */
@RestController
@RequestMapping("/api/knowledge")
public class KnowledgeQuestionController {

    private final TraceableRagService traceableRagService;

    public KnowledgeQuestionController(TraceableRagService traceableRagService) {
        this.traceableRagService = traceableRagService;
    }

    /**
     * 回答当前用户的知识库问题。
     *
     * @param request 问答请求
     * @return 带引用来源的回答
     */
    @PostMapping("/ask")
    public RagAnswer ask(@RequestBody KnowledgeQuestionRequest request) {
        String tenantId = CurrentUserContext.getRequiredTenantId();
        return traceableRagService.ask(tenantId, request.question());
    }
}
```

`CurrentUserContext` 代表项目自己的认证上下文，不是 Spring AI 内置类型。示例没有从请求体读取 `tenantId`，因为数据隔离条件必须来自可信身份。

## 引用系统还需要哪些验证

### 1. 编号一致性

至少检查：

- 答案中出现的每个编号都存在于 `sources`。
- `sources` 中没有超出本次检索结果的来源。
- 重排、去重后重新编号，不复用旧顺序。

如果业务要求严格，可以在返回前解析答案中的 `[n]` 并校验编号范围；发现模型生成不存在的编号时，应让本次请求失败或进入明确的重试流程，而不是静默删除。

### 2. 权限一致性

引用标题和 URL 本身也可能是敏感信息。必须保证：

1. 检索前已经按租户、角色、文档状态过滤。
2. 返回前再次确认来源 URL 对当前用户有效。
3. 原文详情接口自身仍执行权限校验，不能只依赖链接不可猜测。

### 3. 版本一致性

文档更新后，旧回答中的引用可能指向已经变化的网页。需要审计的系统应记录：

- `sourceId`
- `sourceVersion`
- 切片 ID
- 回答时间
- 检索得分
- 使用的模型与知识库索引版本

如果原文系统支持历史版本，引用应尽量指向对应版本；否则界面应提示“来源已更新”，避免把当前内容误认为当时证据。

### 4. 有证据不代表证据支持结论

最容易漏掉的评测是“引用正确性”：

- 引用的资料是否真的包含该结论？
- 结论是否遗漏限制条件？
- 多个引用相互冲突时，答案是否说明冲突？
- 答案中的数字、日期、主体是否能在证据中逐项找到？

不能只检查答案末尾“有没有 `[1]`”。格式正确不等于语义受到证据支持。

## 常见坑

### 1. 让模型自己生成来源链接

模型可能补全一个看起来合理但不存在的 URL。链接必须来自文档元数据或受控的业务路由，由程序返回。

### 2. 检索后过滤越权来源

如果越权文档已经进入 Prompt，模型就可能使用其中内容。权限过滤必须发生在向量检索阶段，展示阶段过滤已经太晚。

### 3. 用文件名代替稳定来源标识

文件可能重命名，也可能不同目录重名。应使用内容平台或业务数据库中的稳定 `sourceId`。

### 4. 丢失页码和章节信息

文本切片后如果没有保留页码、标题层级或段落锚点，最终只能引用整份文档，用户仍要自己翻找。定位信息应在解析和切片阶段写入元数据。

### 5. 把检索得分直接当成可信概率

相似度得分用于排序和阈值判断，不等于“答案正确概率”。不同向量库、距离度量和 Embedding 模型的分数含义可能不同。

### 6. 流式输出时过早固定来源

如果检索在生成前已经完成，可以先把来源作为独立事件发给前端，再流式发送答案。如果工作流还会二次检索或调用工具，应在证据集合最终确定后再发布来源，避免编号中途变化。

### 7. Prompt 要求了引用，就认为一定可靠

Prompt 只能约束模型行为，不能替代程序编号、权限过滤、版本记录和结果校验。引用溯源是一条工程链路，不是一句提示词。

## 实践建议

### 建议一：先定义响应协议

在开发前先约定 `answer`、`sources`、编号、版本和定位字段，避免前端只能解析模型生成的 Markdown。

### 建议二：把来源信息作为必填摄入质量指标

知识库导入时检查 `sourceId`、标题、版本和访问地址。缺少必要来源信息的文档不应进入需要严格引用的知识库。

### 建议三：保留原始证据日志，但限制访问

线上排障需要知道模型看过哪些切片。证据日志可能包含敏感正文，应设置访问权限、保留期限和脱敏策略，不能直接写入普通 INFO 日志。

### 建议四：建立引用专项评测集

至少包含：单来源、多来源、无答案、冲突资料、过期版本、越权文档和数字类问题。每次更换模型、切片策略、重排器或 Prompt 后都执行回归。

### 建议五：区分“查看来源”和“证明结论”

界面可以展示来源卡片方便用户查看，但高风险结论还应做到句子级引用，并让评测检查每个关键结论是否受到对应证据支持。

## 总结

RAG 引用溯源的核心不是让模型学会输出 `[1]`，而是让应用掌握证据链：

1. 文档摄入时保存稳定、可靠的来源元数据。
2. 检索阶段先执行权限和状态过滤。
3. 以最终证据顺序建立程序可控的引用编号。
4. 模型只负责基于编号证据组织答案。
5. 接口同时返回 `answer` 和结构化 `sources`。
6. 对编号、权限、版本和引用正确性做专项验证。

当答案出错时，团队应该能够回答“检索到了什么、模型看到了什么、用户能打开什么”。做到这一点，RAG 才从一个会生成文字的功能，变成可核对、可审计、可持续优化的工程系统。

## 参考资料

- [Spring AI Reference：Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [Spring AI Reference：Vector Databases](https://docs.spring.io/spring-ai/reference/api/vectordbs.html)
- [Spring AI Reference：Advisors API](https://docs.spring.io/spring-ai/reference/api/advisors.html)
- [Spring AI API：Document](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/document/Document.html)
- [Spring AI API：SearchRequest](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/vectorstore/SearchRequest.html)
