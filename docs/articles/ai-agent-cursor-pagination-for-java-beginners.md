---
title: AI Agent 分页工具遍历入门：别让模型只看第一页就下结论
description: 面向 Java / Spring Boot 开发者，讲解如何用游标契约、确定性编排、去重与预算边界，让 Agent 安全、完整地遍历分页工具结果。
date: 2026-09-14
tags:
  - AI Agent
  - LLM
  - Tool Calling
  - Spring AI
  - MCP
  - 分页
category: 工具调用与执行边界
domain: tool-calling-execution
level: L2-实战
articleType: practice
---

# AI Agent 分页工具遍历入门：别让模型只看第一页就下结论

用户问：“找出过去一年所有逾期且金额超过 10 万元的合同。”

Agent 调用一次合同查询工具，拿到第一页 20 条记录，然后回答：“共有 3 份合同符合条件。”但数据库里其实有 12 页，真正符合条件的有 27 份。

这不是普通的分页显示问题，而是一个 **Agent 完成条件问题**：模型看到一批看似合理的数据后，很容易把“当前页处理完了”误判成“整个任务完成了”。

本文面向有 Java / Spring Boot 基础、但 AI Agent 工程经验较少的读者，讲清楚如何设计分页工具契约，以及为什么重要任务不应把“是否继续翻页”完全交给模型。

## 一、背景与问题：一页数据不等于全部事实

业务接口通常不会一次返回全部数据，原因包括响应大小、数据库压力、网络延迟和下游限流。传统前端知道用户点击“下一页”才继续请求；Agent 却必须自己判断是否还有下一页。

如果工具只返回数据数组，模型看不到分页状态：

```json
{"items":[{"contractId":"C-1001","amount":180000,"overdue":true}]}
```

模型无法知道这是唯一一页、第一页，还是中间某一页。即使工具返回 `nextCursor`，也不能假设模型一定会继续调用：它可能提前总结、复用旧游标，或者在结果很多时耗尽上下文。

因此，工程上需要区分两个职责：

| 职责 | 负责方 | 原因 |
| :--- | :--- | :--- |
| 判断当前数据是否满足用户语义 | 模型 | 需要理解自然语言目标 |
| 判断是否还有下一页 | 工具协议或编排层 | 这是确定性事实，不需要模型猜测 |
| 控制最多读取多少页、多少条 | 编排层 | 防止成本和延迟失控 |
| 汇总跨页结果并去重 | 应用代码 | 需要稳定、可测试的行为 |

## 二、核心概念：游标不是页码

### 2.1 页码分页与游标分页

- **页码分页**：请求 `page=3&size=20`，适合数据较稳定、支持跳页的场景。
- **游标分页**：请求携带上一页返回的 `nextCursor`，适合数据持续变化、结果量较大的场景。

对 Agent 工具而言，游标通常更安全，因为模型不需要计算下一页页码。不过游标必须被当作 **不透明字符串**：应用只负责原样保存和回传，不解析、不拼接，也不根据其格式推断业务含义。MCP 的分页规范同样采用不透明游标，并明确要求客户端不要假设固定页大小。

### 2.2 完整的分页结果契约

```java
/**
 * 合同查询的单页结果。
 *
 * @param items 当前页合同数据
 * @param nextCursor 下一页游标；为 null 表示遍历结束
 * @param snapshotVersion 本次查询使用的数据快照版本
 */
public record ContractPage(
        List<ContractSummary> items,
        String nextCursor,
        String snapshotVersion
) {
}
```

`items` 告诉调用方“这一页有什么”，`nextCursor` 告诉调用方“是否还有下一页”，`snapshotVersion` 则解决遍历过程中数据变化导致的重复或遗漏问题。

不要只返回 `hasMore=true`。调用方即使知道还有数据，也不知道如何准确继续；`nextCursor` 同时表达了继续条件和下一次请求位置。

## 三、适用场景与不适用场景

### 3.1 适用场景

- 跨多页查找满足条件的订单、合同、工单或日志。
- 需要对完整结果集做计数、分组、去重或异常检测。
- MCP Server 或远程 Tool 暴露大型列表数据。
- 数据会持续新增，页码偏移容易造成重复或漏读。

### 3.2 不适用场景

- 用户明确只要“最近 10 条”或“第一页预览”。
- 后端可以直接完成聚合，例如用 SQL `COUNT` 得到数量。此时应提供专用聚合工具，而不是让 Agent 拉取全部明细再计数。
- 全量遍历会触发高额费用或超长延迟，且业务不要求完整性。
- 数据规模大到必须使用批处理、数据仓库或离线任务。Agent 不应替代专业的数据处理管道。

一个实用判断是：**如果结果可以由数据库确定性计算，就把计算下推到数据库；只有当跨页数据还需要模型做语义判断时，才让 Agent 参与。**

## 四、工程落地：先设计一个难以误用的工具

### 4.1 Spring AI 工具定义

Spring AI 会根据工具方法生成模型可见的定义和输入 Schema。参数说明必须明确告诉模型：游标只能来自上一页，首次调用不传游标。

```java
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.lang.Nullable;
import org.springframework.stereotype.Component;

/**
 * 为合同 Agent 提供只读分页查询能力。
 * 适用于需要跨页筛选合同的任务，与合同查询服务协作获取稳定快照数据。
 */
@Component
public class ContractQueryTools {

    private final ContractQueryService contractQueryService;

    public ContractQueryTools(ContractQueryService contractQueryService) {
        this.contractQueryService = contractQueryService;
    }

    /**
     * 按查询条件读取一页合同。
     *
     * @param overdue 是否只查询逾期合同
     * @param minimumAmount 最低合同金额，单位为元
     * @param cursor 上一页原样返回的游标；首次调用传 null
     * @return 当前页数据、下一页游标和快照版本
     */
    @Tool(description = "按条件查询一页合同。首次调用不传 cursor；返回 nextCursor 时，下一次调用必须原样传回；nextCursor 为 null 表示全部读取完成。")
    public ContractPage queryContracts(
            @ToolParam(description = "是否只查询逾期合同") boolean overdue,
            @ToolParam(description = "最低合同金额，单位为元") long minimumAmount,
            @ToolParam(description = "上一页返回的不透明游标，首次调用省略", required = false)
            @Nullable String cursor) {
        // MAIN: 游标由查询服务校验并原样用于定位，工具层不解析游标内容。
        return contractQueryService.queryPage(overdue, minimumAmount, cursor);
    }
}
```

清晰的工具说明能减少模型误用，但它不是强一致性保证。Anthropic 的 Agent 工程建议强调工具接口应清晰、充分记录并经过测试；Spring AI 也明确说明，模型只负责提出调用请求，真正执行工具的是应用程序。

### 4.2 不要让模型独自控制翻页

开放式探索任务可以由模型决定是否继续搜索；而“遍历全部记录”是确定性任务，应该由 Java 编排层控制。

```java
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * 负责在固定预算内完整遍历合同分页结果。
 * 与合同查询工具协作，并向上层 Agent 提供去重后的稳定事实集合。
 */
public class ContractPageCollector {

    private static final int MAX_PAGE_COUNT = 50;
    private final ContractQueryTools contractQueryTools;

    public ContractPageCollector(ContractQueryTools contractQueryTools) {
        this.contractQueryTools = contractQueryTools;
    }

    /**
     * 收集满足条件的全部合同。
     *
     * @param overdue 是否只查询逾期合同
     * @param minimumAmount 最低合同金额，单位为元
     * @return 在页数预算内收集到的合同列表
     * @throws IllegalStateException 游标重复、快照变化或超过页数预算时抛出
     */
    public List<ContractSummary> collectAll(boolean overdue, long minimumAmount) {
        List<ContractSummary> contracts = new ArrayList<>();
        Set<String> seenContractIds = new HashSet<>();
        Set<String> seenCursors = new HashSet<>();
        String cursor = null;
        String snapshotVersion = null;

        for (int pageNumber = 1; pageNumber <= MAX_PAGE_COUNT; pageNumber++) {
            ContractPage page = contractQueryTools.queryContracts(overdue, minimumAmount, cursor);

            // MAIN: 同一次遍历必须基于同一个数据快照，避免跨页期间数据漂移。
            if (snapshotVersion == null) {
                snapshotVersion = page.snapshotVersion();
            } else if (!snapshotVersion.equals(page.snapshotVersion())) {
                throw new IllegalStateException("合同分页查询的数据快照发生变化");
            }

            // MAIN: 根据稳定业务主键去重，防止下游分页实现异常造成重复记录。
            for (ContractSummary contract : page.items()) {
                if (seenContractIds.add(contract.contractId())) {
                    contracts.add(contract);
                }
            }

            if (page.nextCursor() == null) {
                return contracts;
            }

            // MAIN: 相同游标再次出现代表遍历无法继续，立即暴露问题。
            if (!seenCursors.add(page.nextCursor())) {
                throw new IllegalStateException("合同分页查询返回了重复游标");
            }
            cursor = page.nextCursor();
        }

        throw new IllegalStateException("合同分页查询超过最大页数预算");
    }
}
```

这段代码把四个关键约束放在应用层：

1. 只有 `nextCursor == null` 才视为遍历完成。
2. 相同游标不能重复消费。
3. 同一次遍历必须使用相同快照。
4. 超过页数预算立即失败，不伪装成完整结果。

### 4.3 让模型只处理需要语义理解的部分

收集器完成分页后，可以把数量有限的候选记录交给模型分析：

```java
List<ContractSummary> contracts = collector.collectAll(true, 100_000L);

String answer = chatClient.prompt()
        .system("你负责解释合同风险，只能依据用户消息中提供的合同数据回答。")
        .user("请分析以下逾期大额合同的共同风险：" + objectMapper.writeValueAsString(contracts))
        .call()
        .content();
```

如果候选记录仍然很多，不要把所有明细一次塞进上下文。可以先在代码中按部门、风险等级或金额区间聚合，再把聚合结果与少量代表样本交给模型。

## 五、分页过程中必须处理的四个边界

### 5.1 数据快照

遍历第 1 页和第 10 页之间，合同可能新增、删除或排序字段发生变化。没有稳定快照时，即使游标实现正确，也可能漏读或重复。

常见做法是首次请求生成 `snapshotVersion` 或固定 `queryTime`，后续页面都绑定它。若后端不支持快照，应明确告诉业务方结果是“弱一致性扫描”，不能用于财务对账等强一致性结论。

### 5.2 空页不代表结束

过滤、权限或数据清理可能导致当前页 `items` 为空但仍返回 `nextCursor`。因此不能写成：

```java
// 错误：空页之后可能仍有数据。
if (page.items().isEmpty()) {
    return contracts;
}
```

结束条件只能来自契约：`nextCursor` 不存在，而不是当前页恰好没有数据。

### 5.3 失败重试

读取类分页工具通常可以重试，但重试必须使用 **同一个游标和同一个快照版本**。不要在超时后擅自把游标设为 null，否则会从第一页重新开始并污染统计结果。

若工具返回“游标失效”，应终止当前遍历并整体重启，而不是跳过这一页继续总结。

### 5.4 完整结果与部分结果

超过页数、时间或 Token 预算时，结果状态必须显式区分：

```java
public enum TraversalStatus {
    COMPLETE,
    PAGE_BUDGET_EXCEEDED,
    SNAPSHOT_CHANGED,
    TOOL_FAILED
}
```

只有 `COMPLETE` 才能用于“总数”“全部”“没有其他记录”等结论。其他状态可以返回已扫描范围，但必须标注为部分结果，不能让模型自行润色成完整答案。

## 六、常见坑

### 6.1 让模型自己生成页码

模型可能从第 1 页跳到第 3 页，也可能反复请求第 2 页。页码属于程序控制信息，不应依赖语言模型做算术和状态记忆。

### 6.2 把游标暴露成可解释字段

如果游标是 Base64 编码的 JSON，模型或开发者容易产生“解析后改一下偏移量”的冲动。协议应明确它是不透明令牌，服务端也应校验签名、查询条件和有效期。

### 6.3 每页都让模型总结，再拼接摘要

逐页摘要会产生信息损失：第一页被省略的细节无法在最后恢复。涉及精确计数、金额求和和去重时，应先由代码计算，再让模型解释结果。

### 6.4 只设置最大工具调用次数

最大调用次数能阻止无限循环，却不能证明结果完整。触发上限时应该返回明确的非完成状态，而不是拿当前结果直接回答。

### 6.5 在分页工具中混入写操作

分页读取可能被重试和回放。若工具同时“查询并标记已读”，重试就会产生隐蔽副作用。查询工具应保持只读；确需更新时，拆成独立工具并使用幂等键和审批边界。

## 七、实践建议与测试清单

上线前至少覆盖以下测试：

- 单页结果且 `nextCursor == null`，只调用一次。
- 中间出现空页但仍有游标，继续遍历。
- 最后一页为空且无游标，正常完成。
- 服务端重复返回相同游标，立即失败。
- 跨页快照版本变化，立即失败。
- 相同合同跨页重复出现，按稳定主键去重。
- 页数达到预算上限，返回非完整状态。
- 工具超时后，以相同游标重试，不回到第一页。

日志与指标建议记录 `runId`、工具名、页序号、单页条数、累计条数、耗时和完成状态。游标本身可能包含敏感或内部定位信息，不应完整写入日志；可记录不可逆摘要用于关联排查。

## 八、总结

Agent 遍历分页数据时，最危险的不是接口报错，而是 **只读了一部分却给出完整结论**。

- 工具返回明确的 `items + nextCursor + snapshotVersion` 契约。
- Java 编排层负责继续翻页、去重、快照校验和预算控制。
- 模型只负责需要自然语言理解的筛选与解释。
- 只有契约确认结束时，结果才能标记为完整。
- 预算耗尽或游标异常必须显式失败，不能静默降级为“全部结果”。

一句话概括：**让模型理解数据，让程序证明数据已经读完。**

## 参考资料

- [Spring AI Tool Calling 官方文档](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Model Context Protocol Pagination 官方规范](https://modelcontextprotocol.io/specification/draft/server/utilities/pagination)
- [Model Context Protocol Tools 规范（2025-06-18）](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)
- [Anthropic：Building Effective AI Agents](https://www.anthropic.com/engineering/building-effective-agents)
