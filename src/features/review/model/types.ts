import type { Point } from '../../../shared/race';

/** 观测：一次带容许范围的采样。真值时间落在 [time-timeVar, time+timeVar]，真值位置落在半径 radius 内。 */
export interface Observation extends Point {
 time:number;        // 标称时间（毫秒）
 timeVar:number;     // 时间容许偏移 ±毫秒（时钟偏移/抖动）
 radius:number;      // 位置容许半径
 gapAfter:boolean;   // 该观测之后存在缺帧
 recovered:boolean;  // 由新证据补回的观测
}

/** 检查点判定：确证（所有兼容假设均按序经过）/ 待确认（无法证明）/ 证伪（无兼容假设能过）。 */
export type GateState = 'confirmed'|'pending'|'missed';

export interface GateVerdict {
 gate:number;          // 门的赛道标号（0 为终点）
 order:number;         // 要求通过的顺序（0 起）
 state:GateState;
 crossIntervals:number[]; // 兼容假设中可能完成过门的观测区间
 evidence:string[];    // 为什么要求走这一门、以及判定依据
}

/** 采样存在冲突的区间：不同兼容假设在该区间内动线分歧。 */
export interface ConflictInterval {
 index:number;         // 观测区间下标（观测 i 与 i+1 之间）
 start:number;         // 区间标称时间范围
 end:number;
 a:Point;              // 区间两端位置
 b:Point;
 gates:number[];       // 存在分歧的门
 gap:boolean;          // 缺帧区间
 evidence:string[];
}

export interface AuditResult {
 status:'ok'|'data-conflict';
 observations:Observation[];
 orderConflicts:number[]; // 无法保持实际相对先后 / 物理不可达的区间
 notes:string[];
 verdicts:GateVerdict[];
 conflicts:ConflictInterval[];
}

/** 罚时版本：每次确证修订追加新版本，旧版本保留为历史。 */
export interface PenaltyVersion {
 version:number;
 createdAt:number;
 trackId:string;
 runTime:number;       // 原始用时
 penaltyMs:number;     // 罚时（待确认 + 证伪的门）
 adjustedTime:number;  // 修订后合计
 verdicts:{gate:number; state:GateState}[];
 note:string;
}
