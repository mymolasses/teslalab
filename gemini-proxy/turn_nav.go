package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/godbus/dbus/v5"
)

type vehiclePose struct {
	Lat           float64
	Lon           float64
	HeadingDeg    float64 // 0=North, 90=East, 180=South, 270=West
	Valid         bool
	ActiveRouting bool
	Source        string
}

type osmNode struct {
	Lat float64
	Lon float64
}

type roadEdge struct {
	To      int64
	WayID   int64
	Name    string
	Highway string
	DistM   float64
	Bearing float64
}

type roadGraph struct {
	Nodes map[int64]osmNode
	Adj   map[int64][]roadEdge
}

type turnTarget struct {
	TargetLat       float64
	TargetLon       float64
	IntersectionLat float64
	IntersectionLon float64
	DistToTurnM     float64
	TurnRoadName    string
	MainRoadName    string
	MatchedCount    int
	FallbackGeom    bool
}

type roadGraphCacheEntry struct {
	lat     float64
	lon     float64
	radiusM float64
	fetched time.Time
	graph   *roadGraph
}

var (
	roadCacheMu sync.Mutex
	roadCache   *roadGraphCacheEntry
)

func readVehicleDataValue(key string) (string, error) {
	conn, err := dbus.SystemBus()
	if err == nil {
		obj := conn.Object("com.tesla.Debug", dbus.ObjectPath("/Debug"))
		var val string
		call := obj.Call("com.tesla.Debug.get_data_value", 0, key)
		if call.Err == nil && call.Store(&val) == nil {
			val = strings.TrimSpace(val)
			if val != "" && val != "INVALID" && val != "<invalid>" {
				return val, nil
			}
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()
	for _, bin := range []string{"/usr/local/bin/lv", "/usr/bin/lv"} {
		out, err := exec.CommandContext(ctx, bin, key).Output()
		if err == nil {
			val := strings.Trim(strings.TrimSpace(string(out)), "\"'")
			if val != "" && val != "INVALID" && val != "<invalid>" && val != "<redacted>" {
				return val, nil
			}
		}
	}
	return "", fmt.Errorf("data value %s unavailable", key)
}

func parseGeoLocationString(s string) (float64, float64, bool) {
	s = strings.TrimSpace(strings.Trim(s, "\"'"))
	s = strings.TrimPrefix(s, "(")
	s = strings.TrimSuffix(s, ")")
	parts := strings.Split(s, ",")
	if len(parts) != 2 {
		return 0, 0, false
	}
	parseCoord := func(raw string) (float64, bool) {
		f := strings.Fields(strings.TrimSpace(raw))
		if len(f) == 0 {
			return 0, false
		}
		v, err := strconv.ParseFloat(f[0], 64)
		if err != nil || math.IsNaN(v) || math.IsInf(v, 0) {
			return 0, false
		}
		if len(f) >= 2 {
			hemi := strings.ToUpper(f[1])
			if hemi == "S" || hemi == "W" {
				v = -math.Abs(v)
			}
		}
		return v, true
	}
	lat, ok1 := parseCoord(parts[0])
	lon, ok2 := parseCoord(parts[1])
	if !ok1 || !ok2 || (math.Abs(lat) < 0.01 && math.Abs(lon) < 0.01) {
		return 0, 0, false
	}
	return lat, lon, true
}

func readSensitiveGeoLocation() (float64, float64, bool) {
	conn, err := dbus.SystemBus()
	if err != nil {
		return 0, 0, false
	}
	obj := conn.Object("com.tesla.CarServer", dbus.ObjectPath("/SensitiveDataValues"))
	var ok bool
	var raw string
	call := obj.Call("com.tesla.SensitiveDataValues.get_LOC_geoLocation", 0)
	if call.Err != nil {
		return 0, 0, false
	}
	if err := call.Store(&ok, &raw); err != nil || !ok {
		return 0, 0, false
	}
	return parseGeoLocationString(raw)
}

func parseFloatDV(key string) (float64, bool) {
	s, err := readVehicleDataValue(key)
	if err != nil {
		return 0, false
	}
	s = strings.Trim(strings.TrimSpace(s), "\"'")
	f, err := strconv.ParseFloat(s, 64)
	if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
		return 0, false
	}
	return f, true
}

func readVehiclePose() vehiclePose {
	var p vehiclePose
	if routeSt, err := readVehicleDataValue("NAV_activeRouteStatus"); err == nil {
		low := strings.ToLower(strings.Trim(routeSt, "\"'"))
		if low != "" && low != "0" && low != "none" && low != "inactive" && low != "idle" && low != "false" {
			p.ActiveRouting = true
		}
	}

	hdg, okHdg := parseFloatDV("LOC_geoHdg")
	if !okHdg {
		hdg, okHdg = parseFloatDV("LOC_estimatedHdg")
	}

	// Prefer unredacted SensitiveDataValues.get_LOC_geoLocation from com.tesla.CarServer.
	if lat, lon, okLoc := readSensitiveGeoLocation(); okLoc && okHdg {
		p.Lat = lat
		p.Lon = lon
		p.HeadingDeg = normalizeDeg360(hdg)
		p.Valid = true
		p.Source = "SensitiveDataValues"
		return p
	}

	lat, okLat := parseFloatDV("LOC_geoLat")
	lon, okLon := parseFloatDV("LOC_geoLon")
	if okLat && okLon && okHdg && (math.Abs(lat) > 0.01 || math.Abs(lon) > 0.01) {
		p.Lat = lat
		p.Lon = lon
		p.HeadingDeg = normalizeDeg360(hdg)
		p.Valid = true
		p.Source = "LOC_geo"
		return p
	}

	lat, okLat = parseFloatDV("LOC_estimatedLat")
	lon, okLon = parseFloatDV("LOC_estimatedLon")
	if okLat && okLon && okHdg && (math.Abs(lat) > 0.01 || math.Abs(lon) > 0.01) {
		p.Lat = lat
		p.Lon = lon
		p.HeadingDeg = normalizeDeg360(hdg)
		p.Valid = true
		p.Source = "LOC_estimated"
		return p
	}
	return p
}

func normalizeDeg360(d float64) float64 {
	r := math.Mod(d, 360)
	if r < 0 {
		r += 360
	}
	return r
}

// signedAngleDelta returns signed angle from b1 to b2 in (-180, +180].
// Positive = clockwise (right turn), Negative = counter-clockwise (left turn).
func signedAngleDelta(b1, b2 float64) float64 {
	d := math.Mod(b2-b1+540, 360) - 180
	if d <= -180 {
		d += 360
	}
	return d
}

func haversineM(lat1, lon1, lat2, lon2 float64) float64 {
	const R = 6371000.0
	p1 := lat1 * math.Pi / 180
	p2 := lat2 * math.Pi / 180
	dp := (lat2 - lat1) * math.Pi / 180
	dl := (lon2 - lon1) * math.Pi / 180
	a := math.Sin(dp/2)*math.Sin(dp/2) + math.Cos(p1)*math.Cos(p2)*math.Sin(dl/2)*math.Sin(dl/2)
	return 2 * R * math.Atan2(math.Sqrt(a), math.Sqrt(1-a))
}

func bearingDeg(lat1, lon1, lat2, lon2 float64) float64 {
	p1 := lat1 * math.Pi / 180
	p2 := lat2 * math.Pi / 180
	dl := (lon2 - lon1) * math.Pi / 180
	y := math.Sin(dl) * math.Cos(p2)
	x := math.Cos(p1)*math.Sin(p2) - math.Sin(p1)*math.Cos(p2)*math.Cos(dl)
	return normalizeDeg360(math.Atan2(y, x) * 180 / math.Pi)
}

func projectPoint(lat, lon, brgDeg, distM float64) (float64, float64) {
	const R = 6371000.0
	p1 := lat * math.Pi / 180
	l1 := lon * math.Pi / 180
	brg := brgDeg * math.Pi / 180
	ad := distM / R
	p2 := math.Asin(math.Sin(p1)*math.Cos(ad) + math.Cos(p1)*math.Sin(ad)*math.Cos(brg))
	l2 := l1 + math.Atan2(math.Sin(brg)*math.Sin(ad)*math.Cos(p1), math.Cos(ad)-math.Sin(p1)*math.Sin(p2))
	return p2 * 180 / math.Pi, l2 * 180 / math.Pi
}

// pointToSegmentDistM computes perpendicular distance from (lat, lon) to segment A->B in meters.
func pointToSegmentDistM(lat, lon, aLat, aLon, bLat, bLon float64) float64 {
	cosLat := math.Cos(lat * math.Pi / 180)
	const mPerDeg = 111320.0
	ax := (aLon - lon) * cosLat * mPerDeg
	ay := (aLat - lat) * mPerDeg
	bx := (bLon - lon) * cosLat * mPerDeg
	by := (bLat - lat) * mPerDeg
	dx := bx - ax
	dy := by - ay
	lenSq := dx*dx + dy*dy
	if lenSq < 1e-6 {
		return math.Hypot(ax, ay)
	}
	t := -(ax*dx + ay*dy) / lenSq
	if t < 0 {
		t = 0
	} else if t > 1 {
		t = 1
	}
	px := ax + t*dx
	py := ay + t*dy
	return math.Hypot(px, py)
}

type overpassResp struct {
	Elements []struct {
		Type  string            `json:"type"`
		ID    int64             `json:"id"`
		Lat   float64           `json:"lat"`
		Lon   float64           `json:"lon"`
		Nodes []int64           `json:"nodes"`
		Tags  map[string]string `json:"tags"`
	} `json:"elements"`
}

func buildRoadGraphFromOverpass(raw []byte) (*roadGraph, error) {
	var resp overpassResp
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil, err
	}
	g := &roadGraph{
		Nodes: make(map[int64]osmNode, len(resp.Elements)),
		Adj:   make(map[int64][]roadEdge, len(resp.Elements)),
	}
	for _, el := range resp.Elements {
		if el.Type == "node" {
			g.Nodes[el.ID] = osmNode{Lat: el.Lat, Lon: el.Lon}
		}
	}
	for _, el := range resp.Elements {
		if el.Type != "way" || len(el.Nodes) < 2 {
			continue
		}
		hw := el.Tags["highway"]
		if hw == "" {
			continue
		}
		name := el.Tags["name"]
		if name == "" {
			name = el.Tags["name:zh"]
		}
		if name == "" {
			name = el.Tags["ref"]
		}
		oneway := strings.ToLower(strings.TrimSpace(el.Tags["oneway"]))
		isFwdOnly := oneway == "yes" || oneway == "1" || oneway == "true" ||
			hw == "motorway" || hw == "motorway_link" ||
			strings.ToLower(el.Tags["junction"]) == "roundabout"
		isRevOnly := oneway == "-1" || oneway == "reverse"

		for i := 0; i < len(el.Nodes)-1; i++ {
			u, v := el.Nodes[i], el.Nodes[i+1]
			nu, ok1 := g.Nodes[u]
			nv, ok2 := g.Nodes[v]
			if !ok1 || !ok2 {
				continue
			}
			d := haversineM(nu.Lat, nu.Lon, nv.Lat, nv.Lon)
			if d < 0.5 {
				continue
			}
			if !isRevOnly {
				g.Adj[u] = append(g.Adj[u], roadEdge{
					To:      v,
					WayID:   el.ID,
					Name:    name,
					Highway: hw,
					DistM:   d,
					Bearing: bearingDeg(nu.Lat, nu.Lon, nv.Lat, nv.Lon),
				})
			}
			if !isFwdOnly {
				g.Adj[v] = append(g.Adj[v], roadEdge{
					To:      u,
					WayID:   el.ID,
					Name:    name,
					Highway: hw,
					DistM:   d,
					Bearing: bearingDeg(nv.Lat, nv.Lon, nu.Lat, nu.Lon),
				})
			}
		}
	}
	return g, nil
}

func fetchRoadGraph(ctx context.Context, lat, lon, radiusM float64, proxyURL string) (*roadGraph, error) {
	roadCacheMu.Lock()
	if roadCache != nil && time.Since(roadCache.fetched) < 15*time.Second {
		if haversineM(lat, lon, roadCache.lat, roadCache.lon) < 150 && roadCache.radiusM >= radiusM {
			g := roadCache.graph
			roadCacheMu.Unlock()
			return g, nil
		}
	}
	roadCacheMu.Unlock()

	query := fmt.Sprintf(
		`[out:json][timeout:4];way(around:%d,%.6f,%.6f)["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$"];(._;>;);out body;`,
		int(radiusM), lat, lon,
	)

	tr := &http.Transport{
		DialContext: dialBypassDnsmasq,
	}
	if strings.TrimSpace(proxyURL) != "" {
		if pu, err := url.Parse(strings.TrimSpace(proxyURL)); err == nil {
			tr.Proxy = http.ProxyURL(pu)
		}
	}
	client := &http.Client{
		Transport: tr,
		Timeout:   4 * time.Second,
	}

	endpoints := []string{
		"https://overpass-api.de/api/interpreter",
		"https://overpass.kumi.systems/api/interpreter",
		"https://maps.mail.ru/osm/tools/overpass/api/interpreter",
	}

	var lastErr error
	for _, ep := range endpoints {
		reqCtx, cancel := context.WithTimeout(ctx, 3500*time.Millisecond)
		req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, ep, strings.NewReader("data="+url.QueryEscape(query)))
		if err != nil {
			cancel()
			lastErr = err
			continue
		}
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.Header.Set("User-Agent", "TeslaLab-GeminiProxy/3.0")
		resp, err := client.Do(req)
		if err != nil {
			cancel()
			lastErr = err
			continue
		}
		body, rerr := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
		resp.Body.Close()
		cancel()
		if rerr != nil || resp.StatusCode != 200 {
			lastErr = fmt.Errorf("overpass %s status=%d err=%v", ep, resp.StatusCode, rerr)
			continue
		}
		g, gerr := buildRoadGraphFromOverpass(body)
		if gerr != nil || len(g.Nodes) == 0 {
			lastErr = fmt.Errorf("overpass parse err=%v nodes=%d", gerr, len(g.Nodes))
			continue
		}
		roadCacheMu.Lock()
		roadCache = &roadGraphCacheEntry{
			lat:     lat,
			lon:     lon,
			radiusM: radiusM,
			fetched: time.Now(),
			graph:   g,
		}
		roadCacheMu.Unlock()
		return g, nil
	}
	return nil, lastErr
}

// walkAlongBranch advances from startNode via firstEdge up to targetDistM meters
// following the straightest continuation, returning the target point and road name.
func walkAlongBranch(g *roadGraph, startNode int64, firstEdge roadEdge, targetDistM float64) (float64, float64, string) {
	roadName := firstEdge.Name
	cur := firstEdge.To
	prev := startNode
	curBrg := firstEdge.Bearing
	traveled := firstEdge.DistM

	if traveled >= targetDistM {
		nA := g.Nodes[startNode]
		nB := g.Nodes[cur]
		frac := targetDistM / traveled
		return nA.Lat + (nB.Lat-nA.Lat)*frac, nA.Lon + (nB.Lon-nA.Lon)*frac, roadName
	}

	visited := map[int64]bool{startNode: true, cur: true}
	for steps := 0; steps < 60 && traveled < targetDistM; steps++ {
		edges := g.Adj[cur]
		bestIdx := -1
		bestAbs := 999.0
		for i, e := range edges {
			if e.To == prev || visited[e.To] {
				continue
			}
			ad := math.Abs(signedAngleDelta(curBrg, e.Bearing))
			if ad < 65 && ad < bestAbs {
				bestAbs = ad
				bestIdx = i
			}
		}
		if bestIdx < 0 {
			break
		}
		e := edges[bestIdx]
		if roadName == "" && e.Name != "" {
			roadName = e.Name
		}
		if traveled+e.DistM >= targetDistM {
			nA := g.Nodes[cur]
			nB := g.Nodes[e.To]
			rem := targetDistM - traveled
			frac := rem / e.DistM
			return nA.Lat + (nB.Lat-nA.Lat)*frac, nA.Lon + (nB.Lon-nA.Lon)*frac, roadName
		}
		traveled += e.DistM
		prev = cur
		cur = e.To
		curBrg = e.Bearing
		visited[cur] = true
	}
	n := g.Nodes[cur]
	return n.Lat, n.Lon, roadName
}

// findNthIntersectionTurn traces forward along the current road from (lat, lon, headingDeg)
// and finds the Nth valid intersection (count >= 1) that offers a turn in dir ("left"|"right"|"uturn").
func findNthIntersectionTurn(g *roadGraph, lat, lon, headingDeg float64, dir string, count int) (turnTarget, bool) {
	if g == nil || len(g.Adj) == 0 {
		return turnTarget{}, false
	}
	if count < 1 {
		count = 1
	}

	// Step 1: match current road edge closest to vehicle and aligned with heading.
	// Pass 1: strict 65m / 60deg; Pass 2 (parking/residential fallback): 180m / 85deg.
	var startU, startV int64
	var startEdge roadEdge
	foundStart := false

	for _, pass := range []struct {
		maxDist float64
		maxAng  float64
	}{{65, 60}, {180, 85}} {
		bestScore := math.MaxFloat64
		for u, edges := range g.Adj {
			nu := g.Nodes[u]
			for _, e := range edges {
				nv := g.Nodes[e.To]
				ang := math.Abs(signedAngleDelta(headingDeg, e.Bearing))
				if ang > pass.maxAng {
					continue
				}
				d := pointToSegmentDistM(lat, lon, nu.Lat, nu.Lon, nv.Lat, nv.Lon)
				if d > pass.maxDist {
					continue
				}
				score := d + ang*0.6
				if e.Highway == "service" {
					score += 25
				}
				if score < bestScore {
					bestScore = score
					startU = u
					startV = e.To
					startEdge = e
					foundStart = true
				}
			}
		}
		if foundStart {
			break
		}
	}
	if !foundStart {
		return turnTarget{}, false
	}

	// Step 2: walk forward along the current road, counting deduplicated intersections.
	prev := startU
	cur := startV
	curBrg := startEdge.Bearing
	mainRoad := startEdge.Name
	nV := g.Nodes[cur]
	traveled := haversineM(lat, lon, nV.Lat, nV.Lon)

	const (
		minLeadDistM        = 18.0 // skip intersection if car is already at/past the stop line
		intersectionMergeM  = 65.0 // merge dual-carriageway crossings within 65m as 1 intersection
		branchAdvanceDistM  = 180.0
		maxTraceDistM       = 3000.0
	)

	visited := map[int64]bool{startU: true, cur: true}
	matched := 0
	lastCountedLat, lastCountedLon := 0.0, 0.0
	hasLastCounted := false

	for steps := 0; steps < 200 && traveled < maxTraceDistM; steps++ {
		nCur := g.Nodes[cur]
		edges := g.Adj[cur]

		// Inspect outgoing edges at cur for straight continuation and matching turn branch.
		var bestTurn *roadEdge
		bestTurnScore := math.MaxFloat64
		var nextStraight *roadEdge
		bestStraightScore := math.MaxFloat64

		for i := range edges {
			e := edges[i]
			if e.To == prev {
				continue
			}
			delta := signedAngleDelta(curBrg, e.Bearing)
			absDelta := math.Abs(delta)

			// Candidate straight continuation of main road.
			if absDelta < 50 && !visited[e.To] {
				score := absDelta
				if mainRoad != "" && e.Name == mainRoad {
					score -= 15
				}
				if score < bestStraightScore {
					bestStraightScore = score
					ce := e
					nextStraight = &ce
				}
			}

			// Candidate turn edge matching requested direction.
			isTurnMatch := false
			idealAngle := 90.0
			switch dir {
			case "right":
				isTurnMatch = delta >= 35 && delta <= 145
				idealAngle = 90.0
			case "left":
				isTurnMatch = delta <= -35 && delta >= -145
				idealAngle = -90.0
			case "uturn":
				// Either an explicit reverse/u-turn branch or a cross intersection where U-turn is possible.
				isTurnMatch = absDelta >= 135 || (delta <= -35 && delta >= -145)
				idealAngle = -180.0
			}
			if isTurnMatch {
				score := math.Abs(delta - idealAngle)
				if score < bestTurnScore {
					bestTurnScore = score
					ce := e
					bestTurn = &ce
				}
			}
		}

		if bestTurn != nil && traveled >= minLeadDistM {
			isDuplicate := hasLastCounted && haversineM(nCur.Lat, nCur.Lon, lastCountedLat, lastCountedLon) < intersectionMergeM
			if !isDuplicate {
				matched++
				lastCountedLat, lastCountedLon = nCur.Lat, nCur.Lon
				hasLastCounted = true

				if matched == count {
					var tLat, tLon float64
					var tRoad string
					if dir == "uturn" && math.Abs(signedAngleDelta(curBrg, bestTurn.Bearing)) < 135 {
						// Intersection allows U-turn back along opposite heading.
						tLat, tLon = projectPoint(nCur.Lat, nCur.Lon, normalizeDeg360(curBrg+180), branchAdvanceDistM)
						tRoad = mainRoad
					} else {
						tLat, tLon, tRoad = walkAlongBranch(g, cur, *bestTurn, branchAdvanceDistM)
					}
					return turnTarget{
						TargetLat:       tLat,
						TargetLon:       tLon,
						IntersectionLat: nCur.Lat,
						IntersectionLon: nCur.Lon,
						DistToTurnM:     traveled,
						TurnRoadName:    tRoad,
						MainRoadName:    mainRoad,
						MatchedCount:    matched,
					}, true
				}
			}
		}

		if nextStraight == nil {
			break
		}
		if mainRoad == "" && nextStraight.Name != "" {
			mainRoad = nextStraight.Name
		}
		traveled += nextStraight.DistM
		prev = cur
		cur = nextStraight.To
		curBrg = nextStraight.Bearing
		visited[cur] = true
	}

	return turnTarget{}, false
}

func fallbackGeometryTurn(lat, lon, headingDeg float64, dir string, count int) turnTarget {
	if count < 1 {
		count = 1
	}
	leadM := float64(count) * 350.0
	iLat, iLon := projectPoint(lat, lon, headingDeg, leadM)
	turnBrg := headingDeg
	switch dir {
	case "right":
		turnBrg = normalizeDeg360(headingDeg + 90)
	case "left":
		turnBrg = normalizeDeg360(headingDeg - 90)
	case "uturn":
		turnBrg = normalizeDeg360(headingDeg + 180)
	}
	tLat, tLon := projectPoint(iLat, iLon, turnBrg, 200.0)
	return turnTarget{
		TargetLat:       tLat,
		TargetLon:       tLon,
		IntersectionLat: iLat,
		IntersectionLon: iLon,
		DistToTurnM:     leadM,
		MatchedCount:    count,
		FallbackGeom:    true,
	}
}

func parseCountArg(args map[string]any, key string, def int) int {
	if args == nil {
		return def
	}
	v, ok := args[key]
	if !ok || v == nil {
		return def
	}
	switch x := v.(type) {
	case float64:
		return int(math.Round(x))
	case int:
		return x
	case int64:
		return int(x)
	case json.Number:
		if f, err := x.Float64(); err == nil {
			return int(math.Round(f))
		}
	case string:
		if f, err := strconv.ParseFloat(strings.TrimSpace(x), 64); err == nil {
			return int(math.Round(f))
		}
	}
	return def
}

type nominatimResp struct {
	Name    string            `json:"name"`
	Address map[string]string `json:"address"`
}

func reverseGeocodeCN(ctx context.Context, lat, lon float64, proxyURL string) (placeName, roadName string) {
	u := fmt.Sprintf("https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=%.6f&lon=%.6f&zoom=18&accept-language=zh-CN", lat, lon)
	tr := &http.Transport{DialContext: dialBypassDnsmasq}
	if strings.TrimSpace(proxyURL) != "" {
		if pu, err := url.Parse(strings.TrimSpace(proxyURL)); err == nil {
			tr.Proxy = http.ProxyURL(pu)
		}
	}
	client := &http.Client{Transport: tr, Timeout: 3 * time.Second}
	reqCtx, cancel := context.WithTimeout(ctx, 2800*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, u, nil)
	if err != nil {
		return "", ""
	}
	req.Header.Set("User-Agent", "TeslaLab-GeminiProxy/3.0")
	resp, err := client.Do(req)
	if err != nil {
		return "", ""
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return "", ""
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 256<<10))
	if err != nil {
		return "", ""
	}
	var nr nominatimResp
	if json.Unmarshal(body, &nr) != nil {
		return "", ""
	}
	roadName = strings.TrimSpace(nr.Address["road"])
	placeName = strings.TrimSpace(nr.Name)
	if placeName == "" {
		for _, k := range []string{"amenity", "building", "shop", "neighbourhood", "suburb"} {
			if v := strings.TrimSpace(nr.Address[k]); v != "" {
				placeName = v
				break
			}
		}
	}
	return placeName, roadName
}

func buildTurnSearchQueries(city, mainRoad, turnRoad, revPlace, revRoad string) []string {
	var out []string
	seen := map[string]bool{}
	add := func(q string) {
		q = strings.TrimSpace(q)
		if q == "" || seen[q] {
			return
		}
		seen[q] = true
		out = append(out, q)
	}
	pfx := strings.TrimSpace(city)
	withCity := func(s string) string {
		s = strings.TrimSpace(s)
		if s == "" {
			return ""
		}
		if pfx != "" && !strings.HasPrefix(s, pfx) {
			return pfx + s
		}
		return s
	}
	// Prefer a concrete Chinese landmark/road on the target turn branch (never raw lat,lon numbers).
	if revPlace != "" && revPlace != mainRoad {
		add(withCity(revPlace))
	}
	if turnRoad != "" && mainRoad != "" && turnRoad != mainRoad {
		add(withCity(turnRoad))
		add(withCity(mainRoad + "与" + turnRoad + "交叉口"))
	} else if turnRoad != "" {
		add(withCity(turnRoad))
	}
	if revRoad != "" && revRoad != mainRoad {
		add(withCity(revRoad))
	}
	return out
}

func (s *sessionBridge) executeTurnAtIntersection(ctxObj map[string]any, call ToolCall) (string, error) {
	dir := strings.ToLower(strings.TrimSpace(strArg(call.Args, "direction", "")))
	switch dir {
	case "left", "左", "左转", "左拐":
		dir = "left"
	case "right", "右", "右转", "右拐":
		dir = "right"
	case "uturn", "u-turn", "u_turn", "掉头", "调头":
		dir = "uturn"
	default:
		return "", fmt.Errorf("invalid direction %q: use left, right, or uturn", dir)
	}

	count := parseCountArg(call.Args, "count", 1)
	if count < 1 {
		count = 1
	}
	if count > 5 {
		count = 5
	}
	mode := strings.ToLower(strings.TrimSpace(strArg(call.Args, "mode", "auto")))

	pose := readVehiclePose()
	if !pose.Valid {
		return "", fmt.Errorf("无法读取车机当前 GPS 定位或航向（LOC_geoLat/LOC_geoLon/LOC_geoHdg 不可用）")
	}

	radiusM := math.Min(2800, float64(750+(count-1)*650))
	ctx, cancel := context.WithTimeout(s.ctx, 5*time.Second)
	defer cancel()

	var target turnTarget
	graph, gerr := fetchRoadGraph(ctx, pose.Lat, pose.Lon, radiusM, s.cfg.ProxyURL)
	if gerr == nil {
		if t, ok := findNthIntersectionTurn(graph, pose.Lat, pose.Lon, pose.HeadingDeg, dir, count); ok {
			target = t
		} else {
			log.Printf("[TURN_NAV] graph trace did not find count=%d dir=%s from (%.6f,%.6f hdg=%.1f), using geometry fallback",
				count, dir, pose.Lat, pose.Lon, pose.HeadingDeg)
			target = fallbackGeometryTurn(pose.Lat, pose.Lon, pose.HeadingDeg, dir, count)
		}
	} else {
		log.Printf("[TURN_NAV] overpass unavailable (%v), using geometry fallback", gerr)
		target = fallbackGeometryTurn(pose.Lat, pose.Lon, pose.HeadingDeg, dir, count)
	}

	useInsertStop := mode == "add_stop" || (mode == "auto" && pose.ActiveRouting)
	revPlace, revRoad := reverseGeocodeCN(ctx, target.TargetLat, target.TargetLon, s.cfg.ProxyURL)
	if target.TurnRoadName == "" && revRoad != "" {
		target.TurnRoadName = revRoad
	}
	queries := buildTurnSearchQueries(s.city, target.MainRoadName, target.TurnRoadName, revPlace, revRoad)

	log.Printf("[TURN_NAV] pose=(%.6f,%.6f hdg=%.1f src=%s routing=%v) -> dir=%s count=%d dist=%.0fm main=%q turn=%q rev=(%q,%q) queries=%v fallback=%v insertStop=%v",
		pose.Lat, pose.Lon, pose.HeadingDeg, pose.Source, pose.ActiveRouting,
		dir, count, target.DistToTurnM, target.MainRoadName, target.TurnRoadName, revPlace, revRoad, queries, target.FallbackGeom, useInsertStop)

	if len(queries) == 0 {
		return "", fmt.Errorf("未获取到前方转入道路名称，请直接说出想转入的路名或地标")
	}

	searchAndStart := func(query string) (string, bool, error) {
		s.drainNavResults()
		s.navID.Store(&call.ID)
		defer s.navID.Store(nil)
		err := s.callCarAssistDBus("/CarAssistNavigationV2", "com.tesla.CarAssistNavigationV2", "navSearch", ctxObj, map[string]any{
			"query": query,
			"location": map[string]any{
				"lat": target.TargetLat,
				"lon": target.TargetLon,
			},
		})
		if err != nil {
			return "", false, err
		}
		id, name, _, _, ok := s.waitNavSearchPlace(5 * time.Second)
		if !ok || id == "" {
			return "", false, nil
		}
		if useInsertStop {
			err = s.callCarAssistDBus("/CarAssistNavigationV2", "com.tesla.CarAssistNavigationV2", "navInsertStop", ctxObj, map[string]any{
				"destination": id,
				"index":       0,
			})
		} else {
			err = s.callCarAssistDBus("/CarAssistNavigationV2", "com.tesla.CarAssistNavigationV2", "navStart", ctxObj, map[string]any{
				"destination": id,
			})
		}
		return name, true, err
	}

	var placeName string
	var ok bool
	var err error
	for _, q := range queries {
		placeName, ok, err = searchAndStart(q)
		if ok && err == nil {
			break
		}
		log.Printf("[TURN_NAV] query %q failed (ok=%v err=%v), trying next", q, ok, err)
	}
	if err != nil {
		return "", err
	}
	if !ok {
		return "", fmt.Errorf("车机地图未能匹配目标路口（%s）", strings.Join(queries, " / "))
	}

	dirCN := map[string]string{"left": "左转", "right": "右转", "uturn": "掉头"}[dir]
	actionCN := "已设置导航引导"
	if useInsertStop {
		actionCN = "已插入途经点引导"
	}
	roadHint := target.TurnRoadName
	if roadHint == "" {
		roadHint = placeName
	}
	if roadHint != "" {
		roadHint = "进入" + roadHint + "，"
	}
	fbHint := ""
	if target.FallbackGeom {
		fbHint = "（离线估算位置）"
	}
	return fmt.Sprintf("%s：前方第%d个路口（约%d米）%s，%sFSD将按新路线并线转弯%s",
		actionCN, count, int(math.Round(target.DistToTurnM)), dirCN, roadHint, fbHint), nil
}
