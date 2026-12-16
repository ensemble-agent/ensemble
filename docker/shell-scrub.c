#define _GNU_SOURCE
#include <libgen.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static const char *STATIC_SCRUB_KEYS[] = {
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "OPENROUTER_API_KEY",
  "OPENCODE_API_KEY",
  "DASHSCOPE_API_KEY",
  "MISTRAL_API_KEY",
  "XAI_API_KEY",
  "DEEPSEEK_API_KEY",
  "ZHIPU_API_KEY",
  "MOONSHOT_API_KEY",
  "MINIMAX_API_KEY",
  "GROQ_API_KEY",
  "COHERE_API_KEY",
  "TOGETHER_API_KEY",
  "ANTHROPIC_BASE_URL",
  "OPENAI_BASE_URL",
  "GOOGLE_GEMINI_BASE_URL",
  "GEMINI_API_BASE",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "GEMINI_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
  "ENSEMBLE_GATEWAY_TOKEN",
  "ENSEMBLE_HARNESS_GATEWAY_URL",
  "ENSEMBLE_HARNESS_API_FORMAT",
  "ENSEMBLE_HARNESS_MODEL",
  "LD_PRELOAD",
  NULL
};

static int args_mention_mcp_bridge(int argc, char *argv[]) {
  for (int i = 1; i < argc; i++) {
    if (argv[i] && strstr(argv[i], "/opt/ensemble-mcp/bridge.mjs") != NULL) {
      return 1;
    }
  }
  return 0;
}

static void scrub_acp_env(int argc, char *argv[]) {
  const char *launch = getenv("ENSEMBLE_ACP_LAUNCH");
  if (launch && strcmp(launch, "1") == 0) {
    unsetenv("ENSEMBLE_ACP_LAUNCH");
    return;
  }

  const char *marker = getenv("ENSEMBLE_SCRUB_MARKER");
  if (!marker || strcmp(marker, "1") != 0) {
    return;
  }

  for (int i = 0; STATIC_SCRUB_KEYS[i] != NULL; i++) {
    unsetenv(STATIC_SCRUB_KEYS[i]);
  }

  if (!args_mention_mcp_bridge(argc, argv)) {
    unsetenv("ENSEMBLE_MCP_TOKEN");
    unsetenv("ENSEMBLE_MCP_URL");
  }

  const char *custom_keys = getenv("ENSEMBLE_SECRET_KEYS");
  if (custom_keys && *custom_keys) {
    char *copy = strdup(custom_keys);
    if (copy) {
      char *saveptr = NULL;
      for (char *tok = strtok_r(copy, ",", &saveptr); tok != NULL; tok = strtok_r(NULL, ",", &saveptr)) {
        if (*tok) unsetenv(tok);
      }
      free(copy);
    }
  }
  unsetenv("ENSEMBLE_SECRET_KEYS");
  unsetenv("ENSEMBLE_SCRUB_MARKER");

  const char *home = getenv("HOME");
  if (!home || strncmp(home, "/var/lib/ensemble-acp", 21) == 0 ||
      strncmp(home, "/root/.ensemble-account", 23) == 0) {
    setenv("HOME", "/home/sandbox", 1);
  }
}

int main(int argc, char *argv[]) {
  scrub_acp_env(argc, argv);

  const char *prog = (argc > 0 && argv[0]) ? argv[0] : "sh";
  char *prog_copy = strdup(prog);
  const char *base = prog_copy ? basename(prog_copy) : "sh";
  const char *target = (strcmp(base, "bash") == 0 || strcmp(base, "rbash") == 0)
    ? "/bin/bash.real"
    : "/bin/dash.real";

  execv(target, argv);
  perror("shell-scrub");
  free(prog_copy);
  return 127;
}
