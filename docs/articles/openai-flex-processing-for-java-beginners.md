---
title: OpenAI Flex Processing 入门：让 Java / Spring Boot 的低优先级 AI 任务更省钱
description: 面向有 Java 和 Spring Boot 基础、但刚接触 AI 工程的读者，循序渐进讲清 OpenAI Flex Processing 的定位、适用边界、和 Batch API 与 Background mode 的区别、Spring Boot 落地方式以及常见坑。
date: 2026-07-16
tags:
  - OpenAI
  - Flex Processing
  - Spring Boot
  - Java
  - 成本优化
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L1-入门
articleType: guide
---

# OpenAI Flex Processing 入门：让 Java / Spring Boot 的低优先级 AI 任务更省钱

很多 Java 团队刚开始做 AI 时，最容易先盯住模型效果，等接口跑起来以后，真正把人打醒的往往是另外几件事：

- 批量摘要、数据清洗、标签补全这些任务并不要求秒回，但同步调用一直按标准价跑
- 夜间离线任务量一大，账单上涨很快
- 任务本身不算“紧急生产路径”，却和在线接口抢同一套调用预算
- 已经知道任务可以慢一点完成，却不知道有没有“比 Batch 更简单、比标准同步更便宜”的中间方案

如果你最近也在做这类场景，这篇文章适合你。

截至 **2026 年 7 月 16 日**，OpenAI 官方文档说明：**Flex Processing** 是一种通过 `service_tier=flex` 启用的处理模式，特点是 **用更慢的响应时间和偶发资源不可用，换取更低成本**。官方还明确写到，它适合 **低优先级任务、模型评测、数据富化和异步工作负载**。

这篇文章重点讲清下面几件事：

1. Flex Processing 到底解决什么问题
2. 它和标准同步调用、Background mode、Batch API 的区别
3. 什么场景适合用，什么场景不适合用
4. 在 Spring Boot 里怎么落地
5. 资源不可用、超时和降级重试应该怎么处理

## 背景与问题

先看一个很典型的 Java AI 工程场景。

你有一个 Spring Boot 服务，需要每天处理几万条客服工单，把工单内容交给模型做：

- 分类
- 摘要
- 关键词提取
- 风险标签补全

这类任务通常有三个特点：

| 维度 | 真实情况 |
| --- | --- |
| 时效性 | 一般不要求用户等在页面上立刻看到结果 |
| 规模 | 量大，往往是成百上千甚至上万条 |
| 成本敏感度 | 很高，因为一旦放大就是整批任务成本 |

很多团队第一反应只有两个极端：

1. 继续走标准同步接口，代码最简单，但成本不划算
2. 直接改成 Batch API，成本更低，但改造链路、文件组装、结果回收都更重

这时 Flex Processing 的价值就出来了：

> 它不是“离线批处理平台”，而是“仍然按普通接口发请求，但接受更慢响应，以换取更低价格”的处理模式。

这对 Java 团队很重要，因为它保留了你熟悉的接口调用方式，却给了你一个更便宜的处理档位。

## 先把核心概念讲清楚

## 1. Flex Processing 是什么

根据 OpenAI 官方文档，截至 **2026 年 7 月 16 日**：

- Flex Processing 适用于 **Responses API** 和 **Chat Completions API**
- 启用方式是在请求里设置 `service_tier` 为 `flex`
- 它提供更低成本，但代价是 **更慢的响应时间** 和 **偶发资源不可用**
- 官方明确说明它当前仍处于 **beta**，而且 **支持模型有限**，具体以 Pricing 页面为准

可以先把它理解成：

```text
标准模式：更追求及时返回
Flex 模式：更追求省钱，但要接受更慢和偶发不可用
```

它并没有引入一套全新的任务提交协议，也不要求你像 Batch API 那样先准备 `.jsonl` 文件。

## 2. 它不是 Batch API，也不是 Background mode

这是最容易混淆的地方。

很多人一看到“低优先级”“异步工作负载”，就会把下面三个概念混在一起：

- Flex Processing
- Background mode
- Batch API

它们解决的问题并不一样。

| 方案 | 主要目标 | 典型触发方式 | 结果返回方式 | 更适合什么场景 |
| --- | --- | --- | --- | --- |
| 标准同步调用 | 尽快拿结果 | 普通请求 | 当前连接直接返回 | 在线问答、用户正在等待 |
| Flex Processing | 降低调用成本 | `service_tier=flex` | 仍是普通接口返回 | 可慢一点的低优先级任务 |
| Background mode | 避免长任务阻塞和超时 | `background=true` | 先返回任务，再轮询状态 | 推理时间很长的复杂任务 |
| Batch API | 大规模异步批处理 + 明确 24 小时窗口 | 上传批量任务文件 | 作业完成后统一取回 | 大批量离线处理 |

这里有两个非常关键的结论：

1. **Flex 关注的是“价格档位”**，不是“任务编排方式”。
2. **Background mode 关注的是“长任务可靠执行”**，不是“降价”。

Batch API 又是另一类思路，它更像正式的批处理作业系统。

## 3. 官方当前明确了哪些边界

截至 **2026 年 7 月 16 日**，OpenAI 官方文档明确写到：

- Flex token 价格按 **Batch API 的费率** 计价
- 如果同一个请求还能命中 **Prompt Caching**，仍然可以叠加缓存带来的折扣
- 官方 SDK 默认请求超时时间是 **10 分钟**，Flex 下更容易超时，文档示例把超时提高到了 **15 分钟**
- Flex 可能返回 **`429 Resource Unavailable`**
- 出现这种资源不可用时，**不会计费**

这几个点决定了工程实现不能只做“把 `service_tier` 改成 `flex`”这么简单。

你至少还要补两类治理：

- 超时治理
- 失败重试或标准档位降级治理

## 适用场景与不适用场景

## 更适合用 Flex Processing 的场景

### 1. 数据富化与内容补全

比如：

- 给商品标题补标签
- 给工单补分类
- 给日志补风险等级
- 给知识文档补摘要和关键词

这些任务通常有明确输入、明确输出，而且允许几分钟内完成，不要求用户盯着页面等结果。

### 2. 模型评测和回归测试

官方文档明确把 model evaluations 作为适合场景之一。

这很符合实际工程需求，因为评测任务常常有下面这些特征：

- 请求量大
- 不要求实时交互
- 更在意总成本

### 3. 定时跑批但又不想先上 Batch API

很多团队还没到必须建设完整批处理平台的阶段，但已经有：

- 每小时跑一次补全任务
- 每天夜间跑一次摘要任务
- 每周跑一次历史数据纠偏

这类场景可以先用 Flex 作为“轻量版成本优化”。

### 4. 异步任务队列里的低优先级任务

如果你的系统已经有 MQ、任务表、调度器或工作流引擎，Flex 很容易融进去。

因为对应用层来说，它依然只是一次普通 HTTP 调用，只是调用策略从“快返回”切成了“低成本”。

## 不太适合用 Flex Processing 的场景

### 1. 用户正在等待页面结果

比如：

- 聊天对话框即时问答
- 表单提交后立即生成回复
- 前台页面等待流式输出

这类接口对延迟敏感，Flex 的“慢”和“偶发资源不可用”会直接影响用户体验。

### 2. 强 SLA 的生产主链路

如果你的接口承诺：

- 必须秒级返回
- 必须高成功率
- 失败不能靠稍后重试来掩盖

那就不应该把主调用直接切到 Flex。

### 3. 任务量已经大到需要明确批处理窗口

当你已经明确需要：

- 统一上传成千上万条请求
- 单独管理作业状态
- 按批次回收结果
- 享受单独的高吞吐池

那更适合直接考虑 Batch API，而不是继续停留在一条一条发 Flex 请求。

### 4. 你真正的问题不在成本，而在超长推理

如果主要问题是：

- 任务本身推理就要几分钟
- 连接中断概率高
- 你不想依赖客户端长连接等待

那更应该先看 **Background mode**，因为它解决的是“长任务可靠执行”，不是“降价”。

## 一个适合小白理解的选型方法

可以先按下面这张表做第一轮判断：

| 你的真实诉求 | 更该优先考虑什么 |
| --- | --- |
| 用户正在等待答案 | 标准同步调用 |
| 任务很长，怕超时断连 | Background mode |
| 任务量巨大、允许 24 小时内完成 | Batch API |
| 仍想走普通接口，但希望更便宜 | Flex Processing |

如果你还是拿不准，可以记住一句更实用的话：

> **Flex 适合“低优先级但仍按单请求执行”的任务；Batch 适合“正式离线批处理”；Background 适合“长时间运行但不想阻塞连接”。**

## Spring Boot 工程落地思路

如果你准备在 Java 项目里用 Flex，不建议一上来就在所有 AI 请求上统一加 `service_tier=flex`。

更合理的做法通常是三层：

```text
在线主链路
-> 默认标准模式

异步低优先级任务
-> 优先走 flex

关键但可延迟的补偿任务
-> flex 失败后按策略重试标准模式
```

这样做的好处是：

- 在线用户体验不被拖慢
- 低优先级任务先拿到成本收益
- 真正关键的任务在必要时还能回退到标准档位

## 代码示例

下面示例刻意贴近 Spring Boot 常见写法，用 `RestClient` 直接调用 Responses API，重点展示：

1. 怎么传 `service_tier=flex`
2. 怎么设置更长超时
3. 怎么在资源不可用时降级到标准模式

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

## 2. 配置一个适合 Flex 的 `RestClient`

```java
package com.llcoding.blog.flex;

import java.time.Duration;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.web.client.RestClient;

/**
 * OpenAI Flex Processing 客户端配置。
 * <p>
 * 职责：
 * 1. 统一维护 OpenAI 基础地址和鉴权头；
 * 2. 为可能更慢的 Flex 请求设置更长的超时时间；
 * 3. 避免业务代码重复拼接底层 HTTP 细节。
 * </p>
 */
@Configuration
public class OpenAiFlexConfig {

    /**
     * 构建用于 Flex 场景的 RestClient。
     *
     * @param apiKey OpenAI API Key
     * @return 统一配置后的 RestClient
     */
    @Bean
    public RestClient openAiFlexRestClient(@Value("${openai.api-key}") String apiKey) {
        SimpleClientHttpRequestFactory requestFactory = new SimpleClientHttpRequestFactory();
        requestFactory.setConnectTimeout((int) Duration.ofSeconds(30).toMillis());
        requestFactory.setReadTimeout((int) Duration.ofMinutes(15).toMillis());

        return RestClient.builder()
            .baseUrl("https://api.openai.com/v1")
            .defaultHeader(HttpHeaders.AUTHORIZATION, "Bearer " + apiKey)
            .defaultHeader(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
            .requestFactory(requestFactory)
            .build();
    }
}
```

这里要注意一个工程事实：

> 官方 SDK 默认超时是 10 分钟，但 Flex 更容易遇到超时，因此官方示例把超时提高到 15 分钟。

你如果自己用 Spring 的 `RestClient`，也应该把这个边界显式体现在客户端配置里。

## 3. 封装一个低优先级 AI 任务服务

```java
package com.llcoding.blog.flex;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.util.Assert;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientResponseException;

/**
 * 低优先级 AI 富化任务服务。
 * <p>
 * 该服务演示如何优先使用 Flex 处理模式执行数据富化任务，
 * 并在资源暂时不可用时按业务策略降级到标准模式。
 * </p>
 */
@Service
public class TicketEnrichmentService {

    private final RestClient openAiFlexRestClient;
    private final String lowPriorityModel;

    public TicketEnrichmentService(RestClient openAiFlexRestClient,
                                   @Value("${ai.low-priority.model}") String lowPriorityModel) {
        this.openAiFlexRestClient = openAiFlexRestClient;
        this.lowPriorityModel = lowPriorityModel;
    }

    /**
     * 生成工单标签与摘要。
     *
     * @param ticketContent 工单原文
     * @return 模型结构化结果
     */
    public EnrichmentResponse enrichTicket(String ticketContent) {
        Assert.hasText(ticketContent, "ticketContent 不能为空");

        ResponseCreateRequest flexRequest = new ResponseCreateRequest(
            lowPriorityModel,
            "你是企业工单分析助手。请返回摘要、分类和风险等级。",
            List.of(Map.of("role", "user", "content", ticketContent)),
            "flex"
        );

        try {
            return callResponsesApi(flexRequest);
        } catch (RestClientResponseException exception) {
            if (!isFlexResourceUnavailable(exception)) {
                throw exception;
            }

            // MAIN: 只有对“允许偶发升价换成功率”的补偿任务，才建议降级到标准档位重试。
            ResponseCreateRequest standardRequest = new ResponseCreateRequest(
                flexRequest.model(),
                flexRequest.instructions(),
                flexRequest.input(),
                null
            );
            return callResponsesApi(standardRequest);
        }
    }

    /**
     * 调用 Responses API。
     *
     * @param request 请求体
     * @return 富化结果
     */
    private EnrichmentResponse callResponsesApi(ResponseCreateRequest request) {
        ResponseResult responseResult = openAiFlexRestClient.post()
            .uri("/responses")
            .body(request)
            .retrieve()
            .body(ResponseResult.class);

        if (responseResult == null || responseResult.output() == null || responseResult.output().isEmpty()) {
            throw new IllegalStateException("Responses API 未返回有效结果");
        }

        return new EnrichmentResponse(
            responseResult.id(),
            request.serviceTier() == null ? "default" : request.serviceTier(),
            responseResult.output().toString()
        );
    }

    /**
     * 判断当前异常是否属于 Flex 资源不可用。
     *
     * @param exception HTTP 异常
     * @return 是否属于可回退的资源不可用场景
     */
    private boolean isFlexResourceUnavailable(RestClientResponseException exception) {
        return exception.getStatusCode().value() == 429
            && exception.getResponseBodyAsString() != null
            && exception.getResponseBodyAsString().contains("Resource Unavailable");
    }

    /**
     * Responses API 请求体。
     *
     * @param model 模型名称
     * @param instructions 系统指令
     * @param input 输入消息
     * @param serviceTier 处理档位
     */
    public record ResponseCreateRequest(
        String model,
        String instructions,
        List<Map<String, Object>> input,
        @JsonProperty("service_tier")
        String serviceTier
    ) {
    }

    /**
     * 响应最小对象。
     *
     * @param id 响应 ID
     * @param output 输出内容
     */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record ResponseResult(
        String id,
        List<Map<String, Object>> output
    ) {
    }

    /**
     * 工单富化结果。
     *
     * @param responseId 响应 ID
     * @param actualServiceTier 实际处理档位
     * @param content 富化内容
     */
    public record EnrichmentResponse(
        String responseId,
        String actualServiceTier,
        String content
    ) {
    }
}
```

这段代码里最值得注意的不是语法，而是取舍边界：

- 在线请求不要默认降级到 Flex
- Flex 失败后也不要无脑重试标准模式
- 只有那些“允许偶尔升价，但不能长期失败”的任务，才值得做这种兜底

如果你的业务根本不接受价格抖动，那就应该只做指数退避重试，而不是切回标准模式。

## 4. 放进异步任务链路，而不是直接给前台接口用

更贴近真实工程的写法，通常是把 Flex 放进任务执行器、消息消费器或调度作业中。

```java
package com.llcoding.blog.flex;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * 工单富化调度任务。
 * <p>
 * MAIN: Flex 更适合放在异步任务链路，而不是直接放在要求立即返回的前台接口中。
 * </p>
 */
@Component
public class TicketEnrichmentJob {

    private static final Logger log = LoggerFactory.getLogger(TicketEnrichmentJob.class);

    private final TicketEnrichmentService ticketEnrichmentService;

    public TicketEnrichmentJob(TicketEnrichmentService ticketEnrichmentService) {
        this.ticketEnrichmentService = ticketEnrichmentService;
    }

    /**
     * 定时处理待富化工单。
     */
    @Scheduled(cron = "0 */10 * * * ?")
    public void execute() {
        // TODO: 这里替换为真实的待处理工单拉取逻辑
        String ticketContent = "支付成功后未发货，用户已等待 48 小时，希望尽快处理。";

        TicketEnrichmentService.EnrichmentResponse result = ticketEnrichmentService.enrichTicket(ticketContent);
        log.info("工单富化完成，responseId={}, serviceTier={}", result.responseId(), result.actualServiceTier());
    }
}
```

这个示例传达的核心不是“定时任务语法”，而是一个更重要的工程原则：

> **Flex 最适合放在你本来就准备异步化的任务里，而不是硬塞进必须实时返回的用户入口。**

## 常见坑

## 1. 把 Flex 当成“默认更划算”的全局开关

不是。

它只在下面这个前提下才更划算：

- 任务允许更慢
- 任务允许偶发不可用
- 任务失败后你有明确重试策略

否则你把所有请求都改成 Flex，最后可能会把在线接口稳定性一起拉下来。

## 2. 只改 `service_tier`，不改超时

这是最典型的伪接入。

官方文档已经明确提示 Flex 更容易超时，SDK 示例也显式把超时拉到了 15 分钟。  
如果你的 Spring Boot 接口、网关或上游调用链还是默认几十秒或几分钟超时，那 Flex 的收益还没吃到，超时异常先来了。

## 3. 收到 `429` 就当成系统故障

截至 **2026 年 7 月 16 日**，官方文档把 Flex 的 `429 Resource Unavailable` 说得很明确：这是资源暂时不足时的预期行为之一，而且**不会计费**。

所以正确处理方式应该是先问业务：

- 这个任务能不能等一会儿再试
- 能不能指数退避
- 是否值得切回标准模式

而不是先默认平台坏了。

## 4. 该用 Batch 的场景，硬用 Flex 顶着跑

如果你已经是：

- 百万级离线任务
- 明确的 T+1 处理
- 统一作业回收
- 需要单独批次审计

那就应该认真评估 Batch API，而不是继续把大量任务拆成一条条 Flex 请求。

## 5. 把 Background mode 和 Flex 混成一回事

两者关注点不同：

- Background mode 解决长任务异步执行
- Flex 解决低优先级任务降成本

如果你实际痛点是“连接容易断、轮询更合适”，那优先看 Background mode；  
如果痛点是“任务不急、但量大、想降价”，那优先看 Flex。

## 实践建议

如果你准备在 Spring Boot 项目里真正落地 Flex，我更建议按下面顺序推进：

1. 先挑一条明显低优先级的异步任务链路试点，比如数据标签补全或夜间摘要。
2. 先只让这条链路走 Flex，不要一上来全量切换。
3. 把超时、429、重试次数、最终处理档位打进日志和监控。
4. 统计 Flex 成功率、平均耗时、失败后重试成本，再决定是否扩大范围。
5. 上线前再按当天官方 Pricing 页面确认支持模型和价格，不要把旧文章里的数字当成长期事实。

如果你已经在用 Prompt Caching，也可以顺手把“固定前缀前置”做扎实。官方文档明确写到，Flex 价格还能叠加 Prompt Caching 的收益，这样低优先级批量任务的成本压缩空间会更明显。

## 总结

如果你是 Java / Spring Boot 开发者，OpenAI Flex Processing 最值得你学会的，不是“多记一个参数”，而是背后的工程判断：

- 不是所有 AI 请求都应该追求最快返回
- 低优先级任务可以用更慢换更便宜
- Flex 适合“仍按普通接口逐条调用”的省钱场景
- Background mode 适合长任务异步执行
- Batch API 适合正式的大规模离线批处理

很多团队的第一步并不是直接做最复杂的 AI 平台，而是先把一两条低优先级链路的成本打下来。  
从这个角度看，Flex 很像一个很实用的中间档位：

> 你不必马上建设完整批处理平台，也不必继续让所有非实时任务都按标准同步价格运行。

只要你把适用边界、超时设置、重试策略和降级原则想清楚，Flex 就能成为 Java AI 工程里一个非常务实的成本优化手段。

## 参考资料

- [OpenAI Flex Processing Guide](https://developers.openai.com/api/docs/guides/flex-processing)
- [OpenAI Pricing](https://platform.openai.com/docs/pricing)
- [OpenAI Batch API Guide](https://developers.openai.com/api/docs/guides/batch)
- [OpenAI Background mode Guide](https://developers.openai.com/api/docs/guides/background)
- [OpenAI Prompt Caching Guide](https://developers.openai.com/api/docs/guides/prompt-caching)
