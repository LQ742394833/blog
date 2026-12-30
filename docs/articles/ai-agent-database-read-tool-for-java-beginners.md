---
title: AI Agent 数据库工具入门：模型想查数，不等于能连生产库
description: 面向 Java 与 Spring Boot 开发者，讲清把数据库能力暴露给 Agent 的四层边界——只读账号、对象白名单、查询护栏与租户隔离，以及为什么首选"参数化查询工具"而不是让模型写 SQL。
date: 2026-09-30
tags:
  - AI Agent
  - LLM
  - Tool Calling
  - Spring AI
  - Security
category: 工具调用与执行边界
domain: tool-calling-execution
level: L2-实战
articleType: practice
---

# AI Agent 数据库工具入门：模型想查数，不等于能连生产库

运营同事对 Agent 说："查一下上个月华东区的退款总额。"Agent 生成了一条 SQL，连上数据库执行，答案很快就回来了。一切正常——直到你去看那条连接用的账号：和应用主服务共用，读写权限，全库可见，还能执行 DELETE。

数据库是企业系统里最高价值、也最不能出事的数据资产。"别把数据库工具直接裸露给模型"是本博客《Spring AI MCP 安全入门》立下的原则，本文把这条原则展开成可落地的工程方案：给模型一个**受限的、只读的、租户隔离的**查数能力——模型决定"查什么"，代码决定"能查到哪、查多少、以谁的身份"。本文面向有 Java / Spring Boot 基础、正在给 Agent 接数据的读者。

## 背景：数据库工具的三层风险

把数据库能力交给 Agent，暴露面比普通工具大得多，风险有三层：

- **写操作风险**：账号带写权限时，一次模型误判、一段提示注入，就可能变成一次 UPDATE。
- **越权风险**：模型生成的查询条件不可靠，租户过滤靠模型"记得写 WHERE"，一次遗漏就是跨租户数据泄漏。
- **资源风险**：一条没有 LIMIT 的全表扫描、一个笛卡尔积，能把生产库拖慢，殃及所有正常业务。

三层风险的共同根源是同一件事：**把"数据库权限"和"查询决策"一起交了出去**。正确的切法是把两者分开——数据库账号的权限由 DBA 和代码持有，模型只获得一个狭窄的、参数化的提问入口。

## 核心概念：四层边界

### 边界一：账号层——专用只读账号

给 Agent 用的数据库连接，必须是独立账号，且权限最小化。MySQL 官方文档（8.0 GRANT 语句）给出的能力完全够用：

```sql
-- 专用只读账号，只授指定库的 SELECT
CREATE USER 'agent_reader'@'10.0.%' IDENTIFIED BY '<从密钥管理系统注入>';
GRANT SELECT ON analytics.* TO 'agent_reader'@'10.0.%';

-- 敏感列可以进一步收窄到列级
GRANT SELECT (order_no, amount, status, created_at) ON analytics.orders TO 'agent_reader'@'10.0.%';

-- 资源限制：账号级别限制查询频率
ALTER USER 'agent_reader'@'10.0.%' WITH MAX_QUERIES_PER_HOUR 2000;
```

MySQL 文档同时提醒了两个原则：权限**只授所需级别**（不要图省事 `GRANT ALL`），且各级权限按逻辑或叠加、**低级别收不回高级别**的授权——所以一开始就要按最小集授权，而不是先给大权限再指望收回。账号创建后用 `SHOW GRANTS` 验证实际权限，别只看执行成功。

### 边界二：对象层——白名单视图，不暴露基表

即使账号只读，也不该看到全库。做法是给 Agent 的查询对象建一份白名单：

- 只暴露**专用的统计视图或宽表**，不暴露事务基表——视图里可以预先剔除敏感列、预聚合。
- 视图命名与工具描述一一对应，模型只能"看见"白名单里的对象。
- 大分析走从库或数仓副本，不碰生产主库。

### 边界三：查询层——护栏与资源上限

到达数据库的每一条查询都要过护栏：

- **只允许 SELECT**，且必须是单条语句（拒绝分号拼接）。
- **强制行数上限**：无论谁生成的 SQL，都必须带 LIMIT，且上限由代码持有。
- **执行超时**：语句级超时设置，慢查询直接杀掉，不拖垮连接池。

结果集的大小治理是另一个维度——查出来的数据还要回填进模型上下文，超限处理遵循《Spring AI Agent 工具输出治理入门》的规则，本层只负责"不让一条查询拖垮数据库"。

### 边界四：租户层——过滤条件由代码注入

多租户系统里最容易出事的边界。**绝不让模型在查询条件里"写"租户过滤**：它可能遗漏、可能被提示注入诱导放宽，而遗漏一次就是跨租户泄漏。正确做法与《Spring AI ToolContext 入门》一致：租户身份来自安全上下文，代码在生成 SQL 时把租户条件作为不可覆盖的固定部分注入。

### 模型与代码的职责切分

| | 模型负责 | 代码负责 |
| --- | --- | --- |
| 查询意图 | 理解用户想查什么 | —— |
| 查询参数 | 从对话中提取时间、区域、状态 | 校验格式与取值范围 |
| SQL 生成 | —— | 按白名单模板生成，模型零参与 |
| 权限与租户 | —— | 只读账号、视图白名单、租户条件注入 |
| 资源上限 | —— | LIMIT 上限、执行超时、账号限频 |

## 适用场景与不适用场景

### 适用场景

- 运营与客服的查数问答："上个月退款了多少""哪个区域增长最快"。
- 报表数据的自然语言问答：数据已有数仓/宽表，模型做的是"选对查询、解释结果"。
- 内部工具型 Agent：使用者的数据权限与 Agent 账号一致或更窄。

### 不适用场景

- 一切写操作：INSERT、UPDATE、DELETE、DDL 一律走业务服务的确定性接口，不进模型工具，没有例外。
- 强一致的核心交易库：分析查询应走从库或数仓，主库不为 Agent 服务。
- 行级权限复杂到视图表达不了的场景：先把数据层权限模型理清楚，再谈暴露给 Agent。
- 明细级数据导出：走报表系统与下载通道，Agent 不承担数据搬运职责。

## 工程落地：参数化查询工具

有两种让 Agent 查数的方式：让模型生成 SQL（Text-to-SQL），或让模型填参数、代码生成 SQL。**对初学者和大多数业务场景，首选后者**——模型对 SQL 的控制面越小，边界越稳。Text-to-SQL 适合数据面宽广、由数据团队专门治理的数仓场景，且必须叠加本节全部护栏。

### 统计查询工具：模型填参数，代码生成 SQL

```java
package com.llcode.blog.agent.dbtool;

import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.stereotype.Component;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.Set;

/**
 * 订单统计查询工具。
 *
 * <p>核心协作对象：只读数据源的订单统计仓储与 ToolContext 提供的
 * 租户上下文。SQL 由代码按白名单模板生成，模型不生成任何 SQL。</p>
 */
@Component
public class OrderAnalyticsTool {

    private static final int MAX_ROWS = 200;

    private final OrderAnalyticsRepository repository;
    private final TenantContextProvider tenantContext;

    public OrderAnalyticsTool(OrderAnalyticsRepository repository,
                              TenantContextProvider tenantContext) {
        this.repository = repository;
        this.tenantContext = tenantContext;
    }

    /**
     * 按时间段与区域统计订单数量与退款金额。
     *
     * @param dateFrom 开始日期，ISO-8601 格式
     * @param dateTo 结束日期，ISO-8601 格式
     * @param region 区域，只能从枚举值中选择
     * @return 统计结果摘要
     */
    @Tool(description = """
            按日期区间与区域统计订单数量、退款单数与退款总金额。
            当用户询问订单或退款的统计情况时使用本工具；
            单笔订单明细查询不要使用本工具，改用 query_order_detail；
            明细数据导出走报表系统，本工具不提供。""")
    public String queryOrderStats(
            @ToolParam(description = "开始日期，ISO-8601 格式，例如 2026-09-01") String dateFrom,
            @ToolParam(description = "结束日期，ISO-8601 格式") String dateTo,
            @ToolParam(description = "区域：EAST、SOUTH、WEST、NORTH 或 ALL") Region region) {

        LocalDate from = LocalDate.parse(dateFrom);
        LocalDate to = LocalDate.parse(dateTo);
        if (from.isAfter(to)) {
            throw new IllegalArgumentException("开始日期不能晚于结束日期");
        }

        // MAIN：租户条件由代码注入，模型无法指定或放宽。
        String tenantId = tenantContext.currentTenant();

        // MAIN：SQL 由白名单模板生成，模型只提供参数，不提供任何 SQL 片段。
        return repository.summarize(tenantId, from, to, region, MAX_ROWS);
    }
}
```

### 仓储：白名单模板 + 固定上限

```java
package com.llcode.blog.agent.dbtool;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.math.BigDecimal;
import java.time.LocalDate;

/**
 * 订单统计只读仓储。
 *
 * <p>仅访问视图白名单内的对象，SQL 为固定模板加参数占位符，
 * 不接受任何外部拼接片段。</p>
 */
@Repository
public class OrderAnalyticsRepository {

    private static final String REGION_FILTER = " and region = ? ";
    private static final String SUMMARY_SQL = """
            select count(*) as order_count, coalesce(sum(refund_amount), 0) as refund_total
            from v_order_stats
            where tenant_id = ? and stat_date between ? and ?""";

    private final JdbcTemplate readOnlyJdbc;

    public OrderAnalyticsRepository(JdbcTemplate readOnlyJdbc) {
        this.readOnlyJdbc = readOnlyJdbc;
    }

    /**
     * 执行订单统计查询。
     */
    public String summarize(String tenantId, LocalDate from, LocalDate to, Region region, int maxRows) {
        // MAIN：区域为 ALL 时不加区域条件；枚举值本身保证不可能注入。
        String sql = SUMMARY_SQL + (region == Region.ALL ? "" : REGION_FILTER)
            + " limit " + maxRows;

        Object[] args = region == Region.ALL
            ? new Object[]{tenantId, from, to}
            : new Object[]{tenantId, from, to, region.name()};

        RowSummary row = readOnlyJdbc.queryForObject(sql, (rs, i) -> new RowSummary(
            rs.getLong("order_count"), rs.getBigDecimal("refund_total")), args);
        return "订单数：" + row.orderCount() + "，退款总额：" + row.refundTotal();
    }

    /**
     * 统计结果行。
     */
    record RowSummary(long orderCount, BigDecimal refundTotal) {
    }
}
```

三个值得注意的工程细节：

- **模型参数是枚举与日期，不是 SQL 片段**：`Region` 是枚举，日期经 `LocalDate.parse` 校验，注入面被结构本身消灭。
- **租户条件是模板的固定部分**：`tenant_id = ?` 的占位符由 `TenantContextProvider` 提供值，模型在工具签名里根本没有租户参数——这与账号层的库级授权是双保险。
- **LIMIT 由常量持有**：`MAX_ROWS` 不暴露给模型，也不接受参数覆盖。

如果确需 Text-to-SQL（如数仓场景），必须叠加：SQL 解析校验（只允许 SELECT、单条语句、强制 LIMIT、拒绝注释与多语句）、只读账号与视图白名单不变、执行超时。正则黑名单（"检查 SQL 里有没有 DELETE"）只能作为补充——绕过方式太多（注释、编码、嵌套查询），**白名单加参数化才是主防线**。

## 与相关机制的区别：五件事组成一条数据安全链

| 机制 | 解决的问题 | 本博客对应文章 |
| --- | --- | --- |
| MCP 安全原则 | 高危工具不裸露的总原则 | Spring AI MCP 安全入门 |
| **数据库只读工具（本文）** | **数据库这一具体高危资源的暴露工程** | 本文 |
| ToolContext | 租户与用户身份进入工具执行 | Spring AI ToolContext 入门 |
| 工具输出治理 | 查询结果回填上下文的大小控制 | Spring AI Agent 工具输出治理入门 |
| 工具边界 | 模型想调用不等于后端该执行 | Spring AI Agent 工具边界入门 |

本层与它们的关系：ToolContext 提供租户身份的**来源**，本文的模板注入是它的一种**用法**；工具边界决定"执行权在谁"，本文把它具体到"数据库语句的生成权在谁"；输出治理接在查询结果之后。缺任何一层，数据链上就多一个洞。

## 常见坑

### 1. 复用应用主账号连库

Agent 和主服务共用数据源账号，读写权限、全库可见——护栏写得再好，账号本身就把边界卖掉了。**修正方式**：专用只读账号、最小授权、`SHOW GRANTS` 验证入库。

### 2. 让模型自由生成 SQL 直接执行

模型的 SQL 没有稳定保证：无 LIMIT 的全表扫描、被注入的删除语义、三表笛卡尔积。**修正方式**：默认走参数化模板；确需 Text-to-SQL 时叠加解析校验、白名单、超时，且只对数仓开放。

### 3. 租户过滤交给模型写

模型十次里漏一次 WHERE，就是一次跨租户泄漏，而且很难在事后发现。**修正方式**：租户条件由代码注入为模板固定部分，工具签名不出现租户参数。

### 4. 没有超时与行数上限

一条慢查询拖垮连接池，殃及所有正常业务；一份大结果集撑爆上下文。**修正方式**：语句级超时 + 代码持有的行数上限，结果回填再过输出治理。

### 5. 分析查询连生产主库

报表类查询与交易流量抢资源。**修正方式**：视图建在从库或数仓副本上，主库不为 Agent 服务。

### 6. 用黑名单正则当唯一防线

"检查 SQL 不含 DELETE"挡不住注释、编码、嵌套子查询。**修正方式**：白名单（对象、语句形态、参数类型）是主防线，黑名单只做补充监控。

## 实践建议

1. 先建专用只读账号与视图白名单，再写工具——数据面的边界先于代码面。
2. 授权按库、表、列三级最小化，敏感列用列级授权收窄，建号后 `SHOW GRANTS` 留档。
3. 首选参数化查询工具：模型填参数、代码生成 SQL；Text-to-SQL 只对经过治理的数仓开放。
4. 租户条件由代码注入，工具签名不出现租户参数，越权用例进回归测试。
5. 语句超时、行数上限、账号限频三道资源护栏全部由配置持有，可按环境调整。
6. 查询结果回填前过工具输出治理，防止大结果撑爆上下文。
7. 审计每一条 Agent 发起的查询（谁、什么参数、查了哪个视图、返回多少行），与《AI Agent 审计日志入门》的记录规范衔接。

## 总结

数据库工具的本质，是把"数据资产"和"查询决策"切开：模型获得一个狭窄的参数化提问入口，数据库账号、对象白名单、租户过滤、资源上限全部由代码持有。工程上要守住四条边界：

- 账号最小化：专用只读、库表列三级授权、限频，`SHOW GRANTS` 验证留档。
- 对象白名单：只暴露统计视图，不暴露事务基表，分析走从库与数仓。
- 查询有护栏：参数化模板优先，SQL 生成权不在模型手里，超时与上限由代码持有。
- 租户靠注入：过滤条件是模板的固定部分，不依赖模型"记得写"。

守住这条边界，模型想查数这件事，才不会变成任何一个能连库的人都能删表的事故。

## 参考资料

- [MySQL 8.0 Reference Manual：GRANT Statement](https://dev.mysql.com/doc/refman/8.0/en/grant.html)
- [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI Reference：Tool Context](https://docs.spring.io/spring-ai/reference/api/tool-context.html)
