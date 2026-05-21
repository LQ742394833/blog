---
title: Spring Boot 项目搭建
description: 从 Spring Initializr、Maven、Spring AI BOM、OpenAI 配置到最小连通性接口，搭建 Spring AI 示例项目。
date: 2026-05-21
tags:
  - Spring AI
  - Spring Boot
  - 环境准备
category: SpringAI 教程
---

# Spring Boot 项目搭建

这一节准备一个 Spring Boot + Spring AI 的最小项目。目标是把依赖、配置、API Key 和启动检查一次性整理清楚，避免刚开始就卡在版本和环境变量上。

## 本地软件

建议准备：

- JDK 17 或更高版本。
- Maven 3.9 或 Gradle 8。
- IntelliJ IDEA 或 VS Code。
- 一个 OpenAI 兼容模型服务的 API Key。

检查 Java 版本：

```bash
java -version
```

检查 Maven 版本：

```bash
mvn -version
```

## 创建 Spring Boot 项目

推荐使用 [Spring Initializr](https://start.spring.io/) 创建项目：

```text
Project: Maven
Language: Java
Spring Boot: 3.4.x 或 3.5.x
Packaging: Jar
Java: 17
Dependencies:
  - Spring Web
```

创建后再手动加入 Spring AI 依赖。这样更容易理解项目里每个依赖的作用。

## Maven 完整示例

示例使用 Spring Boot 和 Spring AI OpenAI Starter：

```xml
<dependency>
    <groupId>org.springframework.ai</groupId>
    <artifactId>spring-ai-starter-model-openai</artifactId>
</dependency>
```

Spring AI 版本建议通过 BOM 管理。一个最小 `pom.xml` 可以这样写：

```xml
<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
    <modelVersion>4.0.0</modelVersion>

    <parent>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-parent</artifactId>
        <version>3.5.0</version>
        <relativePath/>
    </parent>

    <groupId>com.llcode</groupId>
    <artifactId>spring-ai-demo</artifactId>
    <version>0.0.1-SNAPSHOT</version>
    <name>spring-ai-demo</name>

    <properties>
        <java.version>17</java.version>
    </properties>

    <dependencies>
        <dependency>
            <groupId>org.springframework.boot</groupId>
            <artifactId>spring-boot-starter-web</artifactId>
        </dependency>

        <dependency>
            <groupId>org.springframework.ai</groupId>
            <artifactId>spring-ai-starter-model-openai</artifactId>
        </dependency>

        <dependency>
            <groupId>org.springframework.boot</groupId>
            <artifactId>spring-boot-starter-test</artifactId>
            <scope>test</scope>
        </dependency>
    </dependencies>

<dependencyManagement>
    <dependencies>
        <dependency>
            <groupId>org.springframework.ai</groupId>
            <artifactId>spring-ai-bom</artifactId>
            <version>1.1.6</version>
            <type>pom</type>
            <scope>import</scope>
        </dependency>
    </dependencies>
</dependencyManagement>

    <build>
        <plugins>
            <plugin>
                <groupId>org.springframework.boot</groupId>
                <artifactId>spring-boot-maven-plugin</artifactId>
            </plugin>
        </plugins>
    </build>
</project>
```

## application.yml

```yaml
spring:
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      base-url: https://api.openai.com
      chat:
        options:
          model: gpt-4o-mini
          temperature: 0.7
```

如果使用其它 OpenAI 兼容服务，把 `base-url` 和 `model` 改成服务商提供的值。

更完整的配置可以加入超时、日志和服务端端口：

```yaml
server:
  port: 8080

spring:
  application:
    name: spring-ai-demo
  ai:
    openai:
      api-key: ${OPENAI_API_KEY}
      base-url: ${OPENAI_BASE_URL:https://api.openai.com}
      chat:
        options:
          model: ${OPENAI_MODEL:gpt-4o-mini}
          temperature: 0.7

logging:
  level:
    org.springframework.ai: INFO
```

这样做的好处是：本地、测试环境、生产环境都可以通过环境变量切换模型和服务地址，不需要修改代码。

## 启动前检查

```bash
echo $OPENAI_API_KEY
```

Windows PowerShell：

```powershell
$env:OPENAI_API_KEY
```

如果没有输出，需要先配置环境变量。

PowerShell 临时设置：

```powershell
$env:OPENAI_API_KEY="你的 API Key"
$env:OPENAI_MODEL="gpt-4o-mini"
```

如果使用 OpenAI 兼容服务，还可以设置：

```powershell
$env:OPENAI_BASE_URL="https://你的服务地址"
```

Linux 或 macOS：

```bash
export OPENAI_API_KEY="你的 API Key"
export OPENAI_MODEL="gpt-4o-mini"
export OPENAI_BASE_URL="https://api.openai.com"
```

## 启动类

```java
package com.llcode.springai;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

@SpringBootApplication
public class SpringAiDemoApplication {

    public static void main(String[] args) {
        SpringApplication.run(SpringAiDemoApplication.class, args);
    }
}
```

启动：

```bash
mvn spring-boot:run
```

看到类似日志说明 Spring Boot 已启动：

```text
Tomcat started on port 8080
Started SpringAiDemoApplication
```

## 最小连通性测试

先创建一个简单接口，确认模型可以被调用：

```java
package com.llcode.springai;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
class HealthAiController {

    private final ChatClient chatClient;

    HealthAiController(ChatClient.Builder builder) {
        this.chatClient = builder.build();
    }

    @GetMapping("/ai/health")
    String health() {
        return chatClient.prompt()
            .user("只回答 OK")
            .call()
            .content();
    }
}
```

请求：

```bash
curl http://localhost:8080/ai/health
```

如果返回 `OK` 或类似内容，说明依赖、配置、API Key 和网络链路都已经打通。

## 项目结构建议

```text
src/main/java/com/llcode/springai
  SpringAiDemoApplication.java
  controller/
    AiChatController.java
  service/
    AiChatService.java
  dto/
    ChatRequest.java
    ChatResponse.java

src/main/resources
  application.yml
```

刚入门时可以把代码写在一个 Controller 里。进入真实项目后，建议把模型调用放到 Service 层，方便测试、复用和统一异常处理。
