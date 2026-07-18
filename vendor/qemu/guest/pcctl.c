/*
 * pcctl — drive the pc desktop from a QEMU (wasm) guest over virtio-vsock
 * (pc #644). The host's virtio-vsock-wasm device + vsock-mux run the pc /Ctl
 * protocol on VMADDR_CID_HOST:CTL_PORT; this is the guest-side client, at
 * parity with the wasm Linux guest's pcctl.
 *
 *   pcctl open   <app-id | /path>    launch a pc app or open a file
 *   pcctl notify <text>              post a desktop toast
 *   pcctl clipget                    print pc's clipboard to stdout
 *   pcctl clipset <text>             set pc's clipboard
 *
 * Wire protocol (js/guest-ctl/protocol.ts): a length-prefixed request/response
 * over a stream socket —
 *   request : "<VERB> <payloadLen>\n" + <payloadLen> bytes
 *   response: "<OK|ERR> <payloadLen>\n" + <payloadLen> bytes
 * The connection is one-shot here (one verb per invocation); the transport
 * itself is long-lived and pipelineable.
 *
 * The protocol is transport-neutral, so this same client would work over the
 * vnet TCP /Ctl listener too — but vsock needs no NIC / DHCP lease, which is
 * the whole point of the vsock path.
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <errno.h>
#include <sys/socket.h>
#include <linux/vm_sockets.h>

#define CTL_PORT 1024        /* js/guest-ctl/protocol.ts CTL_PORT */
/* VMADDR_CID_HOST is 2; linux/vm_sockets.h defines it, but pin a fallback. */
#ifndef VMADDR_CID_HOST
#define VMADDR_CID_HOST 2
#endif

static int write_all(int fd, const char *buf, size_t len)
{
    while (len) {
        ssize_t n = write(fd, buf, len);
        if (n < 0) {
            if (errno == EINTR) {
                continue;
            }
            return -1;
        }
        buf += n;
        len -= (size_t)n;
    }
    return 0;
}

/* Read exactly one response frame: "<STATUS> <len>\n" + len payload bytes.
 * Returns the payload in *out (malloc'd, NUL-terminated) and the status in
 * *ok (1 = OK, 0 = ERR). Returns 0 on success, -1 on protocol/IO error. */
static int read_reply(int fd, char **out, int *ok)
{
    char hdr[64];
    size_t hlen = 0;

    /* Read the header line up to '\n', one byte at a time (headers are tiny). */
    for (;;) {
        char c;
        ssize_t n = read(fd, &c, 1);
        if (n == 0) {
            return -1;              /* EOF before a complete header */
        }
        if (n < 0) {
            if (errno == EINTR) {
                continue;
            }
            return -1;
        }
        if (c == '\n') {
            break;
        }
        if (hlen + 1 >= sizeof(hdr)) {
            return -1;              /* header absurdly long — desync */
        }
        hdr[hlen++] = c;
    }
    hdr[hlen] = '\0';

    char status[8];
    long len = 0;
    if (sscanf(hdr, "%7s %ld", status, &len) != 2 || len < 0) {
        return -1;
    }
    *ok = strcmp(status, "OK") == 0;

    char *payload = malloc((size_t)len + 1);
    if (!payload) {
        return -1;
    }
    size_t got = 0;
    while (got < (size_t)len) {
        ssize_t n = read(fd, payload + got, (size_t)len - got);
        if (n <= 0) {
            if (n < 0 && errno == EINTR) {
                continue;
            }
            free(payload);
            return -1;
        }
        got += (size_t)n;
    }
    payload[len] = '\0';
    *out = payload;
    return 0;
}

int main(int argc, char **argv)
{
    if (argc < 2) {
        fprintf(stderr,
                "usage: pcctl <open|notify|clipget|clipset> [arg]\n");
        return 2;
    }

    const char *cmd = argv[1];
    const char *verb;
    const char *payload = argc > 2 ? argv[2] : "";

    if (strcmp(cmd, "open") == 0) {
        verb = "OPEN";
    } else if (strcmp(cmd, "notify") == 0) {
        verb = "NOTIFY";
    } else if (strcmp(cmd, "clipget") == 0) {
        verb = "CLIPGET";
        payload = "";
    } else if (strcmp(cmd, "clipset") == 0) {
        verb = "CLIPSET";
    } else {
        fprintf(stderr, "pcctl: unknown command '%s'\n", cmd);
        return 2;
    }

    int fd = socket(AF_VSOCK, SOCK_STREAM, 0);
    if (fd < 0) {
        perror("pcctl: socket(AF_VSOCK)");
        return 1;
    }

    struct sockaddr_vm addr;
    memset(&addr, 0, sizeof(addr));
    addr.svm_family = AF_VSOCK;
    addr.svm_cid = VMADDR_CID_HOST;
    addr.svm_port = CTL_PORT;
    if (connect(fd, (struct sockaddr *)&addr, sizeof(addr)) < 0) {
        perror("pcctl: connect to host /Ctl (vsock 2:1024)");
        close(fd);
        return 1;
    }

    size_t plen = strlen(payload);
    char hdr[64];
    int hn = snprintf(hdr, sizeof(hdr), "%s %zu\n", verb, plen);
    if (hn < 0 || (size_t)hn >= sizeof(hdr) ||
        write_all(fd, hdr, (size_t)hn) < 0 ||
        write_all(fd, payload, plen) < 0) {
        perror("pcctl: send");
        close(fd);
        return 1;
    }

    char *reply = NULL;
    int ok = 0;
    if (read_reply(fd, &reply, &ok) < 0) {
        fprintf(stderr, "pcctl: bad reply from host\n");
        close(fd);
        return 1;
    }
    close(fd);

    if (!ok) {
        fprintf(stderr, "pcctl: %s\n", reply);
        free(reply);
        return 1;
    }
    if (reply[0]) {                 /* CLIPGET payload → stdout */
        fputs(reply, stdout);
        if (strcmp(verb, "CLIPGET") == 0) {
            fputc('\n', stdout);
        }
    }
    free(reply);
    return 0;
}
