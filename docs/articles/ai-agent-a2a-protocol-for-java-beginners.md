---
title: A2A 协议入门：让你的 Java Agent 和别人的 Agent 说同一种语言
description: 面向 Java 与 Spring Boot 开发者，讲清 A2A（Agent2Agent）协议解决什么问题、Agent Card 与 Task 生命周期等核心概念、与 MCP 的分工，以及 Spring Boot 侧的集成架构与接入边界。
date: 2026-11-04
tags:
  - A2A
  - AI Agent
  - 协议
  - Java
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L1-入门
articleType: guide
---

# A2A 协议入门：让你的 Java Agent 和别人的 Agent 说同一种语言

本站已经用十几篇文章把 Spring AI 的 MCP 生态讲透了：Server 怎么暴露工具、OAuth 2.1 怎么授权、Tasks 怎么管理长任务。但 MCP 解决的是"**Agent 连接工具和资源**"这一件事——如果你的需求是"我的 Java Agent 要把一个子任务**委托给另一家公司的 Agent**，拿回结果"，MCP 帮不上忙。

这正是 A2A（Agent2Agent）协议的位置。它最初由 Google 提出，后捐献给 Linux 基金会（现已纳入 Agentic AI Foundation 治理，技术指导委员会成员包括 AWS、Google、Microsoft、SAP 等），目标是让**不同框架、不同厂商构建的 AI Agent 能互相发现、委托任务、交换结果**。本文以官方文档（规范已演进到 v1.0）为背景，讲清它的核心概念、与 MCP 的分工，以及 Java 团队的接入姿势。

## 一、背景与问题：Agent 互操作为什么是个新问题

假设你的 Spring Boot 应用里有一个差旅 Agent，它需要"联系一个专业的签证咨询 Agent"完成子任务。在 A2A 之前，你有两条路，都不好走：

1. **直接 HTTP 调对方的自定义 API**：每个远端 Agent 的接口风格、鉴权方式、任务状态模型、结果格式都不同——接入 N 个 Agent 就是 N 套定制集成，而且对方改版你就跟着断。
2. **把对方当工具接进 MCP**：方向错了。MCP 的模型是"我调用你的**能力**"，调用应该同步、短时、无状态；而委托一个 Agent 子任务是**长时的、有状态的、可能多轮追问的**——签证 Agent 可能中途反问"出境日期定了吗？"。硬套工具模型，两端都别扭。

A2A 官方文档把这个问题定义为 Agent 互操作性的"公共语言"问题：异构 Agent 之间需要一套统一的**发现、委托、回传**协议，而且交互过程**不需要暴露各自的内部记忆、工具和专有逻辑**（对方是个"黑盒"，这个黑盒属性是协议刻意保护的）。

## 二、核心概念：三角色、一张名片、一个任务状态机

### 1. 三个角色

| 角色 | 是谁 | 职责 |
| :--- | :--- | :--- |
| User | 终端用户（人或自动化服务） | 发起请求 |
| A2A Client（Client Agent） | 你的应用/Agent | 代表用户发现远端 Agent 并委托任务 |
| A2A Server（Remote Agent） | 对方的服务 | 暴露 HTTP 端点，以黑盒方式执行任务 |

### 2. Agent Card：Agent 的"数字名片"

远端 Agent 通过一个 JSON 元数据文档（Agent Card）对外自我介绍，内容覆盖四类信息：身份信息、服务端点 URL、能力声明（capabilities）、认证要求（如通过 HTTP header 传递的 OAuth token 或 API key），以及**技能（skills）清单**——它擅长做什么。

Client Agent 的接入流程从"拉名片"开始：先获取 Agent Card，判断对方的技能是否覆盖自己的子任务需求、认证方式自己能否满足，再决定是否委托。这解决了自建集成里的第一个坑：**能力发现不再靠人肉读文档**。

### 3. Task：有状态的工作单元

A2A 把一次委托建模为 **Task**——有唯一 ID、有明确定义的生命周期状态，支持长时运行和多轮交互。客户端可以查询任务进度、按需补充输入（这就是它和"一次 RPC 调完"的本质区别），相关任务还能通过 contextId 归组，形成连续协作。

### 4. Message、Part 与 Artifact

- **Message**：一轮通信，带角色（`user` 或 `agent`）和唯一 `messageId`；
- **Part**：消息内容的容器，四种类型二选一——`text`（纯文本）、`raw`（内联二进制）、`url`（外部文件引用）、`data`（结构化 JSON）；每个 Part 还可附加 `mediaType`、`filename` 和元数据；
- **Artifact**：Agent 在任务中产出的交付物（文档、图片、结构化数据），有唯一 ID 和可读名称，可增量流式传输。

这套内容模型保证了"委托翻译一份合同并回传 PDF + 结构化摘要"这类**多模态交付**有统一表达。

### 5. 三种交互模式

| 模式 | 机制 | 适合 |
| :--- | :--- | :--- |
| Request/Response | 客户端轮询任务状态 | 短任务、简单集成 |
| Streaming | SSE 长连接实时接收增量结果 | 需要进度可见的中长任务 |
| Push Notification | 服务端回调客户端 webhook | 超长任务、客户端可能离线 |

传输层基于 HTTP(S)，载荷格式为 JSON-RPC 2.0。

### 6. A2A 与 MCP：互补，不是竞争

这是最容易混淆的一点，官方文档明确表态：A2A **不是工具调用协议，也不是 MCP 的替代品**。

| 维度 | MCP | A2A |
| :--- | :--- | :--- |
| 连接的两端 | Agent ↔ 工具/资源 | Agent ↔ Agent |
| 典型问题 | "帮我查这个数据库/调这个 API" | "帮我完成这个子任务" |
| 交互模型 | 偏同步、原子调用 | 长时、有状态、可多轮 |
| 对方是什么 | 定义清晰的能力（工具） | 不透明的执行者（黑盒 Agent） |
| 本站覆盖 | [MCP 入门](/articles/spring-ai-mcp-for-beginners)、[MCP OAuth 授权](/articles/mcp-oauth2-authorization-for-java-beginners) 等 | 本文 |

典型组合：Client Agent 用 **MCP 连数据库和内部系统**，用 **A2A 与外部专业 Agent 协作**。

## 三、适用场景与不适用场景

**适合 A2A：**

- **跨框架/跨厂商协作**：LangGraph 写的调研 Agent、CrewAI 写的写作 Agent、你的 Spring Boot 编排 Agent 互相委托；
- **能力市场与动态发现**：接入时不认识对方，靠 Agent Card 判断能否合作；
- **长时、可中断的委托任务**：深度调研、报告生成、行程规划——需要中间追问和进度可见；
- **需要保护各自内部实现**：对方不愿暴露提示词和工具清单（A2A 的不透明原则正是为此设计）。

**不适合：**

- **同进程内的 Agent 编排**：模块间直接方法调用或 Spring 事件就够了，跨 HTTP 协议是浪费；
- **调用工具和资源**：这是 MCP 的领地，A2A 官方明确不碰；
- **低延迟、强一致的本机协作**：A2A 是网络协议，引入序列化、网络分区和重试语义，紧耦合场景得不偿失；
- **把远端 Agent 当"函数"用**：需要对方暴露确定性内部逻辑的场景，说明你们要的是 SDK 依赖，不是协议协作。

## 四、工程落地：Java 团队的接入姿势

A2A 官方 SDK 覆盖 Python、JavaScript、**Java（a2a-java）**、C#/.NET、Go、Rust 六种语言，均为独立维护的官方仓库。规范已到 v1.0——**需要如实说明：v1.0 刚定稿，SDK API 与协议细节仍在演进，本文给出的集成架构是稳定的，具体 API 以 a2a-java 官方仓库文档为准**。

### 1. 暴露一个 A2A Server：Spring Boot 侧的职责骨架

把自己的 Agent 的某项能力以 A2A 标准暴露出去，核心是四件事：发布 Agent Card、实现任务状态机、支持 JSON-RPC 端点、按需提供流式/回调。Spring Boot 侧的架构骨架：

```java
/**
 * 差旅 A2A 端点：把本应用的签证咨询能力以 A2A 协议暴露给外部 Client Agent。
 * 职责边界：协议层只做"协议语义 ↔ 内部服务调用"的翻译，
 * 业务逻辑全部留在内部服务中，避免协议实现与业务耦合。
 */
@RestController
public class TravelA2aEndpoint {

    private final VisaConsultationService visaConsultationService;
    private final A2aTaskManager taskManager;   // 任务状态机：持久化 Task 状态与 Artifact

    public TravelA2aEndpoint(VisaConsultationService visaConsultationService,
            A2aTaskManager taskManager) {
        this.visaConsultationService = visaConsultationService;
        this.taskManager = taskManager;
    }

    /**
     * MAIN：发布 Agent Card。
     * 关键业务约束：skills 描述必须与实际能力一致——夸大技能会让远端 Agent
     * 做出错误委托，双方的应用都会出问题；认证要求必须如实声明。
     */
    @GetMapping("/.well-known/agent-card.json")
    public Map<String, Object> agentCard() {
        return Map.of(
                "name", "visa-consultation-agent",
                "description", "签证材料清单与办理流程咨询",
                "url", "https://travel.example.com/a2a",
                "capabilities", Map.of("streaming", true),
                "skills", List.of(Map.of(
                        "id", "visa-material-checklist",
                        "description", "根据目的地与出行时间生成签证材料清单")));
        // 字段以官方 Agent Card 规范为准，此处为职责示意
    }

    /**
     * MAIN：处理任务消息（JSON-RPC 2.0 载荷，具体方法名以协议定义为准）。
     * 业务约束：远端消息属于不可信输入，透传给内部服务前先过校验；
     * 长任务立即返回任务 ID，进度通过 SSE 或 Push Notification 通知，
     * 不要在 HTTP 请求线程里同步跑完整个委托任务。
     */
    @PostMapping("/a2a")
    public Map<String, Object> onMessage(@RequestBody JsonRpcRequest request) {
        // 1. 解析消息与 Part（text/data 等），校验后交内部服务
        // 2. 创建 Task，注册到 taskManager
        // 3. 异步执行签证咨询流程，产出 Artifact（结构化清单）
        return taskManager.accept(request);
    }
}
```

### 2. 作为 Client Agent：发现与委托

接入远端 Agent 的最小闭环是三步：拉 Agent Card → 校验技能与认证要求 → 发起委托任务。Java 侧可以直接使用 a2a-java SDK；如果暂不引入依赖，用 `RestClient` 构造 JSON-RPC 请求也可以跑通（载荷格式为 JSON-RPC 2.0，具体方法名以官方 Protocol Definition 为准）：

```java
/**
 * 远端 Agent 委托客户端：发现 + 委托的最小流程示意。
 * 生产实现优先使用官方 a2a-java SDK，本文展示职责边界。
 */
@Component
public class RemoteAgentClient {

    private final RestClient restClient = RestClient.create();

    /**
     * MAIN：发现远端 Agent 的能力。
     * 业务约束：拉到的 Agent Card 必须校验认证要求——
     * 对方要求 OAuth 而你只有静态 API key 时，应在接入评审阶段就失败，不要带病上线。
     */
    public JsonNode discoverAgent(String cardUrl) {
        return restClient.get().uri(cardUrl).retrieve().body(JsonNode.class);
    }
}
```

注意安全边界：`cardUrl` 来自配置或受控注册表，**不要**接受运行时外部输入的任意 URL 直接拉取（服务端请求伪造风险）；指向的必须是 https 且完成接入评审的地址。

### 3. 交互模式选型

差旅委托这类"分钟级、可能追问"的任务，建议 Streaming（SSE）为主：进度可见、连接语义简单。Push Notification 留给"小时级 + 客户端可能重启"的场景，但要配套 webhook 验签与幂等消费——这块的工程细节与本站[《OpenAI Webhook + Spring Boot 入门》](/articles/openai-webhooks-spring-boot-for-beginners)完全同构，可直接复用。

## 五、常见坑

1. **把 A2A 当 MCP 用**。想调对方的"查询订单工具"应该走 MCP；发现自己在定义细粒度的函数式调用，说明用错了协议——A2A 的委托对象是"完成一个目标"，不是"执行一个函数"。
2. **Agent Card 夸大其词**。技能描述与实际能力不符，远端 Agent 的规划就会基于错误前提，两边应用一起出问题。技能清单要当对外契约来维护，改能力先改卡片。
3. **长任务同步阻塞**。在 HTTP 请求线程里同步等远端任务完成，网关超时一来整条链路假死。委托即返回任务 ID，进度走 SSE 或 webhook。
4. **把内部上下文塞进消息**。A2A 的黑盒保护是双向的：不要为了让对方"更好办任务"把用户隐私、内部系统 prompt 或商业数据发过去。消息只带任务必需的最小信息（参考[《敏感数据最小化入门》](/articles/spring-ai-sensitive-data-minimization-for-beginners)）。
5. **跨组织委托不留审计**。谁在什么时候委托了什么任务、拿到了什么结果，必须有完整审计记录——多 Agent 链路的追责场景比单 Agent 复杂得多（审计设计见[《AI Agent 审计日志入门》](/articles/ai-agent-audit-trail-for-java-beginners)）。
6. **多远端结果没人仲裁**。委托多个 Agent 返回互相矛盾的结论时，必须有仲裁策略而不是"都展示给用户"。仲裁模式与[《多 Agent 结果仲裁入门》](/articles/ai-agent-multi-agent-result-arbitration-for-java-beginners)一致。
7. **忽视规范版本演进**。v1.0 时代 SDK 和协议细节仍在活跃演进，锁死某个 SDK 快照版本、升级前在测试环境跑协议兼容性回归，是必要的防御。

## 六、实践建议

- **先发现、后委托、再信任**：接入任何远端 Agent 前走完"拉卡片 → 评技能 → 评认证 → 小流量试运行"四步，把远端 Agent 当外部供应商管理。
- **从单任务委托起步**：先跑通"一个任务、一次交付"的最小闭环，再上多轮交互和 contextId 归组。
- **协议层薄、业务层厚**：A2A 端点只做协议翻译，业务逻辑全部留在内部服务——协议升级时只改一层。
- **给远端 Agent 建立质量档案**：委托成功率、平均耗时、结果可用率按远端 Agent 分别统计，作为路由和续约依据（参考[《AI Agent SLO 与错误预算入门》](/articles/ai-agent-slo-error-budget-for-java-beginners)的度量思路）。
- **与 MCP 规划分工边界**：盘点自己的集成需求，工具/资源类走 MCP，Agent 协作类走 A2A，不要两套协议重复建设同一个对接点。

## 七、小结

- A2A 解决的是 **Agent 与 Agent 之间的发现、委托与回传**，与 MCP（Agent ↔ 工具/资源）互补而非竞争——官方明确声明它不是工具调用协议。
- 四个核心构件：**Agent Card**（数字名片，能力与认证的发现入口）、**Task**（有状态、可多轮的工作单元）、**Message/Part**（四种内容类型的通信载体）、**Artifact**（可流式的交付物）。
- 三种交互模式按任务时长选型：轮询、SSE 流式、Push Notification（webhook），传输层为 HTTP(S) + JSON-RPC 2.0。
- Java 团队有官方 a2a-java SDK；落地时协议层保持轻薄、长任务异步化、消息最小化、跨组织全程审计。
- 协议生态（v1.0）仍在快速演进，接入时锁定可升级的架构位置，比追平每个细节更重要。

## 参考资料

- [A2A 协议官方文档（核心概念与任务生命周期）](https://a2a-protocol.org/latest/)
- [A2A 规范 v1.0 新特性](https://a2a-protocol.org/latest/whats-new-v1/)
- [a2a-java：官方 Java SDK（Linux 基金会 / Agentic AI Foundation）](https://github.com/a2aproject/a2a-java)
- [MCP 官方规范（对比参考）](https://modelcontextprotocol.io/specification/2025-06-18/basic)
- 本站关联文章：[Spring AI MCP 入门](/articles/spring-ai-mcp-for-beginners)、[MCP OAuth 2.1 授权入门](/articles/mcp-oauth2-authorization-for-java-beginners)、[多 Agent 结果仲裁入门](/articles/ai-agent-multi-agent-result-arbitration-for-java-beginners)、[OpenAI Webhook + Spring Boot 入门](/articles/openai-webhooks-spring-boot-for-beginners)

> 说明：文中 Agent Card 字段与 JSON-RPC 方法名为职责示意，具体定义以 A2A 官方规范（v1.0）与 a2a-java SDK 文档为准；协议处于活跃演进期，接入前请核对所用 SDK 版本对应的规范文本。
