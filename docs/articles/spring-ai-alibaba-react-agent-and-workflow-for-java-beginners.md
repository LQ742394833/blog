---
title: Spring AI Alibaba Agent Framework 入门：用 ReactAgent、Hook 与 SequentialAgent 编排可控的 Java 智能体
description: 面向有 Java 与 Spring Boot 基础的开发者，系统拆解 Spring AI Alibaba Agent Framework（2.1.0.1）的核心模型：ReactAgent、MemorySaver 会话检查点、ModelCallLimitHook 预算防失控、HumanInTheLoopHook 人工审批中断恢复，以及 SequentialAgent / ParallelAgent 多智能体编排与工程避坑指南。
date: 2026-12-22
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Spring AI Alibaba
  - Spring Boot
  - Tool Calling
  - Multi-Agent
category: Agent 架构与编排
domain: agent-architecture
level: L2-实战
articleType: practice
---

# Spring AI Alibaba Agent Framework 入门：用 `ReactAgent`、`Hook` 与 `SequentialAgent` 编排可控的 Java 智能体

很多 Java 开发者在学会用 Spring AI 的 `ChatClient` 调通第一个 `@Tool` 之后，很快就会发现一个问题：**能调通一个工具，不等于能做出一个线上敢用的 Agent。**

只要业务流程一复杂，比如要查日志、查配置、再决定要不要执行高风险变更，紧接着就会冒出一连串工程难题：模型陷入工具调用死循环怎么刹停？删除或变更操作怎么在执行前卡住等待人工确认？多轮对话的上下文和中断现场存在哪？单个 Prompt 塞了太多职责后准确率下降，怎么拆成几个专职 Agent 协同？

如果你不想每遇到一个问题就自己从头手写状态机和拦截器，**Spring AI Alibaba 的 `spring-ai-alibaba-agent-framework`** 提供了一套基于底层图引擎（Graph Core）的 Java Agent 编程模型：用 **`ReactAgent`** 封装 ReAct 循环，用 **`Hook`** 接入预算限制与人工审批，用 **`SequentialAgent` / `ParallelAgent`** 组合多智能体流水线，同时底层依然完全兼容 Spring AI 的 `ChatModel` 与工具体系。

> **版本与边界说明**：本文依据截至 **2026 年 12 月** 可核对的 Spring AI Alibaba 官方文档（`java2ai.com`）、官方 GitHub 仓库（`alibaba/spring-ai-alibaba`）及 Maven Central 公开版本信息整理：
> 1. **版本基线**：截至 2026 年 11 月底发布的稳定版本 **`2.1.0.1`**，对齐 **Java 17+**、**Spring Boot `4.2.0`** 与 **Spring AI `2.1.0`**（以及 MCP Java SDK `2.2.0`）。如果你的项目仍停留在 Spring Boot 3.x / Spring AI 1.x，切勿直接套用 `2.1.0.1` 的 BOM，请先到官方 GitHub Releases 核对对应的 `1.1.x` 兼容矩阵。
> 2. **模型无关性**：虽然项目名叫 Spring AI Alibaba，但 `ReactAgent.builder().model(ChatModel)` 接收的是标准的 Spring AI `ChatModel` 接口，既可以使用通义千问 `DashScopeChatModel`，也可以直接传入 OpenAI、Ollama 或 DeepSeek 的 `ChatModel`。
> 3. **示例代码边界**：下文包路径、Builder API 与 Hook 机制均对照官方仓库与文档核验；“IT 工单诊断与变更审批助手”为基于官方 API 组织的教学示例，接入真实运维或业务系统前请补充权限校验与幂等控制。

---

## 一、背景与问题：为什么只用 `ChatClient` 手写循环很快会不够用？

假设你在公司内部平台做一个**“IT 运维工单处理助手”**，它要完成下面几步工作：

```text
用户反馈：订单服务支付回调频繁超时，请帮忙排查并重启异常实例
  -> Step 1: Agent 调只读工具查询服务健康状态与最近报错日志
  -> Step 2: Agent 判断是连接池占满，建议重启实例并清理临时缓存
  -> Step 3: 重启属于高风险写操作，必须暂停并等待值班工程师点击“同意”或修改参数
  -> Step 4: 审批通过后，从断点恢复继续执行重启工具，并输出排查报告
```

如果你只用最基础的 `ChatClient` 自己写 `while` 循环，上线后通常会在四个地方撞墙：

| 工程痛点 | 手写 `ChatClient` 循环的常见写法 | Spring AI Alibaba Agent Framework 的解法 |
| --- | --- | --- |
| **模型工具死循环烧钱** | 靠在 Prompt 里写“最多查 3 次”，但模型一犯糊涂依然反复调同一查询接口 | 注册 **`ModelCallLimitHook`**，从框架层硬性限制单次运行或整个线程的最大模型调用次数 |
| **高风险操作缺“急刹车”** | 要么全自动执行导致误删误重启，要么把逻辑写死在 `if-else` 里，失去大模型灵活性 | 注册 **`HumanInTheLoopHook`**，在敏感工具真正执行前自动中断并吐出 **`InterruptionMetadata`**，等待人类决定批准、修改参数或驳回 |
| **中断后状态与上下文丢失** | 局部变量全在当前线程栈里，用户点“同意”时根本接不上刚才的执行位置 | 通过 **`Saver`（如 `MemorySaver`）** 和 **`RunnableConfig.threadId(...)`** 保存图节点检查点，再次调用即可从断点恢复 |
| **单 Agent 职责过重** | 一个 `systemPrompt` 同时管“查日志、写方案、做合规审核”，提示词越堆越长、互相干扰 | 用 **`SequentialAgent` / `ParallelAgent`** 把大任务拆成多个专职 `ReactAgent`，通过 **`OverAllState`** 和 `outputKey` 交接上下文 |

---

## 二、核心概念：面向 Java 开发者的四层积木

把 Spring AI Alibaba Agent Framework 拆开来看，初学者只需要先抓住四个核心概念，就能看懂大部分官方示例和架构图。

### 1. `ReactAgent`：跑在状态图（Graph）上的 ReAct 循环

如果之前读过本博客的 [AI Agent ReAct 模式入门](/articles/ai-agent-react-pattern-for-java-beginners)，你已经知道 ReAct 就是**“思考（Reasoning） -> 调用工具（Acting） -> 观察结果 -> 再思考”**的循环。

在 Spring AI Alibaba（包路径 `com.alibaba.cloud.ai.graph.agent.ReactAgent`）里，`ReactAgent` 并不是一段黑盒的 `while` 循环，它在底层被编译成一张 **Graph（有向状态图）**，主要由两个核心节点交替驱动：

```text
用户输入 / RunnableConfig(threadId)
         │
         ▼
   [ AgentLlmNode ]  ◄─── Hook（如 ModelCallLimitHook）在此前后拦截
     │         │
  需要调工具   已有最终答案
     │         │
     ▼         ▼
[ AgentToolNode ]    END（输出 AssistantMessage）
     │   ▲
     └───┴── Hook（如 HumanInTheLoopHook）在工具执行前检查是否暂停
```

这种图结构的直接好处是：**每走一步节点都会产生明确的状态变化**，天然支持流式事件输出（`stream`）、检查点保存（`Saver`）以及中途暂停恢复。

### 2. `Saver` 与 `RunnableConfig`：让 Agent 记住“我是谁、走到哪了”

在多轮对话或“审批中断 -> 恢复”场景里，框架怎么区分张三和李四的会话？靠两个零件配合：

- **`Saver`（检查点存储器）**：负责保存每一步图执行后的状态快照。入门开发常用内存版的 `MemorySaver`（`com.alibaba.cloud.ai.graph.checkpoint.savers.MemorySaver`）；进入多实例生产环境时，需要替换为支持跨进程共享与持久化的实现（如官方提供的 Redis 或关系型数据库持久化 Saver）。
- **`RunnableConfig`**：每次调用 Agent 时传入的运行配置。核心字段是 **`threadId`**——同一个 `threadId` 会命中同一条检查点链，恢复中断时也必须携带同一个 `threadId`。

### 3. `Hook`：在不改模型逻辑的前提下接管控制权

`Hook` 类似于 Spring MVC 里的拦截器或 AOP 切面，专门用来解决“模型之外的工程控制”：

1. **`ModelCallLimitHook`**（`com.alibaba.cloud.ai.graph.agent.hook.modelcalllimit.ModelCallLimitHook`）
   - `runLimit(int)`：限制单次调用最多请求几次大模型；
   - `threadLimit(int)`：限制同一个 `threadId` 会话累计最多请求几次大模型；
   - `exitBehavior(...)`：达到上限时按配置抛出异常（`ExitBehavior.ERROR`）或优雅结束（`ExitBehavior.END`）。
2. **`HumanInTheLoopHook`**（`com.alibaba.cloud.ai.graph.agent.hook.hip.HumanInTheLoopHook`）
   - 通过 `.approvalOn("toolName", ToolConfig...)` 声明哪些工具必须人工审批；
   - 命中时暂停工具批次执行，通过 `agent.invokeAndGetOutput(...)` 返回 **`InterruptionMetadata`**；
   - 人工决策对应 **`ToolFeedback.FeedbackResult`** 的四种结果：
     - `APPROVED`：批准，按模型原参数执行；
     - `EDITED`：修改工具入参 JSON 后再执行（例如把重启范围从“全集群”改成“单台异常实例”）；
     - `REJECTED`：拒绝执行，并把拒绝原因作为工具反馈喂回给模型；
     - `RESPONDED`：跳过工具调用，直接由人工给出文本答复继续对话。

### 4. Flow Agent：把多个小 Agent 拼成流水线或并发组

当单个 `ReactAgent` 扛不住复杂任务时，框架在 `com.alibaba.cloud.ai.graph.agent.flow.agent` 包下提供了现成的编排型 Agent，底层同样运行在 Graph 上，通过 **`OverAllState`** 共享上下文状态：

| Flow Agent | 执行方式 | 状态传递机制 | 典型场景 |
| --- | --- | --- | --- |
| **`SequentialAgent`** | 按 `subAgents` 列表顺序依次执行 | 上一个 Agent 通过 `outputKey` 写入 `OverAllState`，供下游读取 | “资料检索 -> 方案起草 -> 合规审校”流水线 |
| **`ParallelAgent`** | 多个子 Agent 并发执行并汇总 | 通过 `mergeOutputKey` 与 `MergeStrategy` 将多路结果合并进 `OverAllState` | 同时从日志、监控、变更记录三个维度并行排查问题 |

除此之外，框架还提供路由型（如 `LlmRoutingAgent`）和主管型（如 `SupervisorAgent`）编排，当内置模式不够用时，还可以直接下沉到底层 Graph API 自定义节点和条件边。

---

## 三、适用场景与不适用场景

选型前先看清边界，避免为了用框架而引入不必要的复杂度。

### 适合使用的场景

1. **需要“工具调用 + 预算控制 + 人工审批”的中等复杂度 Java Agent**：不想自己手写中断状态表和恢复逻辑，希望用声明式 Hook 快速落地人机协同。
2. **明确分步骤或并行分工的多智能体协作**：比如“先诊断、再生成修复单、再由审核 Agent 检查风险”，用 `SequentialAgent` / `ParallelAgent` 比在一个超大 Prompt 里塞所有规则更稳。
3. **希望保留 Spring AI 生态兼容性的国内或混合模型团队**：既可以无缝对接阿里云百炼 DashScope，也能随时换成 OpenAI、DeepSeek 或本地 Ollama `ChatModel`。

### 不适合使用的场景

1. **极简的单轮问答或单次工具查询**：比如“查一下今天天气”或“把这段文本翻译成英文”，直接用 Spring AI 原生 `ChatClient` 最轻量，没必要引入 Graph 和 Hook 层。
2. **需要跨天/跨月长周期休眠、且要求严格进程级故障自动重放的任务**：内存型 `MemorySaver` 重启即失；即使用数据库 Saver，对于动辄等待数天、包含复杂定时超时和补偿事务的长流程，更建议结合像 Temporal 这样的专用 Durable Execution 引擎（可参考 [Temporal + Spring AI 入门](/articles/temporal-spring-ai-durable-agent-for-beginners)）。
3. **要求超复杂自由图拓扑且高度定制状态合并逻辑的场景**：如果内置 `SequentialAgent` / `ParallelAgent` 无法表达你的循环回退条件，直接基于 Graph Core 的 `StateGraph` 编写节点会更清晰，不要硬套 Flow Agent。

| 方案对比 | 原生 Spring AI `ChatClient` | Spring AI Alibaba `ReactAgent` + `Flow` | 专用持久化引擎（如 Temporal + Spring AI） |
| --- | --- | --- | --- |
| **上手复杂度** | 低 | 中 | 较高（需部署引擎 Server） |
| **多轮工具循环控制** | 默认递归或自行控制 Advisor | 内置 Graph 节点 + `ModelCallLimitHook` | Workflow + Activity 重试与超时控制 |
| **人工审批中断恢复** | 需自行设计状态机与存储 | 原生 `HumanInTheLoopHook` + `Saver` | `Workflow.await` + `@SignalMethod` 零线程等待 |
| **适用任务时长** | 秒级单次请求 | 秒级到分钟级交互、轻量多轮会话 | 分钟级到数天/数周的跨系统长任务 |

---

## 四、工程落地思路：搭建“带预算与人工审批的 IT 工单处理 Agent”

下面我们用一套可清晰落地的 Spring Boot 骨架，演示如何把 **工具定义 -> `ReactAgent` 组装 -> 预算限制 -> 人工审批中断与恢复 -> `SequentialAgent` 串行编排** 串起来。

### 第一步：引入 Maven 依赖（对齐 `2.1.0.1` BOM）

在 `pom.xml` 中同时导入 Spring AI BOM 与 Spring AI Alibaba BOM（注意对照你的 Spring Boot 主版本，以下基线对应 **Spring Boot 4.2.0 + Spring AI 2.1.0 + Java 17+**）：

```xml
<properties>
    <java.version>17</java.version>
    <spring-ai.version>2.1.0</spring-ai.version>
    <spring-ai-alibaba.version>2.1.0.1</spring-ai-alibaba.version>
</properties>

<dependencyManagement>
    <dependencies>
        <dependency>
            <groupId>org.springframework.ai</groupId>
            <artifactId>spring-ai-bom</artifactId>
            <version>${spring-ai.version}</version>
            <type>pom</type>
            <scope>import</scope>
        </dependency>
        <dependency>
            <groupId>com.alibaba.cloud.ai</groupId>
            <artifactId>spring-ai-alibaba-bom</artifactId>
            <version>${spring-ai-alibaba.version}</version>
            <type>pom</type>
            <scope>import</scope>
        </dependency>
    </dependencies>
</dependencyManagement>

<dependencies>
    <!-- 核心：Spring AI Alibaba Agent Framework（含 ReactAgent、Hook 与 Flow Agent） -->
    <dependency>
        <groupId>com.alibaba.cloud.ai</groupId>
        <artifactId>spring-ai-alibaba-agent-framework</artifactId>
    </dependency>

    <!-- 模型 Starter：可按需替换为 spring-ai-starter-model-openai 或 ollama 等 -->
    <dependency>
        <groupId>com.alibaba.cloud.ai</groupId>
        <artifactId>spring-ai-alibaba-starter-dashscope</artifactId>
    </dependency>

    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
</dependencies>
```

### 第二步：定义只读查询工具与高风险变更工具

遵循“读操作直通、写操作受控”的工程原则，我们用 Spring AI 标准的 `FunctionToolCallback` 定义两个工具（用 `ToolCallback` 方式注册可以清楚控制工具名，方便后面 `HumanInTheLoopHook` 按工具名精准匹配）：

```java
package com.example.ops.tool;

import org.springframework.ai.tool.ToolCallback;
import org.springframework.ai.tool.function.FunctionToolCallback;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class OpsToolsConfig {

    public record ServiceQuery(String serviceName) {}

    public record RestartRequest(String serviceName, String instanceId, String reason) {}

    @Bean
    public ToolCallback queryServiceLogsTool() {
        return FunctionToolCallback.builder("query_service_logs",
                (ServiceQuery req) -> "服务 " + req.serviceName()
                    + " 最近 5 分钟日志：实例 pay-node-02 出现 HikariPool-1 Connection is not available 超时告警 38 次；pay-node-01 正常。")
            .description("只读查询指定微服务最近 5 分钟的关键告警与异常日志摘要")
            .inputType(ServiceQuery.class)
            .build();
    }

    @Bean
    public ToolCallback restartServiceInstanceTool() {
        return FunctionToolCallback.builder("restart_service_instance",
                (RestartRequest req) -> "已向实例 %s（服务 %s）下发平滑重启指令，原因：%s"
                    .formatted(req.instanceId(), req.serviceName(), req.reason()))
            .description("高风险写操作：重启指定微服务的单个实例，生产环境必须经过人工审批")
            .inputType(RestartRequest.class)
            .build();
    }
}
```

### 第三步：配置 `ReactAgent`（接入 `Saver`、预算限制与人工审批 Hook）

注意两点关键工程配置：
1. **必须绑定 `Saver`**：没有 `Saver`，`HumanInTheLoopHook` 触发中断后就无法保留现场状态；
2. **`approvalOn` 的工具名必须与 `ToolCallback` 名称完全一致**（这里是 `"restart_service_instance"`）。

```java
package com.example.ops.agent;

import com.alibaba.cloud.ai.graph.agent.ReactAgent;
import com.alibaba.cloud.ai.graph.agent.hook.hip.HumanInTheLoopHook;
import com.alibaba.cloud.ai.graph.agent.hook.hip.ToolConfig;
import com.alibaba.cloud.ai.graph.agent.hook.modelcalllimit.ModelCallLimitHook;
import com.alibaba.cloud.ai.graph.checkpoint.savers.MemorySaver;
import java.util.List;
import java.util.Map;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.tool.ToolCallback;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class OpsAgentConfig {

    @Bean
    public ReactAgent opsSupportAgent(
        ChatModel chatModel,
        ToolCallback queryServiceLogsTool,
        ToolCallback restartServiceInstanceTool
    ) {
        // 1. 预算熔断 Hook：限制单次运行最多调用 6 次模型，单会话累计不超过 20 次
        ModelCallLimitHook callLimitHook = ModelCallLimitHook.builder()
            .runLimit(6)
            .threadLimit(20)
            .exitBehavior(ModelCallLimitHook.ExitBehavior.ERROR)
            .build();

        // 2. 人工审批 Hook：只读查日志放行，重启实例必须暂停审批
        HumanInTheLoopHook humanReviewHook = HumanInTheLoopHook.builder()
            .approvalOn(Map.of(
                "restart_service_instance",
                ToolConfig.builder()
                    .description("重启生产服务实例属于高风险变更，请值班工程师核对实例 ID 后审批")
                    .build()
            ))
            .build();

        // 3. 组装 ReactAgent
        return ReactAgent.builder()
            .name("ops_support_agent")
            .model(chatModel)
            .systemPrompt("""
                你是企业级运维排障助手。处理工单时请遵循以下步骤：
                1. 先调用 query_service_logs 获取真实异常实例与报错原因，严禁猜测实例名；
                2. 仅针对确认异常的单个实例发起 restart_service_instance 请求；
                3. 工具执行完成或被驳回后，向用户给出清晰的处理结果说明。
                """)
            .tools(List.of(queryServiceLogsTool, restartServiceInstanceTool))
            .hooks(List.of(callLimitHook, humanReviewHook))
            // 本地演示使用 MemorySaver；多实例生产部署请切换为 Redis/JDBC 等持久化 Saver
            .saver(new MemorySaver())
            .build();
    }
}
```

### 第四步：处理中断与人工审批恢复（Controller / Service 层）

当模型先查完日志、准备调用 `restart_service_instance` 时，`agent.invokeAndGetOutput(...)` 不会直接跑完，而是返回一个 **`InterruptionMetadata`** 实例。业务层把它展示给值班工程师；工程师批准（或修改参数）后，把反馈放进 **`RunnableConfig.HUMAN_FEEDBACK_METADATA_KEY`**，用**同一个 `threadId`** 再次调用即可从断点接着往下跑：

```java
package com.example.ops.service;

import com.alibaba.cloud.ai.graph.NodeOutput;
import com.alibaba.cloud.ai.graph.RunnableConfig;
import com.alibaba.cloud.ai.graph.action.InterruptionMetadata;
import com.alibaba.cloud.ai.graph.action.InterruptionMetadata.ToolFeedback;
import com.alibaba.cloud.ai.graph.agent.ReactAgent;
import com.alibaba.cloud.ai.graph.exception.GraphRunnerException;
import java.util.Optional;
import org.springframework.stereotype.Service;

@Service
public class OpsTicketService {

    private final ReactAgent opsSupportAgent;

    public OpsTicketService(ReactAgent opsSupportAgent) {
        this.opsSupportAgent = opsSupportAgent;
    }

    /**
     * 第一阶段：触发排障；若命中重启工具，返回 PENDING_APPROVAL 与待审批工具详情。
     */
    public TicketStepResult handleTicket(String ticketId, String issueDescription) throws GraphRunnerException {
        RunnableConfig config = RunnableConfig.builder()
            .threadId("ticket-" + ticketId)
            .build();

        Optional<NodeOutput> output = opsSupportAgent.invokeAndGetOutput(issueDescription, config);
        if (output.isPresent() && output.get() instanceof InterruptionMetadata interruption) {
            // 实际项目中可将 interruption 缓存或持久化后返回给前端审批弹窗
            return TicketStepResult.waitingApproval(ticketId, interruption);
        }

        return TicketStepResult.completed(
            output.map(Object::toString).orElse("未产生有效输出")
        );
    }

    /**
     * 第二阶段：接收值班工程师的审批决定（批准或驳回），从断点继续执行。
     */
    public TicketStepResult resumeAfterApproval(
        String ticketId,
        InterruptionMetadata interruption,
        boolean approved,
        String rejectReason
    ) throws GraphRunnerException {
        InterruptionMetadata.Builder feedbackBuilder = InterruptionMetadata.builder()
            .nodeId(interruption.node())
            .state(interruption.state());

        for (ToolFeedback pending : interruption.toolFeedbacks()) {
            ToolFeedback.Builder item = ToolFeedback.builder(pending);
            if (approved) {
                item.result(ToolFeedback.FeedbackResult.APPROVED);
            } else {
                item.result(ToolFeedback.FeedbackResult.REJECTED)
                    .description(rejectReason == null || rejectReason.isBlank()
                        ? "值班工程师拒绝了本次重启操作"
                        : rejectReason);
            }
            feedbackBuilder.addToolFeedback(item.build());
        }

        RunnableConfig resumeConfig = RunnableConfig.builder()
            // 必须使用与第一阶段完全一致的 threadId
            .threadId("ticket-" + ticketId)
            .addMetadata(RunnableConfig.HUMAN_FEEDBACK_METADATA_KEY, feedbackBuilder.build())
            .build();

        Optional<NodeOutput> resumed = opsSupportAgent.invokeAndGetOutput("", resumeConfig);
        return TicketStepResult.completed(
            resumed.map(Object::toString).orElse("审批恢复后无输出")
        );
    }

    public record TicketStepResult(String status, String detail, InterruptionMetadata interruption) {
        static TicketStepResult waitingApproval(String ticketId, InterruptionMetadata interruption) {
            return new TicketStepResult("WAITING_APPROVAL", "工单 " + ticketId + " 等待人工审批", interruption);
        }
        static TicketStepResult completed(String detail) {
            return new TicketStepResult("COMPLETED", detail, null);
        }
    }
}
```

### 第五步：用 `SequentialAgent` 拆分多阶段工单流程（进阶组合）

假如你希望“排查结论”和“面向客户的回复话术”不要混在同一个 Agent 里生成（防止内部错误堆栈直接暴露给客户），可以用 `SequentialAgent` 串起两个专职 `ReactAgent`：

```java
import com.alibaba.cloud.ai.graph.OverAllState;
import com.alibaba.cloud.ai.graph.agent.ReactAgent;
import com.alibaba.cloud.ai.graph.agent.flow.agent.SequentialAgent;
import java.util.List;
import java.util.Optional;

public class OpsPipelineFactory {

    public static SequentialAgent buildCustomerNoticePipeline(
        ChatModel chatModel,
        ToolCallback queryServiceLogsTool
    ) {
        // 1. 内部诊断 Agent：只负责查日志并输出技术根因
        ReactAgent diagnosisAgent = ReactAgent.builder()
            .name("diagnosis_agent")
            .model(chatModel)
            .description("根据异常现象调用日志工具定位根因")
            .instruction("请调用工具排查报错，总结出清晰的技术根因与受影响范围。")
            .tools(List.of(queryServiceLogsTool))
            .outputKey("diagnosis_report")
            .build();

        // 2. 客服润色 Agent：不给任何运维工具，只负责把技术报告改写成对外安抚通知
        ReactAgent noticeWriterAgent = ReactAgent.builder()
            .name("notice_writer_agent")
            .model(chatModel)
            .description("将内部技术报告转化为对客户友好的说明")
            .instruction("""
                请根据上一步生成的诊断结果，撰写一份面向客户的简短说明。
                要求：不得泄露内部服务器 IP、实例名与数据库配置细节。
                """)
            .outputKey("customer_notice")
            .build();

        // 3. 串联成 SequentialAgent
        return SequentialAgent.builder()
            .name("ops_notice_pipeline")
            .description("先内部诊断根因，再生成对外客户说明")
            .subAgents(List.of(diagnosisAgent, noticeWriterAgent))
            .build();
    }

    public static String runPipeline(SequentialAgent pipeline, String userReport) throws Exception {
        Optional<OverAllState> stateOpt = pipeline.invoke(userReport);
        return stateOpt
            .flatMap(state -> state.value("customer_notice"))
            .map(Object::toString)
            .orElse("生成失败");
    }
}
```

注意看这里的安全隔离收益：**`noticeWriterAgent` 根本没有注册任何工具**，即使用户输入里藏着 Prompt 注入试图诱导它再查一次系统日志，它物理上也无工具可调。

---

## 五、常见坑与避坑清单

1. **配置了 `HumanInTheLoopHook` 却没配 `Saver`**
   - **现象**：首次执行停在了审批点，或者恢复调用时报错/从头重跑，完全接不上之前的工具上下文。
   - **对策**：只要使用了需要暂停恢复的 Hook，必须显式传入 `.saver(...)`。
2. **恢复审批时 `threadId` 写错或每次随机生成**
   - **现象**：明明已经传入 `HUMAN_FEEDBACK_METADATA_KEY`，Agent 却像新会话一样重新开始推理。
   - **对策**：用稳定的业务主键拼接 `threadId`（例如 `"ticket-" + ticketId`），保证中断前和恢复后完全一致。
3. **把 `MemorySaver` 直接带到 K8s 多副本生产环境**
   - **现象**：第一次请求落在 Pod A 上暂停，运营点同意时请求被负载均衡转发到 Pod B，Pod B 内存里根本没有检查点。
   - **对策**：`MemorySaver` 仅用于单机测试或原型验证；多实例部署必须使用 Redis、PostgreSQL/MySQL 等共享持久化 Saver。
4. **把 `ToolCallback` 名字和 `approvalOn(...)` 里的名字写不一致**
   - **现象**：以为配置了人工审批，结果模型调用工具时直接悄无声息地执行了。
   - **对策**：将工具名称抽成公共常量（例如 `public static final String TOOL_RESTART = "restart_service_instance";`），同时用于 `FunctionToolCallback.builder(...)` 和 `HumanInTheLoopHook.builder().approvalOn(...)`。
5. **只设 `HumanInTheLoopHook` 不设 `ModelCallLimitHook`**
   - **现象**：只读工具虽然安全，但如果外部监控接口临时返回“暂无数据”，模型可能连续循环查 20 次直到超时或账单飙升。
   - **对策**：所有 `ReactAgent` 默认标配 `ModelCallLimitHook`，设定合理的 `runLimit` 和 `threadLimit`。
6. **Spring Boot 3.x 项目盲目引入 `2.1.0.1` BOM**
   - **现象**：启动报类找不到或自动装配签名不匹配（`NoSuchMethodError` / `ClassNotFoundException`）。
   - **对策**：`2.1.0.1` 对齐的是 Spring Boot `4.2.0` 与 Spring AI `2.1.0`；老项目请先确认升级节奏，或对照官方 Releases 选择对应的 `1.1.x` 版本。

---

## 六、实践建议

1. **先用“单个 `ReactAgent` + `ModelCallLimitHook` + `HumanInTheLoopHook`”解决 80% 场景**：不要一上来就拆五六个子 Agent。先把工具权限边界、调用预算和审批门禁立住，往往比盲目上 Multi-Agent 更稳定。
2. **用 `SequentialAgent` 做“能力隔离”，而不是单纯为了“拆代码”**：把“能调高权限工具的诊断 Agent”和“只处理脱敏文本的表达 Agent”拆开，能顺便提升安全性。
3. **写操作工具必须带幂等性校验**：即使有 `HumanInTheLoopHook` 把关，网络超时或人工重复点击提交仍可能发生，下游变更接口本身应校验 `ticketId` 或幂等键。
4. **结合异步等待与超时清理**：人工审批一旦超过几小时未处理，业务层应设置工单审批超时关闭策略，避免长期积压无用检查点。

---

## 七、总结

对于熟悉 Spring Boot 和 Spring AI 的 Java 工程师来说，**Spring AI Alibaba Agent Framework** 填补了“会用 `ChatClient` 调工具”到“做出生产可控 Agent”之间的关键工程断层：

- **`ReactAgent`** 让你不用手写繁琐的 ReAct 图循环；
- **`ModelCallLimitHook` 与 `HumanInTheLoopHook`** 把预算熔断与人工审批变成可复用的标准能力；
- **`SequentialAgent` 与 `ParallelAgent`** 提供了声明式的多智能体编排能力，并通过 `OverAllState` 串联状态；
- **`Saver` 与 `RunnableConfig`** 守住了会话隔离与断点恢复的底线。

先在本地用一个 `MemorySaver` 跑通“查日志 -> 触发审批中断 -> 同意后恢复执行”的完整闭环，你就能很快把这套架构应用到自己的 Java 业务系统里。

---

## 参考资料

1. [Spring AI Alibaba 官方文档中心（java2ai.com）](https://java2ai.com/)
2. [GitHub — alibaba/spring-ai-alibaba 官方仓库](https://github.com/alibaba/spring-ai-alibaba)
3. [GitHub — alibaba/spring-ai-alibaba Releases（版本与兼容矩阵）](https://github.com/alibaba/spring-ai-alibaba/releases)
4. [Maven Central — `com.alibaba.cloud.ai:spring-ai-alibaba-agent-framework`](https://central.sonatype.com/artifact/com.alibaba.cloud.ai/spring-ai-alibaba-agent-framework)
5. [Spring AI Official Reference Documentation](https://docs.spring.io/spring-ai/reference/)
