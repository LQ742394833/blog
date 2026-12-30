---
title: AI Agent 运行状态机入门：任务取消后，别让异步回调把它重新跑起来
description: 面向 Java 与 Spring Boot 初学者，讲清 Agent 运行生命周期、合法状态迁移、终态保护与数据库乐观锁并发控制。
date: 2026-11-21
tags:
  - AI Agent
  - LLM
  - Spring AI
  - 状态机
  - 并发控制
category: Agent 架构与编排
domain: agent-architecture
level: L3-进阶
articleType: deep-dive
---

# AI Agent 运行状态机入门：任务取消后，别让异步回调把它重新跑起来

一个 Agent 任务可能先调用模型，再执行工具、等待审批、接收异步结果，最后完成或失败。只用一个 `status` 字段保存当前状态看似简单，但如果任何代码都能随意改它，很快就会出现这些问题：

- 用户已经取消任务，晚到的工具回调又把它改回 `RUNNING`；
- 一个节点标记成功，另一个节点随后又写入失败；
- 任务进入终态后，旧消息仍触发新的模型或工具调用；
- 两个实例同时推进同一个任务，后写入者覆盖先写入者的结果。

本文解决一个具体的 Agent 工程问题：**怎样在 Spring Boot 中把 Agent Run 建模为显式状态机，让每次迁移都满足业务规则，并用数据库并发控制阻止旧执行者覆盖新状态。**

## 一、为什么普通状态字段不够

很多项目最初会这样更新状态：

```java
agentRun.setStatus(AgentRunStatus.RUNNING);
agentRunRepository.save(agentRun);
```

这段代码只表达“想写成什么”，没有回答三个关键问题：

1. 当前状态是否允许迁移到目标状态？
2. 读取之后，是否已经有其他线程修改了任务？
3. 当前执行者是否仍有资格继续调用模型或工具？

Agent 比普通同步接口更容易暴露这个缺陷，因为一次运行会跨越多个模型请求、工具调用、消息队列和人工等待。一次请求结束不等于任务结束，内存里的对象也不等于数据库中的最新事实。

## 二、小白先理解：什么是运行状态机

状态机由三部分组成：

- **状态**：任务现在处于哪个阶段；
- **事件**：发生了什么，例如开始、等待审批、审批通过、取消；
- **迁移规则**：某个状态收到某个事件后，允许进入哪个状态。

一个简化的 Agent Run 可以这样表示：

```text
CREATED --开始--> RUNNING --需要人工处理--> WAITING
   |                  |                         |
   |                  |                         +--恢复--> RUNNING
   |                  +--成功--> SUCCEEDED
   |                  +--失败--> FAILED
   |                  +--取消--> CANCELLED
   +--取消--> CANCELLED
```

`SUCCEEDED`、`FAILED`、`CANCELLED` 是终态。进入终态后，不再允许回到执行态。这里最重要的不是画图，而是让代码和数据库都执行同一套规则。

## 三、适用场景与不适用场景

### 适合使用运行状态机

- Agent 包含多轮模型与工具调用；
- 任务可以暂停、恢复、审批或取消；
- 工具通过消息队列、Webhook 或轮询异步返回结果；
- 服务采用多实例部署，同一任务可能被不同节点处理；
- 需要向前端、审计系统和运维平台解释任务当前阶段。

### 不必引入复杂状态机框架

- 只是一次无工具的同步问答，请求结束即运行结束；
- 状态只有两三个，迁移关系稳定且可以在线性业务代码中清楚表达；
- 只需要展示进度百分比，没有暂停、恢复和并发推进；
- 希望靠状态机替代幂等、事务、权限或工具结果对账。

状态机解决“能不能从 A 到 B”，但不会自动解决工具副作用。发送邮件、扣款等操作仍需要幂等键、结果查询和明确的事务边界。

## 四、先定义最小而稳定的状态集合

不要为每个日志步骤创建状态。状态应当影响“下一步允许做什么”。

```java
/**
 * Agent 运行状态。
 *
 * <p>用于约束任务生命周期；终态一旦写入，不允许重新进入执行态。</p>
 */
public enum AgentRunStatus {
    CREATED,
    RUNNING,
    WAITING,
    SUCCEEDED,
    FAILED,
    CANCELLED;

    /**
     * 判断当前状态是否为不可逆终态。
     *
     * @return 已经结束返回 true，否则返回 false
     */
    public boolean isTerminal() {
        return this == SUCCEEDED || this == FAILED || this == CANCELLED;
    }
}
```

如果审批、定时等待和外部回调的恢复条件不同，应把等待原因放在独立字段中，例如 `waitReason`，不要继续膨胀成十几个难以维护的状态。

## 五、把迁移规则放在一个权威入口

状态不能散落在 Controller、消息消费者和 Tool 方法里随意赋值。应用服务应成为唯一迁移入口。

```java
/**
 * Agent 运行领域对象。
 *
 * <p>负责维护运行状态与版本号；核心协作对象是运行编排服务和持久化仓库。</p>
 */
@Entity
@Table(name = "agent_run")
public class AgentRun {

    @Id
    private Long id;

    @Enumerated(EnumType.STRING)
    private AgentRunStatus status;

    /**
     * 数据库乐观锁版本，用于识别并发写入和过期对象。
     */
    @Version
    private Long version;

    /**
     * 按业务规则迁移运行状态。
     *
     * @param targetStatus 目标状态
     * @throws IllegalStateException 当前迁移不合法时抛出
     */
    public void transitionTo(AgentRunStatus targetStatus) {
        // MAIN：终态不可逆，晚到的回调不能让已结束任务重新运行。
        if (status.isTerminal()) {
            throw new IllegalStateException("Agent 运行已结束，禁止继续迁移：" + status);
        }

        boolean allowed = status == AgentRunStatus.CREATED
                && (targetStatus == AgentRunStatus.RUNNING
                || targetStatus == AgentRunStatus.CANCELLED)
                || status == AgentRunStatus.RUNNING
                && (targetStatus == AgentRunStatus.WAITING
                || targetStatus == AgentRunStatus.SUCCEEDED
                || targetStatus == AgentRunStatus.FAILED
                || targetStatus == AgentRunStatus.CANCELLED)
                || status == AgentRunStatus.WAITING
                && (targetStatus == AgentRunStatus.RUNNING
                || targetStatus == AgentRunStatus.FAILED
                || targetStatus == AgentRunStatus.CANCELLED);

        if (!allowed) {
            throw new IllegalStateException(
                    "非法的 Agent 运行状态迁移：" + status + " -> " + targetStatus);
        }

        this.status = targetStatus;
    }
}
```

这段判断直接保留在核心方法中，因为规则规模较小、只服务于一条清晰业务主线。若状态和事件继续增长，再考虑迁移表或 Spring Statemachine；不要为了形式完整，一开始就引入复杂框架。

## 六、用事务与乐观锁阻止并发覆盖

`transitionTo` 只能校验当前 Java 对象，不能发现另一个实例已经修改数据库。实体上的 `@Version` 会让持久化层在更新时核对版本；旧版本写入会触发乐观锁失败，而不是静默覆盖新状态。

```java
/**
 * 推进 Agent 运行状态。
 *
 * @param runId 运行标识
 * @param targetStatus 目标状态
 * @throws IllegalStateException 运行不存在或迁移不合法时抛出
 * @throws ObjectOptimisticLockingFailureException 运行已被其他执行者推进时抛出
 */
@Transactional
public void advance(Long runId, AgentRunStatus targetStatus) {
    AgentRun agentRun = agentRunRepository.findById(runId)
            .orElseThrow(() -> new IllegalStateException("Agent 运行不存在：" + runId));

    // MAIN：业务合法性校验和状态持久化位于同一事务工作单元中。
    agentRun.transitionTo(targetStatus);
    agentRunRepository.save(agentRun);
}
```

假设节点 A、B 都读到 `RUNNING, version=7`：

1. A 先写入 `CANCELLED, version=8`；
2. B 再尝试写入 `SUCCEEDED, version=8`；
3. B 持有的旧版本已经失效，更新失败；
4. B 重新读取后看到终态，不再继续推进。

不要捕获乐观锁异常后无脑重试原更新。并发冲突意味着业务前提已经变化，应该重新读取状态，再判断当前事件是否仍然有效。

事务还应保持短小：先在短事务中取得执行资格并推进状态，提交后再调用模型或远程工具，结果返回后开启新的短事务落库。不要把耗时且不可控的网络调用包进数据库事务；本地事务也无法让模型服务、远程工具与业务数据库自动形成一个原子操作。

## 七、工具执行前也要检查运行资格

仅在回调落库时校验太晚。模型可能已经基于旧状态生成工具调用，因此应用在真正执行有副作用的工具前，还要读取权威运行状态。

```java
/**
 * 执行发送通知工具。
 *
 * @param request 工具请求参数
 * @param toolContext Spring AI 工具上下文，包含服务端写入的运行标识
 * @return 通知发送结果
 */
@Tool(description = "向指定业务联系人发送任务完成通知")
public String sendCompletionNotice(
        SendNoticeRequest request,
        ToolContext toolContext) {
    Long runId = (Long) toolContext.getContext().get("runId");
    AgentRun agentRun = agentRunRepository.findById(runId)
            .orElseThrow(() -> new IllegalStateException("Agent 运行不存在：" + runId));

    // MAIN：运行资格由服务端状态决定，不能相信模型参数中的状态声明。
    if (agentRun.getStatus() != AgentRunStatus.RUNNING) {
        throw new IllegalStateException(
                "当前状态禁止执行工具：" + agentRun.getStatus());
    }

    return noticeService.send(request);
}
```

Spring AI 官方文档明确：模型返回的是工具调用请求，真正执行工具的是应用。这个边界意味着应用有责任在执行点加入状态、权限和幂等校验。`runId` 应由服务端通过 `ToolContext` 等可信通道写入，不应让模型自由填写。

## 八、异步回调必须携带关联版本

只带 `runId` 的回调无法判断自己是否来自旧步骤。建议在派发异步工具时记录：

- `runId`：属于哪次运行；
- `stepId`：属于哪个执行步骤；
- `expectedRunVersion`：派发时看到的运行版本；
- `idempotencyKey`：重复回调如何去重；
- `expiresAt`：结果超过什么时间不再推进主流程。

回调到达后，先验证步骤仍是当前步骤、状态仍允许处理、版本或执行代次仍匹配，再保存结果。过期回调应记录为“已忽略的旧结果”，不能直接覆盖当前状态。

注意：如果工具已经产生外部副作用，忽略回调并不会撤销副作用。此时仍要按业务设计执行结果查询、对账或补偿。

## 九、什么时候需要 Spring Statemachine

Spring Statemachine 是 Spring 官方提供的通用状态机框架，支持状态、事件、守卫条件和动作等概念。以下情况可以评估引入：

- 状态与事件很多，迁移表已经难以人工审查；
- 多条业务线需要复用同一生命周期；
- 需要层级状态、并行区域或复杂守卫条件；
- 团队需要可视化迁移模型和集中监听。

但框架不会替你自动提供数据库唯一执行权、工具幂等或跨服务事务。简单 Agent 流程使用枚举、领域方法、事务和乐观锁通常更容易理解和测试。

## 十、常见坑

### 1. 把模型输出当成状态迁移命令

模型可以建议“任务完成”，但最终状态必须由应用根据工具结果和完成条件决定。模型不能直接写数据库状态。

### 2. 终态仍允许恢复

恢复应从明确的等待态发生。取消、失败和成功后若要重新执行，应创建新的 Run，并关联原 Run，而不是复活旧记录。

### 3. 只在 Java 内存中加锁

`synchronized` 只约束当前 JVM。多实例部署、消息重投和进程重启后，它不能提供全局并发保证。

### 4. 捕获并吞掉乐观锁异常

这会让上层误以为状态推进成功。应该显式返回冲突结果或重新读取后按最新状态决策。

### 5. 状态太多

“模型请求已发出”“开始解析参数”更适合作为事件或 Trace，不一定需要成为持久状态。状态数量越多，合法迁移组合越难验证。

### 6. 把状态机当成工具幂等

状态合法不代表外部操作只执行一次。高风险工具仍需稳定幂等键、执行账本或结果查询接口。

### 7. 事务方法在同类内部直接调用

Spring 默认通过代理应用 `@Transactional`。同一个类中普通的内部调用可能绕过代理，导致预期事务没有生效。事务入口应通过 Spring Bean 对外方法调用。

## 十一、测试与实践建议

1. 用表格列出所有状态、事件、合法目标和拒绝原因；
2. 为每一条合法迁移写单元测试，并覆盖所有非法迁移；
3. 明确终态集合，统一阻止终态后的模型与工具调用；
4. 将状态迁移集中到应用服务或领域对象，禁止直接 `setStatus`；
5. 持久化版本号，用乐观锁暴露并发冲突；
6. 遇到冲突时重新读取并重新判断，不盲目重放旧命令；
7. 异步消息携带 `runId`、`stepId`、执行代次和幂等键；
8. 工具执行前再次校验权威状态与权限；
9. 用并发测试模拟“取消与完成同时到达”；
10. 监控非法迁移次数、乐观锁冲突次数和终态后回调次数。

## 十二、总结

Agent 运行状态机不是为了把流程图画得更漂亮，而是为了守住运行生命周期：

- 状态迁移规则回答“当前能不能进入下一步”；
- 终态保护阻止取消或完成的任务被旧回调复活；
- 数据库乐观锁阻止多个执行者静默覆盖彼此；
- 工具执行前门禁阻止过期计划继续产生副作用。

对大多数 Spring Boot 项目，先用少量枚举、一个权威迁移入口、事务和 `@Version` 就够了。记住一句话：**状态不是任意赋值的字符串，而是每次继续执行 Agent 前都必须验证的业务事实。**

## 参考资料

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference：ChatModel Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools/chatmodel-tool-calling.html)
- [Jakarta Persistence 3.2：Version 注解](https://jakarta.ee/specifications/persistence/3.2/apidocs/jakarta.persistence/jakarta/persistence/Version.html)
- [Jakarta Persistence 3.2：Locking and Concurrency](https://jakarta.ee/specifications/persistence/3.2/jakarta-persistence-spec-3.2.html#locking-and-concurrency)
- [Spring Data JPA：Transactionality](https://docs.spring.io/spring-data/jpa/reference/jpa/transactions.html)
- [Spring Framework：Using @Transactional](https://docs.spring.io/spring-framework/reference/data-access/transaction/declarative/annotations.html)
- [Spring Statemachine Reference](https://docs.spring.io/spring-statemachine/docs/current/reference/index.html)
