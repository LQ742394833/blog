---
title: Spring AI 结构化输出 Schema 演进入门：DTO 改字段时别让新旧任务一起崩
description: 面向 Java 与 Spring Boot 初学者，讲清 AI 结构化输出契约的版本标识、兼容变更、显式迁移、灰度发布与历史结果回放。
date: 2026-08-13
tags:
  - Spring AI
  - 结构化输出
  - JSON Schema
  - Java
  - 契约治理
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L3-进阶
articleType: deep-dive
---

# Spring AI 结构化输出 Schema 演进入门：DTO 改字段时别让新旧任务一起崩

结构化输出能让模型返回符合 Java DTO 的 JSON，却不能保证 DTO 永远不变。今天把 `priority` 从字符串改成枚举，明天新增必填的 `riskLevel`，在线请求也许立即使用新结构，但消息队列、批处理结果、缓存和历史审计记录里仍可能保存旧 JSON。

本文用“工单分类”场景讲清一条工程边界：**JSON Schema 负责约束某一版本的输出形状，Schema 演进负责让多个版本安全共存和迁移。** 示例中的版本注册、迁移器与发布流程属于应用层设计，不是 Spring AI 自动提供的版本中心。

## 背景与问题

假设第一版模型输出如下：

```json
{
  "schemaVersion": 1,
  "category": "账号问题",
  "priority": "high",
  "reason": "用户无法登录"
}
```

业务升级后，希望第二版增加置信度，并把优先级统一为大写枚举：

```json
{
  "schemaVersion": 2,
  "category": "账号问题",
  "priority": "HIGH",
  "confidence": 0.92,
  "reason": "用户无法登录"
}
```

如果直接把 Java record 从 V1 改成 V2，会出现三类问题：

1. 旧结果缺少 `confidence`，回放时无法满足新业务约束；
2. 新模型返回 `HIGH`，旧消费者可能只认识 `high`；
3. 灰度期间不同实例使用不同 DTO，同一条消息在不同节点表现不一致。

这些不是“多重试一次模型”能解决的问题，而是生产者、消费者与持久化数据之间的契约演进问题。

## 核心概念：先分清三种校验

| 校验层次 | 回答的问题 | 典型手段 |
| --- | --- | --- |
| 语法校验 | 返回内容是不是合法 JSON | JSON 解析器 |
| Schema 校验 | 字段、类型、必填项是否符合当前版本 | JSON Schema、Spring AI 结构化输出 |
| 业务校验 | 置信度范围、枚举含义、跨字段关系是否正确 | Bean Validation、领域规则 |

Spring AI 的结构化输出转换器可以根据 Java 类型生成 JSON Schema，并将模型结果转换为对象。提供商原生结构化输出还能把 Schema 交给支持该能力的模型接口。不过，无论约束发生在提示词侧还是提供商侧，它描述的都是**当前这一次请求使用的结构**，不会替你迁移数据库里的 V1 JSON。

### 什么是兼容变更

“兼容”必须说明方向：

- **新消费者读取旧数据**：向后兼容；
- **旧消费者读取新数据**：向前兼容。

新增可选字段通常容易保持兼容；删除字段、重命名字段、改变类型、收紧必填约束和修改枚举值通常需要新版本。JSON Schema 对对象属性和必填字段的表达很明确，但是否允许未知属性由 `additionalProperties` 等约束决定，不能只凭经验判断兼容性。

## 适用场景与不适用场景

适合建立 Schema 版本治理的场景：

- AI 输出会进入数据库、消息队列、缓存或审计存储；
- 存在异步任务，生成与消费可能相隔数小时甚至数天；
- 多个服务或多个部署版本共同消费同一种 AI 结果；
- 输出会驱动派单、审批、风控等后续自动化。

不必上完整版本体系的场景：

- 一次性页面摘要，结果不持久化也不被其他程序消费；
- 原型阶段，数据允许整体清空且没有外部消费者；
- 完全开放式文本，不存在稳定的机器契约。

版本治理不能修正模型事实错误，也不能替代业务校验。一个完全符合 V2 Schema 的工单分类，仍可能把真实的支付问题错误识别成账号问题。

## 工程落地：版本化 DTO，而不是覆盖旧类

第一步是保留旧 DTO，并为新版本建立独立类型。不要让同一个类名在不同提交中悄悄改变语义。

```java
/**
 * 工单分类结果第一版，用于读取历史结果和执行显式迁移。
 * 该版本的优先级使用小写字符串，不能直接用于新版派单规则。
 */
public record TicketClassificationV1(
        int schemaVersion,
        String category,
        String priority,
        String reason
) {
}
```

```java
/**
 * 工单分类结果第二版，作为当前在线业务使用的标准契约。
 * 置信度取值范围由业务校验负责，Schema 合法不代表分类事实正确。
 */
public record TicketClassificationV2(
        int schemaVersion,
        String category,
        Priority priority,
        double confidence,
        String reason
) {
}

/**
 * 工单优先级枚举，枚举值属于对外契约，修改前必须评估历史数据兼容性。
 */
public enum Priority {
    LOW,
    MEDIUM,
    HIGH
}
```

`schemaVersion` 应由服务端校验，不能因为模型写了 `2` 就认定其内容属于 V2。版本号与实际 DTO、Schema、提示词版本应在服务端形成明确映射。

## 用 Spring AI 生成当前版本结果

下面示例使用 `ChatClient` 的 `.entity()` 将结果映射为 V2。具体依赖坐标和原生结构化输出开关会随 Spring AI 版本变化，应以当前项目锁定版本的官方文档为准。

```java
/**
 * 工单分类服务，只生成当前发布版本的结构化结果。
 * 历史版本读取和迁移由独立的契约迁移流程负责。
 */
@Service
public class TicketClassificationService {

    private final ChatClient chatClient;
    private final Validator validator;

    public TicketClassificationService(ChatClient.Builder builder, Validator validator) {
        this.chatClient = builder.build();
        this.validator = validator;
    }

    /**
     * 根据用户描述生成第二版工单分类结果。
     * @param userContent 用户提交的工单描述
     * @return 已通过结构转换和业务约束校验的第二版结果
     */
    public TicketClassificationV2 classify(String userContent) {
        TicketClassificationV2 result = chatClient.prompt()
                .system("""
                        你负责工单分类。schemaVersion 必须返回 2。
                        priority 只能是 LOW、MEDIUM、HIGH。
                        confidence 必须在 0 到 1 之间。
                        无法判断时降低 confidence，不得编造工单中不存在的事实。
                        """)
                .user(userContent)
                .call()
                .entity(TicketClassificationV2.class);

        // MAIN: 结构转换成功后仍执行确定性的业务校验，模型不能自行证明结果有效。
        Set<ConstraintViolation<TicketClassificationV2>> violations = validator.validate(result);
        if (!violations.isEmpty()) {
            throw new ConstraintViolationException(violations);
        }
        if (result.schemaVersion() != 2) {
            throw new IllegalStateException("模型返回的 Schema 版本与当前契约不一致");
        }
        return result;
    }
}
```

生产环境还应保存 `schemaVersion`、提示词版本、模型标识和生成时间。模型标识用于问题追踪，不应被误当作稳定能力承诺；模型可用性和结构化输出支持情况应以提供商当前官方文档为准。

## 显式迁移旧结果

历史 JSON 应先按它声明的版本反序列化，再迁移为当前领域对象。不要先尝试 V2，失败后静默改用 V1；那会掩盖损坏数据和未知版本。

```java
/**
 * 工单分类契约迁移器，将已识别的历史版本转换为当前版本。
 * 未登记版本必须直接失败，避免错误解释数据含义。
 */
@Component
public class TicketClassificationMigrator {

    private final ObjectMapper objectMapper;

    public TicketClassificationMigrator(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper.copy()
                .enable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES);
    }

    /**
     * 将持久化的分类结果迁移为第二版。
     * @param json 历史分类结果原始 JSON
     * @return 语义已转换的第二版分类结果
     * @throws JsonProcessingException JSON 无法按声明版本解析时抛出
     */
    public TicketClassificationV2 migrate(String json) throws JsonProcessingException {
        JsonNode root = objectMapper.readTree(json);
        int schemaVersion = root.required("schemaVersion").intValue();

        if (schemaVersion == 2) {
            return objectMapper.treeToValue(root, TicketClassificationV2.class);
        }
        if (schemaVersion != 1) {
            throw new IllegalArgumentException("不支持的工单分类 Schema 版本：" + schemaVersion);
        }

        TicketClassificationV1 source = objectMapper.treeToValue(root, TicketClassificationV1.class);
        // MAIN: 优先级大小写变化属于语义迁移，必须在版本迁移器中显式表达。
        return new TicketClassificationV2(
                2,
                source.category(),
                Priority.valueOf(source.priority().toUpperCase(Locale.ROOT)),
                0.0,
                source.reason()
        );
    }
}
```

示例把无法从 V1 推导的 `confidence` 设为 `0.0`，这是“未知置信度”的明确业务约定，不是通用默认值。若业务不能接受该含义，就应把记录标记为“待重新评估”，而不是伪造一个看似合理的分数。

## 发布流程：先让消费者兼容，再切生产者

推荐按顺序发布：

1. 固化 V1、V2 DTO 与测试样本，明确哪些变化需要迁移；
2. 先发布能够读取 V1 和 V2 的消费者；
3. 用历史样本执行迁移测试和业务回归测试；
4. 小流量启用 V2 生产者，记录解析失败率、迁移失败率和业务指标；
5. 确认队列、缓存与旧实例不再依赖 V1 后，再停止生成 V1；
6. 历史数据是否离线重写，按审计、存储和回放要求单独决策。

不要只比较“JSON 能否解析”。灰度阶段至少要检查分类准确率、低置信度比例、人工改派率和下游拒绝率，避免技术格式升级造成业务质量退化。

## 测试策略

契约测试至少覆盖：

- V1 样本能被 V1 DTO 严格读取并迁移到 V2；
- V2 样本能直接读取，未知字段按既定策略处理；
- 未知版本、缺少版本、非法枚举必须失败；
- 每个枚举值和边界值都有固定样本；
- 当前模型生成结果通过 Schema 与业务校验；
- 迁移前后的业务含义一致，无法推导的字段有明确状态。

可以把脱敏后的真实历史样本作为“黄金文件”纳入测试。修改 DTO、提示词或模型配置时都回放这些样本，比只写一个理想 JSON 更容易发现兼容问题。

## 常见坑

### 只给提示词加版本号

提示词版本用于追踪生成逻辑，Schema 版本用于解释数据结构。两者相关但不能互相替代；同一 Schema 可能经历多次提示词优化。

### 把新增字段一律设为可空

这会让反序列化看起来兼容，却把“旧版本没有该字段”和“模型漏填该字段”混成一种状态。应通过版本迁移明确区分，而不是层层判空。

### 原地修改枚举值

枚举不仅存在于 Java 代码，还可能存在于数据库、消息、缓存和报表中。重命名 `URGENT` 为 `HIGH` 属于契约变化，需要显式映射。

### 关闭未知字段失败后就认为兼容

Jackson 的未知字段处理只是反序列化策略。忽略新字段能提高部分向前兼容性，也可能悄悄丢失下游必须理解的信息。关键链路应根据契约选择严格或宽松策略，并用测试固定下来。

### 只升级在线接口，忘记异步结果

批处理、队列重试、人工复核和审计回放往往比在线请求存活更久。发布前必须盘点所有持久化副本和消费者。

## 实践建议

1. 只要结构化结果会持久化，就从第一版开始写入显式 `schemaVersion`；
2. 破坏性变化创建新 DTO，不覆盖旧 DTO，也不依靠静默默认值假装兼容；
3. 将 Schema、提示词、模型配置和业务校验分别版本化，日志中记录它们的组合；
4. 先升级消费者，再升级生产者，灰度期间同时观察技术指标和业务指标；
5. 未知版本立即失败并进入可观测的人工处理流程，不要猜测其结构；
6. 对长期保存的 AI 结果保留原始 JSON，迁移结果另存版本和迁移时间，满足审计与重放需要。

## 总结

结构化输出解决的是“这一次模型能否按约定返回”，Schema 演进解决的是“约定变化后，历史数据和多个服务还能否正确协作”。对 Java / Spring Boot 项目来说，最稳妥的做法是保留版本化 DTO、严格识别版本、显式迁移语义、先升级消费者再切换生产者，并用真实历史样本持续回放。

当新增字段无法从旧数据推导时，应让“不知道”成为明确业务状态，而不是用 `null`、空字符串或随意默认值把问题藏起来。

## 参考资料

- [Spring AI 官方文档：Structured Output Converter](https://docs.spring.io/spring-ai/reference/api/structured-output-converter.html)
- [Spring AI 官方文档：OpenAI Chat](https://docs.spring.io/spring-ai/reference/api/chat/openai-chat.html)
- [JSON Schema 官方教程：Object](https://json-schema.org/understanding-json-schema/reference/object)
- [Jackson Databind 官方资料：Deserialization Features](https://github.com/FasterXML/jackson-databind/wiki/Deserialization-Features)
