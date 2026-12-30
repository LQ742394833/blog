---
title: AI Agent 水平扩展入门：从单机 Demo 到多实例部署
description: 面向 Java 与 Spring Boot 开发者，讲清 Agent 服务上多实例前必须外置的三类状态、会话亲和的过渡定位、优雅停机为什么救不了异步任务，以及如何给在途任务实现排空逻辑。
date: 2026-10-07
tags:
  - AI Agent
  - LLM
  - Deployment
  - Spring Boot
  - Spring AI
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI Agent 水平扩展入门：从单机 Demo 到多实例部署

Agent 的单机 Demo 跑得很好，于是上了双实例。上线第一天：用户反馈会话开始"失忆"——上一条消息在实例 A 的内存里，这一条请求被负载均衡打到了 B；同一会话的两个请求同时在跑，谁也不认识谁；晚上发布重启，五个正在执行的长任务直接蒸发。

这三个症状指向同一个根因：**单机 Demo 的正确性建立在三个隐藏假设上——记忆跟着进程走、锁只在本机生效、进程永不消失**。水平扩展就是把这三个假设逐个打破，再把能力补回来。本文面向有 Java / Spring Boot 基础、准备把 Agent 服务从单机推向多实例的读者，讲清要外置的状态清单、会话亲和的过渡定位，以及为什么 Spring Boot 的优雅停机救不了你的异步任务。

## 背景：Agent 服务的三类状态

普通无状态 Web 服务的水平扩展很简单：应用不存状态，加实例即可。Agent 服务麻烦在它天然携带三类状态，任何一类留在实例本地都会出问题：

| 状态 | 单机形态 | 多实例症状 | 外置方向 | 本博客对应文章 |
| --- | --- | --- | --- | --- |
| 会话记忆 | 内存 ChatMemory | 会话"失忆"、请求打到别的实例就丢上下文 | 数据库/Redis 后端 | Spring AI 持久化会话记忆入门 |
| 运行中任务状态 | 进程内对象、线程 | 重启即丢失，无法接续 | 检查点 + 状态外置 | AI Agent 可恢复执行入门 |
| 长期记忆 | 向量库 | 向量库本身就是外置的，天然多实例友好 | 已就绪 | AI Agent 长期记忆入门 |

LangGraph 官方文档对记忆体系的建议印证了同一个方向：生产环境的 checkpointer 与 store 应使用数据库支持的后端，而不是内存实现——这是两个生态完全一致的共识。**水平扩展的工程本质就一句话：计算实例无状态化，状态全部外置。**

## 核心概念：外置、亲和与排空

### 会话记忆：从内存到外置后端

单机 Demo 里最常见的一行代码是内存版 ChatMemory。多实例下它必须换成数据库或 Redis 后端——具体坐标见《Spring AI 持久化会话记忆入门》。概念上的对照：

```java
// 单机形态：记忆活在进程里，实例一换就丢
ChatMemory local = MessageWindowChatMemory.builder().build();

// 多实例形态：记忆外置到数据库，任何实例都能接上同一会话
ChatMemory shared = MessageWindowChatMemory.builder()
    .chatMemoryRepository(jdbcChatMemoryRepository)
    .build();
```

外置之后会引入新的延迟与容量问题（每次读记忆多一次数据库查询），但这是正确性的代价，不可省略。

### 会话亲和：过渡方案，不是终态

会话亲和（sticky session，负载均衡把同一会话固定到同一实例）能让"记忆在内存里"的旧代码多活一段时间，很多迁移因此拿它当长期方案。要清醒它的三个代价：实例故障时被固定的会话全部失忆、负载天然不均、每次滚动发布都把活跃会话"搬家"。**亲和是迁移期的止痛药，状态外置才是根治**。

### 优雅停机：它只保护 HTTP 请求

这是本文最重要的一个认知纠偏。Spring Boot 的优雅停机（graceful shutdown）自 3.x 起**默认开启**，无需额外配置：停机时在网络层停止接收新请求，在途的 HTTP 请求可以在宽限期内完成，宽限期由 `spring.lifecycle.timeout-per-shutdown-phase` 配置。

注意它保护的对象：**HTTP 在途请求**。Agent 的长任务往往是异步执行的工具调用循环——不在 HTTP 请求线程上，优雅停机管不到它们。发布重启时，那些正在跑五分钟任务的异步线程会随 JVM 一起消失。Agent 服务需要自己的**排空逻辑**：停止领取新任务，等待在途任务完成（或走检查点落地），宽限期内完不成的任务必须能被下一个实例接管。这正是"检查点 + 执行租约"机制在部署场景的用武之地。

### 锁与去重：单机原语在多实例下全部失效

本地锁、本地去重表、进程内缓存的任务标记——多实例下都成了摆设：两个实例同时认为"这个任务还没人做"。解决方案在《AI Agent 运行去重入门》（数据库唯一约束）与《AI Agent 执行租约与围栏令牌入门》（分布式租约）里已有完整方案，部署视角只需要记住一句话：**凡是"只有一个实例该做"的事情，判断依据必须放在共享存储里。**

## 适用场景与不适用场景

### 适用场景

- 用户量或并发会话数增长，单实例容量见顶。
- 有可用性要求：实例故障或滚动发布时不能中断服务。
- 发布频繁：需要滚动发布不丢在途任务。
- 需要多副本容灾。

### 不适用场景

- 单实例容量足够且追求极简运维：外置状态与分布式协调的复杂度是真实成本。
- 运行中任务状态改造周期不足：先上会话亲和 + 制定外置计划，比仓促上多实例更稳。
- 任务都是秒级短请求：优雅停机加短暂宽限就能覆盖，无需完整排空机制。

## 工程落地：多实例改造的四件事

### 一、会话记忆外置

按《Spring AI 持久化会话记忆入门》把 ChatMemory 换成 JDBC/Redis 后端，这是第一个必做项，代码层面通常只改装配。

### 二、在途任务：租约、检查点与排空

运行中任务的状态外置与接管机制见《AI Agent 可恢复执行入门》与《AI Agent 执行租约与围栏令牌入门》。部署视角要补的是排空——用 Spring 的 `SmartLifecycle` 把"停止领取 + 等待在途"挂进停机流程：

```java
package com.llcode.blog.agent.scaling;

import org.springframework.context.SmartLifecycle;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.util.concurrent.TimeUnit;

/**
 * 在途任务排空管理器。
 *
 * <p>挂入 Spring 生命周期：停机时停止领取新任务，等待在途任务
 * 完成或走检查点落地，核心协作对象是任务领取器与检查点服务。</p>
 */
@Component
public class AgentRunDrainManager implements SmartLifecycle {

    private final TaskClaimer taskClaimer;
    private final InFlightTracker inFlightTracker;
    private final long drainTimeoutSeconds;

    private volatile boolean running = true;

    public AgentRunDrainManager(TaskClaimer taskClaimer, InFlightTracker inFlightTracker,
                                long drainTimeoutSeconds) {
        this.taskClaimer = taskClaimer;
        this.inFlightTracker = inFlightTracker;
        this.drainTimeoutSeconds = drainTimeoutSeconds;
    }

    /**
     * 停机阶段：先停领取，再限时等待在途任务结束。
     *
     * <p>业务约束：宽限期内未结束的任务已通过检查点落地，
     * 可由其他实例按租约接管，本实例不强行杀任务线程。</p>
     */
    @Override
    public void stop() {
        running = false;
        // MAIN：先停领取，避免停机窗口里又接进新任务。
        taskClaimer.stopClaiming();

        long waited = 0;
        while (inFlightTracker.count() > 0 && waited < drainTimeoutSeconds) {
            try {
                TimeUnit.SECONDS.sleep(1);
                waited++;
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            }
        }
        // MAIN：超时未完成的任务交给检查点与租约接管，不静默丢弃。
    }

    @Override
    public void start() {
        running = true;
    }

    @Override
    public boolean isRunning() {
        return running;
    }

    /**
     * 优先级低于 Web 服务器的停机阶段，先停流量再排空任务。
     */
    @Override
    public int getPhase() {
        return Integer.MAX_VALUE - 1;
    }
}
```

三个值得注意的工程细节：

- **排空的前提是检查点**：宽限期是有限资源（等于 `timeout-per-shutdown-phase` 减去 Web 层消耗），完不成的任务必须能靠检查点 + 租约被其他实例接管。没有检查点的长任务，排空只是把"丢失"推迟了一步。
- **排空的顺序是先停领取再等待**：否则停机窗口内还会接进新任务，等待永远不收敛。
- **超时后显式记录**：哪些任务未完成、交给租约接管，写日志与指标，运维才能核对"停机零丢失"。

### 三、锁与去重换共享存储实现

按《AI Agent 运行去重入门》用数据库唯一约束替代本地去重，按《AI Agent 执行租约与围栏令牌入门》用分布式租约替代本地锁。

### 四、优雅停机的配置基线

Spring Boot 3.x 默认已开启 graceful shutdown，无需额外配置；要做的是两件事——把宽限期调到能覆盖典型任务排空时间：

```yaml
spring:
  lifecycle:
    timeout-per-shutdown-phase: "60s"
```

以及确认发布平台用 SIGTERM 停进程——官方文档特别提醒，IDE 里的"停止"往往不走 SIGTERM，看到的可能根本不是优雅停机，本地验证时要留意。

## 与相关机制的区别：六件事各管一段

| 机制 | 解决的问题 | 部署视角的定位 | 本博客对应文章 |
| --- | --- | --- | --- |
| 持久化会话记忆 | 记忆外置 | 多实例的第一块基石 | Spring AI 持久化会话记忆入门 |
| 可恢复执行 | 任务断点续跑 | 排空与接管的底层能力 | AI Agent 可恢复执行入门 |
| 执行租约与围栏令牌 | 任务跨实例接管 | 停机后谁接手 | AI Agent 执行租约与围栏令牌入门 |
| 运行去重 | 重复启动 | 多实例下的并发启动 | AI Agent 运行去重入门 |
| 会话并发控制 | 同会话串行 | 跨实例的同会话锁 | Spring AI 会话并发控制入门 |
| **水平扩展（本文）** | **部署形态本身** | **把以上机制装进多实例** | 本文 |

这些文章各自讲的机制在单机上同样正确，本文把它们收进"部署"这个视角：**外置清单、亲和过渡、排空逻辑、共享锁**，是上线第二实例前必须逐项打勾的清单。

## 常见坑

### 1. 内存 ChatMemory 直接上多实例

最常见也最隐蔽：功能测试全过（测试请求恰好都打到同一实例），生产上随机"失忆"。**修正方式**：多实例上线前，会话记忆必须已外置。

### 2. sticky 会话当长期方案

亲和掩盖了状态未外置的问题，实例故障和滚动发布时集中暴露。**修正方式**：亲和只用于迁移过渡，外置完成后摘除。

### 3. 以为优雅停机能救异步任务

graceful shutdown 只保护 HTTP 在途请求，异步工具循环线程随 JVM 消失。**修正方式**：为异步任务实现独立的排空逻辑，挂入生命周期。

### 4. 单机锁与本地去重直接上多实例

两个实例同时判定"任务无人认领"，去重名存实亡。**修正方式**：判断依据放共享存储——唯一约束、分布式租约。

### 5. 宽限期小于最长任务耗时

60 秒宽限期 vs 五分钟的报告任务，强制停机照样发生。**修正方式**：长任务必须可中断、可检查点；宽限期按"任务最小检查点间隔"设置，而不是按最长任务设置。

### 6. 扩容只加实例

实例翻倍后，对模型与下游工具的并发也翻倍，429 和连接池耗尽跟着来。**修正方式**：扩容时同步评估每实例的连接池、下游限流配额与总预算（结合《AI Agent 运行时预算治理入门》）。

## 实践建议

1. 上第二实例之前，把三类状态的外置清单逐项打勾：会话记忆、运行中状态、长期记忆。
2. 会话亲和只做迁移过渡，写明摘除时间点。
3. 异步任务的排空逻辑用 `SmartLifecycle` 挂入停机流程：先停领取、限时等待、超时交检查点。
4. 宽限期按任务检查点间隔设计，配合可恢复执行让超时任务无损接管。
5. 凡是"只该一个实例做"的判断，依据全部放共享存储。
6. 在预发环境演练一次完整滚动发布：发新版本，核对在途任务零丢失、会话无失忆、无重复启动。
7. 扩容决策带上下游容量：实例数翻倍时，模型与工具侧的配额、连接池、预算一起重新核算。

## 总结

水平扩展的本质，是拆掉单机 Demo 的三个隐藏假设，用"计算无状态、状态外置、停机有序"重建正确性。工程上要守住四条边界：

- 状态全外置：会话记忆、运行中状态、长期记忆，任何一类留在实例本地都是故障源。
- 亲和只是过渡：外置完成即摘除，不把止痛药当处方。
- 停机分两层：graceful shutdown 管 HTTP 在途请求，异步任务由自己的排空逻辑管，检查点与租约兜底。
- 判断进共享存储：锁、去重、租约的依据不在任何一台机器的内存里。

守住这条边界，第二实例上线才是一次从容的容量操作，而不是一场随机的故障演练。

## 参考资料

- [Spring Boot Reference：Graceful Shutdown](https://docs.spring.io/spring-boot/reference/web/graceful-shutdown.html)
- [LangChain Docs：LangGraph Memory](https://docs.langchain.com/oss/python/langgraph/memory)
- [Spring AI Reference：Chat Memory](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
