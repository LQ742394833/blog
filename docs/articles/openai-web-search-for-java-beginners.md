---
title: OpenAI Web Search 入门：让 Java AI 应用在需要最新信息时再联网
description: 面向有 Java 和 Spring Boot 基础、但 AI 经验较少的读者，系统讲清 OpenAI Web Search 的定位、适用边界、成本与工程化接入方式，帮助你在 Spring Boot 项目里安全地做“可联网回答”。
date: 2026-06-28
tags:
  - OpenAI
  - Web Search
  - Java
  - Spring Boot
  - AI 工程化
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L1-入门
articleType: guide
---

# OpenAI Web Search 入门：让 Java AI 应用在需要最新信息时再联网

很多 Java 团队开始做 AI 功能后，第一反应都是先把问答接口接起来，然后让模型“尽量回答更多问题”。  
但业务一旦遇到下面这些场景，单纯依赖模型训练时的知识就不够了：

- 用户问“今天”“本周”“最新”的信息
- 用户问政策、价格、活动、比赛结果、公告等时效性内容
- 你希望答案给出可点击的来源，而不是只给一段自然语言总结
- 你不想自己先搭一套搜索抓取、网页清洗、摘要整合链路

这时，`OpenAI Web Search` 就很有价值。它的核心作用不是“让模型更聪明”，而是：

> **让模型在有需要时，先查最新网页，再基于检索结果回答，并带上引用来源。**

如果你是刚接触 AI 工程化的 Java / Spring Boot 开发者，这篇文章重点帮你理解 8 件事：

1. OpenAI Web Search 到底解决什么问题
2. 它和普通大模型问答、RAG、自建搜索有什么区别
3. 哪些场景适合用，哪些场景不适合用
4. 在 Spring Boot 里如何以网关方式接入
5. 代码层面最少要管住哪些参数
6. 如何处理引用、成本、日志和失败排查
7. 常见误区有哪些
8. 小团队怎么用最省心

## 背景与问题

先看一个很常见的业务需求：

> 做一个“AI 行业资讯助手”，用户可以在你的网站里直接提问：“今天 OpenAI 发布了什么新功能？”“某个模型最近价格有没有变化？”“某个 AI 框架最新推荐写法是什么？”

如果你只是把问题直接发给模型，会遇到三个现实问题：

### 1. 模型知识不是实时的

模型再强，也不等于掌握此刻互联网上刚刚发生的新信息。  
尤其是“今天”“刚发布”“目前价格”“最新版本”这类问题，本质上都需要联网检索。

### 2. 没有来源时，业务很难信任答案

在企业场景里，很多人并不满足于“听起来像对的”。  
他们通常还会追问：

- 这个结论从哪来？
- 是官方文档还是二手博客？
- 能不能点开原文看？

如果你的接口没有来源信息，最终很容易沦为“演示效果不错，但生产没人敢依赖”。

### 3. 自己搭搜索链路并不轻

你当然可以自己做：

- 调搜索引擎 API
- 拉网页正文
- 清洗 HTML
- 去广告、去导航、去噪声
- 再把结果塞回模型做总结

但对很多刚起步的团队来说，这条路工程成本并不低。  
OpenAI Web Search 的价值就在于：**把“联网检索 + 回答 + 引用”合在一个工具调用里完成。**

## 先把核心概念讲清楚

截至 **2026-06-28**，OpenAI 官方 `Web search` 指南明确说明：Web Search 是 Responses API 中的内置工具之一，允许模型在生成回答前访问互联网，并返回带引用的结果。

你可以把它理解为：

| 概念 | 适合小白的理解 |
| --- | --- |
| 大模型本体 | 会推理、会生成文字，但不天然等于实时联网 |
| Web Search 工具 | 给模型一个“查最新网页”的能力 |
| Responses API | 模型 + 工具 + 多轮状态 的统一调用入口 |
| 引用（citation） | 告诉你答案引用了哪些网页来源 |

### OpenAI 官方现在把 Web Search 分成三类

OpenAI 当前文档把 Web Search 相关使用方式大体分成三种：

| 类型 | 适合什么情况 | 典型特点 |
| --- | --- | --- |
| 非推理式 Web Search | 快速查一个事实 | 快、简单、适合轻量查询 |
| 推理模型的 Agentic Search | 需要边查边判断 | 更灵活，但更慢 |
| Deep Research | 长时间、多来源研究 | 适合深度报告，通常配合 Background mode |

对大部分 Java Web 项目来说，第一步通常不需要一上来就做深度研究。  
**先把“用户问最新信息时，模型能可靠联网并给引用”跑通，往往已经足够有价值。**

## 它和 RAG、自建搜索、普通问答有什么区别

这个点非常关键，因为很多初学者容易把这些方案混在一起。

| 方案 | 更擅长什么 | 不擅长什么 |
| --- | --- | --- |
| 普通模型问答 | 通用解释、已有知识回答 | 最新信息、强时效内容 |
| Web Search | 查互联网最新公开信息，并给来源 | 企业内部私有知识检索 |
| File Search / 托管检索 | 查你上传到平台的资料 | 公开互联网实时信息 |
| 自建 RAG | 查你自己的知识库，控制力更强 | 首次建设成本更高 |
| 自建搜索链路 | 控制抓取、排序、清洗全过程 | 工程复杂度最高 |

一句话记忆：

> **问外网最新信息，用 Web Search；问内部资料，用 File Search 或 RAG。**

如果你的需求本质上是“回答公司制度、产品手册、内部知识库”，那就不要因为 Web Search 新鲜，就把它当成内部检索方案。

## 适用场景与不适用场景

## 适合用 Web Search 的场景

### 1. 有明显时效性的公开信息问答

例如：

- 今天有哪些 AI 领域重要新闻
- 某个框架最新版本文档怎么写
- 某个模型当前支持哪些能力
- 某个 API 当前价格或限制是否变化

这类问题的共性是：**答案依赖最近信息，而且最好能给来源。**

### 2. 面向外部公开知识的助手

例如：

- 行业资讯助手
- 政策与公告助手
- 技术资料导航助手
- 市场情报初筛助手

### 3. 需要“先查再答”的解释型问题

例如：

- “最近某技术为什么热起来？”
- “某个标准最近一次更新带来了什么变化？”

这类问题不是只查一个事实，而是要基于多个网页做归纳。此时推理模型配合 Web Search 会比单次纯问答更合适。

## 不适合用 Web Search 的场景

### 1. 企业内部知识问答

比如：

- 公司报销制度
- 内部接口文档
- 客户私有项目资料
- 研发规范与交付流程

这些内容不应该寄希望于公网搜索。

### 2. 强确定性、强规则的业务判断

例如金额计算、权限判断、库存扣减、流程状态流转。  
这些问题本质上应该由程序规则保证，不应该交给“联网查一下再推理”。

### 3. 高风险结论的最终裁决

医疗、法律、投资、合规审批等高风险场景里，Web Search 可以作为检索辅助，但不应直接充当最终裁决系统。

### 4. 对延迟非常敏感的核心同步链路

联网搜索一定比纯模型问答更慢。  
如果你的接口是高频、低延迟、强 SLA 的核心同步接口，就要非常谨慎，通常需要：

- 只在特定问题类型下才允许搜索
- 或者把复杂搜索分流到异步任务

## 工程落地时，先做一个最小决策

如果你第一次在 Spring Boot 里接 Web Search，我建议先只做下面这一个决策：

> **是否真的需要搜索，以及搜索结果是否必须可追溯。**

不要一开始就同时追求：

- 自动搜索
- 强制搜索
- 多轮状态
- 多工具混用
- 深度研究
- 复杂来源过滤
- 自定义 UI 引用渲染

首版目标应该尽量聚焦：

1. 接口能调通 Responses API
2. 能在需要时使用 `web_search`
3. 能拿到答案正文
4. 能拿到引用来源
5. 能记录请求 ID 与耗时

做到这五点，你就已经从 Demo 进入“可上线试点”的工程阶段了。

## Spring Boot 工程落地思路

为了让代码更容易维护，建议按下面四层来做：

```text
Controller
-> Application Service（编排业务问题）
-> OpenAI Gateway（只关心 OpenAI 请求与响应）
-> DTO / 配置 / 日志 / 错误处理
```

这里最重要的原则是：

> **不要让每个业务模块都自己直接拼 `/v1/responses` 请求。**

否则后面你一旦想统一处理：

- 超时
- 日志
- 失败重试
- requestId
- 工具开关
- 成本统计
- 引用展示

就会发现代码散得到处都是。

## 代码示例

下面示例故意不追求把 OpenAI 全量协议一次性映射完整，而是演示一个适合入门项目的最小实现：

1. 用 `RestClient` 发请求
2. 打开 `web_search` 工具
3. 读取回答文本
4. 保留响应原文，方便后续从中解析引用
5. 记录 `x-request-id`

### 1. 配置 `RestClient`

Spring 官方文档说明，`RestClient` 是 Spring Framework 提供的同步 HTTP 客户端，适合用流式 API 发起 REST 请求。对于很多普通 Spring Boot 项目，它比手写底层 HTTP 代码更整洁。

```java
package com.llcoding.blog.websearch;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.web.client.RestClient;

/**
 * OpenAI Web Search 网关配置。
 * <p>
 * 负责统一维护 OpenAI API 的基础地址和认证头，
 * 避免在业务代码中反复拼接公共配置。
 * </p>
 */
@Configuration
public class OpenAiWebSearchConfig {

    /**
     * 创建 OpenAI 网关使用的 RestClient。
     *
     * @param apiKey OpenAI API Key
     * @return 统一配置后的 RestClient
     */
    @Bean
    public RestClient openAiWebSearchRestClient(@Value("${openai.api-key}") String apiKey) {
        return RestClient.builder()
            .baseUrl("https://api.openai.com/v1")
            .defaultHeader(HttpHeaders.AUTHORIZATION, "Bearer " + apiKey)
            .defaultHeader(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
            .build();
    }
}
```

### 2. 定义最小请求 DTO

```java
package com.llcoding.blog.websearch;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;
import java.util.Map;

/**
 * OpenAI Web Search 请求对象定义。
 * <p>
 * 这里只保留文章演示所需的关键字段，
 * 便于初学者先理解最小调用链路。
 * </p>
 */
public class OpenAiWebSearchDtos {

    /**
     * Responses API 创建请求。
     *
     * @param model 模型名称
     * @param toolChoice 工具选择策略
     * @param tools 工具列表
     * @param input 用户输入
     */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record ResponsesCreateRequest(
        String model,
        @JsonProperty("tool_choice")
        String toolChoice,
        List<Map<String, Object>> tools,
        String input
    ) {
    }

    /**
     * Web Search 查询命令。
     *
     * @param question 用户问题
     * @param required 是否强制执行搜索
     */
    public record WebSearchQuery(
        String question,
        boolean required
    ) {
    }
}
```

### 3. 封装网关服务

这里有两个工程要点：

- `tool_choice = auto` 表示由模型自己判断要不要搜索
- `tool_choice = required` 表示这次必须执行搜索

OpenAI 官方文档明确提到：在 Responses API 里，Web Search 可以是可选的；如果你业务上要求“这次必须联网查”，就要显式使用 `required` 或指定具体工具选择，而不是默认以为模型一定会搜。

```java
package com.llcoding.blog.websearch;

import static com.llcoding.blog.websearch.OpenAiWebSearchDtos.ResponsesCreateRequest;
import static com.llcoding.blog.websearch.OpenAiWebSearchDtos.WebSearchQuery;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Service;
import org.springframework.util.Assert;
import org.springframework.web.client.RestClient;

/**
 * OpenAI Web Search 网关服务。
 * <p>
 * 负责向 Responses API 发起调用，并统一提取业务最关心的结果：
 * 输出文本、请求追踪 ID 和原始响应。
 * </p>
 */
@Service
public class OpenAiWebSearchGatewayService {

    private static final Logger log = LoggerFactory.getLogger(OpenAiWebSearchGatewayService.class);

    private final RestClient openAiWebSearchRestClient;

    public OpenAiWebSearchGatewayService(RestClient openAiWebSearchRestClient) {
        this.openAiWebSearchRestClient = openAiWebSearchRestClient;
    }

    /**
     * 执行一次联网问答。
     *
     * @param query 联网查询命令
     * @return 联网问答结果
     */
    public WebSearchAnswer search(WebSearchQuery query) {
        Assert.hasText(query.question(), "question 不能为空");

        Map<String, Object> webSearchTool = Map.of(
            "type", "web_search",
            "search_context_size", "medium"
        );

        ResponsesCreateRequest request = new ResponsesCreateRequest(
            "gpt-5.5",
            query.required() ? "required" : "auto",
            List.of(webSearchTool),
            query.question()
        );

        ResponseEntity<JsonNode> responseEntity = openAiWebSearchRestClient.post()
            .uri("/responses")
            .body(request)
            .retrieve()
            .toEntity(JsonNode.class);

        JsonNode body = Objects.requireNonNull(responseEntity.getBody(), "OpenAI 响应体不能为空");
        String requestId = responseEntity.getHeaders().getFirst("x-request-id");

        // MAIN: 首版先保留原始响应，便于后续解析引用、排查工具行为和做审计归档。
        String outputText = body.path("output_text").asText();

        log.info("OpenAI Web Search 调用完成，requestId={}", requestId);
        return new WebSearchAnswer(outputText, requestId, body);
    }

    /**
     * 联网问答结果。
     *
     * @param answer 模型输出正文
     * @param requestId OpenAI 请求追踪 ID
     * @param rawResponse 原始响应对象
     */
    public record WebSearchAnswer(
        String answer,
        String requestId,
        JsonNode rawResponse
    ) {
    }
}
```

### 4. 提供一个简单应用服务

这层不关心 OpenAI 协议细节，只负责表达业务语义：  
“当前这个问题，是否允许联网。”

```java
package com.llcoding.blog.websearch;

import static com.llcoding.blog.websearch.OpenAiWebSearchDtos.WebSearchQuery;

import org.springframework.stereotype.Service;
import org.springframework.util.Assert;

/**
 * AI 资讯问答应用服务。
 * <p>
 * 负责把业务问题转换为联网问答命令，
 * 并决定当前请求是否必须执行搜索。
 * </p>
 */
@Service
public class AiNewsAssistantService {

    private final OpenAiWebSearchGatewayService gatewayService;

    public AiNewsAssistantService(OpenAiWebSearchGatewayService gatewayService) {
        this.gatewayService = gatewayService;
    }

    /**
     * 回答带有时效性的公开问题。
     *
     * @param question 用户问题
     * @return 问答结果
     */
    public OpenAiWebSearchGatewayService.WebSearchAnswer askLatest(String question) {
        Assert.hasText(question, "question 不能为空");

        // MAIN: 这类“最新信息”问题默认要求联网，
        // 避免模型在未搜索时直接凭旧知识回答。
        return gatewayService.search(new WebSearchQuery(question, true));
    }
}
```

### 5. 暴露接口

```java
package com.llcoding.blog.websearch;

import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/**
 * AI 联网问答控制器。
 */
@RestController
public class AiWebSearchController {

    private final AiNewsAssistantService aiNewsAssistantService;

    public AiWebSearchController(AiNewsAssistantService aiNewsAssistantService) {
        this.aiNewsAssistantService = aiNewsAssistantService;
    }

    /**
     * 发起一次带联网检索的公开问答。
     *
     * @param request 请求体
     * @return 问答结果
     */
    @PostMapping("/ai/web-search/ask")
    public OpenAiWebSearchGatewayService.WebSearchAnswer ask(@RequestBody AskRequest request) {
        return aiNewsAssistantService.askLatest(request.question());
    }

    /**
     * 联网问答请求体。
     *
     * @param question 用户问题
     */
    public record AskRequest(String question) {
    }
}
```

## 进一步可用的几个关键参数

OpenAI 当前官方 Web Search 指南里，有几个参数非常值得工程上重点关注。

### 1. `search_context_size`

这个参数决定搜索上下文规模，官方示例里给出了 `low` 等写法。  
对初学者可以先这样理解：

- `low`：更省、更快，适合简单事实查询
- `medium`：更稳妥，适合一般解释型问答
- 更高上下文：通常意味着更多搜索上下文，可能换来更好结果，也可能带来更高成本和更慢响应

如果你还没做成本治理，首版不要一上来就把上下文拉满。

### 2. `filters.allowed_domains`

如果你的业务只希望优先参考权威来源，比如：

- 官方文档站
- 政府网站
- 医疗监管机构
- 特定研究机构

就可以通过 `allowed_domains` 限制搜索来源范围。  
这比“先让模型全网搜，再在提示词里说尽量引用官方来源”更可控。

### 3. `external_web_access`

OpenAI 当前文档说明：`external_web_access` 默认是 `true`。  
如果设置为 `false`，则 Web Search 只使用缓存或索引结果，不去实时抓取外部网页。

这个能力很适合两类场景：

- 你想降低实时外网访问带来的不确定性
- 你想在某些环境里减少“临场联网”行为

但它不等于“完全不使用搜索”，而是更偏向离线 / 缓存式搜索。

### 4. `user_location`

当问题和地域强相关时，例如：

- 附近餐厅
- 某地政策
- 某国家销售页价格

可以传入近似地理位置，帮助模型得到更贴近当地语境的结果。

### 5. `return_token_budget`

如果你在做较长时间的研究型检索，官方还提供了 `return_token_budget` 这样的控制项，用来影响返回搜索上下文的预算。  
这更适合较复杂的研究型查询，普通入门问答首版通常先不必引入。

## 引用与前端展示，不要只在后端“拿到了就算完”

OpenAI 官方文档明确要求：当你把 Web Search 的结果展示给终端用户时，**引用必须清晰可见且可点击**。

这意味着工程上你至少要考虑三件事：

1. 后端不能只返回纯文本，最好保留原始响应或抽取引用结构
2. 前端要把来源渲染成清晰链接，而不是埋在日志里
3. 如果答案经过二次改写，也要确保引用关系没有被破坏

也就是说，Web Search 不是“搜完一段文字塞给用户”就结束了。  
**它天然包含一个“来源可追溯”的产品要求。**

## 常见坑

## 1. 以为开了 `web_search` 就一定会搜

不是。  
在 Responses API 里，如果你用的是 `tool_choice: auto`，那模型可以选择搜，也可以选择不搜。

如果你的业务前提是：

> 只要用户问的是“最新信息”，就必须联网

那你就应该显式改成 `required`，而不是把正确性寄托在模型“应该会自己搜”。

## 2. 以为 Web Search 能替代内部知识库

它主要解决的是互联网公开信息问题。  
公司私有文档、业务规则、内部知识问答，还是要走你自己的知识库方案。

## 3. 以为有引用就等于一定正确

引用只能说明“答案基于某些网页生成”。  
它不自动等于：

- 这些网页一定权威
- 摘要一定没有偏差
- 多来源之间没有冲突

所以在高价值场景里，域名过滤和前端显式展示来源仍然很重要。

## 4. 忽略成本结构

OpenAI 当前价格页明确写到，Web Search 除了模型 token 成本外，还有单独的工具调用费用。  
如果你让所有问题都默认搜索，成本通常会比你想象中涨得更快。

更现实的做法是：

- 只有“最新信息”类问题才打开搜索
- 普通概念解释继续走纯模型
- 内部资料继续走 RAG / File Search

## 5. 把联网搜索塞进强同步、低延迟主链路

搜索就是会增加耗时。  
如果你又要求“必须搜”“必须多来源比对”“必须给长总结”，那延迟只会继续上升。

这时你应该考虑：

- 缩小触发搜索的场景
- 降低搜索上下文规模
- 对复杂问题分流为异步任务

## 实践建议

如果你是第一次把 Web Search 放进 Java 项目，我建议按下面顺序推进：

### 1. 先用“场景白名单”控制何时搜索

例如只允许这几类问题触发：

- 包含“今天 / 最新 / 最近 / 目前 / 官方文档”
- 明确是资讯、公告、价格、版本信息

不要先做“所有问题自动决定是否搜索”的大一统方案。

### 2. 首版优先保留原始响应

因为你后面大概率会继续做：

- 引用抽取
- 工具行为审计
- 失败复盘
- 成本统计

如果首版一开始就把响应结构压扁成一个 `String answer`，后面会很难补。

### 3. 为请求打上 `requestId`

OpenAI API 概览文档明确强调了请求 ID 日志的重要性。  
线上只要出现：

- 用户说“这次回答不对”
- 搜索结果看起来异常
- 延迟突然升高

`x-request-id` 都是非常关键的排障线索。

### 4. 对来源做分层信任

可以简单分成三层：

- 一级信任：官方文档、政府网站、标准组织
- 二级信任：主流媒体、知名技术社区
- 三级信任：普通博客、自媒体

不要在所有场景里一视同仁。

### 5. 为复杂问题准备异步化路径

如果后续你要做：

- 多轮研究
- 长报告生成
- 大量来源整合

就别硬塞进普通同步接口里。  
这种需求更适合结合 Background mode 或任务队列来处理。

## 总结

对 Java / Spring Boot 团队来说，OpenAI Web Search 最值得重视的，不是“模型终于能联网了”，而是下面这几个工程价值：

- 它适合解决公开互联网的最新信息问答
- 它天然支持带来源的回答，适合做可追溯输出
- 它应该和内部知识检索方案分开设计
- 它不是默认全开能力，而应该按场景精确触发
- 它接入成本不高，但上线前必须管住引用、日志、成本和延迟

如果你今天刚好在做一个“AI 资讯助手”“官方文档导航助手”或者“最新政策问答助手”，那 Web Search 往往是比“自己先搭一套抓取 + 摘要链路”更适合起步的方案。

但如果你的问题本质上是内部知识、强规则判断、或高风险决策，那就不要误用它。  
**会联网，不等于适合所有 AI 场景。**

## 参考资料

- [OpenAI Web Search Guide](https://developers.openai.com/api/docs/guides/tools-web-search)
- [OpenAI Using Tools Guide](https://developers.openai.com/api/docs/guides/tools)
- [OpenAI Responses API Overview](https://developers.openai.com/api/reference/responses/overview/)
- [OpenAI API Overview](https://developers.openai.com/api/reference/overview)
- [OpenAI Pricing](https://developers.openai.com/api/docs/pricing)
- [Spring Framework REST Clients Reference](https://docs.spring.io/spring-framework/reference/integration/rest-clients.html)
