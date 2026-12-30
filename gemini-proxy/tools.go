package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/godbus/dbus/v5"
)

type ToolCall struct {
	ID   string         `json:"id"`
	Name string         `json:"name"`
	Args map[string]any `json:"args"`
}

type ToolResponse struct {
	ID       string         `json:"id"`
	Name     string         `json:"name"`
	Response map[string]any `json:"response"`
}

func toolDeclarations() []map[string]any {
	return []map[string]any{
		{
			"name":        "navigate_to",
			"description": "导航到目的地(地名/地址/home/work)",
			"parameters": map[string]any{
				"type": "OBJECT",
				"properties": map[string]any{
					"destination": map[string]any{"type": "STRING", "description": "简体地名、home 或 work"},
				},
				"required": []string{"destination"},
			},
		},
		{
			"name":        "stop_navigation",
			"description": "取消当前导航",
			"parameters":  map[string]any{"type": "OBJECT", "properties": map[string]any{}},
		},
		{
			"name":        "turn_at_intersection",
			"description": "前方第N个路口左转/右转/掉头",
			"parameters": map[string]any{
				"type": "OBJECT",
				"properties": map[string]any{
					"direction": map[string]any{"type": "STRING", "description": "left|right|uturn"},
					"count":     map[string]any{"type": "NUMBER", "description": "路口序数1~5(默认1)"},
					"mode":      map[string]any{"type": "STRING", "description": "auto|add_stop|new_route"},
				},
				"required": []string{"direction"},
			},
		},
		{
			"name":        "manage_navigation",
			"description": "途经点/避开选项/地图图层/启动FSD",
			"parameters": map[string]any{
				"type": "OBJECT",
				"properties": map[string]any{
					"action": map[string]any{"type": "STRING", "description": "add_stop|remove_stop|avoid_tolls|avoid_highways|avoid_ferries|map_overlay|map_mode|start_fsd"},
					"value":  map[string]any{"type": "STRING", "description": "地点/true/false/satellite/traffic/heading_up/north_up"},
				},
				"required": []string{"action"},
			},
		},
		{
			"name":        "set_temperature",
			"description": "设/升降空调温度",
			"parameters": map[string]any{
				"type": "OBJECT",
				"properties": map[string]any{
					"temp":   map[string]any{"type": "NUMBER", "description": "15~28或相对调温0"},
					"action": map[string]any{"type": "STRING", "description": "absolute|up|down"},
					"zone":   map[string]any{"type": "STRING", "description": "driver|passenger|front|rear"},
				},
			},
		},
		{
			"name":        "set_hvac_mode",
			"description": "开关空调及模式",
			"parameters": map[string]any{
				"type": "OBJECT",
				"properties": map[string]any{
					"mode":   map[string]any{"type": "STRING", "description": "climate|auto|ac|recirculate|camp|dog|keep"},
					"enable": map[string]any{"type": "BOOLEAN", "description": "true开/false关"},
				},
				"required": []string{"mode", "enable"},
			},
		},
		{
			"name":        "control_hvac_extra",
			"description": "空调风量/除雾/出风口/摆风",
			"parameters": map[string]any{
				"type": "OBJECT",
				"properties": map[string]any{
					"target": map[string]any{"type": "STRING", "description": "fan|front_defrost|back_defrost|wiper_heater|vent|passenger_vent|swing"},
					"value":  map[string]any{"type": "STRING", "description": "1~10/up/down/max/min/on/off/face/feet/windshield"},
				},
				"required": []string{"target", "value"},
			},
		},
		{
			"name":        "set_seat_heater",
			"description": "座椅加热",
			"parameters": map[string]any{
				"type": "OBJECT",
				"properties": map[string]any{
					"seat":  map[string]any{"type": "STRING", "description": "driver|passenger|all"},
					"level": map[string]any{"type": "STRING", "description": "off|low|medium|high|auto"},
				},
				"required": []string{"seat", "level"},
			},
		},
		{
			"name":        "set_seat_cooling",
			"description": "座椅通风",
			"parameters": map[string]any{
				"type": "OBJECT",
				"properties": map[string]any{
					"seat":  map[string]any{"type": "STRING", "description": "driver|passenger|all"},
					"level": map[string]any{"type": "STRING", "description": "off|low|medium|high|auto"},
				},
				"required": []string{"seat", "level"},
			},
		},
		{
			"name":        "set_steering_wheel_heater",
			"description": "方向盘加热",
			"parameters": map[string]any{
				"type": "OBJECT",
				"properties": map[string]any{
					"level": map[string]any{"type": "STRING", "description": "off|low|high|auto"},
				},
				"required": []string{"level"},
			},
		},
		{
			"name":        "control_vehicle",
			"description": "车身硬件开关(手套箱/前后备箱/后视镜/车窗/锁/充电口)",
			"parameters": map[string]any{
				"type": "OBJECT",
				"properties": map[string]any{
					"target": map[string]any{"type": "STRING", "description": "glovebox|trunk|frunk|mirrors|windows|door_lock|child_lock|window_lock|chargeport|unlock_charger"},
					"action": map[string]any{"type": "STRING", "description": "open|close|fold|unfold|vent|lock|unlock|enable|disable"},
				},
				"required": []string{"target", "action"},
			},
		},
		{
			"name":        "control_wipers_and_lights",
			"description": "雨刷/大灯/阅读灯/氛围灯",
			"parameters": map[string]any{
				"type": "OBJECT",
				"properties": map[string]any{
					"target": map[string]any{"type": "STRING", "description": "wiper|headlights|dome_lights|accent_lights"},
					"mode":   map[string]any{"type": "STRING", "description": "off|on|auto|1|2|3|4|faster|slower|parking"},
					"color":  map[string]any{"type": "STRING", "description": "氛围灯颜色(可选)"},
				},
				"required": []string{"target", "mode"},
			},
		},
		{
			"name":        "control_charging_and_drive",
			"description": "充电/加速/乔模式/Wi-Fi/驾驶员配置",
			"parameters": map[string]any{
				"type": "OBJECT",
				"properties": map[string]any{
					"target": map[string]any{"type": "STRING", "description": "charge_limit|charge_current|acceleration|joe_mode|wifi|profile"},
					"value":  map[string]any{"type": "STRING", "description": "50~100/安培/chill/standard/insane/on/off/配置名"},
				},
				"required": []string{"target", "value"},
			},
		},
		{
			"name":        "control_display_and_security",
			"description": "屏幕亮度/主题/后排屏/哨兵/保存行车记录仪",
			"parameters": map[string]any{
				"type": "OBJECT",
				"properties": map[string]any{
					"target": map[string]any{"type": "STRING", "description": "brightness|appearance|display_clean|rear_display|sentry|dashcam_save"},
					"value":  map[string]any{"type": "STRING", "description": "0~100/up/down/auto/light/dark/on/off/save"},
				},
				"required": []string{"target", "value"},
			},
		},
		{
			"name":        "open_app",
			"description": "开关中控应用",
			"parameters": map[string]any{
				"type": "OBJECT",
				"properties": map[string]any{
					"app":    map[string]any{"type": "STRING", "description": "nav|climate|seats|spotify|applemusic|camera|dashcam|theater|browser|TeslaLab|CarPlay"},
					"action": map[string]any{"type": "STRING", "description": "open|close"},
				},
				"required": []string{"app"},
			},
		},
		{
			"name":        "media_control",
			"description": "音乐播放/音量/音源/搜歌",
			"parameters": map[string]any{
				"type": "OBJECT",
				"properties": map[string]any{
					"action": map[string]any{"type": "STRING", "description": "play|pause|next|previous|volume_up|volume_down|mute|unmute|set_volume|switch_source|search_play"},
					"value":  map[string]any{"type": "STRING", "description": "音量/音源/歌名歌手"},
				},
				"required": []string{"action"},
			},
		},
		{
			"name":        "phone_action",
			"description": "蓝牙电话/短信",
			"parameters": map[string]any{
				"type": "OBJECT",
				"properties": map[string]any{
					"action":  map[string]any{"type": "STRING", "description": "call_contact|call_number|text_contact"},
					"target":  map[string]any{"type": "STRING", "description": "联系人或号码"},
					"message": map[string]any{"type": "STRING", "description": "短信内容"},
				},
				"required": []string{"action", "target"},
			},
		},
		{
			"name":        "fun_action",
			"description": "放屁模式/玩具箱",
			"parameters": map[string]any{
				"type": "OBJECT",
				"properties": map[string]any{
					"action": map[string]any{"type": "STRING", "description": "fart|toybox"},
				},
				"required": []string{"action"},
			},
		},
	}
}

func (s *sessionBridge) callCarAssistDBus(objPath, iface, method string, ctxObj map[string]any, args map[string]any) error {
	if err := s.ctx.Err(); err != nil {
		return err
	}
	conn, err := dbus.SystemBus()
	if err != nil {
		return fmt.Errorf("connect system dbus: %w", err)
	}
	ctxBytes, _ := json.Marshal(ctxObj)
	vMap := make(map[string]dbus.Variant, len(args))
	for k, v := range args {
		vMap[k] = dbus.MakeVariant(v)
	}
	obj := conn.Object("com.tesla.CenterDisplayDbus", dbus.ObjectPath(objPath))
	ctx, cancel := context.WithTimeout(s.ctx, 3*time.Second)
	defer cancel()
	call := obj.CallWithContext(ctx, iface+"."+method, 0, string(ctxBytes), vMap)
	if call.Err != nil {
		return fmt.Errorf("dbus %s.%s: %w", iface, method, call.Err)
	}
	return nil
}

func strArg(m map[string]any, k, def string) string {
	if v, ok := m[k]; ok && v != nil {
		s := strings.TrimSpace(fmt.Sprintf("%v", v))
		if s != "" {
			return s
		}
	}
	return def
}

func boolArg(m map[string]any, k string, def bool) bool {
	if v, ok := m[k]; ok && v != nil {
		if b, ok := v.(bool); ok {
			return b
		}
	}
	return def
}

func (s *sessionBridge) drainNavResults() {
	for {
		select {
		case <-s.nav:
		default:
			return
		}
	}
}

func (s *sessionBridge) waitNavResults(timeout time.Duration) ([]byte, bool) {
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case raw := <-s.nav:
		return raw, true
	case <-s.ctx.Done():
		return nil, false
	case <-timer.C:
		return nil, false
	}
}

func findFirstPlaceInAny(v any) (string, string, string) {
	switch x := v.(type) {
	case map[string]any:
		idVal, hasID := x["id"]
		nameVal, hasName := x["name"]
		_, hasLat := x["latitude"]
		if hasID && (hasName || hasLat) {
			id := strings.TrimSpace(fmt.Sprintf("%v", idVal))
			name := ""
			if hasName && nameVal != nil {
				name = strings.TrimSpace(fmt.Sprintf("%v", nameVal))
			}
			addr := ""
			if av, ok := x["address"]; ok && av != nil {
				addr = strings.TrimSpace(fmt.Sprintf("%v", av))
			}
			if id != "" && id != "<nil>" {
				return id, name, addr
			}
		}
		for _, child := range x {
			if id, name, addr := findFirstPlaceInAny(child); id != "" {
				return id, name, addr
			}
		}
	case []any:
		for _, item := range x {
			if id, name, addr := findFirstPlaceInAny(item); id != "" {
				return id, name, addr
			}
		}
	case string:
		s := strings.TrimSpace(x)
		if len(s) > 2 && (s[0] == '{' || s[0] == '[') {
			var nested any
			if json.Unmarshal([]byte(s), &nested) == nil {
				return findFirstPlaceInAny(nested)
			}
		}
	}
	return "", "", ""
}

func extractFirstNavPlace(raw []byte) (string, string, string) {
	var root any
	if err := json.Unmarshal(raw, &root); err != nil {
		return "", "", ""
	}
	return findFirstPlaceInAny(root)
}

func (s *sessionBridge) waitNavSearchPlace(timeout time.Duration) (id, name, addr, dist string, ok bool) {
	deadline := time.Now().Add(timeout)
	for {
		rem := time.Until(deadline)
		if rem <= 0 {
			return "", "", "", "", false
		}
		raw, got := s.waitNavResults(rem)
		if !got {
			return "", "", "", "", false
		}
		id, name, addr = extractFirstNavPlace(raw)
		if id != "" {
			dist = extractFirstNavDistance(raw)
			return id, name, addr, dist, true
		}
		// Ignore intermediate progress (response_code == 1, e.g. "正在搜索...") and keep waiting.
		var outer map[string]any
		if json.Unmarshal(raw, &outer) == nil {
			if rs, okStr := outer["results"].(string); okStr {
				var inner map[string]any
				if json.Unmarshal([]byte(rs), &inner) == nil {
					if code, okNum := inner["response_code"].(float64); okNum {
						if int(code) == 1 {
							continue
						}
						// Final non-progress response with no place id (e.g. not found / error).
						return "", "", "", "", false
					}
				}
			}
		}
	}
}

func extractFirstNavDistance(raw []byte) string {
	var root any
	if err := json.Unmarshal(raw, &root); err != nil {
		return ""
	}
	var walk func(v any) string
	walk = func(v any) string {
		switch x := v.(type) {
		case map[string]any:
			if _, hasID := x["id"]; hasID {
				if dv, ok := x["distance"]; ok && dv != nil {
					s := strings.TrimSpace(fmt.Sprintf("%v", dv))
					if s != "" && s != "<nil>" {
						return s
					}
				}
			}
			for _, child := range x {
				if d := walk(child); d != "" {
					return d
				}
			}
		case []any:
			for _, item := range x {
				if d := walk(item); d != "" {
					return d
				}
			}
		case string:
			s := strings.TrimSpace(x)
			if len(s) > 2 && (s[0] == '{' || s[0] == '[') {
				var nested any
				if json.Unmarshal([]byte(s), &nested) == nil {
					return walk(nested)
				}
			}
		}
		return ""
	}
	return walk(root)
}

func (s *sessionBridge) executeVehicleTool(sessionID string, idx int, call ToolCall) map[string]any {
	ctxObj := map[string]any{
		"session_id":      sessionID,
		"interaction_idx": idx,
		"source":          "gemini-proxy",
	}
	log.Printf("[TOOL] exec name=%s args=%v", call.Name, call.Args)

	var err error
	var detail string

	switch call.Name {
	case "navigate_to":
		dest := strArg(call.Args, "destination", "")
		if dest == "" {
			return map[string]any{"ok": false, "error": "missing destination"}
		}
		lower := strings.ToLower(dest)
		switch lower {
		case "home", "回家", "家":
			err = s.callCarAssistDBus("/CarAssistNavigationV2", "com.tesla.CarAssistNavigationV2", "navStart", ctxObj, map[string]any{
				"destination": "home",
			})
			detail = "已启动回家导航"
		case "work", "公司", "去公司", "上班":
			err = s.callCarAssistDBus("/CarAssistNavigationV2", "com.tesla.CarAssistNavigationV2", "navStart", ctxObj, map[string]any{
				"destination": "work",
			})
			detail = "已启动去公司导航"
		default:
			s.drainNavResults()
			s.navID.Store(&call.ID)
			defer s.navID.Store(nil)
			err = s.callCarAssistDBus("/CarAssistNavigationV2", "com.tesla.CarAssistNavigationV2", "navSearch", ctxObj, map[string]any{
				"query": dest,
			})
			if err != nil {
				log.Printf("[TOOL] navSearch V2 err=%v, trying V1 navigationSearch", err)
				err = s.callCarAssistDBus("/CarAssistNavigation", "com.tesla.CarAssistNavigation", "navigationSearch", ctxObj, map[string]any{
					"search": dest,
				})
				detail = "已在车机地图搜索：" + dest
			} else {
				id, name, addr, dist, ok := s.waitNavSearchPlace(6 * time.Second)
				log.Printf("[TOOL] navSearch result parsed: ok=%v id=%q name=%q addr=%q dist=%q", ok, id, name, addr, dist)
				if ok && id != "" {
					err = s.callCarAssistDBus("/CarAssistNavigationV2", "com.tesla.CarAssistNavigationV2", "navStart", ctxObj, map[string]any{
						"destination": id,
					})
					if name == "" {
						name = dest
					}
					extra := ""
					if addr != "" && dist != "" {
						extra = fmt.Sprintf("（%s，距离约%s）", addr, dist)
					} else if addr != "" {
						extra = fmt.Sprintf("（%s）", addr)
					}
					detail = "已启动车机导航：" + name + extra
				} else {
					log.Printf("[TOOL] navSearch returned no place id, falling back to V1 navigationSearch")
					err = s.callCarAssistDBus("/CarAssistNavigation", "com.tesla.CarAssistNavigation", "navigationSearch", ctxObj, map[string]any{
						"search": dest,
					})
					detail = "未找到精确地点，已在车机地图搜索：" + dest
				}
			}
		}

	case "stop_navigation":
		err = s.callCarAssistDBus("/CarAssistNavigation", "com.tesla.CarAssistNavigation", "navigationCancel", ctxObj, map[string]any{})
		detail = "已取消当前导航"

	case "turn_at_intersection":
		detail, err = s.executeTurnAtIntersection(ctxObj, call)

	case "manage_navigation":
		act := strings.ToLower(strArg(call.Args, "action", ""))
		val := strArg(call.Args, "value", "")
		enVal := val == "true" || val == "on" || val == "enable" || val == "1"
		enStr := map[bool]string{true: "enable", false: "disable"}[enVal]
		switch act {
		case "add_stop":
			if val == "" {
				return map[string]any{"ok": false, "error": "missing stop destination"}
			}
			s.drainNavResults()
			s.navID.Store(&call.ID)
			defer s.navID.Store(nil)
			err = s.callCarAssistDBus("/CarAssistNavigationV2", "com.tesla.CarAssistNavigationV2", "navSearch", ctxObj, map[string]any{"query": val})
			if err == nil {
				if id, name, _, _, ok := s.waitNavSearchPlace(6 * time.Second); ok && id != "" {
					err = s.callCarAssistDBus("/CarAssistNavigationV2", "com.tesla.CarAssistNavigationV2", "navInsertStop", ctxObj, map[string]any{"destination": id})
					if name == "" {
						name = val
					}
					detail = "已添加途经点：" + name
				} else {
					err = s.callCarAssistDBus("/CarAssistNavigation", "com.tesla.CarAssistNavigation", "navigationInsertStop", ctxObj, map[string]any{"destination": val})
					detail = "已请求添加途经点：" + val
				}
			}
		case "remove_stop":
			err = s.callCarAssistDBus("/CarAssistNavigationV2", "com.tesla.CarAssistNavigationV2", "navRemoveStop", ctxObj, map[string]any{"stop": val})
			detail = "已删除途经点"
		case "avoid_tolls":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "settingsNavAvoidTolls", ctxObj, map[string]any{"action": enStr})
			detail = "已设置避开收费：" + enStr
		case "avoid_highways":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "settingsNavAvoidHighways", ctxObj, map[string]any{"action": enStr})
			detail = "已设置避开高速：" + enStr
		case "avoid_ferries":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "settingsNavAvoidFerries", ctxObj, map[string]any{"action": enStr})
			detail = "已设置避开轮渡：" + enStr
		case "map_overlay":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "uiMapOverlay", ctxObj, map[string]any{"mode": val})
			detail = "已切换地图图层：" + val
		case "map_mode":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "uiMapMode", ctxObj, map[string]any{"mode": val})
			detail = "已切换地图朝向：" + val
		case "start_fsd":
			err = s.callCarAssistDBus("/CarAssistNavigationV2", "com.tesla.CarAssistNavigationV2", "navStartFSD", ctxObj, map[string]any{})
			detail = "已触发启动 FSD"
		default:
			return map[string]any{"ok": false, "error": "unsupported navigation action: " + act}
		}

	case "set_temperature":
		temp := strArg(call.Args, "temp", "22")
		act := strings.ToLower(strArg(call.Args, "action", "absolute"))
		zone := strArg(call.Args, "zone", "front")
		args := map[string]any{"action": act, "zone": zone}
		if act == "absolute" {
			args["temp"] = temp
			detail = fmt.Sprintf("已将 %s 温度设为 %s 度", zone, temp)
		} else {
			detail = fmt.Sprintf("已调整 %s 温度 (%s)", zone, act)
		}
		err = s.callCarAssistDBus("/CarAssistHVAC", "com.tesla.CarAssistHVAC", "hvacTempAdjust", ctxObj, args)

	case "set_hvac_mode":
		mode := strArg(call.Args, "mode", "climate")
		en := boolArg(call.Args, "enable", true)
		act := "enable"
		if !en {
			act = "disable"
		}
		err = s.callCarAssistDBus("/CarAssistHVAC", "com.tesla.CarAssistHVAC", "hvacMode", ctxObj, map[string]any{
			"action": act,
			"mode":   mode,
		})
		detail = fmt.Sprintf("已%s %s 模式", map[bool]string{true: "开启", false: "关闭"}[en], mode)

	case "control_hvac_extra":
		target := strings.ToLower(strArg(call.Args, "target", ""))
		val := strings.ToLower(strArg(call.Args, "value", "on"))
		actOnOff := map[bool]string{true: "enable", false: "disable"}[val == "on" || val == "true" || val == "enable" || val == "1"]
		switch target {
		case "fan":
			switch val {
			case "up", "down", "max", "min":
				err = s.callCarAssistDBus("/CarAssistHVAC", "com.tesla.CarAssistHVAC", "hvacFanAdjust", ctxObj, map[string]any{"action": val})
			default:
				err = s.callCarAssistDBus("/CarAssistHVAC", "com.tesla.CarAssistHVAC", "hvacFanAdjust", ctxObj, map[string]any{"action": "absolute", "level": val})
			}
			detail = "已调节风量：" + val
		case "front_defrost":
			err = s.callCarAssistDBus("/CarAssistHVAC", "com.tesla.CarAssistHVAC", "hvacFrontDefroster", ctxObj, map[string]any{"action": actOnOff})
			detail = "已设置前除雾：" + actOnOff
		case "back_defrost":
			err = s.callCarAssistDBus("/CarAssistHVAC", "com.tesla.CarAssistHVAC", "hvacBackDefroster", ctxObj, map[string]any{"action": actOnOff})
			detail = "已设置后除雾：" + actOnOff
		case "wiper_heater":
			err = s.callCarAssistDBus("/CarAssistHVAC", "com.tesla.CarAssistHVAC", "hvacWiperHeater", ctxObj, map[string]any{"action": actOnOff})
			detail = "已设置雨刮加热：" + actOnOff
		case "vent":
			err = s.callCarAssistDBus("/CarAssistHVAC", "com.tesla.CarAssistHVAC", "hvacVentOrientation", ctxObj, map[string]any{"direction": val})
			detail = "已设置出风方向：" + val
		case "passenger_vent":
			err = s.callCarAssistDBus("/CarAssistHVAC", "com.tesla.CarAssistHVAC", "hvacPassengerVent", ctxObj, map[string]any{"action": actOnOff})
			detail = "已设置副驾出风口：" + actOnOff
		case "swing":
			err = s.callCarAssistDBus("/CarAssistHVAC", "com.tesla.CarAssistHVAC", "hvacSwingMode", ctxObj, map[string]any{"action": actOnOff})
			detail = "已设置摆风模式：" + actOnOff
		default:
			return map[string]any{"ok": false, "error": "unsupported hvac target: " + target}
		}

	case "set_seat_heater":
		seat := strArg(call.Args, "seat", "driver")
		level := strArg(call.Args, "level", "auto")
		err = s.callCarAssistDBus("/CarAssistHVAC", "com.tesla.CarAssistHVAC", "hvacSeatHeater", ctxObj, map[string]any{
			"seat":  seat,
			"level": level,
		})
		detail = fmt.Sprintf("已将 %s 座椅加热设为 %s", seat, level)

	case "set_seat_cooling":
		seat := strArg(call.Args, "seat", "driver")
		level := strArg(call.Args, "level", "auto")
		err = s.callCarAssistDBus("/CarAssistHVAC", "com.tesla.CarAssistHVAC", "hvacSeatCooling", ctxObj, map[string]any{
			"seat":  seat,
			"level": level,
		})
		detail = fmt.Sprintf("已将 %s 座椅通风设为 %s", seat, level)

	case "set_steering_wheel_heater":
		level := strArg(call.Args, "level", "auto")
		err = s.callCarAssistDBus("/CarAssistHVAC", "com.tesla.CarAssistHVAC", "hvacSteeringWheelHeater", ctxObj, map[string]any{
			"level": level,
		})
		detail = "已将方向盘加热设为 " + level

	case "control_vehicle":
		target := strings.ToLower(strArg(call.Args, "target", ""))
		action := strings.ToLower(strArg(call.Args, "action", "open"))
		switch target {
		case "glovebox":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "controlGlovebox", ctxObj, map[string]any{"action": action})
		case "trunk":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "controlTrunk", ctxObj, map[string]any{"action": action})
		case "frunk":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "controlFrunk", ctxObj, map[string]any{"action": action})
		case "mirrors":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "controlSideMirrors", ctxObj, map[string]any{"action": action})
		case "windows":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "controlWindows", ctxObj, map[string]any{"action": action})
		case "door_lock":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "controlDoorLock", ctxObj, map[string]any{"action": action})
		case "child_lock":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "controlChildLock", ctxObj, map[string]any{"action": action})
		case "window_lock":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "controlWindowLock", ctxObj, map[string]any{"action": action})
		case "chargeport":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "controlChargeport", ctxObj, map[string]any{"action": action})
		case "unlock_charger":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "settingsChargingUnlock", ctxObj, map[string]any{})
		default:
			return map[string]any{"ok": false, "error": "unsupported target: " + target}
		}
		detail = fmt.Sprintf("已对 %s 执行 %s", target, action)

	case "control_wipers_and_lights":
		target := strings.ToLower(strArg(call.Args, "target", ""))
		mode := strings.ToLower(strArg(call.Args, "mode", "auto"))
		color := strArg(call.Args, "color", "")
		switch target {
		case "wiper":
			if mode == "faster" || mode == "slower" {
				err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "controlWiperRelative", ctxObj, map[string]any{"action": mode})
			} else {
				err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "controlWiperMode", ctxObj, map[string]any{"mode": mode})
			}
			detail = "已设置雨刷：" + mode
		case "headlights":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "controlHeadlightsMode", ctxObj, map[string]any{"mode": mode})
			detail = "已设置大灯模式：" + mode
		case "dome_lights":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "controlDomeLightsMode", ctxObj, map[string]any{"mode": mode})
			detail = "已设置阅读灯：" + mode
		case "accent_lights":
			args := map[string]any{"mode": mode}
			if color != "" {
				args["color"] = color
			}
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "controlAccentLightsMode", ctxObj, args)
			detail = "已设置氛围灯：" + mode
		default:
			return map[string]any{"ok": false, "error": "unsupported wipers/lights target: " + target}
		}

	case "control_charging_and_drive":
		target := strings.ToLower(strArg(call.Args, "target", ""))
		val := strArg(call.Args, "value", "")
		actOnOff := map[bool]string{true: "enable", false: "disable"}[val == "on" || val == "true" || val == "enable" || val == "1"]
		switch target {
		case "charge_limit":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "settingsChargingLimit", ctxObj, map[string]any{"limit": val, "percent": val})
			detail = "已设置充电上限：" + val + "%"
		case "charge_current":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "settingsChargingCurrent", ctxObj, map[string]any{"current": val})
			detail = "已设置充电电流：" + val + "A"
		case "acceleration":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "settingsDriveAcceleration", ctxObj, map[string]any{"mode": strings.ToLower(val)})
			detail = "已切换加速模式：" + val
		case "joe_mode":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "settingsJoeMode", ctxObj, map[string]any{"action": actOnOff})
			detail = "已设置乔模式：" + actOnOff
		case "wifi":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "settingsWifi", ctxObj, map[string]any{"action": actOnOff})
			detail = "已设置 Wi-Fi：" + actOnOff
		case "profile":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "uiProfileSelect", ctxObj, map[string]any{"profile": val})
			detail = "已切换驾驶员配置：" + val
		default:
			return map[string]any{"ok": false, "error": "unsupported charging/drive target: " + target}
		}

	case "control_display_and_security":
		target := strings.ToLower(strArg(call.Args, "target", ""))
		val := strings.ToLower(strArg(call.Args, "value", ""))
		actOnOff := map[bool]string{true: "enable", false: "disable"}[val == "on" || val == "true" || val == "enable" || val == "1"]
		switch target {
		case "brightness":
			if val == "up" || val == "down" || val == "auto" {
				err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "settingsAdjustDisplayBrightness", ctxObj, map[string]any{"action": val})
			} else {
				err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "settingsAdjustDisplayBrightness", ctxObj, map[string]any{"action": "absolute", "percent": val})
			}
			detail = "已调节屏幕亮度：" + val
		case "appearance":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "settingsSetDisplayAppearance", ctxObj, map[string]any{"mode": val})
			detail = "已切换屏幕主题：" + val
		case "display_clean":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "settingsDisplayClean", ctxObj, map[string]any{"action": actOnOff})
			detail = "已设置屏幕清洁模式：" + actOnOff
		case "rear_display":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "settingsDisplayRear", ctxObj, map[string]any{"action": actOnOff})
			detail = "已设置后排屏幕：" + actOnOff
		case "sentry":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "uiSentryModeSetting", ctxObj, map[string]any{"action": actOnOff})
			detail = "已设置哨兵模式：" + actOnOff
		case "dashcam_save":
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "uiDashcamAction", ctxObj, map[string]any{"action": "save"})
			detail = "已触发保存行车记录仪视频"
		default:
			return map[string]any{"ok": false, "error": "unsupported display/security target: " + target}
		}

	case "open_app":
		app := strArg(call.Args, "app", "nav")
		act := strings.ToLower(strArg(call.Args, "action", "open"))
		if act == "close" {
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "uiCloseAppV2", ctxObj, map[string]any{"app": app})
			detail = "已关闭应用：" + app
		} else {
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "uiOpenApp", ctxObj, map[string]any{"app": app})
			detail = "已打开应用：" + app
		}

	case "media_control":
		action := strings.ToLower(strArg(call.Args, "action", "pause"))
		val := strArg(call.Args, "value", "")
		switch action {
		case "volume_up", "volume_down", "mute", "unmute":
			err = s.callCarAssistDBus("/CarAssistMedia", "com.tesla.CarAssistMedia", "mediaUpdateVolume", ctxObj, map[string]any{"action": action})
			detail = "已执行音量控制：" + action
		case "set_volume":
			err = s.callCarAssistDBus("/CarAssistMedia", "com.tesla.CarAssistMedia", "mediaUpdateVolume", ctxObj, map[string]any{"action": "absolute", "level": val})
			detail = "已将音量设为：" + val
		case "switch_source":
			err = s.callCarAssistDBus("/CarAssistMedia", "com.tesla.CarAssistMedia", "mediaSwitchSource", ctxObj, map[string]any{"source": val})
			detail = "已切换音源：" + val
		case "search_play":
			err = s.callCarAssistDBus("/CarAssistMedia", "com.tesla.CarAssistMedia", "mediaSearchV2", ctxObj, map[string]any{"query": val})
			detail = "已搜索播放：" + val
		default:
			err = s.callCarAssistDBus("/CarAssistMedia", "com.tesla.CarAssistMedia", "mediaControl", ctxObj, map[string]any{"action": action})
			detail = "已执行媒体控制：" + action
		}

	case "phone_action":
		act := strings.ToLower(strArg(call.Args, "action", "call_contact"))
		target := strArg(call.Args, "target", "")
		msg := strArg(call.Args, "message", "")
		switch act {
		case "call_contact":
			err = s.callCarAssistDBus("/CarAssistPhone", "com.tesla.CarAssistPhone", "phoneCallContact", ctxObj, map[string]any{"contact": target})
			detail = "已呼叫联系人：" + target
		case "call_number":
			err = s.callCarAssistDBus("/CarAssistPhone", "com.tesla.CarAssistPhone", "phoneCallNumber", ctxObj, map[string]any{"number": target})
			detail = "已拨打号码：" + target
		case "text_contact":
			err = s.callCarAssistDBus("/CarAssistPhone", "com.tesla.CarAssistPhone", "phoneTextContact", ctxObj, map[string]any{"contact": target, "message": msg})
			detail = "已发送短信给：" + target
		default:
			return map[string]any{"ok": false, "error": "unsupported phone action: " + act}
		}

	case "fun_action":
		act := strings.ToLower(strArg(call.Args, "action", "fart"))
		if act == "toybox" {
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "uiToybox", ctxObj, map[string]any{})
			detail = "已打开玩具箱"
		} else {
			err = s.callCarAssistDBus("/CarAssistControls", "com.tesla.CarAssistControls", "uiFart", ctxObj, map[string]any{})
			detail = "已触发放屁模式"
		}

	default:
		return map[string]any{"ok": false, "error": "unknown tool: " + call.Name}
	}

	if err != nil {
		log.Printf("[TOOL] FAILED name=%s err=%v", call.Name, err)
		return map[string]any{"ok": false, "error": err.Error()}
	}
	log.Printf("[TOOL] OK name=%s detail=%s", call.Name, detail)
	return map[string]any{"ok": true, "result": detail}
}
