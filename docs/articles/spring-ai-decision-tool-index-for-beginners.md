---
title: Spring AI 2.1 决策式工具检索入门：没有合适工具时，别硬选一个
description: 面向 Java 与 Spring Boot 初学者，讲清 DecisionToolIndex 如何在动态工具发现阶段判断“是否存在适用工具”，以及怎样用负样本、双阈值和会话隔离降低错选工具风险。
date: 2026-11-21
tags:
  - Spring AI
  - AI Agent
  - Tool Calling
  - DecisionModel
  - 工具治理
category: 工具调用与执行边界
domain: tool-calling-execution
level: L2-实战
articleType: practice
---

# Spring AI 2.1 决策式工具检索入门：没有合适工具时，别硬选一个

当 Agent 接入几十个业务工具后，我们通常会先检索候选工具，再把少量工具定义交给模型。关键词索引和向量索引擅长找出“最接近”的候选，却容易遗漏一个更基础的问题：**目录里真的有工具能处理当前请求吗？**

Spring AI 2.1 新增的 `DecisionToolIndex`，用 `DecisionModel` 同时判断：

1. 哪些工具与请求相关；
2. 是否至少存在一个适用工具。

第二个判断很重要。用户问“秘鲁首都是什么”时，企业服务台 Agent 不应该因为 `searchKnowledgeBase` 最接近就硬选它；正确结果可能就是“不暴露任何业务工具”。

本文将用一个 Spring Boot 服务台 Agent 讲清它的工作方式、配置方法、适用边界和生产评测思路。

> 版本说明：本文以 2026 年 11 月 20 日发布的 Spring AI 2.1.0 GA 为准。Spring AI 2.1 基于 Spring Boot 4.2；如果项目仍在 2.0.x，请先评估完整升级范围，不要只替换单个依赖版本。

## 一、背景：最相关不等于能处理

假设服务台 Agent 注册了这些工具：

| 工具 | 用途 | 是否有副作用 |
| --- | --- | --- |
| `queryOrderLogistics` | 查询订单物流 | 否 |
| `createRefundRequest` | 创建退款申请 | 是 |
| `createInvoice` | 开具发票 | 是 |
| `searchKnowledgeBase` | 检索企业知识库 | 否 |
| `unlockAccount` | 解锁员工账号 | 是 |

用户请求可以分成三类：

- “查一下订单 A100 的物流”：应找到 `queryOrderLogistics`；
- “把上个月费用开票给甲公司”：应找到 `createInvoice`，即使用户用词与工具名不同；
- “秘鲁首都是什么”：目录中没有适用工具，应返回空候选。

传统 Top-K 检索一定要排出第一名。即使所有候选都不合适，它仍可能返回“最不离谱”的那个。对搜索推荐来说，这可能只是一次低质量结果；对能退款、开票或解锁账号的 Agent 来说，错选工具可能带来真实副作用。

因此，工具检索需要同时回答两个问题：

```text
问题一：哪个工具最相关？
问题二：相关性是否高到足以说明它真的适用？
```

`DecisionToolIndex` 主要解决第二个问题，但它不是授权系统。工具被检索出来以后，权限、参数、审批、幂等与业务状态仍必须由执行侧校验。

## 二、先理解 Tool Search Advisor 的调用链

Spring AI 的 `ToolSearchToolCallingAdvisor` 采用渐进式工具暴露：

```text
注册业务工具
  -> 按会话写入 ToolIndex
  -> 首轮只向主模型提供 toolSearchTool
  -> 主模型用自然语言搜索工具
  -> ToolIndex 返回少量候选
  -> 下一轮才向主模型暴露候选工具定义
  -> 主模型决定是否发起真实工具调用
```

这与默认把所有工具定义一次性发给模型不同。它能减小首轮上下文，也能降低工具过多时的选择干扰。

Spring 官方建议在工具达到 10 个以上、定义合计超过约 10K Token、聚合多个 MCP Server，或已经出现工具选择准确率问题时评估 Tool Search。若系统只有三五个边界清晰的工具，默认工具调用链通常更简单。

### DecisionToolIndex 在哪一层

`DecisionToolIndex` 位于“搜索候选工具”这一步。它不会直接执行工具，也不会替主模型完成业务回答。

与常见索引的差异可以概括为：

| 索引 | 主要依据 | 能否自然表达“没有适用工具” | 主要成本 |
| --- | --- | --- | --- |
| `RegexToolIndex` | 正则规则 | 取决于规则是否命中 | 规则维护 |
| `LuceneToolIndex` | 关键词相关性 | 通常返回最接近候选 | 本地索引与词面匹配 |
| `VectorToolIndex` | 向量相似度 | 需要自行校准相似度边界 | Embedding 与向量检索 |
| `DecisionToolIndex` | DecisionModel 决策 | 可以，低于适用性阈值时返回空 | 一次决策模型调用 |

`DecisionToolIndex` 不是“绝对更高级”的替代品。它用额外的模型调用换取语义判断和拒绝能力，是否值得取决于错选成本、目录规模和延迟预算。

## 三、两个阈值分别控制什么

这是最容易配置错的地方。

### 1. applicabilityThreshold：有没有任何工具适用

`applicabilityThreshold` 判断“目录中至少存在一个适用工具”的概率是否达到门槛。默认值是 `0.5`。

如果低于门槛，索引返回空结果，不向后续轮次暴露业务工具。模型拒绝回答，或者会话不存在、会话中没有工具时，也会得到空结果。

对于退款、付款、删除等高风险工具，误调用的代价往往高于暂时不调用，可以考虑提高门槛。但具体值不能凭感觉决定。

### 2. minimumRelevance：单个工具是否进入候选集

`minimumRelevance` 控制单个工具至少需要达到多高的相关概率，默认值是 `0.0`。

两者的关系是：

```text
applicabilityThreshold
  -> 决定这次搜索是否应该返回任何工具

minimumRelevance
  -> 在允许返回工具后，过滤相关性过低的单个候选
```

最终候选仍会受 Advisor 的 `maxResults` 限制。模型选中的首选工具排在前面，其余候选按概率降序排列。

不要把 `0.75`、`0.10` 之类的示例值当成通用答案。DecisionModel 的概率不是生产正确率，也不是安全证明；更换模型、工具描述或目录结构后，概率分布都可能变化。

## 四、Spring Boot 最小落地方案

### 1. 引入对应 starter

在已经使用 Spring AI 2.1 依赖管理的项目中，加入 Tool Search Advisor starter：

```xml
<dependency>
    <groupId>org.springframework.ai</groupId>
    <artifactId>spring-ai-starter-tool-search-advisor</artifactId>
</dependency>
```

`DecisionToolIndex` 还要求 Spring 容器中存在 `DecisionModel` Bean。具体模型提供方的 starter 和认证配置取决于项目选型，本文不把某个供应商写成固定前提。

### 2. 启用 decision 索引

```yaml
spring:
  ai:
    chat:
      client:
        tool-search-advisor:
          enabled: true
          tool-index-type: decision
          max-results: 3
          decision:
            applicability-threshold: 0.75
            minimum-relevance: 0.10
          eviction:
            lru-max-sessions: 1000
            ttl: 30m
```

这组值只用于展示配置结构：

- `max-results` 限制最终暴露的候选数量；
- `applicability-threshold` 决定是否返回任何工具；
- `minimum-relevance` 过滤单个低相关候选；
- LRU 和 TTL 控制会话工具索引的回收。

生产环境必须使用真实评测集校准阈值。

### 3. 注册边界清晰的业务工具

工具描述是检索输入的一部分，应说明“何时使用”和“何时不要使用”，不要只把 Java 方法名翻译一遍。

```java
/**
 * 企业服务台工具集合。
 *
 * <p>面向订单物流与发票业务提供受控操作；核心协作对象是订单查询服务、
 * 发票服务以及执行期权限校验组件。</p>
 */
public class ServiceDeskTools {

    private final OrderQueryService orderQueryService;
    private final InvoiceService invoiceService;

    /**
     * 创建企业服务台工具集合。
     *
     * @param orderQueryService 订单查询服务
     * @param invoiceService 发票服务
     */
    public ServiceDeskTools(OrderQueryService orderQueryService,
                            InvoiceService invoiceService) {
        this.orderQueryService = orderQueryService;
        this.invoiceService = invoiceService;
    }

    /**
     * 查询已存在订单的物流状态。
     *
     * @param orderId 当前用户有权查看的订单编号
     * @return 订单物流状态
     */
    @Tool(description = "查询已存在订单的物流状态；只用于订单物流问题，不处理退款、开票或通用知识问答")
    public OrderLogistics queryOrderLogistics(
            @ToolParam(description = "订单编号") String orderId) {
        return orderQueryService.queryLogistics(orderId);
    }

    /**
     * 为已确认的企业费用申请开票。
     *
     * @param request 开票请求
     * @return 开票申请结果
     */
    @Tool(description = "为已确认的企业费用创建发票申请；仅在用户明确要求开票且通过执行期授权后使用")
    public InvoiceResult createInvoice(InvoiceRequest request) {
        // MAIN：检索结果只是候选，真实写操作仍由服务层执行授权、参数语义和幂等校验。
        return invoiceService.createInvoice(request);
    }
}
```

这里没有为了“防止报错”返回默认结果，也没有吞掉服务层异常。违反订单、权限或开票业务约束时，应由领域服务明确拒绝。

### 4. 手工声明 ToolIndex 的替代方式

如果属性配置不足以表达项目需求，可以声明自定义 Bean：

```java
/**
 * 决策式工具索引配置。
 *
 * <p>用于显式控制工具适用性与单工具相关性门槛；核心协作对象是
 * DecisionModel 与 Tool Search Advisor 自动配置。</p>
 */
@Configuration
public class ToolIndexConfiguration {

    /**
     * 创建决策式工具索引。
     *
     * @param decisionModel 用于工具适用性判断的决策模型
     * @return 按会话维护的决策式工具索引
     */
    @Bean
    public ToolIndex decisionToolIndex(DecisionModel decisionModel) {
        // MAIN：先判断目录中是否存在适用工具，再返回达到相关性门槛的候选。
        return DecisionToolIndex.builder(decisionModel)
                .applicabilityThreshold(0.75)
                .minimumRelevance(0.10)
                .build();
    }
}
```

自定义 `ToolIndex` Bean 会优先于自动配置。实际项目应在“属性自动配置”和“手工 Bean”之间选择一种主线，不要同时写完后误以为两套设置会叠加。

## 五、会话隔离不是可选细节

Tool Search 的工具目录按 session 隔离。调用方需要在 Advisor Context 中提供会话 ID，默认使用 `MemoryAdvisor.CONVERSATION_ID` 对应的键。

这带来三个工程要求：

1. 会话 ID 必须稳定，不能每次请求随机生成；
2. 不要只用 `tenantId` 充当会话 ID，否则同一租户的所有对话会共享一个工具目录；
3. 登出、会话失效或权限变化后，应按业务需要淘汰旧索引。

默认 LRU 最多保留 1000 个活跃会话，也可以配置 TTL，并通过 `evictSession(sessionId)` 主动释放。

请注意，会话隔离只控制“哪些工具能被搜索”。真实工具执行仍要从可信上下文取得当前用户与租户，并重新做对象级授权。绝不能因为某工具出现在当前会话目录里，就假设调用者一定有执行权限。

## 六、适用场景与不适用场景

### 适合使用

- 已使用 Tool Search，但关键词或向量索引经常硬返回不适用工具；
- 工具在几十个量级，用户表达与工具名称存在明显词面差异；
- 错选工具的成本高于多一次决策调用；
- 需要把“无工具可用”变成可观测、可评测的正常结果；
- 团队能维护正样本、负样本和阈值回归集。

### 不适合使用

- 只有少量且边界清晰的工具；
- 简单命名规则就能稳定匹配，额外模型调用得不偿失；
- 有数百或数千工具，却准备每次把全部目录交给 DecisionModel；
- 希望用工具搜索替代授权、审批、幂等和副作用控制；
- 没有负样本与误选指标，只想照抄示例阈值上线。

当工具达到数百个时，官方指出 DecisionToolIndex 的 Prompt 仍会随目录增长。更合理的工程方案是先用 VectorToolIndex 等低成本索引缩小候选集，再在候选集中做决策。这个两阶段流程需要应用自行组合，并不是修改一个配置项就会自动获得。

## 七、怎样校准，而不是拍脑袋调阈值

至少准备三类样本：

| 样本类型 | 示例 | 期望结果 |
| --- | --- | --- |
| 明确命中 | “查询订单 A100 的物流” | `queryOrderLogistics` 排第一 |
| 语义命中 | “上个月费用需要开给甲公司” | `createInvoice` 进入候选 |
| 无工具可用 | “秘鲁首都是什么” | 返回空结果 |

建议记录以下指标：

- `Top-1 Accuracy`：应该命中时，第一名是否正确；
- `No-tool Precision/Recall`：返回空结果是否正确，以及无工具请求是否被识别；
- `Wrong-tool Rate`：暴露或执行错误工具的比例；
- `Search Token/Latency`：决策搜索增加的 Token 与延迟；
- `End-to-end Success Rate`：真实工具执行和最终业务是否完成。

评测记录还应绑定：

```text
工具目录版本
+ 工具描述版本
+ DecisionModel 及模型版本
+ applicabilityThreshold
+ minimumRelevance
+ 评测集版本
```

其中任一项变化，都应该重新跑回归。只看一次离线准确率，无法发现供应商模型升级、工具描述修改或目录扩张造成的分布漂移。

## 八、常见坑

### 1. 把第一名当成一定适用

任何排名系统都能产生第一名。上线门槛应该关注“该不该返回任何结果”，而不只是“第一名是谁”。

### 2. 把决策概率当成真实正确率

模型输出的 `0.8` 不表示线上有 80% 的成功率。必须用本业务标注样本做校准。

### 3. 只测正样本

如果评测集全是“应该命中某个工具”的请求，就无法知道系统会不会在无工具场景硬选一个。

### 4. 忽略搜索本身的成本

DecisionToolIndex 会增加模型调用、Token、网络延迟、限流和拒答风险。减少主模型首轮工具定义，不等于整个链路免费。

### 5. 把租户当会话

租户是数据隔离维度，会话是交互状态边界。直接复用租户 ID 可能造成跨会话工具目录污染。

### 6. 把检索门禁当授权门禁

检索回答“哪个工具可能适合”，授权回答“当前主体能否对当前对象执行此操作”。两者不能互相替代。

### 7. 同时配置自定义 Bean 与自动配置

自定义 `ToolIndex` Bean 会优先。若团队只改 YAML 却不知道已有 Bean 覆盖配置，就会产生“参数改了但行为不变”的错觉。

## 九、实践建议

1. 先用默认工具调用链建立可用基线，工具增多或选择质量下降后再引入 Tool Search；
2. 把“无工具可用”设计成正常业务结果，决定是直接回答、澄清、转人工还是明确拒答；
3. 高风险场景优先控制错选率，不要只追求召回更多候选；
4. 为工具描述建立评审与版本记录，因为描述变化会直接改变检索分布；
5. 同时观测搜索阶段与执行阶段，不要只统计最终模型响应；
6. 数百工具采用“两阶段候选缩小 + 决策”，避免把整个目录反复交给模型；
7. 真实执行侧继续强制做认证、授权、参数语义校验、审批、幂等与审计。

## 十、总结

`DecisionToolIndex` 的价值不只是“用模型搜索工具”，而是让工具检索多一个明确答案：**没有任何工具适合。**

对于 Java 与 Spring Boot 团队，可以记住四个边界：

1. Tool Search 负责渐进式暴露工具，不直接执行工具；
2. `applicabilityThreshold` 判断是否有工具适用，`minimumRelevance` 过滤单个候选；
3. 决策概率需要用正样本、负样本和真实误选成本校准；
4. 工具被找到不等于被授权，执行期业务校验一项都不能少。

当系统开始接入几十个工具时，“能不能不选”往往比“怎样选第一名”更重要。

## 参考资料

- [Spring AI 2.1.0 GA and 2.0.3 GA Available Now](https://spring.io/blog/2026/11/20/spring-ai-2-1-0-GA-available-now/)
- [Spring AI：Tool Search Tool](https://docs.spring.io/spring-ai/reference/2.1/api/tools/tool-search-tool.html)
- [Spring AI：Dynamic Tool Discovery Guide](https://docs.spring.io/spring-ai/reference/2.1/guides/dynamic-tool-search.html)
- [Spring AI：Decision Models](https://docs.spring.io/spring-ai/reference/2.1/api/decision.html)
- [Spring AI：DecisionToolIndex Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/tool/toolsearch/index/decision/DecisionToolIndex.html)
- [Spring AI：ToolSearchAdvisorProperties.Decision Javadoc](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/chat/client/advisor/toolsearch/autoconfigure/ToolSearchAdvisorProperties.Decision.html)
- [Spring AI：Upgrading to 2.1.0](https://docs.spring.io/spring-ai/reference/2.1/upgrading/spring-ai-2-1.html)
