---
title: Spring AI MCP Resources 入门：把业务资料交给模型，而不是做成可执行工具
description: 面向 Java 开发者讲清 MCP Resources、Tools 与 Prompts 的边界，并给出 Spring Boot 服务端的工程落地方案。
date: 2026-08-20
tags:
  - Spring AI
  - MCP
  - Java
  - Spring Boot
  - 上下文工程
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L2-实战
articleType: practice
---

# Spring AI MCP Resources 入门：把业务资料交给模型，而不是做成可执行工具

接入 MCP 时，很多 Java 开发者的第一反应是“把现有 Service 方法全部注册成 Tool”。这种做法能跑通演示，却容易混淆两件事：**读取上下文**与**执行动作**。

查看订单说明、读取接口规范、取得某个项目的只读配置，本质上是在获取资料；创建订单、修改配置、发送通知才是动作。MCP 为前者定义了 Resources，为后者定义了 Tools。选对原语，客户端才能正确展示能力、控制授权范围，并让用户知道模型是在“读资料”还是“做操作”。

本文面向有 Spring Boot 基础、刚接触 MCP 的读者，解释 Resource 的协议模型、适用边界以及在 Spring AI MCP Server 中的工程落地方式。

## 一、背景：为什么不能把所有能力都做成 Tool

Tool 通常由模型决定何时调用，调用参数也可能由模型生成。如果一个只读资料入口被包装成 Tool，会产生几个问题：

1. 客户端难以把它作为可浏览、可选择的上下文展示给用户。
2. 工具列表被大量“查询型动作”占满，增加模型选错工具的概率和提示词长度。
3. 权限审计只能看到“调用了查询工具”，难以表达用户显式选择了哪份资源。
4. 团队容易继续向查询接口中加入写操作，最终模糊副作用边界。

Resource 的定位更接近“可寻址的上下文”。服务端使用 URI 标识资料，客户端可以列出资源、读取指定资源，也可以通过 URI Template 表达参数化资源。

一个简单判断是：如果能力的结果可以被描述为“读取某份资料”，优先考虑 Resource；如果结果是“让外部世界发生变化”或“执行一次计算”，优先考虑 Tool。

## 二、核心概念：Resource 不是文件下载接口

Resource 可以来自文件，但并不等于文件。它也可以映射数据库只读视图、知识库条目、运行手册或接口契约。

MCP Resource 主要包含以下概念：

| 概念 | 作用 | 示例 |
| --- | --- | --- |
| Resource URI | 稳定标识一份资源 | `kb://runbooks/payment-timeout` |
| Resource metadata | 描述名称、说明、MIME 类型等信息 | `text/markdown` |
| Resource contents | 客户端读取后获得的文本或二进制内容 | Markdown 运行手册 |
| URI Template | 描述一组参数化资源 | `kb://projects/{projectId}/rules` |
| List changed notification | 告知客户端资源列表发生变化 | 新增或下架文档 |

URI 是业务标识，不要求能被浏览器直接访问。`kb://`、`policy://` 这类自定义 scheme 能清楚表达资源所属领域，但服务端仍需自己完成解析、授权和内容读取。

Resource 内容可以是文本或二进制数据。面向大模型的资料通常优先返回带明确 MIME 类型的 UTF-8 文本，例如 `text/markdown` 或 `application/json`。二进制内容是否能被具体客户端和模型有效使用，取决于客户端能力，不能只因为协议允许就假设所有组合都支持。

## 三、Resources、Tools 与 Prompts 怎么选

| 需求 | 推荐原语 | 原因 |
| --- | --- | --- |
| 读取项目编码规范 | Resource | 稳定、只读、适合作为上下文 |
| 按订单号查询实时状态 | Tool | 需要模型提供参数并执行动态查询 |
| 取消订单 | Tool | 有明确业务副作用 |
| 提供“代码审查”对话模板 | Prompt | 复用预设消息与参数 |
| 浏览可用运行手册 | Resource | 客户端可列举并由用户选择 |
| 执行一次复杂报表计算 | Tool | 计算过程而非稳定资料 |

边界不是由 HTTP 方法决定的。一个后端 `GET /orders/{id}` 仍可能包含实时权限检查、计费或高成本查询，更适合 Tool；一个从数据库读取并版本化发布的制度条目，则很适合 Resource。

## 四、适用场景与不适用场景

### 适用场景

- 企业编码规范、值班手册、接口契约等只读资料。
- 可以用稳定 URI 定位，并且需要客户端浏览或选择的上下文。
- 已按租户、项目或版本发布的知识条目。
- 需要明确记录“本次会话读取过哪些资料”的审计场景。

### 不适用场景

- 创建、修改、审批、付款等具有副作用的操作。
- 每次读取都需要复杂计算，且结果没有稳定资源语义的任务。
- 需要向量召回大量片段的开放式问答。Resource 可以暴露知识条目，但不会自动完成 RAG 的切分、检索和重排。
- 需要由模型自由组合参数执行查询的能力。此时 Tool 的输入 Schema 更合适。

## 五、先设计资源目录，再写 Spring AI 配置

不要从 Controller 方法倒推 Resource。先建立资源目录，明确每类资源的 URI、权限、版本和内容类型：

| 资源类型 | URI 设计 | 权限来源 | 更新方式 |
| --- | --- | --- | --- |
| 公共编码规范 | `guide://java/style` | 登录用户可读 | 发布新版本 |
| 项目规则 | `project://{projectId}/rules` | 项目成员关系 | 项目管理员发布 |
| 运行手册 | `runbook://{serviceName}/{incidentCode}` | 运维角色 | 审批后发布 |

URI 中不要放访问令牌、手机号等敏感信息。URI 可能进入日志、会话记录和客户端缓存，它应当是可审计的资源标识，而不是凭据载体。

对于参数化资源，服务端必须从当前 MCP 会话的可信身份确定访问范围。不能因为客户端传入了 `projectId`，就认为调用者拥有该项目权限。

## 六、Spring Boot 服务端的分层实现

Spring AI 提供 MCP Server Boot Starter 以及同步、异步服务端能力。具体注册 API 会随 Spring AI 与 MCP Java SDK 版本演进，因此项目应以当前依赖版本的官方文档为准。业务层可以先保持与协议适配器解耦：

```java
/**
 * MCP 项目规则资源服务。
 *
 * <p>负责校验项目读取权限，并返回已经发布的规则正文。</p>
 */
@Service
public class ProjectRuleResourceService {

    private final ProjectMemberService projectMemberService;
    private final ProjectRuleRepository projectRuleRepository;

    /**
     * 读取指定项目当前生效的规则。
     *
     * @param userId 当前 MCP 会话对应的可信用户标识
     * @param projectId 项目标识
     * @return 当前已发布的项目规则
     */
    public ProjectRuleContent readPublishedRule(Long userId, Long projectId) {
        // MAIN 权限判断必须基于服务端认证身份，不能信任模型或 URI 参数自报的用户标识。
        projectMemberService.checkReadable(userId, projectId);

        ProjectRule projectRule = projectRuleRepository.getPublishedByProjectId(projectId);
        return new ProjectRuleContent(
                "project://" + projectId + "/rules",
                "text/markdown",
                projectRule.getContent(),
                projectRule.getVersion());
    }
}
```

```java
/** MCP 资源内容，供协议适配层转换为当前 SDK 的 ResourceContents 对象。 */
public record ProjectRuleContent(
        String uri,
        String mimeType,
        String text,
        String version) {
}
```

协议适配层只做三件事：解析 URI、从认证上下文取得 `userId`、把业务对象转换成当前 MCP Java SDK 的资源内容对象。注册方式应以项目当前 Spring AI 与 MCP Java SDK 版本的官方 API 为准，不要复制其他版本的类名。

依赖与基础配置同样应锁定版本。下面只展示配置意图，实际 starter artifact 和属性名称必须按项目使用的 Spring AI 版本核对：

```yaml
spring:
  ai:
    mcp:
      server:
        name: llcoding-knowledge-server
        version: 1.0.0
```

版本号不仅用于展示。客户端兼容性测试、资源目录变更和问题排查都需要知道服务端实际发布版本。

## 七、一次完整读取链路

资源读取不应直接等同于“拼进 Prompt”。推荐链路如下：

1. 客户端发现服务端支持 Resources 能力。
2. 客户端列出资源，或根据 URI Template 构造目标 URI。
3. 用户或客户端选择需要的资源。
4. 服务端根据会话身份执行权限检查。
5. 服务端返回内容与正确的 MIME 类型。
6. 客户端决定是否、以及如何把内容放入模型上下文。
7. 应用记录资源 URI、版本和读取结果，不记录不必要的敏感正文。

这里有一个重要边界：MCP 服务端负责提供资源，客户端负责上下文装配。服务端不能假设返回内容一定会被模型完整读取，也不能假设客户端会永久缓存。

## 八、资源更新与缓存怎么处理

稳定 URI 不等于内容永不变化。工程上常见两种策略：

- **稳定 URI + 版本元数据**：`project://42/rules` 始终指向当前发布版本，适合日常使用。
- **版本化 URI**：`project://42/rules/v7` 指向不可变内容，适合审计和回放。

高要求场景可以同时提供两者：稳定 URI 用于发现最新规则，版本化 URI 用于固定一次 Agent 运行所使用的事实。

MCP 规范提供资源列表变化通知等能力，但具体客户端是否订阅、何时刷新缓存需要单独验证。服务端不能把通知当作强一致机制。涉及权限撤销或规则下架时，每次读取仍应重新检查权限与发布状态，不能依赖客户端“应该已经收到通知”。

## 九、安全边界

### 1. 列表可见不等于内容可读

资源列表本身也可能泄露项目名称、事故编号或内部系统结构。服务端应对“列出”和“读取”都执行授权，而不是只保护正文。

### 2. Resource 内容仍是不可信输入

数据库或文档中的文本可能包含提示注入，例如要求模型忽略原有指令。客户端在装配上下文时仍需标记来源、限制范围，并避免让资源文本获得系统指令级别的权力。

### 3. 不要在 URI 中携带凭据

带签名 URL 的 Web 下载模式不应机械搬到 MCP URI。MCP 会话已经有认证上下文时，应使用服务端授权；短期访问令牌若进入 URI，容易通过日志和轨迹扩散。

### 4. 控制内容大小

协议能返回大文本，不代表应把整份仓库或数据库导出交给模型。服务端应按业务资源边界拆分内容，并设置可观测的大小限制。超限应明确失败或引导选择更细粒度资源，不要静默截断关键规则。

## 十、常见坑

### 1. 把 Resource 当作自动 RAG

Resources 提供发现和读取机制，不负责相似度搜索、重排、引用校验和拒答。需要问答检索时，仍要设计完整 RAG 链路。

### 2. 为每一行数据库记录暴露资源

资源目录过大时，列举成本、客户端展示和授权都会失控。应暴露有业务语义的已发布视图，而不是把数据库表原样映射成协议接口。

### 3. 只在 URI 解析时做格式校验

URI 合法只说明格式正确，不代表资源存在或用户有权读取。解析、存在性检查、授权和发布状态是不同步骤。

### 4. 认为只读就没有风险

只读接口仍可能泄露敏感数据、触发昂贵查询或放大提示注入。只读减少副作用，不等于无需安全治理。

### 5. 直接复制其他版本的 Spring AI 示例

Spring AI MCP 支持持续演进，starter 名称、注解和注册方式可能变化。应使用 BOM 锁定版本，并以该版本参考文档和 API 为准完成编译验证。

## 十一、实践建议

1. 先用三到五类稳定、只读、可授权的资料验证 Resource 目录，不要一次暴露全部知识库。
2. 为每类资源定义 URI 规则、MIME 类型、最大大小、权限来源和版本策略。
3. 将认证身份绑定在 MCP 会话上，资源参数只用于定位对象，不用于证明权限。
4. 对资源列表、读取、拒绝和内容大小建立指标，并记录 URI 与版本用于审计。
5. 对客户端做真实兼容性测试，确认资源发现、模板、通知和二进制内容的支持程度。
6. 用不可变版本化 URI 支撑关键任务回放，避免“同一个 URI 的内容已经变化”导致无法复现。

## 总结

MCP Resources 解决的是“如何把可寻址的只读资料交给客户端”，Tools 解决的是“如何让模型执行动作”。两者都能给模型提供信息，但授权方式、用户感知和工程风险不同。

在 Spring Boot 项目中，先设计资源目录与权限边界，再让业务服务返回稳定的资源内容，最后由 Spring AI MCP 适配层完成协议注册。不要把 Resource 当作自动 RAG，也不要因为能力只读就忽略提示注入、数据泄露、内容大小和缓存一致性。

把资料与动作分开，MCP 服务端的能力目录会更清晰，客户端也更容易做出正确、安全的上下文选择。

## 参考资料

- [Spring AI：MCP Server Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-server-boot-starter-docs.html)
- [Model Context Protocol：Resources](https://modelcontextprotocol.io/specification/2025-06-18/server/resources)
- [Model Context Protocol：Architecture](https://modelcontextprotocol.io/docs/learn/architecture)
- [Model Context Protocol：Security Best Practices](https://modelcontextprotocol.io/specification/2025-06-18/basic/security_best_practices)
