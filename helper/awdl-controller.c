// awdl-controller: keeps the macOS awdl0 interface down while "blocked".
//
// macOS re-raises awdl0 within a second of `ifconfig awdl0 down`, so a one-shot
// command cannot hold it. This daemon reacts to kernel RTM_IFINFO messages and
// clears IFF_UP again, which lands before the Wi-Fi card finishes its channel
// scan. The event loop follows jamestut/awdlkiller.

#include <sys/types.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/un.h>
#include <net/if.h>
#include <net/route.h>
#include <err.h>
#include <errno.h>
#include <fcntl.h>
#include <grp.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#define HELPER_VERSION 1

#define TARGET_INTERFACE "awdl0"
#define SOCKET_PATH "/var/run/awdl-controller.sock"
#define STATE_DIRECTORY "/var/db/awdl-controller"
#define STATE_PATH STATE_DIRECTORY "/state"
#define CONTROL_GROUP "admin"

// A deadline can drift past its poll timeout across sleep or a clock change, so
// re-check at least this often while one is armed.
#define DEADLINE_POLL_CAP_SECONDS 60

#define REQUEST_LIMIT 128
#define REPLY_LIMIT 512

typedef enum { MODE_ALLOWED, MODE_BLOCKED } Mode;

typedef enum { BOOT_REMEMBER, BOOT_BLOCKED, BOOT_ALLOWED } BootPolicy;

typedef struct {
  Mode mode;
  time_t until; // 0 means no deadline.
  BootPolicy boot;
  unsigned long interventions;
} State;

static State state = {MODE_ALLOWED, 0, BOOT_REMEMBER, 0};
static int route_socket = -1;
static int control_socket = -1;
static int ioctl_socket = -1;
static unsigned int interface_index = 0;
static volatile sig_atomic_t stop_requested = 0;

static const char *mode_name(Mode mode) { return mode == MODE_BLOCKED ? "blocked" : "allowed"; }

static const char *boot_name(BootPolicy boot) {
  switch (boot) {
    case BOOT_BLOCKED:
      return "blocked";
    case BOOT_ALLOWED:
      return "allowed";
    default:
      return "remember";
  }
}

static bool parse_mode(const char *text, Mode *out) {
  if (strcmp(text, "blocked") == 0) {
    *out = MODE_BLOCKED;
    return true;
  }
  if (strcmp(text, "allowed") == 0) {
    *out = MODE_ALLOWED;
    return true;
  }
  return false;
}

static bool parse_boot(const char *text, BootPolicy *out) {
  if (strcmp(text, "remember") == 0) {
    *out = BOOT_REMEMBER;
    return true;
  }
  if (strcmp(text, "blocked") == 0) {
    *out = BOOT_BLOCKED;
    return true;
  }
  if (strcmp(text, "allowed") == 0) {
    *out = BOOT_ALLOWED;
    return true;
  }
  return false;
}

static void handle_signal(int signal_number) {
  (void)signal_number;
  stop_requested = 1;
}

// BSD signal() implies SA_RESTART, which would silently restart poll() and hide
// the stop request until launchd escalated to SIGKILL. Install without it so
// poll() returns EINTR and the loop can exit and unlink the socket.
//
// A signal mask survives exec, so a parent that blocked SIGTERM would leave the
// handler installed but never running. Unblock what we handle instead of
// trusting the launching environment.
static void install_signal_handler(int signal_number) {
  struct sigaction action;
  memset(&action, 0, sizeof(action));
  action.sa_handler = handle_signal;
  sigemptyset(&action.sa_mask);
  action.sa_flags = 0;

  if (sigaction(signal_number, &action, NULL) < 0) {
    err(1, "cannot install handler for signal %d", signal_number);
  }

  sigset_t unblocked;
  sigemptyset(&unblocked);
  sigaddset(&unblocked, signal_number);
  if (sigprocmask(SIG_UNBLOCK, &unblocked, NULL) < 0) {
    err(1, "cannot unblock signal %d", signal_number);
  }
}

// --- state file ------------------------------------------------------------

static void load_state(void) {
  FILE *file = fopen(STATE_PATH, "r");
  if (!file) {
    return;
  }

  char line[128];
  while (fgets(line, sizeof(line), file)) {
    line[strcspn(line, "\n")] = '\0';
    char *separator = strchr(line, '=');
    if (!separator) {
      continue;
    }
    *separator = '\0';
    const char *key = line;
    const char *value = separator + 1;

    if (strcmp(key, "mode") == 0) {
      parse_mode(value, &state.mode);
    } else if (strcmp(key, "until") == 0) {
      state.until = (time_t)strtoll(value, NULL, 10);
    } else if (strcmp(key, "boot") == 0) {
      parse_boot(value, &state.boot);
    }
  }
  fclose(file);
}

static void save_state(void) {
  char temporary_path[] = STATE_PATH ".XXXXXX";
  int descriptor = mkstemp(temporary_path);
  if (descriptor < 0) {
    warn("cannot create temporary state file");
    return;
  }

  FILE *file = fdopen(descriptor, "w");
  if (!file) {
    warn("cannot open temporary state file");
    close(descriptor);
    unlink(temporary_path);
    return;
  }

  fprintf(file, "mode=%s\n", mode_name(state.mode));
  fprintf(file, "until=%lld\n", (long long)state.until);
  fprintf(file, "boot=%s\n", boot_name(state.boot));

  if (fclose(file) != 0 || chmod(temporary_path, 0644) != 0 || rename(temporary_path, STATE_PATH) != 0) {
    warn("cannot write state file");
    unlink(temporary_path);
  }
}

// --- interface -------------------------------------------------------------

static bool resolve_interface(void) {
  if (interface_index != 0) {
    return true;
  }
  // Wi-Fi may be off at boot, so awdl0 can appear later. The kernel sends a
  // route message when it does, which brings us back here.
  interface_index = if_nametoindex(TARGET_INTERFACE);
  return interface_index != 0;
}

static bool read_interface_flags(int *flags) {
  if (!resolve_interface()) {
    return false;
  }

  struct ifreq request;
  memset(&request, 0, sizeof(request));
  strlcpy(request.ifr_name, TARGET_INTERFACE, IFNAMSIZ);

  if (ioctl(ioctl_socket, SIOCGIFFLAGS, &request) < 0) {
    if (errno == ENXIO || errno == ENODEV) {
      interface_index = 0;
    }
    return false;
  }

  // ifr_flags is a signed short; mask before widening so bit 15 stays clear.
  *flags = request.ifr_flags & 0xffff;
  return true;
}

static bool write_interface_flags(int flags) {
  struct ifreq request;
  memset(&request, 0, sizeof(request));
  strlcpy(request.ifr_name, TARGET_INTERFACE, IFNAMSIZ);
  request.ifr_flags = (short)(flags & 0xffff);

  if (ioctl(ioctl_socket, SIOCSIFFLAGS, &request) < 0) {
    warn("cannot set flags on %s", TARGET_INTERFACE);
    return false;
  }
  return true;
}

static bool interface_is_up(void) {
  int flags = 0;
  return read_interface_flags(&flags) && (flags & IFF_UP);
}

// Returns true when the interface was up and is now down.
static bool bring_interface_down(void) {
  int flags = 0;
  if (!read_interface_flags(&flags) || !(flags & IFF_UP)) {
    return false;
  }
  return write_interface_flags(flags & ~IFF_UP);
}

static void bring_interface_up(void) {
  int flags = 0;
  if (!read_interface_flags(&flags) || (flags & IFF_UP)) {
    return;
  }
  write_interface_flags(flags | IFF_UP);
}

static void apply_mode(void) {
  if (state.mode == MODE_BLOCKED) {
    bring_interface_down();
  } else {
    bring_interface_up();
  }
}

// --- sockets ---------------------------------------------------------------

static void open_route_socket(void) {
  route_socket = socket(AF_ROUTE, SOCK_RAW, 0);
  if (route_socket < 0) {
    err(1, "cannot create AF_ROUTE socket");
  }
  if (fcntl(route_socket, F_SETFL, O_NONBLOCK) < 0) {
    err(1, "cannot set O_NONBLOCK on AF_ROUTE socket");
  }
}

static void open_control_socket(void) {
  control_socket = socket(AF_UNIX, SOCK_STREAM, 0);
  if (control_socket < 0) {
    err(1, "cannot create control socket");
  }

  // A crash leaves the socket file behind and bind would fail on it.
  unlink(SOCKET_PATH);

  struct sockaddr_un address;
  memset(&address, 0, sizeof(address));
  address.sun_family = AF_UNIX;
  strlcpy(address.sun_path, SOCKET_PATH, sizeof(address.sun_path));

  if (bind(control_socket, (struct sockaddr *)&address, sizeof(address)) < 0) {
    err(1, "cannot bind %s", SOCKET_PATH);
  }
  if (listen(control_socket, 8) < 0) {
    err(1, "cannot listen on %s", SOCKET_PATH);
  }

  struct group *control_group = getgrnam(CONTROL_GROUP);
  if (!control_group) {
    errx(1, "cannot find group %s", CONTROL_GROUP);
  }
  if (chown(SOCKET_PATH, 0, control_group->gr_gid) < 0) {
    err(1, "cannot chown %s", SOCKET_PATH);
  }
  if (chmod(SOCKET_PATH, 0660) < 0) {
    err(1, "cannot chmod %s", SOCKET_PATH);
  }
}

static void open_ioctl_socket(void) {
  ioctl_socket = socket(AF_INET, SOCK_DGRAM, 0);
  if (ioctl_socket < 0) {
    err(1, "cannot create AF_INET socket");
  }
}

// --- control protocol ------------------------------------------------------

static void write_status_reply(char *buffer, size_t size) {
  snprintf(buffer, size,
           "{\"ok\":true,\"version\":%d,\"mode\":\"%s\",\"until\":%lld,"
           "\"interfaceUp\":%s,\"interventions\":%lu,\"boot\":\"%s\"}\n",
           HELPER_VERSION, mode_name(state.mode), (long long)state.until,
           interface_is_up() ? "true" : "false", state.interventions, boot_name(state.boot));
}

static void write_error_reply(char *buffer, size_t size, const char *message) {
  snprintf(buffer, size, "{\"ok\":false,\"error\":\"%s\"}\n", message);
}

static void handle_request(const char *request, char *reply, size_t reply_size) {
  if (strcmp(request, "status") == 0) {
    write_status_reply(reply, reply_size);
    return;
  }

  if (strcmp(request, "allow") == 0) {
    state.mode = MODE_ALLOWED;
    state.until = 0;
    save_state();
    apply_mode();
    write_status_reply(reply, reply_size);
    return;
  }

  if (strcmp(request, "block") == 0) {
    state.mode = MODE_BLOCKED;
    state.until = 0;
    save_state();
    apply_mode();
    write_status_reply(reply, reply_size);
    return;
  }

  if (strncmp(request, "block ", 6) == 0) {
    char *end = NULL;
    long long deadline = strtoll(request + 6, &end, 10);
    if (end == request + 6 || *end != '\0' || deadline <= (long long)time(NULL)) {
      write_error_reply(reply, reply_size, "bad deadline");
      return;
    }
    state.mode = MODE_BLOCKED;
    state.until = (time_t)deadline;
    save_state();
    apply_mode();
    write_status_reply(reply, reply_size);
    return;
  }

  if (strncmp(request, "boot ", 5) == 0) {
    BootPolicy boot;
    if (!parse_boot(request + 5, &boot)) {
      write_error_reply(reply, reply_size, "bad boot policy");
      return;
    }
    state.boot = boot;
    save_state();
    write_status_reply(reply, reply_size);
    return;
  }

  write_error_reply(reply, reply_size, "unknown command");
}

static void serve_one_client(void) {
  int client = accept(control_socket, NULL, NULL);
  if (client < 0) {
    if (errno != EINTR && errno != EAGAIN && errno != ECONNABORTED) {
      warn("cannot accept control connection");
    }
    return;
  }

  // The loop is single threaded, so a silent client must not hold it.
  struct timeval timeout = {1, 0};
  setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
  setsockopt(client, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));

  char request[REQUEST_LIMIT];
  ssize_t received = recv(client, request, sizeof(request) - 1, 0);
  if (received <= 0) {
    close(client);
    return;
  }
  request[received] = '\0';
  request[strcspn(request, "\r\n")] = '\0';

  char reply[REPLY_LIMIT];
  handle_request(request, reply, sizeof(reply));
  send(client, reply, strlen(reply), 0);
  close(client);
}

// --- route events ----------------------------------------------------------

static void drain_route_socket(void) {
  // The kernel can queue several messages per wakeup. Read them all and act on
  // the last flags we saw for our interface.
  static uint8_t buffer[2048];
  bool saw_interface_up = false;

  for (;;) {
    ssize_t length = read(route_socket, buffer, sizeof(buffer));
    if (length < 0) {
      if (errno == EINTR) {
        continue;
      }
      if (errno == EAGAIN) {
        break;
      }
      warn("cannot read AF_ROUTE socket");
      break;
    }
    if ((size_t)length < sizeof(struct rt_msghdr)) {
      continue;
    }

    const struct rt_msghdr *route_message = (const struct rt_msghdr *)buffer;
    if (route_message->rtm_type != RTM_IFINFO) {
      continue;
    }

    const struct if_msghdr *interface_message = (const struct if_msghdr *)buffer;
    if (!resolve_interface() || interface_message->ifm_index != interface_index) {
      continue;
    }
    saw_interface_up = (interface_message->ifm_flags & IFF_UP) != 0;
  }

  if (saw_interface_up && state.mode == MODE_BLOCKED && bring_interface_down()) {
    state.interventions++;
  }
}

// --- main ------------------------------------------------------------------

static void apply_boot_policy(void) {
  switch (state.boot) {
    case BOOT_BLOCKED:
      state.mode = MODE_BLOCKED;
      state.until = 0;
      break;
    case BOOT_ALLOWED:
      state.mode = MODE_ALLOWED;
      state.until = 0;
      break;
    case BOOT_REMEMBER:
      // A deadline that passed while the daemon was down has already expired.
      if (state.until != 0 && time(NULL) >= state.until) {
        state.mode = MODE_ALLOWED;
        state.until = 0;
      }
      break;
  }
}

static int poll_timeout_milliseconds(void) {
  // No deadline means no timer at all: block in poll() until the kernel or a
  // client wakes us.
  if (state.mode != MODE_BLOCKED || state.until == 0) {
    return -1;
  }

  time_t remaining = state.until - time(NULL);
  if (remaining <= 0) {
    return 0;
  }
  if (remaining > DEADLINE_POLL_CAP_SECONDS) {
    remaining = DEADLINE_POLL_CAP_SECONDS;
  }
  return (int)(remaining * 1000);
}

static void expire_deadline(void) {
  if (state.mode == MODE_BLOCKED && state.until != 0 && time(NULL) >= state.until) {
    state.mode = MODE_ALLOWED;
    state.until = 0;
    save_state();
    apply_mode();
  }
}

int main(void) {
  if (getuid() != 0) {
    errx(1, "must run as root");
  }

  install_signal_handler(SIGTERM);
  install_signal_handler(SIGINT);
  signal(SIGPIPE, SIG_IGN);

  if (mkdir(STATE_DIRECTORY, 0755) < 0 && errno != EEXIST) {
    err(1, "cannot create %s", STATE_DIRECTORY);
  }

  load_state();
  apply_boot_policy();
  save_state();

  open_route_socket();
  open_ioctl_socket();
  open_control_socket();

  resolve_interface();
  apply_mode();

  struct pollfd descriptors[2];
  descriptors[0].fd = route_socket;
  descriptors[0].events = POLLIN;
  descriptors[1].fd = control_socket;
  descriptors[1].events = POLLIN;

  while (!stop_requested) {
    int ready = poll(descriptors, 2, poll_timeout_milliseconds());
    if (ready < 0) {
      if (errno == EINTR) {
        continue;
      }
      warn("cannot poll");
      break;
    }

    if (ready == 0) {
      expire_deadline();
      continue;
    }

    if (descriptors[0].revents & POLLIN) {
      drain_route_socket();
    }
    if (descriptors[1].revents & POLLIN) {
      serve_one_client();
    }
    expire_deadline();
  }

  unlink(SOCKET_PATH);
  return 0;
}
