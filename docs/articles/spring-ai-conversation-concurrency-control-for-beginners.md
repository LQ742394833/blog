---
title: Spring AI 会话并发控制入门：别让同一会话的两次提问串乱记忆
description: 面向 Java 与 Spring Boot 初学者，讲清同一 conversationId 并发请求为什么会造成消息乱序，以及如何用会话修订号、执行权抢占和短事务保证顺序一致。
date: 2026-08-25
tags:
  - Spring AI
  - Chat Memory
  - 并发控制
  - Spring Boot
  - 乐观锁
category: Agent 架构与编排
domain: agent-architecture
level: L3-进阶
articleType: deep-dive
---

# Spring AI 会话并发控制入门：别让同一会话的两次提问串乱记忆

在普通聊天接口里，一个请求通常只有一次数据库读写；在 AI 会话里，一次请求却可能先读取历史消息，再等待数秒甚至数十秒的模型响应，最后追加新消息。只要用户双击提交、同时打开两个标签页，或者前端超时重试，同一个会话就可能出现两个并发执行者。

本文的核心结论是：**`conversationId` 只是会话标识，不是并发锁。** 对顺序敏感的会话，应由应用层明确规定“同一会话同一时刻只推进一轮”，并用数据库条件更新保证多实例环境下只有一个请求取得执行权。

## 一、背景：消息为什么会串起来

假设会话中已有一条消息：

```text
用户：我的订单号是 A100。
```

用户紧接着提交两个问题：

```text
请求 A：帮我查询物流。
请求 B：把订单号改成 B200，再查询一次。
```

如果 A、B 同时读取相同历史，然后分别调用模型，可能发生以下时间线：

| 时刻 | 请求 A | 请求 B |
| --- | --- | --- |
| T1 | 读取到订单 A100 | 读取到订单 A100 |
| T2 | 开始调用模型 | 开始调用模型 |
| T3 | 模型返回较慢 | 模型先返回 |
| T4 | 追加 A 的消息 | 已追加 B 的消息 |

最终数据库里的消息顺序可能由模型响应速度决定，而不是由用户提交顺序决定。更糟糕的是，如果存储实现采用“先读全部消息、在内存中追加、再整体覆盖”，后提交者还可能覆盖先提交者的结果。

这不是提示词能解决的问题。提示词只能告诉模型如何回答，不能让两个 Java 请求自动形成可靠的先后关系。

## 二、适合小白理解的四个核心概念

### 1. `conversationId` 是分组键

Spring AI 的 `ChatMemory` API 使用 `conversationId` 读取、追加和清理消息。它能回答“这些消息属于哪个会话”，但仅凭一个相同字符串，不能回答“两个请求谁先执行”。

### 2. 会话修订号是顺序凭证

为每个会话维护一个单调递增的 `revision`：

```text
revision = 12：客户端基于第 12 版会话发起问题
revision = 13：服务端已接受该问题并占用执行权
```

客户端提交旧修订号时，服务端直接返回冲突，让客户端刷新会话，而不是偷偷把旧问题接到新上下文后面。

### 3. 执行权是会话级门禁

会话状态可以简化为：

```text
IDLE -> RUNNING -> IDLE
```

只有从 `IDLE` 原子更新为 `RUNNING` 的请求可以调用模型。其他请求收到明确的“会话正在处理上一条消息”，由产品决定排队、提示用户稍后重试，还是创建新会话分支。

### 4. 短事务不等于短流程

数据库事务只用于抢占执行权和提交最终消息，不应覆盖整个模型调用。否则，一个十几秒的模型请求会长期占用数据库连接和行锁，扩大阻塞范围。

推荐把流程拆成三个阶段：

1. 短事务抢占执行权；
2. 事务外调用模型；
3. 短事务校验修订号并提交消息。

## 三、适用场景与不适用场景

### 适用场景

- 后一轮提问必须看到前一轮完整回答；
- 会话历史会影响工具调用、权限判断或业务决策；
- 服务部署了多个实例，不能依赖单机内存锁；
- 前端可能双击、重试或从多个标签页操作同一会话；
- 业务更看重确定顺序，而不是同一会话的并发吞吐量。

### 不适用场景

- 每个请求都无状态，历史消息不会参与推理；
- 两个问题本来就应独立执行，可直接创建不同 `conversationId`；
- 产品明确支持会话分支，此时应给每个分支独立的父节点和版本，而不是强行串行；
- 批量离线任务彼此无依赖，应按任务标识并发处理，不要套用聊天会话锁。

## 四、工程落地：把数据库作为顺序裁判

### 1. 最小数据模型

下面只展示与并发控制直接相关的字段，字段类型和长度应以实际数据库规范为准：

```sql
CREATE TABLE ai_conversation (
    id VARCHAR(64) PRIMARY KEY,
    status VARCHAR(16) NOT NULL,
    revision BIGINT NOT NULL,
    updated_at TIMESTAMP NOT NULL
);

CREATE TABLE ai_conversation_message (
    id BIGINT PRIMARY KEY,
    conversation_id VARCHAR(64) NOT NULL,
    revision BIGINT NOT NULL,
    message_type VARCHAR(16) NOT NULL,
    content TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL,
    UNIQUE (conversation_id, revision, message_type)
);
```

唯一约束不是为了替代状态更新，而是防止程序缺陷或重放请求把同一修订号的同类消息写入两次。

### 2. 用条件更新抢占执行权

Mapper 的关键 SQL 应把“检查”和“修改”放在同一条语句里：

```java
/**
 * 尝试取得指定会话的本轮执行权。
 *
 * @param conversationId 会话标识
 * @param expectedRevision 客户端读取到的会话修订号
 * @return 更新行数，1 表示抢占成功，0 表示会话繁忙或版本已变化
 */
int tryAcquire(String conversationId, long expectedRevision);
```

```sql
UPDATE ai_conversation
SET status = 'RUNNING',
    revision = revision + 1,
    updated_at = CURRENT_TIMESTAMP
WHERE id = #{conversationId}
  AND status = 'IDLE'
  AND revision = #{expectedRevision}
```

两个实例即使同时执行这条语句，也只有一个能更新成功。不要写成“先 `SELECT` 状态，再 `UPDATE`”，因为两个请求可能同时读到 `IDLE`，随后都认为自己成功。

### 3. 主流程保持线性

下面的示例刻意把模型调用放在事务外，并让冲突尽早暴露：

```java
/**
 * 会话聊天应用服务。
 *
 * <p>负责协调会话执行权、已提交历史消息与 Spring AI 模型调用。
 * 适用于要求同一会话严格串行推进的聊天场景。</p>
 */
@Service
public class ConversationChatService {

    private final ConversationRepository conversationRepository;
    private final ConversationMessageRepository messageRepository;
    private final TransactionTemplate transactionTemplate;
    private final ChatClient chatClient;

    public ConversationChatService(ConversationRepository conversationRepository,
                                   ConversationMessageRepository messageRepository,
                                   TransactionTemplate transactionTemplate,
                                   ChatClient.Builder chatClientBuilder) {
        this.conversationRepository = conversationRepository;
        this.messageRepository = messageRepository;
        this.transactionTemplate = transactionTemplate;
        this.chatClient = chatClientBuilder.build();
    }

    /**
     * 基于客户端看到的修订号推进一轮会话。
     *
     * @param conversationId 会话标识
     * @param expectedRevision 客户端最后读取到的修订号
     * @param userText 本轮用户输入
     * @return 已提交的模型回答及最新修订号
     * @throws ConversationConflictException 会话正在执行或版本已经变化
     */
    public ChatResult chat(String conversationId, long expectedRevision, String userText) {
        // MAIN：短事务内原子抢占执行权，禁止同一会话出现两个模型调用。
        long runningRevision = transactionTemplate.execute(status -> {
            int updated = conversationRepository.tryAcquire(conversationId, expectedRevision);
            if (updated != 1) {
                throw new ConversationConflictException("会话状态已变化，请刷新后重试");
            }
            return expectedRevision + 1;
        });

        // 模型调用在事务外执行，避免长期占用数据库连接和行锁。
        List<Message> history = messageRepository.findCommittedMessages(conversationId);
        Prompt prompt = new Prompt(Stream.concat(
                history.stream(),
                Stream.of(new UserMessage(userText))
        ).toList());
        String answer = chatClient.prompt(prompt).call().content();

        // MAIN：提交时再次校验状态和修订号，旧执行者不能覆盖新状态。
        transactionTemplate.executeWithoutResult(status -> {
            messageRepository.appendTurn(
                    conversationId,
                    runningRevision,
                    userText,
                    answer
            );
            int committed = conversationRepository.finish(conversationId, runningRevision);
            if (committed != 1) {
                throw new ConversationConflictException("会话执行权已失效，结果未提交");
            }
        });
        return new ChatResult(answer, runningRevision);
    }
}
```

示例强调流程边界，不代表可以直接复制到所有项目。实际实现还要让 `finish` 与 `appendTurn` 位于同一事务，并根据项目的数据库、主键生成方式和 Spring AI 版本调整类型导入。

### 4. 提交顺序要保证原子性

`finish` 的条件更新仍需校验本轮修订号：

```sql
UPDATE ai_conversation
SET status = 'IDLE',
    updated_at = CURRENT_TIMESTAMP
WHERE id = #{conversationId}
  AND status = 'RUNNING'
  AND revision = #{runningRevision}
```

在同一事务中，建议先插入消息，再把状态改回 `IDLE`。这样其他请求只有在新消息已提交后才会获得执行权，不会读到“会话空闲但上一轮消息尚未可见”的中间状态。上面的 Java 片段为突出条件提交而简化了调用顺序，生产代码应按这一事务顺序实现。

## 五、如何与 Spring AI Chat Memory 配合

Spring AI 提供 `MessageWindowChatMemory`、多种 `ChatMemoryRepository` 实现，以及把记忆注入提示词的 Advisor。它们解决的是消息保存、窗口裁剪和提示上下文组装，不应被理解为完整的分布式会话调度器。

有两种常见做法：

| 做法 | 适合情况 | 注意点 |
| --- | --- | --- |
| 业务消息表作为权威历史，调用前手动组装 `Prompt` | 顺序、审计和状态要求严格 | 业务层承担窗口裁剪与消息类型映射 |
| 继续使用 Chat Memory Advisor，外层增加会话执行权 | 已有 Spring AI 记忆实现，改造范围要小 | 必须确保抢占成功后才进入 Advisor 调用链 |

如果底层仓库的保存语义是整体替换消息列表，并发读改写尤其容易丢更新。无论选择哪种方式，都要针对实际 `ChatMemoryRepository` 做并发测试，不能只验证单请求流程。

## 六、失败时应该怎么处理

模型调用可能超时、取消或抛出异常。此时不要吞掉异常，也不要伪造默认回答。业务需要明确选择一种语义：

1. **失败不形成一轮消息**：释放执行权，保留原修订号对应的失败记录，客户端可基于新的请求标识重试；
2. **失败形成可见事件**：提交一条独立的失败状态，但不要把异常堆栈伪装成 Assistant 消息；
3. **转为后台任务**：返回任务标识，由任务状态机管理后续执行，适合长时间调用。

如果服务进程在取得执行权后崩溃，会话可能一直停留在 `RUNNING`。生产系统可以增加执行租约和超时接管，但租约、围栏令牌与恢复执行是另一层问题，不应通过“超过固定秒数就直接改回 IDLE”的无条件更新草率处理。

## 七、接口与前端如何配合

请求中携带客户端最后看到的修订号：

```json
{
  "conversationId": "c-10001",
  "expectedRevision": 12,
  "message": "帮我查询物流"
}
```

服务端返回成功结果时附带新修订号：

```json
{
  "revision": 13,
  "answer": "订单 A100 当前已到达配送站。"
}
```

当会话繁忙或修订号过期时，可以返回 HTTP `409 Conflict`。前端应停止继续追加本地气泡，刷新服务端已提交消息，并让用户明确决定重试还是创建新分支。不要在前端静默循环重试，否则同一条问题可能在用户不知情时多次进入模型。

## 八、常见坑

### 1. 只在 Controller 上加 `synchronized`

它只对当前 JVM 实例有效。服务扩容后，请求落到不同实例，仍会并发执行；同时，按整个方法加锁还可能让不同会话互相阻塞。

### 2. 用 Redis 分布式锁替代数据库状态

分布式锁可以协调执行，但如果消息和会话状态最终写入数据库，仍要处理锁失效、进程暂停和结果提交之间的竞态。数据库条件更新更接近最终业务状态；确需分布式锁时，也应配合版本号或围栏令牌。

### 3. 把模型调用放进数据库事务

长事务会占用连接、延长锁持有时间，并让数据库故障与模型超时互相放大。事务应围绕确定性的状态变更，而不是包住不可控的远程推理。

### 4. 只按完成时间排序消息

完成时间反映“谁先返回”，不一定反映“用户想让谁先执行”。可靠顺序应来自服务端分配的修订号或序号。

### 5. 冲突后自动拼接到最新上下文

旧请求可能基于完全不同的上下文。自动改写其基线会改变用户原意，尤其可能让工具调用作用于错误订单、租户或业务对象。冲突应显式暴露。

### 6. 认为 Chat Memory 已经保证业务一致性

消息窗口、存储仓库和 Advisor 是重要基础设施，但会话忙闲状态、请求顺序、冲突协议和崩溃恢复仍属于应用层业务设计。

## 九、测试与实践建议

至少覆盖以下测试：

- 两个线程携带相同 `expectedRevision`，断言只有一个抢占成功；
- 第一个模型调用故意延迟，第二个请求仍不能越过它提交；
- 多实例连接同一测试数据库，验证本地锁没有被误当成一致性保障；
- 模型超时后，会话状态按约定释放或进入失败态；
- 结果提交前人为改变修订号，旧执行结果必须拒绝写入；
- 重复提交相同消息时，不会因为重试产生两轮业务效果；
- 客户端收到 `409` 后刷新消息，不进行无上限自动重试。

实践中还应记录以下指标：

- 会话抢占冲突率；
- 单轮模型执行时长；
- `RUNNING` 状态持续时间；
- 结果提交冲突次数；
- 按会话统计的待处理请求数。

这些指标能帮助团队判断应该继续严格串行，还是引入显式队列、后台任务或会话分支。

## 十、总结

同一会话的并发问题，本质上不是“多加一段历史消息”，而是一个小型的状态一致性问题：

- `conversationId` 负责归属，不负责互斥；
- 会话修订号负责识别请求基于哪个版本；
- 数据库条件更新负责原子抢占执行权；
- 模型调用必须放在事务外；
- 消息追加与会话释放应在同一短事务内提交；
- 冲突、失败和恢复都要有明确业务语义，不能靠默认值或静默重试掩盖。

先把顺序和状态交给确定性的应用代码，再让模型负责生成内容，AI 会话才不会因为一次双击或一次慢响应变得不可解释。

## 参考资料

- [Spring AI 2.0 API：MessageWindowChatMemory](https://docs.spring.io/spring-ai/docs/2.0.0/api/org/springframework/ai/chat/memory/MessageWindowChatMemory.html)
- [Spring AI 2.0 API：ChatMemoryRepository](https://docs.spring.io/spring-ai/docs/2.0.0/api/org/springframework/ai/chat/memory/ChatMemoryRepository.html)
- [Spring Framework Reference：Programmatic Transaction Management](https://docs.spring.io/spring-framework/reference/data-access/transaction/programmatic.html)
