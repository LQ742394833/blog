<template>
  <div ref="cursor" class="ll-cursor" aria-hidden="true">
    <span class="ll-cursor-orb" />
    <span class="ll-cursor-core" />
    <span class="ll-cursor-spark spark-one" />
    <span class="ll-cursor-spark spark-two" />
    <span class="ll-cursor-spark spark-three" />
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'

const cursor = ref<HTMLElement | null>(null)

onMounted(() => {
  if (typeof window === 'undefined') return
  if (!window.matchMedia('(pointer: fine)').matches) return
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

  const element = cursor.value
  if (!element) return

  let pointerX = window.innerWidth / 2
  let pointerY = window.innerHeight / 2
  let orbX = pointerX
  let orbY = pointerY
  let rotation = 0
  let scale = 0.7
  let targetScale = 0.7
  let frameId = 0

  const updateTarget = (event: PointerEvent) => {
    pointerX = event.clientX
    pointerY = event.clientY
    const magnetic = isMagneticTarget(event.target)
    targetScale = magnetic ? 1.45 : 0.86
    element.classList.toggle('is-magnetic', magnetic)
    element.classList.add('is-visible')
  }

  const hide = () => {
    element.classList.remove('is-visible')
  }

  const isMagneticTarget = (target: EventTarget | null) => {
    if (!(target instanceof Element)) return false
    return Boolean(target.closest('a, button, input, textarea, select, .VPNavBarMenuLink, .VPSidebarItem'))
  }

  const render = () => {
    orbX += (pointerX - orbX) * 0.18
    orbY += (pointerY - orbY) * 0.18
    scale += (targetScale - scale) * 0.16
    rotation += 1.8
    element.style.transform = `translate3d(${orbX}px, ${orbY}px, 0) translate(-50%, -50%) rotate(${rotation}deg) scale(${scale})`
    frameId = window.requestAnimationFrame(render)
  }

  window.addEventListener('pointermove', updateTarget, { passive: true })
  window.addEventListener('pointerleave', hide, { passive: true })
  frameId = window.requestAnimationFrame(render)

  onBeforeUnmount(() => {
    window.removeEventListener('pointermove', updateTarget)
    window.removeEventListener('pointerleave', hide)
    window.cancelAnimationFrame(frameId)
  })
})
</script>
