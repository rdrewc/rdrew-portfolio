# wind-durable

Branch `wind-durable` (from `main` at ee1d436), worktree `.claude/worktrees/wind-durable`. Not pushed.

## Why the wind kept dropping
Wind was the only overlay still fetched by each visitor's browser straight from Open-Meteo: about 120 location-calls per map, against a free limit that is per IP (600 a minute, 5,000 an hour, 10,000 a day). A visitor over it (heavy testing from one address, several sessions on one Mac) got a 429 with an error body; the page threw on it, gave up, and the flow stayed blank until the map moved. Nothing retried and there was no fallback.

## Fix
- Worker `/elnino-wind.json` (windJSON in worker/elnino.js): the current 10 m wind on one 18x23 grid (2.5 x 3 degrees, 16-58.5 N, 160-94 W) reaching past the Overview at every window shape. One Open-Meteo request (414 points, under the 600-a-minute limit), with NOAA GFS from UCAR THREDDS as the backup (0.5 degree, unlimited but 30 s+). Validated (no gaps) before it's kept. Fresh 1 hour; stale-while-revalidate after that, so a slow rebuild never makes a visitor wait; last good grid served for 2 days if both sources fail.
- Page (loadWind in assets/storm-map.js): draws from the Worker's grid, and uses its own Open-Meteo sample only to sharpen zoomed-in views (and as the fallback when the Worker can't be reached, as in the Python preview). Then the last good grid this browser saw (localStorage, 2 days). Every request has an 8 s timeout and a validity check; while nothing fresh has arrived it retries at 4 s, 15 s, 1 min, then every 3 min.

## Checked (wrangler dev + headless Chrome with requests failed on purpose)
- Normal: drawn from the Worker, no Open-Meteo calls from the visitor on the Overview.
- Open-Meteo 429 for the visitor: drawn. Zoomed into Tahoe with Open-Meteo blocked: drawn from the Worker's grid.
- Worker and Open-Meteo both down, with a saved grid: drawn. First visit with both down: blank, then drawn within one retry of them coming back.
- Worker build with Open-Meteo returning 429: the GFS backup (decoded from a real THREDDS file) matched Open-Meteo's speeds.
