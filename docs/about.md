---
title: 关于 LLCoding 博客
description: LLCoding 博客的定位、内容架构、深度分级体系与开源仓库地址。
date: 2026-12-30
tags:
  - LLCoding
  - 关于
category: 关于
---

# 关于 LLCoding 博客

**LLCoding 博客**是一个面向 Java / Spring Boot 工程师的 AI 应用开发与工程化技术站，聚焦从“最小 Demo 跑通”到“生产级稳定落地”的完整工程实践。

## 内容定位与体系

全站采用**“教程主线 + 专题专栏 + 分级文章库”**三层组织方式：

1. **[Spring AI 教程主线](/spring-ai/)**：面向刚接触 Spring AI 的 Java 开发者，按 01 → 09 顺序跑通项目搭建、ChatClient、Prompt、工具调用、RAG 与常见排查。
2. **[技术专栏](/columns/)**：沉淀两大长期方向——[Spring AI 专题深挖](/columns/spring-ai/) 与 [AI 原生开发专栏](/columns/ai-native-dev/)（Vibe Coding、Cursor / Claude Code / Codex 工作流与避坑指南）。
3. **[技术文章库](/articles/)**：覆盖 **7 大工程主题域**（Spring AI 核心、RAG 与检索、Agent 架构与编排、MCP 与 A2A 协议、工具调用边界、安全权限治理、可观测与评测）与 **L1 入门 / L2 实战 / L3 进阶** 三个深度梯度，支持实时筛选检索。

## 写作与维护标准

- 所有文章均遵循 [内容分级与写作规范](/WRITING_GUIDE)，按 `guide / practice / comparison / deep-dive` 四类文体组织，强调真实版本基线、工程取舍与可验证清单。
- 站点基于 **VitePress** 构建，通过自动化脚本（`npm run docs:sync`）根据 Frontmatter 自动维护分组侧边栏、归档索引与专栏收录，部署于 Cloudflare Pages。
- 源码仓库：[GitHub - LQ742394833/blog](https://github.com/LQ742394833/blog)
