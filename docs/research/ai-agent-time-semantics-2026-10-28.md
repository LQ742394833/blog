# AI Agent 时间语义工程实践：官方资料调研

> 调研日期：2026-10-28
>
> 调研主题：模型当前时间认知、时区与业务日、截止时间、受控 `Clock` 工具、确定性校验
>
> 资料范围：仅采用 Spring AI Tool Calling 官方文档、Java SE 8 `java.time` 官方 API，以及 MCP Tools 官方规范。
> 标注规则：**来源事实**表示官方资料直接陈述或 API 可直接确认的语义；**工程推导**表示把来源事实应用到 AI Agent 场景后形成的设计建议，不代表框架官方承诺。

## 一、结论先行

**工程推导：AI Agent 不应把模型生成的“现在”“今天”“明天”“本周五”当作可信时间事实。** 模型可以提出时间相关意图，但当前时刻、用户时区、业务日历和截止时间是否已过，应由应用提供的受控时间源与确定性代码判定。

建议把时间处理拆成四层：

1. **时间事实层**：由服务端 `Clock` 提供当前 `Instant`，不让模型自行猜测当前时间。
2. **语义转换层**：使用明确的 `ZoneId` 把 `Instant` 映射为用户或业务所在地的本地日期时间。
3. **业务日历层**：由版本化业务规则判断工作日、节假日、营业时段和跨日边界。
4. **确定性门禁层**：在执行写工具前，用 `Instant` 比较截止时间；模型解释只作为候选参数，不作为最终授权依据。

核心原则可以压缩为一句话：**模型负责理解“用户想什么时候做什么”，应用负责证明“现在到底是什么时间、该时间在业务上意味着什么、动作是否仍允许执行”。**

## 二、为什么模型不能作为“当前时间”的权威来源

### 2.1 Tool Calling 的执行权在应用，不在模型

- **来源事实：** Spring AI 将工具分为信息检索与执行动作两类，获取当前天气、最新新闻等属于信息检索；模型可以请求工具调用并提供参数，但工具调用逻辑由应用拥有，应用负责实际执行，模型不会直接获得工具背后的 API 访问权。[Spring AI Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
- **来源事实：** Spring AI 官方快速入门直接给出了 `getCurrentDateTime` 工具，工具描述为“获取用户时区中的当前日期和时间”；示例中模型先调用当前时间工具，再计算十分钟后的闹钟时间。[Spring AI Tool Calling：Quick Start](https://docs.spring.io/spring-ai/reference/api/tools.html#_quick_start)
- **来源事实：** `ToolDefinition` 是模型看到的契约，包含工具名称、描述和输入 JSON Schema；实际调用由 `ToolCallback` 或应用方法完成。[Spring AI Tool Calling：ToolDefinition](https://docs.spring.io/spring-ai/reference/api/tools.html)
- **工程推导：** 官方把“当前时间”放进工具，而不是让模型直接回答，说明实时时间应被建模为外部事实。无论模型是否声称知道今天日期，生产代码都应以服务端时间源为准。
- **工程推导：** 系统提示词中写入启动时间只能形成某一时刻的快照；长对话、暂停恢复或排队执行后，该值会过期，因此不能替代运行时 `Clock`。

### 2.2 当前时间、用户时区和业务日是三个不同问题

- **来源事实：** Java `Clock` 提供当前瞬时、日期和时间，并保存一个时区；官方说明其主要目的之一是允许替换时钟，应用最好把 `Clock` 传给需要当前瞬时的方法，以简化测试。[Java SE 8 `Clock`](https://docs.oracle.com/javase/8/docs/api/java/time/Clock.html)
- **来源事实：** `ZoneId` 标识从 `Instant` 转换到本地日期时间所需的时区规则；固定偏移与地域时区是两类不同 ID，地域时区通过规则查找 UTC 偏移。[Java SE 8 `ZoneId`](https://docs.oracle.com/javase/8/docs/api/java/time/ZoneId.html)
- **来源事实：** `ZonedDateTime` 同时保存本地日期时间、时区和用于处理歧义本地时间的偏移量。[Java SE 8 `ZonedDateTime`](https://docs.oracle.com/javase/8/docs/api/java/time/ZonedDateTime.html)
- **工程推导：** “现在”应先取得唯一时间线上的 `Instant`；“用户今天”必须再结合用户 `ZoneId`；“是否业务日”还必须结合业务日历。三者不能只用一个字符串或一个 `LocalDateTime` 表达。
- **工程推导：** “今天 18:00 前提交”必须明确这是用户时区、门店时区、交易所时区还是系统时区。缺少时区时应返回“时间语义不完整”，而不是默认为服务器时区。

## 三、Java 时间类型在 Agent 工程中的职责边界

### 3.1 `Clock`：可替换、可测试的当前时间源

- **来源事实：** `Clock` 是当前瞬时、日期和时间的提供者，可代替 `System.currentTimeMillis()` 与默认时区；官方建议通过依赖注入把 `Clock` 传入需要当前时间的代码。[Java SE 8 `Clock`](https://docs.oracle.com/javase/8/docs/api/java/time/Clock.html)
- **来源事实：** `Clock.systemUTC()` 返回使用 UTC 时区的系统时钟；`Clock.fixed(Instant, ZoneId)` 总是返回同一瞬时；`Clock.offset(Clock, Duration)` 可在基础时钟上增加偏移；`Clock.tick(Clock, Duration)` 按指定粒度截断时间。[Java SE 8 `Clock`](https://docs.oracle.com/javase/8/docs/api/java/time/Clock.html)
- **工程推导：** 生产环境应注入单一 `Clock` Bean，测试环境用 `Clock.fixed` 固定时间。业务代码、时间工具和截止时间校验必须共享同一个 `Clock`，避免一次 Agent 运行中出现多个不一致的“现在”。
- **工程推导：** 不建议为了减少工具返回变化而使用分钟级 `Clock.tickMinutes` 判定严格截止时间，因为截断后的当前时间可能延迟识别到期。展示时间可以降精度，授权门禁应使用未截断 `Instant`。

### 3.2 `Instant`：截止时间与事件顺序的统一比较基准

- **来源事实：** `Instant` 表示时间线上的一个瞬时；`Instant.now(Clock)` 从指定时钟取得当前瞬时，`isBefore` 与 `isAfter` 用于比较两个瞬时的先后。[Java SE 8 `Instant`](https://docs.oracle.com/javase/8/docs/api/java/time/Instant.html)
- **工程推导：** 数据库存储和服务间传输的绝对截止时间应优先使用 ISO-8601 `Instant`，例如 `2026-10-28T10:00:00Z`。这样比较时不依赖执行节点的默认时区。
- **工程推导：** “截止时间已过”的边界必须显式定义。若规则是到截止瞬时起禁止执行，则应使用 `!now.isBefore(deadline)`，即 `now == deadline` 也视为过期；不能只使用 `now.isAfter(deadline)`。

### 3.3 `ZonedDateTime`：把绝对瞬时映射为地区时间规则

- **来源事实：** 地区时区可能存在夏令时造成的 gap（本地时间不存在）与 overlap（同一本地时间对应两个偏移）。Java 官方文档明确说明，从本地日期时间转换到瞬时可能因此变得复杂。[Java SE 8 `ZonedDateTime`](https://docs.oracle.com/javase/8/docs/api/java/time/ZonedDateTime.html)
- **来源事实：** `withZoneSameInstant` 更换时区但保留同一瞬时；`withZoneSameLocal` 尽量保留本地日期时间，二者语义不同。[Java SE 8 `ZonedDateTime`](https://docs.oracle.com/javase/8/docs/api/java/time/ZonedDateTime.html)
- **来源事实：** `ZonedDateTime.ofStrict` 会严格校验本地日期时间、偏移和时区 ID 的组合；`ofLocal` 会在 overlap 时尝试采用首选偏移。[Java SE 8 `ZonedDateTime`](https://docs.oracle.com/javase/8/docs/api/java/time/ZonedDateTime.html)
- **工程推导：** 对“纽约时间 2026-11-01 01:30”这类可能重叠的本地时间，工具参数必须带地域 `ZoneId`，必要时还要带明确偏移；无法唯一解析时应要求用户确认，不能让模型任选一个偏移。
- **工程推导：** 展示同一截止瞬时时应使用 `withZoneSameInstant` 或 `instant.atZone(zoneId)`；若错误使用保留本地时间的转换，可能把动作实际截止点移动数小时。

## 四、业务日与截止时间的建模

### 4.1 业务日不是单纯的星期一到星期五

- **来源事实：** Java `Clock`、`Instant`、`ZoneId` 与 `ZonedDateTime` 提供时间源、时间线和时区转换能力，但这些 API 不包含企业节假日、调休、半日营业或临时停业等业务规则。[Java SE 8 `Clock`](https://docs.oracle.com/javase/8/docs/api/java/time/Clock.html)；[Java SE 8 `ZoneId`](https://docs.oracle.com/javase/8/docs/api/java/time/ZoneId.html)
- **工程推导：** 业务日历必须是独立领域数据，至少包含 `calendarId`、适用地区或机构、时区、规则版本、有效期和例外日期。不要把“周末排除”包装成通用业务日算法。
- **工程推导：** Agent 工具返回“下一个业务日”时，应同时返回计算所用的 `calendarId`、`calendarVersion`、`zoneId` 和计算基准 `observedAt`，便于执行前复核。
- **工程推导：** 对金融、物流、客服 SLA 等场景，不同业务线可能共享同一时区但使用不同日历；因此不能仅以 `ZoneId` 选择业务日历。

### 4.2 截止时间应尽早规范化为 `Instant`

建议区分三类输入：

| 用户表达 | 应用需要补齐的语义 | 规范化结果 |
| --- | --- | --- |
| `2026-10-28T10:00:00Z` | 已是绝对时间 | 直接解析为 `Instant` |
| `2026-10-28 18:00，Asia/Shanghai` | 地域时区及 DST 规则 | 转为唯一 `Instant` |
| `下一个业务日下班前` | 基准时间、业务日历、机构时区、下班时间 | 由业务日历服务计算后转为 `Instant` |

- **工程推导：** 模型可以把自然语言解析为候选结构，但应用必须验证字段完整性，再由确定性时间代码完成转换。
- **工程推导：** 一旦截止时间已规范化并持久化为 `Instant`，后续授权判断不应再次让模型解释原始自然语言，否则同一任务重试可能得到不同边界。
- **工程推导：** 若业务日历或时区数据库更新会影响尚未执行的任务，应事先定义“锁定创建时规则版本”还是“执行时按最新规则重算”，并把选择持久化；不能静默改变语义。

## 五、受控时间工具设计

### 5.1 工具只返回事实，不替模型做隐式授权

建议把工具拆为两类：

1. `getCurrentTime`：只读，返回当前 `Instant`、指定地区的本地时间、时区和观察时间。
2. `resolveBusinessDeadline`：只读，根据明确业务日历和规则版本，把业务表达解析为绝对截止 `Instant`。

写操作工具不应接受“明天下午”“月底前”等自然语言截止条件，而应接受已经确定的 `deadlineInstant` 和规则快照标识。

- **来源事实：** Spring AI `ToolContext` 用于把租户 ID、用户 ID、请求范围等非模型数据传给工具；该数据不发送给模型，而是在工具调用时由应用直接交给工具。[Spring AI Tool Calling：Tool Context](https://docs.spring.io/spring-ai/reference/api/tools.html#_tool_context)
- **工程推导：** 用户可信时区、租户业务日历 ID、运行 ID 和授权范围应通过 `ToolContext` 或服务端运行上下文注入，不应让模型在工具参数里自行声明。
- **工程推导：** 模型可以请求查询某个时区，但应用仍需校验该时区是否允许用于当前业务；对于交易截止等权威规则，最终时区应来自服务端配置。

### 5.2 Spring Boot / Spring AI 示例

```java
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZonedDateTime;

import org.springframework.ai.tool.ToolContext;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.stereotype.Component;

/**
 * Agent 时间能力配置。
 *
 * <p>生产环境统一使用 UTC 系统时钟，避免业务代码读取 JVM 默认时区。</p>
 */
@Configuration
public class AgentTimeConfiguration {

    /**
     * 提供应用内唯一的当前时间源。
     *
     * @return 使用 UTC 时区的系统时钟
     */
    @Bean
    public Clock agentClock() {
        return Clock.systemUTC();
    }
}

/**
 * 向模型暴露受控的当前时间事实。
 *
 * <p>用户时区由服务端上下文注入，模型不能通过参数伪造权威业务时区。</p>
 */
@Component
public class AgentTimeTools {

    private final Clock clock;

    public AgentTimeTools(Clock clock) {
        this.clock = clock;
    }

    /**
     * 获取当前绝对时间及用户所在地时间。
     *
     * @param toolContext 服务端注入的可信工具上下文
     * @return 当前时间事实
     */
    @Tool(description = "获取当前时间事实，返回 UTC 瞬时、用户时区和用户本地时间")
    public CurrentTimeResult getCurrentTime(ToolContext toolContext) {
        String userZoneId = (String) toolContext.getContext().get("userZoneId");
        ZoneId zoneId = ZoneId.of(userZoneId);
        Instant now = clock.instant();

        // MAIN 当前瞬时只读取一次，确保同一工具结果内部保持一致。
        return new CurrentTimeResult(now, zoneId.getId(), now.atZone(zoneId));
    }

    /**
     * 当前时间工具的结构化结果。
     *
     * @param instant 当前绝对瞬时
     * @param zoneId 用户地域时区
     * @param localDateTime 当前瞬时在用户时区中的展示值
     */
    public static final class CurrentTimeResult {

        private final Instant instant;
        private final String zoneId;
        private final ZonedDateTime localDateTime;

        public CurrentTimeResult(
                Instant instant,
                String zoneId,
                ZonedDateTime localDateTime) {
            this.instant = instant;
            this.zoneId = zoneId;
            this.localDateTime = localDateTime;
        }

        public Instant getInstant() {
            return instant;
        }

        public String getZoneId() {
            return zoneId;
        }

        public ZonedDateTime getLocalDateTime() {
            return localDateTime;
        }
    }
}
```

**工程推导：** 示例刻意让 `Clock` 成为构造依赖，并在一次工具调用中只读取一次 `clock.instant()`。如果分别调用 `Instant.now()` 与 `ZonedDateTime.now()`，恰逢秒、日或 DST 边界时，返回字段可能来自两个不同瞬时。

### 5.3 截止时间门禁示例

```java
import java.time.Clock;
import java.time.Instant;

import org.springframework.stereotype.Service;

/**
 * 写操作执行前的截止时间门禁。
 *
 * <p>该门禁由应用确定性执行，不采信模型对“是否过期”的文字判断。</p>
 */
@Service
public class DeadlineGate {

    private final Clock clock;

    public DeadlineGate(Clock clock) {
        this.clock = clock;
    }

    /**
     * 校验动作在截止瞬时前仍可执行。
     *
     * @param deadline 已规范化并持久化的绝对截止瞬时
     * @throws IllegalStateException 当前时间等于或晚于截止瞬时时抛出
     */
    public void requireBefore(Instant deadline) {
        Instant now = clock.instant();

        // MAIN 截止瞬时本身不再允许执行，边界规则必须显式写入代码。
        if (!now.isBefore(deadline)) {
            throw new IllegalStateException("操作已超过允许执行的截止时间");
        }
    }
}
```

对应测试应使用固定时钟覆盖三个边界：

```java
Clock before = Clock.fixed(Instant.parse("2026-10-28T09:59:59Z"), ZoneId.of("UTC"));
Clock equal = Clock.fixed(Instant.parse("2026-10-28T10:00:00Z"), ZoneId.of("UTC"));
Clock after = Clock.fixed(Instant.parse("2026-10-28T10:00:01Z"), ZoneId.of("UTC"));
```

- **来源事实：** `Clock.fixed` 始终返回固定瞬时，官方明确说明它适合测试。[Java SE 8 `Clock.fixed`](https://docs.oracle.com/javase/8/docs/api/java/time/Clock.html#fixed-java.time.Instant-java.time.ZoneId-)
- **工程推导：** 测试不能只覆盖“明显过期”和“明显未过期”，必须覆盖恰好等于截止时间的行为，否则生产代码可能在 `isAfter` 与 `!isBefore` 之间出现边界歧义。

## 六、确定性校验流程

对任何带截止时间的 Agent 写操作，建议执行以下固定流程：

1. 从运行记录读取持久化的 `deadlineInstant`、`calendarId`、`calendarVersion` 和权威 `zoneId`。
2. 从同一个注入式 `Clock` 读取一次 `nowInstant`。
3. 使用代码判断 `nowInstant` 是否早于 `deadlineInstant`。
4. 校验任务状态、权限、幂等键和业务版本；这些条件不交给模型决定。
5. 执行写操作，并把 `evaluatedAt`、截止时间、规则版本与校验结果写入审计记录。
6. 如果需要给用户解释，再让模型基于结构化事实生成自然语言说明，但模型说明不能反向覆盖门禁结果。

**工程推导：** 应把“解释”和“判定”分开：模型可以解释为什么失败，应用代码决定是否失败。这样即使模型措辞变化，同一输入和同一固定时钟仍得到相同执行结果。

## 七、MCP 时间工具的补充约束

- **来源事实：** MCP 工具定义包含名称、描述和输入 Schema，客户端通过 `tools/call` 发送工具名与参数；工具可返回结构化内容，并可提供输出 Schema 供结果校验。[MCP Tools 规范 2025-06-18](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)
- **来源事实：** MCP 规范要求客户端把工具 annotations 视为不可信，除非它们来自可信服务器；规范还建议保持人在回路中，使用户能够拒绝工具调用。[MCP Tools 规范 2025-06-18](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)
- **工程推导：** 远程 MCP 时间工具不应仅返回格式化字符串，至少应结构化返回 `instant`、`zoneId`、`observedAt`、`source`，业务日工具还应返回 `calendarId` 与 `calendarVersion`。
- **工程推导：** MCP 工具声称“当前时间”并不自动成为可信事实。客户端应只允许受信任服务器提供权威时间，并在本地校验输出 Schema、时区 ID、时间格式和允许的最大时钟偏差。
- **工程推导：** 对高风险写操作，MCP 时间查询结果只能作为输入事实之一，最终截止门禁仍应在拥有业务状态与授权上下文的应用边界执行。

## 八、常见错误与风险

| 错误做法 | 主要风险 | 建议 |
| --- | --- | --- |
| 直接问模型“现在几点” | 模型可能依据过期上下文或生成错误时间 | 调用受控时间工具 |
| 使用 `LocalDateTime.now()` | 隐式依赖 JVM 默认时区，难以测试 | 注入 `Clock`，先取 `Instant` |
| 只保存 `2026-10-28 18:00` | 缺失时区，无法唯一映射到时间线 | 同时保存 `ZoneId`，规范化为 `Instant` |
| 用 `UTC+8` 代替地域时区 | 无法表达地区历史与未来规则变化 | 使用 `Asia/Shanghai` 等地域 `ZoneId` |
| 让模型判断是否过期 | 同一事实可能产生不同结论 | 使用 `Instant` 比较做硬门禁 |
| 把工作日等同于周一至周五 | 忽略节假日、调休和机构差异 | 使用版本化业务日历 |
| 多次读取“现在”组装一个结果 | 跨边界时字段互相矛盾 | 一次读取 `Instant`，派生其他字段 |
| 测试依赖真实系统时间 | 测试不稳定、边界难复现 | 使用 `Clock.fixed` |
| 仅在提示词写入当前日期 | 长运行后时间快照过期 | 执行前重新读取受控时钟 |
| 远程时间工具无来源元数据 | 无法审计或判断可信度 | 返回来源、观察时间和规则版本 |

## 九、适用场景与不适用场景

### 适用场景

- 订单支付、报价、优惠券、审批等有硬截止时间的写操作；
- 跨时区提醒、预约、SLA 计算与定时任务；
- 需要暂停恢复、重试或回放的长运行 Agent；
- 依赖交易日、营业日、节假日或机构日历的流程；
- 需要对时间判定进行审计和可重复测试的生产系统。

### 不适用或需要谨慎的场景

- 纯内容创作中“春天”“晚上”等模糊时间表达，不一定值得引入严格日历模型；
- 极低风险的展示性时间可以简化，但仍不应冒充权威业务截止时间；
- 纳秒级交易排序、分布式一致时间或合规授时场景，仅靠 JVM `Clock.systemUTC()` 不足，还需要专门的时钟同步、可信授时和漂移监控方案。该部分超出本次官方资料范围，本文不作确定结论。

## 十、面向生产落地的检查清单

1. 是否所有“现在”都来自注入式 `Clock`，而非模型或散落的静态 `now()`？
2. 是否把绝对时间保存为 `Instant`，并单独保存解释该时间所需的地域 `ZoneId`？
3. 是否明确“截止瞬时本身允许还是禁止执行”？
4. 是否把业务日历作为版本化领域规则，而非简单周末判断？
5. 是否由服务端提供可信用户时区、租户日历和运行上下文？
6. 是否在写工具执行前重新做确定性截止校验？
7. 是否用 `Clock.fixed` 覆盖截止前、截止点、截止后三个测试边界？
8. 是否测试 DST gap、overlap 和跨日边界？
9. 是否持久化 `evaluatedAt`、规则版本和门禁结果供审计？
10. 是否把模型生成的解释与应用执行判定严格分离？

## 十一、总结

**工程推导：时间语义是 Agent 的外部事实依赖，不是语言模型的内生能力。** 一个可靠的 Agent 时间架构，应以 `Clock` 提供可替换的当前时间，以 `Instant` 形成统一比较基准，以 `ZoneId`/`ZonedDateTime` 解释地区时间，以版本化业务日历表达企业规则，并在写操作边界执行确定性截止校验。

Spring AI 的工具边界让应用能够把当前时间作为受控事实提供给模型；Java `java.time` 提供了可测试的时间源和明确的时区转换语义；MCP Tools 规范则提供了远程工具的结构化契约与安全边界。三者结合后的关键不是让模型“更懂时间”，而是让模型无法绕过应用对时间事实和执行权限的确定性判断。

## 十二、官方参考资料

1. [Spring AI Reference：Tool Calling](https://docs.spring.io/spring-ai/reference/api/tools.html)
2. [Java SE 8 API：Clock](https://docs.oracle.com/javase/8/docs/api/java/time/Clock.html)
3. [Java SE 8 API：Instant](https://docs.oracle.com/javase/8/docs/api/java/time/Instant.html)
4. [Java SE 8 API：ZoneId](https://docs.oracle.com/javase/8/docs/api/java/time/ZoneId.html)
5. [Java SE 8 API：ZonedDateTime](https://docs.oracle.com/javase/8/docs/api/java/time/ZonedDateTime.html)
6. [Model Context Protocol：Tools（2025-06-18）](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)
