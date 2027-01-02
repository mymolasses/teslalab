//go:build ignore

#include <stddef.h>
#include <stdint.h>

extern void *dlsym(void *handle, const char *symbol);
#define RTLD_NEXT ((void *)-1L)

typedef long (*snd_pcm_readi_fn)(void *pcm, void *buffer, unsigned long size);

#define RING_MAGIC   0x574B5450U /* "WKTP" */
#define RING_VERSION 1U
#define RING_BYTES   65536U      /* 2s @ 16kHz mono S16_LE, power of 2 */
#define RING_MASK    (RING_BYTES - 1U)
#define HDR_SIZE     128U
#define SHM_SIZE     (HDR_SIZE + RING_BYTES)

struct waketap_shm {
    uint32_t magic;
    uint32_t version;
    uint32_t sample_rate;
    uint32_t ring_bytes;
    uint64_t write_pos;
    uint32_t ch_select;
    uint32_t total_reads;
    uint32_t ch_peak[16];
    uint32_t last_size;
    uint32_t pad[7];
    uint8_t  data[RING_BYTES];
};

static inline long sys3(long n, long a1, long a2, long a3) {
    long ret;
    __asm__ volatile("syscall"
                     : "=a"(ret)
                     : "a"(n), "D"(a1), "S"(a2), "d"(a3)
                     : "rcx", "r11", "memory");
    return ret;
}

static inline long sys4(long n, long a1, long a2, long a3, long a4) {
    long ret;
    register long r10 __asm__("r10") = a4;
    __asm__ volatile("syscall"
                     : "=a"(ret)
                     : "a"(n), "D"(a1), "S"(a2), "d"(a3), "r"(r10)
                     : "rcx", "r11", "memory");
    return ret;
}

static inline long sys6(long n, long a1, long a2, long a3, long a4, long a5, long a6) {
    long ret;
    register long r10 __asm__("r10") = a4;
    register long r8  __asm__("r8")  = a5;
    register long r9  __asm__("r9")  = a6;
    __asm__ volatile("syscall"
                     : "=a"(ret)
                     : "a"(n), "D"(a1), "S"(a2), "d"(a3), "r"(r10), "r"(r8), "r"(r9)
                     : "rcx", "r11", "memory");
    return ret;
}

/* Linux x86_64 syscall numbers */
#define SYS_close     3
#define SYS_mmap      9
#define SYS_ftruncate 77
#define SYS_fchmod    91
#define SYS_openat    257

#define AT_FDCWD      (-100)
#define O_RDWR        2
#define O_CREAT       0100
#define O_CLOEXEC     02000000
#define PROT_READ     1
#define PROT_WRITE    2
#define MAP_SHARED    1

static struct waketap_shm *g_shm = (struct waketap_shm *)0;
static int g_init_done = 0;
static uint32_t g_decim = 0;
static snd_pcm_readi_fn g_real_readi = (snd_pcm_readi_fn)0;

static void waketap_init(void) {
    if (g_init_done) return;
    g_init_done = 1;
    static const char path[] = "/tmp/wake-word/waketap.ring";
    long fd = sys4(SYS_openat, AT_FDCWD, (long)path, O_RDWR | O_CREAT | O_CLOEXEC, 0666);
    if (fd < 0) return;
    (void)sys3(SYS_fchmod, fd, 0666, 0);
    if (sys3(SYS_ftruncate, fd, (long)SHM_SIZE, 0) < 0) {
        (void)sys3(SYS_close, fd, 0, 0);
        return;
    }
    long p = sys6(SYS_mmap, 0, (long)SHM_SIZE, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    (void)sys3(SYS_close, fd, 0, 0);
    if (p < 0 && p > -4096) return;
    struct waketap_shm *s = (struct waketap_shm *)p;
    s->version = RING_VERSION;
    s->sample_rate = 16000U;
    s->ring_bytes = RING_BYTES;
    s->ch_select = 0xFFU; /* 0xFF = average of 4 physical mics ch[0..3]; 0..7 = single channel */
    s->total_reads = 0U;
    s->last_size = 0U;
    for (int i = 0; i < 16; i++) s->ch_peak[i] = 0U;
    __atomic_store_n(&s->write_pos, 0ULL, __ATOMIC_RELAXED);
    __atomic_store_n(&s->magic, RING_MAGIC, __ATOMIC_RELEASE);
    g_shm = s;
}

__attribute__((visibility("default")))
long snd_pcm_readi(void *pcm, void *buffer, unsigned long size) {
    if (!g_real_readi) {
        g_real_readi = (snd_pcm_readi_fn)dlsym(RTLD_NEXT, "snd_pcm_readi");
        if (!g_real_readi) return -1;
    }
    long n = g_real_readi(pcm, buffer, size);
    if (n <= 0 || !buffer) return n;

    if (!g_init_done) waketap_init();
    struct waketap_shm *s = g_shm;
    if (!s) return n;

    /* wake-word opens app_in_diagnostic as 48kHz, 16ch, S32_LE (64 bytes/frame, 768 frames = 49152 bytes) */
    const int32_t *in32 = (const int32_t *)buffer;
    uint32_t ch = __atomic_load_n(&s->ch_select, __ATOMIC_RELAXED) & 15U;
    uint64_t wp = __atomic_load_n(&s->write_pos, __ATOMIC_RELAXED);
    uint32_t decim = g_decim;
    uint32_t peaks[16];
    for (int c = 0; c < 16; c++) peaks[c] = 0U;

    for (long i = 0; i < n; i++) {
        const int32_t *frame = in32 + (i * 16L);
        if ((i & 7L) == 0) {
            for (int c = 0; c < 16; c++) {
                int32_t v = frame[c];
                uint32_t av = (v < 0) ? (uint32_t)(-(int64_t)v) : (uint32_t)v;
                if (av > peaks[c]) peaks[c] = av;
            }
        }
        if (decim == 0) {
            int32_t s32;
            if (ch == 0xFFU) {
                int64_t sum = (int64_t)(frame[0] >> 16) + (int64_t)(frame[1] >> 16)
                            + (int64_t)(frame[2] >> 16) + (int64_t)(frame[3] >> 16);
                s32 = (int32_t)(sum >> 2);
            } else {
                s32 = frame[ch & 15U] >> 16;
            }
            if (s32 > 32767) s32 = 32767;
            if (s32 < -32768) s32 = -32768;
            int16_t s16 = (int16_t)s32;
            uint32_t idx = (uint32_t)(wp & RING_MASK);
            s->data[idx] = (uint8_t)(s16 & 0xFF);
            s->data[(idx + 1U) & RING_MASK] = (uint8_t)((s16 >> 8) & 0xFF);
            wp += 2ULL;
        }
        decim++;
        if (decim >= 3U) decim = 0U;
    }
    g_decim = decim;
    for (int c = 0; c < 16; c++) {
        if (peaks[c] > 0) {
            uint32_t prev = s->ch_peak[c];
            s->ch_peak[c] = (peaks[c] > prev) ? peaks[c] : (prev - (prev >> 5));
        }
    }
    s->last_size = (uint32_t)n;
    s->total_reads++;
    __atomic_store_n(&s->write_pos, wp, __ATOMIC_RELEASE);
    return n;
}
