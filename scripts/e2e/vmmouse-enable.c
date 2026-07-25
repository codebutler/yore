/*
 * vmmouse-enable — an e2e-only i686 guest helper that turns on VMware's vmmouse
 * absolute pointing protocol from userspace, so the v86 seamless-mouse path
 * (#727) can be verified headless on the console Buildroot guest (which has no
 * X server / graphical vmmouse driver to activate it the normal way).
 *
 * The protocol is the standard VMware "backdoor" I/O port (0x5658): an `in` from
 * that port with EAX = the VMXh magic (0x564D5868), the command in ECX, and a
 * subcommand in EBX. v86's vmware device (the `Pc` device in libv86.js,
 * Pc.prototype.port_read32) decodes exactly this and, on the ABSOLUTE
 * subcommand, raises its `vmware-absolute-mouse` bus event — which the machines
 * backend mirrors to the host to switch into seamless 1:1 tracking.
 *
 * Enable sequence (mirrors the Linux kernel's drivers/input/mouse/vmmouse.c):
 *   ECX=10 (VERSION), ECX=41 EBX=0x45414552 (ENABLE), ECX=41 EBX=0x53424152
 *   (REQUEST_ABSOLUTE / "RABS").
 *
 * Intentionally does NOT call iopl(3): real VMware (and pc's patched v86) lets
 * ring-3 touch port 0x5658. That is exactly what the Windows VMware Tools
 * installer probes via TouchBackDoor — success here without iopl proves the
 * installer can detect the guest as a VM. On an unpatched emulator the `inl`
 * SIGSEGVs and the e2e fails.
 *
 * With a path argument it then POLLS the absolute-position queue (STATUS cmd 40,
 * DATA cmd 39) for a few seconds and writes the latest "x y buttons" it reads
 * back to that file — so the e2e can move the host pointer and assert the guest
 * actually received the absolute coordinate (full host→device→guest round-trip),
 * not merely that the mode toggled. x/y come back in the 0..65535 range.
 *
 * Build (32-bit static, like pcctl): gcc -m32 -static -Os -o vmmouse-enable
 *   scripts/e2e/vmmouse-enable.c
 */

#include <stdio.h>
#include <unistd.h>

#define VMWARE_MAGIC 0x564D5868u /* "VMXh" — EAX gate in v86's port_read32 */
#define VMWARE_PORT 0x5658u
#define VMX_TYPE_WORKSTATION 4u /* open-vm-tools vm_vmx_type.h / our GETVERSION */

/* One backdoor call: `inl %dx, %eax` with the VMware register convention. All
 * four registers go in/out through a memory image {eax, ebx, ecx, edx} so EBX —
 * which the DATA command returns x in — round-trips correctly: GCC's "=b" output
 * constraint is unreliable for EBX (the 32-bit PIC/GOT register), so instead the
 * base pointer is pinned to ESI and EBX is push/pop-saved by hand (PIC-safe). */
static void vmmouse_backdoor(unsigned int regs[4]) {
  __asm__ volatile("pushl %%ebx            \n\t"
                   "movl   0(%%esi), %%eax \n\t"
                   "movl   4(%%esi), %%ebx \n\t"
                   "movl   8(%%esi), %%ecx \n\t"
                   "movl  12(%%esi), %%edx \n\t"
                   "inl    %%dx, %%eax     \n\t"
                   "movl  %%eax,  0(%%esi) \n\t"
                   "movl  %%ebx,  4(%%esi) \n\t"
                   "movl  %%ecx,  8(%%esi) \n\t"
                   "movl  %%edx, 12(%%esi) \n\t"
                   "popl  %%ebx            \n\t"
                   :
                   : "S"(regs)
                   : "eax", "ecx", "edx", "memory");
}

/* Issue a command (EAX=magic, ECX=cmd, EBX=arg, EDX=port) and report EBX/ECX/EDX
 * back (the DATA command packs x/y/z there); returns EAX. */
static unsigned int vmmouse_cmd(unsigned int ecx, unsigned int ebx, unsigned int *out_ebx,
                                unsigned int *out_ecx, unsigned int *out_edx) {
  unsigned int regs[4] = {VMWARE_MAGIC, ebx, ecx, VMWARE_PORT};
  vmmouse_backdoor(regs);
  if (out_ebx) *out_ebx = regs[1];
  if (out_ecx) *out_ecx = regs[2];
  if (out_edx) *out_edx = regs[3];
  return regs[0];
}

/* Write one line to the report path (argv[1]), if given. */
static void report(const char *path, const char *line) {
  if (!path) return;
  FILE *f = fopen(path, "w");
  if (f) {
    fputs(line, f);
    fclose(f);
  }
}

int main(int argc, char **argv) {
  const char *out = argc > 1 ? argv[1] : 0;
  /* TouchBackDoor: VERSION with EBX primed to ~magic; success iff EBX comes
   * back as the magic (exactly what open-vm-tools Hostinfo_TouchBackDoor
   * checks). No iopl — proves ring-3 backdoor privilege. */
  unsigned int ebx = ~VMWARE_MAGIC, ecx = 0, edx = 0;
  unsigned int version = vmmouse_cmd(10, ~VMWARE_MAGIC, &ebx, &ecx, &edx);
  if (ebx != VMWARE_MAGIC) {
    printf("TOUCHBACKDOOR-FAIL (ebx=0x%x version=%u)\n", ebx, version);
    report(out, "TOUCHBACKDOOR-FAIL\n");
    return 1;
  }
  if (ecx != VMX_TYPE_WORKSTATION) {
    printf("GETVERSION-TYPE-FAIL (ecx=%u want %u)\n", ecx, VMX_TYPE_WORKSTATION);
    report(out, "GETVERSION-TYPE-FAIL\n");
    return 1;
  }
  vmmouse_cmd(41, 0x45414552u, 0, 0, 0); /* ABSPOINTER_COMMAND: ENABLE (v86 = 1161905490) */
  vmmouse_cmd(41, 0x53424152u, 0, 0, 0); /* ABSPOINTER_COMMAND: REQUEST_ABSOLUTE (v86 = 1396851026) */
  /* ENABLE pushes a single "ack" dword onto the data queue; drain it so the
   * 4-dword position packets that follow read back 4-aligned (otherwise x/y are
   * shifted by one and x reads the buttons word, i.e. 0). */
  vmmouse_cmd(39, 1, 0, 0, 0);
  printf("VMMOUSE-ENABLED (version=%u type=%u ring3-ok)\n", version, ecx);
  {
    char line[64];
    snprintf(line, sizeof line, "v=%u t=%u nopacket\n", version, ecx);
    report(out, line); /* overwritten below once a packet arrives */
  }

  if (out) {
    /* Poll the absolute-position queue for ~8s; each packet is 4 dwords, so a
     * queue depth >= 4 means a position is ready (STATUS returns the depth, or
     * -65536 when disabled). Rewrite the file with the latest x/y we read. */
    for (int i = 0; i < 400; i++) {
      unsigned int status = vmmouse_cmd(40, 0, 0, 0, 0);
      if ((int)status != -65536 && (status & 0xffff) >= 4) {
        unsigned int x = 0, y = 0, z = 0;
        unsigned int buttons = vmmouse_cmd(39, 4, &x, &y, &z);
        char line[64];
        snprintf(line, sizeof line, "%u %u %u\n", x, y, buttons);
        report(out, line);
      }
      usleep(20000);
    }
  }
  return 0;
}
