---
title: Spring AI Guardrails 入门：在模型调用前后建立可测试的安全护栏
description: 面向 Java 开发者介绍如何用 Spring AI Advisors、输入输出校验与业务门禁构建可观测、可回归的 Guardrails。
date: 2026-09-08
tags:
  - Spring AI
  - Guardrails
  - AI 安全
category: 安全、权限与合规治理
domain: security-governance
level: L2-实战
articleType: practice
---

# Spring AI Guardrails 入门：在模型调用前后建立可测试的安全护栏

## 背景：提示词不是安全边界

很多 Java 开发者会把“请不要泄露隐私”“只能回答公司制度”写进 system prompt，然后认为风险已经处理。实际上，提示词只是模型输入的一部分，不能替代代码中的认证、授权、校验和审计。Guardrails（安全护栏）要做的是：在请求进入模型前、模型返回后以及工具执行前后，放置可测试的确定性检查。

Spring AI 2.0 的 Advisors API 提供了拦截和转换 AI 交互的扩展点；官方文档也将 Advisors 定位为封装重复生成式 AI 模式、转换模型输入输出的机制。本文用它搭出一个最小但可落地的护栏链路。

## 先理解三类护栏

| 位置 | 主要问题 | 典型动作 |
| --- | --- | --- |
| 输入护栏 | 恶意提示、超长文本、敏感信息 | 长度限制、脱敏、内容审核、业务权限校验 |
| 工具护栏 | 模型请求了高风险动作 | 参数白名单、用户授权、幂等键、人工审批 |
| 输出护栏 | 越权回答、格式错误、敏感信息泄露 | Schema 校验、敏感词检测、引用检查、拒答 |

护栏不是“让模型更听话”的一句话，而是一个有明确失败结果的程序步骤。检查失败时应返回可识别的错误码或拒答状态，不能静默放行。

## 适用与不适用场景

适合在客服、内部知识库、合同摘要、自动工单等场景使用：这些场景通常有清晰的输入范围、输出格式和业务规则。不适合把 Guardrails 当成反病毒软件或完整 DLP 系统；它不能替代网络隔离、数据库最小权限、密钥管理和人工审核。

## 用 Advisor 实现输入护栏

下面的示例在调用模型前拒绝空问题和超长问题。真实项目中，长度上限应按接口契约与数据库字段确定，而不是凭经验无限放大。

```java
/**
 * 输入护栏：在请求发送给模型前执行确定性校验。
 */
public final class InputGuardrailAdvisor implements CallAdvisor {

    @Override
    public AdvisedRequest before(AdvisedRequest request) {
        String userText = request.userText();
        if (userText == null || userText.isBlank()) {
            throw new IllegalArgumentException("问题不能为空");
        }
        if (userText.length() > 2000) {
            throw new IllegalArgumentException("问题长度不能超过 2000 个字符");
        }
        return request;
    }
}
```

不同 Spring AI 小版本的 Advisor 接口签名可能存在差异，使用时应以当前依赖版本 Javadoc 为准；核心原则是不把校验逻辑藏在提示词里。

## 输出护栏：先解析，再交给业务层

结构化输出并不等于业务校验。模型返回 JSON 后，先使用 Jackson 反序列化为 DTO，再执行 Bean Validation 与业务规则：例如金额必须为正、状态只能从枚举中选择、订单号必须属于当前租户。校验失败时记录原始响应的摘要和 traceId，避免把整段可能含敏感信息的文本写入日志。

```java
/**
 * 输出护栏：只允许通过校验的 DTO 进入业务写操作。
 */
public OrderCommand verify(OrderDraft draft, Validator validator, String tenantId) {
    Set<ConstraintViolation<OrderDraft>> violations = validator.validate(draft);
    if (!violations.isEmpty()) {
        throw new GuardrailException("AI 输出未通过字段校验");
    }
    if (!tenantId.equals(draft.tenantId())) {
        throw new GuardrailException("AI 输出越过租户边界");
    }
    return new OrderCommand(draft.orderId(), draft.amount());
}
```

## 与 Moderation、RAG 和工具调用如何协作

Spring AI 提供 OpenAI、Mistral 等 Moderation 模型接入，但审核结果只能作为一层信号。对于 RAG，应在检索前做租户与权限过滤，在生成后检查引用是否来自本次检索结果；对于 Tool Calling，模型只能提出调用请求，应用仍负责执行工具并做授权。Guardrails 应位于这些步骤之间，形成“认证 → 输入检查 → 检索/工具授权 → 模型 → 输出检查 → 业务提交”的链路。

## 常见坑与实践建议

1. **只做关键词黑名单**：同义改写、编码和多语言都会绕过；黑名单只能作为补充。
2. **护栏失败后自动重试原请求**：可能放大成本和风险。重试必须改变策略或直接转人工。
3. **把模型自评当最终裁判**：模型可以辅助分类，但关键授权必须由 Java 代码和数据库规则决定。
4. **没有观测字段**：至少记录 guardrailName、决策、耗时、模型版本和 traceId，并对提示词与响应做脱敏。
5. **没有回归集**：为越权、提示注入、超长输入、格式错误和正常样本建立固定测试集，每次升级模型或护栏都运行。

## 总结

Guardrails 的价值不在于增加更多提示词，而在于把 AI 风险转换为可编程、可观测、可回归的工程规则。先从输入长度、身份边界、输出 DTO 校验三件小事开始，再逐步加入审核、工具审批和离线评测，才能让 Spring Boot AI 功能稳定进入生产。

## 参考资料

- [Spring AI Advisors API](https://docs.spring.io/spring-ai/reference/api/advisors.html)
- [Spring AI Moderation](https://docs.spring.io/spring-ai/reference/api/moderation/openai-moderation.html)
- [Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI 官方介绍](https://docs.spring.io/spring-ai/reference/)
