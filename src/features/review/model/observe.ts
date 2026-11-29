import type { Run, Sample } from '../../../shared/race';
import { sampleInterval } from '../../timing/model/clock';
import type { Observation } from './types';

export const DEFAULT_RADIUS=8;
export const MIN_TIMEVAR=20;
export const MAX_OBSERVATIONS=200;

const median=(values:number[])=>{
 const sorted=[...values].sort((a,b)=>a-b);
 return sorted[Math.floor(sorted.length/2)]??sampleInterval;
};

function gapsOf(times:number[],step:number) {
 return times.slice(1).map((t,i)=>t-times[i]>2.5*step);
}

/** 把成绩采样转换为复核观测：标称时间 ± 容许偏移，检测缺帧；观测过多时按 stride 降采样。 */
export function toObservations(run:Run):Observation[] {
 const samples=run.samples;
 if(samples.length<2)return [];
 const times=samples.map(s=>s.time);
 const step=median(times.slice(1).map((t,i)=>t-times[i]).filter(d=>d>0));
 const gapAfter=gapsOf(times,step);
 const stride=Math.max(1,Math.ceil(samples.length/MAX_OBSERVATIONS));
 const timeVar=Math.max(MIN_TIMEVAR,step/2);
 const observations:Observation[]=[];
 for(let i=0;i<samples.length;i+=stride) {
  const s=samples[i],next=Math.min(samples.length-1,i+stride);
  observations.push({x:s.x,y:s.y,time:s.time,timeVar,radius:DEFAULT_RADIUS,
   gapAfter:gapAfter.slice(i,next).some(Boolean),recovered:false});
 }
 const last=samples[samples.length-1];
 if(observations[observations.length-1].time!==last.time)
  observations.push({x:last.x,y:last.y,time:last.time,timeVar,radius:DEFAULT_RADIUS,gapAfter:false,recovered:false});
 return observations;
}

/** 解析外部输入轨迹（可含缺帧与偏移）：{time,samples:[{x,y,time,timeVar?,radius?}]} 或采样数组。 */
export function parseTrajectory(text:string):{run:Run;observations:Observation[]} {
 let raw:unknown;
 try{raw=JSON.parse(text);}catch{throw new Error('JSON 解析失败');}
 const samples=(Array.isArray(raw)?raw:(raw as {samples?:unknown})?.samples) as Sample[]|undefined;
 if(!Array.isArray(samples)||samples.length<2)throw new Error('需要至少两个采样点');
 const times=samples.map(s=>Number((s as Sample).time));
 if(times.some(t=>!Number.isFinite(t)))throw new Error('采样时间必须是数字');
 const positive=times.slice(1).map((t,i)=>t-times[i]).filter(d=>d>0);
 const step=median(positive.length?positive:[sampleInterval]);
 const gapAfter=gapsOf(times,step);
 const stride=Math.max(1,Math.ceil(samples.length/MAX_OBSERVATIONS));
 const observations:Observation[]=[];
 const kept:Sample[]=[];
 for(let i=0;i<samples.length;i+=stride) {
  const s=samples[i] as Sample&{timeVar?:number;radius?:number};
  const x=Number(s.x),y=Number(s.y),time=Number(s.time);
  if(![x,y,time].every(Number.isFinite))throw new Error('采样坐标必须是数字');
  const timeVar=Number.isFinite(s.timeVar)?Math.max(0,Number(s.timeVar)):Math.max(MIN_TIMEVAR,step/2);
  const radius=Number.isFinite(s.radius)?Math.max(0,Number(s.radius)):DEFAULT_RADIUS;
  const next=Math.min(samples.length-1,i+stride);
  observations.push({x,y,time,timeVar,radius,gapAfter:gapAfter.slice(i,next).some(Boolean),recovered:false});
  kept.push({x,y,angle:0,speed:0,time});
 }
 if(observations[observations.length-1].time!==times[times.length-1]) {
  const s=samples[samples.length-1] as Sample&{timeVar?:number;radius?:number};
  const x=Number(s.x),y=Number(s.y),time=Number(s.time);
  if(![x,y,time].every(Number.isFinite))throw new Error('采样坐标必须是数字');
  observations.push({x,y,time,timeVar:Number.isFinite(s.timeVar)?Math.max(0,Number(s.timeVar)):Math.max(MIN_TIMEVAR,step/2),
   radius:Number.isFinite(s.radius)?Math.max(0,Number(s.radius)):DEFAULT_RADIUS,gapAfter:false,recovered:false});
  kept.push({x,y,angle:0,speed:0,time});
 }
 for(let i=1;i<kept.length;i++) { // 回放朝向取向下一个采样
  kept[i-1].angle=Math.atan2(kept[i].y-kept[i-1].y,kept[i].x-kept[i-1].x);
 }
 if(kept.length>1)kept[kept.length-1].angle=kept[kept.length-2].angle;
 return {run:{time:kept[kept.length-1].time,samples:kept},observations};
}

/** 新证据收紧观测范围：容许偏移与位置半径按比例缩小。 */
export function shrinkObservations(observations:Observation[],factor:number):Observation[] {
 return observations.map(o=>({...o,timeVar:Math.max(1,o.timeVar*factor),radius:Math.max(.5,o.radius*factor)}));
}

/** 补回最大缺帧区间：从原始成绩采样中找回落在区间内的一帧作为新证据。 */
export function fillLargestGap(observations:Observation[],run:Run):Observation[]|null {
 let target=-1,widest=0;
 for(let i=0;i<observations.length-1;i++) {
  const span=observations[i+1].time-observations[i].time;
  if(observations[i].gapAfter&&span>widest){widest=span;target=i;}
 }
 if(target<0)return null;
 const t0=observations[target].time,t1=observations[target+1].time;
 const inside=run.samples.filter(s=>s.time>t0&&s.time<t1);
 if(!inside.length)return null;
 const s=inside[Math.floor(inside.length/2)];
 // 按现有观测的中位间隔重新判定两个子区间是否仍缺帧
 const dts=observations.slice(1).map((o,i)=>o.time-observations[i].time).filter(d=>d>0);
 const step=median(dts);
 const next=observations.map(o=>({...o}));
 next[target]={...next[target],gapAfter:s.time-t0>2.5*step};
 next.splice(target+1,0,{x:s.x,y:s.y,time:s.time,timeVar:observations[target].timeVar,
  radius:DEFAULT_RADIUS,gapAfter:t1-s.time>2.5*step,recovered:true});
 return next;
}
