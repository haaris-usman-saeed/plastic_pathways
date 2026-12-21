import { h, MON, MONTHS, dayLabel, pctSmart, sig } from './dom.js';
import { applyTheme, THEMES, TYPE } from '../viz/palette.js';
import { BASIN_SOURCES } from '../viz/basin-context.js';
import { WORLD_REEFS, WORLD_MIGRATIONS } from '../viz/world-context.js';
import { MONTH_START, encounterBreakdown } from '../model/plan.js';
import { srcLabel } from './panels.js';

export function activeWindows(rec, month) {
  const lo = MONTH_START[month], hi = (MONTH_START[month + 1] ?? 366) - 1;
  return (rec?.ccw?.windows || []).filter(w => w.end_day >= w.start_day ? w.start_day <= hi && w.end_day >= lo : w.start_day <= hi || w.end_day >= lo);
}

export function updateMapFields(app) {
  const {D, map, view:v, store} = app;
  if (!map.gl) return;
  const s = store.get();
  const f = new Uint8Array(D.nCells * 4), hb = new Uint8Array(D.nCells);
  const [lo,hi] = v.densityDomain;
  const [a,b,c] = v.compare ? [v.compare.baseline,v.compare.plan,v.compare.avoided] : [v.density];
  const max = x => x?.reduce((m,n)=>Number.isFinite(n) ? Math.max(m,n):m,0) || 1;
  const ov = max(v.overlap), hab=max(v.habitat);
  const norm = x => x > lo ? Math.round(255 * Math.max(0,Math.min(1,Math.log(x/lo)/Math.log(hi/lo)))) : 0;
  for (let i=0;i<D.nCells;i++) {
    f[4*i]=norm(a?.[i]); f[4*i+1]=norm(b?.[i]); f[4*i+2]=norm(c?.[i]);
    f[4*i+3]=Math.round(255*Math.sqrt((v.overlap?.[i] || 0)/ov));
    hb[i]=Math.round(255*Math.sqrt((v.habitat?.[i] || 0)/hab));
  }
  map.gl.setField(f,D.g.nx,D.g.ny); map.gl.setHabitat(hb,D.g.nx,D.g.ny);
  if (app.currentTextureMonth !== s.month) {
    const cur=D.cur, n=cur.nx*cur.ny, vox=new Uint8Array(n*4);
    for(let i=0;i<n;i++) {
      const j=s.month*n+i;
      vox[4*i]=Math.min(255,Math.round(255*Math.hypot(cur.u[j],cur.v[j])/1.2)) || 0;
      vox[4*i+1]=cur.filled[i] > 0.5 ? 255 : 0;
    }
    map.gl.setCurrents(vox,cur.nx,cur.ny);
    app.currentTextureMonth=s.month;
  }
}

const names = {density:'Plastic afloat',currents:'Current tracers',tracks:'Drift tracks',sources:'River outlets',reefs:'Reef footprints',turtles:'Turtle habitat',overlap:'Overlap with habitat',coverage:'Where currents were gap-filled',worldReefs:'Global coral sites',worldMigration:'Migration corridors',worldPlastic:'Plastic drift (illustrative)',worldCurrents:'Basin currents (schematic)'};
const zones = {'Full model region':null, 'Gulf of Mexico':[-89,24,1.8], 'Caribbean Sea':[-74,17,1.8], 'Western Atlantic':[-65,30,1.7]};
const single = {id:'main',sel:0};
const baseline = {id:'a',sel:0,title:'Without intervention'}, action={id:'b',sel:1,title:'With this plan'}, avoided={id:'b',sel:2,title:'Plastic prevented'};
const coords = ([lon,lat]) => `${Math.abs(lat).toFixed(2)}° ${lat < 0 ? 'S':'N'} · ${Math.abs(lon).toFixed(2)}° ${lon < 0 ? 'W':'E'}`;

export function installAtlasTools(app) {
  const {D, map, store} = app;
  const mount = document.querySelector('.map-ui');
  const root = document.querySelector('#app');
  const pick = (label, options, onChange) => {
    const el = h('select',{'aria-label':label,onchange:e=>onChange(e.target.value)},...Object.entries(options).map(([value,name])=>h('option',{value},name)));
    return el;
  };
  const field=(title,el)=>h('label.at-field',{},h('span',{},title),el);
  const projection=pick('Map projection',{globe:'Globe',world:'World',region:'Region'},v=>{
    if(v==='region') app.enterRegion();
    else { map.flyTo({proj:v,lon:v==='world' ? 0 : map.domainCenter[0],lat:v==='world' ? 0 : 21,z:1}); }
  });
  app.enterRegion = () => {map.setProjection('region');map.focusRegion();};
  const spin=h('button.at-btn',{type:'button',onclick:()=> map.spin ? map.stopSpin() : map.startSpin()},'Pause rotation');
  const syncSpin = () => {spin.hidden=app.reducedMotion || map.proj!=='globe';spin.textContent=map.spin?'Pause rotation':'Spin globe';};
  map.on('spin',syncSpin);
  map.on('projection',p=>{projection.value=p;syncSpin(); layout(store.get());});
  syncSpin();
  const panel=h('button.at-btn',{type:'button','aria-controls':'column','aria-expanded':'true',onclick:()=>{
    const hide=root.classList.toggle('panel-closed'); panel.textContent=hide?'Show panel':'Hide panel';
    panel.setAttribute('aria-expanded',String(!hide)); app.applyInset?.();
  }},'Hide panel');
  const region=pick('Region shortcut',{'':'Jump to…',...Object.fromEntries(Object.keys(zones).map(k=>[k,k]))},v=>{
    if(!v)return;
    const x=zones[v];if(!x)app.enterRegion(); else map.flyTo({proj:'region',lon:x[0],lat:x[1],z:x[2]});
    region.value='';
  });
  const search=h('input',{type:'search',list:'atlas-places',placeholder:'River, habitat or region','aria-label':'Search the atlas'});
  const places=new Map(Object.entries(zones).map(([k,v])=>[k,()=>{if(v)map.flyTo({proj:'region',lon:v[0],lat:v[1],z:v[2]});else app.enterRegion();}]));
  D.model.sources.forEach((r,i)=>places.set(`${r.name || (r.country ? r.country + ' outlet' : 'River')} · ${r.source_id || i}`,()=>{
    if(store.get().ui!=='explore')app.enterExplore('pathways');
    if(!['pathways','sources'].includes(store.get().mode))app.setMode('pathways');
    if(store.get().source!==i)app.selectSource(i);else map.flyTo({proj:'region',lon:r.release_lon,lat:r.release_lat,z:1.8});
  }));
  D.model.receptors.forEach(r=>places.set(r.name || r.id,()=>{if(store.get().ui!=='explore')app.enterExplore('exposure');else app.setMode('exposure');app.selectReceptor(r.id);}));
  const placesList=h('datalist#atlas-places',{},...[...places.keys()].map(value=>h('option',{value})));
  const searchStatus=h('small.at-searchstatus',{'aria-live':'polite'});
  const form=h('form.at-search',{onsubmit:e=>{
    e.preventDefault();const query=search.value.trim().toLowerCase();if(!query)return;
    const all=[...places.keys()];const exact=all.find(k=>k.toLowerCase()===query);const matches=all.filter(k=>k.toLowerCase().includes(query));
    const match=exact || (matches.length===1?matches[0]:null);
    if(match){places.get(match)();search.value=match;searchStatus.textContent='';}
    else searchStatus.textContent=matches.length?'Choose a more specific match.':'No matching river, habitat or region.';
  }},search,placesList,h('button.at-btn',{type:'submit'},'Go'),searchStatus);
  const compare=pick('Compare maps',{swipe:'Swipe',split:'Side by side',avoided:'Side by side: plastic prevented',single:'Plan only'},v=>store.set({comparison:v}));
  const comparison=field('Plan comparison',compare);
  const mini=h('input',{type:'checkbox',onchange:e=>store.set({overview:e.target.checked})});
  let theme='atlas',type='atlas';
  const themeSelect=pick('Colour theme',Object.fromEntries(Object.entries(THEMES).map(([k,v])=>[k,v.label])),v=>{theme=v;applyTheme(theme,type);});
  const typeSelect=pick('Map and interface fonts',Object.fromEntries(Object.entries(TYPE).map(([k,v])=>[k,v.label])),v=>{type=v;applyTheme(theme,type);});
  const base=pick('Basemap',{original:'Flat atlas',planetary:'Planetary',bathymetric:'Bathymetric',scientific:'Scientific',circulation:'Surface circulation'},v=>{app.basemapChosen=true;map.setLook({basemap:v});});
  base.value=map.look.basemap; base.disabled=!map.gl;
  // the story may change the basemap scene by scene until the visitor picks one
  app.setBasemap=(v)=>{if(app.basemapChosen||!map.gl||map.look.basemap===v)return;map.setLook({basemap:v});base.value=v;};
  const effects=Object.entries({relief:'Relief',lighting:'Globe lighting',atmosphere:'Atmosphere'}).map(([k,name])=>{
    const e=h('input',{type:'checkbox',onchange:ev=>map.setLook({[k]:ev.target.checked})});e.checked=map.look[k];e.disabled=!map.gl;
    return h('label.at-check',{},e,name);
  });
  const appearance=h('details.at-menu',{},h('summary',{},h('span.long',{},'Map settings'),h('span.short',{'aria-hidden':'true'},'Map')),h('div.at-menu-body',{},
    field('Region shortcut',region),form, comparison, h('label.at-check',{},mini,'Overview globe'),
    field('Colour theme',themeSelect),field('Fonts',typeSelect),field('Basemap',base),...effects,
    !map.gl ? h('small',{},'WebGL unavailable. Using the flat atlas fallback.') : null));
  const toggles = new Map();
  const worldControls=[];
  const layerControls=Object.entries(names).map(([k,name])=>{
    const input=h('input',{type:'checkbox',onchange:e=>store.set(s=>({layers:{...s.layers,[k]:e.target.checked}}))});
    toggles.set(k,input);
    const opacity=h('input',{type:'range',min:0,max:100,value:100,step:5,'aria-label':`${name} opacity`,oninput:e=>store.set(s=>({opacity:{...s.opacity,[k]:Number(e.target.value)/100}}))});
    const row=h('div.at-layer',{},h('label.at-check',{},input,name),opacity);
    if(k.startsWith('world'))worldControls.push(row);
    return row;
  });
  const link = x => h('a',{href:x.url,target:'_blank',rel:'noopener noreferrer'},x.name);
  const refs = h('details.at-world-sources',{},h('summary',{},'Global layer sources'),h('p',{},'Reef sites, generalized migration and currents, and illustrative plastic circulation. No individual tracking, measured velocities or model results.'),h('ul',{},...[...BASIN_SOURCES,...WORLD_REEFS,...WORLD_MIGRATIONS].map(x=>h('li',{},link(x)))));
  const globalKey=h('aside.at-world-key',{'aria-label':'Global map key'},h('span.at-world-reef',{},'Coral sites'),h('span.at-world-whale',{},'Whale migration'),h('span.at-world-turtle',{},'Turtle migration'),h('span.at-world-plastic',{},'Plastic drift'),h('span.at-world-current',{},'Surface currents'),h('small',{},'Schematic paths · not model results'));
  const layers=h('details.at-menu',{},h('summary',{},'Layers'),h('div.at-menu-body',{},...layerControls,refs));
  const applyGlobal = s => {
    const world = map.proj !== 'region';
    worldControls.forEach(el=>el.hidden=!world); refs.hidden=!world;
    globalKey.hidden=!world || !['worldReefs','worldMigration','worldPlastic','worldCurrents'].some(k=>s.layers[k]);
    globalKey.querySelector('.at-world-reef').hidden=!s.layers.worldReefs;
    for (const [key,cls] of [['worldMigration','whale'],['worldMigration','turtle'],['worldPlastic','plastic'],['worldCurrents','current']]) globalKey.querySelector('.at-world-'+cls).hidden=!s.layers[key];
  };
  map.on('projection',()=>applyGlobal(store.get()));
  const readout=h('span.at-coordinates',{},coords([map.cam.lon,map.cam.lat]));
  const scale=h('span.at-scale');
  const measure=h('div.at-measure',{},scale,readout);
  const card=h('section.at-window',{'aria-label':'Exposure timing',hidden:true});
  const mapStage=document.querySelector('#stage');
  mapStage.append(card,measure,globalKey);
  mount.prepend(h('div.at-toolbar',{},projection,spin,layers,appearance,panel));
  map.on('hover',ll=>{readout.textContent=coords(ll || [map.cam.lon,map.cam.lat]);});
  map.on('view',v=>{
    const {rect}=v.pane;const ax=rect.x+rect.w/2,ay=rect.y+rect.h/2;
    const p=v.projection.invert([ax,ay]),q=v.projection.invert([ax+60,ay]);
    const km=p&&q?window.d3.geoDistance(p,q)*6371:NaN;
    if (Number.isFinite(km)&&km>0) {
      const t=10**Math.floor(Math.log10(km));const n=[5,2,1].find(x=>x*t<=km)||1;
      scale.textContent=`${sig(n*t)} km`;scale.style.width=`${60*n*t/km}px`;
    } else {scale.textContent='';scale.style.width='0';}
  });
  const fmt=(arr,labels)=>arr.filter(x=>x.share>0.0001).slice(0,3).map(x=>`${labels(x)} (${pctSmart(x.share)})`).join(', ');
  function layout(s) {
    const cmp=s.mode==='plan' && !!app.view.compare;
    comparison.hidden=!cmp;
    mini.disabled=cmp;
    document.querySelector('.divider').hidden=!(cmp&&s.comparison==='swipe');
    if(cmp) {
      if(s.comparison==='swipe') map.setLayout('swipe',[baseline,action],s.compareX);
      else if(s.comparison==='split') map.setLayout('split',[baseline,action]);
      else if(s.comparison==='avoided') map.setLayout('split',[baseline,avoided]);
      else map.setLayout('single',[{id:'main',sel:1}]);
    } else if(s.overview&&map.proj!=='globe') map.setLayout('overview',[single,{id:'overview',kind:'overview',show:()=>false}]);
    else map.setLayout('single',[single]);
  }
  let lastCard='';
  function update(s) {
    toggles.forEach((el,k)=>{el.checked=s.layers[k];});
    applyGlobal(s);
    const show=['exposure','sources'].includes(s.mode);
    card.hidden=!show;
    const key=`${s.mode}:${s.receptor}:${s.month}`;
    if(!show || key===lastCard)return;
    lastCard=key;
    const ri=D.recIndex[s.receptor], rec=D.model.receptors[ri];
    if(!rec){card.replaceChildren();return;}
    const wins=activeWindows(rec,s.month);
    const lead=h('strong',{},wins.length?'Critical overlap window':'Overlap timing');
    const w=wins[0];
    if(w) {
      card.replaceChildren(lead,h('div',{},`Encounter: ${dayLabel(w.start_day)} to ${dayLabel(w.end_day)}${wins.length>1?` (+${wins.length-1} more)`:''}`),
        h('div',{},`Released: ${fmt(w.dominant_emission_months || [],x=>MON[x.month-1]) || 'No attribution'}`),
        h('div',{},`Rivers: ${fmt(w.dominant_sources || [],x=>{const a=D.model.sources.find(z=>z.source_id===x.source_id);return a ? srcLabel(a) : x.source_id;}) || 'No attribution'}`));
    } else {
      const x=encounterBreakdown(D,ri,s.month);
      const months=Array.from(x.byEm,(value,i)=>({month:i+1,share:x.tot?value/x.tot:0})).sort((a,b)=>b.share-a.share);
      const note=rec.group==='wildlife' && !app.habitatFor(rec.id,s.month) ? 'No tracking data for this month.' : '\u00a0No critical window starts or overlaps this month.';
      card.replaceChildren(lead,h('div',{},`Encounter month: ${MONTHS[s.month]}`),
        h('div',{},x.tot?`Released: ${fmt(months,x=>MON[x.month-1])}`:note.trim()));
    }
  }
  return {layout,update};
}
