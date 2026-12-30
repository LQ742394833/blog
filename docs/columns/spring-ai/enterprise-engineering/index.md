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

<!-- AUTO-ARTICLES:START -->

## 专栏收录文章（共 79 篇）

> 本清单由 `npm run docs:sync` 根据文章 Frontmatter 自动按深度分级生成，无需手工维护。

### L1-入门（4 篇）

- [OpenAI Flex Processing 入门](/articles/openai-flex-processing-for-java-beginners) `概念入门` · 2026-07-16
- [Spring AI 内容审核入门](/articles/spring-ai-moderation-for-beginners) `概念入门` · 2026-07-03
- [OpenAI Prompt Caching 入门](/articles/openai-prompt-caching-for-java-beginners) `概念入门` · 2026-06-25
- [OpenAI Batch API 入门](/articles/openai-batch-api-for-java-beginners) `概念入门` · 2026-06-22

### L2-实战（25 篇）

- [Spring AI 2.1 人工确认入门](/articles/spring-ai-2-1-tool-call-confirmation-hitl-for-java-beginners) `工程实战` · 2026-12-30
- [Agent Bench + Agent Judge 入门](/articles/agent-bench-and-agent-judge-for-java-beginners) `工程实战` · 2026-12-28
- [Spring AI + Langfuse 工程化入门](/articles/spring-ai-langfuse-opentelemetry-observability-for-beginners) `工程实战` · 2026-12-25
- [Spring AI + Anthropic Claude 工程化入门](/articles/spring-ai-anthropic-prompt-caching-thinking-citations-for-beginners) `工程实战` · 2026-12-20
- [Spring AI 多步调用成本计量入门](/articles/spring-ai-cumulative-usage-for-tool-calling-for-beginners) `工程实战` · 2026-10-29
- [Spring AI Evaluator 入门](/articles/spring-ai-evaluator-ci-quality-gate-for-beginners) `工程实战` · 2026-10-15
- [AI Agent 高风险工具预演入门](/articles/ai-agent-dry-run-confirmation-for-java-beginners) `工程实战` · 2026-10-10
- [AI Agent 单元测试入门](/articles/ai-agent-unit-testing-strategy-for-java-beginners) `工程实战` · 2026-10-08
- [AI Agent 文件工具入门](/articles/ai-agent-file-tool-security-for-java-beginners) `工程实战` · 2026-10-06
- [AI Agent 输入预算入门](/articles/ai-agent-input-budget-for-java-beginners) `工程实战` · 2026-09-28
- [AI Agent 反馈闭环入门](/articles/ai-agent-feedback-loop-for-java-beginners) `工程实战` · 2026-09-24
- [Spring AI 语义缓存入门](/articles/spring-ai-semantic-cache-for-beginners) `工程实战` · 2026-09-17
- [Spring AI Guardrails 入门](/articles/spring-ai-guardrails-for-beginners) `工程实战` · 2026-09-08
- [Spring AI 评测集版本治理入门](/articles/spring-ai-evaluation-dataset-versioning-for-beginners) `工程实战` · 2026-09-01
- [AI Agent 分布式追踪入门](/articles/ai-agent-distributed-tracing-for-java-beginners) `工程实战` · 2026-08-23
- [AI Agent 轨迹评估入门](/articles/ai-agent-trajectory-evaluation-for-java-beginners) `工程实战` · 2026-08-10
- [Spring AI Prompt 版本治理入门](/articles/spring-ai-prompt-versioning-and-canary-release-for-beginners) `工程实战` · 2026-08-07
- [Spring AI 缓存分层入门](/articles/spring-ai-cache-layering-for-beginners) `工程实战` · 2026-07-24
- [Spring AI 工具审批入门](/articles/spring-ai-tool-approval-for-beginners) `工程实战` · 2026-07-20
- [OpenAI Evals 过渡期入门](/articles/openai-evals-transition-for-java-beginners) `工程实战` · 2026-06-27
- [Spring AI Token 预算治理入门](/articles/spring-ai-token-budgeting-for-beginners) `工程实战` · 2026-06-16
- [Spring AI 调用限流与重试入门](/articles/spring-ai-rate-limit-and-retry-for-beginners) `工程实战` · 2026-06-14
- [Spring AI 评估测试入门](/articles/spring-ai-evaluation-testing-for-beginners) `工程实战` · 2026-06-02
- [Spring AI 提示注入防护入门](/articles/spring-ai-prompt-injection-defense-for-beginners) `工程实战` · 2026-05-28
- [Spring AI 可观测性与成本治理入门](/articles/spring-ai-observability-cost-governance-for-beginners) `工程实战` · 2026-05-27

### L3-进阶（50 篇）

- [AI Agent 会话污点追踪入门](/articles/ai-agent-session-taint-tracking-for-java-beginners) `进阶治理` · 2026-12-06
- [AI Agent 恢复前工具契约复核入门](/articles/ai-agent-resume-tool-contract-revalidation-for-java-beginners) `进阶治理` · 2026-12-04
- [AI Agent 物料清单入门](/articles/ai-agent-bill-of-materials-for-java-beginners) `进阶治理` · 2026-12-03
- [AI Agent 多人审批聚合入门](/articles/ai-agent-quorum-approval-gate-for-java-beginners) `进阶治理` · 2026-12-02
- [AI Agent 授权决策缓存失效入门](/articles/ai-agent-authorization-decision-cache-invalidation-for-java-beginners) `进阶治理` · 2026-11-30
- [AI Agent 数据驻留路由入门](/articles/ai-agent-data-residency-routing-for-java-beginners) `进阶治理` · 2026-11-27
- [AI 模型请求合并入门](/articles/ai-model-singleflight-request-coalescing-for-java-beginners) `进阶治理` · 2026-11-24
- [AI Agent 重试放大治理入门](/articles/ai-agent-retry-amplification-control-for-java-beginners) `进阶治理` · 2026-11-23
- [AI Agent 工具描述投毒入门](/articles/ai-agent-tool-metadata-poisoning-for-java-beginners) `进阶治理` · 2026-11-20
- [AI Agent 记忆召回授权入门](/articles/ai-agent-memory-retrieval-authorization-for-java-beginners) `进阶治理` · 2026-11-18
- [AI Agent 系统提示词泄露防护入门](/articles/ai-agent-system-prompt-leakage-defense-for-java-beginners) `进阶治理` · 2026-11-18
- [AI Agent 证据链入门](/articles/ai-agent-evidence-citation-integrity-for-java-beginners) `进阶治理` · 2026-11-17
- [AI Agent 策略即代码入门](/articles/ai-agent-policy-as-code-for-java-beginners) `进阶治理` · 2026-11-16
- [AI 模型 Markdown 渲染安全入门](/articles/ai-model-markdown-rendering-security-for-java-beginners) `进阶治理` · 2026-11-14
- [AI 模型请求对冲入门](/articles/ai-model-hedged-requests-tail-latency-for-java-beginners) `进阶治理` · 2026-11-13
- [AI Agent Baggage 上下文传播入门](/articles/ai-agent-baggage-context-propagation-for-java-beginners) `进阶治理` · 2026-11-12
- [AI Agent 优雅停机入门](/articles/ai-agent-graceful-shutdown-draining-for-java-beginners) `进阶治理` · 2026-11-12
- [AI Agent 轨迹采样入门](/articles/ai-agent-trace-tail-sampling-for-java-beginners) `进阶治理` · 2026-11-11
- [AI Agent 会话越权防护入门](/articles/ai-agent-conversation-ownership-authorization-for-java-beginners) `进阶治理` · 2026-11-10
- [AI Agent 检查点敏感数据保护入门](/articles/ai-agent-checkpoint-sensitive-data-protection-for-java-beginners) `进阶治理` · 2026-11-09
- [AI Agent 授权撤销与紧急停止入门](/articles/ai-agent-authorization-revocation-kill-switch-for-java-beginners) `进阶治理` · 2026-11-08
- [AI Agent 防篡改审计入门](/articles/ai-agent-tamper-evident-audit-log-for-java-beginners) `进阶治理` · 2026-11-07
- [AI Agent 职责分离入门](/articles/ai-agent-separation-of-duties-for-java-beginners) `进阶治理` · 2026-11-06
- [AI Agent 运行准入控制入门](/articles/ai-agent-run-admission-control-for-java-beginners) `进阶治理` · 2026-11-05
- [AI Agent 模型漂移监控入门](/articles/ai-agent-model-drift-monitoring-for-java-beginners) `进阶治理` · 2026-11-04
- [AI Agent 目标完整性入门](/articles/ai-agent-goal-integrity-for-java-beginners) `进阶治理` · 2026-11-01
- [AI Agent 工具凭据隔离入门](/articles/ai-agent-tool-credential-isolation-for-java-beginners) `进阶治理` · 2026-10-31
- [AI Agent 工具目录缓存入门](/articles/ai-agent-tool-catalog-cache-drift-for-java-beginners) `进阶治理` · 2026-10-17
- [AI Agent SLO 与错误预算入门](/articles/ai-agent-slo-error-budget-for-java-beginners) `进阶治理` · 2026-10-10
- [AI Agent 评测统计入门](/articles/ai-agent-eval-statistics-for-java-beginners) `进阶治理` · 2026-10-09
- [AI Agent 水平扩展入门](/articles/ai-agent-horizontal-scaling-for-java-beginners) `进阶治理` · 2026-10-07
- [AI Agent 数据保留与删除入门](/articles/ai-agent-data-retention-deletion-for-java-beginners) `进阶治理` · 2026-10-03
- [AI Agent 模型裁判入门](/articles/ai-agent-llm-as-judge-calibration-for-java-beginners) `进阶治理` · 2026-09-27
- [AI Agent 非确定性断言入门](/articles/ai-agent-non-deterministic-assertion-for-java-beginners) `进阶治理` · 2026-09-12
- [AI Agent 可复现运行入门](/articles/ai-agent-run-reproducibility-snapshot-for-java-beginners) `进阶治理` · 2026-09-03
- [AI Agent 审批有效期入门](/articles/ai-agent-approval-expiration-binding-for-java-beginners) `进阶治理` · 2026-09-01
- [AI Agent 运行回放测试入门](/articles/ai-agent-run-replay-testing-for-java-beginners) `进阶治理` · 2026-08-31
- [AI Agent 工具输出隔离入门](/articles/ai-agent-untrusted-tool-output-isolation-for-java-beginners) `进阶治理` · 2026-08-29
- [AI Agent 故障注入测试入门](/articles/ai-agent-fault-injection-testing-for-java-beginners) `进阶治理` · 2026-08-28
- [AI Agent 任务优先级与公平调度入门](/articles/ai-agent-priority-fair-scheduling-for-java-beginners) `进阶治理` · 2026-08-26
- [AI Agent 出站网络工具安全入门](/articles/ai-agent-outbound-network-tool-security-for-java-beginners) `进阶治理` · 2026-08-25
- [AI Agent 生产发布门禁入门](/articles/ai-agent-production-release-gates-for-java-beginners) `进阶治理` · 2026-08-24
- [AI Agent 运行去重入门](/articles/ai-agent-run-deduplication-for-java-beginners) `进阶治理` · 2026-08-21
- [AI Agent 运行时预算治理入门](/articles/ai-agent-runtime-budget-governance-for-java-beginners) `进阶治理` · 2026-08-18
- [AI Agent 死信队列入门](/articles/ai-agent-dead-letter-queue-for-java-beginners) `进阶治理` · 2026-08-11
- [Spring AI 敏感数据最小化入门](/articles/spring-ai-sensitive-data-minimization-for-beginners) `进阶治理` · 2026-08-11
- [AI Agent 运行时能力授权入门](/articles/ai-agent-runtime-capability-authorization-for-java-beginners) `进阶治理` · 2026-08-10
- [AI Agent 审计日志入门](/articles/ai-agent-audit-trail-for-java-beginners) `进阶治理` · 2026-08-05
- [Spring AI RAG 权限隔离入门](/articles/spring-ai-rag-authorization-isolation-for-beginners) `进阶治理` · 2026-08-03
- [Spring AI 记忆投毒防护入门](/articles/spring-ai-memory-poisoning-defense-for-beginners) `进阶治理` · 2026-07-30

<!-- AUTO-ARTICLES:END -->
