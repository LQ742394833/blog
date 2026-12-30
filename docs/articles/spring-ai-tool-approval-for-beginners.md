---
title: Spring AI 工具审批入门：别让 AI 直接执行高风险写操作
description: 面向有 Java 和 Spring Boot 基础、但 AI 工程经验较少的读者，系统讲清楚为什么 Tool Calling 之后还需要人工审批，哪些场景必须拦截，如何在 Spring Boot 与 Spring AI 中实现待审批、确认、再执行的安全工作流。
date: 2026-07-20
tags:
  - Spring AI
  - Tool Calling
  - Spring Boot
  - Human in the Loop
  - AI 工程化
category: 安全、权限与合规治理
domain: security-governance
level: L2-实战
articleType: practice
---

# Spring AI 工具审批入门：别让 AI 直接执行高风险写操作

很多 Java 团队第一次把 Spring AI 的 Tool Calling 跑通时，最容易高估的一点是：**模型既然已经会“选工具”和“传参数”，那是不是就可以直接让它改订单、发消息、提交审批、操作数据库。**

真正进到生产环境后，你很快会发现，问题根本不在“能不能调工具”，而在于：

- 谁来判定这次工具调用是不是高风险；
- 哪些调用可以自动执行，哪些必须人工确认；
- 审批前后怎么留痕，怎么审计；
- 工具参数如果有误，应该让问题尽早暴露，还是静默兜底；
- 当模型判断错了时，系统还能不能保持可控。

这篇文章不讨论“如何让模型更像人”，而是聚焦一个更工程化的话题：**当 Spring AI 已经具备 Tool Calling 能力后，怎样把高风险操作从“模型直接执行”升级成“先生成执行意图，再经人工审批后执行”。**

## 背景与问题

先看几个很常见的业务需求：

- “帮我给这个客户发送催款通知。”
- “把这张采购单状态改成已通过。”
- “帮我批量关闭 30 天未处理的工单。”
- “把这个用户加入黑名单。”

如果这些动作只是普通后端接口调用，Java 团队通常会自然地做权限、校验、审计和操作留痕。但一旦引入 AI，很多团队会不自觉地把边界放松：

1. 模型读懂用户自然语言。
2. 模型自动决定要调用哪个工具。
3. 模型自动填好参数。
4. 工具立即执行写操作。

这条链路看起来很顺，但它把两个原本应该分开的职责混在了一起：

- **模型编排职责**：理解用户意图、选择工具、组织参数。
- **业务授权职责**：决定这次操作是否允许执行、是否需要人工确认、执行后如何审计。

如果不拆开，后面就会出现三类典型问题。

### 1. 模型“会调用”不等于模型“有权调用”

Tool Calling 解决的是“模型如何表达要调用工具”，不是“模型天然获得业务操作权限”。

### 2. 写操作的错误成本远高于读操作

问答答错一条，通常是体验问题；审批错一单、删错一批数据、发错一条企业通知，往往就是业务事故。

### 3. 审计与追责会变得非常困难

如果系统里只留下“AI 自动完成了某操作”，而没有记录：

- 模型当时想调什么工具；
- 原始参数是什么；
- 谁审批通过了；
- 最终执行的是哪个后端命令；

那问题发生后几乎无法复盘。

## 先把核心概念讲清楚

### 1. 工具审批不是否定 Tool Calling，而是给 Tool Calling 加业务边界

你可以把它理解成两段式流程：

```text
用户请求
-> 模型生成工具调用意图
-> 系统判断风险级别
-> 高风险操作进入待审批
-> 人工确认后才真正执行
```

关键点在于：**模型生成的是“执行意图”，不是“天然已经执行成功”。**

### 2. Human in the Loop 的重点不是“人工参与很多”，而是“人工只卡关键点”

不是每一次工具调用都要人工点确认。那样系统会很重，也不现实。

更合理的方式是分层：

| 操作类型 | 建议策略 | 典型示例 |
| --- | --- | --- |
| 低风险只读 | 可自动执行 | 查询工单、读取知识库、获取订单详情 |
| 中风险写操作 | 建议审批 | 发送通知、修改备注、触发外部流程 |
| 高风险写操作 | 必须审批 | 扣费、删除、批量更新、权限变更 |

### 3. 审批的本质是把“可执行动作”转成“可审阅动作”

在 Java / Spring Boot 项目里，这通常意味着：

- 不直接执行工具方法；
- 先把工具调用意图保存成待审批记录；
- 页面或后台任务展示审批单；
- 审批通过后再触发真正的业务服务。

这比“让模型直接调 Service”稳得多。

## 什么时候适合做，什么时候不要一上来就做很重

## 更适合引入工具审批的场景

### 1. 工具有写操作、副作用或外部影响

例如：

- 发邮件、发短信、发企业 IM 消息；
- 提交采购、请假、报销审批；
- 修改订单、退款、关单；
- 写数据库、调用第三方收费接口。

### 2. 操作结果需要追责或合规留痕

只要业务方会问“这条操作是谁触发的、谁同意的、为什么执行”，就说明审批链路是有价值的。

### 3. 一个工具可能被模型在错误语境下误用

例如“删除”“关闭”“拉黑”“禁用”这类词，在自然语言里上下文很重要。模型不一定每次都能理解得完全准确。

## 暂时不必做得太重的场景

### 1. 你现在只有只读问答能力

如果当前能力只是查知识库、查工单状态、读日志、读商品详情，就没必要为了“架构完整”提前造一套审批平台。

### 2. 你还没把工具职责拆清楚

如果一个工具本身就同时做查询、修改、审批、通知，先拆工具边界，比先上审批流更重要。

### 3. 你还停留在 Demo 阶段

先把 Tool Calling 最小链路跑通，再把高风险能力单独收口，不要在第一个 Demo 就把流程做成 BPM 平台。

## 适合小白理解的一套落地思路

建议把高风险工具调用分成四层：

```text
接口层
-> 接收用户请求

AI 编排层
-> 让 ChatClient 判断是否需要工具
-> 生成结构化的工具调用意图

审批层
-> 判断风险等级
-> 高风险写入待审批表
-> 人工审核通过或拒绝

执行层
-> 调用真实业务服务
-> 记录执行结果和审计日志
```

这四层的重点不是“分层优雅”，而是把职责拆清楚：

- AI 负责理解意图；
- 审批层负责控制权限边界；
- 执行层负责真正落业务命令；
- 审计层负责回答“发生了什么”。

## Spring AI 里应该怎么理解这件事

根据 Spring AI 官方文档，`ChatClient` 负责应用侧与模型交互，工具能力通过 Tool Calling 暴露给模型使用。这个设计非常适合做“**模型提出动作建议，应用决定是否执行**”的模式，而不是把工具执行权无条件交给模型。

对 Java 团队来说，更稳妥的理解是：

- Spring AI 帮你统一模型调用方式；
- 工具方法仍然是你的 Spring Bean；
- 是否真正执行工具，仍然应该由你的业务代码决定；
- 对高风险写操作，优先转成“待审批命令”而不是“立即执行命令”。

## 代码示例：把高风险工具改造成待审批工作流

下面给一个贴近 Spring Boot 的示例。场景是假设你要做一个“订单处理助手”，它可以帮运营人员更新订单备注，也可以申请关闭订单。

其中：

- “更新备注”是中风险写操作；
- “关闭订单”是高风险写操作；
- 模型不能直接关闭订单，只能先生成待审批记录。

### 第一步：定义工具调用意图对象

```java
package com.llcoding.blog.ai.approval;

import jakarta.validation.constraints.NotBlank;

/**
 * 工具调用意图对象。
 * <p>
 * 用于承接模型输出的结构化结果，表达“模型希望执行什么动作”，
 * 而不是直接表达“动作已经执行成功”。
 * </p>
 */
public record ToolExecutionIntent(
    /**
     * 工具名称。
     */
    @NotBlank(message = "工具名称不能为空")
    String toolName,

    /**
     * 订单编号。
     */
    @NotBlank(message = "订单编号不能为空")
    String orderNo,

    /**
     * 操作说明。
     */
    @NotBlank(message = "操作说明不能为空")
    String reason
) {
}
```

这里故意先落一个“意图对象”，而不是直接落“执行结果对象”，这样主流程会更清楚。

### 第二步：定义风险等级枚举

```java
package com.llcoding.blog.ai.approval;

/**
 * 工具风险等级枚举。
 * <p>
 * 用于区分工具调用是否允许自动执行，以及是否必须进入人工审批。
 * </p>
 */
public enum ToolRiskLevel {

    /**
     * 低风险，可自动执行。
     */
    LOW,

    /**
     * 中风险，建议审批。
     */
    MEDIUM,

    /**
     * 高风险，必须审批。
     */
    HIGH
}
```

### 第三步：定义待审批记录

```java
package com.llcoding.blog.ai.approval;

import java.time.LocalDateTime;

/**
 * AI 工具待审批记录。
 * <p>
 * 用于保存模型生成的工具调用意图、审批状态和后续执行结果，
 * 便于人工确认、审计追踪和失败复盘。
 * </p>
 */
public class AiToolApprovalRecord {

    /**
     * 审批单 ID。
     */
    private Long id;

    /**
     * 用户原始问题。
     */
    private String userPrompt;

    /**
     * 工具名称。
     */
    private String toolName;

    /**
     * 风险等级。
     */
    private ToolRiskLevel riskLevel;

    /**
     * 结构化参数 JSON。
     */
    private String argumentsJson;

    /**
     * 审批状态。
     */
    private String approvalStatus;

    /**
     * 审批人。
     */
    private String approver;

    /**
     * 审批时间。
     */
    private LocalDateTime approvedAt;

    /**
     * 创建时间。
     */
    private LocalDateTime createdAt;

    // 省略 getter / setter
}
```

真正项目里你可以把它做成 Entity 或 DO，关键不是 ORM 细节，而是字段设计要能支撑审计。

### 第四步：让模型输出结构化意图，而不是直接执行高风险工具

```java
package com.llcoding.blog.ai.approval;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.converter.BeanOutputConverter;
import org.springframework.stereotype.Service;

/**
 * AI 订单助手服务。
 * <p>
 * 负责让模型先输出结构化工具调用意图，再由应用决定是否进入审批或直接执行。
 * </p>
 */
@Service
public class AiOrderAssistantService {

    private final ChatClient chatClient;
    private final ApprovalCommandService approvalCommandService;

    public AiOrderAssistantService(ChatClient.Builder chatClientBuilder,
                                   ApprovalCommandService approvalCommandService) {
        this.chatClient = chatClientBuilder.build();
        this.approvalCommandService = approvalCommandService;
    }

    /**
     * 解析用户请求并生成工具调用意图。
     *
     * @param userPrompt 用户输入
     * @return 处理结果
     */
    public String handle(String userPrompt) {
        BeanOutputConverter<ToolExecutionIntent> outputConverter =
            new BeanOutputConverter<>(ToolExecutionIntent.class);

        ToolExecutionIntent intent = chatClient.prompt()
            .system("""
                你是订单助手。
                你的职责不是直接宣称工具已经执行，而是输出一个结构化的工具调用意图。
                如果用户表达的是关闭订单、批量修改、退款、删除等高风险动作，
                只输出意图，不要虚构执行结果。
                """)
            .user(userPrompt)
            .call()
            .entity(outputConverter);

        return approvalCommandService.submit(userPrompt, intent);
    }
}
```

这一段的核心不是某个 API 写法，而是这条原则：

> **先让模型产出结构化意图，再让应用判断能不能执行。**

### 第五步：在业务层做风险分流

```java
package com.llcoding.blog.ai.approval;

import cn.hutool.json.JSONUtil;
import org.springframework.stereotype.Service;

/**
 * 审批命令服务。
 * <p>
 * 负责根据工具调用意图判断风险等级，并决定自动执行还是进入待审批。
 * </p>
 */
@Service
public class ApprovalCommandService {

    private final OrderWriteService orderWriteService;
    private final AiToolApprovalRecordRepository approvalRecordRepository;

    public ApprovalCommandService(OrderWriteService orderWriteService,
                                  AiToolApprovalRecordRepository approvalRecordRepository) {
        this.orderWriteService = orderWriteService;
        this.approvalRecordRepository = approvalRecordRepository;
    }

    /**
     * 提交模型生成的工具调用意图。
     *
     * @param userPrompt 用户原始请求
     * @param intent 工具调用意图
     * @return 用户可读结果
     */
    public String submit(String userPrompt, ToolExecutionIntent intent) {
        ToolRiskLevel riskLevel = detectRiskLevel(intent);

        if (riskLevel == ToolRiskLevel.LOW) {
            // MAIN: 低风险只读或低影响操作允许自动执行，高风险分支绝不在这里兜底放行。
            orderWriteService.updateRemark(intent.orderNo(), intent.reason());
            return "已自动执行低风险操作。";
        }

        AiToolApprovalRecord record = new AiToolApprovalRecord();
        record.setUserPrompt(userPrompt);
        record.setToolName(intent.toolName());
        record.setRiskLevel(riskLevel);
        record.setArgumentsJson(JSONUtil.toJsonStr(intent));
        record.setApprovalStatus("PENDING");

        approvalRecordRepository.save(record);
        return "该操作已进入待审批队列，审批通过后才会执行。审批单号：" + record.getId();
    }

    /**
     * 判断工具调用风险等级。
     *
     * @param intent 工具调用意图
     * @return 风险等级
     */
    private ToolRiskLevel detectRiskLevel(ToolExecutionIntent intent) {
        if ("closeOrder".equals(intent.toolName())) {
            return ToolRiskLevel.HIGH;
        }
        if ("updateOrderRemark".equals(intent.toolName())) {
            return ToolRiskLevel.MEDIUM;
        }
        throw new IllegalArgumentException("未支持的工具类型: " + intent.toolName());
    }
}
```

这里有两个很重要的工程点：

1. 风险分级在业务代码里显式表达，而不是放进模糊 Prompt 里。
2. 未支持的工具直接抛错，不做静默放行。

### 第六步：审批通过后再调用真实写服务

```java
package com.llcoding.blog.ai.approval;

import cn.hutool.json.JSONUtil;
import org.springframework.stereotype.Service;

/**
 * 审批执行服务。
 * <p>
 * 负责在人工审批通过后，解析审批单中的结构化参数，并调用真实业务写服务。
 * </p>
 */
@Service
public class ApprovalExecutionService {

    private final OrderWriteService orderWriteService;
    private final AiToolApprovalRecordRepository approvalRecordRepository;

    public ApprovalExecutionService(OrderWriteService orderWriteService,
                                    AiToolApprovalRecordRepository approvalRecordRepository) {
        this.orderWriteService = orderWriteService;
        this.approvalRecordRepository = approvalRecordRepository;
    }

    /**
     * 执行审批通过的命令。
     *
     * @param approvalId 审批单 ID
     * @param approver 审批人
     */
    public void approveAndExecute(Long approvalId, String approver) {
        AiToolApprovalRecord record = approvalRecordRepository.findById(approvalId)
            .orElseThrow(() -> new IllegalArgumentException("审批单不存在: " + approvalId));

        if (!"PENDING".equals(record.getApprovalStatus())) {
            throw new IllegalStateException("当前审批单状态不允许重复执行: " + record.getApprovalStatus());
        }

        ToolExecutionIntent intent = JSONUtil.toBean(record.getArgumentsJson(), ToolExecutionIntent.class);

        // MAIN: 只有审批通过后，才允许触发真实写操作。
        if ("closeOrder".equals(intent.toolName())) {
            orderWriteService.closeOrder(intent.orderNo(), intent.reason());
        }
        else if ("updateOrderRemark".equals(intent.toolName())) {
            orderWriteService.updateRemark(intent.orderNo(), intent.reason());
        }
        else {
            throw new IllegalArgumentException("未支持的工具类型: " + intent.toolName());
        }

        record.setApprovalStatus("APPROVED");
        record.setApprover(approver);
        record.setApprovedAt(java.time.LocalDateTime.now());
        approvalRecordRepository.save(record);
    }
}
```

这才是很多团队真正需要的边界：**模型可以建议动作，但不能越过审批层直接修改系统状态。**

## 一个很容易忽略的点：不要把“审批”理解成“前端弹窗确认”

前端确认当然是一种方式，但它不是全部。

工程上更完整的审批，通常至少要有这些能力：

- 待审批记录持久化；
- 审批人身份明确；
- 审批理由可追踪；
- 审批后执行结果可复盘；
- 拒绝后不再进入执行链路。

如果只是前端弹一个“是否确认”窗口，后端没有单据化记录，那它更像交互确认，不像审计友好的审批流。

## 常见坑

### 1. 以为模型自己可以判断是否高风险

模型可以辅助判断，但**最终风控边界必须由业务代码决定**。因为风险不是语言问题，而是业务责任问题。

### 2. 先暴露高风险工具，再用 Prompt 约束“不要乱调”

这是很常见的错法。Prompt 只能影响概率，不能替代授权控制。

### 3. 把审批做成万能兜底

审批不是用来替代参数校验的。参数不合法、工具未注册、状态不允许，本来就应该直接报错，不应该“丢给审批人看看要不要继续”。

### 4. 审批通过后仍然直接复用模型原话

执行层应该只认结构化参数，不应该拿审批前的自然语言原文再做二次猜测。

### 5. 忽略批量操作的风险升级

单条更新和批量关闭不是一个风险等级。批量、跨租户、跨组织、涉及金钱或权限的操作，都应该单独升级风险级别。

## 实践建议

### 建议一：先从“只读自动化，写操作审批化”开始

这是最适合大多数 Java 团队的第一步。既能保留 AI 的交互价值，也不会一下子把系统变成高风险自动执行器。

### 建议二：风险分级要写进代码和配置，不要只写进文档

文档只能说明设计，真正起约束作用的必须是后端逻辑。

### 建议三：把审批记录设计成可审计对象

至少要能回答：

- 用户原始请求是什么；
- 模型准备调什么工具；
- 参数是什么；
- 谁审批了；
- 什么时候执行的；
- 执行成败如何。

### 建议四：先从最少的高风险工具开始接入

不要一开始就把所有写操作都暴露给模型。先挑 1 到 2 个高价值、边界清楚、容易审计的场景。

### 建议五：和现有权限体系配合，而不是另起一套 AI 权限

审批层最好复用已有的角色、菜单、租户、组织和审计能力，而不是给 AI 单独造一套平行权限系统。

## 总结

Spring AI 的 Tool Calling 很强大，但它解决的是“模型如何表达动作”，不是“系统是否应该立刻执行动作”。

对有 Java / Spring Boot 基础、刚开始做 AI 应用工程化的团队来说，一个非常稳妥的落地顺序是：

1. 先让模型输出结构化工具调用意图。
2. 在后端显式判断风险等级。
3. 高风险写操作进入待审批。
4. 审批通过后再调用真实业务服务。
5. 全链路保留审计记录。

如果你能先把这条链路做对，后面再谈 Agent、自主任务、多工具协同，系统的可控性会高很多。

## 参考资料

- [Spring AI Reference Documentation: Chat Client API](https://docs.spring.io/spring-ai/reference/api/chatclient.html)
- [Spring AI Reference Documentation: Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference Documentation: Advisors API](https://docs.spring.io/spring-ai/reference/api/advisors.html)
- [OpenAI Docs: MCP and Connectors](https://developers.openai.com/api/docs/guides/tools-connectors-mcp)
- [OpenAI Docs: Responses API](https://developers.openai.com/api/reference/responses/overview/)
