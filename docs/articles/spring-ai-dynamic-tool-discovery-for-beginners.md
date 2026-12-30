---
title: Spring AI 动态工具发现入门：别让 50 个工具先把上下文塞满
description: 面向有 Java 和 Spring Boot 基础、但 AI 工程经验不多的读者，系统讲清 Spring AI Tool Search Tool 的作用、适用边界、落地方式，以及为什么工具越多越需要做动态发现。
date: 2026-06-30
tags:
  - Spring AI
  - Tool Calling
  - AI Agent
  - Java
  - Spring Boot
category: 工具调用与执行边界
domain: tool-calling-execution
level: L2-实战
articleType: practice
---

# Spring AI 动态工具发现入门：别让 50 个工具先把上下文塞满

很多 Java 团队刚开始做 AI Agent 时，通常会先把工具调用跑通：

- 给模型注册天气工具
- 给模型注册数据库查询工具
- 给模型注册工单查询工具
- 给模型注册邮件、日历、知识库、审批、CRM 等工具

前面 3 到 5 个工具时，体验通常还不错。但当工具数量继续上涨，问题就会很快出现：

- 每次请求都要把一大堆工具定义发给模型，上下文变胖，成本变高
- 工具名和描述越来越像，模型更容易选错工具
- 多个 MCP Server 接进来后，工具数量一下子变成几十个，甚至上百个
- 明明用户只问“今天北京下雨吗”，模型却被迫看到一整套“查合同、发邮件、建工单、查库存”的工具说明

这时候，问题已经不是“会不会 Tool Calling”，而是“怎么治理 Tool Calling”。

Spring AI 给出的一个新答案，就是 **动态工具发现（Dynamic Tool Discovery）**，核心组件是 **Tool Search Tool** 和 **ToolSearchToolCallingAdvisor**。

截至 **2026-06-30**，Spring AI 官方稳定文档已经提供这套能力，并明确给出适用场景、依赖方式和配置方式。本文就用小白也能看懂的方式，把这件事讲清楚。

## 背景与问题

先说一个很多人一开始意识不到的事实：

> Tool Calling 的问题，不只是“能不能调工具”，更是“该把多少工具暴露给模型”。

传统做法是这样的：

1. 应用启动时注册全部工具
2. 每次发起模型请求时，把全部工具定义一起带上
3. 模型在这些工具里自行挑选要调用的那个

这个方案在工具很少时没问题，但到了中大型项目就会变成几个典型痛点。

### 1. Token 成本被工具定义吃掉

工具定义不是“免费元数据”，它们本质上也会进入模型上下文。  
工具越多，请求里携带的描述、参数 schema、说明文字就越多。

很多团队只盯着 Prompt 和返回内容，却忽略了工具定义本身也在消耗 token。结果就是：

- 业务问题还没开始回答
- 请求预算已经先花掉一大截

### 2. 工具越多，模型越容易选错

如果你有这些工具：

- `queryOrder`
- `queryOrderDetail`
- `queryOrderStatus`
- `queryOrderAuditLog`
- `queryOrderRefundStatus`

人看着都要想一下，模型当然也会更容易混淆。  
尤其当工具描述写得不够清晰、多个工具能力边界接近时，误选概率会上升。

### 3. MCP 场景会把问题放大

接入 MCP 后，一个 server 往往就能带来一批工具。  
如果你同时挂了 GitHub、Jira、Notion、数据库、内部审批、知识库几个 server，工具数量很容易突破 20、50 甚至更多。

Spring AI 官方文档在 Dynamic Tool Discovery 指南里就明确指出：**多服务接入后，工具库会快速膨胀，几十个工具会在会话开始前就消耗明显上下文，而且相似工具越多，选择准确率越容易下降。**

## 先把核心概念讲清楚

### 1. 什么是动态工具发现

动态工具发现的核心思想很简单：

> 不要在一开始就把所有工具都塞给模型，而是先只给模型一个“找工具的工具”。

模型真正需要某类能力时，再通过这个“找工具的工具”去检索最相关的几个工具，然后把这些被检索出来的工具定义补充进后续请求。

你可以把它理解成两步：

1. 先告诉模型：“你现在看不到所有工具，但你可以先搜索工具。”
2. 当模型发现自己需要某种能力时，再去“按需展开”相关工具定义。

这就是 **progressive tool disclosure**，也就是渐进式工具暴露。

### 2. Tool Search Tool 是什么

在 Spring AI 里，模型最开始拿到的不是全部业务工具，而是一个内建搜索工具。  
这个搜索工具负责根据自然语言查询，从工具索引里找出最相关的工具。

Spring AI 官方文档把这套流程拆成了几个阶段：

1. 会话开始时，对全部已注册工具建立索引
2. 首次请求时，只把 Tool Search Tool 定义发给模型
3. 当模型需要工具能力时，先调用搜索工具
4. 系统根据查询结果找到匹配工具
5. 把匹配到的工具定义加入下一轮请求
6. 模型再调用真正的业务工具
7. 最后生成最终回答

### 3. ToolSearchToolCallingAdvisor 是什么

如果你已经学过 Spring AI Advisor，可以把它理解成：

> 这是一个接管工具调用流程、并把“先搜索再暴露工具”这件事自动化的 Advisor。

它是在普通 `ToolCallingAdvisor` 的基础上，把“动态发现工具”这一步插进了工具调用循环里。

这意味着你不需要自己手写一套“先搜工具、再拼请求、再重试”的复杂编排，Spring AI 已经把主要机制封装好了。

### 4. ToolIndex 是什么

既然要搜索工具，就必须先把工具组织成可搜索的数据结构，这就是 `ToolIndex` 的职责。

Spring AI 官方文档目前列出了几种典型索引策略：

| 策略 | 典型实现 | 更适合什么情况 |
| --- | --- | --- |
| 语义检索 | `VectorToolIndex` | 自然语言查询、模糊匹配、工具名不统一 |
| 关键词检索 | `LuceneToolIndex` | 工具名称较规范、关键词匹配明确 |
| 正则匹配 | `RegexToolIndex` | 命名模式清楚、对复杂语义要求不高 |

对初学者来说，可以先这样理解：

- 想快速起步、依赖最少：优先看 `regex`
- 想做更像“自然语言找工具”：再看 `lucene` 或 `vector`

## 什么时候适合用，什么时候不适合用

### 适合用的场景

#### 1. 工具数量已经明显变多

Spring AI 官方文档给出的经验边界非常实用：

- 系统里已经有 **20+ 工具**
- 工具定义本身消耗了 **5K+ token**
- 你在接多 MCP Server
- 你已经遇到工具选择准确率下降

只要命中其中两三条，就很值得认真评估动态工具发现。

#### 2. 你在做 Agent 或多工具编排

比如：

- 智能办公助手
- 企业知识助手
- 工单处理 Agent
- 报表分析 Agent
- 采购审批辅助 Agent

这类场景通常都不是“只调用一个工具”，而是工具面广、能力多、组合复杂。  
动态工具发现能显著降低首轮上下文压力。

#### 3. 工具来自多个来源

比如既有：

- 本地 `@Tool` 方法
- Spring AI MCP Client 暴露的远程工具
- 内部平台封装出来的业务工具

这时最怕的不是“工具不够多”，而是“工具太多后没人管”。  
动态工具发现本质上就是一种治理手段。

### 不适合用的场景

#### 1. 你的工具只有 3 到 5 个

如果系统里就几个边界非常清晰的工具，比如：

- 查询天气
- 查询时间
- 发送邮件

那直接把工具定义发给模型，通常更简单。  
这时候强行上 Tool Search Tool，收益很可能不明显，复杂度反而更高。

#### 2. 每次会话几乎都会用到同一批工具

如果你的业务天然固定，比如每次都是：

- 查订单
- 查订单明细
- 查客户信息

而且这几项基本每轮都要用，那么按需发现的优势就会下降。

#### 3. 你当前的主要问题根本不是工具太多

如果你现在的痛点是：

- Prompt 写得太差
- 工具描述混乱
- 输出结果格式不稳定
- 权限边界没做

那别指望 Tool Search Tool 一把解决所有问题。  
它解决的是“工具发现与暴露策略”，不是所有 Agent 工程问题的总开关。

## 为什么它对 Java / Spring Boot 团队重要

很多 Java 团队做 AI 时，有个天然优势：

- 业务系统多
- 平台能力多
- 内部接口和服务多

但这也带来一个天然风险：

- 工具增长很快
- 工具边界容易重叠
- 工具治理容易滞后

所以对 Java 团队来说，动态工具发现的意义并不是“更炫”，而是更像：

- 一层 Tool Calling 的流量治理
- 一层上下文预算治理
- 一层工具目录治理

这和我们在传统后端里做 API 网关、服务注册、权限分层的思路，其实是相通的。

## 工程落地思路

如果你准备在 Spring Boot 项目里落地，我建议按下面顺序推进。

### 1. 先把工具描述写干净

动态工具发现不是魔法。  
如果你的工具名、描述、参数说明都很混乱，搜索阶段照样会找不准。

例如下面两种写法，效果差异就会很大。

不推荐：

```java
@Tool(description = "查询")
public String query(String id) {
    return "...";
}
```

推荐：

```java
@Tool(description = "根据订单编号查询订单当前状态，例如待支付、已发货、已完成、已退款")
public String queryOrderStatus(
        @ToolParam(description = "订单编号，例如 SO202606300001") String orderNo) {
    return "...";
}
```

搜索型方案对“语义清晰度”的依赖，比传统全量暴露更强。

### 2. 再决定索引策略

对于入门项目，可以先从最朴素的方式开始：

- `regex`：依赖最少，适合工具名规范、数量还不算太离谱的场景
- `lucene`：更适合关键词搜索
- `vector`：更接近语义搜索，但通常也意味着你要准备向量存储相关配置

不要一上来就觉得“向量一定最先进，所以我必须上向量”。  
工程里先追求能稳定命中，再追求复杂能力。

### 3. 只在真正有工具膨胀问题时启用

不要把它当成“所有 Spring AI 项目的默认起手式”。  
如果你当前工具少、业务简单，那就先老老实实用普通 Tool Calling。

真正合适的姿势是：

- 先跑通普通 Tool Calling
- 再观察工具规模和 token 消耗
- 出现工具膨胀问题后，再切到动态工具发现

## 代码与配置示例

下面给一个尽量贴近 Spring Boot 的最小示例，重点演示：

- 如何引入依赖
- 如何启用自动配置
- 如何注册工具
- 如何让 `ChatClient` 在默认工具调用链路里使用 Tool Search Tool

### 1. Maven 依赖

截至 **2026-06-30**，Spring AI 官方稳定文档显示，可以直接使用下面这个 starter 来启用自动配置：

```xml
<dependencies>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>

    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>

    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-tool-search-advisor</artifactId>
    </dependency>
</dependencies>
```

如果你不是走 Spring Boot starter 自动配置，也可以只引入 `spring-ai-tool-search-advisor` 模块，再自行声明 Bean。

### 2. application.yml 配置

```yaml
spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      chat:
        options:
          model: gpt-4.1-mini
    chat:
      client:
        tool-search-advisor:
          enabled: true
          tool-index-type: regex
```

这里有两个初学者容易忽略的点：

- `enabled: true` 表示启用 Tool Search Tool 这套 Advisor 机制
- `tool-index-type` 用来选择索引策略，官方升级说明里目前列出的是 `regex`、`lucene`、`vector`

### 3. 定义工具

```java
package com.llcoding.blog.tools;

import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.stereotype.Component;

/**
 * 订单领域工具集。
 * <p>
 * 负责向模型暴露订单查询相关能力，供 Spring AI 的工具调用链路使用。
 * 工具描述尽量贴近真实业务语义，便于动态工具发现阶段做准确匹配。
 * </p>
 */
@Component
public class OrderTools {

    /**
     * 根据订单编号查询订单状态。
     *
     * @param orderNo 订单编号
     * @return 订单状态说明
     */
    @Tool(description = "根据订单编号查询订单当前状态，例如待支付、已发货、已完成、已退款")
    public String queryOrderStatus(
            @ToolParam(description = "订单编号，例如 SO202606300001") String orderNo) {
        return "订单 " + orderNo + " 当前状态：已发货";
    }

    /**
     * 根据订单编号查询订单物流信息。
     *
     * @param orderNo 订单编号
     * @return 物流跟踪摘要
     */
    @Tool(description = "根据订单编号查询物流跟踪信息，例如承运商、运单号、最近一条物流节点")
    public String queryOrderLogistics(
            @ToolParam(description = "订单编号，例如 SO202606300001") String orderNo) {
        return "订单 " + orderNo + " 物流状态：运输中，最近节点为杭州分拨中心发出";
    }
}
```

### 4. 构建 ChatClient

```java
package com.llcoding.blog.config;

import com.llcoding.blog.tools.OrderTools;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * AI 聊天客户端配置。
 * <p>
 * 负责构建应用默认使用的 ChatClient，并注册业务工具。
 * 当 Tool Search Advisor 启用后，默认工具不会在首轮请求中全部发送给模型，
 * 而是先进入工具索引，等待模型按需搜索。
 * </p>
 */
@Configuration
public class AiChatClientConfig {

    /**
     * 创建默认 ChatClient。
     *
     * @param chatModel Spring AI 聊天模型
     * @param orderTools 订单工具集
     * @return 默认聊天客户端
     */
    @Bean
    public ChatClient chatClient(ChatModel chatModel, OrderTools orderTools) {
        return ChatClient.builder(chatModel)
                // MAIN: 默认注册业务工具，后续由 Tool Search Advisor 决定何时向模型暴露具体工具定义。
                .defaultTools(orderTools)
                .build();
    }
}
```

如果你使用的是 starter 自动配置，很多情况下不需要自己显式 new 一个 `ToolSearchToolCallingAdvisor`。  
官方文档给出的推荐入口就是启用 starter 和配置项。

### 5. 最小测试调用

```java
package com.llcoding.blog.demo;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 动态工具发现演示控制器。
 * <p>
 * 负责提供一个简单入口，便于验证模型是否能够先搜索工具，再调用实际业务工具。
 * </p>
 */
@RestController
public class ToolSearchDemoController {

    private final ChatClient chatClient;

    public ToolSearchDemoController(ChatClient chatClient) {
        this.chatClient = chatClient;
    }

    /**
     * 发起一个带工具调用能力的演示请求。
     *
     * @param question 用户问题
     * @return 模型回答内容
     */
    @GetMapping("/ai/tool-search-demo")
    public String ask(@RequestParam String question) {
        return this.chatClient.prompt()
                .user(question)
                .call()
                .content();
    }
}
```

测试问题可以先从这种明显会命中单一工具的场景开始：

```text
订单 SO202606300001 现在是什么状态？
```

等这类简单问题稳定后，再逐步增加：

- 多工具组合问题
- 含业务术语的自然语言问题
- 模糊表达问题

## 一个适合小白理解的运行过程

如果你还是觉得抽象，可以把一次对话理解成下面这个流程：

1. 你注册了 30 个业务工具
2. 启用了 Tool Search Tool
3. 用户问：“帮我查订单 SO202606300001 的物流状态”
4. 模型首轮请求并没有直接看到这 30 个工具
5. 模型先通过搜索工具表达自己的能力需求，例如“我需要一个查询订单物流的工具”
6. Spring AI 在 `ToolIndex` 里找到最相关的工具，比如 `queryOrderLogistics`
7. 下一轮请求里，模型终于看到了这个具体工具定义
8. 模型调用该工具
9. 工具结果回传
10. 模型组织最终回答

这套机制的重点不是“多绕一圈”，而是：

- 首轮上下文更轻
- 真正暴露给模型的工具更少
- 工具选择更聚焦

## 常见坑

## 1. 把它当成“工具调用性能优化开关”

它确实经常能降低 token 消耗，但不要只把它当成“省钱插件”。

更准确地说，它优化的是：

- 工具暴露策略
- 工具选择准确率
- 大规模工具场景下的上下文治理

如果你的工具描述写得一团糟，光开这个配置并不会自动变聪明。

## 2. 工具描述太短、太抽象

动态发现依赖“搜索”。  
搜索能不能搜准，取决于工具语义有没有写明白。

例如下面这种写法，命中效果通常不会好：

```java
@Tool(description = "获取数据")
public String getData(String id) {
    return "...";
}
```

对于真实业务，建议至少把这三件事写清楚：

- 这个工具查的是什么对象
- 它解决什么业务问题
- 它需要什么关键参数

## 3. 工具边界重叠过多

如果你有 5 个工具都能“查订单”，只是查的字段略有差异，动态发现阶段仍然可能歧义很重。

这时候更重要的工作往往不是继续调索引，而是先做工具治理：

- 合并过细碎的工具
- 重命名语义不清的工具
- 给描述补充明确边界

## 4. 还没确认版本差异，就直接抄旧代码

Spring AI 这块能力在 1.x 到 2.0 的演进里发生过模块调整。  
截至 **2026-06-30**，官方升级说明明确写到：

- `ToolSearchToolCallingAdvisor` 已移动到 `spring-ai-tool-search-advisor`
- 旧位置是 `spring-ai-tool-search-tool`
- 包路径也发生了调整

所以你如果参考的是较早文章、旧示例或者历史仓库代码，一定要先核对当前官方文档，不要把旧依赖名直接复制进项目。

## 5. 一上来就上最复杂的语义索引方案

很多团队会直觉认为：

> 既然是“搜索”，那我必须上向量检索才专业。

这不一定对。

如果你的工具命名本来就很规范，关键词也很集中，`regex` 或 `lucene` 可能已经够用了。  
先验证命中率和治理收益，再决定是否值得继续加复杂度。

## 实践建议

### 1. 把动态工具发现视为“第二阶段能力”

第一阶段先完成：

- 普通 Tool Calling 跑通
- 工具描述规范化
- 输出格式和异常路径跑通

第二阶段再考虑：

- 工具数量膨胀
- token 成本偏高
- 工具误选增多

这样节奏更稳。

### 2. 给工具做“目录治理”

建议按领域来整理工具，例如：

- 订单工具
- 客户工具
- 库存工具
- 知识库工具
- 工单工具

即使 Spring AI 已经帮你做动态发现，工程上仍然要先把工具自身结构整理清楚。  
否则“可搜索”不等于“可维护”。

### 3. 优先监控三类指标

上线后至少观察：

- 单次请求输入 token 是否下降
- 工具误选率是否下降
- 首次回答延迟是否可接受

动态发现不是没有成本，它会引入“先搜索再暴露”的流程，所以你不能只看省 token，也要看总体交互体验。

### 4. 对 MCP 工具尤其值得评估

如果你的项目会持续引入 MCP Server，这个能力通常比纯本地少量工具更有价值。  
因为 MCP 最大的工程优势之一，就是“工具规模可以快速增长”，而这恰好也是传统全量暴露方式最容易失控的地方。

## 总结

Spring AI 动态工具发现，解决的不是“模型会不会调用工具”，而是：

> 当工具数量越来越多时，怎么让模型只看到它当前真正需要的那几个工具。

对于 Java / Spring Boot 团队，这件事的价值主要体现在三点：

- 降低大规模工具场景下的上下文膨胀
- 提高工具选择聚焦度
- 给 Agent / MCP 系统补上一层工具治理能力

如果你的项目目前还是 3 到 5 个工具的小场景，那先别急着上。  
但如果你的系统已经进入多工具、多来源、MCP 扩张阶段，那么 Tool Search Tool 很值得尽早评估。

一句话总结：

> **普通 Tool Calling 解决“让模型会用工具”，动态工具发现解决“别让模型先被工具淹没”。**

## 参考资料

- [Spring AI 官方文档：Dynamic Tool Discovery with Tool Search Tool](https://docs.spring.io/spring-ai/reference/guides/dynamic-tool-search.html)
- [Spring AI 官方文档：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI 官方文档：Upgrade Notes](https://docs.spring.io/spring-ai/reference/upgrade-notes.html)
- [Spring 官方博客：Smart Tool Selection: Achieving 34-64% Token Savings with Spring AI’s Dynamic Tool Discovery](https://spring.io/blog/2025/12/11/spring-ai-tool-search-tools-tzolov)
