---
title: AI Agent 代码组织入门：别把整个 Agent 写成一个 Service 类
description: 面向 Java 与 Spring Boot 开发者，讲清 Agent 项目的分包结构——工具、提示词、编排、治理横切、装配各住哪，以及为什么提示词应该是资源文件而不是字符串常量。
date: 2026-10-10
tags:
  - AI Agent
  - LLM
  - Architecture
  - Spring Boot
  - Spring AI
category: Agent 架构与编排
domain: agent-architecture
level: L1-入门
articleType: guide
---

# AI Agent 代码组织入门：别把整个 Agent 写成一个 Service 类

500 行的 `AgentService`：开头是三段拼接的提示词字符串，中间是五个工具方法，往下是 ReAct 循环和记忆读写，结尾夹着一段审批判断。改一句提示词要回归整个类；加一个工具要小心翼翼别碰坏循环；Code Review 没人能看完；测试根本无从下手。

这不是懒，是 Agent 代码的特殊性：它把**四种性质完全不同的代码**混在了一起——确定性的业务逻辑、概率性的模型调用、自然语言写的提示词、横切的治理规则（校验、降级、审批）。普通 Service 混的是同性质的业务代码，Agent 混的是四种，熵增速度完全不同。本文面向有 Java / Spring Boot 基础、Agent 代码开始膨胀的读者，讲清一套务实的分包结构与装配方式。先说结论：**这不是一套新机制，而是给本博客所有已讲过的机制安排"住址"。**

## 背景：四种代码，四种变更节奏

判断组织方式好不好，就看一件事：**变更频率不同的代码，有没有被放在一起**。Agent 项目里四类代码的变更节奏天差地别：

| 代码类型 | 变更频率 | 变更方式 | 测试方式 |
| --- | --- | --- | --- |
| 提示词 | 最高（措辞反复迭代） | 改资源文件，走版本评审 | 契约断言 + 评测 |
| 工具实现 | 中（业务逻辑演进） | 改代码，走常规开发 | 纯单元测试 |
| 编排逻辑 | 低（循环结构稳定后少动） | 改代码，需回归编排测试 | 假模型组件测试 |
| 治理规则 | 中低（策略调整） | 改配置或策略组件 | 单测 + 策略用例 |

四类节奏混在一个类里，任何一类变更都要触碰整个类。本博客《AI Agent 单元测试入门》把测试分成四层，前提就是代码按层组织——**包结构就是测试策略的物理基础**。

## 核心概念：五个包，五种职责

```
com.example.agent
├── tool/        工具实现：一工具一类，纯业务逻辑
├── prompt/      提示词：外置模板 + 加载器
├── agent/       Agent 定义与编排：AgentDefinition、循环、指派
├── governance/  治理横切：校验、降级、审批、预算
└── config/      装配：模型客户端、记忆后端、注册表
```

| 包 | 放什么 | 不放什么 | 依赖谁 |
| --- | --- | --- | --- |
| tool | 带 `@Tool` 的方法与所属业务服务 | 提示词、循环逻辑 | 只依赖业务领域 |
| prompt | Markdown 模板资源、加载器 | 业务逻辑 | 无 |
| agent | AgentDefinition、编排循环、指派 | 工具实现细节、具体策略 | tool、prompt、governance 的抽象 |
| governance | 计划校验、降级链、审批、预算闸门 | 具体编排流程 | 抽象接口 |
| config | ChatClient 装配、注册表、记忆后端 | 业务逻辑 | 全部（唯一的具体实现知晓者） |

五条组织规则，每条都对应本博客的一篇既有文章：

1. **工具包是普通 Java**：不知道模型存在，可纯单测（《AI Agent 单元测试入门》第一层的前提）。
2. **提示词是资源文件，不是字符串常量**：版本化、与代码同评审（《Spring AI Prompt 版本治理入门》的物理前提）。
3. **编排只依赖抽象**：Agent 定义是一等对象（《OpenAI Agents SDK 入门》的 `AgentDefinition`），指派与移交走注册表。
4. **治理横切独立成组件**：校验器、降级链、审批是可插拔的协作对象，不内联进主流程（计划校验、模型降级链等文章的组件都住这里）。
5. **config 是唯一知道具体实现的地方**：模型客户端只在装配处创建，路由、降级、观测才有统一的挂靠点。

依赖方向固定：`agent → tool/prompt/governance 抽象`，`config → 全部`。出现 `tool → agent` 的反向依赖，就是结构开始溃烂的信号。

## 适用场景与不适用场景

### 适用场景

- 多 Agent、多工具的项目：分包的收益随组件数增长。
- 团队协作：不同人改提示词、工具、编排互不阻塞。
- 已引入治理组件（校验、降级、审批、预算）的系统：这些横切能力必须有独立住址。
- 需要长期维护与频繁发布提示词的产品。

### 不适用场景

- 一次性验证想法的 Demo：六层分包没有收益，先付成本。一个类加一个提示词文件，够了。
- 单工具、单提示词的简单助手：分层是给"多"准备的，"一"不需要。
- 探索期的提示词实验：频繁推翻重来时，把结构固化反而拖慢实验；验证出方向后再归位。

## 工程落地：提示词外置与装配

### 提示词：资源文件 + 加载器

```java
package com.example.agent.prompt;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.Resource;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.nio.charset.StandardCharsets;

/**
 * 提示词模板加载器。
 *
 * <p>模板存放在 classpath 的 prompts 目录下，随代码走版本评审；
 * 核心协作对象是各编排组件。</p>
 */
@Component
public class PromptTemplates {

    private final String refundAnalystSystem;

    public PromptTemplates(
            @Value("classpath:prompts/refund-analyst-system.md") Resource refundAnalystSystem)
            throws IOException {
        this.refundAnalystSystem = refundAnalystSystem.getContentAsString(StandardCharsets.UTF_8);
    }

    /**
     * 退款分析 Agent 的系统指令。
     */
    public String refundAnalystSystem() {
        return refundAnalystSystem;
    }
}
```

对应的 `src/main/resources/prompts/refund-analyst-system.md` 就是普通的 Markdown 文件——它的 diff 可以被人读懂、被评审、被版本管理。提示词的灰度与回滚机制见《Spring AI Prompt 版本治理入门》，本层负责的只是"让它成为一个可管理的文件"。

### 装配：唯一知晓具体实现的地方

```java
package com.example.agent.config;

import com.example.agent.prompt.PromptTemplates;
import com.example.agent.definition.AgentDefinition;
import com.example.agent.tool.OrderQueryTool;
import com.example.agent.tool.RefundTool;
import org.springframework.ai.tool.ToolCallbacks;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.util.List;

/**
 * 退款分析 Agent 的装配配置。
 *
 * <p>唯一知晓具体实现组合的地方：提示词、工具、模型与版本在
 * 此聚合为一等 Agent 定义。核心协作对象是 AgentDefinitionRegistry。</p>
 */
@Configuration
public class RefundAgentAssembly {

    /**
     * 装配退款分析 Agent 定义。
     */
    @Bean
    public AgentDefinition refundAnalystAgent(PromptTemplates prompts,
                                              OrderQueryTool orderQueryTool,
                                              RefundTool refundTool) {
        return new AgentDefinition(
            "refund-analyst",
            // MAIN：提示词来自资源加载器，不出现任何硬编码字符串。
            prompts.refundAnalystSystem(),
            // MAIN：工具经装配转为回调列表，编排层只见抽象。
            List.of(ToolCallbacks.from(orderQueryTool, refundTool)),
            "agent-primary",
            "1.2.0");
    }
}
```

三个值得注意的工程细节：

- **提示词变更的 diff 是一句话，不是一个类**：评审者一眼看到"系统指令从 X 改为 Y"，而不是在 500 行代码里找改动。
- **工具的增删发生在装配处**：加一个工具 = 写一个工具类 + 在装配清单加一行，编排层与已有工具零改动——这正是《AI Agent 工具描述工程入门》的选择回归测试可以稳定运行的结构前提。
- **版本号挂在 Agent 定义上**：发布门禁与可复现运行（配置快照）需要的绑定关系，从这里自然产生。

## 与相关机制的区别：组织不是机制，是机制的门牌号

本博客的机制类文章回答"怎么建"，本文回答"建在哪"：

| 机制 | 它住在哪个包 | 本博客对应文章 |
| --- | --- | --- |
| 工具定义与描述 | tool | AI Agent 工具描述工程入门 |
| 提示词模板与版本 | prompt | Spring AI Prompt 版本治理入门 |
| AgentDefinition 与编排 | agent | OpenAI Agents SDK 入门 / AI Agent 主管编排入门 |
| 校验、降级、审批、预算 | governance | 计划校验 / 模型降级链 / 运行时预算治理 |
| 模型客户端与记忆后端 | config | Spring AI Advisor 入门 / 持久化会话记忆入门 |
| 四层测试 | 按被测包归位 | AI Agent 单元测试入门 |

组织方式本身不提供任何新能力；它决定的是这些能力在变更、评审、测试时**互不牵连**的程度。

## 常见坑

### 1. Demo 期过早分层

想法还没验证就先建六层包，每次实验都要穿过五层——结构从资产变成阻力。**修正方式**：以"第二次重写同一段逻辑"为信号再分层，之前的混乱是探索的合理成本。

### 2. 提示词硬编码在类里

字符串常量散落在各处，改措辞等于改代码等于走发版，且没人能对提示词做评审。**修正方式**：外置为资源文件，加载器统一读取，与代码同仓库同评审。

### 3. 工具方法内联在大类里

工具写在 Controller 或巨型 Service 里，无法独立测试，也无法被多个 Agent 复用。**修正方式**：一工具一类，依赖注入，保持"不知道模型存在"的纯粹性。

### 4. 治理逻辑内联在主流程

校验、审批的判断散落在循环代码中间，策略变更要动编排，无法单测。**修正方式**：治理独立成组件，编排只调用抽象。

### 5. 模型客户端多头创建

各处随手 `ChatClient.create(...)`，降级、路由、观测的统一挂靠点失效。**修正方式**：客户端只在 config 装配一次，全项目注入使用。

### 6. 包间循环依赖

tool 包引用了 agent 包的上下文类，governance 依赖了具体编排——依赖图开始成环，任何重构都牵一发动全身。**修正方式**：依赖方向固定（agent → tool/prompt，治理 → 抽象，config → 全部），构建期用 ArchUnit 之类的规则守护。

## 实践建议

1. 以"同一段逻辑第二次重写"为分层信号，避免过早抽象，也避免熵增失控。
2. 提示词一律外置为资源文件，文件即评审单元，与代码同仓库同流程。
3. 工具一工具一类，依赖注入装配，测试与复用都建立在"不知道模型"上。
4. Agent 定义聚合为一等对象，版本号、工具清单、模型标识一处可查。
5. 治理能力独立成包，编排通过抽象协作，策略变更不触碰主流程。
6. 用 ArchUnit 等工具把依赖方向写成测试，包结构靠自动化守护而不是靠自觉。
7. 每次加新能力前先问"它住哪个包"——答不上来说明结构缺了一个位置，先补位置再写代码。

## 总结

Agent 代码组织的本质，是承认四种代码有不同的变更节奏，并给它们各自安家：工具是纯 Java，提示词是资源文件，编排依赖抽象，治理独立成横切，装配收拢所有具体实现。工程上要守住四条边界：

- 变更节奏决定包结构：高频迭代的提示词与稳定的编排绝不同住。
- 提示词即资源：可评审、可版本、可回滚，从它成为一个文件开始。
- 依赖方向单向：agent 依赖工具与提示词，config 依赖一切，反向即警报。
- 结构服务测试：四层测试策略能落地的项目，包结构一定是对的。

守住这条边界，Agent 项目才能在提示词高频迭代、工具持续增加、治理不断加码的节奏里，保持每个变更都小而可控——结构不是代码的装饰，是变更速度的承重墙。

## 参考资料

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference：Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
