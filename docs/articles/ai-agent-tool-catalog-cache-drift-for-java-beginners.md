---
title: AI Agent 工具目录缓存入门：工具变了，别让旧能力描述继续驱动调用
description: 面向 Java 与 Spring Boot 开发者，讲清 Agent 工具目录缓存、能力漂移、版本校验与失效策略，避免模型根据过期工具定义发起错误调用。
date: 2026-10-17
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - MCP
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI Agent 工具目录缓存入门：工具变了，别让旧能力描述继续驱动调用

## 一、背景：工具“还能调用”，不代表描述还是最新的

Agent 通常不是把所有业务逻辑写进 Prompt，而是把查询订单、创建工单、发送通知等能力注册成工具。模型看到工具名称、描述和参数 Schema 后，选择一个工具并生成参数；应用再负责找到工具、校验参数、执行操作并把结果交回模型。

问题在于，工具目录往往会被缓存：服务启动时加载一次、会话开始时加载一次，或者由 MCP 客户端保存一段时间。当工具的参数、权限、租户范围或下游地址发生变化时，缓存里的旧描述仍然可能被发送给模型。

这就是“能力漂移”：模型依据的工具定义，和执行器实际接受的工具定义已经不是同一份契约。

典型事故如下：

1. `create_ticket` 的 `priority` 从自由文本改成枚举，旧缓存仍然提示模型可以传任意字符串。
2. 某个租户撤销了 `refund_order` 权限，但会话缓存仍把退款工具展示给模型。
3. MCP 服务重新部署后工具 Schema 变了，旧客户端继续按旧参数调用。
4. 灰度版本只在部分实例上生效，同一会话前后两次调用使用了不同目录。

工具目录缓存不是单纯的性能优化，它会影响正确性、安全性和可审计性。

## 二、先理解三个对象

### 1. 工具定义

工具定义是发给模型的“可用能力说明”，至少包括：

| 字段 | 含义 | 是否应该参与版本判断 |
| --- | --- | --- |
| `name` | 工具的稳定标识 | 是 |
| `description` | 模型理解工具用途的文字 | 是 |
| `inputSchema` | 参数类型、必填项、枚举和约束 | 是 |
| `policy` | 调用主体、租户、风险等级等执行策略 | 是 |
| `source` | 工具来自哪个服务或版本 | 是 |

Spring AI 官方文档把工具调用拆成“定义工具、让模型提出调用、应用执行、把结果返回模型”的链路；模型不会直接访问工具背后的 API，真正的执行责任在应用侧。因此，缓存只能缓存描述，不能替代执行时的权限和参数校验。

### 2. 工具目录

工具目录是某个执行范围内可见工具定义的集合。例如一个客服 Agent 可能只看到：

```text
查询客户 -> 查询订单 -> 创建售后工单
```

同一个系统里的财务 Agent 可能看到退款和对账工具。目录应与租户、用户身份、业务场景和当前策略绑定，不能做成所有请求共享的一份全局列表。

### 3. 能力漂移

能力漂移不是“缓存没命中”这么简单，而是以下任一项发生变化：

- 工具名称或参数 Schema 变化；
- 工具描述改变，导致模型选择倾向改变；
- 工具所在服务或版本改变；
- 当前主体的授权范围改变；
- 工具的风险策略、审批要求或数据范围改变。

其中，权限变化和风险策略变化不能只靠缓存过期解决，必须在执行前重新判断。

## 三、适用与不适用场景

适合建立目录缓存的场景：

- 工具来自多个 MCP 服务或业务模块，发现工具本身需要网络请求；
- 工具目录变化频率低，但 Agent 请求量较大；
- 需要通过目录版本把一次运行绑定到稳定的能力集合；
- 只读工具很多，实时重新发现会明显增加延迟。

不适合只依赖缓存的场景：

- 高风险写操作，如退款、转账、删除和发信；
- 权限变化必须立即生效的系统；
- 工具 Schema 尚未稳定的开发阶段；
- 工具发现服务没有稳定版本、更新时间或变更通知能力。

这些场景仍可以缓存“候选工具名称”，但执行器必须重新加载或复核关键契约。

## 四、工程设计：把目录当成有版本的快照

一个简单且容易落地的模型是：每次构建目录时生成 `catalogVersion`，并为每个工具生成 `definitionDigest`。

```java
/**
 * Agent 在一次运行中使用的工具目录快照。
 * <p>它只描述模型可见的能力集合，不能替代执行时的授权、参数和业务校验。</p>
 */
public record ToolCatalogSnapshot(
        String catalogVersion,
        Map<String, String> toolDefinitionDigests,
        Instant createdAt,
        String subjectId,
        String tenantId) {
}
```

目录摘要应由稳定序列化后的工具定义计算，而不是只对工具名称做摘要。至少把名称、描述、输入 Schema、工具来源和策略版本纳入摘要。

### 1. 缓存键必须包含执行范围

不要使用 `agent-tools` 作为所有请求共用的缓存键。更合理的键包含：

```text
tenantId + subjectId + agentType + policyVersion + toolSourceVersion
```

这样，用户权限变化或租户策略变化时可以自然地产生新目录。为了让撤权更快生效，仍应配合主动失效，而不是只等待 TTL。

### 2. 运行开始时固定目录版本

一次 Agent 运行开始时，记录：

```text
runId
catalogVersion
每个工具的 definitionDigest
policyVersion
```

后续模型循环都使用这份快照，避免一次运行中目录前后不一致。若发现工具目录已经失效，应停止当前循环，重新构建目录并重新规划，而不是悄悄把新 Schema 塞进旧对话。

### 3. 执行前再做确定性闸门

下面的代码是业务编排层示意。具体 Spring AI 版本的扩展点和配置方式应以项目锁定版本文档为准。

```java
/**
 * 工具调用执行闸门。
 * <p>负责阻止旧目录、旧权限和旧参数直接进入业务服务。</p>
 */
public final class ToolExecutionGate {

    /**
     * 执行一次模型提出的工具调用。
     *
     * @param run  当前 Agent 运行及其目录快照
     * @param call 模型提出的工具名称和参数
     * @return 工具执行结果
     * @throws ToolCatalogStaleException 目录或工具定义已经过期
     * @throws ToolPermissionDeniedException 当前主体无权调用工具
     */
    public ToolResult execute(AgentRun run, ToolCall call) {
        ToolDefinition current = catalogRepository.findCurrent(
                run.tenantId(), call.name());

        // MAIN：旧运行可以被恢复，但不能绕过当前目录和当前授权。
        if (!run.catalogSnapshot().matches(call.name(), current.definitionDigest())) {
            throw new ToolCatalogStaleException(call.name(), run.runId());
        }

        permissionService.check(run.subjectId(), run.tenantId(), current);
        inputValidator.validate(call.arguments(), current.inputSchema());
        return toolRegistry.execute(current, call.arguments());
    }
}
```

这里有两个容易混淆的边界：

- 目录版本校验回答“模型看到的工具定义是否仍然是当前定义”；
- 权限校验回答“当前主体现在是否允许执行”。

前者可以帮助发现能力漂移，后者必须在每次调用前执行，不能因为目录命中缓存就跳过。

## 五、缓存失效策略怎么选

| 策略 | 优点 | 风险 | 适合场景 |
| --- | --- | --- | --- |
| 固定 TTL | 简单，容易上线 | TTL 内可能继续使用旧定义 | 低风险只读工具 |
| 主动失效 | 变更后传播快 | 需要可靠通知链路 | 多实例、权限或策略变化 |
| 版本校验 | 运行可审计，发现漂移明确 | 需要维护版本和摘要 | 长任务、可恢复任务 |
| 执行前实时发现 | 最新 | 延迟、依赖和故障放大 | 高风险或强一致工具 |

实践中可以组合使用：只读工具采用 TTL 加版本校验，高风险工具采用短 TTL 或实时复核；所有工具都在执行前做权限和业务条件检查。

如果工具发现服务支持变更通知，收到通知后应让相关目录失效。MCP 版本和服务器能力差异较大，是否支持具体通知机制必须查阅当前协议版本与服务实现，不能假定所有 MCP 服务都能主动推送工具变更。

## 六、常见坑

### 1. 只缓存工具名称

工具名没变，不代表参数和含义没变。至少缓存定义摘要，并在变更时递增版本。

### 2. 目录缓存和权限缓存共用 TTL

工具描述可以短时间复用，权限撤销却可能要求立即生效。两者必须分开治理。

### 3. 发现到工具后就直接注册执行

发现结果是外部输入。工具注册层仍要检查来源、允许列表、Schema 大小、风险等级和租户范围。

### 4. 目录变化后继续沿用旧对话

旧对话中的工具调用意图可能基于旧 Schema。稳妥做法是记录失效原因，重新生成目录，并把必要的业务事实以结构化状态传给下一轮，而不是把整段旧消息无限拼接。

### 5. 只测试缓存命中率

缓存命中率高不等于系统正确。至少测试 Schema 变化、权限撤销、灰度版本、目录服务超时、恢复旧运行和并发失效。

## 七、实践建议

建议按以下顺序落地：

1. 先为每个工具定义稳定名称、输入 Schema、风险等级和来源。
2. 为目录生成版本和工具定义摘要，并将其写入 Agent 运行记录。
3. 先缓存低风险只读工具，保留执行前权限校验。
4. 对目录变更增加主动失效或版本探测，再扩大缓存范围。
5. 目录失效时让运行进入明确的“需要重新规划”状态，记录原因码。
6. 在审计和观测中记录 `catalogVersion`、`definitionDigest`、工具调用 ID 和失效原因。

Spring AI 2.x 文档将工具调用循环作为 `ToolCallingAdvisor` 的一部分，并提供工具搜索相关能力；但项目若使用 Spring AI 1.x 或直接调用 `ChatModel`，工具循环和执行控制方式不同。不要把文章示例中的类名直接当作跨版本兼容代码，升级前应核对项目实际依赖和官方升级说明。

## 八、小结

工具目录缓存解决的是发现成本，不是安全和正确性的终点。一个可上线的 Agent 至少要做到：运行开始固定目录快照，工具定义变化可被识别，执行前重新校验权限与业务条件，目录失效后停止旧循环并重新规划。

只要记住一句话：**模型看到的是能力描述，应用执行的必须是经过当前版本和当前权限复核后的能力。**

## 参考资料

- [Spring AI Tool Calling 官方文档](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Spring AI ToolCallingAdvisor 官方文档](https://docs.spring.io/spring-ai/reference/api/tools/tool-calling-advisor.html)
- [Spring AI Tool Search Tool 官方文档](https://docs.spring.io/spring-ai/reference/api/tools/tool-search-tool.html)
- [Spring AI 升级说明](https://docs.spring.io/spring-ai/reference/upgrade-notes.html)
- [Model Context Protocol 官方规范](https://modelcontextprotocol.io/specification/)
