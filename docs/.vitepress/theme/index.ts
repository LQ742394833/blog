import DefaultTheme from 'vitepress/theme'
import type { Theme } from 'vitepress'
import { h } from 'vue'
import CursorMagnet from './components/CursorMagnet.vue'
import './styles.css'

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('CursorMagnet', CursorMagnet)
  },
  Layout() {
    return h('div', null, [
      h(DefaultTheme.Layout),
      h(CursorMagnet)
    ])
  }
} satisfies Theme
