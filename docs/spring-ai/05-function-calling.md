---
title: Function Calling
description: 使用 Spring AI Tool Calling API 让模型调用 Java 方法，连接业务数据和外部系统。
date: 2026-05-21
tags:
  - Spring AI
  - Function Calling
  - Tool Calling
category: SpringAI 教程
---

# Function Calling

Function Calling 在 Spring AI 1.1.x 文档中主要叫 Tool Calling。它的核心思想是：模型负责理解用户意图并决定是否调用工具，Java 方法负责真正执行查询或动作。

普通聊天只能回答模型已经知道或 Prompt 中给出的信息：

```text
用户问题 -> 模型 -> 回答
```

Function Calling 多了一步工具调用：

```text
用户问题 -> 模型判断需要工具 -> 调用 Java 方法 -> 工具结果返回模型 -> 模型组织回答
```

它适合解决“模型必须访问实时业务数据”的问题，例如：

- 查询商品库存。
- 查询订单状态。
- 计算优惠价格。
- 查询课程安排。
- 调用内部系统创建工单。

## Function Calling 和 RAG 的区别

Function Calling 和 RAG 都是在增强模型能力，但关注点不同。

| 能力 | 解决的问题 | 常见数据 |
| --- | --- | --- |
| Function Calling | 调用业务动作或实时查询 | 数据库、HTTP API、订单、库存、价格 |
| RAG | 基于私有知识回答问题 | 文档、手册、FAQ、规范、教程 |

简单判断：

- 要查“实时状态”或“执行业务动作”，优先 Function Calling。
- 要查“文档知识”或“长文本资料”，优先 RAG。
- 复杂应用里两者经常一起使用。

## 最小工具方法

先写一个工具类。方法上使用 `@Tool`，参数上可以使用 `@ToolParam` 补充描述。

```java
package com.llcode.springai.tool;

import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;

import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;

public class DateTimeTools {

    @Tool(description = "获取当前服务器时间")
    String getCurrentTime() {
        return LocalDateTime.now().format(DateTimeFormatter.ISO_LOCAL_DATE_TIME);
    }

    @Tool(description = "把指定小时数转换成分钟数")
    int hoursToMinutes(@ToolParam(description = "小时数") int hours) {
        return hours * 60;
    }
}
```

调用时把工具对象传给 `.tools(...)`：

```java
package com.llcode.springai.controller;

import com.llcode.springai.tool.DateTimeTools;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class ToolDemoController {

    private final ChatClient chatClient;

    public ToolDemoController(ChatClient.Builder builder) {
        this.chatClient = builder.build();
    }

    @GetMapping("/ai/tools/time")
    public String time(@RequestParam(defaultValue = "现在服务器时间是多少？") String question) {
        return chatClient.prompt()
            .system("你是一个工具调用助手。需要实时信息时必须调用工具，不要猜测。")
            .user(question)
            .tools(new DateTimeTools())
            .call()
            .content();
    }
}
```

请求：

```bash
curl "http://localhost:8080/ai/tools/time?question=现在几点了"
```

如果模型判断需要实时服务器时间，就会调用 `getCurrentTime()`，再把结果组织成自然语言回答。

## 业务示例：查询课程价格

下面做一个更接近博客学习场景的例子。假设你的系统里有课程信息，用户可以问：

```text
Spring AI 入门课多少钱？有多少课时？
```

定义返回对象：

```java
package com.llcode.springai.tool;

import java.math.BigDecimal;

public record CourseInfo(
    String code,
    String name,
    BigDecimal price,
    int lessons,
    boolean available
) {
}
```

工具类：

```java
package com.llcode.springai.tool;

import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;

import java.math.BigDecimal;
import java.util.Map;

public class CourseTools {

    private final Map<String, CourseInfo> courses = Map.of(
        "spring-ai", new CourseInfo("spring-ai", "Spring AI 入门课", new BigDecimal("99.00"), 12, true),
        "java-basic", new CourseInfo("java-basic", "Java 基础课", new BigDecimal("59.00"), 20, true),
        "vitepress", new CourseInfo("vitepress", "VitePress 博客搭建课", new BigDecimal("39.00"), 8, false)
    );

    @Tool(description = "根据课程编码查询课程名称、价格、课时和是否可购买")
    CourseInfo getCourseInfo(
        @ToolParam(description = "课程编码，例如 spring-ai、java-basic、vitepress") String code
    ) {
        return courses.getOrDefault(
            code,
            new CourseInfo(code, "未知课程", BigDecimal.ZERO, 0, false)
        );
    }
}
```

Service：

```java
package com.llcode.springai.service;

import com.llcode.springai.tool.CourseTools;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.stereotype.Service;

@Service
public class CourseAssistantService {

    private final ChatClient chatClient;

    public CourseAssistantService(ChatClient.Builder builder) {
        this.chatClient = builder
            .defaultSystem("""
                你是 LLCode 的课程咨询助手。
                涉及课程价格、课时、是否可购买时，必须调用工具查询。
                如果工具返回未知课程，请说明没有找到课程信息，不要编造。
                """)
            .build();
    }

    public String answer(String question) {
        return chatClient.prompt()
            .user(question)
            .tools(new CourseTools())
            .call()
            .content();
    }
}
```

Controller：

```java
package com.llcode.springai.controller;

import com.llcode.springai.service.CourseAssistantService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class CourseAssistantController {

    private final CourseAssistantService courseAssistantService;

    public CourseAssistantController(CourseAssistantService courseAssistantService) {
        this.courseAssistantService = courseAssistantService;
    }

    @GetMapping("/ai/course")
    public String course(@RequestParam String question) {
        return courseAssistantService.answer(question);
    }
}
```

请求：

```bash
curl "http://localhost:8080/ai/course?question=Spring%20AI%20入门课多少钱，有多少课时"
```

## 工具参数设计

工具是否好用，很大程度取决于方法签名和参数描述。

推荐：

- 方法名清晰，例如 `getCourseInfo`、`queryOrderStatus`、`calculateDiscount`。
- `@Tool(description = "...")` 写清楚工具能做什么。
- `@ToolParam(description = "...")` 写清楚参数格式和可选值。
- 返回对象字段少而明确。
- 工具只做一件事。

不推荐：

- 一个工具方法里塞太多业务分支。
- 参数使用含糊的 `String input`。
- 让工具执行危险操作但没有权限校验。
- 把密码、token、内部异常直接返回给模型。

## 默认工具和单次工具

`.tools(...)` 只对本次调用生效：

```java
String answer = chatClient.prompt()
    .user(question)
    .tools(new CourseTools())
    .call()
    .content();
```

如果某些工具每次都要可用，可以配置默认工具：

```java
this.chatClient = builder
    .defaultTools(new CourseTools())
    .build();
```

默认工具要谨慎使用。工具一旦默认开放，所有使用这个 `ChatClient` 的请求都可能触发它。涉及订单、支付、用户资料这类能力时，更建议按接口粒度通过 `.tools(...)` 显式开放。

## 直接返回工具结果

有些场景不需要模型再加工，只希望工具结果直接返回。可以使用 `returnDirect = true`。

```java
package com.llcode.springai.tool;

import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;

public class CustomerTools {

    @Tool(description = "查询客户等级", returnDirect = true)
    String getCustomerLevel(@ToolParam(description = "客户 ID") Long customerId) {
        if (customerId == 1001L) {
            return "VIP";
        }
        return "NORMAL";
    }
}
```

适合直接返回的场景：

- 查询状态。
- 获取简单编号。
- 返回标准化枚举。
- 调试工具调用是否成功。

不适合直接返回的场景：

- 需要模型总结多个工具结果。
- 需要自然语言解释。
- 需要把工具结果和用户上下文结合。

## 安全边界

Function Calling 能连接真实业务系统，所以安全边界比普通聊天更重要。

第一版建议遵守这些规则：

- 先只做查询类工具，不做写入类工具。
- 工具内部必须做权限校验，不能只靠 Prompt。
- 不把数据库异常、SQL、密钥返回给模型。
- 工具方法保持幂等，避免重复调用产生副作用。
- 对金额、库存、订单等关键数据，最终结果仍由后端规则决定。

错误示例：

```java
@Tool(description = "执行任意 SQL")
String runSql(String sql) {
    return jdbcTemplate.queryForObject(sql, String.class);
}
```

这种工具等于把数据库操作权交给模型，不适合作为入门或生产方案。

更安全的做法是把能力收窄：

```java
@Tool(description = "根据订单编号查询订单状态")
String getOrderStatus(@ToolParam(description = "订单编号") String orderNo) {
    return orderRepository.findStatusByOrderNo(orderNo)
        .orElse("NOT_FOUND");
}
```

## 学习练习

按顺序完成这些练习：

1. 写一个 `DateTimeTools`，让模型回答当前服务器时间。
2. 写一个 `CourseTools`，让模型查询课程价格和课时。
3. 给工具参数补充 `@ToolParam` 描述，观察模型调用是否更准确。
4. 把 `.tools(...)` 改成 `.defaultTools(...)`，理解默认工具的风险。
5. 写一个只读订单查询工具，要求找不到订单时返回 `NOT_FOUND`。
6. 给工具内部增加权限判断，不允许查询其它用户订单。

## 小结

Function Calling 的关键不是让模型“执行代码”，而是让模型在合适时机调用你明确开放的 Java 方法。

入门阶段记住三句话：

- 工具描述越清楚，模型越容易正确调用。
- 工具权限必须由后端代码控制，不能依赖 Prompt。
- 查询类工具优先，写入类工具要等权限、审计和幂等都设计清楚后再做。
