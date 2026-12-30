import DefaultTheme from 'vitepress/theme'
import type { Theme } from 'vitepress'
import { h } from 'vue'
import CursorMagnet from './components/CursorMagnet.vue'
import HomeHeroInfo from './components/HomeHeroInfo.vue'
import ArticleArchive from './components/ArticleArchive.vue'
import HomeShowcase from './components/HomeShowcase.vue'
import './styles.css'

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('CursorMagnet', CursorMagnet)
    app.component('ArticleArchive', ArticleArchive)
    app.component('HomeShowcase', HomeShowcase)
  },
  Layout() {
    return h('div', null, [
      h(DefaultTheme.Layout, null, {
        'home-hero-info': () => h(HomeHeroInfo)
      }),
      h(CursorMagnet)
    ])
  }
} satisfies Theme
