---
title: AI Coding 避坑：兜底方案不是默认答案，什么时候该用，什么时候不要用
description: 梳理兜底方案的适用边界，说明为什么在 AI Coding 场景下不推荐默认生成 fallback、默认值、吞异常和静默继续执行。
date: 2026-06-12
tags:
  - AI Coding
  - 兜底方案
  - 代码审查
category: AI Coding 避坑指南
---

# AI Coding 避坑：兜底方案不是默认答案，什么时候该用，什么时候不要用

## 这个坑通常出现在什么场景

使用 AI Coding 时，很容易出现一种“看起来很负责”的代码：AI 会主动补默认值、补空对象、补 `try-catch`，或者在关键条件不满足时让流程继续走下去。

这类代码第一次看通常很顺眼，因为它似乎让系统“更稳”。但放到真实业务里，它可能会把问题变得更隐蔽：

- 本来应该失败的请求，被默认值伪装成成功。
- 本来应该暴露的异常，被日志记录后吞掉。
- 本来应该中断的状态流转，被兜底分支继续推进。
- 本来应该由业务明确决定的降级策略，被 AI 自作主张补成了“保险写法”。

兜底方案不是不能用，但它必须来自明确的业务设计，而不是来自 AI 对“健壮性”的默认想象。

## 什么是兜底方案

这里说的兜底方案，不只是微服务里的 fallback，也包括日常业务代码里常见的“失败后给一个替代结果”的写法。

常见形式包括：

- 查询失败时返回空字符串、空集合或默认对象。
- 调用失败后捕获异常，只记录日志，然后继续执行。
- 外部服务不可用时返回缓存、历史值或固定默认值。
- 参数不满足条件时静默跳过，不抛错、不返回明确失败。
- 状态不符合预期时强行回退到某个默认状态。

在分布式系统里，fallback 常被放在 retry、timeout、circuit breaker 等韧性策略旁边讨论。Martin Fowler 在介绍 Circuit Breaker 时强调，断路器会在失败达到阈值后停止继续调用，并通常需要监控告警；Microsoft Azure 架构文档也把 Retry 和 Circuit Breaker 区分开来：重试用于预期可能恢复的临时失败，断路器用于阻止继续调用大概率失败的操作。

这说明一件事：成熟系统里的兜底不是“随手补一个默认返回”，而是围绕故障边界、用户体验、监控告警和补偿机制设计出来的策略。

## 哪些场景下适用

兜底方案适用的前提只有一个：**业务明确允许降级，并且降级结果不会伪造核心事实。**

比较合理的场景有几类。

### 1. 非核心展示可以降级

例如首页推荐、统计摘要、头像展示、辅助标签等内容，如果外部接口短暂失败，可以展示缓存、空状态或默认文案。

这类兜底的关键点是：用户不会因为这个默认结果做出关键业务决策，系统也不会因此写入错误数据。

### 2. 外部非关键能力不可用

例如短信供应商失败后切换另一个供应商，地图服务失败后隐藏距离信息，风控画像暂时不可用时进入人工审核。

这里的兜底不是“假装成功”，而是切换到业务认可的替代流程。

### 3. 已经有明确降级协议

例如接口文档明确约定：推荐服务失败时返回空推荐列表；库存趋势服务失败时展示“暂无趋势数据”；实时价格服务失败时禁止下单，只允许查看历史价格。

这类兜底可以存在，因为业务、前端、后端、监控都知道它代表什么。

### 4. 有监控、告警和补偿机制

如果一个 fallback 被触发，但没有任何监控和告警，那它很容易变成“把故障藏起来”。  
合理的兜底通常至少要能回答：

- 兜底触发了多少次？
- 是哪个依赖失败导致的？
- 是否需要补偿数据？
- 是否需要通知运维或业务负责人？

如果这些问题都没有答案，就不应该轻易加兜底。

## 哪些场景下不适用

在 AI Coding 场景下，兜底方案默认不推荐。尤其是下面这些场景，不应该让 AI 随手补 fallback。

### 1. 核心业务规则校验

金额、库存、权限、状态流转、支付结果、合同状态、订单状态，这些都不适合用默认值兜底。

反例：

```java
public BigDecimal calculatePayAmount(Order order) {
    if (order == null || order.getAmount() == null) {
        return BigDecimal.ZERO;
    }
    return order.getAmount();
}
```

如果订单或金额为空，这不是“可以返回 0”的场景，而是业务前提被破坏了。

更合理的写法是尽早暴露问题：

```java
/**
 * 计算订单应付金额。
 *
 * @param order 订单信息，调用方已保证订单存在
 * @return 应付金额
 */
public BigDecimal calculatePayAmount(Order order) {
    if (order.getAmount() == null) {
        throw new IllegalStateException("订单金额不能为空，orderId=" + order.getId());
    }
    return order.getAmount();
}
```

### 2. 数据写入和状态流转

写库、扣库存、发券、审批、支付回调、退款审核，这类链路一旦失败，应该明确失败或进入清晰的补偿流程，而不是静默继续。

反例：

```java
public void approveRefund(Refund refund) {
    try {
        refund.setStatus(RefundStatusEnum.APPROVED);
        refundRepository.update(refund);
    } catch (Exception exception) {
        log.warn("退款审核失败，继续执行", exception);
    }
}
```

这段代码最大的问题是：调用方可能以为审核已经完成，但数据根本没有更新。

更合理的写法是让失败真实暴露：

```java
/**
 * 审核通过退款申请。
 *
 * @param refund 退款单
 */
public void approveRefund(Refund refund) {
    refund.setStatus(RefundStatusEnum.APPROVED);
    refundRepository.update(refund);
}
```

如果这里确实需要补偿，也应该显式进入补偿任务，而不是吞掉异常。

### 3. 上游已经保证的前提

如果控制器、校验器、工作流前置节点已经保证参数合法，服务层就不应该再生成一堆无意义兜底。

反例：

```java
public void submit(OrderCommand command) {
    if (command == null) {
        return;
    }
    if (command.getItems() == null || command.getItems().isEmpty()) {
        return;
    }
    orderService.submit(command);
}
```

如果 `command` 和 `items` 已经由上游保证合法，这些兜底只会掩盖调用链错误。

更合理的写法是保持主流程清晰：

```java
/**
 * 提交订单。
 *
 * @param command 订单提交命令，参数已在上游完成校验
 */
public void submit(OrderCommand command) {
    orderService.submit(command);
}
```

### 4. 没有恢复策略的异常

不是所有 `try-catch` 都叫容错。  
如果 catch 之后不知道如何恢复、如何补偿、如何通知调用方，那它通常只是把错误藏起来。

AI Coding 最容易犯的错误，就是把“不要让程序报错”理解成“把异常吃掉”。

## 为什么 AI Coding 场景下默认不推荐兜底

AI 生成兜底代码的倾向很强，因为它经常把“健壮性”理解成“尽量别失败”。  
但工程上的健壮性不是不报错，而是错误发生时能被准确识别、准确传播、准确处理。

默认兜底会带来几个严重问题：

1. 它会伪造成功。
   调用方拿到了默认值，就很难知道真实链路已经失败。
2. 它会污染数据。
   错误默认值一旦进入写库、统计、账务和状态流转，后续排查成本会很高。
3. 它会削弱测试。
   测试可能因为默认值而通过，但真实业务约束没有被验证。
4. 它会让问题延迟爆炸。
   本来应该在当前方法失败的问题，会拖到更远的链路才暴露。

所以在 AI Coding 中，可以采用一个强约束：

**除非业务明确要求降级，否则不要让 AI 主动生成兜底方案。**

## 可以直接使用的提示词

下面这些提示词可以直接贴给 AI，用来压制无意义 fallback。

### 生成代码前使用

```text
请严格贴合当前业务场景实现。除非我明确说明需要降级或兼容，否则不要主动添加兜底方案，不要返回默认值，不要吞掉异常，不要为了“保证流程继续执行”而添加静默分支。对于违反业务前提的情况，请让问题尽早暴露。
```

### 说明业务前提时使用

```text
当前方法的入参已经由上游完成校验，核心字段保证合法。请不要重复添加无意义判空、默认值回填或空对象兜底。实现时保持主流程清晰，如果发现业务前提被破坏，应直接抛出明确异常，而不是继续执行。
```

### review AI 代码时使用

```text
请检查本次生成代码中是否存在不必要的兜底方案，包括默认值返回、吞异常、空对象回退、静默跳过和无依据的继续执行分支。请逐项说明每个兜底是否有明确业务依据；如果没有，请删除并改为显式失败或保持主流程直接表达。
```

### 重构已有代码时使用

```text
请重构这段代码，删除没有明确业务依据的兜底逻辑。保留业务明确要求的降级路径，但必须让降级语义清晰可见，并避免把核心业务失败伪装成成功结果。
```

## 可以沉淀成什么规范

这篇文章可以沉淀成一条团队规则：

**兜底方案必须来自业务设计，不能来自 AI 的默认安全感。**

落到代码审查里，可以用下面这组检查项：

1. 默认值是否会伪造核心业务事实？
2. 异常被 catch 后是否真的有恢复策略？
3. 兜底触发后是否有监控、告警或补偿？
4. 当前链路是否明确允许降级？
5. 如果删除兜底，问题是否能更早、更准确地暴露？

如果这些问题答不上来，就不要保留兜底方案。

## 参考资料

- [Martin Fowler: Circuit Breaker](https://martinfowler.com/bliki/CircuitBreaker.html)
- [Microsoft Azure Architecture Center: Circuit Breaker pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker)
- [Microsoft Azure Architecture Center: Retry pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/retry)
- [Microsoft Azure Architecture Center: Cloud Design Patterns](https://learn.microsoft.com/en-us/azure/architecture/patterns/)
