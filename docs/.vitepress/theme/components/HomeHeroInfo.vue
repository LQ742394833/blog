<template>
  <div v-if="isHomePage && hero" class="ll-home-hero-info">
    <h1 class="heading">
      <span v-if="hero.name" class="name clip">{{ hero.name }}</span>
      <span class="text">
        <span class="line">Java 工程师的 <span class="ai-badge">AI</span></span>
        <span class="line">应用与工程化笔记</span>
      </span>
    </h1>
    <p v-if="hero.tagline" class="tagline">{{ hero.tagline }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useData } from 'vitepress'

const { frontmatter, page } = useData()

const hero = computed(() => frontmatter.value.hero as {
  name?: string
  tagline?: string
} | undefined)

const isHomePage = computed(() => frontmatter.value.layout === 'home' && page.value.relativePath === 'index.md')
</script>
