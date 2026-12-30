---
title: AI Agent 物料清单入门：模型、Prompt、MCP 工具和 Java 依赖到底谁变了
description: 面向 Java 与 Spring Boot 初学者，讲清如何用软件 SBOM 与 AgentManifest 记录模型、Prompt、工具、知识库和策略，支撑发布门禁与影响分析。
date: 2026-12-03
tags:
  - AI Agent
  - LLM
  - Spring Boot
  - MCP
  - SBOM
category: 可观测性、评测与生产运维
domain: observability-eval-ops
level: L3-进阶
articleType: deep-dive
---

# AI Agent 物料清单入门：模型、Prompt、MCP 工具和 Java 依赖到底谁变了

普通 Java 服务出现行为变化时，我们通常先比较应用版本和 Maven 依赖。对 AI Agent 来说，这还不够：代码没变，模型别名可能指向了新版本；Prompt、MCP 工具契约、RAG 索引或授权策略也可能已经更新。

解决这类问题，需要把传统软件物料清单与 Agent 特有依赖统一关联起来。本文给出一套适合 Spring Boot 项目的最小方案：**构建期生成标准 SBOM，发布期生成 Agent 物料清单，运行时只绑定清单摘要。**

> 版本与边界说明：本文依据 2026-12-03 可访问的 OWASP、NIST、CycloneDX 与 Spring Boot 官方资料。CycloneDX 可以描述软件、机器学习模型和数据集，Spring Boot 可以生成并暴露软件 SBOM；文中的 `AgentManifest`、发布门禁和运行绑定协议属于应用侧工程设计，不是 Spring AI、MCP 或 CycloneDX 已规定的统一 Agent BOM API。

## 一、背景：应用包没变，Agent 为什么突然答得不一样

假设一个采购 Agent 昨天还能正确调用询价工具，今天却开始遗漏供应商。排查时可能出现下面的对话：

```text
开发：应用镜像没有变化。
算法：模型名称还是 vendor-model-latest。
平台：MCP Server 昨晚升级过，但工具名没变。
业务：系统 Prompt 本周有人改过一句。
数据：知识库索引凌晨完成了重建。
```

每个人说的都可能是真的，但团队仍回答不了三个关键问题：

1. 当前发布物实际由哪些 Agent 组件组成；
2. 某次异常运行使用的是哪组组件；
3. 某个模型、工具或依赖曝出风险后，哪些发布和运行受影响。

传统 Maven 依赖树只能覆盖其中一部分。OWASP 的 Agentic Supply Chain 风险范围还包括模型、工具、插件、数据集、其他 Agent、MCP/A2A 接口和更新通道。因此，Agent 供应链盘点不能停在 JAR 包层面。

## 二、小白先理解三种“清单”

### 1. 软件 SBOM

SBOM（Software Bill of Materials）记录应用包含的软件组件，例如 Spring Boot、Jackson、模型 SDK 和它们的版本。它擅长回答：“这个应用包里有没有受影响的软件依赖？”

### 2. AI/ML-BOM

CycloneDX 的 ML-BOM 能描述机器学习模型、数据集、依赖关系、训练信息和模型卡等内容。它比普通 SBOM 更接近 AI 系统，但仍不等于一次 Agent 发布的完整运行契约。

### 3. Agent 物料清单

本文把应用侧补充清单称为 `AgentManifest`。它记录本次发布允许使用的模型、系统 Prompt、工具契约、MCP Server、知识库快照和策略 Bundle，并引用标准 SBOM 的摘要。

| 清单 | 主要回答的问题 | 不应被误解为 |
| --- | --- | --- |
| 软件 SBOM | 应用包含哪些软件包 | 完整 Agent 依赖清单 |
| ML-BOM | 使用了哪些模型和数据集 | Prompt、工具与授权协议 |
| AgentManifest | 本次 Agent 发布允许组合哪些受控制品 | 新的行业统一标准 |

`AgentManifest` 不替代标准格式，而是把暂时无法由标准 SBOM 完整表达的 Agent 运行依赖关联起来。

## 三、适用场景与不适用场景

### 适用场景

- 生产环境同时使用多个模型、Prompt 和远程工具；
- MCP Server 或工具契约可以独立于应用发布；
- RAG 索引、Embedding 模型或授权策略经常更新；
- 需要事故复盘、漏洞影响分析或发布审计；
- 需要证明某次运行使用了哪组受控依赖。

### 不适用场景

- 一次性、单人、本地运行的最小实验；
- 只想用清单替代运行时授权、漏洞扫描或模型评估；
- 企图依靠 SHA-256 证明制品发布者身份；
- 希望做到字节级复现，但模型供应商只提供可变别名。

小型原型不必先建设完整平台，但进入多人协作或生产发布前，至少应固定应用版本、模型标识、Prompt 版本和工具契约。

## 四、清单应该记录什么

建议把字段来源也纳入设计：所有值都应来自构建产物、服务端配置或受信注册表，不能由模型生成。

| 物料 | 建议记录 | 不要记录 |
| --- | --- | --- |
| 应用 | 版本、Git 提交、软件 SBOM 摘要 | 本机绝对路径 |
| 模型 | 供应方、模型标识、可用快照标识、区域 | 虚构的精确版本 |
| Prompt | 业务版本、SHA-256、受控制品地址 | 未脱敏的秘密值 |
| 工具 | 稳定业务 ID、协议、契约摘要、允许版本 | Token、Cookie、密码 |
| MCP Server | 包坐标或部署 ID、服务器身份 | 完整连接凭据 |
| RAG | 索引版本、语料快照、Embedding 模型 | 全量文档正文 |
| 策略 | Bundle 版本、摘要 | 只存在于 Prompt 的口头规则 |

如果供应商只提供 `latest` 一类可变模型别名，应如实记录别名、区域、观察时间和供应商返回的可用标识，并明确“无法保证字节级复现”。不能为了让清单看起来完整而编造版本号。

## 五、第一层：用 Spring Boot 生成软件 SBOM

Spring Boot 官方文档说明，Maven 与 Gradle 构建都可以生成 CycloneDX SBOM。Maven 项目可以使用 CycloneDX Maven Plugin；实际版本应以项目采用的 Spring Boot 文档、父 POM 和组织插件基线为准，不要从博客复制一个长期固定的版本号。

```xml
<plugin>
    <groupId>org.cyclonedx</groupId>
    <artifactId>cyclonedx-maven-plugin</artifactId>
</plugin>
```

构建结果应与应用包一起保存到制品库。启用 Actuator 后，Spring Boot 还能通过 `sbom` 端点暴露应用 SBOM，但它不会自动发现模型、Prompt、MCP 工具或 RAG 索引。

完整 SBOM 可能泄露内部组件和版本，不能因为 Actuator 提供端点就匿名暴露到公网。Spring Boot 默认只暴露 `health`，增加端点前应通过 Spring Security 和网络边界限制访问。

## 六、第二层：在 Java 中定义 AgentManifest

下面的数据结构只表达必要业务字段，不为假设中的通用性增加复杂继承体系。

```java
/**
 * Agent 发布物料清单。
 *
 * <p>描述一次受控发布所依赖的软件清单、模型、系统 Prompt、工具契约、
 * 知识库和策略制品。所有字段必须来自构建产物、服务端配置或受信注册表。</p>
 *
 * @param applicationVersion 应用发布版本
 * @param gitCommit Git 提交标识
 * @param softwareSbomSha256 软件 SBOM 的 SHA-256 摘要
 * @param model 模型物料
 * @param prompt 系统 Prompt 物料
 * @param tools 允许接入的工具契约
 * @param knowledgeBase 知识库物料
 * @param policy 策略物料
 */
public record AgentManifest(
        String applicationVersion,
        String gitCommit,
        String softwareSbomSha256,
        ModelMaterial model,
        PromptMaterial prompt,
        List<ToolMaterial> tools,
        KnowledgeBaseMaterial knowledgeBase,
        PolicyMaterial policy) {
}

/**
 * Agent 工具契约物料。
 *
 * @param toolId 稳定业务工具标识
 * @param protocol 工具协议类型，例如 MCP 或 HTTP
 * @param serverIdentity 受信服务器身份
 * @param contractSha256 规范化工具契约的 SHA-256 摘要
 * @param allowedVersion 允许接入的工具版本
 */
public record ToolMaterial(
        String toolId,
        String protocol,
        String serverIdentity,
        String contractSha256,
        String allowedVersion) {
}
```

这里的 `contractSha256` 应基于稳定、规范化后的契约计算。直接对格式可能变化的 JSON 字符串求摘要，会因为字段顺序或空白变化产生假差异。

## 七、发布时怎样生成稳定摘要

发布流程可以设计为：

```text
构建应用与标准 SBOM
  -> 读取受控模型、Prompt、工具、RAG 与策略配置
  -> 校验所有生产依赖均已登记
  -> 按确定字段顺序生成 AgentManifest
  -> 对规范化字节计算 SHA-256
  -> 保存应用包、SBOM、AgentManifest 与发布证明
  -> 部署并记录 agentBomDigest
```

生成摘要时要保证同一份逻辑内容得到同一结果。例如使用 Jackson 时，应固定 Map 键排序和属性顺序，并拒绝运行时临时字段混入清单。

```java
/**
 * Agent 物料清单摘要服务。
 *
 * <p>负责把已经通过发布校验的清单序列化为稳定字节并计算内容摘要。</p>
 */
@Service
public class AgentManifestDigestService {

    private final ObjectMapper objectMapper;

    public AgentManifestDigestService(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper.copy()
                .enable(MapperFeature.SORT_PROPERTIES_ALPHABETICALLY)
                .enable(SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS);
    }

    /**
     * 计算 Agent 物料清单的 SHA-256 摘要。
     *
     * @param manifest 已通过发布门禁校验的物料清单
     * @return 小写十六进制摘要
     * @throws JsonProcessingException 清单无法序列化时抛出
     */
    public String sha256(AgentManifest manifest) throws JsonProcessingException {
        // MAIN：摘要输入必须使用确定性序列化，避免字段顺序变化制造虚假版本。
        byte[] canonicalBytes = objectMapper.writeValueAsBytes(manifest);
        return DigestUtils.sha256Hex(canonicalBytes);
    }
}
```

SHA-256 只能帮助识别“内容是否相同”，不能证明“是谁发布的”。如需来源证明，应使用组织的制品签名、证明或发布系统，不能把哈希值描述成数字签名。

## 八、运行时只绑定摘要，不复制完整清单

每次 Agent Run 建议保存：

```text
run_id
application_version
agent_bom_digest
manifest_artifact_uri
started_at
```

完整清单放在访问受控的制品库中，运行记录只保存摘要和引用。这样既减少重复数据，又能按摘要快速回答：

- 哪些异常运行使用了同一个 Prompt；
- 某个 MCP Server 版本影响了哪些发布；
- 某个模型别名更新前后，运行质量是否发生变化；
- 某个 Java 依赖漏洞对应哪些 Agent 清单。

动态发现 MCP 工具时，也不能自动把新工具加入生产清单。正确做法是先校验服务器身份与工具契约摘要；发现未登记工具时触发重新评估并失败关闭。

## 九、把清单变成发布门禁

只有清单而没有门禁，最终会变成没人维护的 JSON。发布流水线至少应验证：

1. 软件 SBOM 已生成且摘要可读取；
2. 模型、Prompt、工具、知识库和策略必填字段完整；
3. 工具服务器身份与契约摘要位于允许列表；
4. Prompt、索引和策略引用的制品真实存在；
5. 清单中没有 Token、Cookie、密码和完整连接串；
6. 未登记依赖不能进入生产；
7. 应用包、SBOM 与 AgentManifest 作为同一发布单元保存；
8. 运行日志能关联 `agentBomDigest`，但不打印完整敏感清单。

对模型或远程工具无法提供不可变版本的场景，门禁不应静默填默认值。应该明确标记可复现能力受限，再由风险政策决定是否允许进入目标环境。

## 十、常见坑

### 1. 把 Maven SBOM 当成完整 Agent 清单

它无法自动覆盖 Prompt、远程工具、MCP Server、RAG 索引和策略 Bundle。

### 2. 声称 Actuator 会自动发现 Agent 组件

`/actuator/sbom` 面向软件 SBOM。Agent 特有物料需要应用或发布流水线显式登记。

### 3. 用模型输出填清单

模型可以描述它“认为”调用了什么，但权威清单必须来自受信配置、注册表和制品库。

### 4. 把摘要当成签名

摘要能发现内容不同，却不能证明发布者身份，也不能单独阻止攻击者同时替换文件和摘要。

### 5. 把秘密写进清单

清单记录凭据引用或服务器身份，不保存 Token、Cookie、数据库密码和完整连接串。

### 6. 认为有 BOM 就等于安全合规

物料清单只解决“有什么、在哪里、谁用了它”。运行时授权、工具结果验证、漏洞扫描、模型评估、供应商尽调和审计日志仍需独立建设。

## 十一、实践建议

建议按三步逐渐落地：

1. **先能回答版本问题**：固定应用、模型、Prompt 和工具契约，生成一个受控 `AgentManifest`；
2. **再能回答影响范围**：让每次运行绑定 `agentBomDigest`，建立按组件反查发布与运行的索引；
3. **最后形成发布控制**：未登记依赖失败关闭，清单与 SBOM 一起签名、存档和审计。

测试时重点覆盖：字段顺序变化是否保持相同摘要、Prompt 内容变化是否产生新摘要、动态发现未登记工具是否被拒绝、模型只有可变别名时是否如实标记，以及清单端点是否受到授权保护。

## 十二、总结

AI Agent 的真实发布物不只有一个 JAR 或镜像，还包括模型、Prompt、工具、MCP Server、知识库和策略。

一套可落地的物料清单方案应做到：

- 用标准 SBOM 管理 Java 软件依赖；
- 用 ML-BOM 表达适合标准化的模型和数据集信息；
- 用应用侧 `AgentManifest` 关联 Agent 特有受控制品；
- 发布时生成稳定摘要，运行时绑定 `agentBomDigest`；
- 未登记依赖失败关闭，完整清单只向授权运维人员开放；
- 明确摘要、签名、可复现性与合规之间的边界。

最值得记住的一句话是：**无法说清一次 Agent 运行由什么组成，就很难可靠复盘它为什么变化，也无法快速判断下一次供应链风险会影响谁。**

## 参考资料

- [OWASP：ASI04 Agentic Supply Chain Vulnerabilities](https://genai.owasp.org/agentic-applications-2026/asi04-agentic-supply-chain-vulnerabilities/)
- [NIST：AI Risk Management Framework Generative AI Profile](https://www.nist.gov/publications/artificial-intelligence-risk-management-framework-generative-artificial-intelligence)
- [CycloneDX：Machine Learning Bill of Materials](https://www.cyclonedx.org/capabilities/mlbom/)
- [CycloneDX：1.7 JSON Reference](https://www.cyclonedx.org/docs/1.7/json/)
- [CycloneDX：AI/ML-BOM Authoritative Guide](https://cyclonedx.org/guides/OWASP_CycloneDX-Authoritative-Guide-to-AI-ML-BOM-en.pdf)
- [Spring Boot：Generate an SBOM](https://docs.spring.io/spring-boot/how-to/build.html#howto.build.generate-an-sbom)
- [Spring Boot：Actuator Endpoints](https://docs.spring.io/spring-boot/reference/actuator/endpoints.html)
- [Spring Boot 3.3：SBOM REST API](https://docs.spring.io/spring-boot/3.3/api/rest/actuator/sbom.html)
