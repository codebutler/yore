// Legacy toolkit tokens kept private behind toolkit.ts.
export const accent = (a = 1): string => `rgb(var(--c-accent) / ${a})`;
export const fg = (a = 1): string => `rgb(var(--c-fg) / ${a})`;
export const warn = (a = 1): string => `rgb(var(--c-warn) / ${a})`;
export const success = (a = 1): string => `rgb(var(--c-success) / ${a})`;
export const danger = (a = 1): string => `rgb(var(--c-danger) / ${a})`;
export const share = (a = 1): string => `rgb(var(--c-share) / ${a})`;
export const bgButton = (): string => "var(--bg-button)";
export const bgInput = (): string => "var(--bg-input)";
export const bgWindow = (): string => "var(--bg-window)";
export const monoFont = (): string => '"Geist Mono", monospace';
