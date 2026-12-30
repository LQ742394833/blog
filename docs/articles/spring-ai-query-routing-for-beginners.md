---
title: Spring AI 查询路由入门：先判断问题，再决定是否检索
description: 面向 Java 和 Spring Boot 开发者，介绍如何把简单问答、知识库检索和高风险请求分流成可解释、可测试的 AI 应用流程。
date: 2026-10-19
tags:
  - Spring AI
  - RAG
  - 查询路由
  - Java
category: RAG 与知识库检索
domain: rag-retrieval
level: L2-实战
articleType: practice
---

# Spring AI 查询路由入门：先判断问题，再决定是否检索

很多 RAG 示例都把每个问题直接送进向量数据库：先检索，再把结果塞进提示词，最后交给模型回答。这个流程容易理解，却不一定适合生产系统。

用户问“你好”时，检索知识库没有意义；用户问“我们公司差旅报销上限是多少”时，必须检索受权限控制的业务资料；用户要求“帮我删除订单”时，重点又变成确认身份和审批，而不是找几段相似文本。

更稳妥的做法是增加一层查询路由（query routing）：先判断请求属于哪一类，再选择直答、RAG、工具调用或人工确认。本文用 Spring AI 2.0.1 的 `ChatClient` 和 Advisor API 说明这条工程化思路。版本和 API 以本文参考资料所列官方文档为准，升级时请重新核对。

## 一、背景：为什么不能所有问题都走 RAG

RAG 解决的是“模型不知道你的业务资料”这个问题。它通常包含三步：

1. 把文档切成片段并生成向量，写入向量存储。
2. 根据用户问题检索相似片段。
3. 把检索上下文和问题一起交给模型生成回答。

但“需要检索”不是所有问题的共同前提。强行检索会带来几个实际问题：

- **延迟变高**：每次请求都要访问向量库，甚至还要重写查询、重排结果。
- **上下文变脏**：低相关片段会增加模型误读机会，模型可能把相似内容当成事实依据。
- **权限边界变模糊**：检索前没有确定租户、用户和数据范围，就可能把不该看到的文档交给模型。
- **成本不可控**：路由、重写、检索后的生成可能触发多次模型调用。
- **动作请求被误处理**：删除、退款、发邮件等请求不是“查资料”，需要工具权限和业务确认。

因此，查询路由不是为了让模型“多想一步”，而是把应用本来就应该做的业务分流显式化。

## 二、先建立一个小白能理解的模型

可以把一次 AI 请求想成医院分诊：前台先判断是普通咨询、需要查病历，还是需要立即转人工；分诊本身不负责完成治疗。

在 AI 应用里可以这样映射：

| 路由 | 处理方式 | 典型问题 | 主要风险 |
| --- | --- | --- | --- |
| `DIRECT` | 直接调用聊天模型 | “解释一下什么是事务” | 不应把它当成业务事实来源 |
| `RAG` | 先做权限过滤和检索，再生成答案 | “报销标准是多少” | 检索不到时不能硬答 |
| `TOOL` | 调用受控业务工具 | “查询我的订单状态” | 参数、权限、幂等和审计 |
| `HUMAN` | 转人工或进入审批 | “批准这笔退款” | 不能让模型自行完成高风险动作 |
| `REJECT` | 拒绝或要求补充信息 | “给我所有员工工资” | 数据合规和越权访问 |

路由结果最好是结构化对象，而不是让模型返回一段自由文本后再用字符串包含判断。至少应包含：路由类型、理由、置信度、是否需要澄清，以及可供审计的规则版本。

```java
/**
 * 查询处理路线。路线只描述应用下一步应该进入哪条流程，
 * 不代表模型已经完成了业务动作。
 */
public enum QueryRoute {

    DIRECT,
    RAG,
    TOOL,
    HUMAN,
    REJECT
}

/**
 * 查询路由结果，供业务编排层使用。
 * 路由理由可以写入审计日志，但不要记录完整的敏感原始问题。
 */
public record QueryDecision(
        QueryRoute route,
        String reason,
        double confidence,
        boolean needClarification,
        String policyVersion) {
}
```

## 三、什么时候适合使用查询路由

适合使用的场景通常具有多个处理分支：

- 同时包含闲聊、业务问答和操作型请求的客服助手。
- 既有公开知识，又有租户隔离资料的企业知识库。
- 需要控制模型调用次数、延迟或成本的高并发接口。
- 对高风险操作要求人工确认、审批或二次认证的 Agent。
- 希望分别统计直答、检索和工具调用质量的生产系统。

不适合一开始就引入复杂路由的场景也很明确：只有一种固定问答流程的小 Demo、没有权限差异的内部实验、或者样本量太少而无法评估路由错误的项目。此时先把单一路径跑通，再用真实请求日志确定是否值得增加分支。

## 四、工程落地：把“决策”和“执行”分开

推荐的请求链路如下：

```text
用户请求
   │
   ├─ 规则预检：认证、租户、敏感词、明显的高风险动作
   │
   ├─ 查询分类：规则优先，模型分类作为补充
   │
   ├─ 决策校验：白名单路线、置信度门槛、策略版本
   │
   └─ 执行分支：直答 / 权限过滤后的 RAG / 受控工具 / 人工队列
```

### 1. 规则先处理确定性边界

例如，未登录请求不允许进入私有知识库；明确的删除、退款、转账意图不能直接进入普通 RAG；租户标识必须来自已认证的服务端上下文，而不是从用户问题中解析。

这类判断不应该交给模型猜。模型可以帮助理解自然语言，但不能替代认证、授权和业务状态机。

### 2. 用模型做分类时，限制它的职责

分类提示词只让模型输出有限的结构化结果，不要让它同时回答用户问题。示意代码如下：

```java
/**
 * 查询路由器：只负责把自然语言请求分类为受支持的路线。
 * 该组件不执行检索、工具调用或写操作，便于单独评测和替换。
 */
@Service
public class QueryRouter {

    private final ChatClient chatClient;

    public QueryRouter(ChatClient.Builder chatClientBuilder) {
        this.chatClient = chatClientBuilder.build();
    }

    /**
     * 根据用户问题生成路由决策。
     *
     * @param userText 用户原始问题
     * @return 结构化路由结果
     */
    public QueryDecision decide(String userText) {
        return chatClient.prompt()
                .system("""
                        你是企业 AI 应用的查询分类器。
                        只能从 DIRECT、RAG、TOOL、HUMAN、REJECT 中选择一个 route。
                        只能输出符合 QueryDecision 结构的 JSON，不要回答用户问题。
                        涉及删除、退款、转账、改权限等高风险动作时，优先选择 HUMAN 或 TOOL。
                        无法确定时选择 HUMAN，并在 reason 中说明需要补充的信息。
                        """)
                .user(userText)
                .call()
                .entity(QueryDecision.class);
    }
}
```

这段代码展示的是职责边界，不是完整的安全实现。生产项目还应使用项目实际启用的结构化输出配置，并对枚举值、置信度范围、策略版本和用户权限再次做服务端校验。模型返回的 `route` 只能是建议，不能直接决定数据库写操作。

### 3. 用编排层执行路线

编排层负责把决策映射到确定的业务流程：

```java
/**
 * 查询编排服务：执行已校验的路由，不在这里重新猜测用户意图。
 */
@Service
public class QueryOrchestrator {

    private final QueryRouter queryRouter;
    private final ChatClient chatClient;
    private final Advisor retrievalAdvisor;

    public QueryOrchestrator(
            QueryRouter queryRouter,
            ChatClient.Builder chatClientBuilder,
            Advisor retrievalAdvisor) {
        this.queryRouter = queryRouter;
        this.chatClient = chatClientBuilder.build();
        this.retrievalAdvisor = retrievalAdvisor;
    }

    /**
     * 执行一次查询。
     *
     * @param userText 用户问题
     * @return 面向用户的回答或转人工提示
     */
    public String answer(String userText) {
        QueryDecision decision = queryRouter.decide(userText);

        return switch (decision.route()) {
            case DIRECT -> chatClient.prompt()
                    .user(userText)
                    .call()
                    .content();
            case RAG -> chatClient.prompt()
                    .advisors(retrievalAdvisor)
                    .user(userText)
                    .call()
                    .content();
            case TOOL -> "该请求需要进入受控工具流程，请补充业务身份并完成授权。";
            case HUMAN -> "该请求需要人工确认，已进入待处理队列。";
            case REJECT -> "该请求不符合当前服务范围。";
        };
    }
}
```

Spring AI 的 `Advisor` 可以在请求进入模型前后修改和观察交互，Advisor 链还会按照顺序执行。RAG 组件可以作为其中一条执行路线，而不是强制所有请求都挂上。官方文档同时提供了 `QuestionAnswerAdvisor` 和更模块化的 `RetrievalAugmentationAdvisor`；选择哪一个，应由项目的检索复杂度决定。

> 注意：示例中的 `retrievalAdvisor` 应在创建时配置向量库、相似度阈值和元数据过滤。租户、用户权限等过滤条件必须来自服务端上下文，并在每次请求中明确传入，不能从模型生成的文本中取得。

## 五、路由质量怎么验证

不要只测最终答案，要单独评估路由。准备一份带有人工标签的数据集，每条样本至少包含：原始问题、期望路线、是否需要澄清、允许访问的数据范围和风险等级。

重点指标包括：

- **路线准确率**：分类结果是否等于人工标签。
- **危险漏放率**：本应进入人工或拒绝路线的请求，错误进入直答或普通 RAG 的比例。
- **RAG 误触发率**：不需要检索的问题却进入向量库的比例。
- **路由延迟**：分类调用是否抵消了省下来的检索成本。
- **路线分布**：线上是否突然出现某个路线占比异常，提示分类模型或提示词发生漂移。

安全场景中，危险漏放率比总体准确率更重要。即使 95% 的普通问题分类正确，只要高风险请求被漏放一次，也可能造成业务事故。

## 六、常见坑

### 1. 把分类模型当成授权服务

“模型判断这个人是管理员”不是授权。管理员身份必须来自登录态、服务端权限系统或经过验证的令牌。

### 2. 只相信置信度数字

模型输出的 `0.98` 不是经过校准的概率。它可以作为分流信号，但不能单独作为放行高风险操作的依据。高风险路线应要求显式审批或额外校验。

### 3. 先检索再决定是否检索

这会让“路由”失去降低成本和隔离数据的意义。若确实需要查询历史对话来理解问题，应把历史上下文纳入分类输入，并记录其数据范围。

### 4. 让路由器直接返回最终答案

分类和回答混在一次调用里，会导致难以判断是分类错了还是生成错了，也无法稳定统计每条路线。将决策和执行拆开，测试会简单很多。

### 5. 忽略 Advisor 顺序

记忆、查询改写、RAG、工具调用等 Advisor 的顺序会影响实际请求。Spring AI 文档说明低 `order` 值会更早执行；同一顺序下不应依赖未保证的执行顺序。每次升级后都应通过集成测试确认链路。

## 七、实践建议

1. 先用确定性规则拦截认证、权限和高风险动作，再让模型处理剩余的自然语言分类。
2. 路由集合保持小而稳定，优先使用 `DIRECT`、`RAG`、`TOOL`、`HUMAN`、`REJECT` 这类业务可解释名称。
3. 给每次决策记录策略版本、路线、耗时和脱敏后的原因，便于回放和评测。
4. 为每条路线设置独立的超时、重试、成本和质量指标，不要只看一个总成功率。
5. 当路由不确定时，优先澄清或转人工；不要用默认路线掩盖不确定性。
6. 先建立离线评测集，再逐步灰度新的分类提示词或模型，并保留回滚开关。

## 总结

查询路由的核心不是再增加一个“聪明的 Agent”，而是把 AI 应用中的分支决策显式化：

- 简单问题可以直答，避免无意义检索。
- 业务知识问题进入有权限边界的 RAG 流程。
- 需要读写业务系统的问题进入受控工具流程。
- 高风险或不确定请求进入人工确认或拒绝流程。

Spring AI 的 `ChatClient` 和 Advisor API 为这些执行分支提供了组合基础，但路由规则、授权、审批和业务验收仍然属于应用层责任。先把决策、执行、评测三件事分开，AI 系统才更容易解释、测试和上线。

## 参考资料

- [Spring AI Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI Advisors API](https://docs.spring.io/spring-ai/reference/api/advisors.html)
- [Spring AI Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html)
- [Spring AI 2.0.1 API：RetrievalAugmentationAdvisor](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/rag/advisor/RetrievalAugmentationAdvisor.html)
