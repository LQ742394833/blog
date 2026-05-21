# LLCoding博客

`LLCoding博客` 是一个基于 [VitePress](https://vitepress.dev/) 构建的个人技术教程站，面向 Java / Spring Boot 开发工程师，系统整理 AI 应用工程化、Spring AI、Vibe Coding、RAG、Agent、本地大模型和企业级治理实践。

项目内容全部使用 Markdown 维护，适合个人长期写作、开源知识库沉淀，也适合作为技术教程站模板复用。源码当前托管仓库为：

```text
https://gitee.com/xiaoaijun/blog.git
```

## 项目定位

这个项目不是传统日记型博客，而是一个偏“教程文档站”的技术内容项目。

当前内容围绕两条主线展开：

- **AI 原生开发效率专栏**：聚焦 Vibe Coding、AI 编程工具、Prompt 驱动开发、MCP 与 Coding Agent，目标是提升 Java 工程师在 AI 时代的个人研发效率。
- **SpringAI 知识技术专栏**：聚焦 Spring Boot + Spring AI、大模型接入、Prompt 工程、Function Calling、RAG、Agent、本地大模型、微调和企业级工程化，目标是把 AI 能力稳定集成到真实业务系统中。

适合读者：

- Java / Spring Boot 后端开发者。
- 想系统学习 Spring AI 和 AI 应用工程化的开发者。
- 想学习 Vibe Coding、AI IDE、Coding Agent 工作流的开发者。
- 想搭建个人技术博客、教程站或开源知识库的内容创作者。
- 想参考多级栏目结构组织技术内容的开发者。

## 功能特性

- 基于 VitePress 1.x 构建，轻量、快速、适合 Markdown 技术文档。
- 支持亮色 / 暗色模式，默认跟随系统主题。
- 支持浏览器标签页 favicon，复用站点 `LLCoding` logo。
- 支持本地搜索。
- 支持多级栏目结构：`技术专栏 -> 专栏 -> 分类 -> 文章`。
- 支持独立连续教程路径：`SpringAI 菜鸟教程`。
- 自定义顶部导航、侧边栏、文章标题模板和首页内容。
- 自定义主题色、代码样式、首页 Hero、Feature 卡片和导航毛玻璃效果。
- 自定义鼠标吸附动画，包含光环、中心点、粒子和悬停增强效果。
- 支持 Cloudflare Pages 静态部署。
- 内容完全 Markdown 化，方便维护、迁移、版本管理和开源。

## 技术栈

- Node.js 20+
- npm 10+
- VitePress `^1.6.4`
- Vue 3，来自 VitePress 默认主题
- TypeScript，用于 VitePress 配置和主题扩展
- Markdown，用于站点内容维护
- Cloudflare Pages / Wrangler，用于静态站点部署
- Gitee / Git，用于源码托管和版本管理

## 快速开始

### 环境要求

建议安装：

- Node.js 20 LTS 或更高版本
- npm 10+
- Git

检查版本：

```bash
node --version
npm --version
git --version
```

### 安装依赖

```bash
npm install
```

### 本地开发

```bash
npm run docs:dev
```

默认开发服务会监听 `0.0.0.0`。终端会输出本地访问地址，通常为：

```text
http://localhost:5173/
```

### 生产构建

```bash
npm run docs:build
```

构建产物输出目录：

```text
docs/.vitepress/dist
```

### 本地预览生产产物

```bash
npm run docs:preview
```

## npm 脚本

```json
{
  "docs:dev": "vitepress dev docs --host 0.0.0.0",
  "docs:build": "vitepress build docs",
  "docs:preview": "vitepress preview docs --host 0.0.0.0"
}
```

脚本说明：

- `docs:dev`：启动本地开发服务，适合写作和调试页面。
- `docs:build`：生成生产静态文件，用于部署。
- `docs:preview`：本地预览生产构建结果。

## 项目结构

```text
.
├─ docs/
│  ├─ .vitepress/
│  │  ├─ config.ts
│  │  └─ theme/
│  │     ├─ index.ts
│  │     ├─ styles.css
│  │     └─ components/
│  │        └─ CursorMagnet.vue
│  ├─ articles/
│  │  ├─ index.md
│  │  ├─ article-template.md
│  │  └─ deploy-and-maintenance.md
│  ├─ columns/
│  │  ├─ index.md
│  │  ├─ ai-native-dev/
│  │  └─ spring-ai/
│  ├─ public/
│  │  └─ images/
│  │     └─ llcode-logo.svg
│  ├─ spring-ai/
│  ├─ about.md
│  └─ index.md
├─ package.json
├─ package-lock.json
├─ wrangler.toml
├─ .gitignore
└─ README.md
```

核心目录说明：

- `docs/.vitepress/config.ts`：站点标题、title 模板、favicon、导航、侧边栏、搜索和主题配置。
- `docs/.vitepress/theme/`：VitePress 默认主题扩展，包含全局样式和鼠标吸附动画。
- `docs/index.md`：站点首页，使用 VitePress `home` 布局。
- `docs/articles/`：普通技术文章。
- `docs/columns/`：多级技术专栏内容。
- `docs/spring-ai/`：SpringAI 菜鸟教程正文，保留独立教程路径。
- `docs/public/images/`：公共图片资源，Markdown 中通过 `/images/...` 引用。

## 内容地图

### 顶部导航

```text
首页
技术专栏
技术文章
关于 LLCoding
```

### 技术专栏

```text
技术专栏
  -> AI 原生开发效率专栏
    -> Vibe Coding 入门
      -> Java 工程师 Vibe Coding 路线
    -> AI 编程工具
      -> Vibe Coding 主流大模型 + IDE 组合对比
    -> Prompt 驱动开发
    -> MCP 与工具连接
    -> Coding Agent

  -> SpringAI 知识技术专栏
    -> AI学习
      -> AI学习路线：从概念到应用
      -> Java AI 应用工程路线
    -> 专题深化
      -> 模型能力
        -> 主流大模型综合对比：能力、场景、接受度与性价比
      -> Prompt 工程
      -> Function Calling
      -> RAG 增强检索
      -> Agent 开发
      -> 大模型本地搭建
      -> 本地大模型微调
      -> 企业级工程化
    -> 项目实战
```

### SpringAI 菜鸟教程

`SpringAI 菜鸟教程` 是一条连续学习路径，内容归属于 `SpringAI 知识技术专栏`，但保留独立路径 `/spring-ai/`，方便读者从零开始顺序阅读。

当前章节：

```text
01. Spring AI 是什么
02. Spring Boot 项目搭建
03. 第一个 ChatClient 示例
04. 多模态模型选择和使用
05. 向量模型的使用
06. Prompt 模板
07. Function Calling
08. RAG 入门
09. 常见错误与排查
```

## 已有重点文章

当前已经加入的长篇内容包括：

- `SpringAI 菜鸟教程`：从 Spring AI 基础、Spring Boot 项目搭建到 ChatClient、模型能力、Function Calling 和 RAG。
- `Java 工程师 Vibe Coding 路线`：面向 Java 工程师的 AI 辅助开发学习路线。
- `Java AI 应用工程路线`：面向 Java 工程师的 AI 应用工程化学习路线。
- `主流大模型综合对比`：从能力、垂直领域、用户接受度、价格、生态、部署方式和 Java 工程落地角度比较主流大模型。
- `Vibe Coding 主流大模型 + IDE 组合对比`：比较 Cursor、Windsurf、GitHub Copilot、JetBrains AI、Claude Code、Codex、Cline、Continue、Aider 等工具组合。

## Frontmatter 规范

每篇文章建议使用统一 frontmatter：

```yaml
---
title: 文章标题
description: 这里写一句话摘要，说明文章解决什么问题。
date: 2026-05-21
tags:
  - 标签
category: 技术文章
---
```

如果文章属于多级栏目，建议补充：

```yaml
column: SpringAI 知识技术专栏
section: AI学习
breadcrumb:
  - 技术专栏
  - SpringAI 知识技术专栏
  - AI学习
```

普通文章模板位于：

```text
docs/articles/article-template.md
```

## 新增文章流程

### 新增普通技术文章

1. 在 `docs/articles/` 下新建 Markdown 文件。
2. 添加 frontmatter。
3. 在 `docs/articles/index.md` 中加入文章链接。
4. 如需侧边栏展示，在 `docs/.vitepress/config.ts` 的 `/articles/` sidebar 中添加链接。

示例：

```text
docs/articles/my-new-article.md
```

### 新增专栏文章

以 `SpringAI 知识技术专栏 -> AI学习` 为例：

```text
docs/columns/spring-ai/ai-learning/my-topic.md
```

然后同步更新：

- 当前分类的 `index.md`。
- `docs/.vitepress/config.ts` 中对应的 sidebar。

### 新增一个专栏分类

以 SpringAI 专栏新增 `模型评测` 为例：

```text
docs/columns/spring-ai/model-evaluation/index.md
```

然后在 `docs/.vitepress/config.ts` 的 `/columns/spring-ai/` 侧边栏中加入：

```ts
{ text: '模型评测', link: '/columns/spring-ai/model-evaluation/' }
```

## 图片与静态资源

图片统一放在：

```text
docs/public/images/
```

Markdown 中使用绝对路径引用：

```md
![图片说明](/images/example.png)
```

注意：

- 不要把图片放到 `docs/.vitepress/dist/`，该目录是构建产物，会被 `.gitignore` 忽略。
- 当前站点 logo 和 favicon 使用 `docs/public/images/llcode-logo.svg`。
- 如果后续使用图床，可以继续保留本地图片作为源码备份。

## 主题定制

### VitePress 配置

站点配置文件：

```text
docs/.vitepress/config.ts
```

当前配置重点：

- `title: 'LLCoding博客'`
- `titleTemplate: 'LLCoding博客 | :title'`
- `description: '专注 Java、AI 应用开发和工程实践的个人技术教程站'`
- `appearance: true`，开启亮色 / 暗色主题切换。
- `search.provider: 'local'`，开启本地搜索。
- `head` 中配置 favicon。
- `themeConfig.logo` 中配置导航 logo。

favicon 配置：

```ts
head: [
  ['link', { rel: 'icon', type: 'image/svg+xml', href: '/images/llcode-logo.svg' }]
]
```

### 自定义主题入口

```text
docs/.vitepress/theme/index.ts
```

当前扩展了 VitePress 默认主题：

- 注册 `CursorMagnet` 鼠标吸附动画组件。
- 引入 `styles.css` 统一覆盖主题变量和页面样式。
- 在默认布局外层挂载全局鼠标动画。

### 自定义样式

```text
docs/.vitepress/theme/styles.css
```

包含：

- 亮色 / 暗色主题变量。
- 品牌色、文字、边框、背景色配置。
- 首页 Hero 和 Feature 卡片样式。
- 代码块和行内代码样式。
- 顶部导航毛玻璃效果。
- 鼠标吸附动画样式。

### 鼠标吸附动画

```text
docs/.vitepress/theme/components/CursorMagnet.vue
```

行为说明：

- 鼠标移动时显示光环、中心光点和粒子。
- 悬停链接、按钮、输入框、导航项、侧栏项时增强吸附效果。
- 仅在精细指针设备上启用，避免影响移动端。
- 如果系统开启 `prefers-reduced-motion: reduce`，动画自动关闭。

## 导航与侧边栏设计

导航和侧边栏集中配置在：

```text
docs/.vitepress/config.ts
```

侧边栏采用路径分流：

- `/columns/`：显示技术专栏总览。
- `/columns/ai-native-dev/`：显示 AI 原生开发效率专栏。
- `/columns/spring-ai/`：显示 SpringAI 知识技术专栏。
- `/spring-ai/`：显示 SpringAI 菜鸟教程。
- `/articles/`：显示技术文章。

这样可以避免所有栏目混在一个左侧菜单里，让不同阅读路径更清晰。

## 部署

### Cloudflare Pages

推荐配置：

```text
Build command: npm run docs:build
Output directory: docs/.vitepress/dist
Production branch: main
```

项目中已提供 `wrangler.toml`：

```toml
name = "llcode-blog"
pages_build_output_dir = "docs/.vitepress/dist"

[vars]
NODE_VERSION = "20"
```

### Gitee / GitHub 镜像方案

推荐维护方式：

```text
Gitee 保存源码
  -> GitHub 或 GitLab 镜像仓库
  -> Cloudflare Pages 自动构建
  -> 发布静态站点
```

如果不想维护镜像仓库，可以本地执行：

```bash
npm run docs:build
```

然后通过 Cloudflare Pages Direct Upload 上传：

```text
docs/.vitepress/dist
```

## Git 忽略规则

当前 `.gitignore` 主要忽略：

```text
node_modules/
docs/.vitepress/dist/
docs/.vitepress/cache/
.DS_Store
Thumbs.db
*.log
.logs/
```

说明：

- `node_modules/` 不提交。
- `docs/.vitepress/dist/` 是构建产物，不提交。
- `docs/.vitepress/cache/` 是 VitePress 缓存，不提交。
- `docs/.vitepress/config.ts` 和 `docs/.vitepress/theme/` 必须提交，它们是站点配置和主题源码。

## 维护建议

日常写作建议流程：

1. 使用 Typora、Obsidian、VS Code 或 JetBrains IDE 编写 Markdown。
2. 本地运行 `npm run docs:dev` 预览内容。
3. 新增文章后同步更新分类页和侧边栏。
4. 提交前运行 `npm run docs:build`。
5. 使用 Git 提交到 Gitee。
6. 同步到部署镜像仓库后，由 Cloudflare Pages 自动构建发布。

提交前建议检查：

- 新文章是否包含 frontmatter。
- 内部链接是否能打开。
- 图片是否放在 `docs/public/images/`。
- 是否误提交 `dist`、缓存、日志或密钥。
- 生产构建是否通过。

## 开源前检查清单

建议开源前确认：

- `npm run docs:build` 可以通过。
- README 中的仓库地址、站点名称、作者信息已更新。
- 没有提交 `node_modules/`、构建产物、日志文件。
- 没有提交 API Key、Token、私有服务地址。
- 图片、文章内容、引用资料不存在版权风险。
- 已选择并添加许可证文件，例如 `MIT`、`Apache-2.0` 或 `CC BY 4.0`。
- 如果内容包含第三方资料，已注明来源。

## 贡献指南

如果后续开放协作，建议遵循：

1. 新文章使用 Markdown 编写。
2. 每篇文章必须包含 frontmatter。
3. 新增栏目时同步更新 `docs/.vitepress/config.ts`。
4. 图片放入 `docs/public/images/`。
5. 提交前运行：

```bash
npm run docs:build
```

6. PR 或提交说明中写清楚新增内容、影响路径和验证结果。

## 常见问题

### 为什么文章路径比较深？

项目采用多级栏目结构，路径会体现内容归属。例如：

```text
docs/columns/spring-ai/ai-learning/java-ai-application-roadmap.md
```

对应：

```text
技术专栏 -> SpringAI 知识技术专栏 -> AI学习 -> Java AI 应用工程路线
```

这种结构有利于长期扩展、内容归档和读者按主题学习。

### 为什么 SpringAI 菜鸟教程不放在 columns 目录下？

`SpringAI 菜鸟教程` 是一条连续学习路径。保留 `/spring-ai/` 可以让 URL 更短，更适合教程阅读。

它在内容归属上属于 `SpringAI 知识技术专栏`，专栏页中已经提供入口。

### 为什么不用数据库或 CMS？

当前目标是个人技术教程站。Markdown + VitePress 足够简单、稳定、可迁移，也更适合程序员长期维护。

如果后续需要评论、会员、在线编辑等动态能力，可以再引入第三方服务或独立后端。

### 如何修改站点名称？

需要重点修改：

```text
docs/.vitepress/config.ts
docs/index.md
docs/about.md
README.md
```

如需替换 logo，同时替换：

```text
docs/public/images/llcode-logo.svg
```

### 如何修改浏览器标签页图标？

替换：

```text
docs/public/images/llcode-logo.svg
```

或者在 `docs/.vitepress/config.ts` 中修改：

```ts
head: [
  ['link', { rel: 'icon', type: 'image/svg+xml', href: '/images/llcode-logo.svg' }]
]
```

## 许可证

当前仓库尚未添加许可证文件。

如果计划开源，建议根据你的意图选择：

- 代码模板：`MIT` 或 `Apache-2.0`
- 原创文章内容：`CC BY 4.0` 或保留所有权利

推荐做法是把代码和内容版权分开说明，避免文章授权和代码授权混在一起。

## 维护者

- 项目名称：LLCoding博客
- 主要方向：Java、Spring AI、AI 应用工程化、Vibe Coding、RAG、Agent
- 源码仓库：`https://gitee.com/xiaoaijun/blog.git`
