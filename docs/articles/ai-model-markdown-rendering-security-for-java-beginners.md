---
title: AI 模型 Markdown 渲染安全入门：别把模型输出直接交给 v-html
description: 面向 Java 和 Spring Boot 开发者，讲清模型 Markdown 为什么属于不可信内容，以及如何用文本优先、白名单净化和 CSP 保护聊天页面。
date: 2026-11-14
tags:
  - AI 安全
  - Spring Boot
  - Markdown
  - XSS
  - Vue
category: 安全、权限与合规治理
domain: security-governance
level: L3-进阶
articleType: deep-dive
---

# AI 模型 Markdown 渲染安全入门：别把模型输出直接交给 v-html

聊天助手通常返回 Markdown：标题、列表、表格和代码块都让答案更易读。于是很容易出现一条“便利链路”：后端把模型输出原样返回，前端将 Markdown 转成 HTML，再用 `v-html` 渲染。

问题是，模型输出不是可信模板。它可能包含用户输入中的恶意片段、检索到的网页内容、工具返回的富文本，甚至在提示注入后主动构造危险标记。只要浏览器把这些内容当成 HTML、URL 或事件处理器解释，风险就从“模型答错”升级为跨站脚本攻击（XSS）。

本文面向有 Java / Spring Boot 基础、刚开始做 AI 应用的读者，给出一条可逐步落地的原则：**模型输出先按文本保存；确需富文本时，在最终浏览器渲染点执行严格白名单净化。**

## 一、背景：为什么 Markdown 也会变成安全问题

Markdown 不是纯文本格式。以 CommonMark 为例，原始 HTML 块可以出现在 Markdown 文档中，并作为 HTML 直接传递给输出。很多 Markdown 渲染器也支持链接、图片、表格和扩展语法。

假设知识库中混入了下面一段内容，模型在回答时把它引用出来：

```markdown
请查看这份说明：<img src=x onerror="alert('xss')">
```

如果前端把转换后的 HTML 直接交给 `v-html`，浏览器可能会把事件属性当作代码处理。危险来源并不限于用户聊天框：

| 内容来源 | 为什么不可信 |
| --- | --- |
| 用户提问与历史消息 | 攻击者可以直接构造标记或链接 |
| RAG 检索片段 | 文档库、网页抓取内容可能被污染 |
| 工具返回结果 | 第三方系统可能返回 HTML、URL 或描述文本 |
| 模型生成内容 | 模型会复述不可信上下文，也可能被提示注入诱导 |

因此，不能因为文本“来自模型”就提升它的信任等级。模型不是安全边界；浏览器最终采用哪一种 DOM API 渲染内容，才决定数据会不会被执行。

## 二、先建立三个核心概念

### 1. 文本渲染和 HTML 渲染不是一回事

将内容赋给普通元素的 `textContent`，浏览器会把它当字符显示；使用 `innerHTML`、Vue 的 `v-html` 则会解析标签。前者通常是默认安全路径，后者是明确的“执行 HTML 解析”决定。

### 2. 转义和净化分别解决不同问题

- **转义**：把 `<` 显示成 `&lt;`，适合只展示纯文本的场景。
- **净化（Sanitization）**：保留允许的少数标签和属性，删除危险结构，适合确实需要展示 Markdown 富文本的场景。

不要手写 `replace("<script>", "")`。攻击面不只包含 `script` 标签，还包含事件属性、危险 URL 协议、SVG/CSS 等不同上下文。OWASP 建议在必须渲染不可信 HTML 时使用受维护的白名单净化器。

### 3. CSP 是补充防线，不是净化替代品

Content Security Policy（CSP）可以限制浏览器加载或执行资源，例如不允许内联脚本。它能在净化遗漏时降低影响，但无法替代“不要把不可信内容送入危险 DOM API”这一根因修复。

## 三、适用与不适用场景

### 适合输出 Markdown 的情况

- 智能问答需要代码块、清单或表格来提高可读性；
- 内容在独立的展示区域中渲染，页面不依赖内联脚本和任意第三方资源；
- 团队愿意维护 Markdown 渲染器、净化器和安全测试的升级。

### 优先只输出纯文本的情况

- 后台审批、客服坐席、运营录入等不需要富文本的页面；
- 输出将进入邮件标题、URL、SQL、Shell 命令或 JavaScript 字符串等特定上下文；
- 团队暂时没有能力定义白名单并持续维护依赖。

“支持 Markdown”不应成为产品默认开关。先确认读者真正需要的表现能力；列表和代码块有价值时，再最小化开放允许的元素。

## 四、推荐的工程链路：原文、展示模型与 HTML 分层

一个稳妥的 AI 聊天链路可以分成三层：

```text
模型原始输出（Markdown 字符串）
        │  原样保存，用于审计和复现
        ▼
展示策略（长度、链接、图片等业务规则）
        ▼
Markdown 转 HTML + 白名单净化（浏览器展示边界）
        ▼
受限 HTML 呈现 + CSP
```

关键点是：**不要把净化后的 HTML 当成模型原文保存，更不要让后端“给内容打 trusted 标记”后就跳过前端防护。** 原文、展示版本和最终 DOM 是不同职责。

## 五、Spring Boot：接口只传递 Markdown，不传递“可信 HTML”

后端应把模型答复作为普通业务数据返回，并明确字段语义。下面示例只演示输出契约；真实项目还应对会话归属、审计记录和模型调用异常进行处理。

```java
/**
 * AI 问答接口对外返回的数据结构。
 *
 * markdown 字段保存模型原始文本，调用方必须将其视为不可信内容，
 * 不得据此判断 HTML、URL 或脚本内容已经安全。
 *
 * @param answerId 答案记录标识
 * @param markdown 模型返回的 Markdown 原文
 */
public record AiAnswerResponse(String answerId, String markdown) {
}
```

```java
/**
 * 对外提供 AI 问答结果的控制器。
 *
 * 控制器仅负责输出业务数据，不在服务端将模型文本标注为可信 HTML，
 * 富文本净化应贴近最终浏览器渲染边界执行。
 */
@RestController
@RequestMapping("/api/ai/answers")
public class AiAnswerController {

    private final AiAnswerService aiAnswerService;

    public AiAnswerController(AiAnswerService aiAnswerService) {
        this.aiAnswerService = aiAnswerService;
    }

    /**
     * 查询指定答案的模型原始 Markdown。
     *
     * @param answerId 已完成授权校验的答案标识
     * @return 供前端进行安全展示的原始 Markdown 数据
     */
    @GetMapping("/{answerId}")
    public AiAnswerResponse getAnswer(@PathVariable String answerId) {
        // MAIN：服务层先完成当前用户与答案所属会话的授权校验。
        return aiAnswerService.getAuthorizedAnswer(answerId);
    }
}
```

这段接口没有返回 `safeHtml`、`trusted` 之类的字段。安全性取决于最终的渲染上下文，后端无法替浏览器端的 DOM 使用方式背书。

## 六、Vue：先转 Markdown，再用白名单净化后才允许 v-html

Vue 默认插值 `{{ markdown }}` 会按文本处理；只有确需富文本时才使用 `v-html`。下面以常见的 `markdown-it` 和 `DOMPurify` 组合说明顺序，依赖版本和白名单应锁定并随项目升级验证。

```vue
<script setup lang="ts">
import { computed } from 'vue'
import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'

interface Props {
  /** 模型输出，始终按不可信 Markdown 处理。 */
  markdown: string
}

const props = defineProps<Props>()

const markdownRenderer = new MarkdownIt({
  // MAIN：不允许 Markdown 内嵌原始 HTML，缩小进入净化器前的攻击面。
  html: false,
  linkify: true
})

/**
 * 将不可信 Markdown 转为可展示的受限 HTML。
 *
 * 净化必须发生在 Markdown 转换之后；若之后又拼接 HTML，防护将失效。
 */
const safeHtml = computed((): string => {
  const renderedHtml = markdownRenderer.render(props.markdown)

  return DOMPurify.sanitize(renderedHtml, {
    ALLOWED_TAGS: ['p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'a'],
    ALLOWED_ATTR: ['href', 'title']
  })
})
</script>

<template>
  <!-- 仅允许经过 Markdown 转换和白名单净化的值进入 v-html。 -->
  <article class="ai-answer-markdown" v-html="safeHtml" />
</template>
```

上例故意没有开放 `img`、`style`、`iframe`、`svg` 和任意 `data-*` 属性。是否允许它们必须基于产品需求单独评估：例如允许外链图片会引入隐私泄露、可用性和内容治理问题，不能因为“模型偶尔会生成图片”就放开。

链接也要额外处理：净化器负责移除危险结构，但业务仍应决定是否只允许 `https`、是否要提示离站、是否为新窗口补上 `rel="noopener noreferrer"`。URL 校验不是简单的字符串包含判断。

## 七、用 Spring Security 增加 CSP 兜底

以下 Servlet 栈配置展示了一个保守起点。具体 CSP 必须按自己站点的脚本、样式、字体和图片来源收紧；复制后应在浏览器控制台检查被拦截的资源，而不是为了消除告警直接加入 `unsafe-inline`。

```java
/**
 * Web 安全响应头配置。
 *
 * CSP 用于降低内容注入成功后的影响范围，不能代替页面输出编码和 HTML 白名单净化。
 */
@Configuration
@EnableWebSecurity
public class WebSecurityConfig {

    /**
     * 配置 HTTP 安全响应头。
     *
     * @param http Spring Security 的 HTTP 配置器
     * @return 已构建的安全过滤器链
     * @throws Exception Spring Security 配置失败时抛出
     */
    @Bean
    public SecurityFilterChain securityFilterChain(HttpSecurity http) throws Exception {
        http
                .headers(headers -> headers
                        .contentSecurityPolicy(csp -> csp.policyDirectives(
                                "default-src 'self'; "
                                        + "script-src 'self'; "
                                        + "style-src 'self'; "
                                        + "img-src 'self' https:; "
                                        + "object-src 'none'; "
                                        + "base-uri 'self'; "
                                        + "frame-ancestors 'none'")));
        return http.build();
    }
}
```

这只是示例策略，不是通用生产配置。若页面已有 CDN、内联样式、第三方登录或嵌入式内容，应该先用 `Content-Security-Policy-Report-Only` 收集报告、完成资源盘点，再逐步启用强制策略。

## 八、常见误区

### 1. “这是模型生成的，所以可信”

模型会处理不可信输入，也会输出链接和标记。信任应该来自受控模板或经过约束的渲染流程，而不是内容的生成者名称。

### 2. 只在后端过滤 `<script>`

事件属性、URL 协议和其他可解析内容同样危险；而且一旦前端对字符串二次拼接，后端的过滤假设就失效。不要维护黑名单，应使用受维护的白名单净化器。

### 3. 先净化，再追加高亮或链接 HTML

净化后的字符串若被插件重新拼接、替换或插入未校验属性，可能重新引入漏洞。正确顺序是：完成所有 Markdown 转换后，最后执行净化，再立即渲染。

### 4. 用 CSP 代替输出安全

CSP 配错、浏览器兼容差异或站点已有宽松策略都会削弱它。CSP 是纵深防御，安全 DOM API 和净化才是渲染边界的核心控制。

### 5. 忽略流式输出

流式聊天不要把每个增量片段分别转 HTML 并 `v-html` 追加。应先把原始文本片段按会话顺序累积，生成完整展示内容后再走同一套“渲染 → 净化 → 呈现”流程；最终落库的也应是原始文本与必要的审计元数据。

## 九、上线前检查清单

1. 将模型、用户、RAG 和工具输出统一标记为不可信内容。
2. 不需要富文本的页面使用普通文本节点或 Vue 插值。
3. 使用 `v-html` 的位置逐一确认：是否先完成 Markdown 转换和白名单净化。
4. 复查允许标签、属性、URL 协议和外链图片策略是否满足最小权限。
5. 为恶意标签、事件属性、`javascript:` 链接、污染检索片段和流式重连补充自动化用例。
6. 配置并逐步收紧 CSP，同时保留 CSP 违规报告的排查路径。
7. 定期升级 Markdown 渲染器、HTML 净化器及其安全公告涉及的依赖。

## 总结

AI 应用中的 Markdown 是一种展示能力，不是一张“可信内容通行证”。对 Java / Spring Boot 团队，最清晰的分工是：后端返回模型原始 Markdown 并做好授权与审计；前端优先按文本展示；需要富文本时，使用受维护的渲染器和白名单净化器，并以 CSP 作为额外保护。

守住最终 DOM 渲染点，模型再会生成，也不会自动获得在用户浏览器中执行代码的权力。

## 参考资料

- [OWASP：跨站脚本防护速查表](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html)
- [OWASP：JavaScript 与 TypeScript 安全速查表](https://cheatsheetseries.owasp.org/cheatsheets/JavaScript_and_TypeScript_Security_Cheat_Sheet.html)
- [Spring Security：安全 HTTP 响应头](https://docs.spring.io/spring-security/reference/features/exploits/headers.html)
- [CommonMark 0.31.2 规范](https://spec.commonmark.org/0.31.2/)
- [DOMPurify 官方项目](https://github.com/cure53/DOMPurify)
