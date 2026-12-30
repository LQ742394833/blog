---
title: AI Agent 无进展循环检测入门：别只靠最大轮次阻止工具空转
description: 面向 Java 与 Spring Boot 初学者，讲清如何识别 Agent 重复动作、重复观察和目标无进展，并用确定性状态指纹及时终止工具循环。
date: 2026-08-01
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - Agent Loop
category: Agent 架构与编排
domain: agent-architecture
level: L3-进阶
articleType: deep-dive
---

# AI Agent 无进展循环检测入门：别只靠最大轮次阻止工具空转

给 Agent 设置最大轮次，只能保证它最终会停，不能保证它在停止前没有白白调用十几次工具。

更实用的工程做法是同时判断两件事：**运行是否超过硬预算，以及最近几轮是否真正推进了目标**。本文以“订单异常排查 Agent”为例，介绍如何在 Java / Spring Boot 应用中记录动作、观察和进展证据，并在模型陷入重复调用时由后端确定性终止循环。

## 背景：会停止，不代表停止得足够早

假设用户要求 Agent 排查订单 `SO20260801001` 为什么没有发货。正常流程可能是：

```text
查询订单
  -> 发现已支付但未出库
  -> 查询仓库任务
  -> 发现库存锁定失败
  -> 查询库存
  -> 给出原因和处理建议
```

异常情况下，模型可能反复执行：

```text
第 1 轮：queryOrder(orderNo=SO20260801001)
第 2 轮：queryOrder(orderNo=SO20260801001)
第 3 轮：queryOrder(orderNo=SO20260801001, includeItems=true)
第 4 轮：queryOrder(orderNo=SO20260801001, includeItems=false)
```

即使最大轮次设为 10，这次运行仍会浪费多次模型调用和工具调用。更麻烦的是，后三次参数并不完全相同，单纯比较整段 JSON 也未必能识别它们都没有带来新信息。

这类问题通常称为“无进展循环”：Agent 仍在行动，但观察结果没有增加解决目标所需的有效信息，任务状态也没有向完成方向移动。

## 核心概念：硬上限与无进展检测不是一回事

### 1. 硬上限负责兜底

硬上限通常包括：

- 最大模型轮次；
- 最大工具调用次数；
- 最长运行时间；
- 最大 Token 或费用预算；
- 单个工具的重试次数。

它们回答的是“最多允许消耗多少资源”。无论无进展检测是否准确，生产环境都必须保留这些上限。

### 2. 无进展检测负责提前止损

无进展检测回答的是“最近的动作是否让任务更接近完成”。常见信号包括：

- 连续调用相同工具，关键业务参数相同；
- 工具连续返回相同业务状态或相同版本号；
- Agent 没有新增事实、没有完成计划步骤；
- 同一种可预期业务错误连续出现；
- 模型只改写参数形式，没有改变业务查询范围。

它不是让模型评价自己有没有进展，而是由应用根据结构化运行状态作判断。

### 3. 状态指纹用于比较业务语义

状态指纹是对“本轮真正影响决策的信息”生成的稳定标识。例如订单查询动作可以只纳入：

```text
工具名 + 租户范围 + 订单号
```

工具观察可以只纳入：

```text
业务状态 + 数据版本 + 关键错误码
```

不要直接对完整 Prompt、时间戳、追踪号或原始 JSON 求哈希。这些字段每轮都可能变化，却不代表业务有进展。

## 适用场景与不适用场景

### 适合使用

- Agent 会自主选择多个只读查询工具；
- 同一目标允许多轮 Tool Calling；
- 工具结果中存在稳定的业务状态、版本号或错误码；
- 运行成本、延迟或下游限流需要严格控制；
- 需要解释 Agent 为什么提前停止并支持审计。

### 不适合直接套用

- 固定步骤的审批、结算或数据迁移流程，这类场景应优先使用确定性工作流；
- 流式搜索、分页遍历等预期会重复调用同一工具的场景，除非把页码或游标纳入进展证据；
- 工具结果本身不稳定且没有业务版本标识的场景，应先改造工具契约；
- 需要探索多个相似候选的研究任务，不能仅凭工具名相同就判定无进展；
- 写操作尚未具备幂等、审批和状态核对能力的场景，不能依靠循环检测弥补副作用风险。

## 工程设计：每轮至少记录四类信息

| 信息 | 示例 | 用途 |
| --- | --- | --- |
| 动作 | `queryOrder`、订单号 | 判断是否重复执行同一业务动作 |
| 观察 | `PAID`、数据版本 `42` | 判断工具是否返回新事实 |
| 进展证据 | 完成步骤 `CHECK_ORDER` | 判断计划是否向前推进 |
| 停止原因 | `NO_PROGRESS` | 审计、监控和用户解释 |

不要只保存自然语言日志。结构化字段才能用于稳定判断、自动测试和指标统计。

## Java 落地：定义可审计的运行状态

下面的示例不绑定具体 Agent 框架。Spring AI 可以负责模型调用和工具执行，循环预算与无进展策略仍由应用层管理。

### 第一步：定义轮次记录

```java
import java.util.Set;

/**
 * Agent 单轮执行记录。
 *
 * <p>用于保存本轮动作、工具观察与已经完成的计划步骤，
 * 供无进展检测、链路审计和离线评估共同使用。</p>
 *
 * @param round 当前轮次，从 1 开始
 * @param actionFingerprint 动作的稳定业务指纹
 * @param observationFingerprint 工具观察的稳定业务指纹
 * @param completedSteps 当前任务已经完成的计划步骤集合
 */
public record AgentRoundRecord(
        int round,
        String actionFingerprint,
        String observationFingerprint,
        Set<String> completedSteps) {
}
```

`completedSteps` 保存截至当前轮已经完成的步骤，而不是只保存本轮声明的步骤。这样可以直接比较前后两个集合是否增长。

### 第二步：在业务工具边界生成指纹

```java
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/**
 * 订单排查 Agent 的业务状态指纹工厂。
 *
 * <p>只纳入影响排查决策的稳定字段，避免时间戳、追踪号和展示文案
 * 让相同业务状态在每轮产生不同指纹。</p>
 */
public class OrderDiagnosisFingerprintFactory {

    /**
     * 生成订单查询动作指纹。
     *
     * @param tenantId 后端可信上下文中的租户标识
     * @param orderNo 待查询订单编号
     * @return 可用于重复动作比较的 SHA-256 指纹
     */
    public String actionFingerprint(String tenantId, String orderNo) {
        return sha256("queryOrder|" + tenantId + "|" + orderNo);
    }

    /**
     * 生成订单查询观察指纹。
     *
     * @param result 订单工具返回的最小业务结果
     * @return 可用于新事实比较的 SHA-256 指纹
     */
    public String observationFingerprint(OrderQueryResult result) {
        return sha256(result.status() + "|" + result.dataVersion() + "|" + result.errorCode());
    }

    /**
     * 对稳定业务文本生成 SHA-256 指纹。
     *
     * @param value 已按业务规则拼接的稳定文本
     * @return 十六进制指纹
     */
    private String sha256(String value) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] bytes = digest.digest(value.getBytes(StandardCharsets.UTF_8));
            StringBuilder fingerprint = new StringBuilder(bytes.length * 2);
            for (byte current : bytes) {
                fingerprint.append(String.format("%02x", current & 0xff));
            }
            return fingerprint.toString();
        } catch (NoSuchAlgorithmException exception) {
            throw new IllegalStateException("当前 JDK 不支持 SHA-256", exception);
        }
    }
}
```

这里不把用户自然语言、模型生成的解释或工具返回的展示文案放入指纹。指纹必须由受控的业务字段生成，不能由模型自由填写。

### 第三步：检测连续无进展

```java
import java.util.List;

/**
 * Agent 连续无进展检测器。
 *
 * <p>当最近若干轮动作、观察和已完成步骤均未变化时，
 * 判定当前运行正在空转。该组件只作确定性比较，不调用模型。</p>
 */
public class AgentNoProgressDetector {

    private final int consecutiveRounds;

    /**
     * 创建无进展检测器。
     *
     * @param consecutiveRounds 触发终止所需的连续无进展轮数，必须大于零
     */
    public AgentNoProgressDetector(int consecutiveRounds) {
        if (consecutiveRounds <= 0) {
            throw new IllegalArgumentException("连续无进展轮数必须大于零");
        }
        this.consecutiveRounds = consecutiveRounds;
    }

    /**
     * 判断最近轮次是否已经连续无进展。
     *
     * @param rounds 按执行顺序保存的轮次记录
     * @return 达到无进展阈值时返回 true，否则返回 false
     */
    public boolean shouldStop(List<AgentRoundRecord> rounds) {
        if (rounds.size() < consecutiveRounds + 1) {
            return false;
        }

        int startIndex = rounds.size() - consecutiveRounds;
        for (int index = startIndex; index < rounds.size(); index++) {
            AgentRoundRecord previous = rounds.get(index - 1);
            AgentRoundRecord current = rounds.get(index);

            // MAIN：动作、观察和已完成步骤都未变化，才算一轮没有业务进展。
            boolean unchanged = previous.actionFingerprint().equals(current.actionFingerprint())
                    && previous.observationFingerprint().equals(current.observationFingerprint())
                    && previous.completedSteps().equals(current.completedSteps());
            if (!unchanged) {
                return false;
            }
        }
        return true;
    }
}
```

这里选择“连续两轮或三轮无进展”通常比“首次重复立即终止”更稳妥，但阈值必须通过真实任务回放确定，不能凭经验写成所有业务通用的固定值。

### 第四步：把检测器放进 Agent 主循环

```java
import java.util.ArrayList;
import java.util.List;

/**
 * 订单异常排查 Agent 编排服务。
 *
 * <p>负责模型轮次、工具调用、无进展检测和硬预算控制，
 * 具体订单查询仍由受权限约束的业务工具完成。</p>
 */
public class OrderDiagnosisAgentService {

    private static final int MAX_ROUNDS = 8;

    private final AgentModelClient modelClient;
    private final AgentNoProgressDetector noProgressDetector;

    public OrderDiagnosisAgentService(AgentModelClient modelClient) {
        this.modelClient = modelClient;
        this.noProgressDetector = new AgentNoProgressDetector(2);
    }

    /**
     * 执行订单异常排查任务。
     *
     * @param goal 用户已经授权的排查目标
     * @return 正常完成或明确终止后的运行结果
     */
    public AgentRunResult run(String goal) {
        List<AgentRoundRecord> rounds = new ArrayList<>();

        for (int round = 1; round <= MAX_ROUNDS; round++) {
            AgentStepResult stepResult = modelClient.executeNextStep(goal, rounds);
            rounds.add(stepResult.roundRecord());

            if (stepResult.finished()) {
                return AgentRunResult.completed(stepResult.answer(), rounds);
            }

            // MAIN：先检测业务无进展，避免一直消耗到最大轮次才停止。
            if (noProgressDetector.shouldStop(rounds)) {
                return AgentRunResult.stopped(
                        "NO_PROGRESS",
                        "连续执行相同动作且没有获得新信息，需要补充条件或转人工处理",
                        rounds);
            }
        }

        return AgentRunResult.stopped(
                "MAX_ROUNDS_REACHED",
                "已达到本次任务最大执行轮次",
                rounds);
    }
}
```

`AgentModelClient`、`AgentStepResult` 和 `AgentRunResult` 是为了表达边界的项目级接口或 DTO，不对应某个 Spring AI 官方类。实际接入时，可以在 `AgentModelClient` 内使用 Spring AI `ChatClient`，也可以采用应用自行控制工具执行的方式。

Spring AI 官方文档当前说明：`ChatClient` 会注册 `ToolCallingAdvisor` 来处理完整工具执行生命周期；直接使用较底层的 `ChatModel` 时，工具不会自动执行，应用也可以自行驱动工具循环。具体 API 会随版本变化，编码前应核对项目所用版本的官方参考文档。

## 不要让模型担任唯一裁判

可以让模型输出“我认为已经获得新信息”，但不能把它作为唯一进展证据，原因包括：

- 模型可能把同一结果的改写误判为新事实；
- 模型无法可靠知道工具是否真的改变了业务状态；
- Prompt 注入可能诱导模型宣称任务仍需继续；
- 自评本身又增加一次模型调用和费用；
- 自然语言结论不利于稳定回归测试。

更稳妥的分工是：模型选择下一动作并组织答案，业务工具提供结构化事实，编排器依据确定性状态决定是否继续。

## 与最大轮次、超时和错误重试如何配合

| 机制 | 主要解决的问题 | 是否可以替代其他机制 |
| --- | --- | --- |
| 最大轮次 | 限制模型往返总次数 | 不可以 |
| 超时与取消 | 限制墙上时间并响应用户取消 | 不可以 |
| 工具重试策略 | 处理明确的临时故障 | 不可以 |
| 无进展检测 | 提前识别重复动作与重复观察 | 不可以 |
| 人工接管 | 处理缺少信息、高风险或规则外情况 | 不可以 |

正确关系是多层约束同时存在，而不是选其中一个。即使无进展检测有误判，最大轮次和超时仍是最后的资源边界；即使工具错误可重试，也必须阻止它演变成无进展循环。

## 常见坑

### 1. 对完整 JSON 求哈希

响应中的时间戳、耗时、追踪号每轮都不同，会让相同业务结果产生不同指纹。应该只选择影响下一步决策的稳定字段。

### 2. 只比较工具名称

分页查询、不同订单查询或不同时间范围查询都可能使用同一工具。必须同时比较关键业务参数和进展证据。

### 3. 首次重复就终止

某些工具存在读后确认、最终一致性等待等明确业务需求。应该按工具类型配置策略，并通过真实运行数据校准连续轮数。

### 4. 把可重试错误当成新进展

追踪号变化不代表故障已经恢复。错误观察指纹应基于稳定错误码、下游状态和业务版本，而不是异常文案。

### 5. 终止后仍让模型继续调用工具

停止决定必须由后端执行。编排器一旦判定 `NO_PROGRESS`，就不应只在 Prompt 中提醒模型，而应直接退出工具循环。

### 6. 用循环检测保护非幂等写操作

无进展检测发生在调用之后，无法撤销已经产生的副作用。写操作仍需审批、权限、幂等键、结果核对和审计。

### 7. 所有 Agent 共用一套指纹规则

订单排查、知识检索和代码修复的“进展”含义不同。指纹字段和完成步骤必须贴合具体任务，不能建立一个看似通用却失真的全局算法。

## 实践建议

1. 先保留最大轮次、超时、工具次数和费用预算，再增加无进展提前终止。
2. 从一个高频空转场景开始，基于真实链路记录设计业务指纹。
3. 工具结果增加稳定业务状态、数据版本和错误码，不要让编排器解析自然语言文案。
4. 对分页、轮询和最终一致性查询显式定义“进展字段”，例如游标推进或版本变化。
5. 记录 `runId`、轮次、工具名、动作指纹、观察指纹、停止原因和耗时，敏感参数不要进入日志。
6. 为正常多步执行、完全重复、参数轻微变化、分页推进、临时错误恢复分别建立回放测试。
7. 统计 `NO_PROGRESS` 占比和误判率；高频触发可能说明 Prompt、工具描述或工具返回契约存在问题。
8. 终止时告诉用户缺少什么信息或为什么转人工，不要伪造一个看似完整的最终答案。

## 建议补齐的测试

| 测试场景 | 预期结果 |
| --- | --- |
| 相同动作与观察连续出现 | 达到阈值后以 `NO_PROGRESS` 停止 |
| 工具相同但订单号不同 | 不判定为重复动作 |
| 动作相同但数据版本增长 | 视为获得新观察 |
| 已完成步骤集合增长 | 视为任务有进展 |
| 分页游标持续推进 | 不提前终止 |
| 时间戳和追踪号变化 | 不影响观察指纹 |
| 达到最大轮次但未连续重复 | 以 `MAX_ROUNDS_REACHED` 停止 |
| 写工具返回结果未知 | 不自动重试，进入状态核对或人工接管 |

## 总结

最大轮次只能回答“Agent 最晚什么时候停”，无进展检测则回答“它是否应该现在就停”。

一套可上线的 Agent 循环至少要做到：

- 用硬预算限制最坏资源消耗；
- 用业务动作指纹识别重复调用；
- 用观察指纹和完成步骤判断是否出现新事实；
- 由后端编排器执行停止决定；
- 对分页、轮询和写操作保留明确的业务例外；
- 把停止原因纳入日志、指标和回放测试。

不要让模型靠“再试一次”决定系统成本。先把可终止性变成确定性的应用规则，再逐步提高 Agent 的自主程度。

## 参考资料

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Anthropic：Building Effective Agents](https://www.anthropic.com/research/building-effective-agents)
- [LangGraph Java：GRAPH_RECURSION_LIMIT](https://docs.langchain.com/oss/java/langgraph/errors/GRAPH_RECURSION_LIMIT)（本次访问连接异常，具体配置请按项目版本核对官方文档）
