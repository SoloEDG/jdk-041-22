import type { GateState, GateVerdict, PenaltyVersion } from '../model/types';

export const stateName:Record<GateState,string>={confirmed:'确证',pending:'待确认',missed:'证伪'};

/**
 * 比较相邻两次复核的判定，生成修订说明。
 * 只有 待确认 → 确证 才算补认（观测范围缩小后，新证据真正排除了绕行）；
 * 观测收紧时假设空间只会变窄，确证与证伪不可逆，出现回退说明观测集本身变了。
 */
export function diffVerdicts(prev:PenaltyVersion|null,next:GateVerdict[]):{changed:boolean;note:string} {
 const count=(s:GateState)=>next.filter(v=>v.state===s).length;
 const summary=`确证 ${count('confirmed')} · 待确认 ${count('pending')} · 证伪 ${count('missed')}`;
 if(!prev)return {changed:true,note:`初次复核：${summary}`};
 const before=new Map(prev.verdicts.map(v=>[v.gate,v.state]));
 const parts:string[]=[];
 for(const v of next) {
  const old=before.get(v.gate);
  if(!old||old===v.state)continue;
  if(old==='pending'&&v.state==='confirmed')
   parts.push(`补认门 ${v.gate}：新证据真正排除绕行，待确认 → 确证`);
  else if(old==='pending'&&v.state==='missed')
   parts.push(`门 ${v.gate} 证伪：新窗口下过门动线不再可行`);
  else
   parts.push(`门 ${v.gate} 判定回退：${stateName[old]} → ${stateName[v.state]}（观测集发生变更）`);
 }
 if(!parts.length)return {changed:false,note:summary};
 return {changed:true,note:parts.join('；')+`（${summary}）`};
}
