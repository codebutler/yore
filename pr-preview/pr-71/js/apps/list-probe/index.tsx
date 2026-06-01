// ListView probe (NOT a shipping app) — see scripts/visual/list-view-e2e.mjs.
// 1000 items in a virtualized list: only a window should be in the DOM, and
// scrolling should shift the window (reactive re-render on scrollTop).
import { Window, ListView, Label } from "pc-ui";

export function App() {
  const items = Array.from({ length: 1000 }, (_, i) => i);
  return (
    <Window title="List" width={300} height={320}>
      <ListView
        items={items}
        itemHeight={28}
        overscan={2}
        style={{ height: "280px" }}
        renderItem={(n: number) => Label({ style: { padding: "4px 8px" }, children: `Item ${n}` })}
      />
    </Window>
  );
}
