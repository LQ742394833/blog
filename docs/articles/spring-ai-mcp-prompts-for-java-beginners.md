---
title: Spring AI MCP Prompts 入门：把可复用提示模板交给客户端管理
description: 面向 Java 开发者讲清 MCP Prompts、Resources 与 Tools 的边界，并用 Spring Boot 设计可授权、可版本化的提示模板目录。
date: 2026-08-21
tags:
  - Spring AI
  - MCP
  - Prompt 工程
  - Java
  - Spring Boot
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L2-实战
articleType: practice
---

# Spring AI MCP Prompts 入门：把可复用提示模板交给客户端管理

很多团队把提示词硬编码在 Java 字符串里，结果是同一套“代码审查”“故障分析”模板散落在多个服务中，客户端无法发现，也无法让用户选择。MCP 的 **Prompts** 原语解决的是“发现并获取一组可复用消息模板”，而不是让模型直接执行动作。

本文面向有 Spring Boot 基础、刚接触 MCP 的读者，解释 Prompts 的协议模型、参数化方式、与 Resources/Tools 的边界，以及如何在 Spring AI 项目中落地版本、权限和安全治理。

## 一、背景：提示词为什么也需要协议化

提示词通常被当作实现细节，但在企业应用中它往往是可运营资产：

- 同一个业务场景需要在 IDE、客服工作台和自动化任务中复用。
- 模板需要参数，例如语言、项目名、日志片段或审查范围。
- 产品希望让用户先选择“代码审查”或“故障复盘”，再开始会话。
- 模板升级后，需要知道某次运行使用的是哪个版本。

把这些文本复制到每个客户端会造成漂移。MCP Prompts 让服务端发布一个可发现的提示目录，客户端负责展示和发起获取，模型调用仍由客户端的会话策略决定。

## 二、核心概念：Prompt 是消息模板，不是模型调用

MCP Prompt 通常包含名称、描述、参数定义，以及获取后返回的一组消息。消息可以带文本，也可以引用资源。可以把它理解成“有名字、有输入参数的对话脚本”。

| MCP 原语 | 主要职责 | 谁决定何时使用 |
| --- | --- | --- |
| Prompts | 提供可复用的用户/系统消息模板 | 用户或客户端 |
| Resources | 提供可寻址的只读资料 | 用户或客户端 |
| Tools | 执行查询、写入或计算动作 | 模型通过客户端 |

例如，“审查这段 Java 代码”的模板适合 Prompt；“读取某项目编码规范”适合 Resource；“查询构建流水线状态”适合 Tool。一个 Prompt 可以引用 Resource，但不会因此自动获得 Resource 的权限，也不会自动调用 Tool。

## 三、适用场景与不适用场景

### 适用场景

- 代码审查、故障复盘、需求澄清等稳定的对话入口。
- 需要由用户选择模板，再填写少量参数的工作台。
- 多个客户端共享同一套提示模板，并需要统一版本与说明。
- 需要审计“用户选择了哪个模板、传入了哪些非敏感参数”的场景。

### 不适用场景

- 需要改变订单、权限或配置的动作；这应由 Tool 承担并执行授权。
- 大量动态知识内容；不要把整份知识库塞进 Prompt，应使用 Resource 或 RAG。
- 需要根据实时业务状态自动决定下一步的流程编排；Prompt 只能提供消息，不替代状态机和业务规则。
- 包含密码、访问令牌或完整个人资料的模板参数。敏感值应通过受控的业务上下文传递。

## 四、先设计提示目录，再接入 Spring AI

建议为每个 Prompt 建立目录记录，至少包含：稳定名称、用途说明、参数、版本、可用客户端和权限来源。

| 字段 | 示例 | 设计要点 |
| --- | --- | --- |
| 名称 | `review-java-change` | 使用稳定英文标识，避免把版本写进名称 |
| 参数 | `language`、`diff` | 只收业务必需输入，并限制长度 |
| 返回消息 | system + user | 明确每条消息的角色和来源 |
| 版本 | `v3` | 模板内容不可变，升级发布新版本 |
| 权限 | 项目成员 | 列出和获取都要授权 |

名称是客户端发现能力的契约，不应随着文案微调频繁改名。若必须保持历史行为，可让旧名称继续指向旧版本，并在目录描述中标记弃用时间。

## 五、Spring Boot 工程落地示例

Spring AI 的 MCP 模块持续演进，具体 starter 名称和注册 API 应以项目锁定的 Spring AI 版本文档为准。下面展示与版本无关的业务服务形状：协议适配层负责把模板注册为 MCP Prompt，业务层负责版本和权限。

```java
/**
 * 提示模板服务：返回经过授权和版本控制的 MCP Prompt 消息。
 */
@Service
public class PromptCatalogService {

    /**
     * 获取 Java 变更审查模板。
     *
     * @param projectId 当前项目标识
     * @param language 代码语言参数
     * @param diff 待审查的变更文本
     * @param operatorId 当前登录主体，由会话上下文提供
     * @return 供 MCP 适配层转换的消息列表
     */
    public List<PromptMessage> getReviewPrompt(
            String projectId, String language, String diff, String operatorId) {
        projectAuthorizationService.checkMember(operatorId, projectId);
        if (diff.length() > 20_000) {
            throw new IllegalArgumentException("变更内容超过提示模板允许的长度");
        }
        return List.of(
                PromptMessage.system("你是一名严格但务实的代码审查助手。只指出可验证的问题，并给出文件和行号。"),
                PromptMessage.user("请使用" + language + "审查以下变更，项目编号为" + projectId + "：\n\n" + diff));
    }
}
```

示例中的 `PromptMessage` 和注册方法是业务示意，不能直接当作某个 Spring AI 版本的可编译 API。实际接入时应锁定 Spring AI BOM，阅读该版本 MCP Server 文档，再将服务方法映射到 Prompts 能力。这样可以避免复制旧版本示例导致编译失败。

## 六、参数、权限与身份边界

Prompt 参数来自客户端，不能当作可信身份：

1. `operatorId`、租户和项目成员关系应从已认证的 MCP 会话或 Spring Security 上下文取得。
2. 客户端传入的 `projectId` 只用于定位资源，服务端仍需执行成员校验。
3. 列出 Prompt 和获取 Prompt 都要授权。模板描述本身可能泄露内部流程名称。
4. 对 `diff`、日志片段等自由文本设置长度、字符集和敏感信息规则，拒绝超限而不是静默截断。

如果 Prompt 中需要引用 Resource，服务端应返回受控的资源标识，由客户端按自己的授权流程读取；不要在模板中嵌入长期有效的下载令牌。

## 七、版本治理与灰度发布

Prompt 内容变化会改变模型行为，应像代码一样发布：

- 为模板保存不可变版本和变更说明。
- 在线请求记录模板名称、版本、参数摘要和结果评价，不记录完整敏感正文。
- 先在内部客户端或固定用户分组灰度，再扩大范围。
- 保留上一版本，出现回归时切回稳定版本。
- 对关键模板建立离线样例集，检查指令遵循、格式、拒答和敏感信息泄露。

MCP 只定义发现和获取协议，不替你完成灰度、评测或回滚。发布平台、数据库表和指标体系属于应用层工程设计。

## 八、常见坑

### 1. 把 Prompt 当作系统权限

“你是管理员”只是文本，不会授予数据库权限。真正的权限必须在业务服务和 Tool 执行层校验。

### 2. 把 Resource 内容直接拼进系统消息

Resource 仍是不可信输入。应标记来源、限制范围，并把业务资料放在明确的数据区，而不是赋予其系统指令地位。

### 3. 用一个 Prompt 覆盖所有客户端

不同客户端对参数表单、消息角色和资源引用的支持可能不同。应做真实互操作测试，不能仅凭协议字段推断界面行为。

### 4. 模板参数无限制

超长参数会增加延迟和成本，也可能放大提示注入。参数应按数据库字段、模型上下文和业务风险设置上限。

### 5. 认为 MCP 会自动调用模型

Prompts 返回消息模板，模型选择、调用和最终发送由客户端负责。服务端不能假设客户端一定使用某个模型或完整保留消息顺序。

## 九、实践建议

1. 从两个只读场景开始，例如代码审查和故障复盘，验证发现、参数填写和授权链路。
2. 为每个模板定义稳定名称、不可变版本、参数上限和弃用时间。
3. 在 MCP 会话上绑定可信身份，所有项目参数再次走业务授权。
4. 记录模板版本和参数摘要，结合离线样例集做回归评测。
5. 将高风险动作留在 Tool 中，并在 Tool 层执行审批、幂等和审计。
6. 对不同客户端做兼容性矩阵，确认参数、资源引用和错误响应的实际表现。

## 总结

MCP Prompts 解决的是“让客户端发现并获取可复用的消息模板”，不是权限系统、工作流引擎或模型调用 API。Resources 更适合可寻址资料，Tools 更适合执行动作，Prompts 则适合用户选择后启动一段结构化对话。

在 Spring Boot 项目中，先建立带权限和版本的提示目录，再通过当前 Spring AI 版本的 MCP 适配层注册。把身份校验、参数限制、版本发布和评测放在应用层，才能让提示词从散落字符串变成可维护的工程资产。

## 参考资料

- [Model Context Protocol：Prompts](https://modelcontextprotocol.io/specification/2025-06-18/server/prompts)
- [Model Context Protocol：Architecture](https://modelcontextprotocol.io/docs/learn/architecture)
- [Model Context Protocol：Security Best Practices](https://modelcontextprotocol.io/specification/2025-06-18/basic/security_best_practices)
- [Spring AI：MCP Server Boot Starter](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-server-boot-starter-docs.html)
- [Spring AI：MCP 安全说明](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-overview.html)
