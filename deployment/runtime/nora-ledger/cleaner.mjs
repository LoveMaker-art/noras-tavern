/**
 * Universal structured-noise cleaner for Nora Story Ledger v3.
 *
 * Strips reasoning traces, MVU/status blocks, fenced status/code/JSON blocks,
 * heavy-frontend HTML/CSS/SVG/script widgets, and Petals v7 unselected action
 * option boxes while preserving genuine narrative prose.
 */

const DEFAULT_MAX_CLEANED_CHARS = 2400;

const HEAVY_CONTAINER_TAGS = new Set([
  "div",
  "table",
  "details",
  "section",
  "article",
  "header",
  "footer",
  "nav",
  "aside",
  "form",
  "button",
]);

function stripBalancedHeavyHtmlBlocks(input) {
  let text = input;
  // Iterative top-level balanced removal of heavy HTML widget containers
  const openTagRe = /<(div|table|details|section|article|header|footer|nav|aside|form|button)\b([^>]*)>/gi;
  let result = "";
  let pos = 0;

  while (pos < text.length) {
    openTagRe.lastIndex = pos;
    const match = openTagRe.exec(text);
    if (!match) {
      result += text.slice(pos);
      break;
    }
    const tag = match[1].toLowerCase();
    const attrs = match[2] || "";
    const startIdx = match.index;

    // Scan forward for balanced closing tag
    const tokenRe = new RegExp(`<(\\/?)${tag}\\b[^>]*>`, "gi");
    tokenRe.lastIndex = openTagRe.lastIndex;
    let depth = 1;
    let endIdx = -1;
    let tok;
    while ((tok = tokenRe.exec(text)) !== null) {
      if (tok[1] === "/") {
        depth -= 1;
        if (depth === 0) {
          endIdx = tokenRe.lastIndex;
          break;
        }
      } else if (!tok[0].endsWith("/>")) {
        depth += 1;
      }
    }

    if (endIdx === -1) {
      // Unclosed container tag: strip just the tag itself and continue
      result += text.slice(pos, startIdx);
      pos = openTagRe.lastIndex;
      continue;
    }

    const fullBlock = text.slice(startIdx, endIdx);
    const looksLikeWidget =
      tag === "table"
      || tag === "details"
      || tag === "form"
      || tag === "button"
      || /\b(?:class|style|id|data-[a-z0-9_-]+|onclick|role|aria-)\s*=/i.test(attrs)
      || /<(?:table|tr|td|th|span|button|input|progress|meter|style|script|svg|div|ul|ol|li|summary)\b/i.test(fullBlock.slice(match[0].length, -tag.length - 3));

    result += text.slice(pos, startIdx);
    if (looksLikeWidget) {
      result += "\n";
      pos = endIdx;
    } else {
      // Plain unstyled wrapper: strip outer tags, keep inner text
      const inner = fullBlock.slice(match[0].length, fullBlock.length - (`</${tag}>`).length);
      result += `${inner}\n`;
      pos = endIdx;
    }
  }
  return result;
}

function stripTrailingMarkdownOptions(text) {
  const lines = text.split("\n");
  // Trim trailing empty lines
  while (lines.length > 0 && !lines[lines.length - 1].trim()) {
    lines.pop();
  }
  if (lines.length < 2) return text;

  const optionLineRe = /^(?:>\s*)?(?:\[\s*\d+\s*\]|\d+[.)、]|[-*•]\s*(?:\*\*[^*]+\*\*\s*[:：]|\[[^\]]+\])|[A-Da-d][.)、])\s+\S+/;
  const headerRe = /^(?:>\s*)?(?:#{1,4}\s*)?(?:\*{0,2})(?:【?\s*(?:行动选项|可选行动|下一步行动|后续选项|剧情选项|行动建议|你可以选择|选择行动|Options?|Choices?|Next\s+Actions?)\s*】?)(?:\*{0,2})\s*[:：]?\s*$/i;
  const dividerRe = /^(?:---+|___+|\*\*\*+|===+)\s*$/;

  let idx = lines.length - 1;
  let optionCount = 0;
  while (idx >= 0) {
    const line = lines[idx].trim();
    if (!line) {
      if (optionCount > 0) {
        idx -= 1;
        continue;
      }
      break;
    }
    if (optionLineRe.test(line)) {
      optionCount += 1;
      idx -= 1;
      continue;
    }
    break;
  }

  if (optionCount < 2) return text;

  // Check if preceded by an explicit option heading or horizontal rule divider
  let cutIdx = idx + 1;
  let probe = idx;
  while (probe >= 0 && !lines[probe].trim()) probe -= 1;
  let hasHeaderOrDivider = false;
  if (probe >= 0 && headerRe.test(lines[probe].trim())) {
    hasHeaderOrDivider = true;
    cutIdx = probe;
    probe -= 1;
    while (probe >= 0 && !lines[probe].trim()) probe -= 1;
  }
  if (probe >= 0 && dividerRe.test(lines[probe].trim())) {
    hasHeaderOrDivider = true;
    cutIdx = probe;
  }

  if (!hasHeaderOrDivider) {
    return text;
  }

  const kept = lines.slice(0, cutIdx).join("\n").trim();
  // Never wipe out the entire message if it only had a numbered list
  return kept.length >= 8 ? kept : text;
}

export function cleanMessageText(rawText, { maxChars = DEFAULT_MAX_CLEANED_CHARS } = {}) {
  if (typeof rawText !== "string" || !rawText.trim()) return "";
  let text = rawText.replace(/\r\n?/g, "\n");

  // 1. Strip reasoning / thinking blocks (paired & unclosed trailing)
  text = text.replace(/<(?:think|thinking|thought|reasoning)\b[^>]*>[\s\S]*?<\/(?:think|thinking|thought|reasoning)>/gi, "\n");
  text = text.replace(/<(?:think|thinking)\b[^>]*>[\s\S]*$/gi, "\n");

  // 2. Strip MVU, status, variable, and injected memory blocks
  text = text.replace(/<UpdateVariable\b[^>]*>[\s\S]*?<\/UpdateVariable>/gi, "\n");
  text = text.replace(/<UpdateVariable\b[^>]*>[\s\S]*$/gi, "\n");
  text = text.replace(/<StatusPlaceHolderImpl\b[^>]*>[\s\S]*?<\/StatusPlaceHolderImpl>/gi, "\n");
  text = text.replace(/<StatusPlaceHolderImpl\b[^>]*\/?>/gi, "\n");
  text = text.replace(/\[mvu_update\][\s\S]*?\[\/mvu_update\]/gi, "\n");
  text = text.replace(/<StatusData\b[^>]*>[\s\S]*?<\/StatusData>/gi, "\n");
  text = text.replace(/<(?:nora_story_memory|memory_summary)\b[^>]*>[\s\S]*?<\/(?:nora_story_memory|memory_summary)>/gi, "\n");

  // 3. Strip Petals v7 / XML unselected action option boxes
  text = text.replace(/<(?:options|choices|actions|next_actions|plot_options)\b[^>]*>[\s\S]*?<\/(?:options|choices|actions|next_actions|plot_options)>/gi, "\n");
  text = text.replace(/<option\b[^>]*>[\s\S]*?<\/option>/gi, "\n");

  // 4. Strip fenced code / JSON / HTML / CSS / MVU status blocks
  text = text.replace(/```[a-zA-Z0-9_-]*\n[\s\S]*?```/g, "\n");

  // 5. Strip heavy non-prose HTML elements: style, script, svg, iframe, head, template, comments, doctype
  text = text.replace(/<!DOCTYPE[^>]*>/gi, "\n");
  text = text.replace(/<!--[\s\S]*?-->/g, "\n");
  text = text.replace(/<(style|script|svg|iframe|head|template|noscript|canvas)\b[^>]*>[\s\S]*?<\/\1>/gi, "\n");

  // 6. Strip heavy HTML container blocks (nested div/table/details/section widgets)
  text = stripBalancedHeavyHtmlBlocks(text);

  // 7. Strip standalone MVU _.set(...) / JSON stat_data lines
  text = text.replace(/^\s*_\.(?:set|add|assign|unset)\([^)]*\)\s*;?\s*$/gm, "");
  text = text.replace(/^\s*\{\s*"stat_data"\s*:.*\}\s*$/gm, "");

  // 8. Strip remaining inline HTML tags while keeping prose inside simple formatting tags
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<\/(?:p|li|tr|h[1-6])>/gi, "\n");
  text = text.replace(/<\/?(?:p|span|b|strong|i|em|u|s|font|small|big|mark|sub|sup|hr|img|a|ul|ol|li|tr|td|th|thead|tbody|h[1-6]|center|blockquote|pre|code)\b[^>]*>/gi, "");

  // 9. Strip trailing markdown Petals-style unselected action option lists
  text = stripTrailingMarkdownOptions(text);

  // 10. Normalize whitespace & cap length
  text = text
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (maxChars > 0 && text.length > maxChars) {
    text = `${text.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
  }
  return text;
}

export function cleanFloorForSummary(floor, options = {}) {
  if (!floor || typeof floor !== "object") return "";
  if (floor.is_system) return "";
  const cleaned = cleanMessageText(typeof floor.mes === "string" ? floor.mes : "", options);
  if (!cleaned) return "";
  const speaker = typeof floor.name === "string" && floor.name.trim()
    ? floor.name.trim()
    : (floor.is_user ? "玩家" : "角色");
  return `${speaker}：${cleaned}`;
}
