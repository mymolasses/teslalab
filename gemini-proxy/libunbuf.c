//go:build ignore

#include <stddef.h>

extern void *dlsym(void *handle, const char *symbol);
#define RTLD_NEXT ((void *)-1L)

typedef size_t (*fwrite_fn)(const void *, size_t, size_t, void *);
typedef int (*fflush_fn)(void *);

__attribute__((visibility("default")))
size_t fwrite(const void *ptr, size_t size, size_t nmemb, void *stream) {
    fwrite_fn rf = (fwrite_fn)dlsym(RTLD_NEXT, "fwrite");
    fflush_fn fl = (fflush_fn)dlsym(RTLD_NEXT, "fflush");
    if (!rf) return 0;
    size_t n = rf(ptr, size, nmemb, stream);
    if (n > 0 && fl) {
        fl(stream);
    }
    return n;
}
