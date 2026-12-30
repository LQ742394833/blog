---
title: AI Agent 单元测试入门：把模型从测试里拿掉
description: 面向 Java 与 Spring Boot 开发者，讲清 Agent 代码的四层测试策略——工具纯单测、假模型测编排、提示词契约断言、真模型只留给评测与冒烟，以及为什么单测全绿不等于质量合格。
date: 2026-10-08
tags:
  - AI Agent
  - Testing
  - JUnit
  - Spring AI
  - Tool Calling
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L2-实战
articleType: practice
---

# AI Agent 单元测试入门：把模型从测试里拿掉

改了一行工具实现的空指针，跑一次回归测试：等三十秒模型响应、花一笔 Token、结果还和上次不一样——上周绿的用例今天红了。慢慢地没人再跑测试，CI 红绿随缘，代码质量回到"上线看运气"。

问题不在模型，在测试结构：**你把一个概率性的组件（模型）放进了要求确定性的测试（单元测试）里**。正确做法是把模型当依赖隔离掉——工具实现用纯单测、编排逻辑用假模型、提示词契约做结构断言，真实模型只在评测与冒烟层出现。本文面向有 Java / Spring Boot 基础、已经在写 Agent 代码但被"测试怎么写"卡住的读者，讲清这套分层策略。它和本博客已有的评测类文章分工明确：评测回答"输出质量好不好"，本文回答"代码行为对不对"。

## 背景：模型是依赖，测试就该隔离它

传统 Spring Boot 测试的分层早就回答过这个问题：测 Controller 时不真连数据库，用 Testcontainers 或 Mock；测 Service 时不真调下游，用假实现。模型的特殊性只是让"隔离"变得更必要：

- **慢**：一次模型调用数秒起步，单测套件本该秒级完成。
- **贵**：每次测试都在烧 Token，CI 全量回归的成本随用例数线性上涨。
- **不稳**：同一输入多次输出不同，断言时红时绿，团队很快学会无视测试结果。

分离的原则一句话：**代码的确定性用确定性测试验证，模型的概率性用评测体系验证**。后者本博客已有多篇（《Spring AI 评估测试入门》《AI Agent 轨迹评估入门》），本文补的是前者——被严重忽视的那一半。

## 核心概念：四层测试，各断各的

| 层 | 被测对象 | 模型参与 | 断言什么 | 频率 |
| --- | --- | --- | --- | --- |
| 一：工具单测 | 工具方法本身 | 不参与 | 输入输出、边界、异常 | 每次构建 |
| 二：编排测试 | 循环、指派、终止逻辑 | 假模型（脚本化响应） | 调了哪些工具、顺序、观察回填、何时终止 | 每次构建 |
| 三：契约测试 | 提示词组装 | 假模型（捕获请求） | 工具定义在、指令渲染对、上下文注入位置对 | 每次构建 |
| 四：评测与冒烟 | 端到端质量 | 真实模型 | 质量、轨迹、成本（评测文章的领域） | 定期/发布前 |

分层的判定标准：**这一层的失败，能不能定位到一段你的代码**。工具空指针失败能定位到工具类——该用纯单测；"模型答得不好"定位不到具体代码——那是评测的事，别写进单元测试。

### 假模型只测代码，不测模型

假模型（脚本化 ChatModel）的行为必须严格受限：**按脚本返回预置响应，并记录收到的请求**。它证明的是"给定模型返回 X，我的代码会做 Y"——这是你的逻辑；至于"模型实际会不会返回 X"，由评测层回答。越过这条线的假模型（比如模拟"聪明的"多轮应答）会让测试退化成回放表演。

## 适用场景与不适用场景

### 适用场景

- 工具实现、编排循环、指派逻辑、终止条件、参数组装——一切确定性代码。
- 提示词模板的渲染与组装：变量注入、上下文分段位置。
- 回归保护：改提示词、换工具实现后，行为有没有被改坏。

### 不适用场景

- 输出质量判断：相关性、语气、准确性——交给评测层（模型裁判、人工标注）。
- 提示词工程本身的效果验证：单测只能证明"提示词被正确组装"，不能证明"这样组装效果更好"。
- 非确定性输出的内容断言：写法见《AI Agent 非确定性断言入门》，属于评测层的工具。

## 工程落地：假模型与三层用例

### 脚本化假模型

```java
package com.llcode.blog.agent.testing;

import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.ai.chat.prompt.Prompt;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;

/**
 * 脚本化假模型。
 *
 * <p>按脚本顺序返回预置响应，并捕获收到的请求。只用于测试
 * 代码行为，不模拟模型的智能。核心协作对象是被测的编排组件。</p>
 */
public class ScriptedChatModel implements ChatModel {

    private final Deque<String> scriptedResponses = new ArrayDeque<>();
    private final List<String> capturedRequests = new ArrayList<>();

    /**
     * 预置一条响应，按调用顺序弹出。
     */
    public void willReturn(String response) {
        scriptedResponses.addLast(response);
    }

    /**
     * 查看编排层发来的请求，供契约断言使用。
     */
    public List<String> capturedRequests() {
        return List.copyOf(capturedRequests);
    }

    /**
     * 记录请求并返回脚本响应；脚本耗尽时立即失败，暴露超出预期的调用。
     */
    @Override
    public ChatResponse call(Prompt prompt) {
        // MAIN：捕获请求文本，供第三层契约断言使用。
        StringBuilder requestText = new StringBuilder();
        prompt.getInstructions().forEach(m -> requestText.append(m.getText()).append('\n'));
        capturedRequests.add(requestText.toString());

        String next = scriptedResponses.poll();
        if (next == null) {
            throw new IllegalStateException("假模型脚本已耗尽，编排层发起了超出预期的调用");
        }
        return new ChatResponse(List.of(new org.springframework.ai.chat.messages.AssistantMessage(next)));
    }
}
```

（构造 `ChatResponse` 的具体 API 形态以所用 Spring AI 版本为准；如需模拟工具调用响应，可用带 `ToolCall` 的助手消息构造，思路相同——脚本一条"请求调用工具 X"，观察编排层是否执行了 X 并回填了观察。）

### 第一层：工具实现的纯单测

```java
package com.llcode.blog.agent.testing;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * 退款工具的纯单元测试。
 *
 * <p>工具是普通 Java 方法，输入输出确定，测试不涉及任何模型。</p>
 */
class RefundToolTest {

    private final RefundTool tool = new RefundTool(new InMemoryRefundRepository());

    /**
     * 正常退款返回成功描述。
     */
    @Test
    void shouldCreateRefundForValidOrder() {
        String result = tool.createRefund("SO2026", "100.00");
        assertThat(result).contains("成功");
    }

    /**
     * 金额非法时显式拒绝。
     */
    @Test
    void shouldRejectNegativeAmount() {
        assertThatThrownBy(() -> tool.createRefund("SO2026", "-1.00"))
            .isInstanceOf(IllegalArgumentException.class);
    }
}
```

### 第二层：编排逻辑的组件测试

用假模型驱动一段确定性的编排逻辑（示例沿用《AI Agent ReAct 模式入门》的循环骨架），断言"模型返回行动 X 时，代码执行了工具 X 并把观察回填"：

```java
package com.llcode.blog.agent.testing;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * 编排循环的组件测试。
 *
 * <p>假模型依次脚本化返回"调用工具"与"结束"，断言代码的
 * 执行顺序、观察回填与终止行为。</p>
 */
class ReactLoopComponentTest {

    /**
     * 模型返回查询动作时，循环应执行对应工具并回填观察后继续。
     */
    @Test
    void shouldExecuteActionAndFeedObservationBack() {
        ScriptedChatModel model = new ScriptedChatModel();
        // 脚本一：模型决定查询订单；脚本二：模型宣布信息足够。
        model.willReturn("{\"thought\":\"需要查订单\",\"action\":\"QUERY_ORDER\",\"actionInput\":\"SO2026\"}");
        model.willReturn("{\"thought\":\"信息足够\",\"action\":\"FINISH\",\"answer\":\"订单存在\"}");

        RecordingTools tools = new RecordingTools(); // 记录工具被调用的探针实现
        ManualReactLoop loop = new ManualReactLoop(
            org.springframework.ai.chat.client.ChatClient.create(model), tools, tools);
        ReactResult result = loop.run("我的订单到哪了");

        assertThat(result.converged()).isTrue();
        // MAIN：断言的是代码行为——工具被调用、观察进入轨迹、循环正常收敛。
        assertThat(tools.invokedActions()).containsExactly("QUERY_ORDER");
        assertThat(result.transcript()).anyMatch(line -> line.startsWith("Observation:"));
    }
}
```

### 第三层：提示词契约测试

第三层用同一个假模型**捕获请求**，断言组装结果的结够而不逐字比对：

```java
package com.llcode.blog.agent.testing;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * 提示词组装的契约测试。
 *
 * <p>不断言提示词全文，只断言关键结构：指令存在、工具说明在位、
 * 用户输入落在预期位置。</p>
 */
class PromptContractTest {

    /**
     * 组装后的请求必须包含动作枚举说明与用户问题。
     */
    @Test
    void shouldAssemblePromptWithActionContract() {
        ScriptedChatModel model = new ScriptedChatModel();
        model.willReturn("{\"thought\":\"\",\"action\":\"FINISH\",\"answer\":\"ok\"}");

        ManualReactLoop loop = new ManualReactLoop(
            org.springframework.ai.chat.client.ChatClient.create(model),
            new RecordingTools(), new RecordingTools());
        loop.run("查订单");

        // MAIN：断言结构而非全文——改措辞不该让契约测试变红，丢掉关键段落才会。
        String request = model.capturedRequests().get(0);
        assertThat(request).contains("QUERY_ORDER");
        assertThat(request).contains("查订单");
        assertThat(request).contains("Thought");
    }
}
```

三个值得注意的工程细节：

- **脚本耗尽即失败**：假模型不静默返回空响应。编排层发起了脚本之外的调用，说明代码行为变了——这正是测试要抓的。
- **契约测试断言结构不逐字**：断言全文会让任何一次措辞优化弄红几十个用例，团队迟早把断言删掉；断言"关键段落存在"才能长期维护。
- **第四层不要省**：单测全绿只证明代码按设计执行，设计本身的输出质量要靠评测层兜底——两层是 AND 关系，不是替代关系。

## 与相关机制的区别：五种测试手段各管一段

| 手段 | 验证对象 | 模型参与 | 本博客对应文章 |
| --- | --- | --- | --- |
| 工具/编排单测（本文） | 确定性代码行为 | 隔离或脚本化 | 本文 |
| 非确定性断言 | 真实模型输出的测试写法 | 参与 | AI Agent 非确定性断言入门 |
| 评估测试 | 输出质量 | 参与（裁判） | Spring AI 评估测试入门 |
| 工具选择回归 | 描述驱动的选择行为 | 参与（轻量） | AI Agent 工具描述工程入门 |
| 集成测试 | 与数据库等基础设施的配合 | 隔离 | Spring AI + Testcontainers 向量检索集成测试入门 |

本文的分层是骨架，其余手段挂在对应层上：选择回归属于"层三与层四之间"的轻量真实调用，非确定性断言和评估测试属于层四。**先有分层，各手段才有明确的家。**

## 常见坑

### 1. 单元测试里调真实模型

慢、贵、不稳定三连，测试名存实亡。**修正方式**：模型是依赖，单测隔离它；真实调用只在评测与冒烟层。

### 2. 假模型过度模拟

为了让测试通过，把"模型会怎么答"精心编排进假模型——测试变成了自导自演回放器，代码错了只要剧本配合就照样绿。**修正方式**：假模型只回放"模型可能返回什么"，断言永远落在"我的代码做了什么"。

### 3. 单测全绿就当质量合格

确定性测试全绿，输出质量可能一塌糊涂——两层验证的是不同维度。**修正方式**：把"评测层有覆盖"作为发布门禁的一部分（结合《AI Agent 生产发布门禁入门》）。

### 4. 提示词断言逐字比对

改一个标点，几十个用例变红，维护者第一反应是删断言。**修正方式**：断言关键结构（指令段、工具说明、用户输入位置），不逐字比对。

### 5. 冒烟用例缺失或泛滥

一个冒烟用例都没有，真模型链路的断裂要到生产才发现；冒烟几十条，又退化成又贵又慢的第二套回归。**修正方式**：三五条覆盖核心链路的冒烟用例，发布前跑，平时不跑。

### 6. 测试数据夹带真实用户内容

从生产复制的真实对话进了测试代码仓库。**修正方式**：测试数据一律脱敏或合成，遵循《AI Agent 数据保留与删除入门》的同一套数据治理。

## 实践建议

1. 先分层再写测试：每个测试先归类到四层之一，说不清层归属的测试大概率既测不了代码也测不了质量。
2. 假模型实现保持极小：脚本响应 + 请求捕获，三十行以内；脚本耗尽即失败。
3. 工具实现坚决不碰模型，保持纯函数式的输入输出，单测自然好写。
4. 契约测试断言结构不逐字，提示词措辞迭代不再弄红测试。
5. 单测套件控制在秒级、每次构建全跑；真实模型用例只进评测与发布前阶段。
6. 改提示词、换模型、动工具后，先跑分层单测再跑评测，两层都绿才算改完。
7. 把测试分层画进团队文档，新成员写测试前先对号入座。

## 总结

Agent 测试的本质，是把概率性的模型从确定性测试中隔离出去，让每层测试断言自己能负责的东西：工具单测断言方法行为，编排测试断言循环逻辑，契约测试断言组装结构，评测层回答质量，冒烟层守住链路。工程上要守住四条边界：

- 单测不调真模型：慢、贵、不稳，且定位不到代码。
- 假模型只测代码：脚本化响应加请求捕获，不模拟智能。
- 契约断结构不逐字：措辞迭代与回归保护可以兼得。
- 单测与评测是 AND：单测全绿不等于质量合格，评测达标不等于代码正确。

守住这条边界，CI 的红绿才重新变得有意义——红灯意味着你的代码坏了，而不是模型今天心情不好。

## 参考资料

- [JUnit 5 官方文档](https://docs.junit.org/5.13/user-guide/)
- [Spring AI Reference：Chat Model API](https://docs.spring.io/spring-ai/reference/api/chatmodel.html)
- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
