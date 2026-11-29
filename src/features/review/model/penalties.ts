import type { PenaltyVersion } from './types';

export const PENALTY_PER_GATE=5000; // 每道未确证的门罚 5 秒

const key=(id:string)=>'gravel-clock:penalties:1:'+id;

export function penaltyHistory(trackId:string):PenaltyVersion[] {
 try {
  const parsed=JSON.parse(localStorage.getItem(key(trackId))??'[]');
  if(!Array.isArray(parsed))return [];
  return parsed.filter(v=>v&&Number.isFinite(v.version)&&Number.isFinite(v.adjustedTime)&&Array.isArray(v.verdicts));
 } catch{return [];}
}

/** 追加一个罚时版本：历史版本只增不改，确证修订后旧罚时保留原样。 */
export function appendPenalty(trackId:string,entry:Omit<PenaltyVersion,'version'|'createdAt'|'trackId'>):PenaltyVersion[] {
 const history=penaltyHistory(trackId);
 history.push({...entry,trackId,version:history.length+1,createdAt:Date.now()});
 try{localStorage.setItem(key(trackId),JSON.stringify(history));}catch{/* 存储失败时仍返回内存中的历史 */}
 return history;
}
