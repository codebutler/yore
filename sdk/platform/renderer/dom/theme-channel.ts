// The CSS custom property that carries a channel token's `r g b` triple.
// The generated early-boot palette and content theme sheet name them
// `--c-fg`, `--c-bg` and `--c-warn`, not after
// the token, so every lowering goes through this one table.

const CHANNEL_VARS = {
  accent: "--c-accent",
  foreground: "--c-fg",
  background: "--c-bg",
  warning: "--c-warn",
  success: "--c-success",
  danger: "--c-danger",
  share: "--c-share",
} as const;

export type ChannelToken = keyof typeof CHANNEL_VARS;

export function themeChannelVar(token: ChannelToken): string {
  return CHANNEL_VARS[token];
}
