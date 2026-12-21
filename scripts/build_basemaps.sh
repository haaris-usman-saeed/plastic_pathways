#!/bin/sh
# Builds the web basemap textures in assets/basemaps/ from the rasters in data/raw/basemaps/.
# All sources are plate carrée (WGS84), 90°N at the top row and 180°W in the first column, so a
# crop is still a georeferenced plate carrée tile. Uses macOS sips only (no Python imaging).
#   global: 4096 x 2048, whole Earth
#   region: lon -110..-10, lat -5..55 (covers the modelled domain with margin) at full source resolution
set -e
cd "$(dirname "$0")/.."
RAW=data/raw/basemaps
OUT=assets/basemaps
mkdir -p "$OUT"

OB=$RAW/OB_50M/OB_50M/OB_50M.tif                     # Natural Earth ocean bottom, 10800 x 5400 (30 px/deg)
NE2=$RAW/NE2_50M_SR_W/NE2_50M_SR_W/NE2_50M_SR_W.tif   # Natural Earth II shaded relief with water, 10800 x 5400
BM=$RAW/bluemarble/world.topo.bathy.200412.3x5400x2700.jpg  # NASA Blue Marble NG, Dec 2004, 5400 x 2700 (15 px/deg)

for f in "$OB" "$NE2" "$BM"; do [ -f "$f" ] || { echo "missing $f (see DATA_MANIFEST.json)"; exit 1; }; done

glob() { sips -s format jpeg -s formatOptions "$3" -z 2048 4096 "$1" --out "$OUT/$2" >/dev/null; }
# crop(src, out, px_per_deg, quality): lon -110..-10, lat 55..-5
crop() {
  ppd=$3; x=$(( (180 - 110) * ppd )); y=$(( (90 - 55) * ppd )); w=$(( 100 * ppd )); h=$(( 60 * ppd ))
  sips -s format jpeg -s formatOptions "$4" -c "$h" "$w" --cropOffset "$y" "$x" "$1" --out "$OUT/$2" >/dev/null
}

glob "$OB" ob-global.jpg 80
glob "$NE2" ne2-global.jpg 80
glob "$BM" bluemarble-global.jpg 84
crop "$OB" ob-region.jpg 30 80
crop "$NE2" ne2-region.jpg 30 80
crop "$BM" bluemarble-region.jpg 15 86

sips -g pixelWidth -g pixelHeight "$OUT"/*.jpg | grep -v '^$'
du -h "$OUT"/*.jpg
