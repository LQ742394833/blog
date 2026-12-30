---
title: Spring AI 敏感数据最小化入门：别把整份用户资料都发给模型
description: 从字段分级、请求前最小化、令牌化到日志治理，讲清 Java AI 应用如何减少敏感数据暴露。
date: 2026-08-11
tags:
  - Spring AI
  - 数据安全
  - 隐私保护
  - LLM
  - Java
category: 安全、权限与合规治理
domain: security-governance
level: L3-进阶
articleType: deep-dive
---

# Spring AI 敏感数据最小化入门：别把整份用户资料都发给模型

调用大模型时，最安全的敏感数据不是“已经写进 Prompt 后再要求模型保密”的数据，而是根本没有进入模型请求的数据。

本文面向有 Java / Spring Boot 基础、刚开始开发 AI 应用的读者，以“让模型总结客服工单”为例，介绍如何在调用 Spring AI 之前完成字段分级、数据最小化与令牌化，并控制日志、记忆和向量库中的副本。

## 一、背景与问题：一条模型请求可能复制多少份数据

传统接口读取客户资料后，数据通常只在应用、数据库和响应之间流动。接入大模型后，一段文本还可能经过：

```text
业务数据库
  -> Prompt 组装
  -> 模型服务
  -> 调用日志与链路追踪
  -> 会话记忆
  -> 评测样本
  -> 向量库或缓存
```

假设客服工单对象包含姓名、手机号、身份证号、地址、订单号和问题描述。如果直接把对象序列化后交给模型，即使任务只要求“归纳投诉原因”，无关字段也会离开原来的数据边界。

这会带来三个工程问题：

1. **暴露面扩大**：更多系统、账号和日志可能接触原始数据。
2. **生命周期失控**：业务库删除数据后，日志、记忆或评测集中的副本未必同步删除。
3. **责任边界模糊**：团队难以回答“为什么这个字段必须发给模型”。

OWASP 将敏感信息披露列为大模型应用风险，建议使用数据清理、访问控制和最小权限等措施。这里的关键不是寻找一个万能脱敏正则，而是先减少数据流动。

## 二、核心概念：删除、掩码、令牌化不是一回事

### 1. 数据最小化

数据最小化是只处理完成当前任务确实需要的数据。模型总结投诉原因时，可能需要问题描述和商品类别，但通常不需要身份证号、完整手机号或精确住址。

最小化应优先使用**字段白名单**：明确允许进入模型的字段，而不是先序列化整个对象，再维护一份越来越容易漏项的黑名单。

### 2. 掩码

掩码把部分字符替换为星号，例如 `138****5678`。它适合展示，但仍可能保留可识别信息，也不一定满足分析任务需要。

### 3. 令牌化

令牌化用无业务含义的占位符替代原值，例如把订单号 `ORD-20260811-001` 替换为 `[ORDER_1]`。模型仍能理解“同一个订单”，应用可以在受控环境中恢复映射。

令牌化不等于加密。令牌映射表本身是敏感资产，必须限制访问、设置有效期，并避免写入普通日志。

### 4. 匿名化与假名化

真正匿名化要求数据不能合理地重新关联到个人；保留映射关系的令牌化通常属于假名化。不要因为字符串被替换，就轻率声称数据已经匿名。

## 三、适用场景与不适用场景

### 适合采用本文方案

- 用模型总结客服工单、访谈记录或内部文档；
- 使用 RAG 检索可能含个人信息或商业秘密的资料；
- Agent 工具结果会返回客户、订单或员工数据；
- 需要保存会话记忆、离线评测样本或模型调用轨迹；
- 使用外部模型服务，且需要明确数据出域边界。

### 不应只靠本文方案

- 业务确实要求模型读取完整敏感原文，例如受严格授权的合同审阅；
- 需要满足特定行业法规、数据跨境或保留期限要求；
- 图片、PDF、音频中含敏感内容，仅处理结构化字段无法覆盖；
- 团队尚未完成基础鉴权、租户隔离和数据分级。

这些场景需要法务、安全与业务共同评估。数据最小化不能替代访问控制、供应商评审、加密、审计和事件响应。

## 四、工程落地思路：先画数据流，再写 ChatClient

建议按下面的顺序设计：

| 阶段 | 需要回答的问题 | 推荐控制 |
| --- | --- | --- |
| 数据读取 | 当前任务需要哪些字段 | 专用查询 DTO、字段白名单 |
| Prompt 组装 | 哪些标识只需保持关联 | 删除、泛化或令牌化 |
| 模型调用 | 数据会发送到哪里 | 固定模型配置、供应商与区域评审 |
| 可观测性 | 是否记录 Prompt 与输出 | 默认关闭原文，记录摘要和分类 |
| 调用结束 | 映射与临时数据保留多久 | 短期存储、到期删除 |
| 二次使用 | 是否进入记忆、评测或向量库 | 独立授权与保留策略 |

Spring AI 负责组织模型调用，但不会自动理解你公司的字段敏感等级。下面的分级、最小化和令牌映射均属于应用层职责。

## 五、代码示例：在进入 Spring AI 前缩小数据范围

### 1. 不要把持久化实体直接交给模型

先定义只包含当前任务所需字段的模型输入：

```java
/**
 * 客服工单的模型总结输入。
 *
 * <p>该对象只承载生成投诉摘要所需的信息，不包含姓名、手机号、
 * 身份证号和精确地址等无关敏感字段。</p>
 */
public class TicketSummaryInput {

    private String productCategory;
    private String problemDescription;
    private String orderToken;

    // 省略由 IDE 生成的 getter 和 setter。
}
```

查询层也只读取必要列，避免敏感字段先进入 AI 处理链路：

```sql
SELECT product_category, problem_description, order_no
FROM customer_ticket
WHERE id = ?;
```

### 2. 对必须保持关联的标识做短期令牌化

下面使用一个明确的业务服务保存订单令牌。生产实现可使用带过期时间的受控存储；不要把映射交给模型，也不要写入普通日志。

```java
/**
 * 模型请求中的订单标识令牌服务。
 *
 * <p>核心协作对象是受控令牌存储。令牌只用于单次请求保持实体关联，
 * 不能作为业务系统永久订单标识。</p>
 */
@Service
public class ModelDataTokenService {

    private final ModelTokenRepository modelTokenRepository;

    public ModelDataTokenService(ModelTokenRepository modelTokenRepository) {
        this.modelTokenRepository = modelTokenRepository;
    }

    /**
     * 为一次模型请求创建订单令牌。
     *
     * @param requestId 服务端生成的模型请求标识
     * @param orderNo 真实订单号
     * @return 不含原始订单号的短期令牌
     */
    public String createOrderToken(String requestId, String orderNo) {
        // MAIN：映射只保存在受控存储中，模型仅接收随机令牌。
        String token = "ORDER_" + IdUtil.fastSimpleUUID();
        modelTokenRepository.save(requestId, token, orderNo, Duration.ofMinutes(30));
        return token;
    }
}
```

示例使用 Hutool 的 `IdUtil`，前提是项目已经依赖 Hutool。若项目未依赖，不应只为生成 UUID 新增整个依赖，可直接使用 JDK 的 `UUID`。

### 3. 线性组装最小 Prompt

```java
/**
 * 客服工单 AI 总结服务。
 *
 * <p>负责在模型调用前构造最小数据视图，并调用 Spring AI 生成摘要。</p>
 */
@Service
public class TicketAiSummaryService {

    private final ChatClient chatClient;
    private final TicketRepository ticketRepository;
    private final ModelDataTokenService modelDataTokenService;

    public TicketAiSummaryService(
            ChatClient.Builder chatClientBuilder,
            TicketRepository ticketRepository,
            ModelDataTokenService modelDataTokenService) {
        this.chatClient = chatClientBuilder.build();
        this.ticketRepository = ticketRepository;
        this.modelDataTokenService = modelDataTokenService;
    }

    /**
     * 生成不包含无关客户身份信息的工单摘要。
     *
     * @param ticketId 已完成业务权限校验的工单标识
     * @param requestId 服务端生成的本次模型请求标识
     * @return 模型生成的工单摘要
     */
    public String summarize(Long ticketId, String requestId) {
        // MAIN：仓储方法只返回当前任务需要的三列，不读取完整客户档案。
        TicketSummaryProjection ticket = ticketRepository.findSummaryProjection(ticketId);
        String orderToken = modelDataTokenService.createOrderToken(
                requestId,
                ticket.getOrderNo());

        return chatClient.prompt()
                .system("你是客服工单整理助手，只归纳事实，不推测客户身份。")
                .user(userSpec -> userSpec.text("""
                                请根据以下信息生成问题摘要和建议分类：
                                商品类别：{category}
                                问题描述：{description}
                                订单引用：{orderToken}
                                """)
                        .param("category", ticket.getProductCategory())
                        .param("description", ticket.getProblemDescription())
                        .param("orderToken", orderToken))
                .call()
                .content();
    }
}
```

这里没有创建只调用一次的 `buildPrompt` 或 `sanitizeInput` 辅助方法。字段选择与 Prompt 组装在主流程中直接表达，更容易审查“哪些数据进入了模型”。

### 4. 生产环境默认不要记录 Prompt 原文

Spring AI 的可观测性文档说明，Prompt、Completion 和工具调用参数等内容可能敏感，相关导出默认关闭或需要显式启用。生产环境不要为了排障随意打开原文记录。

```yaml
spring:
  ai:
    chat:
      client:
        observations:
          log-prompt: false
          log-completion: false
```

配置项应以项目实际使用的 Spring AI 版本文档为准。升级时需要重新核对属性名称和默认值，不要从博客复制后就假定生效。

业务日志可记录请求标识、模型名称、耗时、输入分类和令牌数量，但不记录原始问题描述与令牌映射：

```java
log.info("工单模型摘要完成，requestId={}，ticketId={}，dataClass={}，elapsedMs={}",
        requestId, ticketId, "INTERNAL", elapsedMs);
```

## 六、RAG、记忆与 Agent 还要多检查一层

### RAG

文档切片前先完成数据分级和访问控制。无法确认用途的个人信息不要写入向量库；需要检索的敏感文档应携带租户、权限和生命周期元数据。Embedding 不是匿名化，不能因为看不懂向量就认为原文风险消失。

### 会话记忆

用户在首轮输入的手机号可能被后续多轮重复发送。决定保存记忆前，要区分对话连贯性所需信息与业务系统已有事实。能通过受控工具按需读取的数据，不必永久复制到会话记忆。

### Agent 工具

工具返回完整客户对象时，后续每轮推理都可能携带它。为模型设计专用工具响应，只返回完成当前步骤所需字段。字段权限必须在业务服务查询前执行，不能把完整数据查出后交给模型“自行忽略”。

## 七、常见坑

### 1. 用一句“请勿泄露”代替数据控制

Prompt 是行为指令，不是数据隔离边界。敏感值进入模型请求后，应用已经扩大了它的处理范围。

### 2. 只用正则识别所有敏感信息

手机号等格式化字段可以辅助识别，但姓名、地址、病历描述和商业秘密高度依赖上下文。正则可作为一层检测，不能成为唯一控制。

### 3. 黑名单删字段

实体新增字段后，黑名单可能忘记同步。优先使用专用 DTO、数据库投影和序列化白名单，让新增字段默认不会进入模型。

### 4. 把掩码当作匿名化

部分号码、上下文与其他数据组合后仍可能识别个人。是否匿名必须结合重识别风险判断。

### 5. 只处理 Prompt，不处理衍生副本

模型输出、缓存、日志、链路、记忆、向量库和评测集都可能形成新副本。每个存储都要明确用途、权限和保留期限。

### 6. 为了排障长期打开原文日志

短期排障也应限定环境、人员、采样率和关闭时间。优先使用请求标识、错误分类、Token 用量和脱敏摘要定位问题。

## 八、实践建议与检查清单

1. 画出从业务库到模型服务及所有衍生存储的数据流。
2. 为字段标注公开、内部、敏感和严格敏感等级，并指定负责人。
3. 每个 AI 用例建立允许进入模型的字段白名单。
4. 能删除就不掩码；需要保持关联时再采用短期令牌。
5. 为模型定义专用查询投影和工具响应，不直接复用持久化实体。
6. 默认关闭 Prompt、Completion 和工具参数原文观测。
7. 分别治理日志、会话记忆、向量库、缓存和评测集的保留期限。
8. 使用自动化测试断言敏感样例不会出现在模型请求与普通日志中。
9. 上线前核对模型供应商的数据使用、保留、区域和删除政策。
10. 发生需求变化时重新评审字段白名单，而不是无限扩充旧 Prompt。

## 九、总结

Spring AI 应用的数据安全不能从 `ChatClient.call()` 才开始。更可靠的主线是：

```text
明确任务 -> 只查必要字段 -> 删除无关数据 -> 必要标识短期令牌化
-> 调用模型 -> 限制日志与衍生副本 -> 到期清理和持续验证
```

数据最小化的价值不仅是降低泄露风险，也会减少无关上下文、降低 Token 消耗，并让模型更聚焦当前任务。对于 Java 团队，最容易落地的第一步不是采购复杂平台，而是停止把完整实体和完整工具响应直接发送给模型。

## 参考资料

- [Spring AI Reference：Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI Reference：Observability](https://docs.spring.io/spring-ai/reference/observability/index.html)
- [OWASP LLM02:2025 Sensitive Information Disclosure](https://genai.owasp.org/llmrisk/llm022025-sensitive-information-disclosure/)
- [NIST AI 100-2 E2025：Adversarial Machine Learning Taxonomy and Terminology](https://csrc.nist.gov/pubs/ai/100/2/e2025/final)
