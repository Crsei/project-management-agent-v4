/**
 * The visual editor covers the common Markdown subset, including
 * `[[wiki links]]`. Content that depends on syntax it cannot round-trip
 * (tables, images, checklists, raw HTML, math, fenced languages) opens in
 * source mode instead of being silently rewritten.
 */
const visualUnsafe: RegExp[] = [
  /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/m,
  /^\s*[-*+]\s+\[[ xX]\]/m,
  /!\[[^\]]*\]\([^)]*\)/,
  /^\s*\[[^\]]+\]:\s+\S+/m,
  /<\/?[a-z][^>]*>/i,
  /\$\$|\\\(|\\\[/,
  /\[\^[^\]]+\]/,
  /^\s*```\s*[^\s`]/m,
  /^>\s*\[!/m,
  /\^[\w-]+\s*$/m,
];

export function visualSafe(value: string): boolean {
  return !visualUnsafe.some(pattern => pattern.test(value));
}
