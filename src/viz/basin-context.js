// Basin-scale reference geography. Coordinates are generalized for display,
// not observed trajectories, velocity vectors or inputs to the regional model.
const currentsSource='https://www.noaa.gov/jetstream/ocean/circulations/jetstream-max-major-ocean-currents';
const debrisSource='https://marinedebris.noaa.gov/discover-marine-debris/garbage-patches';
const australian='https://www.antarctica.gov.au/about-antarctica/animals/whales/humpback-whale/';
const C=(name,...points)=>({name,points,url:currentsSource});
const P=(name,...points)=>({name,points,url:debrisSource});
export const BASIN_CURRENTS=[
  C('Gulf Stream',[-79,26],[-77,33],[-72,37],[-65,40],[-50,43],[-34,47],[-21,51]),
  C('Canary Current',[-19,37],[-15,32],[-17,26],[-19,20],[-23,16]),
  C('Labrador Current',[-56,61],[-55,55],[-51,49],[-49,44]),
  C('Brazil Current',[-35,-10],[-36,-18],[-40,-25],[-45,-32],[-49,-38]),
  C('Benguela Current',[16,-36],[13,-30],[10,-23],[9,-16]),
  C('Agulhas Current',[37,-23],[33,-30],[28,-35],[23,-37],[20,-39],[26,-41],[36,-41]),
  C('Kuroshio Current',[125,19],[124,25],[128,29],[136,32],[146,36],[159,39],[177,41],[-165,43]),
  C('California Current',[-130,49],[-128,42],[-125,36],[-121,30],[-116,24]),
  C('Peru (Humboldt) Current',[-75,-40],[-77,-32],[-77,-24],[-79,-16],[-81,-9],[-84,-5]),
  C('East Australian Current',[154,-18],[155,-24],[155,-30],[156,-35],[159,-41]),
  C('South Indian Current',[41,-39],[59,-41],[81,-41],[100,-40],[114,-39]),
  C('South Pacific Current',[166,-44],[179,-46],[-162,-46],[-142,-45],[-119,-43],[-97,-41],[-79,-40]),
  C('North Equatorial Current',[-118,12],[-136,12],[-155,12],[-174,12],[164,12],[146,12],[129,13]),
  C('Antarctic Circumpolar Current',[-180,-56],[-151,-56],[-122,-56],[-95,-56],[-70,-59],[-41,-55],[-12,-54],[17,-54],[45,-55],[73,-55],[101,-56],[130,-56],[158,-56],[180,-56]),
];
export const BASIN_PLASTIC=[
  P('North Pacific gyre',[-173,31],[-168,36],[-157,37],[-146,35],[-143,31],[-151,27],[-163,26],[-173,31]),
  P('South Pacific gyre',[-118,-27],[-109,-32],[-100,-31],[-95,-27],[-98,-23],[-108,-22],[-118,-27]),
  P('North Atlantic gyre',[-63,29],[-54,33],[-44,32],[-37,28],[-42,24],[-52,23],[-63,29]),
  P('South Atlantic gyre',[-25,-27],[-15,-32],[-4,-30],[2,-26],[-4,-22],[-16,-22],[-25,-27]),
  P('Indian Ocean gyre',[68,-28],[79,-33],[94,-32],[102,-27],[94,-23],[82,-22],[68,-28]),
];
export const SOUTH_MIGRATIONS=[
  {name:'Humpback · East Australia–Southern Ocean',kind:'whale',url:australian,points:[[152,-23],[156,-29],[158,-36],[157,-43],[153,-50],[150,-57],[149,-63]]},
  {name:'Humpback · West Australia–Southern Ocean',kind:'whale',url:australian,points:[[117,-19],[112,-24],[111,-32],[114,-40],[117,-49],[120,-56],[122,-63]]},
];
export const BASIN_SOURCES=[
  {name:'NOAA: major surface currents',url:currentsSource},
  {name:'NOAA: debris and the five subtropical gyres',url:debrisSource},
  {name:'Australian Antarctic Program: humpback migration',url:australian},
];
