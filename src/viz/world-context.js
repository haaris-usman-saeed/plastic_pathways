// Reference geography only. Reef dots are approximate site locations; dashed lines
// are schematic connections, not an animal's telemetry, a forecast, or model inputs.
import { C, rgba } from './palette.js';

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
  {name:'Leatherback · Eastern Pacific', url:noaa('leatherback-turtle/management'), kind:'turtle',
   points:[[-85.95,10],[-88,6],[-93,3],[-99,-1],[-106,-6]]},
];
const isWorld = v => v.pane.kind !== 'overview' && v.cam.proj !== 'region';
const routes = WORLD_MIGRATIONS.map(route=>({...route,line:{type:'LineString',coordinates:route.points}}));
const inPane = (p,v,pad=0) => p && p[0]>=v.clip.x+pad && p[0]<=v.clip.x+v.clip.w-pad && p[1]>=v.clip.y+pad && p[1]<=v.clip.y+v.clip.h-pad;
function label(ctx,v,point,name,color,used,dy=-8) {
  if(!inPane(point,v,9))return;
  const x=point[0]+6, y=point[1]+dy, w=ctx.measureText(name).width;
  if(x+w>v.clip.x+v.clip.w-5 || y<v.clip.y+12 || used.some(b=>b[0]<x+w+5&&b[1]>x-5&&Math.abs(b[2]-y)<15))return;
  ctx.strokeStyle=C.space;ctx.lineWidth=3;ctx.strokeText(name,x,y);
  ctx.fillStyle=color;ctx.fillText(name,x,y);
  used.push([x,x+w,y]);
}
export function worldContextLayer(app) {
  return {
    id:'world-context',
    data(ctx,v) {
      if(!isWorld(v))return;
      const s=app.store.get(), labels=[], path=v.pathFor(ctx);
      ctx.font=`${v.pane.rect.w<600?10:11}px system-ui`;
      ctx.lineJoin='round'; ctx.lineCap='round';
      if(s.layers.worldMigration && s.opacity.worldMigration>0) {
        for(const r of routes) {
          const color=r.kind==='turtle'?C.turtle2:C.current;
          ctx.beginPath();path(r.line);
          ctx.setLineDash([4,4]);ctx.strokeStyle=rgba(color,0.88*s.opacity.worldMigration);
          ctx.lineWidth=1.7;ctx.stroke();ctx.setLineDash([]);
          ctx.globalAlpha=s.opacity.worldMigration;
          for(const e of [r.points[0],r.points.at(-1)]) {
            const q=v.pt(...e);if(!inPane(q,v))continue;
            ctx.beginPath();ctx.arc(q[0],q[1],2.6,0,Math.PI*2);ctx.fillStyle=color;ctx.fill();
          }
          const points=[r.points[Math.floor(r.points.length/2)],r.points[0],r.points.at(-1)];
          for(const p of points) {const q=v.pt(...p);const n=labels.length;label(ctx,v,q,r.name,color,labels,-9);if(labels.length>n)break;}
          ctx.globalAlpha=1;
        }
      }
      if(s.layers.worldReefs && s.opacity.worldReefs>0) {
        ctx.globalAlpha=s.opacity.worldReefs;
        for(const r of WORLD_REEFS) {
          const q=v.pt(...r.point);if(!inPane(q,v))continue;
          ctx.beginPath();ctx.arc(q[0],q[1],4.3,0,Math.PI*2);ctx.fillStyle=C.space;ctx.fill();
          ctx.lineWidth=1.6;ctx.strokeStyle=C.coral;ctx.stroke();
          label(ctx,v,q,r.name,C.coral,labels,13);
        }
        ctx.globalAlpha=1;
      }
    },
  };
}
