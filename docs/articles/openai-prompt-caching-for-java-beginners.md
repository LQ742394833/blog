---
title: OpenAI Prompt Caching 入门：别只会堆 Prompt，先把 Java AI 接口的延迟和成本降下来
description: 面向有 Java 和 Spring Boot 基础、但 AI 工程经验较少的读者，系统讲清 OpenAI Prompt Caching 的工作原理、适用边界、Spring Boot 落地方式、常见误区与实践建议。
date: 2026-06-25
tags:
  - OpenAI
  - Prompt Caching
  - Spring Boot
  - Java
  - AI 工程化
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L1-入门
articleType: guide
---

# OpenAI Prompt Caching 入门：别只会堆 Prompt，先把 Java AI 接口的延迟和成本降下来

很多 Java 团队刚开始做 AI 功能时，最先关注的通常是：

- 选哪个模型
- Prompt 怎么写
- 要不要接 RAG
- 要不要做 Agent

但等第一版接口跑起来之后，真正先把人打醒的，往往不是“模型不会答”，而是下面这些工程问题：

- 同一段系统提示词、工具定义、输出 Schema 每次都要重复发送
- 请求一长，首字节时间明显变慢
- 同样的调用模式每天重复很多次，账单却持续上涨
- 代码里明明没有明显错误，但延迟和成本就是降不下来

这时候，很多人会本能地继续优化 Prompt 内容，却忽略了一个更基础的问题：

> 你的请求里，有没有大量“每次都一样”的前缀内容，可以被缓存复用？

截至 **2026 年 6 月 25 日**，OpenAI 官方文档已经把 **Prompt Caching** 作为通用能力写进 API 文档中。它不是一个新模型，也不是一个额外产品，而是一种**让重复前缀请求更便宜、更快**的机制。

这篇文章会重点讲清：

1. Prompt Caching 到底缓存了什么。
2. 它适合什么场景，不适合什么场景。
3. 为什么很多 Java 项目明明“重复发了相同 Prompt”，却还是命不中缓存。
4. 在 Spring Boot 里该怎么设计调用方式，才能更容易吃到缓存收益。
5. 常见坑和更稳妥的工程实践是什么。

## 背景与问题

先看一个很典型的 Java AI 接口。

你写了一个 Spring Boot 服务，用来做“企业客服回复生成”。每次请求都会带上：

- 很长的系统角色说明
- 多条 few-shot 示例
- 一份结构化输出的 JSON Schema
- 若干工具定义
- 最后才是真正变化的用户问题

很多项目的实际请求长得像这样：

```text
系统规则 + 合规要求 + 输出格式 + 示例 + 工具定义 + 用户本次问题
```

问题在于：

- 前面一大段内容在大多数请求里几乎不变
- 真正变化的，通常只是最后一小段用户输入
- 但如果你不理解缓存命中的前提，就很容易把“本来能复用的前缀”写废

结果就是：

| 问题 | 典型表现 |
| --- | --- |
| 延迟偏高 | 每次都像第一次那样完整预处理长前缀 |
| 成本偏高 | 大量重复输入 token 按完整输入价格计费 |
| 误判优化方向 | 以为必须换模型或删规则，实际上先该优化前缀复用 |
| 工程设计混乱 | 动态内容和静态内容交错拼接，后期很难稳定命中缓存 |

所以 Prompt Caching 解决的，不是“模型更聪明”，而是：

> **当请求前缀高度重复时，让模型不必每次都从头处理同样的前缀内容。**

## 先把核心概念讲清楚

## 1. Prompt Caching 是什么

根据 OpenAI 官方 Prompt Caching 文档，模型请求里如果存在最近处理过的**完全相同前缀**，平台就可能复用这部分前缀的处理结果，从而降低延迟和输入成本。

官方文档明确说明：

- Prompt Caching 对所有 API 请求自动生效，不需要额外购买或开启独立产品能力
- 命中缓存时，延迟最多可明显下降
- 输入成本也可能显著下降

对 Java 初学者来说，可以把它先理解成：

```text
第一次请求：完整处理长前缀 + 本次输入
后续相似请求：复用前缀处理结果 + 处理变化部分
```

但这里有一个非常关键的限定条件：

> **不是“意思差不多”就能命中，而是前缀必须精确一致。**

## 2. 它缓存的不是“最终答案”

很多新手会误以为：

> 既然缓存了，那是不是模型连回答都直接复用了？

不是。

官方文档明确说明，Prompt Caching 不影响最终输出生成逻辑，真正被复用的是请求前缀的处理结果，而不是直接把上一次答案拷贝给你。

这意味着：

- 缓存不会让两个不同用户的问题直接得到同一个旧答案
- 缓存关注的是“前缀是否相同”
- 最终输出仍然是针对当前请求重新生成

## 3. 它什么时候才可能生效

截至 **2026 年 6 月 25 日**，官方文档给了几个很重要的前提：

- 缓存自动适用于 **1024 tokens 及以上** 的提示前缀场景
- 命中依赖**精确前缀匹配**
- 静态内容应放前面，动态内容应放后面
- 图片、工具定义、结构化输出 Schema 也属于可缓存前缀的一部分，但它们也必须保持一致

这几个条件放在一起，其实已经很像一条工程规范了：

> **把稳定内容前置，把变化内容后置，把会频繁变化的字段从前缀里赶出去。**

## 4. `prompt_cache_key` 是什么

官方文档提到，请求会先根据前缀哈希路由到某台机器。如果你提供 `prompt_cache_key`，它会与前缀哈希一起参与路由，有助于让共享长前缀的请求更容易落到更合适的缓存位置。

它不是“强制命中开关”，更像一个**帮助同类请求更稳定路由**的辅助键。

这个点对工程化很重要，因为很多 Java 服务并不是单用户串行调用，而是：

- 多租户并发
- 多实例部署
- 多类 AI 任务混在一起跑

如果没有合适的缓存键粒度，请求很容易互相打散。

## 5. `prompt_cache_retention` 是什么

官方文档说明，Prompt Caching 有不同的保留策略：

- `in_memory`
- `24h`

但这里有个很容易踩坑的最新规则：

截至 **2026 年 6 月 25 日**，官方文档明确写到，`gpt-5.5`、`gpt-5.5-pro` 以及未来模型只支持 `24h`，如果你给这些模型设置 `in_memory`，请求会报错。

另外，官方数据控制文档也说明了：

- 扩展缓存会把加密后的应用状态保留在本地 GPU 机器上
- 最大保留期是 24 小时
- 不同组织之间不会共享缓存

所以如果你的组织对数据保留、ZDR 或模型合规边界很敏感，这一块必须提前确认，而不是等接口报错再补。

## 适用场景与不适用场景

## 更适合使用 Prompt Caching 的场景

### 1. 长系统提示词稳定、用户问题高频变化

比如：

- 客服回复生成
- 工单总结
- 合同条款解释
- 代码审查建议生成

这些场景通常有一大段稳定规则，但用户输入不断变化。

### 2. 工具定义、Schema、Few-shot 示例长期固定

如果你的请求每次都会带：

- 相同的工具列表
- 相同的结构化输出约束
- 相同的 few-shot 示例

那么 Prompt Caching 的收益通常比较明显。

### 3. 团队已经开始关心延迟和账单

如果系统已经进入正式运行阶段，你会开始遇到这类问题：

- 首字节时间为什么越来越高
- 为什么同类请求很多，但输入成本并没有降
- 为什么明明复用了同一套 Prompt 模板，却没有明显优化效果

这时 Prompt Caching 就不再是“锦上添花”，而是比较基础的工程优化项。

## 不太适合依赖 Prompt Caching 的场景

### 1. 输入很短，根本达不到缓存前缀门槛

如果你的请求整体就很短，连 1024 tokens 都到不了，那就不该把优化重点放在 Prompt Caching 上。

### 2. 每次请求的前缀都在频繁变化

比如你把这些内容放在了前缀里：

- 当前时间
- 当前用户昵称
- 当前订单号
- 随机 traceId
- 每次重新拼接顺序都不一样的规则文本

这种写法会直接破坏前缀一致性。

### 3. 你真正的问题在输出过长，而不是前缀重复

Prompt Caching 只能优化输入前缀处理，不会帮你减少输出 token，也不会自动解决：

- 推理太长
- 输出太长
- 工具调用太多
- 下游处理链路太慢

### 4. 你把它当成“绝对稳定命中”的强保证

官方文档并没有承诺“同样前缀一定 100% 命中”。它本质上仍受路由、机器分布和请求流量形态影响。

所以更准确的理解应该是：

> **Prompt Caching 是高价值优化能力，不是强一致缓存合同。**

## 一个适合 Java 小白理解的工程落地思路

如果你想在 Spring Boot 项目里真正吃到 Prompt Caching 的收益，建议先把请求拆成三层：

```text
固定前缀层
-> 系统角色
-> 合规要求
-> few-shot 示例
-> 工具定义
-> 输出 Schema

半固定上下文层
-> 当前业务场景可复用的信息
-> 某个租户或产品线的固定知识块

动态输入层
-> 用户本次问题
-> 本次业务参数
-> 本次上下文变量
```

核心目标不是“把代码写优雅”，而是：

> **尽量让固定层真正固定，避免动态字段污染前缀。**

## Spring Boot 代码示例

下面示例重点演示一个更贴近工程实践的最小方案：

1. 用独立模块管理可复用前缀
2. 用 `RestClient` 调用 Responses API
3. 显式传 `prompt_cache_key`
4. 记录 `cached_tokens`，用于观察是否真的命中

## 1. Maven 依赖

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
    <dependency>
        <groupId>com.fasterxml.jackson.core</groupId>
        <artifactId>jackson-databind</artifactId>
    </dependency>
</dependencies>
```

## 2. 把稳定 Prompt 放进独立构建器

```java
package com.llcoding.blog.promptcaching;

import java.util.List;
import org.springframework.stereotype.Component;

/**
 * Prompt 前缀构建器。
 * <p>
 * 负责集中维护相对稳定的系统规则、示例与输出要求，避免业务层随意拼接导致前缀频繁变化。
 * </p>
 */
@Component
public class SupportReplyPromptBuilder {

    /**
     * 生成稳定系统提示词。
     *
     * @return 系统提示词文本
     */
    public String buildSystemInstructions() {
        return """
            你是企业客服助手。
            你的目标是根据工单内容生成专业、谨慎、可直接发送给客户的回复草稿。
            你必须遵守以下规则：
            1. 不允许编造政策、价格或承诺。
            2. 对于系统中不存在的信息，必须明确说明无法确认。
            3. 输出必须是中文。
            4. 输出 JSON 必须包含 tone、summary、replyText 三个字段。
            """;
    }

    /**
     * 返回稳定 few-shot 示例。
     *
     * @return few-shot 示例列表
     */
    public List<String> buildExamples() {
        return List.of(
            """
                示例1：
                用户问题：订单已经支付，为什么还没有发货？
                输出：
                {"tone":"安抚","summary":"解释订单仍在仓配处理中","replyText":"您好，已收到您的订单反馈..."}
                """,
            """
                示例2：
                用户问题：你们是否支持线下退款？
                输出：
                {"tone":"谨慎","summary":"无法直接确认线下退款政策","replyText":"您好，关于线下退款政策..."}
                """
        );
    }
}
```

这里最重要的不是这个类名，而是这条原则：

> **把稳定前缀做成代码资产，而不是在 Controller 里临时字符串拼接。**

这和 OpenAI 官方当前对 Prompt 的建议一致。官方 Prompting 与 Text Generation 文档都强调：生产 Prompt 应该放在代码里版本化管理，而不是继续依赖可复用 Prompt 对象接口；`v1/prompts` 已在 **2026 年 6 月 3 日** 开始弱化创建入口，并计划在 **2026 年 11 月 30 日** 关闭。

## 3. 配置 OpenAI `RestClient`

```java
package com.llcoding.blog.promptcaching;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.web.client.RestClient;

/**
 * OpenAI 客户端配置。
 * <p>
 * 统一维护 OpenAI 基础地址和鉴权头，避免业务代码重复拼接。
 * </p>
 */
@Configuration
public class OpenAiPromptCachingConfig {

    /**
     * 构建 OpenAI RestClient。
     *
     * @param apiKey OpenAI API Key
     * @return 统一配置后的客户端
     */
    @Bean
    public RestClient openAiRestClient(@Value("${openai.api-key}") String apiKey) {
        return RestClient.builder()
            .baseUrl("https://api.openai.com/v1")
            .defaultHeader(HttpHeaders.AUTHORIZATION, "Bearer " + apiKey)
            .defaultHeader(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
            .build();
    }
}
```

## 4. 构造带缓存键的 Responses 请求

```java
package com.llcoding.blog.promptcaching;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Service;
import org.springframework.util.Assert;
import org.springframework.web.client.RestClient;

/**
 * 基于 Responses API 的客服回复生成服务。
 * <p>
 * 该服务演示如何通过稳定前缀和 prompt_cache_key 提高缓存命中机会。
 * </p>
 */
@Service
public class SupportReplyService {

    private final RestClient openAiRestClient;
    private final SupportReplyPromptBuilder supportReplyPromptBuilder;

    public SupportReplyService(RestClient openAiRestClient,
                               SupportReplyPromptBuilder supportReplyPromptBuilder) {
        this.openAiRestClient = openAiRestClient;
        this.supportReplyPromptBuilder = supportReplyPromptBuilder;
    }

    /**
     * 生成客服回复。
     *
     * @param tenantCode 租户编码
     * @param userQuestion 用户问题
     * @return 模型响应
     */
    public ResponseResult generateReply(String tenantCode, String userQuestion) {
        Assert.hasText(tenantCode, "tenantCode 不能为空");
        Assert.hasText(userQuestion, "userQuestion 不能为空");

        String instructions = supportReplyPromptBuilder.buildSystemInstructions();
        List<String> examples = supportReplyPromptBuilder.buildExamples();

        ResponseCreateRequest request = new ResponseCreateRequest(
            "gpt-5.5",
            instructions,
            List.of(
                Map.of("role", "user", "content", String.join("\n\n", examples)),
                Map.of("role", "user", "content", "用户本次问题：" + userQuestion)
            ),
            buildPromptCacheKey(tenantCode),
            "24h"
        );

        ResponseResult response = openAiRestClient.post()
            .uri("/responses")
            .body(request)
            .retrieve()
            .body(ResponseResult.class);

        if (response == null) {
            throw new IllegalStateException("生成客服回复失败");
        }
        return response;
    }

    /**
     * 构建缓存键。
     * <p>
     * MAIN: 缓存键粒度不宜过粗，也不宜过细。这里按租户和场景固定，避免把用户级动态参数带入。
     * </p>
     *
     * @param tenantCode 租户编码
     * @return 缓存键
     */
    private String buildPromptCacheKey(String tenantCode) {
        return "support-reply:" + tenantCode + ":v1";
    }

    /**
     * Responses API 请求体。
     *
     * @param model 模型名称
     * @param instructions 系统指令
     * @param input 输入消息
     * @param promptCacheKey 缓存键
     * @param promptCacheRetention 缓存保留策略
     */
    public record ResponseCreateRequest(
        String model,
        String instructions,
        List<Map<String, Object>> input,
        @JsonProperty("prompt_cache_key")
        String promptCacheKey,
        @JsonProperty("prompt_cache_retention")
        String promptCacheRetention
    ) {
    }

    /**
     * 最小响应对象。
     *
     * @param id 响应 ID
     * @param output 输出结果
     * @param usage token 使用统计
     */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record ResponseResult(
        String id,
        List<Map<String, Object>> output,
        Usage usage
    ) {
    }

    /**
     * 使用量对象。
     *
     * @param promptTokens 输入 token 数
     * @param promptTokensDetails 输入 token 详情
     */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Usage(
        @JsonProperty("prompt_tokens")
        Integer promptTokens,
        @JsonProperty("prompt_tokens_details")
        PromptTokensDetails promptTokensDetails
    ) {
    }

    /**
     * Prompt token 详情。
     *
     * @param cachedTokens 缓存命中的输入 token 数
     */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record PromptTokensDetails(
        @JsonProperty("cached_tokens")
        Integer cachedTokens
    ) {
    }
}
```

这段代码里最该注意的不是语法，而是这三件事：

- `instructions` 尽量保持稳定
- `prompt_cache_key` 要按场景设计，而不是乱填随机值
- `prompt_cache_retention` 要和模型支持范围一致

## 5. 把 `cached_tokens` 记录到日志或监控

```java
package com.llcoding.blog.promptcaching;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/**
 * Prompt Caching 观测日志组件。
 * <p>
 * 负责记录缓存命中情况，帮助排查“为什么成本没有下降”。
 * </p>
 */
@Component
public class PromptCachingMetricsLogger {

    private static final Logger log = LoggerFactory.getLogger(PromptCachingMetricsLogger.class);

    /**
     * 记录一次响应的缓存使用情况。
     *
     * @param responseResult 模型响应
     */
    public void logUsage(SupportReplyService.ResponseResult responseResult) {
        if (responseResult == null || responseResult.usage() == null) {
            throw new IllegalStateException("响应 usage 不能为空");
        }

        Integer promptTokens = responseResult.usage().promptTokens();
        Integer cachedTokens = responseResult.usage().promptTokensDetails() == null
            ? 0
            : responseResult.usage().promptTokensDetails().cachedTokens();

        // MAIN: 只有把 cached_tokens 打出来，你才能知道自己到底有没有真正命中缓存。
        log.info("Prompt caching usage: promptTokens={}, cachedTokens={}", promptTokens, cachedTokens);
    }
}
```

官方文档已经明确说明，响应对象里会返回 `usage.prompt_tokens_details.cached_tokens`。  
这几乎是你判断优化是否有效的第一观测点。

如果你没有记录它，就很容易陷入一种假象：

> “我已经按教程做了缓存优化，但为什么账单没变？”

实际上可能只是根本没有命中。

## 常见坑

## 1. 把动态信息塞进前缀最前面

错误示例：

```text
当前时间：2026-06-25 10:30:05
当前用户：张三
当前订单号：A202606250001
系统规则...
```

这种写法几乎等于主动放弃缓存命中。

更合理的做法应该是：

- 前面放稳定规则
- 最后再拼本次用户变量

## 2. 以为“差不多相同”就能命中

官方文档要求的是**精确前缀匹配**。

下面这些变化都可能让缓存失效：

- 规则顺序调整
- 多一个空行
- tool 定义字段顺序变化
- JSON Schema 改了一个字段描述
- 示例文本每次拼接顺序不一致

所以不要只看“语义差不多”，要看“序列化后的前缀是否真的一致”。

## 3. 把 `prompt_cache_key` 做成随机值

如果你每次都传：

```text
prompt_cache_key = UUID.randomUUID()
```

那基本就把这个参数的价值废掉了。

更稳妥的思路通常是按下面这些粒度选一个：

- 租户 + 场景
- 产品线 + 任务类型
- 版本号 + Prompt 模板名

不要细到用户级别随机变化，也不要粗到所有业务完全共用一个键。

## 4. 看到 `cached_tokens = 0` 就立刻怀疑平台故障

先检查自己：

- 请求是不是低于 1024 tokens
- 静态前缀是不是被动态值污染了
- 工具定义是不是每次顺序都不同
- 是否换了模型或缓存策略不兼容
- 请求流量是否过于分散

官方文档还提到，如果同一前缀与 `prompt_cache_key` 组合的请求速率过高，部分请求可能会溢出到其他机器，降低缓存效果。所以这件事不是只看“代码长得像不像”，还和真实流量形态有关。

## 5. 只盯着 Prompt 文本，不看工具和 Schema

很多 Agent 或结构化输出场景里，真正又长又稳定的部分不只是系统提示词，还包括：

- `tools`
- `response_format` 或输出 Schema
- 图片输入
- 示例消息数组

这些都是前缀的一部分。只改 Prompt 文本而忽略这些结构，很容易漏掉真正的大头。

## 6. 不考虑数据保留和模型限制

截至 **2026 年 6 月 25 日**，官方数据控制文档说明：

- 非 ZDR 组织对支持的模型默认使用 extended prompt caching
- `gpt-5.5`、`gpt-5.5-pro` 和未来模型要求 extended prompt caching
- 对这些模型显式设置 `in_memory` 会报错

所以如果你的团队对数据保留策略非常敏感，必须先确认组织级设置、模型支持范围和合规要求。

## 实践建议

## 建议一：把 Prompt 当代码，而不是当临时字符串

这不只是为了可维护性，也是为了缓存命中率。

一旦 Prompt 放在代码里：

- 更容易版本化
- 更容易做固定前缀复用
- 更容易比较变更前后的缓存表现
- 更容易通过 code review 避免无意改坏前缀

## 建议二：先固定模板，再优化文案

如果你现在连前缀结构都不稳定，就先不要急着做大量 Prompt 微调。

更好的顺序通常是：

1. 固定请求结构
2. 观察 `cached_tokens`
3. 确认命中率
4. 再继续迭代提示词内容

这样你不会把“提示词质量优化”和“缓存命中优化”混成一件事。

## 建议三：把缓存命中率纳入可观测性

至少应记录：

- `prompt_tokens`
- `cached_tokens`
- 总请求耗时
- 使用模型
- 业务场景名

这样你后面才能回答：

- 哪个接口最适合吃缓存
- 哪个 Prompt 改动把缓存命中打坏了
- 成本下降到底来自模型切换，还是来自缓存提升

## 建议四：给不同场景设计稳定的缓存键

例如：

| 场景 | 示例缓存键 |
| --- | --- |
| 客服回复 | `support-reply:tenantA:v1` |
| 工单总结 | `ticket-summary:tenantA:v2` |
| 合同解释 | `contract-review:tenantB:v1` |

这个键既要体现业务边界，也要体现版本边界。

## 建议五：不要为了缓存命中牺牲业务正确性

Prompt Caching 是优化项，不是第一原则。

如果某些动态信息本来就必须进入前缀才能保证结果正确，那就应该优先保证正确性，而不是为了缓存硬改业务表达。

正确的取舍顺序应该是：

1. 先保证业务语义正确
2. 再识别哪些部分确实能稳定复用
3. 最后围绕这些稳定部分做缓存优化

## 建议六：模型价格、缓存折扣和支持列表上线前再查一次

这一类信息变化很快。

例如：

- 哪些模型支持哪种 retention
- `cached input` 的价格
- 哪些模型未来只支持 extended prompt caching

真正上线前，应该再看一遍官方文档和定价页当天的内容，不要把某篇博客里的数字当成长期固定事实。

## 总结

如果你是 Java / Spring Boot 开发者，Prompt Caching 最值得你学会的，不是“多加一个参数”，而是背后的工程思路：

- 重复前缀是可以治理的成本与延迟问题
- 静态内容要前置，动态内容要后置
- Prompt、工具、Schema、图片都可能影响缓存命中
- `prompt_cache_key` 是路由优化工具，不是魔法开关
- `cached_tokens` 必须进入可观测性体系

很多 AI 接口不是模型不够强，而是请求结构本身就不利于复用。  
当你开始把 Prompt 视为代码资产、把缓存视为正式优化对象时，你的 AI 服务才算真正开始进入工程化阶段。

## 参考资料

- [OpenAI Prompt Caching Guide](https://developers.openai.com/api/docs/guides/prompt-caching)
- [OpenAI Prompting Guide](https://developers.openai.com/api/docs/guides/prompting)
- [OpenAI Text Generation Guide](https://developers.openai.com/api/docs/guides/text)
- [OpenAI Data Controls / Your data](https://developers.openai.com/api/docs/guides/your-data)
- [OpenAI API Pricing](https://developers.openai.com/api/docs/pricing)
- [OpenAI Cookbook: Prompt Caching 201](https://developers.openai.com/cookbook/examples/prompt_caching_201)
