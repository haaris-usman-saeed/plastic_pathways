// One colour system for map, legends and charts. Colours carry meaning and never
// change role between modes.

export const C = {
  abyss: '#06141F',     // page
  ocean: '#0B2536',     // sea surface on the globe
  oceanEdge: '#16405A',
  land: '#1F2E35',
  coast: 'rgba(214, 222, 214, 0.42)',
  graticule: 'rgba(141, 182, 206, 0.075)',
  salt: '#ECE5D5',      // primary text
  salt2: '#A7B6BD',
  salt3: '#6E8591',
  current: '#8DB6CE',
  plastic: '#D38E11',
  exposure: '#D73C27',
  whale: '#2EB69C',
  turtle: '#6F7D1A',
  turtle2: '#A9B83F',  // turtle hue lifted for lines and fills on the dark sea
  prevented: '#2EB69C', // prevented / plan share
  seabird: '#6F6DCA',
  coral: '#D871A1',
  mpa: '#E9E2D0',
};

export function rgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}
