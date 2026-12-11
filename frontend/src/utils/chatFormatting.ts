export type FormattedBlock =
  | { type: 'heading'; level: number; text: string }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'p'; lines: string[] };

export type InlineToken =
  | { type: 'text' | 'bold_italic' | 'bold' | 'italic' | 'code'; value: string };

const HEADING_RE = /^(#{1,6})\s+(.+)$/;
const UNORDERED_RE = /^\s*[-*•]\s+(.+)$/;
const ORDERED_RE = /^\s*\d+\.\s+(.+)$/;
const INLINE_TOKEN_RE =
  /(`[^`\n]+`|\*\*\*(?:[^\s*\n][^*\n]*[^\s*\n]|[^\s*\n])\*\*\*|\*\*(?:[^\s*\n][^*\n]*[^\s*\n]|[^\s*\n])\*\*|\*(?:[^\s*\n][^*\n]*[^\s*\n]|[^\s*\n])\*)/g;

export function parseFormattedBlocks(text: string): FormattedBlock[] {
  const blocks: FormattedBlock[] = [];
  let active: { type: 'p' | 'ul' | 'ol'; items: string[] } | null = null;

  const flush = () => {
    if (!active) return;
    blocks.push(active.type === 'p' ? { type: 'p', lines: active.items } : { type: active.type, items: active.items });
    active = null;
  };

  const pushTo = (type: 'p' | 'ul' | 'ol', item: string) => {
    if (active?.type !== type) { flush(); active = { type, items: [] }; }
    active.items.push(item);
  };

  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    if (!line.trim()) { flush(); continue; }
    const heading = line.match(HEADING_RE);
    if (heading) { flush(); blocks.push({ type: 'heading', level: heading[1].length, text: heading[2].trim() }); continue; }
    const ul = line.match(UNORDERED_RE);
    if (ul) { pushTo('ul', ul[1]); continue; }
    const ol = line.match(ORDERED_RE);
    if (ol) { pushTo('ol', ol[1]); continue; }
    pushTo('p', line);
  }
  flush();
  return blocks;
}

const DELIMS: [string, InlineToken['type']][] = [
  ['`', 'code'], ['***', 'bold_italic'], ['**', 'bold'], ['*', 'italic'],
];

export function parseInlineTokens(line: string): InlineToken[] {
  const parts = line.split(INLINE_TOKEN_RE);
  const tokens: InlineToken[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    if (i % 2 === 0) { tokens.push({ type: 'text', value: part }); continue; }
    const matched = DELIMS.find(([d]) => part.startsWith(d) && part.endsWith(d) && part.length > d.length * 2);
    tokens.push(matched ? { type: matched[1], value: part.slice(matched[0].length, -matched[0].length) } : { type: 'text', value: part });
  }
  return tokens;
}
