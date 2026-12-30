---
title: A2A 补充输入恢复入门：远端 Agent 追问后，怎样继续原任务而不是误开新任务
description: 面向 Java 与 Spring Boot 初学者，讲清 A2A input-required 状态、taskId 与 contextId 的差异，以及补充输入的绑定、并发与授权边界。
date: 2026-12-09
tags:
  - AI Agent
  - LLM
  - A2A
  - Spring Boot
  - 多轮交互
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L2-实战
articleType: practice
---

# A2A 补充输入恢复入门：远端 Agent 追问后，怎样继续原任务而不是误开新任务

采购 Agent 把“预订下周去上海的行程”交给远端差旅 Agent。远端开始执行后发现缺少出发城市，于是把任务置为 `input-required`。用户回答“从杭州出发”，客户端却只携带原来的 `contextId`，没有携带 `taskId`。

结果不是原任务继续执行，而是同一会话下又创建了一个新任务：旧任务仍在等待输入，新任务缺少旧任务已经确认的日期和审批信息。

A2A 的多轮交互不是把聊天文本继续追加到同一个 Prompt。客户端必须区分“继续某个具体任务”和“在同一上下文中新开任务”。本文以 A2A 当前规范为依据，给出适合 Spring Boot 客户端的应用侧恢复方案。

> 版本说明：A2A 规范与 Java SDK 仍在演进。本文使用规范中的 `SendMessage`、`Task`、`Message`、`taskId`、`contextId` 和 `input-required` 语义；Java 类型采用简化适配接口，不声称是某个 SDK 版本可直接复制的完整签名。接入时应以项目锁定版本的 Javadoc 为准。

## 一、先理解：这不是失败，而是任务被中断

一个有状态 A2A 任务可能经历下面的过程：

```text
submitted -> working -> input-required -> working -> completed
```

`input-required` 表示远端 Agent 暂时缺少继续执行所需的信息。它不是终态，也不等于执行失败。A2A 的阻塞式 `SendMessage` 默认会等待任务到达终态，或到达 `input-required`、`auth-required` 这类中断态后返回。

客户端收到 `input-required` 后应：保存远端返回的任务标识与问题；暂停自动执行，把问题展示给正确的用户或上游 Agent；收到补充内容后，在授权与状态复核通过的前提下继续同一个任务。

不要把它包装成工具异常后交给模型无限重试。缺少业务输入时，重试不会产生新事实，只会重复消耗模型和远端资源。

## 二、`taskId` 和 `contextId` 到底有什么区别

| 标识 | 表示什么 | 补充输入时的作用 |
| :--- | :--- | :--- |
| `taskId` | 一个有状态工作单元 | 指明要继续哪一个正在等待的任务 |
| `contextId` | 多个任务与消息的逻辑会话 | 保持相关交互的上下文连续性 |
| `messageId` | 当前这一轮消息 | 标识一次新的补充消息，便于去重与审计 |

A2A 规范明确区分了两种行为：

- 携带同一 `taskId` 和匹配的 `contextId`：继续或细化这个具体任务；
- 只携带 `contextId`，不携带 `taskId`：可以在同一会话里创建一个新任务。

如果只提供 `taskId`，服务端应从该任务推断 `contextId`；如果同时提供的两者不匹配，服务端必须拒绝。工程上仍建议客户端保存并发送两者，便于在发送前发现本地关联错误。

## 三、它与普通澄清门禁有什么不同

通用澄清门禁通常发生在本地 Agent 调用高风险工具之前。A2A `input-required` 则发生在跨 Agent 任务协议中：

| 维度 | 本地澄清门禁 | A2A `input-required` |
| :--- | :--- | :--- |
| 谁提出问题 | 本地编排器或模型 | 远端 Agent |
| 状态保存位置 | 本地运行或业务表 | 远端 Task，本地还需保存投影 |
| 恢复关键标识 | 本地澄清 ID | 远端 `taskId` 与 `contextId` |
| 主要风险 | 回答绑定错本地动作 | 误开新任务、答错远端任务、越权续跑 |

协议负责表达任务在等输入，不会替应用完成身份、权限和业务判断。

## 四、适用场景与不适用场景

### 适合使用

- 差旅、采购、客服等委托在执行中需要补齐业务字段；
- 远端需要用户在多个候选项中作出明确选择；
- 一个任务持续较久，补充输入会跨 HTTP 请求或应用实例；
- 上游 Agent 需要把远端问题转交给人，再恢复原任务；
- 任务必须保留完整的多轮历史与审计关系。

### 不适合使用

- 简单问答可以直接返回无状态 `Message`；
- 高风险动作缺少审批时，不应把“请批准”伪装成普通字段补充；
- 远端要求密码、Token 或支付凭据时，不应把秘密放进普通 A2A 文本消息；
- 原任务已经完成、失败、取消或拒绝时，不能通过补发消息强行恢复；
- 问题可由服务端权威数据确定时，应直接查询事实，不要让用户重复填写。

## 五、本地要保存什么

客户端不能只把追问文本放在浏览器内存里。建议保存最小等待记录：

```java
/**
 * A2A 任务的补充输入等待记录。
 *
 * <p>用于把远端中断任务、当前用户和待回答问题稳定关联起来，适用于跨请求恢复场景。
 * 核心协作对象包括 A2A 客户端、当前身份提供者和等待记录仓储。</p>
 *
 * @param taskId 远端任务标识
 * @param contextId 远端上下文标识
 * @param ownerId 有权回答问题的本地主体
 * @param questionVersion 当前追问版本
 * @param status 本地等待状态
 */
public record A2aInputWait(
        String taskId,
        String contextId,
        String ownerId,
        long questionVersion,
        InputWaitStatus status) {
}
```

`questionVersion` 不是 A2A 规范规定的统一字段，而是应用侧并发控制。远端可能连续提出两个问题，或管理员已经在另一个页面提交答案。没有版本约束时，旧页面的迟到回答可能覆盖新的等待状态。

等待记录还应关联本地租户、原始委托、过期时间和远端地址，但不要保存完整认证凭据。

## 六、Spring Boot 的恢复主流程

先用应用侧端口隔离具体 SDK 版本差异：

```java
/**
 * A2A 客户端适配端口。
 *
 * <p>负责向远端 Agent 发送补充消息；具体 HTTP、JSON-RPC 或 SDK 调用由基础设施层实现。</p>
 */
public interface A2aClientPort {

    /**
     * 向已有任务发送一条补充消息。
     *
     * @param command 已绑定原任务的补充消息命令
     * @return 远端返回的最新任务快照
     */
    RemoteTaskSnapshot sendMessage(ContinueTaskCommand command);
}
```

应用服务在发送前重新检查归属和等待版本：

```java
/**
 * A2A 补充输入服务。
 *
 * <p>负责验证回答者、锁定待回答版本并继续远端原任务，防止补充内容被发送到错误任务。</p>
 */
@Service
public class A2aInputResumeService {

    private final A2aInputWaitRepository waitRepository;
    private final A2aTaskQueryPort taskQueryPort;
    private final A2aClientPort a2aClientPort;

    public A2aInputResumeService(A2aInputWaitRepository waitRepository,
                                 A2aTaskQueryPort taskQueryPort,
                                 A2aClientPort a2aClientPort) {
        this.waitRepository = waitRepository;
        this.taskQueryPort = taskQueryPort;
        this.a2aClientPort = a2aClientPort;
    }

    /**
     * 提交用户补充输入并继续原 A2A 任务。
     *
     * @param taskId 远端任务标识
     * @param expectedQuestionVersion 页面读取到的追问版本
     * @param answer 用户补充的业务内容
     * @param currentOwnerId 当前已认证主体
     * @return 远端最新任务快照
     */
    public RemoteTaskSnapshot resume(String taskId,
                                     long expectedQuestionVersion,
                                     String answer,
                                     String currentOwnerId) {
        A2aInputWait wait = waitRepository.requireWaiting(
                taskId, currentOwnerId, expectedQuestionVersion);

        RemoteTaskSnapshot currentTask = taskQueryPort.getTask(
                wait.taskId(), wait.contextId());
        if (currentTask.state() != RemoteTaskState.INPUT_REQUIRED) {
            throw new IllegalStateException("远端任务已不再等待补充输入，请刷新任务状态");
        }

        // MAIN：补充输入必须绑定同一任务与上下文；只发送 contextId 会产生新任务语义。
        ContinueTaskCommand command = new ContinueTaskCommand(
                wait.taskId(), wait.contextId(), UUID.randomUUID().toString(), answer);

        RemoteTaskSnapshot result = a2aClientPort.sendMessage(command);
        waitRepository.recordSubmitted(wait.taskId(), expectedQuestionVersion,
                command.messageId(), currentOwnerId);
        return result;
    }
}
```

示例让状态不匹配直接失败，不返回默认成功，也不自动新建任务。真实项目中，远程发送与本地记账之间还存在故障窗口；应使用稳定 `messageId`、发送记录和对账查询解决，不能因为超时就生成新消息反复提交。

## 七、并发、重试和幂等怎么处理

### 1. 两个页面同时回答

用 `taskId + questionVersion` 做条件更新，只允许一方把 `WAITING` 改为 `SUBMITTING`。失败的一方提示“问题已被回答，请刷新”。

### 2. 发送超时

超时只表示客户端没有拿到结果。远端可能已经收到消息并恢复执行。此时先用 `GetTask` 查询原任务，并按已保存的 `messageId` 或任务历史核对，不要立即生成新消息重发。

### 3. 远端再次进入 `input-required`

这代表新一轮问题。保存新问题并递增本地 `questionVersion`，不要把它覆盖成第一次问题的重试。

### 4. 任务已经进入终态

A2A 规范不允许向已完成、失败、取消或拒绝的任务继续发送消息。若用户确实要开始新的工作，应显式创建新任务，并说明它不是原任务恢复。

## 八、授权与敏感数据边界

拿到 `taskId` 不代表有权回答。提交前至少要复核：

- 当前用户与等待记录属于同一租户和授权主体；
- 当前主体仍有权继续这类任务；
- 远端任务仍属于原始委托，`contextId` 没有错配；
- 补充内容的类型、长度和业务范围符合约束；
- 高风险决策是否还需要独立审批。

A2A Java SDK 的安全说明把 `message/send` 中的 Message、`taskId` 和 `contextId` 视为攻击者可控输入。服务端需要对已有任务执行写授权，执行器还必须把消息内容当作不可信数据。

密码、访问令牌、银行卡信息等秘密不应因为远端 Agent 追问就进入普通消息历史。客户端应拒绝此类请求，或切换到专门的敏感凭据通道。

## 九、常见坑

### 1. 只带 `contextId` 回复

这可能产生新任务，不是继续原 `input-required` 任务。

### 2. 把追问当成终态错误

直接标为失败会丢失远端已经完成的工作，也使用户无法按协议恢复。

### 3. 回答前不重新读取任务状态

任务可能已被其他人回答、取消或超时。旧页面不能凭缓存直接发送。

### 4. 每次重试都生成新 `messageId`

网络结果未知时，这会把同一回答变成多个不同消息。应先对账，再决定是否重试。

### 5. 用 `input-required` 代替审批

补字段回答“需要什么信息”，审批回答“是否允许执行”。二者的主体、证据和审计要求不同。

### 6. 无限制地来回追问

应设置最大轮次、等待期限和人工接管条件，避免两个 Agent 无限对话。

## 十、测试与可观测性建议

| 测试场景 | 预期结果 |
| :--- | :--- |
| 同一 `taskId` 与匹配 `contextId` 回复 | 原任务恢复，不创建新任务 |
| 只提供 `contextId` | 明确识别为新任务语义 |
| `taskId` 与 `contextId` 不匹配 | 请求被拒绝 |
| 两个页面同时提交同一问题 | 只有一个版本进入发送流程 |
| 回答前任务已取消 | 不发送补充消息 |
| 发送超时但远端已接收 | 查询原任务并收敛，不重复创建消息 |
| 越权用户拿到 `taskId` | 本地和远端写授权均拒绝 |
| 远端追问秘密 | 拒绝走普通消息通道 |

建议记录低敏元数据：问题版本、等待时长、回答轮次、状态迁移和失败原因。默认不要记录完整问题、用户回答、认证头或远端消息历史。

关键指标可以包括 `a2a.input_required.waiting`、`a2a.input_required.duration`、`a2a.input_required.stale_answer`、`a2a.input_required.resume_failure` 和单任务补充输入轮次。

## 十一、实践建议

1. 将 `input-required` 建模为可持久化中断态，而不是普通异常；
2. 保存服务端生成的 `taskId` 与 `contextId`，不要自行改写；
3. 继续原任务时发送同一 `taskId` 和匹配的 `contextId`；
4. 每轮消息使用稳定、可对账的 `messageId`；
5. 用本地问题版本阻止并发与迟到回答；
6. 发送前重新查询远端状态并复核当前用户权限；
7. 将补充输入、身份认证和高风险审批分成不同流程；
8. 对追问轮次、等待时间和恢复重试设置上限；
9. 对结果未知先查原任务，禁止静默新开任务。

## 十二、总结

A2A `input-required` 让远端 Agent 可以在执行中暂停并请求信息，但可靠恢复依赖客户端正确理解任务身份。

记住最重要的边界：**`contextId` 说明这些交互属于同一会话，`taskId` 才说明这条回答要继续哪一个具体任务。** 补充输入时绑定原任务、复核状态与授权、控制并发和重试，才能避免一次自然的追问变成重复任务、错答任务或越权续跑。

## 参考资料

- [A2A Protocol Specification：Multi-Turn Conversation Patterns](https://github.com/a2aproject/A2A/blob/main/docs/specification.md#343-multi-turn-conversation-patterns)
- [A2A Protocol：Life of a Task](https://github.com/a2aproject/A2A/blob/main/docs/topics/life-of-a-task.md)
- [A2A Protocol Buffers：Task 与 SendMessageConfiguration](https://github.com/a2aproject/A2A/blob/main/specification/a2a.proto)
- [A2A Java SDK：Security Policy](https://github.com/a2aproject/a2a-java/security)
