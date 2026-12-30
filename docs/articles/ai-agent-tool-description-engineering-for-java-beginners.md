---
title: AI Agent 工具描述工程入门：模型选错工具，先别急着怪模型
description: 面向 Java 与 Spring Boot 开发者，讲清工具名称、描述与参数说明如何决定模型的选择质量，以及如何用结构化描述、防幻觉的 required 设计和选择回归测试把工具接口做对。
date: 2026-09-22
tags:
  - AI Agent
  - LLM
  - Tool Calling
  - Function Calling
  - Spring AI
category: 工具调用与执行边界
domain: tool-calling-execution
level: L2-实战
articleType: practice
---

# AI Agent 工具描述工程入门：模型选错工具，先别急着怪模型

模型把"查询订单状态"的请求发给了"创建退款单"工具；或者明知订单号就在对话里，却把 `orderId` 参数填成了一段编造的数字。你把提示词改了三轮，问题依旧。

换一个角度看：模型在决定调用哪个工具时，看不到工具的实现代码，看不到数据库结构，也看不到你的业务意图。它唯一能看到的，是随请求发过去的三样东西——**工具名、工具描述、参数 Schema**。这三样东西写得好不好，直接决定模型选得对不对。OpenAI 官方指南把这个标准叫做"实习生测试"：一个不了解背景的新人，只凭你给模型的信息，能否正确使用这个函数？本文面向有 Java / Spring Boot 基础、刚接触 Tool Calling 的读者，讲清如何把工具接口写成模型能用对的那份"说明书"。

## 背景：模型只认识你给它的那份契约

先看模型视角。Spring AI 官方文档定义的 `ToolDefinition` 包含三个部分：`name`（工具名）、`description`（描述）、`inputSchema`（参数 Schema）。每次请求时，已注册工具的定义会随提示一起发给模型，模型据此决定"是否调用、调用哪个、参数填什么"。

这意味着开发者和模型看到的"同一个工具"是完全不同的两份东西：

| | 开发者视角 | 模型视角 |
| --- | --- | --- |
| 工具是什么 | 一个 Java 方法，有实现、有依赖、有事务 | 一段名字、一句描述、一份 JSON Schema |
| 为什么能选对 | 熟悉业务，知道哪个方法干什么 | 只能靠描述文字推断 |
| 出错的根源 | 实现有 Bug | 描述含糊、缺说明、required 标错 |

Spring AI 文档的表述很直接：不提供 description，模型就完全不知道何时该调用这个工具。Anthropic 在《Building Effective Agents》里把这件事上升为一条核心原则——认真设计 **agent-computer interface（ACI）**，即模型与计算机之间的接口：工具文档要像给认真对待的人类同事写文档一样，并且要充分测试。

所以工具描述不是注释，不是可有可无的补充说明，而是模型赖以决策的唯一契约。这份契约写错了，换更强的模型、改十轮提示词，都治标不治本。

## 核心概念：描述要写什么

### 工具描述的三要素

一份合格的工具描述至少回答三个问题：

1. **做什么**：工具的能力边界，用业务语言而非实现语言描述。
2. **什么时候用**：什么请求应该选它。
3. **什么时候不用**：什么请求不该选它——这条最常被漏掉，却恰恰是"语义相近工具打架"的解药。OpenAI 官方建议明确告诉模型何时不使用某个函数，"exactly what to do"。

```text
坏描述：调用内部 CRM 接口查询数据。          （写的是实现）
好描述：按客户姓名或手机号查询客户的订单列表。
        当用户询问"我买过什么""订单到哪了"时使用；
        仅需退款状态时改用 get_refund_status，不要用本工具。
```

### 参数描述的四要素

参数说明决定模型"填得对不对"：

1. **含义**：这个参数在业务上是什么。
2. **格式与单位**：日期格式（ISO-8601）、金额单位（元还是分）、枚举的可选值。
3. **可选性**：`required` 标记是否正确。
4. **约束与示例**：长度上限、取值范围。

其中第 3 条特别值得单独强调。Spring AI 文档明确指出：**把参数错误标记为必需，是引发幻觉的重要原因**——模型无法确定某个必需参数的值时，它会编一个出来，而不是停下来问用户。能从对话上下文或后端会话中拿到的信息（比如当前登录用户的 ID、当前租户），根本不要让模型填，直接在代码里注入——OpenAI 官方指南专门提醒了这一点，本博客《Spring AI ToolContext 入门》讲过对应的工程做法。

### 用结构约束代替自由发挥

能定义成枚举的参数不要用自由文本。OpenAI 官方给的反面教材是 `toggle_light(on: bool, off: bool)`——两个独立布尔值允许出现"同时为 true"的非法调用，而一个三值枚举（ON / OFF / AUTO）从 Schema 层面就不可能非法。Spring AI 的 `@ToolParam` 会随参数类型自动生成 JSON Schema，枚举类型天然被约束，这就是"用结构防止非法状态"。

## 适用场景与不适用场景

### 适用场景

- 模型自主选择工具的场景（`tool_choice` 为 auto），工具集超过三五个。
- 存在多个语义相近的工具，模型经常"张冠李戴"。
- 模型填参数频繁出错：格式不对、编造必需值、把单位搞混。
- 工具刚上线，还没跑出稳定的选择准确率。

### 不适用场景

- 调用由代码显式触发（`tool_choice` 强制指定某个工具，或直接 Java 调用）：模型不参与选择，描述只影响参数填写。
- 只有一个工具的简单场景：没有"选错"的可能，重点转向参数 Schema。
- 问题根源是工具数量超载（几十个工具挤爆上下文）：这不是描述能治的，转向动态工具发现——本博客《Spring AI 动态工具发现入门》有专门方案，Spring AI 对 30 个以上工具的场景也提供了渐进式发现的 Advisor。
- 工具选择准确率要求极高且调无可调：OpenAI 指南给出的进一步手段是微调，那属于另一个量级的工程投入。

## 工程落地：把一个坏工具改对

### 改造前

```java
package com.llcode.blog.agent.tooldesc;

import org.springframework.ai.tool.annotation.Tool;
import org.springframework.stereotype.Component;

/**
 * 改造前的订单工具：描述含糊、参数无说明、required 标错。
 */
@Component
public class OrderToolsBefore {

    /**
     * 查询订单。
     */
    @Tool(description = "查询订单")
    public String queryOrder(String keyword, String status, String endDate) {
        throw new UnsupportedOperationException("示例，略");
    }
}
```

这个定义有四个典型问题：描述没说"做什么、何时用、何时不用"；`keyword` 含义不明；`status` 没有可选值；`endDate` 既没说格式也没标可选——模型一旦被要求必须填，就会编一个日期出来。

### 改造后

```java
package com.llcode.blog.agent.tooldesc;

import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.stereotype.Component;

/**
 * 改造后的订单查询工具。
 *
 * <p>工具名、描述与参数说明共同构成模型看到的选择契约，核心协作
 * 对象是订单查询服务。</p>
 */
@Component
public class OrderTools {

    /**
     * 按关键词查询当前用户的订单列表。
     *
     * @param keyword 订单关键词，商品名称或订单号片段
     * @param status 订单状态过滤条件
     * @param endDate 截止日期，可选；缺失时默认查询全部
     * @return 订单摘要列表，无命中时返回空说明
     */
    @Tool(description = """
            按关键词查询当前用户的订单列表，返回订单号、商品名、状态与下单时间。
            当用户询问"我买过什么""订单到哪了"时使用本工具；
            仅查询退款进度时不要使用本工具，改用 query_refund_status；
            查询单个订单的完整详情时改用 get_order_detail。""")
    public String queryOrder(
            @ToolParam(description = "商品名称或订单号片段，例如'机械键盘'或'SO2026'") String keyword,
            @ToolParam(description = "订单状态过滤，可选值：ALL、PAID、SHIPPED、COMPLETED、CLOSED")
            OrderStatus status,
            @ToolParam(description = "下单时间截止日，ISO-8601 格式，例如 2026-09-22", required = false)
            String endDate) {
        throw new UnsupportedOperationException("示例，略");
    }
}
```

对照四要素检查这份定义：

- **描述三要素齐了**：做什么（按关键词查订单列表）、何时用（询问买过什么/到哪了）、何时不用（退款进度、单笔详情，并给出替代工具）。
- **状态用枚举**：`OrderStatus` 枚举经 Schema 约束，模型只能填合法值。
- **日期标了格式和示例**，并且 `required = false`，不给模型编造的理由。
- **没有让模型填用户身份**：当前用户由后端注入（工具实现内部获取），不在参数里。

### 像单测一样测工具选择

描述改得好不好，不要靠手感。把"给定这类请求，模型应该调用哪个工具"写成回归用例：注册一个探针工具记录模型实际请求的工具名，断言选择结果。

```java
package com.llcode.blog.agent.tooldesc;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.ai.chat.client.ChatClient;

import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * 工具选择回归测试。
 *
 * <p>验证提示请求进入后，模型选择的是预期工具。用例来自线上真实
 * 误选场景，每修一次描述就沉淀一条。</p>
 */
@SpringBootTest
class ToolSelectionRegressionTest {

    @Autowired
    private ChatClient chatClient;

    /**
     * 断言"查订单"类请求选中 query_order 而不是退款工具。
     */
    @Test
    void shouldChooseQueryOrderForOrderQuestion() {
        List<String> requestedTools = new ArrayList<>();

        chatClient.prompt()
            .user("帮我看看我上次买的机械键盘到哪了")
            .tools(new ProbeTools(requestedTools))
            .call()
            .content();

        // MAIN：模型请求调用工具时 Spring AI 会执行对应方法，探针借此记录真实选择。
        assertThat(requestedTools).contains("query_order");
    }

    /**
     * 探针工具集：不实现业务，只记录模型实际请求了哪些工具。
     */
    static class ProbeTools {

        private final List<String> requestedTools;

        ProbeTools(List<String> requestedTools) {
            this.requestedTools = requestedTools;
        }

        /**
         * 模拟订单查询工具，仅记录工具名并返回占位结果。
         */
        @Tool(name = "query_order", description = "按关键词查询当前用户的订单列表")
        public String queryOrder(
                @ToolParam(description = "商品名称或订单号片段") String keyword) {
            requestedTools.add("query_order");
            return "探针占位结果";
        }

        /**
         * 模拟退款查询工具，用于验证相近工具不会被误选。
         */
        @Tool(name = "query_refund_status", description = "查询退款申请的处理进度")
        public String queryRefundStatus(
                @ToolParam(description = "退款单号") String refundNo) {
            requestedTools.add("query_refund_status");
            return "探针占位结果";
        }
    }
}
```

用例跑的是真实模型调用，成本可控——每个用例只是一次轻量对话，换来的收益是：任何人改了工具描述，CI 立刻告诉你选择行为有没有被改坏。这正是 Anthropic 说的"认真编写工具文档并充分测试"里"测试"的落地形态。

### 工具数量的配套治理

描述工程解决"选得对"，数量治理解决"看得清"。OpenAI 官方建议初始可见工具控制在 20 个以内，并按领域用命名前缀分组；Spring AI 官方提到工具超过 30 个会出现上下文膨胀和准确率下降。两者指向同一件事：先把不常用工具收进检索式发现，再对留下的核心工具精心打磨描述。命名上保证同一工具集内唯一，本地工具与 MCP 工具重名时 Spring AI 不会自动消解，需要手动改名或配置过滤。

## 与相关机制的区别：别把四件事混成一件

| 机制 | 解决的问题 | 失效时的症状 | 本博客对应文章 |
| --- | --- | --- | --- |
| 工具描述工程（本文） | 模型**第一次就选对、填对** | 张冠李戴、参数编造 | 本文 |
| 动态工具发现 | 工具太多撑爆上下文 | 选择准确率整体下滑 | Spring AI 动态工具发现入门 |
| 工具参数校验 | 执行前拦截非法参数 | 非法值落进业务层 | Spring AI 工具参数校验入门 |
| 工具契约版本治理 | 工具演进时旧任务不崩 | 改名改参后历史任务报错 | Spring AI 工具契约版本治理入门 |

四层是上下游关系：描述工程决定选择质量，参数校验兜住漏网非法值，契约版本保障演进安全，动态发现管理规模。参数校验替代不了描述工程——校验只能拒绝坏调用，不能让模型变对；反过来，描述写得再好，也要保留校验这道执行防线。

## 常见坑

### 1. 描述写实现，不写用途

"调用内部 CRM 接口"对模型毫无帮助，它不需要知道你的技术栈，需要知道"这个工具在业务上干什么"。**修正方式**：用业务语言重写，然后过一遍实习生测试。

### 2. 语义相近的工具没有"何时不使用"

"查订单"和"查退款"描述各写各的，模型只能猜。**修正方式**：在描述里写清分工，并直接指名替代工具；不确定分工的工具先合并或下线。

### 3. required 标错引发幻觉

把模型拿不到的值（用户 ID、内部单据号）标成必需参数，模型只好编。**修正方式**：模型确实能从对话中获得的才设必需；后端已知的参数从签名里删掉，代码注入。

### 4. 参数缺格式与单位说明

日期没说格式、金额没说单位、状态没给枚举，模型只能按最可能的猜。**修正方式**：参数描述带上格式示例，能用枚举不用字符串。

### 5. 实现改了，描述没改

工具加了新能力、换了行为，描述还是旧的，模型按过时契约做决策。**修正方式**：把描述纳入与代码同一次评审和提交，改工具必看描述；选择回归测试会帮你发现契约漂移。

### 6. 把工具说明堆进系统提示词

几十条"工具使用说明"写在系统提示里，而工具定义里只有一句干瘪描述——信息放错了位置：模型在工具列表附近做选择，说明却隔了很远，还拖累提示缓存。**修正方式**：工具的说明跟工具定义走（`@Tool` 的 description），系统提示词只保留跨工具的全局原则。

## 实践建议

1. 给每个工具过一遍实习生测试：不看代码、不懂业务的人，只凭名字、描述和参数说明能否用对。
2. 描述三要素缺一不可：做什么、什么时候用、什么时候不用（并指名替代工具）。
3. 参数描述带格式与单位，能用枚举不用自由文本，`required` 状态逐个核对。
4. 后端已知的参数从签名中移除，走注入；别让模型填它不可能知道的值。
5. 把线上误选案例沉淀成工具选择回归用例，修一次描述，加一条用例。
6. 工具数量先治理再打磨：不常用工具收进动态发现，核心工具控制在二十个以内并按领域命名分组。
7. 描述与实现同评审、同提交；每次工具行为变更，同步检查描述与选择用例。

## 总结

工具描述工程的本质，是把工具接口当成模型唯一能读到的契约来经营：模型看不见你的实现和意图，它的一切决策都建立在名字、描述和参数 Schema 上。工程上要守住四条边界：

- 描述写业务用途三要素，做得到"实习生测试"才算合格。
- 参数说明覆盖含义、格式、可选性与约束，`required` 标错就是幻觉的入口。
- 用枚举和结构约束杜绝非法状态，用选择回归测试守住行为不漂移。
- 数量先治理（收进动态发现），留下的核心工具再精心打磨。

模型选错工具时，先检查自己交付的那份"说明书"。这份契约写对了，换来的不只是准确率——整套 Agent 行为从此有了可以回归、可以沉淀的工程抓手。

## 参考资料

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [OpenAI：Function Calling 指南](https://developers.openai.com/api/docs/guides/function-calling)
- [Anthropic：Building Effective Agents](https://www.anthropic.com/engineering/building-effective-agents)
