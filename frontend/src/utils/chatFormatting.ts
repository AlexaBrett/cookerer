export type FormattedBlock =
  | { type: 'heading'; level: number; text: string }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'p'; lines: string[] };

export type InlineToken =
  | { type: 'text'; value: string }
  | { type: 'bold_italic'; value: string }
  | { type: 'bold'; value: string }
  | { type: 'italic'; value: string }
  | { type: 'code'; value: string };

const HEADING_RE = /^(#{1,6})\s+(.+)$/;
const UNORDERED_RE = /^\s*[-*•]\s+(.+)$/;
const ORDERED_RE = /^\s*\d+\.\s+(.+)$/;

const INLINE_TOKEN_RE =
  /(`[^`\n]+`|\*\*\*(?:[^\s*\n][^*\n]*[^\s*\n]|[^\s*\n])\*\*\*|\*\*(?:[^\s*\n][^*\n]*[^\s*\n]|[^\s*\n])\*\*|\*(?:[^\s*\n][^*\n]*[^\s*\n]|[^\s*\n])\*)/g;

export function parseFormattedBlocks(text: string): FormattedBlock[] {
  const blocks: FormattedBlock[] = [];
  const rawLines = text.replace(/\r\n/g, '\n').split('\n');

  let currentParagraph: string[] = [];
  let currentUl: string[] = [];
  let currentOl: string[] = [];

  const flushAll = () => {
    if (currentParagraph.length > 0) {
      blocks.push({ type: 'p', lines: currentParagraph });
      currentParagraph = [];
    }
    if (currentUl.length > 0) {
      blocks.push({ type: 'ul', items: currentUl });
      currentUl = [];
    }
    if (currentOl.length > 0) {
      blocks.push({ type: 'ol', items: currentOl });
      currentOl = [];
    }
  };

  for (const line of rawLines) {
    if (!line.trim()) {
      flushAll();
      continue;
    }

    const headingMatch = line.match(HEADING_RE);
    if (headingMatch) {
      flushAll();
      blocks.push({ type: 'heading', level: headingMatch[1].length, text: headingMatch[2].trim() });
      continue;
    }

    const ulMatch = line.match(UNORDERED_RE);
    if (ulMatch) {
      if (currentParagraph.length > 0) {
        blocks.push({ type: 'p', lines: currentParagraph });
        currentParagraph = [];
      }
      if (currentOl.length > 0) {
        blocks.push({ type: 'ol', items: currentOl });
        currentOl = [];
      }
      currentUl.push(ulMatch[1]);
      continue;
    }

    const olMatch = line.match(ORDERED_RE);
    if (olMatch) {
      if (currentParagraph.length > 0) {
        blocks.push({ type: 'p', lines: currentParagraph });
        currentParagraph = [];
      }
      if (currentUl.length > 0) {
        blocks.push({ type: 'ul', items: currentUl });
        currentUl = [];
      }
      currentOl.push(olMatch[1]);
      continue;
    }

    if (currentUl.length > 0) {
      blocks.push({ type: 'ul', items: currentUl });
      currentUl = [];
    }
    if (currentOl.length > 0) {
      blocks.push({ type: 'ol', items: currentOl });
      currentOl = [];
    }
    currentParagraph.push(line);
  }

  flushAll();
  return blocks;
}

export function parseInlineTokens(line: string): InlineToken[] {
  const parts = line.split(INLINE_TOKEN_RE);
  const tokens: InlineToken[] = [];

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;

    // Even indices are always unmatched plain text; only odd indices come from regex captures.
    if (i % 2 === 0) {
      tokens.push({ type: 'text', value: part });
      continue;
    }

    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      tokens.push({ type: 'code', value: part.slice(1, -1) });
    } else if (part.startsWith('***') && part.endsWith('***') && part.length > 6) {
      tokens.push({ type: 'bold_italic', value: part.slice(3, -3) });
    } else if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      tokens.push({ type: 'bold', value: part.slice(2, -2) });
    } else if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      tokens.push({ type: 'italic', value: part.slice(1, -1) });
    } else {
      tokens.push({ type: 'text', value: part });
    }
  }

  return tokens;
}
