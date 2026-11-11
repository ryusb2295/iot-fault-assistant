<script setup>
import { ref, onMounted, onUnmounted } from 'vue'
import { dataMode, monitoringState, getDashboard, getDevice, getEvents, getRecentActions, getChartPoints } from '../services/api'
import { eventTypes } from '../data/mockData'
import { formatTime, formatElapsed } from '../utils/format'
import { computed } from 'vue'
import StatusBadge from '../components/StatusBadge.vue'
import EventChart from '../components/EventChart.vue'

const loading = ref(true)
const error = ref('')
const dashboard = ref({ devices: 0, normalDevices: 0, faults: 0, unrecoveredFaults: 0, unresolvedFaults: 0 })
const device = ref(null)
const events = ref([])
const actions = ref([])
const points = ref([])
const chartUpdatedAt = ref(null)
const dashboardUpdatedAt = ref(null)
const chartError = ref(false)
const dashboardLoaded = ref(false)
const now = ref(Date.now())
// 대시보드 상단: 장치 하나의 "지금 상태"를 한눈에 보여주기 위한 값
const TIMEOUT_SECONDS = 10
const elapsedSeconds = computed(() => device.value?.lastReceivedAt ? Math.max(0, (now.value - new Date(device.value.lastReceivedAt).getTime()) / 1000) : null)
const gaugePercent = computed(() => elapsedSeconds.value == null ? 0 : Math.min(100, elapsedSeconds.value / TIMEOUT_SECONDS * 100))
const live = computed(() => {
  const status = device.value?.status
  if (status === 'normal') return { tone: 'ok', title: '정상 수신 중', note: '2초마다 상태 메시지 수신' }
  if (status === 'fault') return { tone: 'bad', title: '통신 끊김', note: '10초 넘게 메시지 없음 → 장애 판정' }
  const monitor = monitoringState.value
  if (monitor && monitor.worker === 'running' && monitor.broker === 'connected') {
    return { tone: 'unknown', title: '장치 메시지 대기 중', note: '감시 시스템 정상 · 장치 메시지 대기' }
  }
  return { tone: 'unknown', title: '상태 확인 불가', note: '감시 시스템(Worker/Broker) 연결 확인 필요' }
})
const gaugeTone = computed(() => live.value.tone === 'bad' ? 'bad' : gaugePercent.value >= 50 ? 'warn' : 'ok')
const activeFaults = computed(() => dashboard.value.unrecoveredFaults ?? 0)
let timer
let pollTimer
let mounted = false
const poll = async () => {
  try {
    const [counts, currentDevice, recentEvents, chartPoints, recentActions] = await Promise.allSettled([
      getDashboard(), getDevice(), getEvents(), getChartPoints(),
      getRecentActions(),
    ])
    if (!mounted) return
    if (counts.status === 'fulfilled') dashboard.value = counts.value
    if (currentDevice.status === 'fulfilled') device.value = currentDevice.value
    if (recentEvents.status === 'fulfilled') events.value = recentEvents.value
    if ([counts, currentDevice, recentEvents].every((result) => result.status === 'fulfilled')) {
      dashboardLoaded.value = true
      dashboardUpdatedAt.value = Date.now()
      error.value = ''
    } else {
      error.value = '백엔드 연결 실패: 대시보드 갱신 안 됨'
    }
    if (chartPoints.status === 'fulfilled') {
      points.value = chartPoints.value
      chartUpdatedAt.value = Date.now()
      chartError.value = false
    } else chartError.value = true
    if (recentActions.status === 'fulfilled') actions.value = recentActions.value
  } catch {
    if (mounted) { error.value = '백엔드 연결 실패: 대시보드 갱신 안 됨'; chartError.value = true }
  }
  finally {
    if (mounted) { loading.value = false; pollTimer = setTimeout(poll, 2000) }
  }
}
onMounted(() => {
  mounted = true
  timer = setInterval(() => { now.value = Date.now() }, 1000)
  poll()
})
onUnmounted(() => { mounted = false; clearInterval(timer); clearTimeout(pollTimer) })
</script>
<template>
  <div v-loading="loading" class="page-stack dashboard-page">
    <div class="page-intro"><div><h2>통신 운영 현황</h2></div><RouterLink to="/events" class="el-button el-button--primary">장애 이력 보기</RouterLink></div>
    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" />
    <template v-if="dashboardLoaded">
      <section class="live-hero" aria-label="RPI-01 실시간 상태">
        <div :class="['panel', 'live-panel', `live-${live.tone}`]">
          <div class="live-top"><span class="live-dot" aria-hidden="true"></span><div><span class="live-eyebrow">RPI-01 · {{ device?.name ?? '장치' }}</span><h3>{{ live.title }}</h3><p>{{ live.note }}</p></div><RouterLink class="text-link" to="/devices">장치 상세 →</RouterLink></div>
          <div class="live-counter"><span class="live-label">마지막 수신 후</span><strong>{{ device?.lastReceivedAt ? formatElapsed(device.lastReceivedAt, now) : '—' }}</strong></div>
          <div class="live-gauge" role="meter" :aria-valuenow="Math.round(elapsedSeconds ?? 0)" aria-valuemin="0" aria-valuemax="10" aria-label="장애 판정까지 경과 시간"><span :class="`gauge-${gaugeTone}`" :style="{ width: `${gaugePercent}%` }"></span><i style="left: 20%"></i><em>2초 주기</em><em class="end">10초 → 장애 판정</em></div>
          <div class="live-meta"><span>마지막 수신 <b>{{ formatTime(device?.lastReceivedAt) }}</b></span><span v-if="device?.cpuTempC != null">CPU 온도 <b>{{ device.cpuTempC.toFixed(1) }}°C</b></span></div>
        </div>
        <div class="kpi-stack">
          <RouterLink to="/events" :class="['panel', 'kpi', activeFaults > 0 ? 'kpi-bad' : 'kpi-ok']"><span>진행 중 장애</span><strong>{{ activeFaults }}<small>건</small></strong><em v-if="activeFaults > 0">통신 미복구</em></RouterLink>
          <RouterLink to="/events" :class="['panel', 'kpi', dashboard.unresolvedFaults > 0 ? 'kpi-warn' : 'kpi-ok']"><span>점검 기록 필요</span><strong>{{ dashboard.unresolvedFaults }}<small>건</small></strong></RouterLink>
          <RouterLink to="/events" class="panel kpi"><span>누적 장애</span><strong>{{ dashboard.faults }}<small>건</small></strong><em>중단 {{ dashboard.faultsByType?.CONNECTION_TIMEOUT ?? 0 }} · 지연 {{ dashboard.faultsByType?.RESPONSE_DELAY ?? 0 }} · 형식 {{ dashboard.faultsByType?.INVALID_MESSAGE ?? 0 }}</em></RouterLink>
        </div>
      </section>
      <div class="dashboard-grid">
        <section class="panel"><div class="section-head"><div><h3>최근 장애</h3></div><RouterLink class="text-link" to="/events">전체 보기 →</RouterLink></div><div v-if="events.length" class="compact-list"><RouterLink v-for="event in events.slice(0, 5)" :key="event.id" :to="`/events/${event.id}`" class="compact-row"><div><strong><span :class="['type-dot', `type-${event.type}`]" aria-hidden="true"></span>{{ eventTypes[event.type] }}</strong><small>#{{ event.id }} · {{ formatTime(event.occurredAt) }}</small></div><span class="badge-pair"><StatusBadge :kind="event.recoveredAt ? 'success' : 'danger'" :label="event.recoveredAt ? '통신 정상화' : '통신 끊김'" /><StatusBadge :kind="event.status === 'resolved' ? 'success' : 'warning'" :label="event.status === 'resolved' ? '점검 기록 완료' : '점검 기록 필요'" /></span></RouterLink></div><el-empty v-else :image-size="60" description="장애 이력 없음" /></section>
        <section class="panel"><div class="section-head"><div><h3>통신 이벤트 추이</h3><p>{{ dataMode === 'mock' ? '실습용 집계' : '최근 15분' }}</p></div><span :class="['section-meta', chartError ? 'is-error' : '']">{{ chartError ? '갱신 실패' : '2초마다 갱신' }}</span></div><EventChart :points="points" /></section>
      </div>
      <section class="panel"><div class="section-head"><div><h3>최근 조치 기록</h3></div><RouterLink class="text-link" to="/knowledge">전체 기록 →</RouterLink></div><div v-if="actions.length" class="action-grid"><RouterLink v-for="action in actions.slice(0, 4)" :key="action.id ?? `${action.eventId}-${action.time}`" :to="`/events/${action.eventId}`" class="action-row"><div class="action-symbol">✓</div><div><strong>{{ action.action }}</strong><small>{{ action.type ? eventTypes[action.type] + ' · ' : '' }}#{{ action.eventId }} · {{ formatTime(action.time) }}</small></div></RouterLink></div><el-empty v-else :image-size="56" description="저장된 점검 기록 없음" /></section>
    </template>
  </div>
</template>
