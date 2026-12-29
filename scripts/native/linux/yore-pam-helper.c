// `yore-pam-helper`: checks the password of the user who runs it, for the
// lock screen. Not setuid: PAM's own `unix_chkpwd` is what may read the
// password, and only for the user who asks.
//
// `yore-pam-helper check` is for a question by the way, from a window of the
// user's own: a wrong answer there is no failed login, and a right one unlocks
// nothing (/etc/pam.d/yore-check).
//
// It speaks as polkit's agent helper does, a line at a time: each question
// goes out as `PAM_PROMPT_ECHO_OFF <text>` and is answered by a line on
// standard input; it ends with `SUCCESS` or `FAILURE`. Once it has said that
// the password was right it opens a session and closes it, for the modules
// that hand the password on (the keyring's). What they do changes nothing.
#include <pwd.h>
#include <security/pam_appl.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <unistd.h>

static void say(const char *kind, const char *text) {
  fputs(kind, stdout);
  fputc(' ', stdout);
  // A line is a line: what PAM breaks in two goes out as one.
  for (; *text; text++) fputc(*text == '\n' ? ' ' : *text, stdout);
  fputc('\n', stdout);
  fflush(stdout);
}

static bool answered;

static int converse(int count, const struct pam_message **asked, struct pam_response **answers,
                    void *data) {
  (void)data;
  if (answered || count <= 0 || count > PAM_MAX_NUM_MSG) return PAM_CONV_ERR;
  struct pam_response *given = calloc((size_t)count, sizeof *given);
  if (!given) return PAM_BUF_ERR;
  for (int i = 0; i < count; i++) {
    const char *text = asked[i]->msg ? asked[i]->msg : "";
    char line[PAM_MAX_RESP_SIZE];
    switch (asked[i]->msg_style) {
      case PAM_PROMPT_ECHO_OFF: say("PAM_PROMPT_ECHO_OFF", text); break;
      case PAM_PROMPT_ECHO_ON: say("PAM_PROMPT_ECHO_ON", text); break;
      case PAM_ERROR_MSG: say("PAM_ERROR_MSG", text); continue;
      case PAM_TEXT_INFO: say("PAM_TEXT_INFO", text); continue;
      default: goto failed;
    }
    // The rest of one that is too long would answer the next question.
    if (!fgets(line, sizeof line, stdin) || !strchr(line, '\n')) {
      explicit_bzero(line, sizeof line);
      goto failed;
    }
    line[strcspn(line, "\n")] = 0;
    given[i].resp = strdup(line);
    explicit_bzero(line, sizeof line);
    if (!given[i].resp) goto failed;
  }
  *answers = given;
  return PAM_SUCCESS;
failed:
  for (int i = 0; i < count; i++)
    if (given[i].resp) {
      explicit_bzero(given[i].resp, strlen(given[i].resp));
      free(given[i].resp);
    }
  free(given);
  return PAM_CONV_ERR;
}

int main(int argc, char **argv) {
  bool check = argc == 2 && !strcmp(argv[1], "check");
  if (argc != 1 && !check) return 2;
  // The password is in this memory for a moment.
  setrlimit(RLIMIT_CORE, &(struct rlimit){0, 0});
  prctl(PR_SET_DUMPABLE, 0);
  prctl(PR_SET_PDEATHSIG, 9);
  setvbuf(stdin, NULL, _IONBF, 0);
  struct passwd *user = getpwuid(getuid());
  if (!user) return 2;
  struct pam_conv conversation = {converse, NULL};
  pam_handle_t *pam = NULL;
  int result = pam_start(check ? "yore-check" : "yore", user->pw_name, &conversation, &pam);
  if (result == PAM_SUCCESS) result = pam_authenticate(pam, 0);
  if (result == PAM_SUCCESS) {
    // An account that is over or shut out stays out. An expired password still
    // unlocks: there is no way to change it here.
    int account = pam_acct_mgmt(pam, 0);
    if (account == PAM_ACCT_EXPIRED || account == PAM_PERM_DENIED) result = account;
  }
  if (result == PAM_SUCCESS && !check) pam_setcred(pam, PAM_REFRESH_CRED);
  answered = true;
  puts(result == PAM_SUCCESS ? "SUCCESS" : "FAILURE");
  fflush(stdout);
  if (result == PAM_SUCCESS && !check && pam_open_session(pam, PAM_SILENT) == PAM_SUCCESS)
    pam_close_session(pam, PAM_SILENT);
  if (pam) pam_end(pam, result);
  return result == PAM_SUCCESS ? 0 : 1;
}
