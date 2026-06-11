---
title: AI Coding 避坑：别让防御性代码和一次性辅助方法毁掉主流程
description: 复盘 AI Coding 中常见的过度防御、一次性辅助方法和过早抽象问题，帮助你把代码拉回真实业务场景。
date: 2026-06-11
tags:
  - AI Coding
  - 防御性代码
  - 代码审查
category: AI Coding 避坑指南
---

# AI Coding 避坑：别让防御性代码和一次性辅助方法毁掉主流程

## 这个坑通常出现在什么场景

这个坑非常常见，尤其容易出现在下面几类场景里：

- 你只给了 AI 一个比较宽泛的需求，却没有说清楚当前业务前提和输入约束。
- 你要求它“写得健壮一点”“写得完整一点”“写得优雅一点”，但没有进一步限定什么叫“健壮”。
- 你让它帮你“顺手优化一下结构”，结果它开始大量抽取 `buildXxx`、`resolveXxx`、`parseXxx` 之类的方法。
- 你在 review 时主要看“能不能跑”，没有继续追问“这些结构到底是不是当前业务真正需要的”。

AI 在这类情况下，往往会优先生成一套“看起来很稳妥”的代码。第一次看，它像是在帮你补风险；但只要脱离真实业务约束，它就很容易把代码带向另一种问题：**形式上更完整，实际上更难维护。**

## 错误姿势是什么

最典型的错误姿势有三类。

### 1. 过度防御性代码

明明上游已经保证数据合法，AI 还是会补上一层又一层判空、默认值和兜底返回。

反例：

```java
public String queryUserName(Long userId) {
    if (userId == null) {
        return "";
    }
    User user = userService.getById(userId);
    if (user == null) {
        return "";
    }
    if (user.getName() == null) {
        return "";
    }
    return user.getName();
}
```

这类写法的问题不在于“语法错了”，而在于它把真实问题藏起来了。  
如果 `userId`、用户存在性、本次查询链路本来就是当前业务前提，那这种层层兜底只会让错误静悄悄地流过去。

更贴近业务的写法通常会更直接：

```java
/**
 * 根据用户标识查询用户名。
 *
 * @param userId 用户标识，调用方已保证非空
 * @return 用户名
 */
public String queryUserName(Long userId) {
    User user = userService.getById(userId);
    if (user == null) {
        throw new IllegalStateException("未查询到对应用户，userId=" + userId);
    }
    return user.getName();
}
```

### 2. 一次性辅助方法过多

AI 很喜欢把原本线性的简单逻辑拆成多个私有方法，表面上像是“结构更清晰”，实际上只是增加了跳转成本。

反例：

```java
public void createOrder(OrderCreateCommand command) {
    Order order = buildOrder(command);
    saveOrder(order);
}

private Order buildOrder(OrderCreateCommand command) {
    Order order = new Order();
    order.setUserId(command.getUserId());
    order.setAmount(command.getAmount());
    order.setRemark(command.getRemark());
    return order;
}
```

如果 `buildOrder` 只调用一次，而且内部只是简单赋值，那它通常没有独立存在的价值。

更直接的写法反而更清楚：

```java
/**
 * 创建订单。
 *
 * @param command 创建订单命令
 */
public void createOrder(OrderCreateCommand command) {
    Order order = new Order();
    order.setUserId(command.getUserId());
    order.setAmount(command.getAmount());
    order.setRemark(command.getRemark());
    saveOrder(order);
}
```

### 3. 过早抽象

当前只有一种实现、一个场景、一个调用方时，AI 也可能会提前把接口、策略、模板模式全搭好。

反例：

```java
public interface UserNameFormatter {

    String format(User user);
}

public class DefaultUserNameFormatter implements UserNameFormatter {

    @Override
    public String format(User user) {
        return user.getName();
    }
}
```

如果现在根本没有第二种格式化规则，也没有明确扩展计划，这种抽象更像是在服务“想象中的未来”，而不是服务当前需求。

更合理的写法可能只是：

```java
/**
 * 获取用户展示名称。
 *
 * @param user 用户信息
 * @return 展示名称
 */
public String getDisplayName(User user) {
    return user.getName();
}
```

## 为什么会出错

这个坑之所以反复出现，不是因为 AI “故意写差”，而是因为它很容易沿着下面几种倾向生成代码：

1. 它更偏好“保险写法”。
   当业务前提不清楚时，AI 往往会默认把潜在风险都兜住，于是出现大量判空、默认值和吞异常逻辑。
2. 它更偏好“形式工整”。
   为了让代码看起来分层清晰，它会机械式拆方法，即使这些方法没有复用价值，也没有明确业务语义。
3. 它更偏好“假设未来会扩展”。
   只要你说了“可扩展”“结构清晰”“便于维护”，它就可能提前上接口、策略和抽象层。
4. 人也容易被“看起来很稳”迷惑。
   很多时候我们 review AI 代码，第一反应是“挺完整”，而不是继续追问“这些结构是不是当前业务真正需要的”。

本质上，这不是单纯的代码风格问题，而是**业务约束没有被明确表达，导致 AI 用自己的默认安全偏好填补了空白。**

## 应该如何修复

这个问题最好从两个阶段处理：生成前约束，生成后审查。

### 1. 在提示词里直接收紧边界

不要只说“写得优雅一点”“健壮一点”，这种描述对 AI 来说太宽泛了。  
更有效的方式是把你真正想要的限制直接写清楚。

可以直接复用类似这样的约束：

> 请严格贴合当前业务场景实现，不要为了通用性添加额外防御性逻辑；不要生成无实际意义的判空、默认值、兜底分支或吞异常代码；不要创建只使用一次的一次性辅助函数；如果某段逻辑可以直接在主流程中清晰表达，就不要额外抽取 `buildXXX`、`resolveXXX`、`parseXXX` 一类方法。

这类提示比“代码简洁一点”有效得多，因为它告诉 AI：  
**什么不能做，什么情况下才允许抽象。**

### 2. 先给清楚业务前提，再让 AI 写代码

AI 之所以喜欢补防御性代码，很多时候是因为它根本不知道你的真实约束边界。

例如，应该尽量提前告诉它：

- 哪些参数一定非空
- 哪些字段已经在控制层或上游校验过
- 哪些异常应该尽早失败，而不是吞掉
- 当前是不是只服务单一场景，不需要提前抽象
- 当前不考虑未来兼容分支或历史包袱

比如这段代码：

```java
public void submit(OrderCommand command) {
    if (command == null) {
        return;
    }
    if (command.getUserId() == null) {
        return;
    }
    if (command.getItems() == null || command.getItems().isEmpty()) {
        return;
    }
    orderService.submit(command);
}
```

如果你提前说明“控制器层已完成参数校验，`command`、`userId`、`items` 均保证合法”，更合理的实现通常就是：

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

### 3. 把“为什么要抽方法”纳入追问

如果 AI 抽出了多个私有方法，不要立刻接受。可以继续追问：

- 这个方法是否会被复用？
- 这个方法是否表达了独立完整的业务语义？
- 如果不抽取，主流程是否真的会明显更难懂？

如果这几个问题都答不上来，这个方法大概率只是“结构噪音”。

### 4. 把“一次性辅助方法排查”作为固定 review 动作

很实用的一种审查方式是：每次看 AI 代码时，固定检查下面几件事。

1. 搜索新增私有方法，确认是否存在“只调用一次”的情况。
2. 看这些方法内部是不是只有简单赋值、判空、字段读取或格式转换。
3. 看是否出现成批的 `buildXxx`、`resolveXxx`、`parseXxx`、`handleXxx`。
4. 看主流程是否因为过度拆分而失去连贯性。
5. 看异常处理是否只是“包一下再返回默认值”。

很多时候，只要做完这一轮检查，问题就很容易暴露出来。

### 5. 优先保留“贴近业务语义”的方法，回收“机械封装”

值得保留的方法，通常满足下面至少一项：

- 表达的是完整业务动作
- 会被多个流程复用
- 能明显减少重复代码
- 能让主流程更容易被业务和开发共同理解

例如下面这种方法就更值得保留：

```java
/**
 * 确认订单支付。
 *
 * @param order 订单信息
 */
private void confirmPayment(Order order) {
    order.setStatus(OrderStatusEnum.PAID);
    order.setPayTime(new Date());
}
```

因为它表达的是一个明确业务动作，而不只是字段搬运。

## 可以沉淀成什么规范

这类坑很适合固化成团队级规则。你可以直接沉淀成下面这套 AI Coding 审查规范：

1. 不为假设中的通用性主动增加防御性逻辑。
2. 上游已保证的数据，不重复判空和兜底。
3. 没有恢复策略的异常，不机械加 `try-catch`。
4. 新增私有方法如果只调用一次，必须继续判断是否值得保留。
5. 能在线性主流程中写清楚的逻辑，不额外抽 `buildXxx`、`resolveXxx`、`parseXxx`。
6. 只有在复用价值明确、业务语义独立或复杂度明显下降时，才允许抽独立方法。
7. review AI 代码时，不只看“能不能跑”，更要看“是不是贴合当前业务场景”。

如果要把这个规范再压缩成一句最实用的话，我会建议保留下面这句：

**能直接写清楚，就不要为了“看起来更专业”而额外包装。**

## 延伸阅读

- [AI Coding 工具怎么给项目喂上下文](/columns/ai-native-dev/ai-coding-tools-guide/context-for-ai-coding)
- [Codex 入门：如何把需求变成可执行的开发任务](/columns/ai-native-dev/ai-coding-tools-guide/codex-quick-start)
- [工具选型与组合对比](/columns/ai-native-dev/tool-selection-comparison/)
