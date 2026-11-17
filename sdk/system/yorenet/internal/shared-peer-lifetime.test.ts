import { expect, test } from "bun:test";

test("shared peers survive another room leaving but close with their final room", async () => {
  const module = new URL(
    "../../../../node_modules/@trystero-p2p/core/dist/shared-peer.mjs",
    import.meta.url,
  ).href;
  const script = `
    import assert from "node:assert/strict";
    const { SharedPeerManager } = await import(${JSON.stringify(module)});
    const manager = new SharedPeerManager();
    const peer = { isDead: false, connection: { connectionState: "connected", iceConnectionState: "connected" },
      channel: { readyState: "open" }, setHandlers() {}, sendData() {}, destroy() { this.isDead = true; } };
    const options = { active: true, onPeer() {}, onDetach() {} };
    const first = manager.registerRoom("app", "one", Promise.resolve("one"), options);
    const second = manager.registerRoom("app", "two", Promise.resolve("two"), options);
    await Promise.resolve();
    first.connect("peer", peer, 123333);
    second.connect("peer", peer, 123333);
    first.leave();
    assert.equal(peer.isDead, false, "another room still owns the peer");
    second.leave();
    assert.equal(peer.isDead, true, "last room must close the physical peer");
    assert.equal(manager.owns("app", "peer", peer), false);
    console.log("PEERS_CLOSED");
  `;
  const child = Bun.spawn([process.execPath, "--eval", script], { stdout: "pipe", stderr: "pipe" });
  const watchdog = setTimeout(() => {
    child.kill();
  }, 3000);
  try {
    const [exit, out, err] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(err).toBe("");
    expect(out).toContain("PEERS_CLOSED");
    expect(exit).toBe(0);
  } finally {
    clearTimeout(watchdog);
    child.kill();
  }
});
