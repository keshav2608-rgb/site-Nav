export type InlineToken =
  | { kind: "text"; value: string }
  | { kind: "strong"; children: InlineToken[] }
  | { kind: "em"; children: InlineToken[] }
  | { kind: "code"; value: string }
  | { kind: "link"; label: string; href: string };

export interface ListItem {
  marker?: number;
  tokens: InlineToken[];
  children: ListItem[];
}

export type MarkdownBlock =
  | { kind: "heading"; level: 1 | 2 | 3 | 4; tokens: InlineToken[] }
  | { kind: "paragraph"; lines: InlineToken[][] }
  | { kind: "list"; ordered: boolean; items: ListItem[] }
  | { kind: "code"; value: string };

export function safeHref(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      !parsed.username &&
      !parsed.password
    ) {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function shortUrlLabel(href: string): string {
  try {
    const parsed = new URL(href);
    const host = parsed.hostname.replace(/^www\./i, "");
    return parsed.pathname && parsed.pathname !== "/" ? `${host}/...` : host;
  } catch {
    return href;
  }
}

const INLINE_PATTERN =
  /(`[^`\n]+`)|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\[(https?:\/\/[^\s\]]+)\]|(\*\*[^*\n]+?\*\*)|(\*(?!\s)[^*\n]+?(?<!\s)\*)|(https?:\/\/[^\s<>()[\]]+)/g;

export function parseInline(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(INLINE_PATTERN)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      tokens.push({ kind: "text", value: text.slice(lastIndex, start) });
    }
    const [full, code, linkLabel, linkUrl, bracketUrl, strong, em, bareUrl] = match;
    if (code) {
      tokens.push({ kind: "code", value: code.slice(1, -1) });
    } else if (linkLabel && linkUrl) {
      const safe = safeHref(linkUrl);
      if (safe) {
        tokens.push({ kind: "link", label: linkLabel, href: safe });
      } else {
        tokens.push({ kind: "text", value: linkLabel });
      }
    } else if (bracketUrl) {
      const trimmed = bracketUrl.replace(/[.,;:!?]+$/, "");
      const safe = safeHref(trimmed);
      if (safe) {
        tokens.push({ kind: "link", label: shortUrlLabel(safe), href: safe });
      } else {
        tokens.push({ kind: "text", value: full });
      }
    } else if (strong) {
      tokens.push({ kind: "strong", children: parseInline(strong.slice(2, -2)) });
    } else if (em) {
      tokens.push({ kind: "em", children: parseInline(em.slice(1, -1)) });
    } else if (bareUrl) {
      const trailing = bareUrl.match(/[.,;:!?]+$/)?.[0] || "";
      const trimmed = trailing ? bareUrl.slice(0, -trailing.length) : bareUrl;
      const safe = safeHref(trimmed);
      if (safe) {
        tokens.push({ kind: "link", label: shortUrlLabel(safe), href: safe });
        if (trailing) tokens.push({ kind: "text", value: trailing });
      } else {
        tokens.push({ kind: "text", value: full });
      }
    } else {
      tokens.push({ kind: "text", value: full });
    }
    lastIndex = start + full.length;
  }

  if (lastIndex < text.length) {
    tokens.push({ kind: "text", value: text.slice(lastIndex) });
  }
  return tokens;
}

const HEADING_RE = /^(#{1,4})\s+(.+?)\s*#*\s*$/;
const ORDERED_RE = /^(\s*)(\d+)\.\s+(.+)$/;
const UNORDERED_RE = /^(\s*)[-*•]\s+(.+)$/;

function stripOuterBold(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith("**") && trimmed.endsWith("**") && trimmed.length > 4) {
    const inner = trimmed.slice(2, -2);
    if (!inner.includes("**")) return inner;
  }
  return text;
}

export function parseMarkdown(input: string): MarkdownBlock[] {
  const lines = input.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    if (trimmed.startsWith("```")) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ kind: "code", value: codeLines.join("\n") });
      continue;
    }

    const heading = trimmed.match(HEADING_RE);
    if (heading) {
      const level = Math.min(4, (heading[1] ?? "#").length) as 1 | 2 | 3 | 4;
      blocks.push({
        kind: "heading",
        level,
        tokens: parseInline(stripOuterBold(heading[2] ?? "")),
      });
      i++;
      continue;
    }

    const firstOrdered = line.match(ORDERED_RE);
    const firstUnordered = line.match(UNORDERED_RE);
    if (firstOrdered || firstUnordered) {
      const ordered = Boolean(firstOrdered);
      const items: ListItem[] = [];
      while (i < lines.length) {
        const current = lines[i] ?? "";
        if (!current.trim()) {
          // Keep ordered list together across single blank lines before the next numbered/nested item.
          const next = lines[i + 1] ?? "";
          const nextIsSameList = ordered
            ? ORDERED_RE.test(next) || (/^\s+/.test(next) && UNORDERED_RE.test(next))
            : UNORDERED_RE.test(next);
          if (nextIsSameList) {
            i++;
            continue;
          }
          break;
        }
        const ord = current.match(ORDERED_RE);
        const unord = current.match(UNORDERED_RE);
        if (ordered && ord && (ord[1] ?? "").length === 0) {
          items.push({
            marker: Number(ord[2]),
            tokens: parseInline(ord[3] ?? ""),
            children: [],
          });
          i++;
          continue;
        }
        if (ordered && unord && (unord[1] ?? "").length > 0 && items.length > 0) {
          items[items.length - 1]?.children.push({
            tokens: parseInline(unord[2] ?? ""),
            children: [],
          });
          i++;
          continue;
        }
        if (!ordered && unord) {
          if ((unord[1] ?? "").length > 0 && items.length > 0) {
            items[items.length - 1]?.children.push({
              tokens: parseInline(unord[2] ?? ""),
              children: [],
            });
          } else {
            items.push({ tokens: parseInline(unord[2] ?? ""), children: [] });
          }
          i++;
          continue;
        }
        break;
      }
      blocks.push({ kind: "list", ordered, items });
      continue;
    }

    const paraLines: InlineToken[][] = [];
    while (i < lines.length) {
      const current = lines[i] ?? "";
      const curTrim = current.trim();
      if (
        !curTrim ||
        curTrim.startsWith("```") ||
        HEADING_RE.test(curTrim) ||
        ORDERED_RE.test(current) ||
        UNORDERED_RE.test(current)
      ) {
        break;
      }
      paraLines.push(parseInline(current));
      i++;
    }
    if (paraLines.length > 0) {
      blocks.push({ kind: "paragraph", lines: paraLines });
    }
  }

  return blocks;
}
