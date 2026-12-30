---
title: OpenAI Evals 过渡期入门：在平台弃用时间线下，怎样给 Java AI 应用做好回归评测
description: 面向有 Java 和 Spring Boot 基础、但 AI 经验较少的读者，系统讲清 OpenAI Datasets、Evals、Graders 与 Agent Traces 的关系，以及在 Evals 平台弃用时间线下如何做更稳妥的工程落地。
date: 2026-06-27
tags:
  - OpenAI
  - Evals
  - Java
  - Spring Boot
  - AI 工程化
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L2-实战
articleType: practice
---

# OpenAI Evals 过渡期入门：在平台弃用时间线下，怎样给 Java AI 应用做好回归评测

很多 Java 团队开始做 AI 接口后，最常见的验收方式其实很原始：

- 自己提几个问题
- 看模型“像不像答对了”
- 觉得还行就上线

这种方式在 Demo 阶段还能凑合，但一旦你开始：

- 改 Prompt
- 换模型
- 调整工具调用
- 调整 RAG 检索链路

你就会很快失去判断力，因为你已经说不清：

- 这次改动到底是变好了还是变坏了
- 哪些问题是偶发，哪些问题是系统性回归
- 工具调用是否更稳定
- 成本上涨到底换来了什么质量收益

截至 **2026 年 6 月 27 日**，OpenAI 官方文档对评测这件事给出的信号已经比较明确：

- **Datasets** 适合快速开始提示词和样本验证
- **Evals API** 适合更程序化、更大规模的评测
- **Agent Traces + Graders** 更适合排查工作流级问题
- 但同时，**OpenAI 也正在弃用 Evals 平台**

这个“既要用评测，又要面对平台弃用时间线”的现实，正是很多初学者最容易混乱的地方。

这篇文章会重点讲清：

1. 2026 年 OpenAI 官方评测能力的真实现状是什么。
2. Datasets、Evals、Graders、Traces 分别解决什么问题。
3. 哪些场景适合 Java / Spring Boot 团队使用，哪些不适合。
4. 在 Evals 平台弃用时间线下，怎样设计一个更稳妥的工程落地方式。
5. 如何用 Spring Boot 把“回归评测”接进你自己的 AI 开发流程。

## 背景与问题

先看一个很典型的场景。

你做了一个 Spring Boot 的 AI 问答接口，功能是根据内部文档回答问题。某天你把模型从一个版本换到另一个版本，顺便改了系统提示词。上线前你手工测了三四个问题，感觉回答更顺了，于是就发布了。

结果第二天业务同学来反馈：

- 某些原本答得对的问题，现在开始跑偏
- 回答更流畅了，但引用依据变少了
- 某些工具调用次数明显变多，成本上去了
- 一个多步骤 Agent 工作流开始偶发选错工具

这类问题的共同点是：

> **光靠“肉眼看几条回答”，已经不足以判断系统质量。**

传统 Java 接口测试主要验证：

- 状态码
- JSON 结构
- 数据库写入
- 规则逻辑

但 AI 接口还需要额外验证：

- 回答是否符合目标风格
- 回答是否命中正确意图
- 工具是否被正确选择
- 工作流是否违反约束
- 改动前后质量是升是降

这就是评测体系存在的原因。

## 先把 2026 年的官方现状讲清楚

这一节非常重要，因为很多旧文章会把不同阶段的 OpenAI 评测能力混在一起讲。

### 1. Evals 仍然可用，但官方已经给出弃用时间线

OpenAI 官方 `Working with evals` 和 `Evaluation best practices` 页面都明确写到：

- **Evals 平台会在 2026 年 10 月 31 日对现有用户变为只读**
- **计划在 2026 年 11 月 30 日关闭**

这意味着什么？

这不代表你现在不能学、不能用，而是代表：

- 不应该把长期质量体系只绑定在这个平台上
- 你的测试样本、判分标准、回归流程最好保存在自己可迁移的工程资产里
- 学习它的思路仍然有价值，但实施时要留迁移空间

### 2. Datasets 更适合快速开始，不等于完整回归体系

OpenAI 官方现在把 **Datasets** 描述为一种更快开始评测的方式，适合先做 Prompt 验证和样本整理。

对初学者来说，可以这样理解：

| 能力 | 更像什么 |
| --- | --- |
| Datasets | 可视化样本池，方便你先把测试样本组织起来 |
| Evals | 更正式的评测定义与运行机制 |

如果你现在还处在“先把 20 条关键业务样本整理出来”的阶段，Datasets 通常比一上来就设计复杂评测更容易落地。

### 3. Agent 类工作流要优先看 Traces

OpenAI 官方 `Evaluate agent workflows` 页面强调：

> 当你还在调试行为时，应该先看 traces。

因为很多 Agent 问题不是“最后答案对不对”这么简单，而是：

- 是否选错了工具
- 是否发生了不该发生的 handoff
- 是否违反了安全规则
- 某次 Prompt 改动是否让整条工作流退化

对这类问题，**端到端 Trace + 结构化评分** 比只看最终文本更有价值。

### 4. Graders 是判分器，不等于万能裁判

OpenAI 官方 `Graders` 文档里列出的 grader 类型包括：

- `string_check`
- `text_similarity`
- `score_model`
- `python`

它们的核心作用，是把“什么叫通过”写成更明确的规则。  
例如：

- 分类结果必须和标准答案一致
- 结构化输出必须满足某个字段约束
- 工具调用名称与参数必须匹配预期

但你不能把 grader 理解成“它能自动证明业务绝对正确”。  
它更像是：

> **把原本很主观的 AI 验收，尽量变成可重复、可比较、可自动运行的检查。**

## 一张图先理解它们之间的关系

如果你是第一次接触这些名词，推荐先用下面这条链路理解：

```text
业务样本
-> 放进 Datasets 或你自己的样本库
-> 定义 Evals / Graders
-> 运行模型或 Agent 工作流
-> 产出评分与失败明细
-> 回看 Trace、Prompt、工具、路由逻辑
-> 再迭代
```

这里最关键的不是平台名词，而是工程思想：

**把“改模型、改 Prompt、改工具编排”这件事，放进可比较的回归闭环。**

## 适合什么场景，不适合什么场景

## 更适合使用 OpenAI 评测能力的场景

### 1. 你经常改 Prompt、模型或工具配置

如果你的 AI 接口迭代频繁，没有回归评测就很容易陷入“这次好像更好了”的错觉。

### 2. 你已经有一批高价值业务问题

比如：

- 常见客服问题
- 内部知识问答
- 工单分类
- 结构化抽取
- Agent 工具调用任务

这些都很适合整理成评测集。

### 3. 你需要比较多个方案

例如：

- 新模型和旧模型谁更稳
- 新 Prompt 是否真的提升命中率
- 新检索策略是否减少幻觉
- Agent 新工具路由是否更靠谱

没有评测，所谓“对比”大多只能停留在主观印象。

## 不适合只靠它解决的问题

### 1. 强规则、强一致性的业务校验

例如金额计算、库存扣减、权限判定，这些首先还是程序规则问题，不是 AI grader 问题。

### 2. 高风险结论

医疗、法律、财务等场景，评测可以辅助，但不能替代人工责任判断。

### 3. 你连最小样本集都没有

如果连“哪些问题最关键”都还没梳理清楚，先去补样本，不要急着追求平台化评测。

## 对 Java / Spring Boot 小白最实用的认知

如果你只记一件事，我建议记住下面这句：

> **评测平台是执行层，样本、标准和回归目标才是真正的核心资产。**

所以对 Java 团队，更稳妥的思路通常不是“把全部质量体系托管给平台”，而是分成四层：

```text
样本层
-> 你自己的 CSV / JSONL / 数据库样本

评测定义层
-> 通过条件、判分规则、失败分类

执行层
-> OpenAI Datasets / Evals / Traces，或未来其他执行器

治理层
-> CI、变更对比、结果归档、人工复核
```

这样即使未来平台变化，你也不至于把积累的评测资产一起丢掉。

## 一个适合入门团队的工程落地方案

下面给一个更贴近真实项目、又不过度复杂的方案。

目标场景：

> 你有一个基于 Spring Boot 的 AI 问答或结构化抽取接口，希望在每次改 Prompt 或切模型前，自动跑一轮关键样本回归。

推荐顺序：

1. 先在自己仓库里维护一份关键样本集。
2. 再把样本导出为 OpenAI 可消费的 CSV 或 JSONL。
3. 用 Spring Boot 封装上传、创建 eval、创建 run、查询结果这几个步骤。
4. 把失败样本和 run ID 记录到你自己的日志或数据库里。
5. 后续如果平台切换，保留样本与判分目标不变，只替换执行层。

## 样本长什么样

例如你做的是 FAQ 分类，可以先在仓库里维护一份 `jsonl`：

```json
{"ticket_text":"电脑开机后蓝屏，无法进入系统","correct_label":"Hardware"}
{"ticket_text":"Excel 打开后提示宏被禁用","correct_label":"Software"}
{"ticket_text":"我想申请一把新的工位椅子","correct_label":"Other"}
```

如果你做的是知识问答，也可以把字段扩成：

```json
{"question":"退款失败后先查什么日志？","reference_answer":"先检查 refund_retry_job 日志与退款事件表。","category":"faq"}
{"question":"订单冻结后还能发货吗？","reference_answer":"不能，必须先解除冻结状态。","category":"policy"}
```

这一步看似简单，实际很关键，因为后面所有评测都建立在样本质量上。

## Spring Boot 代码示例

下面示例不追求把 OpenAI Evals 全量字段都映射出来，而是演示：

1. 如何上传评测数据文件
2. 如何创建一个最小 eval
3. 如何启动 run
4. 如何轮询 run 状态

字段名称以 OpenAI 官方 `Working with evals` 文档当前示例为准。  
如果你落地当天文档更新，请优先以官方文档为准。

### 1. 配置一个专用 `RestClient`

```java
package com.llcoding.blog.evals;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.web.client.RestClient;

/**
 * OpenAI 评测接口客户端配置。
 * <p>
 * 负责统一维护 OpenAI 基础地址和鉴权头，
 * 避免在业务代码中重复拼接请求细节。
 * </p>
 */
@Configuration
public class OpenAiEvalsConfig {

    /**
     * 创建 OpenAI RestClient。
     *
     * @param apiKey OpenAI API Key
     * @return 统一配置后的客户端
     */
    @Bean
    public RestClient openAiEvalsRestClient(@Value("${openai.api-key}") String apiKey) {
        return RestClient.builder()
            .baseUrl("https://api.openai.com/v1")
            .defaultHeader(HttpHeaders.AUTHORIZATION, "Bearer " + apiKey)
            .defaultHeader(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE)
            .build();
    }
}
```

### 2. 封装最小请求对象

```java
package com.llcoding.blog.evals;

import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;
import java.util.Map;

/**
 * OpenAI Evals 最小请求对象定义。
 * <p>
 * 这里只保留文章演示所需的字段，避免初学者一开始陷入完整协议映射。
 * </p>
 */
public class OpenAiEvalDtos {

    /**
     * 创建 Eval 的请求体。
     *
     * @param name Eval 名称
     * @param dataSourceConfig 数据源配置
     * @param testingCriteria 判分规则
     */
    public record CreateEvalRequest(
        String name,
        @JsonProperty("data_source_config")
        Map<String, Object> dataSourceConfig,
        @JsonProperty("testing_criteria")
        List<Map<String, Object>> testingCriteria
    ) {
    }

    /**
     * 创建 Run 的请求体。
     *
     * @param name Run 名称
     * @param dataSource 执行数据源
     */
    public record CreateRunRequest(
        String name,
        @JsonProperty("data_source")
        Map<String, Object> dataSource
    ) {
    }

    /**
     * Eval 最小响应体。
     *
     * @param id Eval ID
     * @param name Eval 名称
     */
    public record EvalResponse(String id, String name) {
    }

    /**
     * Run 最小响应体。
     *
     * @param id Run ID
     * @param status Run 状态
     * @param reportUrl 报告地址
     */
    public record RunResponse(
        String id,
        String status,
        @JsonProperty("report_url")
        String reportUrl
    ) {
    }
}
```

### 3. 创建一个最小 Eval

```java
package com.llcoding.blog.evals;

import static com.llcoding.blog.evals.OpenAiEvalDtos.CreateEvalRequest;
import static com.llcoding.blog.evals.OpenAiEvalDtos.CreateRunRequest;
import static com.llcoding.blog.evals.OpenAiEvalDtos.EvalResponse;
import static com.llcoding.blog.evals.OpenAiEvalDtos.RunResponse;

import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;

/**
 * OpenAI Evals 调用服务。
 * <p>
 * 该服务演示如何在 Spring Boot 中发起最小评测流程。
 * </p>
 */
@Service
public class OpenAiEvalsService {

    private final RestClient openAiEvalsRestClient;

    public OpenAiEvalsService(RestClient openAiEvalsRestClient) {
        this.openAiEvalsRestClient = openAiEvalsRestClient;
    }

    /**
     * 创建一个 FAQ 分类 Eval。
     *
     * @return Eval 响应
     */
    public EvalResponse createFaqEval() {
        Map<String, Object> schema = Map.of(
            "type", "object",
            "properties", Map.of(
                "ticket_text", Map.of("type", "string"),
                "correct_label", Map.of("type", "string")
            ),
            "required", List.of("ticket_text", "correct_label")
        );

        Map<String, Object> dataSourceConfig = Map.of(
            "type", "custom",
            "item_schema", schema,
            "include_sample_schema", true
        );

        // MAIN: 这里使用官方文档中最容易理解的 string_check，
        // 适合先把“分类结果是否一致”这种硬规则跑通。
        Map<String, Object> stringCheck = Map.of(
            "type", "string_check",
            "name", "Category string match",
            "input", "{{ sample.output_text }}",
            "operation", "eq",
            "reference", "{{ item.correct_label }}"
        );

        CreateEvalRequest request = new CreateEvalRequest(
            "FAQ Categorization Eval",
            dataSourceConfig,
            List.of(stringCheck)
        );

        return openAiEvalsRestClient.post()
            .uri("/evals")
            .body(request)
            .retrieve()
            .body(EvalResponse.class);
    }

    /**
     * 启动一次基于 Responses 的 Eval Run。
     *
     * @param evalId Eval ID
     * @param fileId 已上传的样本文件 ID
     * @return Run 响应
     */
    public RunResponse createResponsesRun(String evalId, String fileId) {
        Map<String, Object> dataSource = Map.of(
            "type", "responses",
            "model", "gpt-5.5",
            "input_messages", Map.of(
                "type", "template",
                "template", List.of(
                    Map.of(
                        "role", "developer",
                        "content", "你是 IT 工单分类助手。请将工单分类为 Hardware、Software 或 Other，并且只返回分类名。"
                    ),
                    Map.of(
                        "role", "user",
                        "content", "{{ item.ticket_text }}"
                    )
                )
            ),
            "source", Map.of(
                "type", "file_id",
                "id", fileId
            )
        );

        CreateRunRequest request = new CreateRunRequest("FAQ Categorization Run", dataSource);

        return openAiEvalsRestClient.post()
            .uri("/evals/{evalId}/runs", evalId)
            .body(request)
            .retrieve()
            .body(RunResponse.class);
    }

    /**
     * 查询 Run 当前状态。
     *
     * @param evalId Eval ID
     * @param runId Run ID
     * @return Run 响应
     */
    public RunResponse getRun(String evalId, String runId) {
        return openAiEvalsRestClient.get()
            .uri("/evals/{evalId}/runs/{runId}", evalId, runId)
            .retrieve()
            .body(RunResponse.class);
    }
}
```

这段代码要重点理解的不是 Java 语法本身，而是下面几个工程点：

- `item_schema` 用来约束样本结构
- `testing_criteria` 用来定义“什么叫通过”
- `\{\{ item.xxx \}\}` 是样本变量
- `\{\{ sample.output_text \}\}` 是模型输出变量
- run 阶段要明确模型、模板和样本来源

### 4. 文件上传该怎么处理

OpenAI 官方 `Working with evals` 文档示例里，评测文件通过 `/v1/files` 上传，并使用 `purpose=evals`。

在真实 Spring Boot 项目里，我建议不要把“导出文件”和“发起评测”揉成一个方法，而是拆成两步：

1. 先把仓库中的样本导出为 `jsonl`
2. 再由专门的上传逻辑调用 `/v1/files`

这样做的好处是：

- 样本生成可以单独测试
- 文件内容可以留档
- 平台切换时更容易替换上传逻辑

### 5. 如果你做的是 Agent 工作流，先补 Trace 视角

如果你的问题是：

- 工具是否选对
- 路由是否跑偏
- 某次 handoff 是否不该发生

那不要只做“最终答案评分”。  
OpenAI 官方建议先看 traces，再配合 graders 做结构化评分。

对 Java 团队来说，可以把这个原则翻译成：

```text
先把每一步调用日志和工具日志记录好
-> 再做端到端工作流评测
-> 最后再比较改动前后的 run 结果
```

如果你连链路日志都没有，后面即使 grader 告诉你“失败了”，你也很难知道失败在哪一步。

## 常见坑

### 1. 一上来就把评测完全绑定到平台

这是过渡期里最该避免的错误。

既然官方已经给出弃用时间线，你就不应该只把：

- 样本
- 标准答案
- 评分逻辑
- 失败标签

都只保存在平台里。

更稳妥的做法是：

- 样本主存放在你自己的仓库或数据库
- 平台只作为当前阶段的执行器之一

### 2. 只有最终分数，没有失败明细

单看总分帮助有限。  
真正能指导工程优化的是：

- 哪类问题失败最多
- 哪个 Prompt 改动导致回归
- 哪些工具调用经常出错
- 哪些问题只在某个模型上退化

所以要把失败样本、run ID、模型版本、Prompt 版本一起记录下来。

### 3. 用过于泛化的评分标准

如果你的 grader 只会判“回答是否差不多”，那它很容易变成另一种“主观肉眼判断”。

入门时建议优先从更明确的目标开始：

- 分类是否一致
- JSON 字段是否齐全
- 工具名称是否正确
- 关键字段是否匹配参考值

### 4. 把评测当作传统单元测试的替代品

这也是常见误区。

评测并不替代：

- JUnit
- MockMvc
- Repository 测试
- 权限校验测试
- 规则引擎测试

它只是补上 AI 输出质量这一层。

### 5. Agent 问题只看最终答案

对于 Agent，最终答案只是表象。  
真正决定系统是否可维护的，通常是：

- 工具链是否稳定
- 决策路径是否合理
- 是否违反安全边界
- 某类任务是否重复走弯路

所以 Agent 场景一定要把 traces 纳入视角。

## 实践建议

### 建议一：先自己维护最小黄金样本集

不要一开始就追求几千条样本。  
先挑出 20 到 50 条最关键、最能代表风险的问题，形成你的第一版黄金集。

### 建议二：优先把样本和规则做成可迁移资产

因为平台在变化，而你的业务质量标准不应该跟着一起消失。

### 建议三：先做小而硬的评测，再做大而泛的评测

例如先做：

- 分类正确率
- 结构化输出合法率
- 关键字段命中率

不要一开始就上“抽象综合质量分”。

### 建议四：Prompt、模型、工具配置都要带版本信息

否则你很快就会出现一个问题：

> 这次 run 比上次差，到底是模型变了、提示词变了，还是工具配置变了？

### 建议五：把平台弃用当成架构提醒，而不是放弃评测的理由

官方给出弃用时间线，并不等于“评测不重要”。  
相反，它提醒你：

**评测必须做，但要做成你自己可掌控、可迁移的工程能力。**

## 总结

对 Java / Spring Boot 初学者来说，OpenAI 评测体系最值得学的，不是某个页面上的具体按钮，而是它背后的工程方法：

- 用样本定义质量目标
- 用 grader 把主观判断尽量结构化
- 用 run 比较改动前后效果
- 用 trace 排查工作流级问题
- 用自己的仓库和治理流程保存真正重要的评测资产

截至 **2026 年 6 月 27 日**，OpenAI 官方已经明确：

- Datasets 适合快速起步
- Evals 适合更程序化的评测
- Agent 工作流要重视 traces
- Evals 平台已经进入弃用倒计时

所以更务实的落地思路不是“豪赌某个平台”，而是：

**先把你的 Java AI 应用做成有样本、有标准、有回归闭环的系统，再让 OpenAI 当前提供的评测能力为这条闭环服务。**

## 参考资料

- [OpenAI Working with evals](https://developers.openai.com/api/docs/guides/evals)
- [OpenAI Getting started with datasets](https://developers.openai.com/api/docs/guides/evaluation-getting-started)
- [OpenAI Evaluation best practices](https://developers.openai.com/api/docs/guides/evaluation-best-practices)
- [OpenAI Graders](https://developers.openai.com/api/docs/guides/graders)
- [OpenAI Evaluate agent workflows](https://developers.openai.com/api/docs/guides/agent-evals)
