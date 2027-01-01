import { t } from "../i18n";

export interface TextMatchRange {
  start: number;
  end: number;
}

/** Case-insensitive plain-text non-overlapping matches inside a single string. */
export function findTextMatches(text: string, query: string): TextMatchRange[] {
  if (!query || !text) return [];
  const needle = query.toLowerCase();
  const haystack = text.toLowerCase();
  const out: TextMatchRange[] = [];
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, from);
    if (idx < 0) break;
    out.push({ start: idx, end: idx + needle.length });
    from = idx + needle.length;
  }
  return out;
}

interface TextRun {
  node: Text;
  start: number;
  end: number;
}

interface IndexedMatch {
  messageEl: HTMLElement;
  offsetInMessage: number;
  startNode: Text;
  startOffset: number;
  endNode: Text;
  endOffset: number;
}

interface HighlightLike {
  priority?: number;
}

interface HighlightRegistryLike {
  set(name: string, highlight: unknown): void;
  delete(name: string): void;
}

function getHighlightApi(): {
  registry: HighlightRegistryLike;
  HighlightCtor: new (...ranges: Range[]) => HighlightLike;
} | null {
  const cssObj = (globalThis as unknown as { CSS?: { highlights?: HighlightRegistryLike } }).CSS;
  const HighlightCtor = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => HighlightLike }).Highlight;
  if (!cssObj?.highlights || typeof HighlightCtor !== "function") return null;
  return { registry: cssObj.highlights, HighlightCtor };
}

export interface ConversationFindOptions {
  messagesEl: HTMLElement;
  findBar: HTMLElement;
  input: HTMLInputElement;
  countEl: HTMLElement;
  prevBtn: HTMLButtonElement;
  nextBtn: HTMLButtonElement;
  closeBtn: HTMLButtonElement;
  triggerBtn: HTMLButtonElement;
  expandElement: (el: HTMLElement) => void;
  onBeforeOpen?: () => void;
  isGenerating: () => boolean;
  syncChrome: () => void;
  scrollMarginTop: () => number;
  scrollMarginBottom: () => number;
}

export interface ConversationFindController {
  open(initialQuery?: string): void;
  close(restoreFocus?: boolean): boolean;
  isOpen(): boolean;
  next(): void;
  prev(): void;
  refresh(opts?: { scroll?: boolean; forceDuringGeneration?: boolean }): void;
  reset(): void;
  relocalize(): void;
}

const FIND_HIGHLIGHT = "zcode-find";
const FIND_ACTIVE_HIGHLIGHT = "zcode-find-active";

const BLOCK_BOUNDARY_TAGS = new Set([
  "P", "DIV", "LI", "TR", "TD", "TH", "H1", "H2", "H3", "H4", "H5", "H6",
  "PRE", "BLOCKQUOTE", "HR", "BR", "DT", "DD", "SECTION", "ARTICLE",
]);

function isExcludedElement(el: HTMLElement): boolean {
  return (
    el.tagName === "BUTTON" ||
    el.classList.contains("code-toolbar") ||
    el.classList.contains("katex-mathml") ||
    el.classList.contains("msg-actions") ||
    el.classList.contains("reply-meta") ||
    el.getAttribute("aria-hidden") === "true" ||
    el.hidden
  );
}

function searchableRoots(messagesEl: HTMLElement): Array<{ messageEl: HTMLElement; root: HTMLElement }> {
  const roots: Array<{ messageEl: HTMLElement; root: HTMLElement }> = [];
  for (const child of Array.from(messagesEl.children)) {
    if (!(child instanceof HTMLElement)) continue;
    if (child.classList.contains("message") && child.classList.contains("user") && !child.classList.contains("queued")) {
      const body = child.querySelector<HTMLElement>(":scope > .user-body");
      if (body) roots.push({ messageEl: child, root: body });
    } else if (child.classList.contains("message") && child.classList.contains("assistant")) {
      for (const md of Array.from(child.querySelectorAll<HTMLElement>(":scope > .md"))) {
        roots.push({ messageEl: child, root: md });
      }
    }
  }
  return roots;
}

/** Collect block-scoped text segments so inline spans (such as syntax-highlighted
 *  code tokens or bold/code spans) match seamlessly without crossing paragraphs. */
function collectSegments(root: HTMLElement): Array<{ text: string; runs: TextRun[] }> {
  const segments: Array<{ text: string; runs: TextRun[] }> = [];
  let parts: string[] = [];
  let runs: TextRun[] = [];
  let length = 0;

  const flush = () => {
    if (!runs.length) return;
    segments.push({ text: parts.join(""), runs });
    parts = [];
    runs = [];
    length = 0;
  };

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const textNode = node as Text;
      const value = textNode.nodeValue ?? "";
      if (!value) return;
      runs.push({ node: textNode, start: length, end: length + value.length });
      parts.push(value);
      length += value.length;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el !== root && isExcludedElement(el)) return;
    const isBlock = el !== root && BLOCK_BOUNDARY_TAGS.has(el.tagName);
    if (isBlock) flush();
    for (let child = el.firstChild; child; child = child.nextSibling) {
      walk(child);
    }
    if (isBlock) flush();
  };

  walk(root);
  flush();
  return segments;
}

function collectMatches(messagesEl: HTMLElement, query: string): IndexedMatch[] {
  if (!query) return [];
  const matches: IndexedMatch[] = [];
  const offsetsByMessage = new Map<HTMLElement, number>();
  for (const { messageEl, root } of searchableRoots(messagesEl)) {
    for (const segment of collectSegments(root)) {
      const hits = findTextMatches(segment.text, query);
      if (!hits.length) continue;
      let runIdx = 0;
      for (const hit of hits) {
        while (runIdx < segment.runs.length && segment.runs[runIdx].end <= hit.start) runIdx++;
        const startRun = segment.runs[runIdx];
        if (!startRun) continue;
        let endIdx = runIdx;
        while (endIdx < segment.runs.length && segment.runs[endIdx].end < hit.end) endIdx++;
        const endRun = segment.runs[endIdx];
        if (!endRun) continue;
        const offsetInMessage = offsetsByMessage.get(messageEl) ?? 0;
        offsetsByMessage.set(messageEl, offsetInMessage + 1);
        matches.push({
          messageEl,
          offsetInMessage,
          startNode: startRun.node,
          startOffset: hit.start - startRun.start,
          endNode: endRun.node,
          endOffset: hit.end - endRun.start,
        });
      }
    }
  }
  return matches;
}

export function createConversationFind(opts: ConversationFindOptions): ConversationFindController {
  const {
    messagesEl,
    findBar,
    input,
    countEl,
    prevBtn,
    nextBtn,
    closeBtn,
    triggerBtn,
    expandElement,
    onBeforeOpen,
    isGenerating,
    syncChrome,
    scrollMarginTop,
    scrollMarginBottom,
  } = opts;

  let matches: IndexedMatch[] = [];
  let activeIndex = -1;
  let anchor: { messageEl: HTMLElement; offsetInMessage: number } | null = null;
  let returnFocusTo: HTMLElement | null = null;
  let internalExpanding = false;

  function clearHighlights(): void {
    const api = getHighlightApi();
    if (!api) return;
    api.registry.delete(FIND_HIGHLIGHT);
    api.registry.delete(FIND_ACTIVE_HIGHLIGHT);
  }

  function makeRange(match: IndexedMatch): Range | null {
    if (!match.startNode.isConnected || !match.endNode.isConnected) return null;
    const startLen = match.startNode.nodeValue?.length ?? 0;
    const endLen = match.endNode.nodeValue?.length ?? 0;
    if (
      match.startOffset < 0 || match.startOffset > startLen ||
      match.endOffset < 0 || match.endOffset > endLen
    ) return null;
    if (match.startNode === match.endNode && match.startOffset >= match.endOffset) return null;
    const range = document.createRange();
    range.setStart(match.startNode, match.startOffset);
    range.setEnd(match.endNode, match.endOffset);
    return range;
  }

  function paintHighlights(): void {
    const api = getHighlightApi();
    if (!api) return;
    api.registry.delete(FIND_HIGHLIGHT);
    api.registry.delete(FIND_ACTIVE_HIGHLIGHT);
    if (!matches.length) return;
    const baseRanges: Range[] = [];
    let activeRange: Range | null = null;
    for (let i = 0; i < matches.length; i++) {
      const match = matches[i];
      if (match.messageEl.classList.contains("turn-hidden")) continue;
      const range = makeRange(match);
      if (!range) continue;
      if (i === activeIndex) activeRange = range;
      else baseRanges.push(range);
    }
    if (baseRanges.length) {
      const base = new api.HighlightCtor(...baseRanges);
      base.priority = 1;
      api.registry.set(FIND_HIGHLIGHT, base);
    }
    if (activeRange) {
      const active = new api.HighlightCtor(activeRange);
      active.priority = 2;
      api.registry.set(FIND_ACTIVE_HIGHLIGHT, active);
    }
  }

  function paintCount(): void {
    const query = input.value;
    if (!query) {
      countEl.textContent = "";
      countEl.removeAttribute("aria-label");
      countEl.classList.remove("find-count-empty");
      prevBtn.disabled = true;
      nextBtn.disabled = true;
      return;
    }
    if (!matches.length) {
      countEl.textContent = t("无结果");
      countEl.setAttribute("aria-label", t("无结果"));
      countEl.classList.add("find-count-empty");
      prevBtn.disabled = true;
      nextBtn.disabled = true;
      return;
    }
    const current = Math.max(0, activeIndex) + 1;
    countEl.textContent = `${current}/${matches.length}`;
    countEl.setAttribute("aria-label", t("第 {0} 项，共 {1} 项", { 0: current, 1: matches.length }));
    countEl.classList.remove("find-count-empty");
    prevBtn.disabled = false;
    nextBtn.disabled = false;
  }

  function scrollMatchIntoView(match: IndexedMatch): void {
    if (
      match.messageEl.classList.contains("turn-hidden") ||
      match.messageEl.classList.contains("question-collapsed")
    ) {
      internalExpanding = true;
      try {
        expandElement(match.messageEl);
      } finally {
        internalExpanding = false;
      }
    }
    const range = makeRange(match);
    const rect = range?.getBoundingClientRect();
    const targetRect = rect && (rect.height > 0 || rect.width > 0)
      ? rect
      : match.messageEl.getBoundingClientRect();
    const viewport = messagesEl.getBoundingClientRect();
    const safeTop = viewport.top + scrollMarginTop() + 8;
    const safeBottom = viewport.bottom - scrollMarginBottom() - 8;
    if (targetRect.top < safeTop || targetRect.bottom > safeBottom) {
      const targetCenter = targetRect.top + targetRect.height / 2;
      const viewportCenter = safeTop + Math.max(0, safeBottom - safeTop) / 2;
      messagesEl.scrollTop += targetCenter - viewportCenter;
    }
  }

  function selectMatch(index: number, scroll: boolean): void {
    if (!matches.length) {
      activeIndex = -1;
      anchor = null;
      paintCount();
      clearHighlights();
      return;
    }
    const normalized = ((index % matches.length) + matches.length) % matches.length;
    activeIndex = normalized;
    const current = matches[activeIndex];
    anchor = { messageEl: current.messageEl, offsetInMessage: current.offsetInMessage };
    if (scroll) scrollMatchIntoView(current);
    paintCount();
    paintHighlights();
  }

  function refresh(refreshOpts?: { scroll?: boolean; forceDuringGeneration?: boolean }): void {
    if (findBar.hidden || internalExpanding) return;
    if (isGenerating() && !refreshOpts?.forceDuringGeneration) return;
    const query = input.value;
    if (!query) {
      matches = [];
      activeIndex = -1;
      anchor = null;
      paintCount();
      clearHighlights();
      return;
    }
    matches = collectMatches(messagesEl, query);
    if (!matches.length) {
      activeIndex = -1;
      anchor = null;
      paintCount();
      clearHighlights();
      return;
    }
    let nextIndex = -1;
    if (anchor) {
      nextIndex = matches.findIndex(
        m => m.messageEl === anchor!.messageEl && m.offsetInMessage === anchor!.offsetInMessage
      );
    }
    if (nextIndex < 0) nextIndex = 0;
    selectMatch(nextIndex, refreshOpts?.scroll === true);
  }

  function open(initialQuery?: string): void {
    onBeforeOpen?.();
    const wasHidden = findBar.hidden;
    if (wasHidden) {
      const active = document.activeElement;
      returnFocusTo = active instanceof HTMLElement && !findBar.contains(active) ? active : null;
      findBar.hidden = false;
      triggerBtn.setAttribute("aria-expanded", "true");
      syncChrome();
    }
    if (typeof initialQuery === "string" && initialQuery.trim()) {
      input.value = initialQuery;
    }
    input.focus({ preventScroll: true });
    input.select();
    if (input.value) {
      refresh({ scroll: true, forceDuringGeneration: true });
    } else {
      paintCount();
      clearHighlights();
    }
  }

  function close(restoreFocus = true): boolean {
    if (findBar.hidden) return false;
    findBar.hidden = true;
    triggerBtn.setAttribute("aria-expanded", "false");
    matches = [];
    activeIndex = -1;
    anchor = null;
    clearHighlights();
    syncChrome();
    const target = returnFocusTo;
    returnFocusTo = null;
    if (restoreFocus && target?.isConnected) {
      target.focus({ preventScroll: true });
    }
    return true;
  }

  function refreshForStep(delta: 1 | -1): boolean {
    if (!input.value) return false;
    const stale = !matches.length || isGenerating() || matches.some(m => !m.startNode.isConnected || !m.endNode.isConnected);
    if (!stale) return false;
    const prevAnchor = anchor;
    const hadMatches = matches.length > 0;
    matches = collectMatches(messagesEl, input.value);
    if (!matches.length) {
      activeIndex = -1;
      anchor = null;
      paintCount();
      clearHighlights();
      return true;
    }
    let idx = prevAnchor
      ? matches.findIndex(m => m.messageEl === prevAnchor.messageEl && m.offsetInMessage === prevAnchor.offsetInMessage)
      : -1;
    if (idx >= 0 && hadMatches) idx += delta;
    else idx = delta > 0 ? 0 : matches.length - 1;
    selectMatch(idx, true);
    return true;
  }

  function next(): void {
    if (findBar.hidden) return;
    if (refreshForStep(1)) return;
    if (!matches.length) return;
    selectMatch(activeIndex + 1, true);
  }

  function prev(): void {
    if (findBar.hidden) return;
    if (refreshForStep(-1)) return;
    if (!matches.length) return;
    selectMatch(activeIndex - 1, true);
  }

  function reset(): void {
    matches = [];
    activeIndex = -1;
    anchor = null;
    clearHighlights();
    if (!findBar.hidden) paintCount();
  }

  function relocalize(): void {
    findBar.setAttribute("aria-label", t("搜索对话"));
    input.placeholder = t("搜索对话…");
    input.setAttribute("aria-label", t("搜索对话"));
    prevBtn.title = t("上一个匹配");
    prevBtn.setAttribute("aria-label", t("上一个匹配"));
    nextBtn.title = t("下一个匹配");
    nextBtn.setAttribute("aria-label", t("下一个匹配"));
    closeBtn.title = t("关闭搜索");
    closeBtn.setAttribute("aria-label", t("关闭搜索"));
    triggerBtn.title = t("搜索对话");
    triggerBtn.setAttribute("aria-label", t("搜索对话"));
    paintCount();
  }

  input.addEventListener("input", () => {
    anchor = null;
    refresh({ scroll: true, forceDuringGeneration: true });
  });
  input.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (event.shiftKey) prev();
      else next();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  });
  prevBtn.addEventListener("click", prev);
  nextBtn.addEventListener("click", next);
  closeBtn.addEventListener("click", () => close(true));
  triggerBtn.addEventListener("click", () => {
    if (findBar.hidden) open();
    else close(true);
  });

  return {
    open,
    close,
    isOpen: () => !findBar.hidden,
    next,
    prev,
    refresh,
    reset,
    relocalize,
  };
}
