import { defineConfig } from 'vitepress'

export default defineConfig({
  title: 'LLCoding博客',
  titleTemplate: 'LLCoding博客 | :title',
  description: '专注 Java、AI 应用开发和工程实践的个人技术教程站',
  lang: 'zh-CN',
  cleanUrls: true,
  lastUpdated: true,
  appearance: true,
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/images/llcode-logo.svg' }]
  ],
  themeConfig: {
    logo: '/images/llcode-logo.svg',
    nav: [
      { text: '首页', link: '/' },
      { text: 'Spring AI 教程', link: '/spring-ai/' },
      { text: '技术专栏', link: '/columns/' },
      { text: '文章归档', link: '/articles/' },
      { text: '关于 LLCoding', link: '/about' }
    ],
    sidebar: {
      '/spring-ai/': [
        {
          text: 'SpringAI 菜鸟教程',
          items: [
            { text: '教程介绍', link: '/spring-ai/' },
            { text: '01. Spring AI 是什么', link: '/spring-ai/01-intro' },
            { text: '02. Spring Boot 项目搭建', link: '/spring-ai/02-quick-start' },
            { text: '03. 第一个 ChatClient 示例', link: '/spring-ai/03-chat-client' },
            { text: '04. 多模态模型选择和使用', link: '/spring-ai/04-multimodal-models' },
            { text: '05. 向量模型的使用', link: '/spring-ai/05-embedding-models' },
            { text: '06. 提示词工程', link: '/spring-ai/04-prompt-template' },
            { text: '07. Function Calling', link: '/spring-ai/05-function-calling' },
            { text: '08. RAG 增强检索', link: '/spring-ai/05-rag-basic' },
            { text: '09. 常见错误与排查', link: '/spring-ai/06-troubleshooting' }
          ]
        }
      ],
      '/articles/': [
        {
            text: '技术文章归档',
            items: [
              { text: '归档说明', link: '/articles/' },
              { text: 'Agent Bench + Agent Judge 入门', link: '/articles/agent-bench-and-agent-judge-for-java-beginners' },
              { text: 'Agent Sandbox + Spring AI 入门', link: '/articles/agent-sandbox-spring-ai-code-execution-for-beginners' },
              { text: 'Agentgateway + Spring AI MCP 网关入门', link: '/articles/agentgateway-spring-ai-mcp-gateway-for-beginners' },
              { text: 'Restate + Spring AI 入门', link: '/articles/restate-spring-ai-durable-agent-for-beginners' },
              { text: 'Spring AI + Langfuse 工程化入门', link: '/articles/spring-ai-langfuse-opentelemetry-observability-for-beginners' },
              { text: 'Spring AI Agent 交互澄清与运行控制入门', link: '/articles/spring-ai-agent-interaction-and-loop-control-for-java-beginners' },
              { text: 'Spring AI + DeepSeek 工程化入门', link: '/articles/spring-ai-deepseek-engineering-for-beginners' },
              { text: 'Spring AI Alibaba Agent Framework 入门', link: '/articles/spring-ai-alibaba-react-agent-and-workflow-for-java-beginners' },
              { text: 'Temporal + Spring AI 入门', link: '/articles/temporal-spring-ai-durable-agent-for-beginners' },
              { text: 'Spring AI + Google GenAI 工程化入门', link: '/articles/spring-ai-google-genai-gemini-engineering-for-beginners' },
              { text: 'Spring AI + MCP Apps 入门', link: '/articles/spring-ai-mcp-apps-interactive-ui-for-beginners' },
              { text: 'Spring AI + Anthropic 工程化入门', link: '/articles/spring-ai-anthropic-prompt-caching-thinking-citations-for-beginners' },
              { text: 'LangChain4j Agentic + Spring Boot 入门', link: '/articles/langchain4j-agentic-spring-boot-for-java-beginners' },
              { text: 'Spring AI + AG-UI 协议入门', link: '/articles/spring-ai-ag-ui-protocol-for-java-beginners' },
              { text: 'Google ADK for Java + Spring AI 入门', link: '/articles/google-adk-java-spring-ai-workflow-agents-for-beginners' },
              { text: 'Spring AI Subagent 与 TaskTool 入门', link: '/articles/spring-ai-subagent-task-tool-for-java-beginners' },
              { text: 'Spring AI + Docling 文档解析入门', link: '/articles/spring-ai-docling-document-parsing-for-beginners' },
              { text: 'AI Agent Plan-and-Execute 入门', link: '/articles/ai-agent-plan-and-execute-for-java-beginners' },
              { text: 'LangGraph4j + Spring AI 入门', link: '/articles/langgraph4j-spring-ai-state-graph-for-java-beginners' },
              { text: 'Spring AI Agent Skills 入门', link: '/articles/spring-ai-agent-skills-progressive-disclosure-for-beginners' },
              { text: 'MCP CIMD 客户端注册入门', link: '/articles/mcp-cimd-client-registration-for-java-beginners' },
              { text: 'A2A Artifact 流式组装入门', link: '/articles/ai-agent-a2a-artifact-stream-assembly-for-java-beginners' },
              { text: 'MCP Sampling 退场迁移入门', link: '/articles/mcp-sampling-retirement-migration-for-java-beginners' },
              { text: 'Spring AI 2.1 会话召回入门', link: '/articles/spring-ai-session-recall-for-beginners' },
              { text: 'A2A 补充输入恢复入门', link: '/articles/ai-agent-a2a-input-required-resume-for-java-beginners' },
              { text: 'MCP Resource Links 安全消费入门', link: '/articles/mcp-resource-links-safe-consumption-for-java-beginners' },
              { text: 'Spring AI MCP 资源订阅一致性入门', link: '/articles/spring-ai-mcp-resource-subscription-consistency-for-beginners' },
              { text: 'A2A 流式订阅恢复入门', link: '/articles/ai-agent-a2a-stream-resubscription-for-java-beginners' },
              { text: 'A2A 任务访问授权入门', link: '/articles/ai-agent-a2a-task-ownership-authorization-for-java-beginners' },
              { text: 'A2A 推送通知入门', link: '/articles/ai-agent-a2a-push-notification-security-for-java-beginners' },
              { text: 'AI Agent 会话污点追踪入门', link: '/articles/ai-agent-session-taint-tracking-for-java-beginners' },
              { text: 'A2A 任务取消入门', link: '/articles/ai-agent-a2a-task-cancellation-for-java-beginners' },
              { text: 'AI Agent A2A 卡片信任入门', link: '/articles/ai-agent-a2a-agent-card-trust-for-java-beginners' },
              { text: 'Spring AI Agent 0.8 入门', link: '/articles/spring-ai-agent-type-safe-graph-for-beginners' },
              { text: 'Spring AI 模型结束原因入门', link: '/articles/spring-ai-finish-reason-governance-for-beginners' },
              { text: 'AI Agent 物料清单入门', link: '/articles/ai-agent-bill-of-materials-for-java-beginners' },
              { text: 'Spring AI 2.1 自带向量入门', link: '/articles/spring-ai-own-embeddings-for-beginners' },
              { text: 'AI Agent 多人审批聚合入门', link: '/articles/ai-agent-quorum-approval-gate-for-java-beginners' },
              { text: 'AI Agent 工具实例路由入门', link: '/articles/ai-agent-tool-instance-routing-for-java-beginners' },
              { text: 'Spring AI MCP 工具列表变更入门', link: '/articles/spring-ai-mcp-tool-list-change-for-beginners' },
              { text: 'AI Agent 授权决策缓存失效入门', link: '/articles/ai-agent-authorization-decision-cache-invalidation-for-java-beginners' },
              { text: 'Spring AI MCP HTTP 入口安全入门', link: '/articles/spring-ai-mcp-http-origin-host-security-for-beginners' },
              { text: 'AI Agent 数据驻留路由入门', link: '/articles/ai-agent-data-residency-routing-for-java-beginners' },
              { text: 'AI 模型请求合并入门', link: '/articles/ai-model-singleflight-request-coalescing-for-java-beginners' },
              { text: 'AI Agent 重试放大治理入门', link: '/articles/ai-agent-retry-amplification-control-for-java-beginners' },
              { text: 'Spring AI 多语言 RAG 入门', link: '/articles/spring-ai-multilingual-rag-for-beginners' },
              { text: 'AI Agent 运行状态机入门', link: '/articles/ai-agent-run-state-machine-for-java-beginners' },
              { text: 'Spring AI 决策式工具检索入门', link: '/articles/spring-ai-decision-tool-index-for-beginners' },
              { text: 'MCP Elicitation 敏感信息通道入门', link: '/articles/mcp-elicitation-sensitive-data-channel-for-java-beginners' },
              { text: 'AI Agent 工具描述投毒入门', link: '/articles/ai-agent-tool-metadata-poisoning-for-java-beginners' },
              { text: 'AI Agent 澄清门禁入门', link: '/articles/ai-agent-clarification-gate-for-java-beginners' },
              { text: 'Spring AI DecisionModel 入门', link: '/articles/spring-ai-decision-model-for-beginners' },
              { text: 'AI Agent 记忆召回授权入门', link: '/articles/ai-agent-memory-retrieval-authorization-for-java-beginners' },
              { text: 'AI Agent 系统提示词泄露防护入门', link: '/articles/ai-agent-system-prompt-leakage-defense-for-java-beginners' },
              { text: 'AI Agent 证据链入门', link: '/articles/ai-agent-evidence-citation-integrity-for-java-beginners' },
              { text: 'AI Agent 工具参数语义校验入门', link: '/articles/ai-agent-tool-argument-semantic-validation-for-java-beginners' },
              { text: 'AI Agent 策略即代码入门', link: '/articles/ai-agent-policy-as-code-for-java-beginners' },
              { text: 'AI 模型 Markdown 渲染安全入门', link: '/articles/ai-model-markdown-rendering-security-for-java-beginners' },
              { text: 'AI Agent 大结果制品化入门', link: '/articles/ai-agent-large-result-artifact-management-for-java-beginners' },
              { text: 'AI 模型请求对冲入门', link: '/articles/ai-model-hedged-requests-tail-latency-for-java-beginners' },
              { text: 'AI Agent 优雅停机入门', link: '/articles/ai-agent-graceful-shutdown-draining-for-java-beginners' },
              { text: 'AI Agent Baggage 上下文传播入门', link: '/articles/ai-agent-baggage-context-propagation-for-java-beginners' },
              { text: 'AI Agent 轨迹采样入门', link: '/articles/ai-agent-trace-tail-sampling-for-java-beginners' },
              { text: 'Spring AI RAG 检索延迟预算入门', link: '/articles/spring-ai-rag-retrieval-latency-budget-for-beginners' },
              { text: 'AI Agent 会话越权防护入门', link: '/articles/ai-agent-conversation-ownership-authorization-for-java-beginners' },
              { text: 'Spring AI RAG 元数据增强入门', link: '/articles/spring-ai-rag-metadata-enrichment-for-beginners' },
              { text: 'AI Agent 检查点敏感数据保护入门', link: '/articles/ai-agent-checkpoint-sensitive-data-protection-for-java-beginners' },
              { text: 'Spring AI RAG 查询分解入门', link: '/articles/spring-ai-rag-query-decomposition-for-beginners' },
              { text: 'Spring AI RAG 相似度阈值校准入门', link: '/articles/spring-ai-rag-similarity-threshold-calibration-for-beginners' },
              { text: 'AI Agent 授权撤销与紧急停止入门', link: '/articles/ai-agent-authorization-revocation-kill-switch-for-java-beginners' },
              { text: 'AI Agent 防篡改审计入门', link: '/articles/ai-agent-tamper-evident-audit-log-for-java-beginners' },
              { text: 'AI Agent 工具调用结果未知入门', link: '/articles/ai-agent-unknown-tool-outcome-reconciliation-for-java-beginners' },
              { text: 'AI Agent 职责分离入门', link: '/articles/ai-agent-separation-of-duties-for-java-beginners' },
              { text: 'Spring AI RAG 上下文压缩入门', link: '/articles/spring-ai-rag-contextual-compression-for-beginners' },
              { text: 'AI Agent 运行准入控制入门', link: '/articles/ai-agent-run-admission-control-for-java-beginners' },
              { text: 'Spring AI RRF 检索融合入门', link: '/articles/spring-ai-rrf-retrieval-fusion-for-beginners' },
              { text: 'AI Agent 模型漂移监控入门', link: '/articles/ai-agent-model-drift-monitoring-for-java-beginners' },
              { text: 'A2A 协议入门', link: '/articles/ai-agent-a2a-protocol-for-java-beginners' },
              { text: 'AI Agent MCP 集成入门', link: '/articles/ai-agent-mcp-multi-server-integration-for-java-beginners' },
              { text: 'Spring AI GraphRAG 入门', link: '/articles/spring-ai-graphrag-for-beginners' },
              { text: 'Spring AI HyDE 检索入门', link: '/articles/spring-ai-hyde-retrieval-for-beginners' },
              { text: 'AI Agent 目标完整性入门', link: '/articles/ai-agent-goal-integrity-for-java-beginners' },
              { text: 'Spring AI RAG 索引版本治理入门', link: '/articles/spring-ai-rag-index-versioning-for-beginners' },
              { text: 'AI Agent 工具凭据隔离入门', link: '/articles/ai-agent-tool-credential-isolation-for-java-beginners' },
              { text: 'AI Agent 工具舱壁隔离入门', link: '/articles/ai-agent-tool-bulkhead-isolation-for-java-beginners' },
              { text: 'AI Agent 工具风险分级入门', link: '/articles/ai-agent-tool-risk-classification-for-java-beginners' },
              { text: 'Spring AI 2.1 Message Parts 入门', link: '/articles/spring-ai-message-parts-for-beginners' },
              { text: 'Spring AI 多步调用成本计量入门', link: '/articles/spring-ai-cumulative-usage-for-tool-calling-for-beginners' },
              { text: 'AI Agent 时间语义入门', link: '/articles/ai-agent-time-semantics-for-java-beginners' },
              { text: 'Spring AI 2.1 会话压缩入门', link: '/articles/spring-ai-session-memory-token-compaction-for-beginners' },
              { text: 'AI Agent 运行状态版本迁移入门', link: '/articles/ai-agent-state-schema-migration-for-java-beginners' },
              { text: 'Spring AI 结构化输出自纠错入门', link: '/articles/spring-ai-structured-output-validation-self-correction-for-beginners' },
              { text: 'MCP 2026 无会话架构入门', link: '/articles/mcp-2026-stateless-architecture-for-java-beginners' },
              { text: 'Spring AI 查询路由入门', link: '/articles/spring-ai-query-routing-for-beginners' },
            { text: 'AI Agent 事件流契约入门', link: '/articles/ai-agent-event-stream-contract-for-java-beginners' },
            { text: 'Spring AI 父子分块检索入门', link: '/articles/spring-ai-parent-child-retrieval-for-beginners' },
              { text: 'AI Agent 并行工具结果合并入门', link: '/articles/ai-agent-deterministic-parallel-tool-merge-for-java-beginners' },
              { text: 'AI Agent 异步上下文传播入门', link: '/articles/ai-agent-async-context-propagation-for-java-beginners' },
              { text: 'Spring AI Tool Calling 结果契约入门', link: '/articles/spring-ai-tool-result-contract-for-beginners' },
              { text: 'Spring AI Evaluator 入门', link: '/articles/spring-ai-evaluator-ci-quality-gate-for-beginners' },
              { text: 'AI Agent 长报告生成入门', link: '/articles/ai-agent-long-form-generation-for-java-beginners' },
              { text: 'AI Agent 代码组织入门', link: '/articles/ai-agent-code-organization-for-java-beginners' },
              { text: 'Spring AI 工具调用上限与错误边界入门', link: '/articles/spring-ai-tool-call-limits-error-boundary-for-beginners' },
              { text: 'AI Agent 评测统计入门', link: '/articles/ai-agent-eval-statistics-for-java-beginners' },
              { text: 'Spring AI 长上下文选型入门', link: '/articles/spring-ai-long-context-vs-rag-for-beginners' },
              { text: 'AI Agent 单元测试入门', link: '/articles/ai-agent-unit-testing-strategy-for-java-beginners' },
              { text: 'Spring AI 多模态 RAG 入门', link: '/articles/spring-ai-multimodal-rag-for-beginners' },
              { text: 'OpenAI Webhook + Spring Boot 入门', link: '/articles/openai-webhooks-spring-boot-for-beginners' },
              { text: 'Spring AI Embedding 量化降本入门', link: '/articles/spring-ai-embedding-quantization-for-beginners' },
              { text: 'AI Agent 水平扩展入门', link: '/articles/ai-agent-horizontal-scaling-for-java-beginners' },
              { text: 'Spring AI Agentic RAG 入门', link: '/articles/spring-ai-agentic-rag-for-beginners' },
              { text: 'AI Agent 文件工具入门', link: '/articles/ai-agent-file-tool-security-for-java-beginners' },
              { text: 'AI Agent 高风险工具预演入门', link: '/articles/ai-agent-dry-run-confirmation-for-java-beginners' },
            { text: 'Spring AI MCP 能力协商入门', link: '/articles/spring-ai-mcp-capability-negotiation-for-beginners' },
              { text: 'AI Agent SLO 与错误预算入门', link: '/articles/ai-agent-slo-error-budget-for-java-beginners' },
              { text: 'AI 网关入门', link: '/articles/ai-agent-model-gateway-for-java-beginners' },
              { text: 'OpenAI Agents SDK 入门', link: '/articles/ai-agent-openai-agents-sdk-for-java-beginners' },
              { text: 'AI Agent 数据保留与删除入门', link: '/articles/ai-agent-data-retention-deletion-for-java-beginners' },
              { text: 'AI Agent 数据库工具入门', link: '/articles/ai-agent-database-read-tool-for-java-beginners' },
              { text: 'AI Agent 模型降级链入门', link: '/articles/ai-agent-model-fallback-chain-for-java-beginners' },
              { text: 'AI Agent 输入预算入门', link: '/articles/ai-agent-input-budget-for-java-beginners' },
              { text: 'AI Agent 模型裁判入门', link: '/articles/ai-agent-llm-as-judge-calibration-for-java-beginners' },
              { text: 'AI Agent ReAct 模式入门', link: '/articles/ai-agent-react-pattern-for-java-beginners' },
              { text: 'AI Agent 反馈闭环入门', link: '/articles/ai-agent-feedback-loop-for-java-beginners' },
              { text: 'AI Agent 身份与委托入门', link: '/articles/ai-agent-identity-delegation-for-java-beginners' },
              { text: 'AI Agent 工具描述工程入门', link: '/articles/ai-agent-tool-description-engineering-for-java-beginners' },
              { text: 'AI Agent 长期记忆入门', link: '/articles/ai-agent-long-term-memory-for-java-beginners' },
              { text: 'AI Agent 主管编排入门', link: '/articles/ai-agent-supervisor-orchestration-for-java-beginners' },
              { text: 'Spring AI 语义缓存入门', link: '/articles/spring-ai-semantic-cache-for-beginners' },
              { text: 'AI Agent 反思循环入门', link: '/articles/ai-agent-reflection-loop-for-java-beginners' },
              { text: 'MCP 授权入门', link: '/articles/mcp-oauth2-authorization-for-java-beginners' },
              { text: 'Spring AI RAG 生成质量评测入门', link: '/articles/spring-ai-rag-generation-evaluation-for-beginners' },
              { text: 'AI Agent 分页工具遍历入门', link: '/articles/ai-agent-cursor-pagination-for-java-beginners' },
              { text: 'AI Agent 非确定性断言入门', link: '/articles/ai-agent-non-deterministic-assertion-for-java-beginners' },
                { text: 'AI Agent 代码执行工具沙箱入门', link: '/articles/ai-agent-code-execution-sandbox-for-java-beginners' },
              { text: 'Spring AI RAG 检索结果去重入门', link: '/articles/spring-ai-rag-result-deduplication-diversity-for-beginners' },
              { text: 'Spring AI + Testcontainers 向量检索集成测试入门', link: '/articles/spring-ai-pgvector-testcontainers-integration-testing-for-beginners' },
              { text: 'MCP 2026 日志迁移入门', link: '/articles/mcp-2026-logging-migration-for-java-beginners' },
              { text: 'Spring AI MCP 注解入门', link: '/articles/spring-ai-mcp-annotations-for-beginners' },
              { text: 'AI Agent 可复现运行入门', link: '/articles/ai-agent-run-reproducibility-snapshot-for-java-beginners' },
              { text: 'AI Agent 暂停与恢复入门', link: '/articles/ai-agent-pause-resume-human-handoff-for-java-beginners' },
              { text: 'Spring AI MCP Progress 入门', link: '/articles/spring-ai-mcp-progress-notifications-for-beginners' },
              { text: 'Spring AI MCP Streamable HTTP 入门', link: '/articles/spring-ai-mcp-streamable-http-transport-for-beginners' },
            { text: 'AI Agent 审批有效期入门', link: '/articles/ai-agent-approval-expiration-binding-for-java-beginners' },
            { text: 'AI Agent 事务边界入门', link: '/articles/ai-agent-transaction-boundary-for-java-beginners' },
              { text: 'Spring AI 评测集版本治理入门', link: '/articles/spring-ai-evaluation-dataset-versioning-for-beginners' },
              { text: 'AI Agent 运行回放测试入门', link: '/articles/ai-agent-run-replay-testing-for-java-beginners' },
              { text: 'AI Agent 工具输出隔离入门', link: '/articles/ai-agent-untrusted-tool-output-isolation-for-java-beginners' },
              { text: 'AI Agent 上下文压缩入门', link: '/articles/ai-agent-context-compaction-for-java-beginners' },
              { text: 'AI Agent 故障注入测试入门', link: '/articles/ai-agent-fault-injection-testing-for-java-beginners' },
              { text: 'Spring AI Embedding 批量生成与缓存入门', link: '/articles/spring-ai-embedding-batch-cache-for-beginners' },
              { text: 'AI Agent 多 Agent 结果仲裁入门', link: '/articles/ai-agent-multi-agent-result-arbitration-for-java-beginners' },
              { text: 'Spring AI RAG 检索评测入门', link: '/articles/spring-ai-rag-retrieval-evaluation-for-beginners' },
              { text: 'AI Agent 任务优先级与公平调度入门', link: '/articles/ai-agent-priority-fair-scheduling-for-java-beginners' },
              { text: 'Spring AI 工具选择策略入门', link: '/articles/spring-ai-tool-choice-strategy-for-beginners' },
              { text: 'AI Agent 出站网络工具安全入门', link: '/articles/ai-agent-outbound-network-tool-security-for-java-beginners' },
              { text: 'Spring AI 会话并发控制入门', link: '/articles/spring-ai-conversation-concurrency-control-for-beginners' },
              { text: 'AI Agent 生产发布门禁入门', link: '/articles/ai-agent-production-release-gates-for-java-beginners' },
              { text: 'Spring AI MCP Tasks 入门', link: '/articles/spring-ai-mcp-tasks-for-java-beginners' },
              { text: 'AI Agent 分布式追踪入门', link: '/articles/ai-agent-distributed-tracing-for-java-beginners' },
              { text: 'Spring AI 多租户模型路由与配额隔离入门', link: '/articles/spring-ai-multi-tenant-model-routing-quota-for-beginners' },
              { text: 'Spring AI MCP Roots 入门', link: '/articles/spring-ai-mcp-roots-for-beginners' },
              { text: 'AI Agent 运行去重入门', link: '/articles/ai-agent-run-deduplication-for-java-beginners' },
              { text: 'Spring AI Agent 工具边界入门', link: '/articles/spring-ai-agent-tool-boundary-and-execution-for-beginners' },
              { text: 'AI Agent 工具目录缓存入门', link: '/articles/ai-agent-tool-catalog-cache-drift-for-java-beginners' },
              { text: 'Spring AI MCP Prompts 入门', link: '/articles/spring-ai-mcp-prompts-for-java-beginners' },
              { text: 'Spring AI MCP Resources 入门', link: '/articles/spring-ai-mcp-resources-for-java-beginners' },
              { text: 'AI Agent 工具依赖门禁入门', link: '/articles/ai-agent-tool-dependency-gating-for-java-beginners' },
              { text: 'Spring AI RAG 拒答与证据门禁入门', link: '/articles/spring-ai-rag-abstention-evidence-gate-for-beginners' },
              { text: 'AI Agent 运行时预算治理入门', link: '/articles/ai-agent-runtime-budget-governance-for-java-beginners' },
              { text: 'AI Agent 执行租约与围栏令牌入门', link: '/articles/ai-agent-execution-lease-fencing-token-for-java-beginners' },
              { text: 'AI Agent 事件驱动等待入门', link: '/articles/ai-agent-event-driven-waiting-for-java-beginners' },
              { text: 'AI Agent 完成条件验证入门', link: '/articles/ai-agent-completion-verification-for-java-beginners' },
              { text: 'Spring AI 工具契约版本治理入门', link: '/articles/spring-ai-tool-contract-versioning-for-beginners' },
              { text: 'AI Agent 工具熔断入门', link: '/articles/ai-agent-tool-circuit-breaker-for-java-beginners' },
              { text: 'Spring AI 结构化输出 Schema 演进入门', link: '/articles/spring-ai-structured-output-schema-evolution-for-beginners' },
              { text: 'AI Agent 工具结果溯源入门', link: '/articles/ai-agent-tool-provenance-for-java-beginners' },
              { text: 'Spring AI RAG 文档摄入隔离入门', link: '/articles/spring-ai-rag-ingestion-quarantine-for-beginners' },
              { text: 'AI Agent 死信队列入门', link: '/articles/ai-agent-dead-letter-queue-for-java-beginners' },
              { text: 'Spring AI 敏感数据最小化入门', link: '/articles/spring-ai-sensitive-data-minimization-for-beginners' },
              { text: 'AI Agent 运行时能力授权入门', link: '/articles/ai-agent-runtime-capability-authorization-for-java-beginners' },
              { text: 'Spring AI RAG 删除一致性入门', link: '/articles/spring-ai-rag-deletion-consistency-for-beginners' },
              { text: 'Spring AI Embedding 模型迁移入门', link: '/articles/spring-ai-embedding-model-migration-for-beginners' },
              { text: 'AI Agent 轨迹评估入门', link: '/articles/ai-agent-trajectory-evaluation-for-java-beginners' },
              { text: 'AI Agent 工具幂等键入门', link: '/articles/ai-agent-tool-idempotency-for-java-beginners' },
              { text: 'Spring AI Prompt 版本治理入门', link: '/articles/spring-ai-prompt-versioning-and-canary-release-for-beginners' },
              { text: 'AI Agent 补偿事务入门', link: '/articles/ai-agent-compensating-actions-for-java-beginners' },
              { text: 'AI Agent 审计日志入门', link: '/articles/ai-agent-audit-trail-for-java-beginners' },
              { text: 'AI Agent 过期事实防护入门', link: '/articles/ai-agent-stale-observation-protection-for-java-beginners' },
              { text: 'Spring AI Agent 并发工具调用治理入门', link: '/articles/spring-ai-agent-parallel-tool-governance-for-beginners' },
              { text: 'AI Agent 上下文交接入门', link: '/articles/ai-agent-handoff-context-contract-for-java-beginners' },
              { text: 'Spring AI RAG 权限隔离入门', link: '/articles/spring-ai-rag-authorization-isolation-for-beginners' },
              { text: 'Spring AI MCP Sampling 入门', link: '/articles/spring-ai-mcp-sampling-for-beginners' },
              { text: 'AI Agent 计划校验入门', link: '/articles/ai-agent-plan-validation-for-java-beginners' },
              { text: 'AI Agent 无进展循环检测入门', link: '/articles/ai-agent-no-progress-loop-detection-for-java-beginners' },
              { text: 'Spring AI MCP Elicitation 入门', link: '/articles/spring-ai-mcp-elicitation-for-beginners' },
              { text: 'Spring AI Agent 工具输出治理入门', link: '/articles/spring-ai-tool-output-governance-for-beginners' },
              { text: 'Spring AI Agent 工具错误协议入门', link: '/articles/spring-ai-agent-tool-error-protocol-for-beginners' },
              { text: 'Spring AI 记忆投毒防护入门', link: '/articles/spring-ai-memory-poisoning-defense-for-beginners' },
              { text: 'Spring AI Agent 工具参数校验入门', link: '/articles/spring-ai-agent-tool-input-validation-for-beginners' },
              { text: 'Spring AI ToolContext 入门', link: '/articles/spring-ai-tool-context-for-beginners' },
              { text: 'AI Agent 超时与取消入门', link: '/articles/ai-agent-timeout-cancellation-for-java-beginners' },
              { text: 'Spring AI 流式响应工程化入门', link: '/articles/spring-ai-sse-backpressure-reconnect-for-java-beginners' },
              { text: 'AI Agent 可恢复执行入门', link: '/articles/ai-agent-durable-execution-for-java-beginners' },
              { text: 'Spring AI + Docker Model Runner 入门', link: '/articles/spring-ai-docker-model-runner-for-beginners' },
              { text: 'Spring AI RAG 引用溯源入门', link: '/articles/spring-ai-rag-citations-for-beginners' },
              { text: 'Spring AI RAG 增量更新入门', link: '/articles/spring-ai-rag-incremental-indexing-for-beginners' },
              { text: 'Spring AI 缓存分层入门', link: '/articles/spring-ai-cache-layering-for-beginners' },
              { text: 'Spring AI 结构化输出、Tool Calling 与 MCP 选型入门', link: '/articles/spring-ai-structured-output-vs-tool-calling-vs-mcp-for-beginners' },
              { text: 'Spring AI 查询改写与多查询扩展入门', link: '/articles/spring-ai-query-rewrite-and-expansion-for-beginners' },
              { text: 'Spring AI 混合检索入门', link: '/articles/spring-ai-hybrid-search-for-beginners' },
              { text: 'Spring AI 工具审批入门', link: '/articles/spring-ai-tool-approval-for-beginners' },
              { text: 'OpenAI 推理模型入门', link: '/articles/openai-reasoning-models-for-java-beginners' },
              { text: 'OpenAI Code Interpreter 入门', link: '/articles/openai-code-interpreter-for-java-beginners' },
              { text: 'OpenAI Flex Processing 入门', link: '/articles/openai-flex-processing-for-java-beginners' },
              { text: 'Spring AI MCP 安全入门', link: '/articles/spring-ai-mcp-security-for-beginners' },
              { text: 'Spring AI 2.0 升级入门', link: '/articles/spring-ai-2-upgrade-for-beginners' },
              { text: 'Spring AI 语音合成入门', link: '/articles/spring-ai-text-to-speech-for-beginners' },
              { text: 'OpenAI Conversation State 入门', link: '/articles/openai-conversation-state-for-java-beginners' },
              { text: 'Spring AI 对接 OpenAI 兼容模型服务入门', link: '/articles/spring-ai-openai-compatible-services-for-beginners' },
              { text: 'Spring AI 图像生成入门', link: '/articles/spring-ai-image-generation-for-beginners' },
              { text: 'Spring AI 音频转写入门', link: '/articles/spring-ai-audio-transcription-for-beginners' },
              { text: 'Spring AI 文本切分入门', link: '/articles/spring-ai-text-splitting-for-beginners' },
              { text: 'Spring AI Metadata Filter 入门', link: '/articles/spring-ai-metadata-filtering-for-beginners' },
              { text: 'Spring AI Provider-Native Structured Output 入门', link: '/articles/spring-ai-provider-native-structured-output-for-beginners' },
              { text: 'Spring AI RAG 重排入门', link: '/articles/spring-ai-rag-reranking-for-beginners' },
              { text: 'Spring AI 内容审核入门', link: '/articles/spring-ai-moderation-for-beginners' },
              { text: 'Spring AI Recursive Advisor 入门', link: '/articles/spring-ai-recursive-advisors-for-beginners' },
              { text: 'Spring AI ETL 文档摄入管道入门', link: '/articles/spring-ai-etl-pipeline-for-beginners' },
              { text: 'Spring AI 动态工具发现入门', link: '/articles/spring-ai-dynamic-tool-discovery-for-beginners' },
              { text: 'OpenAI Realtime API 入门', link: '/articles/openai-realtime-api-for-java-beginners' },
              { text: 'OpenAI Web Search 入门', link: '/articles/openai-web-search-for-java-beginners' },
              { text: 'OpenAI Evals 过渡期入门', link: '/articles/openai-evals-transition-for-java-beginners' },
              { text: 'OpenAI Remote MCP 入门', link: '/articles/openai-remote-mcp-for-java-beginners' },
              { text: 'OpenAI Prompt Caching 入门', link: '/articles/openai-prompt-caching-for-java-beginners' },
              { text: 'OpenAI File Search 入门', link: '/articles/openai-file-search-for-java-beginners' },
              { text: 'OpenAI Background mode 入门', link: '/articles/openai-background-mode-for-java-beginners' },
              { text: 'OpenAI Batch API 入门', link: '/articles/openai-batch-api-for-java-beginners' },
              { text: 'OpenAI Responses API 入门', link: '/articles/openai-responses-api-for-java-beginners' },
              { text: 'Spring AI 持久化会话记忆入门', link: '/articles/spring-ai-persistent-chat-memory-for-beginners' },
              { text: 'Spring AI 高级 RAG 优化入门', link: '/articles/spring-ai-advanced-rag-for-beginners' },
              { text: 'Spring AI Token 预算治理入门', link: '/articles/spring-ai-token-budgeting-for-beginners' },
              { text: 'Spring AI Prompt Engineering Patterns 入门', link: '/articles/spring-ai-prompt-engineering-patterns-for-beginners' },
              { text: 'Spring AI 调用限流与重试入门', link: '/articles/spring-ai-rate-limit-and-retry-for-beginners' },
              { text: 'Spring AI MCP Server 入门', link: '/articles/spring-ai-mcp-server-for-beginners' },
              { text: 'Spring AI 上下文工程入门', link: '/articles/spring-ai-context-engineering-for-beginners' },
              { text: 'Spring AI Agentic Workflow 入门', link: '/articles/spring-ai-agentic-workflows-for-beginners' },
              { text: 'Spring AI Embedding 与 PGvector 入门', link: '/articles/spring-ai-embedding-pgvector-for-beginners' },
              { text: 'Spring AI 多模态入门', link: '/articles/spring-ai-multimodal-for-beginners' },
              { text: 'Spring AI 多模型路由入门', link: '/articles/spring-ai-model-routing-for-beginners' },
              { text: 'Spring AI ChatClient 流式输出入门', link: '/articles/spring-ai-streaming-for-beginners' },
              { text: 'Spring AI + Ollama 入门', link: '/articles/spring-ai-ollama-for-beginners' },
              { text: 'Spring AI Advisor 入门', link: '/articles/spring-ai-advisors-for-beginners' },
              { text: 'Spring AI 评估测试入门', link: '/articles/spring-ai-evaluation-testing-for-beginners' },
              { text: 'Spring AI RAG 入门', link: '/articles/spring-ai-rag-for-beginners' },
              { text: 'Spring AI Tool Calling 入门', link: '/articles/spring-ai-tool-calling-for-beginners' },
            { text: 'Spring AI 提示注入防护入门', link: '/articles/spring-ai-prompt-injection-defense-for-beginners' },
            { text: 'Spring AI 可观测性与成本治理入门', link: '/articles/spring-ai-observability-cost-governance-for-beginners' },
            { text: 'Spring AI MCP 入门', link: '/articles/spring-ai-mcp-for-beginners' },
            { text: 'Spring AI 结构化输出入门', link: '/articles/spring-ai-structured-output-for-beginners' },
            { text: 'Spring AI 会话记忆入门', link: '/articles/spring-ai-chat-memory-for-beginners' },
            { text: 'OpenAI Computer Use 入门', link: '/articles/openai-computer-use-spring-boot-for-beginners' },
            { text: '博客部署与维护', link: '/articles/deploy-and-maintenance' }
          ]
        }
      ],
      '/columns/ai-native-dev/': [
        {
          text: 'AI 原生开发专栏',
          items: [
            { text: '专栏介绍', link: '/columns/ai-native-dev/' },
            {
              text: 'Vibe Coding 与协作模式',
              collapsed: false,
              items: [
                { text: '分类介绍', link: '/columns/ai-native-dev/vibe-coding/' },
                { text: 'Java 工程师 Vibe Coding 路线', link: '/columns/ai-native-dev/vibe-coding/java-vibe-coding-roadmap' }
              ]
            },
            {
              text: 'AI Coding 工具教程',
              collapsed: false,
              items: [
                { text: '分类介绍', link: '/columns/ai-native-dev/ai-coding-tools-guide/' },
                { text: 'Cursor 入门', link: '/columns/ai-native-dev/ai-coding-tools-guide/cursor-quick-start' },
                { text: 'Claude Code 入门', link: '/columns/ai-native-dev/ai-coding-tools-guide/claude-code-quick-start' },
                { text: 'Codex 入门', link: '/columns/ai-native-dev/ai-coding-tools-guide/codex-quick-start' },
                { text: 'Plan 模式使用指南', link: '/columns/ai-native-dev/ai-coding-tools-guide/plan-mode-for-ai-coding' },
                { text: '主代理与多子代理协同', link: '/columns/ai-native-dev/ai-coding-tools-guide/main-agent-and-subagents-workflow' },
                { text: '项目上下文准备', link: '/columns/ai-native-dev/ai-coding-tools-guide/context-for-ai-coding' },
                { text: '多工具协作工作流', link: '/columns/ai-native-dev/ai-coding-tools-guide/multi-tool-workflow' },
                { text: '团队协作与规范接入', link: '/columns/ai-native-dev/ai-coding-tools-guide/team-standards-integration' }
              ]
            },
            { text: 'Prompt 驱动开发', link: '/columns/ai-native-dev/prompt-driven-development/' },
            { text: 'MCP 与工具连接', link: '/columns/ai-native-dev/mcp-tools/' },
            { text: 'Coding Agent', link: '/columns/ai-native-dev/coding-agent/' },
            {
              text: 'AI Coding 避坑指南',
              collapsed: false,
              items: [
                { text: '分类介绍', link: '/columns/ai-native-dev/ai-coding-pitfalls/' },
                { text: '防御性代码与一次性辅助方法', link: '/columns/ai-native-dev/ai-coding-pitfalls/avoid-defensive-overdesign-in-ai-coding' },
                { text: '如何判断 AI 代码过度设计', link: '/columns/ai-native-dev/ai-coding-pitfalls/how-to-review-ai-code-for-overengineering' },
                { text: '兜底方案的使用边界', link: '/columns/ai-native-dev/ai-coding-pitfalls/fallback-boundary-in-ai-coding' }
              ]
            },
            {
              text: '工具选型与组合对比',
              collapsed: false,
              items: [
                { text: '分类介绍', link: '/columns/ai-native-dev/tool-selection-comparison/' },
                { text: '模型 + IDE 组合对比', link: '/columns/ai-native-dev/ai-coding-tools/vibe-coding-model-ide-comparison' }
              ]
            }
          ]
        }
      ],
      '/columns/spring-ai/': [
        {
          text: 'SpringAI 知识技术专栏',
          items: [
            { text: '专栏介绍', link: '/columns/spring-ai/' },
            { text: '菜鸟教程', link: '/spring-ai/' },
            {
              text: 'AI学习',
              collapsed: true,
              items: [
                { text: '分类介绍', link: '/columns/spring-ai/ai-learning/' },
                { text: 'AI学习路线：从概念到应用', link: '/columns/spring-ai/ai-learning/ai-learning-roadmap' },
                { text: 'Java AI 应用工程路线', link: '/columns/spring-ai/ai-learning/java-ai-application-roadmap' }
              ]
            },
            {
              text: '专题深化',
              collapsed: false,
              items: [
                {
                  text: '模型能力',
                  collapsed: false,
                  items: [
                    { text: '分类介绍', link: '/columns/spring-ai/model-capabilities/' },
                    { text: '主流大模型综合对比', link: '/columns/spring-ai/model-capabilities/mainstream-llm-comparison' }
                  ]
                },
                { text: 'Prompt 工程', link: '/columns/spring-ai/prompt-engineering/' },
                { text: 'Function Calling', link: '/columns/spring-ai/function-calling/' },
                { text: 'RAG 增强检索', link: '/columns/spring-ai/rag/' },
                { text: 'Agent 开发', link: '/columns/spring-ai/agent-development/' },
                { text: '大模型本地搭建', link: '/columns/spring-ai/local-llm-deployment/' },
                { text: '本地大模型微调', link: '/columns/spring-ai/local-llm-finetuning/' },
                { text: '企业级工程化', link: '/columns/spring-ai/enterprise-engineering/' }
              ]
            },
            {
              text: '项目实战',
              collapsed: true,
              items: [
                { text: '分类介绍', link: '/columns/spring-ai/project-practice/' }
              ]
            }
          ]
        }
      ],
      '/columns/': [
        {
          text: '技术专栏',
          items: [
            { text: '专栏首页', link: '/columns/' },
            { text: 'AI 原生开发专栏', link: '/columns/ai-native-dev/' },
            { text: 'Spring AI 专题深挖', link: '/columns/spring-ai/' }
          ]
        }
      ]
    },
    socialLinks: [
      { icon: 'github', link: 'https://github.com/' }
    ],
    search: {
      provider: 'local'
    },
    outline: {
      level: [2, 3],
      label: '本页目录'
    },
    docFooter: {
      prev: '上一篇',
      next: '下一篇'
    },
    lastUpdated: {
      text: '最后更新',
      formatOptions: {
        dateStyle: 'medium',
        timeStyle: 'short'
      }
    },
    darkModeSwitchLabel: '切换深色模式',
    sidebarMenuLabel: '菜单',
    returnToTopLabel: '返回顶部',
    langMenuLabel: '语言'
  }
})


