/** What a language model said, without what it wrote down to think. */
export const withoutThoughts = (text: string): string =>
  text.replace(/<think>[\s\S]*?<\/think>\s*/g, "").trim();
