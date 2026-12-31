<script setup lang="ts">
import { withBase } from 'vitepress'
import archiveData from '../../generated/articles-data.json'

interface ArticleItem {
  slug: string
  link: string
  title: string
  mainTitle: string
  subTitle: string
  date: string
  domainLabel: string
  level: string
  articleTypeLabel: string
}

const latestArticles = (archiveData.articles as ArticleItem[]).slice(0, 6)
const domains = archiveData.domains
const levels = archiveData.levels

function levelClass(level: string): string {
  if (level.startsWith('L1')) return 'level-l1'
  if (level.startsWith('L2')) return 'level-l2'
  return 'level-l3'
}
</script>

<template>
  <section class="home-showcase">
    <div class="stats-strip">
      <div class="stat-item">
        <span class="stat-num">{{ archiveData.total }}</span>
        <span class="stat-label">技术文章</span>
      </div>
      <div class="stat-divider" />
      <div class="stat-item">
        <span class="stat-num">{{ domains.length }}</span>
        <span class="stat-label">核心主题域</span>
      </div>
      <div class="stat-divider" />
      <div v-for="l in levels" :key="l.id" class="stat-item">
        <span class="stat-num" :class="levelClass(l.id)">{{ l.count }}</span>
        <span class="stat-label">{{ l.id }}</span>
      </div>
    </div>

    <div class="section-block">
      <div class="section-head">
        <h2>按主题域探索</h2>
        <a :href="withBase('/articles/')" class="section-more">进入完整筛选库 →</a>
      </div>
      <div class="domain-grid">
        <a
          v-for="d in domains"
          :key="d.id"
          :href="withBase(`/articles/?domain=${d.id}`)"
          class="domain-card"
        >
          <div class="domain-top">
            <span class="domain-name">{{ d.label }}</span>
            <span class="domain-count">{{ d.count }} 篇</span>
          </div>
          <p class="domain-desc">{{ d.desc }}</p>
        </a>
      </div>
    </div>

    <div class="section-block">
      <div class="section-head">
        <h2>最近更新</h2>
        <a :href="withBase('/articles/')" class="section-more">查看全部 {{ archiveData.total }} 篇 →</a>
      </div>
      <div class="latest-grid">
        <a
          v-for="item in latestArticles"
          :key="item.slug"
          :href="withBase(item.link)"
          class="latest-card"
          :title="item.title"
        >
          <div class="latest-meta">
            <span class="badge" :class="levelClass(item.level)">{{ item.level }}</span>
            <span class="latest-domain">{{ item.domainLabel }}</span>
            <span class="latest-date">{{ item.date }}</span>
          </div>
          <div class="latest-title">{{ item.mainTitle }}</div>
          <p v-if="item.subTitle" class="latest-sub">{{ item.subTitle }}</p>
        </a>
      </div>
    </div>
  </section>
</template>

<style scoped>
.home-showcase {
  width: 100%;
  max-width: 1152px;
  margin: 40px auto 24px;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 44px;
}

.stats-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-around;
  gap: 16px;
  padding: 18px 24px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background: linear-gradient(180deg, color-mix(in srgb, var(--vp-c-bg-soft) 80%, transparent), var(--vp-c-bg-elv));
}

.stat-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  min-width: 84px;
}

.stat-num {
  font-size: 26px;
  font-weight: 700;
  line-height: 1.2;
  color: var(--vp-c-brand-1);
  font-variant-numeric: tabular-nums;
}

.stat-num.level-l1 {
  color: #16a34a;
}

.dark .stat-num.level-l1 {
  color: #4ade80;
}

.stat-num.level-l2 {
  color: #2563eb;
}

.dark .stat-num.level-l2 {
  color: #60a5fa;
}

.stat-num.level-l3 {
  color: #d97706;
}

.dark .stat-num.level-l3 {
  color: #fbbf24;
}

.stat-label {
  font-size: 12.5px;
  color: var(--vp-c-text-2);
}

.stat-divider {
  width: 1px;
  height: 28px;
  background: var(--vp-c-divider);
}

@media (max-width: 640px) {
  .stat-divider {
    display: none;
  }
}

.section-block {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  border-bottom: 1px solid var(--vp-c-divider);
  padding-bottom: 10px;
}

.section-head h2 {
  margin: 0;
  padding: 0;
  border: none;
  font-size: 20px;
  font-weight: 700;
  color: var(--vp-c-text-1);
}

.section-more {
  font-size: 13.5px;
  font-weight: 500;
  color: var(--vp-c-brand-1);
  text-decoration: none;
}

.section-more:hover {
  text-decoration: underline;
}

.domain-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 14px;
}

.domain-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 16px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg-elv);
  text-decoration: none;
  transition: border-color 0.2s, transform 0.15s;
}

.domain-card:hover {
  border-color: var(--vp-c-brand-1);
  transform: translateY(-1px);
}

.domain-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.domain-name {
  font-size: 15px;
  font-weight: 600;
  color: var(--vp-c-text-1);
}

.domain-count {
  font-size: 12px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
  white-space: nowrap;
}

.domain-desc {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--vp-c-text-2);
}

.latest-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
  gap: 14px;
}

.latest-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 15px 16px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg-elv);
  text-decoration: none;
  transition: border-color 0.2s, transform 0.15s;
}

.latest-card:hover {
  border-color: var(--vp-c-brand-1);
  transform: translateY(-1px);
}

.latest-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

.badge {
  padding: 1px 7px;
  border-radius: 5px;
  font-weight: 500;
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

.latest-domain {
  color: var(--vp-c-text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.latest-date {
  margin-left: auto;
  color: var(--vp-c-text-3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.latest-title {
  font-size: 15.5px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--vp-c-text-1);
}

.latest-card:hover .latest-title {
  color: var(--vp-c-brand-1);
}

.latest-sub {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--vp-c-text-2);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
</style>
