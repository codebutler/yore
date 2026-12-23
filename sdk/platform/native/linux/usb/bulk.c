// The two bulk pipes of a USB device's interface (a phone's or a camera's files)
// as a socket: what is written to it goes out, what the device says comes in. On
// a thread of its own, with the kernel's own way of asking (usbdevice_fs.h).
//
// Going out, each piece has four bytes before it, little-endian: its length (at
// most PIECE), and in the highest bit whether a message ends with it, which USB
// says with a packet that is not full.
//
// It ends when the socket is closed or the device is gone, and lets the
// interface go.
#include <errno.h>
#include <fcntl.h>
#include <linux/usbdevice_fs.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdlib.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <unistd.h>

#define PIECE 65536
#define EACH 4
#define LAST 0x80000000u

struct transfer {
  struct usbdevfs_urb urb;
  int is_under_way;
  unsigned char bytes[PIECE];
};

struct pipes {
  int device;
  int socket;
  unsigned interface;
  unsigned char in, out;
  struct transfer coming[EACH], going[EACH];
};

static int all_of(int socket, unsigned char *bytes, size_t count, int is_sent) {
  while (count) {
    ssize_t done = is_sent ? send(socket, bytes, count, MSG_NOSIGNAL) : recv(socket, bytes, count, 0);
    if (done < 0 && errno == EINTR) continue;
    if (done <= 0) return -1;
    bytes += done;
    count -= (size_t)done;
  }
  return 0;
}

static int submit(struct pipes *pipes, struct transfer *each, unsigned char endpoint, int length,
                  unsigned flags) {
  each->urb = (struct usbdevfs_urb){.type = USBDEVFS_URB_TYPE_BULK,
                                    .endpoint = endpoint,
                                    .flags = flags,
                                    .buffer = each->bytes,
                                    .buffer_length = length,
                                    .usercontext = each};
  if (ioctl(pipes->device, USBDEVFS_SUBMITURB, &each->urb)) return -1;
  each->is_under_way = 1;
  return 0;
}

static struct transfer *free_one(struct pipes *pipes) {
  for (int i = 0; i < EACH; i++)
    if (!pipes->going[i].is_under_way) return &pipes->going[i];
  return NULL;
}

/** The next piece from the socket, on its way to the device. */
static int take_out(struct pipes *pipes, struct transfer *each) {
  unsigned char head[4];
  if (all_of(pipes->socket, head, 4, 0)) return -1;
  unsigned said = head[0] | head[1] << 8 | head[2] << 16 | (unsigned)head[3] << 24;
  unsigned length = said & ~LAST;
  if (length > PIECE || all_of(pipes->socket, each->bytes, length, 0)) return -1;
  return submit(pipes, each, pipes->out, (int)length, said & LAST ? USBDEVFS_URB_ZERO_PACKET : 0);
}

/** Takes back every transfer that is done. */
static int reap(struct pipes *pipes) {
  struct usbdevfs_urb *urb;
  while (!ioctl(pipes->device, USBDEVFS_REAPURBNDELAY, &urb)) {
    struct transfer *each = urb->usercontext;
    each->is_under_way = 0;
    if (urb->status) return -1;
    if (urb->endpoint != pipes->in) continue;
    if (all_of(pipes->socket, each->bytes, (size_t)urb->actual_length, 1)) return -1;
    if (submit(pipes, each, pipes->in, PIECE, 0)) return -1;
  }
  return errno == EAGAIN ? 0 : -1;
}

static void let_go(struct pipes *pipes) {
  int left = 0;
  for (int i = 0; i < 2 * EACH; i++) {
    struct transfer *each = i < EACH ? &pipes->coming[i] : &pipes->going[i - EACH];
    if (!each->is_under_way) continue;
    left++;
    ioctl(pipes->device, USBDEVFS_DISCARDURB, &each->urb);
  }
  // The kernel writes into them until they are back.
  struct usbdevfs_urb *urb;
  while (left > 0) {
    if (!ioctl(pipes->device, USBDEVFS_REAPURB, &urb))
      left--;
    else if (errno != EINTR)
      // It is unplugged, and none of them is left.
      break;
  }
  ioctl(pipes->device, USBDEVFS_RELEASEINTERFACE, &pipes->interface);
  close(pipes->device);
  close(pipes->socket);
  free(pipes);
}

static void *carry(void *argument) {
  struct pipes *pipes = argument;
  int is_fine = 1;
  for (int i = 0; i < EACH && is_fine; i++)
    is_fine = !submit(pipes, &pipes->coming[i], pipes->in, PIECE, 0);
  while (is_fine) {
    struct transfer *unused = free_one(pipes);
    // (Usbfs calls it writable when a transfer is done.)
    struct pollfd wait[] = {{.fd = pipes->device, .events = POLLOUT},
                            {.fd = pipes->socket, .events = unused ? POLLIN : 0}};
    if (poll(wait, 2, -1) < 0) {
      if (errno == EINTR) continue;
      break;
    }
    if (wait[0].revents && reap(pipes)) break;
    if (wait[0].revents & (POLLERR | POLLHUP)) break;
    if (wait[1].revents & POLLIN) {
      if (take_out(pipes, unused)) break;
    } else if (wait[1].revents)
      break;
  }
  let_go(pipes);
  return NULL;
}

/** Opens the pipes `in` and `out` of `interface` of the device at `node`
 *  (`/dev/bus/usb/001/005`). The socket; below 0, the error it failed with. */
__attribute__((visibility("default"))) int yore_usb_open(const char *node, unsigned interface,
                                                         unsigned in, unsigned out) {
  struct pipes *pipes = calloc(1, sizeof *pipes);
  int ends[2] = {-1, -1};
  if (!pipes) return -ENOMEM;
  pipes->interface = interface;
  pipes->in = (unsigned char)in;
  pipes->out = (unsigned char)out;
  pipes->device = open(node, O_RDWR | O_CLOEXEC);
  int error = 0;
  if (pipes->device < 0 || ioctl(pipes->device, USBDEVFS_CLAIMINTERFACE, &interface) ||
      socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, ends))
    error = errno;
  pipes->socket = ends[1];
  if (!error) {
    pthread_attr_t alone;
    pthread_t thread;
    sigset_t all, before;
    pthread_attr_init(&alone);
    pthread_attr_setstacksize(&alone, 128 * 1024);
    pthread_attr_setdetachstate(&alone, PTHREAD_CREATE_DETACHED);
    // The program's signals are its own threads' to take.
    sigfillset(&all);
    pthread_sigmask(SIG_SETMASK, &all, &before);
    error = pthread_create(&thread, &alone, carry, pipes);
    pthread_sigmask(SIG_SETMASK, &before, NULL);
    pthread_attr_destroy(&alone);
  }
  if (!error) return ends[0];
  if (ends[0] >= 0) close(ends[0]);
  if (ends[1] >= 0) close(ends[1]);
  // (That lets the interface go, too.)
  if (pipes->device >= 0) close(pipes->device);
  free(pipes);
  return -error;
}
