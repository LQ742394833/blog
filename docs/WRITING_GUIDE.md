---
title: 内容分级与写作规范
description: LLCoding 博客文章的 7 大主题域、3 级深度梯度（L1/L2/L3）、4 类文体规范与自动化发布流程。
date: 2026-12-30
tags:
  - 写作规范
  - 内容治理
category: 站点规范
---

# 内容分级与写作规范

为避免技术文章长期停留在“全员入门八股”或“分类模糊平铺”，所有新增到 `docs/articles/` 的文章（包括人工撰写与定时任务自动生成）统一遵循本规范。

---

## 一、7 大主题域（`domain` & `category`）

每篇文章必须归入且仅归入以下 7 个一级主题域之一：

| `domain`（必填） | `category`（必填，中文全称） | 覆盖范围 | 自动同步专栏 |
| --- | --- | --- | --- |
| `spring-ai-core` | `Spring AI 核心与模型集成` | ChatClient、Advisor、结构化输出、多模态、流式、OpenAI/Gemini/Anthropic/DeepSeek/Ollama 等模型接入 | `columns/spring-ai/model-capabilities` |
| `rag-retrieval` | `RAG 与知识库检索` | 文档解析切分、Embedding、向量库、混合检索、RRF、重排、HyDE、GraphRAG、检索评测 | `columns/spring-ai/rag` |
| `agent-architecture` | `Agent 架构与编排` | ReAct、Plan-and-Execute、Subagent、多智能体框架（LangGraph4j/Koog/ADK/LangChain4j）、Durable Execution（Temporal/Restate）、状态机与记忆 | `columns/spring-ai/agent-development` |
| `mcp-a2a-protocols` | `MCP 与 A2A 协议生态` | MCP Server/Client、传输协议、网关、MCP Apps、A2A 协议、AG-UI 跨服务协作 | `columns/spring-ai/function-calling` |
| `tool-calling-execution` | `工具调用与执行边界` | Tool Calling 契约、ToolContext、参数校验、结果契约、沙箱隔离、幂等/熔断/舱壁、执行控制 | `columns/spring-ai/function-calling` |
| `security-governance` | `安全、权限与合规治理` | Prompt 注入、记忆/元数据投毒、权限隔离、审批与职责分离、策略即代码、防篡改审计、隐私合规 | `columns/spring-ai/enterprise-engineering` |
| `observability-eval-ops` | `可观测性、评测与生产运维` | OpenTelemetry、Langfuse、成本/Token 预算、缓存分层、限流/对冲/合并、基准评测、故障注入与发布门禁 | `columns/spring-ai/enterprise-engineering` |

---

## 二、3 级深度梯度（`level`）与 4 类文体（`articleType`）

**核心原则：不再把所有文章都写成“面向小白的入门科普”。** 按主题复杂度和读者诉求，必须拉开明显深度梯度：

| `level` | `articleType` | 目标读者 | 标题与命名规则 | 禁止事项 |
| --- | --- | --- | --- | --- |
| `L1-入门` | `guide`（概念入门） | 有 Java / Spring Boot 基础、首次接触该能力的开发者 | 仅限真正的基础能力；文件名可用 `*-guide.md` | 篇幅不过度膨胀，不堆砌高阶分布式边缘概念 |
| `L2-实战` | `practice`（工程实战） | 已懂基础概念、要把具体框架/特性跑进项目的工程师 | **禁止在标题中强行加“入门”**；文件名禁止带 `-for-beginners`，用 `*-practice.md` 或直接语义命名 | **禁止**写“适合小白理解的核心概念”等启蒙段落；必须给出可落地的完整配置、代码结构与验证方式 |
| `L2-实战` / `L3-进阶` | `comparison`（选型对比） | 正在做技术选型或架构拍板的开发/架构师 | 明确写出对比对象（如 `X vs Y vs Z`）；文件名用 `*-vs-*.md` 或 `*-comparison.md` | **禁止**只罗列各自功能清单；必须给出**对比矩阵、真实取舍（Trade-off）、决策树与迁移成本** |
| `L3-进阶` | `deep-dive`（进阶治理 / 原理拆解） | 负责生产稳定性、安全、性能与底层框架定制的高级工程师 | **禁止带“入门”或“小白”字眼**；文件名用 `*-deep-dive.md` / `*-architecture.md` / `*-internals.md` | **禁止**套用“背景→小白概念→适用场景→常见坑”八股；必须切入**协议/源码机制、状态机/时序边界、故障模式与定量权衡** |

---

## 三、不同文体的推荐结构

### 1. `guide`（L1-入门）
- 解决什么问题（1 个真实场景，3 分钟看懂）
- 核心概念速览（最多 3 个概念，配一张 ASCII/Mermaid 流程图）
- 最小可运行示例（依赖 + 配置 + 核心代码）
- 常见误区与下一步阅读路径（指向 L2/L3 延伸文章）

### 2. `practice`（L2-实战）
- 业务痛点与前置条件（明确假设读者已掌握哪些基础，不再从零科普）
- 架构与模块划分（组件职责、数据流、版本基线）
- 完整落地实现（关键配置、核心类/接口、异常处理、边界保护）
- 集成测试与验证方法（如何证明跑通且抗异常）
- 生产上线检查清单（Checklist）

### 3. `comparison`（选型对比）
- 为什么会面临这个选型问题（典型业务约束）
- 候选方案核心差异矩阵（维度：能力边界、生态成熟度、运维成本、Java/Spring AI 适配度、锁定风险）
- 关键场景逐项对比（配等价代码片段或架构对比）
- 选型决策树（什么团队选 A、什么团队选 B、什么时候不该引入）
- 演进与迁移成本评估

### 4. `deep-dive`（L3-进阶）
- 生产故障模式 / 架构瓶颈直击（用具体失效链开篇，不绕弯子）
- 底层机制 / 协议细节 / 源码路径拆解（给出精确类名、状态转换、协议字段或源码调用链）
- 核心设计权衡（Trade-off：一致性 vs 延迟、成本 vs 召回、隔离度 vs 复杂度）
- 生产级参考实现与防御性边界
- 压测/演练指标与可观测性埋点建议

---

## 四、标准 Frontmatter 规范

```yaml
---
title: Temporal vs Restate vs Spring AI 原生状态机：Java Agent 持久化执行架构选型对比
description: 面向已有 Agent 开发经验的 Java 工程师，从状态持久化、故障恢复、运维复杂度与 Spring Boot 集成成本四个维度对比三种 Durable Agent 方案。
date: 2026-12-30
tags:
  - AI Agent
  - Spring AI
  - Temporal
  - Restate
  - 架构选型
category: Agent 架构与编排
domain: agent-architecture
level: L3-进阶
articleType: comparison
---
```

> **标题长度规范（重要）**：
> - `title` 主标题控制在 **22 个汉字以内**（简洁点明核心主题即可），**禁止把 3~4 个 Java 类名/API 名全塞进标题**，具体类与展开说明放入 `description`。
> - 如主标题仍偏长，可在 Frontmatter 增加 `shortTitle`（建议 **≤ 14 字**），供侧边栏单行展示。
>
> **Tag 规范**：统一使用 `AI Agent`（不要写 `Agent`）、`AI 工程化`（不要写 `AI工程化`）、`AI 安全`（不要写 `AI安全`）、`Spring AI`（不要写 `SpringAI`）。每篇控制在 4~6 个高区分度标签。

---

## 五、自动化发布流程（严禁手工改侧边栏和归档页）

1. 在 `docs/articles/` 下创建新 Markdown 文件并填写完整 Frontmatter（`domain`、`level`、`articleType`、`category`）。
2. 运行同步脚本，自动更新侧边栏、归档 JSON、归档页、所有 Spring AI 专栏页，并**自动增量同步到本机 Anchor（锚点）知识库 `99 个人/LLCode博客`**（在无 Anchor 环境的 CI 构建中会自动跳过）：
   ```bash
   npm run docs:sync
   ```
3. 运行构建验证：
   ```bash
   npm run docs:build
   ```
4. 提交并推送变更（包含自动生成的 `docs/.vitepress/generated/*` 和同步后的专栏索引页）。
