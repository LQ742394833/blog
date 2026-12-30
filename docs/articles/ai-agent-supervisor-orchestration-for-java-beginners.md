---
title: AI Agent 主管编排入门：别让多 Agent 协作退化成没有指挥的群聊
description: 面向 Java 与 Spring Boot 开发者，讲清主管编排（Orchestrator-Workers）模式的任务拆解、指派、回传与收敛控制，以及如何用确定性代码守住多 Agent 协作的边界。
date: 2026-09-17
tags:
  - AI Agent
  - LLM
  - Multi-Agent
  - Spring AI
  - Tool Calling
  - LangGraph
category: Agent 架构与编排
domain: agent-architecture
level: L2-实战
articleType: practice
---

# AI Agent 主管编排入门：别让多 Agent 协作退化成没有指挥的群聊

用户提交一份 60 页的中英文混合采购合同，要求"审出风险、核对合规、翻译关键条款"。你上线了三个专职 Agent，结果它们各自为战：审合同的没等合规结果就开始写结论，合规检查重复审了两遍，翻译把模型编造的条款也翻了——三个都很努力，整体一团糟。

这就是多 Agent 协作缺了"指挥"的样子。主管编排（Supervisor / Orchestrator-Workers）是 Anthropic《Building Effective Agents》中明确定义的工作流模式：由一个中央模型动态拆分任务、分派给多个工作者模型，再汇总各自的结果。本文面向有 Java / Spring Boot 基础、刚接触多 Agent 开发的读者，讲清这个模式解决什么问题、什么时候该用，以及如何用确定性代码守住这条协作链路。

## 背景：固定流水线太死，自由协作太乱

给多 Agent 安排协作关系，最常见的两个起点都有问题。

**起点一：固定流水线**。把流程写死：审合同 → 查合规 → 翻译，按顺序执行。简单直接，但真实请求千变万化：

- 有的合同没有英文部分，翻译这一步白跑一次模型调用。
- 有的合同是租赁合同，合规检查项和采购合同完全不同。
- 有的请求只想要合规结论，却被迫等完整条流水线跑完。

**起点二：让 Agent 自由协商**。给每个 Agent 配一个"发消息给同事"的工具，让它们自己讨论。听起来智能，实际生产中经常退化成群聊：互相客气地转达、重复劳动、没人负责收口，消息轮数和 Token 成本完全失控。

主管编排在这两个极端之间：**协作结构由代码固定（谁是主管、有哪些 Worker、结果怎么回传），协作内容由主管模型动态决定（拆几个子任务、指派给谁、何时收敛）**。Anthropic 对 workflow 和 agent 的区分正好对应这一点：workflow 是通过预定义代码路径编排 LLM 和工具的系统；agent 是模型自主掌控流程的系统。主管编排属于前者——编排骨架在代码里，模型只在两个决策点上发言：怎么拆、何时停。

## 核心概念：主管、Worker 与三条流转规则

主管编排的角色结构：

| 角色 | 职责 | 类比 Java 团队 |
| --- | --- | --- |
| Supervisor（主管） | 理解请求，拆解子任务，指派 Worker，汇总结论 | 技术负责人 |
| Worker（工作者） | 只负责自己被指派的子任务，返回报告 | 专职工程师 |
| Orchestrator Loop（编排循环） | 执行指派、回传报告、控制轮次 | 项目管理流程 |

整条链路只有三条流转规则：

```text
用户请求
  -> 主管决策：拆解出本轮指派（可多个），或判定信息足够直接合成
  -> 编排循环执行指派：每个 Worker 拿到自己的任务描述与相关上下文
  -> Worker 报告回传主管（不传给其他 Worker）
  -> 主管基于全部报告继续拆解，或合成最终结论
```

**规则一：所有通信经过主管**。Worker 之间不互发消息，形成星型拓扑。这是主管编排与"自由协商"最本质的区别——通信路径从 N×N 降到 N×1，谁的报告、谁的决策全程可追溯。

**规则二：Worker 只拿局部上下文**。主管给每个 Worker 的不是整段对话，而是这个 Worker 完成任务所需的最小上下文。LangGraph 官方的 langgraph-supervisor 库专门提供了 `full_history` 与 `last_message` 两种消息历史模式，默认的 handoff 会把完整历史传给子代理——官方文档同时提醒，长对话时这样会让上下文迅速膨胀。上下文裁剪的详细做法可以参考本博客的《AI Agent 上下文交接入门》。

**规则三：收敛由决策加代码共同保证**。主管可以主动宣布"信息足够"并给出最终结论，但代码必须同时设硬性轮次上限。两者缺一不可：只有模型判定，遇到犹豫不决的主管会永远拆解下去；只有硬上限，任务可能在明明差一步时被掐断。

## 适用场景与不适用场景

### 适用场景

- **子任务无法预先确定**：Anthropic 给出的判断标准很明确——复杂到"无法预知需要哪些子任务"的场景。典型例子：对多个文件的修改任务（涉及哪些文件、每个文件改什么取决于具体请求）、从多个来源收集并分析信息的调研任务。
- **输入形态差异大**：合同类型、请求意图、涉及领域每次都不同，固定流水线必然出现大量空跑或漏跑。
- **Worker 专职化收益明显**：合同审查、合规检查、翻译各自需要不同的提示词和工具，拆开比一个巨型提示词更可维护。
- **需要完整审计链**：每轮谁被指派了什么、交回什么报告都有记录，出问题能定位到具体 Worker。

### 不适用场景

- **子任务可以预先确定**：每次都是"先查库再生成报告"，直接写普通工作流。Anthropic 反复强调的原则是"只在复杂度确实改善结果时才增加复杂度"——能预测子任务时硬上主管编排，是拿动态架构的模糊性换不存在的好处。
- **单个 Worker 就能完成的任务**：一次专注的模型调用加几个工具就够了，多 Agent 只是开销。
- **Worker 结果高度耦合、必须实时互相参考**：星型拓扑下 Worker 之间没有直接通信，如果子任务必须来回碰撞才能收敛，主管编排会退化成大量轮次，此时应该考虑别的工作流或重新划分 Worker 边界。
- **极低延迟要求**：主管决策、Worker 执行、汇总至少两到三轮模型调用，延迟天然高于单次调用。

## 工程落地：用 Java 编排合同处理主管

下面以开头的合同处理场景演示。延续本博客的一贯边界：**模型负责拆解与合成，Worker 注册、任务执行和轮次控制由 Java 代码负责**。

### 定义结构化协议

主管的决策必须是结构化输出，Java 代码才能执行；Worker 身份必须是有限枚举，主管不能指派一个不存在的角色：

```java
package com.llcode.blog.agent.supervisor;

import java.util.List;

/**
 * 主管可指派的 Worker 身份集合。
 *
 * <p>主管只能从这个枚举中选择执行者，不能凭空发明角色。</p>
 */
public enum WorkerType {
    CONTRACT_REVIEWER,   // 合同风险审查
    COMPLIANCE_CHECKER,  // 合规条款核对
    TRANSLATOR           // 关键条款翻译
}

/**
 * 主管的一次指派指令。
 *
 * @param worker 被指派的 Worker
 * @param taskDescription 任务描述，必须写清做什么、交付什么
 * @param requiredContext 该任务所需的最小上下文片段
 */
public record WorkerAssignment(
    WorkerType worker,
    String taskDescription,
    String requiredContext
) {
}

/**
 * Worker 回传的报告。
 *
 * @param worker 执行者
 * @param taskDescription 对应的任务描述，用于审计对账
 * @param report 报告正文
 */
public record WorkerReport(
    WorkerType worker,
    String taskDescription,
    String report
) {
}

/**
 * 主管的结构化决策。
 *
 * @param assignments 本轮指派清单，done 为 true 时应为空
 * @param done 是否信息足够、可以合成最终结论
 * @param synthesis 最终结论，仅 done 为 true 时有值
 */
public record SupervisorDecision(
    List<WorkerAssignment> assignments,
    boolean done,
    String synthesis
) {
}

/**
 * Worker 统一接口，所有专职 Agent 都按此契约接入注册表。
 */
public interface AgentWorker {

    /**
     * 声明本 Worker 对应的指派类型。
     *
     * @return Worker 类型标识
     */
    WorkerType type();

    /**
     * 执行主管指派的子任务。
     *
     * @param taskDescription 任务描述，说明做什么、交付什么
     * @param context 与本任务相关的最小上下文片段
     * @return 报告正文
     */
    String execute(String taskDescription, String context);
}

/**
 * 主管编排的最终产出。
 *
 * @param synthesis 最终结论，未收敛时为空
 * @param reports 全部 Worker 报告，用于审计
 * @param converged 是否在轮次上限内正常收敛
 */
public record SupervisorResult(
    String synthesis,
    List<WorkerReport> reports,
    boolean converged
) {
    /**
     * 构造未收敛结果：不伪造结论，如实携带已收集的报告。
     */
    public static SupervisorResult unconverged(List<WorkerReport> reports) {
        return new SupervisorResult(null, reports, false);
    }
}
```

### Worker 注册表：指派必须是确定性查找

```java
package com.llcode.blog.agent.supervisor;

import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * Worker 注册表。
 *
 * <p>主管的指派只能落到这里登记过的 Worker 上，核心协作对象是
 * 各 AgentWorker 实现与编排循环。</p>
 */
@Component
public class WorkerRegistry {

    private final Map<WorkerType, AgentWorker> workers;

    public WorkerRegistry(List<AgentWorker> registered) {
        this.workers = registered.stream()
            .collect(Collectors.toUnmodifiableMap(AgentWorker::type, Function.identity()));
    }

    /**
     * 按类型获取 Worker。
     *
     * @param type 主管指派的 Worker 类型
     * @return 对应的 Worker 实例
     * @throws IllegalStateException 指派了未注册的 Worker 类型时抛出
     */
    public AgentWorker get(WorkerType type) {
        AgentWorker worker = workers.get(type);
        if (worker == null) {
            throw new IllegalStateException("指派了未注册的 Worker：" + type);
        }
        return worker;
    }
}
```

### 编排循环：拆解、执行、回传、收敛

```java
package com.llcode.blog.agent.supervisor;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.List;

/**
 * 合同处理主管编排器。
 *
 * <p>核心协作对象：主管决策使用的 ChatClient、WorkerRegistry。
 * 模型负责拆解与合成，轮次上限与执行顺序由本类以确定性代码控制。</p>
 */
@Component
public class ContractSupervisorOrchestrator {

    private static final int MAX_ROUNDS = 4;

    private final ChatClient supervisorChatClient;
    private final WorkerRegistry registry;

    public ContractSupervisorOrchestrator(ChatClient supervisorChatClient, WorkerRegistry registry) {
        this.supervisorChatClient = supervisorChatClient;
        this.registry = registry;
    }

    /**
     * 执行主管编排循环，产出最终结论。
     *
     * <p>业务约束：最多 {@value MAX_ROUNDS} 轮；达到上限仍未收敛时
     * 返回未收敛结果，由上层决定转人工或告警，不做静默兜底。</p>
     *
     * @param userRequest 用户的原始请求
     * @return 最终结论与全部 Worker 报告
     */
    public SupervisorResult run(String userRequest) {
        List<WorkerReport> collected = new ArrayList<>();

        for (int round = 0; round < MAX_ROUNDS; round++) {
            SupervisorDecision decision = askSupervisor(userRequest, collected);

            // MAIN：主管判定信息足够，直接返回合成结论。
            if (decision.done()) {
                return new SupervisorResult(decision.synthesis(), collected, true);
            }

            // MAIN：逐条执行本轮指派；每个 Worker 只拿自己的任务描述与最小上下文。
            for (WorkerAssignment assignment : decision.assignments()) {
                String report = registry.get(assignment.worker())
                    .execute(assignment.taskDescription(), assignment.requiredContext());
                collected.add(new WorkerReport(assignment.worker(), assignment.taskDescription(), report));
            }
        }

        // MAIN：轮次耗尽仍未收敛，显式失败，不静默返回半成品。
        return SupervisorResult.unconverged(collected);
    }

    /**
     * 调用主管模型获取下一轮决策。
     *
     * @param userRequest 原始请求
     * @param collected 已收到的 Worker 报告
     * @return 结构化的主管决策
     */
    private SupervisorDecision askSupervisor(String userRequest, List<WorkerReport> collected) {
        return supervisorChatClient.prompt()
            .user("""
                你是合同处理主管，根据用户请求决定下一步：
                1. 信息足够时 done 为 true，并在 synthesis 给出最终结论；
                2. 否则给出本轮指派，可同时指派多个 Worker；
                Worker 只能选择 CONTRACT_REVIEWER、COMPLIANCE_CHECKER、TRANSLATOR；
                taskDescription 必须写清做什么、交付什么；requiredContext 只放与该任务相关的片段。
                已有报告不满足请求时，可以补充指派，不要重复已完成的任务。
                用户请求：%s
                已收到的报告：%s""".formatted(userRequest, collected))
            .call()
            .entity(SupervisorDecision.class);
    }
}
```

几个值得注意的工程细节：

- **编排骨架在代码里，模型决策只在两个点**：`askSupervisor` 是模型唯一发言的地方，产出"拆解（assignments）"或"收敛（done + synthesis）"两种决策；执行顺序、报告回传、轮次上限全是普通 Java 循环。这正是 Anthropic 所说的 workflow 形态，边界可控。
- **Worker 身份是枚举，不是自由文本**：主管"发明"一个不存在的角色时，`WorkerRegistry.get` 直接抛异常暴露问题，而不是静默返回空报告。
- **报告带任务描述一起归档**：`WorkerReport` 里保留 `taskDescription`，事后审计能把"主管要了什么"和"Worker 交了什么"对上账。

### 一个典型的 Worker 实现

每个 Worker 是一次专注的模型调用，提示词只服务自己的职责：

```java
package com.llcode.blog.agent.supervisor;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.stereotype.Component;

/**
 * 合同风险审查 Worker。
 *
 * <p>只负责识别风险条款，不关心合规核对或翻译，核心协作对象
 * 是 Worker 专用的 ChatClient。</p>
 */
@Component
public class ContractReviewerWorker implements AgentWorker {

    private final ChatClient chatClient;

    public ContractReviewerWorker(ChatClient chatClient) {
        this.chatClient = chatClient;
    }

    /**
     * 执行合同风险审查子任务。
     *
     * @param taskDescription 主管给出的任务描述
     * @param context 与本任务相关的合同片段
     * @return 风险审查报告
     */
    @Override
    public String execute(String taskDescription, String context) {
        return chatClient.prompt()
            .user("""
                你是合同风险审查员。只做一件事：识别合同中的风险条款。
                每条风险必须引用条款原文，不确定的内容明确标注"待人工确认"。
                任务：%s
                合同片段：%s""".formatted(taskDescription, context))
            .call()
            .content();
    }
}
```

Worker 返回报告前不做全局合成，也不调用其他 Worker——这两个动作都是主管的职责。另外要提醒：主管合成的最终结论如果会触发写操作（创建工单、发送通知），仍然要走本博客《AI Agent 计划校验入门》里的确定性校验，主管的判断不能替代业务规则。

## 与相关机制的区别：别把三件事混成一件

本博客已有多篇多 Agent 协作的文章，它们和主管编排解决的是不同环节的问题：

| 机制 | 拓扑 | 回答的问题 | 典型场景 |
| --- | --- | --- | --- |
| 主管编排 | 星型，主管集中通信 | 这次请求该拆成哪些子任务 | 动态多步骤处理 |
| 上下文交接 | 平级，控制权转移 | Agent 之间如何移交任务与上下文 | 会话转给另一个 Agent 接手 |
| 多 Agent 结果仲裁 | 并行，结果汇聚 | 固定并行任务的结论冲突听谁的 | 多路检索结果的合并裁决 |

区分的关键在于"子任务清单从哪来"：主管编排的子任务是**主管模型按请求动态生成的**；结果仲裁面对的是**预先确定的并行任务**（比如同一问题发给多个 Agent），只解决结论冲突；上下文交接解决的是**控制权转移时的上下文裁剪**，转移完成后通常不再回来。生产系统里三者经常组合：主管动态拆解并指派，各 Worker 并行执行，结果先仲裁再合成。

## 常见坑

### 1. 子任务明明固定，硬要上主管编排

每次请求的步骤都一样，却让主管每轮重新"思考"一遍怎么拆——多出模型调用的成本和不确定性，拆解质量还可能波动。**修正方式**：能写死的流程就写代码。用 Anthropic 的判断标准自查：子任务是否真的无法预知。

### 2. 允许 Worker 互相喊话

给每个 Worker 配上"联系同事"的工具，通信路径立刻从 N 条涨到 N² 条，轮次和 Token 成本失控，还没有人负责收口。**修正方式**：所有通信走主管，保持星型拓扑。

### 3. 把完整对话转发给每个 Worker

主管把全部历史塞进任务描述，长对话下每个 Worker 的上下文都被无关内容撑爆，成本高、注意力还容易跑偏。LangGraph 的 supervisor 默认 handoff 就传完整历史，官方为此提供了 `last_message` 等精简模式。**修正方式**：`requiredContext` 只放该任务需要的片段，报告回传也只要结论。

### 4. 没有轮次上限，主管无限拆解

主管每轮都觉得"再补一个检查更稳妥"，任务永远不收敛。**修正方式**：`MAX_ROUNDS` 之类的硬上限必须由代码持有；超限显式返回未收敛状态，转人工或告警，不静默放行。

### 5. 任务描述含糊，Worker 自由发挥

主管写"检查一下合规"，Worker 不知道查哪个领域、按什么标准、交付什么格式，报告自然没法用。**修正方式**：把"做什么、交付什么"写进主管提示词的硬要求，并在 Worker 提示词里重申自己的职责边界。

### 6. 主管合成的结论直接进入执行

主管说"一切合规，可以签署"，系统就自动发通知、归档。主管的合成只是模型判断，不是业务验收。**修正方式**：结论触发副作用前过确定性校验和完成条件验证，失败显式暴露。

## 实践建议

1. 先问"子任务能否预知"，再决定是否引入主管编排；能写死就写死，这是成本最低的正确架构。
2. Worker 身份用枚举或注册表管理，指派走确定性查找，杜绝模型发明角色。
3. 每个 Worker 的提示词只服务单一职责，报告必须可审计（谁、被要求做什么、交回什么）。
4. 上下文按需分发：任务描述写清交付物，`requiredContext` 只放相关片段。
5. 轮次上限、执行顺序、失败暴露全部由代码持有，模型只在拆解与合成两个决策点发言。
6. 统计每轮指派数量、重复指派率和收敛轮数，用数据判断主管提示词是否需要优化。
7. LangGraph 生态中 supervisor 现在多通过 tool calling 实现，Spring AI 的 Tool Calling 同样能做到——主管的"指派"本身就可以定义成工具，由应用侧执行；选择哪种形态以团队对上下文工程的可控性为准。

## 总结

主管编排的本质，是把多 Agent 协作从"互相喊话"收拢成"一个指挥、多条专线"：协作结构由代码固定，协作内容由主管模型动态决定。工程上要守住四条边界：

- 所有通信经过主管，Worker 之间不建立直接连接。
- Worker 只拿最小上下文和明确交付物，报告带任务描述归档。
- 收敛靠"主管判定 + 代码轮次上限"双保险，超限显式失败。
- 模型只在拆解与合成两个点发言，Worker 注册与执行由 Java 代码持有。

守住这条边界，主管编排才是可控的多 Agent 协作骨架，而不是一张随时失控的群聊网。

## 参考资料

- [Anthropic：Building Effective Agents](https://www.anthropic.com/engineering/building-effective-agents)
- [langchain-ai/langgraph-supervisor（GitHub 官方仓库）](https://github.com/langchain-ai/langgraph-supervisor)
- [LangGraph 文档：Multi-agent architectures](https://langchain-ai.github.io/langgraph/concepts/multi_agent/)
- [Spring AI Reference：Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
