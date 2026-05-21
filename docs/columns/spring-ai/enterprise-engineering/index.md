---
title: 企业级工程化
description: SpringAI 知识技术专栏下的企业级工程化分类，整理模型适配、缓存、限流、监控、安全和成本治理。
date: 2026-05-21
tags:
  - AI 工程化
  - 企业级架构
  - Spring AI
category: SpringAI 知识技术专栏/专题深化/企业级工程化
---

# 企业级工程化

AI 应用从 Demo 到生产，差距不在“能不能调用模型”，而在稳定性、安全、成本、可观测性和治理。企业级工程化就是把大模型调用变成一个可维护的后端能力。

它位于所有入门能力之后，适合在 Spring AI 应用已经跑通后继续学习。

## 和菜鸟教程的关系

- 菜鸟教程：解决“怎么接入、怎么调用、怎么做最小功能”。
- 企业级工程化：解决“怎么稳定、安全、低成本、可观测地上线”。

## 推荐架构

```text
业务系统
  -> AI 应用服务
    -> Prompt 管理
    -> 模型适配器
    -> Tool 调用层
    -> RAG 检索层
    -> 缓存 / 限流 / 审计
  -> 模型供应商
  -> 向量数据库
  -> 监控系统
```

AI 能力最好作为独立服务或独立模块管理，不要把模型调用散落在各个 Controller 里。

## 模型供应商适配

不要让业务代码直接依赖某一个供应商。

```java
public interface AiTextGenerator {

    String generate(String task, Map<String, Object> variables);
}
```

实现可以基于 Spring AI：

```java
public class SpringAiTextGenerator implements AiTextGenerator {

    private final ChatClient chatClient;

    public SpringAiTextGenerator(ChatClient.Builder builder) {
        this.chatClient = builder.build();
    }

    @Override
    public String generate(String task, Map<String, Object> variables) {
        return chatClient.prompt()
            .system("你是企业 AI 助手，请按任务要求回答。")
            .user(task + "\n变量：" + variables)
            .call()
            .content();
    }
}
```

这样未来切换 DeepSeek、通义千问、OpenAI 或本地模型时，业务代码不用大改。

## 缓存策略

不是所有请求都适合缓存。

适合缓存：

- FAQ 类固定问题。
- 文章摘要。
- 低频变化的文档问答。
- 模型分类结果。

不适合缓存：

- 涉及用户隐私的数据。
- 实时订单状态。
- 个性化强的回答。
- 包含权限差异的检索结果。

缓存 key 至少包含：

```text
模型名 + Prompt版本 + 用户问题归一化 + 关键参数
```

## 限流和降级

AI 接口通常成本高、延迟高，需要限流。

限流维度：

- 用户。
- 租户。
- IP。
- 接口。
- 模型。

降级策略：

- 返回缓存结果。
- 切换到更便宜模型。
- 只返回检索结果，不调用生成模型。
- 提示用户稍后重试。

## 安全治理

安全要覆盖输入、调用、输出和日志。

输入侧：

- 限制长度。
- 过滤明显恶意输入。
- 防 Prompt 注入。
- 文件上传类型和大小限制。

调用侧：

- API Key 使用环境变量或密钥管理服务。
- Tool 内部做权限校验。
- RAG 检索按租户和权限过滤。

输出侧：

- 对模型输出做敏感词和格式校验。
- 涉及金额、订单、合规建议时增加人工确认。

日志侧：

- 不记录完整 API Key。
- 不记录用户隐私原文。
- 对 Prompt、工具参数和模型输出做脱敏。

## 可观测性

AI 应用要关注普通接口之外的指标：

- 模型名称。
- Prompt 版本。
- 输入 token。
- 输出 token。
- 请求耗时。
- 工具调用次数。
- RAG 检索命中文档。
- 缓存命中率。
- 错误类型。
- 单次调用成本。

日志示例字段：

```json
{
  "traceId": "abc-123",
  "model": "gpt-4o-mini",
  "promptVersion": "qa-v3",
  "inputTokens": 1200,
  "outputTokens": 320,
  "latencyMs": 1800,
  "toolCalls": 2,
  "ragTopK": 3
}
```

这些指标可以接入 Micrometer、Prometheus 和 Grafana。

## 成本治理

成本优化手段：

- 使用小模型处理简单任务。
- 对固定问题做缓存。
- 控制历史消息长度。
- RAG 只放最相关片段。
- 批量处理 Embedding。
- 给不同用户或租户设置配额。
- 定期分析高成本接口。

不要只在上线后看账单，开发阶段就应该记录 token 和模型调用次数。

## 常见误区

- Controller 里到处直接调用 ChatClient。
- API Key 写在配置文件并提交仓库。
- 不记录 Prompt 版本，线上效果无法回溯。
- RAG 不做权限过滤。
- Tool Calling 没有审计。
- 没有限流，模型服务异常时拖垮业务系统。
- 只看功能，不看 token 成本。

## 后续深化选题

- AI 应用如何做成企业级服务。
- Spring AI 多模型供应商适配设计。
- AI 接口如何做缓存、限流和降级。
- 大模型调用成本如何统计和优化。
- AI 应用安全清单：Key、Prompt、权限、日志。
