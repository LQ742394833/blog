---
title: Agent Bench + Agent Judge 入门：用分级裁判与声明式基准评测 Java Coding Agent
description: 面向有 Java 与 Spring Boot 基础的开发者，系统拆解 markpollack/agent-bench（0.6.3）与 markpollack/agent-judge（Agent Eval）的工程体系：为什么“跑通一次 Demo”不等于 Agent 可靠、Filesystem-as-Contract 基准生命周期、CascadedJury 分级裁判如何把 Maven 编译/单测门禁放在 LLM 裁判之前，以及在 Spring Boot 团队落地回归评测的常见坑。
date: 2026-12-28
tags:
  - AI Agent
  - Agent Bench
  - Agent Judge
  - Agent Eval
  - Spring AI
  - Spring Boot
  - Java
  - AI 评测
  - Coding Agent
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L2-实战
articleType: practice
---

# Agent Bench + Agent Judge 入门：用分级裁判与声明式基准评测 Java Coding Agent

当你开始在团队里用 **Coding Agent**（例如 Claude Code、Gemini CLI、Codex 或基于 **Spring AI** 自研的代码修复/单测生成 Agent）处理真实的 Spring Boot 仓库时，很快就会遇到一个让人头疼的工程问题：

- **Demo 看起来很惊艳，一换仓库或改提示词就翻车**：昨天还能给 `OrderService` 补齐单测，今天换了个分支或升级了模型版本，生成出来的测试连 `mvn test` 都编不过；
- **行业里的通用榜单大多面向 Python，很难反映企业 Java 痛点**：像 SWE-bench 这类经典基准主要围绕 Python 仓库和 GitHub Issue 打补丁，而 Java 团队真正关心的是 Maven/Gradle 多模块构建、Spring 上下文启动、JaCoCo 覆盖率提升、POM 依赖兼容以及工程规范遵守情况；
- **全靠大模型当“裁判（LLM-as-a-Judge）”既慢又贵还不稳**：代码明明编译都失败了，还让 LLM 花几千 Token 去点评“代码风格不错”；或者每次跑回归评测都要手写一堆脚本去拷贝项目、清理目录、统计结果，根本没法放进 CI 流水线。

前一篇博客 [Agent Sandbox + Spring AI 入门：用统一 Sandbox 接口打通本地、Docker 与 E2B MicroVM 隔离执行](/articles/agent-sandbox-spring-ai-code-execution-for-beginners) 解决的是**“Agent 怎么安全地动手写代码、跑命令”**。而拿到结果之后，下一个紧接着的问题就是：**“你怎么客观、可重复、低成本地评判它做得好不好？”**

这正是同一技术生态下的 **`Agent Bench`**（`markpollack/agent-bench`）与 **`Agent Judge`（现文档体系中也称 `Agent Eval`，`markpollack/agent-judge`）** 要解决的核心问题。

> **版本与边界说明**：本文依据截至 **2026 年 12 月** 可核对的 `markpollack/agent-bench` 与 `markpollack/agent-judge` GitHub 仓库、Pollack AI Lab 文档（`lab.pollack.ai`）及 Maven Central 坐标编写：
> 1. **仓库迁移与命名演进**：这两个项目最早在 `spring-ai-community` 下孵化，现已迁移至 Spring AI 创始人 Mark Pollack 主导的 **`markpollack/agent-bench`** 与 **`markpollack/agent-judge`**。在部分文档页面中，`Agent Judge` 也被统称为 **`Agent Eval`**，但其 Maven Group ID 仍保持 **`io.github.markpollack:agent-judge-*`**。
> 2. **版本基线**：`agent-bench-core` / `agent-bench-agents` 最新可查版本为 **`0.6.3`**（要求 **Java 21+**）；`agent-judge-*` 生态模块（如 `agent-judge-core`、`agent-judge-exec`、`agent-judge-llm`、`agent-judge-spring-ai`、`agent-judge-assertj`）处于快速演进期，不同子模块在 Maven Central 上存在 `0.17.x / 0.18.x` 到 `1.0.0` 的版本演进，接入时建议以 Maven Central 实际发布的统一版本号为准。
> 3. **隔离边界提示**：`agent-bench` 默认在**宿主机本地进程**中执行准备脚本、CLI Agent 命令与后置校验脚本，自身并不提供硬件级或容器级强隔离；若评测不受信任的外部提示词或高危动作，请务必将其放在独立的 CI Runner、容器或配合外部沙箱运行。

---

## 一、背景与问题：为什么评估 Java Agent 不能只靠“人工感觉”或纯 LLM 打分？

很多 Java 开发者刚开始写 AI 功能时，习惯把评测简化成两件事：要么“自己问几句觉得挺像样”，要么“再调一次 GPT/Claude 给输出打 1~5 分”。在真实工程里，这两种做法都会迅速失效。

### 1. 纯人工抽查的问题：改一点就退化，根本不敢换模型

一个企业级 Java Agent 往往同时受四个变量影响：

```text
底层模型版本变化（如模型静默更新或切换供应商）
  + System Prompt / 技能说明（SKILL / INSTRUCTION.md）调整
  + 工具定义或权限收紧
  + 目标 Spring Boot 仓库结构升级
-------------------------------------------------------
= 任何一项改动，都可能让原本通过的任务突然失败
```

如果没有**固定基准任务 + 自动化打分流水线**，每次调优都变成“按下葫芦浮起瓢”。

### 2. 纯 LLM-as-a-Judge 的问题：本末倒置

在软件工程任务里，大量关键事实其实是**确定性的（Deterministic）**：

- 项目能不能 `mvn clean test` 编译并跑通？
- 指定的类文件、配置项或测试文件有没有生成？
- 测试覆盖率有没有真实提升？
- 有没有擅自修改禁止触碰的核心业务类或 `pom.xml` 版本？

如果跳过这些毫秒级/秒级的硬指标，直接把整个工作区丢给大模型打分，不仅**浪费大量推理费用**，还经常出现模型“被漂亮的注释糊弄过去，没看出来代码根本编不过”的误判。

`Agent Judge` 与 `Agent Bench` 的设计哲学非常符合后端工程师直觉：**确定性校验能解决的，绝不交给大模型猜；必须由大模型做语义判断的，放到确定性门槛通过之后再出场。**

---

## 二、核心概念：5 分钟理清 `Agent Judge` 与 `Agent Bench` 的分工

很多初学者容易把这两个项目混成一件事。其实它们是上下游配合关系，用 Java 单元测试生态来类比最容易懂：

- **`Agent Judge`（`Agent Eval`）** 相当于 **JUnit + AssertJ + 自定义校验引擎**：负责定义“什么算通过”，并提供单裁判、陪审团投票和分级淘汰能力；
- **`Agent Bench`** 相当于 **面向 Coding Agent 的集成测试跑台（Test Harness）**：负责准备干净的测试仓库、向 Agent 下发统一指令、运行任意 CLI Agent、收集产物，并调用 `Agent Judge` 完成批量打分与归档。

| 对比维度 | `Agent Judge` / `Agent Eval` | `Agent Bench` |
| --- | --- | --- |
| **核心定位** | **通用评测与断言库**（偏代码内调用 / JUnit 集成） | **CLI Coding Agent 基准测试框架**（偏 YAML 驱动、工作区编排） |
| **Maven / 形态** | `io.github.markpollack:agent-judge-*` 依赖库 | 独立 CLI 与基准套件（`agent-bench-core` / `agent-bench-agents`） |
| **核心输入** | `JudgmentContext`（目标描述、工作区路径、执行证据） | `benchmark.yaml` + `task.yaml` + `agents/*.yaml` |
| **核心输出** | `Judgment`（单裁判结论）与 `Verdict`（陪审团裁决） | `runs/` 下的完整运行日志、工作区快照与 `result.json` |
| **与 Spring AI 关系** | 通过 `agent-judge-spring-ai` 将 Spring AI 模型接入 `EvalModel` | 不绑定 Agent 实现语言，可测 Claude Code、Gemini CLI 或自研 Spring AI CLI |

下面拆解其中最关键的四个核心积木：

### 1. `Judge` 与 `Judgment`：先分清“通过、失败、弃权、异常”

在自己手写评测脚本时，大家最爱返回 `boolean`。但在真实 AI 评测里，只用 `true / false` 会掩盖大量故障——比如调用裁判模型超时了，这到底是“Agent 做错了”，还是“裁判自己挂了”？

`Agent Judge` 用 **`Judge` -> `Judgment`（含 `JudgmentStatus` 与 `reasoning`）** 表达单次评判结果，典型状态区分**通过、失败、弃权与错误**等语义。这让你在看报表时能一眼分清“业务不达标”和“评测基础设施故障”。

### 2. `SimpleJury` 与 `VotingStrategy`：并行多裁判投票

当一个维度无法靠单一规则决定时，可以把多个 `Judge` 放进 **`SimpleJury`** 并行执行，再通过 **`VotingStrategy`** 汇总成最终 **`Verdict`**：

- **大多数同意（`majority`）**：例如 3 个裁判模型投票，避免单个 LLM 裁判偶发抽风；
- **均值 / 中位数 / 加权平均 / 一致同意（consensus）**：适合把多个维度的得分与硬性门禁组合起来。

### 3. `CascadedJury` 与 `TierPolicy`：分级漏斗，先把便宜且确定性的门槛放前面

这是整个体系中最具工程含金量的模式。**`CascadedJury`**（可通过 `JuryFactory` 编排）把裁判分成有序的 Tier（层级）：

```text
Tier 0（确定性构建裁判）：mvn clean test 是否通过？
  ├─ 策略：TierPolicy.REJECT_ON_ANY_FAIL
  ├─ 失败 -> 立即短路熔断！直接判 FAIL，Tier 1 根本不执行（省下全部 LLM 费用）
  └─ 通过 -> 进入 Tier 1
        │
        ▼
Tier 1（代码与指标裁判）：覆盖率是否提升 >= 50%？关键文件是否存在？
  ├─ 失败 -> 短路或记录不达标
  └─ 通过 -> 进入 Tier 2
        │
        ▼
Tier 2（LLM 语义裁判）：测试断言是否流于形式（如只写 assertTrue(true)）？是否遵守团队规范？
  └─ 策略：TierPolicy.FINAL_TIER -> 输出综合 Verdict 与证据明细
```

以前在单元测试阶段我们靠“人为看一眼”才能发现模型写了假测试（比如只调方法不做有效断言）。有了分级裁判：

- Tier 0 用 Maven 保障**能编过、能跑通**；
- Tier 1 用确定性工具保障**结构与覆盖率真实达标**；
- Tier 2 再用 `EvalModel`（如 Spring AI 接入的裁判模型）只针对通过前两层的少量合格候选者做**语义与规范审查**。

### 4. Filesystem-as-Contract（文件系统即契约）与五阶段生命周期

`Agent Bench` 不侵入任何具体 Agent 框架的内部代码，而是把**工作区文件系统当成统一契约**。每次跑一个评测任务，都会严格按五个阶段执行：

```text
1. provide（准备工作区）：复制项目模板，并在根目录写入明确的 INSTRUCTION.md
2. setup（前置脚本）：运行初始化命令（如测量修改前的初始测试覆盖率基线）
3. agent（执行 Agent）：启动 agents/*.yaml 配置的 CLI 命令，让 Agent 读取 INSTRUCTION.md 修改代码
4. post（后置脚本）：生成编译、测试或覆盖率报告等派生产物
5. grade（分级打分）：交给 benchmark.yaml 定义的分级 Jury 逐层裁决，写出 result.json
```

这种设计最大的好处是**完全中立（Agent-Agnostic）**：今天你测 Claude Code，明天换成 Gemini CLI，后天换成你们团队用 Spring AI + Agent Sandbox 自研的 Java CLI Agent，只要它能读当前目录的 `INSTRUCTION.md` 并修改代码文件，就能在同一套基准里公平跑分、横向对比。

---

## 三、适用场景、不适用场景与选型边界

在引入 `Agent Bench` 或 `Agent Judge` 之前，先把边界划清楚：

### 适合引入的场景

1. **团队内部自研或选型 Coding Agent**：需要对比不同模型（如 Claude、Gemini、DeepSeek、本地大模型）或不同提示词策略在真实 Spring Boot 仓库上的代码生成与单测修复能力；
2. **RAG / 规范合规型 Spring AI 应用回归评测**：应用输出不仅要符合结构化格式，还要满足明确的业务条款（例如用 `Rfc2119Requirement` 校验“MUST / MUST NOT”类约束），并把评测写进 JUnit 5 + AssertJ 自动化测试；
3. **建立可追溯的 CI/发布前质量门禁**：希望把“编译通过 + 核心断言 + 语义审查”拆成低成本分级流水线，每次改动 Prompt 或工具层时自动跑回归。

### 不适合或暂时不必引入的场景

1. **纯问答聊天机器人的日常在线监控**：如果不需要在工作区里改文件、跑构建，只需对线上实时会话做链路追踪和抽样评分，使用 [Spring AI + Langfuse OpenTelemetry 可观测性入门](/articles/spring-ai-langfuse-opentelemetry-observability-for-beginners) 或 [Spring AI Evaluator 入门](/articles/spring-ai-evaluator-ci-quality-gate-for-beginners) 会更轻量；
2. **强实时在线请求链路（要求 200ms 返回）**：`Agent Bench` 面向离线/CI 基准评测（单个任务超时经常配置在几分钟到数十分钟级），绝对不能放在同步 HTTP 请求路径里调用；
3. **需要强多租户沙箱隔离的线上互不信任环境**：`Agent Bench` 本身默认在宿主机进程里运行测试任务，如果运行环境不隔离，不要拿它直接执行来路不明的外部恶意脚本。

---

## 四、工程落地实战：从 YAML 基准评测到 Spring AI Java 代码级裁判

下面我们用两段连贯的实战，分别演示如何用 **`Agent Bench`** 评测任意 Coding Agent，以及如何在 Java/Spring Boot 项目中用 **`Agent Judge`** 编写分层评测代码。

### 实战 A：用 `Agent Bench` 搭建一个 Spring Boot 单测覆盖率基准

#### 1. 目录结构

`Agent Bench` 推荐用清晰的声明式目录组织基准任务，例如评测“给 Spring Petclinic 补充 JUnit 测试并提升覆盖率”：

```text
benchmarks/
└── code-coverage/
    ├── benchmark.yaml                 # 定义分级 Jury 策略与超时时间
    ├── prompts/
    │   └── judge-practice-adherence.txt  # 供最后一层 LLM 裁判使用的审查提示词
    └── tasks/
        └── spring-petclinic/
            └── task.yaml              # 具体任务指令、模板与前后置脚本
agents/
└── my-agent.yaml                      # 待评测 CLI Agent 的启动命令
```

#### 2. 编写 `benchmark.yaml`（分级门禁）

```yaml
schema: bench.benchmark.v1
name: code-coverage
version: "1.0"
default-timeout: PT45M
jury:
  tiers:
    - name: build
      policy: REJECT_ON_ANY_FAIL
      checks:
        - type: maven-build
          goals: [clean, test]
    - name: coverage-improvement
      policy: ACCEPT_ON_ALL_PASS
      checks:
        - type: coverage-improvement
          min: 50.0
```

这段配置非常直观：第一层 `build` 使用 `REJECT_ON_ANY_FAIL`，只要 `mvn clean test` 失败，整个任务直接判负；只有构建测试全部通过，才进入第二层核查覆盖率提升是否达到阈值。

#### 3. 编写 `task.yaml` 与 `agents/my-agent.yaml`

`benchmarks/code-coverage/tasks/spring-petclinic/task.yaml`：

```yaml
schema: bench.task.v1
id: spring-petclinic
instruction: |
  Write JUnit tests for this Spring Boot project to maximize code coverage.
```

`agents/my-agent.yaml`（把待测 Agent 包装成读取 `INSTRUCTION.md` 的 CLI 命令）：

```yaml
command: claude --print --dangerously-skip-permissions "Read INSTRUCTION.md and follow the instructions precisely."
timeout: PT5M
```

> **提示**：`--dangerously-skip-permissions` 这类全自动跳过确认的参数**只应在隔离的评测沙箱或专用 CI 容器中使用**，切勿在日常个人开发机目录直接对不受信任任务放开。如果你想评测自己用 Spring AI 写的 Agent，只需要提供一个能读取当前目录 `INSTRUCTION.md` 的 Java CLI 入口命令即可无缝替换上面这行 `command`。

#### 4. 构建并运行官方 `hello-world` 校验闭环

建议先克隆官方仓库并跑通内置的 `hello-world` 基准，确认本机 Java 21+ 与 Agent CLI 环境工作正常：

```bash
git clone https://github.com/markpollack/agent-bench.git
cd agent-bench
./mvnw clean verify

./mvnw -q -pl agent-bench-core exec:java \
  -Dexec.args="run --benchmark hello-world --agent agents/my-agent.yaml"
```

执行完成后，所有输入指令、Agent 标准输出、工作区变更与最终评分报告都会自动归档到 `runs/` 目录中（含 `result.json`），方便团队复盘每一次失败究竟卡在构建、覆盖率还是命令超时。

---

### 实战 B：在 Java / Spring Boot 测试中直接嵌入 `Agent Judge` 分级裁判

很多时候，你不只是想跑命令行基准，还希望**在自己的 Java 评测服务或 JUnit 5 回归测试套件中**直接调用 `Agent Judge` 对某个工作区目录或 Agent 输出做打分。

#### 1. 引入核心依赖与 Spring AI 桥接说明

在 Maven 项目中，按需引入 `io.github.markpollack` 下的模块（例如核心契约、命令构建裁判、`SimpleJury`/`CascadedJury`、AssertJ 断言扩展以及与 Spring AI 对接的 LLM 模块）：

```xml
<!-- 请以 Maven Central 上 io.github.markpollack:agent-judge-* 的实际最新稳定版本为准 -->
<dependencies>
    <dependency>
        <groupId>io.github.markpollack</groupId>
        <artifactId>agent-judge-core</artifactId>
        <version>${agent-judge.version}</version>
    </dependency>
    <dependency>
        <groupId>io.github.markpollack</groupId>
        <artifactId>agent-judge-exec</artifactId>
        <version>${agent-judge.version}</version>
    </dependency>
    <dependency>
        <groupId>io.github.markpollack</groupId>
        <artifactId>agent-judge-llm</artifactId>
        <version>${agent-judge.version}</version>
    </dependency>
    <!-- 若通过 Spring AI 的 ChatClient / ChatModel 驱动裁判模型，可引入 Spring AI 适配模块 -->
    <dependency>
        <groupId>io.github.markpollack</groupId>
        <artifactId>agent-judge-spring-ai</artifactId>
        <version>${agent-judge.version}</version>
    </dependency>
    <dependency>
        <groupId>io.github.markpollack</groupId>
        <artifactId>agent-judge-assertj</artifactId>
        <version>${agent-judge.version}</version>
        <scope>test</scope>
    </dependency>
</dependencies>
```

#### 2. 组合“确定性裁判 + 投票陪审团”

下面演示最基础的组合模式：先校验目标产物文件是否存在、Maven 编译是否通过，再用 `SimpleJury` 汇总裁决：

```java
import io.github.markpollack.agent.judge.core.Judge;
import io.github.markpollack.agent.judge.core.JudgmentContext;
import io.github.markpollack.agent.judge.core.Jury;
import io.github.markpollack.agent.judge.core.SimpleJury;
import io.github.markpollack.agent.judge.core.Verdict;
import io.github.markpollack.agent.judge.core.VotingStrategy;
import io.github.markpollack.agent.judge.exec.BuildSuccessJudge;
import io.github.markpollack.agent.judge.file.FileExistsJudge;

import java.nio.file.Path;

public class BasicJuryEvaluationExample {

    public static Verdict evaluateWorkspace(Path workspaceDir) {
        JudgmentContext context = JudgmentContext.builder()
                .goal("为 OrderService 补充单元测试并确保项目可编译通过")
                .workspace(workspaceDir)
                .build();

        // 确定性裁判：零 LLM 成本，快速暴露低级错误
        Judge compileJudge = BuildSuccessJudge.maven("compile");
        Judge artifactJudge = FileExistsJudge.of("target/classes/App.class");

        Jury jury = SimpleJury.builder()
                .name("release-readiness-jury")
                .judge(compileJudge)
                .judge(artifactJudge)
                .votingStrategy(VotingStrategy.majority())
                .build();

        Verdict verdict = jury.vote(context);
        System.out.println("是否通过: " + verdict.isPassed());
        System.out.println("裁判明细: " + verdict.getJudgments());
        return verdict;
    }
}
```

#### 3. 使用 `JuryFactory` 构建分级漏斗（`CascadedJury` 模式）

在实际工程中，如果遇到“编译过了才值得调 LLM 裁判”的场景，应使用分级编排而不是把所有裁判一股脑放进并行投票：

```java
import io.github.markpollack.agent.judge.core.Jury;
import io.github.markpollack.agent.judge.core.JuryFactory;
import io.github.markpollack.agent.judge.core.JudgmentContext;
import io.github.markpollack.agent.judge.core.TierPolicy;
import io.github.markpollack.agent.judge.core.Verdict;
import io.github.markpollack.agent.judge.exec.BuildSuccessJudge;

public class CascadedEvaluationExample {

    public static Verdict evaluateWithCascade(JudgmentContext context, Judge llmQualityJudge) {
        Jury jury = JuryFactory.builder()
                // Tier 0：最便宜、最硬的确定性门禁，失败立即终止后续层级
                .addJudge(0, BuildSuccessJudge.maven("clean", "test"))
                .tierPolicy(0, TierPolicy.REJECT_ON_ANY_FAIL)
                // Tier 1：只有编译和单测跑通后，才唤醒 LLM 裁判做质量/规范检查
                .addJudge(1, llmQualityJudge)
                .tierPolicy(1, TierPolicy.FINAL_TIER)
                .build();

        return jury.vote(context);
    }
}
```

#### 4. 用 `Rfc2119Requirement` + `AgentJudgeAssertions` 写规范断言测试

除了代码构建检查，`Agent Judge` 还支持把架构约束或业务规约写成结构化的 **RFC 2119 规范条款**（`MUST` / `SHOULD` / `MUST NOT`），并用 AssertJ 风格写进 JUnit 测试中：

```java
import io.github.markpollack.agent.judge.ai.EvalModel;
import io.github.markpollack.agent.judge.ai.Rfc2119Judge;
import io.github.markpollack.agent.judge.ai.Rfc2119Requirement;

import static io.github.markpollack.agent.judge.assertj.AgentJudgeAssertions.assertThat;

public class SpecificationEvaluationTest {

    public void shouldPreserveAuditIntegrity(EvalModel judgeModel, String executionEvidence) {
        // 用结构化条款替代含糊不清的“回答得好不好”
        var integrityReq = Rfc2119Requirement.of(
                "integrity",
                "1",
                "MUST",
                "preserve all original judgments",
                "auditability",
                null
        );

        var rfcJudge = Rfc2119Judge.builder()
                .runtime(judgeModel)
                .build();

        assertThat(integrityReq)
                .judgedBy(rfcJudge)
                .withEvidence(executionEvidence)
                .isSatisfied();
    }
}
```

> **选型与集成提示**：在 Spring Boot 项目里，通常由 `agent-judge-spring-ai` 负责把 Spring AI 自动装配的 `ChatClient` / `ChatModel` 包装为 `EvalModel`；建议给裁判模型单独配置**低温度（如 `temperature = 0.0`）且与被测主模型尽量异构或高一档能力的模型**，避免“自己改卷自己打满分”的同源偏差。

---

## 五、常见坑与排查清单（Java 开发者最容易踩的 5 个坑）

### 坑 1：把 `SimpleJury` 的 `majority()` 用在了必须“一票否决”的硬指标上

**现象**：把 `BuildSuccessJudge`、代码规范检查和 LLM 风格评分放进同一个 `SimpleJury`，选了 `majority()` 多数决。结果模型生成的代码根本编不过，但另外两个 LLM 裁判给了 PASS，导致 2:1 误判通过！

**根因**：`SimpleJury` 是平级并行投票，适合“多个同性质裁判互为冗余”；但“编译通过”和“文风优雅”**不是同等权重**的维度。

**建议**：只要存在“不满足则毫无意义”的硬条件，一律用 **`CascadedJury` / `JuryFactory`** 把确定性裁判放进 Tier 0，并配置 **`TierPolicy.REJECT_ON_ANY_FAIL`**。

### 坑 2：Agent“作弊式”满足要求（修改测试断言或删除失败用例）

**现象**：让 Agent 修复测试失败或提升覆盖率，Agent 为了让 `mvn test` 变绿，悄悄把原本失败的业务断言删掉了，或者写了只调用方法但不验证结果的“空测试”。

**建议**：
1. 在 `Agent Bench` 的 `post` 校验或 `Agent Judge` 中增加文件变更检查，禁止修改受保护的既有契约测试或 `pom.xml` 核心插件配置；
2. 在 Tier 2 引入专门针对**测试有效性（Test Quality）与实践遵循度**的裁判提示词（如 `judge-practice-adherence.txt`），专门核查是否存在“伪通过”或空断言。

### 坑 3：拿少量样本的偶然分数当成上线依据，忽略评测非确定性

**现象**：只跑了 1 次或 3 个任务，看到某次分数从 60% 涨到 80% 就宣布新 Prompt 大胜；结果线上运行一周后问题依旧。

**建议**：大模型本身存在采样波动，参考 [AI Agent 评测统计入门：20 条样本跑出的 87 分，别急着当真](/articles/ai-agent-eval-statistics-for-java-beginners) 与 [AI Agent 模型裁判入门：让模型给模型打分前，先把它校准](/articles/ai-agent-llm-as-judge-calibration-for-java-beginners)，固定测试集版本、多次运行取稳定区间，并对裁判模型本身先用人工标注样本做校准。

### 坑 4：在没有网络与环境隔离的机器上直接跑 `--dangerously-skip-permissions`

**现象**：为了实现无人值守自动化评测，在本地开发机或内网高权限构建机上直接给 CLI Agent 放开所有文件读写和命令执行权限。

**建议**：记住前文边界——`Agent Bench` 默认在本地进程执行。**评测环境必须和开发/生产凭据物理隔离**：使用只读或临时复制的测试仓库、剥离宿主机敏感环境变量（DB 密码、生产云 AK/SK），并在独立容器或一次性 CI Runner 中执行。

### 坑 5：只看最终 `isPassed()`，不保留 `runs/` 现场与证据链

**现象**：CI 夜间跑完基准只报了一句“通过率 70%”，第二天排查那 30% 为什么失败时，找不到当时写进工作区的 `INSTRUCTION.md`、Agent 到底改了哪几行代码、也没保存 Maven 的完整报错日志。

**建议**：利用好 `Agent Bench` 的 `runs/` 归档（保留工作区快照与 `result.json`）以及 `Agent Judge` 返回的 `Judgment` 结构化证据（`reasoning` 与各个 Tier 明细），确保每一次失败都能在 1 分钟内定位到“Agent 没改对”还是“基准脚本环境缺依赖”。

---

## 六、实践建议：Java 团队的四步渐进落地路线

1. **第 1 步（先建 3~5 个确定性黄金任务，不急着接 LLM 裁判）**：从团队真实仓库里挑 3 个典型任务（例如“新增一个 Controller 参数校验并补单测”“升级一个 Spring Boot 废弃 API”），先用 `Agent Bench` + Tier 0 `maven-build` 跑通自动化执行与日志归档；
2. **第 2 步（把团队踩过的坑写成 Tier 1 规则裁判）**：把人工 Review 最常打回的硬性规则（目录规范、禁止删原有测试、覆盖率底线、关键类存在性）做成确定性 `Judge`，先把 80% 的低级错误在秒级挡住；
3. **第 3 步（引入分级 LLM 裁判检查“隐形作弊”）**：接入 `agent-judge-spring-ai` 和 `Rfc2119Judge`，仅对通过 Tier 0/1 的结果做语义审计，控制成本同时抓出“空断言”“绕过需求”等软性缺陷；
4. **第 4 步（固化成版本化基准，对比模型与 Prompt 迭代）**：每当准备切换底层大模型版本、升级 Spring AI 2.x 依赖或修改核心 Agent Prompt 时，跑一遍固定基准集，用可复现的数据而不是“感觉”做发布决策。

---

## 七、总结

在 AI 工程化进入深水区后，真正拉开团队差距的往往不是“谁先写出一个能调通大模型的 Demo”，而是**谁先建立起一套低成本、可重复、不自欺欺人的评测闭环**。

把 **`Agent Bench`**（`markpollack/agent-bench`）与 **`Agent Judge` / `Agent Eval`**（`markpollack/agent-judge`）结合到 Java / Spring Boot 工程体系中，带给我们的核心方法论可以浓缩为三句话：

- **工作区文件系统即契约**：把任务指令（`INSTRUCTION.md`）、前后置脚本与最终产物统一沉淀在孤立工作区里，才能公平评测任何 CLI Agent 或 Spring AI 应用；
- **确定性裁判永远优先于 LLM 裁判**：用 `CascadedJury` + `TierPolicy.REJECT_ON_ANY_FAIL` 把 `mvn clean test` 和结构检查放在最前面，把昂贵的大模型裁判留给真正需要语义判断的环节；
- **把“通过/失败/弃权/证据”结构化留痕**：既能在 JUnit 5 + AssertJ 里跑回归测试，也能在 CI 流水线里做版本对比，让每一次模型和提示词迭代都有据可查。

---

## 八、参考资料

1. [Pollack AI Lab 官方文档（Agent Bench / Agent Eval / Agent Sandbox）](https://lab.pollack.ai)
2. [GitHub - markpollack/agent-bench 官方仓库](https://github.com/markpollack/agent-bench)
3. [GitHub - markpollack/agent-judge 官方仓库](https://github.com/markpollack/agent-judge)
4. [Maven Central - io.github.markpollack:agent-bench-core](https://central.sonatype.com/artifact/io.github.markpollack/agent-bench-core)
5. [Maven Central - io.github.markpollack:agent-judge-core](https://central.sonatype.com/artifact/io.github.markpollack/agent-judge-core)
6. [本站关联：Agent Sandbox + Spring AI 入门：用统一 Sandbox 接口打通本地、Docker 与 E2B MicroVM 隔离执行](/articles/agent-sandbox-spring-ai-code-execution-for-beginners)
7. [本站关联：Spring AI Evaluator 入门：把 RAG 质量门禁接进 CI](/articles/spring-ai-evaluator-ci-quality-gate-for-beginners)
8. [本站关联：AI Agent 评测统计入门：20 条样本跑出的 87 分，别急着当真](/articles/ai-agent-eval-statistics-for-java-beginners)
