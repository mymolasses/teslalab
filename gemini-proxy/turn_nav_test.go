package main

import (
	"math"
	"testing"
)

func makeSyntheticGridGraph() *roadGraph {
	// Main road runs straight North along lon=114.300000 from lat=30.5000 to 30.5150 (~1668m).
	// Intersections:
	//   - Int 0 at lat=30.5001 (~11m north of car at 30.5000): too close (<18m), must be skipped.
	//   - Int 1 at lat=30.5020 (~222m north): dual-carriageway split at 30.5020 and 30.50225 (~28m apart),
	//     both have East (right) and West (left) branches -> must be counted as 1 intersection.
	//   - Int 2 at lat=30.5050 (~556m north): right branch is oneway WEST (illegal right turn),
	//     left branch is bidirectional ("光谷二路").
	//   - Int 3 at lat=30.5080 (~889m north): right branch is bidirectional ("高新三路"), left branch is bidirectional.
	//   - Int 4 at lat=30.5110 (~1222m north): right & left branches ("九峰四路").
	g := &roadGraph{
		Nodes: map[int64]osmNode{
			1:  {Lat: 30.4995, Lon: 114.3000},
			2:  {Lat: 30.5001, Lon: 114.3000}, // Int 0 (11m ahead)
			3:  {Lat: 30.5020, Lon: 114.3000}, // Int 1a (222m ahead)
			4:  {Lat: 30.50225, Lon: 114.3000}, // Int 1b (250m ahead, 28m after 1a)
			5:  {Lat: 30.5050, Lon: 114.3000}, // Int 2 (556m ahead)
			6:  {Lat: 30.5080, Lon: 114.3000}, // Int 3 (889m ahead)
			7:  {Lat: 30.5110, Lon: 114.3000}, // Int 4 (1222m ahead)
			8:  {Lat: 30.5140, Lon: 114.3000},
			10: {Lat: 30.5001, Lon: 114.3030}, // Int 0 right
			11: {Lat: 30.5020, Lon: 114.3030}, // Int 1a right ("高新一路")
			12: {Lat: 30.50225, Lon: 114.3030}, // Int 1b right ("高新一路")
			13: {Lat: 30.5020, Lon: 114.2970}, // Int 1a left ("高新一路西")
			14: {Lat: 30.5050, Lon: 114.2970}, // Int 2 left ("光谷二路")
			15: {Lat: 30.5080, Lon: 114.3030}, // Int 3 right ("高新三路")
			16: {Lat: 30.5080, Lon: 114.2970}, // Int 3 left ("高新三路西")
			17: {Lat: 30.5110, Lon: 114.3030}, // Int 4 right ("九峰四路")
			18: {Lat: 30.5110, Lon: 114.2970}, // Int 4 left ("九峰四路西")
		},
		Adj: map[int64][]roadEdge{},
	}
	addEdge := func(u, v int64, name string, bidir bool) {
		nu, nv := g.Nodes[u], g.Nodes[v]
		d := haversineM(nu.Lat, nu.Lon, nv.Lat, nv.Lon)
		g.Adj[u] = append(g.Adj[u], roadEdge{To: v, Name: name, Highway: "primary", DistM: d, Bearing: bearingDeg(nu.Lat, nu.Lon, nv.Lat, nv.Lon)})
		if bidir {
			g.Adj[v] = append(g.Adj[v], roadEdge{To: u, Name: name, Highway: "primary", DistM: d, Bearing: bearingDeg(nv.Lat, nv.Lon, nu.Lat, nu.Lon)})
		}
	}
	mainSeq := []int64{1, 2, 3, 4, 5, 6, 7, 8}
	for i := 0; i < len(mainSeq)-1; i++ {
		addEdge(mainSeq[i], mainSeq[i+1], "光谷大道", true)
	}
	addEdge(2, 10, "压线路口", true)
	addEdge(3, 11, "高新一路", true)
	addEdge(4, 12, "高新一路", true)
	addEdge(3, 13, "高新一路西", true)
	// Int 2: only left turn exists (right side has no outgoing edge, simulating oneway-in).
	addEdge(5, 14, "光谷二路", true)
	addEdge(6, 15, "高新三路", true)
	addEdge(6, 16, "高新三路西", true)
	addEdge(7, 17, "九峰四路", true)
	addEdge(7, 18, "九峰四路西", true)
	return g
}

func TestFindNthIntersectionTurn_RightCountsAndDedupe(t *testing.T) {
	g := makeSyntheticGridGraph()

	// 1st right turn: skips Int 0 (11m away), picks Int 1 ("高新一路")
	t1, ok := findNthIntersectionTurn(g, 30.5000, 114.3000, 0, "right", 1)
	if !ok {
		t.Fatalf("expected 1st right turn")
	}
	if t1.TurnRoadName != "高新一路" {
		t.Fatalf("1st right turn got %q, want 高新一路", t1.TurnRoadName)
	}
	if t1.TargetLon <= 114.3010 {
		t.Fatalf("expected target east of main road, got lon=%.6f", t1.TargetLon)
	}

	// 2nd right turn: merges Int 1a+1b as 1, skips Int 2 (no legal right turn), picks Int 3 ("高新三路")
	t2, ok := findNthIntersectionTurn(g, 30.5000, 114.3000, 0, "right", 2)
	if !ok {
		t.Fatalf("expected 2nd right turn")
	}
	if t2.TurnRoadName != "高新三路" {
		t.Fatalf("2nd right turn got %q, want 高新三路", t2.TurnRoadName)
	}

	// 3rd right turn: picks Int 4 ("九峰四路")
	t3, ok := findNthIntersectionTurn(g, 30.5000, 114.3000, 0, "right", 3)
	if !ok {
		t.Fatalf("expected 3rd right turn")
	}
	if t3.TurnRoadName != "九峰四路" {
		t.Fatalf("3rd right turn got %q, want 九峰四路", t3.TurnRoadName)
	}
}

func TestFindNthIntersectionTurn_LeftCounts(t *testing.T) {
	g := makeSyntheticGridGraph()

	// 1st left -> 高新一路西; 2nd left -> 光谷二路; 3rd left -> 高新三路西
	cases := []struct {
		n    int
		want string
	}{
		{1, "高新一路西"},
		{2, "光谷二路"},
		{3, "高新三路西"},
	}
	for _, tc := range cases {
		res, ok := findNthIntersectionTurn(g, 30.5000, 114.3000, 0, "left", tc.n)
		if !ok {
			t.Fatalf("count=%d left turn not found", tc.n)
		}
		if res.TurnRoadName != tc.want {
			t.Fatalf("count=%d left got %q, want %q", tc.n, res.TurnRoadName, tc.want)
		}
		if res.TargetLon >= 114.2990 {
			t.Fatalf("count=%d expected target west of main road, got lon=%.6f", tc.n, res.TargetLon)
		}
	}
}

func TestFallbackGeometryTurn(t *testing.T) {
	fb := fallbackGeometryTurn(30.5000, 114.3000, 0, "right", 2)
	if !fb.FallbackGeom || fb.MatchedCount != 2 {
		t.Fatalf("unexpected fallback result: %+v", fb)
	}
	if math.Abs(fb.DistToTurnM-700) > 1 {
		t.Fatalf("expected 700m lead for count=2, got %.1f", fb.DistToTurnM)
	}
	if fb.TargetLat <= 30.5050 || fb.TargetLon <= 114.3010 {
		t.Fatalf("expected target north-east of origin, got (%.6f, %.6f)", fb.TargetLat, fb.TargetLon)
	}
}

func TestParseGeoLocationString(t *testing.T) {
	lat, lon, ok := parseGeoLocationString("(30.579964 N, 114.268673 E)")
	if !ok || math.Abs(lat-30.579964) > 1e-6 || math.Abs(lon-114.268673) > 1e-6 {
		t.Fatalf("unexpected N/E parse: lat=%f lon=%f ok=%v", lat, lon, ok)
	}
	lat2, lon2, ok2 := parseGeoLocationString("(33.8688 S, 151.2093 W)")
	if !ok2 || math.Abs(lat2+33.8688) > 1e-6 || math.Abs(lon2+151.2093) > 1e-6 {
		t.Fatalf("unexpected S/W parse: lat=%f lon=%f ok=%v", lat2, lon2, ok2)
	}
}

func TestBuildTurnSearchQueries_NoRawCoords(t *testing.T) {
	qs := buildTurnSearchQueries("武汉市", "光谷大道", "高新一路", "光谷软件园", "高新一路")
	if len(qs) < 2 {
		t.Fatalf("expected >=2 queries, got %v", qs)
	}
	if qs[0] != "武汉市光谷软件园" || qs[1] != "武汉市高新一路" {
		t.Fatalf("unexpected query order: %v", qs)
	}
	empty := buildTurnSearchQueries("武汉市", "光谷大道", "", "", "")
	if len(empty) != 0 {
		t.Fatalf("expected empty queries when no road/place name, got %v", empty)
	}
}

func TestFindNthIntersectionTurn_OffRoadSnap(t *testing.T) {
	g := makeSyntheticGridGraph()
	// Vehicle parked 100m west of main road (lon offset ~0.00105) facing north-east (30 deg).
	// From 100m west, node 2 ("压线路口") is ~100m away (>18m) so it is the 1st reachable right turn,
	// and node 3 ("高新一路") is the 2nd reachable right turn.
	res, ok := findNthIntersectionTurn(g, 30.5000, 114.29895, 30, "right", 2)
	if !ok || res.TurnRoadName != "高新一路" {
		t.Fatalf("expected off-road snap 2nd turn to find 高新一路, got ok=%v road=%q", ok, res.TurnRoadName)
	}
}
