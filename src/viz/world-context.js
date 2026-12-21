// Reference geography only. Reef dots are approximate site locations; dashed lines
// are schematic connections, not an animal's telemetry, a forecast, or model inputs.
import { C, rgba } from './palette.js';
import { BASIN_CURRENTS, BASIN_PLASTIC, SOUTH_MIGRATIONS } from './basin-context.js';

const unesco = id => `https://whc.unesco.org/en/list/${id}/`;
const noaa = slug => `https://www.fisheries.noaa.gov/species/${slug}`;
const reef = (name, point, id) => ({name, point, url:unesco(id)});
export const WORLD_REEFS = [
  reef('Belize Barrier Reef',[-87.83,17.3],764),
  reef('Great Barrier Reef',[148.25,-18.65],154),
  reef('Tubbataha Reefs',[119.88,8.93],653),
  reef('Aldabra Atoll',[46.36,-9.41],185),
  reef('Sanganeb Atoll',[37.45,19.73],262),
  reef('New Caledonia lagoons',[165.4,-21.6],1115),
  reef('Ningaloo Reef',[113.68,-22.7],1369),
  reef('Phoenix Islands reefs',[-171.7,-3.9],1325),
];
export const WORLD_MIGRATIONS = [
  {name:'Humpback · Alaska–Hawaiʻi', url:noaa('humpback-whale'), kind:'whale',
   points:[[-143,57],[-146,49],[-151,39],[-154,28],[-156.7,20.8]]},
  {name:'Humpback · Northwest Atlantic', url:noaa('humpback-whale'), kind:'whale',
   points:[[-68,42],[-67,38],[-66,34],[-66.1,26],[-67.5,21.5],[-68.5,20.1]]},
  {name:'Gray whale · Eastern North Pacific', url:noaa('gray-whale'), kind:'whale',
   points:[[-167,55],[-159,54],[-149,55],[-139,55.4],[-132,50],[-126.3,44],[-124.2,38],[-120.5,32.5],[-116,27.5],[-113.7,25.3]]},
  {name:'Leatherback · Nova Scotia–Caribbean', url:noaa('leatherback-turtle/management'), kind:'turtle',
   points:[[-60,43],[-62.5,39],[-62.5,34],[-61.4,27],[-60.6,20],[-59.4,14],[-60.3,10.9]]},
  ...SOUTH_MIGRATIONS,
  {name:'Leatherback · Eastern Pacific', url:noaa('leatherback-turtle/management'), kind:'turtle',
   points:[[-85.95,10],[-88,6],[-93,3],[-99,-1],[-106,-6]]},
];
const isWorld = v => v.pane.kind !== 'overview' && v.cam.proj !== 'region';
const wrap = (points) => {
  const segs=points.slice(1).map((p,i)=>{
    const sample=window.d3.geoInterpolate(points[i],p);
    return {sample,length:sample.distance};
  }).filter(s=>s.length>1e-6);
  const length=segs.reduce((x,y)=>x+y.length,0);
  return {line:{type:'LineString',coordinates:points}, at(t) {
    let d=t*length;
    for(const {sample,length:l} of segs){if(d<=l)return sample(d/l);d-=l;}
    return points.at(-1);
  }};
};
const make = items=>items.map(r=>({...r,...wrap(r.points)}));
const routes=make(WORLD_MIGRATIONS), currents=make(BASIN_CURRENTS), plastic=make(BASIN_PLASTIC);
const inPane = (p,v,pad=0) => p && p[0]>=v.clip.x+pad && p[0]<=v.clip.x+v.clip.w-pad && p[1]>=v.clip.y+pad && p[1]<=v.clip.y+v.clip.h-pad;
function label(ctx,v,point,name,color,used,dy=-8) {
  if(!inPane(point,v,9))return;
  const x=point[0]+6, y=point[1]+dy, w=ctx.measureText(name).width;
  if(x+w>v.clip.x+v.clip.w-5 || y<v.clip.y+12 || used.some(b=>b[0]<x+w+5&&b[1]>x-5&&Math.abs(b[2]-y)<15))return;
  ctx.strokeStyle=C.space;ctx.lineWidth=3;ctx.strokeText(name,x,y);
  ctx.fillStyle=color;ctx.fillText(name,x,y);
  used.push([x,x+w,y]);
}
const sea='#79bed8', turtle='#aadd85', whale='#d9b5f2';
const arrow = (ctx,v,step,phase,size) => {
  const aa=v.pt(...step.at(phase)), bb=v.pt(...step.at(Math.min(0.999,phase+0.005)));
  if(!inPane(aa,v,4)||!inPane(bb,v,4)||Math.hypot(bb[0]-aa[0],bb[1]-aa[1])>22)return;
  const a=Math.atan2(bb[1]-aa[1],bb[0]-aa[0]);ctx.beginPath();
  ctx.moveTo(aa[0]-size*Math.cos(a-.55),aa[1]-size*Math.sin(a-.55));ctx.lineTo(...aa);
  ctx.lineTo(aa[0]-size*Math.cos(a+.55),aa[1]-size*Math.sin(a+.55));ctx.stroke();
};
export function worldContextLayer(app) {
  const drawLine=(ctx,v,item,color,width,opacity,dash)=>{
    const path=v.pathFor(ctx);ctx.setLineDash(dash);ctx.beginPath();path(item.line);
    ctx.lineWidth=width+2;ctx.strokeStyle=rgba(C.space,.72*opacity);ctx.stroke();
    ctx.lineWidth=width;ctx.strokeStyle=rgba(color,opacity);ctx.stroke();ctx.setLineDash([]);
  };
  return {
    id:'world-context',
    data(ctx,v) {
      if(!isWorld(v))return;
      const s=app.store.get(), labels=[], on=k=>s.layers[k] ? s.opacity[k] : 0;
      ctx.font=`600 ${v.pane.rect.w<600?10:12}px system-ui`;
      ctx.lineJoin='round';ctx.lineCap='round';
      const names=[];
      if(on('worldCurrents'))for(const r of currents) {
        drawLine(ctx,v,r,sea,1.25,.56*on('worldCurrents'),[]);
        for(const n of [.23,.53,.83])arrow(ctx,v,r,n,5);
        if(['Gulf Stream','Kuroshio Current','Agulhas Current','Peru (Humboldt) Current','Antarctic Circumpolar Current'].includes(r.name))
          names.push([r,sea,14]);
      }
      if(on('worldPlastic'))for(const r of plastic) {
        drawLine(ctx,v,r,C.plasticHead,2.2,.82*on('worldPlastic'),[2,5]);
        names.push([r,C.plasticHead,-10]);
      }
      if(on('worldMigration'))for(const r of routes) {
        const color=r.kind==='turtle'?turtle:whale;
        drawLine(ctx,v,r,color,2.2,.92*on('worldMigration'),[7,4]);
        ctx.globalAlpha=on('worldMigration');
        for(const e of [r.points[0],r.points.at(-1)]) {
          const q=v.pt(...e);if(!inPane(q,v))continue;
          ctx.beginPath();ctx.arc(q[0],q[1],3.2,0,Math.PI*2);ctx.fillStyle=color;ctx.fill();
        }
        ctx.globalAlpha=1;names.unshift([r,color,-8]);
      }
      if(on('worldReefs')) {
        ctx.globalAlpha=on('worldReefs');
        for(const r of WORLD_REEFS) {
          const q=v.pt(...r.point);if(!inPane(q,v))continue;
          ctx.beginPath();ctx.arc(q[0],q[1],4.3,0,Math.PI*2);ctx.fillStyle=C.space;ctx.fill();
          ctx.lineWidth=1.6;ctx.strokeStyle=C.coral;ctx.stroke();
          label(ctx,v,q,r.name,C.coral,labels,13);
        }
        ctx.globalAlpha=1;
      }
      for(const [r,color,dy] of names)for(const t of [.48,.28,.72,.14,.89]){
        const n=labels.length;label(ctx,v,v.pt(...r.at(t)),r.name,color,labels,dy);if(labels.length>n)break;
      }
    },
    fx(ctx,v,now) {
      if(!isWorld(v)||app.reducedMotion||v.moving)return;
      const {layers,opacity}=app.store.get();
      if(layers.worldCurrents&&opacity.worldCurrents>0)currents.forEach((r,i)=>{
        ctx.strokeStyle=rgba(sea,0.83*opacity.worldCurrents);ctx.lineWidth=1.5;
        for(const d of [0,.5])arrow(ctx,v,r,(now/6200+i*.11+d)%1,7);
      });
      if(layers.worldPlastic&&opacity.worldPlastic>0)plastic.forEach((r,i)=>{
        ctx.fillStyle=rgba(C.plasticHead,0.92*opacity.worldPlastic);
        for(const d of [0,.32,.65]) {
          const p=v.pt(...r.at((now/9700+i*.19+d)%1));if(!inPane(p,v))continue;
          ctx.beginPath();ctx.arc(p[0],p[1],2.6,0,Math.PI*2);ctx.fill();
        }
      });
    },
  };
}
