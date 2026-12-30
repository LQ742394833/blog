---
title: AI Agent 递归委派治理入门：别让子 Agent 一层层拆任务拖垮系统
description: 面向 Java 与 Spring Boot 初学者，讲清多 Agent 递归委派的深度、扇出、循环和全局预算问题，并给出服务端原子门禁实现思路。
date: 2026-11-25
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Multi-Agent
  - Tool Calling
category: Agent 架构与编排
domain: agent-architecture
level: L3-进阶
articleType: deep-dive
---

# AI Agent 递归委派治理入门：别让子 Agent 一层层拆任务拖垮系统

主管 Agent 把调研交给研究 Agent，研究 Agent 又把资料核验交给另一个 Agent，看起来只是合理分工。可是一旦每个子 Agent 都能继续委派，任务数量就可能按树形增长，甚至出现 `Planner -> Researcher -> Planner` 的循环。

本文解决一个具体工程问题：**在 Spring Boot 多 Agent 系统中，怎样允许必要的动态委派，同时限制整棵委派树的深度、扇出、总任务数、模型调用数和执行时间。**

## 一、为什么限制单个 Agent 的轮次还不够

先看一个“生成竞品分析报告”的任务：

```text
主管 Agent
├─ 市场研究 Agent
│  ├─ 搜索 Agent
│  └─ 数据核验 Agent
├─ 产品分析 Agent
│  ├─ 功能对比 Agent
│  └─ 定价核验 Agent
└─ 报告 Agent
   ├─ 图表 Agent
   └─ 审校 Agent
```

如果每个节点最多再创建 3 个子任务，委派 4 层最多会出现 `3 + 9 + 27 + 81 = 120` 个子任务。每个子任务即使只调用模型两轮，也可能产生大量模型和工具请求。

OpenAI Agents SDK 的 `max_turns` 能限制一次 Runner 运行中的模型调用轮次，超过后会抛出 `MaxTurnsExceeded`。但是 agents-as-tools 启动的嵌套 Agent 可以有自己的 `max_turns`。因此，父运行设置了 10 轮，不等于整棵委派树总共只能调用模型 10 次。

结论是：**局部轮次上限是保险丝，不是全局预算。** 根任务必须有一份所有后代共享、由服务端权威维护的委派账本。

## 二、小白先分清两种“交给另一个 Agent”

OpenAI Agents SDK 官方文档区分了两类多 Agent 编排方式：

| 方式 | 控制权 | 典型场景 | 委派图语义 |
| --- | --- | --- | --- |
| Handoff | 转移给接收 Agent | 把后续对话交给退款专员 | 活动 Agent 状态转移 |
| Agents as tools | 管理者仍保留控制权 | 主管调用研究员完成局部调研 | 父子调用 |

两者都可能继续触发新的 Agent，但不能混为一谈。Handoff 需要关注当前控制权和会话历史怎样转移；agent-as-tool 需要关注父子任务、结果汇总和嵌套运行预算。

Spring AI 的 Tool Calling 文档说明，`ToolCallingAdvisor` 可以管理工具调用循环，自定义循环可用于预算、审批和可观测性；`ToolContext` 可以携带不发送给模型的应用侧数据。它们提供了实现门禁的位置，但所查官方资料没有提供一个开箱即用的递归委派治理器。

本文后续的深度、扇出、全局预算和循环检测，都是基于这些扩展点设计的应用侧工程方案，不是框架自动具备的能力。

## 三、适用场景与不适用场景

### 适合动态委派

- 开放式技术调研，开始时无法确定要拆成多少个研究方向；
- 大型代码库分析，需要按模块动态分配 Worker；
- 复杂报告生成，需要并行收集证据再统一汇总；
- 故障排查，后续步骤取决于前一步观察结果。

### 不适合开放式递归

- 审批、支付、订单状态流转等步骤固定的业务流程；
- 合规要求必须经过确定节点的流程；
- 子任务数量可以在开发期明确枚举；
- 任何一步都可能产生不可逆高风险副作用。

对这些固定流程，应优先使用状态机、工作流引擎或代码编排。模型可以参与分类和生成建议，但不应自由决定下一层执行拓扑。Anthropic 与 Spring AI 的官方工程指南都建议从最简单的可行方案开始，仅在确有收益时增加 Agent 复杂度。

## 四、给整棵委派树设置五类硬边界

一份根任务预算至少应包含：

| 边界 | 回答的问题 | 示例 |
| --- | --- | --- |
| 最大深度 | 最长父子链允许多长 | 最多 3 层 |
| 单节点最大扇出 | 一个任务能直接创建几个子任务 | 最多 4 个 |
| 全局委派数 | 整棵树能创建多少个子任务 | 最多 20 个 |
| 全局模型调用数 | 所有父子运行合计可调用多少次模型 | 最多 60 次 |
| 根任务截止时间 | 所有后代最晚何时停止 | 10 分钟后 |

这些数字没有通用最佳值，应根据任务价值、平均分支数、模型成本和服务容量压测确定。硬边界必须存在于服务端，不能只写进 Prompt，因为模型输出不是权限或资源控制机制。

## 五、用 Java 建立服务端权威委派上下文

下面的 Java 8 示例描述一次即将发生的委派，以及整棵树共享的预算状态。示例使用内存并发原语讲清规则；多实例生产环境应改成数据库条件更新或 Redis 原子脚本。

```java
import java.time.Instant;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Agent 根任务共享的递归委派门禁。
 *
 * <p>适用于单个根任务允许多个 Agent 动态创建子任务的场景。
 * 核心协作对象是 Agent 编排器、委派工具和运行状态存储。</p>
 */
public final class DelegationGuard {

    private final int maxDepth;
    private final int maxChildrenPerTask;
    private final AtomicInteger remainingDelegations;
    private final AtomicInteger remainingModelCalls;
    private final Instant deadline;
    private final ConcurrentHashMap<String, AtomicInteger> childCounts =
            new ConcurrentHashMap<String, AtomicInteger>();
    private final Set<String> activeSubtasks =
            Collections.newSetFromMap(new ConcurrentHashMap<String, Boolean>());

    /**
     * 创建根任务级委派门禁。
     *
     * @param maxDepth 最大委派深度，根任务深度为零
     * @param maxChildrenPerTask 单个父任务允许创建的直接子任务数
     * @param maxDelegations 整棵委派树允许创建的子任务总数
     * @param maxModelCalls 根任务及全部子任务共享的模型调用总数
     * @param deadline 根任务绝对截止时间
     */
    public DelegationGuard(int maxDepth, int maxChildrenPerTask,
                           int maxDelegations, int maxModelCalls, Instant deadline) {
        this.maxDepth = maxDepth;
        this.maxChildrenPerTask = maxChildrenPerTask;
        this.remainingDelegations = new AtomicInteger(maxDelegations);
        this.remainingModelCalls = new AtomicInteger(maxModelCalls);
        this.deadline = deadline;
    }

    /**
     * 在启动子 Agent 前登记并校验一次委派。
     *
     * @param parentTaskId 父任务标识
     * @param targetAgent 目标 Agent 名称
     * @param goalFingerprint 由任务类型、资源标识和关键参数生成的稳定指纹
     * @param childDepth 子任务深度
     * @param ancestorAgents 当前任务祖先链上的 Agent 名称集合
     * @throws DelegationRejectedException 违反任一硬边界时抛出
     */
    public synchronized void acquireDelegation(String parentTaskId,
                                               String targetAgent,
                                               String goalFingerprint,
                                               int childDepth,
                                               Set<String> ancestorAgents) {
        // MAIN：所有校验与预算扣减必须处于同一个原子边界，避免并发超卖名额。
        if (!Instant.now().isBefore(deadline)) {
            throw new DelegationRejectedException("ROOT_DEADLINE_EXCEEDED");
        }
        if (childDepth > maxDepth) {
            throw new DelegationRejectedException("MAX_DEPTH_EXCEEDED");
        }
        if (ancestorAgents.contains(targetAgent)) {
            throw new DelegationRejectedException("DELEGATION_CYCLE_DETECTED");
        }

        AtomicInteger childCount = childCounts.get(parentTaskId);
        if (childCount == null) {
            childCount = new AtomicInteger();
            childCounts.put(parentTaskId, childCount);
        }
        if (childCount.get() >= maxChildrenPerTask) {
            throw new DelegationRejectedException("MAX_FAN_OUT_EXCEEDED");
        }

        String subtaskKey = parentTaskId + ":" + targetAgent + ":" + goalFingerprint;
        if (!activeSubtasks.add(subtaskKey)) {
            throw new DelegationRejectedException("DUPLICATE_SUBTASK_DETECTED");
        }
        if (remainingDelegations.get() <= 0) {
            activeSubtasks.remove(subtaskKey);
            throw new DelegationRejectedException("GLOBAL_DELEGATION_BUDGET_EXHAUSTED");
        }

        childCount.incrementAndGet();
        remainingDelegations.decrementAndGet();
    }

    /**
     * 在每次实际调用模型前扣减全局模型调用预算。
     *
     * @throws DelegationRejectedException 模型调用预算耗尽时抛出
     */
    public void acquireModelCall() {
        int remaining = remainingModelCalls.getAndDecrement();
        if (remaining <= 0) {
            remainingModelCalls.incrementAndGet();
            throw new DelegationRejectedException("GLOBAL_MODEL_CALL_BUDGET_EXHAUSTED");
        }
    }
}

/**
 * 委派门禁拒绝异常，用于向编排层返回稳定的终止原因。
 */
final class DelegationRejectedException extends RuntimeException {

    /**
     * 创建委派拒绝异常。
     *
     * @param reason 稳定的机器可读拒绝原因
     */
    DelegationRejectedException(String reason) {
        super(reason);
    }
}
```

`synchronized` 只能保证当前 JVM 内原子性。水平扩展后，预算和委派边必须落入共享存储，并在一个事务中完成“检查、登记边、扣减预算”。否则两个实例可能同时看到最后一个名额并都启动子 Agent。

## 六、循环检测不能只比较 Agent 名称

递归失控有两种形式：

### 1. 结构环

例如祖先链是 `Planner -> Researcher`，Researcher 又要委派给 Planner。此时通过祖先 Agent 链即可在执行前拒绝。

### 2. 语义重复

两个 Agent 名称不同，却反复处理同一个目标：

```text
Researcher：核验订单 1001 是否已支付
Verifier：检查订单 1001 的支付状态
```

只比较 Agent 名称发现不了这种重复。更稳定的办法是用后端已知字段生成 `goalFingerprint`，例如：

```text
任务类型 + 租户标识 + 资源类型 + 资源标识 + 关键约束版本
```

不要把整段自然语言直接做哈希，也不要只让模型判断“两个任务是不是一样”。自然语言改写会产生不同哈希，模型判断又不够稳定。指纹应来自结构化、可测试的业务字段。

## 七、在 Spring AI 工具边界执行门禁

可以把 `DelegationGuard` 作为服务端对象放入 `ToolContext`，在真正启动子 Agent 的委派工具中取出。它不应成为模型可编辑的工具参数。

```java
import org.springframework.ai.chat.model.ToolContext;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;

/**
 * 受递归预算约束的研究 Agent 委派工具。
 */
public class ResearchAgentTool {

    private final ResearchAgentClient researchAgentClient;

    /**
     * 创建研究 Agent 委派工具。
     *
     * @param researchAgentClient 受控的研究 Agent 客户端
     */
    public ResearchAgentTool(ResearchAgentClient researchAgentClient) {
        this.researchAgentClient = researchAgentClient;
    }

    /**
     * 校验委派边界后启动研究子任务。
     *
     * @param topic 结构化研究主题
     * @param toolContext 服务端注入的运行上下文
     * @return 子任务受理结果
     */
    @Tool(description = "把一个边界清晰的资料核验任务交给研究 Agent")
    public ResearchTaskResult delegateResearch(
            @ToolParam(description = "需要核验的具体主题") String topic,
            ToolContext toolContext) {
        DelegationGuard guard = (DelegationGuard) toolContext.getContext()
                .get("delegationGuard");
        DelegationRequest request = (DelegationRequest) toolContext.getContext()
                .get("delegationRequest");

        // MAIN：门禁通过前不得创建线程、发消息或调用子 Agent 模型。
        guard.acquireDelegation(
                request.getParentTaskId(),
                "research-agent",
                request.getGoalFingerprint(),
                request.getChildDepth(),
                request.getAncestorAgents());

        return researchAgentClient.execute(topic, guard);
    }
}
```

示例中的 `DelegationRequest`、`ResearchTaskResult` 和 `ResearchAgentClient` 是业务类型，需按项目现有模型实现。关键不在类名，而在门禁顺序：**先原子登记并扣减预算，再启动子 Agent。**

## 八、预算耗尽后要结构化停止

不要只返回“调用失败”，否则上层 Agent 可能换一种措辞再次委派。建议把停止原因固定为枚举：

| 停止原因 | 含义 | 上层可采取的动作 |
| --- | --- | --- |
| `MAX_DEPTH_EXCEEDED` | 委派链过深 | 用现有证据汇总 |
| `MAX_FAN_OUT_EXCEEDED` | 当前节点子任务过多 | 合并或排队剩余任务 |
| `GLOBAL_DELEGATION_BUDGET_EXHAUSTED` | 整棵树委派额度耗尽 | 输出未完成范围 |
| `GLOBAL_MODEL_CALL_BUDGET_EXHAUSTED` | 全局模型调用额度耗尽 | 停止继续推理 |
| `DELEGATION_CYCLE_DETECTED` | 命中祖先链 | 终止环路并记录路径 |
| `DUPLICATE_SUBTASK_DETECTED` | 同父节点重复任务 | 复用已有子任务结果 |
| `ROOT_DEADLINE_EXCEEDED` | 根任务已过截止时间 | 取消后代并返回部分结果 |

结构化停止结果还应携带已完成子任务摘要、未完成范围和根运行标识。不要返回伪造的默认答案，也不要吞掉异常后假装流程完整完成。

## 九、可观测性：把一次运行画成委派图

OpenAI Agents SDK 的 tracing 能记录 Agent、函数工具和 handoff span，handoff span 包含来源与目标 Agent，span 也有父子关系。这些数据适合还原委派图，但 tracing 本身不会阻止循环。

无论使用哪种框架，建议至少记录：

- `root_run_id`、`parent_task_id`、`child_task_id`；
- 来源 Agent、目标 Agent、委派类型；
- 当前深度、父节点子任务数、全局剩余委派数；
- `goal_fingerprint`、门禁结果和结构化停止原因；
- 子任务耗时、模型调用次数和 Token 用量；
- 本次运行的最大深度、最大扇出和总节点数。

Agent 名称、停止原因适合低基数指标；任务标识和指纹应进入日志或 Trace，不要放进指标标签。Prompt、凭据和完整业务参数也不应直接写入可观测数据。

## 十、常见坑

### 1. 把 `max_turns` 当作全局任务上限

它限制的是一次运行中的模型轮次。嵌套 Agent 可能有独立运行边界，全局仍需统一记账。

### 2. 只限制深度，不限制扇出

深度只有两层时，一个节点仍可能创建上百个并行任务。深度、扇出和总节点数必须同时限制。

### 3. 先启动子 Agent，再异步登记预算

门禁失败时成本和副作用已经发生。登记委派边与扣减预算必须在启动前完成。

### 4. 每个子 Agent 各持有一份预算副本

这会把“全局 20 次”变成每个节点各有 20 次。所有后代必须引用同一个根任务权威预算。

### 5. 只靠 tracing 发现循环

观测可以告诉你事故怎样发生，但不能代替执行前阻断。祖先链和重复子任务检查必须放在委派工具入口。

### 6. 预算耗尽后让模型自由决定是否继续

硬预算不是建议。模型可以决定如何汇总剩余信息，不能决定绕过资源上限。

## 十一、实践清单

1. 明确哪些 Agent 可以继续委派，默认禁止 Worker 再创建 Worker；
2. 区分 handoff 与 agent-as-tool，记录不同的控制权语义；
3. 为根任务设置深度、扇出、总委派数、模型调用数和绝对截止时间；
4. 在启动子 Agent 前原子检查并扣减共享预算；
5. 使用祖先链检测结构环，使用结构化业务字段检测重复子任务；
6. 预算与 Prompt 分离，通过服务端上下文传递；
7. 多实例环境使用共享存储和条件更新，避免预算超卖；
8. 对固定流程改用状态机或确定性工作流；
9. 记录委派图、最大深度、最大扇出、总节点数和停止原因；
10. 用并发和故障测试验证最坏任务数量不会突破上限。

## 十二、总结

多 Agent 的风险不只在某个 Agent 会不会答错，还在它能创建多少后续工作：

- Handoff 是控制权转移，agents-as-tools 是管理者保留控制权的父子调用；
- 局部 `max_turns` 不能替代整棵委派树的全局预算；
- 深度、扇出、总委派数、模型调用数和截止时间要共同生效；
- 循环检测既要看祖先链，也要识别结构化的重复子任务；
- 门禁必须发生在子 Agent 启动前，并在多实例环境中原子执行；
- 对步骤固定的业务流程，确定性编排通常比开放式递归更可靠。

记住一句话：**允许 Agent 拆任务之前，先决定整棵任务树最多能长多大。**

## 参考资料

- [OpenAI Agents SDK：Agent orchestration](https://openai.github.io/openai-agents-python/multi_agent/)
- [OpenAI Agents SDK：Running agents](https://openai.github.io/openai-agents-python/running_agents/)
- [OpenAI Agents SDK：Tools / Agents as tools](https://openai.github.io/openai-agents-python/tools/)
- [OpenAI Agents SDK：Handoffs](https://openai.github.io/openai-agents-python/handoffs/)
- [OpenAI Agents SDK：Tracing](https://openai.github.io/openai-agents-python/tracing/)
- [Anthropic：Building effective agents](https://www.anthropic.com/research/building-effective-agents)
- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference：Building Effective Agents](https://docs.spring.io/spring-ai/reference/api/effective-agents.html)
