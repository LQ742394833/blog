# LLCode博客

基于 VitePress 的个人技术教程站，内容以 Markdown 维护，源码建议托管到 Gitee，并通过 Cloudflare Pages 发布静态站点。

## 本地运行

```bash
npm install
npm run docs:dev
```

## 生产构建

```bash
npm run docs:build
npm run docs:preview
```

Cloudflare Pages 配置：

- Build command: `npm run docs:build`
- Output directory: `docs/.vitepress/dist`
- Production branch: `main`

仓库中也提供了 `wrangler.toml`，方便后续使用 Cloudflare Pages Direct Upload 或 Wrangler 工作流。

## 内容约定

- 文章统一放在 `docs/` 下，用 Markdown 维护。
- 图片放在 `docs/public/images/`，在 Markdown 中用 `/images/...` 引用。
- 每篇文章使用 `title`、`description`、`date`、`tags`、`category` frontmatter。
