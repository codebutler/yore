// Stickies — desktop sticky notes (v1 parity: legacy/apps/stickies). Multi-instance
// note windows keyed by VFS inode, each persisted to its own record.
export const manifest = {
  id: "stickies",
  title: "Stickies",
  icon: "sticker",
  kind: "app" as const,
  category: "tool" as const,
};
