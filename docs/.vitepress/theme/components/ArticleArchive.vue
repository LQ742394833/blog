<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { withBase } from 'vitepress'
import archiveData from '../../generated/articles-data.json'

interface ArticleItem {
  slug: string
  link: string
  title: string
  mainTitle: string
  subTitle: string
  shortTitle: string
  description: string
  date: string
  domain: string
  domainLabel: string
  level: string
  articleType: string
  articleTypeLabel: string
  tags: string[]
}

const articles = archiveData.articles as ArticleItem[]
const domains = archiveData.domains
const levels = archiveData.levels
const articleTypes = archiveData.articleTypes

const selectedDomain = ref<string>('all')
const selectedLevel = ref<string>('all')
const selectedType = ref<string>('all')
const keyword = ref<string>('')

onMounted(() => {
  if (typeof window === 'undefined') return
  const params = new URLSearchParams(window.location.search)
  const d = params.get('domain')
  const l = params.get('level')
  const t = params.get('type')
  const q = params.get('q')
  if (d && domains.some((item) => item.id === d)) selectedDomain.value = d
  if (l && levels.some((item) => item.id === l)) selectedLevel.value = l
  if (t && articleTypes.some((item) => item.id === t)) selectedType.value = t
  if (q) keyword.value = q
})

const hasActiveFilter = computed(
  () =>
    selectedDomain.value !== 'all' ||
    selectedLevel.value !== 'all' ||
    selectedType.value !== 'all' ||
    keyword.value.trim().length > 0
)

const filteredArticles = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  return articles.filter((a) => {
    if (selectedDomain.value !== 'all' && a.domain !== selectedDomain.value) return false
    if (selectedLevel.value !== 'all' && a.level !== selectedLevel.value) return false
    if (selectedType.value !== 'all' && a.articleType !== selectedType.value) return false
    if (kw) {
      const hay = `${a.title} ${a.description} ${a.domainLabel} ${a.tags.join(' ')}`.toLowerCase()
      if (!hay.includes(kw)) return false
    }
    return true
  })
})

function resetFilters() {
  selectedDomain.value = 'all'
  selectedLevel.value = 'all'
  selectedType.value = 'all'
  keyword.value = ''
}

function levelClass(level: string): string {
  if (level.startsWith('L1')) return 'level-l1'
  if (level.startsWith('L2')) return 'level-l2'
  return 'level-l3'
}
</script>

<template>
  <div class="archive-root">
    <div class="archive-controls">
      <div class="search-row">
        <input
          v-model="keyword"
          type="search"
          class="archive-search"
          placeholder="搜索标题、摘要或标签（例如：MCP、RAG、Temporal、审批、缓存）…"
        />
        <button v-if="hasActiveFilter" type="button" class="reset-btn" @click="resetFilters">
          重置筛选
        </button>
      </div>

      <div class="filter-group">
        <span class="filter-label">主题域</span>
        <div class="pill-list">
          <button
            type="button"
            class="pill"
            :class="{ active: selectedDomain === 'all' }"
            @click="selectedDomain = 'all'"
          >
            全部 <span class="pill-count">{{ archiveData.total }}</span>
          </button>
          <button
            v-for="d in domains"
            :key="d.id"
            type="button"
            class="pill"
            :class="{ active: selectedDomain === d.id }"
            :title="d.desc"
            @click="selectedDomain = d.id"
          >
            {{ d.label }} <span class="pill-count">{{ d.count }}</span>
          </button>
        </div>
      </div>

      <div class="filter-row-dual">
        <div class="filter-group">
          <span class="filter-label">深度梯度</span>
          <div class="pill-list">
            <button
              type="button"
              class="pill"
              :class="{ active: selectedLevel === 'all' }"
              @click="selectedLevel = 'all'"
            >
              全部
            </button>
            <button
              v-for="l in levels"
              :key="l.id"
              type="button"
              class="pill"
              :class="[{ active: selectedLevel === l.id }, levelClass(l.id)]"
              @click="selectedLevel = l.id"
            >
              {{ l.id }} <span class="pill-count">{{ l.count }}</span>
            </button>
          </div>
        </div>

        <div class="filter-group">
          <span class="filter-label">文章类型</span>
          <div class="pill-list">
            <button
              type="button"
              class="pill"
              :class="{ active: selectedType === 'all' }"
              @click="selectedType = 'all'"
            >
              全部
            </button>
            <button
              v-for="t in articleTypes"
              :key="t.id"
              type="button"
              class="pill"
              :class="{ active: selectedType === t.id }"
              @click="selectedType = t.id"
            >
              {{ t.label }} <span class="pill-count">{{ t.count }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <div class="result-bar">
      <span>
        当前显示 <strong>{{ filteredArticles.length }}</strong> / {{ archiveData.total }} 篇文章（按日期倒序）
      </span>
    </div>

    <div v-if="filteredArticles.length === 0" class="empty-state">
      没有找到匹配的文章，试试放宽筛选条件或清空关键词。
    </div>

    <ul v-else class="article-list">
      <li v-for="item in filteredArticles" :key="item.slug" class="article-card">
        <div class="card-meta">
          <span class="badge" :class="levelClass(item.level)">{{ item.level }}</span>
          <span class="badge badge-domain">{{ item.domainLabel }}</span>
          <span class="badge badge-type">{{ item.articleTypeLabel }}</span>
          <span class="card-date">{{ item.date }}</span>
        </div>
        <a :href="withBase(item.link)" class="card-title" :title="item.title">
          <span class="card-title-main">{{ item.mainTitle }}</span>
          <span v-if="item.subTitle" class="card-title-sub">{{ item.subTitle }}</span>
        </a>
        <p v-if="item.description" class="card-desc">{{ item.description }}</p>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.archive-root {
  margin-top: 20px;
}

.archive-controls {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background: var(--vp-c-bg-soft);
}

.search-row {
  display: flex;
  gap: 10px;
  align-items: center;
}

.archive-search {
  flex: 1;
  padding: 10px 14px;
  font-size: 14px;
  color: var(--vp-c-text-1);
  background: var(--vp-c-bg);
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  outline: none;
  transition: border-color 0.2s;
}

.archive-search:focus {
  border-color: var(--vp-c-brand-1);
}

.reset-btn {
  padding: 9px 14px;
  font-size: 13px;
  color: var(--vp-c-text-2);
  background: var(--vp-c-bg);
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  cursor: pointer;
  white-space: nowrap;
}

.reset-btn:hover {
  color: var(--vp-c-brand-1);
  border-color: var(--vp-c-brand-1);
}

.filter-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.filter-row-dual {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 14px;
}

.filter-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--vp-c-text-2);
  letter-spacing: 0.02em;
}

.pill-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 11px;
  font-size: 13px;
  line-height: 1.5;
  color: var(--vp-c-text-2);
  background: var(--vp-c-bg);
  border: 1px solid var(--vp-c-divider);
  border-radius: 999px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.pill:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-text-1);
}

.pill.active {
  color: var(--vp-c-bg);
  background: var(--vp-c-brand-1);
  border-color: var(--vp-c-brand-1);
}

.pill-count {
  font-size: 11px;
  opacity: 0.78;
}

.result-bar {
  margin: 16px 0 12px;
  font-size: 13px;
  color: var(--vp-c-text-2);
}

.empty-state {
  padding: 36px 20px;
  text-align: center;
  color: var(--vp-c-text-2);
  border: 1px dashed var(--vp-c-divider);
  border-radius: 12px;
}

.article-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.article-card {
  padding: 14px 16px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg);
  transition: border-color 0.2s;
}

.article-card:hover {
  border-color: var(--vp-c-brand-1);
}

.card-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
}

.badge {
  display: inline-block;
  padding: 1px 8px;
  font-size: 12px;
  font-weight: 500;
  border-radius: 6px;
  line-height: 1.6;
}

.badge.level-l1 {
  color: #15803d;
  background: rgba(22, 163, 74, 0.12);
}

.dark .badge.level-l1 {
  color: #4ade80;
  background: rgba(74, 222, 128, 0.14);
}

.badge.level-l2 {
  color: #1d4ed8;
  background: rgba(37, 99, 235, 0.12);
}

.dark .badge.level-l2 {
  color: #60a5fa;
  background: rgba(96, 165, 250, 0.15);
}

.badge.level-l3 {
  color: #b45309;
  background: rgba(217, 119, 6, 0.13);
}

.dark .badge.level-l3 {
  color: #fbbf24;
  background: rgba(251, 191, 36, 0.15);
}

.badge-domain {
  color: var(--vp-c-text-1);
  background: var(--vp-c-bg-soft);
  border: 1px solid var(--vp-c-divider);
}

.badge-type {
  color: var(--vp-c-text-2);
  background: transparent;
  border: 1px solid var(--vp-c-divider);
}

.card-date {
  margin-left: auto;
  font-size: 12px;
  color: var(--vp-c-text-3);
  font-variant-numeric: tabular-nums;
}

.card-title {
  display: flex;
  flex-direction: column;
  gap: 2px;
  text-decoration: none;
}

.card-title-main {
  font-size: 16px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--vp-c-text-1);
}

.card-title:hover .card-title-main {
  color: var(--vp-c-brand-1);
}

.card-title-sub {
  font-size: 13.5px;
  font-weight: 400;
  line-height: 1.45;
  color: var(--vp-c-text-2);
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.card-desc {
  margin: 6px 0 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--vp-c-text-3);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
</style>
