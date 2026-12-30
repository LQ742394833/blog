---
title: A2A 任务取消入门：CancelTask 成功，不等于远端副作用已经回滚
description: 面向 Java 与 Spring Boot 初学者，讲清 A2A CancelTask 的尝试取消语义、执行停止、任务级授权、状态竞争与外部副作用收敛。
date: 2026-12-06
tags:
  - AI Agent
  - A2A
  - Spring Boot
  - 任务取消
  - 分布式系统
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L2-实战
articleType: practice
---

# A2A 任务取消入门：CancelTask 成功，不等于远端副作用已经回滚

一个采购 Agent 把“核验供应商并创建审批单”委托给远端 Agent。用户发现供应商选错了，于是点击取消。页面很快显示“已取消”，几秒后审批单却仍然创建成功。

这不一定是 A2A 协议失效，更可能是应用把四件不同的事混在了一起：

1. 客户端发出了取消请求；
2. A2A Task 的状态发生变化；
3. 远端执行器真正停止工作；
4. 已经发生的业务副作用得到补偿或确认。

A2A 的 `CancelTask` 解决的是跨 Agent 表达取消意图的问题，不是分布式事务回滚协议。本文从 Java 与 Spring Boot 工程视角，说明怎样让任务取消从“按钮能点”走到“执行可收敛、结果可解释”。

## 一、先理解四层取消语义

### 1. 取消请求：调用方表达“请停止”

A2A v1.0 规范将取消描述为“尝试取消任务”。这意味着远端 Agent 可以接受并尝试停止，但不保证任何时刻都能取消成功。

任务可能已经完成、已经失败，或者正处于不可中断阶段。此时服务端可以返回 `TaskNotCancelableError`。因此，HTTP 或 JSON-RPC 请求成功只说明通信成功，不能直接推导出任务已经进入 `CANCELED`。

### 2. 任务状态：对外可观察的协议事实

`COMPLETED`、`FAILED`、`CANCELED`、`REJECTED` 表达的是不同结果：

| 状态 | 含义 | 不应该被改写成 |
| --- | --- | --- |
| `COMPLETED` | 工作已经完成 | 用户稍后点击取消后的 `CANCELED` |
| `FAILED` | 因错误无法完成 | 为了界面统一而写成 `CANCELED` |
| `CANCELED` | 取消请求已使执行成功收敛 | 仅收到取消请求时的乐观结果 |
| `REJECTED` | 服务端没有接受这项工作 | 执行中失败 |

客户端必须读取取消响应中的最新 Task；若仍未到终态，再通过查询或订阅观察后续变化。

### 3. 执行停止：业务代码真的不再向前推进

SDK 可以把取消请求交给 Agent 执行扩展点，却无法猜出你的业务怎样停止。长任务必须拆成可中断的工作单元，在阶段边界主动检查取消信号。

只改数据库中的 Task 状态、不通知工作线程，会造成“界面已取消、后台仍执行”的假取消。

### 4. 副作用收敛：处理已经发生或结果未知的动作

若邮件已经发送、审批已经提交、支付已经扣款，设置取消标志不会让这些动作消失。应用需要根据步骤状态选择阻止、等待、补偿或对账。

```text
取消请求
  -> 校验任务写权限
  -> 记录 CANCEL_REQUESTED（应用内部状态）
  -> 向执行器传播取消信号
  -> 执行器在安全边界停止
  -> 核对每个外部副作用
  -> 发布真实终态
```

## 二、适用场景与不适用场景

### 适合提供取消能力

- 文档分析、代码审查、报告生成等耗时较长的任务；
- 由多个可独立停止阶段组成的任务；
- 会调用多个远端工具或子 Agent 的工作流；
- 用户可能修正输入、撤回委托或提前获得答案的场景；
- 计算资源昂贵，需要及时停止无价值推理的场景。

### 不适合承诺“随时可取消”

- 已进入不可逆外部操作且下游没有撤销接口；
- 单个阻塞调用不能响应线程中断、超时或取消信号；
- 任务极短，取消协调成本高于剩余执行时间；
- 业务要求的是“撤销已完成结果”，而不是“停止未完成工作”。

最后一类需求应设计成独立的撤销或补偿业务，而不是把已经 `COMPLETED` 的 Task 强行改成 `CANCELED`。

## 三、Spring Boot 落地：让执行器响应取消

下面的代码表达业务层职责，不冒充某个版本 A2A Java SDK 的完整 API。接入时，应由 transport 适配层把 A2A `CancelTask`、Task 和错误类型映射到这些业务对象。

### 1. 建立任务级取消令牌

```java
/**
 * 任务取消令牌，用于在同一任务的执行线程与取消入口之间传递停止意图。
 */
public final class CancellationToken {

    private final AtomicBoolean cancellationRequested = new AtomicBoolean(false);

    /**
     * 请求取消当前任务。
     */
    public void requestCancel() {
        cancellationRequested.set(true);
    }

    /**
     * 在可安全中断的阶段边界检查取消信号。
     *
     * @throws CancellationException 已收到取消请求时抛出
     */
    public void throwIfCancellationRequested() {
        if (cancellationRequested.get()) {
            throw new CancellationException("任务已收到取消请求");
        }
    }
}
```

注册表负责维护 `taskId -> CancellationToken`。任务创建时注册，进入任一终态后移除，否则长时间运行的服务会积累无用令牌。

```java
/**
 * 管理本实例正在执行的任务取消令牌。
 */
@Component
public class TaskCancellationRegistry {

    private final ConcurrentMap<String, CancellationToken> tokens = new ConcurrentHashMap<>();

    /**
     * 为新任务登记取消令牌。
     *
     * @param taskId A2A 任务标识
     * @return 当前任务唯一的取消令牌
     */
    public CancellationToken register(String taskId) {
        CancellationToken token = new CancellationToken();
        CancellationToken previous = tokens.putIfAbsent(taskId, token);
        if (previous != null) {
            throw new IllegalStateException("任务已登记执行器：" + taskId);
        }
        return token;
    }

    /**
     * 向正在本实例执行的任务传递取消信号。
     *
     * @param taskId A2A 任务标识
     */
    public void requestCancel(String taskId) {
        CancellationToken token = tokens.get(taskId);
        if (token == null) {
            throw new IllegalStateException("任务不在当前实例执行：" + taskId);
        }
        token.requestCancel();
    }

    /**
     * 任务结束后移除令牌。
     *
     * @param taskId A2A 任务标识
     */
    public void remove(String taskId) {
        tokens.remove(taskId);
    }
}
```

如果服务是多实例部署，不能假设取消请求一定落到持有工作线程的实例。此时还需要通过任务路由、消息队列或发布订阅，把取消信号送到真实执行节点；数据库状态只是协调事实，不能替代进程内停止信号。

### 2. 在阶段边界检查，而不是只在开头检查一次

```java
/**
 * 执行远端委托任务，并在每个可中断阶段开始前检查取消信号。
 */
@Service
public class RemoteTaskExecutionService {

    /**
     * 执行供应商核验流程。
     *
     * @param taskId A2A 任务标识
     * @param token 当前任务取消令牌
     */
    public void execute(String taskId, CancellationToken token) {
        token.throwIfCancellationRequested();
        verifySupplier(taskId);

        token.throwIfCancellationRequested();
        generateRiskReport(taskId);

        token.throwIfCancellationRequested();
        createApproval(taskId);
    }
}
```

这段代码不能强行终止正在执行的 `createApproval`。对于阻塞 I/O，还要配置客户端超时、响应线程中断，或使用下游提供的取消接口。取消令牌解决“下一阶段不再开始”，不保证任意指令都能立即停止。

## 四、取消入口：先授权，再发信号，最后确认终态

取消是会改变任务执行的写操作。认证只回答调用者是谁，任务级授权还要回答：这个调用者是否有权取消这个 `taskId`。

A2A Java SDK 的安全模型特别要求保护 `tasks/cancel`。官方安全公告说明，`1.3.0.Final` 修复了缺少授权提供者时可能 fail-open 的问题；本次调研时最新发布页显示 `1.4.0`。生产环境应采用当前受支持版本，并保持授权默认 fail-closed，不要设置 `a2a.authorization.required=false` 来绕过任务授权。

```java
/**
 * 处理任务取消请求，负责授权、状态竞争控制与取消信号传播。
 */
@Service
public class TaskCancellationService {

    /**
     * 请求取消指定任务。
     *
     * @param taskId A2A 任务标识
     * @param currentUser 当前认证用户
     * @return 接受取消请求后的最新任务快照，不代表已经进入 CANCELED
     */
    @Transactional
    public TaskSnapshot cancel(String taskId, CurrentUser currentUser) {
        taskAuthorizationService.checkWrite(currentUser, taskId);

        TaskSnapshot task = taskRepository.findRequired(taskId);
        if (!task.isCancelable()) {
            throw new TaskNotCancelableException(taskId, task.state());
        }

        // MAIN：先用版本号记录取消意图，防止完成与取消同时覆盖彼此。
        taskRepository.markCancelRequested(taskId, task.version());
        cancellationRegistry.requestCancel(taskId);
        return taskRepository.findRequired(taskId);
    }
}
```

`CANCEL_REQUESTED` 可以是应用内部状态，表示“服务端已经接受取消意图，但执行器尚未确认停止”。它不必伪装成 A2A 标准终态。只有执行器退出、在途步骤完成核对后，才对外发布 `CANCELED`。

状态更新还应带版本号或前置状态条件。例如，只允许从 `SUBMITTED`、`WORKING`、`INPUT_REQUIRED`、`AUTH_REQUIRED` 进入取消处理中。若执行器已经抢先提交 `COMPLETED`，取消方必须接受真实结果，而不是覆盖成 `CANCELED`。

## 五、外部副作用：取消之后怎样收敛

建议为每个可能产生副作用的步骤保存独立台账，而不是只记录整个 Task 的一个状态。

| 步骤状态 | 取消时怎么做 | 示例 |
| --- | --- | --- |
| `NOT_STARTED` | 阻止启动 | 尚未发送邮件 |
| `IN_FLIGHT` | 传播取消并等待下游确认 | 正在分块生成报告 |
| `APPLIED` | 执行明确的补偿或保留结果 | 审批单已经创建 |
| `UNKNOWN` | 用业务键查询并对账，禁止盲目重试 | HTTP 超时，不确定工单是否创建 |

例如，创建审批单时应传入稳定的 `operationId`。若请求超时后又收到取消，系统先按 `operationId` 查询审批系统：

- 确认未创建：任务可以继续收敛为取消；
- 确认已创建：调用撤回接口，或记录为需要人工处理；
- 仍无法确认：保持结果未知并持续对账，不能声称已完全取消。

补偿动作本身也可能失败，所以要具备幂等键、独立状态和重试上限。取消不是删除审计记录；相反，取消请求、权限判断、执行器确认、补偿结果都应该可追踪。

## 六、客户端闭环：超时和断流都不是取消

客户端经常犯三个混淆：

1. HTTP 请求超时，只表示客户端没有继续等待；
2. SSE 或 gRPC 流断开，只表示状态更新通道中断；
3. 显式 `CancelTask` 才是在协议层表达取消远端 Task 的意图。

正确流程是：

```text
客户端不再需要结果
  -> 显式调用 CancelTask
  -> 读取响应中的最新 Task
  -> 若未到终态，继续 GetTask 或 SubscribeToTask
  -> 根据最终状态更新页面和业务记录
```

A2A 的任务订阅会先给出当前状态，再推送后续事件，可以减少“先查询、后订阅”之间丢失更新的窗口。但并非所有 Agent 都支持流式订阅，客户端仍要依据 Agent Card 的能力声明决定使用订阅还是轮询。

## 七、常见坑

### 1. 收到请求就立刻写 `CANCELED`

这会隐藏仍在运行的线程和未确认的副作用。应该先记录取消意图，等待执行器确认。

### 2. 吞掉 `InterruptedException`

捕获后什么都不做，会清除线程的中断语义并继续执行。若使用线程中断，应恢复中断标志并让任务沿取消路径退出。

```java
try {
    future.get(30, TimeUnit.SECONDS);
} catch (InterruptedException exception) {
    Thread.currentThread().interrupt();
    throw new CancellationException("任务线程已被中断");
}
```

### 3. 把失败包装成取消

模型报错、工具异常和权限拒绝都有自己的语义。为了让前端只处理一种状态而统一写成取消，会破坏重试、告警和审计判断。

### 4. 只校验 JWT，不校验任务归属

有效令牌不代表可以操作任意 Task。至少要把租户、用户、委托关系和任务所有权纳入写权限判断。

### 5. 对已完成副作用重复补偿

补偿也是写操作。没有稳定业务键和幂等控制，重复取消请求可能导致重复退款、重复撤回或状态反复。

### 6. 任务结束后不清理取消令牌

进程内注册表必须在 `finally` 中清理。多实例场景还要清理路由和租约，避免后续请求发往已经不存在的执行器。

## 八、实践检查清单

- 客户端把超时、断流和显式取消区分开；
- 服务端把“已请求取消”和“已取消完成”区分开；
- 每个长任务都有可中断阶段和明确的不可中断区；
- 阻塞 I/O 配置超时，并确认客户端是否响应中断；
- `tasks/cancel` 执行任务级写权限校验；
- 状态更新使用版本号或条件更新处理完成/取消竞争；
- 外部副作用按 `NOT_STARTED / IN_FLIGHT / APPLIED / UNKNOWN` 记录；
- 已发生动作走幂等补偿，未知结果先查询对账；
- 客户端读取最新 Task，并观察最终收敛状态；
- 取消令牌、任务路由和执行租约在终态后清理。

## 九、总结

A2A `CancelTask` 是取消协作的入口，不是回滚保证。可靠实现要把协议请求、任务状态、执行停止和副作用收敛拆开处理。

对 Spring Boot 应用来说，关键不是多写一个取消接口，而是建立完整闭环：按任务授权，原子记录取消意图，把信号送到真实执行器，在安全阶段停止，用步骤台账核对外部动作，最后发布符合事实的终态。

记住一个判断标准：**只有后台不再推进、在途动作已有结论、外部副作用得到补偿或明确披露，系统才有资格告诉用户“取消已经收敛”。**

## 参考资料

- [A2A Protocol Specification](https://a2a-protocol.org/latest/specification/)
- [A2A：What's New in v1.0](https://a2a-protocol.org/latest/whats-new-v1/)
- [A2A Java SDK](https://github.com/a2aproject/a2a-java)
- [A2A Java SDK Security Model](https://github.com/a2aproject/a2a-java/security)
- [A2A Java SDK Releases](https://github.com/a2aproject/a2a-java/releases)
- [A2A JavaScript SDK：Task cancellation](https://github.com/a2aproject/a2a-js)
- [A2A Python SDK：AgentExecutor](https://github.com/a2aproject/a2a-python/blob/main/src/a2a/server/agent_execution/agent_executor.py)
- [A2A Official Samples：Hello World AgentExecutor](https://github.com/a2aproject/a2a-samples/blob/main/samples/python/agents/helloworld/agent_executor.py)
- [A2A Go SDK：Client operations](https://github.com/a2aproject/a2a-go/blob/main/a2aclient/client.go)
