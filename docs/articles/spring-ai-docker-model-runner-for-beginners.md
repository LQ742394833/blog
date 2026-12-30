---
title: Spring AI + Docker Model Runner 入门：用 OpenAI 兼容接口运行本地大模型
description: 面向 Java 开发者讲清 Docker Model Runner 的定位、Spring AI 接入方式、适用边界与本地模型工程化注意事项。
date: 2026-07-27
tags:
  - Spring AI
  - Docker Model Runner
  - 本地大模型
  - OpenAI 兼容接口
category: Spring AI 核心与模型集成
domain: spring-ai-core
level: L1-入门
articleType: guide
---

# Spring AI + Docker Model Runner 入门：用 OpenAI 兼容接口运行本地大模型

很多 Java 开发者已经用 Docker 启动过 MySQL、Redis，却仍觉得“本地运行大模型”需要单独学习一套复杂工具。Docker Model Runner（下文简称 DMR）提供了另一条路径：由 Docker 管理模型，并通过 OpenAI、Anthropic 或 Ollama 兼容接口提供推理服务。

本文重点不是比较某个模型的榜单分数，而是跑通一条可迁移的工程链路：

```text
Spring Boot -> Spring AI OpenAI 客户端 -> DMR 兼容接口 -> 本地模型
```

截至 **2026 年 7 月 27 日**，本文涉及的端口、接口与配置均依据 Spring AI 和 Docker 官方文档。DMR 支持范围仍在演进，上线前应重新核对官方文档。

## 背景与问题

直接调用云端模型很适合快速验证，但企业开发中经常遇到以下诉求：

- 开发环境不希望每次调试都消耗云端额度；
- 数据不适合离开本机或内网；
- 需要在断网环境演示基础能力；
- 团队希望用统一的 Docker 工作流管理模型；
- 应用层希望保留 Spring AI 接口，减少更换推理服务时的改动。

真正的问题并不只是“模型能不能在电脑上运行”，而是模型下载、运行时、接口协议和 Java 客户端能否形成清晰边界。DMR 管模型与推理，Spring AI 管应用侧调用，两者通过兼容协议协作。

## 核心概念

### DMR 是什么

DMR 是 Docker 提供的本地模型运行能力。你可以用 `docker model` 命令拉取、查看和运行模型，推理服务则通过 REST API 暴露。

它与普通业务容器的关系不能简单理解为“每个模型就是一个手写 Dockerfile”。模型制品、推理引擎和 API 生命周期由 DMR 管理，应用只需要关注服务地址与模型名称。

### OpenAI 兼容意味着什么

Docker 官方文档给出的宿主机 OpenAI 兼容基址是：

```text
http://localhost:12434/engines/v1
```

其中包含 `/chat/completions`、`/embeddings`、`/models` 等端点。这意味着支持自定义 OpenAI 基址的客户端通常可以复用原有调用方式。

但“兼容”不等于“与 OpenAI 云端完全相同”。DMR 官方文档明确列出了参数支持范围和差异；模型本身是否支持工具调用、结构化输出或多模态，也取决于具体模型与推理引擎。不要看到接口路径相同，就假设所有高级能力都存在。

### Spring AI 在其中负责什么

Spring AI 为 Java 应用提供 `ChatClient`、模型配置、Advisor 等应用层抽象。这里复用的是 Spring AI OpenAI 客户端对兼容接口的调用能力，并不是把请求发送到 OpenAI 云端。

## 适用场景与不适用场景

| 场景 | 是否适合 | 原因 |
| --- | --- | --- |
| 本地开发与接口联调 | 适合 | 无需为每次调试调用云端模型 |
| 内网知识助手原型 | 适合 | 数据与推理可留在受控环境 |
| 离线演示与教学 | 适合 | 环境准备完成后可减少外网依赖 |
| 低并发内部辅助工具 | 视硬件而定 | 需要实测显存、内存和响应时间 |
| 高并发生产服务 | 通常不应直接照搬 | 需要容量规划、弹性、监控与高可用 |
| 必须使用某云端专有能力 | 不适合 | 兼容接口不能复制供应商专有能力 |
| 核心交易自动决策 | 不适合 | 本地运行不会让模型输出变得确定 |

本地部署解决的是数据路径、成本形态和环境控制问题，不会自动解决幻觉、评估、安全和容量问题。

## 工程落地

### 1. 准备并验证 DMR

DMR 的启用方式与 Docker Desktop、Docker Engine 版本和操作系统有关，应先按官方入门文档完成安装。启用后先验证 CLI：

```bash
docker model status
docker model list
```

再从 Docker Hub 的模型目录选择适合本机硬件的模型，并按模型页给出的名称拉取。例如命令形态为：

```bash
docker model pull <模型名称>
docker model run <模型名称> "请用一句话介绍 Spring AI"
```

这里故意不固定具体模型名。模型标签、量化版本和硬件要求变化较快，应以执行当天的 Docker Hub 模型页为准。

宿主机访问 DMR 前，还需要按官方文档开启 TCP 访问。然后验证 OpenAI 兼容接口：

```bash
curl http://localhost:12434/engines/v1/models
```

只有这一步能够返回本地模型列表，才继续排查 Spring Boot。否则问题还在 Docker 或 DMR 层。

### 2. 添加 Spring AI 依赖

下面使用 Spring AI 2.0.x 的依赖管理方式。具体版本应跟随项目当前 Spring Boot 版本选择，不要只复制文章中的版本占位符。

```xml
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

### 3. 配置兼容基址

```yaml
spring:
  ai:
    openai:
      base-url: http://localhost:12434/engines
      api-key: local-dmr
      chat:
        options:
          model: <docker-model-list 返回的模型名称>
          temperature: 0.2
```

这里有两个容易混淆的点：

1. Spring AI 会在 `base-url` 后拼接版本化路径，因此配置值要按 Spring AI OpenAI 文档的 URL 规则核对；不要仅因为 curl 使用 `/engines/v1` 就机械复制完整路径。
2. DMR 本地接口通常不依赖真实 OpenAI Key，但 Spring AI 配置仍要求提供该属性时，可以使用明确表示本地用途的非敏感占位值，绝不能把生产密钥写进仓库。

如果不同 Spring AI 版本的路径拼接行为与本文不一致，应以当前版本官方文档和启动日志中的最终请求地址为准。

### 4. 编写最小聊天接口

```java
package com.llcoding.blog.localmodel;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 本地模型聊天接口。
 *
 * <p>该接口用于验证 Spring AI 到 Docker Model Runner 的最小调用链路，
 * 不承担会话记忆、知识检索和生产级流量治理职责。</p>
 */
@RestController
public class LocalModelChatController {

    private final ChatClient chatClient;

    /**
     * 创建本地模型聊天接口。
     *
     * @param chatClientBuilder Spring AI 自动配置的聊天客户端构建器
     */
    public LocalModelChatController(ChatClient.Builder chatClientBuilder) {
        this.chatClient = chatClientBuilder
            .defaultSystem("你是 Java 技术学习助手，回答必须准确、简洁，并明确不确定的信息。")
            .build();
    }

    /**
     * 调用本地模型回答问题。
     *
     * @param question 用户问题
     * @return 本地模型生成的文本
     */
    @GetMapping("/api/local-model/chat")
    public String chat(@RequestParam String question) {
        // MAIN: 业务代码只依赖 ChatClient，模型运行位置由外部配置决定。
        return this.chatClient.prompt()
            .user(question)
            .call()
            .content();
    }
}
```

这个示例刻意只做单轮文本对话。先证明网络、模型名和协议兼容正常，再逐步加入记忆、RAG 或工具调用，排错成本最低。

## 常见坑

### 1. 把 `localhost` 用在容器里的 Spring Boot

如果 Spring Boot 也运行在容器中，`localhost` 指向应用容器自身。Docker 官方文档给出的容器访问地址是：

```text
http://model-runner.docker.internal:12434
```

应根据应用运行位置选择地址，不要用修改 hosts 或静默重试掩盖网络配置错误。

### 2. 模型名称写成展示名称

请求中的 `model` 应使用 DMR 接口或 `docker model list` 返回的实际标识。展示标题、仓库名和带量化标签的模型标识可能不同。

### 3. 认为小模型也支持所有高级能力

聊天成功不代表工具调用、JSON Schema、图像输入和长上下文都可靠。每增加一项能力，都应建立独立测试集验证目标模型，而不是只看接口是否返回 200。

### 4. 忽略首次下载与冷启动

模型文件通常较大，首次拉取和首次推理的耗时不能代表稳定运行时延。验收时至少分别记录模型拉取、冷启动、热请求和并发请求表现。

### 5. 用开发机结果推断生产容量

CPU、GPU、统一内存、量化格式和上下文长度都会影响吞吐。生产选型必须用真实提示词长度和并发量压测，并观察内存占用、首 token 延迟和整体生成速度。

## 实践建议

1. **先分层验证**：依次验证 `docker model run`、REST API、Spring AI，再接业务 Controller。
2. **把模型名外部化**：模型名称写入环境配置，避免散落在 Java 代码中。
3. **保留云端与本地的能力清单**：明确各自支持的上下文、工具、多模态和结构化输出，不只比较价格。
4. **建立最小评估集**：用 20 到 50 条真实业务问题比较正确率、拒答、延迟和资源占用。
5. **限制输入与输出**：本地模型同样需要访问控制、日志脱敏、Prompt 注入防护和输出审核。
6. **不要把兼容当成可替换承诺**：切换模型服务后必须跑回归测试，尤其关注参数语义与流式响应差异。

## 总结

DMR 的价值，是把本地模型纳入 Java 开发者熟悉的 Docker 工作流；Spring AI 的价值，是让业务代码继续面向统一的应用层抽象。两者结合后，你可以用较低的改造成本完成本地模型原型。

但要记住三个边界：

- OpenAI 兼容只代表部分协议兼容，不代表能力完全一致；
- 本地运行改善数据控制和调用成本，不保证模型质量；
- 开发环境跑通只是起点，生产仍需要评估、容量、安全与可观测性治理。

最稳妥的落地顺序是：先跑通单轮聊天，再验证目标模型能力，最后才引入 RAG、工具调用和生产流量。

## 参考资料

- [Docker Model Runner 入门](https://docs.docker.com/ai/model-runner/get-started/)
- [Docker Model Runner REST API](https://docs.docker.com/ai/model-runner/api-reference/)
- [Docker Model Runner 配置说明](https://docs.docker.com/ai/model-runner/configuration/)
- [Spring AI OpenAI Chat 官方文档](https://docs.spring.io/spring-ai/reference/api/chat/openai-chat.html)
- [Spring AI 入门与版本说明](https://docs.spring.io/spring-ai/reference/getting-started.html)
