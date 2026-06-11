import DefaultTheme from 'vitepress/theme'
import type { Theme } from 'vitepress'
import { h } from 'vue'
import CursorMagnet from './components/CursorMagnet.vue'
import HomeHeroInfo from './components/HomeHeroInfo.vue'
import './styles.css'

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('CursorMagnet', CursorMagnet)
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
