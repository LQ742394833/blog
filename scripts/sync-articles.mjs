import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const DOCS_DIR = path.join(ROOT, 'docs')
const ARTICLES_DIR = path.join(DOCS_DIR, 'articles')
const GENERATED_DIR = path.join(DOCS_DIR, '.vitepress', 'generated')

const SKIP_FILES = new Set([
  'index.md',
  'article-template.md',
  'deploy-and-maintenance.md'
])

export const DOMAINS = [
  { id: 'spring-ai-core', label: 'Spring AI 核心与模型集成', desc: 'ChatClient、Advisor、结构化输出、多模态、流式与主流模型接入' },
  { id: 'rag-retrieval', label: 'RAG 与知识库检索', desc: '文档解析切分、向量存储、混合检索、重排、GraphRAG 与检索评测' },
  { id: 'agent-architecture', label: 'Agent 架构与编排', desc: 'ReAct、规划执行、多智能体框架、持久化工作流与跨会话记忆' },
  { id: 'mcp-a2a-protocols', label: 'MCP 与 A2A 协议生态', desc: 'MCP Server/Client、传输协议、网关与 A2A / AG-UI 跨服务协作' },
  { id: 'tool-calling-execution', label: '工具调用与执行边界', desc: 'Tool Calling 契约、沙箱隔离、幂等熔断、大结果治理与执行控制' },
  { id: 'security-governance', label: '安全、权限与合规治理', desc: '提示注入与投毒防护、审批与职责分离、策略即代码、审计与隐私合规' },
  { id: 'observability-eval-ops', label: '可观测性、评测与生产运维', desc: 'OpenTelemetry、Langfuse、成本预算、缓存限流、基准评测与发布门禁' }
]

export const LEVELS = ['L1-入门', 'L2-实战', 'L3-进阶']

export const ARTICLE_TYPES = {
  guide: '概念入门',
  practice: '工程实战',
  'deep-dive': '进阶治理',
  comparison: '选型对比'
}

const DOMAIN_MAP = new Map(DOMAINS.map((d) => [d.id, d]))

const COLUMN_MATCHERS = [
  {
    file: path.join(DOCS_DIR, 'columns', 'spring-ai', 'model-capabilities', 'index.md'),
    match: (a) => a.domain === 'spring-ai-core'
  },
  {
    file: path.join(DOCS_DIR, 'columns', 'spring-ai', 'rag', 'index.md'),
    match: (a) => a.domain === 'rag-retrieval'
  },
  {
    file: path.join(DOCS_DIR, 'columns', 'spring-ai', 'agent-development', 'index.md'),
    match: (a) => a.domain === 'agent-architecture'
  },
  {
    file: path.join(DOCS_DIR, 'columns', 'spring-ai', 'function-calling', 'index.md'),
    match: (a) => a.domain === 'tool-calling-execution' || a.domain === 'mcp-a2a-protocols'
  },
  {
    file: path.join(DOCS_DIR, 'columns', 'spring-ai', 'enterprise-engineering', 'index.md'),
    match: (a) => a.domain === 'security-governance' || a.domain === 'observability-eval-ops'
  },
  {
    file: path.join(DOCS_DIR, 'columns', 'spring-ai', 'prompt-engineering', 'index.md'),
    match: (a) =>
      /prompt|context-engineering|structured-output/i.test(a.slug) ||
      a.tags.some((t) => /prompt/i.test(t))
  },
  {
    file: path.join(DOCS_DIR, 'columns', 'spring-ai', 'local-llm-deployment', 'index.md'),
    match: (a) =>
      /ollama|docker-model-runner|openai-compatible|deepseek/i.test(a.slug) ||
      a.tags.some((t) => /ollama|本地模型|docker model runner/i.test(t))
  }
]

function parseFrontmatter(raw) {
  const clean = raw.replace(/^\uFEFF/, '')
  const match = clean.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!match) return {}
  const lines = match[1].split(/\r?\n/)
  const data = { tags: [] }
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (/^tags:\s*$/.test(line)) {
      i++
      while (i < lines.length && /^\s+-\s+/.test(lines[i])) {
        const tag = lines[i].replace(/^\s+-\s+/, '').trim()
        if (tag) data.tags.push(tag)
        i++
      }
      continue
    }
    const kv = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/)
    if (kv) {
      const key = kv[1]
      let val = kv[2].trim()
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1)
      }
      data[key] = val
    }
    i++
  }
  return data
}

function splitTitle(title) {
  const idx = title.search(/[：:]/)
  if (idx > 4 && idx < 45) {
    return {
      mainTitle: title.slice(0, idx).trim(),
      subTitle: title.slice(idx + 1).trim()
    }
  }
  return { mainTitle: title.trim(), subTitle: '' }
}

function makeSidebarTitle(title, explicitShortTitle) {
  if (explicitShortTitle) return explicitShortTitle.trim()
  let s = splitTitle(title).mainTitle
  // Remove redundant "工程化入门" / "入门" suffix for cleaner sidebar display
  s = s.replace(/\s*工程化入门$/, ' 工程化')
  s = s.replace(/\s*入门$/, '')
  // Shorten repetitive leading framework/domain prefixes
  s = s.replace(/^Spring AI\s*\+\s*/i, '')
  s = s.replace(/^Spring AI Agent\s+/i, 'Agent ')
  s = s.replace(/^Spring AI\s+RAG\s+/i, 'RAG ')
  s = s.replace(/^Spring AI\s+MCP\s+/i, 'MCP ')
  s = s.replace(/^Spring AI\s+2\.1\s+/i, '2.1 ')
  s = s.replace(/^Spring AI\s+/i, '')
  s = s.replace(/^AI Agent\s+A2A\s+/i, 'A2A ')
  s = s.replace(/^AI Agent\s+/i, '')
  s = s.replace(/^AI 模型\s*/i, '')
  s = s.replace(/\s*\+\s*Spring Boot$/i, '')
  s = s.replace(/\s*\+\s*Spring AI$/i, '')
  s = s.trim()
  return s || splitTitle(title).mainTitle
}

function loadArticles() {
  const files = fs.readdirSync(ARTICLES_DIR)
    .filter((f) => f.endsWith('.md') && !SKIP_FILES.has(f))
    .sort()

  const articles = []
  const warnings = []

  for (const file of files) {
    const slug = file.replace(/\.md$/, '')
    const fullPath = path.join(ARTICLES_DIR, file)
    const raw = fs.readFileSync(fullPath, 'utf-8')
    const fm = parseFrontmatter(raw)

    const domain = DOMAIN_MAP.has(fm.domain) ? fm.domain : 'spring-ai-core'
    if (!DOMAIN_MAP.has(fm.domain)) {
      warnings.push(`[warn] ${file}: missing or unknown domain "${fm.domain || ''}", defaulted to spring-ai-core`)
    }

    const level = LEVELS.includes(fm.level) ? fm.level : 'L2-实战'
    const articleType = ARTICLE_TYPES[fm.articleType] ? fm.articleType : 'practice'
    const title = fm.title || slug
    const date = fm.date || '2026-01-01'
    const { mainTitle, subTitle } = splitTitle(title)
    const sidebarTitle = makeSidebarTitle(title, fm.shortTitle)

    articles.push({
      slug,
      link: `/articles/${slug}`,
      title,
      mainTitle,
      subTitle,
      shortTitle: sidebarTitle,
      description: fm.description || '',
      date,
      domain,
      domainLabel: DOMAIN_MAP.get(domain).label,
      level,
      articleType,
      articleTypeLabel: ARTICLE_TYPES[articleType],
      tags: Array.isArray(fm.tags) ? fm.tags : []
    })
  }

  articles.sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date)
    return a.slug.localeCompare(b.slug)
  })

  if (warnings.length > 0) {
    console.warn(warnings.join('\n'))
  }
  return articles
}

function generateArticlesData(articles) {
  fs.mkdirSync(GENERATED_DIR, { recursive: true })

  const domainCounts = Object.fromEntries(DOMAINS.map((d) => [d.id, 0]))
  const levelCounts = Object.fromEntries(LEVELS.map((l) => [l, 0]))
  const typeCounts = Object.fromEntries(Object.keys(ARTICLE_TYPES).map((k) => [k, 0]))

  for (const a of articles) {
    domainCounts[a.domain] = (domainCounts[a.domain] || 0) + 1
    levelCounts[a.level] = (levelCounts[a.level] || 0) + 1
    typeCounts[a.articleType] = (typeCounts[a.articleType] || 0) + 1
  }

  const payload = {
    total: articles.length,
    domains: DOMAINS.map((d) => ({ ...d, count: domainCounts[d.id] || 0 })),
    levels: LEVELS.map((l) => ({ id: l, count: levelCounts[l] || 0 })),
    articleTypes: Object.entries(ARTICLE_TYPES).map(([id, label]) => ({
      id,
      label,
      count: typeCounts[id] || 0
    })),
    articles
  }

  fs.writeFileSync(
    path.join(GENERATED_DIR, 'articles-data.json'),
    JSON.stringify(payload, null, 2) + '\n',
    'utf-8'
  )
  return payload
}

function generateSidebar(articles) {
  const groups = [
    {
      text: '文章库',
      items: [
        { text: `全部文章索引（${articles.length} 篇）`, link: '/articles/' },
        { text: '内容分级与写作规范', link: '/WRITING_GUIDE' }
      ]
    }
  ]

  for (const d of DOMAINS) {
    const items = articles
      .filter((a) => a.domain === d.id)
      .map((a) => ({
        text: a.shortTitle,
        link: a.link
      }))

    groups.push({
      text: `${d.label}（${items.length}）`,
      collapsed: true,
      items
    })
  }

  groups.push({
    text: '站点维护与模板',
    collapsed: true,
    items: [
      { text: '博客部署与维护', link: '/articles/deploy-and-maintenance' },
      { text: '文章写作模板', link: '/articles/article-template' }
    ]
  })

  const tsContent = `// AUTO-GENERATED by scripts/sync-articles.mjs — DO NOT EDIT MANUALLY
import type { DefaultTheme } from 'vitepress'

export const articlesSidebar: DefaultTheme.SidebarItem[] = ${JSON.stringify(groups, null, 2)}
`
  fs.writeFileSync(path.join(GENERATED_DIR, 'articles-sidebar.ts'), tsContent, 'utf-8')
}

function generateArticlesIndexMd(payload) {
  const md = `---
title: 技术文章库
description: LLCoding 博客全站技术文章库，支持按 7 大主题域、3 级深度梯度、文章类型与关键词实时筛选。
date: 2026-12-30
tags:
  - 技术文章
  - 内容归档
category: 技术文章
aside: false
---

# 技术文章库

当前共收录 **${payload.total} 篇** Java / AI 工程文章，覆盖 **7 大主题域**与 **L1 入门 / L2 实战 / L3 进阶** 三个深度梯度。

想按顺序从零上手请看 [Spring AI 教程](/spring-ai/)；按体系深挖请看 [技术专栏](/columns/)；写作与投稿标准见 [内容分级与写作规范](/WRITING_GUIDE)。

<ArticleArchive />
`
  fs.writeFileSync(path.join(ARTICLES_DIR, 'index.md'), md, 'utf-8')
}

function syncColumnIndexes(articles) {
  const START = '<!-- AUTO-ARTICLES:START -->'
  const END = '<!-- AUTO-ARTICLES:END -->'

  for (const mapping of COLUMN_MATCHERS) {
    if (!fs.existsSync(mapping.file)) continue
    const matched = articles.filter(mapping.match)

    const lines = [
      START,
      '',
      `## 专栏收录文章（共 ${matched.length} 篇）`,
      '',
      '> 本清单由 `npm run docs:sync` 根据文章 Frontmatter 自动按深度分级生成，无需手工维护。',
      ''
    ]

    for (const lvl of LEVELS) {
      const group = matched.filter((a) => a.level === lvl)
      if (group.length === 0) continue
      lines.push(`### ${lvl}（${group.length} 篇）`)
      lines.push('')
      for (const a of group) {
        lines.push(`- [${a.mainTitle}](${a.link}) \`${a.articleTypeLabel}\` · ${a.date}`)
      }
      lines.push('')
    }

    lines.push(END)
    const block = lines.join('\n')

    const raw = fs.readFileSync(mapping.file, 'utf-8').replace(/^\uFEFF/, '')
    let updated
    const markerRe = new RegExp(`${START}[\\s\\S]*?${END}`)
    if (markerRe.test(raw)) {
      updated = raw.replace(markerRe, block)
    } else {
      updated = raw.trimEnd() + '\n\n' + block + '\n'
    }
    fs.writeFileSync(mapping.file, updated, 'utf-8')
  }
}

const articles = loadArticles()
const payload = generateArticlesData(articles)
generateSidebar(articles)
generateArticlesIndexMd(payload)
syncColumnIndexes(articles)

console.log(`[sync-articles] Synced ${payload.total} articles across ${DOMAINS.length} domains.`)
for (const d of payload.domains) {
  console.log(`  - ${d.label}: ${d.count}`)
}
console.log('  Levels:', payload.levels.map((l) => `${l.id}=${l.count}`).join(', '))
