// Blog — development narratives from blog/*.md (sdk/gui toolkit).
// Lifecycle-only; the UI lives in view.ts. `show({ slug })` / `blog:<slug>`
// deep-link into a specific post.

import { toolkitApp } from "../../gui-app.ts";
import { buildBlogView, type BlogView } from "./view.ts";

export function create() {
  const app = toolkitApp<BlogView>(
    { app: "blog", title: "Blog", singleton: true, width: 880, height: 580 },
    (chrome) => buildBlogView(chrome),
    { onQuit: (view) => view.dispose() },
  );

  async function show(opts?: { slug?: string }) {
    await app.show();
    await app.active()?.navigate(opts?.slug ?? null);
  }

  async function openUrl(_url: string, parsed?: { rest?: string }) {
    const rest = (parsed?.rest || "").replace(/^\/*/, "").replace(/\.md$/i, "");
    await show({ slug: rest || undefined });
  }

  return { ...app, show, openUrl };
}
