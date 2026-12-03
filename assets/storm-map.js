// Homepage background: a top-down topo map of the West Coast with the HRRR forecast radar on top.
// Contour lines are drawn in the browser from AWS terrain tiles (maplibre-contour); the coast, lakes
// and borders come from assets/storm/west-outlines.geojson (Natural Earth, clipped to the West Coast).
// The snowflake in the footer opens Tracker mode: the page slides away, location tabs expand out of
// the snowflake (whole coast, Shasta, Tahoe, Mammoth, Whitney), the map can be dragged and zoomed,
// the radar scrubbed through the next 18 hours, and a card per zone shows its forecast totals.
// Tahoe is the default view.
(function(){
  var el = document.getElementById('storm-map');
  if(!el || !window.maplibregl || !window.mlcontour) return;
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var DEM_TILES = 'https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png';
  // HRRR simulated radar from the Iowa Environmental Mesonet. Each layer is one forecast minute of the
  // latest run; the JSON beside it says which run that is and when the frame is valid.
  var RADAR_TILES = 'https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/hrrr::REFD-F{m}-0/{z}/{x}/{y}.png';
  var RADAR_META = 'https://mesonet.agron.iastate.edu/data/gis/images/4326/hrrr/refd_{m}.json';
  var FRAME_STEP = 60;    // minutes between frames
  var FRAME_LAST = 1080;  // HRRR runs out 18 hours
  var RADAR_OPACITY = { page: 0.45, tracker: 0.85 };

  var WEST_BOUNDS = [[-125.6, 31.8], [-114.2, 49.1]];
  // Each zone forecasts for one named target: the top bar's weather, elevation and coordinates (in
  // Tracker mode), the totals card and the map's target marker all use it. Positions are OpenStreetMap's
  // for each named place; `ft` is the published elevation, or read off the z13 terrain tiles where none
  // is published. `cams` is a fallback list of nearby ALERTCalifornia mountain cameras, used only if
  // the live camera feed (see "mountain cams" below) doesn't load.
  var VIEWS = {
    west: { label: 'West Coast' },
    // Landmarks: `landmark` makes the cam picker want a camera aimed at the target, not merely near it
    // (the Mt. Lee cams sit on the Hollywood Sign and look away from it).
    sf: {
      label: 'SF', title: 'San Francisco', center: [-122.47, 37.80], zoom: 11.2, // label: tabs; title: its card
      target: { name: 'Golden Gate Bridge', lat: 37.8183, lon: -122.4784, ft: 220, landmark: true, cams: [ // roadway above the water
        { id: 'sutrotower-cam02', name: 'Sutro Tower 2', mi: 4.7 },
        { id: 'mttam-cam01', name: 'Mt. Tamalpais East', mi: 9.2 }
      ] }
    },
    la: {
      label: 'LA', title: 'Los Angeles', center: [-118.32, 34.12], zoom: 11.2,
      target: { name: 'Hollywood Sign', lat: 34.1341, lon: -118.3217, ft: 1575, landmark: true, cams: [ // terrain tiles
        { id: 'briar-cam02', name: 'Star Mtn. 2', mi: 4.2 },
        { id: 'belairridge-cam01', name: 'Bel Air Ridge 1', mi: 7.0 }
      ] }
    },
    shasta: {
      label: 'Shasta', center: [-122.208, 41.405], zoom: 10.6,
      target: { name: 'Shastina summit', lat: 41.4092, lon: -122.2233, ft: 12330, cams: [ // Shasta's west-side peak
        { id: 'weed-cam02', name: 'Weed 2', mi: 9.2 },
        { id: 'hammondranch-cam01', name: 'Hammond Ranch 1', mi: 12.1 },
        { id: 'shastaskipark-cam01', name: 'Shasta Ski Park', mi: 6.0 }
      ] }
    },
    tahoe: {
      // framed to the lake plus Granite Chief, so both fit on any screen
      label: 'Tahoe', bounds: [[-120.31, 38.92], [-119.92, 39.26]],
      target: { name: 'Siberia, Palisades', lat: 39.1828, lon: -120.2722, ft: 8630, // top of Siberia Express
        // Palisades' own Scope cam at High Camp, 8,200 ft, next to Siberia. Its live player only plays
        // on Palisades' site, but the player's poster is a public still (refreshed about every 15 min).
        cams: [{ name: 'Palisades Scope 8,200′', credit: 'Palisades Tahoe', url: 'https://relay.ozolio.com/pub.api?cmd=poster&oid=EMB_EIFC0000015B', link: 'https://www.palisadestahoe.com/mountain-information/webcams' }],
        fixedCams: true } // always this cam, not the nearest ALERTCalifornia pick
    },
    mammoth: {
      label: 'Mammoth', center: [-119.0, 37.63], zoom: 10.5,
      target: { name: 'Mammoth Mountain', lat: 37.6308, lon: -119.0326, ft: 11053, cams: [ // summit
        { id: 'mammothmtn-cam01', name: 'Mammoth Mtn. 1', mi: 0 },
        { id: 'mammothmtn-cam02', name: 'Mammoth Mtn. 2', mi: 0 }
      ] }
    },
    whitney: {
      label: 'Whitney', center: [-118.29, 36.58], zoom: 10.3,
      target: { name: 'Whitney summit', lat: 36.5786, lon: -118.2921, ft: 14505, cams: [
        { id: 'whitneyportal-cam01', name: 'Whitney Portal 1', mi: 8.3 },
        { id: 'lonepine-cam02', name: 'Lone Pine 2', mi: 13.1 }
      ] }
    }
  };
  // Outside Tracker mode the top bar always reports on home: Lake Tahoe at lake level.
  var HOME = { label: 'Tahoe', coords: '39.0968° N, 120.0324° W', target: { lat: 39.1657, lon: -120.1400, ft: 6225 } };
  function formatCoords(t){
    return Math.abs(t.lat).toFixed(4) + '° ' + (t.lat >= 0 ? 'N' : 'S') + ', ' +
      Math.abs(t.lon).toFixed(4) + '° ' + (t.lon >= 0 ? 'E' : 'W');
  }
  var ZONES = ['sf', 'la', 'shasta', 'tahoe', 'mammoth', 'whitney']; // landmarks, then mountains north to south
  var CARDS = ['west'].concat(ZONES); // the carousel: the region card first, then the zones

  // Region card (West view): the Pacific maritime snowpack, Cascades to Sierra. Its trend and charts
  // average these sites; the mountain targets (not the city landmarks) are added after them.
  var REGION_SITES = [
    { name: 'Mt. Baker', spot: 'Mt. Baker Ski Area', lat: 48.857, lon: -121.665, ft: 5000 },
    { name: 'Mt. Hood', spot: 'Timberline Lodge', lat: 45.331, lon: -121.711, ft: 6000 },
    { name: 'Bachelor', spot: 'Mt. Bachelor', lat: 43.979, lon: -121.688, ft: 7000 },
    { name: 'Crater Lake', spot: 'Rim Village', lat: 42.911, lon: -122.146, ft: 7100 }
  ];
  // Most-rain callout on the region card: the wettest of these towns across the eleven western states
  // in the lower 48, the wet coast plus a town or two per interior state. Rain only (Open-Meteo's rain_sum), so a snowy week up high doesn't count here.
  var RAIN_SITES = [
    { name: 'Forks', where: 'Washington', lat: 47.950, lon: -124.385 },
    { name: 'Seattle', where: 'Washington', lat: 47.606, lon: -122.332 },
    { name: 'Astoria', where: 'Oregon', lat: 46.188, lon: -123.831 },
    { name: 'Portland', where: 'Oregon', lat: 45.515, lon: -122.679 },
    { name: 'Brookings', where: 'Oregon', lat: 42.053, lon: -124.284 },
    { name: 'Crescent City', where: 'California', lat: 41.756, lon: -124.202 },
    { name: 'Eureka', where: 'California', lat: 40.802, lon: -124.164 },
    { name: 'Santa Cruz Mtns', where: 'California', lat: 37.090, lon: -122.090 },
    { name: 'San Francisco', where: 'California', lat: 37.775, lon: -122.419 },
    { name: 'Big Sur', where: 'California', lat: 36.270, lon: -121.807 },
    { name: 'Los Angeles', where: 'California', lat: 34.052, lon: -118.244 },
    { name: 'San Diego', where: 'California', lat: 32.716, lon: -117.161 },
    { name: 'Spokane', where: 'Washington', lat: 47.659, lon: -117.426 },
    { name: 'Reno', where: 'Nevada', lat: 39.530, lon: -119.814 },
    { name: 'Las Vegas', where: 'Nevada', lat: 36.170, lon: -115.140 },
    { name: 'Salt Lake City', where: 'Utah', lat: 40.761, lon: -111.891 },
    { name: 'Boise', where: 'Idaho', lat: 43.615, lon: -116.202 },
    { name: "Coeur d'Alene", where: 'Idaho', lat: 47.677, lon: -116.780 },
    { name: 'Missoula', where: 'Montana', lat: 46.872, lon: -113.994 },
    { name: 'Kalispell', where: 'Montana', lat: 48.196, lon: -114.313 },
    { name: 'Jackson', where: 'Wyoming', lat: 43.480, lon: -110.762 },
    { name: 'Cheyenne', where: 'Wyoming', lat: 41.140, lon: -104.820 },
    { name: 'Denver', where: 'Colorado', lat: 39.739, lon: -104.990 },
    { name: 'Durango', where: 'Colorado', lat: 37.275, lon: -107.880 },
    { name: 'Albuquerque', where: 'New Mexico', lat: 35.084, lon: -106.650 },
    { name: 'Flagstaff', where: 'Arizona', lat: 35.198, lon: -111.651 },
    { name: 'Phoenix', where: 'Arizona', lat: 33.448, lon: -112.074 }
  ];
  // El Niño summary. NOAA's ENSO data doesn't allow cross-origin requests, so this is written by hand
  // until the Worker can fetch it. Sources: CPC ENSO discussion (Oct 8, 2026), CPC weekly Niño-3.4
  // (week of Oct 21, 2026), NOAA winter outlook (Oct 15, 2026).
  var ENSO = {
    headline: 'El Niño Advisory · Niño-3.4 +3.4°C',
    text: 'NOAA puts a strong-to-very-strong El Niño above an 83% chance through Jan–Mar, possibly the strongest since 1950. ' +
      'Its winter outlook leans warm across the Pacific Northwest and northern California and wet along the southern storm track. ' +
      'For the Cascades that usually means a milder, thinner snowpack; for the Sierra, the wettest odds come mid to late winter, with higher snow levels and rain-on-snow risk at lake level.',
    source: 'NOAA CPC · updated Oct 28, 2026'
  };
  var DEFAULT_VIEW = 'shasta'; // the homepage background always opens here, topo only

  // ---- map ----
  var demSource = new mlcontour.DemSource({ url: DEM_TILES, encoding: 'terrarium', maxzoom: 12, worker: true });
  demSource.setupMaplibre(maplibregl);

  function cssVar(name, fallback){
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  }

  var map = new maplibregl.Map({
    container: el,
    bounds: WEST_BOUNDS,
    fitBoundsOptions: { padding: framePadding() },
    attributionControl: false,
    // Straight down only. (3D terrain was tried: stray spikes in the elevation tiles stand up as needles.)
    maxPitch: 0,
    dragRotate: false,
    touchPitch: false,
    style: {
      version: 8,
      transition: { duration: 600, delay: 0 }, // contrast eases up and down with Tracker mode
      sources: {
        contours: {
          type: 'vector',
          maxzoom: 15,
          tiles: [demSource.contourProtocolUrl({
            multiplier: 3.28084, // feet
            // zoom: [minor, major] contour interval in feet
            thresholds: { 3: [1500, 6000], 5: [1000, 5000], 6: [1000, 5000], 8: [500, 2500], 10: [200, 1000], 12: [100, 500], 14: [40, 200] },
            elevationKey: 'ele',
            levelKey: 'level',
            contourLayer: 'contours'
          })]
        },
        outlines: { type: 'geojson', data: 'assets/storm/west-outlines.geojson' }
      },
      layers: [
        { id: 'bg', type: 'background', paint: { 'background-color': cssVar('--bg', '#12131c') } },
        {
          id: 'contour-minor', type: 'line', source: 'contours', 'source-layer': 'contours',
          filter: ['all', ['>', ['get', 'ele'], 0], ['==', ['get', 'level'], 0]],
          paint: { 'line-width': 0.6 }
        },
        {
          id: 'contour-major', type: 'line', source: 'contours', 'source-layer': 'contours',
          filter: ['all', ['>', ['get', 'ele'], 0], ['>', ['get', 'level'], 0]],
          paint: { 'line-width': 1.1 }
        },
        {
          id: 'outline-coast', type: 'line', source: 'outlines',
          filter: ['in', ['get', 'kind'], ['literal', ['coast', 'lake']]],
          paint: { 'line-width': 1 }
        },
        {
          id: 'outline-borders', type: 'line', source: 'outlines',
          filter: ['in', ['get', 'kind'], ['literal', ['state', 'country']]],
          paint: { 'line-width': 0.8, 'line-dasharray': [3, 3] }
        }
      ]
    }
  });

  // Every line shares the terrain color; the coast and lake shores are only a touch stronger than the
  // contours, so they read as defined edges rather than outlines. Tracker mode raises all of it.
  var LINE_OPACITY = {
    page:    { 'contour-minor': 0.4, 'contour-major': 0.75, 'outline-coast': 1, 'outline-borders': 0.6 },
    tracker: { 'contour-minor': 0.7, 'contour-major': 1, 'outline-coast': 1, 'outline-borders': 0.9 }
  };
  function applyColors(){
    var line = cssVar(tracking ? '--terrain-line-strong' : '--terrain-line', 'rgba(255,255,255,0.35)');
    var opacity = LINE_OPACITY[tracking ? 'tracker' : 'page'];
    map.setPaintProperty('bg', 'background-color', cssVar('--bg', '#12131c'));
    Object.keys(opacity).forEach(function(id){
      map.setPaintProperty(id, 'line-color', line);
      map.setPaintProperty(id, 'line-opacity', opacity[id]);
    });
    map.setPaintProperty('outline-coast', 'line-width', tracking ? 1.2 : 1);
    if(map.getLayer('temp-seam')) map.setPaintProperty('temp-seam', 'fill-color', cssVar('--bg', '#12131c'));
  }
  map.on('load', function(){
    map.resize(); // a page opened in a background tab can start the map at the wrong size
    applyColors();
  });
  new MutationObserver(function(){ if(map.isStyleLoaded()) applyColors(); })
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  // ---- target markers (tracker mode) ----
  // A target over each zone's forecast point, labeled with its name, GPS position and elevation.
  // They're pinned to the map, so they move with it; labels hide when zoomed out to the whole coast.
  var LABEL_MIN_ZOOM = 7;
  // The marker element itself is positioned by MapLibre's transform, so the enter animation goes on
  // an inner .target-body; each target arrives after the cards and timeline (--i from 2).
  var HOT = 'hot'; // the temporary most-snow / most-rain target's key, alongside the zones'
  function targetNode(key, t, title, enterAt){
    var node = document.createElement('div');
    node.className = 'target-marker';
    node.setAttribute('data-zone', key);
    node.innerHTML = '<span class="target-body' + (enterAt == null ? '">' : ' enter" style="--i:' + enterAt + '">') +
      '<button type="button" class="target-hit" aria-label="' + title + ' forecast point: ' + t.name + '">' +
      '<svg class="target-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="1.5"/><path d="M12 1v4M12 19v4M1 12h4M19 12h4"/></svg></button>' +
      // leader, in a box that starts 18px above the target: from the ring at 45 degrees, then flat into the label
      '<svg class="target-leader" viewBox="0 0 44 30" aria-hidden="true"><path d="M17 25 30 12h14"/></svg>' +
      '<span class="target-label">' +
      '<button type="button" class="target-close" aria-label="Close the ' + t.name + ' label"><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7"/></svg></button>' +
      '<span class="target-name">' + t.name + '</span>' +
      formatCoords(t) + ' &middot; ' + t.ft.toLocaleString() + ' ft' +
      '<span class="target-cam"><span class="target-cam-frame"><img alt="" decoding="async"></span>' +
      '<span class="target-cam-caption"><span class="target-cam-name"></span><span class="target-cam-dist"></span>' +
      '<a class="target-cam-link" target="_blank" rel="noopener" hidden>View cam' +
      '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M6 1.5h2.5V4M8.5 1.5l-4 4M7.5 6v2.5h-6v-6H4"/></svg></a></span></span>' +
      '</span></span>';
    return node;
  }
  var markers = ZONES.map(function(k, i){
    var t = VIEWS[k].target;
    var node = targetNode(k, t, VIEWS[k].label, 2 + i);
    node.classList.add('is-open');
    // The crosshair selects the target and (re)opens its label; the label's X closes just the label.
    node.querySelector('.target-hit').addEventListener('click', function(){ openLabel(node); select(k, true); });
    node.querySelector('.target-close').addEventListener('click', function(){ node.classList.remove('is-open'); });
    return new maplibregl.Marker({ element: node, anchor: 'center' }).setLngLat([t.lon, t.lat]).addTo(map);
  });
  // Opening plays the unfurl: the leader draws out from the target, then the label unrolls downward.
  function openLabel(node){
    node.classList.add('is-open');
    node.classList.remove('is-unfurling');
    void node.offsetWidth; // restart the animation if it's already open
    node.classList.add('is-unfurling');
    clearTimeout(node.unfurlTimer);
    node.unfurlTimer = setTimeout(function(){ node.classList.remove('is-unfurling'); }, 1000);
  }
  // Most snow / most rain open as a temporary target, like the zones' but not one of them: one at a
  // time, always selected (so it shows its cam), and gone when it's closed, when any view is picked
  // or when the tracker closes. A spot that already has a target (a zone) just selects that one.
  var HOT_ZOOM = 9.5;
  var hotSpots = {};      // snow / rain -> this week's top spot, set by regionCard
  var hotMarker = null, hotTarget = null;
  function closeHot(){
    if(!hotMarker) return;
    hotMarker.remove();
    hotMarker = hotTarget = null;
    delete camPicks[HOT];
    markHotCallout(null);
  }
  function markHotCallout(kind){
    if(!statsRail) return;
    statsRail.querySelectorAll('[data-hot]').forEach(function(b){
      b.classList.toggle('is-active', b.getAttribute('data-hot') === kind);
    });
  }
  // Lands the target clear of the cards, with room for its label to hang down and right: beside the
  // card on desktop, just under it on phones.
  function flyToHot(){
    var offset = window.innerWidth <= 860
      ? [-70, statsEl.getBoundingClientRect().bottom + 32 - window.innerHeight / 2]
      : [140, -60];
    map.flyTo({ center: [hotTarget.lon, hotTarget.lat], zoom: HOT_ZOOM, offset: offset, essential: true, duration: reduceMotion ? 0 : 3000 });
  }
  function openHot(kind){
    var spot = hotSpots[kind];
    if(!spot) return;
    if(spot.zone){
      openLabel(markers[ZONES.indexOf(spot.zone)].getElement());
      select(spot.zone, true);
      return;
    }
    closeHot();
    hotTarget = { name: spot.name, lat: spot.lat, lon: spot.lon, ft: spot.ft };
    var node = targetNode(HOT, hotTarget, spot.title);
    node.classList.add('is-current');
    node.querySelector('.target-hit').addEventListener('click', function(){ openLabel(node); flyToHot(); });
    node.querySelector('.target-close').addEventListener('click', closeHot);
    hotMarker = new maplibregl.Marker({ element: node, anchor: 'center' }).setLngLat([spot.lon, spot.lat]).addTo(map);
    markHotCallout(kind);
    map.once('moveend', function(){ if(hotMarker && hotMarker.getElement() === node) openLabel(node); });
    flyToHot();
    loadCamFeed().then(function(){
      if(!hotMarker || hotMarker.getElement() !== node) return;
      if(camFeatures){ // nearby first; farther only if nothing's close
        var near = rankCams(hotTarget, CAM_RANGE_MI);
        camPicks[HOT] = near.length ? near : rankCams(hotTarget, HOT_CAM_RANGE_MI);
      }
      showCam(node, HOT, 0);
    });
  }
  function updateMarkers(){
    el.classList.toggle('show-target-labels', map.getZoom() >= LABEL_MIN_ZOOM);
    markers.forEach(function(m){
      var node = m.getElement();
      node.classList.toggle('is-current', node.getAttribute('data-zone') === currentView);
    });
  }
  map.on('zoom', updateMarkers);

  // ---- tracker mode ----
  // Outside tracker mode the map is a still background: the page scrolls over it and nothing on it
  // responds to the pointer. Tracker mode hides the page and hands the pointer to the map.
  var HANDLERS = ['dragPan', 'scrollZoom', 'boxZoom', 'keyboard', 'doubleClickZoom', 'touchZoomRotate'];
  var trackerBtn = document.querySelector('[data-tracker]');
  var tracking = false;
  // rdrew.com/elnino opens straight into the tracker (the Worker serves the homepage there), and
  // opening or closing it by hand keeps the address in step, so the link can be shared from inside.
  var TRACKER_PATH = '/elnino';
  var startTracking = location.pathname.replace(/\/+$/, '') === TRACKER_PATH;
  function setTracking(on, syncUrl){
    tracking = on;
    if(syncUrl && window.history && history.replaceState){
      history.replaceState(null, '', on ? TRACKER_PATH : '/');
    }
    document.body.classList.toggle('is-tracking', on);
    document.body.classList.toggle('is-entered', on); // .enter items wait out the page's exit (--enter-wait)
    // Move the button first and let it settle in its new spot, then press it: moving an element
    // resets its styles, so pressing it in the same step would skip the spin and the crystal drawing out.
    dockTrackerButton(on, syncUrl);
    if(trackerBtn){ void trackerBtn.offsetWidth; trackerBtn.setAttribute('aria-pressed', String(on)); }
    HANDLERS.forEach(function(h){ if(map[h]) map[h][on ? 'enable' : 'disable'](); });
    if(map.isStyleLoaded()){ showFrame(frame); applyColors(); }
    refreshReadout();
    // The tracker always opens on the Overview (the whole coast).
    if(on && currentView && currentView !== 'west') select('west', true);
    if(mapReady) setOverlay(overlay); // overlays only draw in tracker mode
    if(on){ loadStats(); refreshCams(); }
    else { stop(); closeHot(); }
  }
  // The footer slides away while tracking, so the snowflake moves out of it to sit beside the location
  // tabs, flying between the two spots (FLIP) on the page's own timing: out with the page, back in
  // once the tracker's panels have left (--dur-quick), the same as the page sliding back down.
  var trackerDock = trackerBtn && trackerBtn.parentNode;
  var dockHome = trackerDock && trackerDock.parentNode, dockNext = trackerDock && trackerDock.nextElementSibling;
  function dockTrackerButton(on, animate){
    if(!trackerDock || trackerDock.classList.contains('is-docked') === on) return;
    var first = trackerDock.getBoundingClientRect();
    var hadFocus = document.activeElement === trackerBtn;
    if(on) document.body.appendChild(trackerDock);
    else dockHome.insertBefore(trackerDock, dockNext);
    trackerDock.classList.toggle('is-docked', on);
    if(hadFocus) trackerBtn.focus({ preventScroll: true });
    if(!animate || reduceMotion || !trackerDock.animate) return;
    var last = trackerDock.getBoundingClientRect();
    var css = getComputedStyle(document.documentElement);
    var seconds = function(name){ return parseFloat(css.getPropertyValue(name)) * 1000; };
    trackerDock.animate([
      { transform: 'translate(' + (first.left - last.left) + 'px,' + (first.top - last.top) + 'px) scale(' + first.width / last.width + ')' },
      { transform: 'none' }
    ], { duration: seconds('--dur-slow'), delay: on ? 0 : seconds('--dur-quick'), easing: css.getPropertyValue('--ease-in-out').trim(), fill: 'backwards' });
  }
  // Snow-globe flakes for the active snowflake: each falls once (from x0 above the circle) and rests
  // at (x1, y1) on the mound, whose top curves from y 38 in the middle of the 48px circle.
  var globe = trackerBtn && trackerBtn.querySelector('.globe');
  for(var g = 0; globe && g < 18; g++){
    var gx = 13 + Math.random() * 22, gs = 1.5 + Math.random() * 1.5;
    var ground = 50 - 12 * Math.sqrt(1 - Math.pow((gx - 24) / 33.6, 2));
    var flake = document.createElement('span');
    flake.className = 'globe-flake';
    flake.style.cssText = '--s:' + gs.toFixed(1) + 'px;--x0:' + (gx + (Math.random() - 0.5) * 12).toFixed(1) + 'px;--x1:' + gx.toFixed(1) +
      'px;--y1:' + (ground - gs - 1 + Math.random() * 2.5).toFixed(1) + 'px;--t:' + (0.45 + Math.random() * 0.35).toFixed(2) +
      's;--w:' + (Math.random() * 1.1).toFixed(2) + 's';
    globe.appendChild(flake);
  }
  setTracking(false);
  if(trackerBtn) trackerBtn.addEventListener('click', function(){ setTracking(!tracking, true); });
  // Links to /elnino on the page itself (the Personal Projects card) open the tracker in place, with
  // the snowflake's animation, instead of reloading. Modified clicks still open the link in a new tab.
  document.querySelectorAll('a[href="' + TRACKER_PATH + '"]').forEach(function(a){
    a.addEventListener('click', function(e){
      if(e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      if(!tracking) setTracking(true, true);
    });
  });
  var homeBtn = document.querySelector('[data-tracker-home]');
  if(homeBtn) homeBtn.addEventListener('click', function(){ setTracking(false, true); });
  document.addEventListener('keydown', function(e){ if(e.key === 'Escape' && tracking) setTracking(false, true); });

  // ---- forecast radar ----
  var frames = [];   // forecast minutes, 0..FRAME_LAST
  for(var m = 0; m <= FRAME_LAST; m += FRAME_STEP) frames.push(m);
  var run = null;    // Date of the model run, once known
  var frame = 0;     // index into frames
  var slider = document.getElementById('radar-slider');
  var playBtn = document.getElementById('radar-play');
  var timeLabel = document.getElementById('radar-time');

  function pad(m){ return ('000' + m).slice(-4); }
  function layerId(i){ return 'radar-' + frames[i]; }
  function ensureLayer(i){
    if(i < 0 || i >= frames.length || map.getLayer(layerId(i))) return;
    var key = run ? run.toISOString().slice(0, 13) : 'latest'; // new run, new URLs: no stale tiles
    map.addSource(layerId(i), {
      type: 'raster', tileSize: 256, maxzoom: 9,
      tiles: [RADAR_TILES.replace('{m}', pad(frames[i])) + '?run=' + key]
    });
    map.addLayer({
      id: layerId(i), type: 'raster', source: layerId(i),
      paint: { 'raster-opacity': 0, 'raster-fade-duration': 0 }
    });
  }
  function showFrame(i){
    frame = Math.max(0, Math.min(frames.length - 1, i));
    ensureLayer(frame);
    ensureLayer(frame + 1); // load the next frame early so playback doesn't flash
    var opacity = shown() !== 'radar' ? 0 : tracking ? RADAR_OPACITY.tracker : RADAR_OPACITY.page;
    frames.forEach(function(_, k){
      if(map.getLayer(layerId(k))) map.setPaintProperty(layerId(k), 'raster-opacity', k === frame ? opacity : 0);
    });
    if(slider && overlay !== 'moisture') slider.value = String(frame);
    updateTimeLabel();
    if(tracking && currentView === 'west') updateReadout(VIEWS.west);
  }

  function validAt(i){
    return run ? new Date(run.getTime() + frames[i] * 60000) : null;
  }
  function formatTime(d){
    return d.toLocaleString('en-US', { weekday: 'short', hour: 'numeric', timeZone: 'America/Los_Angeles', timeZoneName: 'short' });
  }
  function updateTimeLabel(){
    if(!timeLabel) return;
    if(overlay === 'temp'){ timeLabel.textContent = 'Temperature \u00b7 NOAA forecast'; return; }
    if(overlay === 'wind'){ timeLabel.textContent = 'Wind now'; return; }
    if(overlay === 'moisture'){
      timeLabel.textContent = moist ? formatTime(moistTime(moistFrame)) : moistFailed ? 'Moisture unavailable' : 'Loading moisture…';
      return;
    }
    var d = validAt(frame);
    if(!d){ timeLabel.textContent = 'Loading radar…'; return; }
    timeLabel.textContent = formatTime(d);
  }

  if(slider){
    slider.max = String(frames.length - 1);
    slider.addEventListener('input', function(){
      stop();
      (overlay === 'moisture' ? showMoisture : showFrame)(parseInt(slider.value, 10));
    });
  }
  var timer = null;
  var startFrame = 0; // the frame nearest now; playback loops from here to the end of the run
  function stop(){
    if(timer){ clearInterval(timer); timer = null; }
    if(playBtn){ playBtn.setAttribute('aria-pressed', 'false'); playBtn.setAttribute('aria-label', 'Play forecast'); }
  }
  function play(){
    stop();
    timer = setInterval(function(){
      if(overlay === 'moisture') showMoisture(moistFrame >= moist.frames - 1 ? moistStart : moistFrame + 1);
      else showFrame(frame >= frames.length - 1 ? startFrame : frame + 1);
    }, 700);
    if(playBtn){ playBtn.setAttribute('aria-pressed', 'true'); playBtn.setAttribute('aria-label', 'Pause forecast'); }
  }
  if(playBtn) playBtn.addEventListener('click', function(){
    if(timer) stop();
    else if(overlay !== 'moisture' || moist) play();
  });

  map.on('load', function(){
    showFrame(0);
    fetch(RADAR_META.replace('{m}', pad(0)))
      .then(function(r){ return r.json(); })
      .then(function(meta){
        run = new Date(meta.model_init_utc);
        // Drop layers made before the run was known, then open on the frame nearest now.
        frames.forEach(function(_, k){
          if(map.getLayer(layerId(k))){ map.removeLayer(layerId(k)); map.removeSource(layerId(k)); }
        });
        startFrame = Math.max(0, Math.min(frames.length - 1, Math.round((Date.now() - run.getTime()) / 60000 / FRAME_STEP)));
        showFrame(startFrame);
      })
      .catch(function(){ if(timeLabel) timeLabel.textContent = 'Radar unavailable'; });
  });

  // ---- overlays: forecast radar, wind, temperature ----
  // Wind is the default (see "wind flow" below). Radar and Moisture have a timeline. Temperature is
  // NOAA's NDFD forecast as map tiles, under the contour lines. Wind and Temp each show a small legend
  // in the panel where the timeline would be; Moisture's sits just above the panel.
  var TEMP_TILES = 'https://mapservices.weather.noaa.gov/raster/rest/services/NDFD/NDFD_temp/MapServer/export' +
    '?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=256,256&layers=show:0,1,4&format=png32&transparent=true&f=image';
  var overlay = 'wind';
  // The overlay actually drawn: none on the homepage, where the map is just topo behind the page.
  function shown(){ return tracking ? overlay : null; }
  var radarPanel = document.querySelector('.radar-panel');
  var overlayBtns = document.querySelectorAll('[data-overlay]');
  function ensureOverlays(){
    if(map.getSource('temp')) return;
    map.addSource('temp', { type: 'raster', tileSize: 256, tiles: [TEMP_TILES] });
    map.addLayer({ id: 'temp', type: 'raster', source: 'temp', layout: { visibility: 'none' },
      paint: { 'raster-opacity': 0.55, 'raster-fade-duration': 0 } }, 'contour-minor');
    // NOAA's temperature image carries a one-pixel line at the west edge of its grid, out in the
    // Pacific near 130 W. Its coastal-water data stops around 126 W, so paint a strip of open ocean
    // (133-128.5 W) in the background color over the line.
    map.addSource('temp-seam', { type: 'geojson', data: { type: 'Feature', properties: {},
      geometry: { type: 'Polygon', coordinates: [[[-133, 10], [-128.5, 10], [-128.5, 60], [-133, 60], [-133, 10]]] } } });
    map.addLayer({ id: 'temp-seam', type: 'fill', source: 'temp-seam', layout: { visibility: 'none' },
      paint: { 'fill-color': cssVar('--bg', '#12131c') } }, 'contour-minor');
  }
  // Set once the map fires 'load'. (isStyleLoaded() can't gate this: it stays false while any tiles
  // are still arriving, as the radar's are right at load, which would leave the default wind unstarted.)
  var mapReady = false;
  function setOverlay(name){
    overlay = name;
    if(radarPanel) radarPanel.setAttribute('data-active', name);
    overlayBtns.forEach(function(b){ b.setAttribute('aria-pressed', String(b.getAttribute('data-overlay') === name)); });
    stop();
    if(slider) slider.max = String((name === 'moisture' && moist ? moist.frames : frames.length) - 1);
    updateTimeLabel();
    if(tracking) refreshReadout(); // the coast view's readout names the overlay
    if(!mapReady) return;
    ensureOverlays();
    var on = shown();
    map.setLayoutProperty('temp', 'visibility', on === 'temp' ? 'visible' : 'none');
    map.setLayoutProperty('temp-seam', 'visibility', on === 'temp' ? 'visible' : 'none');
    if(map.getLayer('moisture')) map.setLayoutProperty('moisture', 'visibility', on === 'moisture' ? 'visible' : 'none');
    showFrame(frame);
    if(on === 'moisture') moist ? showMoisture(moistFrame) : loadMoisture();
    if(on === 'wind') startWind();
    else stopWind();
  }
  overlayBtns.forEach(function(b){
    b.addEventListener('click', function(){ setOverlay(b.getAttribute('data-overlay')); });
  });

  // ---- wind flow ----
  // Thousands of fine particles drift with the current wind, each leaving a short trail that fades,
  // so the flow reads like a weather app's wind map rather than a field of arrows. Open-Meteo's
  // current wind is sampled on a grid over the view (refetched when the map settles), turned into a
  // screen-space flow field, and the particles ride it on a canvas above the map, under the targets.
  // Faster air moves faster, and its trails are brighter and a touch thicker. They're drawn in the
  // accent color so they separate from the white contour lines, and zoomed in (light winds over a
  // small area) the motion is scaled up a little so it still reads.
  var WIND_GRID = [10, 12];   // columns, rows of wind samples (each one counts against Open-Meteo's limit)
  var WIND_MARGIN = 0.25;     // fetch this much extra on every side, so small pans reuse the data
  var FIELD_CELL = 16;        // px between flow-field points on screen
  var PX_PER_MPH = 0.035;     // particle speed, px per frame per mph
  var MAX_AGE = 130;          // frames before a particle is respawned (longer, so slow ones still travel)
  var PARTICLE_AREA = 520;    // one particle per this many square px
  var FADE = 0.955;           // share of each trail kept from frame to frame (slower motion, longer fade)
  var SPEED_STEPS = [[8, 0.38, 1], [16, 0.58, 1.1], [28, 0.78, 1.3], [Infinity, 0.98, 1.6]]; // mph up to, alpha, width
  var windCanvas = null, windCtx = null, windData = null, windField = null, windKey = null;
  var particles = [], windRAF = null, windTimer = null;

  function ensureWindCanvas(){
    if(windCanvas) return;
    windCanvas = document.createElement('canvas');
    windCanvas.className = 'wind-canvas';
    windCanvas.setAttribute('aria-hidden', 'true');
    map.getCanvasContainer().insertBefore(windCanvas, map.getCanvas().nextSibling); // under the target markers
    windCtx = windCanvas.getContext('2d');
    sizeWindCanvas();
  }
  function sizeWindCanvas(){
    if(!windCanvas) return;
    var r = Math.min(window.devicePixelRatio || 1, 2), w = el.clientWidth, h = el.clientHeight;
    windCanvas.width = w * r;
    windCanvas.height = h * r;
    windCanvas.style.width = w + 'px';
    windCanvas.style.height = h + 'px';
    windCtx.setTransform(r, 0, 0, r, 0, 0);
  }
  // Wind at a point, bilinear between the sampled grid (east and north components, mph).
  function sampleWind(lon, lat){
    var d = windData;
    var gx = Math.max(0, Math.min(d.cols - 1, (lon - d.w) / (d.e - d.w) * d.cols - 0.5));
    var gy = Math.max(0, Math.min(d.rows - 1, (lat - d.s) / (d.n - d.s) * d.rows - 0.5));
    var x0 = Math.floor(gx), y0 = Math.floor(gy), x1 = Math.min(d.cols - 1, x0 + 1), y1 = Math.min(d.rows - 1, y0 + 1);
    var fx = gx - x0, fy = gy - y0;
    function at(arr, x, y){ return arr[y * d.cols + x]; }
    function lerp(arr){
      var top = at(arr, x0, y0) * (1 - fx) + at(arr, x1, y0) * fx;
      var bottom = at(arr, x0, y1) * (1 - fx) + at(arr, x1, y1) * fx;
      return top * (1 - fy) + bottom * fy;
    }
    return [lerp(d.east), lerp(d.north)];
  }
  // Screen-space flow field: px per frame at every FIELD_CELL, plus the speed for brightness.
  // Mercator keeps angles true, so east/north map straight onto x/-y.
  function buildField(){
    if(!windData) return;
    var w = el.clientWidth, h = el.clientHeight;
    var cols = Math.ceil(w / FIELD_CELL) + 1, rows = Math.ceil(h / FIELD_CELL) + 1;
    var f = new Float32Array(cols * rows * 3);
    var pxPerMph = PX_PER_MPH * (1 + Math.max(0, map.getZoom() - 6) * 0.15);
    for(var r = 0; r < rows; r++){
      for(var c = 0; c < cols; c++){
        var ll = map.unproject([c * FIELD_CELL, r * FIELD_CELL]);
        var v = sampleWind(ll.lng, ll.lat), i = (r * cols + c) * 3;
        f[i] = v[0] * pxPerMph;
        f[i + 1] = -v[1] * pxPerMph;
        f[i + 2] = Math.sqrt(v[0] * v[0] + v[1] * v[1]);
      }
    }
    windField = { cols: cols, rows: rows, f: f };
  }
  function fieldAt(x, y){
    var F = windField, gx = x / FIELD_CELL, gy = y / FIELD_CELL;
    var x0 = Math.floor(gx), y0 = Math.floor(gy);
    if(x0 < 0 || y0 < 0 || x0 >= F.cols - 1 || y0 >= F.rows - 1) return null;
    var fx = gx - x0, fy = gy - y0, out = [0, 0, 0];
    for(var k = 0; k < 3; k++){
      var a = F.f[(y0 * F.cols + x0) * 3 + k], b = F.f[(y0 * F.cols + x0 + 1) * 3 + k];
      var cc = F.f[((y0 + 1) * F.cols + x0) * 3 + k], dd = F.f[((y0 + 1) * F.cols + x0 + 1) * 3 + k];
      out[k] = (a * (1 - fx) + b * fx) * (1 - fy) + (cc * (1 - fx) + dd * fx) * fy;
    }
    return out;
  }
  function spawn(p, anyAge){
    p.x = Math.random() * el.clientWidth;
    p.y = Math.random() * el.clientHeight;
    p.age = anyAge ? Math.floor(Math.random() * MAX_AGE) : 0;
  }
  function resetParticles(){
    var n = Math.round(el.clientWidth * el.clientHeight / PARTICLE_AREA);
    particles = [];
    for(var i = 0; i < n; i++){ var p = {}; spawn(p, true); particles.push(p); }
    if(windCtx) windCtx.clearRect(0, 0, el.clientWidth, el.clientHeight);
  }
  function stepWind(){
    var w = el.clientWidth, h = el.clientHeight, ctx = windCtx;
    // fade what's there, so each particle leaves a short trail
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = 'rgba(0,0,0,' + FADE + ')';
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';
    var buckets = SPEED_STEPS.map(function(){ return []; });
    particles.forEach(function(p){
      var v = fieldAt(p.x, p.y);
      if(!v || ++p.age > MAX_AGE){ spawn(p, false); return; }
      var nx = p.x + v[0], ny = p.y + v[1];
      for(var b = 0; v[2] > SPEED_STEPS[b][0]; b++);
      buckets[b].push(p.x, p.y, nx, ny);
      p.x = nx; p.y = ny;
    });
    var ink = cssVar('--accent', '#9b7bff');
    ctx.lineCap = 'round';
    buckets.forEach(function(seg, b){
      if(!seg.length) return;
      ctx.beginPath();
      for(var i = 0; i < seg.length; i += 4){ ctx.moveTo(seg[i], seg[i + 1]); ctx.lineTo(seg[i + 2], seg[i + 3]); }
      ctx.globalAlpha = SPEED_STEPS[b][1];
      ctx.lineWidth = SPEED_STEPS[b][2];
      ctx.strokeStyle = ink;
      ctx.stroke();
    });
    ctx.globalAlpha = 1;
  }
  function runWind(){
    cancelAnimationFrame(windRAF);
    if(shown() !== 'wind' || !windField) return;
    if(reduceMotion){ // no motion: draw the settled trails once
      for(var i = 0; i < 60; i++) stepWind();
      return;
    }
    (function frameLoop(){ stepWind(); windRAF = requestAnimationFrame(frameLoop); })();
  }
  function startWind(){
    ensureWindCanvas();
    windCanvas.classList.remove('is-hidden');
    // Mid-flight (opening the tracker flies to the coast), wait for moveend: it loads the wind for
    // where the map lands, instead of fetching a grid for where it's leaving.
    if(map.isMoving()){ windCanvas.classList.add('is-moving'); return; }
    loadWind();
    runWind();
    startLegend();
  }
  function stopWind(){
    cancelAnimationFrame(windRAF);
    cancelAnimationFrame(legendRAF);
    if(windCanvas){ windCanvas.classList.add('is-hidden'); windCtx.clearRect(0, 0, el.clientWidth, el.clientHeight); }
  }

  // Wind legend: a strip of the same particles, drawn by the same rules, with the wind rising from
  // 0 mph at the left end to LEGEND_MAX at the right. Calm air barely creeps and stays dim; fast air
  // streaks past brighter and thicker, so the strip reads the map's motion as speeds.
  var LEGEND_MAX = 32;        // mph at the right end (labelled 30+)
  var LEGEND_AREA = 80;       // one particle per this many square px (sparser than the map, so streaks stay distinct)
  var LEGEND_FADE = 0.9;      // shorter trails than the map's, for the same reason
  var legendCanvas = document.querySelector('.wind-legend');
  var legendCtx = legendCanvas && legendCanvas.getContext('2d');
  var legendDots = [], legendRAF = null, legendW = 0, legendH = 0;
  function sizeLegend(){
    var r = Math.min(window.devicePixelRatio || 1, 2);
    legendW = legendCanvas.clientWidth; legendH = legendCanvas.clientHeight;
    legendCanvas.width = Math.max(1, legendW * r); legendCanvas.height = Math.max(1, legendH * r);
    legendCtx.setTransform(r, 0, 0, r, 0, 0);
    legendDots = [];
    for(var i = 0; i < Math.round(legendW * legendH / LEGEND_AREA); i++){
      legendDots.push({ x: Math.random() * legendW, y: 1.5 + Math.random() * (legendH - 3), age: Math.floor(Math.random() * MAX_AGE) });
    }
  }
  function stepLegend(){
    var ctx = legendCtx;
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = 'rgba(0,0,0,' + LEGEND_FADE + ')';
    ctx.fillRect(0, 0, legendW, legendH);
    ctx.globalCompositeOperation = 'source-over';
    var buckets = SPEED_STEPS.map(function(){ return []; });
    legendDots.forEach(function(p){
      var mph = LEGEND_MAX * p.x / legendW;
      var nx = p.x + Math.max(0.04, mph * PX_PER_MPH);
      if(nx >= legendW || ++p.age > MAX_AGE){ p.x = Math.random() * legendW; p.age = 0; return; }
      for(var b = 0; mph > SPEED_STEPS[b][0]; b++);
      buckets[b].push(p.x, p.y, nx, p.y);
      p.x = nx;
    });
    ctx.lineCap = 'round';
    ctx.strokeStyle = cssVar('--accent', '#9b7bff');
    buckets.forEach(function(seg, b){
      if(!seg.length) return;
      ctx.beginPath();
      for(var i = 0; i < seg.length; i += 4){ ctx.moveTo(seg[i], seg[i + 1]); ctx.lineTo(seg[i + 2], seg[i + 3]); }
      ctx.globalAlpha = SPEED_STEPS[b][1];
      ctx.lineWidth = SPEED_STEPS[b][2];
      ctx.stroke();
    });
    ctx.globalAlpha = 1;
  }
  function startLegend(){
    cancelAnimationFrame(legendRAF);
    if(!legendCtx) return;
    // The panel only shows while tracking: draw only then, once the strip has a size.
    (function frameLoop(){
      if(legendCanvas.clientWidth && (legendCanvas.clientWidth !== legendW || legendCanvas.clientHeight !== legendH)) sizeLegend();
      if(legendW && tracking){
        if(reduceMotion){ for(var i = 0; i < 160; i++) stepLegend(); return; } // settled streaks, no motion
        stepLegend();
      }
      legendRAF = requestAnimationFrame(frameLoop);
    })();
  }
  // Where the wind comes from, most durable first:
  //  1. The Worker's grid over the whole West (/elnino-wind.json, see windJSON in worker/elnino.js): one
  //     cached copy for every visitor, so drawing the flow never spends this visitor's Open-Meteo limit.
  //  2. This page's own Open-Meteo sample of the view, to sharpen zoomed-in views, and the fallback when
  //     the Worker can't be reached (as in the local preview).
  //  3. The last good grid this browser saw (kept two days).
  // Whatever fails, the flow keeps the best data it already has, and while it has nothing fresh it
  // tries again on a backoff, so a bad minute (a 429, a timeout, an error body) never leaves it blank.
  var WIND_STORE = 'storm-wind';
  var WIND_STORE_HOURS = 48;
  var WIND_TIMEOUT_MS = 8000;
  var WIND_REGION_MINUTES = 30;       // re-read the Worker's grid this often while Wind is on
  var WIND_DETAIL_SPAN = 6;           // degrees wide: narrower views also get the page's own finer sample
  var WIND_RETRY_MS = [4000, 15000, 60000, 180000];
  var regionWind = null, regionWindAt = 0, regionWindLoading = null, windRetry = 0, windRetryTimer = null;

  function windJSON(url){
    var timer, timeout = new Promise(function(_, fail){ timer = setTimeout(function(){ fail(new Error('timeout')); }, WIND_TIMEOUT_MS); });
    var request = fetch(url).then(function(res){ if(!res.ok) throw new Error(url + ' ' + res.status); return res.json(); });
    return Promise.race([request, timeout]).finally(function(){ clearTimeout(timer); });
  }
  function finiteGrid(d){
    if(!d || d.east.length !== d.cols * d.rows || d.north.length !== d.east.length) return false;
    for(var i = 0; i < d.east.length; i++) if(!isFinite(d.east[i]) || !isFinite(d.north[i])) return false;
    return true;
  }
  // The Worker's grid has a value at each lat/lon point; sampleWind() reads cell centers, so the grid's
  // edges sit half a step outside its first and last points.
  function regionGrid(raw, kind){
    var lat = raw.lat, lon = raw.lon;
    var d = { kind: kind, w: lon.from - lon.step / 2, e: lon.from + (lon.count - 0.5) * lon.step,
      s: lat.from - lat.step / 2, n: lat.from + (lat.count - 0.5) * lat.step, cols: lon.count, rows: lat.count,
      east: Float32Array.from(raw.east), north: Float32Array.from(raw.north) };
    return finiteGrid(d) ? d : null;
  }
  function savedWind(){
    try {
      var saved = JSON.parse(localStorage.getItem(WIND_STORE));
      if(!saved || Date.now() - saved.at > WIND_STORE_HOURS * 3600000) return null;
      return regionGrid(saved.raw, 'saved');
    } catch(e){ return null; }
  }
  function refreshRegionWind(){
    if(regionWind && Date.now() - regionWindAt < WIND_REGION_MINUTES * 60000) return Promise.resolve(regionWind);
    if(!regionWindLoading){
      regionWindLoading = windJSON('/elnino-wind.json').then(function(raw){
        var grid = regionGrid(raw, 'region');
        if(!grid) throw new Error('bad wind grid');
        regionWind = grid; regionWindAt = Date.now();
        try { localStorage.setItem(WIND_STORE, JSON.stringify({ at: Date.now(), raw: raw })); } catch(e){}
        return grid;
      }).finally(function(){ regionWindLoading = null; });
    }
    return regionWindLoading;
  }
  function viewBounds(){
    var b = map.getBounds();
    return { w: b.getWest(), e: b.getEast(), s: b.getSouth(), n: b.getNorth() };
  }
  function covers(d, v){ return d && v.w >= d.w && v.e <= d.e && v.s >= d.s && v.n <= d.n; }
  // A shared grid is good to draw from when it reaches most of the view: past its edges the field
  // holds the edge values (see sampleWind), which reads fine at the far fringe of the ocean.
  function reaches(d, v){
    if(!d) return false;
    var x = Math.max(0, Math.min(v.e, d.e) - Math.max(v.w, d.w)), y = Math.max(0, Math.min(v.n, d.n) - Math.max(v.s, d.s));
    return x * y >= 0.6 * (v.e - v.w) * (v.n - v.s);
  }
  function useWind(d){
    windData = d;
    buildField();
    resetParticles();
    runWind();
    if(d.kind !== 'saved'){ windRetry = 0; clearTimeout(windRetryTimer); windRetryTimer = null; }
  }
  function retryWind(){
    if(windRetryTimer || shown() !== 'wind') return;
    var wait = WIND_RETRY_MS[Math.min(windRetry, WIND_RETRY_MS.length - 1)];
    windRetry++;
    windRetryTimer = setTimeout(function(){ windRetryTimer = null; loadWind(); }, wait);
  }
  function loadWind(){
    if(shown() !== 'wind') return;
    var v = viewBounds();
    var wide = v.e - v.w >= WIND_DETAIL_SPAN;
    // Draw straight away from whatever already covers the view: this view's own sample (at a similar
    // scale), else the Worker's grid, else the saved one.
    var d = windData;
    if(d && d.kind === 'detail' && covers(d, v) && (v.e - v.w) > (d.e - d.w) * 0.4) useWind(d);
    else if(reaches(regionWind, v)) useWind(regionWind);
    else { var saved = savedWind(); if(reaches(saved, v)) useWind(saved); else if(!reaches(d, v)) windData = null; }
    // Then freshen it: the Worker's grid, and the page's own sample when zoomed in or outside the grid.
    refreshRegionWind().then(function(grid){
      var now = viewBounds();
      if(shown() === 'wind' && reaches(grid, now) && (!windData || windData.kind !== 'detail' || !covers(windData, now))) useWind(grid);
    }).catch(function(){
      if(shown() === 'wind' && !wide) return; // zoomed in: the page's own sample below covers it
      loadViewWind(viewBounds(), true);
    }).finally(function(){
      if(!windData || windData.kind === 'saved') retryWind();
    });
    if(!wide || (regionWind && !reaches(regionWind, v))) loadViewWind(v, false); // sharper detail when zoomed in
  }
  // This page's own sample of the view from Open-Meteo: a grid over the view plus a margin.
  function loadViewWind(v, fallback){
    var mx = (v.e - v.w) * WIND_MARGIN, my = (v.n - v.s) * WIND_MARGIN;
    var w = v.w - mx, e = v.e + mx, so = Math.max(-85, v.s - my), n = Math.min(85, v.n + my);
    var key = [w, so, e, n].map(function(x){ return x.toFixed(2); }).join(',');
    if(key === windKey) return; // already on its way
    windKey = key;
    var cols = WIND_GRID[0], rows = WIND_GRID[1], pts = [];
    for(var r = 0; r < rows; r++){
      for(var c = 0; c < cols; c++){
        pts.push([w + (c + 0.5) / cols * (e - w), so + (r + 0.5) / rows * (n - so)]);
      }
    }
    var url = 'https://api.open-meteo.com/v1/forecast' +
      '?latitude=' + pts.map(function(p){ return p[1].toFixed(3); }).join(',') +
      '&longitude=' + pts.map(function(p){ return p[0].toFixed(3); }).join(',') +
      '&current=wind_speed_10m,wind_direction_10m&wind_speed_unit=mph';
    windJSON(url).then(function(data){
      if(key !== windKey) return;
      var list = Array.isArray(data) ? data : [data];
      if(list.length !== pts.length) throw new Error('wind: ' + list.length + ' points');
      var east = new Float32Array(list.length), north = new Float32Array(list.length);
      list.forEach(function(z, i){
        var mph = z.current.wind_speed_10m || 0;
        var to = ((z.current.wind_direction_10m + 180) % 360) * Math.PI / 180; // where it's blowing
        east[i] = Math.sin(to) * mph;
        north[i] = Math.cos(to) * mph;
      });
      var grid = { kind: 'detail', w: w, e: e, s: so, n: n, cols: cols, rows: rows, east: east, north: north };
      if(!finiteGrid(grid)) throw new Error('wind grid has gaps');
      if(shown() === 'wind') useWind(grid);
    }).catch(function(){
      if(key === windKey) windKey = null; // so the next try can ask again
      if(fallback || !windData || windData.kind === 'saved') retryWind();
    });
  }
  // While the map moves, the trails would smear, so they hide and pick up again once it settles.
  map.on('movestart', function(){
    if(shown() !== 'wind' || !windCanvas) return;
    cancelAnimationFrame(windRAF);
    windCanvas.classList.add('is-moving');
  });
  map.on('moveend', function(){
    if(shown() !== 'wind' || !windCanvas) return;
    windCanvas.classList.remove('is-moving');
    clearTimeout(windTimer);
    windTimer = setTimeout(loadWind, 250);
  });
  map.on('resize', function(){ if(windCanvas){ sizeWindCanvas(); if(shown() === 'wind') loadWind(); } });
  map.on('load', function(){ mapReady = true; setOverlay(overlay); });

  // ---- moisture ----
  // Water vapor in the whole air column, from the Worker (/elnino-moisture.bin, the 0.25 degree GFS grid
  // every 6 hours for about 3 days). Atmospheric rivers show up as long plumes from the tropics to the
  // coast. Each frame becomes an image for the map, under the contour lines, in the many-color scale
  // weather maps use for this: clear in ordinary air, fading in at 0.7" of water (near the 20 mm usually
  // used for an atmospheric river), up through yellow at about 2" to pink at 2.5" and up. Its edges fade
  // out so the data's limits don't show. An image on the map stretches evenly in Mercator, so its rows
  // are spaced to match. MOIST_SCALE's stops are mirrored by .moisture-bar in index.html.
  var MOIST_SCALE = [[18, 42, 63, 158], [22, 47, 111, 208], [28, 39, 179, 196], [34, 62, 208, 138],
    [40, 201, 226, 79], [46, 255, 201, 60], [54, 255, 122, 60], [62, 255, 63, 160]]; // mm, r, g, b
  var MOIST_FADE = 8;     // mm over which the color fades in
  var MOIST_EDGE = 0.04;  // share of the image that fades out along each side
  var moist = null, moistFailed = false, moistLoading = false;
  var moistFrame = 0, moistStart = 0, moistImages = [], moistColors = null;

  function moistTime(i){
    return new Date(Date.parse(moist.start) + i * moist.stepHours * 3600000);
  }
  function loadMoisture(){
    if(moistLoading) return;
    moistLoading = true;
    moistFailed = false;
    updateTimeLabel();
    fetch('/elnino-moisture.bin')
      .then(function(r){ if(!r.ok) throw new Error('moisture ' + r.status); return r.arrayBuffer(); })
      .then(function(buffer){
        var length = new DataView(buffer).getUint32(0);
        var data = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, length)));
        data.bytes = new Uint8Array(buffer, 4 + length);
        moist = data;
        var ahead = (Date.now() - Date.parse(data.start)) / 3600000 / data.stepHours;
        moistStart = moistFrame = Math.max(0, Math.min(data.frames - 1, Math.round(ahead))); // nearest now
        if(slider && overlay === 'moisture') slider.max = String(data.frames - 1);
        if(shown() === 'moisture') showMoisture(moistFrame);
      })
      .catch(function(){ moistFailed = true; })
      .then(function(){ moistLoading = false; updateTimeLabel(); if(tracking) refreshReadout(); });
  }
  function mercator(lat){
    var s = Math.sin(lat * Math.PI / 180);
    return 0.5 * Math.log((1 + s) / (1 - s));
  }
  // RGBA for every byte value in the file, so drawing a frame is a lookup per pixel.
  function moistTable(){
    var table = new Uint8ClampedArray(256 * 4);
    for(var v = 0; v < 256; v++){
      var mm = v / moist.scale, k = 0;
      while(k < MOIST_SCALE.length - 2 && mm > MOIST_SCALE[k + 1][0]) k++;
      var a = MOIST_SCALE[k], b = MOIST_SCALE[k + 1], t = Math.max(0, Math.min(1, (mm - a[0]) / (b[0] - a[0])));
      for(var n = 0; n < 3; n++) table[v * 4 + n] = a[n + 1] + (b[n + 1] - a[n + 1]) * t;
      table[v * 4 + 3] = 255 * Math.max(0, Math.min(1, (mm - MOIST_SCALE[0][0]) / MOIST_FADE));
    }
    return table;
  }
  function moistImage(i){
    if(moistImages[i]) return moistImages[i];
    moistColors = moistColors || moistTable();
    var lat = moist.lat, lon = moist.lon, rows = lat.count, cols = lon.count;
    var grid = moist.bytes.subarray(i * rows * cols, (i + 1) * rows * cols);
    var top = mercator(lat.from + (rows - 1) * lat.step), bottom = mercator(lat.from);
    var w = Math.min(cols * 2, 1024), h = Math.round(w * (top - bottom) / ((cols - 1) * lon.step * Math.PI / 180));
    var canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    var ctx = canvas.getContext('2d'), img = ctx.createImageData(w, h), px = img.data, colors = moistColors;
    for(var y = 0, o = 0; y < h; y++){
      var la = Math.atan(Math.sinh(top - (y + 0.5) / h * (top - bottom))) * 180 / Math.PI;
      var gy = Math.min(rows - 1.001, (la - lat.from) / lat.step), r = Math.floor(gy), fy = gy - r;
      var edgeY = Math.min(y / h, 1 - y / h);
      for(var x = 0; x < w; x++, o += 4){
        var gx = (x + 0.5) / w * (cols - 1), c = Math.floor(gx), fx = gx - c, at = r * cols + c;
        var near = grid[at] * (1 - fx) + grid[at + 1] * fx;
        var far = grid[at + cols] * (1 - fx) + grid[at + cols + 1] * fx;
        var v4 = Math.round(near * (1 - fy) + far * fy) * 4;
        px[o] = colors[v4];
        px[o + 1] = colors[v4 + 1];
        px[o + 2] = colors[v4 + 2];
        px[o + 3] = colors[v4 + 3] * Math.min(1, Math.min(x / w, 1 - x / w, edgeY) / MOIST_EDGE);
      }
    }
    ctx.putImageData(img, 0, 0);
    return (moistImages[i] = canvas.toDataURL('image/png'));
  }
  function showMoisture(i){
    moistFrame = i;
    if(slider) slider.value = String(i);
    var lat = moist.lat, lon = moist.lon;
    var w = lon.from, e = lon.from + (lon.count - 1) * lon.step, s = lat.from, n = lat.from + (lat.count - 1) * lat.step;
    var coordinates = [[w, n], [e, n], [e, s], [w, s]];
    var source = map.getSource('moisture');
    if(source) source.updateImage({ url: moistImage(i), coordinates: coordinates });
    else {
      map.addSource('moisture', { type: 'image', url: moistImage(i), coordinates: coordinates });
      map.addLayer({ id: 'moisture', type: 'raster', source: 'moisture',
        paint: { 'raster-opacity': 0.75, 'raster-fade-duration': 0, 'raster-resampling': 'linear' } }, 'contour-minor');
    }
    updateTimeLabel();
    if(tracking) refreshReadout();
  }

  // ---- forecast totals (tracker mode) ----
  // One Open-Meteo request covers every zone: hourly snow and liquid precip for the next 7 days from
  // the current hour (summed into 24 h / 3 day / 7 day totals), plus daily sums for the bar charts.
  // The cards sit in a carousel, one at a time; its back / next carets step through the zones and
  // fly the map there.
  var statsRail = document.getElementById('stats-rail');
  var statsState = 'idle'; // idle, loading, done, saved (showing an old copy; tries again next open)
  var FORECAST_KEY = 'storm-forecast';
  var STALE_HOURS = 3;     // older than this, the cards say when it's from
  var staleNote = '';      // that note, once the cards know
  var statIndex = CARDS.indexOf(DEFAULT_VIEW);
  var STAT_WINDOWS = [[24, 'Next 24h'], [72, '3 days'], [168, '7 days']];
  // Bar scales are shared by every card so they compare as you flip through, and never drop
  // below these, so a dusting stays a short bar.
  var SNOW_FLOOR = 4, PRECIP_FLOOR = 0.4;
  function sum(list, hours){
    var t = 0;
    for(var i = 0; i < hours && i < list.length; i++) t += list[i] || 0;
    return t;
  }
  function formatSnow(inches){
    if(inches <= 0) return '0"';
    return inches < 0.5 ? '<1"' : Math.round(inches) + '"';
  }
  function formatPrecip(inches){
    return inches.toFixed(2) + '"';
  }
  function dayName(date){
    return new Date(date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', timeZone: 'America/Los_Angeles' });
  }
  // One bar per day. Each slot is the full chart height so the hover target is bigger than the bar.
  // Bars before `split` (past days, on the region card) are drawn faded.
  function barChart(cls, title, values, max, days, fmt, split){
    return '<span class="stat-chart ' + cls + '">' +
      '<span class="stat-chart-head"><span class="stat-swatch"></span>' + title + '<span class="stat-chart-max">' + fmt(max) + '</span></span>' +
      '<span class="stat-bars">' + values.map(function(v, i){
        var pct = v > 0 ? Math.max(6, v / max * 100) : 0;
        return '<span class="stat-bar' + (i < (split || 0) ? ' is-past' : '') + (i === split ? ' is-today' : '') + '" data-label="' + days[i] + ' ' + fmt(v) + '">' +
          '<span style="height:' + pct.toFixed(1) + '%"></span></span>';
      }).join('') + '</span></span>';
  }
  // A daily line for a measure that isn't a total (temperature). It gets its own chart rather than a
  // second axis, and uses the bars' day columns so it lines up with the precip bars under it. Past
  // days are dashed and today gets a dot; hovering a column shows its value, like the bars.
  function lineChart(cls, title, values, days, fmt, split){
    var lo = Math.min.apply(null, values), hi = Math.max.apply(null, values);
    var pad = Math.max(2, (hi - lo) * 0.2), top = hi + pad, bottom = lo - pad;
    var pts = values.map(function(v, i){
      return [((i + 0.5) / values.length * 100).toFixed(2), ((top - v) / (top - bottom) * 100).toFixed(2)];
    });
    function path(from, to){
      return 'M' + pts.slice(from, to).map(function(p){ return p.join(' '); }).join('L');
    }
    return '<span class="stat-chart ' + cls + '">' +
      '<span class="stat-chart-head"><span class="stat-swatch"></span>' + title +
      '<span class="stat-chart-max">' + fmt(lo) + '–' + fmt(hi) + '</span></span>' +
      '<span class="stat-line">' +
      '<svg class="stat-line-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">' +
      '<path class="is-past" d="' + path(0, split + 1) + '"/><path d="' + path(split, values.length) + '"/></svg>' +
      '<span class="stat-line-dot" style="left:' + pts[split][0] + '%;top:' + pts[split][1] + '%"></span>' +
      '<span class="stat-bars">' + values.map(function(v, i){
        return '<span class="stat-bar" data-label="' + days[i] + ' ' + fmt(v) + '"></span>';
      }).join('') + '</span>' +
      '</span></span>';
  }
  function average(lists){
    return lists[0].map(function(_, i){
      return lists.reduce(function(s, l){ return s + (Number(l[i]) || 0); }, 0) / lists.length;
    });
  }
  function total(list, from, to){
    return list.slice(from, to).reduce(function(s, v){ return s + v; }, 0);
  }
  // A most-snow or most-rain callout: a button that opens the spot on the map, or plain when there's
  // no spot this week. The little target says so.
  function calloutShell(kind, series, label, body){
    if(!hotSpots[kind]) return '<span class="stat-hero ' + series + '">' + body + '</span>';
    return '<button type="button" class="stat-hero ' + series + '" data-hot="' + kind + '" aria-label="' + label + '">' + body +
      '<svg class="stat-hero-go" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7"/><path d="M12 1v4M12 19v4M1 12h4M19 12h4"/></svg></button>';
  }
  // The region card: past 7 days and next 7 averaged over the Cascade and Sierra sites, a plain
  // sentence on how the coming week compares, next week by site, and the El Niño summary.
  function regionCard(sites, list, storm, rainList, summary){
    var d = list.map(function(z){ return z.daily; });
    var snow = average(d.map(function(x){ return x.snowfall_sum; }));
    var precip = average(d.map(function(x){ return x.precipitation_sum; }));
    var temp = average(d.map(function(x){ return x.temperature_2m_mean; }));
    // past_days=7, so index 7 is today, or later in a saved copy
    var todayIndex = d[0].time.indexOf(new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }));
    var TODAY = todayIndex < 0 ? 7 : todayIndex;
    var pastP = total(precip, 0, TODAY), nextP = total(precip, TODAY, 14);
    var pastS = total(snow, 0, TODAY), nextS = total(snow, TODAY, 14);
    var dT = total(temp, TODAY, 14) / 7 - total(temp, 0, TODAY) / 7;
    var mood = nextP > pastP * 1.25 + 0.05 ? 'Wetter week ahead' : nextP < pastP * 0.8 - 0.05 ? 'Drier week ahead' : 'A similar week ahead';
    var tempNote = dT <= -3 ? ', about ' + Math.round(-dT) + '°F colder' : dT >= 3 ? ', about ' + Math.round(dT) + '°F warmer' : '';
    var bySite = sites.map(function(s, i){
      return { name: s.name, spot: s.spot, zone: s.zone, lat: s.lat, lon: s.lon, ft: s.ft, snow: total(d[i].snowfall_sum.map(Number), TODAY, 14), precip: total(d[i].precipitation_sum.map(Number), TODAY, 14) };
    });
    var top = bySite.slice().sort(function(a, b){ return b.snow - a.snow; })[0];
    var trend = mood + tempNote + ': ' + formatPrecip(nextP) + ' of precip and ' + formatSnow(nextS) + ' of snow per site on average, ' +
      'after ' + formatPrecip(pastP) + ' and ' + formatSnow(pastS) + ' this past week.';
    // The snowiest site gets its own callout, a big number apart from the sentence.
    var hero = top.snow >= 0.5
      ? '<span class="stat-hero-num">' + formatSnow(top.snow) + '</span>' +
        '<span class="stat-hero-site"><span class="stat-hero-name">' + top.name + '</span>' +
        '<span>' + top.spot + '</span><span>' + top.ft.toLocaleString() + ' ft</span></span>'
      : '<span class="stat-hero-num">0"</span><span class="stat-hero-site"><span class="stat-hero-name">No snow ahead</span>at any of the ' + sites.length + ' sites</span>';
    // The rainiest spot in the western states: the Worker's pick (National Weather Service forecasts,
    // see worker/elnino.js), or Open-Meteo's if that isn't available. Its own requests, so the card
    // still shows if both fail.
    var wet = null;
    var pick = summary && summary.mostRain;
    var pickSite = pick && RAIN_SITES.filter(function(s){ return s.name === pick.name; })[0];
    if(pickSite){
      wet = { site: pickSite, ft: pick.ft, rain: pick.inches };
    } else if(rainList){
      wet = RAIN_SITES.map(function(s, i){ return { site: s, ft: rainList[i].elevation * 3.28084, rain: total(rainList[i].daily.rain_sum.map(Number), 0, 7) }; })
        .sort(function(a, b){ return b.rain - a.rain; })[0];
    }
    var rainHero = '';
    if(wet){
      hotSpots.rain = wet.rain >= 0.05 ? { name: wet.site.name + ', ' + wet.site.where, title: wet.site.name, lat: wet.site.lat, lon: wet.site.lon, ft: Math.round(wet.ft) } : null;
      rainHero = calloutShell('rain', 'precip', 'Show ' + wet.site.name + ' on the map, the most rain in the next 7 days',
        '<span class="stat-hero-label"><span class="stat-swatch"></span><span>Most rain,<span class="stat-hero-next"> next</span> 7 days</span></span>' +
        '<span class="stat-hero-row">' + (wet.rain >= 0.05
          ? '<span class="stat-hero-num">' + wet.rain.toFixed(1) + '"</span>' +
            '<span class="stat-hero-site"><span class="stat-hero-name">' + wet.site.name + '</span><span>' + wet.site.where + '</span>' +
            '<span>' + Math.round(wet.ft).toLocaleString() + ' ft</span></span>'
          : '<span class="stat-hero-num">0"</span><span class="stat-hero-site"><span class="stat-hero-name">No rain ahead</span>Western US</span>') +
        '</span>');
    }
    hotSpots.snow = top.snow >= 0.5 ? { name: top.spot, title: top.name, zone: top.zone, lat: top.lat, lon: top.lon, ft: top.ft } : null;
    var snowHero = calloutShell('snow', 'snow', 'Show ' + top.spot + ' on the map, the most snow in the next 7 days',
      '<span class="stat-hero-label"><span class="stat-swatch"></span><span>Most snow,<span class="stat-hero-next"> next</span> 7 days</span></span>' +
      '<span class="stat-hero-row">' + hero + '</span>');
    var dates = d[0].time;
    var days = dates.map(function(t, i){ return i === TODAY ? 'Today' : dayName(t); });
    var label = function(t){ return new Date(t + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); };
    var snowMax = Math.max.apply(null, [2].concat(snow)), precipMax = Math.max.apply(null, [0.2].concat(precip));
    return '<div class="stat-card stat-card-region" data-stat-view="west">' +
      '<span class="stat-head">' + stormTitle('Pacific Maritime El Ni&ntilde;o', storm) + '</span>' +
      '<span class="stat-target">Cascades to Sierra &middot; ' + sites.length + ' sites</span>' + staleNote +
      '<span class="stat-heroes">' + snowHero + rainHero + '</span>' +
      '<span class="stat-trend">' + trend + '</span>' +
      '<span class="stat-charts"><span class="stat-charts-inner">' +
      '<span class="stat-chart-head stat-section-head">Past week &middot; next week</span>' +
      lineChart('temp', 'Avg temp', temp, days, function(x){ return Math.round(x) + '°'; }, TODAY) +
      barChart('precip', 'Precip', precip, precipMax, days, formatPrecip, TODAY) +
      barChart('snow', 'Snow', snow, snowMax, days, function(x){ return x.toFixed(1) + '"'; }, TODAY) +
      '<span class="stat-days stat-days-range"><span>' + label(dates[0]) + '</span><span>Today</span><span>' + label(dates[13]) + '</span></span>' +
      '<span class="stat-chart-head stat-sites-head">Next 7 days by site</span>' +
      '<span class="stat-grid stat-sites"><span></span>' +
      '<span class="stat-col snow"><span class="stat-swatch"></span>Snow</span>' +
      '<span class="stat-col precip"><span class="stat-swatch"></span>Precip</span>' +
      bySite.map(function(s){
        return '<span>' + s.name + '</span><span class="stat-val">' + formatSnow(s.snow) + '</span><span class="stat-val">' + formatPrecip(s.precip) + '</span>';
      }).join('') + '</span>' +
      '<span class="stat-enso">' +
      '<span class="stat-chart-head">El Ni&ntilde;o 2026&ndash;27</span>' +
      '<span class="stat-enso-headline">' + ENSO.headline + '</span>' +
      '<span class="stat-enso-text">' + ENSO.text + '</span>' +
      '<span class="stat-enso-source">' + ENSO.source + '</span>' +
      '</span>' +
      '</span></span>' +
      cardFooter(0) +
      '</div>';
  }
  // ---- zone panels: Snow / Wind / Odds ----
  // Each zone card has three tabs, modeled on OpenSnow's feature set (not its look): snow first, then
  // wind, then likelihood. The tab choice is shared by every card so paging keeps it.
  var TABS = [['snow', 'Snow'], ['wind', 'Wind'], ['odds', 'Odds']];
  var LIFT_HOLD_MPH = 40;    // gusts around here start holding exposed lifts
  // NOAA WPC winter odds, days 1-3: map layer -> [day index, inches]
  var WPC_LAYERS = { 1: [0, 4], 2: [0, 8], 3: [0, 12], 6: [1, 4], 7: [1, 8], 8: [1, 12], 11: [2, 4], 12: [2, 8], 13: [2, 12] };
  var WPC_URL = 'https://mapservices.weather.noaa.gov/vector/rest/services/precip/wpc_prob_winter_precip/MapServer/identify' +
    '?geometryType=esriGeometryPoint&sr=4326&layers=all&tolerance=1&mapExtent=-125,32,-114,50&imageDisplay=400,400,96&returnGeometry=false&f=json&geometry=';

  // Hourly values grouped onto the daily dates (local time), reduced with fn.
  function byDay(dates, h, key, fn){
    var groups = {};
    h.time.forEach(function(t, i){
      var d = t.slice(0, 10);
      if(h[key][i] == null) return;
      (groups[d] = groups[d] || []).push(h[key][i]);
    });
    return dates.map(function(d){ return groups[d] ? fn(groups[d], d) : null; });
  }
  function maxOf(list){ return Math.max.apply(null, list); }
  // Mean wind direction for a day: average the hourly vectors so 350 and 10 make 0, not 180.
  function meanDirection(dirs){
    var x = 0, y = 0;
    dirs.forEach(function(d){ x += Math.sin(d * Math.PI / 180); y += Math.cos(d * Math.PI / 180); });
    return (Math.atan2(x, y) * 180 / Math.PI + 360) % 360;
  }
  function compass(deg){
    return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8];
  }
  // ECMWF ensemble (control + 50 members): per day, the share of runs with 6" or more.
  function ensembleDays(z){
    if(!z || !z.daily) return null;
    var keys = Object.keys(z.daily).filter(function(k){ return k.indexOf('snowfall_sum') === 0; });
    return z.daily.time.map(function(_, i){
      var v = keys.map(function(k){ return Number(z.daily[k][i]) || 0; });
      return { chance6: v.filter(function(x){ return x >= 6; }).length / v.length };
    });
  }
  // WPC identify result -> grid[day][inches] = "10–39%" etc. No polygon at the point means under 10%.
  function wpcGrid(res){
    var grid = [0, 1, 2].map(function(){ return { 4: '<10%', 8: '<10%', 12: '<10%' }; });
    ((res && res.results) || []).forEach(function(r){
      var m = WPC_LAYERS[r.layerId];
      if(!m) return;
      var cat = (r.attributes && r.attributes['Outlook Category']) || '';
      grid[m[0]][m[1]] = ((cat.match(/\(([^)]+)\)/) || [])[1] || cat).replace('-', '–');
    });
    return grid;
  }

  // Snow tab: totals for days 1-5 and 6-10, then the snow and precip bars by day.
  function snowPanel(days, snow, precip, snowMax, precipMax){
    var letters = days.map(function(n){ return n.charAt(0); });
    return '<span class="stat-panel" data-panel="snow">' +
      '<span class="stat-split"><span><b>' + formatSnow(total(snow, 0, 5)) + '</b> days 1\u20135</span><span><b>' + formatSnow(total(snow, 5, 10)) + '</b> days 6\u201310</span></span>' +
      barChart('snow', 'Snow by day', snow, snowMax, days, function(x){ return x.toFixed(1) + '"'; }) +
      barChart('precip', 'Precip by day', precip, precipMax, days, formatPrecip) +
      '<span class="stat-days">' + letters.map(function(n){ return '<span>' + n + '</span>'; }).join('') + '</span>' +
      '</span>';
  }
  // Wind tab: the next 24 hours in words, then each day's peak gust with its direction, and a line
  // where lifts start to hold.
  function windPanel(days, gusts, dirs, nextGust, nextDir){
    var max = Math.max(60, maxOf(gusts.filter(function(v){ return v != null; }).concat([0])) + 5);
    var held = gusts.filter(function(g){ return g >= LIFT_HOLD_MPH; }).length;
    return '<span class="stat-panel" data-panel="wind">' +
      '<span class="stat-split"><span><b>' + Math.round(nextGust) + ' mph</b> gusts next 24h, from the ' + compass(nextDir) + '</span></span>' +
      '<span class="stat-chart wind"><span class="stat-chart-head"><span class="stat-swatch"></span>Peak gust by day<span class="stat-chart-max">' + max + ' mph</span></span>' +
      '<span class="stat-bars stat-bars-10">' +
      '<span class="stat-ref stat-ref-hold" style="bottom:' + (LIFT_HOLD_MPH / max * 100).toFixed(1) + '%"><span>lift holds ' + LIFT_HOLD_MPH + '</span></span>' +
      gusts.map(function(g, i){
        var pct = g ? Math.max(4, g / max * 100) : 0;
        return '<span class="stat-bar' + (g >= LIFT_HOLD_MPH ? ' is-high' : '') + '" data-label="' + days[i] + ' ' + Math.round(g || 0) + ' mph ' + compass(dirs[i] || 0) + '">' +
          '<span style="height:' + pct.toFixed(1) + '%"></span></span>';
      }).join('') + '</span></span>' +
      // arrows point where the wind is blowing to
      '<span class="stat-arrows">' + dirs.map(function(d){
        return '<span><svg viewBox="0 0 12 12" style="transform:rotate(' + Math.round(((d || 0) + 180) % 360) + 'deg)" aria-hidden="true"><path d="M6 1v10M2.5 4.5 6 1l3.5 3.5"/></svg></span>';
      }).join('') + '</span>' +
      '<span class="stat-days">' + days.map(function(n){ return '<span>' + n.charAt(0) + '</span>'; }).join('') + '</span>' +
      '<span class="stat-note-inline">' + (held ? held + (held === 1 ? ' day' : ' days') + ' with gusts over ' + LIFT_HOLD_MPH + ' mph' : 'No days with gusts over ' + LIFT_HOLD_MPH + ' mph') + '</span>' +
      '</span>';
  }
  // Odds tab: NOAA's days 1-3 chances of 4, 8 and 12 inches, then the share of ensemble runs with 6"+
  // for each of the 10 days.
  function oddsPanel(days, wpc, ens){
    var wpcDays = days.slice(0, 3);
    var table = wpc
      ? '<span class="stat-chart-head">NOAA chance of snow</span>' +
        '<span class="stat-odds"><span></span>' + wpcDays.map(function(d){ return '<span class="stat-col">' + d + '</span>'; }).join('') +
        [4, 8, 12].map(function(inch){
          return '<span>' + inch + '"+</span>' + [0, 1, 2].map(function(day){
            var v = wpc[day][inch];
            return '<span class="stat-val' + (v === '<10%' ? ' is-low' : '') + '">' + v + '</span>';
          }).join('');
        }).join('') + '</span>'
      : '<span class="stat-note-inline">NOAA odds unavailable</span>';
    var chance = ens
      ? '<span class="stat-chart odds"><span class="stat-chart-head"><span class="stat-swatch"></span>Chance of 6"+ by day<span class="stat-chart-max">100%</span></span>' +
        '<span class="stat-bars stat-bars-10">' + ens.map(function(r, i){
          var pct = r.chance6 * 100;
          return '<span class="stat-bar" data-label="' + days[i] + ' ' + Math.round(pct) + '%"><span style="height:' + (pct ? Math.max(4, pct) : 0).toFixed(1) + '%"></span></span>';
        }).join('') + '</span></span>' +
        '<span class="stat-days">' + days.map(function(n){ return '<span>' + n.charAt(0) + '</span>'; }).join('') + '</span>' +
        '<span class="stat-note-inline">Share of 51 ECMWF ensemble runs</span>'
      : '<span class="stat-note-inline">Ensemble odds unavailable</span>';
    return '<span class="stat-panel" data-panel="odds">' + table + chance + '</span>';
  }
  function tabBar(){
    return '<span class="stat-tabs" role="tablist">' + TABS.map(function(t){
      return '<button type="button" role="tab" data-stat-tab="' + t[0] + '">' + t[1] + '</button>';
    }).join('') + '</span>';
  }

  // Card titles take their color from the storm coming in the next 24 hours at the target: dark red
  // for an extreme one, red for a big one, yellow for a moderate one, plain ink for none. The Overview
  // takes the biggest of them. The storm-risk legend above the cards is built from these too.
  var STORM = { extreme: { snow: 18, precip: 3 }, big: { snow: 6, precip: 1 }, mid: { snow: 1, precip: 0.25 } }; // inches in 24 h
  var STORM_ORDER = ['none', 'mid', 'big', 'extreme'];
  var STORM_LABEL = { extreme: 'Extreme storm in the next 24 hours', big: 'Big storm in the next 24 hours', mid: 'Some snow or rain in the next 24 hours', none: 'No storm in the next 24 hours' };
  var STORM_NAME = { none: 'No storm', mid: 'Moderate', big: 'Big', extreme: 'Extreme' };
  function stormLevel(snow24, precip24){
    if(snow24 >= STORM.extreme.snow || precip24 >= STORM.extreme.precip) return 'extreme';
    if(snow24 >= STORM.big.snow || precip24 >= STORM.big.precip) return 'big';
    if(snow24 >= STORM.mid.snow || precip24 >= STORM.mid.precip) return 'mid';
    return 'none';
  }
  // Storm-risk legend: a small label above the cards that opens to show every level, its thresholds,
  // and how the level is assessed. The rows come from STORM, so they always match the titles.
  var legendRows = document.getElementById('storm-legend-rows');
  if(legendRows){
    // Header, then one row per level: its snow and precip thresholds (either one sets the level).
    legendRows.innerHTML = '<li class="storm-legend-head" aria-hidden="true"><span></span><span>Level</span><span>Snow</span><span>Precip</span></li>' +
      STORM_ORDER.map(function(k){
        var snow = k === 'none' ? '&lt;' + STORM.mid.snow + '"' : STORM[k].snow + '"+';
        var precip = k === 'none' ? '&lt;' + STORM.mid.precip + '"' : STORM[k].precip + '"+';
        return '<li><span class="storm-legend-swatch storm-' + k + '" aria-hidden="true"></span>' +
          '<span class="storm-legend-name storm-' + k + '">' + STORM_NAME[k] + '</span>' +
          '<span class="storm-legend-val"><span class="sr-only">snow </span>' + snow + '</span>' +
          '<span class="storm-legend-val"><span class="sr-only">precip </span>' + precip + '</span></li>';
      }).join('');
  }
  var legendToggle = document.querySelector('.storm-legend-toggle');
  var legendPanel = document.getElementById('storm-legend-panel');
  function openStormLegend(open){
    if(!legendToggle) return;
    legendToggle.setAttribute('aria-expanded', String(open));
    legendPanel.hidden = !open;
  }
  if(legendToggle){
    legendToggle.addEventListener('click', function(){ openStormLegend(legendPanel.hidden); });
    document.addEventListener('click', function(e){ if(!legendPanel.hidden && !e.target.closest('.storm-legend')) openStormLegend(false); });
  }

  // The label rides along as a tooltip and for screen readers, so the color isn't the only signal.
  function stormTitle(text, level){
    return '<span class="stat-name storm-' + level + '" title="' + STORM_LABEL[level] + '">' + text +
      '<span class="sr-only"> (' + STORM_LABEL[level].toLowerCase() + ')</span></span>';
  }

  function saveForecast(copy){
    try { localStorage.setItem(FORECAST_KEY, JSON.stringify(copy)); } catch(e){}
  }
  function savedForecast(){
    try { return JSON.parse(localStorage.getItem(FORECAST_KEY)); } catch(e){ return null; }
  }
  function loadStats(){
    if(!statsRail || (statsState !== 'idle' && statsState !== 'saved')) return;
    if(statsState === 'idle') statsRail.innerHTML = '<p class="stat-note">Loading forecast&hellip;</p>';
    statsState = 'loading';
    var pts = ZONES.map(function(k){ return VIEWS[k].target; });
    var where = '?latitude=' + pts.map(function(p){ return p.lat; }).join(',') +
      '&longitude=' + pts.map(function(p){ return p.lon; }).join(',') +
      '&elevation=' + pts.map(function(p){ return Math.round(p.ft / 3.28084); }).join(',');
    var url = 'https://api.open-meteo.com/v1/forecast' + where +
      '&hourly=precipitation,snowfall,wind_gusts_10m,wind_direction_10m&forecast_hours=240' +
      '&daily=snowfall_sum,precipitation_sum&forecast_days=10' +
      '&precipitation_unit=inch&wind_speed_unit=mph&timezone=America%2FLos_Angeles';
    var ensembleUrl = 'https://ensemble-api.open-meteo.com/v1/ensemble' + where +
      '&models=ecmwf_ifs025&daily=snowfall_sum&forecast_days=10&precipitation_unit=inch&timezone=America%2FLos_Angeles';
    var sites = REGION_SITES.concat(ZONES.filter(function(k){ return !VIEWS[k].target.landmark; }).map(function(k){
      var t = VIEWS[k].target;
      return { name: VIEWS[k].label, spot: t.name, zone: k, lat: t.lat, lon: t.lon, ft: t.ft };
    }));
    var regionUrl = 'https://api.open-meteo.com/v1/forecast' +
      '?latitude=' + sites.map(function(p){ return p.lat; }).join(',') +
      '&longitude=' + sites.map(function(p){ return p.lon; }).join(',') +
      '&elevation=' + sites.map(function(p){ return Math.round(p.ft / 3.28084); }).join(',') +
      '&daily=snowfall_sum,precipitation_sum,temperature_2m_mean&past_days=7&forecast_days=7' +
      '&precipitation_unit=inch&temperature_unit=fahrenheit&timezone=America%2FLos_Angeles';
    var rainUrl = 'https://api.open-meteo.com/v1/forecast' +
      '?latitude=' + RAIN_SITES.map(function(p){ return p.lat; }).join(',') +
      '&longitude=' + RAIN_SITES.map(function(p){ return p.lon; }).join(',') +
      '&daily=rain_sum&forecast_days=7&precipitation_unit=inch&timezone=America%2FLos_Angeles';
    function getJSON(u){
      return fetch(u).then(function(r){ if(!r.ok) throw new Error(u + ' ' + r.status); return r.json(); });
    }
    function optional(promise){ return promise.catch(function(){ return null; }); } // these can fail alone
    function asList(x){ return Array.isArray(x) ? x : [x]; }
    // The Worker's copy, so visitors don't spend Open-Meteo's per-address limit. The same requests
    // from here if that can't be reached (as in the local preview).
    function forecast(){
      return getJSON('/elnino-forecast.json').then(function(data){
        if(!data.zones) throw new Error('no forecast');
        return data;
      }).catch(function(){
        return Promise.all([getJSON(url), getJSON(regionUrl), optional(getJSON(ensembleUrl))]).then(function(got){
          return { updated: new Date().toISOString(), zones: got[0], region: got[1], ensemble: got[2] };
        });
      });
    }
    // A cold rebuild can take a few seconds; the cards don't wait past this for it.
    var summaryReady = optional(Promise.race([getJSON('/elnino.json'), new Promise(function(done){ setTimeout(done, 4000); })]));
    Promise.all([
      optional(forecast()),
      Promise.all(pts.map(function(p){ return optional(getJSON(WPC_URL + p.lon + ',' + p.lat)); })),
      summaryReady.then(function(s){ return s && s.mostRain ? null : optional(getJSON(rainUrl)); }),
      summaryReady
    ])
      .then(function(all){
        var data = all[0], odds = all[1], rain = all[2], summary = all[3], saved = null;
        // Never empty: if nothing came back, this browser's last forecast stands in.
        if(data) saveForecast({ data: data, rain: rain, summary: summary });
        else {
          saved = savedForecast();
          if(!saved) throw new Error('no forecast');
          data = saved.data;
          rain = rain || saved.rain;
          summary = summary || saved.summary;
        }
        var hoursOld = Math.max(0, Math.floor((Date.now() - Date.parse(data.updated)) / 3600000));
        staleNote = hoursOld >= STALE_HOURS
          ? '<span class="stat-note-inline">Saved forecast from ' + formatTime(new Date(data.updated)) + '</span>' : '';
        var list = asList(data.zones);
        // Hourly data starts when it was fetched; "next 24 h" starts now.
        if(hoursOld) list.forEach(function(z){
          Object.keys(z.hourly).forEach(function(k){ z.hourly[k] = z.hourly[k].slice(hoursOld); });
        });
        var ensList = data.ensemble ? asList(data.ensemble) : [];
        var ens = ZONES.map(function(_, i){ return ensembleDays(ensList[i]); });
        // one snow scale and one precip scale for every zone card, so they compare as you page
        var snowMax = SNOW_FLOOR, precipMax = PRECIP_FLOOR;
        list.forEach(function(z){
          snowMax = Math.max.apply(null, [snowMax].concat(z.daily.snowfall_sum.map(Number)));
          precipMax = Math.max.apply(null, [precipMax].concat(z.daily.precipitation_sum.map(Number)));
        });
        var storms = ZONES.map(function(_, i){
          return stormLevel(sum(list[i].hourly.snowfall, 24), sum(list[i].hourly.precipitation, 24));
        });
        var worst = storms.reduce(function(a, b){ return STORM_ORDER.indexOf(b) > STORM_ORDER.indexOf(a) ? b : a; }, 'none');
        statsRail.innerHTML = regionCard(sites, asList(data.region), worst, Array.isArray(rain) ? rain : null, summary) + ZONES.map(function(k, i){
          var v = VIEWS[k], t = v.target, h = list[i].hourly, d = list[i].daily;
          var days = d.time.map(dayName);
          var snow = d.snowfall_sum.map(Number);
          var gusts = byDay(d.time, h, 'wind_gusts_10m', maxOf);
          var dirs = byDay(d.time, h, 'wind_direction_10m', meanDirection);
          var next24 = h.wind_gusts_10m.slice(0, 24).map(Number);
          var nextGust = maxOf(next24);
          var nextDir = meanDirection(h.wind_direction_10m.slice(0, 24).map(Number));
          var rows = STAT_WINDOWS.map(function(w){
            return '<span>' + w[1] + '</span>' +
              '<span class="stat-val">' + formatSnow(sum(h.snowfall, w[0])) + '</span>' +
              '<span class="stat-val">' + formatPrecip(sum(h.precipitation, w[0])) + '</span>';
          }).join('');
          return '<div class="stat-card" data-stat-view="' + k + '">' +
            '<span class="stat-head">' + stormTitle(v.title || v.label, storms[i]) + '</span>' +
            '<span class="stat-target">' + t.name + ' &middot; ' + t.ft.toLocaleString() + ' ft</span>' + staleNote +
            '<span class="stat-grid"><span></span>' +
            '<span class="stat-col snow"><span class="stat-swatch"></span>Snow</span>' +
            '<span class="stat-col precip"><span class="stat-swatch"></span>Precip</span>' + rows + '</span>' +
            '<span class="stat-charts"><span class="stat-charts-inner">' +
            tabBar() +
            snowPanel(days, snow, d.precipitation_sum.map(Number), snowMax, precipMax) +
            windPanel(days, gusts, dirs, nextGust, nextDir) +
            oddsPanel(days, odds[i] ? wpcGrid(odds[i]) : null, ens[i]) +
            '</span></span>' +
            cardFooter(i + 1) +
            '</div>';
        }).join('');
        statsState = saved ? 'saved' : 'done';
        loadStats.retried = false;
        showTab(currentTab);
        updateCarousel();
      })
      .catch(function(){
        // One quiet retry: the free forecast API sometimes refuses a burst of requests.
        if(!loadStats.retried){
          loadStats.retried = true;
          statsState = 'idle';
          setTimeout(loadStats, 4000);
          return;
        }
        loadStats.retried = false;
        statsRail.innerHTML = '<p class="stat-note">Forecast unavailable. It\u2019ll try again next time the tracker opens.</p>';
        statsState = 'idle';
      });
  }
  var currentTab = 'snow';
  function showTab(tab){
    currentTab = tab;
    if(!statsRail) return;
    statsRail.setAttribute('data-tab', tab);
    statsRail.querySelectorAll('[data-stat-tab]').forEach(function(b){
      b.setAttribute('aria-selected', String(b.getAttribute('data-stat-tab') === tab));
    });
  }
  // ---- mountain cams ----
  // ALERTCalifornia (UC San Diego) runs pan-tilt cameras on peaks and lookouts and publishes each
  // one's latest frame, time stamped. Their feed lists every camera's position and current heading, so
  // each card picks the nearest camera within 25 miles that is pointed at its target (or sits on it),
  // then the nearest of the rest. Thumbnails are 480 x 270.
  var CAM_FEED = 'https://cameras.alertcalifornia.org/public-camera-data/all_cameras-v3.json';
  var CAM_IMG = 'https://cameras.alertcalifornia.org/public-camera-data/{id}/latest-thumb.jpg';
  var CAM_PAGE = 'https://cameras.alertcalifornia.org/?id={id}'; // the camera's live view
  var CAM_RANGE_MI = 25, HOT_CAM_RANGE_MI = 50; // the feed covers California and a little past it
  var camPicks = {};  // zone -> cameras to try, best first
  var camFeed = null; // promise, fetched once
  var camFeatures = null;
  function miles(lat1, lon1, lat2, lon2){
    var r = Math.PI / 180, dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
    var h = Math.pow(Math.sin(dLat / 2), 2) + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.pow(Math.sin(dLon / 2), 2);
    return 7917.6 * Math.asin(Math.sqrt(h));
  }
  function bearing(lat1, lon1, lat2, lon2){
    var r = Math.PI / 180, dLon = (lon2 - lon1) * r;
    var y = Math.sin(dLon) * Math.cos(lat2 * r);
    var x = Math.cos(lat1 * r) * Math.sin(lat2 * r) - Math.sin(lat1 * r) * Math.cos(lat2 * r) * Math.cos(dLon);
    return (Math.atan2(y, x) / r + 360) % 360;
  }
  function rankCams(t, range){
    return camFeatures.map(function(f){
      var c = f.geometry.coordinates, p = f.properties;
      var mi = miles(c[1], c[0], t.lat, t.lon);
      var off = p.az_current == null ? 180 : Math.abs(((bearing(c[1], c[0], t.lat, t.lon) - p.az_current + 540) % 360) - 180);
      return { id: p.id, name: p.name, mi: Math.round(mi * 10) / 10, facing: (mi < 1 && !t.landmark) || off <= (p.fov || 60) / 2 };
    }).filter(function(c){ return c.mi <= range; })
      .sort(function(a, b){ return (b.facing - a.facing) || (a.mi - b.mi); })
      .slice(0, 3);
  }
  function pickCams(feed){
    camFeatures = feed.features;
    ZONES.forEach(function(k){ camPicks[k] = rankCams(VIEWS[k].target, CAM_RANGE_MI); });
  }
  function loadCamFeed(){
    if(!camFeed) camFeed = fetch(CAM_FEED).then(function(r){ return r.json(); }).then(pickCams).catch(function(){});
    return camFeed;
  }

  // The still sits in the target's map label (shown on the selected target only). Latest frame from
  // the best camera that answers; the query changes once a minute so a fresh frame is fetched without
  // hammering the server.
  function showCam(node, k, n){
    var t = k === HOT ? hotTarget : VIEWS[k].target;
    var cams = (!t.fixedCams && camPicks[k] && camPicks[k].length) ? camPicks[k] : (t.cams || []);
    var box = node.querySelector('.target-cam');
    var img = box && box.querySelector('img');
    if(!img) return;
    var link = box.querySelector('.target-cam-link');
    if(n >= cams.length){
      var none = !cams.length && !!camFeatures; // the feed loaded and nothing's in range
      box.classList.add('is-offline');
      box.classList.toggle('is-none', none);
      box.querySelector('.target-cam-name').textContent = none ? 'No mountain cam nearby' : 'Cams offline';
      box.querySelector('.target-cam-dist').textContent = '';
      link.hidden = true;
      return;
    }
    var cam = cams[n];
    box.classList.remove('is-offline', 'is-none');
    link.href = cam.link || CAM_PAGE.replace('{id}', cam.id);
    link.setAttribute('aria-label', 'View the ' + cam.name + ' cam in a new tab');
    link.hidden = false;
    img.onerror = function(){ showCam(node, k, n + 1); };
    img.alt = 'Latest still from the ' + cam.name + ' camera';
    var src = cam.url || CAM_IMG.replace('{id}', cam.id);
    img.src = src + (src.indexOf('?') < 0 ? '?' : '&') + 't=' + Math.floor(Date.now() / 60000);
    box.querySelector('.target-cam-name').textContent = cam.name;
    box.querySelector('.target-cam-dist').textContent = cam.credit ||
      (cam.mi < 1 ? 'on the mountain' : cam.mi + ' mi away') + ' · ALERTCalifornia';
  }
  function refreshCams(){
    loadCamFeed().then(function(){
      markers.forEach(function(m){
        var node = m.getElement();
        showCam(node, node.getAttribute('data-zone'), 0);
      });
      if(hotMarker) showCam(hotMarker.getElement(), HOT, 0);
    });
  }
  setInterval(function(){ if(tracking) refreshCams(); }, 60000);

  // Each card carries its own footer (back / next in the corners, the count, and on phones the expand
  // arrow), so a card and its footer slide as one piece. Cards keep their own heights; nothing
  // animates vertically while paging.
  function cardFooter(i){
    return '<span class="stats-nav">' +
      '<button type="button" data-stats-step="-1" aria-label="Previous location"' + (i === 0 ? ' disabled' : '') + '>' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg></button>' +
      '<span class="stats-nav-mid"><span>' + (i + 1) + ' / ' + CARDS.length + '</span>' +
      '<button type="button" class="stats-expand" data-stats-expand aria-expanded="false" aria-label="Show daily charts">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button></span>' +
      '<button type="button" data-stats-step="1" aria-label="Next location"' + (i === CARDS.length - 1 ? ' disabled' : '') + '>' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg></button>' +
      '</span>';
  }

  function updateCarousel(){
    if(!statsRail) return;
    if(CARDS.indexOf(currentView) >= 0) statIndex = CARDS.indexOf(currentView);
    if(statsState !== 'idle' && statsRail.querySelector('.stat-card')) statsRail.style.transform = 'translateX(' + (-100 * statIndex) + '%)';
    statsRail.querySelectorAll('[data-stat-view]').forEach(function(card, i){
      card.classList.toggle('is-current', card.getAttribute('data-stat-view') === currentView);
      card.inert = i !== statIndex; // off-screen cards (and their footers) stay out of tab order
    });
  }
  // One listener for every card: tabs switch Snow / Wind / Odds (on every card at once), footer arrows
  // page, the expand arrow opens the panels on phones (all cards together), and a click anywhere else
  // on a card flies the map there.
  var statsEl = document.getElementById('site-stats');
  if(statsRail) statsRail.addEventListener('click', function(e){
    var tab = e.target.closest('[data-stat-tab]');
    var step = e.target.closest('[data-stats-step]');
    var expand = e.target.closest('[data-stats-expand]');
    var card = e.target.closest('[data-stat-view]');
    var hotButton = e.target.closest('[data-hot]');
    if(hotButton){
      openHot(hotButton.getAttribute('data-hot'));
    } else if(tab){
      showTab(tab.getAttribute('data-stat-tab'));
    } else if(step){
      var i = Math.max(0, Math.min(CARDS.length - 1, statIndex + parseInt(step.getAttribute('data-stats-step'), 10)));
      select(CARDS[i], true);
    } else if(expand){
      var open = !statsEl.classList.contains('is-expanded');
      statsEl.classList.toggle('is-expanded', open);
      statsRail.querySelectorAll('[data-stats-expand]').forEach(function(b){
        b.setAttribute('aria-expanded', String(open));
        b.setAttribute('aria-label', open ? 'Hide daily charts' : 'Show daily charts');
      });
    } else if(card){
      select(card.getAttribute('data-stat-view'), true);
    }
  });

  // ---- location readout (top bar) ----
  var WEATHER_CODES = {
    0: 'Clear', 1: 'Mostly Clear', 2: 'Partly Cloudy', 3: 'Overcast',
    45: 'Fog', 48: 'Fog',
    51: 'Light Drizzle', 53: 'Drizzle', 55: 'Heavy Drizzle',
    56: 'Freezing Drizzle', 57: 'Freezing Drizzle',
    61: 'Light Rain', 63: 'Rain', 65: 'Heavy Rain',
    66: 'Freezing Rain', 67: 'Freezing Rain',
    71: 'Light Snow', 73: 'Snow', 75: 'Heavy Snow', 77: 'Snow Grains',
    80: 'Rain Showers', 81: 'Rain Showers', 82: 'Violent Showers',
    85: 'Snow Showers', 86: 'Snow Showers',
    95: 'Thunderstorm', 96: 'Thunderstorm', 99: 'Thunderstorm'
  };
  function refreshReadout(){
    updateReadout(tracking && currentView ? VIEWS[currentView] : HOME);
  }
  var coordsEl = document.querySelector('.geo-coords');
  var weatherLine = document.getElementById('weather-line');
  var elevLine = document.getElementById('elev-line');
  var readoutFor = null;
  function updateReadout(v){
    if(!weatherLine || !elevLine) return;
    if(v === VIEWS.west){
      // Whole-coast view: the readout names the overlay instead of one spot (and the radar's time).
      readoutFor = v;
      if(coordsEl) coordsEl.textContent = 'WEST COAST';
      var d = validAt(frame);
      weatherLine.textContent = overlay === 'wind' ? 'Wind' : overlay === 'temp' ? 'Temperature' : overlay === 'moisture' ? 'Moisture' : 'Forecast radar';
      if(overlay === 'moisture') d = moist ? moistTime(moistFrame) : null;
      elevLine.textContent = overlay === 'wind' ? 'Now' : overlay === 'temp' ? 'NOAA forecast' : d ? formatTime(d) : '…';
      return;
    }
    if(readoutFor === v) return;
    readoutFor = v;
    var t = v.target;
    if(coordsEl) coordsEl.textContent = v.coords || formatCoords(t);
    weatherLine.innerHTML = '&hellip;';
    // Published elevation, not a lookup: elevation services smooth summits down by 30-200 ft.
    elevLine.textContent = t.ft.toLocaleString() + "'";
    var key = v === HOME ? 'home' : currentView;
    weatherNow(key, t).then(function(now){
      if(readoutFor !== v) return;
      weatherLine.textContent = now ? Math.round(now.temperature) + '°F, ' + (WEATHER_CODES[now.code] || 'Unknown') : '';
    });
  }
  // Current weather for a spot: the Worker's copy (15 minutes old at most, shared by every visitor),
  // then Open-Meteo directly, then the last reading this browser saw, so the top bar isn't left empty.
  var WEATHER_KEY = 'storm-weather';
  var WEATHER_KEEP_MS = 86400000; // past a day, a saved reading says nothing useful
  var WEATHER_REFRESH_MS = 900000;
  var weatherAll = null, weatherAt = 0;
  function savedWeather(){
    try { return JSON.parse(localStorage.getItem(WEATHER_KEY)) || {}; } catch(e){ return {}; }
  }
  function saveWeather(places){
    var at = Date.now(), saved = savedWeather();
    Object.keys(places).forEach(function(k){ saved[k] = { temperature: places[k].temperature, code: places[k].code, at: at }; });
    try { localStorage.setItem(WEATHER_KEY, JSON.stringify(saved)); } catch(e){}
  }
  function weatherNow(key, t){
    if(!weatherAll || Date.now() - weatherAt > WEATHER_REFRESH_MS){
      weatherAt = Date.now();
      weatherAll = fetch('/elnino-weather.json')
        .then(function(r){ if(!r.ok) throw new Error('weather ' + r.status); return r.json(); })
        .then(function(data){ saveWeather(data.places); return data.places; })
        .catch(function(){ weatherAt = 0; return {}; }); // ask again next time
    }
    return weatherAll.then(function(places){
      if(places[key]) return places[key];
      return fetch('https://api.open-meteo.com/v1/forecast?latitude=' + t.lat + '&longitude=' + t.lon +
        '&elevation=' + Math.round(t.ft / 3.28084) + '&current_weather=true&temperature_unit=fahrenheit')
        .then(function(r){ if(!r.ok) throw new Error('weather ' + r.status); return r.json(); })
        .then(function(data){
          var now = { temperature: data.current_weather.temperature, code: data.current_weather.weathercode }, one = {};
          one[key] = now;
          saveWeather(one);
          return now;
        });
    }).catch(function(){
      var last = savedWeather()[key];
      return last && Date.now() - last.at < WEATHER_KEEP_MS ? last : null;
    });
  }

  // ---- view picker (footer) ----
  // Framed views (the whole coast, Tahoe) keep clear of the top bar, the radar timeline, location tabs
  // and footer, and the totals card (left column on desktop, a band across the top on phones).
  function framePadding(){
    return window.innerWidth <= 860
      ? { top: 230, bottom: 250, left: 24, right: 24 } // phones: radar (two rows) and tabs stack above the footer
      : { top: 90, bottom: 150, left: 340, right: 60 };
  }
  var currentView = null;
  var buttons = document.querySelectorAll('[data-view]');
  function select(key, animate){
    if(!VIEWS[key]) key = DEFAULT_VIEW;
    closeHot();
    currentView = key;
    var v = VIEWS[key];
    var instant = !animate || reduceMotion;
    if(key === 'west' || v.bounds){
      map.fitBounds(v.bounds || WEST_BOUNDS, { padding: framePadding(), duration: instant ? 0 : 2400 });
    } else {
      var cam = { center: v.center, zoom: v.zoom };
      instant ? map.jumpTo(cam) : map.flyTo(Object.assign(cam, { duration: 3000, essential: true }));
    }
    refreshReadout();
    buttons.forEach(function(b){ b.setAttribute('aria-pressed', String(b.getAttribute('data-view') === key)); });
    updateCarousel();
    updateMarkers();
  }
  buttons.forEach(function(b){
    b.addEventListener('click', function(){ select(b.getAttribute('data-view'), true); });
  });
  map.on('load', function(){ select(tracking ? 'west' : DEFAULT_VIEW, false); }); // /elnino opens on the Overview
  if(startTracking) setTracking(true);
  // Keep framed views (the whole coast, Tahoe) in frame when the window changes shape, unless you're
  // steering the map.
  map.on('resize', function(){
    if(tracking || !currentView) return;
    if(currentView === 'west' || VIEWS[currentView].bounds){
      map.fitBounds(VIEWS[currentView].bounds || WEST_BOUNDS, { padding: framePadding(), duration: 0 });
    }
  });
})();
