package main

import (
	"context"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/godbus/dbus/v5"
)

type startFSDIO struct {
	getDV func(ctx context.Context, name string) (string, error)
	setDV func(ctx context.Context, name, value string) error
	sleep func(ctx context.Context, d time.Duration) error
}

func defaultStartFSDIO() startFSDIO {
	return startFSDIO{
		getDV: getDebugDataValue,
		setDV: setDebugDataValue,
		sleep: func(ctx context.Context, d time.Duration) error {
			t := time.NewTimer(d)
			defer t.Stop()
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-t.C:
				return nil
			}
		},
	}
}

func getDebugDataValue(ctx context.Context, name string) (string, error) {
	conn, err := dbus.SystemBus()
	if err != nil {
		return "", fmt.Errorf("connect system dbus: %w", err)
	}
	cctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	call := conn.Object("com.tesla.Debug", "/Debug").CallWithContext(
		cctx, "com.tesla.Debug.get_data_value", dbus.FlagNoAutoStart, name,
	)
	if call.Err != nil {
		return "", fmt.Errorf("get_data_value(%s): %w", name, call.Err)
	}
	if len(call.Body) < 2 || fmt.Sprint(call.Body[0]) != "true" {
		return "", fmt.Errorf("get_data_value(%s): invalid reply %v", name, call.Body)
	}
	return strings.Trim(strings.TrimSpace(fmt.Sprint(call.Body[1])), "\""), nil
}

func setDebugDataValue(ctx context.Context, name, value string) error {
	conn, err := dbus.SystemBus()
	if err != nil {
		return fmt.Errorf("connect system dbus: %w", err)
	}
	cctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	call := conn.Object("com.tesla.Debug", "/Debug").CallWithContext(
		cctx, "com.tesla.Debug.set_data_value", dbus.FlagNoAutoStart, name, value, "", "",
	)
	if call.Err != nil {
		return fmt.Errorf("set_data_value(%s=%s): %w", name, value, call.Err)
	}
	if len(call.Body) < 1 || fmt.Sprint(call.Body[0]) != "true" {
		return fmt.Errorf("set_data_value(%s=%s): rejected %v", name, value, call.Body)
	}
	return nil
}

func describeStartFSDUnavailableReason(reason, btnState string) string {
	switch strings.TrimSpace(reason) {
	case "ReasonAutopilotUnavailable":
		return "当前自动驾驶不可用（可能不在支持状态或未就绪）"
	case "ReasonBigHumanMissing", "ReasonDriverSeatUnoccupied":
		return "主驾未检测到驾驶员"
	case "ReasonDriverSeatbeltUnbuckled":
		return "主驾安全带未系"
	case "ReasonClosuresOpen":
		return "车门、前备箱或后备箱未关好"
	case "ReasonNavRouteUnavailable":
		return "请先设置导航目的地后再启动 FSD"
	case "ReasonLoading":
		return "FSD 正在初始化，请稍后再试"
	case "", "ReasonNone", "<invalid>":
		if btnState != "" && btnState != "<invalid>" {
			return fmt.Sprintf("当前状态不支持驻车启动 FSD（按钮状态：%s）", btnState)
		}
		return "当前状态不支持驻车启动 FSD"
	default:
		return fmt.Sprintf("当前不可启动 FSD（%s）", reason)
	}
}

func isFSDActiveState(apState string) bool {
	s := strings.TrimSpace(apState)
	return strings.EqualFold(s, "ActiveFsd") || strings.Contains(strings.ToLower(s), "activefsd")
}

// executeStartFSD triggers Start FSD from Park via GUI_startFsdButtonPressed,
// mirroring StartFsdController::submitStartFsdRequest() in libQtCarGUI.so.
// Production firmware blocks com.tesla.CarAssistNavigationV2.navStartFSD with
// "Start FSD from park is only available in development builds".
func executeStartFSDWithIO(ctx context.Context, io startFSDIO) (string, error) {
	apState, _ := io.getDV(ctx, "DAS_autopilotState")
	if isFSDActiveState(apState) {
		return "FSD 已在运行中", nil
	}

	btnState, err := io.getDV(ctx, "GUI_startFsdButtonState")
	if err != nil {
		return "", fmt.Errorf("无法读取 FSD 启动按钮状态: %w", err)
	}
	reason, _ := io.getDV(ctx, "GUI_startFsdButtonUnavailableReason")
	log.Printf("[TOOL] start_fsd precheck: ap=%q btn=%q reason=%q", apState, btnState, reason)

	if !strings.EqualFold(btnState, "Available") {
		return "", fmt.Errorf("无法启动 FSD：%s", describeStartFSDUnavailableReason(reason, btnState))
	}

	if err := io.setDV(ctx, "GUI_startFsdButtonPressed", "true"); err != nil {
		return "", fmt.Errorf("触发 FSD 启动按键失败: %w", err)
	}
	resetDone := false
	resetButton := func() {
		if resetDone {
			return
		}
		resetDone = true
		rctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		if rerr := io.setDV(rctx, "GUI_startFsdButtonPressed", "false"); rerr != nil {
			log.Printf("[TOOL] start_fsd reset GUI_startFsdButtonPressed=false err=%v", rerr)
		}
	}
	defer resetButton()

	// Poll up to ~1.2s (UI click typically engages ActiveFsd within ~70-200ms).
	// Reset button after engagement or after ~1.0s to match StartFsdController's 1000ms timer.
	engaged := false
	for i := 0; i < 8; i++ {
		if err := io.sleep(ctx, 150*time.Millisecond); err != nil {
			return "", err
		}
		curAP, _ := io.getDV(ctx, "DAS_autopilotState")
		if isFSDActiveState(curAP) {
			engaged = true
			apState = curAP
			break
		}
		if i == 6 {
			resetButton()
		}
	}
	resetButton()

	if engaged {
		log.Printf("[TOOL] start_fsd confirmed: DAS_autopilotState=%q", apState)
		return "已启动 FSD", nil
	}

	finalAP, _ := io.getDV(ctx, "DAS_autopilotState")
	finalBtn, _ := io.getDV(ctx, "GUI_startFsdButtonState")
	finalReason, _ := io.getDV(ctx, "GUI_startFsdButtonUnavailableReason")
	log.Printf("[TOOL] start_fsd not engaged after pulse: ap=%q btn=%q reason=%q", finalAP, finalBtn, finalReason)
	if isFSDActiveState(finalAP) {
		return "已启动 FSD", nil
	}
	if finalReason != "" && finalReason != "ReasonNone" && finalReason != "<invalid>" {
		return "", fmt.Errorf("已触发启动 FSD，但车辆未进入 FSD：%s", describeStartFSDUnavailableReason(finalReason, finalBtn))
	}
	return "", fmt.Errorf("已触发启动 FSD，但车辆尚未进入 FSD 状态（当前自动驾驶状态：%s）", finalAP)
}

func (s *sessionBridge) executeStartFSD() (string, error) {
	return executeStartFSDWithIO(s.ctx, defaultStartFSDIO())
}
