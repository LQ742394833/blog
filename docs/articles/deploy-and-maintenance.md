---
title: 博客部署与维护
description: LLCode博客的本地维护、GitHub 托管和 Cloudflare Pages 部署流程。
date: 2026-05-21
tags:
  - VitePress
  - Cloudflare Pages
  - GitHub
category: 技术文章
---

# 博客部署与维护

LLCode博客 采用 VitePress 生成静态页面，源码托管在 GitHub（`https://github.com/LQ742394833/blog`），线上网站由 Cloudflare Pages 承载。

## 本地准备

需要安装：

- Node.js LTS
- Git
- Typora 或 Obsidian
- VS Code
- TortoiseGit 或 GitHub Desktop
- Snipaste

## 本地预览

```bash
npm install
npm run docs:dev
```

浏览器打开终端提示的本地地址即可预览。

## 生产构建

```bash
npm run docs:build
```

构建产物位于：

```text
docs/.vitepress/dist
```

## Cloudflare Pages 配置

在 Cloudflare Pages 中创建项目时使用：

```text
Build command: npm run docs:build
Output directory: docs/.vitepress/dist
Production branch: main
```

源码直接托管在 GitHub，Cloudflare Pages 可以原生连接 GitHub 仓库自动构建，无需再维护镜像仓库。

## 日常写作流程

1. 在 Typora 或 Obsidian 中新建 Markdown。
2. 图片放入 `docs/public/images/`。
3. 本地运行 `npm run docs:dev` 检查页面。
4. 运行 `npm run docs:sync` 并提交到 GitHub。
5. 等待 Cloudflare Pages 自动发布。
