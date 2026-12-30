---
title: Spring AI Agent 工具输出治理入门：别让一份大 JSON 撑爆上下文
description: 面向 Java 与 Spring Boot 初学者，讲清如何限制 Agent 工具返回的数据量、字段范围和敏感信息，并用 ToolCallResultConverter 与 returnDirect 管理模型上下文。
date: 2026-07-31
tags:
  - AI Agent
  - Spring AI
  - Tool Calling
  - 上下文工程
  - AI 安全
category: 工具调用与执行边界
domain: tool-calling-execution
level: L2-实战
articleType: practice
---

# Spring AI Agent 工具输出治理入门：别让一份大 JSON 撑爆上下文

接入 Tool Calling 后，很多团队会把注意力放在“模型能否正确调用工具”上，却忽略了工具返回什么。

假设订单查询工具直接返回一个完整的 JPA 实体：几十个字段、几百条明细、内部备注、手机号和操作日志全部被序列化为 JSON，再送回模型。即使查询本身正确，系统仍可能出现上下文膨胀、响应变慢、模型抓错重点和敏感信息泄露。

这篇文章解决一个具体问题：**如何在 Spring AI 应用中治理工具输出，让模型只看到完成当前任务所需的最小结果。**

## 一、背景：工具返回值也是模型输入

一次典型的工具调用包含三步：

1. 应用把工具名称、说明和参数结构发送给模型；
2. 模型生成工具调用请求，Java 代码执行真实业务逻辑；
3. 工具结果被转换为文本，再次发送给模型生成最终回答或决定下一步动作。

第三步经常被误认为普通的“方法返回”。实际上，它会占用模型上下文，还可能被模型引用、总结或传递给下一个工具。

Spring AI 官方文档说明，工具结果会通过 `ToolCallResultConverter` 转换为字符串后发送给模型；默认转换器使用 Jackson 将可序列化对象转换为 JSON。因此，一个返回字段很多的 Java 对象，通常也会变成一段很大的模型输入。

工具输出治理不是简单的 JSON 美化，而是在控制三件事：

| 治理目标 | 未治理的后果 |
| --- | --- |
| 数据量 | 上下文被大结果占满，延迟和模型用量上升 |
| 字段范围 | 模型被无关字段干扰，回答容易偏离任务 |
| 数据敏感度 | 内部字段进入模型、日志或最终回答 |

## 二、小白先理解：业务返回值不等于模型返回值

传统 Spring Boot 接口常把数据返回给前端，前端需要表格分页、详情展示和交互操作。Agent 工具的消费者则是模型，它通常只需要少量事实来完成当前推理。

例如用户问：“订单 A100 是否已经发货？”模型可能只需要：

```json
{
  "orderNo": "A100",
  "status": "SHIPPED",
  "shippedAt": "2026-07-31T09:20:00+08:00"
}
```

它不需要订单实体中的手机号、收货地址、支付流水、数据库版本号和全部状态变更记录。

可以把返回对象分成三层：

| 层次 | 面向对象 | 设计重点 |
| --- | --- | --- |
| 数据库实体 | ORM 与持久化层 | 映射完整表结构 |
| 接口响应对象 | 前端或服务调用方 | 支撑页面和业务交互 |
| 工具结果对象 | 模型 | 最少字段、明确语义、受控数量 |

不要因为三层数据来自同一张表，就让它们共用同一个 Java 类型。

## 三、适用场景与不适用场景

### 适用场景

- 工具查询订单、客户、工单、日志或知识库，结果可能很大；
- 工具返回对象包含模型不需要的内部字段；
- Agent 会连续调用多个工具，前一步输出会进入后续上下文；
- 需要控制模型用量、响应延迟和敏感数据暴露范围；
- MCP 服务返回结构化内容，需要统一接入企业内部的数据策略。

### 不适用场景

- 工具结果本来就很小，并且所有字段都属于当前任务所需；
- 客户端需要下载报表、图片或原始文件，此时应使用文件下载或对象存储链路；
- 前端需要直接展示确定性查询结果，可以考虑 `returnDirect`，不必让模型再次改写；
- 需要长期分析完整数据集，应改用离线任务、批处理或代码执行环境，而不是把全量数据塞进对话。

输出治理不能替代数据库权限、租户隔离和脱敏规则。无权读取的数据，必须在查询前阻止，不能先查出来再指望转换器删除。

## 四、第一层：在数据源头限制数量

最有效的优化不是序列化后截断字符串，而是让查询只返回业务允许的有限结果。

```java
package com.llcoding.blog.ai.tool;

import java.time.OffsetDateTime;
import java.util.List;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.stereotype.Component;

/**
 * 客户工单查询工具。
 *
 * <p>负责向 Agent 提供当前租户最近的未关闭工单，适用于客服摘要场景，
 * 核心协作对象是工单领域服务与当前租户上下文。</p>
 */
@Component
public class TicketQueryTool {

    private static final int MAX_TICKET_RESULT_COUNT = 20;

    private final TicketService ticketService;
    private final CurrentTenantProvider currentTenantProvider;

    /**
     * 创建客户工单查询工具。
     *
     * @param ticketService 工单领域服务
     * @param currentTenantProvider 当前租户提供者
     */
    public TicketQueryTool(TicketService ticketService,
                           CurrentTenantProvider currentTenantProvider) {
        this.ticketService = ticketService;
        this.currentTenantProvider = currentTenantProvider;
    }

    /**
     * 查询当前租户最近的未关闭工单。
     *
     * @param customerNo 客户编号
     * @return 数量受控的工单摘要列表
     */
    @Tool(description = "查询当前租户指定客户最近的未关闭工单")
    public List<TicketToolView> findRecentOpenTickets(String customerNo) {
        Long tenantId = currentTenantProvider.requiredTenantId();

        // MAIN: 租户条件和结果上限必须进入数据库查询，不能在全量读取后再过滤。
        return ticketService.findRecentOpenTickets(
            tenantId,
            customerNo,
            MAX_TICKET_RESULT_COUNT
        );
    }

    /**
     * 提供给模型的工单最小结果视图。
     *
     * @param ticketNo 工单编号
     * @param status 工单状态
     * @param summary 问题摘要
     * @param createdAt 创建时间
     */
    public record TicketToolView(
        String ticketNo,
        String status,
        String summary,
        OffsetDateTime createdAt
    ) {
    }
}
```

这个示例有两个关键点：

1. 租户范围由后端可信上下文提供，不由模型传入；
2. 最大返回数落实在查询中，而不是调用 `findAll()` 后用 Java 截取。

后者不仅节省模型上下文，也避免数据库、网络和 JVM 已经为无用数据付出成本。

## 五、第二层：建立专用的工具结果视图

直接返回 Entity 是常见错误。实体新增一个字段后，这个字段可能在没有安全评审的情况下自动进入模型上下文。

工具结果对象应采用允许列表：只声明可以发送给模型的字段。对于文本字段，还要根据数据库字段长度和实际任务设置确定的查询与输出边界。

建议工具视图满足以下原则：

- 字段名表达业务含义，不使用数据库缩写；
- 不包含手机号、证件号、密钥、内部备注等非必要数据；
- 列表包含总数、是否还有更多数据，避免模型误以为结果完整；
- 金额、时间和枚举使用稳定格式；
- 大段正文返回摘要和记录标识，按需再通过另一个受控工具读取详情。

例如分页结果可以明确告诉模型“这里只返回前 20 条”：

```java
/**
 * 工具列表查询结果。
 *
 * @param items 当前返回的数据
 * @param returnedCount 当前返回条数
 * @param totalCount 符合条件的总条数
 * @param truncated 是否因工具上限省略后续数据
 */
public record ToolPage<T>(
    List<T> items,
    int returnedCount,
    long totalCount,
    boolean truncated
) {
}
```

不要静默截断后仍声称“共找到 20 条”。如果数据库中实际有 356 条，应明确返回 `totalCount=356` 和 `truncated=true`，让模型知道结论只基于有限样本。

## 六、第三层：用 ToolCallResultConverter 控制模型可见内容

有些领域服务的返回类型暂时不能调整，或者同一个结果对象需要同时服务普通接口与 Agent。这时可以为工具配置专用的 `ToolCallResultConverter`。

Spring AI 的 `ToolCallResultConverter` 是一个函数式接口，负责把工具返回对象转换成发送给模型的字符串。声明式工具可通过 `@Tool` 的 `resultConverter` 属性指定实现类。

```java
package com.llcoding.blog.ai.tool;

import java.lang.reflect.Type;
import java.util.List;
import org.springframework.ai.tool.execution.ToolCallResultConverter;

/**
 * 工单工具结果转换器。
 *
 * <p>负责将领域查询结果转换为模型真正需要的紧凑文本，适用于暂时不能直接
 * 返回专用工具视图的场景，核心协作对象是 Spring AI 工具执行链。</p>
 */
public class TicketToolResultConverter implements ToolCallResultConverter {

    private static final int MAX_MODEL_RESULT_COUNT = 20;

    /**
     * 将工单领域对象转换为受控的模型输入。
     *
     * @param result 工具方法返回的领域对象
     * @param returnType 工具方法声明的返回类型
     * @return 不包含内部字段的模型可见文本
     */
    @Override
    public String convert(Object result, Type returnType) {
        List<Ticket> tickets = (List<Ticket>) result;

        // MAIN: 转换器采用字段允许列表，不对领域对象进行通用 JSON 序列化。
        StringBuilder content = new StringBuilder();
        int resultCount = Math.min(tickets.size(), MAX_MODEL_RESULT_COUNT);
        content.append("返回工单数：").append(resultCount).append('\n');

        for (int i = 0; i < resultCount; i++) {
            Ticket ticket = tickets.get(i);
            content.append("- 工单编号：").append(ticket.getTicketNo())
                .append("；状态：").append(ticket.getStatus())
                .append("；摘要：").append(ticket.getSummary())
                .append('\n');
        }

        if (tickets.size() > resultCount) {
            content.append("结果已按工具上限截断，请缩小查询条件后重试。")
                .append('\n');
        }
        return content.toString();
    }
}
```

在工具上显式绑定转换器：

```java
/**
 * 查询客户工单。
 *
 * @param customerNo 客户编号
 * @return 当前租户范围内的工单数据
 */
@Tool(
    description = "查询当前租户指定客户的工单",
    resultConverter = TicketToolResultConverter.class
)
public List<Ticket> findTickets(String customerNo) {
    Long tenantId = currentTenantProvider.requiredTenantId();
    return ticketService.findByCustomerNo(tenantId, customerNo);
}
```

上面的代码用于说明 API 与治理位置。真实项目仍应优先在查询层限量，并返回专用视图；转换器不是掩盖无界查询的补丁。

另外，示例中的强制类型转换依赖工具方法的固定契约。如果多个方法返回不同类型，应为每种明确的工具结果分别建立转换器，而不是编写一个通过反射猜测所有对象结构的通用转换器。

## 七、第四层：什么时候使用 returnDirect

Spring AI 的 `returnDirect=true` 表示工具结果直接返回给调用方，不再送回模型生成下一轮内容。它适合确定性结果已经能直接展示的场景，例如：

- 导出任务已经创建，只需返回下载任务编号；
- 前端收到结构化查询结果后自己渲染表格；
- 文件、图片或报表由客户端直接处理；
- 不希望模型改写法律条款、金额或系统生成的凭证。

```java
/**
 * 创建报表导出任务。
 *
 * @param month 报表月份
 * @return 可由前端直接处理的导出任务信息
 */
@Tool(description = "创建月度报表导出任务", returnDirect = true)
public ExportTaskView createMonthlyExport(String month) {
    return exportService.createMonthlyExport(month);
}
```

`returnDirect` 不是压缩开关。它改变的是结果流向：模型不会再看到该结果，也无法基于结果继续总结或调用其他工具。因此，多步骤 Agent 中如果后续决策依赖工具输出，就不适合使用。

## 八、第五层：MCP 工具也要遵守同一边界

MCP 规范允许工具结果包含文本、图片、音频、资源链接和结构化内容，并用 `isError` 表达工具执行错误。协议提供了承载方式，但不会替企业决定哪些字段可以发送给模型、一次可以返回多少记录。

接入外部 MCP Server 时，要把它当成新的数据边界：

1. 审查工具定义与返回结构，不因“协议标准化”就默认信任；
2. 对外部结果执行字段允许列表和内容大小限制；
3. 资源链接需要再次鉴权，不能把内部直链当成普通文本转发；
4. 记录工具名、结果条数、字符数和截断状态，不记录完整敏感正文；
5. 结果包含不可信网页或文档内容时，仍按提示注入风险处理。

结构化内容比一大段自然语言更容易验证，但“结构化”不等于“安全”或“体积受控”。

## 九、不要用字符串截断制造半个 JSON

最直接但危险的做法是：

```java
return json.substring(0, 10000);
```

这样可能切断 JSON 字符串、Unicode 字符或关键字段，使模型得到无法解析或语义不完整的结果。更严重的是，截断位置之前仍可能包含本不该出现的敏感信息。

正确顺序是：

1. 在查询层限制记录数量；
2. 按字段允许列表映射为工具视图；
3. 对每个文本字段应用有业务依据的长度约束；
4. 序列化完整的受控结构；
5. 明确返回是否截断以及如何缩小查询条件。

如果最终结果仍然过大，应拒绝进入模型上下文，改为异步导出、对象存储或分段读取，而不是继续截断。

## 十、常见坑

### 1. 直接返回 JPA Entity

实体字段会随数据库演进，懒加载关系还可能意外展开。工具应返回专用视图，不要把持久化模型当成外部契约。

### 2. 先查询全量数据再截取前 20 条

这只减少了模型输入，没有减少数据库扫描、网络传输和 JVM 内存消耗。限制必须尽可能下推到查询层。

### 3. 只统计输入 Prompt 的用量

工具结果会成为后续模型调用的输入。可观测性需要分别记录用户输入、工具定义、工具结果和模型输出，而不是只看第一轮 Prompt。

### 4. 把脱敏交给模型

一旦原始字段已经发送给模型，泄露边界已经被突破。脱敏和字段过滤必须发生在调用模型之前。

### 5. 摘要后不保留来源标识

只返回自然语言摘要会让后续无法定位原记录。工具视图应保留可授权查询的业务标识，以便按需获取详情和审计。

### 6. 认为 returnDirect 更安全

直接返回只是绕过模型，结果仍会到达客户端。接口鉴权、字段权限和前端展示脱敏仍然必须执行。

### 7. 所有工具共用一个通用转换器

不同工具的业务字段、敏感等级和完整性要求不同。过度通用的反射转换器容易在新增字段时发生静默泄露。

## 十一、实践建议

1. 为每个工具定义最大结果条数、最大单字段长度和允许返回字段；
2. 查询接口默认要求明确筛选条件，不开放无边界的 `findAll` 工具；
3. 工具结果使用专用 DTO 或 Record，不直接返回 Entity；
4. 在数据库查询中落实租户、权限、排序和数量限制；
5. 对需要模型继续推理的结果使用紧凑结构，对无需推理的确定性结果评估 `returnDirect`；
6. 记录工具结果的类型、条数、字符数、截断状态和耗时，敏感原文按最小必要原则处理；
7. 为超大结果、敏感字段、新增实体字段和跨租户数据编写自动化测试；
8. 升级 Spring AI 或 MCP SDK 时重新核对结果转换与内容类型支持，不把本文示例当成永久不变的接口契约。

## 十二、建议补齐的测试

| 测试场景 | 预期结果 |
| --- | --- |
| 数据库存在 500 条匹配记录 | 查询层只读取约定上限，并返回总数或截断标识 |
| Entity 新增 `internalRemark` 字段 | 工具结果中不会自动出现该字段 |
| 查询另一个租户的数据 | 在数据源头拒绝或返回空结果，不进入转换器 |
| 单条摘要达到字段上限 | 按业务规则拒绝或生成完整、可识别的受控摘要 |
| 工具结果包含手机号 | 模型可见结果不包含原始手机号 |
| `returnDirect=true` | 结果直接交给调用方，模型不继续生成回答 |
| 外部 MCP 工具返回超大内容 | 接入边界拒绝或转换为受控摘要与资源引用 |

## 总结

Agent 工具输出不是普通的 Java 返回值，而是下一轮模型输入。治理不当时，一份查询正确的大 JSON 也能造成上下文膨胀、成本上升、推理偏差和敏感信息泄露。

对 Spring Boot 团队，一条实用的治理链路是：

- 在查询层落实租户范围、筛选条件和结果上限；
- 用专用工具视图声明模型可见字段；
- 必要时通过 `ToolCallResultConverter` 转换成紧凑、完整的受控内容；
- 对不需要模型继续处理的确定性结果评估 `returnDirect`；
- 用条数、字符数、截断状态和耗时建立可观测性。

先定义模型“最少需要看到什么”，再编写工具返回值。这个顺序比事后压缩 JSON 更可靠，也更容易通过安全审查和自动化测试。

## 参考资料

- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI API：ToolCallResultConverter](https://docs.spring.io/spring-ai/docs/current/api/org/springframework/ai/tool/execution/ToolCallResultConverter.html)
- [Model Context Protocol Specification：Tools](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)
- [OWASP GenAI Security Project：LLM02:2025 Sensitive Information Disclosure](https://genai.owasp.org/llmrisk/llm022025-sensitive-information-disclosure/)
- [OWASP GenAI Security Project：LLM10:2025 Unbounded Consumption](https://genai.owasp.org/llmrisk/llm102025-unbounded-consumption/)
