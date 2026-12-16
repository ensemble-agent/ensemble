#define _GNU_SOURCE
#include <sys/prctl.h>
#include <unistd.h>

__attribute__((constructor))
static void ensemble_disable_dumpable(void) {
  if (geteuid() == 10001) {
    prctl(PR_SET_DUMPABLE, 0, 0, 0, 0);
  }
}
