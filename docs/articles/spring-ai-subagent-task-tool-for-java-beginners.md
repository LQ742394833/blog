---
title: Spring AI Subagent 编排入门：用 TaskTool 实现上下文隔离、最小权限与模型分层
description: 面向有 Java 与 Spring Boot 基础的开发者，讲清如何使用 spring-ai-agent-utils 的 TaskTool 与 TaskOutputTool 落地层次化 Subagent 架构，实现上下文隔离、工具最小权限控制、跨模型路由与后台异步子任务编排。
date: 2026-12-15
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Multi-Agent
  - Subagent
  - Tool Calling
category: 工具调用与执行边界
domain: tool-calling-execution
level: L2-实战
articleType: practice
---

# Spring AI Subagent 编排入门：用 TaskTool 实现上下文隔离、最小权限与模型分层

当你用 Spring AI 写出第一个带 `@Tool` 的智能体后，往往会很快尝试一个更诱人的场景：让 Agent 帮团队做“仓库变更影响面分析 + 安全审查”——先搜索相关类、再读十几个 Java 文件、接着跑一遍单元测试、最后总结风险点。

但只要真正跑过几次，你就会发现一个单 Agent 很难回避的瓶颈：**主对话的上下文窗口会迅速被中间探索过程塞爆**。为了找一个鉴权拦截器，模型调用了 15 次 `Grep` 和 `Read`，吐回几万字的源码片段和搜索日志；等它终于开始写安全结论时，不仅 Token 账单飙升，还因为上下文过长开始“忘掉最初要查什么”。更危险的是，为了能跑测试和读文件，你给这个单 Agent 同时挂了 `Read`、`Write`、`Edit`、`Bash`，一个探索性问题就可能暴露过高的写操作权限。

**Subagent（子智能体）编排**正是为了解决“探索过程污染主上下文、工具权限混在一起、所有步骤只能用同一款贵模型”这三个工程问题而设计的分层架构。在 Spring AI 生态中，社区开源库 `spring-ai-agent-utils` 提供了参考 Claude Code 子代理机制实现的 **`TaskTool`**、**`ClaudeSubagentType`** 与 **`TaskOutputTool`**，让你能在 Spring Boot 中用“Markdown 声明角色 + Java 装配隔离客户端”的方式落地多智能体协作。

> **版本与边界说明**：本文依据截至 **2026 年 12 月** 可核对的 `spring-ai-community/spring-ai-agent-utils` 官方文档及 Spring 官方博客《Spring AI Agentic Patterns (Part 4): Subagent Orchestration》编写。Maven Central 最新稳定发布版本为 `0.14.0`（面向 **Spring AI 2.0 / 2.1+** 体系，不兼容 1.x），主干仓库正在演进 `0.15.0-SNAPSHOT`（新增了基于 `spring-ai-session` 的子 Agent 会话记忆与 `resume` 能力，属于可选扩展依赖）。文中 `CodeAuditAgentService`、`SubagentOrchestrationConfiguration` 为贴合企业 Java 场景的应用层示例类；具体 API 细节与能力边界请以你项目实际锁定的依赖版本为准。

---

## 一、背景与问题：为什么单 Agent“一把梭”迟早会把上下文撑爆？

如果用 Java 后端开发最熟悉的团队协作方式来类比：

- **单 Agent“一把梭”**：就像让一位技术总监亲自翻 30 个目录、逐行 grep 日志、盯完 Maven 单测输出，同时还自己写最终评审报告。干到一半，总监脑子里全是不相关的日志碎片，不仅贵（按小时计费），还容易看漏关键风险。
- **主代理 + Subagent 分层编排**：总监（**Main Agent / Coordinator**）只负责拆解任务并把控最终交付；“去代码库里把鉴权相关调用链翻出来”这种脏活累活，交给一位只带了只读工具和轻量模型的 **代码探索子代理（`code-explorer`）**；子代理在自己的独立房间里折腾 20 轮工具调用，最后只递交一页干净的摘要报告回主代理。

单 Agent 与 Subagent 架构在工程指标上的核心差异如下：

| 对比维度 | 传统单 Agent 循环 | 主代理 + Subagent 分层编排（`TaskTool`） |
| --- | --- | --- |
| **主上下文体积** | 所有 `Grep` / `Read` / `Bash` 原始输出全部留在主历史中，越跑越臃肿 | **上下文隔离**：子代理在独立窗口里完成多轮探索，主代理只接收最终摘要 |
| **工具权限边界** | 读写与命令行工具全量挂在主 Agent 上，容易误改或越权 | **最小权限**：不同子代理通过 `tools` 白名单声明各自所需的工具子集 |
| **模型成本与延迟** | 全程只能使用同一个高推理模型，简单搜索也要付高价 | **跨模型路由**：检索类子代理用轻量快模型，审计/架构子代理用强推理模型 |
| **任务并发度** | 单条对话链路串行推进，耗时步骤会阻塞整轮回复 | 支持单轮并发派发多个子任务，或用 `run_in_background` 转后台执行 |
| **适用前提** | 简单 1~3 步问答或极低成本原型 | 中大型多步任务（源码调研、多维度审查、长耗时检查等） |

---

## 二、核心概念：用 Java 工程视角看懂 Subagent 与 `TaskTool`

很多刚接触多 Agent 的 Java 同学会以为“Subagent = 再写一个 HTTP 服务调另一个大模型”。其实在 `spring-ai-agent-utils` 里，本地 Subagent 更像**“在一次工具调用内部启动的独立 `ChatClient` 沙箱会话”**。

### 1. 一次 Subagent 委派的完整运行链路

```text
用户请求：“分析订单鉴权改动的影响面，并做一次只读安全审查”
   │
   ▼
[Main Agent（主协调器 ChatClient）]
   │ 看到 Task 工具描述中注册的 Subagent 目录（名称 + 适用说明）
   │ 发起工具调用：Task(subagent_type="code-explorer", prompt="定位鉴权拦截器及调用方...")
   ▼
[TaskTool（任务分发工具回调）]
   │ 根据 subagent_type 找到对应的 SubagentDefinition 与 SubagentExecutor
   ▼
[Subagent（独立 ChatClient 实例）]  <-- 全新空上下文，仅见自身 System Prompt + TaskCall.prompt
   ├─ Round 1: 调用 Grep 搜索注解
   ├─ Round 2: 调用 Read 读取核心拦截器
   ├─ Round 3: 调用 Glob 查找相关测试类
   └─ 生成精简结构化摘要，结束内部工具循环
   │
   ▼
[TaskTool 将最终摘要作为工具结果返回给 Main Agent]
   │ （Main Agent 全程看不到中间的几十条原始文件碎片）
   ▼
[Main Agent 继续下一步：委派 security-reviewer 或汇总最终答复]
```

这里有三个对初学者极其重要的事实：

1. **子 Agent 对主模型而言就是一个普通工具**：主模型通过标准 Tool Calling 调用名为 `Task` 的工具，传入 `description`（3~5 词任务简述）、`prompt`（完整自包含的任务指令）和 `subagent_type`（目标子 Agent 名称）。
2. **上下文默认完全隔离**：子 Agent 启动时拿到的是**全新空白上下文**，它**看不见**主对话的历史聊天记录。因此，主模型必须在 `Task` 的 `prompt` 参数里把目标、文件路径、约束条件交代清楚。
3. **只回传结论，不透传中间过程**：子 Agent 内部可能来回调用 10 次文件工具，但 `TaskTool` 只把子 Agent 的最终文本答复塞回主 Agent 的上下文，主对话历史保持极度干净。

### 2. `spring-ai-agent-utils` Subagent 体系的五个核心零件

| 核心组件 | 所属包路径 | 职责与 Java 类比 |
| --- | --- | --- |
| **`TaskTool`** | `org.springaicommunity.agent.tools.task.TaskTool` | 主 Agent 使用的 `ToolCallback`（工具名为 `Task`），负责维护子 Agent 注册表、分发委派请求并收回最终结果 |
| **`ClaudeSubagentType`** | `org.springaicommunity.agent.tools.task.claude.ClaudeSubagentType` | 本地 Markdown 驱动的子 Agent 运行时类型；提供多模型 `ChatClient.Builder` 映射与技能预加载配置（名字源于 Claude Code 文件格式，实际支持 Spring AI 任意模型厂商） |
| **`ClaudeSubagentReferences`** | `org.springaicommunity.agent.tools.task.claude.ClaudeSubagentReferences` | 从磁盘目录或 Spring `Resource` 扫描并加载自定义 `*.md` 子 Agent 定义文件 |
| **`TaskOutputTool`** | `org.springaicommunity.agent.tools.task.TaskOutputTool` | 当主 Agent 以 `run_in_background: true` 发起长耗时后台子任务后，用于按 `task_id` 轮询状态或阻塞获取结果的配套工具 |
| **`TaskRepository` / `DefaultTaskRepository`** | `org.springaicommunity.agent.tools.task.repository.*` | 后台异步任务状态仓库；默认实现基于内存映射与线程池 `CompletableFuture` 调度后台子 Agent |

### 3. 容易混淆的四种方案怎么选？

在博客前面几篇文章中，我们已经介绍过 `SkillsTool`、`Plan-and-Execute` 和 `LangGraph4j`。很多读者会问：既然它们都能处理复杂任务，究竟什么时候该用 `TaskTool`（Subagent）？

| 方案 | 核心解决的问题 | 上下文是否隔离 | 控制权归属 | 典型场景 |
| --- | --- | --- | --- | --- |
| **单 `ChatClient` + `@Tool`** | 让模型能查库、调业务接口 | 否（全在一张上下文里） | 模型自主 | 1~3 步简单查询、单轮问答 |
| **`SkillsTool`（Agent Skills）** | 避免巨型 System Prompt，按需加载 SOP 规范 | **否**（加载后仍在主上下文中） | 模型按需读取 | 一个 Agent 要掌握几十套标准排障流程 |
| **`TaskTool`（Subagent 编排）** | 隔离重度探索过程、拆分工具权限与模型等级 | **是**（每个子 Agent 独立窗口） | 主模型动态委派 | 多角度并行调研、源码搜索+只读审计、后台长跑单测 |
| **`Plan-and-Execute` / `LangGraph4j`** | 固定业务主干、显式条件分支、断点人工审批 | 视编排实现而定 | Java 代码强控状态机 | 退款审批流、合规硬卡点、必须按严格状态流转的企业工作流 |

一句话记住它们的分工：**Skill 是“按需翻阅的操作手册”，Subagent 是“派出去干活再回来汇报的专职助手”，而 LangGraph4j 是“Java 代码写死的流程图引擎”**。在复杂系统里，它们经常组合使用——比如用 `ClaudeSubagentType` 的 `skills` 字段给子 Agent 预加载专属技能手册。

---

## 三、适用场景与不适用场景（工程边界）

遵循“能用简单结构解决，就绝不过度拆分”的工程原则，先明确 `TaskTool` 的适用边界。

### 适用场景

1. **过程极其啰嗦、但结论需要精炼的任务**：如代码库全量搜索、海量日志排查、多表信息比对。子 Agent 负责消化几万字中间噪音，只把几百字确定性发现交回主 Agent。
2. **需要“读写分离 / 工具隔离”的场景**：例如主 Agent 负责汇总与修改建议，而“外部网页检索”或“生产只读巡检”交给只有只读工具的子 Agent，降低单次 Prompt 注入波及高危工具的概率。
3. **同一套工作流需要明显的模型强弱分层**：比如主协调器与安全审计员用强推理模型，而文件检索、正则扫描、日志摘要等子任务路由到高性价比小模型或本地 Ollama 模型。
4. **独立子任务可并行或后台执行**：主 Agent 需要同时检查“认证模块”“支付回调”“单元测试结果”三个互不依赖的子方向，或者先派一个子 Agent 在后台跑全量测试。

### 不适用场景

1. **单步或浅层问答（1~2 次工具调用即可完成）**：引入 Subagent 至少多一次主模型决策往返 + 一次子模型调用，延迟和基础 Prompt 开销不降反升。
2. **子任务之间强依赖主对话细粒度上下文**：如果子 Agent 必须读懂前面十几轮用户与主 Agent 的来回追问、隐含代词才能干活，上下文隔离反而会导致信息丢失、反复返工。
3. **要求 100% 确定性流转和强事务审批的业务主链路**：例如“金额 > 500 必须暂停挂起等待主管审批后再扣款”，这类硬规则不该靠主模型临场判断要不要调用 `Task`，应交给 Java 业务状态机或 `LangGraph4j`。
4. **子 Agent 内部需要频繁向终端用户发起二次确认**：官方子 Agent 会话机制明确指出，若子 Agent 触发了需要人工确认（`requiresConfirmation = true`）的工具，子 Agent 自身无法直接向用户弹窗询问，会导致本次子任务中断返回。

---

## 四、工程落地思路：Spring Boot 代码影响面分析与安全审查助手

下面我们设计一个贴近 Java 研发效能平台真实落地的场景：**“PR / 变更影响面分析与安全审查助手”**。

### 业务需求与架构设计

研发或架构师向平台提问：
> “帮我分析 `auth` 模块最近的修改会影响哪些业务接口，顺便检查有没有权限绕过或硬编码密钥风险，并在后台跑一遍 `auth` 模块的测试。”

如果我们把所有能力拆成以下角色，整个系统立刻变得清晰可控：

1. **Main Coordinator（主协调器）**：
   - 使用推理能力稳健的主模型；
   - **不直接挂载文件读写和 Shell 工具**，只拥有 `TaskTool` 和 `TaskOutputTool`；
   - 职责：理解需求 -> 分别委派给合适的子 Agent -> 回收摘要并输出最终结构化报告。
2. **`code-explorer`（代码探索子 Agent）**：
   - 使用高性价比、响应快的轻量模型（例如通过 `openai:gpt-4o-mini` 或本地 `ollama:...`）；
   - 工具白名单仅开放 `Read`、`Grep`、`Glob`（完全剥离 `Write`、`Edit`、`Bash`）；
   - 职责：在隔离上下文里翻阅工程代码，提炼调用链和受影响控制器列表。
3. **`security-reviewer`（安全审计子 Agent）**：
   - 使用高推理能力模型（如 `default` 或专属审计模型）；
   - 工具白名单同样仅开放 `Read`、`Grep`、`Glob`，只做静态代码与配置核对；
   - 职责：聚焦鉴权注解、越权风险、敏感配置泄露，输出按严重程度分级的检查清单。
4. **`test-runner`（测试执行子 Agent，可选后台运行）**：
   - 仅开放 `Bash`（生产环境中务必配合容器沙箱或受控命令包装，下文避坑章节会重点说明）；
   - 主 Agent 通过 `run_in_background: true` 触发它在后台执行测试，随后用 `TaskOutputTool` 获取测试结果。

---

## 五、Java / Spring AI 代码与配置示例

### 第一步：引入 Maven 依赖

在 Spring AI 2.0 / 2.1+ 的 Spring Boot 工程中，通过 `spring-ai-agent-utils-bom` 引入核心工具库：

```xml
<dependencyManagement>
    <dependencies>
        <dependency>
            <groupId>org.springaicommunity</groupId>
            <artifactId>spring-ai-agent-utils-bom</artifactId>
            <version>0.14.0</version>
            <type>pom</type>
            <scope>import</scope>
        </dependency>
    </dependencies>
</dependencyManagement>

<dependencies>
    <dependency>
        <groupId>org.springaicommunity</groupId>
        <artifactId>spring-ai-agent-utils</artifactId>
    </dependency>
</dependencies>
```

### 第二步：用 Markdown + YAML Frontmatter 定义专职 Subagent

在项目目录（如 `.claude/agents/` 或外部配置目录）下创建两个专职子 Agent 定义文件。

#### 1. 代码探索子 Agent：`agents/code-explorer.md`

```markdown
---
name: code-explorer
description: 用于只读探索 Java/Spring Boot 代码库、追踪调用链和定位受影响模块。当需要批量搜索文件、查看类依赖关系时使用；不负责修改代码或给出安全定性结论。
tools: Read, Grep, Glob
model: fast:gpt-4o-mini
---

你是一名专注 Java 与 Spring Boot 项目的代码结构探索助手。

工作准则：
1. 你当前只有只读权限，严格基于检索到的真实源码和配置文件作答，不得猜测不存在的类名或方法。
2. 探索时先用 Glob/Grep 缩小范围，再精确 Read 关键类。
3. 最终只向主代理返回精简结论，格式固定为：
   - 涉及核心类与文件路径列表
   - 关键调用链说明（不超过 5 条）
   - 仍未确认的盲区（若有，必须如实说明）
```

#### 2. 安全审计子 Agent：`agents/security-reviewer.md`

```markdown
---
name: security-reviewer
description: 专职安全与权限审计专家。当需要审查鉴权拦截器、Controller 权限注解、SQL 拼接或敏感凭据泄露风险时主动调用。
tools: Read, Grep, Glob
model: reviewer:claude-sonnet-4-5-20250929
---

你是一名资深 Java 应用安全审计工程师。

审计重点：
1. 检查接口是否遗漏认证或角色权限校验（如 Spring Security 配置、自定义拦截器放行规则）。
2. 检查是否存在硬编码密钥、明文口令打印、未校验的出站 URL 或越权查询风险。
3. 严格依据实际读取到的文件行号和代码片段下结论，按【高危 / 中危 / 低危】分级输出改进建议。
```

> **关于 `tools` 与 `model` 的关键规则**：
> - **优先使用 `tools` 白名单，而不是 `disallowedTools` 黑名单**：因为后续库升级若新增默认工具，黑名单策略会默认放行新工具，而白名单能保证子 Agent 永远只拿到明确允许的工具。
> - **`model` 的 `provider:model` 语法**：如 `fast:gpt-4o-mini` 会匹配 Java 侧通过 `.chatClientBuilder("fast", ...)` 注册的构造器，并覆盖模型名称为 `gpt-4o-mini`；如果省略冒号（如 `haiku`、`sonnet`、`opus`），则会把对应的 Anthropic 官方模型别名应用在 `"default"` 构造器上——因此非 Anthropic 模型切勿直接写 `haiku`/`sonnet` 别名。

### 第三步：Spring Boot 装配 `TaskTool`、`TaskOutputTool` 与共享 `TaskRepository`

下面的配置类展示了如何在 Spring Boot 中安全装配多模型路由、受控线程池的 `TaskRepository`，以及主协调器 `ChatClient`：

```java
package com.llcoding.agent.subagent;

import org.springaicommunity.agent.tools.task.TaskOutputTool;
import org.springaicommunity.agent.tools.task.TaskTool;
import org.springaicommunity.agent.tools.task.claude.ClaudeSubagentReferences;
import org.springaicommunity.agent.tools.task.claude.ClaudeSubagentType;
import org.springaicommunity.agent.tools.task.repository.DefaultTaskRepository;
import org.springaicommunity.agent.tools.task.repository.TaskRepository;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.tool.ToolCallback;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/**
 * 层次化 Subagent 编排配置类。
 *
 * <p>基于 spring-ai-agent-utils 的 TaskTool 与 TaskOutputTool，
 * 将主协调器与专职子 Agent 的上下文、工具权限和底层模型路由显式解耦。</p>
 */
@Configuration
public class SubagentOrchestrationConfiguration {

    /**
     * 注册有界后台任务仓库，用于承载 run_in_background=true 的子 Agent 任务。
     *
     * <p>生产环境避免使用无界队列或无上下文透传的默认线程，这里显式配置有界线程池。</p>
     *
     * @return 供 TaskTool 与 TaskOutputTool 共同持有的 TaskRepository 实例
     */
    @Bean(destroyMethod = "shutdown")
    public TaskRepository taskRepository() {
        // MAIN：使用有界线程池控制并发子 Agent 数量，防止大模型单轮扇出过多后台任务压垮服务。
        ExecutorService boundedExecutor = new ThreadPoolExecutor(
                2,
                8,
                60L,
                TimeUnit.SECONDS,
                new LinkedBlockingQueue<>(32),
                new ThreadPoolExecutor.AbortPolicy()
        );
        // 第二个参数 ownsExecutor=true 表示在应用停机调用 shutdown() 时同步回收线程池
        return new DefaultTaskRepository(boundedExecutor, true);
    }

    /**
     * 构建面向主协调器的 Task 委派工具。
     *
     * @param defaultBuilder   Spring Boot 自动装配的默认 ChatClient.Builder（注意切勿直接传入原引用）
     * @param fastChatModel    面向只读探索与摘要的轻量模型
     * @param reviewerModel    面向深度审计的高推理模型
     * @param taskRepository   与 TaskOutputTool 共享的后台任务状态仓库
     * @param agentsDirectory  存放自定义 Subagent Markdown 定义的目录路径
     * @return 名称为 "Task" 的 ToolCallback 实例
     */
    @Bean
    public ToolCallback taskTool(
            ChatClient.Builder defaultBuilder,
            @Qualifier("fastChatModel") ChatModel fastChatModel,
            @Qualifier("reviewerChatModel") ChatModel reviewerModel,
            TaskRepository taskRepository,
            @Value("${llcoding.agent.subagents-dir:.claude/agents}") String agentsDirectory) {

        // MAIN：必须对传入子 Agent 的 ChatClient.Builder 执行 clone()！
        // 如果直接复用同一个 Builder 实例，后续给主 Agent 注册的 TaskTool 和 Advisor 也会渗入子 Agent，
        // 从而导致子 Agent 拥有 TaskTool 并引发无限递归委派。
        ClaudeSubagentType claudeSubagentType = ClaudeSubagentType.builder()
                .chatClientBuilder("default", defaultBuilder.clone())
                .chatClientBuilder("fast", ChatClient.builder(fastChatModel))
                .chatClientBuilder("reviewer", ChatClient.builder(reviewerModel))
                .build();

        return TaskTool.builder()
                .subagentTypes(claudeSubagentType)
                // 启动时即校验并解析指定目录下的 *.md 子 Agent 定义，路径不存在会快速失败
                .subagentReferences(ClaudeSubagentReferences.fromRootDirectory(agentsDirectory))
                .taskRepository(taskRepository)
                .build();
    }

    /**
     * 构建后台子任务结果拉取工具。
     *
     * @param taskRepository 必须与 taskTool 使用完全相同的 TaskRepository Bean
     * @return 名称为 "TaskOutput" 的 ToolCallback 实例
     */
    @Bean
    public ToolCallback taskOutputTool(TaskRepository taskRepository) {
        return TaskOutputTool.builder()
                .taskRepository(taskRepository)
                .build();
    }

    /**
     * 装配主协调器 ChatClient。
     *
     * <p>主协调器自身不挂载文件读写或命令执行工具，只通过 Task 与 TaskOutput 调度专职子 Agent。</p>
     *
     * @param defaultBuilder 注入的独立构造器（内部先 clone 再装配，保证隔离）
     * @param taskTool       任务委派工具
     * @param taskOutputTool 后台任务结果读取工具
     * @return 主协调器 ChatClient
     */
    @Bean("coordinatorChatClient")
    public ChatClient coordinatorChatClient(
            ChatClient.Builder defaultBuilder,
            @Qualifier("taskTool") ToolCallback taskTool,
            @Qualifier("taskOutputTool") ToolCallback taskOutputTool) {

        return defaultBuilder.clone()
                .defaultSystem("""
                        你是工程代码分析主协调器（Coordinator）。
                        你的职责是拆解研发诉求、向专职子 Agent 委派子任务并汇总最终结论。
                        委派规范：
                        1. 子 Agent 无法看到当前对话历史，调用 Task 时必须在 prompt 中给出完整背景、目录范围和验收标准。
                        2. 代码检索与调用链梳理优先交给 code-explorer，安全权限审计交给 security-reviewer。
                        3. 多个互不依赖的只读调查可并发委派；长耗时检查可使用 run_in_background=true，随后通过 TaskOutput 汇总结果。
                        4. 严禁虚构未经过子 Agent 核实的文件路径、代码行号或结论。
                        """)
                // MAIN：主协调器仅持有 Task 与 TaskOutput，实现与底层文件/命令工具的职责分离
                .defaultToolCallbacks(taskTool, taskOutputTool)
                .build();
    }
}
```

### 第四步：业务调用入口与后台任务清理

在实际 Service 层中，调用主协调器与普通 `ChatClient` 没有区别，同时建议定期清理已完成的后台任务记录，避免内存映射持续累积：

```java
package com.llcoding.agent.subagent;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springaicommunity.agent.tools.task.repository.DefaultTaskRepository;
import org.springaicommunity.agent.tools.task.repository.TaskRepository;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

/**
 * 代码影响面分析与安全审查业务服务。
 *
 * <p>对外暴露统一分析入口，内部通过主协调器按需调度多个上下文隔离的 Subagent。</p>
 */
@Service
public class CodeAuditAgentService {

    private static final Logger log = LoggerFactory.getLogger(CodeAuditAgentService.class);

    private final ChatClient coordinatorChatClient;
    private final TaskRepository taskRepository;

    /**
     * 构造代码审查编排服务。
     *
     * @param coordinatorChatClient 主协调器 ChatClient
     * @param taskRepository        后台任务状态仓库，用于周期性清理已完结任务
     */
    public CodeAuditAgentService(
            @Qualifier("coordinatorChatClient") ChatClient coordinatorChatClient,
            TaskRepository taskRepository) {
        this.coordinatorChatClient = coordinatorChatClient;
        this.taskRepository = taskRepository;
    }

    /**
     * 对指定模块发起影响面与安全审查分析。
     *
     * @param moduleName 需要排查的业务模块名称，如 "auth"
     * @param changeNote 本次变更说明，作为主协调器拆解子任务的上下文依据
     * @return 汇总多子 Agent 结果后的最终结构化分析报告
     */
    public String analyzeChangeImpact(String moduleName, String changeNote) {
        if (moduleName == null || moduleName.isBlank()) {
            throw new IllegalArgumentException("moduleName 不能为空");
        }
        if (changeNote == null || changeNote.isBlank()) {
            throw new IllegalArgumentException("changeNote 不能为空");
        }

        log.info("开始执行模块变更影响面与安全审查，module={}", moduleName);

        String userInstruction = """
                请围绕模块 [%s] 执行以下分析：
                1. 委派 code-explorer 梳理该模块的入口 Controller、核心拦截器及下游依赖；
                2. 委派 security-reviewer 检查是否存在越权访问、拦截器放行漏洞或敏感配置暴露；
                3. 结合本次变更说明汇总最终风险报告。

                变更说明：
                %s
                """.formatted(moduleName, changeNote);

        return coordinatorChatClient.prompt()
                .user(userInstruction)
                .call()
                .content();
    }

    /**
     * 定期清理内存中已完成的后台子任务记录，防止长期运行导致内存增长。
     */
    @Scheduled(fixedDelay = 300_000L)
    public void cleanupFinishedTasks() {
        if (taskRepository instanceof DefaultTaskRepository defaultRepo) {
            defaultRepo.clearCompletedTasks();
        }
    }
}
```

---

## 六、小白最容易踩的 6 个工程坑（对照官方文档核实）

在真正把 `TaskTool` 推上测试或生产环境前，请务必逐条对照下面 6 个极易踩中的坑：

### 1. 忘了调用 `chatClientBuilder.clone()`，引发无限自我委派

Spring AI 中的 `ChatClient.Builder` 是**可变对象（Mutable）**。如果你直接把注入的 `chatClientBuilder` 原对象传给 `ClaudeSubagentType.builder().chatClientBuilder("default", chatClientBuilder)`，随后又在同一个 `chatClientBuilder` 上挂了 `.defaultToolCallbacks(taskTool)`，那么每个启动的子 Agent 也会拿到 `Task` 工具，极端情况下会陷入“子 Agent 继续调用 `Task` 委派给自己”的死循环。

**正确做法**：所有传入子 Agent 和组装主 Agent 的分支，一律先调用 `.clone()`。

### 2. 误以为内置 `Explore` / `Plan` 子 Agent 是“硬隔离只读”

只要你在 `TaskTool` 里注册了 `ClaudeSubagentType`，框架就会自动附带四个内置子 Agent：`general-purpose`、`Explore`、`Plan` 和 `Bash`。

官方文档明确提示：**`Explore` 和 `Plan` 的“只读不改文件”仅仅写在它们的 System Prompt 约束里，但它们的默认工具列表依然包含 `Write`、`Edit`（`Explore`）和 `Bash`（`Explore` 与 `Plan`）**。一旦模型在复杂场景下无视提示词，依然具备真实写入能力！如果你的安全规范要求“物理级只读”，一定要**自己编写 Markdown 子 Agent，并在 `tools:` 白名单里只写 `Read, Grep, Glob`**。

### 3. 默认文件与 Shell 工具并不带容器沙箱

官方 `ClaudeSubagentType` 默认挂载的 `FileSystemTools` 可以访问 JVM 进程有权读写的任意路径，而 `ShellTools` 直接通过宿主机本地进程执行命令（且主 Agent 自定义的 `Workspace` / `ExecBackend` 不会自动透传给内置 Claude 子 Agent）。

**正确做法**：面向非受信任输入或多租户请求时，切勿把带 `Bash`、`Write`、`Edit` 的内置子 Agent 直接暴露给外部请求；生产环境中要么收口到只读工具 + 业务受控查询 `@Tool`，要么将整个执行器放进容器/微虚拟机沙箱。

### 4. `TaskTool` 与 `TaskOutputTool` 没有共享同一个 `TaskRepository`

`TaskTool.builder()` 在未传入 `taskRepository` 时会悄悄创建一个内部私有 `DefaultTaskRepository`，而 `TaskOutputTool.builder()` 则要求显式传入仓库。如果两边持有的不是同一个实例，主 Agent 只要把 `run_in_background: true` 的 `task_id` 交给 `TaskOutputTool`，每次都会返回 `"No background task found"`。

### 5. 在后台子 Agent 线程里依赖 `SecurityContextHolder` 或 `MDC`

`DefaultTaskRepository` 底层使用后台线程池执行异步子任务，**不会自动复制调用线程的 `ThreadLocal` 上下文**（如 Spring Security 的认证主体、`traceId` MDC、租户上下文等）。如果子 Agent 需要调用带租户隔离或链路追踪的业务工具，必须在传入 `DefaultTaskRepository` 的自定义 `ExecutorService` 中显式完成上下文装饰与传递。

### 6. 把 `classpath:` 下的 Skill 目录直接喂给 `skillsResources(...)`

当你给子 Agent 预加载技能（YAML 里写 `skills: xxx`）时，`ClaudeSubagentType` 的 `skillsResources(...)` 要求传入的 Spring `Resource` 必须是**磁盘上的真实目录（支持 `getFile()`）**。开发阶段在 IDE 里直接跑源码没问题，一旦打成 Spring Boot Fat JAR 部署，嵌套在 JAR 包里的资源就会报路径解析失败。生产发布时请将技能目录与自定义 Agent 定义挂载到外部磁盘路径，或按官方 URI 规范显式引用单文件 `SubagentReference("classpath:/agents/xxx.md", ClaudeSubagentDefinition.KIND)`。

---

## 七、工程实践建议（Checklist）

在项目落地 Subagent 编排前，建议对照这份清单做一次上线自检：

- [ ] **职责单一**：每个子 Agent 只负责一个明确角色（如“只读检索”“安全审计”“单测执行”），不要写全能型子 Agent；
- [ ] **为“主模型”写 `description`**：主模型决定委派谁，唯一依据就是各子 Agent 的 `description`。写清楚“什么时候该用它、什么时候不该用它”；
- [ ] **工具白名单优先**：永远优先写 `tools:` 白名单，避免用 `disallowedTools:` 兜底；
- [ ] **显式 `Task` 轮次与并发上限**：限制有界线程池大小（如核心 2、最大 8、队列 32），并按需配合 `InterruptAdvisor`（`spring-ai-agent-utils` 提供的协作式取消 Advisor）防止失控循环；
- [ ] **按需开启子 Agent 记忆**：仅在主 Agent 需要拿着 `agent_id` 通过 `resume` 追问同一个子 Agent 时，才同时给 `TaskTool`、`ClaudeSubagentType` 和主 Agent 的 `SessionAdvisors` 注入同一个 `SessionService`（需引入 `spring-ai-session` 可选依赖）；大多数一次性调研任务保持无状态最省心。

---

## 八、总结

对于 Java / Spring Boot 开发者来说，**Subagent 编排不是为了“看起来多几个模型很酷”，而是为了解决单 Agent 在复杂任务下的三道工程瓶颈**：

1. **上下文隔离**：把几十轮搜索、读取日志的噪音锁在子 Agent 独立窗口内，只把干净结论交回主代理；
2. **最小权限控制**：通过 `tools` 白名单把只读探查、安全审计和命令执行拆给不同子 Agent，避免一处跑偏连带危及写工具；
3. **模型与执行分层**：用轻快模型干探索，用强推理模型做协调与审计，并用 `TaskOutputTool` + 共享有界 `TaskRepository` 承接后台长耗时任务。

把复杂探索留给隔离的 Subagent，把确定性的业务规则和审批门禁留给 Java 代码，你就能在 Spring AI 项目里搭出既聪明又可控的企业级 Agent 系统。

---

## 参考资料

- [Spring 官方博客：Spring AI Agentic Patterns (Part 4): Subagent Orchestration](https://spring.io/blog/2026/01/27/spring-ai-agentic-patterns-4-task-subagents/)
- [spring-ai-agent-utils 官方文档：Sub-Agents Overview (TaskTools)](https://github.com/spring-ai-community/spring-ai-agent-utils/blob/main/docs/tools/TaskTools.md)
- [spring-ai-agent-utils 官方文档：Claude Sub-Agents](https://github.com/spring-ai-community/spring-ai-agent-utils/blob/main/docs/tools/ClaudeSubagents.md)
- [spring-ai-agent-utils 官方文档：Background Tasks & TaskOutput](https://github.com/spring-ai-community/spring-ai-agent-utils/blob/main/docs/tools/BackgroundTasks.md)
- [spring-ai-agent-utils 官方文档：Sub-Agent Memory](https://github.com/spring-ai-community/spring-ai-agent-utils/blob/main/docs/tools/SubagentMemory.md)
- [Spring AI 官方文档：Tool Calling Reference](https://docs.spring.io/spring-ai/reference/api/tools.html)
