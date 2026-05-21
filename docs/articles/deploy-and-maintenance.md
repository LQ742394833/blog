---
title: 博客部署与维护
description: LLCode博客的本地维护、Gitee 托管和 Cloudflare Pages 部署流程。
date: 2026-05-21
tags:
  - VitePress
  - Cloudflare Pages
  - Gitee
category: 技术文章
---

# 博客部署与维护

LLCode博客 采用 VitePress 生成静态页面，源码建议保存到 Gitee，线上网站由 Cloudflare Pages 承载。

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

Gitee Pages 功能已下线，因此推荐做法是：

1. Gitee 保存主源码仓库。
2. GitHub 或 GitLab 建立镜像仓库。
3. Cloudflare Pages 连接镜像仓库自动构建。

## 日常写作流程

1. 在 Typora 或 Obsidian 中新建 Markdown。
2. 图片放入 `docs/public/images/`。
3. 本地运行 `npm run docs:dev` 检查页面。
4. 提交到 Gitee。
5. 同步到部署镜像仓库。
6. 等待 Cloudflare Pages 自动发布。
