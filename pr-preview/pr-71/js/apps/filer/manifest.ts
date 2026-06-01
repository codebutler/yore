// Filer (v2) manifest. The VFS browser — registry label "PC" (the entry point
// to browse the whole filesystem); the running app is still "Filer". category
// "shell" keeps it out of the /Apps* mounts (it's OS chrome, not user software).
// Forward-looking: no v2 app-registry consumes this yet (boot launches apps by
// id); it mirrors the v1 manifest shape so the registry can adopt it later.
export const manifest = {
  id: "filer",
  title: "Filer",
  label: "PC",
  icon: "px-computer",
  fileIcon: "px-folder",
  kind: "app" as const,
  category: "shell" as const,
  opens: ["folder"],
};
