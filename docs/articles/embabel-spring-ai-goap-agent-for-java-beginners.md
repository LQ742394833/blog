---
title: Embabel + Spring AI 入门：Spring 之父打造的 Java Agent 框架，用 GOAP 目标规划告别“全靠大模型瞎猜”
description: 面向有 Java 与 Spring Boot 基础的开发者，讲清 Spring 之父 Rod Johnson 发起的 Embabel Agent 框架为何在 Spring AI 之上引入 GOAP 目标规划、强类型领域建模与 JSR-380 校验，并给出从 Maven 接入、@Agent/@Action/@AchievesGoal 编排到 FakeOperationContext 单测的完整落地示例。
date: 2026-12-16
tags:
  - Embabel
  - Spring AI
  - AI Agent
  - GOAP
  - Spring Boot
  - Java
category: Agent 架构与编排
domain: agent-architecture
level: L2-实战
articleType: practice
---

# Embabel + Spring AI 入门：Spring 之父打造的 Java Agent 框架，用 GOAP 目标规划告别“全靠大模型瞎猜”

很多 Java 工程师刚学完 Spring AI 的 `ChatClient` 和 `@Tool`，兴冲冲地写了一个多步骤 AI Agent，很快就会遇到一个经典困境：

- 如果完全走 **ReAct / Tool Calling 自由循环**，下一步调哪个工具、什么时候结束，全靠大模型临场“猜”。线上同一类工单请求，模型今天先查客户等级再查订单，明天可能漏掉风控校验就直接给出处理结论，排查起来像开盲盒；
- 如果改用 **手写状态机 / 有向图（如 LangGraph4j）**，流程确实可控了，但每多一个新业务节点，就要手动改一堆节点连线与条件边，业务一复杂，流程图会迅速变成难以维护的“面条连线”。

有没有一种更符合 Java / Spring 工程师直觉的折中方案：**既保留 Spring AI 的模型与工具抽象，又不用自己手写所有连线，更不把核心执行路径交给大模型自由发挥？**

这就是 **Embabel**（`embabel/embabel-agent`）想要回答的问题。它由 **Spring Framework 创始人 Rod Johnson** 发起，直接构建在 **Spring Boot** 与 **Spring AI** 之上，把游戏 AI 领域经典的 **GOAP（Goal-Oriented Action Planning，面向目标的行动规划）** 引入企业级 JVM 开发：开发者只负责用强类型 Java `record` 定义输入输出，用 `@Action` 写清“每一块积木能做什么”，再用 `@AchievesGoal` 声明“终点是什么”；至于中间怎么拼出一条最优路径、遇到新数据后如何动态重规划，全部交给框架里的**确定性规划器（Non-LLM Planner）**自动推演。

> **版本与边界说明**：本文依据截至 **2026 年 12 月** 可核对的 Embabel 官方文档（`docs.embabel.com`）、GitHub 主仓库 `embabel/embabel-agent` 及 Maven Central 公开版本编写。`com.embabel.agent` 截至 2026 年下半年已发布 `1.0.x` GA 里程碑并演进至 `1.5.x`（如 `1.5.4`），运行基线要求 **Java 21+** 并依托 Spring Boot 与 Spring AI 生态。由于框架仍在快速迭代，具体依赖 BOM 与 Spring Boot / Spring AI 小版本对应关系请以你项目接入时官方 Release Notes 为准；文中 `SupportTicketTriageAgent`、`TicketTriageController` 等业务类为教学示例。

---

## 一、背景与问题：为什么“Spring AI + 自由循环”在企业业务里容易失控？

Rod Johnson 曾用一个非常贴切的比喻解释 **Spring AI** 与 **Embabel** 的关系：

> **如果把 Spring AI 比作底层的 Servlet API，那么 Embabel 就像是构建在其上的 Spring MVC。**

这句话点出了企业级 Java AI 开发正在发生的分层演进：

1. **Spring AI 解决的是“基础设施接入”**：怎么统一调用 OpenAI、Anthropic、Ollama、PGvector、MCP 与 `@Tool`，就像 Servlet API 解决请求与响应抽象一样；
2. **业务系统真正缺的是“应用层编排范式”**：当一个智能体需要经历“解析工单 -> 查询客户等级 -> 结合 SLA 规则评估风险 -> 生成处置方案 -> 人工/系统复核”时，纯靠写进 System Prompt 的“第一步……第二步……”非常脆弱。

我们先看当前 Java 生态中四种主流 Agent 编排方式的核心差异：

| 对比维度 | Spring AI 原生 `ChatClient + @Tool` | 传统手写状态机 / LangGraph4j | Spring AI `TaskTool`（Subagent） | Embabel（`GOAP` + 领域建模） |
| --- | --- | --- | --- | --- |
| **执行路径由谁决定** | 大模型每一步临场决定 | 开发者提前写死节点与条件边 | 主模型按任务类型委派子代理 | **确定性非 LLM 规划器**根据类型依赖推演 |
| **数据流转形态** | 主要是自然语言消息历史 | 显式共享 `State` Map / 对象 | 主子上下文之间传递文本指令与摘要 | **强类型 Java Domain Object / Record** |
| **流程变更成本** | 改 Prompt 容易牵一发而动全身 | 新增动作需手动重连多条边 | 需调整主代理 Prompt 与子代理描述 | 新增 `@Action` 积木即可，规划器自动接管编排 |
| **可解释性与单测** | 难预测路径，单测常依赖回放 | 路径清晰，需测完整状态图 | 适合隔离探索过程 | **规划路径可审计**，支持 `FakeOperationContext` 单测 |
| **模型成本分层** | 通常全程绑定同一 `ChatClient` | 需在各节点手动注入不同客户端 | 按子代理维度切换模型 | 按 `@Action` 粒度通过 `LlmOptions` 混用强弱模型 |

如果你的痛点正是“**大模型在多步业务里容易漏步、跳步，而手写状态图又太啰嗦**”，那么 Embabel 的思路会让你眼前一亮。

---

## 二、核心概念：用 Java 工程视角看懂 Embabel 与 GOAP

很多 Java 同学第一次听到 **GOAP（Goal-Oriented Action Planning）** 会觉得很高深，其实把它翻译成后端开发语言，核心逻辑非常朴素，甚至有点像 **“基于方法签名自动装配执行链的 Spring 容器”**。

### 1. 什么是 GOAP？四个核心角色一次讲透

GOAP 最早流行于游戏 AI（例如《F.E.A.R.》等游戏中 NPC 的战术决策）：你不用写死“先开门 -> 再翻窗 -> 再射击”，而是告诉 NPC 每个动作的前置条件、产出的状态变化以及代价（`cost`），再告诉它最终目标，NPC 会在当前世界状态下自动算出一条总代价最低的行动序列。

映射回 Embabel 的 Java 世界里，只有四个核心概念：

1. **黑板 / 世界状态（Blackboard / World State）**：一次任务运行过程中已经收集到的**领域对象集合**。例如刚开始只有用户发来的一段 `UserInput`；执行完第一步后，黑板上多了一个 `ParsedTicket`；查完数据库后，黑板上又多了一个 `CustomerProfile`。
2. **行动积木（`@Action`）**：Agent 类中的一个普通 Java 方法。它的**方法参数**就是前置条件（黑板上必须先有什么类型），它的**返回值**就是后置产出（执行完会往黑板上放什么新类型）。
3. **目标终点（`@AchievesGoal`）**：贴在某个终点 `@Action` 上的注解，告诉规划器“只要把这个动作成功跑完、产出对应结果，整次任务就算达成目标”。
4. **规划器与动态重规划（Planner & Re-planning）**：**不需要调大模型**的确定性规划算法。每次开始前，它会从 `@AchievesGoal` 倒推当前黑板缺少哪些类型，自动算出成本最低的 `@Action` 调用链；**而且每执行完一个动作，都会根据最新黑板重新规划下一步**。

### 2. 一张图看懂 Embabel 的类型驱动规划链路

```text
外部调用：AgentInvocation.create(agentPlatform, TriagePlan.class).invoke(new UserInput("..."))
   │
   ▼
[黑板初始状态] = { UserInput }
   │
   ▼
[GOAP 确定性规划器（非 LLM）]
   │ 目标需要产出 TriagePlan（来自 @AchievesGoal）
   │ 检查各 @Action 的入参/出参依赖关系与 cost：
   │   Action 1: parseTicket(UserInput)             ──▶ 产出 ParsedTicket      (调轻量 LLM + JSR-380 校验)
   │   Action 2: loadCustomer(ParsedTicket)         ──▶ 产出 CustomerProfile   (纯 Java 查库，零 LLM 成本！)
   │   Action 3: buildTriagePlan(ParsedTicket,
   │                             CustomerProfile)   ──▶ 产出 TriagePlan        (@AchievesGoal 终点)
   │
   ▼
[逐步执行 + 每步后 Re-plan]
   ├─ Step 1 产出 ParsedTicket   ──▶ 黑板 = { UserInput, ParsedTicket }
   ├─ Step 2 产出 CustomerProfile──▶ 黑板 = { UserInput, ParsedTicket, CustomerProfile }
   └─ Step 3 产出 TriagePlan     ──▶ 命中 @AchievesGoal，流程结束并强类型返回 TriagePlan
```

这里有三个对初学者极其反直觉、但也最值钱的设计：

- **不是每一步都要花钱调大模型**：在上面的链路中，`Action 2` 可以是纯正的 Spring Data JPA / MyBatis / RestClient 调用。只要入参和出参都是清晰的 Java 类型，规划器会把确定性业务代码和大模型调用无缝编排在同一条流水线上；
- **类型本身就是契约**：`@Action` 方法之间不靠模糊的自然语言传话，而是传递 `ParsedTicket`、`CustomerProfile` 这样的 Java `record`；
- **`cost` 与 `value` 让规划有倾向性**：在 Embabel 的 GOAP 模型里，动作支持声明代价（`cost`，范围 `0` 到 `1`）与价值（`value`，范围 `0` 到 `1`）。如果有两条路径都能凑齐目标所需的前置对象，规划器会优先走总 `cost` 更低的那条路径（比如优先走本地规则库/缓存，而不是直接调高成本的深度推理动作）。

### 3. Embabel 的五个核心组件速览

| 核心 API / 注解 | 所属包路径 | 一句话理解 |
| --- | --- | --- |
| **`@Agent`** | `com.embabel.agent.api.annotation.Agent` | 声明一个受 Spring 管理的 Agent 组件，包含 `description` 等元数据供平台发现与调度 |
| **`@Action`** | `com.embabel.agent.api.annotation.Action` | 把方法标记为可执行动作；规划器通过方法参数与返回值自动推导前后置条件 |
| **`@AchievesGoal`** | `com.embabel.agent.api.annotation.AchievesGoal` | 标记某个 `@Action` 为目标终点；可附带自然语言 `description` 供平台做意图匹配 |
| **`OperationContext`** | `com.embabel.agent.api.common.OperationContext` | 注入到 `@Action` 方法中的运行时上下文，通过 `.ai()` 或 `.promptRunner()` 发起类型安全的 LLM 调用 |
| **`AgentPlatform` / `AgentInvocation`** | `com.embabel.agent.core.AgentPlatform` / `com.embabel.agent.api.invocation.AgentInvocation` | 在 Controller、Service 或命令行中以强类型方式触发 Agent 运行的核心入口 |

---

## 三、适用场景与不适用场景（工程边界）

再好的框架也不是银弹。在决定把 Embabel 引入现有 Spring Boot 项目前，先看清它的边界：

### 适用场景

1. **有明确阶段产物的企业多步流程**：例如工单分诊、合同预审、投研报告生成、变更风险评估。每一步都能抽象成清晰的 Java 领域对象（输入什么、产出什么），且希望核心推进路线由代码与规划器把关，而不是让大模型临场乱跳步骤。
2. **混合编排“确定性 Java 逻辑 + AI 推理”**：流程中既要调内部订单库、规则引擎、权限校验，又穿插 2~3 次信息抽取、摘要或决策生成。
3. **同一条流程里需要跨模型降本**：提取字段用快速便宜的轻量模型（或本地 Ollama 模型），最终生成高风险处置建议时切换到强模型，避免全程一把梭用最贵模型。
4. **重视测试覆盖率与类型安全**：希望用 JSR-380 Bean Validation 兜住结构化输出格式，并用 `FakeOperationContext` 在 CI 里跑无网络单元测试。

### 不适用场景

1. **简单的单轮问答、流式对话客服**：如果只需要把用户问题 + 几段 RAG 知识拼起来流式吐给前端，直接用 Spring AI 的 `ChatClient` + `QuestionAnswerAdvisor` 更轻更快，完全没必要引入 GOAP 规划层。
2. **完全开放式的自由探索任务**：例如“自己去代码仓库里东翻西找 20 轮排查未知 Bug”，这类没有固定中间领域模型的探索型任务，更适合我们在上一篇介绍的 [Spring AI Subagent 与 TaskTool 编排](/articles/spring-ai-subagent-task-tool-for-java-beginners) 或 Agent Skills。
3. **追求极致低延迟、单次调用必须毫秒级返回**：多步 Action 规划和 Bean Validation 重试会带来额外编排与多次 LLM RTT 开销。

---

## 四、工程落地思路：用“类型积木”搭一个工单分诊助手

我们以企业后台非常真实的场景为例：**智能工单分诊与处置建议助手（`SupportTicketTriageAgent`）**。

假设客服或运维平台收到一条用户反馈文本（`UserInput`），后端需要输出一份可直接进入工单系统的结构化分诊单 `TriagePlan`，中间必须完成三件事：

1. **结构化拆解（Action 1）**：从自然语言投诉里提取客户编号、问题分类、紧急程度线索，得到 `ParsedTicket`（同时用 `@NotBlank`、`@Pattern` 做参数合法性校验，防止大模型吐出空单号或瞎编枚举值）；
2. **查询真实业务上下文（Action 2）**：拿着 `ParsedTicket` 里的客户编号，**纯 Java 查本地数据库或微服务**，拿到真实的客户等级（如 `VIP` / `STANDARD`）与当前 SLA 承诺时效，封装成 `CustomerProfile`——**这一步不经过大模型，既省钱又杜绝模型幻觉**；
3. **生成最终分诊方案（Action 3，标记 `@AchievesGoal`）**：结合 `ParsedTicket` 与 `CustomerProfile`，调用大模型生成最终的 `TriagePlan`（包含路由队列、响应 SLA 和初版回复话术）。

你看，整段设计里**我们一行状态机连线都没写**，只做了领域建模和三个单一职责的方法，GOAP 规划器会自动识别出 `UserInput -> ParsedTicket -> CustomerProfile -> TriagePlan` 的唯一可行且成本最优的执行链。

---

## 五、代码与配置示例（Java 21 + Spring Boot + Embabel）

下面给出可直接放进 Spring Boot 工程的完整骨架代码（包名与业务表结构可根据自己项目微调）。

### 1. Maven 依赖配置（`pom.xml`）

Embabel 稳定版本已直接发布在 **Maven Central**，无需额外配置私有仓库。引入核心 Starter、对应模型厂商 Starter（底层基于 Spring AI）以及单元测试工具包即可：

```xml
<properties>
    <java.version>21</java.version>
    <!-- 截至 2026 年 12 月 Maven Central 最新稳定线之一，接入时请核对最新官方版本 -->
    <embabel-agent.version>1.5.4</embabel-agent.version>
</properties>

<dependencies>
    <!-- Spring Boot Web（若通过 REST API 暴露 Agent） -->
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>

    <!-- JSR-380 Bean Validation（配合 Embabel createObject 自动校验模型结构化输出） -->
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-validation</artifactId>
    </dependency>

    <!-- Embabel 核心 Starter（构建于 Spring AI 之上） -->
    <dependency>
        <groupId>com.embabel.agent</groupId>
        <artifactId>embabel-agent-starter</artifactId>
        <version>${embabel-agent.version}</version>
    </dependency>

    <!-- 模型接入 Starter：按需选择 OpenAI / Anthropic / Ollama 等 -->
    <dependency>
        <groupId>com.embabel.agent</groupId>
        <artifactId>embabel-agent-starter-openai</artifactId>
        <version>${embabel-agent.version}</version>
    </dependency>

    <!-- Embabel 单元测试支持（提供 FakeOperationContext） -->
    <dependency>
        <groupId>com.embabel.agent</groupId>
        <artifactId>embabel-agent-test-support</artifactId>
        <version>${embabel-agent.version}</version>
        <scope>test</scope>
    </dependency>
</dependencies>
```

> **提示**：如果你只是想在本地命令行快速体验交互式对话，也可以把 `embabel-agent-starter` 换成 `embabel-agent-starter-shell`，启动后即可直接在终端输入命令触发 Agent；在生产 Web 服务里则推荐使用 `embabel-agent-starter` 配合 `spring-boot-starter-web`。

### 2. 配置文件（`application.yml`）

在 `application.yml` 中配置默认模型与鉴权密钥（切勿把真实 API Key 硬编码提交到 Git 仓库）：

```yaml
spring:
  application:
    name: support-triage-agent
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}

embabel:
  models:
    # 指定默认的对话模型名称；若使用 Ollama 本地模型，可切换对应 starter 并填本地模型名
    default-llm: gpt-4o-mini
```

### 3. 定义强类型领域模型（Java `record` + Bean Validation）

在 Embabel 里，**领域模型设计就是流程设计**。尽量把业务约束直接写进 JSR-380 校验注解里——`createObject` 在反序列化大模型返回结果后会自动执行校验，若不符合约束（例如字段为空或超出范围），框架会带着错误信息自动让模型修正重试：

```java
package com.llcoding.agent.triage.model;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

/**
 * 工单解析结果：由用户输入文本抽取出的结构化工单要素。
 */
public record ParsedTicket(
        @NotBlank(message = "客户编号不能为空，未知时请填写 UNKNOWN")
        String customerId,

        @NotBlank(message = "问题分类不能为空")
        @Pattern(regexp = "BILLING|TECH_INCIDENT|ACCOUNT_ACCESS|OTHER",
                message = "分类必须是 BILLING、TECH_INCIDENT、ACCOUNT_ACCESS 或 OTHER")
        String category,

        @NotBlank(message = "问题摘要不能为空")
        @Size(max = 200, message = "问题摘要长度不能超过 200 字符")
        String summary
) {
}
```

```java
package com.llcoding.agent.triage.model;

/**
 * 客户档案与 SLA 承诺：由本地业务系统确定性查询得到，不经大模型生成。
 */
public record CustomerProfile(
        String customerId,
        String tier,
        int slaResponseMinutes
) {
}
```

```java
package com.llcoding.agent.triage.model;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;

/**
 * 最终分诊结果：对应 @AchievesGoal 的输出契约。
 */
public record TriagePlan(
        @NotBlank(message = "分派队列不能为空")
        String targetQueue,

        @Pattern(regexp = "P1|P2|P3", message = "优先级必须是 P1、P2 或 P3")
        String priority,

        @NotBlank(message = "处置建议不能为空")
        String actionAdvice,

        @NotBlank(message = "面向客户的初版回复不能为空")
        String draftReply
) {
}
```

### 4. 编写 `@Agent`、`@Action` 与 `@AchievesGoal`

把底层客户档案查询服务注入到 Agent 中（就像写普通的 Spring `@Service` 一样），再通过三个 `@Action` 把人工智能与确定性代码拼成完整链路：

```java
package com.llcoding.agent.triage;

import com.embabel.agent.api.annotation.AchievesGoal;
import com.embabel.agent.api.annotation.Action;
import com.embabel.agent.api.annotation.Agent;
import com.embabel.agent.api.common.OperationContext;
import com.embabel.agent.domain.io.UserInput;
import com.embabel.common.ai.model.LlmOptions;
import com.llcoding.agent.triage.model.CustomerProfile;
import com.llcoding.agent.triage.model.ParsedTicket;
import com.llcoding.agent.triage.model.TriagePlan;
import com.llcoding.agent.triage.service.CustomerDirectoryService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * 智能工单分诊 Agent。
 * 演示 Embabel 如何通过 GOAP 规划器把“AI 抽取 -> 确定性查库 -> AI 决策”串成可控链路。
 */
@Agent(description = "分析用户工单反馈，结合真实客户 SLA 等级生成分诊队列与回复建议")
public class SupportTicketTriageAgent {

    private static final Logger log = LoggerFactory.getLogger(SupportTicketTriageAgent.class);

    private final CustomerDirectoryService customerDirectoryService;

    public SupportTicketTriageAgent(CustomerDirectoryService customerDirectoryService) {
        this.customerDirectoryService = customerDirectoryService;
    }

    /**
     * 动作 1：将非结构化用户输入解析为受 Bean Validation 约束的 ParsedTicket。
     * 前置条件：黑板中存在 UserInput；后置产出：ParsedTicket。
     */
    @Action(cost = 0.2)
    public ParsedTicket parseTicket(UserInput userInput, OperationContext context) {
        log.info("开始解析工单输入，字符长度={}", userInput.getContent().length());

        // 信息抽取属于结构化映射任务，调低 temperature 提升稳定性
        return context.ai()
                .withLlm(LlmOptions.withDefaultLlm().withTemperature(0.1))
                .createObject("""
                        请从以下用户反馈中提取结构化工单信息。
                        注意：
                        1. 如果消息中未明确提到客户编号，customerId 请返回 UNKNOWN；
                        2. category 只能从 BILLING、TECH_INCIDENT、ACCOUNT_ACCESS、OTHER 中选择；
                        3. summary 用简明中文概括核心故障或诉求。

                        用户原始反馈：
                        %s
                        """.formatted(userInput.getContent()), ParsedTicket.class);
    }

    /**
     * 动作 2：根据解析出的客户编号查询真实 SLA 档案（纯 Java 确定性逻辑，零 Token 消耗）。
     * 前置条件：ParsedTicket；后置产出：CustomerProfile。
     */
    @Action(cost = 0.05)
    public CustomerProfile loadCustomerProfile(ParsedTicket ticket) {
        log.info("查询客户真实档案，customerId={}", ticket.customerId());
        return customerDirectoryService.findProfileOrGuest(ticket.customerId());
    }

    /**
     * 动作 3（终点目标）：综合工单内容与真实 SLA 等级，产出最终分诊方案。
     * 前置条件：ParsedTicket 与 CustomerProfile 均已就绪。
     */
    @Action(cost = 0.4, value = 1.0)
    @AchievesGoal(description = "根据工单解析结果和客户真实 SLA 档案，生成最终分诊与回复方案")
    public TriagePlan buildTriagePlan(ParsedTicket ticket,
                                      CustomerProfile profile,
                                      OperationContext context) {
        log.info("生成最终分诊方案，category={}, customerTier={}", ticket.category(), profile.tier());

        return context.ai()
                .withDefaultLlm()
                .createObject("""
                        你是一位企业级技术支持分诊主管，请结合以下真实信息输出工单分诊方案：
                        - 客户编号：%s
                        - 客户等级：%s（SLA 响应要求：%d 分钟内）
                        - 问题分类：%s
                        - 问题摘要：%s

                        分诊规则：
                        1. VIP 客户且属于 TECH_INCIDENT，优先级必须设为 P1；
                        2. 账单或账号权限类问题，优先分派至对应专业组，不要全丢给通用客服；
                        3. draftReply 需礼貌、克制，且不要承诺 SLA 之外的具体修复时间。
                        """.formatted(
                        profile.customerId(),
                        profile.tier(),
                        profile.slaResponseMinutes(),
                        ticket.category(),
                        ticket.summary()
                ), TriagePlan.class);
    }
}
```

> **代码细节提醒**：
> - 请勿把 `CustomerDirectoryService` 查库逻辑伪装成 `@Tool` 交给模型碰运气调用——直接写成一个输入 `ParsedTicket`、输出 `CustomerProfile` 的确定性 `@Action`，规划器会**百分之百强制执行**，比写“请务必先调用客户查询工具”的 Prompt 可靠得多。
> - `LlmOptions` 还支持按具体模型名或模型选择条件配置不同级别的模型（例如抽取步骤用轻量小模型，决策步骤用强模型）。

### 5. 在 Spring Boot Controller 中触发执行

在 Web 接口层注入 `AgentPlatform`，通过 `AgentInvocation` 以强类型方式调用并直接拿到 `TriagePlan`：

```java
package com.llcoding.agent.triage.web;

import com.embabel.agent.api.invocation.AgentInvocation;
import com.embabel.agent.core.AgentPlatform;
import com.embabel.agent.domain.io.UserInput;
import com.llcoding.agent.triage.model.TriagePlan;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 工单分诊 HTTP 接口入口。
 */
@RestController
@RequestMapping("/api/triage")
public class TicketTriageController {

    private final AgentInvocation<TriagePlan> triageInvocation;

    public TicketTriageController(AgentPlatform agentPlatform) {
        // 构造面向 TriagePlan 目标类型的强类型调用器
        this.triageInvocation = AgentInvocation.builder(agentPlatform)
                .build(TriagePlan.class);
    }

    /**
     * 接收工单文本并返回结构化分诊结果。
     */
    @PostMapping
    public TriagePlan triage(@RequestBody TriageRequest request) {
        return triageInvocation.invoke(new UserInput(request.message()));
    }

    /**
     * 请求入参，结合数据库或接口契约限制输入长度。
     */
    public record TriageRequest(
            @NotBlank(message = "工单内容不能为空")
            @Size(max = 2000, message = "工单内容长度不能超过 2000 字符")
            String message
    ) {
    }
}
```

### 6. 用 `FakeOperationContext` 编写零 LLM 成本的单元测试

传统 AI 代码最难测的地方在于“一跑单测就要花真实 Token，而且结果随机”。Embabel 官方提供了 `FakeOperationContext`，能让你像 Mock `RestTemplate` 一样在本地毫秒级跑完 `@Action` 逻辑与 Prompt 断言：

```java
package com.llcoding.agent.triage;

import com.embabel.agent.domain.io.UserInput;
import com.embabel.agent.test.unit.FakeOperationContext;
import com.llcoding.agent.triage.model.CustomerProfile;
import com.llcoding.agent.triage.model.ParsedTicket;
import com.llcoding.agent.triage.model.TriagePlan;
import com.llcoding.agent.triage.service.CustomerDirectoryService;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * SupportTicketTriageAgent 单元测试：无需真实大模型 API Key 即可验证 Prompt 组装与领域流转。
 */
class SupportTicketTriageAgentTest {

    @Test
    void shouldBuildTriagePlanWithVipSlaContext() {
        CustomerDirectoryService directoryService = mock(CustomerDirectoryService.class);
        when(directoryService.findProfileOrGuest("CUST-9527"))
                .thenReturn(new CustomerProfile("CUST-9527", "VIP", 15));

        SupportTicketTriageAgent agent = new SupportTicketTriageAgent(directoryService);

        // 1. 测试工单解析动作（使用 FakeOperationContext 预设模型结构化返回）
        FakeOperationContext parseContext = FakeOperationContext.create();
        ParsedTicket expectedTicket = new ParsedTicket(
                "CUST-9527",
                "TECH_INCIDENT",
                "生产环境支付回调连续超时"
        );
        parseContext.expectResponse(expectedTicket);

        ParsedTicket actualTicket = agent.parseTicket(
                new UserInput("我是客户 CUST-9527，刚才支付回调一直超时！"),
                parseContext
        );
        assertThat(actualTicket.customerId()).isEqualTo("CUST-9527");

        // 2. 测试确定性查库动作（纯 Java 调用）
        CustomerProfile profile = agent.loadCustomerProfile(actualTicket);
        assertThat(profile.tier()).isEqualTo("VIP");

        // 3. 测试终点动作并校验传给模型的 Prompt 是否包含真实 SLA 信息
        FakeOperationContext planContext = FakeOperationContext.create();
        TriagePlan expectedPlan = new TriagePlan(
                "SRE-PAYMENT-ONCALL",
                "P1",
                "立即检查支付网关回调线程池与上游证书",
                "您好，已收到您的紧急反馈，我们已按 VIP 15 分钟 SLA 优先派单处理。"
        );
        planContext.expectResponse(expectedPlan);

        TriagePlan actualPlan = agent.buildTriagePlan(actualTicket, profile, planContext);
        assertThat(actualPlan.priority()).isEqualTo("P1");
        assertThat(planContext.getLlmInvocations().get(0).getPrompt())
                .contains("VIP")
                .contains("15 分钟");
    }
}
```

---

## 六、常见坑与避坑清单

1. **坑 1：把 `@Agent` 当成有状态对象，往类成员变量里塞当前请求数据**
   - **现象**：并发请求一上来，A 用户的工单信息串到了 B 用户的分诊结果里。
   - **做法**：`@Agent` 本质上是 Spring 单例 Bean，严禁在成员变量里保存任何请求级状态。所有中间状态都必须通过 `@Action` 的参数和返回值在本次执行的黑板（World State）里传递。
2. **坑 2：所有 `@Action` 的入参和出参都用 `String` 裸奔**
   - **现象**：规划器只靠 Java 类型来区分“前置条件是否满足”。如果两个动作都返回 `String`，不仅会丧失编译期类型安全，还会让依赖图变得含糊甚至互相覆盖。
   - **做法**：为每个业务阶段建立语义清晰的 `record`（如 `ParsedTicket`、`CustomerProfile`、`RiskReport`），不要偷懒复用宽泛的 `String` 或 `Map<String, Object>`。
3. **坑 3：把确定性业务查询也塞进 Prompt 让模型用工具调**
   - **现象**：明明已经拿到了 `customerId`，却还要靠模型决策要不要调 `queryCustomerTool`，结果偶发漏调、多花一轮 LLM RTT，甚至把参数传错。
   - **做法**：凡是“只要有上游产出 A，就必须查出业务对象 B”的确定性步骤，直接写成纯 Java 的 `@Action` 方法，交给 GOAP 规划器强制衔接。
4. **坑 4：`createObject` 的目标类缺少 JSR-380 校验与清晰字段描述**
   - **现象**：模型虽然返回了合法 JSON，但字段是空字符串、枚举拼写错，到了下游业务代码直接抛 `IllegalArgumentException` 或静默写脏库。
   - **做法**：在 `record` 上合理加上 `@NotBlank`、`@Pattern`、`@Size` 与明确的错误 `message`，让校验规则既保护业务底线，又能在校验失败重试时精准提示模型纠偏。
5. **坑 5：在 `@Action` 之间制造循环类型依赖或漏写终点 `@AchievesGoal`**
   - **现象**：启动或规划时发现规划器找不到通往目标的有效路径，或者多个动作相互依赖导致规划失败。
   - **做法**：让领域类型尽量保持单向有向无环（如 `UserInput -> ParsedTicket -> TriagePlan`）；若确实需要对同一对象做“审查与返修”，建议区分 `DraftPlan` 与 `ReviewedPlan` 两种类型，避免自己依赖自己。
6. **坑 6：忽视 HTTP 请求超时与高并发阻塞**
   - **现象**：一个复杂 Agent 包含 2~3 次串行 LLM 调用和外部接口查询，直接放在默认 Tomcat 同步短超时接口里很容易触发网关 504。
   - **做法**：评估多步 `@Action` 的累计耗时；超长任务（如生成整份长报告）建议转异步任务队列或结合 SSE 进度推送，不要阻塞常规短平快接口。

---

## 七、实践建议：Java 团队接入 Embabel 的渐进式路线

1. **先保留 Spring AI 作为底座，不要推翻重来**：Embabel 本身就跑在 Spring Boot 与 Spring AI 之上，现有的 VectorStore、Ollama / OpenAI 配置和 MCP 接入都可以平滑复用。
2. **先画领域对象流转图，再写 Prompt**：写代码前先在白板上写出 `输入 Record -> 中间 Record -> 目标 Record`，把每个业务阶段的边界敲定；只要类型链条清晰，`@Action` 代码写起来会极其干净。
3. **能用纯 Java 代码解决的动作，绝不调用大模型**：把数据库查询、权限判断、金额/SLA 规则计算剥离成无 LLM 的 `@Action`，把有限的 Token 预算和延迟留给真正需要语义理解与生成的环节。
4. **把 `FakeOperationContext` 单测放进日常 CI 流水线**：通过伪造上下文先把提示词拼装、空值边界、异常分支测透，再用少量真实样本跑端到端冒烟回归。

---

## 八、总结

对于长期习惯面向对象、依赖注入与强类型契约的 Java / Spring Boot 开发者而言，**Embabel + Spring AI** 提供了一条非常务实的多步 Agent 演进路径：

- **告别“全靠大模型瞎猜”**：由 GOAP 确定性规划器根据领域对象的依赖关系与代价自动编排 `@Action`，做到路径可控、可解释、可动态重规划；
- **告别“脆弱的字符串解析”**：通过 `OperationContext.ai().createObject(...)` 配合 Java `record` 与 JSR-380 Bean Validation，把非确定性的模型输出收口为可靠的强类型对象；
- **自然融入 Spring 生态**：直接沿用 Spring Boot 的依赖注入、配置体系与测试习惯，同时把“纯 Java 确定性逻辑”和“多模型 LLM 调用”优雅地统一起来。

---

## 九、参考资料

- [Embabel 官方网站（Embabel Official Site）](https://embabel.com)
- [Embabel Agent 官方指南（Embabel Agent Reference Guide）](https://docs.embabel.com/embabel-agent/guide/)
- [Embabel Agent GitHub 仓库（embabel/embabel-agent）](https://github.com/embabel/embabel-agent)
- [Maven Central 构件索引：com.embabel.agent:embabel-agent-starter](https://mvnrepository.com/artifact/com.embabel.agent/embabel-agent-starter)
- [Spring AI 官方文档（Spring AI Reference Documentation）](https://docs.spring.io/spring-ai/reference/)
