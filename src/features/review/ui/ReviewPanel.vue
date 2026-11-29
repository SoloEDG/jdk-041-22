<script setup lang="ts">
import { computed, onUnmounted, ref, shallowRef } from 'vue';
import { CircleCheck, CircleHelp, CircleX, Frame, Pause, Play, RotateCcw, Shrink, X } from 'lucide-vue-next';
import type { Run, Track } from '../../../shared/race';
import { Circuit } from '../../track';
import { ghostAt } from '../../ghost';
import { spawn } from '../../track/model/routes';
import { formatTime } from '../../timing/model/clock';
import { audit } from '../lib/audit';
import { diffVerdicts, stateName } from '../lib/revise';
import { fillLargestGap, parseTrajectory, shrinkObservations, toObservations } from '../model/observe';
import { appendPenalty, penaltyHistory, PENALTY_PER_GATE } from '../model/penalties';
import type { AuditResult, GateState, Observation, PenaltyVersion } from '../model/types';

const props = defineProps<{ track: Track; best: Run | null; lastRun: Run | null }>();
defineEmits<{ close: [] }>();

const source = ref<'best' | 'last' | 'paste'>(props.best ? 'best' : props.lastRun ? 'last' : 'paste');
const pasteText = ref(''), error = ref('');
const run = shallowRef<Run | null>(null);
const baseObs = shallowRef<Observation[]>([]);
const obs = shallowRef<Observation[]>([]);
const result = shallowRef<AuditResult | null>(null);
const versions = shallowRef<PenaltyVersion[]>([]);
const revisionNote = ref('');
const replayT = ref(0), playing = ref(false);
let timer = 0;

const gapsCount = computed(() => obs.value.filter(o => o.gapAfter).length);
const recoveredCount = computed(() => obs.value.filter(o => o.recovered).length);
const conflicts = computed(() => result.value?.conflicts ?? []);
const activeConflict = computed(() => conflicts.value.find(c => replayT.value >= c.start && replayT.value <= c.end) ?? null);
const hazards = computed(() => activeConflict.value ? [{ a: activeConflict.value.a, b: activeConflict.value.b }] : []);
const disputeGate = computed(() => activeConflict.value?.gates[0] ?? -1);
const replayCar = computed(() => run.value ? ghostAt(run.value, replayT.value) ?? spawn(props.track) : spawn(props.track));
const gateLabel = (gate: number) => gate === 0 ? '终点（门 0）' : '门 ' + gate;
const stateIcon = (s: GateState) => s === 'confirmed' ? CircleCheck : s === 'pending' ? CircleHelp : CircleX;

function startReview() {
 error.value = '';
 let r: Run | null = null, o: Observation[] = [];
 if (source.value === 'paste') {
  try { const parsed = parseTrajectory(pasteText.value); r = parsed.run; o = parsed.observations; }
  catch (e) { error.value = (e as Error).message; return; }
 } else {
  r = source.value === 'best' ? props.best : props.lastRun;
  if (!r) { error.value = '没有可复核的成绩'; return; }
  o = toObservations(r);
 }
 if (o.length < 2) { error.value = '有效观测不足两个'; return; }
 pause();
 run.value = r; baseObs.value = o; obs.value = o;
 versions.value = penaltyHistory(props.track.id);
 replayT.value = 0;
 runAudit();
}

function runAudit() {
 const audited = audit(props.track, obs.value);
 result.value = audited;
 if (audited.status !== 'ok') { revisionNote.value = ''; return; }
 const latest = versions.value.at(-1) ?? null;
 const { changed, note } = diffVerdicts(latest, audited.verdicts);
 revisionNote.value = note;
 if (changed) { // 判定变化才追加新版本；旧版本保留为历史
  const unproven = audited.verdicts.filter(v => v.state !== 'confirmed').length;
  const penaltyMs = unproven * PENALTY_PER_GATE;
  versions.value = appendPenalty(props.track.id, {
   runTime: run.value!.time, penaltyMs, adjustedTime: run.value!.time + penaltyMs,
   verdicts: audited.verdicts.map(v => ({ gate: v.gate, state: v.state })), note,
  });
 }
}

function tighten() { obs.value = shrinkObservations(obs.value, .6); runAudit(); }
function fill() {
 const next = run.value && fillLargestGap(obs.value, run.value);
 if (next) { obs.value = next; runAudit(); }
}
function resetObs() { obs.value = baseObs.value; runAudit(); }

function play() {
 if (!run.value) return;
 if (playing.value) return pause();
 playing.value = true;
 timer = window.setInterval(() => {
  replayT.value += 50;
  if (replayT.value >= run.value!.time) { replayT.value = run.value!.time; pause(); }
 }, 50);
}
function pause() { playing.value = false; window.clearInterval(timer); }
onUnmounted(() => window.clearInterval(timer));
</script>

<template>
<section class="review" aria-label="计时复核" data-testid="review-panel">
 <header>
  <h2>计时复核</h2>
  <button type="button" @click="$emit('close')" aria-label="关闭"><X :size="15" /></button>
 </header>

 <div class="source">
  <label>输入轨迹
   <select v-model="source" data-testid="review-source">
    <option value="best" :disabled="!best">个人最佳</option>
    <option value="last" :disabled="!lastRun">最近完赛</option>
    <option value="paste">粘贴 JSON</option>
   </select>
  </label>
  <button type="button" @click="startReview" data-testid="review-start">开始复核</button>
 </div>
 <textarea v-if="source === 'paste'" v-model="pasteText" rows="4" spellcheck="false"
  placeholder='{"time":…,"samples":[{"x":…,"y":…,"time":…,"timeVar":…,"radius":…},…]}' data-testid="review-paste" />
 <p v-if="error" class="error" role="alert">{{ error }}</p>

 <template v-if="result">
  <p class="note" v-for="(note, i) in result.notes" :key="i">{{ note }}</p>
  <p v-if="obs.length" class="note">观测 {{ obs.length }} 个 · 缺帧 {{ gapsCount }} 处 · 补回 {{ recoveredCount }} 帧
   · 时间容差 ±{{ Math.round(obs[0].timeVar) }}ms · 位置半径 {{ obs[0].radius.toFixed(1) }}</p>

  <div v-if="result.status === 'ok'" class="verdicts" data-testid="review-verdicts">
   <details v-for="v in result.verdicts" :key="v.gate" class="verdict" :class="v.state">
    <summary>
     <component :is="stateIcon(v.state)" :size="15" />
     <b>{{ gateLabel(v.gate) }}</b><span>{{ stateName[v.state] }}</span>
    </summary>
    <ul><li v-for="(line, i) in v.evidence" :key="i">{{ line }}</li></ul>
   </details>
  </div>

  <div v-if="result.status === 'ok' && run" class="replay">
   <Circuit :track="track" :car="replayCar" :ghost="null" :next="disputeGate" :hazards="hazards" />
   <div class="scrub">
    <button type="button" @click="play" :aria-label="playing ? '暂停' : '回放'">
     <Pause v-if="playing" :size="15" /><Play v-else :size="15" />
    </button>
    <div class="timeline" data-testid="conflict-timeline">
     <input type="range" :max="run.time" step="10" v-model.number="replayT" aria-label="回放进度" />
     <span v-for="c in conflicts" :key="c.index" class="conflict" :class="{ gap: c.gap }"
      :style="{ left: c.start / run.time * 100 + '%', width: Math.max(.8, (c.end - c.start) / run.time * 100) + '%' }"
      :title="'冲突区间 #' + c.index" @click="replayT = c.start" />
    </div>
    <b>{{ formatTime(replayT) }}</b>
   </div>
   <div v-if="activeConflict" class="evidence" data-testid="conflict-evidence">
    <b>冲突区间 #{{ activeConflict.index }}{{ activeConflict.gap ? '（缺帧）' : '' }}</b>
    <ul><li v-for="(line, i) in activeConflict.evidence" :key="i">{{ line }}</li></ul>
   </div>
   <p v-else-if="conflicts.length" class="note">时间轴上的红色区间为采样冲突段，点击可跳转查看证据。</p>
   <p v-else class="note">无采样冲突区间：所有兼容假设的过门动线一致。</p>
  </div>

  <div v-if="result.status === 'ok'" class="controls">
   <button type="button" @click="tighten" data-testid="review-tighten"><Shrink :size="15" />收紧容差</button>
   <button type="button" @click="fill" data-testid="review-fill"><Frame :size="15" />补回最大缺帧</button>
   <button type="button" @click="resetObs"><RotateCcw :size="15" />重置观测</button>
   <span v-if="revisionNote" class="note" data-testid="revision-note">{{ revisionNote }}</span>
  </div>

  <table v-if="versions.length" class="penalties" data-testid="penalty-history">
   <caption>罚时版本（旧版本保留为历史，修订只追加）</caption>
   <thead><tr><th>版本</th><th>原始用时</th><th>罚时</th><th>修订后合计</th><th>说明</th></tr></thead>
   <tbody>
    <tr v-for="v in versions" :key="v.version">
     <td>v{{ v.version }}</td>
     <td>{{ formatTime(v.runTime) }}</td>
     <td>+{{ formatTime(v.penaltyMs) }}</td>
     <td>{{ formatTime(v.adjustedTime) }}</td>
     <td>{{ v.note }}</td>
    </tr>
   </tbody>
  </table>
 </template>
</section>
</template>

<style scoped>
.review { display: grid; gap: 10px; border: 1px solid #56716b; border-radius: 6px; padding: 12px; }
.review > header { display: flex; justify-content: space-between; align-items: center; padding: 0; border: 0; }
h2 { margin: 0; font-size: 16px; }
.source, .controls, .scrub { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.source label { display: flex; gap: 6px; align-items: center; font-size: 13px; }
textarea { width: 100%; background: #10201f; color: #d7e8dc; border: 1px solid #4a6a60; border-radius: 5px; font: 12px/1.5 ui-monospace, monospace; }
.error { color: #ff9d7e; margin: 0; font-size: 13px; }
.note { margin: 0; font-size: 12px; color: #a8c4b4; }
.verdicts { display: grid; gap: 6px; }
.verdict { border: 1px solid #4a6a60; border-radius: 5px; padding: 6px 8px; font-size: 13px; }
.verdict summary { display: flex; gap: 7px; align-items: center; cursor: pointer; }
.verdict summary span { margin-left: auto; }
.verdict.confirmed { border-color: #4d8f6f; } .verdict.confirmed svg { color: #7ed6a5; }
.verdict.pending { border-color: #a8854c; } .verdict.pending svg { color: #ffd098; }
.verdict.missed { border-color: #a85c4c; } .verdict.missed svg { color: #ff9d7e; }
.verdict ul, .evidence ul { margin: 6px 0 0; padding-left: 18px; color: #b9d2c2; font-size: 12px; }
.replay { display: grid; gap: 8px; }
.timeline { position: relative; flex: 1; display: flex; align-items: center; }
.timeline input { width: 100%; }
.timeline .conflict { position: absolute; top: -3px; height: 6px; background: #ff704f; border-radius: 2px; cursor: pointer; }
.timeline .conflict.gap { outline: 1px dashed #ffd098; }
.scrub b { font-variant-numeric: tabular-nums; color: #ffd098; font-size: 13px; }
.evidence { border-left: 3px solid #ff704f; padding: 4px 10px; font-size: 13px; }
.penalties { width: 100%; border-collapse: collapse; font-size: 12px; }
.penalties caption { text-align: left; color: #a8c4b4; margin-bottom: 4px; }
.penalties th, .penalties td { border-top: 1px solid #3d5a52; padding: 4px 6px; text-align: left; }
.penalties td { font-variant-numeric: tabular-nums; }
</style>
