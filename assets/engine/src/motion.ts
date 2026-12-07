const fps=60, framesPerBeat=27;
export const beat=framesPerBeat/fps, BPM=60/beat, turn = .18, stop = 1.10;
export const intro = 1.06, compress = .11, travel = .20, drive = 1.70;
export const strategies = ["S4","S1","S0","S2+S4"] as const;
export type Row = {id:string;backMessage:string;backHold:"auto"|"skip"|number};
const unit=(v:number)=>Math.max(0,Math.min(1,v));
const smooth=(v:number)=>unit(v)**2*(3-2*unit(v));
export function schedule(rows:Row[]) {
  let free=intro;
  const slots=rows.map(row=>{
    const msg=typeof row.backMessage==="string"?row.backMessage:"";
    const count=Array.from(msg.replace(/\s/g,"")).length;
    const hold=!count || row.backHold==="skip"?0:typeof row.backHold==="number"
      ? Math.round(row.backHold/beat)*beat : Math.ceil(Math.min(1.2,.4+.06*count)/beat-1e-8)*beat;
    const lead=compress+travel+(hold || .10)+turn/2;
    const beatIndex=Math.ceil((free+lead-1e-8)/beat);
    const side=(beatIndex*framesPerBeat)/fps;
    const start=side-lead, flip=side-turn/2, t0=side+turn/2;
    free=t0+stop+.16;
    return {start,side,flip,t0,slide:start+compress+travel,hold,end:free};
  });
  slots.forEach((slot,i)=>slot.end=slots[i+1]?.start??Math.ceil(free*60)/60);
  return slots;
}
export function recoil(age:number) {
  if(age<0 || age>=compress+.17)return 0;
  if(age<=compress)return 30*smooth(age/compress);
  const t=age-compress;
  return t<.095?30-35*smooth(t/.095):-5*(1-smooth((t-.095)/.075));
}
export function paperProgress(age:number){
  const u=unit((age-compress)/travel);
  return 1-(1-u)**2.35;
}
export function impact(t:number,lag=0){
  const u=t-lag/1000;
  const outer=t>=0 && t<.70?-Math.sin(2*Math.PI*3.2*t)*Math.exp(-5*t)*(1-smooth((t-.52)/.18)):0;
  const env=u>=0 && u<stop?Math.exp(-.95*u)*(1-(u/stop)**4)*Math.exp(-2.4*Math.max(0,u-.50)**1.5):0;
  return {outer,yaw:env*Math.sin(2*Math.PI*3.05*Math.max(0,u)),pitch:0,push:env*unit(u/.06)};
}

// Design pixels at 1080 wide. Depth 0..5 match the flagship 6-card fan;
// depth 6..9 tighten smoothly inside the portrait frame for up to 10 cards.
const stackSlots = [
  {x:0, y:0, rotation:0, scale:1},
  {x:-64, y:-28, rotation:-3.8, scale:.992},
  {x:68, y:-58, rotation:4.2, scale:.985},
  {x:-18, y:-116, rotation:-1.2, scale:.978},
  {x:-51, y:-155, rotation:-6.8, scale:.970},
  {x:54, y:-179, rotation:7, scale:.962},
  {x:-66, y:-198, rotation:-5.2, scale:.952},
  {x:62, y:-212, rotation:5.6, scale:.942},
  {x:-34, y:-224, rotation:-2.6, scale:.932},
  {x:30, y:-234, rotation:3.0, scale:.922},
];
export function stackPose(depth:number,elapsed:number){
  const maxIdx=stackSlots.length-1;
  const toIdx=Math.max(0,Math.min(maxIdx,depth));
  const fromIdx=Math.max(0,Math.min(maxIdx,depth-1));
  const from=stackSlots[fromIdx],to=stackSlots[toIdx];
  const u=1-(1-unit(elapsed/.15))**3;
  const mix=(a:number,b:number)=>u===1?b:a+(b-a)*u;
  return {x:mix(from.x,to.x),y:mix(from.y,to.y),rotation:mix(from.rotation,to.rotation),
    scale:mix(from.scale,to.scale),depth:mix(fromIdx,toIdx)};
}
