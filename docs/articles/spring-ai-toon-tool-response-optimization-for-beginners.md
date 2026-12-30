---
title: Spring AI + TOON 入门：告别 Tool Calling 里的 JSON Token 税，用紧凑格式省下一半上下文成本
description: 面向有 Java 与 Spring Boot 基础的开发者，讲清为什么 JSON 会在 Tool Calling 与上下文喂数中产生高昂 Token 税，解析 TOON（Token-Oriented Object Notation）的表格式压缩原理与适用边界，并给出 Spring AI 通过 ToolCallResultConverter 与 JToon/json-io 落地的完整示例。
date: 2026-12-17
tags:
  - Spring AI
  - TOON
  - Tool Calling
  - Token 优化
  - Spring Boot
category: 工具调用与执行边界
domain: tool-calling-execution
level: L2-实战
articleType: practice
---

# Spring AI + TOON 入门：告别 Tool Calling 里的 JSON Token 税，用紧凑格式省下一半上下文成本

很多 Java 开发者把 Spring AI 的 `@Tool`（Tool Calling，工具调用）接进企业系统后，很快都会碰到一个“账单刺客”：

明明用户只问了一句“帮我查下最近 20 笔异常订单并总结原因”，模型本身生成的回答只有 300 个字，但后台计费日志却显示这一轮请求消耗了上万个输入 Token，响应也突然变慢了好几秒。

顺着调用链一查，罪魁祸首往往不是系统提示词写得长，而是**工具方法返回给大模型的 JSON 列表太臃肿了**。在默认情况下，Spring AI 会用 Jackson 把 Java 返回的 `List<OrderDTO>` 序列化成标准 JSON 再塞回模型上下文。当列表里有几十条结构相同的记录时，大括号、双引号和重复了 20 遍的字段名，正在悄悄吞噬你一半左右的上下文窗口与 API 费用。

**TOON（Token-Oriented Object Notation，面向 Token 的对象表示法）** 就是为了解决这个痛点而出现的新兴紧凑格式。它把嵌套对象写成类似 YAML 的缩进，把字段一致的对象数组压缩成类似 CSV 的“表头声明 + 按行数据”，专为**大模型上下文输入与工具结果回传**而生。结合 Spring AI 提供的 `ToolCallResultConverter` 扩展点，Java 应用不需要改动对外接口，就能在模型边界把工具返回值平滑转换成 TOON 格式。

> **版本与边界说明**：本文基于截至 **2026 年 12 月** 可核对的 Spring 官方博客《Beyond JSON: Converting Spring AI Tool Response Formats to TOON, XML, CSV, YAML, ...》（2025-11-25）、`toon-format/toon` 规范仓库，以及 Java 社区实现 `dev.toonformat:jtoon`（`3.0.x` 支持 Java 21+，`2.0.x` 支持 Java 17）与 `com.cedarsoftware:json-io-spring-ai-toon`（如 `4.119.0`）编写。Spring AI 核心接口 `ToolCallResultConverter` 在 1.x 与 2.x 体系均可用；**不同模型的分词器（Tokenizer）和数据结构对 TOON 的压缩率与识别准确率存在差异**，上线前请务必在自己的真实数据集与目标模型上做实测对比。

---

## 一、背景与问题：为什么大模型时代，“默认返回 JSON”很昂贵？

在传统的 Java Web 与微服务开发里，JSON 几乎是不假思索的默认选择。因为 JSON 具备通用解析器、前后端生态统一、强结构化边界——而且网络带宽在今天往往不是瓶颈。

但在大模型应用（尤其是 Tool Calling 和 RAG 上下文注入）里，游戏规则完全变了：**机器不再按字节计费，而是按 Token 计费，且上下文窗口越长，模型注意力越容易被噪音稀释、首字与整体推理延迟也会上升**。

看看下面这个最常见的电商订单查询工具返回值（假设一次返回 3 条记录，实际业务中经常是 20~100 条）：

```json
{
  "orders": [
    {
      "orderId": "ORD-20261217-001",
      "customerName": "张三",
      "status": "PAID",
      "amount": 299.0,
      "createdDate": "2026-12-17"
    },
    {
      "orderId": "ORD-20261217-002",
      "customerName": "李四",
      "status": "REFUNDING",
      "amount": 1280.5,
      "createdDate": "2026-12-17"
    },
    {
      "orderId": "ORD-20261217-003",
      "customerName": "王五",
      "status": "SHIPPED",
      "amount": 89.0,
      "createdDate": "2026-12-16"
    }
  ]
}
```

站在 Java 程序员的角度看，这段 JSON 非常标准；但站在大模型分词器的视角看，里面充斥着大量**重复的“语法税（Token Tax）”**：

- `"orderId"`、`"customerName"`、`"status"`、`"amount"`、`"createdDate"` 这 5 个字段名，在每条记录里原封不动重复了 N 遍；
- 每一个字段名和字符串值两侧的双引号 `"`、冒号 `:`、逗号 `,`、大括号 `{}` 以及缩进空格，都会被拆成一个个独立或零碎的 Token；
- 如果工具一次返回 50 条记录，模型真正关心的业务信息只有 50 行数据，却被迫顺带吞下 250 次重复字段名和几百个标点符号。

如果你把上面的数据换成 TOON 格式，它会变成这样：

```text
orders[3]{orderId,customerName,status,amount,createdDate}:
  ORD-20261217-001,张三,PAID,299.0,2026-12-17
  ORD-20261217-002,李四,REFUNDING,1280.5,2026-12-17
  ORD-20261217-003,王五,SHIPPED,89.0,2026-12-16
```

肉眼就能看出差别：**语义信息一丁点没丢，但字段名只声明了一次，大括号和冗余引号全部消失了。**

---

## 二、核心概念：用 Java 视角快速看懂 TOON

### 1. TOON 到底是什么？

**TOON（Token-Oriented Object Notation）** 是一种面向 LLM 上下文的无损文本数据表示格式，本质上是 JSON 数据模型的紧凑编码。你可以用一句话记住它的设计思路：

> **TOON = YAML 的缩进层级 + CSV 的表头压缩，专门用来在发给大模型的提示词或工具返回值里“瘦身”。**

它并不是要发明一套新的数据库或类型系统——在内存里你依然用 Java Record / POJO / Map / JSON，只是在**跨过“Java 应用 -> 大模型上下文”这道边界之前**，把它编码成更省 Token 的文本。

### 2. 三条核心语法，30 秒看懂

对 Java 开发者来说，日常会用到的 TOON 规则非常直观：

1. **普通对象用 YAML 风格缩进**：
   ```text
   summary:
     totalCount: 3
     currency: CNY
   ```
2. **原始值数组用内联长度声明**：
   `[3]` 明确告诉模型这个数组有多少个元素，方便模型计数和防截断校验。
   ```text
   tags[3]: 异常订单,高客单价,加急处理
   ```
3. **同构对象数组用表头折叠（最省 Token）**：
   `orders[3]{orderId,customerName,status,amount,createdDate}:` 表示“下面有 3 行记录，每行按顺序对应这 5 个字段”，后续每一行直接用逗号分隔字段值。只有在字段值本身包含逗号、前导空格或特殊字符时，才会按规则加上引号。

### 3. JSON、YAML、CSV 与 TOON 横向对比

很多同学会问：“既然想省 Token，我直接用 CSV 或 YAML 不行吗？”下面这张表能帮你快速分清四种格式在 LLM 场景下的定位：

| 对比维度 | JSON（默认） | YAML | CSV | TOON |
| --- | --- | --- | --- | --- |
| **嵌套对象表达** | 强，但大括号和缩进臃肿 | 强，缩进清晰 | **极弱**（只能表示扁平单表） | **强**（保留 YAML 级缩进层级） |
| **均匀列表 Token 消耗** | 高（字段名和标点逐条重复） | 中（字段名仍需逐条重复） | 极低（仅表头出现一次） | **极低**（表格式折叠，仅表头出现一次） |
| **模型数组边界感知** | 隐式（靠数 `[` 和 `]`） | 隐式（靠数 `-` 项） | 弱（无总行数声明） | **强**（`[N]` 显式声明长度 + `{cols}` 声明列） |
| **大模型开箱理解率** | 极高（所有模型训练语料主力） | 高 | 高 | 较强（主流强模型通常能直接读懂，小模型需验证） |
| **Java 生态通用性** | 默认一等公民（Jackson） | 成熟（SnakeYAML） | 成熟（OpenCSV 等） | 需引入专项库（如 `JToon` / `json-io`） |

根据 `toon-format/toon` 开源项目的基准测试与多家技术社区的实测报告：在字段统一的对象列表（如订单列表、日志、检索结果、用户清单）场景下，TOON 相比格式化 JSON 通常可以减少 **30%~60%** 的 Token 消耗；同时在多项数据检索评测中，因为少了标点噪音、又带了显式行数与表头，主流模型的理解准确率能够持平甚至略高于 JSON。

---

## 三、适用场景与不适用场景

**千万不要把 TOON 当成“全局替代 JSON 的银弹”。** 工程上是否启用它，取决于你的数据结构和模型边界。

### 适用场景

1. **Tool Calling 返回均匀集合 / 分页列表**：例如查订单列表、商品检索结果、告警日志明细、工单列表、账单流水。记录条数越多、字段名越长，TOON 省下来的 Token 越可观（延伸阅读：[Spring AI Agent 工具输出治理入门](/articles/spring-ai-tool-output-governance-for-beginners)）。
2. **向 Prompt 批量注入结构化参考数据**：例如在分析报告、风控对比、SQL 查询结果解读场景中，把几十行数据库查询结果喂给大模型。
3. **多轮 Agent 循环中的中间状态透传**：Agent 连续调用 5~10 次查询工具时，每次工具返回值都会留在会话历史里被反复计费，工具结果每瘦身 40%，多轮累积收益会被成倍放大。

### 不适用场景（请老实继续用 JSON）

1. **对外 REST API、微服务 RPC、消息队列或数据库持久化**：TOON 只应该存在“**发给模型之前 / 模型吐出之后**”这一层边界，不要用它替代标准 JSON 接口契约。
2. **深层嵌套且字段高度不规则（稀疏异构）的数据**：如果一个数组里第 1 条有 A/B 字段，第 2 条突然变成 C/D/E 嵌套结构，TOON 会退化为逐项展开形式，此时它不仅省不了多少 Token，甚至可能不如紧凑型单行 JSON（minified JSON）直观。
3. **单条简单对象或极短文本返回值**：如果工具只返回一个 `{"status": "OK", "code": 200}`，JSON 本身才十几个 Token，没必要多加一层格式转换与模型理解心智负担。
4. **使用参数较小的本地模型且未做评估验证时**：小参数本地模型对标准 JSON 的拟合程度通常远高于新兴格式。如果实测发现小模型频繁漏读列或解析出错，应立即回退为 JSON。

---

## 四、工程落地思路：Spring AI 在哪一层接入 TOON？

在 Spring AI 中，当模型决定调用一个 `@Tool` 方法时，框架内部的数据流是这样的：

```text
[Java 业务方法] 返回 List<OrderSummary> / Record
       │
       ▼
[Spring AI ToolCallResultConverter]  <-- 默认实现：DefaultToolCallResultConverter（Jackson 转 JSON）
       │  ★ 最佳切入点：在这里替换为 ToonToolCallResultConverter
       ▼
[ToolResponseMessage（紧凑 TOON 字符串）]
       │
       ▼
[发送给大模型继续推理 & 生成最终回复]
```

查看 Spring 官方博客与 Spring AI 参考文档可以看到，在 Spring AI 中接入自定义工具返回格式主要有两条路径：

1. **单工具细粒度配置（推荐入门方式）**：
   实现 `org.springframework.ai.tool.execution.ToolCallResultConverter` 接口，然后只挂在**确实返回大列表**的 `@Tool(resultConverter = ToonToolCallResultConverter.class)` 或 `MethodToolCallback` / `FunctionToolCallback` 上。其他返回简单状态的工具继续沿用默认 JSON，风险最低、收益最聚焦。
2. **全局包装 `ToolCallbackProvider`（适合多工具与 MCP 统一拦截）**：
   Spring 官方团队在示例工程中特别指出了一个边界：**单个 `@Tool` 上的 `resultConverter` 只管本地 Java 工具，无法直接作用于远程 MCP（Model Context Protocol）工具**。如果你既想拦截本地工具又想拦截 MCP 工具，可以通过装饰器模式包装 `ToolCallbackProvider`，在代理的 `ToolCallback.call(...)` 外层把返回的 JSON 再统一转为 TOON（按工具白名单或体积阈值决定是否转换）。

此外，从工程稳健性出发，还要牢记一条**“带兜底的转换”原则**：如果某次返回数据在转换 TOON 时遇到意外情况，或者数据本身极短不值得折腾，直接安全保留原 JSON 字符串继续返回，保证业务主链路不因格式优化而中断。

---

## 五、Java / Spring AI 代码与配置示例

下面以企业最常见的**“订单查询工具”**为例，给出基于 **`dev.toonformat:jtoon`** 的完整 Spring AI 落地代码，并补充介绍生态集成库 **`json-io-spring-ai-toon`** 的用法。

### 方式一：轻量接入 `ToolCallResultConverter` + `JToon`（推荐起步方案）

#### 第一步：引入依赖（`pom.xml`）

注意 Java 版本选型：`dev.toonformat:jtoon` 的 `3.0.x` 要求 **Java 21+**；如果你的项目还停留在 **Java 17**，请改用 `2.0.x` 版本线（并在实际接入前以 Maven Central 仓库最新版本为准）。

```xml
<dependencies>
    <!-- Spring AI 大模型客户端 Starter（示例以 OpenAI 兼容接口为例，请与项目 BOM 版本对齐） -->
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>

    <!-- JToon：Java 版 TOON 编码/解码库（3.0.2 要求 Java 21+） -->
    <dependency>
        <groupId>dev.toonformat</groupId>
        <artifactId>jtoon</artifactId>
        <version>3.0.2</version>
    </dependency>
</dependencies>
```

#### 第二步：实现 `ToonToolCallResultConverter`

Spring AI 的 `ToolCallResultConverter` 是一个非常简洁的函数式接口：`String convert(@Nullable Object result, @Nullable Type returnType)`。

最稳妥的实现方式，不是自己手写一套 Java 反射序列化去重造 Jackson 的轮子，而是**复用 `DefaultToolCallResultConverter` 先把对象转成标准 JSON（保留 Jackson 对 `LocalDate`、Record、注解、空值的处理能力），再调用 `JToon.encodeJson(json)` 把 JSON 压缩为 TOON**。

```java
package com.example.ai.tool;

import dev.toonformat.jtoon.JToon;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.ai.tool.execution.DefaultToolCallResultConverter;
import org.springframework.ai.tool.execution.ToolCallResultConverter;
import org.springframework.lang.Nullable;

import java.lang.reflect.Type;

/**
 * 将 Spring AI 工具返回结果转换为 TOON 紧凑格式的转换器。
 * 适用于返回字段均匀的对象列表、检索明细等高冗余 JSON 场景。
 */
public class ToonToolCallResultConverter implements ToolCallResultConverter {

    private static final Logger log = LoggerFactory.getLogger(ToonToolCallResultConverter.class);

    // 复用 Spring AI 默认转换器，确保时间格式、Record 和 Jackson 注解行为与框架一致
    private final ToolCallResultConverter jsonDelegate = new DefaultToolCallResultConverter();

    @Override
    public String convert(@Nullable Object result, @Nullable Type returnType) {
        String json = jsonDelegate.convert(result, returnType);

        // 对空串或极短返回值直接保留原样，避免无意义的格式切换
        if (json == null || json.length() < 120) {
            return json;
        }

        // MAIN: 仅在确定属于合法 JSON 对象/数组时转换为 TOON
        String trimmed = json.trim();
        if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) {
            return json;
        }

        String toon = JToon.encodeJson(trimmed);
        if (log.isDebugEnabled()) {
            log.debug("工具结果已转换为 TOON，字符数变化: {} -> {}", trimmed.length(), toon.length());
        }
        return toon;
    }
}
```

> **编码细节提醒**：Spring AI 在通过 `@Tool(resultConverter = ToonToolCallResultConverter.class)` 实例化转换器时，要求该类具有**公共无参构造方法**。上面的实现天然满足这个条件。

#### 第三步：在 `@Tool` 工具类中精准启用

下面定义一个订单查询工具。注意：**给模型看的表格式结果，尽量返回平铺的 DTO / Record，而不是带着多层嵌套关联实体**，这样才能把 TOON 的表头折叠优势发挥到极致。

```java
package com.example.ai.tool;

import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.stereotype.Component;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;

/**
 * 订单查询工具类，向大模型提供结构化订单查询能力。
 */
@Component
public class OrderQueryTools {

    /**
     * 扁平化的订单摘要记录，适合 TOON 按行折叠输出。
     */
    public record OrderSummary(
            String orderId,
            String customerName,
            String status,
            BigDecimal amount,
            LocalDate createdDate
    ) {
    }

    public record OrderQueryPayload(
            int totalCount,
            List<OrderSummary> orders
    ) {
    }

    /**
     * 按状态查询近期订单列表，并使用 TOON 压缩返回值以节省上下文 Token。
     *
     * @param status 订单状态（如 PAID、REFUNDING、SHIPPED）
     * @param limit  返回最大条数，防止单次返回过多数据撑爆上下文
     * @return 订单汇总结果（框架将通过 ToonToolCallResultConverter 转为 TOON 文本）
     */
    @Tool(
            description = "按状态查询近期订单明细列表（返回结果为紧凑表格文本 TOON 格式，每行对应表头声明的字段顺序）",
            resultConverter = ToonToolCallResultConverter.class
    )
    public OrderQueryPayload listRecentOrders(
            @ToolParam(description = "订单状态过滤条件，例如 PAID、REFUNDING、SHIPPED") String status,
            @ToolParam(description = "返回条数上限，建议 1 到 50 之间") int limit
    ) {
        if (status == null || status.isBlank()) {
            throw new IllegalArgumentException("订单状态 status 不能为空");
        }
        int safeLimit = Math.min(Math.max(limit, 1), 50);

        // 示例数据：真实项目中替换为 Service / Repository 查询
        List<OrderSummary> mockOrders = List.of(
                new OrderSummary("ORD-20261217-001", "张三", status, new BigDecimal("299.00"), LocalDate.of(2026, 12, 17)),
                new OrderSummary("ORD-20261217-002", "李四", status, new BigDecimal("1280.50"), LocalDate.of(2026, 12, 17)),
                new OrderSummary("ORD-20261217-003", "王五", status, new BigDecimal("89.00"), LocalDate.of(2026, 12, 16))
        );

        List<OrderSummary> resultList = mockOrders.stream().limit(safeLimit).toList();
        return new OrderQueryPayload(resultList.size(), resultList);
    }
}
```

#### 第四步：在 `ChatClient` 中接入并在 System Prompt 做轻量格式提示

虽然主流强模型（如 GPT-4o / GPT-5 系列、Claude 3.5+/4 系列、Gemini 2.5+ 等）大多可以直接看懂 TOON，但在生产系统提示词里加上一句简短说明，能进一步提升解析稳定性：

```java
package com.example.ai.service;

import com.example.ai.tool.OrderQueryTools;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.stereotype.Service;

/**
 * 订单分析对话服务，演示如何在 ChatClient 中组合 TOON 工具输出。
 */
@Service
public class OrderAssistantService {

    private final ChatClient chatClient;

    public OrderAssistantService(ChatClient.Builder chatClientBuilder, OrderQueryTools orderQueryTools) {
        this.chatClient = chatClientBuilder
                .defaultSystem("""
                        你是企业订单运营分析助手。
                        部分查询工具会返回 TOON（Token-Oriented Object Notation）格式的数据，
                        其中 `name[N]{col1,col2}:` 表示包含 N 行记录、按列顺序排列的表格数据，
                        请直接按表头对齐每一行数据进行汇总与回答，不要向终端用户暴露内部格式细节。
                        """)
                .defaultTools(orderQueryTools)
                .build();
    }

    /**
     * 回答用户的订单分析请求。
     *
     * @param userQuestion 用户提问
     * @return 模型分析结论
     */
    public String analyzeOrders(String userQuestion) {
        if (userQuestion == null || userQuestion.isBlank()) {
            throw new IllegalArgumentException("userQuestion 不能为空");
        }
        return chatClient.prompt()
                .user(userQuestion)
                .call()
                .content();
    }
}
```

### 方式二：如果需要全局拦截或使用 `json-io-spring-ai-toon`

如果你希望**不只针对单个 `@Tool`，而是全局替换**，或者还想让模型“输出端”也用 TOON 来省输出 Token，可以了解另外两个方案：

1. **引入 `com.cedarsoftware:json-io-spring-ai-toon`**：
   这是 `jdereg/json-io` 提供的 Spring AI 集成扩展模块（支持 Spring Boot 3.x/4.x 与 Spring AI 1.1+）：
   ```xml
   <dependency>
       <groupId>com.cedarsoftware</groupId>
       <artifactId>json-io-spring-ai-toon</artifactId>
       <version>4.119.0</version>
   </dependency>
   ```
   引入后它不仅提供了自动装配的 `ToonToolCallResultConverter`，还提供了类似 `BeanOutputConverter` 的 `ToonBeanOutputConverter`，允许模型以紧凑 TOON 文本返回结果并反序列化为 Java 对象。

2. **包装 `ToolCallbackProvider` 做全局拦截（覆盖含 MCP 在内的工具）**：
   如果你在项目里接入了远程 MCP Server，无法修改对方代码上的 `@Tool` 注解，可以在装配 `ChatClient` 前用一层代理 `ToolCallbackProvider` 把拿到的每个 `ToolCallback` 包一层：调用原 `ToolCallback.call(toolInput)` 得到 JSON 字符串后，再统一调用 `JToon.encodeJson(...)` 转换（详细思路可参考 Spring 官方演示仓库 `tzolov/spring-ai-tool-response-format-demo`）。

### 本地零成本验证：写个单元测试看清压缩效果

在决定对某个工具开启 TOON 前，**不要凭感觉猜，先用真实业务数据跑一遍字符和 Token 对比**。下面这个 JUnit 5 测试不需要调用任何大模型 API 即可运行：

```java
package com.example.ai.tool;

import org.junit.jupiter.api.Test;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;
import java.util.stream.IntStream;

import static org.junit.jupiter.api.Assertions.assertTrue;

class ToonToolCallResultConverterTest {

    @Test
    void shouldReducePayloadSizeSignificantlyForUniformOrderList() {
        List<OrderQueryTools.OrderSummary> orders = IntStream.rangeClosed(1, 20)
                .mapToObj(i -> new OrderQueryTools.OrderSummary(
                        "ORD-20261217-%03d".formatted(i),
                        "客户" + i,
                        "REFUNDING",
                        new BigDecimal("199.00"),
                        LocalDate.of(2026, 12, 17)
                ))
                .toList();

        var payload = new OrderQueryTools.OrderQueryPayload(orders.size(), orders);

        String json = new org.springframework.ai.tool.execution.DefaultToolCallResultConverter()
                .convert(payload, OrderQueryTools.OrderQueryPayload.class);
        String toon = new ToonToolCallResultConverter()
                .convert(payload, OrderQueryTools.OrderQueryPayload.class);

        double savedRatio = 1.0 - ((double) toon.length() / json.length());
        System.out.printf("JSON 长度: %d, TOON 长度: %d, 字符缩减比例: %.1f%%%n",
                json.length(), toon.length(), savedRatio * 100);

        assertTrue(toon.length() < json.length());
    }
}
```

> **提醒**：字符长度缩减比例只是直观参考，真实计费取决于具体模型厂商的分词器（如 OpenAI `o200k_base` 或各家模型内置 Tokenizer）。你可以进一步结合 Spring AI 返回的 `ChatResponseMetadata.getUsage()` 里的 `promptTokens` 做实测对照（参考：[Spring AI 可观测性与成本治理入门](/articles/spring-ai-observability-cost-governance-for-beginners)）。

---

## 六、小白最容易踩的 6 个工程坑

### 1. 不看数据结构，“一刀切”把所有工具都转成 TOON

如果某个工具返回的是深层嵌套、每条记录字段还各不相同的复杂配置树，强行转成 TOON 后，不但失去表格折叠优势，还会增加模型在缩进和结构切换上的理解负担。**正确姿势**：先挑返回“字段一致的列表/表格”的工具局部启用，并对比 Token 与准确率。

### 2. 把 TOON 当成对外 REST API 或持久化存储格式

TOON 的设计目标非常克制——**只服务于大模型上下文边界**。前端 Vue/React 页面、下游微服务、数据库字段请老老实实用 JSON，否则只会给整个研发团队增加无谓的解析兼容成本。

### 3. 给本地小模型直接上 TOON 却不做回归评测

商业前沿大模型对 TOON 的理解普遍较稳，但如果你用的是私有化部署的 7B / 8B / 14B 小参数开源模型，它可能从未在训练阶段见过大量类似语法，容易把某两列看串行或漏掉末尾行。**务必用真实问答样本做对照评测后再上线。**

### 4. 忽略字符串里包含逗号、换行或特殊符号的情况

有些同学看到 TOON 语法简单，就想用 `StringBuilder` 自己手拼逗号分隔文本。一旦客户名称里带了英文逗号（`Acme, Inc.`）、备注里带了换行符或引号，手拼出来的文本立刻把整张表搞乱。**永远使用规范库（如 `JToon` 或 `json-io`）完成转义与编码，绝不手写字符串拼接。**

### 5. 以为在 `@Tool` 上配了 `resultConverter` 就能管住 MCP 工具

如 Spring 官方博客所提醒的，本地 `@Tool` / `MethodToolCallback` 上的 `resultConverter` 只作用于当前 Java 应用内声明的工具。如果应用通过 MCP Client 调用外部 MCP Server 的工具，这些工具默认仍返回 MCP 协议层传回的文本/JSON，需要通过全局 `ToolCallbackProvider` 包装层去统一转换。

### 6. 忽略 `dev.toonformat:jtoon` 的 JDK 版本要求

如果你在老项目中使用的还是 **Java 17**，直接复制网上的 `dev.toonformat:jtoon:3.0.2` 坐标会在编译时遇到类文件版本不兼容（`3.0.x` 面向 Java 21+）。Java 17 环境请核对并使用 `2.0.x` 版本线，或评估 `com.cedarsoftware:json-io-spring-ai-toon`。

---

## 七、工程实践建议（Checklist）

在你的 Spring Boot + Spring AI 项目中落地 TOON 时，建议按这份清单逐项检查：

- [ ] **先瘦身数据模型，再谈编码格式**：先把 JPA Entity / 冗长全量实体精简为模型真正需要的扁平 DTO 字段，往往比单纯换格式更省 Token；
- [ ] **设置返回条数硬上限**：即使转成 TOON 省了一半 Token，工具层也必须限制 `limit`（如最多返回 20~50 条），配合分页或摘要工具避免单次返回撑爆窗口；
- [ ] **优先局部试点**：先在 1~2 个高频列表查询 `@Tool` 上挂载 `ToonToolCallResultConverter`，对比改造前后 `Usage.promptTokens` 与回答准确率；
- [ ] **在 System Prompt 说明表格语义**：简单告知模型工具返回可能包含 `name[N]{cols}:` 形式的紧凑数据，降低首轮误读概率；
- [ ] **搭配可观测性指标**：用日志或 Micrometer 记录转换前后的字节/Token 变化以及模型解析异常率，出现回退趋势时可一键开关回 JSON。

---

## 八、总结

对于正在做 Spring AI 工程化落地的 Java 开发者来说，TOON 并不是什么高深莫测的新协议，而是一把非常务实的“**上下文省钱扳手**”：

1. **它解决的核心问题**：消除 Tool Calling 与上下文喂数时，均匀对象数组里反复出现的 JSON 字段名、引号与大括号“Token 税”；
2. **Spring AI 里的最小落地路径**：借助 `ToolCallResultConverter` 扩展点 + `JToon.encodeJson(...)`（或 `json-io-spring-ai-toon`），无需改动业务 Service 和前端接口，十几行代码即可在模型边界完成透明转换；
3. **一条铁律**：**先把 DTO 字段精简好，只对“均匀列表类工具”按需开启 TOON，并用真实模型的 Token 统计和准确率评测说话。**

---

## 参考资料

- [Spring 官方博客（2025-11-25）：Beyond JSON: Converting Spring AI Tool Response Formats to TOON, XML, CSV, YAML, ...](https://spring.io/blog)
- [Spring 官方示例仓库：tzolov/spring-ai-tool-response-format-demo](https://github.com/tzolov/spring-ai-tool-response-format-demo)
- [Spring AI 官方文档：Tool Calling Reference](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [TOON 官方规范与基准仓库：toon-format/toon](https://github.com/toon-format/toon)
- [TOON Java 官方实现仓库：toon-format/toon-java (JToon)](https://github.com/toon-format/toon-java)
- [json-io 官方仓库（含 json-io-spring-ai-toon 集成模块）：jdereg/json-io](https://github.com/jdereg/json-io)
