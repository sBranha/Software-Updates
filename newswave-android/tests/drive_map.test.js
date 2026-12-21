'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs');
const M=require('../app/src/main/assets/drive_map_math.js');
assert.equal(M.normalized(450),90);
assert.equal(M.normalized(-90),270);
assert.equal(M.normalized(Infinity),null);
assert.ok(Math.abs(M.smoothBearing(359,1,.5))<.01);
assert.equal(M.smoothBearing(null,85),85);
assert.equal(M.smoothBearing(30,null),30);
assert.equal(M.validFix(34.93,-86.08),true);
assert.equal(M.validFix(NaN,-86.08),false);
assert.equal(M.validFix(91,-86.08),false);
assert.equal(M.kmh(10),36);
assert.equal(M.compass(91),'E');
const root='newswave-android/app/src/main/';
const html=fs.readFileSync(root+'assets/drive_map.html','utf8');
const java=fs.readFileSync(root+'java/com/newswave/live/NewsWireDrivingMapActivity.java','utf8');
const car=fs.readFileSync(root+'java/com/newswave/live/NewsWaveCarService.java','utf8');
const live=fs.readFileSync(root+'java/com/newswave/live/LiveTVActivity.java','utf8');
const activity=fs.readFileSync(root+'java/com/newswave/live/NewsWireDriveActivity.java','utf8');
const manifest=fs.readFileSync(root+'AndroidManifest.xml','utf8');
const build=fs.readFileSync('newswave-android/app/build.gradle','utf8');
for(const required of ["MAP_DARK","tiles.openfreemap.org/styles/dark","pitch:pitched?58:0","map.easeTo","updateNewsWireDrivePosition","pitchBtn","styleBtn","followBtn"])assert.ok(html.includes(required),required);
for(const required of ["class NewsWireDrivingMapActivity","requestLocationUpdates(provider,1600L,3f","lastGoodCourse","https://appassets.androidplatform.net/assets/drive_map.html"])assert.ok(java.includes(required),required);
for(const required of ['https://tile.openstreetmap.org/','newswire-road-tiles-v2','ROAD_CACHE_MS=7L*24*60*60*1000','© OpenStreetMap contributors','Matrix tilt=null','tilt.setPolyToPoly','canvas.concat(tilt)','perspective_3d','3D map perspective:','mapStyle="satellite"'])assert.ok(car.includes(required),required);
assert.ok(!car.includes('basemaps.cartocdn.com'), 'No API-key-required CARTO road tiles');
assert.ok(car.includes('World_Imagery')&&car.includes('World_Topo_Map'),'Keep working satellite and terrain maps');
assert.ok(car.includes('setIcon(settingsIcon())'),'Options should be an icon-only gear');
assert.ok(car.includes('setIcon(infoIcon())'),'Map screen must have an information icon');
assert.ok(car.includes('new RadarInfoScreen(getCarContext(),this)'),'Info action opens information screen');
assert.ok(car.includes('class RadarInfoScreen extends Screen'),'Info screen must be present');
assert.ok(car.includes('new SafetyDashboardScreen(getCarContext(),radar)'),'Info screen links to official NWS warnings');
assert.ok(car.includes('ColorMatrixColorFilter'),'Car street map should be dark');
assert.ok(car.includes('private int zoom=DRIVE_ZOOM'),'Car follow mode starts at driving zoom');
assert.ok(car.includes('private static final int DRIVE_ZOOM=17'),'Default zoom matches close-up screenshot #3 at level 17');
assert.ok(car.includes('zoom=DRIVE_ZOOM;'),'Recenter restores the close driving scale');
assert.ok(car.includes('Math.min(17,zoom+delta)'), 'Manual zoom must preserve the supported close-up upper bound');
assert.ok(car.includes('float anchorX=w*.5f,anchorY=auto?h*.67f:h*.5f'),'Show more road ahead than behind GPS');
assert.ok(car.includes('canvas.rotate(-degrees,anchorX,anchorY)'),'Heading-up map orientation remains');
assert.ok(car.includes('tilt.setPolyToPoly'),'3D perspective remains enabled');
assert.ok(!car.includes('setTitle("Map")'),'Remove redundant Map label');
assert.ok(car.includes('Pane status=new Pane.Builder()')&&car.includes('.addRow(new Row.Builder().setTitle(nationwide?"Nationwide radar"'),'Car weather pane must retain a real row to avoid host crash');
assert.ok(!car.includes('Pane status=new Pane.Builder().build()'),'Never build an empty weather pane');
assert.ok(html.includes('controls-hidden')&&html.includes('revealControls()'),'Phone map must auto-hide its controls');
assert.ok(html.includes('},15000);'),'Phone map auto-hide delay should be 15 seconds');
assert.ok(!html.includes('NEWSWIRE / DRIVE</b>'),'Remove phone map brand banner');
assert.ok(live.includes('Ryan Hall Y\'all · YouTube')&&live.includes('Ryan Hall Y\'all · Facebook'),'Include Ryan Hall live stream links');
assert.ok(live.includes('isApprovedVideoLink')&&live.includes('watchCustomLink()'),'Validate user-submitted storm video links');
assert.ok(live.includes('newswire-car-stream')&&car.includes('newswire-car-stream'),'Sync phone selection to car info');
assert.ok(car.includes('largestSolidBand>samples*.58f'),'Solid cyan NOAA nodata must not cover roads');
assert.ok(car.includes('radarBrush.setAlpha(180)'),'Radar must remain translucent above the basemap');
assert.ok(car.includes('Reference/"+reference+"/MapServer/tile/'),
  'Reference tiles must be independent transparent place/road overlays');
assert.ok(car.includes('"World_Boundaries_and_Places"')&&car.includes('"World_Transportation"'),
  'Show both city names and highways above precipitation');
assert.ok(car.includes('isTransparentReference(b)'),
  'Reject opaque reference images that could hide dangerous radar');
assert.ok(car.indexOf('canvas.drawBitmap(radar,null')<car.indexOf('drawReferenceTiles(canvas,grid,transportReference'),
  'Draw roads after radar, not before');
assert.ok(car.indexOf('drawReferenceTiles(canvas,grid,transportReference')<
  car.indexOf('drawReferenceTiles(canvas,grid,placeReference'),
  'Draw city names above roads');
assert.ok(car.indexOf('drawReferenceTiles(canvas,grid,placeReference')<
  car.indexOf('WeatherWarningOverlay.draw(canvas,warnings,'),
  'Keep warning polygons above map labels');
assert.ok(car.includes('radarRefreshHandler.postDelayed(radarRefreshTask,5L*60*1000)'),
  'Radar must update automatically every five minutes even when car is parked');
assert.ok(car.includes('World_Street_Map/MapServer/tile/'),'Street map fallback required');
assert.ok(car.includes('Street map unavailable - check connection'),'Do not silently render blank map');
assert.ok(car.includes('standard Android Auto weather view cannot play videos'),'Do not misrepresent car video as supported');
assert.ok(activity.includes('NewsWireDrivingMapActivity.class'));
assert.ok(manifest.includes('android:name=".NewsWireDrivingMapActivity"'));
const radio=fs.readFileSync(root+'java/com/newswave/live/NewsRadioActivity.java','utf8');
assert.ok(radio.indexOf('add(root,stationList,5)')<radio.indexOf('REFRESH LOCAL STATIONS'),
  'Station list must come before secondary radio controls');
assert.ok(radio.includes('▶ PLAY')&&radio.includes('■ STOP'),
  'Every station needs an obvious playback control');
assert.ok(radio.includes('SOFT_INPUT_STATE_ALWAYS_HIDDEN'),
  'Keyboard must not obscure station results when entering radio page');
assert.ok(radio.includes('station.stream.equals(playing.stream)'),
  'Saved station stop button must match by stream address');
assert.ok(build.includes("versionCode 59"));
assert.ok(build.includes("versionName '0.7.24'"));
console.log("NewsWire Ford-inspired 3D drive map, GPS, privacy, heading and Android Auto contracts PASS");
