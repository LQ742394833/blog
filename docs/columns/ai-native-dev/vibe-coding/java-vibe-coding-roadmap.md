---
title: Java 工程师 Vibe Coding 路线
description: 面向 Java 工程师的 Vibe Coding 学习路线，从理念、工具、Prompt 工作流到 MCP 和 Coding Agent。
date: 2026-05-21
tags:
  - Vibe Coding
  - Java
  - AI 编程
category: AI 原生开发效率专栏/Vibe Coding 入门
---

# Java 工程师 Vibe Coding 路线

这条路线面向已经具备 Java / Spring Boot 基础的开发者。目标不是让你放弃工程能力，而是把工程经验变成 AI 协作时的判断力和约束力。

## 阶段 1：AI 辅助编程认知

你需要先完成一个理念转变：

```text
过去：我写代码，AI 帮我补全
现在：我描述目标、边界和验收标准，AI 生成方案和代码，我负责审查和决策
```

必须掌握的知识点：

- Vibe Coding 是什么。
- AI 编码适合做什么，不适合做什么。
- 什么是上下文质量。
- 为什么复杂任务要拆小。
- 为什么 AI 生成代码必须跑测试和人工 Review。

建议文章选题：

- Vibe Coding 是什么：Java 工程师为什么要学。
- AI 写代码不是替代工程师，而是放大工程能力。
- Vibe Coding 的风险：幻觉、过度生成、上下文误解。

## 阶段 2：AI 编程工具入门

工具重点不在“哪个最强”，而在你能不能让工具读懂项目上下文。

需要体验：

- Cursor / Windsurf。
- VS Code AI 插件。
- IntelliJ IDEA AI 插件。
- Chat、Inline Edit、代码补全、项目级上下文。

Java 项目里要重点准备：

- `README.md`
- 接口文档
- 数据库表结构
- 技术设计文档
- 关键包结构说明
- 测试命令和启动命令

建议文章选题：

- Cursor 入门：用自然语言修改一个 Java 项目。
- IntelliJ IDEA 用户如何接入 AI 编程插件。
- 如何给 AI 提供高质量项目上下文。

## 阶段 3：Prompt 驱动开发工作流

推荐工作流：

```text
描述目标
  -> 明确输入输出
  -> 约束技术栈
  -> 让 AI 先给方案
  -> 分模块生成代码
  -> 人工审查
  -> 运行测试
  -> 迭代修复
```

一个适合 Java 后端的任务描述模板：

```text
目标：实现一个订单查询接口。
技术栈：Spring Boot 3、Java 17、MyBatis-Plus。
输入：orderNo。
输出：订单状态、金额、创建时间。
约束：
- Controller 只负责参数接收和响应。
- Service 负责业务逻辑。
- 找不到订单返回业务异常。
- 补充单元测试。
- 不修改已有公共接口。
验收：
- mvn test 通过。
- curl 示例能返回正确 JSON。
```

建议文章选题：

- 写给 AI 的需求文档模板。
- 如何让 AI 按步骤完成一个 Spring Boot 接口。
- AI 生成代码后，Java 工程师应该检查什么。

## 阶段 4：AI 辅助工程实践

适合用 AI 提效的工作：

- 生成 Controller / Service / Repository。
- 生成 DTO、Mapper、SQL。
- 给旧代码补单元测试。
- 解释历史代码。
- 修复 Bug。
- 重构重复逻辑。
- 生成接口文档。
- 辅助写 README 和部署说明。

人工必须重点审查：

- 事务边界。
- 权限校验。
- 空值处理。
- 并发和幂等。
- SQL 安全。
- 日志是否泄露敏感信息。
- 测试是否真的覆盖关键路径。

建议文章选题：

- 用 AI 快速生成 Spring Boot CRUD 模块。
- 用 AI 给旧代码补单元测试。
- 用 AI 做 Code Review：该看哪些风险点。
- 用 AI 重构 Java 代码的正确姿势。

## 阶段 5：MCP 与外部工具连接

MCP 的价值是让 AI 不只“聊天”，还能连接工具和数据源。

需要理解：

- MCP Client / Server。
- 文件系统、GitHub、数据库、浏览器、API 工具。
- AI 如何通过 MCP 获取上下文。
- AI 如何通过 MCP 执行动作。
- 工具权限和安全边界。

建议文章选题：

- MCP 入门：AI 工具为什么需要连接外部系统。
- 用 MCP 让 AI 读取 GitHub Issue。
- MCP 安全：为什么不能随便暴露数据库和 shell。

## 阶段 6：Coding Agent 进阶

Coding Agent 比普通对话多了持续执行能力：

```text
理解任务 -> 制定计划 -> 修改代码 -> 运行测试 -> 读取错误 -> 修复 -> 再验证
```

需要掌握：

- Agent 与普通 Chat 的区别。
- 任务拆解。
- 自动执行。
- 自动测试。
- 自动修复。
- Agent Code Review。
- 多 Agent 协作。
- 长任务上下文管理。

建议文章选题：

- Coding Agent 是什么：从 AI 助手到 AI 执行者。
- 如何让 AI Agent 完成一个小功能。
- 多 Agent 协作：实现、测试、Review 如何分工。

## 小结

Vibe Coding 的核心竞争力不是“会说一句话让 AI 写代码”，而是你能提供清晰上下文、拆分任务、识别错误、控制风险并完成工程验收。
