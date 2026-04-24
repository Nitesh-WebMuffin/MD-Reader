import {
  escapeAttribute,
  escapeHtml,
  normalizeWhitespace,
} from "./utils.js";

function escapeRegularExpression(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeNewlines(text) {
  return String(text ?? "").replace(/\r\n?/g, "\n");
}

function isBlank(line) {
  return !line.trim();
}

function isHorizontalRule(line) {
  return /^ {0,3}((-\s*){3,}|(_\s*){3,}|(\*\s*){3,})$/.test(line);
}

function isFenceStart(line) {
  return /^ {0,3}(```+|~~~+)\s*([\w-]*)\s*$/.test(line);
}

function isHeading(line) {
  return /^ {0,3}#{1,6}\s+/.test(line);
}

function isQuoteStart(line) {
  return /^ {0,3}>\s?/.test(line);
}

function getListMarker(line) {
  const unorderedMatch = line.match(/^ {0,3}([-+*])\s+(.*)$/);

  if (unorderedMatch) {
    return {
      ordered: false,
      text: unorderedMatch[2],
    };
  }

  const orderedMatch = line.match(/^ {0,3}(\d+)\.\s+(.*)$/);

  if (orderedMatch) {
    return {
      ordered: true,
      text: orderedMatch[2],
    };
  }

  return null;
}

function isBlockBoundary(line) {
  return (
    isFenceStart(line) ||
    isHeading(line) ||
    isHorizontalRule(line) ||
    isQuoteStart(line) ||
    Boolean(getListMarker(line))
  );
}

function sanitizeUrl(rawUrl) {
  const trimmed = String(rawUrl ?? "").trim();

  if (!trimmed) {
    return null;
  }

  if (
    trimmed.startsWith("#") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../")
  ) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed, "https://local.invalid");
    const allowedProtocols = ["http:", "https:", "mailto:", "tel:"];

    if (allowedProtocols.includes(parsed.protocol)) {
      return trimmed;
    }
  } catch {
    return null;
  }

  return null;
}

function storePlaceholder(placeholders, html) {
  const index = placeholders.push(html) - 1;
  return `@@INLINE_${index}@@`;
}

function restorePlaceholders(value, placeholders) {
  return value.replace(/@@INLINE_(\d+)@@/g, (_, rawIndex) => {
    const index = Number(rawIndex);
    return placeholders[index] ?? "";
  });
}

function renderEmphasis(value) {
  return value
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/__(.+?)__/g, "<strong>$1</strong>")
    .replace(/(^|[^\w])\*(?!\s)(.+?)(?<!\s)\*(?!\*)/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_(?!\s)(.+?)(?<!\s)_(?!_)/g, "$1<em>$2</em>");
}

function renderInline(text) {
  const placeholders = [];
  let output = escapeHtml(text);

  output = output.replace(/`([^`]+?)`/g, (_, code) =>
    storePlaceholder(placeholders, `<code>${code}</code>`),
  );

  output = output.replace(
    /\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
    (_, label, url) => {
      const safeUrl = sanitizeUrl(url);

      if (!safeUrl) {
        return label;
      }

      return storePlaceholder(
        placeholders,
        `<a href="${escapeAttribute(
          safeUrl,
        )}" target="_blank" rel="noopener noreferrer">${renderEmphasis(label)}</a>`,
      );
    },
  );

  output = renderEmphasis(output);
  return restorePlaceholders(output, placeholders);
}

function stripInlineSyntax(text) {
  return normalizeWhitespace(
    String(text ?? "")
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\*\*(.+?)\*\*/g, "$1")
      .replace(/__(.+?)__/g, "$1")
      .replace(/\*(.+?)\*/g, "$1")
      .replace(/_(.+?)_/g, "$1")
      .replace(/\\([\\`*_[\]()#+\-.!>])/g, "$1"),
  );
}

function stripFrontmatter(markdown) {
  const normalized = normalizeNewlines(markdown);
  const lines = normalized.split("\n");

  if (lines[0]?.trim() !== "---") {
    return normalized;
  }

  for (let index = 1; index < lines.length; index += 1) {
    const candidate = lines[index].trim();

    if (candidate === "---" || candidate === "...") {
      return lines.slice(index + 1).join("\n").replace(/^\n+/, "");
    }
  }

  return normalized;
}

function parseCodeBlock(lines, startIndex) {
  const match = lines[startIndex].match(/^ {0,3}(```+|~~~+)\s*([\w-]*)\s*$/);
  const fence = match?.[1] ?? "```";
  const language = match?.[2] ?? "";
  const closeExpression = new RegExp(`^ {0,3}${escapeRegularExpression(fence)}\\s*$`);
  const codeLines = [];
  let cursor = startIndex + 1;

  while (cursor < lines.length && !closeExpression.test(lines[cursor])) {
    codeLines.push(lines[cursor]);
    cursor += 1;
  }

  if (cursor < lines.length) {
    cursor += 1;
  }

  const code = codeLines.join("\n");
  const className = language ? ` class="language-${escapeAttribute(language)}"` : "";

  return {
    nextIndex: cursor,
    node: {
      type: "code",
      html: `<code${className}>${escapeHtml(code)}</code>`,
      text: normalizeWhitespace(code.replace(/\n+/g, " ")),
      language,
    },
  };
}

function parseHeadingBlock(line) {
  const match = line.match(/^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
  const level = match?.[1].length ?? 1;
  const rawText = match?.[2] ?? line;
  const text = stripInlineSyntax(rawText);

  return {
    type: "heading",
    level,
    html: renderInline(rawText),
    text,
  };
}

function parseListBlock(lines, startIndex) {
  const firstMarker = getListMarker(lines[startIndex]);
  const items = [];
  let cursor = startIndex;
  let pendingLines = [firstMarker?.text ?? ""];

  while (cursor + 1 < lines.length) {
    const nextLine = lines[cursor + 1];
    const nextMarker = getListMarker(nextLine);

    if (nextMarker && nextMarker.ordered === firstMarker?.ordered) {
      items.push(buildListItem(pendingLines));
      pendingLines = [nextMarker.text];
      cursor += 1;
      continue;
    }

    if (isBlank(nextLine)) {
      const lineAfterBlank = lines[cursor + 2];

      if (lineAfterBlank && /^\s+/.test(lineAfterBlank) && !isBlockBoundary(lineAfterBlank.trimStart())) {
        pendingLines.push("");
        cursor += 1;
        continue;
      }

      break;
    }

    if (/^\s+/.test(nextLine) && !isBlockBoundary(nextLine.trimStart())) {
      pendingLines.push(nextLine.trim());
      cursor += 1;
      continue;
    }

    break;
  }

  items.push(buildListItem(pendingLines));

  return {
    nextIndex: cursor + 1,
    node: {
      type: "list",
      ordered: Boolean(firstMarker?.ordered),
      items,
    },
  };
}

function buildListItem(lines) {
  const rawText = normalizeWhitespace(lines.join(" "));

  return {
    html: renderInline(rawText),
    text: stripInlineSyntax(rawText),
  };
}

function parseQuoteBlock(lines, startIndex) {
  const quoteLines = [];
  let cursor = startIndex;

  while (cursor < lines.length) {
    const line = lines[cursor];

    if (isQuoteStart(line)) {
      quoteLines.push(line.replace(/^ {0,3}>\s?/, ""));
      cursor += 1;
      continue;
    }

    if (isBlank(line)) {
      quoteLines.push("");
      cursor += 1;
      continue;
    }

    break;
  }

  const paragraphs = quoteLines
    .join("\n")
    .split(/\n\s*\n/)
    .map((paragraph) => normalizeWhitespace(paragraph.replace(/\n+/g, " ")))
    .filter(Boolean);

  return {
    nextIndex: cursor,
    node: {
      type: "quote",
      html: paragraphs.map((paragraph) => `<p>${renderInline(paragraph)}</p>`).join(""),
      text: paragraphs.map((paragraph) => stripInlineSyntax(paragraph)).join(" "),
    },
  };
}

function parseParagraphBlock(lines, startIndex) {
  const paragraphLines = [];
  let cursor = startIndex;

  while (cursor < lines.length) {
    const line = lines[cursor];

    if (isBlank(line) || isBlockBoundary(line)) {
      break;
    }

    paragraphLines.push(line.trim());
    cursor += 1;
  }

  const rawText = normalizeWhitespace(paragraphLines.join(" "));

  return {
    nextIndex: cursor,
    node: {
      type: "paragraph",
      html: renderInline(rawText),
      text: stripInlineSyntax(rawText),
    },
  };
}

export function parseMarkdownDocument(markdown) {
  const sanitizedMarkdown = stripFrontmatter(markdown);
  const lines = normalizeNewlines(sanitizedMarkdown).split("\n");
  const nodes = [];
  let title = "";
  let cursor = 0;

  while (cursor < lines.length) {
    const line = lines[cursor];

    if (isBlank(line)) {
      cursor += 1;
      continue;
    }

    if (isFenceStart(line)) {
      const result = parseCodeBlock(lines, cursor);
      nodes.push(result.node);
      cursor = result.nextIndex;
      continue;
    }

    if (isHeading(line)) {
      const heading = parseHeadingBlock(line);

      if (!title) {
        title = heading.text;
      }

      nodes.push(heading);
      cursor += 1;
      continue;
    }

    if (isHorizontalRule(line)) {
      nodes.push({ type: "rule" });
      cursor += 1;
      continue;
    }

    if (isQuoteStart(line)) {
      const result = parseQuoteBlock(lines, cursor);
      nodes.push(result.node);
      cursor = result.nextIndex;
      continue;
    }

    if (getListMarker(line)) {
      const result = parseListBlock(lines, cursor);
      nodes.push(result.node);
      cursor = result.nextIndex;
      continue;
    }

    const result = parseParagraphBlock(lines, cursor);
    nodes.push(result.node);
    cursor = result.nextIndex;
  }

  return {
    title,
    nodes,
  };
}
