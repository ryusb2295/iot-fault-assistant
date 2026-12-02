<script setup>
import { ref, onMounted, onUnmounted, computed } from 'vue'
import { useRoute } from 'vue-router'
import { dataMode, connectionState, monitoringState, getHealth } from '../services/api'

const route = useRoute()
const now = ref(Date.now())
let timer
let healthTimer
onMounted(() => {
  getHealth().catch(() => {})
  timer = setInterval(() => { now.value = Date.now() }, 1000)
  healthTimer = setInterval(() => getHealth().catch(() => {}), 5000)
})
onUnmounted(() => clearInterval(timer))
onUnmounted(() => clearInterval(healthTimer))
const clock = computed(() => new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'medium' }).format(now.value))
const systemLabel = computed(() => {
  if (dataMode === 'mock') return '실습용 모의 데이터'
  if (connectionState.value === 'error') return '화면 연결 끊김'
  if (!monitoringState.value) return '시스템 상태 확인 중'
  const state = monitoringState.value
  if (state.worker !== 'running') return '상태 확인 시스템 점검 필요'
  if (state.broker !== 'connected') return '상태 확인 시스템 점검 필요'
  if (state.deviceHeartbeat === 'timeout') return '설비 신호 없음'
  if (state.deviceHeartbeat !== 'normal') return '설비 신호 기다리는 중'
  return 'RPI-01 정상'
})
const connectionLabel = computed(() => {
  if (dataMode === 'mock') return '데모 데이터'
  if (connectionState.value === 'error') return '서버 연결 끊김'
  if (connectionState.value === 'connected') return '서버 연결 정상'
  return '서버 연결 확인 중'
})
const connectionTone = computed(() => dataMode === 'mock' ? 'demo' : connectionState.value === 'error' ? 'error' : connectionState.value === 'connected' ? 'ok' : 'checking')
</script>

<template>
  <header class="app-header">
    <div class="header-heading"><span class="header-eyebrow">운영 현황 / {{ route.meta.title }}</span><h1>{{ route.meta.title }}</h1></div>
    <div class="header-meta"><span :class="['demo-pill', `pill-${connectionTone}`]">{{ systemLabel }}</span><time>{{ clock }}</time><span :class="['system-state', `state-${connectionTone}`]"><i aria-hidden="true"></i>{{ connectionLabel }}</span></div>
  </header>
</template>
