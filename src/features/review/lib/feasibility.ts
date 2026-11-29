import type { Point, Surface, Track } from '../../../shared/race';
import { surfaceAt } from '../../surface/lib/read';
import { traction } from '../../surface/model/traction';
import { gateSegment } from '../../timing/lib/gates';

const FRAME=16.667; // 物理步长（毫秒）：traction 限速按每帧计
const velocity=(surface:Surface)=>traction[surface].limit/FRAME; // 单位/毫秒
const GRASS=velocity('grass');

/** 直线动线：沿直线采样路面，按各点路面限速积分。忽略加速与转向，是最短时间的宽松下界。 */
export function lineTime(track:Track,a:Point,b:Point):number {
 const dx=b.x-a.x,dy=b.y-a.y,length=Math.hypot(dx,dy);
 if(length<1e-9)return 0;
 const steps=Math.min(48,Math.max(8,Math.ceil(length/10)));
 let time=0;
 for(let i=0;i<steps;i++) {
  const p={x:a.x+dx*(i+.5)/steps,y:a.y+dy*(i+.5)/steps};
  time+=(length/steps)/velocity(surfaceAt(track,p));
 }
 return time;
}

function arcTable(track:Track) {
 const marks=track.marks,cum=[0];
 for(let i=0;i<marks.length;i++) {
  const a=marks[i],b=marks[(i+1)%marks.length];
  cum.push(cum[i]+Math.hypot(b.x-a.x,b.y-a.y));
 }
 return cum; // cum[k] 为第 k 个路标的弧长位置，cum[n] 为环线总长
}

const roadSpeed=(track:Track,seg:number)=>velocity(track.gravel.includes(seg)?'gravel':'tarmac');

function project(track:Track,cum:number[],p:Point) {
 const marks=track.marks;
 let best={pos:0,dist:Infinity};
 for(let i=0;i<marks.length;i++) {
  const a=marks[i],b=marks[(i+1)%marks.length];
  const dx=b.x-a.x,dy=b.y-a.y,len2=dx*dx+dy*dy;
  const s=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/len2));
  const dist=Math.hypot(p.x-(a.x+dx*s),p.y-(a.y+dy*s));
  if(dist<best.dist)best={pos:cum[i]+s*Math.sqrt(len2),dist};
 }
 return best;
}

/** 沿中心线从 pos0 行驶到 pos1（direction=1 顺向，-1 逆向）的时间。 */
function arcTime(track:Track,cum:number[],pos0:number,pos1:number,direction:1|-1):number {
 const total=cum[cum.length-1],n=track.marks.length;
 let remaining=(((pos1-pos0)*direction)%total+total)%total;
 if(remaining<=0)return 0;
 let pos=pos0,time=0,guard=0;
 while(remaining>1e-9&&guard++<=n) {
  if(direction===1) {
   let seg=0;
   while(seg<n-1&&cum[seg+1]<=pos+1e-9)seg++;
   const chunk=Math.min(cum[seg+1]-pos,remaining);
   time+=chunk/roadSpeed(track,seg);
   pos=(pos+chunk)%total;remaining-=chunk;
  } else {
   const back=pos<=1e-9?total:pos; // 0 在环上等价于 total：逆向先走最后一段
   let seg=n-1;
   while(seg>0&&cum[seg]>=back-1e-9)seg--;
   const chunk=Math.min(back-cum[seg],remaining);
   time+=chunk/roadSpeed(track,seg);
   pos=(pos-chunk+total)%total;remaining-=chunk;
  }
 }
 return time;
}

/** 顺/逆向弧是否触碰弧长位置 q（某路标）：含端点，擦过也算压线。 */
function arcTouches(cum:number[],pos0:number,pos1:number,direction:1|-1,q:number) {
 const total=cum[cum.length-1];
 const span=(((pos1-pos0)*direction)%total+total)%total;
 const offset=(((q-pos0)*direction)%total+total)%total;
 return offset<=span+1e-6;
}

/** 弧长位置对应的中心线坐标。 */
function pointAt(track:Track,cum:number[],pos:number):Point {
 const n=track.marks.length,total=cum[n];
 const p=((pos%total)+total)%total;
 let seg=0;
 while(seg<n-1&&cum[seg+1]<=p+1e-9)seg++;
 const a=track.marks[seg],b=track.marks[(seg+1)%n];
 const len=cum[seg+1]-cum[seg],t=len>1e-9?(p-cum[seg])/len:0;
 return {x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t};
}

/** 沿中心线行驶的动线（含上下路的草地衔接）。 */
export function roadTime(track:Track,a:Point,b:Point):number {
 const cum=arcTable(track);
 const pa=project(track,cum,a),pb=project(track,cum,b);
 const hops=pa.dist/GRASS+pb.dist/GRASS;
 return hops+Math.min(arcTime(track,cum,pa.pos,pb.pos,1),arcTime(track,cum,pa.pos,pb.pos,-1));
}

/** 沿中心线且全程不触碰某门线段的动线：弧不经过门路标，上下路衔接段也不压线。 */
export function roadTimeAvoid(track:Track,a:Point,b:Point,gate:number):number {
 const seg=gateSegment(track,gate);
 const cum=arcTable(track);
 const pa=project(track,cum,a),pb=project(track,cum,b);
 const projA=pointAt(track,cum,pa.pos),projB=pointAt(track,cum,pb.pos);
 const hits=(p:Point,q:Point)=>segmentsIntersect(p,q,seg.a,seg.b);
 let best=Infinity;
 for(const direction of [1,-1] as const) {
  if(arcTouches(cum,pa.pos,pb.pos,direction,cum[gate]))continue;
  if(hits(a,projA)||hits(b,projB))continue;
  best=Math.min(best,pa.dist/GRASS+pb.dist/GRASS+arcTime(track,cum,pa.pos,pb.pos,direction));
 }
 return best;
}

/** 点到点最短时间：直线与沿中心线两种候选取小。 */
export function legTime(track:Track,a:Point,b:Point):number {
 return Math.min(lineTime(track,a,b),roadTime(track,a,b));
}

/** 容许圆盘到圆盘的最短时间：圆盘重叠为 0，否则取圆盘边缘连线。 */
export function discLeg(track:Track,a:Point,ra:number,b:Point,rb:number):number {
 const dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy);
 if(d<=ra+rb)return 0;
 const a2={x:a.x+dx*ra/d,y:a.y+dy*ra/d};
 const b2={x:b.x-dx*rb/d,y:b.y-dy*rb/d};
 return legTime(track,a2,b2);
}

/** 非严格相交：触碰（端点落在线上、共线接触）也算压线——擦边不算绕行成功。 */
function segmentsIntersect(p1:Point,p2:Point,p3:Point,p4:Point) {
 const cross=(o:Point,a:Point,b:Point)=>(a.x-o.x)*(b.y-o.y)-(a.y-o.y)*(b.x-o.x);
 const d1=cross(p3,p4,p1),d2=cross(p3,p4,p2),d3=cross(p1,p2,p3),d4=cross(p1,p2,p4);
 if(((d1>0&&d2<0)||(d1<0&&d2>0))&&((d3>0&&d4<0)||(d3<0&&d4>0)))return true;
 const len34=Math.max(1,Math.hypot(p4.x-p3.x,p4.y-p3.y)),len12=Math.max(1,Math.hypot(p2.x-p1.x,p2.y-p1.y));
 const EPS=1e-6;
 const on=(a:Point,b:Point,p:Point,len:number)=>Math.abs(cross(a,b,p))<=EPS*len
  &&Math.min(a.x,b.x)-EPS<=p.x&&p.x<=Math.max(a.x,b.x)+EPS&&Math.min(a.y,b.y)-EPS<=p.y&&p.y<=Math.max(a.y,b.y)+EPS;
 return (Math.abs(d1)<=EPS*len34&&on(p3,p4,p1,len34))||(Math.abs(d2)<=EPS*len34&&on(p3,p4,p2,len34))
  ||(Math.abs(d3)<=EPS*len12&&on(p1,p2,p3,len12))||(Math.abs(d4)<=EPS*len12&&on(p1,p2,p4,len12));
}

/**
 * 绕开某门的最短动线（旁路候选）：直行（不经过门线段）、门柱外侧绕行、沿中心线反向绕场。
 * 用于判定"绕行假设"是否可行；候选均为物理限速内的真实动线。
 */
export function avoidTime(track:Track,a:Point,ra:number,b:Point,rb:number,gate:number):number {
 const seg=gateSegment(track,gate);
 const dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy);
 const shrink=d>ra+rb+1e-9&&d>1e-9;
 const a2=shrink?{x:a.x+dx*ra/d,y:a.y+dy*ra/d}:a;
 const b2=shrink?{x:b.x-dx*rb/d,y:b.y-dy*rb/d}:b;
 const crosses=(p:Point,q:Point)=>segmentsIntersect(p,q,seg.a,seg.b);
 let best=Infinity;
 if(!crosses(a2,b2))best=Math.min(best,legTime(track,a2,b2)); // 直行本就不经门
 for(const side of [1,-1]) {
  for(const extra of [4,track.width*.7]) { // 门柱外侧的绕行点（含更宽的外侧草地）
   const e=side>0
    ?{x:seg.b.x+seg.perp.x*extra,y:seg.b.y+seg.perp.y*extra}
    :{x:seg.a.x-seg.perp.x*extra,y:seg.a.y-seg.perp.y*extra};
   if(!crosses(a2,e)&&!crosses(e,b2))
    best=Math.min(best,lineTime(track,a2,e)+lineTime(track,e,b2));
  }
 }
 const arc=roadTimeAvoid(track,a2,b2,gate); // 沿中心线反方向绕场且不触门
 if(Number.isFinite(arc))best=Math.min(best,arc);
 return best;
}

/** 在观测区间内依次穿过 gates 各门、再从 from 圆盘到 to 圆盘的最短链式动线。 */
export function chainTime(track:Track,from:{p:Point;r:number},gates:number[],to:{p:Point;r:number}):number {
 if(!gates.length)return discLeg(track,from.p,from.r,to.p,to.r);
 const SAMPLES=7;
 const pts=gates.map(g=>{
  const seg=gateSegment(track,g),line:Point[]=[];
  for(let s=0;s<SAMPLES;s++) {
   const t=s/(SAMPLES-1)*2-1;
   line.push({x:seg.gate.x+seg.perp.x*track.width*t,y:seg.gate.y+seg.perp.y*track.width*t});
  }
  return line;
 });
 let costs=pts[0].map(q=>discLeg(track,from.p,from.r,q,0));
 for(let g=1;g<gates.length;g++)
  costs=pts[g].map(q2=>Math.min(...pts[g-1].map((q1,j)=>costs[j]+legTime(track,q1,q2))));
 const last=pts[pts.length-1];
 return Math.min(...costs.map((c,j)=>c+discLeg(track,last[j],0,to.p,to.r)));
}
