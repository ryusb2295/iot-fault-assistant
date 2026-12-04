<script setup>
import { ref, onMounted, onUnmounted } from 'vue'
import { dataMode, monitoringState, connectionState, getDashboard, getDevice, getEvents, getRecentActions, getChartPoints } from '../services/api'
import { eventTypes } from '../data/mockData'
import { formatTime, formatElapsed } from '../utils/format'
import { computed } from 'vue'
import StatusBadge from '../components/StatusBadge.vue'
import EventChart from '../components/EventChart.vue'
import { Cpu, Connection, Platform, Monitor, WarningFilled, EditPen, Histogram } from '@element-plus/icons-vue'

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
  if (status === 'normal') return { tone: 'ok', title: '정상', note: '설비 상태가 잘 들어오고 있어요' }
  if (status === 'fault') return { tone: 'bad', title: '통신 끊김', note: '설비 상태를 지금 확인할 수 없어요' }
  const monitor = monitoringState.value
  if (monitor && monitor.worker === 'running' && monitor.broker === 'connected') {
    return { tone: 'unknown', title: '설비 신호 기다리는 중', note: '잠시 뒤 다시 확인하세요' }
  }
  return { tone: 'unknown', title: '상태 확인 불가', note: '시스템 담당자에게 알려주세요' }
})
const gaugeTone = computed(() => live.value.tone === 'bad' ? 'bad' : gaugePercent.value >= 50 ? 'warn' : 'ok')
const activeFaults = computed(() => dashboard.value.unrecoveredFaults ?? 0)
// 연결 경로: 어느 구간에서 끊겼는지 색으로 보여줌
const pathNodes = computed(() => {
  const m = monitoringState.value
  const tone = (ok, bad) => ok ? 'ok' : bad ? 'bad' : 'unknown'
  const status = device.value?.status
  return [
    { label: '설비', sub: '현장 장치', icon: Cpu, tone: tone(status === 'normal', status === 'fault') },
    { label: '신호 전달', sub: '중계기', icon: Connection, tone: tone(m?.broker === 'connected', m && m.broker !== 'connected') },
    { label: '장애 판정', sub: '자동 감시', icon: Platform, tone: tone(m?.worker === 'running', m && m.worker !== 'running') },
    { label: '이 화면', sub: '작업자', icon: Monitor, tone: connectionState.value === 'error' ? 'bad' : 'ok' },
  ]
})
const pathMessage = computed(() => {
  const broken = pathNodes.value.find((node) => node.tone === 'bad')
  return broken ? `${broken.label} 구간에서 끊겼어요` : pathNodes.value.every((node) => node.tone === 'ok') ? '모든 구간 연결됨' : '확인 중'
})
// 연결 막대: 최근 24시간(감시 시작이 더 최근이면 그때부터). 장애 구간은 빨강(통신 끊김)·주황(기타)
const DAY_MS = 24 * 3600 * 1000
const timeline = computed(() => {
  const end = now.value
  const first = device.value?.firstReceivedAt ? new Date(device.value.firstReceivedAt).getTime() : end - DAY_MS
  const start = Math.max(end - DAY_MS, Math.min(first, end - 60000))
  const span = end - start
  let gapMs = 0
  let count = 0
  const segments = []
  for (const event of events.value) {
    const from = Math.max(start, new Date(event.occurredAt).getTime())
    const to = Math.min(end, event.recoveredAt ? new Date(event.recoveredAt).getTime() : end)
    if (!(to > from)) continue
    count += 1
    if (event.type === 'message_timeout') gapMs += to - from
    segments.push({ id: event.id, tone: event.type === 'message_timeout' ? 'bad' : 'warn',
      left: (from - start) / span * 100, width: Math.max(0.35, (to - from) / span * 100),
      title: `${eventTypes[event.type]} · ${formatTime(event.occurredAt)}` })
  }
  const clock = { hour: '2-digit', minute: '2-digit', hour12: false, ...(span < 3600000 ? { second: '2-digit' } : {}) }
  const ticks = [0, 1, 2, 3, 4].map((i) => i === 4 ? '지금' : new Date(start + span * i / 4).toLocaleTimeString('ko-KR', clock))
  const minutes = Math.floor(gapMs / 60000)
  const seconds = Math.round(gapMs % 60000 / 1000)
  const label = span >= DAY_MS - 1000 ? '최근 24시간' : `감시 시작 후 ${span >= 3600000 ? `${Math.floor(span / 3600000)}시간` : `${Math.max(1, Math.round(span / 60000))}분`}`
  return { segments, count, ticks, label, gap: count ? (minutes ? `${minutes}분 ${seconds}초` : `${seconds}초`) : '없음' }
})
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
      error.value = '화면을 새로 불러오지 못했어요. 시스템 담당자에게 알려주세요'
    }
    if (chartPoints.status === 'fulfilled') {
      points.value = chartPoints.value
      chartUpdatedAt.value = Date.now()
      chartError.value = false
    } else chartError.value = true
    if (recentActions.status === 'fulfilled') actions.value = recentActions.value
  } catch {
    if (mounted) { error.value = '화면을 새로 불러오지 못했어요. 시스템 담당자에게 알려주세요'; chartError.value = true }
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
    <div class="page-intro"><div><h2>설비 상태</h2></div><RouterLink to="/events" class="el-button el-button--primary">장애 이력 보기</RouterLink></div>
    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" />
    <template v-if="dashboardLoaded">
      <section class="live-hero" aria-label="RPI-01 실시간 상태">
        <div :class="['panel', 'live-panel', `live-${live.tone}`]">
          <div class="live-top"><span class="live-dot" aria-hidden="true"></span><div><span class="live-eyebrow">RPI-01 · {{ device?.name ?? '장치' }}</span><h3>{{ live.title }}</h3><p>{{ live.note }}</p></div><RouterLink class="text-link" to="/devices">장치 상세 →</RouterLink></div>
          <div class="live-counter"><span class="live-label">마지막 신호 후</span><strong>{{ device?.lastReceivedAt ? formatElapsed(device.lastReceivedAt, now) : '—' }}</strong></div>
          <div class="live-gauge" role="meter" :aria-valuenow="Math.round(elapsedSeconds ?? 0)" aria-valuemin="0" aria-valuemax="10" aria-label="장애 판정까지 경과 시간"><span :class="`gauge-${gaugeTone}`" :style="{ width: `${gaugePercent}%` }"></span><em class="end">10초 넘으면 장애</em></div>
          <div class="live-meta"><span>마지막 신호 <b>{{ formatTime(device?.lastReceivedAt) }}</b></span><span v-if="device?.cpuTempC != null">CPU 온도 <b>{{ device.cpuTempC.toFixed(1) }}°C</b></span></div>
        </div>
        <div class="kpi-stack">
          <RouterLink to="/events" :class="['panel', 'kpi', activeFaults > 0 ? 'kpi-bad' : 'kpi-ok']"><span class="kpi-icon"><el-icon><WarningFilled /></el-icon></span><span>진행 중 장애</span><strong>{{ activeFaults }}<small>건</small></strong><em v-if="activeFaults > 0">아직 연결 안 됨</em></RouterLink>
          <RouterLink to="/events" :class="['panel', 'kpi', dashboard.unresolvedFaults > 0 ? 'kpi-warn' : 'kpi-ok']"><span class="kpi-icon"><el-icon><EditPen /></el-icon></span><span>점검 기록 필요</span><strong>{{ dashboard.unresolvedFaults }}<small>건</small></strong></RouterLink>
          <RouterLink to="/events" class="panel kpi"><span class="kpi-icon"><el-icon><Histogram /></el-icon></span><span>지금까지 장애</span><strong>{{ dashboard.faults }}<small>건</small></strong></RouterLink>
        </div>
      </section>
      <section class="panel link-panel" aria-label="연결 경로와 최근 24시간 기록">
        <div class="section-head"><div><h3>연결 경로</h3></div><span :class="['path-message', pathNodes.some((node) => node.tone === 'bad') ? 'is-bad' : '']">{{ pathMessage }}</span></div>
        <ol class="link-path">
          <template v-for="(node, index) in pathNodes" :key="node.label">
            <li :class="['link-node', `node-${node.tone}`]"><span class="link-icon"><el-icon><component :is="node.icon" /></el-icon></span><div><strong>{{ node.label }}</strong><small>{{ node.sub }}</small></div></li>
            <li v-if="index < pathNodes.length - 1" :class="['link-line', node.tone === 'bad' || pathNodes[index + 1].tone === 'bad' ? 'line-bad' : node.tone === 'ok' && pathNodes[index + 1].tone === 'ok' ? 'line-ok' : '']" aria-hidden="true"></li>
          </template>
        </ol>
        <div class="day-bar-head"><h3>{{ timeline.label }}</h3><span>끊긴 시간 <b>{{ timeline.gap }}</b> · 장애 <b>{{ timeline.count }}</b>회</span></div>
        <div class="day-bar" role="img" :aria-label="`${timeline.label} 동안 장애 ${timeline.count}회, 끊긴 시간 ${timeline.gap}`"><span v-for="seg in timeline.segments" :key="seg.id" :class="`seg-${seg.tone}`" :style="{ left: `${seg.left}%`, width: `${seg.width}%` }" :title="seg.title"></span></div>
        <div class="day-ticks"><span v-for="tick in timeline.ticks" :key="tick">{{ tick }}</span></div>
        <div class="day-legend"><span><i class="lg-ok"></i>연결됨</span><span><i class="lg-bad"></i>통신 끊김</span><span><i class="lg-warn"></i>응답 지연·형식 오류</span></div>
      </section>
      <div class="dashboard-grid">
        <section class="panel"><div class="section-head"><div><h3>최근 장애</h3></div><RouterLink class="text-link" to="/events">전체 보기 →</RouterLink></div><div v-if="events.length" class="compact-list"><RouterLink v-for="event in events.slice(0, 5)" :key="event.id" :to="`/events/${event.id}`" class="compact-row"><div><strong><span :class="['type-dot', `type-${event.type}`]" aria-hidden="true"></span>{{ eventTypes[event.type] }}</strong><small>#{{ event.id }} · {{ formatTime(event.occurredAt) }}</small></div><span class="badge-pair"><StatusBadge :kind="event.recoveredAt ? 'success' : 'danger'" :label="event.recoveredAt ? '통신 정상화' : '통신 끊김'" /><StatusBadge :kind="event.status === 'resolved' ? 'success' : 'warning'" :label="event.status === 'resolved' ? '점검 기록 완료' : '점검 기록 필요'" /></span></RouterLink></div><el-empty v-else :image-size="60" description="장애 이력 없음" /></section>
        <section class="panel"><div class="section-head"><div><h3>최근 신호 기록</h3><p>{{ dataMode === 'mock' ? '실습용 집계' : '최근 15분' }}</p></div><span :class="['section-meta', chartError ? 'is-error' : '']">{{ chartError ? '갱신 실패' : '' }}</span></div><EventChart :points="points" /></section>
      </div>
      <section class="panel"><div class="section-head"><div><h3>최근 조치 기록</h3></div><RouterLink class="text-link" to="/knowledge">전체 기록 →</RouterLink></div><div v-if="actions.length" class="action-grid"><RouterLink v-for="action in actions.slice(0, 4)" :key="action.id ?? `${action.eventId}-${action.time}`" :to="`/events/${action.eventId}`" class="action-row"><div class="action-symbol">✓</div><div><strong>{{ action.action }}</strong><small>{{ action.type ? eventTypes[action.type] + ' · ' : '' }}#{{ action.eventId }} · {{ formatTime(action.time) }}</small></div></RouterLink></div><el-empty v-else :image-size="56" description="저장된 점검 기록 없음" /></section>
    </template>
  </div>
</template>
