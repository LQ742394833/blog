---
title: Spring AI Agent 长期记忆与后台整理入门：用 AutoMemoryToolsAdvisor 与 AutoDreamAdvisor 让智能体跨会话记笔记、自动梳理记忆冲突
description: 面向有 Java 与 Spring Boot 基础的开发者，系统拆解 spring-ai-agent-utils（0.14.0）提供的跨会话长期记忆与后台巩固机制：AutoMemoryTools 文件记忆模型（MEMORY.md 索引与四类记忆）、AutoMemoryToolsAdvisor 无侵入接入、memoryConsolidationTrigger 线内提醒与 AutoDreamService / AutoDreamAdvisor 后台四阶段整理，以及多租户隔离、DreamMode 选型与常见避坑清单。
date: 2026-12-29
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Spring Boot
  - Memory
  - AutoMemory
  - AutoDream
  - Java
category: Agent 架构与编排
domain: agent-architecture
level: L2-实战
articleType: practice
---

# Spring AI Agent 长期记忆与后台整理入门：用 `AutoMemoryToolsAdvisor` 与 `AutoDreamAdvisor` 让智能体跨会话记笔记、自动梳理记忆冲突

做过 Java AI 应用的同学，多半遇到过同一个尴尬问题：**上一周用户明明刚反复交代过“我们项目只用 PostgreSQL，别再给 MySQL 语法”或“发版前必须先跑集成测试”，结果今天新开一个会话，Agent 又像失忆一样从零开始犯错。**

很多团队的第一反应是加长历史消息窗口，或者直接上向量数据库把每句话都做 Embedding 塞进去。但真正上线两周后，往往会撞上另一堵墙——**“记忆腐化”（Memory Rot）**：

1. **记了太多废话**：单次任务的临时调试信息、已经合并掉的代码细节全被当成“长期记忆”存下来，每次检索回来塞满上下文，反而干扰当前推理；
2. **新旧事实互相打架**：上个月记录了“接口走 `/v1/orders`”，这个月改成了“已迁移到 `/v2/orders`”，两条记录同时躺在库里，模型每次靠猜选一个；
3. **整理记忆会拖慢线上对话**：如果在用户提问的同一个请求里顺便让模型去通读所有历史记忆并做合并清理，用户就要在页面上干等十几秒，还会白白消耗当前轮次的上下文预算。

借鉴 Anthropic **Claude Code** 的文件式记忆与后台整合（Auto-Memory / Auto-Dream）设计，Spring AI 社区扩展库 **`spring-ai-agent-utils`** 给出了一套非常轻巧、适合 Java 团队渐进落地的解法：
- 用 **`AutoMemoryTools` / `AutoMemoryToolsAdvisor`** 让 Agent 像程序员维护项目文档一样，把跨会话事实写进沙箱化的 Markdown 文件和 `MEMORY.md` 索引里；
- 用 **`AutoDreamService` / `AutoDreamAdvisor`** 在对话返回之后**异步后台“做梦整理”（Out-of-Band Consolidation）**，定期查重、合并冲突、清理过期条目，并且不阻塞任何一次用户请求。

> **版本与边界说明**：本文依据截至 **2026 年 12 月** 可核对的 `spring-ai-community/spring-ai-agent-utils` 官方仓库（`v0.14.0` 发布版源码与文档）以及 Spring AI 官方文档编写：
> 1. **版本与依赖基线**：本文所有类与方法签名均对照 Maven Central 稳定版 **`org.springaicommunity:spring-ai-agent-utils:0.14.0`** 核验，运行基线为 **Java 17+**、**Spring AI `2.1.0`** 与 **Spring Boot `4.2.x`**（不兼容 Spring AI 1.x）。
> 2. **跨会话历史检索为可选能力**：`AutoDreamService` 的核心是整理 Markdown 记忆目录；若要让后台 Dreamer 顺便检索用户的历史对话日志（`CrossSessionRecallTools` / `cross_session_search`），需要项目显式引入 **`org.springframework.ai:spring-ai-session`**（它在 `spring-ai-agent-utils` 中声明为 `provided` + `optional`，默认不会传递引入）。
> 3. **单目录隔离边界**：`AutoMemoryTools` 与 `AutoDreamService` 的最小隔离单位是**“一个记忆根目录（`memoriesRootDirectory`）”**，框架本身不会在同一个目录里自动按 `tenantId` 或 `userId` 分库分表。多用户 / 多租户服务必须在路由层按用户或工作区分配独立目录，或改用数据库/向量库方案。

---

## 一、背景与问题：为什么 Agent 既要“跨会话记笔记”，又要“后台定期整理”？

在之前的 [AI Agent 长期记忆入门](/articles/ai-agent-long-term-memory-for-java-beginners) 和 [Spring AI 会话压缩入门](/articles/spring-ai-session-memory-token-compaction-for-beginners) 中，我们已经讨论过“会话记忆（Short-Term Memory）”与“长期记忆（Long-Term Memory）”的区别。但具体到 Spring AI 工程实践里，很多团队容易在两个阶段踩坑：

### 阶段 1：只有会话记忆，没有跨会话记忆

在 Spring AI 中，不论是早期 `ChatMemory` 还是新版的 **`SessionService` + `SessionAdvisors`**，管的都是**单个会话（`sessionId`）**内的消息流水与窗口压缩。一旦用户新建会话、切换设备，或者旧会话因为压缩窗口被摘要覆盖，用户的偏好与团队约定就会丢失。

### 阶段 2：有了长期记忆，但只写不理、越用越乱

哪怕你接了向量库或文件工具让模型自主记录事实，运行一两个月后，记忆库一定会退化：
- 同一条“偏好用 PostgreSQL”在不同会话里被存成 3 个措辞略有不同的文件；
- 某个已经下线的临时项目排期，因为没人删，每次开工都被翻出来误导模型；
- 索引文件越写越长，占满每次启动的 Token 预算；
- 甚至有些用户在对话里随口纠正过模型（例如“以后别自动改数据库迁移脚本”），当时模型忘了调用保存工具，事后就再也找不回来了。

如果把“记笔记”和“整理笔记”都塞进用户实时对话的那一次 HTTP 请求里，延迟和稳定性都会立刻恶化。因此工程上更合理的架构，是把记忆拆成**两条节奏不同的链路**：

```text
【在线主链路：低延迟响应用户】
  用户输入 ──> SessionAdvisors（短期会话上下文）
           ──> AutoMemoryToolsAdvisor（读 MEMORY.md 按需加载相关笔记 + 必要时记新笔记）
           ──> 模型推理 & 回复用户
           ──> AutoDreamAdvisor.after()（仅递增计数、检查触发条件，命中后异步提交后台任务，立刻返回）

【离线后台链路：零阻塞深度整理（AutoDreamService）】
  获取 .dream.lock 锁
    ──> 1. Orient：读取 MEMORY.md 与目录结构
    ──> 2. Gather Signal：读现有记忆文件 +（可选）cross_session_search 检索历史纠偏/决策
    ──> 3. Consolidate：合并重复项、消解矛盾、规范化日期与状态
    ──> 4. Prune & Reindex：清理失效链接，控制 MEMORY.md 行数（<= 200 行）
  写入 .dream-state.json 状态 ──> 释放锁
```

---

## 二、核心概念：面向 Java 开发者的 4 块记忆积木

用 Spring Boot 后端开发熟悉的心智模型来映射，`spring-ai-agent-utils` 的这套记忆体系其实就由 4 块非常清晰的积木组成。

### 1. `AutoMemoryTools`：沙箱化的文件记忆工具箱

你可以把 `AutoMemoryTools`（`org.springaicommunity.agent.tools.AutoMemoryTools`）理解成**专为 Agent 设计的“安全版小笔记本 DAO”**。

和通用文件读写工具 `FileSystemTools` 不同，它严格把所有操作限制在指定的 `memoriesDir` 根目录内（如果传入绝对路径或 `../../etc/passwd` 这类路径穿越参数，会直接被拒绝并返回错误信息），并提供面向 Claude Memory Tool 规范的 6 个原子操作：

| 工具名 | 作用 | 在记笔记流程里的职责 |
| --- | --- | --- |
| `MemoryView` | 读取文件（带行号、支持分页）或列出目录结构 | 会话开始时先读 `MEMORY.md` 目录索引，再按需打开具体记忆文件 |
| `MemoryCreate` | 创建新记忆文件（若已存在则报错） | 写入带 YAML Frontmatter 的结构化笔记 |
| `MemoryStrReplace` | 精确单次字符串替换（支持传空字符串做删除） | 更新过时内容，或同步修改 `MEMORY.md` 中的摘要指针 |
| `MemoryInsert` | 在指定行号后插入文本 | 在 `MEMORY.md` 末尾追加一条新索引指针 |
| `MemoryDelete` | 删除文件或递归删除子目录 | 清理已失效的历史项目笔记 |
| `MemoryRename` | 重命名或移动文件（自动建父目录） | 归档或调整记忆分类目录结构 |

#### 记忆的组织方式：`MEMORY.md` 索引 + 四类 YAML Frontmatter 笔记

为了避免每次会话一开始就把 50 个记忆文件全塞进 Prompt，`AutoMemoryTools` 配套的系统提示词（`classpath:/prompt/AUTO_MEMORY_TOOLS_SYSTEM_PROMPT.md`）规定了一种**“两级索引 + 两步写入”**规范：

1. **`MEMORY.md` 是总目录**：每个记忆文件都在里面占一行轻量指针（建议控制在 150 字符内，官方文档建议总行数保持在 200 行以内，超出部分容易被截断）：
   ```markdown
   - [用户偏好与技术栈](user_profile.md) — Java 17 / Spring Boot 团队，默认偏好 PostgreSQL
   - [测试规范纠偏](feedback_testing.md) — 集成测试必须使用真实数据库，禁止用 H2 掩盖方言差异
   ```
2. **四类标准记忆（`type`）**：每条记忆文件顶部带 YAML Frontmatter，帮助模型快速判断相关性，不把临时噪音写进长期记忆：

| `type` | 存什么 | 典型 Java 工程示例 |
| --- | --- | --- |
| `user` | 用户角色、技术背景、沟通风格偏好 | “后端负责人，熟悉 Spring Boot 4，喜欢先看结论再看代码” |
| `feedback` | 用户纠正过的行为或明确肯定的做法 | “不要擅自把 Maven 改成 Gradle；提交前必须跑过单测” |
| `project` | 进行中的项目决策、排期、代码库之外的背景 | “订单中心预计 1 月切换到 v2 退款状态机，由支付组先联调” |
| `reference` | 外部系统的入口指针 | “线上慢查询看板在 Grafana `prod-db-overview`，工单系统在 Jira `PAY`” |

同时，系统提示词也明确约束了**什么绝对不要存**：当前轮次的临时任务状态（属于 `SessionService`）、可以直接从代码库读出来的包结构、Git 提交历史、以及已经写进代码的修 Bug 过程。

---

### 2. `AutoMemoryToolsAdvisor`：一行代码接入的记忆切面

如果不想手动加载 `AUTO_MEMORY_TOOLS_SYSTEM_PROMPT.md`、手动注入模板占位符再手动绑定 `AutoMemoryTools`，直接用 **`AutoMemoryToolsAdvisor`**（`org.springaicommunity.agent.advisors.AutoMemoryToolsAdvisor`）即可。

把它理解成 Spring MVC 里的拦截器（`HandlerInterceptor`）：
- 在请求发往模型前（`before()`）：
  1. 自动把内置的长期记忆系统提示词追加到系统消息末尾（并替换记忆目录路径）；
  2. 把 `AutoMemoryTools` 的 6 个工具注册进 `ToolCallingChatOptions`（自动去重，不重复注册；注意：如果当前请求没有启用 `ToolCallingChatOptions`，它会直接跳过不注入）；
  3. 如果配置了 **`memoryConsolidationTrigger`**（一个 `BiPredicate<ChatClientRequest, Instant>`），且当前命中条件，就在系统消息里追加一条 `<system-reminder>`，提醒**当前正在对话的在线模型**顺手整理一下多余记忆。
- 在模型返回后（`after()`）：直接透传，因为保存动作已经由模型在对话中通过调用 `MemoryCreate` / `MemoryInsert` 完成。

> **为什么需要 `order` 细节？**：`AutoMemoryToolsAdvisor` 默认优先级是 `BaseAdvisor.HIGHEST_PRECEDENCE + 250`，正好排在 `SessionTurnAdvisor`（`+200`）之后、默认 `ToolCallingAdvisor`（`+300`）之前。这样工具注册一定能赶在工具循环执行前生效，也不会和会话 Advisor 撞车。

---

### 3. `AutoDreamService`：在后台独立运行的“记忆整理子代理”

光靠 `memoryConsolidationTrigger` 够不够？不太够。因为在线提醒有两个天然局限：
1. **视野受限**：在线模型只看到当前这一轮上下文，很难通盘核对整个记忆目录；
2. **拖慢体验 & 无状态**：在线清理会占用用户正在等的这一次响应时间和 Token，而且计数器放内存里，Spring Boot 一重启就没了。

于是就有了 **`AutoDreamService`**（`org.springaicommunity.agent.dream.AutoDreamService`）。你可以把它看作一个**只拥有记忆工具权限的“夜间定时整理任务执行器”**。

每次执行 `runDreamCycle(...)`，它会严格走完 4 步受控流水线：
1. **加文件锁（`.dream.lock`）**：防止两个后台 Dream 周期同时修改同一份记忆目录；如果某个锁超过 `staleLockAfter`（默认 **15 分钟**，通常是上次进程异常退出留下的孤儿锁），会自动回收重用；
2. **构建隔离的 Dreamer `ChatClient`**：它**绝对不继承**主 Agent 的业务写工具（如发邮件、改订单、执行 Shell），只挂载 `AutoMemoryTools`，以及可选的只读历史搜索工具 `CrossSessionRecallTools`；
3. **执行四阶段整理 Prompt（`AUTO_DREAM_SYSTEM_PROMPT.md`）**：
   - **Orient**：先看 `MEMORY.md` 和目录里有哪些文件；
   - **Gather Signal**：通读记忆文件查找重复、矛盾、过时信息；如果配置了 `SessionService` 并传入了 `userId`，还会用 `cross_session_search` 增量扫描自上次 Dream 以来的历史对话，捞出那些用户明确纠偏过（如“不要”“以后记住”）或做过决策但当时漏记的事实；
   - **Consolidate**：合并重复条目的同时保留有效细节，对不确定的旧事实偏向“合并并标注冲突/时间”而不是贸然删除，并将模糊时间（如“昨天”“下周”）规范成具体日期；
   - **Prune & Reindex**：修复 `MEMORY.md` 里的悬空链接（指向已删除文件的条目），保持索引紧凑；
4. **落盘状态（`.dream-state.json`）并释放锁**：记录 `lastDreamAt`、`sessionsSinceLastDream`、`lastDreamStatus`、`lastDreamSummary`，然后返回 `DreamResult(status, summary)`（状态为 `"completed"`、`"failed"` 或 `"skipped"`，模型异常会被封装进 `failed` 结果而不会把后台异常抛爆）。

---

### 4. `AutoDreamAdvisor`：把后台整理无缝挂进 `ChatClient` 生命周期

`AutoDreamService` 负责“怎么整理”，而 **`AutoDreamAdvisor`**（`org.springaicommunity.agent.dream.AutoDreamAdvisor`）负责“什么时候自动触发整理”：

- **`before()` 什么都不做（No-op）**：零首字延迟增加，零在线 Token 开销；
- **`after()` 持久化计数并按需异步触发**：读取 `<memoriesDir>/.dream-state.json`，把 `sessionsSinceLastDream` 加 1 写回磁盘，再用 `DreamTrigger` 判断是否满足触发条件；一旦满足，就把 `runDreamCycle` 丢给 `TaskRepository`（默认创建一个 `DefaultTaskRepository` 异步执行），调用线程立刻返回。

#### 对比：`memoryConsolidationTrigger`（线内提醒） vs `AutoDreamAdvisor`（后台做梦）

| 对比维度 | `memoryConsolidationTrigger`（线内轻提醒） | `AutoDreamAdvisor` + `AutoDreamService`（后台深整理） |
| --- | --- | --- |
| **执行位置** | 在线主线程，混在用户当前这一轮推理里 | 后台异步线程，独立隔离的 Dreamer 子代理 |
| **对用户延迟的影响** | 增加当前响应耗时和上下文 Token | **零阻塞**，响应返回后才在后台启动 |
| **可见范围** | 仅当前对话上下文里读到的部分记忆 | 全量记忆目录 +（可选）自上次整理以来的跨会话历史 |
| **触发状态持久化** | 无状态 Lambda（常靠内存计数或概率），重启清零 | 持久化在 `.dream-state.json`，跨重启保留真实时间与轮次 |
| **工程定位** | 便宜、高频、顺手整理当前碰到的冗余 | 周期性、低频、系统级去重/消歧/补漏/重建索引 |

---

## 三、适用场景、不适用场景与工程边界

在决定是否引入 `AutoMemoryToolsAdvisor` + `AutoDreamAdvisor` 之前，先用架构边界筛一遍：

### 适用场景

1. **个人研发助手 / 内部效能 Copilot / 单租户专家 Agent**：例如帮单个开发者或小团队记住代码库约定、发布禁忌、环境地址、个人回答偏好；
2. **中低频、高价值“规则与事实”沉淀**：几百条以内、靠 `MEMORY.md` 索引就能快速定位的结构化知识，可审核、可读、可用 Git 直接版本化追踪；
3. **不希望引入重型向量库或额外 Python 记忆服务（如独立部署 Mem0/Neo4j）的轻量 Spring Boot 项目**：直接复用本地卷或持久化 PVC 即可跑通完整长期记忆闭环。

### 不适用场景与边界

1. **海量非结构化文档检索（百万级条款、PDF 知识库）**：文件索引 `MEMORY.md` 的设计上限是“几百行以内的精选笔记”，超过规模必须用 PGvector / Qdrant 等专业 RAG 向量检索，参考 [Spring AI RAG 入门](/articles/spring-ai-rag-for-beginners)；
2. **高并发多租户公有云平台共用单一路径**：`AutoMemoryTools` 直接操作本地文件系统，且 `.dream.lock` 和 `.dream-state.json` 都是单目录文件锁/状态文件。多实例 Kubernetes 横向扩容如果挂在同一个 NFS/共享卷上，虽然有 `.dream.lock`，但高并发下仍不如把记忆存入 PostgreSQL/Redis，或者按工作区严格分片路由；
3. **对权限与敏感信息要求极严的场景（密码、密钥、银行卡号）**：Markdown 文件对模型和运维都是明文可见，必须在提示词与前置脱敏层禁止把密钥、Token 写入记忆（可参考 [Spring AI 记忆投毒防护入门](/articles/spring-ai-memory-poisoning-defense-for-beginners)）；
4. **“每句话都必须毫秒级精确召回”的强检索场景**：`AutoMemoryTools` 依赖模型自主决定“什么时候看 `MEMORY.md`、什么时候读哪个文件”，在弱模型或超长复杂任务下，模型偶尔可能偷懒漏读。

---

## 四、工程落地思路：如何在 Spring Boot 里搭出稳健的双层记忆架构？

把官方文档里的 Demo 升级到贴近真实 Java 团队可用的服务结构，建议抓住 4 个核心设计点：

### 1. 短期会话 + 长期记忆 + 后台整理三层各司其职

```text
Spring AI ChatClient
  ├── SessionAdvisors (order: +200)          -> 管当前会话消息、窗口压缩、事件日志
  ├── AutoMemoryToolsAdvisor (order: +250)   -> 管跨会话 Markdown 笔记的读写与索引
  └── AutoDreamAdvisor (order: +150, after)  -> 响应后计数，满足条件后台异步跑 DreamCycle
```

其中，如果开启跨会话召回（Phase 2），**必须在创建或首次调用会话时打上 `SessionAttributes.PRINCIPAL_NAME` 元数据**。因为 Spring AI 的 `SessionService` 本身没有内置固定的 `userId` 字段，`CrossSessionRecallTools` 只会检索带有 `principalName == userId` 的会话——而且这个 `userId` 是在构造工具时由 Java 后端写死绑定的，**不会暴露为模型工具参数**，从而在代码层杜绝 Prompt 注入越权查别人聊天记录的风险。

### 2. Builder 隔离：永远传 `chatClientBuilder.clone()` 给 `AutoDreamService`

这是官方文档反复用 Warning 强调的一条铁律：**构建 `AutoDreamService` 时，必须传入一个未配置业务工具和业务 System Prompt 的 `ChatClient.Builder` 克隆体**。

如果你把已经链式调用了 `.defaultTools(orderWriteTool, shellTool)` 的 `ChatClient.Builder` 传进去，后台 Dreamer 子代理在无人值守做梦整理时，也会一并继承这些高危业务工具！

### 3. 双条件触发与两种运行模式（`DreamMode`）

- **触发策略**：`DreamTriggers.hoursAndSessions(hours, sessions)` 要求**同时满足**“距离上次 Dream 至少过了 N 小时”且“自上次 Dream 以来至少处理了 M 轮对话”（如果从未执行过 Dream，时间条件默认视为已满足，仅受轮次数门控）。这能避免“闲置系统空跑”或“高频对话每分钟都做梦烧钱”。生产环境还可以按需实现 `DreamTrigger` 函数式接口（例如加上夜间低峰时段判断）。
- **变更模式**：
  - `DreamMode.AUTO_APPLY`（默认）：Dreamer 直接原地修改记忆文件，适合单人/单 Agent 场景；
  - `DreamMode.PROPOSE`：Dreamer 先把整个记忆目录复制到 `<memoriesDir>/.dream-proposals/<timestamp>/` 再修改副本，**线上记忆文件保持完全不动**。适合团队共享记忆库或上线初期灰度观察。注意该模式只生成副本目录，不自动生成 diff，需要人工对比或审核后再应用。

### 4. 单用户单目录的动态路由（面向 Web 服务）

在 Web / REST 服务中，往往不止一个用户。因为 `AutoMemoryToolsAdvisor` 的 `memoriesRootDirectory` 在构建期绑定，面向多用户 Web API 时，建议**不要所有用户共用一个固定路径**，而是按 `userId`（经过严格正则白名单校验，防止路径穿越）隔离目录，配合轻量缓存或按用户作用域构造的 `ChatClient` / Advisor 实例。

---

## 五、代码与配置示例：Spring Boot + Spring AI 2.1.0 完整落地骨架

下面给出一个可直接对照落地的 Maven 依赖与 Spring Boot 配置示例（包名、方法名均已对照 `spring-ai-agent-utils:0.14.0` 源码核验）。

### 1. Maven 依赖配置（`pom.xml`）

```xml
<properties>
    <java.version>17</java.version>
    <spring-ai.version>2.1.0</spring-ai.version>
    <spring-ai-agent-utils.version>0.14.0</spring-ai-agent-utils.version>
</properties>

<dependencyManagement>
    <dependencies>
        <dependency>
            <groupId>org.springframework.ai</groupId>
            <artifactId>spring-ai-bom</artifactId>
            <version>${spring-ai.version}</version>
            <type>pom</type>
            <scope>import</scope>
        </dependency>
        <dependency>
            <groupId>org.springaicommunity</groupId>
            <artifactId>spring-ai-agent-utils-bom</artifactId>
            <version>${spring-ai-agent-utils.version}</version>
            <type>pom</type>
            <scope>import</scope>
        </dependency>
    </dependencies>
</dependencyManagement>

<dependencies>
    <dependency>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>

    <!-- 核心：AutoMemoryTools / AutoMemoryToolsAdvisor / AutoDreamService / AutoDreamAdvisor -->
    <dependency>
        <groupId>org.springaicommunity</groupId>
        <artifactId>spring-ai-agent-utils</artifactId>
    </dependency>

    <!-- 可选：仅当需要结合短期会话压缩与 Dreamer 跨会话历史召回时引入 -->
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-session</artifactId>
    </dependency>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-session-advisor</artifactId>
    </dependency>
</dependencies>
```

### 2. 基础配置（`application.yml`）

```yaml
spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      chat:
        options:
          model: gpt-4.1-mini # 示例模型，可替换为你的兼容模型或 DeepSeek/Claude

agent:
  memory:
    root-dir: ./data/agent-memories
    dream:
      min-hours: 24
      min-turns: 10
      stale-lock-minutes: 15
      propose-only: true # 初期建议先用 PROPOSE 模式观察整理效果
```

### 3. 核心装配类：配置 `SessionService`、`AutoDreamService` 与带记忆能力的 `ChatClient`

```java
package com.example.agent.memory;

import java.nio.file.Path;
import java.nio.file.Paths;
import java.time.Duration;
import java.util.Map;

import org.springaicommunity.agent.advisors.AutoMemoryToolsAdvisor;
import org.springaicommunity.agent.dream.AutoDreamAdvisor;
import org.springaicommunity.agent.dream.AutoDreamService;
import org.springaicommunity.agent.dream.DreamMode;
import org.springaicommunity.agent.dream.DreamTriggers;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.session.DefaultSessionService;
import org.springframework.ai.session.InMemorySessionRepository;
import org.springframework.ai.session.SessionAttributes;
import org.springframework.ai.session.SessionService;
import org.springframework.ai.session.advisor.SessionAdvisors;
import org.springframework.ai.session.advisor.SessionMemoryAdvisor;
import org.springframework.ai.session.compaction.TurnCountTrigger;
import org.springframework.ai.session.compaction.WindowCompactionStrategy;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class AgentMemoryConfiguration {

    @Bean
    public SessionService sessionService() {
        // 生产环境可替换为 JDBC 等持久化 SessionRepository，
        // 让跨重启后的历史会话也能被 Dreamer 检索到
        return DefaultSessionService.builder()
                .sessionRepository(InMemorySessionRepository.builder().build())
                .build();
    }

    @Bean
    public AutoDreamService autoDreamService(
            ChatModel chatModel,
            SessionService sessionService,
            @Value("${agent.memory.dream.stale-lock-minutes:15}") long staleLockMinutes,
            @Value("${agent.memory.dream.propose-only:true}") boolean proposeOnly) {

        // 关键：直接基于 ChatModel 新建干净的 Builder（或传入未挂载业务工具的 clone），
        // 绝不把主 Agent 的业务写工具继承给后台 Dreamer
        ChatClient.Builder cleanDreamerBuilder = ChatClient.builder(chatModel);

        return AutoDreamService.builder(cleanDreamerBuilder)
                .dreamMode(proposeOnly ? DreamMode.PROPOSE : DreamMode.AUTO_APPLY)
                .staleLockAfter(Duration.ofMinutes(staleLockMinutes))
                .sessionService(sessionService)
                .build();
    }

    /**
     * 演示单工作区/单用户（如固定工作区 "dev-team"）的服务端 Agent 装配。
     * 若是多租户服务，请参考下方 AgentMemoryService 按 userId 隔离目录。
     */
    @Bean
    public ChatClient teamAssistantChatClient(
            ChatModel chatModel,
            SessionService sessionService,
            AutoDreamService autoDreamService,
            @Value("${agent.memory.root-dir}") String memoryRootDir,
            @Value("${agent.memory.dream.min-hours:24}") long minHours,
            @Value("${agent.memory.dream.min-turns:10}") int minTurns) {

        String workspaceDir = Paths.get(memoryRootDir, "dev-team").toAbsolutePath().normalize().toString();

        return ChatClient.builder(chatModel)
                .defaultSystem("""
                        你是团队的 Java 研发协作助手。
                        涉及团队长期规范、环境偏好或历史决策时，先查阅长期记忆再回答；
                        当用户明确纠偏或定下新规范时，及时沉淀为结构化记忆。
                        """)
                .defaultAdvisors(
                        // 1. 短期会话记忆与窗口压缩
                        SessionAdvisors.builder(sessionService)
                                .compaction(
                                        new TurnCountTrigger(20),
                                        WindowCompactionStrategy.builder().lastEvents(10).build())
                                .build(),
                        // 2. 长期文件记忆（自动注入 AUTO_MEMORY_TOOLS_SYSTEM_PROMPT.md 与 6 个记忆工具）
                        AutoMemoryToolsAdvisor.builder()
                                .memoriesRootDirectory(workspaceDir)
                                .build(),
                        // 3. 后台做梦整理（满足“24小时 且 10轮对话”后在响应结束异步执行）
                        AutoDreamAdvisor.builder()
                                .memoriesRootDirectory(workspaceDir)
                                .dreamService(autoDreamService)
                                .dreamTrigger(DreamTriggers.hoursAndSessions(minHours, minTurns))
                                .userId("dev-team")
                                .build()
                )
                // 绑定会话归属元数据，供后台 Dreamer 的 cross_session_search 按用户安全检索
                .defaultAdvisors(spec -> spec.param(
                        SessionMemoryAdvisor.SESSION_METADATA_CONTEXT_KEY,
                        Map.of(SessionAttributes.PRINCIPAL_NAME, "dev-team")))
                .build();
    }
}
```

### 4. 多用户隔离 + 手动运维触发端点（Service + Controller）

在真实业务中，通常还需要做两件事：**按 `userId` 做目录安全隔离**，以及**给运维/管理员留一个手动触发 Dream 周期的接口**（比如发版后或集中清理时）：

```java
package com.example.agent.memory;

import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;

import org.springaicommunity.agent.advisors.AutoMemoryToolsAdvisor;
import org.springaicommunity.agent.dream.AutoDreamAdvisor;
import org.springaicommunity.agent.dream.AutoDreamService;
import org.springaicommunity.agent.dream.DreamResult;
import org.springaicommunity.agent.dream.DreamTriggers;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.session.SessionAttributes;
import org.springframework.ai.session.SessionService;
import org.springframework.ai.session.advisor.SessionAdvisors;
import org.springframework.ai.session.advisor.SessionMemoryAdvisor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

@Service
public class UserMemoryAgentService {

    private static final Pattern SAFE_USER_ID = Pattern.compile("^[a-zA-Z0-9_-]{1,64}$");

    private final ChatModel chatModel;
    private final SessionService sessionService;
    private final AutoDreamService autoDreamService;
    private final Path rootDir;
    private final Map<String, ChatClient> userClients = new ConcurrentHashMap<>();

    public UserMemoryAgentService(
            ChatModel chatModel,
            SessionService sessionService,
            AutoDreamService autoDreamService,
            @Value("${agent.memory.root-dir}") String rootDir) {
        this.chatModel = chatModel;
        this.sessionService = sessionService;
        this.autoDreamService = autoDreamService;
        this.rootDir = Paths.get(rootDir).toAbsolutePath().normalize();
    }

    public String chat(String userId, String sessionId, String userMessage) {
        ChatClient client = userClients.computeIfAbsent(userId, this::buildClientForUser);
        return client.prompt(userMessage)
                .advisors(SessionAdvisors.session(sessionId))
                .call()
                .content();
    }

    public DreamResult triggerDreamNow(String userId) {
        String userDir = resolveUserMemoryDir(userId);
        // 传入 userId 激活跨会话检索；若未配置 sessionService 会自动降级为仅整理记忆文件
        return autoDreamService.runDreamCycle(userDir, userId);
    }

    private ChatClient buildClientForUser(String userId) {
        String userDir = resolveUserMemoryDir(userId);

        return ChatClient.builder(chatModel)
                .defaultSystem("你是用户的个人研发助手，请结合长期记忆提供一致、准确的建议。")
                .defaultAdvisors(
                        SessionAdvisors.builder(sessionService).build(),
                        AutoMemoryToolsAdvisor.builder()
                                .memoriesRootDirectory(userDir)
                                .build(),
                        AutoDreamAdvisor.builder()
                                .memoriesRootDirectory(userDir)
                                .dreamService(autoDreamService)
                                .dreamTrigger(DreamTriggers.hoursAndSessions(24, 5))
                                .userId(userId)
                                .build()
                )
                .defaultAdvisors(spec -> spec.param(
                        SessionMemoryAdvisor.SESSION_METADATA_CONTEXT_KEY,
                        Map.of(SessionAttributes.PRINCIPAL_NAME, userId)))
                .build();
    }

    private String resolveUserMemoryDir(String userId) {
        if (userId == null || !SAFE_USER_ID.matcher(userId).matches()) {
            throw new IllegalArgumentException("非法的 userId 格式");
        }
        Path resolved = rootDir.resolve(userId).normalize();
        if (!resolved.startsWith(rootDir)) {
            throw new SecurityException("非法路径越界");
        }
        return resolved.toString();
    }
}
```

---

## 六、常见坑与排查清单（Java 团队最容易踩的 6 个坑）

### 坑 1：把已经配好业务工具的 `ChatClient.Builder` 直接传给了 `AutoDreamService`

**现象**：后台做梦整理任务跑起来之后，日志里突然出现 Dreamer 尝试调用业务查询或业务写接口的记录，甚至引发非预期副作用。

**根因**：`AutoDreamService.builder(builder)` 会直接复用传入的 `ChatClient.Builder`。如果你传的是主 Agent 用过、已经挂了 `.defaultTools(...)` 或 `.defaultSystem(...)` 的 Builder，Dreamer 就会把主 Agent 的工具和人设一并继承过去。

**建议**：永远像示例里那样，传入一个刚从 `ChatModel` 创建出来的干净 `ChatClient.builder(chatModel)`，或用 `.clone()` 隔离出尚未挂载业务工具的基础 Builder。

---

### 坑 2：自定义记忆提示词时，占位符拼成 `MEMORIES_ROOT_DIRECTORY` 导致渲染报错

**现象**：自己重写 `memorySystemPrompt(customResource)` 时，启动或首次调用直接抛模板参数替换异常。

**根因**：在 `spring-ai-agent-utils` `0.14.0` 的内置模板 `AUTO_MEMORY_TOOLS_SYSTEM_PROMPT.md` 中，占位符拼写是 **`{MEMORIES_ROOT_DIERCTORY}`**（注意 `DIERCTORY` 里的 `E` 和 `R` 顺序是历史拼写），`AutoMemoryToolsAdvisor` 源码也是按这个键名渲染模板参数的。

**建议**：自定义 Prompt 模板时严格保留 `{MEMORIES_ROOT_DIERCTORY}` 占位符，升级库版本时再关注 Release Notes 是否兼容新旧拼写。

---

### 坑 3：多个用户共用一个 `memoriesRootDirectory`，发生严重记忆串号

**现象**：A 用户在对话里说“我们数据库用 Oracle”，结果 B 用户问 SQL 优化时，Agent 自动按 Oracle 语法来写。

**根因**：`AutoMemoryTools` 没有任何“行级租户过滤”，它把目录里的 `MEMORY.md` 和所有 `.md` 文件当作同一份共享认知。

**建议**：面向多用户/多团队服务时，必须在业务层按 `userId` 或 `workspaceId` 分配隔离的子目录（并校验 `userId` 白名单与 `Path.startsWith`），切勿多人共用同一个目录。

---

### 坑 4：只写了 `InMemorySessionRepository`，却奇怪为什么重启后 Dreamer 找不到昨天聊过的话

**现象**：应用重启之后，`.md` 记忆文件都还在，但触发 `AutoDreamService.runDreamCycle(dir, userId)` 时，Dreamer 说“没有在历史会话里检索到新信号”。

**根因**：文件记忆落在磁盘上，但演示常用的 `InMemorySessionRepository` 是纯内存存储，进程重启就清空了；此外，如果创建会话时忘记往元数据里写入 `SessionAttributes.PRINCIPAL_NAME = userId`，`CrossSessionRecallTools` 也会因为找不到匹配会话而返回空。

**建议**：生产环境开启跨会话召回时，请使用持久化会话存储（如 JDBC 版 `SessionRepository`），并核对所有入口请求都带上了 `SessionAttributes.PRINCIPAL_NAME`。

---

### 坑 5：用 `DreamMode.PROPOSE` 却等着它自己更新，或者没清理旧提案目录

**现象**：切到 `DreamMode.PROPOSE` 跑了好几次 Dream，发现线上记忆文件始终没变化；时间久了 `<memoriesDir>/.dream-proposals/` 底下堆了一堆时间戳目录。

**根因**：`PROPOSE` 模式的定位是“在影子副本里预演合并方案，原目录绝不自动改写”，并且框架**不会自动生成 diff，也不会自动合并或清理 `.dream-proposals/`**。

**建议**：`PROPOSE` 适合初期人工验收或高敏感共享知识库；需要一套定时比对脚本（如对比差异并决定是否合入主目录）以及提案目录归档清理机制。

---

### 坑 6：忽视容器多副本与无状态盘问题

**现象**：Spring Boot 应用部署在 Kubernetes 两个 Pod 上，各自使用容器本地临时目录 `/tmp/memories`，导致用户每次负载均衡打到不同 Pod，记忆都不一样，后台做梦也只整理到一半。

**根因**：`AutoMemoryTools` 与 `AutoDreamService` 是基于本地文件系统（`java.nio.file.Path`）实现的。如果部署在无状态容器里却不挂共享持久化卷，或者多副本并发写同一个文件而不走单实例粘性路由，就会出现记忆分叉。

**建议**：
- 单机 / 桌面端 / 单副本私有化 Agent：直接用本地持久化路径最香、最稳；
- 多副本集群服务：若仍想使用文件式记忆，需挂接共享存储（注意 `.dream.lock` 能互斥多个 Dream 周期，但在线写与后台 Dream 并发改同一文件时，建议通过网关会话粘性或单写队列降低竞争）；如果团队已有 PostgreSQL，核心高并发多租户场景仍建议走数据库持久化记忆。

---

## 七、实践建议：Java 团队的四步渐进落地路线

1. **第 1 步（先跑通文件记忆，关闭复杂优化）**：先只挂载 `AutoMemoryToolsAdvisor`（暂不加 `AutoDream`），用本地目录跑通 3~5 轮对话，亲自打开磁盘上的 `MEMORY.md` 和几份 `.md` 文件，观察模型记下来的内容是不是你想要的“高价值信号”；
2. **第 2 步（对齐短期与长期边界）**：接入 `SessionAdvisors` 并开启窗口压缩，同时检查系统提示词里是否清楚告知模型“当前任务进度别写进长期记忆”；
3. **第 3 步（用 `DreamMode.PROPOSE` 试跑后台做梦）**：接入 `AutoDreamService` + `AutoDreamAdvisor`，先把 `dreamMode` 设为 `PROPOSE`，手动触发一次 `/dream` 或跑满触发轮次，对比 `.dream-proposals/<timestamp>/` 和原目录，确认 Dreamer 不会误删关键业务约束；
4. **第 4 步（切到 `AUTO_APPLY` 并引入持久化会话）**：确认合并质量稳定后，在单用户/单工作区场景切换 `DreamMode.AUTO_APPLY`，配置合理的 `DreamTriggers.hoursAndSessions(24, 10)`，并根据需要把 `InMemorySessionRepository` 换成持久化仓库，补齐长期追踪与监控指标（每次记录 `DreamResult.status()` 与耗时）。

---

## 八、总结

AI Agent 的记忆难点，从来不只是“怎么存下来”，而是**“怎么只存值得留的、怎么在用的时候不塞爆上下文、以及怎么在记错或过时之后自动自我纠偏”**。

`spring-ai-agent-utils`（`0.14.0`）通过 **`AutoMemoryToolsAdvisor` + `AutoDreamAdvisor` / `AutoDreamService`** 提供了一条非常务实的 Java 工程路径：
- **对开发者**：不需要一上来维护向量库和复杂记忆图谱，只用标准 Markdown 文件 + `MEMORY.md` 索引就能获得透明、可读、可审计的跨会话长期记忆；
- **对在线体验**：日常对话只靠 `AutoMemoryTools` 轻量化按需读写，深度查重与跨会话补漏完全交给后台异步 `AutoDreamService`；
- **对系统安全**：通过沙箱路径防穿越、隔离干净的 Dreamer `ChatClient.Builder`、后端绑定 `PRINCIPAL_NAME` 以及可选 `DreamMode.PROPOSE` 人工复核模式，把自主整理的风险关在可控笼子里。

---

## 九、参考资料

1. [spring-ai-community/spring-ai-agent-utils GitHub 官方仓库（v0.14.0）](https://github.com/spring-ai-community/spring-ai-agent-utils)
2. [AutoMemoryTools 官方文档](https://github.com/spring-ai-community/spring-ai-agent-utils/blob/main/docs/tools/AutoMemoryTools.md)
3. [AutoMemoryToolsAdvisor 官方文档](https://github.com/spring-ai-community/spring-ai-agent-utils/blob/main/docs/tools/AutoMemoryToolsAdvisor.md)
4. [AutoDreamService 官方文档](https://github.com/spring-ai-community/spring-ai-agent-utils/blob/main/docs/tools/AutoDreamService.md)
5. [AutoDreamAdvisor 官方文档](https://github.com/spring-ai-community/spring-ai-agent-utils/blob/main/docs/tools/AutoDreamAdvisor.md)
6. [memory-tools-dream-demo 官方示例工程](https://github.com/spring-ai-community/spring-ai-agent-utils/tree/main/examples/memory/memory-tools-dream-demo)
7. [Spring AI 官方文档：Session API（短期会话记忆与压缩）](https://docs.spring.io/spring-ai/reference/api/session.html)
8. [Claude Code — Memory 官方文档（文件式记忆设计灵感来源）](https://code.claude.com/docs/en/memory)
9. [Claude API SDK — Memory Tool 官方规范](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)
10. [本站关联：AI Agent 长期记忆入门：会话结束后，什么值得记住](/articles/ai-agent-long-term-memory-for-java-beginners)
11. [本站关联：Spring AI Agent 交互澄清与运行控制入门：用 AskUserQuestionTool、InterruptAdvisor 与 ToolCallListener 管住正在跑的智能体](/articles/spring-ai-agent-interaction-and-loop-control-for-java-beginners)
