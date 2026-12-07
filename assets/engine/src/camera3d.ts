import * as T from "three";
import {RoundedBoxGeometry} from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import {RoomEnvironment} from "three/examples/jsm/environments/RoomEnvironment.js";
import {intro,recoil} from "./motion";

// Periodic jittered cells share their boundary across UV seams. The distance
// difference rounds the crown of each grain and leaves narrow matte valleys.
function finish(kind:"leather"|"alloy"|"plastic"|"knurl"|"prism"|"dial"){
  const size=512,grid=32,tau=2*Math.PI;
  let seed=197;
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  const cells=Array.from({length:grid*grid},()=>[.14+.72*random(),.14+.72*random()]);
  const rows=Array.from({length:size},()=>random());
  const maps=Array.from({length:3},()=>{
    const c=document.createElement("canvas");c.width=c.height=size;
    const ctx=c.getContext("2d")!;
    return {c,ctx,pixels:ctx.createImageData(size,size)};
  });
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const fine=random(),u=x*grid/size,v=y*grid/size;
    let height=0;
    if(kind==="leather"){
      let near=8,next=8;
      for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++){
        const cx=Math.floor(u)+i,cy=Math.floor(v)+j;
        const pt=cells[((cy+grid)%grid)*grid+(cx+grid)%grid];
        const d=(cx+pt[0]-u)**2+(cy+pt[1]-v)**2;
        if(d<near){next=near;near=d;}else next=Math.min(next,d);
      }
      height=.82*(1-Math.exp(-8*(next-near)))+.18*fine;
    }else if(kind==="alloy")height=.25+.38*rows[y]+.15*Math.sin(tau*(x/size*2+rows[y]))+.18*fine;
    else if(kind==="knurl")height=.5+.24*Math.cos(tau*(x+y)/8)+.24*Math.cos(tau*(x-y)/8);
    else if(kind==="prism")height=.5+.34*Math.cos(tau*y/32)+.14*Math.cos(tau*x/16);
    else if(kind==="dial")height=.5+.44*Math.cos(Math.hypot(x-256,y-256)*tau/8);
    else height=.26+.45*fine+.12*rows[y];
    const leather=kind==="leather";
    const values=[leather?130+80*height:213+38*height,255*height,leather?250-90*height:238-69*height];
    for(let m=0;m<3;m++){
      const data=maps[m].pixels.data,idx=4*(y*size+x);
      data[idx]=data[idx+1]=data[idx+2]=values[m];data[idx+3]=255;
    }
  }
  const [map,bumpMap,roughnessMap]=maps.map(({c,ctx,pixels},i)=>{
    ctx.putImageData(pixels,0,0);
    const t=new T.CanvasTexture(c);t.wrapS=t.wrapT=T.RepeatWrapping;
    if(kind==="leather" || kind==="alloy")t.repeat.set(2,2);
    if(i===0)t.colorSpace=T.SRGBColorSpace;
    return t;
  });
  return {map,bumpMap,roughnessMap};
}

// Orthographic studio, in body units. The same slot point drives the DOM paper mask.
export class InstantCamera {
  private renderer:T.WebGLRenderer;
  private envTarget:T.WebGLRenderTarget;
  private disposed=false;
  private scene=new T.Scene();
  private body=new T.Group();
  private eye=new T.OrthographicCamera(-2.2,2.2,4,-4,.1,60);
  private slot=new T.Vector3(0,1.834,.065);
  private key="";
  private slotY=0;
  private restedTop=0;
  private restedHeight=0;
  private fill=new T.DirectionalLight(0xffffff,1);
  constructor(canvas:HTMLCanvasElement){
    const r=this.renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:true,preserveDrawingBuffer:true});
    r.setClearColor(0,0);r.toneMapping=T.ACESFilmicToneMapping;
    const pm=new T.PMREMGenerator(r), room=new RoomEnvironment();
    const card=document.createElement("canvas");card.width=card.height=128;
    const ctx=card.getContext("2d")!,gradient=ctx.createRadialGradient(64,64,14,64,64,64);
    gradient.addColorStop(0,"white");gradient.addColorStop(1,"black");
    ctx.fillStyle=gradient;ctx.fillRect(0,0,128,128);
    const softbox=new T.CanvasTexture(card);
    for(const [x,y,z,w,h,color,gain] of [[0,7,1,9,6,0xfff5df,4],[-5,1,2,2,6,0xd5e6ff,3],[5,0,-2,2,7,0xffffff,3],[0,-5,2,6,2,0xcf9979,.65]]){
      const m=new T.MeshBasicMaterial({map:softbox,color});m.color.multiplyScalar(gain);
      const panel=new T.Mesh(new T.PlaneGeometry(w,h),m);
      panel.position.set(x,y,z);panel.lookAt(0,0,0);room.add(panel);
    }
    this.envTarget=pm.fromScene(room,.04);
    softbox.dispose();
    this.scene.environment=this.envTarget.texture;
    room.dispose();pm.dispose();
    this.scene.environmentIntensity=.75;
    this.eye.position.z=15;
    this.scene.add(this.body,this.fill);this.fill.position.set(4,1,5);
    for(const [x,y,z,k] of [[-4,6,6,2.8],[3,4,-5,3.4]]){
      const l=new T.DirectionalLight(0xfff5e6,k);l.position.set(x,y,z);this.scene.add(l);
    }
    const mat=(color:number,metalness:number,roughness:number)=>new T.MeshStandardMaterial({color,metalness,roughness});
    const aluminum=mat(0xbec1c1,.87,.34), edge=mat(0xd8d9d5,.9,.25), black=mat(0x202124,.48,.31);
    const hide=mat(0x48464a,.07,.75), rubber=mat(0x101114,.02,.73), glass=mat(0x142632,.72,.12);
    Object.assign(hide,finish("leather"),{bumpScale:.032});
    Object.assign(aluminum,finish("alloy"),{bumpScale:.004});
    Object.assign(rubber,finish("plastic"),{bumpScale:.006});
    const knurl=mat(0x37383b,.8,.37),dial=mat(0xd7dadc,.88,.34);
    Object.assign(knurl,finish("knurl"),{bumpScale:.012});
    Object.assign(dial,finish("dial"),{bumpScale:.008});
    const cover=new T.MeshPhysicalMaterial({color:0xcedcf4,metalness:.15,roughness:.1,
      clearcoat:1,transparent:true,opacity:.18,depthWrite:false});
    const mesh=(geo:T.BufferGeometry,m:T.Material,x:number,y:number,z:number)=>{
      const o=new T.Mesh(geo,m);o.position.set(x,y,z);this.body.add(o);return o;
    };
    const box=(w:number,h:number,d:number,x:number,y:number,z:number,m:T.Material,rad=.045)=>{
      const geo=new RoundedBoxGeometry(w,h,d,3,Math.min(rad,w/2,h/2,d/2));
      // Project from position: flat front triangles must span the texture
      // even where neighboring vertices have exactly the same face normal.
      const pos=geo.attributes.position,uv=geo.attributes.uv;
      for(const group of geo.groups){
        const face=group.materialIndex!;
        for(let i=group.start;i<group.start+group.count;i++){
          const u=face<2?pos.getZ(i)/d:pos.getX(i)/w;
          const v=face===2 || face===3?pos.getZ(i)/d:pos.getY(i)/h;
          uv.setXY(i,.5+u,.5+v);
        }
      }
      return mesh(geo,m,x,y,z);
    };
    const disk=(radius:number,depth:number,x:number,y:number,z:number,m:T.Material)=>{
      const o=mesh(new T.CylinderGeometry(radius,radius,depth,80),m,x,y,z);o.rotation.x=Math.PI/2;return o;
    };
    const text=(value:string,w:number,h:number,x:number,y:number,z:number,back=false)=>{
      const c=document.createElement("canvas");c.width=512;c.height=128;const g=c.getContext("2d")!;
      g.font="bold 84px Helvetica";g.fillStyle="#d9d9d2";g.textAlign="center";g.fillText(value,256,96);
      const tex=new T.CanvasTexture(c);tex.colorSpace=T.SRGBColorSpace;
      const o=mesh(new T.PlaneGeometry(w,h),new T.MeshBasicMaterial({map:tex,transparent:true,depthWrite:false}),x,y,z);
      if(back)o.rotation.y=Math.PI;
    };
    box(4,3.63,1,0,0,0,aluminum,.22);
    box(3.54,3.42,1.04,0,.005,0,hide,.15);
    box(3.62,.13,.90,0,1.765,0,aluminum);
    box(3.36,.018,.20,0,1.828,0,black,.009);
    box(3.30,.019,.11,0,1.83,0,rubber,.009);
    for(const sign of [-1,1]){
      box(.24,3.48,.88,sign*1.9,0,0,aluminum,.115);
      for(const y of [-1.41,1.42]){
        const screw=disk(.068,.022,sign*2.023,y,0,edge);
        screw.rotation.set(0,0,Math.PI/2);
        box(.014,.019,.085,sign*2.039,y,0,black,.006);
      }
    }
    for(const side of [-1,1]){
      box(3.55,.018,.98,0,side*1.62,0,black,.006);
      const screw=disk(.049,.013,side*1.78,1.799,.24,dial);
      screw.rotation.x=0;
      box(.06,.006,.011,side*1.78,1.807,.24,black,.002);
      const lug=mesh(new T.TorusGeometry(.087,.026,12,32),edge,side*1.995,1.23,.12);
      lug.rotation.y=.55;
    }
    const lx=.22,ly=-.29;
    for(const [radius,d,z,m] of [[1.31,.16,.56,black],[1.25,.25,.71,edge],[1.19,.12,.86,black],[1.09,.32,1.03,aluminum],[1,.09,1.22,black],[.93,.20,1.35,edge],[.85,.17,1.51,knurl],[.64,.045,1.607,rubber],[.52,.052,1.633,glass]] as const)disk(radius,d,lx,ly,z,m);
    for(let i=0;i<64;i++){
      const a=i*Math.PI/32;
      const rib=box(.018,.052,.18,lx+1.245*Math.sin(a),ly+1.245*Math.cos(a),.71,aluminum,.006);
      rib.rotation.z=-a;
    }
    const lettering=document.createElement("canvas");lettering.width=lettering.height=512;
    const ink=lettering.getContext("2d")!;
    ink.fillStyle="#d8d6cb";ink.font="500 24px Helvetica";ink.textAlign="center";
    const label="INSTAX LENS 60mm    •    FOCUS RANGE 0.3m - ∞    •    ";
    Array.from(label).forEach((ch,i)=>{
      ink.save();ink.translate(256,256);ink.rotate(2*Math.PI*i/label.length);
      ink.fillText(ch,0,-216);ink.restore();
    });
    const print=new T.CanvasTexture(lettering);print.colorSpace=T.SRGBColorSpace;
    mesh(new T.PlaneGeometry(1.68,1.68),new T.MeshBasicMaterial({map:print,transparent:true,depthWrite:false}),lx,ly,1.60);
    const coating=new T.MeshPhysicalMaterial({color:0x142546,roughness:.12,metalness:.58,
      clearcoat:1,clearcoatRoughness:.07,iridescence:.58,iridescenceIOR:1.42});
    const optic=mesh(new T.SphereGeometry(.48,64,32),coating,lx,ly,1.65);optic.scale.z=.35;
    box(.51,.72,.18,-1.29,1.06,.52,edge);
    const diffuser=mat(0xe2ddc9,.22,.25);
    Object.assign(diffuser,finish("prism"),{bumpScale:.018});
    box(.44,.63,.024,-1.29,1.06,.703,cover);
    box(.42,.60,.08,-1.29,1.06,.63,diffuser);
    for(let j=0;j<11;j++)box(.39,.015,.015,-1.29,.81+j*.049,.68,aluminum,.005);
    box(.34,.27,.12,-1.78,1.06,.47,black);box(.24,.16,.05,-1.78,1.06,.55,glass);
    disk(.25,.14,-1.46,.22,.55,edge);disk(.16,.15,-1.46,.22,.60,black);
    text("instant",.84,.28,1.08,1.28,.528);text("MINI 90",.49,.14,1.21,1.07,.529);
    box(3.27,2.62,.12,-.08,-.17,-.52,rubber,.12);
    box(1.7,.58,.14,.12,.66,-.59,black);
    box(1.43,.39,.06,.12,.66,-.68,mat(0x50605a,.28,.39));
    text("10   AUTO",1.14,.23,.12,.66,-.715,true);
    box(1.49,.43,.018,.12,.66,-.725,cover);
    for(let i=0;i<4;i++){disk(.115,.09,-.53+i*.45,.13,-.62,dial);text(["−","+","L","D"][i],.12,.10,-.53+i*.45,.13,-.67,true);}
    box(.64,.72,.22,-1.53,1.12,-.52,edge,.18);
    box(.52,.59,.12,-1.53,1.12,-.66,black,.14);
    box(.31,.29,.055,-1.53,1.12,-.734,glass,.09);
    this.body.rotation.x=.16;
    this.body.updateMatrixWorld(true);
    const bounds=new T.Box3().setFromObject(this.body,true);
    this.restedTop=bounds.max.y;this.restedHeight=bounds.max.y-bounds.min.y;
  }
  resourceCounts(){
    const {geometries,textures}=this.renderer.info.memory;
    return {geometries,textures};
  }
  dispose(){
    if(this.disposed)return;
    this.disposed=true;
    const geometries=new Set<T.BufferGeometry>();
    const materials=new Set<T.Material>();
    const textures=new Set<T.Texture>();
    this.scene.traverse(object=>{
      if(!(object instanceof T.Mesh))return;
      geometries.add(object.geometry);
      for(const material of Array.isArray(object.material)?object.material:[object.material]){
        materials.add(material);
      }
    });
    for(const material of materials){
      for(const value of Object.values(material)){
        if(value instanceof T.Texture)textures.add(value);
      }
      material.dispose();
    }
    for(const geometry of geometries)geometry.dispose();
    for(const texture of textures)texture.dispose();
    this.scene.environment=null;
    this.envTarget.dispose();
    this.body.clear();
    this.scene.clear();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }
  draw(t:number,age:number,skin:string,stage:HTMLElement){
    if(this.disposed)return this.slotY;
    const w=stage.clientWidth,h=stage.clientHeight;
    const u=Math.min(1,Math.max(0,t/intro)),s=u*u*(3-2*u);
    const dip=recoil(age),key=[w,h,u,dip,skin].join();
    if(key===this.key)return this.slotY;
    this.key=key;
    const r=this.renderer;
    if(r.domElement.width!==w || r.domElement.height!==h)r.setSize(w,h,false);
    const half=2.2*h/w;this.eye.top=half;this.eye.bottom=-half;this.eye.updateProjectionMatrix();
    const body=this.body;
    body.rotation.order="XYZ";body.rotation.set(.16+.10*(1-s)+dip/30*.031,(1-s)*(-3*Math.PI),0);
    body.scale.setScalar(.55+.45*s);
    body.position.y=(.5-(.43+.460*s))*2*half-s*1.80-dip/1920*2*half;
    this.fill.color.set(skin==="noel"?0xffe4b8:skin==="rouge"?0xffd7cc:skin==="glass"?0xfff0dc:0xe8f0ff);
    r.domElement.style.opacity=String(Math.min(1,.12+t/.065));
    r.render(this.scene,this.eye);
    this.slotY=(1-this.slot.clone().applyMatrix4(body.matrixWorld).project(this.eye).y)*h/2;
    if(u===1 && dip===0){
      const bottom=-half-body.position.y;
      stage.dataset.visibleBodyFraction=String((this.restedTop-bottom)/this.restedHeight);
    }
    stage.dataset.cameraY=String((.5-body.position.y/(2*half))*h);
    return this.slotY;
  }
}
