---
title: Spring AI MCP Roots 入门：用客户端根目录约束文件访问边界
description: 面向 Java 和 Spring Boot 开发者，理解 MCP Roots 的能力边界，并用根目录声明与路径校验降低文件工具越权风险。
date: 2026-08-22
tags:
  - Spring AI
  - MCP
  - AI 安全
  - Java
category: MCP 与 A2A 协议生态
domain: mcp-a2a-protocols
level: L1-入门
articleType: guide
---

# Spring AI MCP Roots 入门：用客户端根目录约束文件访问边界

当 AI 助手能够读取代码、文档或配置文件时，最容易被忽略的问题不是“模型能不能理解文件”，而是“服务端究竟允许它看到哪些文件”。MCP Roots 提供了一种协议层的范围提示：客户端向 MCP Server 声明当前会话可使用的根 URI，服务端据此限制文件类工具的工作范围。

先记住一个边界：Roots 是**客户端声明的工作范围**，不是操作系统权限，也不是 Spring Security 的授权替代品。真正安全的实现仍需要服务端身份认证、文件系统权限、路径规范化、符号链接策略和审计日志。

## 一、背景：文件工具为什么需要范围

假设你在 Spring Boot 中暴露了一个 `readFile` 工具。模型可能根据用户问题传入 `README.md`，也可能生成 `../../.env`、绝对路径或带符号链接的路径。如果工具只做字符串拼接，常见风险包括：

- 路径穿越，读取工作区外的文件；
- 符号链接绕过目录前缀检查；
- 把客户端没有意图开放的目录交给模型；
- 将密钥、个人资料等敏感文件带入上下文。

传统做法通常把“当前项目目录”写死在服务端配置中，但桌面 IDE、远程开发容器和多工作区场景下，目录是客户端状态。Roots 让客户端显式告诉服务端：这次会话有哪些根目录。

## 二、Roots 的核心概念

### 1. Root 是 URI，不只是字符串路径

MCP 规范中的 root 使用 URI 表示，并包含可选的人类可读名称。例如：

```json
{
  "uri": "file:///workspace/blog",
  "name": "blog"
}
```

`file:///workspace/blog` 表示一个文件系统位置；`name` 只是展示信息，不能作为安全判断依据。Windows 路径需要先转换成合法的 `file` URI，不能直接把 `C:\work\blog` 当作 URI 比较。

### 2. 能力协商与变更通知

客户端只有在声明 Roots 能力后，才应向服务端提供 roots 列表。服务端也要通过初始化阶段的能力协商判断是否支持 roots。工作区切换、打开新项目或关闭目录时，客户端可以发送变更通知，服务端应刷新本地缓存，而不是永久相信初始化时的列表。

### 3. Roots、Resources 和 Tools 的区别

| 能力 | 主要作用 | 是否直接执行动作 | 典型风险 |
| --- | --- | --- | --- |
| Roots | 声明客户端希望开放的根范围 | 否 | 被误当成授权 |
| Resources | 读取已暴露的上下文资料 | 通常是读取 | 资料泄露、过大上下文 |
| Tools | 执行查询、写入或外部动作 | 是 | 越权写入、重复执行 |

一个文件工具可以参考 Roots 限制默认范围，但仍必须在每次调用时执行服务端校验。

## 三、适用场景与不适用场景

Roots 适合本地代码助手、文档分析、项目级代码问答和受控的配置检查。这些场景的共同点是：用户明确选择了一个或多个工作区，工具访问范围随会话变化。

Roots 不适合单独承担以下职责：

- 多租户系统的最终授权；
- 生产服务器上的机密目录保护；
- 允许模型任意写文件的审批流程；
- 替代容器、操作系统或云存储的权限控制。

在这些场景中，应把 Roots 当作“意图范围”或“策略输入”，再叠加服务端授权与沙箱。

## 四、Spring Boot 工程落地思路

Spring AI 提供 MCP Client/Server 的集成能力，但“收到 roots 后如何限制你的业务文件工具”仍是应用层职责。可以按下面的链路实现：

1. MCP Client 在初始化后维护当前 roots；
2. MCP Server 将 roots 解析为规范化的允许目录；
3. 工具调用只接受相对路径或经过严格校验的 URI；
4. 服务端将请求解析为真实路径，并检查它位于某个允许根下；
5. 对符号链接、隐藏文件、敏感后缀和写操作执行额外策略；
6. 记录主体、会话、root 版本、目标路径和结果，便于审计。

### 1. 依赖与配置示意

具体 starter 名称会随 Spring AI 版本变化，使用前请以项目 BOM 和官方参考文档为准。配置层只负责 MCP 连接，不应把 `roots` 直接当成可信授权列表。

```xml
<dependency>
  <groupId>org.springframework.ai</groupId>
  <artifactId>spring-ai-starter-mcp-client</artifactId>
</dependency>
```

### 2. 服务端文件工具的最小校验示例

下面的代码展示业务核心：先把根目录和用户路径解析成真实路径，再使用 `Path#startsWith` 判断边界。示例故意不把异常吞掉，让违规访问尽早失败。

```java
import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.List;
import java.util.stream.Collectors;

/**
 * 受 Roots 范围约束的文件读取工具。
 * 该类只负责文件范围校验，不替代认证、授权和操作系统权限。
 */
public final class WorkspaceFileTool {

    private final List<Path> allowedRoots;

    /**
     * @param rootUris 当前会话由客户端声明的根 URI
     */
    public WorkspaceFileTool(List<URI> rootUris) {
        this.allowedRoots = rootUris.stream()
                .map(Paths::get)
                .map(path -> {
                    try {
                        return path.toRealPath();
                    } catch (IOException ex) {
                        throw new IllegalArgumentException("Roots 中存在无法解析的目录", ex);
                    }
                })
                .collect(Collectors.toList());
    }

    /**
     * 读取根目录下的文本文件。
     * @param relativePath 相对某个 root 的文件路径
     * @return 文件内容
     * @throws IOException 文件不存在或读取失败时抛出
     */
    public String read(String relativePath) throws IOException {
        Path requested = Paths.get(relativePath);
        if (requested.isAbsolute()) {
            throw new SecurityException("文件工具只接受相对路径");
        }

        // MAIN：先解析真实路径，再判断是否位于允许根目录，避免 .. 和符号链接绕过检查。
        Path realFile = requested.toRealPath();
        boolean insideRoot = allowedRoots.stream().anyMatch(realFile::startsWith);
        if (!insideRoot) {
            throw new SecurityException("目标文件不在当前会话的 Roots 范围内");
        }
        return new String(Files.readAllBytes(realFile), StandardCharsets.UTF_8);
    }
}
```

生产代码还需要把相对路径与具体 root 绑定。上例为了突出边界校验，省略了“选择 root”的业务参数；不要在真实项目中把进程当前目录隐式当作 root。

## 五、常见坑

### 把 Roots 当成可信授权

恶意客户端可以声明 `/` 作为 root，协议本身不会替你判断它是否有权访问。服务端必须将 roots 与登录主体、租户策略和部署沙箱做交集。

### 只做字符串前缀判断

`/workspace/blog-evil` 可能被错误地判定为 `/workspace/blog` 的子路径；`..` 和符号链接也会绕过简单的 `startsWith(String)`。应使用 `Path`、`toRealPath()` 和路径段级比较。

### 只在初始化时读取一次 roots

工作区会变化。缓存需要带版本或更新时间，收到 roots 变更通知后应使旧工具上下文失效。

### 把名称当成目录

root 的 `name` 用于显示，不是路径。安全决策只基于解析后的 URI 和服务端策略。

### 让模型直接决定写入

Roots 只缩小范围，不代表写操作安全。写文件仍应使用独立工具、审批、幂等键、临时目录和审计事件。

## 六、实践建议

- 默认最小范围：客户端只声明本次任务需要的目录；
- 读写分离：读取工具和写入工具使用不同的权限与审批策略；
- 解析后再比对：统一 URI、大小写、路径分隔符和符号链接策略；
- 限制文件类型与大小：避免把二进制、密钥和超大日志送入模型；
- 绑定会话身份：root 记录必须关联用户、租户、设备和 MCP 会话；
- 记录 root 变更：审计中保存变更前后摘要，而不是把整份敏感路径写入日志；
- 用攻击性测试验证：覆盖 `..`、绝对路径、符号链接、大小写差异和工作区切换。

## 七、总结

MCP Roots 解决的是“本次会话希望开放哪些文件范围”的协议协作问题。对于 Java/Spring Boot 开发者，正确落地顺序是：把 roots 当作输入，规范化 URI 和真实路径，执行服务端授权交集，再让文件工具访问。

当你把 Roots、操作系统权限、业务授权、审批和审计分层处理，模型就不再凭一句自然语言决定文件边界；即使模型产生了越权路径，工具也能在进入文件系统前拒绝它。

## 参考资料

- [MCP Roots 规范（2025-06-18）](https://modelcontextprotocol.io/specification/2025-06-18/client/roots)
- [Spring AI MCP 官方文档](https://docs.spring.io/spring-ai/reference/api/mcp/mcp-overview.html)
- [Java Path.toRealPath 官方文档](https://docs.oracle.com/en/java/javase/17/docs/api/java.base/java/nio/file/Path.html#toRealPath(java.nio.file.LinkOption...))
- [OWASP Path Traversal](https://owasp.org/www-community/attacks/Path_Traversal)
