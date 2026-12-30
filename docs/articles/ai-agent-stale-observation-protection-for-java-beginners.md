---
title: AI Agent 过期事实防护入门：别让旧工具结果驱动新写操作
description: 面向 Java 与 Spring Boot 初学者，讲清 Agent 先读后写时如何用版本号、提交前复核和乐观锁阻止过期工具结果造成错误变更。
date: 2026-08-04
tags:
  - AI Agent
  - LLM
  - Tool Calling
  - Spring AI
  - Spring Boot
  - 乐观锁
category: 工具调用与执行边界
domain: tool-calling-execution
level: L3-进阶
articleType: deep-dive
---

# AI Agent 过期事实防护入门：别让旧工具结果驱动新写操作

Agent 调用查询工具得到的结果，只能证明“读取当时”业务数据是什么状态，不能证明几秒钟后执行写操作时它仍然有效。

例如，售后 Agent 在 10:00:00 查询到订单状态为 `PAID`，随后花了 20 秒分析规则并等待人工确认；与此同时，仓库已经在 10:00:12 将订单改为 `SHIPPED`。如果 Agent 仍根据旧结果执行“取消订单”，审批流程即使完整，也可能提交一个已经不符合业务前提的动作。

这类问题不是模型幻觉，而是典型的并发一致性问题。可靠做法是：**工具结果携带业务版本，变更提案记录它依据的版本，真正提交前再次校验；版本不一致时明确拒绝，并让 Agent 重新读取、重新规划或交给人工处理。**

## 背景与问题：工具调用之间没有天然事务

一次 Agent 任务常被画成简单链路：

```text
查询订单 -> 分析规则 -> 生成动作 -> 人工确认 -> 执行取消
```

但数据库看到的是多个相互独立的请求。模型推理、网络等待、人工审批都会扩大“读取”和“写入”之间的时间窗口：

```text
10:00:00  queryOrder 返回 status=PAID, version=7
10:00:12  仓库发货，订单变为 status=SHIPPED, version=8
10:00:20  人工批准 Agent 基于 version=7 生成的取消提案
10:00:21  Agent 请求取消订单
```

如果取消接口只接收 `orderId`，它无法知道调用方依据的是哪个版本。权限校验、参数校验和人工审批都可能通过，业务动作依然是错的。

不要试图用一个数据库事务包住整段 Agent 运行。长事务会跨越模型调用和人工等待，占用连接、延长锁持有时间，并不能覆盖外部系统。正确边界应放在最终业务提交处。

## 核心概念：事实也有有效期

### 1. 观察值不是当前事实

Agent 的工具结果是一次 observation（观察）。它至少应包含：

- 业务对象标识；
- 决策需要的关键字段；
- 稳定的版本标识；
- 读取时间；
- 数据来源。

版本标识可以是数据库乐观锁版本、资源 ETag、业务修订号或单调递增的事件序号。单独记录时间戳通常不够，因为不同系统的时钟精度和同步方式可能不同。

### 2. 变更提案必须绑定依据

模型生成的“取消订单”不能只有动作和参数，还要带上它所依据的 `expectedVersion=7`。这样审批人批准的是“基于第 7 版订单状态的取消提案”，而不是一个脱离上下文、长期有效的取消按钮。

### 3. 提交前置条件由后端强制执行

模型不能负责判断版本是否仍然一致。最终写服务必须在同一个业务事务中完成“检查版本 + 校验当前状态 + 写入变更”。

如果版本已变化，应返回明确的冲突结果，不能静默忽略版本、自动套用到新状态，也不能把失败伪装成成功。

### 4. 重新读取不等于自动重试写操作

发现冲突后可以重新查询，但不能把原提案直接改成新版本再次提交。状态变化可能使原目标不再成立，Agent 必须基于新事实重新规划；高风险动作还需要重新审批。

## 适用场景与不适用场景

### 适合使用版本约束

- 订单取消、退款、库存预留、工单流转等状态敏感写操作；
- 查询与提交之间包含模型推理、队列等待或人工审批；
- 多个 Agent、用户或后台任务可能同时修改同一业务对象；
- 工具通过 HTTP、MCP 或消息队列访问独立系统；
- 业务要求能够说明“这次动作依据了哪一版数据”。

### 不需要机械套用

- 纯查询、纯摘要且不会触发业务副作用；
- 追加式审计日志等不依赖对象当前状态的写入；
- 底层操作本身是交换律成立的原子操作，例如严格定义的计数累加；
- 固定流程已经在单个短事务内完成读取和更新，没有跨模型或跨系统窗口。

即使不使用版本号，也必须先证明写操作不依赖旧状态，而不是因为实现方便就省略并发约束。

## 工程落地：把版本贯穿查询、提案与提交

下面以 Spring Boot 订单取消为例。示例使用 Java 普通类，便于 Java 8 项目理解；Spring AI 负责把查询和提案能力暴露给模型，真正的一致性约束仍由业务服务负责。

### 第一步：查询工具返回版本化快照

```java
import java.time.Instant;

/**
 * Agent 查询订单后获得的版本化快照。
 *
 * <p>该对象只描述读取时刻的业务事实，不能直接代表提交时的当前状态。</p>
 */
public class OrderSnapshot {

    /** 订单标识。 */
    private String orderId;

    /** 读取时的订单状态。 */
    private String status;

    /** 数据库乐观锁版本，后续提案必须原样携带。 */
    private Long version;

    /** 快照读取时间，用于审计与超时策略。 */
    private Instant observedAt;

    // 省略构造方法和访问方法。
}
```

工具描述应明确告诉模型：`version` 是后续写操作的必要前置条件，不是可以改写或猜测的普通参数。

```java
import org.springframework.ai.tool.annotation.Tool;

/**
 * 提供给 Agent 的订单只读工具。
 */
public class OrderQueryTools {

    private final OrderQueryService orderQueryService;

    public OrderQueryTools(OrderQueryService orderQueryService) {
        this.orderQueryService = orderQueryService;
    }

    /**
     * 查询订单当前快照。
     *
     * @param orderId 需要查询的订单标识
     * @return 包含状态、版本与读取时间的订单快照
     */
    @Tool(description = "查询订单当前状态与版本。后续变更必须携带返回的 version。")
    public OrderSnapshot queryOrder(String orderId) {
        return orderQueryService.querySnapshot(orderId);
    }
}
```

`@Tool` 的包名和属性以当前 Spring AI 官方文档为准。不同 Spring AI 版本可能存在 API 差异，落地前应核对项目实际依赖版本。

### 第二步：让变更提案绑定观察版本

```java
/**
 * Agent 生成并等待审批的订单取消提案。
 *
 * <p>expectedVersion 表示提案成立时依赖的订单版本，不允许由前端审批页面修改。</p>
 */
public class CancelOrderProposal {

    /** 提案唯一标识，用于审批和审计。 */
    private String proposalId;

    /** 目标订单标识。 */
    private String orderId;

    /** 提案依据的订单版本。 */
    private Long expectedVersion;

    /** 取消原因。 */
    private String reason;

    // 省略构造方法和访问方法。
}
```

提案入库时同时保存发起人、租户、快照摘要、审批状态和过期时间。审批页面展示关键事实与版本，但不能让浏览器重新填写 `expectedVersion`；提交时应由后端根据 `proposalId` 读取原始提案。

### 第三步：实体使用乐观锁版本

```java
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Version;

/**
 * 订单持久化实体。
 *
 * <p>version 由 JPA 管理，用于发现读取后发生的并发修改。</p>
 */
@Entity
public class OrderEntity {

    /** 订单主键。 */
    @Id
    private String id;

    /** 当前订单状态。 */
    private String status;

    /** 乐观锁版本。 */
    @Version
    private Long version;

    // 省略业务方法和访问方法。
}
```

Jakarta Persistence 规范定义了版本字段与乐观锁行为。旧版 Spring Boot 项目可能仍使用 `javax.persistence.Version`，应以项目依赖为准，不要混用命名空间。

### 第四步：最终提交时复核版本和业务状态

```java
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 订单取消提交服务。
 *
 * <p>负责在短事务内校验提案依据并完成状态变更，不把并发判断交给模型。</p>
 */
@Service
public class OrderCancellationService {

    private final OrderRepository orderRepository;
    private final CancelOrderProposalRepository proposalRepository;

    public OrderCancellationService(
            OrderRepository orderRepository,
            CancelOrderProposalRepository proposalRepository) {
        this.orderRepository = orderRepository;
        this.proposalRepository = proposalRepository;
    }

    /**
     * 提交已经批准的取消提案。
     *
     * @param proposalId 已批准提案标识
     * @throws StaleAgentObservationException 当前订单版本与提案依据不一致时抛出
     * @throws IllegalOrderStateException 当前状态不再允许取消时抛出
     */
    @Transactional
    public void commitApprovedProposal(String proposalId) {
        CancelOrderProposal proposal = proposalRepository.getApprovedProposal(proposalId);
        OrderEntity order = orderRepository.getReferenceById(proposal.getOrderId());

        // MAIN：版本不一致说明 Agent 的决策依据已经过期，必须终止本次提交。
        if (!proposal.getExpectedVersion().equals(order.getVersion())) {
            throw new StaleAgentObservationException(
                    proposal.getOrderId(),
                    proposal.getExpectedVersion(),
                    order.getVersion());
        }

        // MAIN：即使版本一致，也要由领域层校验当前状态是否允许执行动作。
        if (!"PAID".equals(order.getStatus())) {
            throw new IllegalOrderStateException(order.getId(), order.getStatus());
        }

        order.cancel(proposal.getReason());
        proposalRepository.markCommitted(proposalId);
    }
}
```

显式版本比较让错误原因清晰，`@Version` 则继续保护检查之后到事务提交之间的并发修改。两者解决的观察窗口不同，不能只保留其中一个。

如果写操作发生在远程 HTTP 服务，可以使用类似条件请求的语义：查询返回 ETag，提交发送 `If-Match`。RFC 9110 规定，`If-Match` 条件不成立时，服务器不得执行请求的方法；具体状态码与接口契约仍应由服务端统一设计。

### 第五步：把冲突变成编排器能理解的终止原因

版本冲突不是普通网络抖动。编排器收到 `STALE_OBSERVATION` 后应执行确定性动作：

```text
STALE_OBSERVATION
  -> 标记原提案失效
  -> 重新查询当前快照
  -> 重新评估目标是否仍成立
  -> 生成新提案
  -> 高风险动作重新审批
```

不要让模型看到一段数据库异常文本后自由决定“继续重试”。工具错误协议应返回稳定错误码、旧版本、新版本和允许的下一步，但不暴露 SQL、堆栈或内部表结构。

## 与 Spring AI Tool Calling 的边界

Spring AI 可以帮助你声明工具、生成工具参数 Schema、执行工具回调并把结果返回模型，但它不会自动知道某个订单快照何时失效。

建议按以下职责拆分：

| 层次 | 负责内容 | 不应负责 |
| --- | --- | --- |
| Spring AI / 模型 | 选择查询工具、解释快照、提出候选动作 | 判断数据库版本是否仍有效 |
| Agent 编排层 | 保存观察版本、管理提案与审批、处理冲突状态 | 绕过领域服务直接更新数据 |
| 领域服务 | 权限、版本、状态规则、幂等性与事务提交 | 信任模型声称的当前状态 |
| 数据库或远程服务 | 原子更新、乐观锁或条件写入 | 理解自然语言业务意图 |

工具参数 Schema 只能约束“有没有传 `expectedVersion`、类型对不对”，无法证明这个版本仍是当前版本。一致性校验必须发生在写入端。

## 常见坑

### 1. 只在查询结果里显示更新时间

时间可以帮助审计，却不一定能唯一标识版本。优先使用由数据源生成并参与条件写入的版本字段或 ETag。

### 2. 审批通过后永久有效

审批针对的是某个事实快照。审批等待期间发生版本变化，原审批应失效，而不是自动作用于新状态。

### 3. 冲突后自动替换 expectedVersion

这等于绕过前置条件。新版本可能代表已发货、已退款或已被其他人处理，必须重新规划。

### 4. 只依赖 Prompt 要求模型重新查询

模型可能漏查、误传版本或在长上下文中引用旧值。Prompt 可以解释流程，但不能替代写服务的强制校验。

### 5. 用长事务覆盖模型调用

模型和人工步骤耗时不可控。应先生成提案，再在最终提交时开启短事务并复核条件。

### 6. 把所有冲突都无限重试

持续变化的热点对象可能反复冲突。应设置重新规划次数、总截止时间和人工接管条件。

### 7. 只校验版本，不校验领域状态

版本一致只说明对象未被其他写操作改变，不代表动作一定合法。权限、金额、状态机和业务规则仍需在提交时重新校验。

## 实践建议

1. 先盘点所有 Agent 写工具，找出依赖先前查询结果的动作。
2. 让查询工具返回最小业务快照和稳定版本，不返回无关的大对象。
3. 在提案或审批记录中保存 `expectedVersion`，并禁止客户端改写。
4. 在最终写服务的短事务内完成版本校验、领域校验和状态更新。
5. 为远程工具定义条件写入协议，不要只传资源标识和新值。
6. 将 `STALE_OBSERVATION` 与参数错误、权限拒绝、临时故障分开处理。
7. 版本冲突后重新读取、重新规划；高风险动作重新审批。
8. 记录运行标识、提案标识、观察版本、提交版本、冲突次数和最终处理方式。
9. 测试审批期间并发修改、同一提案重复提交、提交瞬间并发更新和热点对象连续冲突。

## 总结

Agent 的工具结果不是永远有效的事实，而是带版本的一次观察。

要阻止旧工具结果驱动新写操作，关键不是让模型“更谨慎”，而是建立可验证的提交协议：

- 查询返回版本化快照；
- 变更提案绑定观察版本；
- 审批只对特定版本有效；
- 提交前由后端复核版本和领域状态；
- 数据层用乐观锁或条件请求保证原子性；
- 冲突后重新读取和规划，而不是偷偷替换版本重试。

当“我看见了什么”和“我现在要修改什么”通过版本号连起来后，Agent 才能在真实的并发业务系统里可靠执行，而不只是基于一份可能已经过期的上下文做出看似合理的决定。

## 参考资料

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring Data JPA Reference：Locking](https://docs.spring.io/spring-data/jpa/reference/jpa/locking.html)
- [Jakarta Persistence 3.2 Specification](https://jakarta.ee/specifications/persistence/3.2/jakarta-persistence-spec-3.2)
- [RFC 9110：HTTP Semantics（If-Match）](https://www.rfc-editor.org/rfc/rfc9110.html#name-if-match)

