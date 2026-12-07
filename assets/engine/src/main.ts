import "./style.css";
import {BPM,beat,drive,stackPose,intro,paperProgress,impact,schedule,strategies,turn,type Row} from "./motion";
import {InstantCamera} from "./camera3d";
import { assetBase, crop, Ewa, H, W, type Photo } from "./ewa";
const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const query = new URLSearchParams(location.search);
const exporting = query.get("export") === "1";
document.body.classList.toggle("exporting", exporting);
const clean = query.get("clean") === "1";
document.body.classList.toggle("clean", clean);
const manifestData = await (await fetch(assetBase + "manifest.json")).json();
const photos: Photo[] = manifestData.photos;
photos.forEach((p) => {
  p.backMessage = typeof p.backMessage === "string" ? p.backMessage : "";
});
const introBackdropPath: string = manifestData.introBackdrop || photos[0].imagePath;
const activeOrbits: Record<string, { subject: number[]; depth: number; far: number }> =
  await (await fetch(assetBase + "orbits.json")).json();
const activeDefaults = photos.map((p) => ({
  id: p.id,
  backMessage: p.backMessage ?? "",
  backHold: p.backHold ?? ("auto" as const),
  pivotOverride: p.pivotOverride,
}));
const photo = (id: string) => {
  const p = photos.find((p) => p.id === id);
  if (!p) throw Error("未知底片 " + id);
  return p;
};
const stage = $("stage"),
  backdrop = $("backdrop"),
  backdropImgs = Array.from(backdrop.querySelectorAll("img")) as [HTMLImageElement, HTMLImageElement],
  papers = $("papers"),
  status = $("status"),
  theme = $<HTMLSelectElement>("theme");
let backdropKey = "";
function setBackdropImg(img: HTMLImageElement, url: string) {
  if (img.dataset.src !== url) {
    img.dataset.src = url;
    img.src = url;
  }
}
function updateBackdrop(t: number, reel: boolean) {
  if (theme.value !== "glass") return;
  if (!reel) {
    const url = assetBase + photo(selected).imagePath;
    if (backdropKey === url) return;
    setBackdropImg(backdropImgs[0], url);
    backdropImgs[0].style.opacity = "1";
    backdropImgs[1].style.opacity = "0";
    backdropKey = url;
    return;
  }
  const introUrl = assetBase + introBackdropPath;
  let fromUrl = introUrl;
  let toUrl = introUrl;
  let blend = 0;
  const fadeDur = 0.42;
  for (let i = 0; i < slots.length; i++) {
    const start = slots[i].side - 0.04;
    if (t >= start) {
      fromUrl = i === 0 ? introUrl : assetBase + photo(ids[i - 1]).imagePath;
      toUrl = assetBase + photo(ids[i]).imagePath;
      const u = clamp((t - start) / fadeDur);
      blend = u * u * (3 - 2 * u);
    }
  }
  setBackdropImg(backdropImgs[0], fromUrl);
  setBackdropImg(backdropImgs[1], toUrl);
  backdropImgs[0].style.opacity = "1";
  backdropImgs[1].style.opacity = String(blend);
  backdropKey = `${fromUrl}|${toUrl}|${blend.toFixed(4)}`;
}
const input = (id: string) => $<HTMLInputElement>(id);
const camera=new InstantCamera($<HTMLCanvasElement>("camera"));
window.addEventListener("pagehide",event=>{
  if(!event.persisted)camera.dispose();
});
let replayIntro=false;
let ewa: Ewa;
try {
  ewa = new Ewa();
} catch (e) {
  status.textContent = "需要支持 WebGL2 的浏览器";
  throw e;
}
type Mode = "card" | "lab" | "reel";
let mode: Mode = "card",
  selected = activeDefaults[0].id,
  ids = activeDefaults.map(p=>p.id),
  ready = false,
  revision = 0;
const defaultZoom = 1.14;
let motion = 1.2,
  zoom = defaultZoom,
  flat = false,
  drag = false,
  pointer = [0, 0],
  gyro = false,
  hasGyro = false;
let start = performance.now(),
  printing = false,
  manual = false,
  lastTime = 0,
  flipStart = -10,
  flipFrom = 0,
  flipTo = 0;
const narrowViewport = matchMedia("(max-width: 520px)");
const compactResolution = () => narrowViewport.matches && !exporting && !manual && mode !== "reel";
const rad = Math.PI / 180,
  clamp = (v: number) => Math.max(0, Math.min(1, v));
const ease = (v: number) => {
  const n = clamp(v);
  return n * n * (3 - 2 * n);
};
const MAX_BACK_HOLD_SEC = 60;
const validBackHold=(v:unknown):v is Row["backHold"]=>v==="auto"||v==="skip"||
  typeof v==="number"&&Number.isFinite(v)&&v>=0&&v<=MAX_BACK_HOLD_SEC;
let rows:Row[]=activeDefaults.map(p=>({id:p.id,backMessage:p.backMessage,backHold:validBackHold(p.backHold)?p.backHold:"auto"}));
const defaultPunch=0;
const boundedNumber=(v: unknown,min: number,max: number,fallback: number) =>
  typeof v==="number" && Number.isFinite(v) ? Math.max(min,Math.min(max,v)) : fallback;
let slots=schedule(rows), strategy="S4", lag=0, punch=defaultPunch, impulseAt=-100, strength=1, release=[0,0];
let releasedPaper: {x:number;y:number}|null=null;
const emitAt=(i:number)=>slots[i]?.start??duration();
const duration=():number=>slots.at(-1)!.end;
function view(p:Photo,scheme:string,seconds:number,sign:number,base:number){
  const wave=impact(seconds,lag), cal=activeOrbits[p.id];
  const cfg=activeDefaults.find(c=>c.id===p.id);
  const subject=cfg?.pivotOverride?cal.subject:p.pivot;
  const depth=subject[2];
  const safeYawLimit=p.motion.maxYawDeg*(scheme==="S0"?1:drive);
  const targetYawDeg=4.3;
  const amp=Math.min(safeYawLimit,targetYawDeg)*motion/1.2/.92655;
  return {yaw:wave.yaw*amp*sign,pitch:wave.pitch*amp*sign,
    z:base*(1+(scheme.includes("S2")?punch*wave.push*Math.min(1,Math.abs(sign)):0)),wave,
    options:{depth,subject,base,soft:scheme.includes("S4")}};
}
function turning(progress:number){
  const h=(progress-.5)*2;
  const tangent=10*6.4*Math.PI*turn/2;
  return progress<.5 ? 180-90*(.5*ease(progress*2)+progress):
    90*(1-h)*(1-h*h)-tangent*h*h*(h-1);
}
function card(p: Photo, message=p.backMessage) {
  const el = document.createElement("div");
  el.className = "paper";
  el.innerHTML =
    '<div class="face front"><div class="window"><div class="veil"></div><i class="cross" hidden></i></div><div class="caption"></div><i class="shine"></i></div><div class="face back"><div class="note"><span></span><time></time></div></div>';
  el.querySelector(".caption")!.textContent = p.frontCaption;
  if(message.trim()){
    el.querySelector(".note span")!.textContent=message;
    el.querySelector(".note time")!.textContent=p.backStamp || "DEC · 2026";
  }
  else {
    const back=el.querySelector(".back")!; back.classList.add("instax");
    back.innerHTML='<div class="film-warning">⚄ Don’t put in mouth.　 ⚄ Don’t put in mouth.</div><div class="film-brand">instax<small>FUJIFILM</small></div>';
  }
  const win = el.querySelector<HTMLElement>(".window")!,
    cross = el.querySelector<HTMLElement>(".cross")!;
  const snapshot = document.createElement("canvas");
  snapshot.width = W;
  snapshot.height = H;
  win.prepend(snapshot);
  return {
    p,
    el,
    win,
    cross,
    snapshot,
    front: el.querySelector<HTMLElement>(".front")!,
    back: el.querySelector<HTMLElement>(".back")!,
    key: "",
    paperX: 0,
    paperYaw: 0,
    veil: el.querySelector<HTMLElement>(".veil")!,
    shine: el.querySelector<HTMLElement>(".shine")!,
  };
}
let gridOpen = false,
  gridGeneration = 0;
const grid = document.createElement("div");
grid.id = "grid";
grid.hidden = true;
stage.append(grid);
async function showGrid(on: boolean) {
  const ticket = ++gridGeneration;
  gridOpen = on;
  grid.hidden = !on;
  $("gridToggle").textContent = on ? "逐张巡检" : "六图同台";
  if (!on) return;
  grid.replaceChildren();
  for (const p of photos) {
    await ewa.load(p);
    if (ticket !== gridGeneration) return;
    const canvas = document.createElement("canvas");
    canvas.width = 300;
    canvas.height = 400;
    ewa.setInteractiveResolution(compactResolution());
    const poses = [-.75,0,.75].map(amount => {
      const frame = document.createElement("canvas");
      frame.width = canvas.width;
      frame.height = canvas.height;
      const source = ewa.render(p, amount*p.motion.maxYawDeg*rad, 0, zoom);
      frame.getContext("2d")!.drawImage(source,0,0,300,400);
      return frame;
    });
    const showPose = (index: number) => canvas.getContext("2d")!.drawImage(poses[index],0,0);
    showPose(1);
    const b = document.createElement("button");
    const name = document.createElement("span");
    name.textContent = p.id;
    b.append(canvas, name);
    b.onpointermove = event => {
      const bounds = b.getBoundingClientRect();
      showPose(Math.max(0,Math.min(2,Math.floor((event.clientX-bounds.left)/bounds.width*3))));
    };
    b.onpointerleave = () => showPose(1);
    ewa.disposeCloud(p.id);
    b.title = p.frontCaption;
    b.onclick = () => {
      selected = p.id;
      void switchMode("lab");
    };
    grid.append(b);
  }
}
$("gridToggle").onclick = () => {
  void showGrid(!gridOpen);
  cards.forEach((c) => (c.key = ""));
};
let cards: ReturnType<typeof card>[] = [];
function rebuild() {
  cards = (mode === "reel" ? ids : [selected]).map((id,i) => card(photo(id),mode==="reel"?rows[i].backMessage:photo(id).backMessage));
  papers.replaceChildren(...cards.map((c) => c.el));
  for (const b of document.querySelectorAll<HTMLElement>("[data-mode]"))
    b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
  for (const b of document.querySelectorAll<HTMLElement>(".thumb"))
    b.setAttribute("aria-pressed", String(b.dataset.id === selected));
  $("modeTitle").textContent =
    mode === "lab" ? "六图巡检" : mode === "reel" ? "演出片序" : "底片册";
  $("thumbs").hidden = mode === "reel";
  $("actions").hidden = mode === "reel";
  $("labtools").hidden = mode !== "lab";
  $("reeltools").hidden = mode !== "reel";
  const d = photo(selected).depthMeters;
  $("depth").textContent =
    "近景 " +
    d.frontP05.toFixed(2) +
    " m　·　主体 " +
    d.subjectP50.toFixed(2) +
    " m　·　远景 " +
    d.farP90.toFixed(2) +
    " m";
}
async function switchMode(next: Mode) {
  void showGrid(false);
  const gen = ++revision;
  ready = false;
  mode = next;
  input("zoom").disabled=next==="reel";
  if(next==="reel"){
    zoom=strategy==="S1"?1.20:defaultZoom;
    input("zoom").value=String(zoom);
    $("zv").textContent=zoom.toFixed(2)+"×";
  }
  status.textContent = "正在装入底片…";
  try {
    for (const id of [next === "reel" ? ids[0] : selected]) {
      await ewa.load(photo(id));
      if (gen !== revision) return;
    }
    rebuild();
    printing = false; impulseAt=-100; release=[0,0]; releasedPaper=null;
    flipStart = -10;
    flipFrom = flipTo = 0;
    start = performance.now();
    ready = true;
    status.textContent = "";
    await draw(0);
  } catch (e) {
    if (gen === revision) status.textContent = "底片未能载入 · " + String(e);
    throw e;
  }
}
function slotsForSingle(){
  return schedule([{id:selected,backMessage:photo(selected).backMessage,backHold:"auto"}])[0];
}
function zoomEnvelopeScale(zoom: number) {
  return clamp((zoom - 1) / (defaultZoom - 1));
}
function flipAngle(t: number) {
  const u=clamp((t-flipStart)/turn);
  if(flipTo===0 && flipFrom!==0)return -turning(u)*flipFrom/180;
  return flipFrom+(flipTo-flipFrom)*ease(u);
}
async function draw(t: number) {
  if (!ready || gridOpen) return;
  const gen = revision;
  lastTime = t;
  const reel = mode === "reel",
    show = reel || printing;
  const compact = compactResolution();
  ewa.setInteractiveResolution(compact);
  let top = 0;
  if (reel) for (let i = 1; i < ids.length; i++) if (t >= emitAt(i)) top = i;
  const single=slotsForSingle();
  const currentAge = t-(reel?emitAt(top):printing && replayIntro?single.start:0);
  const slotY=camera.draw(reel || (printing && replayIntro)?t:intro,show?currentAge:-1,theme.value,stage);
  updateBackdrop(t, reel);

  papers.style.clipPath=`inset(0 0 ${Math.max(0,stage.clientHeight-slotY)}px 0)`;
  $("flare").style.opacity=String(show && t<intro && (reel||replayIntro)?.12*Math.exp(-t/.045):0);
  for(const [i,c] of cards.entries()) {
    const age = reel?t-emitAt(i):currentAge,
      visible = age >= 0;
    c.el.hidden = !visible;
    if (!visible) continue;
    const retired = i < top,
      local = retired ? emitAt(i + 1) - emitAt(i) : age;
    const slot=reel?slots[i]:single;
    const ageImpact=show?local-(slot.t0-slot.start):t-impulseAt;
    const v=view(c.p,strategy,ageImpact,show?1:strength,zoom);
    let {yaw,pitch,z}=v;
    let outer=-v.wave.outer*10*(show?1:strength);
    
    const direct=!show && (drag || (hasGyro && ageImpact>1.2));
    const radius=zoomEnvelopeScale(zoom);
    const settling=!show && ageImpact>=0 && ageImpact<1.2;
    const rest=settling?Math.exp(-8*ageImpact)*Math.cos(18.85*ageImpact)*(1-ageImpact/1.2):0;
    if(direct || settling){
      let [x,y]=direct?pointer:release;
      x*=motion*radius;y*=motion*radius;
      const len=Math.hypot(x,y);
      if(!input("unlock").checked && len>radius){x*=radius/len;y*=radius/len;}
      const weight=direct?1:rest;
      const dx=x*c.p.motion.maxYawDeg*weight,dy=y*(y<0?c.p.motion.maxPitchUpDeg??c.p.motion.maxPitchDeg:c.p.motion.maxPitchDeg)*weight;
      yaw=(direct?0:yaw)+dx; pitch=(direct?0:pitch)+dy; outer=(direct?0:outer)+dx*.55;
      if(direct) z=zoom;
    }
    if(!direct && !show && !input("unlock").checked){
      const max=c.p.motion.maxYawDeg*(strategy==="S0"?1:drive)*radius;
      yaw=Math.max(-max,Math.min(max,yaw));
    }
    if(flat) z=zoom;
    const inspect = mode === "lab" && input("edges").checked;
    const pose = [flat ? 0 : yaw, flat ? 0 : pitch, z, strategy, inspect, compact].join(",");
    // Each sheet owns one persistent display surface. A retired sheet samples
    // its exact handover pose once, even when seeking backwards or skipping cuts.
    if (c.key !== pose) {
      await ewa.load(c.p);
      if(gen !== revision || gridOpen) return;
      const source = ewa.render(
        c.p,
        flat ? 0 : yaw * rad,
        flat ? 0 : pitch * rad,
        z,
        inspect,v.options,
      );
      c.snapshot.getContext("2d", { alpha: false })!.drawImage(source, 0, 0, W, H);
      c.key = pose;
      if(retired) ewa.disposeCloud(c.p.id);
    }
    const lens = crop(c.p, zoom),
      p = v.options.subject;
    c.cross.hidden = mode !== "lab" || !input("pivot").checked;
    c.cross.style.left = (((p[0] / p[2]) * lens.x + lens.z) / W) * 100 + "%";
    c.cross.style.top = (((p[1] / p[2]) * lens.y + lens.w) / H) * 100 + "%";
    const emerging=show?paperProgress(age):1;
    const progress=clamp((age-(slot.flip-slot.start))/turn);
    // Match negative angular velocity at the end of the flip to the free response.
    const flip=show?turning(progress):0;
    const pile=stackPose(retired?top-i:0,reel?t-slots[top].side:0);
    const dy=(1-emerging)*((slotY+1-stage.clientHeight*.16)/c.el.offsetHeight*100);
    c.paperX = direct ? -pitch*.55 : !show && releasedPaper ? releasedPaper.x*rest : 0;
    c.paperYaw = !direct && !show && releasedPaper ? releasedPaper.y*rest : outer;
    c.el.dataset.zoom=String(z);c.el.dataset.pitch=String(pitch);
    const anchorX=((p[0]/p[2])*lens.x+lens.z)/W;
    c.el.style.transformOrigin=retired ? "50% 61%" : (50+(anchorX-.5)*88*(1-flip/180))+"% 50%";
    const angle = -flip + c.paperYaw + (reel ? 0 : flipAngle(t));
    // Explicit visibility also protects composited snapshot layers in WebKit.
    const frontFacing = Math.cos(angle*rad) >= 0;
    c.front.style.visibility = frontFacing ? "visible" : "hidden";
    c.back.style.visibility = frontFacing ? "hidden" : "visible";
    c.el.style.transform =
      `translate(${pile.x/10.8}cqw, calc(${dy}% + ${pile.y/10.8}cqw)) rotateZ(${pile.rotation}deg) rotateX(${c.paperX}deg) rotateY(${angle}deg) scale(${pile.scale})`;
    c.el.dataset.yaw=String(yaw);
    const shadow =
      "0 " +
      (1.0 + pitch * 0.06) +
      "cqw 2.2cqw #191e182c," +
      yaw * 0.16 +
      "cqw 3cqw 5cqw #1b22171c";
    for (const f of c.el.querySelectorAll<HTMLElement>(".face"))
      {
        f.style.boxShadow = "0 .22cqw .42cqw #29231955,"+shadow;
        f.style.filter=pile.depth?`brightness(${.97**pile.depth})`:"";
      }
    c.veil.style.opacity = String(show ? 1 - ease((age-(slot.side-slot.start))/(turn/2)) : 0);
    c.shine.style.transform = "translateX(" + yaw * 4 + "%)";
    c.shine.style.opacity = String(0.055 + Math.abs(yaw) * 0.012);
  }
}
async function tick(now: number) {
  if (ready && !manual) {
    let time = (now - start) / 1000;
    if (mode === "reel") time %= duration();
    await draw(time);
  }
  requestAnimationFrame(tick);
}
function flip() {
  if (mode === "reel") return;
  flipFrom = flipAngle(lastTime);
  flipTo = flipTo === 0 ? 180 : 0;
  flipStart = lastTime; printing=false;
  impulseAt=flipTo===0?lastTime+turn:-100;strength=1;release=[0,0];releasedPaper=null;
}
$("flip").onclick = flip;
stage.ondblclick = flip;
function printSheet(withIntro:boolean){
  replayIntro=withIntro;
  printing = true;
  flipFrom = flipTo = 0;
  start = performance.now();
  manual = false;
};
$("print").onclick=()=>printSheet(false);
$("replayIntro").onclick=()=>printSheet(true);
function applyTheme(value: string) {
  if (!["classic", "noel", "rouge", "glass"].includes(value)) throw Error("未知主题");
  theme.value = value;
  stage.dataset.theme = value;
  backdropKey = "";
  updateBackdrop(lastTime, mode === "reel");
}
theme.onchange = () => applyTheme(theme.value);
applyTheme(query.get("theme") || "classic");
for (const b of document.querySelectorAll<HTMLButtonElement>("[data-mode]"))
  b.onclick = () => {
    manual = false;
    void switchMode(b.dataset.mode as Mode);
  };
for (const p of photos) {
  const b = document.createElement("button");
  b.className = "thumb";
  b.dataset.id = p.id;
  b.title = p.frontCaption;
  b.innerHTML = '<img alt=""><span></span>';
  b.querySelector("img")!.src = assetBase + p.thumbPath;
  b.querySelector("span")!.textContent = p.id;
  b.onclick = () => {
    selected = p.id;
    manual = false;
    void switchMode(mode);
  };
  $("thumbs").append(b);
}
function editor(){
  $("sequence").replaceChildren();
  rows.forEach((row,i)=>{
    const line=document.createElement("div"); line.className="sequence-row";
    const film=document.createElement("select"), msg=document.createElement("textarea"), hold=document.createElement("select"), seconds=document.createElement("input"), hint=document.createElement("small");
    const label=(s:string)=>`第 ${i+1} 张${s}`;
    film.ariaLabel=label("底片"); msg.ariaLabel=label("寄语");hold.ariaLabel=label("停留");seconds.ariaLabel=label("秒数");
    photos.forEach(p=>film.add(new Option(p.id,p.id)));film.value=row.id;
    msg.rows=2;msg.placeholder="寄语（可空）";msg.value=row.backMessage;
    [["自动停留","auto"],["略过","skip"],["自定秒数","custom"]].forEach(([a,b])=>hold.add(new Option(a,b)));
    hold.value=typeof row.backHold==="number"?"custom":row.backHold;
    seconds.type="number";seconds.step=".05";seconds.min="0";seconds.max=String(MAX_BACK_HOLD_SEC);
    seconds.value=String(typeof row.backHold==="number"?row.backHold:.45);
    const refresh=()=>{
      seconds.hidden=hold.value!=="custom";
      hint.textContent=[typeof row.backHold==="number"?"实际停留 "+slots[i].hold.toFixed(2)+" 秒":"",
        !slots[i].hold && Array.from(row.backMessage).length>14?"这张寄语较长，可能来不及读":""].filter(Boolean).join(" · ");
    };
    const edit=()=>{
      row.id=ids[i]=film.value;row.backMessage=msg.value;
      row.backHold=hold.value==="custom"?boundedNumber(seconds.valueAsNumber,0,MAX_BACK_HOLD_SEC,0):hold.value as Row["backHold"];
      slots=schedule(rows);revision++;rebuild();start=performance.now()-slots[i].start*1000;manual=false;
      $("sequence").dispatchEvent(new Event("schedule"));
    };
    seconds.onchange=()=>{if(typeof row.backHold==="number")seconds.value=String(row.backHold);};
    line.addEventListener("input",edit);$("sequence").addEventListener("schedule",refresh,{signal:editorEvents.signal});
    line.append(film,msg,hold,seconds,hint);$("sequence").append(line);refresh();
  });
}
let editorEvents=new AbortController();
editor();
const edge=$<HTMLSelectElement>("strategy");
const labels=["S4（默认 · 恒定无缩放兜底）","S1（静态多裁 1.20×）","S0（无兜底对照）","S2+S4（可选 · 冲击推镜）"];
strategies.forEach((s,i)=>edge.add(new Option(labels[i],s)));edge.value=strategy;
function setStrategy(s:string){
  // Map saved laboratory presets to their supported UI equivalents.
  if(["S2","S2+S3","S2+S3+S4"].includes(s))s="S2+S4";
  if(s==="S3")s="S4";
  if(!strategies.some(x=>x===s))throw Error("未知防露边方案");
  punch=s==="S2+S4"?.065:0;edge.value=strategy=s;zoom=s==="S1"?1.20:1.14;input("zoom").value=String(zoom);$("zv").textContent=zoom.toFixed(2)+"×";
}
edge.onchange=()=>{setStrategy(edge.value);impulseAt=lastTime;releasedPaper=null;};
$("save").onclick=()=>{
  const a=document.createElement("a"), url=URL.createObjectURL(new Blob([JSON.stringify({cards:rows,theme:theme.value,edgeStrategy:strategy,innerPhaseLagMs:lag,punch},null,2)],{type:"application/json"}));
  a.href=url;a.download="reel.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
};
$("play").onclick = () => {
  start = performance.now();
  manual = false;
};
input("motion").oninput = (e) => {
  $("mv").textContent =
    (motion = +(e.target as HTMLInputElement).value).toFixed(2) + "×";
};
input("zoom").oninput = (e) => {
  $("zv").textContent =
    (zoom = +(e.target as HTMLInputElement).value).toFixed(2) + "×";
};
const flatButton = $("flat");
flatButton.onpointerdown = (e) => {
  flat = true;
  flatButton.setPointerCapture(e.pointerId);
};
flatButton.onlostpointercapture = () => (flat = false);
flatButton.onkeydown = (e) => {
  if (e.key === " " || e.key === "Enter") {
    flat = true;
    e.preventDefault();
  }
};
flatButton.onkeyup = () => (flat = false);
flatButton.onblur = () => (flat = false);
let downAt=0;
let origin = [0, 0];
stage.onpointerdown = (e) => {
  if(mode==="reel"||gridOpen)return; printing=false;manual=false; drag = true;downAt=performance.now();pointer=[0,0];
  origin = [e.clientX, e.clientY];
  stage.setPointerCapture(e.pointerId);
};
stage.onpointermove = (e) => {
  if (drag) {
    const w = stage.clientWidth;
    pointer = [
      (e.clientX - origin[0]) / (w * 0.3),
      (e.clientY - origin[1]) / (w * 0.3),
    ];
  }
};
stage.onlostpointercapture = () => {
  if(!drag)return;
  impulseAt=lastTime; release=[...pointer];
  const card=cards[0];
  releasedPaper=card && Math.hypot(...pointer)>.001?{x:card.paperX,y:card.paperYaw}:null;
  const speed=Math.hypot(...pointer)*180/Math.max(16,performance.now()-downAt);
  strength=Math.hypot(...pointer)<.001?1:-(Math.sign(pointer[0])||1)*Math.min(1,.45+speed);
  drag = false;
  if (!hasGyro) pointer = [0, 0];
};
let timeout: number;
function resetSensor(){
  window.clearTimeout(timeout);
  base=null; lastGamma=null; impulseAt=-100; pointer=[0,0]; hasGyro=false; releasedPaper=null;
  status.textContent="";
}
$("gyro").onclick = async () => {
  resetSensor();
  if (gyro) {
    gyro = hasGyro = false; impulseAt=-100;
    $("gyro").textContent = "感应倾斜";
    return;
  }
  const sensor =
    window.DeviceOrientationEvent as typeof DeviceOrientationEvent & {
      requestPermission?: () => Promise<string>;
    };
  try {
    if (
      !sensor ||
      (sensor.requestPermission &&
        (await sensor.requestPermission()) !== "granted")
    )
      throw Error();
    gyro = true;
    $("gyro").textContent = "关闭感应";
    status.textContent = "等待方向传感器…";
    timeout = window.setTimeout(() => {
      if(!hasGyro){ gyro=false; resetSensor(); $("gyro").textContent="感应倾斜"; status.textContent="未收到方向数据，可拖动相纸"; }
    },3500);
  } catch {
    status.textContent = "方向传感器不可用，可拖动相纸";
  }
};
let base: number[] | null = null;
window.addEventListener("deviceorientation", (e) => {
  if (!gyro) {
    base = null;
    return;
  }
  if (e.gamma === null || e.beta === null || !Number.isFinite(e.gamma) || !Number.isFinite(e.beta)) return;
  base ??= [e.gamma, e.beta];
  if (!drag) pointer = [(e.gamma - base[0]) / 18, (e.beta - base[1]) / 18];
  window.clearTimeout(timeout);
  hasGyro = true;
  status.textContent = "";
});
let lastGamma:number|null=null, sensorAt=0;
window.addEventListener("deviceorientation",e=>{
  if(!gyro||drag||e.gamma===null){lastGamma=null;return;}
  const now=performance.now(),delta=e.gamma-(lastGamma??e.gamma);
  if(Math.abs(delta)>8 && Math.abs(delta)/Math.max(1,now-sensorAt)>.09 && lastTime-impulseAt>.35){
    printing=false;impulseAt=lastTime;strength=Math.sign(delta)*Math.min(1,Math.abs(delta)/25);release=[0,0];releasedPaper=null;
  }
  lastGamma=e.gamma;sensorAt=now;
});
const api = {
  createCameraForTest: (canvas: HTMLCanvasElement) => new InstantCamera(canvas),
  schedule:()=>({BPM,beat,slots}),
  async labFrame(id:string,scheme:string,time:number,direction:number,pass=0,width=W){
    manual=true;
    const p=photo(id);await ewa.load(p);ewa.setInteractiveResolution(false);
    const v=view(p,scheme,time,direction,scheme==="S1"?1.2:1.14);
    const src=ewa.render(p,v.yaw*rad,v.pitch*rad,v.z,pass,v.options);
    const c=document.createElement("canvas");c.width=width;c.height=Math.round(width*H/W);c.getContext("2d")!.drawImage(src,0,0,c.width,c.height);
    const far=activeOrbits[id].far;
    const u=ewa.uniforms, a=u.pivot.value.clone().fromArray(v.options.subject);
    const b=a.clone().multiplyScalar(far/a.z).sub(u.pivot.value).applyMatrix3(u.orbit.value).add(u.pivot.value);
    const rest=crop(p,v.options.base);
    const dx=(b.x/b.z*u.lens.value.x+u.lens.value.z)-(a.x/a.z*rest.x+rest.z);
    const dy=(b.y/b.z*u.lens.value.y+u.lens.value.w)-(a.y/a.z*rest.y+rest.w);
    return {yaw:v.yaw,pitch:v.pitch,outer:-10*v.wave.outer,offsetCore:[dx,dy],data:c.toDataURL(pass?"image/png":"image/jpeg",.94),px:Math.hypot(dx,dy)*1080/W,z:v.z};
  },
  async loadReel(list: (string|Row)[], skin = "glass", settings:{edgeStrategy?:string;innerPhaseLagMs?:number;punch?:number;outerResidualDeg?:number}={}) {
    if (!list.length || list.length > 10) throw Error("请选择 1–10 张");
    rows=list.map(item=>{
      const id=typeof item==="string"?item:item.id,p=photo(id);
      const baseMsg=typeof p.backMessage==="string"?p.backMessage:"";
      const row:Row=typeof item==="string"?{id,backMessage:baseMsg,backHold:"auto"}:{backMessage:baseMsg,backHold:"auto",...Object.fromEntries(Object.entries(item)),id};
      if(typeof row.backMessage!=="string" || !validBackHold(row.backHold))throw Error("无效的寄语配置");
      return row;
    });
    setStrategy(settings.edgeStrategy??"S4");
    lag=boundedNumber(settings.innerPhaseLagMs,-120,120,0);
    punch=boundedNumber(settings.punch,0,.25,punch);

    ids=rows.map(r=>r.id);slots=schedule(rows);editorEvents.abort();editorEvents=new AbortController();editor();
    if (skin === "glass") {
      const urls = Array.from(new Set([assetBase + introBackdropPath, ...ids.map((id) => assetBase + photo(id).imagePath)]));
      await Promise.all(urls.map((u) => new Promise<void>((res) => { const im = new Image(); im.onload = im.onerror = () => res(); im.src = u; })));
    }
    applyTheme(skin);
    manual = true;
    await switchMode("reel");
    return duration();
  },
  async seek(t: number) {
    if (!ready || !Number.isFinite(t)) throw Error("舞台尚未就绪或时间无效");
    // A discontinuous seek must also reset the compositor raster scale of every
    // sheet. Chromium otherwise retains glyphs rasterized during an earlier flip.
    if(mode==="reel" && Math.abs(t-lastTime)>.10) rebuild();
    manual = true;
    await draw(Math.max(0, t));
    ewa.renderer.getContext().finish();
    // The image target is complete now. Wait for the CSS paper transforms and
    // updated canvas layers to reach the browser compositor before capture.
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  },
  isReady: () => ready,
  renderSize: () => [ewa.target.width, ewa.target.height],
  duration,
  // Isolated inspection of the resolved image, without stage lighting or paper.
  async inspect(id: string, x: number, y: number, z = 1.14, edges: number | boolean = false, scheme?:string) {
    manual = true;
    const p = photo(id);
    await ewa.load(p);
    ewa.setInteractiveResolution(false);
    const options=scheme?view(p,scheme,0,0,scheme==="S1"?1.2:1.14).options:undefined;
    const canvas = ewa.render(p, x * rad, y * rad, z, edges,options);
    cards.forEach((c) => (c.key = ""));
    return canvas.toDataURL("image/png");
  },
  gpu() {
    const gl = ewa.renderer.getContext(),
      ext = gl.getExtension("WEBGL_debug_renderer_info");
    return ext
      ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)
      : gl.getParameter(gl.RENDERER);
  },
};
Object.assign(window, { __polaroidStage: api });
await switchMode(
  query.get("mode") === "reel"
    ? "reel"
    : query.get("mode") === "lab"
      ? "lab"
      : "card",
);
requestAnimationFrame(tick);
