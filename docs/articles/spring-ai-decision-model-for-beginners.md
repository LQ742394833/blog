---
title: Spring AI 2.1 DecisionModel 入门：分类和打分别再绕一圈 ChatClient
description: 面向 Java 与 Spring Boot 初学者，讲清 Spring AI DecisionModel 的有限选项决策、概率阈值、拒答处理与上线校准方法。
date: 2026-11-19
tags:
  - Spring AI
  - DecisionModel
  - AI 工程化
  - 分类
  - 人工复核
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L1-入门
articleType: guide
---

# Spring AI 2.1 DecisionModel 入门：分类和打分别再绕一圈 ChatClient

如果业务只想知道“是否需要人工复核”“工单属于哪个固定类别”或“风险处于哪个等级”，让聊天模型先生成一段文字或 JSON，再由 Java 代码解析，往往绕得太远。

Spring AI 2.1 新增的 `DecisionModel` 把这类需求单独抽象为**有类型的问题与答案**：应用给出有限的结果空间，模型返回选择和概率，业务代码再根据自己的阈值决定自动处理还是转人工。它不是新的权限系统，也不是准确率保证，而是比自由文本更贴近分类、打分和门禁场景的一层接口。

> 版本说明：本文依据 2026-11-19 可访问的 Spring AI `2.1.0-RC2` 官方资料。`2.0.2` 仍是稳定版，`2.1.0-RC2` 属于预览版本；`DecisionModel` 的 API、配置名和供应商支持范围仍可能变化。生产项目不应仅为使用本文示例而盲目升级，落地时请锁定版本并复查对应版本文档。

## 一、背景：为什么不继续让 ChatClient 返回 JSON

假设售后系统收到一条工单：

> 左耳机到货后没有声音，我想换货。

系统只需要完成两件事：

1. 在物流、商品、账户、其他四个类别中选一个；
2. 判断用户是否明确报告了商品故障。

使用通用聊天接口时，常见做法是要求模型返回：

```json
{
  "topic": "PRODUCT",
  "defect": true,
  "confidence": 0.96
}
```

结构化输出可以约束 JSON 形状，却没有改变问题本质：业务只需要在有限答案中作决定，不需要生成开放文本。开发者还容易误把模型自己生成的 `confidence` 字段当成供应商提供的概率，或让模型在回答里自行决定“可以自动执行”。

`DecisionModel` 的思路不同：

```text
业务输入 + 有类型的问题
        ↓
   DecisionModel
        ↓
选择结果 + 概率/置信信息 + 拒答状态
        ↓
业务阈值、规则与人工复核
```

模型负责回答有限问题，应用负责最终处置。这个边界非常重要。

## 二、小白先理解四个核心概念

### 1. DecisionModel 不是文本生成模型

`DecisionModel` 继承 `Model<DecisionPrompt, DecisionResponse>`。官方把它定义为回答有类型问题的模型，而不是生成一段面向用户的文本。

Spring AI 2.1 提供三类基础问题：

| 问题类型 | 适合回答 | 示例 |
| --- | --- | --- |
| `YesNoQuestion` | 是或否 | 是否明确报告商品故障 |
| `ChoiceQuestion` | 从固定选项中选择 | 物流、商品、账户、其他 |
| `ScoreQuestion` | 在有限等级上评分 | 低、中、高风险 |

输入可以是文本、字段集合、对话或多模态 `MessagePart`，但并非每个供应商都支持全部输入形式，必须以实际实现文档为准。

### 2. 概率不等于正确率

模型返回 `0.92`，不能解释成“这个判断有 92% 的客观概率是正确的”。它只是当前模型在当前输入和问题表述下分配的概率值。

官方特别提醒：

- 概率不保证答案正确；
- 不应直接跨模型比较；
- 修改问题措辞后，旧概率阈值不一定仍然有效；
- `ChoiceAnswer` 和 `ScoreAnswer` 的供应商置信信息可能为空。

因此，阈值不是拍脑袋写进代码的常量，而应通过真实标注样本校准。

### 3. 拒答是正常结果，不是异常噪声

供应商可能拒绝回答其中一个问题，同时继续回答同一请求中的其他问题。Spring AI 会用 `RefusalAnswer` 表达这种情况。

如果业务代码没有先调用 `response.isRefused("defect")`，就直接使用 `getYesNo("defect")`，可能得到 `IllegalStateException`。拒答必须进入显式业务分支，例如转人工，而不是被默认成“否”。

### 4. 模型答案与业务决定是两层

模型可以判断“看起来像商品故障”，但是否自动建维修单还取决于：

- 订单是否在售后期内；
- 商品是否支持换修；
- 当前账户是否有权操作该订单；
- 决策概率是否达到经验证的阈值；
- 是否命中必须人工审核的业务规则。

模型答案不能跳过领域校验，更不能直接等同于执行授权。

## 三、适用场景与不适用场景

### 适合使用

- 固定标签的工单分类、内容路由和意图识别；
- 判断是否需要人工复核、是否包含某类风险信号；
- 在有限等级中进行初筛；
- 希望业务层明确持有阈值，而不是让模型自行决定后续动作；
- 需要通过统一接口替换决策模型实现的 Spring AI 项目。

### 不适合使用

- 结果空间开放，需要生成说明、摘要或复杂对象；
- 几条稳定、可解释的确定性规则已经足以完成判断；
- 没有真实标注样本，却希望直接复制示例阈值上线；
- 法律、医疗、授信等高风险决定中完全替代规则与人工审核；
- 需要模型给出长篇解释并直接展示给用户。

结构化输出与 `DecisionModel` 也不是互相替代的关系。前者适合“生成符合 Schema 的对象”，后者适合“从预先给定的有限答案中作选择”。

## 四、工程落地主线：从工单分类开始

### 1. 引入预览版本依赖

如果项目已经使用 Spring AI BOM，可以在依赖管理中锁定 `2.1.0-RC2`，再使用对应模型 Starter。下面只展示关键片段：

```xml
<properties>
    <spring-ai.version>2.1.0-RC2</spring-ai.version>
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
    </dependencies>
</dependencyManagement>

<dependencies>
    <dependency>
        <groupId>org.springframework.ai</groupId>
        <artifactId>spring-ai-starter-model-openai</artifactId>
    </dependency>
</dependencies>
```

Spring AI 2.1 RC2 官方列出了 OpenAI、Ollama 和 SystemOne 的决策模型实现。不同实现支持的问题、输入、概率和配置可能不同。OpenAI 决策实现使用独立的 Decisions API；具体端点、模型名与属性应以对应版本官方文档为准，不要把示例默认值当作长期契约。

### 2. 用有类型问题表达业务意图

下面的服务只传入工单正文和决策所需字段，不把完整用户档案、历史对话和内部备注一股脑交给模型。

```java
import org.springframework.ai.decision.DecisionModel;
import org.springframework.ai.decision.DecisionResponse;
import org.springframework.ai.decision.question.ChoiceQuestion;
import org.springframework.ai.decision.question.YesNoQuestion;
import org.springframework.stereotype.Service;

import java.util.Map;

/**
 * 售后工单 AI 初筛服务。
 *
 * <p>负责使用决策模型完成有限类别分类与商品故障识别，
 * 核心协作对象为 Spring AI DecisionModel、工单领域服务和人工复核队列。</p>
 */
@Service
public class AfterSalesDecisionService {

    private static final double AUTO_REPAIR_THRESHOLD = 0.90D;

    private final DecisionModel decisionModel;

    public AfterSalesDecisionService(DecisionModel decisionModel) {
        this.decisionModel = decisionModel;
    }

    /**
     * 对售后工单进行 AI 初筛。
     *
     * @param ticketText 工单正文，仅包含完成分类所需的信息
     * @return 自动创建维修流程或转人工复核的初筛结果
     */
    public ReviewResult review(String ticketText) {
        // MAIN：结果空间由业务预先限定，模型不能自行创造新的工单类别。
        DecisionResponse response = decisionModel.call(
                ticketText,
                Map.of(
                        "topic", ChoiceQuestion.of(
                                "工单属于哪一类？",
                                "delivery", "product", "account", "other"),
                        "defect", YesNoQuestion.builder()
                                .text("用户是否明确报告商品故障？")
                                .whenYes("商品部件无法按预期工作")
                                .whenNo("商品正常，问题与物流或账户有关")
                                .build()));

        // MAIN：拒答不能默认成“否”，否则会把未知结果伪装成确定结论。
        if (response.isRefused("defect")) {
            return ReviewResult.manual("模型拒绝判断商品故障");
        }

        var defectAnswer = response.getYesNo("defect");

        // MAIN：概率阈值属于业务策略，必须用真实样本校准并独立版本化。
        if (defectAnswer.isYes(AUTO_REPAIR_THRESHOLD)) {
            return ReviewResult.autoRepair(defectAnswer.getProbability());
        }

        return ReviewResult.manual("故障概率未达到自动处理阈值");
    }
}
```

> 示例 API 形状依据 `2.1.0-RC2` 官方文档。若后续 RC 或正式版调整包名、方法名或答案类型，请以锁定版本的 Javadoc 为准。

这里故意没有把“创建维修单”直接写成模型调用的副作用。`ReviewResult` 只是初筛结论，后续领域服务仍要检查订单归属、售后期限、商品政策和幂等键。

### 3. 把阈值与问题一起版本化

问题措辞会影响概率分布。把一句中文改得“更自然”，也可能让原本校准好的阈值失效。建议保存一份明确的策略版本：

```yaml
ai:
  after-sales-decision:
    policy-version: 2026-11-19-v1
    model-version: locked-by-deployment
    defect-threshold: 0.90
```

真正上线时，问题文本、选项定义、阈值、模型版本和评测集版本应作为同一组变更发布。不要只改其中一项，却继续沿用旧评测结果。

### 4. 对低置信、拒答和不可用统一转人工

建议为决策链路设计明确状态：

| 状态 | 含义 | 推荐动作 |
| --- | --- | --- |
| `ACCEPTED` | 达到已校准阈值且通过领域规则 | 进入自动流程 |
| `LOW_CONFIDENCE` | 有答案但未达到阈值 | 转人工复核 |
| `REFUSED` | 模型拒绝回答该问题 | 转人工并记录拒答 |
| `UNAVAILABLE` | 超时、限流或供应商不可用 | 转人工或稍后重试 |
| `RULE_BLOCKED` | AI 判断通过，但确定性规则不允许 | 阻止执行并说明业务原因 |

“转人工”是显式业务结果，不是异常被吞掉后的默认值。网络错误也不能伪装成 `false` 或 `other`。

## 五、阈值如何用真实样本校准

不要从示例里的 `0.90` 开始争论到底该用 `0.85` 还是 `0.95`。正确顺序是先建立评测集：

1. 收集覆盖正常、模糊、边界和拒答场景的历史工单；
2. 由业务人员给出可信标签，并记录存在分歧的样本；
3. 固定模型版本、问题文本和选项，批量运行决策；
4. 在不同阈值下计算自动处理覆盖率、误放率和人工复核率；
5. 根据错误代价选择阈值，而不是只追求覆盖率；
6. 更换模型、修改问题或调整选项后重新评测。

例如，把正常物流问题误判为商品故障，可能只是增加人工成本；把高风险账户问题错误地自动放行，代价却完全不同。不同问题应有各自的阈值与处置策略。

## 六、可观测性与成本不能省略

决策调用仍然是远程 AI 调用，不是本地 `if`。它有网络延迟、Token 消耗、限流和失败概率。

Spring AI 为决策模型调用提供 `gen_ai.client.operation` observation，operation name 为 `decision`；`DecisionResponse` metadata 可提供 Token 用量，供应商支持时还会包含响应 ID 和实际模型信息。

建议记录以下审计字段：

- 业务请求 ID 与问题名称；
- 策略版本、模型版本和阈值版本；
- 选择结果、概率和拒答状态；
- 自动处理或人工复核结果；
- 调用耗时、Token 用量和错误类型。

不要默认记录完整工单正文、用户档案或模型输入。日志和 Trace 同样属于数据边界，应优先保存可排查问题的元数据。

Spring AI 还把 `DecisionModel` 用于 RAG 文档重排、过滤和工具搜索。例如，对 20 个候选文档逐个决策就意味着 20 次调用；官方重排器默认并发为 4。这再次说明决策模型有真实的延迟与成本，批量使用前必须设预算、并发上限和超时。

## 七、常见坑

### 1. 把 0.9 写成“90% 正确率”

概率只描述当前模型对当前问题的输出，不代表在生产流量上的客观正确率。正确率必须在有标签的数据集上统计。

### 2. 用默认 0.5 驱动高风险动作

`isYes()` 的默认判断边界不等于业务可接受的自动化阈值。退款、封禁、授信和发布等操作必须采用独立规则、审批和权限校验。

### 3. 修改 Prompt 后沿用旧阈值

问题措辞、`whenYes`、`whenNo`、选项名称和模型版本都会改变输出分布。任何一项变化都应触发回归评测。

### 4. 忽略单个问题拒答

同一请求中可能只有一个问题被拒绝。先检查 `isRefused(name)`，再读取对应类型答案；不要用异常捕获后默认返回“否”。

### 5. 把完整上下文全部发送给模型

更多上下文不一定带来更好判断，反而会增加噪声、成本和隐私暴露。只提供完成决策所需的信息。

### 6. 把 AI 初筛当成业务授权

模型说“可以维修”不代表当前用户有权操作该订单。对象级权限、业务状态、额度与幂等检查仍由领域服务完成。

### 7. 依赖 RC API 却不锁版本

预览 API 可能变化。必须锁定依赖版本、保留升级回归集，并在正式版发布后重新核对配置与代码。

## 八、实践建议

1. 只有结果空间明确有限时才选择 `DecisionModel`；
2. 通过通用 `DecisionModel` 接口注入实现，避免业务代码绑定供应商；
3. 把问题文本、选项、模型和阈值作为一套有版本的决策策略；
4. 用真实标注样本校准阈值，并按错误代价选择自动化边界；
5. 对低置信、拒答、超时和限流设计显式人工复核路径；
6. 让 AI 只给出初筛答案，领域服务继续完成授权、状态和幂等校验；
7. 记录决策元数据、耗时和 Token 用量，默认不记录敏感原文；
8. 预览版本上线前锁定依赖，并准备升级回归测试。

## 九、总结

`DecisionModel` 解决的不是“怎样让模型说得更漂亮”，而是“怎样让有限选项的 AI 判断更像一个可治理的工程接口”。

一条可靠的决策链路应当做到：

1. 用 `YesNoQuestion`、`ChoiceQuestion` 或 `ScoreQuestion` 明确结果空间；
2. 把概率当作需要校准的模型信号，而不是正确率；
3. 显式处理低置信、拒答和供应商不可用；
4. 由业务规则、权限和人工复核决定最终动作；
5. 对模型、问题、阈值和评测集统一版本化。

记住一句话：**模型负责回答有限问题，应用负责承担业务决定。**

## 参考资料

- [Spring AI Reference：Decision Models](https://docs.spring.io/spring-ai/reference/2.1/api/decision.html)
- [Spring AI 2.1 API：DecisionModel](https://docs.spring.io/spring-ai/docs/2.1.x/api/org/springframework/ai/decision/DecisionModel.html)
- [Spring AI Reference：OpenAI Decision Models](https://docs.spring.io/spring-ai/reference/2.1/api/decision/openai-decision.html)
- [Spring AI Reference：Retrieval Augmented Generation](https://docs.spring.io/spring-ai/reference/2.1/api/retrieval-augmented-generation.html)
- [Spring AI v2.1.0-RC2 Release Notes](https://github.com/spring-projects/spring-ai/releases/tag/v2.1.0-RC2)
