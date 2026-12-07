import * as T from "three";

export interface Photo {
  id: string;
  imagePath: string;
  thumbPath: string;
  splatPath: string;
  frontCaption: string;
  backMessage: string;
  backStamp?: string;
  backHold?: "auto" | number;
  pivotOverride?: { uv: [number, number]; depthMode: string; depth?: number };
  pivot: [number, number, number];
  camera: {
    width: number;
    height: number;
    fx: number;
    fy: number;
    cx: number;
    cy: number;
  };
  depthMeters: { frontP05: number; subjectP50: number; farP90: number };
  motion: { maxYawDeg: number; maxPitchDeg: number; maxPitchUpDeg?: number };
}
export const W = 960,
  H = 1280;
const shaderHead =
  "precision highp float; precision highp int; precision highp sampler2D;\n";
const vertex =
  shaderHead +
  `
in vec3 position;
in uint instanceId;
uniform sampler2D points;
uniform mat3 orbit;
uniform vec3 pivot;
uniform vec4 lens;
out vec2 delta;
out vec4 ink;
void main(){
 int n=int(instanceId)*4;
 ivec2 uv=ivec2(n%2048,n/2048);
 vec4 p=texelFetch(points,uv,0);
 vec4 a=texelFetch(points,uv+ivec2(1,0),0);
 vec4 b=texelFetch(points,uv+ivec2(2,0),0);
 ink=vec4(texelFetch(points,uv+ivec2(3,0),0).rgb,p.w);
 vec3 q=orbit*(p.xyz-pivot)+pivot;
 if(q.z<0.001){gl_Position=vec4(2,2,2,1);return;}
 mat3 cov=mat3(a.x,a.y,a.z, a.y,a.w,b.x, a.z,b.x,b.y);
 vec3 jx=vec3(lens.x/q.z,0.,-lens.x*q.x/(q.z*q.z))*orbit;
 vec3 jy=vec3(0.,lens.y/q.z,-lens.y*q.y/(q.z*q.z))*orbit;
 float xx=dot(jx,cov*jx)+0.3, yy=dot(jy,cov*jy)+0.3, xy=dot(jx,cov*jy);
 float mid=(xx+yy)*0.5, diff=length(vec2((xx-yy)*0.5,xy));
 float angle=xy==0. ? (xx>=yy?0.:1.57079632679) : .5*atan(2.*xy,xx-yy);
 vec2 axis=vec2(cos(angle),sin(angle));
 delta=position.xy*3.5;
 vec2 px=q.xy/q.z*lens.xy+lens.zw+axis*sqrt(mid+diff)*delta.x+vec2(-axis.y,axis.x)*sqrt(max(0.3,mid-diff))*delta.y;
 gl_Position=vec4(px/vec2(960.,1280.)*vec2(2.,-2.)+vec2(-1,1),0.,1.);
}`;
const fragment =
  shaderHead +
  `
in vec2 delta; in vec4 ink; out vec4 outColor;
void main(){float a=ink.a*exp(-0.5*dot(delta,delta)); if(a<0.00392)discard;outColor=vec4(ink.rgb*a,a);}`;

// Positive camera depths have the same ordering as their IEEE-754 bit patterns.
// Invert the ordered float key for descending depth. Equal keys retain PLY order.
class DepthOrder {
  keys: Uint32Array;
  depths: Float32Array;
  tmp: Uint32Array;
  out: Uint32Array;
  lo = new Uint32Array(65536);
  hi = new Uint32Array(65536);
  constructor(n: number) {
    this.depths = new Float32Array(n);
    this.keys = new Uint32Array(this.depths.buffer);
    this.tmp = new Uint32Array(n);
    this.out = new Uint32Array(n);
  }
  update(xyz: Float32Array, m: number[]) {
    const { depths, keys, lo, hi, tmp, out } = this;
    lo.fill(0);
    hi.fill(0);
    // The pivot adds one constant translation to all depths; omit it for ordering.
    for (let i = 0, j = 0; i < out.length; i++, j += 3) {
      depths[i] = xyz[j] * m[2] + xyz[j + 1] * m[5] + xyz[j + 2] * m[8];
      const bits = keys[i];
      const k = (keys[i] = (bits >>> 31 ? bits : ~bits ^ 0x80000000) >>> 0);
      lo[k & 65535]++;
      hi[k >>> 16]++;
    }
    for (const hist of [lo, hi]) {
      let sum = 0;
      for (let i = 0; i < hist.length; i++) {
        const count = hist[i];
        hist[i] = sum;
        sum += count;
      }
    }
    for (let i = 0; i < out.length; i++) tmp[lo[keys[i] & 65535]++] = i;
    for (let i = 0; i < out.length; i++) {
      const j = tmp[i];
      out[hi[keys[j] >>> 16]++] = j;
    }
  }
}

const activePack = typeof location !== "undefined" ? new URLSearchParams(location.search).get("pack") : null;
if (activePack && !/^[a-z0-9_-]+$/i.test(activePack)) {
  throw new Error(`Invalid pack name: ${activePack}`);
}
export const packName = activePack;
export const assetBase = import.meta.env.BASE_URL + (activePack ? `packs/${activePack}/` : "pack/");
async function readCloud(p: Photo) {
  const response = await fetch(assetBase + p.splatPath);
  if (!response.ok) throw Error(p.splatPath + " " + response.status);
  const buffer = await response.arrayBuffer(),
    header = new TextDecoder().decode(buffer.slice(0, 65536));
  const end = header.indexOf("end_header\n") + 11,
    n = Number(header.match(/element vertex (\d+)/)?.[1]);
  const fields = [
    ...header.slice(0, end).matchAll(/property float (\w+)/g),
  ].map((x) => x[1]);
  const names =
    "x y z f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3".split(
      " ",
    );
  if (
    end < 11 || !header.startsWith("ply\nformat binary_little_endian 1.0\n") || !n ||
    fields.length !== new Set(fields).size ||
    (header.slice(0,end).match(/^element /gm) || []).length !== 1 ||
    (header.slice(0,end).match(/^property /gm) || []).length !== fields.length ||
    names.some((k) => !fields.includes(k)) ||
    end + n * fields.length * 4 !== buffer.byteLength
  )
    throw Error("Unsupported PLY: " + p.id);
  const f = Object.fromEntries(names.map((k) => [k, fields.indexOf(k)]));
  const coords = [f.x, f.y, f.z], dc = [f.f_dc_0,f.f_dc_1,f.f_dc_2];
  const sh = fields.flatMap((name,i) => name.startsWith("f_rest_") ? [i] : []);
  const data = new Float32Array(buffer.slice(end)),
    xyz = new Float32Array(n * 3);
  const h = Math.ceil((n * 4) / 2048),
    packed = new Float32Array(2048 * h * 4);
  for (let i = 0, j = 0; i < n; i++, j += fields.length) {
    if (sh.some(k => data[j+k] !== 0)) throw Error("Unsupported nonzero higher-order SH: " + p.id);
    const u = i * 16;
    for (let k = 0; k < 3; k++) {
      xyz[i * 3 + k] = packed[u + k] = data[j + coords[k]];
      const srgb = T.MathUtils.clamp(
        0.5 + 0.28209479177387814 * data[j + dc[k]],
        0,
        1,
      );
      packed[u + 12 + k] = srgb <= .04045 ? srgb / 12.92 : ((srgb + .055) / 1.055) ** 2.4;
    }
    packed[u + 3] = 1 / (1 + Math.exp(-data[j + f.opacity]));
    let w = data[j + f.rot_0],
      x = data[j + f.rot_1],
      y = data[j + f.rot_2],
      z = data[j + f.rot_3];
    const norm = Math.hypot(w, x, y, z) || 1;
    w /= norm;
    x /= norm;
    y /= norm;
    z /= norm;
    const sx = Math.exp(2 * data[j + f.scale_0]),
      sy = Math.exp(2 * data[j + f.scale_1]),
      sz = Math.exp(2 * data[j + f.scale_2]);
    const a = 1 - 2 * (y * y + z * z),
      b = 2 * (x * y - w * z),
      c = 2 * (x * z + w * y);
    const d = 2 * (x * y + w * z),
      e = 1 - 2 * (x * x + z * z),
      g = 2 * (y * z - w * x);
    const l = 2 * (x * z - w * y),
      m = 2 * (y * z + w * x),
      o = 1 - 2 * (x * x + y * y);
    packed.set(
      [
        a * a * sx + b * b * sy + c * c * sz,
        a * d * sx + b * e * sy + c * g * sz,
        a * l * sx + b * m * sy + c * o * sz,
        d * d * sx + e * e * sy + g * g * sz,
        d * l * sx + e * m * sy + g * o * sz,
        l * l * sx + m * m * sy + o * o * sz,
      ],
      u + 4,
    );
  }
  const tex = new T.DataTexture(packed, 2048, h, T.RGBAFormat, T.FloatType);
  tex.needsUpdate = true;
  const order = new DepthOrder(n),
    attr = new T.InstancedBufferAttribute(order.out, 1).setUsage(
      T.DynamicDrawUsage,
    );
  attr.gpuType = T.IntType;
  const plane = new T.PlaneGeometry(2,2);
  const geom = new T.InstancedBufferGeometry();
  geom.index = plane.index;
  geom.setAttribute("position", plane.attributes.position);
  geom.setAttribute("instanceId", attr);
  geom.instanceCount = n;
  return { xyz, tex, order, attr, geom, n };
}
export function crop(p: Photo, zoom: number) {
  const c = p.camera,
    s = Math.max(W / c.width, H / c.height) * zoom;
  return new T.Vector4(
    c.fx * s,
    c.fy * s,
    W / 2 + (c.cx - c.width / 2) * s,
    H / 2 + (c.cy - c.height / 2) * s,
  );
}
export class Ewa {
  renderer = new T.WebGLRenderer({
    alpha: false,
    antialias: false,
    powerPreference: "high-performance",
    preserveDrawingBuffer: true,
  });
  target = new T.WebGLRenderTarget(W, H, {
    depthBuffer: false,
    type: T.HalfFloatType,
    minFilter: T.LinearFilter,
    magFilter: T.LinearFilter,
  });
  cache = new Map<string, Promise<Awaited<ReturnType<typeof readCloud>>>>();
  clouds = new Map<string, Awaited<ReturnType<typeof readCloud>>>();
  scene = new T.Scene();
  camera = new T.Camera();
  screen = new T.Scene();
  mesh: T.Mesh;
  uniforms = {
    points: { value: null as T.Texture | null },
    orbit: { value: new T.Matrix3() },
    pivot: { value: new T.Vector3() },
    lens: { value: new T.Vector4() },
  };
  backing = {value:null as T.Texture|null};
  soft = {value:0};
  sourceUV = {value:new T.Vector4()};
  backgrounds=new Map<string,T.Texture>();
  diagnostic = { value: 0 };
  constructor() {
    const r = this.renderer;
    r.setSize(W, H, false);
    r.setClearColor(0, 0);
    const plane = new T.PlaneGeometry(2, 2);
    const gl = r.getContext();
    r.setRenderTarget(this.target);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      r.setRenderTarget(null);
      this.target.dispose();
      this.target = new T.WebGLRenderTarget(W,H,{type:T.UnsignedByteType,depthBuffer:false});
      r.setRenderTarget(this.target);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
        throw Error("WebGL framebuffer unavailable");
    }
    r.setRenderTarget(null);
    const mat = new T.RawShaderMaterial({
      glslVersion: T.GLSL3,
      vertexShader: vertex,
      fragmentShader: fragment,
      uniforms: this.uniforms,
      side: T.DoubleSide,
      forceSinglePass: true,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: T.CustomBlending,
      blendSrc: T.OneFactor,
      blendDst: T.OneMinusSrcAlphaFactor,
    });
    const mesh = this.mesh = new T.Mesh(new T.InstancedBufferGeometry(), mat);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    const resolve = new T.RawShaderMaterial({
      glslVersion: T.GLSL3,
      uniforms: {
        ink: { value: this.target.texture },
        inspect: this.diagnostic, backing:this.backing, soft:this.soft, sourceUV:this.sourceUV,
      },
      vertexShader:
        shaderHead +
        "in vec3 position;in vec2 uv;out vec2 v;void main(){v=uv;gl_Position=vec4(position,1.);}",
      fragmentShader:
        shaderHead +
        `
   uniform sampler2D backing;uniform int soft;uniform vec4 sourceUV;uniform sampler2D ink;uniform int inspect;in vec2 v;out vec4 pixel;
   vec3 sRGBToLinear(vec3 c){
     return mix(c/12.92,pow((c+.055)/1.055,vec3(2.4)),greaterThan(c,vec3(.04045)));
   }
   vec3 linearToSRGB(vec3 c){
     return mix(12.92*c,1.055*pow(max(c,vec3(0.)),vec3(1./2.4))-.055,greaterThan(c,vec3(.0031308)));
   }
   void main(){
     vec4 c=texture(ink,v);
     float rawAlpha=c.a;
     if(inspect==2){pixel=vec4(vec3(rawAlpha),1.);return;}
     bool covered=rawAlpha>0.;
     vec3 rgb=c.rgb/max(c.a,1e-6);
     if(rawAlpha<.035){
       vec4 sum=vec4(0.);
       for(int x=-2;x<=2;x++)for(int y=-2;y<=2;y++){
         vec2 offset=vec2(x,y);
         vec4 q=texture(ink,v+offset/vec2(textureSize(ink,0)));
         sum+=q*(exp(-dot(offset,offset)*.5)*smoothstep(.12,.6,q.a));
       }
       if(sum.a>1e-5){
         covered=true;
         rgb=mix(sum.rgb/sum.a,rgb,smoothstep(0.,.035,rawAlpha));
       }
     }
     if(inspect==3){pixel=vec4(vec3(covered?1.:0.),1.);return;}
     if(soft==1){
       vec3 bgLinear=sRGBToLinear(texture(backing,(v-.5)*sourceUV.xy+sourceUV.zw).rgb);
       rgb=mix(bgLinear,rgb,smoothstep(.005,.12,rawAlpha));
       rgb*=1.-.035*smoothstep(.32,.7,length(v-.5));
     }
     pixel=vec4(inspect==1 && rawAlpha<.12?vec3(1.,.1,.55):linearToSRGB(rgb),1.);
   }`,
    });
    const screen = new T.Mesh(plane, resolve);
    screen.frustumCulled = false;
    this.screen.add(screen);
  }
  setInteractiveResolution(compact: boolean) {
    const width = compact ? 720 : W, height = compact ? 960 : H;
    if (this.target.width === width) return;
    this.target.setSize(width, height);
    this.renderer.setSize(width, height, false);
  }
  disposeCloud(id: string) {
    const c = this.clouds.get(id);
    this.backgrounds.get(id)?.dispose(); this.backgrounds.delete(id);
    c?.geom.dispose();
    c?.tex.dispose();
    if(c && this.uniforms.points.value === c.tex) this.uniforms.points.value = null;
    this.clouds.delete(id);
    this.cache.delete(id);
  }
  load(p: Photo) {
    const hit = this.clouds.get(p.id);
    if(hit){this.clouds.delete(p.id);this.clouds.set(p.id,hit);return Promise.resolve(hit);}
    let promise = this.cache.get(p.id);
    if (!promise) {
      promise = Promise.all([readCloud(p), p.thumbPath?this.background(p):Promise.resolve(null)])
        .then(([cloud,bg])=>{if(bg)this.backgrounds.set(p.id,bg);return cloud;})
        .then((c) => {
          while(this.clouds.size >= 2) this.disposeCloud(this.clouds.keys().next().value!);
          this.clouds.set(p.id, c);
          return c;
        })
        .catch((e) => {
          this.cache.delete(p.id);
          throw e;
        });
      this.cache.set(p.id, promise);
    }
    return promise;
  }
  async background(p:Photo){
    const img=new Image(); img.src=assetBase+p.thumbPath; await img.decode();
    const canvas=document.createElement("canvas"); canvas.width=img.width; canvas.height=img.height;
    const ctx=canvas.getContext("2d")!;
    ctx.drawImage(img,0,0); ctx.filter="blur(9px)";
    ctx.drawImage(img,-8,-8,img.width+16,img.height+16);
    return new T.CanvasTexture(canvas);
  }
  render(p: Photo, yaw: number, pitch: number, zoom: number, inspect: boolean | number = false, options?:{subject:number[], depth:number, base:number, soft:boolean}) {
    const c = this.clouds.get(p.id)!;
    const cy = Math.cos(yaw),
      sy = Math.sin(yaw),
      cx = Math.cos(pitch),
      sx = Math.sin(pitch);
    const u = this.uniforms;
    u.orbit.value.set(cy, 0, -sy, sx * sy, cx, sx * cy, cx * sy, -sx, cx * cy);
    u.pivot.value.fromArray(p.pivot);
    u.lens.value.copy(crop(p, zoom));
    this.soft.value=Number(!!options?.soft);
    this.backing.value=this.backgrounds.get(p.id)??null;
    if(options){
      const anchor=new T.Vector3().fromArray(options.subject);
      const pivot=u.pivot.value.copy(anchor).multiplyScalar(options.depth/anchor.z);
      const moved=anchor.clone().sub(pivot).applyMatrix3(u.orbit.value).add(pivot);
      const home=crop(p,options.base), lens=u.lens.value;
      lens.z=home.z+home.x*anchor.x/anchor.z-lens.x*moved.x/moved.z;
      lens.w=home.w+home.y*anchor.y/anchor.z-lens.y*moved.y/moved.z;
      const c=p.camera, scale=lens.x/c.fx;
      this.sourceUV.value.set(W/(scale*c.width),H/(scale*c.height),
        (c.cx+(W/2-lens.z)/scale)/c.width,1-(c.cy+(H/2-lens.w)/scale)/c.height);
    }
    u.points.value = c.tex;
    c.order.update(c.xyz, u.orbit.value.elements);
    c.attr.needsUpdate = true;
    this.mesh.geometry = c.geom;
    this.diagnostic.value = Number(inspect);
    const r = this.renderer;
    r.setRenderTarget(this.target);
    r.render(this.scene, this.camera);
    r.setRenderTarget(null);
    r.render(this.screen, this.camera);
    return r.domElement;
  }
}
