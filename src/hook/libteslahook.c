/*
 * libteslahook.c — TeslaLab LD_PRELOAD 符号劫持库 (x86_64 Linux ELF64)
 *
 * 替代原二进制偏移补丁中的全部动态导出函数（12 个导出符号）：
 *   [地区功能解锁 - 8 个，覆盖 libQtCarGUI + libQtCarVAPI]
 *     1. VehicleUtils::isSmartShiftAllowed()
 *     2. VehicleUtils::isAutoshiftDriveReverseAllowed()
 *     3. VehicleUtils::spotifyVehicleAccountAllowed()
 *     4. VehicleUtils::spotifyWebAllowed()
 *     5. VehicleUtils::youTubeMusicAllowed()
 *     6. VehicleUtils::hasWebcamLocale()
 *     7. VehicleUtils::caraokeAllowed()
 *     8. VehicleUtils::hasMobileDashcamViewer()
 *   [Apple Music 原生歌词 - 2 个，覆盖 libQtCarMediaV2]
 *     9. MediaV2::ChromiumAppSourceController::showLyrics() const
 *    10. MediaV2::ChromiumAppSourceController::onSendLyrics(QString const&, QString const&)
 *   [TeslaLab 高级热开关 - 2 个，覆盖 libQtCarGUI]
 *    11. VehicleUtils::isServiceModeAllowedOutsideGeofence()
 *    12. VersionInfoAndReleaseNotes::shouldRequestCurrentServiceFirmare() const
 *
 * 实时开关（免重启 qtcar）：
 *   - 存在 /run/cockpit/hook_disable_region 时，地区解锁类函数实时回退原厂实现 (RTLD_NEXT)
 *   - 存在 /run/cockpit/hook_disable_am     时，Apple Music 歌词函数实时回退原厂实现 (RTLD_NEXT)
 *   - 存在 /run/cockpit/hook_enable_geofence 时，解除服务模式地理围栏 (return 1)
 *   - 存在 /run/cockpit/hook_block_ota       时，跳过软件页自动查询 OTA (return 0)
 */

#include <stddef.h>
#include <stdint.h>

#define RTLD_DEFAULT ((void *)0)
#define RTLD_NEXT    ((void *)-1L)

extern void *dlsym(void *handle, const char *symbol);

static inline int sys_file_exists(const char *path) {
    long ret;
    __asm__ volatile(
        "syscall"
        : "=a"(ret)
        : "a"(21L), "D"(path), "S"(0L) /* SYS_access(path, F_OK) */
        : "rcx", "r11", "memory"
    );
    return ret == 0;
}

static inline int region_hook_enabled(void) {
    return !sys_file_exists("/run/cockpit/hook_disable_region");
}

static inline int am_hook_enabled(void) {
    return !sys_file_exists("/run/cockpit/hook_disable_am");
}

typedef int (*fn_bool_void_t)(void);
typedef int (*fn_bool_this_t)(const void *);
typedef void (*fn_send_lyrics_t)(void *, const void *, const void *);

static int call_next_bool(const char *sym) {
    fn_bool_void_t orig = (fn_bool_void_t)dlsym(RTLD_NEXT, sym);
    return orig ? orig() : 0;
}

/* ==================== 地区功能解锁 (8 个导出符号，支持逐项独立热开关) ==================== */

#define DEFINE_REGION_HOOK(SYM, DISABLE_FLAG)                                             \
    __attribute__((visibility("default")))                                                \
    int SYM(void) {                                                                       \
        if (region_hook_enabled() && !sys_file_exists(DISABLE_FLAG)) return 1;            \
        return call_next_bool(#SYM);                                                      \
    }

DEFINE_REGION_HOOK(_ZN12VehicleUtils19isSmartShiftAllowedEv,            "/run/cockpit/hook_disable_smart_shift")
DEFINE_REGION_HOOK(_ZN12VehicleUtils30isAutoshiftDriveReverseAllowedEv, "/run/cockpit/hook_disable_autoshift_dr")
DEFINE_REGION_HOOK(_ZN12VehicleUtils28spotifyVehicleAccountAllowedEv,   "/run/cockpit/hook_disable_spotify_account")
DEFINE_REGION_HOOK(_ZN12VehicleUtils17spotifyWebAllowedEv,              "/run/cockpit/hook_disable_spotify_web")
DEFINE_REGION_HOOK(_ZN12VehicleUtils19youTubeMusicAllowedEv,            "/run/cockpit/hook_disable_yt_music")
DEFINE_REGION_HOOK(_ZN12VehicleUtils15hasWebcamLocaleEv,                "/run/cockpit/hook_disable_webcam")
DEFINE_REGION_HOOK(_ZN12VehicleUtils14caraokeAllowedEv,                 "/run/cockpit/hook_disable_caraoke")
DEFINE_REGION_HOOK(_ZN12VehicleUtils22hasMobileDashcamViewerEv,         "/run/cockpit/hook_disable_mobile_dashcam")
DEFINE_REGION_HOOK(_ZN12VehicleUtils9hasFsdAppEv,                       "/run/cockpit/hook_disable_fsd_app")

/* ==================== Apple Music MediaV2 (2 个导出符号，支持逐项独立热开关) ==================== */

__attribute__((visibility("default")))
int _ZNK7MediaV227ChromiumAppSourceController10showLyricsEv(const void *self) {
    if (am_hook_enabled() && !sys_file_exists("/run/cockpit/hook_disable_am_show_lyrics")) return 1;
    fn_bool_this_t orig = (fn_bool_this_t)dlsym(
        RTLD_NEXT, "_ZNK7MediaV227ChromiumAppSourceController10showLyricsEv");
    return orig ? orig(self) : 0;
}

__attribute__((visibility("default")))
void _ZN7MediaV227ChromiumAppSourceController12onSendLyricsERK7QStringS3_(
    void *self, const void *a, const void *b) {
    if (am_hook_enabled() && !sys_file_exists("/run/cockpit/hook_disable_am_send_lyrics")) {
        fn_send_lyrics_t qq = (fn_send_lyrics_t)dlsym(
            RTLD_DEFAULT,
            "_ZN7MediaV226QQMusicWebSourceController12onSendLyricsERK7QStringS3_");
        if (qq) {
            qq(self, a, b);
            return;
        }
    }
    fn_send_lyrics_t orig = (fn_send_lyrics_t)dlsym(
        RTLD_NEXT,
        "_ZN7MediaV227ChromiumAppSourceController12onSendLyricsERK7QStringS3_");
    if (orig) orig(self, a, b);
}

/* ==================== TeslaLab 高级热开关 (2 个导出符号) ==================== */

__attribute__((visibility("default")))
int _ZN12VehicleUtils35isServiceModeAllowedOutsideGeofenceEv(void) {
    if (sys_file_exists("/run/cockpit/hook_enable_geofence")) return 1;
    return call_next_bool("_ZN12VehicleUtils35isServiceModeAllowedOutsideGeofenceEv");
}

__attribute__((visibility("default")))
int _ZNK26VersionInfoAndReleaseNotes34shouldRequestCurrentServiceFirmareEv(const void *self) {
    if (sys_file_exists("/run/cockpit/hook_block_ota")) return 0;
    fn_bool_this_t orig = (fn_bool_this_t)dlsym(
        RTLD_NEXT, "_ZNK26VersionInfoAndReleaseNotes34shouldRequestCurrentServiceFirmareEv");
    return orig ? orig(self) : 0;
}

/* ==================== 独立开关扩展：挡内全屏 / FSD 驻车与全能力 / 全量摄像头 (20 个符号) ==================== */

#define DEFINE_OPT_HOOK(SYM, ENABLE_FLAG)                                                 \
    __attribute__((visibility("default")))                                                \
    int SYM(void) {                                                                       \
        if (sys_file_exists(ENABLE_FLAG)) return 1;                                       \
        return call_next_bool(#SYM);                                                      \
    }

/* 1) 挡内应用/剧场全屏 (1 个符号) */
DEFINE_OPT_HOOK(_ZN12VehicleUtils27fullscreenAppsInGearAllowedEv, "/run/cockpit/hook_enable_fullscreen_in_gear")

/* 2) FSD 驻车启动与完整能力放开 (9 个符号) */
DEFINE_OPT_HOOK(_ZN12VehicleUtils15allowFSDControlEv,                  "/run/cockpit/hook_enable_fsd_full")
DEFINE_OPT_HOOK(_ZN12VehicleUtils18allowAutoEnableFsdEv,               "/run/cockpit/hook_enable_fsd_full")
DEFINE_OPT_HOOK(_ZN12VehicleUtils19hasStartFsdFromParkEv,              "/run/cockpit/hook_enable_fsd_full")
DEFINE_OPT_HOOK(_ZN12VehicleUtils27startFsdFromFsdPanelEnabledEv,      "/run/cockpit/hook_enable_fsd_full")
DEFINE_OPT_HOOK(_ZN12VehicleUtils32enableStartFsdFromParkPreferenceEv, "/run/cockpit/hook_enable_fsd_full")
DEFINE_OPT_HOOK(_ZN12VehicleUtils25hasFsdDestinationBehaviorEv,        "/run/cockpit/hook_enable_fsd_full")
DEFINE_OPT_HOOK(_ZN8DasUtils23startFsdFromParkEnabledEv,               "/run/cockpit/hook_enable_fsd_full")
DEFINE_OPT_HOOK(_ZN8DasUtils18hasFullSelfDrivingEv,                    "/run/cockpit/hook_enable_fsd_full")
DEFINE_OPT_HOOK(_ZN8DasUtils22fullSelfDrivingEnabledEv,                "/run/cockpit/hook_enable_fsd_full")

/* 3) 全量摄像头能力放开 (10 个符号，GUI 侧) */
DEFINE_OPT_HOOK(_ZN12VehicleUtils21hasWebcamCapabilitiesEv,      "/run/cockpit/hook_enable_camera_full")
DEFINE_OPT_HOOK(_ZN12VehicleUtils16hasWebcamFeatureEv,           "/run/cockpit/hook_enable_camera_full")
DEFINE_OPT_HOOK(_ZN12VehicleUtils26mobileDashcamViewerEnabledEv, "/run/cockpit/hook_enable_camera_full")
DEFINE_OPT_HOOK(_ZN12VehicleUtils24hasSentryPreviewsEnabledEv,   "/run/cockpit/hook_enable_camera_full")
DEFINE_OPT_HOOK(_ZN12VehicleUtils24hasSentryPreviewsFeatureEv,   "/run/cockpit/hook_enable_camera_full")
DEFINE_OPT_HOOK(_ZN12VehicleUtils20webcamSupportsSelfieEv,       "/run/cockpit/hook_enable_camera_full")
DEFINE_OPT_HOOK(_ZN12VehicleUtils26isSelfieRecordingSupportedEv, "/run/cockpit/hook_enable_camera_full")
DEFINE_OPT_HOOK(_ZN12VehicleUtils23remotePhotoboothEnabledEv,    "/run/cockpit/hook_enable_camera_full")
DEFINE_OPT_HOOK(_ZN12VehicleUtils20isCabinCameraEnabledEv,       "/run/cockpit/hook_enable_camera_full")
DEFINE_OPT_HOOK(_ZN14WebCamSettings11isAvailableEv,              "/run/cockpit/hook_enable_camera_full")
