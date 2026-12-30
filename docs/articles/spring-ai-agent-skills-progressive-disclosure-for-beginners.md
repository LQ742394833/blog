---
title: Spring AI Agent Skills 入门：别把所有流程规则塞进 System Prompt，用 SkillsTool 实现按需加载
description: 面向 Java 与 Spring Boot 初学者，讲清 Agent Skills 开放标准、三阶段渐进式披露机制，以及如何用 spring-ai-agent-utils 的 SkillsTool 构建模块化、跨模型可复用的 AI 能力。
date: 2026-12-12
tags:
  - Spring AI
  - Agent Skills
  - AI Agent
  - Spring Boot
  - 上下文工程
category: Agent 架构与编排
domain: agent-architecture
level: L2-实战
articleType: practice
---

# Spring AI Agent Skills 入门：别把所有流程规则塞进 System Prompt，用 SkillsTool 实现按需加载

刚用 Spring Boot + Spring AI 做出第一个智能体时，很多开发者的做法是把所有业务规矩都写进一段超长的 System Prompt：退款怎么核对、SQL 怎么查、工单怎么分级、周报怎么排版、异常怎么排查……

项目初期只有两三个场景时，这套做法还能跑通；但一旦业务规则涨到几十套，System Prompt 动辄上万字，你会立刻遇到三个问题：每次请求都在为无关规则付 Token 费用、模型注意力被无关说明稀释导致“顾此失彼”、Prompt 改一行就要重启或重新发布整个 Java 应用。

**Agent Skills（智能体技能）** 正是为了解决这个问题而出现的模块化方案。通过遵循 `agentskills.io` 开放标准，并在 Spring AI 2.x 中结合社区工具库 `spring-ai-agent-utils` 提供的 `SkillsTool`，你可以把每种专业流程打包成独立的 `SKILL.md` 技能目录：**启动时只让模型看到“目录摘要”，真正用到某个技能时再把详细说明按需加载进上下文**。

> **版本与边界说明**：本文涉及的 `SkillsTool`、`FileSystemTools`、`ShellTools` 来自 `spring-ai-community` 维护的开源项目 `spring-ai-agent-utils`（截至 2026-11-21，Maven Central 最新稳定版为 `0.14.0`），面向 **Spring AI 2.0 / 2.1+** 体系，**不兼容 Spring AI 1.x**。`SKILL.md` 格式遵循 `agentskills.io` 开放规范；其中部分扩展字段（如 `allowed-tools`）在规范中仍标注为实验性（experimental），具体运行时约束需以所锁定版本的源码和官方文档为准。

---

## 一、背景与问题：为什么“万能 System Prompt”越写越难维护？

在传统 Spring Boot 开发中，我们不会把订单、支付、售后、风控的所有 `if-else` 逻辑都塞进同一个 5,000 行的 `MainController`。我们会按领域拆分 `Service`、抽离配置文件，用到哪个模块才加载哪个 Bean。

但在写 AI 应用时，很多人却无意中把所有规则塞进了同一个巨型文本块。这会带来四个工程问题：

| 痛点 | 直接原因 | 线上表现 |
| --- | --- | --- |
| **Token 成本失控** | 用户只问一句简单问题，也要附带几十套流程规则 | 每次调用的输入 Token 居高不下 |
| **指令遵守度下降** | 无关规则挤占上下文窗口（Context Window） | 模型遗漏关键步骤，出现“中间迷失” |
| **跨模型迁移困难** | 提示词与某家模型的专有能力深度绑定 | 切换模型或接本地模型时行为不一致 |
| **协作与维护混乱** | 所有业务团队都在改同一段提示词文本 | 改 A 场景的格式，意外破坏 B 场景的判断 |

如果把每一项专业流程拆成独立的“技能包”（Skill），平时只把“技能清单（名称 + 一句话适用条件）”告诉模型，等模型判断当前任务确实需要时再动态读取完整手册——这就是 **Agent Skills 的渐进式披露（Progressive Disclosure）**。

---

## 二、核心概念：什么是 Agent Skills 与三阶段渐进式披露

### 1. 一个标准的 Skill 长什么样？

按照 `agentskills.io` 开放规范，一个 Skill 本质上是一个结构清晰的文件夹，核心入口是 `SKILL.md`：

```text
refund-troubleshooting/
├── SKILL.md          # 必填：YAML 元数据 + Markdown 操作规范
├── references/       # 可选：补充文档、错误码字典、接口契约说明
├── scripts/          # 可选：辅助脚本（如日志提取、格式校验脚本）
└── assets/           # 可选：输出模板、Schema 示例等静态资源
```

其中 `SKILL.md` 由两部分组成：顶部是 **YAML Frontmatter（元数据）**，正文是给模型阅读的 **Markdown 指导说明**。

| Frontmatter 字段 | 是否必填 | 规范约束与作用 |
| --- | --- | --- |
| `name` | 必填 | 最长 64 字符，仅允许小写字母、数字和连字符（`-`），不能以连字符开头或结尾，且需与父目录名一致 |
| `description` | 必填 | 非空，最长 1,024 字符，说明技能能做什么以及**什么时候应该触发它** |
| `license` | 可选 | 声明技能的开源协议名称或指向目录内的许可证文件 |
| `compatibility` | 可选 | 最长 500 字符，说明运行所需的系统环境、依赖或网络要求 |
| `allowed-tools` | 可选（实验性） | 预授权可配合使用的工具列表；不同宿主对该字段的强制执行程度不同，不能替代后端鉴权 |
| `metadata` | 可选 | 字符串键值对映射，用于存放 `author`、`version` 等附加信息 |

### 2. 三阶段渐进式披露是如何工作的？

```text
[阶段 1：发现 Discovery]
应用启动时，SkillsTool 扫描技能目录，仅解析每个 SKILL.md 的 name 与 description。
→ 模型只看到一份轻量“技能目录”（每个技能通常仅占几十个 Token）。

        │
        ▼ 用户发起请求：“帮我排查订单 ORD-20261212 为什么退款卡住了”

[阶段 2：激活 Activation]
模型对照目录中的 description，判断匹配 refund-troubleshooting，主动调用 SkillsTool。
→ SkillsTool 动态返回该技能 SKILL.md 的完整 Markdown 操作步骤。

        │
        ▼ 模型按步骤执行，需要查看错误码对照表或运行辅助脚本

[阶段 3：执行 Execution]
模型按需读取 references/ 下的参考文件，或调用业务工具 / 脚本完成最终任务。
→ 只加载本次真正用到的资料，其余几十个技能全程不占上下文。
```

### 3. 容易混淆的三个概念：Agent Skill vs Tool / MCP vs RAG

Java 开发者初学时，最容易把 Skill、Tool（或 MCP）和 RAG 混为一谈。其实它们解决的问题完全不同：

| 维度 | Tool / MCP | RAG（检索增强生成） | Agent Skill |
| --- | --- | --- | --- |
| **核心定位** | **手脚（执行能力）**：查数据库、调接口、读写文件 | **图书馆（事实记忆）**：检索文档片段、制度原文 | **SOP 手册（工作流与经验）**：教模型按什么步骤做事 |
| **触发方式** | 模型按 JSON Schema 传参调用 | 向量/关键词检索或 Agentic 检索召回 | 先看 `description` 目录，匹配后再读全文 |
| **典型内容** | `queryOrder(orderId)`、`refundOrder(...)` | 几十万字的产品手册、历史工单切片 | “排查退款卡单的 5 步检查顺序与输出模板” |
| **互补关系** | Skill 里常指导模型“先调 A 工具，再调 B 工具” | Skill 可配合 RAG 规则，约束引用格式和拒答口径 | 把零散的 Tool 和 RAG 规则串成稳定的标准动作 |

一句话总结：**Tool 决定模型“能调用什么”，RAG 决定模型“能查到什么知识”，Skill 决定模型“按什么专业流程把事情做对”。**

---

## 三、适用场景与不适用场景

### 适用场景

- **多业务线共用一个 Agent 底座**：例如同一套客服/运维助手需要覆盖订单退款、发票开具、物流异常、账单对账等十几套彼此独立的流程；
- **流程规则经常调整**：把排障 SOP、代码评审规范、SQL 审计标准放在 `SKILL.md` 中版本化管理，避免每次微调规则都动主链路 Java 代码；
- **跨模型复用能力**：不希望被某一家模型厂商的专有功能（如厂商托管的特定格式技能）锁死，希望同一套规范能运行在 OpenAI、Anthropic、Gemini 或本地兼容服务上；
- **长流程输出规范固定**：需要模型严格遵守特定诊断步骤、边界条件与 Markdown/JSON 报告模板。

### 不适用场景

- **只有 1～2 个极简规则的接口**：直接写进简短的 System Prompt 即可，引入 `SkillsTool` 反而多一次工具调用往返（RTT）；
- **强确定性业务流转**：例如“必须先扣库存、再写流水、最后发通知”这类硬状态机逻辑，应该由 Java 代码或编排引擎控制，而不是交给模型读 Markdown 自由发挥；
- **海量非结构化文档检索**：几千份 PDF、历史知识库属于 RAG 的领域，不适合全部改写成 `SKILL.md`；
- **要求毫秒级极低延迟的单轮接口**：每次按需加载 Skill 会产生一次工具调用，增加少许首字响应延迟。

---

## 四、工程落地思路：把 `SkillsTool` 接入 Spring Boot

下面我们以一个典型场景为例：**为 Java 运维/客服助手增加“订单退款卡单排障”技能**，完整演示如何在 Spring AI 2.x 项目中落地。

### 第一步：引入依赖（使用 BOM 管理版本）

`spring-ai-agent-utils` 官方推荐使用 BOM 统一管理各子模块版本。注意将其与你的 Spring AI 2.0 / 2.1+ 环境对齐：

```xml
<dependencyManagement>
    <dependencies>
        <dependency>
            <groupId>org.springaicommunity</groupId>
            <artifactId>spring-ai-agent-utils-bom</artifactId>
            <version>0.14.0</version>
            <type>pom</type>
            <scope>import</scope>
        </dependency>
    </dependencies>
</dependencyManagement>

<dependencies>
    <dependency>
        <groupId>org.springaicommunity</groupId>
        <artifactId>spring-ai-agent-utils</artifactId>
    </dependency>
</dependencies>
```

### 第二步：按规范编写 `SKILL.md`

在 `src/main/resources/skills/refund-troubleshooting/SKILL.md` 中创建技能文件。注意 `description` 一定要写清楚**触发条件**和**边界**，而把具体错误码字典放到 `references/` 中按需查阅（或先保持 `SKILL.md` 精简清晰）：

```markdown
---
name: refund-troubleshooting
description: 排查订单退款卡单、退款超时及状态不一致问题。当用户询问订单退款失败、长时间处于“退款中”或到账异常时使用；不适用于普通售前咨询或修改收货地址。
license: Apache-2.0
metadata:
  owner: order-platform-team
  version: "1.0"
---

# 订单退款排障标准流程

## 1. 检查前提
1. 必须先确认用户已提供合法的订单号（如 `ORD-` 开头）。若缺少订单号，先向用户追问，不要猜测。
2. 禁止在未查询业务工具前直接告知“退款已成功”或“渠道故障”。

## 2. 排障顺序
1. 调用订单查询工具，确认当前订单状态与退款单状态。
2. 若退款单状态为 `PROCESSING` 且超过 30 分钟：
   - 调用支付渠道流水查询工具核对回执码。
   - 若回执提示通道超时，建议人工或补偿任务重试，不要直接引导用户重复发起退款。
3. 若发现已成功退款但订单状态未更新，标记为“状态回写延迟”，提示转交工单处理。

## 3. 回复格式要求
- 先给出一句话结论；
- 再用表格列出：订单号、当前退款状态、卡点原因、建议下一步动作；
- 严禁向用户输出内部数据库表名、栈追踪或支付通道密钥信息。
```

### 第三步：在 Spring Boot 中装配 `SkillsTool`

`SkillsTool.builder()` 支持三种常见的加载方式，适配不同部署形态：

1. **`addSkillsResource(...)` / `addSkillsResources(...)`**：适合随 Spring Boot Fat JAR 一起打包发布（`classpath:skills`），生产环境最稳妥；
2. **`addSkillsDirectory(...)`**：适合本地开发或挂载外部共享磁盘目录（例如配置中心/Git 同步下来的本地目录 `.claude/skills` 或 `/opt/agent/skills`）；
3. **`addSkill(name, description, content)`**：适合把技能存放在数据库或配置中心，在运行时动态注册。

```java
package com.llcoding.agent.skills;

import org.springaicommunity.agent.tools.SkillsTool;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.tool.ToolCallback;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.io.ResourceLoader;

/**
 * Agent Skills 装配配置。
 *
 * <p>面向 Spring AI 2.x 应用，通过 SkillsTool 实现技能的启动扫描与按需加载，
 * 避免在 System Prompt 中硬编码所有业务流程规则。</p>
 */
@Configuration
public class AgentSkillsConfiguration {

    /**
     * 构建技能加载工具回调。
     *
     * @param resourceLoader Spring 资源加载器，用于读取打包在 classpath 中的技能目录
     * @return 已扫描并完成元数据解析的 SkillsTool 实例
     */
    @Bean
    public ToolCallback skillsTool(ResourceLoader resourceLoader) {
        // MAIN：生产环境打成 Fat JAR 后，优先使用 Classpath Resource 加载技能目录，
        // 避免相对文件路径在不同工作目录下失效。
        return SkillsTool.builder()
                .addSkillsResource(resourceLoader.getResource("classpath:skills"))
                .build();
    }

    /**
     * 装配支持渐进式加载技能的 ChatClient。
     *
     * @param chatClientBuilder Spring AI 自动注入的客户端构造器
     * @param skillsTool        技能发现与按需加载工具
     * @param orderQueryTools   受控的业务只读查询工具（示例 Bean）
     * @return 配置完成且遵循最小权限原则的 ChatClient
     */
    @Bean
    public ChatClient supportChatClient(
            ChatClient.Builder chatClientBuilder,
            ToolCallback skillsTool,
            OrderQueryTools orderQueryTools) {
        return chatClientBuilder
                .defaultSystem("""
                        你是 LLCoding 平台的技术支持助手。
                        当遇到具体业务流程或排障场景时，请优先查看可用技能列表并按需加载对应技能说明，
                        严格依据工具返回的真实业务数据作答，不要编造结果。
                        """)
                // MAIN：通过 defaultToolCallbacks 注册 SkillsTool，启动时仅暴露技能摘要，
                // 模型判定匹配后才会触发读取完整 SKILL.md。
                .defaultToolCallbacks(skillsTool)
                // 注册与业务强相关的受控工具，而非无差别开放本地文件系统或 Shell。
                .defaultTools(orderQueryTools)
                .build();
    }
}
```

### 第四步：按场景决定是否接入 `FileSystemTools` 与 `ShellTools`

很多教程在介绍 `spring-ai-agent-utils` 时，会顺手把下面三个组件一起挂上去：

- `SkillsTool`（负责发现和读取 `SKILL.md`）
- `FileSystemTools`（负责读写本地文件，如读取 `references/` 下的参考文档）
- `ShellTools`（负责执行命令行脚本，如运行 `scripts/` 下的脚本）

这里有一个非常关键的工程区分：**`FileSystemTools` 和 `ShellTools` 都是可选的，绝不是接入 `SkillsTool` 的必选项。**

- 如果你的业务场景主要是“SOP 流程指导 + 调用现有 Java `@Tool` 业务接口”，**只需要注册 `SkillsTool` + 你自己的业务 Tool**，完全不需要给模型开放宿主机文件读写或 Shell 执行权限。
- 只有当你确实在构建本地 Coding Agent、运维自动化 Agent，且需要模型按 `SKILL.md` 指示去读 `references/` 大文档或跑 `scripts/` 脚本时，才需要按工作目录白名单、命令限制或容器沙箱配置 `FileSystemTools` 和 `ShellTools`。

如果确实需要用代码动态注册来自配置库或受控管理后台的技能，可以使用 `addSkill`：

```java
package com.llcoding.agent.skills;

import java.util.List;

import org.springaicommunity.agent.tools.SkillsTool;
import org.springframework.ai.tool.ToolCallback;
import org.springframework.stereotype.Service;

/**
 * 动态技能构建服务。
 *
 * <p>适用于技能内容托管在数据库或配置中心、且已通过人工审核发布的后台管理场景。</p>
 */
@Service
public class DynamicSkillsRegistry {

    /**
     * 根据已审核通过的技能定义构建 SkillsTool。
     *
     * @param approvedSkills 已通过安全审查与格式校验的技能列表
     * @return 注册了动态技能的 ToolCallback
     */
    public ToolCallback buildFromApprovedDefinitions(List<ApprovedSkill> approvedSkills) {
        SkillsTool.Builder builder = SkillsTool.builder();
        for (ApprovedSkill skill : approvedSkills) {
            // MAIN：动态技能必须经过审核，且只加载当前应用或租户授权范围内的技能。
            builder.addSkill(skill.name(), skill.description(), skill.markdownContent());
        }
        return builder.build();
    }

    /**
     * 已审核技能的数据载体。
     *
     * @param name            符合小写字母与连字符规范的技能名称
     * @param description     清晰描述适用边界的触发说明
     * @param markdownContent 完整的技能执行指令正文
     */
    public record ApprovedSkill(String name, String description, String markdownContent) {
    }
}
```

---

## 五、安全边界：别把“外部 Skill 包”直接当成纯文本

Spring 官方博客在介绍 Agent Skills 时专门提醒过一个核心风险：**带有辅助脚本和参考文件的第三方 Skill，在安全审查上必须视同可执行代码**。在 Java 企业应用中落地时，至少要守住三条底线：

1. **防提示词投毒（Prompt Poisoning）**  
   `SKILL.md` 一旦被模型加载，就会直接进入指令上下文。绝对不要允许普通用户或未审计的外部仓库直接向生产服务的技能目录写入 `SKILL.md`。所有技能变更都应走 Git PR 审查或管理后台发布审批。
2. **防越权脚本执行**  
   如果你同时开启了 `ShellTools`，模型在读取恶意或有漏洞的 `SKILL.md` 后，可能会被诱导执行 `scripts/` 中的高危命令或外传环境变量。生产环境如必须执行脚本，应在独立容器/微虚机沙箱中运行，而不是直接跑在 Spring Boot 业务进程所在的宿主机上。
3. **多租户技能隔离**  
   在多租户 SaaS 场景下，如果 A 租户定制了自己的内部规范 Skill，B 租户不能看到或触发它。此时不应共用一个全局 `SkillsTool` 实例，而应按租户或权限组隔离构造对应的工具集合，并由 Java 后端决定当前请求允许装配哪些技能。

---

## 六、常见坑

### 坑 1：把 `description` 写得太宽泛或太空洞

- **反例**：“处理公司各种业务问题。”
- **后果**：在阶段 1（Discovery）中，模型仅靠 `name` 和 `description` 决定是否激活技能。描述太宽泛，要么导致每次提问都误触发加载，要么模型完全不知道何时该用它。
- **正确做法**：用 1～2 句话明确写出**做什么（What）+ 何时用（When）+ 何时不用（边界）**，并包含用户提问时常见的高频词。

### 坑 2：把几千行接口字典全塞进 `SKILL.md` 正文

- **后果**：虽然阶段 1 省了 Token，但一旦激活该技能，阶段 2 依然会把上万字符一次性塞进上下文，失去渐进式披露的意义。
- **正确做法**：`SKILL.md` 只保留核心判断步骤与关键约束（建议控制在百行以内），把冗长的字段字典、错误码表拆分到 `references/`，让模型只在确实查到某个错误码时才按需读取。

### 坑 3：本地用 `addSkillsDirectory("src/main/resources/skills")` 跑通了，上线部署后报找不到目录

- **原因**：在 IDE 里运行是直接读源码文件系统；打成 Spring Boot 可执行 JAR 后，资源位于 JAR 包内部，常规目录路径不存在。
- **正确做法**：随应用发布的核心技能，统一使用 `addSkillsResource(resourceLoader.getResource("classpath:skills"))`；只有明确外挂卷（如 Kubernetes ConfigMap / PVC 挂载路径 `/app/skills`）时才使用 `addSkillsDirectory`。

### 坑 4：为了用 `SkillsTool`，顺手把 `FileSystemTools` 和 `ShellTools` 全打开

- **后果**：明明是一个只需要查订单接口的客服助手，却被赋予了读写服务器文件和执行 Shell 命令的能力，一旦遭遇提示词注入，爆炸半径直接放大到整台主机。
- **正确做法**：严格按最小权限配置工具集。纯业务指导型 Skill 只挂 `SkillsTool` + 业务专用工具即可。

### 坑 5：在 Spring AI 1.x 老项目里硬引 `spring-ai-agent-utils`

- **后果**：`spring-ai-agent-utils` 基于 Spring AI 2.0+ 的工具回调与客户端体系构建，在 Spring AI 1.x 中会出现类路径、API 签名不兼容问题。
- **正确做法**：先确认项目是否已升级至 Spring AI 2.0 / 2.1+；暂未升级的 1.x 项目如需类似按需加载机制，可参考“工具索引 + 动态加载 Markdown”的思路自行封装轻量 `@Tool` 方法，不要强行混用依赖。

### 坑 6：以为在 `SKILL.md` 里写了 `allowed-tools` 就等于加了权限控制

- **原因**：`allowed-tools` 在 `agentskills.io` 规范中本身还是实验性字段，主要作为声明提示，不代表你的 Spring Boot 后端会自动拦截未列出的 `@Tool`。
- **正确做法**：所有敏感写操作（如退款、删库、发通知）的鉴权、审批与参数校验，必须在 Java 后端工具执行层硬性拦截。

---

## 七、实践建议

1. **先盘点长 Prompt，再拆分首批 3～5 个高价值 Skill**：优先把 System Prompt 中体积大、低频触发、或容易互相干扰的专题流程（如排障指南、特定报告生成、合规检查）拆成独立 Skill。
2. **把 `SKILL.md` 纳入代码仓库评审**：技能文本直接决定 Agent 行为，应当和 Java 代码一样走 Git 版本控制、Code Review 和回归评测。
3. **写好触发测试集（Activation Eval）**：构造一批正样本（应该触发）和负样本（不该触发/容易混淆的提问），验证模型在仅看到 `name` 与 `description` 时是否能准确选中目标技能。
4. **监控技能激活率与误触发率**：在可观测性埋点中记录每次会话激活了哪些技能、消耗了多少额外轮次与 Token，及时优化晦涩的 `description`。
5. **保持“指令与执行分离”**：`SKILL.md` 负责教模型“怎么思考和按什么顺序查”，确定性的状态变更、权限校验、幂等控制和事务边界继续留在 Java Service 层。

---

## 八、总结

把 Agent Skills 引入 Spring AI 应用，核心价值不是“换个地方写 Prompt”，而是**用软件工程的模块化与懒加载思想治理上下文**：

1. **结构化封装**：用 `SKILL.md` 把业务流程规范、参考资料和辅助资源打包成可版本化、可跨模型复用的标准模块；
2. **三阶段渐进式披露**：启动时仅暴露名称与描述（Discovery），命中后再加载完整指南（Activation），执行时按需读取补充材料（Execution），同时控制 Token 成本与模型注意力；
3. **贴合 Spring Boot 工程体系**：通过 `spring-ai-agent-utils` 的 `SkillsTool` 快速对接 `ChatClient`，按需从 classpath、外部目录或受控后台加载；
4. **严守安全与边界**：只开放必需的工具（不盲目暴露 `FileSystemTools` 和 `ShellTools`），把第三方技能视同可执行代码审计，不把实验性的 `allowed-tools` 当作后端鉴权替代品。

当你发现项目的 System Prompt 已经开始像“几千行的巨型类”一样难以改动时，就是把业务流程拆成 Agent Skills 的最佳时机。

---

## 参考资料

- [Agent Skills Specification（开放规范官方文档）](https://agentskills.io/specification)
- [Agent Skills Overview（agentskills.io 首页与渐进式披露说明）](https://agentskills.io/home)
- [Spring AI Agent Utils GitHub 仓库（spring-ai-community/spring-ai-agent-utils）](https://github.com/spring-ai-community/spring-ai-agent-utils)
- [Spring AI Community 文档中心（Spring AI Agent Utils / SkillsTool）](https://springaicommunity.mintlify.site/)
- [Maven Central：org.springaicommunity » spring-ai-agent-utils](https://mvnrepository.com/artifact/org.springaicommunity/spring-ai-agent-utils)
- [Spring Official Blog（Christian Tzolov《Spring AI Agentic Patterns (Part 1): Agent Skills》系列入口）](https://spring.io/blog)
