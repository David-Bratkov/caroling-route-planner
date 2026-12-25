# Data sources comparison: geocoding, autocomplete, travel matrix, live tracker

As of 2026-12-25. Prices in USD. Raw measurements: [`sources-data.json`](sources-data.json).

## 1. Pricing and limits

### Google Maps Platform (pay-as-you-go, global price list)

Since 1 March 2025 the old $200 monthly credit is gone. Each Core Services SKU now has its own free monthly allowance (Essentials 10,000, Pro 5,000, Enterprise 1,000 billable events; resets midnight Pacific on the 1st).

| SKU | Free / month | 0-100k per 1,000 | 100k-500k per 1,000 | Notes |
|---|---|---|---|---|
| Places Autocomplete Requests (New) | 10,000 | $2.83 | $2.27 | With session token: first 12 requests billed, 13+ free |
| Autocomplete Session Usage | unlimited | $0 | $0 | Applies to requests after 12, or all requests if session ends with Pro/Enterprise Details |
| Place Details Essentials (`location`, `formattedAddress`, `addressComponents`) | 10,000 | $5.00 | $4.00 | Ends the session; this is the SKU we need |
| Place Details Pro (adds `displayName`, etc.) | 5,000 | $17.00 | n/a | Avoid: `displayName` alone bumps the SKU |
| Place Details IDs Only | unlimited | $0 | $0 | But then every autocomplete request in the session is billed |
| Geocoding | 10,000 | $5.00 | n/a | Not needed if Places Autocomplete is used |
| Compute Route Matrix Essentials (no traffic) | 10,000 | $5.00 | $4.00 | Billed per element (origins x destinations) |
| Compute Route Matrix Pro (`TRAFFIC_AWARE` / `_OPTIMAL`) | 5,000 | $10.00 | $8.00 | Needed for live traffic |
| Compute Route Matrix Enterprise (two-wheel, large vehicle) | 1,000 | $15.00 | n/a | Not needed |
| Dynamic Maps (Maps JavaScript API map load) | 10,000 | $7.00 | $5.60 | One per page map load |

Route Matrix limits: 625 elements per request (100 with `TRAFFIC_AWARE_OPTIMAL` or transit), max 50 origins/destinations given as address or place ID, 3,000 elements per minute. A 26x26 matrix (start + 25 houses = 676 elements) needs 2 requests. `departureTime` defaults to now; for DRIVE it can only be now or in the future (past only for TRANSIT). Without traffic preference, `duration` equals `staticDuration`.

Terms (Maps Service Specific Terms):
- Places, Geocoding and Routes content may be used **without** a map, but **must not be used in conjunction with a non-Google map** (sections 6.2, 15.2, 20.2). So Google addresses/coordinates cannot be drawn on a Leaflet/OSM/Mapbox map.
- Lat/lng caching: max 30 consecutive days (Places 15.3, Routes 20.3, Geocoding 6.3.1). Geocoding 6.3.2 allows indefinite caching of the user's own addresses for end-user-facing features, isolated per user.
- Place IDs may be stored indefinitely.
- Places content shown without a map needs "Google Maps" attribution (logo preferred) in the same container.

### Free / keyless public services and alternatives

| Service | Cost | Limits and policy | Fit |
|---|---|---|---|
| Photon (photon.komoot.io) | Free, keyless | "Be fair, extensive usage will be throttled", no availability guarantee, no numeric limit | Built for search-as-you-type: the demo autocomplete |
| Nominatim public (OSMF) | Free, keyless | Max 1 req/s, identifying User-Agent/Referer, must cache, **auto-complete search is forbidden** (also client-side) | Final geocode of a chosen address only, never per keystroke |
| OSRM demo (router.project-osrm.org) | Free, keyless | Max 1 req/s, reasonable **non-commercial** use, no SLA, ODbL + OSRM attribution | Demo matrix only |
| Valhalla FOSSGIS (valhalla1.openstreetmap.de) | Free, keyless | FOSSGIS fair use (official German terms page blocks bots; secondary sources say 1 req/s per user); tiles updated 2026-12-25 04:05 UTC (`/status`) | Demo matrix; also has `optimized_route` |
| OpenRouteService (free Standard key) | Free with key | Matrix 500/day, 40/min; max 3,500 elements (50x50) per request, 25 locations with dynamic options; Directions 2,000/day | Fallback matrix with a key |
| Mapbox Search Box | 500 sessions free, then $3.00/1k sessions (preview pricing); or 50k requests free, then $1.00/1k | | Paid autocomplete alternative |
| Mapbox Matrix | 100,000 elements free, then $2.00/1k | `driving` max 25 coords, 60 req/min; `driving-traffic` max **10** coords, 30 req/min; `depart_at` beta | 26 stops need 2+ requests; traffic profile impractical |
| Mapbox GL JS | 50,000 map loads free, then $5.00/1k | | |
| ntfy.sh (public) | Free | 250 messages/day and 200 MB/day per visitor, request bucket 60 refilling 1 per 5 s, 4,096-byte messages, topic name is the only secret | Demo live tracker: publish 1 position/min (180 per 3 h evening) |
| Supabase Realtime | Free: 200 concurrent connections, 2M messages/month, 100 msg/s; project pauses after 1 week idle. Pro $25/month: 500 concurrent, 5M messages | | 500 live households exceeds Free; poll instead |

Note: ntfy docs say ntfy.sh blocks publishing from web pages on other sites, but a CORS preflight on 2026-12-25 returned `access-control-allow-origin: *`. Test a real browser publish before relying on it.

## 2. Live measurements (Vancouver, WA, 8 public landmarks)

Sent from the server with a generic User-Agent, 1.2 s or more between calls: Photon 10, Nominatim 8, OSRM 1, Valhalla 2 requests.

### Geocoding

| # | Place (address queried) | Photon vs Nominatim | Result |
|---|---|---|---|
| 0 | Vancouver City Hall (415 W 6th St) | 0 m | Same OSM object, named |
| 1 | Vancouver Community Library (901 C St) | 0 m | Same, named |
| 2 | Esther Short Park (605 Esther St) | 0 m | Both matched Slocum House, a building inside the park |
| 3 | St. James Catholic Church (218 W 12th St) | **1,076 m** | Photon: wrong building at 1301 W 11th St. Nominatim: interpolated point on W 12th St. Neither named the church |
| 4 | Hudson's Bay High School (1601 E McLoughlin Blvd) | 0 m | Same, named |
| 5 | Marshall Community Center (1009 E McLoughlin Blvd) | 0 m | Same, named |
| 6 | Fort Vancouver High School (5700 E 18th St) | 0 m | Same, named |
| 7 | Cascade Park Community Library (600 NE 136th Ave) | 0 m | Same, named |

Both index OpenStreetMap, so they agree whenever OSM has the address; when it does not (row 3), both degrade and can disagree by a kilometer. Photon partial queries ("415 W 6th", "901 C St Vanc") put the correct place first, so it works as autocomplete. Latency: Photon mean 826 ms (max 996), Nominatim mean 456 ms (max 933).

### 8x8 driving matrix (Nominatim coordinates)

| Metric | Value |
|---|---|
| OSRM request time | 565 ms |
| Valhalla request time | 768 ms |
| Duration, mean abs % difference (56 pairs) | 10.3% (median 9.6%) |
| Duration, max abs % difference | 29.0% (Esther Short Park to St. James: OSRM 82 s, Valhalla 110 s) |
| Distance, mean / max abs % difference | 10.6% / 52.7% (different route choices) |
| Systematically faster | **OSRM**: faster in 44 of 56 pairs, Valhalla on average +32 s per pair, sum of all pairs 7.6 h vs 8.1 h (+6.6%) |

Percent difference = |OSRM - Valhalla| / mean of the two. Example: City Hall to Cascade Park Library is 15.8 min (OSRM) vs 15.0 min (Valhalla); City Hall to Fort Vancouver HS 12.7 vs 15.1 min. Neither has traffic. Valhalla's turn and intersection penalties make it more realistic for slow residential stop-and-go.

### Google (not measured)

No API key for this project, so Google was not tested. What it adds: live and predicted traffic with `departureTime` (Pro SKU), the best US address coverage (it would likely have found St. James by name), Place IDs that can be stored indefinitely, and well-formatted addresses. The cost is per-element billing and the rule against showing its results on a non-Google map.

## 3. Recommendation

### Demo stack (free, keyless)

Photon autocomplete (debounced 300 ms, biased to the organizer's map center) -> Valhalla `sources_to_targets` matrix (fallback to OSRM) -> optimize in the browser (nearest neighbor + 2-opt, with start time and per-stop dwell time) -> Leaflet + OSM tiles -> ntfy.sh topic for the live tracker (organizer publishes every 60 s; households subscribe or poll). One matrix per route; on re-optimize, reuse the cached matrix. Cache every geocode in localStorage. Show the OSM/ODbL, Photon, Valhalla/OSRM attributions. Never use Nominatim per keystroke.

### Production stack, cost for one caroling season (about one month)

Assumptions: 20 organizers x 3 routes x 25 houses = 60 routes, 2,000 autocomplete sessions (about 6 requests each), 11 optimizations per route (1 + 10 re-optimizations), 500 household displays.

| Item | Usage | Cost |
|---|---|---|
| Google Places Autocomplete (sessions ended by Place Details Essentials) | 12,000 requests, 2,000 details | $5.66 + $0 |
| Google Maps JS (organizer planner + household pages) | about 3,000 map loads | $0 (under 10,000) |
| Matrix option A: Google, full traffic matrix on every optimization | 446,160 Pro elements | about $3,719 (do not do this) |
| Matrix option B: Google, one static Essentials matrix per route, traffic only for the current-position row on re-optimize | 40,560 Essentials + 7,800 Pro elements | about $181 |
| Matrix option C: self-hosted Valhalla (Washington/Oregon extract) on a small VPS, drawn on the Google map | unlimited | about $5 to $20 |
| Live tracker: households poll a cached JSON every 30 s (Supabase REST or edge function) | about 120k small requests per evening | $0 on Supabase Free (Realtime Free caps at 200 concurrent; Pro $25 if push is needed) |
| **Total** | | **about $10 to $30 (A+C), about $190 (with option B), $25 more for Supabase Pro** |

Recommended production: Google Places Autocomplete + Google Maps JS (keeps Google content on a Google map, as the terms require), a self-hosted Valhalla matrix, and polling for households. Add option B's traffic-row refresh only if live traffic turns out to matter. Mapbox (Search Box $4.50 for the season, Matrix free under 100,000 elements) is the other budget option if the whole app moves to a Mapbox map. Cache Google lat/lng no longer than 30 days (the season fits); store Place IDs.

## Sources

- Google Maps Platform pricing (global list): https://developers.google.com/maps/billing-and-pricing/pricing
- March 2025 billing changes: https://developers.google.com/maps/billing-and-pricing/march-2025
- Billing FAQ (free usage per SKU): https://developers.google.com/maps/billing-and-pricing/faq
- Places session pricing: https://developers.google.com/maps/documentation/places/web-service/session-pricing
- Place Details data fields and SKUs: https://developers.google.com/maps/documentation/places/web-service/data-fields
- Places policies (place ID caching, attribution): https://developers.google.com/maps/documentation/places/web-service/policies
- Compute Route Matrix guide: https://developers.google.com/maps/documentation/routes/compute_route_matrix
- computeRouteMatrix reference (departureTime): https://developers.google.com/maps/documentation/routes/reference/rest/v2/TopLevel/computeRouteMatrix
- Routes usage and billing (SKU triggers, 3,000 EPM): https://developers.google.com/maps/documentation/routes/usage-and-billing
- Maps JavaScript API usage and billing: https://developers.google.com/maps/documentation/javascript/usage-and-billing
- Maps Service Specific Terms (caching, non-Google map): https://cloud.google.com/maps-platform/terms/maps-service-terms
- Photon: https://photon.komoot.io/
- Nominatim usage policy: https://operations.osmfoundation.org/policies/nominatim/
- OSRM demo server: https://github.com/Project-OSRM/osrm-backend/wiki/Demo-server
- OSRM API usage policy: https://github.com/Project-OSRM/osrm-backend/wiki/Api-usage-policy
- FOSSGIS routing (1 req/s, attribution): https://routing.openstreetmap.de/about.html
- FOSSGIS terms (German, bot-blocked when fetched): https://www.fossgis.de/arbeitsgruppen/osm-server/nutzungsbedingungen/
- Valhalla public server status: https://valhalla1.openstreetmap.de/status
- OpenRouteService plans: https://openrouteservice.org/plans/
- OpenRouteService API restrictions: https://giscience.github.io/openrouteservice/hosted-api-restrictions
- Mapbox pricing: https://www.mapbox.com/pricing
- Mapbox Matrix API: https://docs.mapbox.com/api/navigation/matrix/
- ntfy publishing and limits: https://docs.ntfy.sh/publish/
- Supabase Realtime limits: https://supabase.com/docs/guides/realtime/limits
- Supabase pricing: https://supabase.com/pricing
