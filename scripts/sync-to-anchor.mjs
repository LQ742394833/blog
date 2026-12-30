import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const ARTICLES_DIR = path.join(ROOT, 'docs', 'articles')
const DATA_PATH = path.join(ROOT, 'docs', '.vitepress', 'generated', 'articles-data.json')

const DEFAULT_ANCHOR_DOCS = 'C:\\Users\\crixu\\Documents\\Anchor\\docs'
const ANCHOR_DOCS_DIR = process.env.ANCHOR_DOCS_DIR || DEFAULT_ANCHOR_DOCS
const TARGET_ROOT = path.join(ANCHOR_DOCS_DIR, '99 个人', 'LLCode博客')

const DOMAIN_FOLDER_NAMES = {
  'spring-ai-core': '01-Spring AI 核心与模型集成',
  'rag-retrieval': '02-RAG 与知识库检索',
  'agent-architecture': '03-Agent 架构与编排',
  'mcp-a2a-protocols': '04-MCP 与 A2A 协议生态',
  'tool-calling-execution': '05-工具调用与执行边界',
  'security-governance': '06-安全、权限与合规治理',
  'observability-eval-ops': '07-可观测性、评测与生产运维'
}

const LEVELS = ['L1-入门', 'L2-实战', 'L3-进阶']

function sanitizeFilename(name) {
  return name
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
}

function levelPrefix(level) {
  if (level.startsWith('L1')) return '[L1]'
  if (level.startsWith('L2')) return '[L2]'
  return '[L3]'
}

function writeIfChanged(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  if (fs.existsSync(filePath)) {
    const existing = fs.readFileSync(filePath, 'utf-8')
    if (existing === content) return false
  }
  fs.writeFileSync(filePath, content, 'utf-8')
  return true
}

function main() {
  // Gracefully skip in CI / Cloudflare Pages / machines without Anchor installed
  if (!fs.existsSync(ANCHOR_DOCS_DIR)) {
    console.log(`[sync-to-anchor] Anchor docs dir not found (${ANCHOR_DOCS_DIR}), skipping.`)
    return
  }

  if (!fs.existsSync(DATA_PATH)) {
    console.error('[sync-to-anchor] Missing articles-data.json. Run sync-articles.mjs first.')
    process.exit(1)
  }

  const data = JSON.parse(fs.readFileSync(DATA_PATH, 'utf-8'))
  const articles = data.articles || []

  fs.mkdirSync(TARGET_ROOT, { recursive: true })

  const expectedFiles = new Set()
  const usedNamesPerDir = new Map()
  const syncedByDomain = new Map()

  let createdOrUpdated = 0
  let unchanged = 0

  for (const a of articles) {
    const srcPath = path.join(ARTICLES_DIR, `${a.slug}.md`)
    if (!fs.existsSync(srcPath)) continue

    const folderName = DOMAIN_FOLDER_NAMES[a.domain] || '01-Spring AI 核心与模型集成'
    const dirPath = path.join(TARGET_ROOT, folderName)
    if (!usedNamesPerDir.has(folderName)) usedNamesPerDir.set(folderName, new Set())
    const used = usedNamesPerDir.get(folderName)

    const baseTitle = sanitizeFilename(a.mainTitle || a.shortTitle || a.slug)
    let fileName = `${levelPrefix(a.level)} ${baseTitle}.md`
    if (used.has(fileName.toLowerCase())) {
      fileName = `${levelPrefix(a.level)} ${baseTitle} (${a.slug}).md`
    }
    used.add(fileName.toLowerCase())

    const destPath = path.join(dirPath, fileName)
    const relPath = `${folderName}/${fileName}`
    expectedFiles.add(path.resolve(destPath))

    const content = fs.readFileSync(srcPath, 'utf-8').replace(/^\uFEFF/, '')
    if (writeIfChanged(destPath, content)) {
      createdOrUpdated++
    } else {
      unchanged++
    }

    if (!syncedByDomain.has(a.domain)) syncedByDomain.set(a.domain, [])
    syncedByDomain.get(a.domain).push({ ...a, relPath, fileName })
  }

  // Generate 00-总目录.md inside Anchor LLCode博客 root
  const indexLines = [
    '# LLCode 博客知识库总目录',
    '',
    `> 自动同步自 \`D:\\workspace\\llcode-ws\\Blog\`，共收录 **${articles.length} 篇**文章（7 大主题域 · L1/L2/L3 深度分级）。`,
    `> 每次博客新增或修改文章并运行 \`npm run docs:sync\` 时会自动增量同步到此目录，请勿手工修改镜像文件。`,
    ''
  ]

  for (const d of data.domains) {
    const folderName = DOMAIN_FOLDER_NAMES[d.id]
    const list = syncedByDomain.get(d.id) || []
    indexLines.push(`## ${folderName}（${list.length} 篇）`)
    indexLines.push('')
    for (const lvl of LEVELS) {
      const group = list.filter((item) => item.level === lvl)
      if (group.length === 0) continue
      indexLines.push(`### ${lvl}（${group.length} 篇）`)
      indexLines.push('')
      for (const item of group) {
        const encoded = item.relPath.split('/').map(encodeURIComponent).join('/')
        indexLines.push(`- [${item.mainTitle}](./${encoded}) \`${item.articleTypeLabel}\` · ${item.date}`)
      }
      indexLines.push('')
    }
  }

  const indexPath = path.join(TARGET_ROOT, '00-总目录.md')
  expectedFiles.add(path.resolve(indexPath))
  if (writeIfChanged(indexPath, indexLines.join('\n'))) {
    createdOrUpdated++
  } else {
    unchanged++
  }

  // Clean up stale markdown files inside managed domain folders
  let removed = 0
  for (const folderName of Object.values(DOMAIN_FOLDER_NAMES)) {
    const dirPath = path.join(TARGET_ROOT, folderName)
    if (!fs.existsSync(dirPath)) continue
    for (const entry of fs.readdirSync(dirPath)) {
      if (!entry.endsWith('.md')) continue
      const full = path.resolve(path.join(dirPath, entry))
      if (!expectedFiles.has(full)) {
        fs.unlinkSync(full)
        removed++
      }
    }
  }

  console.log(
    `[sync-to-anchor] Synced ${articles.length} articles to "${TARGET_ROOT}" (updated: ${createdOrUpdated}, unchanged: ${unchanged}, removed: ${removed}).`
  )
}

main()
