---
title: AI Agent 模型降级链入门：主模型挂了，你的 Agent 怎么办
description: 面向 Java 与 Spring Boot 开发者，讲清重试、熔断与降级链的分工，以及如何实现一条显式可观测、能力对齐、带冷却与预算边界的模型降级链。
date: 2026-09-29
tags:
  - AI Agent
  - LLM
  - Fallback
  - Spring AI
category: Agent 架构与编排
domain: agent-architecture
level: L2-实战
articleType: practice
---

# AI Agent 模型降级链入门：主模型挂了，你的 Agent 怎么办

凌晨两点，模型供应商的推理服务开始持续返回 5xx。你的重试机制忠实地工作了四十分钟：每次请求退避、重试、失败、再退避。四十分钟后你醒来处理故障，发现重试从头到尾都在敲一扇没有回应的门——而备用模型好好地躺在配置里，从来没被用上。

重试解决**瞬时故障**，降级链解决**持续故障**。这是两套常被混为一谈的机制：重试假设"再试一次会好"，降级假设"这一条路暂时走不通，换一条"。LangGraph 生态中广泛使用的 LiteLLM Router 把这套机制产品化了：按错误类型分层重试，重试耗尽后升级到备用模型组，配合冷却期避免反复撞坏节点。本文面向有 Java / Spring Boot 基础、已经跑通单模型链路的读者，讲清如何在自己的 Agent 里搭一条显式、可控、可观测的模型降级链。

## 背景：重试不是万能的

先厘清三种容错机制的分工，本博客已经覆盖前两类，本文补上第三类：

| 机制 | 应对的故障 | 典型动作 | 本博客对应文章 |
| --- | --- | --- | --- |
| 重试（限速与退避） | 瞬时故障：偶发 429、网络抖动 | 等待后退避重试 | Spring AI 调用限流与重试入门 |
| 熔断 | 工具侧持续故障 | 快速失败，停止调用 | AI Agent 工具熔断入门 |
| **降级链（本文）** | **模型侧持续故障** | **切换备用模型，显式记录** | 本文 |

重试在持续故障下的表现是三重恶化：用户在反复退避中等待；每次重试都在给已经过载的服务商添堵；你的日志里堆满相同的失败，却没有任何一条路径改变。LiteLLM 的工程实践给出了正确的形状：**每个模型层级先完成自己的重试，重试耗尽才升级到下一层**，并且对升级次数设硬上限（`max_fallbacks`，默认 5）。

还有一个容易被忽视的细节：LiteLLM 在路由请求时会把上游 SDK 的重试固定为 0，防止"SDK 重试 × 路由重试"叠加成平方级的调用放大——框架重试一次乘你自己的重试一次，实际发出的请求是 (1+N)² 量级。这个坑在自研降级链里同样存在，后面常见坑里展开。

## 核心概念：降级链的三层与三条边界

### 三层结构

```text
用户请求
  -> 主模型：有限次重试（应对瞬时抖动）
  -> 仍失败 / 主模型处于冷却期 -> 备用模型（应对持续故障）
  -> 仍失败 -> 显式失败：拒绝服务 + 明确告知，不静默
```

### 边界一：错误分类决定动作

不是所有错误都值得降级。按 LiteLLM 的实践归纳：

- **可重试瞬时错误**（429 限流、超时、5xx）：先重试，耗尽后升级。
- **立即冷却错误**（持续 429）：LiteLLM 对限流错误立即让部署进入冷却期，不再徒劳重试。
- **不可重试错误**（401 凭据失效、404 模型不存在）：重试毫无意义，直接升级或终止——401 说明配置坏了，换模型解决不了。

### 边界二：冷却与恢复

冷却期（cooldown）是防止"反复撞坏节点"的机制。LiteLLM 的规则值得借鉴：触发条件包括限流错误（立即）、一分钟内失败率超阈值（50%）、不可重试错误；冷却针对**单个部署**而非整个模型组；**冷却到期自动恢复**——恢复机制和降级机制一样重要，否则故障结束好几小时，你的流量还挂在备用模型上。

### 边界三：降级必须显式

这是本博客的一贯立场在容错场景的应用：**降级是可以接受的取舍，静默降级是事故**。每次切换必须产出三样东西：一条可检索的降级事件（谁切到谁、因为什么）、一个可告警的指标（降级率）、以及在关键流程中让调用方知情的能力。用户也许不需要知道，但你的值班同学必须第一时间知道。

## 适用场景与不适用场景

### 适用场景

- 关键业务链路对模型可用性有要求：客服、审批辅助、生产 Copilot。
- 已接入或愿意接入多供应商：降级链的前提是有"备"。
- 有监控值班体系：降级事件能被看到、能被响应。
- 备用模型与主模型能力经过验证对齐：都支持工具调用、结构化输出等下游依赖的能力。

### 不适用场景

- 单供应商且短期无法接入第二家：降级链无从谈起，先做优雅拒绝（明确告知用户服务暂不可用）与状态页。
- 备用模型能力不齐：下游依赖结构化输出或工具调用，备用模型不支持——切换过去只会让故障更难看，此时显式失败优于降级。
- 备用模型成本远高且无预算闸门：故障夜的账单爆炸比服务降级更伤，需要预算边界（见常见坑）。
- 质量极度敏感且不可接受的场景：两版输出质量差异巨大时，"降级"对用户可能等于"换了一个更差的产品"，应转为显式限流或拒绝。

## 工程落地：Spring Boot 的模型降级链

延续本博客的一贯边界：**降级显式记录、失败绝不静默**。示例用两个 ChatClient 表达主备模型，能力对齐由接入时的注册校验保证。

### 降级事件与执行器

```java
package com.llcode.blog.agent.fallback;

import java.time.Instant;

/**
 * 模型降级事件。
 *
 * @param fromModel 被切离的模型
 * @param toModel 接管的模型
 * @param reason 触发原因，取自异常类型
 * @param at 降级时间
 */
public record ModelDegradationEvent(
    String fromModel,
    String toModel,
    String reason,
    Instant at
) {
}
```

```java
package com.llcode.blog.agent.fallback;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;

/**
 * 模型降级链执行器。
 *
 * <p>核心协作对象：主备两个 ChatClient 与降级事件记录器。
 * 主模型短暂重试后切换备用，备用也失败则显式抛出不可用异常。</p>
 */
@Component
public class ModelFailoverExecutor {

    private static final Duration PRIMARY_COOLDOWN = Duration.ofMinutes(1);

    private final ChatClient primary;
    private final ChatClient secondary;
    private final DegradationRecorder recorder;
    private final Map<String, Instant> cooldownUntil = new ConcurrentHashMap<>();

    public ModelFailoverExecutor(ChatClient primary, ChatClient secondary,
                                 DegradationRecorder recorder) {
        this.primary = primary;
        this.secondary = secondary;
        this.recorder = recorder;
    }

    /**
     * 执行一次模型调用，主模型不可用时降级到备用模型。
     *
     * <p>业务约束：每次降级必须记录事件；备用模型也失败时显式抛出
     * 不可用异常；主模型进入冷却期时直接走备用，不做无效尝试。</p>
     *
     * @param operation 描述"用哪个客户端完成什么"的操作
     * @return 模型输出
     * @throws ModelUnavailableException 主备模型均不可用时抛出
     */
    public String execute(Function<ChatClient, String> operation) {
        // MAIN：主模型处于冷却期，说明此前已确认持续故障，直接走备用。
        if (!coolingDown("primary")) {
            try {
                return operation.apply(primary);
            } catch (TransientModelException e) {
                // MAIN：降级必须显式——事件可检索、指标可告警，绝不静默。
                cooldownUntil.put("primary", Instant.now().plus(PRIMARY_COOLDOWN));
                recorder.record(new ModelDegradationEvent("primary", "secondary",
                    e.getClass().getSimpleName(), Instant.now()));
            }
        }

        try {
            return operation.apply(secondary);
        } catch (Exception e) {
            // MAIN：主备均不可用，显式失败交由上层决定限流或告知，不静默兜底。
            throw new ModelUnavailableException("主备模型均不可用", e);
        }
    }

    /**
     * 判断指定模型是否处于冷却期。
     */
    private boolean coolingDown(String name) {
        Instant until = cooldownUntil.get(name);
        return until != null && until.isAfter(Instant.now());
    }
}
```

三个值得注意的工程细节：

- **异常分类是降级链的大脑**：`TransientModelException` 只应由限流、超时、5xx 这类瞬时/持续故障映射而来；401、404 这类配置错误不应进入降级路径——换模型救不了错误的密钥，直接终止并告警。
- **冷却期挡住无效重试**：主模型一旦确认持续故障，一分钟内的后续请求直接走备用，不再每次都先撞一遍坏节点。冷却到期后主模型自动恢复承接流量，恢复机制与降级机制必须成对出现。
- **降级事件即运维资产**：`DegradationRecorder` 落库或接指标系统后，"降级率"成为发布质量与供应商稳定性的直接观测点，也是向供应商索赔或谈判的依据。

### 能力对齐：备用模型不是"随便一个模型"

降级链最隐蔽的坑在能力差异：下游依赖工具调用、结构化输出、特定的上下文长度，而备用模型不支持——切换成功，业务照样崩。**接入降级链的每个模型都必须通过同一组能力验收**（工具调用回归用例、结构化输出用例、极限长度用例），验收不过的模型不得注册为备用。这一点与《AI Agent 工具描述工程入门》的"工具选择回归测试"是同一思路：能力靠用例证明，不靠宣传页。

## 与相关机制的区别：别把四件事混成一件

| 机制 | 触发条件 | 动作 | 本博客对应文章 |
| --- | --- | --- | --- |
| 限流与重试 | 瞬时错误 | 退避后重试同一模型 | Spring AI 调用限流与重试入门 |
| 模型降级链（本文） | 持续故障 | 切换备用模型，记录事件 | 本文 |
| 工具熔断 | 工具持续故障 | 快速失败，停止调用工具 | AI Agent 工具熔断入门 |
| 多模型路由 | 正常运行 | 按任务特性选模型 | Spring AI 多模型路由入门 |

关键区分在"按什么选"：路由按**任务**选（长文给 A、便宜任务给 B），降级按**健康度**选（A 坏了用 B）。两者可以组合——路由决策出的主模型挂了，降级链接管；但它们是两套配置、两套指标，不要混在一个机制里实现。

## 常见坑

### 1. 静默降级

切换发生了，日志没有、指标没有、用户不知道——质量悄悄变差，没人知道为什么。**修正方式**：降级事件强制记录并接告警，降级率进入日常监控面板。

### 2. 备用模型能力不对等

备用模型不支持工具调用或结构化输出，切换后下游解析崩掉，故障变得更难排查。**修正方式**：接入降级链前跑同一组能力验收用例，不过不注册。

### 3. 重试叠加成平方放大

Spring AI 的重试 Advisor 在每一层都生效，你的降级循环外面再套一层重试，实际调用量按 (1+N)² 放大——LiteLLM 专门把上游 SDK 重试固定为 0 来规避。**修正方式**：重试只在一层发生，降级链内部不再叠加框架级重试。

### 4. 降级链成环或无上限

A 的备用是 B，B 的备用是 A；或者降级清单写了几十层。**修正方式**：降级链是有向无环的单列表，层级数设硬上限（LiteLLM 默认 5）。

### 5. 主模型恢复不切回

冷却到期后主模型自动恢复是默认行为，但有的实现把冷却做成了永久标记，故障结束几小时后流量仍挂在更贵或更弱的备用模型上。**修正方式**：冷却必须到期自动恢复；恢复后的主模型流量比例纳入监控。

### 6. 降级不带预算闸门

备用模型单价更高，供应商故障夜你的账单翻三倍。**修正方式**：为降级路径设置预算边界（与《AI Agent 运行时预算治理入门》的预算机制衔接），逼近上限时从"自动降级"转为"限流 + 告知"。

## 实践建议

1. 先做错误分类，再写降级：限流、超时、配置错误、内容策略拒绝，各自对应的动作不同。
2. 主模型的重试次数要小（一两次足够），重试是给瞬时抖动的，持续故障靠切换解决。
3. 冷却与恢复成对实现：进入冷却有条件，退出冷却有到期时间，两者都可观测。
4. 每个候选备用模型接入前跑能力验收用例（工具调用、结构化输出、极限长度），通过才注册。
5. 降级事件带完整上下文（时间、原因、耗时），接入告警；降级率进入周报。
6. 降级链为单层有向列表，设硬上限，禁止成环。
7. 演练一次真实的降级：手动把主模型配置改坏，观察降级、告警、恢复、切回全链路是否按预期工作——没演练过的降级链等于没有。

## 总结

模型降级链的本质，是把"重试解决瞬时故障"接上"切换解决持续故障"的下一棒，并让每一次切换都可见、可审计、可恢复。工程上要守住四条边界：

- 错误分类决定动作：限流先冷却、配置错误直接终止，不是所有错误都值得降级。
- 冷却与恢复成对：坏节点有冷却期，到期自动恢复，恢复比例可观测。
- 能力对齐是前提：备用模型通过同一组验收用例才能注册。
- 降级显式、失败显式：切换有事件有告警，主备全挂时拒绝服务并告知，绝不静默。

守住这条边界，模型供应商的故障之夜，你的 Agent 才是从容降级而不是陪葬重试。

## 参考资料

- [LiteLLM Docs：Router / Provider Failover](https://docs.litellm.ai/docs/routing)
- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference：Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
