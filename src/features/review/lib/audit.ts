import type { Track } from '../../../shared/race';
import type { AuditResult, ConflictInterval, GateVerdict, Observation } from '../model/types';
import { avoidTime, chainTime, discLeg } from './feasibility';
import { gateSegment } from '../../timing/lib/gates';

/** 要求过门的顺序：1..n-1，最后回到 0 号门（终点）。 */
export function gateOrder(track:Track):number[] {
 return [...Array(track.marks.length).keys()].slice(1).concat(0);
}

const ms=(v:number)=>Math.round(v)+'ms';
const EPS=1e-9;

/**
 * 复核一组观测：在保留实际相对先后（真值时间严格递增）的前提下，
 * 枚举所有与观测兼容的动线假设（经门回场 / 旁路绕行 / 缺帧区间内的多门链）。
 * 假设 = 满足各观测容许范围与限速物理的完整动线；一道门被某假设"完成"，
 * 当且仅当该动线按序压过 1..g 各门线段（与计时的顺序指针一致）。
 * 对每道检查点给出 确证（所有兼容假设都完成）/ 待确认（无法证明）/ 证伪（无兼容假设能完成）。
 * 绝不单选拟合误差最小的轨迹——那会把其中一种兼容假设伪造成确证。
 */
export function audit(track:Track,observations:Observation[]):AuditResult {
 const order=gateOrder(track),n=order.length,m=observations.length;
 const notes:string[]=[];
 const gaps=observations.filter(o=>o.gapAfter).length;
 notes.push(`共 ${m} 个观测，缺帧 ${gaps} 处；复核保留全部兼容假设，不单选拟合误差最小的轨迹`);
 if(m<2)return {status:'data-conflict',observations,orderConflicts:[],notes:[...notes,'有效观测不足两个，无法复核'],verdicts:[],conflicts:[]};

 // 区间可用窗口：真值时间 τ_i ∈ [t_i±δ_i] 且严格递增（保留实际相对先后）
 const dtMax:number[]=[],orderConflicts:number[]=[];
 for(let i=0;i<m-1;i++) {
  const d=(observations[i+1].time+observations[i+1].timeVar)-(observations[i].time-observations[i].timeVar);
  dtMax.push(d);
  if(d<=0)orderConflicts.push(i);
 }
 if(orderConflicts.length) {
  for(const i of orderConflicts)
   notes.push(`区间 #${i}：观测 ${i} 与 ${i+1} 的容许范围无法取到严格递增的真值时间，相对先后不成立`);
  return {status:'data-conflict',observations,orderConflicts,notes,verdicts:[],conflicts:[]};
 }

 // 物理可达性：任何假设至少要能在窗口内直连相邻观测
 const direct:number[]=[],broken:number[]=[];
 for(let i=0;i<m-1;i++) {
  direct.push(discLeg(track,observations[i],observations[i].radius,observations[i+1],observations[i+1].radius));
  if(direct[i]>dtMax[i]+EPS)broken.push(i);
 }
 if(broken.length) {
  for(const i of broken)
   notes.push(`区间 #${i}：相邻观测间最快动线 ${ms(direct[i])} 超出可用窗口 ${ms(dtMax[i])}，观测与限速物理矛盾`);
  return {status:'data-conflict',observations,orderConflicts:broken,notes,verdicts:[],conflicts:[]};
 }

 const disc=(i:number)=>({p:observations[i],r:observations[i].radius});
 const chainMemo=new Map<string,number>(),idleMemo=new Map<string,number>();
 // 本区间依次过门 order[k..k2-1] 的链式动线最短时间
 const chain=(i:number,k:number,k2:number)=>{
  const key=i+':'+k+':'+k2;
  let v=chainMemo.get(key);
  if(v===undefined){v=chainTime(track,disc(i),order.slice(k,k2),disc(i+1));chainMemo.set(key,v);}
  return v;
 };
 // 本区间不压下一道必过门 order[k] 的最短动线（旁路候选）；k===n 时无门可绕，直连即可
 const idle=(i:number,k:number)=>{
  const key=i+':'+k;
  let v=idleMemo.get(key);
  if(v===undefined){v=k>=n?direct[i]:avoidTime(track,observations[i],observations[i].radius,observations[i+1],observations[i+1].radius,order[k]);idleMemo.set(key,v);}
  return v;
 };
 const feasChain=(i:number,k:number,k2:number)=>chain(i,k,k2)<=dtMax[i]+EPS;
 const feasIdle=(i:number,k:number)=>idle(i,k)<=dtMax[i]+EPS;

 // 全假设空间上的前向/后向可达：状态 (i,k) = 位于观测 i、已在序完成前 k 道门。
 // 转移：本区间不压下一道门（绕行动线，前缀不变）/ 本区间依次过门 k..k2-1（链式动线）。
 function basePaths() {
  const fwd=Array.from({length:m},()=>new Array<boolean>(n+1).fill(false));
  const bwd=Array.from({length:m},()=>new Array<boolean>(n+1).fill(false));
  fwd[0][0]=true;
  for(let i=0;i<m;i++)for(let k=0;k<=n;k++) {
   if(!fwd[i][k])continue;
   if(i===m-1)continue;
   if(feasIdle(i,k))fwd[i+1][k]=true;
   for(let k2=k+1;k2<=n;k2++)if(feasChain(i,k,k2))fwd[i+1][k2]=true;
  }
  for(let k=0;k<=n;k++)bwd[m-1][k]=true;
  for(let i=m-2;i>=0;i--)for(let k=n;k>=0;k--) {
   if(feasIdle(i,k)&&bwd[i+1][k])bwd[i][k]=true;
   for(let k2=k+1;k2<=n;k2++)if(feasChain(i,k,k2)&&bwd[i+1][k2])bwd[i][k]=true;
  }
  let ok=false;
  for(let k=0;k<=n;k++)ok=ok||fwd[m-1][k];
  return {fwd,bwd,ok};
 }

 // 针对某门的侧面工具：观测圆盘相对门线（过门点、沿赛道方向）的侧面。
 // 圆盘骑线时车可能在线的任一侧，但相邻区间共享同一观测，侧面选择必须全局一致——
 // 否则"绕行"会把压线藏进区间边界，伪造出并不存在的避开动线。
 function sideTools(gate:number) {
  const seg=gateSegment(track,gate);
  const sigma=(o:Observation)=>(o.x-seg.gate.x)*seg.direction.x+(o.y-seg.gate.y)*seg.direction.y;
  const sides=observations.map(o=>{
   const sg=sigma(o);
   return [sg-o.radius<=0,sg+o.radius>=0]; // [可在线前, 可在线后]
  });
  const clip=(i:number)=>{ // 骑线圆盘锚定到线上投影点（半径 0，保守取半盘内最有利位置）
   const o=observations[i],sg=sigma(o);
   if(!(sg-o.radius<=0&&sg+o.radius>=0))return {p:o,r:o.radius};
   return {p:{x:o.x-seg.direction.x*sg,y:o.y-seg.direction.y*sg},r:0};
  };
  const memo=new Map<string,number>();
  const clipped=(i:number,s:number,s2:number)=>{
   const key=i+':'+s+':'+s2;
   let v=memo.get(key);
   if(v===undefined){
    if(s===s2) {
     // 同侧：整盘绕行 与 贴线滑行（骑线观测可沿线投影点滑过，取更有利者）
     const A=clip(i),B=clip(i+1);
     v=Math.min(
      avoidTime(track,observations[i],observations[i].radius,observations[i+1],observations[i+1].radius,gate),
      discLeg(track,A.p,A.r,B.p,B.r));
    } else { // 跨侧面：必须从门柱外侧绕过门线，用裁剪后的半盘起终点
     const A=clip(i),B=clip(i+1);
     v=avoidTime(track,A.p,A.r,B.p,B.r,gate);
    }
    memo.set(key,v);
   }
   return v;
  };
  return {sides,clipped};
 }

 // 是否存在"未完成第 kg 道门"的兼容动线：在序前缀到不了 kg+1（绕行/跳过该门）。
 // 状态 (i,k,s)：观测 i、在序过门前缀 k、车在 order[k] 门线的 s 侧。
 // 前缀为 k 时下一道必过门是 order[k]，"不过门"必须避开 order[k] 的门线；
 // 压过更靠后的门线属于无序压线，不计完成，允许。
 function avoidingExists(kg:number) {
  const tools=Array.from({length:kg+1},(_,k)=>sideTools(order[k]));
  const fwd=Array.from({length:m},()=>Array.from({length:kg+1},()=>[false,false]));
  for(const s of [0,1])if(tools[0].sides[0][s])fwd[0][0][s]=true;
  for(let i=0;i<m-1;i++)for(let k=0;k<=kg;k++)for(const s of [0,1]) {
   if(!fwd[i][k][s])continue;
   const {sides,clipped}=tools[k];
   for(const s2 of [0,1]) {
    if(!sides[i+1][s2])continue;
    if(clipped(i,s,s2)<=dtMax[i]+EPS)fwd[i+1][k][s2]=true; // 本区间不过 order[k]（侧面一致的绕行动线）
   }
   for(let k2=k+1;k2<=kg;k2++)if(feasChain(i,k,k2))
    for(const s2 of [0,1])if(tools[k2].sides[i+1][s2])fwd[i+1][k2][s2]=true; // 过门链，侧面按新门线重置
  }
  return fwd[m-1].some(st=>st[0]||st[1]);
 }

 // 是否存在"完成了第 kg 道门"的兼容动线：在序压过 order[0..kg] 各门
 function crossingExists(kg:number) {
  const fwd=Array.from({length:m},()=>new Array<boolean>(kg+2).fill(false));
  fwd[0][0]=true;
  for(let i=0;i<m-1;i++)for(let k=0;k<=kg+1;k++) {
   if(!fwd[i][k])continue;
   if(direct[i]<=dtMax[i]+EPS)fwd[i+1][k]=true; // 拖延区间不约束动线
   for(let k2=k+1;k2<=kg+1;k2++)if(feasChain(i,k,k2))fwd[i+1][k2]=true;
  }
  return fwd[m-1][kg+1];
 }

 const base=basePaths();
 if(!base.ok)
  return {status:'data-conflict',observations,orderConflicts:[],notes:[...notes,'观测组合无可行动线：无法拼出任何兼容的完整假设'],verdicts:[],conflicts:[]};

 // 先算全部门的状态，再生成证据（级联说明需要引用前序门的状态）
 const states=order.map((_,kg)=>{
  const crossing=crossingExists(kg);
  const avoiding=avoidingExists(kg);
  return {crossing,avoiding,state:(!avoiding?'confirmed':!crossing?'missed':'pending') as GateVerdict['state']};
 });

 const verdicts:GateVerdict[]=order.map((gate,kg)=>{
  const label=gate===0?'终点（门 0）':`门 ${gate}`;
  const {state}=states[kg];
  const crossIntervals:number[]=[];
  for(let i=0;i<m-1;i++)
   for(let k=0;k<=kg;k++) {
    let hit=false;
    for(let k2=kg+1;k2<=n;k2++)
     if(base.fwd[i][k]&&feasChain(i,k,k2)&&base.bwd[i+1][k2]){crossIntervals.push(i);hit=true;break;}
    if(hit)break;
   }
  const evidence:string[]=[`第 ${kg+1} 道检查点（${label}）：完赛要求按序通过此门`];
  if(state==='confirmed') {
   evidence.push('所有与观测兼容的动线均按序压过此门；绕行此门的假设不可行');
   for(const i of crossIntervals.slice(0,3))
    evidence.push(`区间 #${i}（${ms(observations[i].time)}–${ms(observations[i+1].time)}）：过门动线可行 ≤ 窗口 ${ms(dtMax[i])}`);
   const slack=Math.min(...Array.from({length:m-1},(_,i)=>avoidTime(track,observations[i],observations[i].radius,observations[i+1],observations[i+1].radius,gate)-dtMax[i]));
   evidence.push(slack>0
    ?`绕行此门的最快动线在各区间均超出可用窗口（最少也差 ${ms(slack)}），绕行被物理排除`
    :'绕行组合与观测的相对先后约束冲突，无法拼成完整动线');
  } else if(state==='pending') {
   evidence.push('观测同时兼容"经门回场"与"旁路绕过"两种动线，无法证明完成');
   const blocker=states.findIndex((s,j)=>j<kg&&s.state!=='confirmed');
   if(blocker>=0)evidence.push(`前序门 ${order[blocker]} 尚未确证，按顺序规则此门的完成同样无法证明（级联）`);
   let shown=0;
   for(let i=0;i<m-1&&shown<2;i++) {
    const via=chain(i,kg,kg+1),around=idle(i,kg);
    if(via<=dtMax[i]+EPS&&around<=dtMax[i]+EPS) {
     evidence.push(`区间 #${i}：经门回场 ${ms(via)}、旁路绕行 ${ms(around)}，均 ≤ 可用窗口 ${ms(dtMax[i])}`);
     shown++;
    }
   }
   evidence.push('按规定保留全部兼容假设；单选拟合误差最小的轨迹会伪造确证，故记待确认');
  } else {
   evidence.push('没有任何兼容假设能按序压过此门，证伪');
   let best=Infinity,bestI=0;
   for(let i=0;i<m-1;i++){const v=chain(i,kg,kg+1)-dtMax[i];if(v<best){best=v;bestI=i;}}
   evidence.push(`过门最近动线仍超出窗口 ${ms(best)}（区间 #${bestI}，窗口 ${ms(dtMax[bestI])}）`);
  }
  return {gate,order:kg,state,crossIntervals,evidence};
 });

 // 采样存在冲突的区间：对每道待确认的门，找出既能在序过门、又能侧面一致地绕行的观测区间
 const byInterval=new Map<number,ConflictInterval>();
 for(const v of verdicts) {
  if(v.state!=='pending')continue;
  const kg=v.order,{sides,clipped}=sideTools(v.gate);
  for(const i of v.crossIntervals) {
   let avoidable=false;
   for(const s of [0,1])for(const s2 of [0,1])
    if(sides[i][s]&&sides[i+1][s2]&&clipped(i,s,s2)<=dtMax[i]+EPS)avoidable=true;
   if(!avoidable)continue;
   let c=byInterval.get(i);
   if(!c) {
    c={index:i,start:observations[i].time,end:observations[i+1].time,
     a:{x:observations[i].x,y:observations[i].y},b:{x:observations[i+1].x,y:observations[i+1].y},
     gates:[],gap:observations[i].gapAfter,
     evidence:[`观测 ${i} 与 ${i+1} 之间（${ms(observations[i].time)}–${ms(observations[i+1].time)}${observations[i].gapAfter?'，缺帧':''}）：兼容假设的动线在此分歧`]};
    byInterval.set(i,c);
   }
   c.gates.push(v.gate);
   c.evidence.push(`门 ${v.gate}：经门回场 ${ms(chain(i,kg,kg+1))}、旁路绕行 ${ms(idle(i,kg))}、可用窗口 ≤ ${ms(dtMax[i])}，采样不足以区分`);
  }
 }
 const conflicts=[...byInterval.values()].sort((a,b)=>a.index-b.index);

 return {status:'ok',observations,orderConflicts:[],notes,verdicts,conflicts};
}
