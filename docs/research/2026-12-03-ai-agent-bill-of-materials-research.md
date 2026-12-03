# AI Agent 物料清单研究笔记

## 选题

拟写文章：**《AI Agent 物料清单入门：模型、Prompt、MCP 工具和 Java 依赖到底谁变了》**。

核心工程问题：传统 SBOM 能回答 Spring Boot 应用包含哪些软件包，却不能完整回答一次 Agent 发布或运行实际依赖了哪个模型版本、哪份系统 Prompt、哪些 MCP/HTTP 工具、哪些知识库索引与策略文件。当线上行为变化或供应链风险暴露时，如果没有统一快照，团队难以判断影响范围，也无法可靠复现旧运行。

## 与仓库已有文章的边界

已检查 `docs/articles` 中的 AI Agent、Spring AI、MCP 相关文章标题，重点排除了以下近似主题：

- `ai-agent-tool-provenance-for-java-beginners.md`：关注单次工具结果来自哪里、如何形成来源证据；本文关注部署与运行依赖的整体库存。
- `ai-agent-tool-catalog-cache-drift-for-java-beginners.md`：关注工具目录缓存与服务端实际目录不一致；本文关注跨模型、Prompt、工具、知识库和软件包的统一物料快照。
- `ai-agent-run-reproducibility-snapshot-for-java-beginners.md`：关注一次运行的可复现输入与配置快照；本文以供应链盘点、影响分析和发布门禁为主，可将 `agentBomDigest` 作为运行快照的一个引用，而不重复解释整套复现协议。
- `ai-agent-model-drift-monitoring-for-java-beginners.md`：关注模型输出质量随时间变化；本文只记录模型供应方、模型标识、版本/快照信息及风险状态，不讨论统计漂移检测。
- `spring-ai-prompt-versioning-and-canary-release-for-beginners.md`：关注 Prompt 版本和灰度；本文把 Prompt 当成物料清单中的一种受控制品。
- `ai-agent-recursive-delegation-governance-for-java-beginners.md` 与 A2A 文章：关注运行时委派边界；本文只登记被允许接入的 Agent/MCP/工具依赖及其版本和摘要。

因此本文不是“再做一套调用日志”，而是解决：**当前发布物与一次运行究竟由哪些 Agent 组件组成，组件变更后如何定位影响范围并阻止未登记依赖上线。**

## 一手资料确认的事实

### 1. Agent 供应链不只包含传统软件依赖

OWASP `ASI04: Agentic Supply Chain Vulnerabilities` 明确把模型、模型权重、工具、插件、数据集、其他 Agent、MCP/A2A 接口、Agent 注册表以及更新通道都列入 Agent 供应链风险范围。该页面还指出，Agent 系统会在运行时动态组合外部工具和 Agent persona，因此风险面不同于只在构建期固定依赖的传统软件供应链。

文章可据此得出：只生成 Maven 依赖 SBOM 不足以描述 Agent 系统，但 OWASP 并没有规定一个现成的“Agent BOM”Java API。把这些组件统一登记为 `AgentManifest` 是应用层工程设计，不应宣称为 Spring AI 或 MCP 的标准能力。

来源：

- https://genai.owasp.org/agentic-applications-2026/asi04-agentic-supply-chain-vulnerabilities/
- https://genai.owasp.org/agentic-applications-2026/

### 2. NIST 要求持续管理第三方生成式 AI 资源的价值链风险

NIST AI 600-1 的 `MANAGE 3.1` 要求定期监控第三方资源的风险与收益，并记录风险控制；`MG-3.1-001` 至 `MG-3.1-003` 涵盖第三方数据集、模型、微调模型和 RAG 后重新评估风险，以及测试价值链中的数据投毒、恶意软件、隐私和本地化等风险。

文章可据此把物料清单定位为影响分析和风险复核的基础数据，而不是“生成一份 JSON 就合规”。NIST 文档提供风险管理建议，不会保证某种 BOM 格式自动满足法律或行业合规要求。

来源：

- https://www.nist.gov/publications/artificial-intelligence-risk-management-framework-generative-artificial-intelligence
- https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.600-1.pdf （重点见 MANAGE 3.1）

### 3. CycloneDX 已能描述机器学习模型和数据集，但不是完整 Agent 运行协议

CycloneDX 官方 ML-BOM 能力页说明，其 AI/ML-BOM 可以表示模型、数据集、依赖关系、数据来源、训练方法和 AI 框架配置。CycloneDX 1.7 的 `modelCard` 可描述预期用途、限制、训练参数、数据集与性能指标；机器学习模型作为 `machine-learning-model` 类型组件登记。

官方权威指南说明，ML-BOM 支持从 CycloneDX 1.5 起提供。写作时应避免把 1.7 字段示例写成所有旧工具链都能消费；真正使用前需要确认组织当前的 CycloneDX 生成器、验证器和制品库支持的规范版本。

CycloneDX ML-BOM 适合登记模型与数据集，但系统 Prompt、MCP 工具允许列表、知识库索引快照、策略 Bundle 等 Agent 特有制品未必都有专用标准字段。可在文章中演示独立的 `agent-manifest.json`，并以摘要或 external reference 与标准 SBOM/ML-BOM 关联；不要滥用模型卡字段伪装 Prompt 或运行时授权策略。

来源：

- https://www.cyclonedx.org/capabilities/mlbom/
- https://www.cyclonedx.org/docs/1.7/json/
- https://cyclonedx.org/guides/OWASP_CycloneDX-Authoritative-Guide-to-AI-ML-BOM-en.pdf

### 4. Spring Boot 可以生成并暴露应用 SBOM

Spring Boot 官方构建文档说明，Maven 和 Gradle 都可以在构建时生成 CycloneDX SBOM。使用 Maven 且继承 `spring-boot-starter-parent` 时，可声明 `org.cyclonedx:cyclonedx-maven-plugin` 使用预配置。当前官方文档还说明，Spring Boot Actuator 的 `sbom` 端点可暴露应用 SBOM，能自动识别 CycloneDX，并能配置额外 SBOM。

安全边界：Actuator 默认只通过 HTTP/JMX 暴露 `health`；官方明确提醒，公开其他端点前应评估敏感信息并用防火墙或 Spring Security 保护。因此文章不能建议把完整物料清单匿名暴露到公网。

版本边界：仓库读者可能使用 Spring Boot 3.x 或 4.x。文章应写“以当前项目采用的 Spring Boot 官方文档和插件版本为准”，不硬编码未经项目 `pom.xml` 确认的插件版本。`/actuator/sbom` 能暴露软件 SBOM，不等于它会自动收集模型、Prompt 或远程 MCP 工具。

来源：

- https://docs.spring.io/spring-boot/how-to/build.html#howto.build.generate-an-sbom
- https://docs.spring.io/spring-boot/reference/actuator/endpoints.html#actuator.endpoints.kubernetes-probes （页面内 Software Bill of Materials 小节；锚点可能随文档版本调整）
- https://docs.spring.io/spring-boot/3.3/api/rest/actuator/sbom.html

## Java / Spring Boot 落地推导

以下属于应用侧工程方案，不是 Spring AI、MCP、CycloneDX 或 NIST 强制规定的 API。

### 清单分两层

1. **构建期 SBOM**：由 CycloneDX Maven 插件记录 JAR、Spring、SDK 等软件依赖，作为不可变构建制品随应用发布。
2. **Agent 物料清单**：由应用在发布阶段生成，记录 Agent 特有依赖，并引用构建期 SBOM 摘要。建议最少包含：
   - `applicationVersion`、`gitCommit`、`softwareSbomDigest`；
   - 模型供应方、模型标识、可获得的快照/版本标识、区域；
   - 系统 Prompt 文件路径、业务版本与 SHA-256；
   - 工具的稳定业务 ID、协议类型、服务器身份、契约摘要、允许版本；
   - MCP Server 包坐标或受控部署标识，不记录 Token、Cookie 或完整凭据；
   - RAG 索引版本、语料快照 ID、Embedding 模型标识；
   - 授权策略/Guardrail Bundle 版本与摘要。

### 发布与运行边界

- 发布流水线验证所有生产依赖都已登记，未登记组件失败关闭；不得由模型在运行时任意增加物料。
- 清单内容排序并规范化后计算 SHA-256，生成 `agentBomDigest`。摘要用于识别内容，不等于数字签名；如需证明发布者身份，应由制品签名/证明系统负责，文章不把哈希写成防篡改签名。
- 每次 `AgentRun` 只保存 `agentBomDigest` 和物料清单制品地址，避免把完整清单重复写入每条运行记录。
- 动态发现工具时，应先匹配受信服务器身份和允许的工具契约摘要；发现新工具只触发重新评估，不应自动加入生产允许列表。
- 供应商可能只提供可变模型别名而没有不可变版本号。此时必须如实记录别名、请求区域、观察时间和供应商返回的可用标识，并注明无法做到字节级复现，不能虚构模型版本。

### 可用于文章的 Java 数据结构方向

可使用 Java `record` 或不可变 POJO 直接表达主流程，不额外抽取无业务语义的一次性 `buildXXX` 方法：

```java
/**
 * Agent 发布物料清单。
 *
 * @param applicationVersion 应用发布版本
 * @param softwareSbomSha256 软件 SBOM 的 SHA-256 摘要
 * @param model 模型依赖
 * @param prompt 系统 Prompt 制品
 * @param tools 允许接入的工具契约
 * @param knowledgeBase 知识库快照
 */
public record AgentManifest(
        String applicationVersion,
        String softwareSbomSha256,
        ModelMaterial model,
        PromptMaterial prompt,
        List<ToolMaterial> tools,
        KnowledgeBaseMaterial knowledgeBase) {
}
```

示例中所有字段应由服务端配置、构建产物或受信注册表产生，不能从模型输出填充。工具描述全文可能包含敏感内部信息，生产清单可保存契约摘要和受控制品引用，而非直接公开全文。

### 建议的发布门禁

1. 构建应用与标准 SBOM。
2. 读取受控模型、Prompt、工具、RAG 与策略配置，生成 Agent 物料清单。
3. 校验必填字段、允许列表、摘要和制品可访问性。
4. 将 SBOM、Agent 清单和应用包作为同一发布单元保存。
5. 部署后只向受权运维接口暴露清单摘要；完整清单在内部制品库查询。
6. 运行日志写入 `agentBomDigest`，漏洞或模型/工具变更出现时按摘要反查受影响运行。

## 适用与不适用边界

适用：多模型/多工具生产 Agent、动态 MCP 生态、受监管或需要事故复盘的系统、需要快速回答第三方依赖影响范围的团队。

不适用：一次性本地实验、完全不接第三方模型/工具的最小原型，可能不值得立即建设完整清单平台；但进入多人协作或生产发布前仍应至少固定应用、模型、Prompt 与工具版本。

物料清单不能替代：运行时授权、工具结果验证、漏洞扫描、制品签名、模型评估、供应商尽调和审计日志。它首先解决“有什么、在哪里、哪次运行用了它”，其他控制仍需独立落实。

## 常见误写风险

- 把传统 Maven SBOM 写成完整 Agent 清单。
- 声称 Spring Boot Actuator 会自动发现模型、Prompt、MCP Server 或 RAG 索引。
- 把 SHA-256 摘要描述为数字签名或来源证明。
- 遇到供应商可变模型别名时虚构精确版本号。
- 把访问令牌、Cookie、数据库密码或完整连接串写进清单。
- 直接公开 `/actuator/sbom` 或自定义清单端点，忽略官方的端点暴露与鉴权警告。
- 认为“有 BOM”就等于供应链安全或法规合规。

## 文章建议结构

1. 线上回答变了，却说不清是模型、Prompt、工具还是代码变化。
2. 小白理解：SBOM、ML-BOM、Agent 物料清单三者关系。
3. 适用与不适用场景。
4. Spring Boot 生成软件 SBOM，应用侧补充 `AgentManifest`。
5. 发布时生成规范化摘要，运行只绑定 `agentBomDigest`。
6. 变更影响分析与发布门禁。
7. 常见坑与安全边界。
8. 实践建议、总结、官方参考资料。

## 主要参考资料

- OWASP ASI04 Agentic Supply Chain Vulnerabilities：https://genai.owasp.org/agentic-applications-2026/asi04-agentic-supply-chain-vulnerabilities/
- NIST AI 600-1：https://www.nist.gov/publications/artificial-intelligence-risk-management-framework-generative-artificial-intelligence
- CycloneDX ML-BOM：https://www.cyclonedx.org/capabilities/mlbom/
- CycloneDX 1.7 JSON Reference：https://www.cyclonedx.org/docs/1.7/json/
- CycloneDX AI/ML-BOM Guide：https://cyclonedx.org/guides/OWASP_CycloneDX-Authoritative-Guide-to-AI-ML-BOM-en.pdf
- Spring Boot 构建期 CycloneDX SBOM：https://docs.spring.io/spring-boot/how-to/build.html#howto.build.generate-an-sbom
- Spring Boot Actuator Endpoints（SBOM 与端点安全）：https://docs.spring.io/spring-boot/reference/actuator/endpoints.html
- Spring Boot 3.3 SBOM REST API：https://docs.spring.io/spring-boot/3.3/api/rest/actuator/sbom.html
