---
title: AI Agent 数据保留与删除入门：用户说"删掉我的数据"之后
description: 面向 Java 与 Spring Boot 开发者，讲清 Agent 对话数据的全量副本清单、保留期限机制与删除编排，以及删除权、审计保留与匿名化三者之间如何显式取舍。
date: 2026-10-03
tags:
  - AI Agent
  - LLM
  - Privacy
  - Data Governance
category: 安全、权限与合规治理
domain: security-governance
level: L3-进阶
articleType: deep-dive
---

# AI Agent 数据保留与删除入门：用户说"删掉我的数据"之后

用户发来一封正式请求："请删除我的全部对话数据。"你顺手清了 `chat_messages` 表里他的记录，回复"已处理"。一周后，他的对话片段仍然出现在运行轨迹系统里、长期记忆的召回结果里、上季度导出的评测集里。

删除没有生效，因为这份对话数据在他不知道的五个地方各有一份。**数据保留与删除**是 Agent 数据生命周期的最后一站：会话记忆决定数据怎么存（本博客《Spring AI 持久化会话记忆入门》），长期记忆决定记什么（《AI Agent 长期记忆入门》），本文回答的是这些数据"存多久、到期怎么办、用户要求删除时怎么删干净"。本文面向有 Java / Spring Boot 基础的读者；涉及法律条款的部分为工程视角的概述，具体条文以官方发布文本为准，落地前请过一遍合规评审。

## 背景：一次对话会变成多少份数据

先做一道清单题。一条用户对话产生后，通常会在以下存储里各留一份痕迹：

| 存储域 | 内容 | 常见技术载体 |
| --- | --- | --- |
| 会话消息 | 用户输入、模型回复 | 数据库中的会话/消息表 |
| 长期记忆 | 从对话中提炼的事实条目 | 向量库（挂 userId 元数据） |
| 运行轨迹 | 每次运行的输入、输出、工具调用 | 追踪系统、轨迹表 |
| 评测集与回放样本 | 从真实对话转化的评测用例 | 评测集表、回放文件 |
| 应用与访问日志 | 请求日志、可能包含的上下文摘要 | 日志系统 |
| 备份 | 以上所有数据的定时备份 | 备份快照 |

删除的难点不在 DELETE 语句，在于**清单的完整性**：漏掉任何一个域，用户的"删除"就只是名义上的。而删除又是有法律依据的动作——我国《个人信息保护法》确立了删除规则：处理目的已实现或不再必要、停止提供服务或保存期限届满、个人撤回同意等情形下，处理者应当主动删除；个人也有权请求删除。当保存期限未届满或删除在技术上难以实现时，法律要求的是**停止除存储和必要安全保护之外的处理**——这为"审计记录如何与删除权共存"提供了答案：不是二选一，而是显式限权。

## 核心概念：清单、期限、编排

### 数据清单：删除的第一张图纸

给每个存储域登记四件事：存了什么、有没有用户标识、保留期限多久、删除动作是什么。这张清单不是文档作业——它应该直接变成代码里的枚举与配置，删除编排按清单逐域执行。清单不全的删除编排，执行得再正确也只是删了一部分。

### 保留期限：默认必须有终点

《个人信息保护法》把"保存期限已届满"列为应当删除的情形之一。工程上的落法是给每个数据域配置 TTL（生存期限）：

- 会话消息：业务确定，例如关闭后保留 N 天。
- 长期记忆：随用户关系存续，用户注销或请求删除时清除。
- 运行轨迹：按排查与评估需要，通常短于会话消息。
- 评测集：脱敏后可长期保留（见下文匿名化的严格定义）。
- 应用日志：按日志策略轮转，且**从一开始就不该记录**完整对话原文——这是《Spring AI 敏感数据最小化入门》的入口规则，也是保留治理的前提。

期限届满的清理必须是自动任务，不是文档里的承诺。没有 TTL 机制的保留期限，等于没有保留期限。

### 删除编排：按用户级联，按域分策略

用户行使删除请求时，执行的不是一条 DELETE，而是一次跨域编排：每个域按自己的特性执行删除、匿名化或依法保留。编排完成后产出一份**删除回执**（哪些域删除了、哪些域依法保留、各域涉及的数据量），既给用户交代，也给合规审计留证。

### 匿名化：严格定义，别自欺

匿名化在法律定义下是"无法识别特定个人且**不能复原**"的处理。把 userId 换成哈希值不叫匿名化——哈希可以枚举撞库复原。评测集想长期保留语料价值，只有两条正路：入库前就完成脱敏（《AI Agent 反馈闭环入门》的候选区评审可以兜住这道工序），或者干脆只保留无法反推出任何个人的聚合信息。做到"不能复原"再谈保留，做不到就删。

## 适用场景与不适用场景

### 适用场景

- 面向真实用户、留存对话数据的任何 Agent 产品。
- 数据分散在消息表、向量库、轨迹系统多个存储的系统（几乎所有的生产 Agent）。
- 有合规评审要求的企业环境：删除权、保存期限都是评审必问项。
- 计划把真实对话转化为评测集的团队：先设计好脱敏与删除路径，再开始转化。

### 不适用场景

- 不留存任何用户关联数据的无状态调用（罕见）：没有留存就没有删除问题，但仍要确认日志系统没在替你留存。
- 内部工具且数据仅为企业自身数据：个人删除权的适用性由法务判断，但数据清单与 TTL 仍是良好实践。
- 还没做好轨迹与记忆治理的早期系统：先把数据存哪儿理清楚，删除编排才有对象。

## 工程落地：Spring Boot 的保留与删除编排

延续本博客的一贯边界：**删除是确定性代码路径，清单驱动的级联编排，每一步留痕**。

### 数据域清单与保留配置

```java
package com.llcode.blog.agent.retention;

import java.time.Duration;
import java.util.Map;

/**
 * 数据存储域清单。
 *
 * <p>清单必须覆盖用户数据的所有副本位置，新增存储时先登记再上线。</p>
 */
public enum DataDomain {
    CHAT_MESSAGE_STORE,   // 会话消息
    LONG_TERM_MEMORY,     // 长期记忆向量
    RUN_TRACE,            // 运行轨迹
    EVAL_CASE_STORE       // 评测集样本（入库前已脱敏）
}

/**
 * 保留期限配置。
 *
 * @param ttlByDomain 每个数据域的生存期限
 */
@ConfigurationProperties(prefix = "agent.retention")
public record RetentionProperties(Map<DataDomain, Duration> ttlByDomain) {
}
```

### 保留清理：到期自动删除

```java
package com.llcode.blog.agent.retention;

import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.time.Instant;

/**
 * 保留期限清理任务。
 *
 * <p>核心协作对象：各数据域仓储与 RetentionProperties。
 * 期限届满的记录由本任务定期删除，不依赖人工执行。</p>
 */
@Component
public class RetentionSweeper {

    private final ChatMessageStore chatMessageStore;
    private final RunTraceStore traceStore;
    private final RetentionProperties properties;

    public RetentionSweeper(ChatMessageStore chatMessageStore,
                            RunTraceStore traceStore,
                            RetentionProperties properties) {
        this.chatMessageStore = chatMessageStore;
        this.traceStore = traceStore;
        this.properties = properties;
    }

    /**
     * 定期清理超过保留期限的会话消息与运行轨迹。
     */
    @Scheduled(cron = "0 0 3 * * *")
    public void sweep() {
        Instant now = Instant.now();

        Duration chatTtl = properties.ttlByDomain().get(DataDomain.CHAT_MESSAGE_STORE);
        if (chatTtl != null) {
            // MAIN：期限届满主动删除，是保留机制的硬性组成部分。
            chatMessageStore.deleteClosedBefore(now.minus(chatTtl));
        }

        Duration traceTtl = properties.ttlByDomain().get(DataDomain.RUN_TRACE);
        if (traceTtl != null) {
            traceStore.deleteBefore(now.minus(traceTtl));
        }
    }
}
```

### 用户删除编排：级联与回执

```java
package com.llcode.blog.agent.retention;

import org.springframework.stereotype.Service;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * 用户数据删除编排服务。
 *
 * <p>按数据域逐个执行删除或匿名化，产出删除回执。
 * 删除是确定性代码路径，不暴露给模型调用。</p>
 */
@Service
public class UserDataDeletionService {

    private final ChatMessageStore chatMessageStore;
    private final LongTermMemoryStore memoryStore;
    private final RunTraceStore traceStore;
    private final AuditLogStore auditLogStore;

    public UserDataDeletionService(ChatMessageStore chatMessageStore,
                                   LongTermMemoryStore memoryStore,
                                   RunTraceStore traceStore,
                                   AuditLogStore auditLogStore) {
        this.chatMessageStore = chatMessageStore;
        this.memoryStore = memoryStore;
        this.traceStore = traceStore;
        this.auditLogStore = auditLogStore;
    }

    /**
     * 删除指定用户的全部对话相关数据。
     *
     * <p>业务约束：逐域执行，任何一域失败则整体失败并保留现场，
     * 不返回部分成功；审计域依法保留的记录停止处理并显式标注。</p>
     *
     * @param userId 用户标识
     * @return 删除回执，记录各域的处理结果
     */
    public DeletionReceipt deleteAllUserData(String userId) {
        Map<String, String> domainResults = new LinkedHashMap<>();

        long messages = chatMessageStore.deleteByUser(userId);
        domainResults.put(DataDomain.CHAT_MESSAGE_STORE.name(), "删除 " + messages + " 条");

        long memories = memoryStore.deleteByUser(userId);
        domainResults.put(DataDomain.LONG_TERM_MEMORY.name(), "删除 " + memories + " 条");

        long traces = traceStore.deleteByUser(userId);
        domainResults.put(DataDomain.RUN_TRACE.name(), "删除 " + traces + " 条");

        // MAIN：审计记录依法保留的，停止一切处理并显式标注，不给删除权的承诺也不静默保留。
        auditLogStore.markProcessingRestricted(userId);
        domainResults.put("AUDIT_LOG", "依法保留，已停止处理并限制访问");

        return new DeletionReceipt(userId, Instant.now(), domainResults);
    }
}
```

三个值得注意的工程细节：

- **部分失败不装成功**：删除编排跨多个存储，某一域失败就整体失败、保留现场重试，绝不返回"删了一半"的成功回执——这与《AI Agent 补偿事务入门》的多步操作原则一致。
- **审计域的处理是显式取舍**：审计记录若依法必须保留，就标注"停止处理 + 限制访问"，并在回执里如实写明；把它藏进"已删除"里是合规事故。
- **删除入口不对模型开放**："帮我删除我的数据"是用户的合法请求，但它必须由用户在产品界面触发、走本文的代码路径。给模型配一个"删除用户数据"的工具，等于把删除权交给了提示注入。

## 与相关机制的区别：五件事组成数据生命周期

| 机制 | 生命周期阶段 | 回答的问题 | 本博客对应文章 |
| --- | --- | --- | --- |
| 敏感数据最小化 | 采集入口 | 发给模型前少带什么 | Spring AI 敏感数据最小化入门 |
| 长期记忆 | 存储期 | 什么值得跨会话留存 | AI Agent 长期记忆入门 |
| 审计日志 | 存储期 | 业务证据怎么记 | AI Agent 审计日志入门 |
| 反馈闭环与评测集 | 转化期 | 真实对话怎么变成评测资产 | AI Agent 反馈闭环入门 |
| **保留与删除（本文）** | **终点** | **存多久、到期怎么办、删除怎么删干净** | 本文 |

本层不改变前面任何一层的做法，但给它们都加上终点：记忆有 TTL，轨迹有期限，评测集只有脱敏后的内容能长存。没有终点机制的数据层，会在几年里安静地长成合规与安全的负债。

## 常见坑

### 1. 清单不全，只删聊天主表

轨迹、记忆、评测集里全是可识别的对话内容，删了主表等于没删。**修正方式**：数据域清单作为枚举进代码，新增存储必须先登记。

### 2. 备份没有对应策略

线上删干净了，三个月前的备份一恢复全部复活。**修正方式**：备份保留期与数据保留期协同设计；恢复演练时验证"已删除用户不出现在恢复副本的活跃数据中"。

### 3. 把删除暴露成模型工具

"删除用户数据"作为工具交给模型，提示注入或模型误判就可能删掉别人的数据。**修正方式**：删除只由用户在产品界面发起、代码路径执行；模型最多引导用户去正确的入口。

### 4. 伪匿名化

userId 换成哈希、真名换成拼音——只要辅助信息足够，仍能拼回个人。**修正方式**：以"无法识别且不能复原"为准绳；达不到就删除，不留中间态。

### 5. 审计与删除的冲突被静默处理

审计记录既不删也不说，用户以为删了，审计里原文还在。**修正方式**：依法保留的域显式标注"停止处理 + 限制访问"，写进删除回执。

### 6. 保留期限只存在于文档里

合规文档写着"保留 90 天"，生产环境永远不删。**修正方式**：TTL 配置加定时清理任务，清理执行情况进监控。

## 实践建议

1. 上线前完成数据域清单：每个存用户对话的存储都登记在册，漏登即事故隐患。
2. 每个数据域配置真实生效的 TTL 与定时清理，保留期限是代码行为不是文档承诺。
3. 删除编排按域级联、部分失败整体失败，回执如实记录各域处理结果。
4. 评测集只收脱敏后的内容，脱敏在候选区评审时完成，达不到匿名化标准的一律不长期保留。
5. 审计记录与删除权的取舍由法务定，工程负责显式实现：要么保留并限权，要么删除，不静默。
6. 删除能力不进模型工具签名；模型可以引导用户去删除入口，不能执行删除。
7. 定期演练一次完整删除：发起请求、核对每个域、验证备份恢复后已删数据不复活。

## 总结

保留与删除的本质，是给散落在多个存储里的对话数据一个确定的终点：清单覆盖所有副本，期限到期自动清理，删除请求按域级联执行，无法删除的依法停止处理并显式标注。工程上要守住四条边界：

- 清单先行：新增存储先登记数据域，删除编排按清单逐域执行。
- 期限即代码：TTL 配置加定时任务，不做纸面保留。
- 删除是代码路径：用户界面发起、级联执行、部分失败不装成功，模型无权触碰。
- 取舍要显式：审计依法保留就限权标注，匿名化达不到"不能复原"就删除。

守住这条边界，"删掉我的数据"才是一个能在几分钟内兑现的承诺，而不是一份藏在五个存储里的谎言。

## 参考资料

- [国家法律法规数据库：《中华人民共和国个人信息保护法》](https://flk.npc.gov.cn)（本文涉及的删除规则为工程视角概述，具体条文表述以官方发布文本为准）
- [Spring AI Reference：Chat Memory](https://docs.spring.io/spring-ai/reference/api/chat-memory.html)
