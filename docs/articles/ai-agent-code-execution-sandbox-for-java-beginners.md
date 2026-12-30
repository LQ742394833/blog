---
title: AI Agent 代码执行工具沙箱入门：别让模型生成的脚本直接跑在应用服务器
description: 以 Spring Boot 为例拆分代码生成与隔离执行，建立资源、网络、文件和权限边界。
date: 2026-09-10
tags:
  - AI Agent
  - LLM
  - Spring AI
  - Tool Calling
  - 沙箱安全
category: 工具调用与执行边界
domain: tool-calling-execution
level: L2-实战
articleType: practice
---

# AI Agent 代码执行工具沙箱入门：别让模型生成的脚本直接跑在应用服务器

让 Agent 执行一小段 Python 来分析 CSV、转换文件或验证公式，确实能显著提高任务完成率。但如果后端收到模型生成的代码后，直接调用 `Runtime.exec` 或 `ProcessBuilder` 在 Spring Boot 所在服务器执行，模型的一次误判、间接提示注入，甚至普通的死循环，都可能变成真实的主机事故。

正确的工程思路不是“相信模型只会生成安全代码”，而是把代码视为不可信输入：Spring Boot 只负责提交受限任务，真正执行发生在一次性的隔离环境中，并由系统而不是模型决定权限、网络、文件和资源上限。

## 背景：代码工具放大了 Agent 的能力，也放大了风险

普通 Tool Calling 通常调用一个边界明确的 Java 方法，例如“查询订单”或“创建工单”。代码执行工具却允许模型组合语言本身能表达的任意操作，其实际能力取决于运行进程拿到了什么权限。

如果代码与业务服务运行在同一进程或同一宿主机用户下，可能出现：

- 读取应用配置、环境变量、云凭据或挂载目录；
- 访问数据库、内网管理接口和云元数据服务；
- 删除或覆盖宿主机文件；
- 通过死循环、内存膨胀、进程爆炸耗尽资源；
- 把工具输出伪装成指令，诱导 Agent 继续执行高风险动作。

Spring AI 的 Tool Calling 负责向模型描述工具、接收调用请求并执行回调，但它不会自动替业务系统建立操作系统级沙箱。工具回调仍然运行在应用提供的执行边界内，因此隔离责任属于你的系统设计。

## 核心概念：沙箱不是一个开关，而是一组边界

可以把安全代码执行拆成五层：

| 边界 | 应由谁决定 | 典型约束 |
| --- | --- | --- |
| 输入边界 | 业务后端 | 语言、脚本大小、输入文件类型、任务用途 |
| 身份边界 | 隔离执行器 | 非 root 用户、禁止提权、最小 Linux capabilities |
| 资源边界 | 容器或调度平台 | CPU、内存、进程数、执行时限、输出大小 |
| 访问边界 | 平台与网络策略 | 只读输入、临时输出目录、默认无网络、禁止宿主机挂载 |
| 结果边界 | 业务后端 | 结构化状态、截断日志、产物校验、输出仍按不可信数据处理 |

这里最重要的原则是：模型只能提交“想执行什么”，不能决定“以什么权限执行”。镜像、用户、挂载、网络、资源额度和超时时间必须由服务端固定策略产生。

## 适用场景与不适用场景

适合使用代码执行沙箱的场景包括：

- 对用户上传的 CSV、JSON 等数据做临时统计；
- 在受限依赖集合中运行计算脚本；
- 生成图表或转换一次性文件；
- 在测试数据上验证算法或公式。

以下场景不应先上通用代码执行：

- 只是查询订单、库存、天气等固定业务能力，应该提供窄接口工具；
- 需要直接操作生产数据库或生产文件系统，应由受审计的业务命令完成；
- 必须访问大量内网服务，通用沙箱很难维持最小权限；
- 无法接受异步执行、资源限制和结果审查的强实时链路。

如果十个明确的领域工具就能解决问题，不要用一个“万能 Python 工具”替代它们。代码执行更适合开放式计算，不适合绕过业务 API。

## 工程落地：把 Agent 与执行环境彻底分开

推荐链路如下：

```text
用户目标
  -> Agent 生成代码执行请求
  -> Spring Boot 校验任务类型与输入引用
  -> 隔离执行服务创建一次性容器或 Pod
  -> 受限环境执行并生成结构化结果
  -> Spring Boot 校验、截断和持久化结果
  -> Agent 将结果当作外部观察继续推理
```

不要让工具参数直接包含镜像名、宿主机路径、网络模式或启动参数。下面的请求只表达业务允许模型选择的内容：

```java
/**
 * 代码执行请求：只描述待运行代码和受控输入，不暴露基础设施参数。
 *
 * @param language 允许的脚本语言标识
 * @param sourceCode 待执行的源代码
 * @param inputObjectKeys 已授权输入对象的引用列表
 */
public record CodeExecutionRequest(
    String language,
    String sourceCode,
    List<String> inputObjectKeys
) {
}

/**
 * 隔离执行网关：负责把业务请求提交到独立执行平台。
 */
public interface SandboxExecutionGateway {

    /**
     * 提交一次受限代码任务。
     *
     * @param runId Agent 运行标识，用于审计和关联结果
     * @param request 已通过业务校验的执行请求
     * @return 异步任务标识，不代表代码已经执行成功
     */
    String submit(String runId, CodeExecutionRequest request);
}
```

Spring AI 工具方法位于编排层，只做业务校验和任务提交，不在方法里启动本地解释器：

```java
/**
 * Agent 代码工具：将开放式计算请求交给隔离执行服务。
 */
@Component
public class AgentCodeTool {

    private static final int MAX_SOURCE_LENGTH = 20_000;

    private final SandboxExecutionGateway sandboxExecutionGateway;

    /**
     * 创建代码执行任务。
     *
     * @param runId 当前 Agent 运行标识
     * @param request 模型生成的受限执行请求
     * @return 可供后续查询的任务标识
     */
    @Tool(description = "在隔离环境中执行受限 Python 数据处理任务")
    public String execute(String runId, CodeExecutionRequest request) {
        if (!"python".equals(request.language())) {
            throw new IllegalArgumentException("当前仅允许执行 Python 数据处理任务");
        }
        if (request.sourceCode().length() > MAX_SOURCE_LENGTH) {
            throw new IllegalArgumentException("代码长度超过 20000 个字符");
        }

        // MAIN：这里只提交任务，禁止在 Spring Boot 进程或宿主机直接解释模型代码。
        return sandboxExecutionGateway.submit(runId, request);
    }
}
```

长度限制必须结合执行服务的真实容量确定。这里的 `20_000` 是示例策略，不是 Spring AI 默认值，也不应被当成所有系统的推荐值。

## 隔离执行环境应该固定哪些策略

以一次性容器或 Kubernetes Job 为例，至少固定以下约束：

1. **固定、最小化镜像**：模型不能选择镜像或安装任意依赖；镜像按摘要固定并经过漏洞扫描。
2. **非 root 执行**：禁止特权模式、禁止提权，移除不需要的 capabilities。
3. **只读根文件系统**：输入以只读方式提供，输出只允许写入独立临时卷；不得挂载 Docker socket、宿主机根目录或应用配置目录。
4. **默认禁止网络**：确需联网时，通过明确域名代理或专用出口开放，不把任意 URL 访问权交给脚本。
5. **硬资源上限**：限制 CPU、内存、进程数、临时磁盘、运行时长和 stdout/stderr 大小。
6. **一次性生命周期**：每个任务使用新的隔离实例，结束后销毁，不能复用带有上次文件和进程的工作目录。

Docker 官方文档明确指出，容器默认没有资源约束；如果不配置限制，容器可能消耗宿主机可用资源。Docker 的隔离也依赖守护进程、内核命名空间、控制组与 capabilities 等机制，不能把“使用了容器”简单等同于“已经绝对安全”。高风险、多租户或对抗性场景还应评估更强的虚拟化隔离、独立节点和专用执行账户。

## 结果返回也要经过安全边界

代码成功退出不等于结果可以直接进入下一轮 Prompt。建议执行器返回结构化结果：

```java
/**
 * 沙箱任务结果：区分执行状态、受控日志和产物引用。
 *
 * @param status 任务状态
 * @param exitCode 进程退出码，超时或平台拒绝时可为空
 * @param stdoutPreview 截断并净化后的标准输出预览
 * @param artifactKeys 已通过类型与大小校验的产物引用
 */
public record SandboxExecutionResult(
    SandboxStatus status,
    Integer exitCode,
    String stdoutPreview,
    List<String> artifactKeys
) {
}
```

后端还应执行三类检查：

- 日志按字节数截断，移除控制字符，不把无限输出塞回模型上下文；
- 产物检查 MIME 类型、扩展名、大小和恶意内容，再转存到独立对象存储；
- stdout、文件内容和错误信息全部标记为不可信观察，不能覆盖系统指令，也不能自动触发写操作。

## 常见坑

### 1. 在 Java 里做关键词黑名单

禁止 `import os`、`subprocess` 或某几个函数无法形成可靠沙箱。语言有别名、反射、动态加载和大量绕过路径。静态扫描可以作为辅助告警，但真正的安全边界必须由进程、文件、网络和资源隔离提供。

### 2. 容器使用 root 或特权模式

容器不是虚拟机。特权模式、危险 capabilities、宿主机目录和 Docker socket 会显著削弱隔离，甚至把容器管理权限暴露给脚本。

### 3. 为了安装依赖开放公网

运行时 `pip install` 同时引入供应链、数据外传和不可复现问题。更稳妥的方式是维护经过审核的依赖镜像；确实需要动态依赖时，也应走内部制品代理和白名单。

### 4. 只限制执行时间，不限制子进程

父进程超时后，子进程可能继续占用资源。执行平台应在任务结束时终止整个进程组或销毁隔离实例，并同时限制进程数。

### 5. 把错误栈完整回传模型

完整错误可能包含文件路径、环境信息、依赖版本和敏感输入。返回可行动的错误类别与有限日志即可，详细诊断信息进入受控审计系统。

## 实践建议与验收清单

- 先用固定领域工具覆盖高频业务，只把开放式计算交给代码沙箱。
- 用不可变策略模板创建任务，模型只填写被允许的少量字段。
- 把执行服务部署到独立节点池、独立账户或独立集群，并与生产业务网络隔离。
- 对超时、内存耗尽、进程数超限、网络访问、越权读文件和超大输出编写故障测试。
- 记录 `runId`、代码摘要、镜像摘要、策略版本、输入输出引用、资源用量和终止原因；敏感代码与数据按权限保存。
- 对高风险代码、外部网络访问或可执行产物增加人工审批，不让模型自己批准自己。

上线前至少验证：脚本读不到应用环境变量，访问不了宿主机文件和默认网络；CPU、内存、进程、时间及输出限制能够真实触发；任务销毁后临时数据不可被下一个任务读取。

## 总结

代码执行工具的本质，是把 Agent 从“调用预定义函数”提升为“运行不可信程序”。因此，安全性不能依赖 Prompt、关键词过滤或模型自律。Spring Boot 应只接收受限任务并消费结构化结果，代码则在一次性的隔离环境中运行，由平台固定身份、资源、网络、文件和生命周期边界。

如果你的业务可以用窄接口工具完成，就优先使用窄接口；只有确实需要开放式计算时，才引入代码沙箱，并把“不可信输入、不可信执行、不可信输出”贯彻到整条链路。

## 参考资料

- [Spring AI Tool Calling 官方文档](https://docs.spring.io/spring-ai/reference/api/tools.html)
- [Docker Engine Security 官方文档](https://docs.docker.com/engine/security/)
- [Docker Resource Constraints 官方文档](https://docs.docker.com/engine/containers/resource_constraints/)
- [OWASP Agentic AI Threats and Mitigations](https://genai.owasp.org/resource/agentic-ai-threats-and-mitigations/)
