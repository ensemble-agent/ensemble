#define _GNU_SOURCE
#include <stdio.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
  if (argc < 2) {
    fprintf(stderr, "Usage: acp-exec <cmd> [args...]\n");
    return 1;
  }
  prctl(PR_SET_DUMPABLE, 0, 0, 0, 0);
  umask(0002);
  execvp(argv[1], &argv[1]);
  perror("acp-exec");
  return 127;
}
