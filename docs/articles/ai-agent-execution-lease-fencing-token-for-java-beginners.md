---
title: AI Agent 执行租约与围栏令牌入门：别让旧执行器继续写业务
description: 面向 Java 与 Spring Boot 开发者，讲清多实例 Agent 如何用租约、单调令牌和条件更新避免脑裂与陈旧提交。
date: 2026-08-18
tags:
  - AI Agent
  - Spring Boot
  - 并发控制
  - 分布式系统
category: Agent 架构与编排
domain: agent-architecture
level: L3-进阶
articleType: deep-dive
---

# AI Agent 执行租约与围栏令牌入门：别让旧执行器继续写业务

当一个 Agent 任务可以跨分钟运行时，通常会有多个 Spring Boot 实例争抢执行。实例 A 以为自己拿到了任务，随后发生长时间 GC 或网络抖动；租约过期后，实例 B 接管任务，但实例 A 恢复后仍继续调用下游。仅靠“续租”或 Redis 锁，未必能阻止这次陈旧写入。

本文以“订单售后 Agent 执行一个有副作用的工具”为例，介绍执行租约（lease）与围栏令牌（fencing token）的区别、数据库落地方式，以及 Spring AI Tool Calling 应该把边界放在哪里。核心结论是：租约决定谁暂时可以工作，围栏令牌决定旧执行器是否还有资格提交结果。

## 一、背景与问题：任务被接管后，旧实例仍可能回来

典型流程如下：

```text
调度器发现待执行任务
  -> 实例 A 抢到任务并获得租约
  -> A 调用模型和售后工具（耗时较长）
  -> A 停顿，租约过期
  -> 实例 B 接管任务并获得新租约
  -> B 完成并写入最新结果
  -> A 恢复，拿旧结果覆盖 B 的写入
```

这不是模型“推理错了”，而是分布式执行权已经变化。常见的只加锁方案有三个盲点：

1. 锁的 TTL 到期后，旧线程不会自动停止；
2. 网络分区时，旧线程可能仍能访问业务数据库或第三方接口；
3. 下游只看到一条普通写请求，无法判断请求来自哪一代执行者。

## 二、核心概念：租约、心跳与围栏令牌

### 1. 执行租约

租约是一条带截止时间的“暂时执行权”。任务记录通常包含 `ownerId`、`leaseUntil` 和状态。执行器必须在截止时间前续租，否则只能停止推进。

租约不是永久锁，也不是任务完成事实。它只回答“当前谁可以尝试推进”。

### 2. 心跳与租约过期

心跳是确定性代码定期延长 `leaseUntil` 的动作，不应交给模型决定。续租失败时，执行器必须把后续结果视为无效，并尽快停止调用工具。

### 3. 围栏令牌

每次成功接管任务时生成一个严格递增的 `fencingToken`：A 获得 41，B 接管后获得 42。所有会改变业务状态的写入都携带令牌，下游只接受不小于当前令牌的请求。这样，即使 A 的线程“复活”，令牌 41 也会被拒绝。

可以把两者记成一句话：

> 租约限制活跃执行者，围栏令牌限制陈旧写入。

## 三、适用场景与不适用场景

### 适合使用

- 多个实例共同消费 Agent 后台任务；
- 单次执行会调用模型、人工审批或外部系统，持续时间不可预测；
- 工具包含改订单、发放权益、发送通知等副作用；
- 任务需要故障转移，但又不能让旧实例覆盖新结果。

### 不适合一开始就建设

- 单机、短于一个 HTTP 请求且允许整体重算的问答；
- 所有步骤都是纯函数，没有共享写入；
- 下游完全不支持携带并校验版本令牌，且业务也无法增加代理层或本地命令表。

如果没有可验证的下游写入边界，围栏令牌只能保护本地数据库，不能凭空让第三方 API 具备“拒绝旧请求”的能力。

## 四、数据模型：把执行权变成可查询事实

下面的表只保存运行控制数据。模型消息和完整工具输出应按数据分级另行治理，不要把它们混进租约字段。

```sql
CREATE TABLE agent_run (
    run_id           VARCHAR(64)  PRIMARY KEY,
    status           VARCHAR(32)  NOT NULL,
    owner_id         VARCHAR(128),
    lease_until      TIMESTAMP,
    fencing_token    BIGINT       NOT NULL,
    version          BIGINT       NOT NULL,
    updated_at       TIMESTAMP    NOT NULL
);

CREATE UNIQUE INDEX uk_agent_run_active_owner
    ON agent_run (run_id, owner_id);
```

生产环境应根据实际数据库类型、字段长度和现有迁移规范调整 SQL。`fencing_token` 必须是只增不减的数值；`version` 可用作乐观锁，防止两个接管者同时修改同一行。

## 五、抢占与续租：用条件更新而不是先查后改

### 1. 抢占任务

抢占必须在一个短事务中完成，并同时递增围栏令牌。不要先 `SELECT` 再在事务外 `UPDATE`，否则两个实例可能都认为自己抢到了任务。

```java
/**
 * Agent 运行持久化对象。
 *
 * <p>用于保存任务状态、租约所有者和单调递增围栏令牌，核心协作对象为调度器、
 * 心跳任务与业务写入服务。</p>
 */
public class AgentRun {

    /** 运行唯一标识。 */
    private String runId;

    /** 当前执行器实例标识。 */
    private String ownerId;

    /** 租约截止时间。 */
    private Instant leaseUntil;

    /** 接管代数，任何业务写入都必须携带该值。 */
    private long fencingToken;

    /** 乐观锁版本。 */
    private long version;
}
```

```java
/**
 * 尝试抢占一个可执行的 Agent 运行。
 *
 * @param runId 运行标识
 * @param ownerId 当前实例标识
 * @param now 当前时间
 * @param newLeaseUntil 新租约截止时间
 * @return 抢占成功后的运行记录；未抢到时返回空结果
 */
@Transactional
public Optional<AgentRun> tryAcquire(
        String runId, String ownerId, Instant now, Instant newLeaseUntil) {
    int updated = jdbcTemplate.update("""
        UPDATE agent_run
           SET owner_id = ?,
               lease_until = ?,
               fencing_token = fencing_token + 1,
               version = version + 1,
               updated_at = ?
         WHERE run_id = ?
           AND status IN ('READY', 'RUNNING')
           AND (lease_until IS NULL OR lease_until < ?)
        """, ownerId, newLeaseUntil, now, runId, now);

    if (updated != 1) {
        return Optional.empty();
    }
    return Optional.of(agentRunRepository.findById(runId)
            .orElseThrow(() -> new IllegalStateException("抢占后找不到 Agent 运行")));
}
```

示例使用文本块语法表达 SQL，实际项目若仍使用 Java 8，应改为普通字符串拼接或项目已有的 SQL 映射方式。关键不在语法，而在“条件更新成功后再读取新令牌”。

### 2. 续租必须绑定所有者和令牌

```java
/**
 * 为当前执行器续租。
 *
 * @param runId 运行标识
 * @param ownerId 执行器标识
 * @param fencingToken 当前接管代数
 * @param now 当前时间
 * @param newLeaseUntil 新截止时间
 */
@Transactional
public void renew(String runId, String ownerId, long fencingToken,
                  Instant now, Instant newLeaseUntil) {
    int updated = jdbcTemplate.update("""
        UPDATE agent_run
           SET lease_until = ?, version = version + 1, updated_at = ?
         WHERE run_id = ?
           AND owner_id = ?
           AND fencing_token = ?
           AND lease_until >= ?
        """, newLeaseUntil, now, runId, ownerId, fencingToken, now);
    if (updated != 1) {
        throw new IllegalStateException("Agent 租约已失效，停止后续执行");
    }
}
```

续租失败不是普通的可忽略日志。调用方应取消后续模型流、停止工具调度，并把本地结果标记为“执行权失效”，不能继续提交。

## 六、提交结果：让业务写入检查围栏令牌

租约表上的检查还不够：旧实例可能在检查后、真正写入前再次停顿。因此，最终业务表也要保存当前令牌，并把令牌放进 `WHERE` 条件。

```java
/**
 * 提交售后 Agent 的业务结果。
 *
 * @param runId Agent 运行标识
 * @param fencingToken 当前执行代数
 * @param ticketId 售后工单编号
 * @param result 经过业务校验的结果
 */
@Transactional
public void commitResult(String runId, long fencingToken,
                         String ticketId, TicketResult result) {
    int updated = jdbcTemplate.update("""
        UPDATE after_sales_task
           SET result_json = ?,
               agent_fencing_token = ?,
               status = 'COMPLETED',
               updated_at = CURRENT_TIMESTAMP
         WHERE run_id = ?
           AND ticket_id = ?
           AND status IN ('RUNNING', 'WAITING_RESULT')
           AND agent_fencing_token < ?
        """, result.toJson(), fencingToken, runId, ticketId, fencingToken);

    if (updated != 1) {
        throw new IllegalStateException("结果提交被拒绝：执行器已陈旧或任务已结束");
    }
}
```

这里的 `agent_fencing_token < ?` 同时允许同一代的幂等重试吗？不允许。若需要同一代重复提交，应增加独立的幂等键和唯一约束；围栏令牌解决“新旧执行者”，幂等键解决“同一动作重复提交”，两者不能互相替代。

## 七、把 Spring AI 放在正确边界

Spring AI Tool Calling 的边界是：模型提出工具调用请求，应用负责执行工具并把结果返回模型。租约和围栏令牌应由应用编排器、事务和领域服务控制，而不是写进 Prompt 让模型自觉遵守。

```java
/**
 * 售后 Agent 工具。
 *
 * <p>模型只能请求创建动作；真正执行前由应用读取可信运行上下文并校验租约，
 * 业务写入时再由领域服务校验围栏令牌。</p>
 */
@Component
public class AfterSalesTools {

    private final AgentLeaseService leaseService;
    private final AfterSalesService afterSalesService;

    /**
     * 创建售后工单。
     *
     * @param request 模型生成且通过参数校验的请求
     * @param toolContext 应用注入的运行上下文
     * @return 工单创建结果
     */
    @Tool(description = "创建售后工单；仅在当前 Agent 仍持有执行租约时调用")
    public TicketResult createTicket(CreateTicketRequest request,
                                     ToolContext toolContext) {
        AgentRunContext context = (AgentRunContext) toolContext.getContext()
                .get("agentRun");
        leaseService.assertActive(context.runId(), context.ownerId(),
                context.fencingToken());
        return afterSalesService.create(
                request.orderNo(), request.description(), context.fencingToken());
    }
}
```

`ToolContext` 只适合传递本次调用的可信运行上下文，不能替代持久化租约，也不能让模型决定 `ownerId` 或 `fencingToken`。如果工具调用耗时很长，应在工具内部或下游写入前再次检查，而不是只在调用开始检查一次。

## 八、常见坑

### 把 Redis 锁当成完整方案

分布式锁可以帮助减少并发，但锁过期后旧线程仍可能运行。没有围栏令牌，下游无法识别旧请求。

### 用本机时间判断谁更新

不同机器时钟可能漂移。租约判断应依赖同一个数据库或一致的时间源；心跳应设置安全余量，不能把截止时间当成精确的“自动停止信号”。

### 续租成功就认为任务安全

续租只说明当前时刻仍拥有租约，不能覆盖之前已经发出的外部请求。所有有副作用的写入都必须携带令牌并在服务端校验。

### 令牌可回退或重新随机生成

令牌必须单调递增，并与任务接管事务绑定。随机 UUID 能标识请求，却无法比较新旧代数。

### 让模型负责恢复和抢占

模型可以建议下一步，但不能决定执行权、租约截止时间或是否覆盖业务状态。状态迁移、权限、令牌和失败分类都应由确定性代码完成。

## 九、实践建议：从最小闭环开始

1. 先为 Agent 运行增加 `ownerId`、`leaseUntil`、`fencingToken` 和 `version`。
2. 用一条带条件的更新语句完成抢占，成功后读取新令牌。
3. 用定时心跳续租，续租失败立即停止本地推进。
4. 在业务写表和关键下游适配层校验令牌；无法校验的第三方写入要进入命令表和对账流程。
5. 为同一业务动作增加稳定幂等键，单独处理重复请求。
6. 记录抢占、续租失败、令牌拒绝和接管次数，建立告警而不是只打印异常堆栈。
7. 用故障注入测试验证：暂停旧实例、等待租约过期、让新实例完成，再恢复旧实例，旧结果必须被拒绝。

## 十、总结

Agent 的多实例执行问题，不能只靠“加一个锁”解决。租约提供暂时的执行权，心跳维持租约，单调递增的围栏令牌阻止陈旧执行器提交结果，幂等键则防止同一动作重复生效。Spring AI 负责模型与工具之间的调用协议，应用仍必须在事务、领域服务和下游适配层守住真正的执行边界。

当你的 Agent 开始跨进程运行、包含长耗时工具或具备业务副作用时，可以先实现这条最小闭环：**条件抢占 → 令牌递增 → 续租失效即停 → 写入校验令牌 → 幂等与对账**。

## 参考资料

1. [Spring AI Tool Calling 官方文档](https://docs.spring.io/spring-ai/reference/api/tools.html)
2. [Kubernetes Leases 官方文档](https://kubernetes.io/docs/concepts/architecture/leases/)
3. [Spring Data JPA Locking 官方文档](https://docs.spring.io/spring-data/jpa/reference/jpa/locking.html)
4. [Hazelcast FencedLock 官方文档](https://docs.hazelcast.com/hazelcast/5.5/data-structures/fencedlock)
5. [Java `Clock` 官方 API 文档](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/time/Clock.html)
