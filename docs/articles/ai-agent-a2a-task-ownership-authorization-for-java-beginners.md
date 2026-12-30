---
title: A2A 任务访问授权入门：拿到 taskId，不等于能查看、取消和订阅任务
description: 面向 Java 与 Spring Boot 初学者，讲清 A2A taskId、contextId 的身份边界，以及多租户任务的对象级授权落地方式。
date: 2026-12-07
tags:
  - AI Agent
  - LLM
  - A2A
  - Spring Boot
  - 访问控制
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L3-进阶
articleType: deep-dive
---

# A2A 任务访问授权入门：拿到 taskId，不等于能查看、取消和订阅任务

你的采购 Agent 把询价任务委托给远端 Agent，服务端返回一个 `taskId`。前端随后拿这个 ID 查询进度、订阅状态，必要时还可以取消任务。

如果服务端只执行 `taskStore.get(taskId)`，风险就出现了：另一个已经登录的用户只要得到这个 ID，也可能读取报价、下载制品，甚至取消任务。

这类问题的本质不是 ID 不够随机，而是缺少**对象级授权**。A2A 中的 `taskId` 是任务引用，`contextId` 是上下文关联标识；它们都不是授权凭据。可靠实现必须在每次读取、取消、订阅或继续任务时，根据可信身份、租户、任务归属和动作类型重新判断权限。

## 一、先分清认证、标识和授权

初学者最容易把三个概念混在一起：

| 概念 | 回答的问题 | A2A 场景示例 |
| --- | --- | --- |
| 认证 | 调用者是谁 | JWT 中经过验证的用户与租户 |
| 标识 | 要操作哪个对象 | `taskId`、`contextId` |
| 授权 | 调用者能否执行该动作 | 能否读取、取消或订阅这个任务 |

一个有效 JWT 只能证明调用者身份可信，不能证明他可以操作任意 `taskId`。同样，UUID 难以猜测只能降低碰撞和枚举概率，不能代替权限判断。ID 仍可能从日志、浏览器历史、通知链接、监控数据或其他响应中泄露。

OWASP 把“接口接收对象 ID，却没有校验当前主体能否操作该对象”归类为对象级授权失效。修复原则很直接：**每个接收对象 ID 的入口，都要校验当前主体对该对象和该动作的权限。**

## 二、A2A 中哪些入口需要任务级授权

A2A 规范要求服务端对每个协议操作执行授权，并将结果限制在调用者获准访问的边界内。下面这些操作都会读取或改变具体任务：

- `GetTask`：读取任务状态、历史和制品；
- `CancelTask`：改变任务执行；
- `SubscribeToTask`：持续接收当前状态和后续更新；
- 推送通知配置操作：读取或修改任务的回调地址与配置；
- 继续已有任务：向同一任务或上下文追加消息；
- 任务列表：即使没有传 `contextId`，也不能返回越权任务。

规范把“任务不存在”和“调用者不可访问”统一表示为 `TaskNotFoundError`。这很重要：若接口分别返回“404 不存在”和“403 无权限”，攻击者就能判断某个真实任务是否存在。

对外可以统一错误，对内仍应记录脱敏审计信息，例如主体、租户、动作、拒绝原因和请求 ID，便于排查越权尝试。

## 三、contextId 只负责关联，不负责授权

`contextId` 用来关联多轮交互。远端 Agent 可以借助它理解前序任务和消息，让新的任务延续同一业务上下文。

但“属于同一上下文”不等于“当前调用者有权读取整个上下文”。如果服务端收到一个 `contextId` 后，就加载该上下文下全部任务、消息和制品，泄露一个 ID 可能扩大成整段业务历史泄露。

正确边界是：

```text
收到 taskId 或 contextId
  -> 从认证上下文读取 tenantId 与 subject
  -> 查询该主体获准访问的对象
  -> 校验具体动作 READ / CANCEL / SUBSCRIBE / CONTINUE
  -> 只加载授权范围内的消息与制品
```

`contextId` 可以作为查询条件，但不能成为权限条件的替代品。

## 四、适用场景与不适用场景

### 必须做对象级授权的场景

- 一个 A2A 服务同时服务多个租户或多个用户；
- 任务中包含订单、合同、代码、报告等敏感制品；
- 允许查询、取消、订阅或继续远端长任务；
- 管理员、观察者、发起人拥有不同动作权限；
- 任务 ID 会经过浏览器、消息队列、Webhook 或日志链路传播。

### 不应过度设计的场景

- 完全离线、单主体、没有远程访问入口的本地实验；
- 只演示协议格式且不保存真实业务数据的短期样例；
- 所有调用都由同一受控服务账户发起，且业务明确接受账户级共享。

即便属于后两类场景，也应在转向多用户或生产环境时先补授权模型，而不是把内存 Map 直接暴露到网络上。

## 五、Spring Boot 落地：建立服务端权威归属

下面的表结构属于应用侧设计，不是 A2A 协议规定的数据模型。

```sql
CREATE TABLE a2a_task_ownership (
    task_id VARCHAR(100) NOT NULL,
    tenant_id VARCHAR(64) NOT NULL,
    owner_subject VARCHAR(128) NOT NULL,
    context_id VARCHAR(100),
    created_at TIMESTAMP NOT NULL,
    PRIMARY KEY (task_id)
);
```

字段长度必须以项目真实数据库设计为准。这里的数值只用于说明结构，不能直接复制成生产迁移脚本。

`tenantId` 和 `subject` 必须来自已经验证的认证上下文，不能信任请求 metadata、模型输出或消息正文自报的身份。

### 1. 定义动作，而不是只有一个 canAccess

共享任务可能允许审计员读取，但不允许其取消。授权接口需要表达动作差异：

```java
/**
 * A2A 任务动作，区分只读访问与会改变任务的操作。
 */
public enum A2aTaskAction {
    READ,
    CANCEL,
    SUBSCRIBE,
    CONTINUE
}
```

```java
/**
 * 当前已认证主体。
 *
 * @param tenantId 服务端确认的租户标识
 * @param subject 服务端确认的稳定主体标识
 */
public record AuthenticatedPrincipal(String tenantId, String subject) {
}
```

### 2. 把租户和主体条件下推到数据库

不要先按 `taskId` 查出完整任务，再在 Java 内存中判断租户。更稳妥的做法是让越权数据根本不离开数据库：

```java
/**
 * 查询 A2A 任务归属关系。
 */
public interface TaskOwnershipRepository extends JpaRepository<TaskOwnership, String> {

    /**
     * 按任务、租户与主体查询唯一归属记录。
     *
     * @param taskId A2A 任务标识
     * @param tenantId 当前认证租户
     * @param ownerSubject 当前认证主体
     * @return 当前主体拥有的任务归属记录
     */
    Optional<TaskOwnership> findByTaskIdAndTenantIdAndOwnerSubject(
            String taskId,
            String tenantId,
            String ownerSubject
    );
}
```

```java
/**
 * A2A 任务对象级授权服务。
 *
 * <p>负责把可信身份、任务归属和动作权限组合成确定性授权结果。</p>
 */
@Service
public class A2aTaskAuthorizationService {

    private final TaskOwnershipRepository taskOwnershipRepository;
    private final TaskAclRepository taskAclRepository;

    public A2aTaskAuthorizationService(TaskOwnershipRepository taskOwnershipRepository,
                                       TaskAclRepository taskAclRepository) {
        this.taskOwnershipRepository = taskOwnershipRepository;
        this.taskAclRepository = taskAclRepository;
    }

    /**
     * 校验当前主体是否可以对任务执行指定动作。
     *
     * @param principal 当前已认证主体
     * @param taskId A2A 任务标识
     * @param action 目标动作
     * @throws TaskNotAccessibleException 任务不存在或当前主体无权访问时抛出
     */
    public void check(AuthenticatedPrincipal principal,
                      String taskId,
                      A2aTaskAction action) {
        boolean owner = taskOwnershipRepository
                .findByTaskIdAndTenantIdAndOwnerSubject(
                        taskId,
                        principal.tenantId(),
                        principal.subject()
                )
                .isPresent();

        boolean aclAllowed = taskAclRepository.existsAllowedAction(
                taskId,
                principal.tenantId(),
                principal.subject(),
                action
        );

        // MAIN：无归属记录且没有明确 ACL 时失败关闭，不能把缺失配置解释为允许。
        if (!owner && !aclAllowed) {
            throw new TaskNotAccessibleException(taskId);
        }
    }
}
```

这里没有添加默认租户、匿名主体或异常吞噬逻辑。身份缺失、归属缺失和租户不匹配都应尽早失败。

### 3. 在每个协议动作入口调用授权

传输适配层可以把 A2A 操作映射为业务动作：

| A2A 操作 | 建议业务动作 |
| --- | --- |
| `GetTask` | `READ` |
| `CancelTask` | `CANCEL` |
| `SubscribeToTask` | `SUBSCRIBE` |
| 向已有任务追加消息 | `CONTINUE` |

```java
/**
 * 处理 A2A 任务查询，在读取任务内容前完成对象级授权。
 */
@Service
public class A2aTaskQueryService {

    private final A2aTaskAuthorizationService authorizationService;
    private final A2aTaskRepository taskRepository;

    /**
     * 查询当前主体有权读取的任务。
     *
     * @param principal 当前已认证主体
     * @param taskId A2A 任务标识
     * @return 授权范围内的任务快照
     */
    public A2aTaskSnapshot getTask(AuthenticatedPrincipal principal, String taskId) {
        authorizationService.check(principal, taskId, A2aTaskAction.READ);
        return taskRepository.findRequired(taskId);
    }
}
```

实际接入 A2A Java SDK 时，可以由宿主完成认证，再通过 SDK 的 `TaskAuthorizationProvider` 承接任务级检查。具体接口签名可能随 SDK 版本变化，应以项目所用版本 Javadoc 为准。不要声称 SDK 会替应用验证 JWT 或自动理解租户所有权。

## 六、创建任务时原子登记所有权

只保护查询入口还不够。新任务创建时必须可靠地把 `taskId` 绑定到当前主体，否则并发请求可能争抢或覆盖所有权。

建议满足三个条件：

1. `task_id` 有数据库唯一约束；
2. 任务记录与所有权记录处于同一可靠提交边界；
3. 已存在的所有权不能被后到请求覆盖。

```java
/**
 * 创建任务并登记服务端权威所有权。
 */
@Transactional
public A2aTaskSnapshot createTask(AuthenticatedPrincipal principal,
                                  CreateTaskCommand command) {
    A2aTaskSnapshot task = taskRepository.create(command);

    // MAIN：使用唯一键插入所有权，不允许后到请求覆盖首个合法所有者。
    taskOwnershipRepository.save(new TaskOwnership(
            task.id(),
            principal.tenantId(),
            principal.subject(),
            task.contextId(),
            Instant.now()
    ));
    return task;
}
```

如果 SDK 的任务存储与业务数据库不能共用事务，应设计明确的失败补偿或事件驱动登记流程，并确保所有权未知期间不允许外部读取。不能为了“先跑起来”而默认放行。

## 七、订阅是长连接，撤权后也要停止

`SubscribeToTask` 在建立连接时必须检查读取权限。但长连接可能持续数分钟甚至数小时，期间用户可能被禁用、租户被冻结或共享权限被撤销。

至少要定义一种撤权策略：

- 权限版本变化时向订阅节点发布事件并关闭连接；
- 在发送关键状态或制品前重新检查权限；
- 为订阅设置较短租约，到期后重新授权；
- 多实例环境中通过共享消息通道传播撤权事件。

这属于应用侧增强，A2A 规范没有替你规定完整的撤权传播算法。关键是不要把“连接建立时允许”误解为“连接终身允许”。

## 八、任务列表和分页同样会越权

对象级授权不只作用于单个 `taskId`。列表查询常见的错误是：先查询全租户数据，再在 Java 中过滤，或者只有传入 `contextId` 时才加权限条件。

正确方式是在查询层始终绑定授权范围：

```sql
SELECT t.*
FROM a2a_task t
JOIN a2a_task_ownership o ON o.task_id = t.task_id
WHERE o.tenant_id = :tenantId
  AND o.owner_subject = :subject
  AND (:contextId IS NULL OR o.context_id = :contextId)
ORDER BY t.created_at DESC, t.task_id DESC;
```

分页游标也不能只携带裸 `taskId` 后跨权限范围复用。服务端应把游标与查询条件、租户和主体绑定，或者在每次翻页时重新应用相同授权过滤。

## 九、常见坑

### 1. UUID 足够随机，所以不用授权

随机性不是权限。真实 ID 可能通过合法链路泄露，得到 ID 的用户仍不一定是所有者。

### 2. 登录成功就能访问所有任务

认证只确认身份。多租户系统还要校验租户、对象归属、共享 ACL 和动作权限。

### 3. contextId 相同就加载全部历史

上下文关联不能扩大授权。应先确认当前主体对被引用任务和上下文历史的访问权。

### 4. 无权限返回 403，不存在返回 404

差异错误会泄露任务存在性。协议层应统一映射为 `TaskNotFoundError`，真实原因只写内部审计。

### 5. 只保护取消，不保护读取和订阅

读取可能泄露消息与制品，订阅会持续泄露后续更新。它们同样需要对象级检查。

### 6. 没配置授权提供者就默认允许

这属于失败开放。A2A Java SDK 官方安全公告曾披露旧版默认任务授权缺陷，受影响版本为 `<= 1.2.0.Final`，修复版本为 `1.3.0.Final`。生产环境应使用当前受支持且已修复的版本，并提供真实的业务所有权实现。

## 十、测试清单

- 用户 A 创建任务，用户 B 用同一 `taskId` 查询、取消、订阅，全部失败；
- 同一用户切换租户后访问原任务，失败；
- 只知道 `contextId` 时，无法加载不属于自己的历史任务；
- 不存在任务与无权限任务对外表现一致；
- 观察者可以读取但不能取消，动作级权限生效；
- 所有权记录缺失时失败关闭；
- 并发创建相同 `taskId` 时，后到请求不能覆盖所有者；
- 任务列表、搜索和分页不会带出其他租户数据；
- 权限撤销后，已有订阅按系统策略终止；
- 审计日志能区分“不存在”和“越权”，但不会记录完整消息与敏感制品。

## 十一、实践建议

1. 把 `tenantId`、`subject` 固定从认证上下文读取；
2. 使用“主体 + 租户 + 对象 + 动作”做授权决策；
3. 把授权过滤下推到数据库，不让越权数据先进入内存；
4. 新任务与所有权原子登记，归属未知时失败关闭；
5. 对外统一任务不可见错误，对内保留脱敏审计；
6. 对列表、分页、订阅和继续任务使用同一授权边界；
7. 升级 A2A SDK 后仍要回归跨租户用例，不能把依赖升级当成业务授权实现。

## 十二、总结

A2A 让 Agent 能围绕 `taskId` 查询、取消、订阅和继续远端任务，但 ID 只解决“定位哪个任务”，不解决“谁有权操作”。

面向 Spring Boot 多租户系统，可靠边界是：宿主先完成认证，应用从可信上下文取得主体和租户，再按对象与动作授权；数据库查询直接带上权限条件，创建任务时原子登记所有权，长连接还要考虑运行中撤权。

记住一句话：**`taskId` 是地址，不是钥匙；知道任务在哪里，不代表你能打开它。**

## 参考资料

- [A2A Protocol Dev Specification：Security Considerations](https://a2a-protocol.org/dev/specification/#13-security-considerations)
- [A2A Protocol Specification](https://github.com/a2aproject/A2A/blob/main/docs/specification.md)
- [A2A Protocol Latest Specification](https://a2a-protocol.org/latest/specification/)
- [A2A Java SDK Security Overview](https://github.com/a2aproject/a2a-java/security)
- [A2A Java SDK Security Advisory：Fail-open default task authorization](https://github.com/a2aproject/a2a-java/security/advisories/GHSA-qw47-mcm5-934w)
- [A2A Java SDK Releases](https://github.com/a2aproject/a2a-java/releases)
- [OWASP API1:2023 Broken Object Level Authorization](https://api-security.owasp.org/editions/2023/en/0xa1-broken-object-level-authorization/)
- [OWASP Authorization Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)
- [OWASP Insecure Direct Object Reference Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Insecure_Direct_Object_Reference_Prevention_Cheat_Sheet.html)
