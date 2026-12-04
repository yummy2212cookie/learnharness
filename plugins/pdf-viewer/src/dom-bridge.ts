import { filePathLabel, parsePdfCitationHref } from "./citations.ts";

const PDF_ICON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/></svg>`;
const MIN_SIDE_PANEL_PCT = 28;
const MAX_SIDE_PANEL_PCT = 72;
const CITE_MAP_KEY = "lhpv:zero-hook-cite-map:v1";

export interface AnchorRect {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface PdfCitationEntry {
	path: string;
	page: number;
	text: string;
	label: string;
}

export interface PendingSideQuote {
	sessionId: string;
	path: string;
	page: number;
	text: string;
	anchorRect?: AnchorRect;
}

export interface DomSidePanelHandle {
	container: HTMLElement;
	isConnected(): boolean;
	dispose(): void;
}

/** Extract current session ID from LearnHarness pathname (`/chat/<id>`). */
export function sessionIdFromPathname(pathname: string): string | null {
	const match = /^\/chat\/([^/?#]+)/.exec(pathname.trim());
	if (!match) return null;
	const decoded = decodeURIComponent(match[1]!);
	return decoded && decoded !== "new" ? decoded : null;
}

function encodeCitationPart(value: string): string {
	return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function clampPct(value: number): number {
	return Math.max(MIN_SIDE_PANEL_PCT, Math.min(MAX_SIDE_PANEL_PCT, Math.round(value)));
}

function loadCiteMap(): Record<string, PdfCitationEntry> {
	try {
		const raw = window.localStorage.getItem(CITE_MAP_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw) as unknown;
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, PdfCitationEntry>)
			: {};
	} catch {
		return {};
	}
}

function saveCiteMap(map: Record<string, PdfCitationEntry>): void {
	try {
		const keys = Object.keys(map);
		if (keys.length > 120) {
			for (const old of keys.slice(0, keys.length - 120)) delete map[old];
		}
		window.localStorage.setItem(CITE_MAP_KEY, JSON.stringify(map));
	} catch {
		// ignore storage quota failures
	}
}

function citeKeyFor(path: string, page: number, text: string): string {
	const label = filePathLabel(path);
	return `[${label}, p. ${page}] ${text.replace(/\s+/g, " ").trim()}`;
}

/**
 * 1. Non-covering resizable side panel mounted directly into the active session's
 *    flex row (`[data-session-surface-region].parentElement`) — zero core hooks.
 */
export function mountDomSidePanel(opts: {
	title: string;
	defaultWidthPercent?: number;
	onDetached?: () => void;
}): DomSidePanelHandle | null {
	const surfaceRegion = document.querySelector<HTMLElement>("[data-session-surface-region]");
	const hostRow = surfaceRegion?.parentElement;
	if (!surfaceRegion || !hostRow) return null;

	let widthPct = clampPct(opts.defaultWidthPercent ?? 48);
	let disposed = false;

	const aside = document.createElement("aside");
	aside.setAttribute("role", "region");
	aside.setAttribute("aria-label", opts.title);
	aside.setAttribute("data-plugin-side-panel", "pdf-viewer");
	aside.className = "lhpv-dom-side-panel";
	aside.style.width = `${widthPct}%`;

	const handle = document.createElement("div");
	handle.setAttribute("role", "separator");
	handle.setAttribute("aria-orientation", "vertical");
	handle.setAttribute("aria-label", `Resize ${opts.title}`);
	handle.setAttribute("data-testid", "plugin-side-panel-resize");
	handle.className = "lhpv-dom-side-panel-resize";

	const content = document.createElement("div");
	content.className = "lhpv-dom-side-panel-content";

	aside.append(handle, content);
	hostRow.insertBefore(aside, surfaceRegion);

	const onPointerDown = (event: PointerEvent) => {
		event.preventDefault();
		const bodyRect = hostRow.getBoundingClientRect();
		if (bodyRect.width <= 0) return;
		handle.setAttribute("data-dragging", "true");
		const onMove = (moveEvent: PointerEvent) => {
			const pct = ((bodyRect.right - moveEvent.clientX) / bodyRect.width) * 100;
			widthPct = clampPct(pct);
			aside.style.width = `${widthPct}%`;
		};
		const onUp = () => {
			handle.removeAttribute("data-dragging");
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onUp);
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onUp);
	};
	handle.addEventListener("pointerdown", onPointerDown);

	// Detect navigation away / host unmount so panel cleans up cleanly.
	const observer = new MutationObserver(() => {
		if (!disposed && !aside.isConnected) {
			dispose();
			opts.onDetached?.();
		}
	});
	observer.observe(document.body, { childList: true, subtree: true });

	const dispose = () => {
		if (disposed) return;
		disposed = true;
		observer.disconnect();
		handle.removeEventListener("pointerdown", onPointerDown);
		aside.remove();
	};

	return {
		container: content,
		isConnected: () => !disposed && aside.isConnected,
		dispose,
	};
}

export interface SessionCitationMeta {
	messageId: string;
	label: string;
	file?: string;
	page: number;
	endPage?: number;
	quote?: string;
}

export interface CitationHoverPreview {
	fileName: string;
	title: string;
	titleIsFileName: boolean;
	author?: string;
	year?: string;
	multiplePdfs?: boolean;
	page: number;
	endPage?: number;
	paragraphs: string[];
}

interface PillMeta {
	file?: string;
	page: number;
	endPage?: number;
	quote?: string;
	quoteInferred?: boolean;
}

/**
 * 2 & 3. Enhance inline `#pdf-cite?...` links rendered by Streamdown
 *    (either `<a href="#pdf-cite?...">` or `<button data-streamdown="link">`),
 *    plain/bracketed page references in prose & headings, citation hover preview
 *    cards, clickable `.pdf` FilePathChip spans, and PDF citation chips — zero core hooks.
 */
export function installTranscriptObservers(opts: {
	getSessionId: () => string | null;
	hasSessionPdfs: (sessionId: string) => boolean;
	getSessionCitations: (sessionId: string) => readonly SessionCitationMeta[];
	requestSessionCitations: (sessionId: string) => void;
	getActiveHighlightKey: () => string;
	resolveKey: (sessionId: string, file?: string, page?: number, quote?: string) => string;
	getQuickCitationPreview?: (req: {
		sessionId: string;
		file?: string;
		page: number;
		endPage?: number;
		quote?: string;
	}) => CitationHoverPreview | null;
	loadCitationPreview?: (req: {
		sessionId: string;
		file?: string;
		page: number;
		endPage?: number;
		quote?: string;
	}) => Promise<CitationHoverPreview | null>;
	onOpenCitation: (req: {
		sessionId: string;
		file?: string;
		page: number;
		quote?: string;
		quoteInferred?: boolean;
		contextHint?: string;
	}) => void;
	onOpenFile: (req: { sessionId: string; path: string; page?: number; quote?: string }) => void;
}): { syncActivePills: () => void; scanNow: () => void; dispose: () => void } {
	const citeMap = loadCiteMap();
	const metaByEl = new WeakMap<HTMLElement, PillMeta>();
	const lastRequestedUnquotedCountBySession = new Map<string, number>();

	const normalizePillLabel = (raw: string): string =>
		raw.replace(/[*_`~]+/g, "").replace(/\s+/g, " ").trim().toLowerCase();

	/** Recover the exact verbatim `#pdf-cite?...` href straight from Streamdown's
	 *  rendered `MarkdownA` React fiber when linkSafety renders a `<button>`. */
	const extractStreamdownLinkHref = (el: HTMLElement): string | null => {
		try {
			const fiberKey = Object.keys(el).find((k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"));
			if (!fiberKey) return null;
			let fiber = (el as unknown as Record<string, unknown>)[fiberKey] as
				| { memoizedProps?: Record<string, unknown>; return?: unknown; sibling?: unknown }
				| null
				| undefined;
			for (let depth = 0; depth < 5 && fiber; depth++) {
				const props = fiber.memoizedProps;
				if (props) {
					if (typeof props.href === "string" && props.href.trim().startsWith("#pdf-cite")) {
						return props.href.trim();
					}
					if (typeof props.url === "string" && props.url.trim().startsWith("#pdf-cite")) {
						return props.url.trim();
					}
				}
				const sib = fiber.sibling as { memoizedProps?: Record<string, unknown> } | null | undefined;
				if (sib?.memoizedProps) {
					const sibUrl = sib.memoizedProps.url;
					if (typeof sibUrl === "string" && sibUrl.trim().startsWith("#pdf-cite")) {
						return sibUrl.trim();
					}
				}
				fiber = fiber.return as typeof fiber;
			}
		} catch {
			// Best-effort fiber inspection; fall back cleanly to backend session citations
		}
		return null;
	};

	/** Recover a preceding verbatim quote (including from a previous table cell or blockquote)
	 *  or, for single-page citations when `allowContextFallback` is true, the immediately
	 *  preceding sentence/clause so clicking a single-page citation still highlights the passage. */
	const extractPrecedingQuote = (el: HTMLElement, allowContextFallback = false): string | undefined => {
		try {
			const matchQuotedSpan = (text: string): string | undefined => {
				const quoteRe = /(?:["“]([^"”]{8,260})["”]|„([^“”]{8,260})[“”]|«([^»]{8,260})»)(?:\s*[.,;:!?()[\]]*\s*)$/;
				const m = quoteRe.exec(text.slice(-340));
				const extracted = (m?.[1] ?? m?.[2] ?? m?.[3] ?? "").trim();
				if (extracted && extracted.split(/\s+/).length >= 2) return extracted;
				// Also catch a quoted span anywhere inside a short table cell
				const anyQuoteRe = /(?:["“]([^"”]{12,260})["”]|„([^“”]{12,260})[“”]|«([^»]{12,260})»)/;
				if (text.length <= 360) {
					const m2 = anyQuoteRe.exec(text);
					const ex2 = (m2?.[1] ?? m2?.[2] ?? m2?.[3] ?? "").trim();
					if (ex2 && ex2.split(/\s+/).length >= 3) return ex2;
				}
				return undefined;
			};

			const block = el.closest("p, li, blockquote, td");
			let before = "";
			if (block) {
				const range = document.createRange();
				range.setStart(block, 0);
				range.setEndBefore(el);
				before = range.toString().replace(/\s+/g, " ").trim();

				const quoted = matchQuotedSpan(before);
				if (quoted) return quoted;

				if (block.tagName === "BLOCKQUOTE" && before.length >= 12 && before.length <= 300) {
					const cleaned = before.replace(/^["“„«]+|["”»]+$/g, "").trim();
					if (cleaned.split(/\s+/).length >= 3) return cleaned;
				}

				// Table row pattern: `| 3.1 Vision | „Eine Vision beschreibt...“ | [S. 12] |`
				if (block.tagName === "TD") {
					const prevCell = block.previousElementSibling;
					if (prevCell && prevCell.tagName === "TD") {
						const cellText = (prevCell.textContent ?? "").replace(/\s+/g, " ").trim();
						const cellQuoted = matchQuotedSpan(cellText);
						if (cellQuoted) return cellQuoted;
						if (allowContextFallback && cellText.length >= 14) {
							return cellText.slice(0, 240);
						}
					}
				}
			}

			// Check if the immediately preceding sibling element is a <blockquote>
			const blockHost = el.closest("p, li, div");
			const prev = blockHost?.previousElementSibling;
			if (prev && prev.tagName === "BLOCKQUOTE") {
				const bqText = (prev.textContent ?? "").replace(/\s+/g, " ").trim().replace(/^["“„«]+|["”»]+$/g, "").trim();
				if (bqText.length >= 12 && bqText.length <= 300 && bqText.split(/\s+/).length >= 3) {
					return bqText;
				}
			}

			// Single-page context clause fallback: take the immediately preceding sentence/clause
			if (allowContextFallback && before.length >= 14) {
				const stripped = before
					.replace(/\s*\(\s*(?:vgl\.|siehe|see|cf\.)?\s*$/i, "")
					.replace(/[\s([,:;—–-]+$/, "")
					.trim();
				// Take the last sentence (after `. `, `! `, `? `, or `; `)
				const tail = stripped.slice(-240);
				const splitIdx = Math.max(tail.lastIndexOf(". "), tail.lastIndexOf("! "), tail.lastIndexOf("? "));
				const clause = (splitIdx >= 0 && tail.length - splitIdx > 22 ? tail.slice(splitIdx + 2) : tail).trim();
				if (clause.length >= 14 && clause.split(/\s+/).length >= 3) {
					return clause;
				}
			}
		} catch {
			// ignore DOM range errors
		}
		return undefined;
	};

	const findCiteEntryForText = (text: string): PdfCitationEntry | null => {
		const cleaned = text.replace(/\s+/g, " ").trim();
		const fresh = loadCiteMap();
		Object.assign(citeMap, fresh);
		if (citeMap[cleaned]) return citeMap[cleaned]!;
		for (const entry of Object.values(citeMap)) {
			if (cleaned.includes(entry.text.slice(0, 48)) && cleaned.includes(entry.label)) return entry;
		}
		// Fallback parse of `[filename.pdf, p. N] quote`
		const m = /^\[([^[\]]+\.pdf),\s*p\.\s*(\d+)\]\s*(.+)$/i.exec(cleaned);
		if (m) {
			return { path: m[1]!.trim(), page: Number.parseInt(m[2]!, 10) || 1, text: m[3]!.trim(), label: m[1]!.trim() };
		}
		return null;
	};

	const parseLabelFallback = (label: string): { file?: string; page: number; endPage?: number } | null => {
		const cleaned = label.trim().replace(/^(?:vgl\.|siehe|see|cf\.)\s+/i, "");
		const withFile =
			/^([^,\]]+\.pdf)\s*,\s*(?:pp?\.|pages?|S\.|Seiten?|pág(?:s)?\.)\s*(\d{1,5})(?:\s*[–-]\s*(\d{1,5}))?/i.exec(cleaned);
		if (withFile) {
			const page = Number.parseInt(withFile[2]!, 10);
			const end = withFile[3] ? Number.parseInt(withFile[3], 10) : undefined;
			return { file: withFile[1]!.trim(), page, ...(end && end > page ? { endPage: end } : {}) };
		}
		const bare =
			/^(?:pp?\.|pages?|S\.|Seiten?|pág(?:s)?\.)\s*(\d{1,5})(?:\s*[–-]\s*(\d{1,5}))?/i.exec(cleaned);
		if (bare) {
			const page = Number.parseInt(bare[1]!, 10);
			const end = bare[2] ? Number.parseInt(bare[2], 10) : undefined;
			return { page, ...(end && end > page ? { endPage: end } : {}) };
		}
		return null;
	};

	const applyPillPresentation = (
		el: HTMLElement,
		rawText: string,
		meta: PillMeta,
		sessionId: string | null,
	) => {
		metaByEl.set(el, meta);
		if (el.dataset.lhpvEnhanced !== "1") {
			el.dataset.lhpvEnhanced = "1";
			el.className = "lhpv-cite-pill";
			el.setAttribute("data-testid", "pdf-citation-pill");
			if (el.tagName === "A") el.setAttribute("role", "button");

			const icon = document.createElement("span");
			icon.className = "lhpv-cite-pill-icon";
			icon.setAttribute("aria-hidden", "true");
			icon.innerHTML = PDF_ICON_SVG;

			const label = document.createElement("span");
			label.className = "lhpv-cite-pill-label";
			label.textContent = rawText || `p. ${meta.page}`;

			el.replaceChildren(icon, label);
		}
		if (meta.file) el.setAttribute("data-pdf-file", meta.file);
		el.setAttribute("data-pdf-page", String(meta.page));
		if (meta.quote) el.setAttribute("data-pdf-quote", meta.quote);
		const ariaLabel = meta.quote && !meta.quoteInferred
			? `${meta.file ? `${filePathLabel(meta.file)}, ` : ""}p. ${meta.page} — “${meta.quote}”`
			: `${meta.file ? `${filePathLabel(meta.file)}, ` : ""}p. ${meta.page}`;
		el.setAttribute("aria-label", ariaLabel);
		// Suppress native browser title tooltip so our rich citation hover card owns hover preview
		if (opts.getQuickCitationPreview || opts.loadCitationPreview) {
			el.removeAttribute("title");
		} else {
			el.title = ariaLabel;
		}

		const activeKey = opts.getActiveHighlightKey();
		const myKey = sessionId ? opts.resolveKey(sessionId, meta.file, meta.page, meta.quote) : "";
		el.setAttribute("data-active", activeKey && activeKey === myKey ? "true" : "false");
	};

	const enhanceLink = (anchor: HTMLAnchorElement, sessionId: string | null) => {
		const href = anchor.getAttribute("href") ?? "";
		const parsed = parsePdfCitationHref(href);
		if (!parsed) return;
		const inferred = !parsed.quote ? extractPrecedingQuote(anchor) : undefined;
		applyPillPresentation(
			anchor,
			(anchor.textContent ?? "").trim() || `p. ${parsed.page}`,
			{
				file: parsed.file,
				page: parsed.page,
				...(parsed.endPage ? { endPage: parsed.endPage } : {}),
				quote: parsed.quote ?? inferred,
				...(inferred ? { quoteInferred: true } : {}),
			},
			sessionId,
		);
	};

	const enhanceStreamdownButtons = (sessionId: string | null) => {
		const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-streamdown="link"]'));
		if (buttons.length === 0) return;
		const sessionCitations = sessionId ? opts.getSessionCitations(sessionId) : [];
		const used = new Set<number>();
		let unresolvedCount = 0;

		for (const btn of buttons) {
			const msgEl = btn.closest<HTMLElement>("[data-source-message-id]");
			const messageId = msgEl?.dataset.sourceMessageId ?? "";
			const rawLabel = (btn.dataset.lhpvRawLabel ?? btn.textContent ?? "").trim();
			if (!rawLabel) continue;
			btn.dataset.lhpvRawLabel = rawLabel;

			// 1. Direct zero-latency recovery from Streamdown's own MarkdownA React fiber
			const fiberHref = extractStreamdownLinkHref(btn);
			if (fiberHref) {
				const parsed = parsePdfCitationHref(fiberHref);
				if (parsed) {
					const inferred = !parsed.quote ? extractPrecedingQuote(btn) : undefined;
					applyPillPresentation(
						btn,
						rawLabel,
						{
							file: parsed.file,
							page: parsed.page,
							...(parsed.endPage ? { endPage: parsed.endPage } : {}),
							quote: parsed.quote ?? inferred,
							...(inferred ? { quoteInferred: true } : {}),
						},
						sessionId,
					);
					continue;
				}
			}

			// 2. Match backend session citation (covers send_to_user, text blocks, tool calls, sideChats)
			const normRawLabel = normalizePillLabel(rawLabel);
			let matchedIdx = -1;
			for (let i = 0; i < sessionCitations.length; i++) {
				if (used.has(i)) continue;
				const c = sessionCitations[i]!;
				if (
					(c.label === rawLabel || normalizePillLabel(c.label) === normRawLabel) &&
					(!messageId || !c.messageId || c.messageId === messageId)
				) {
					matchedIdx = i;
					break;
				}
			}
			if (matchedIdx >= 0) {
				used.add(matchedIdx);
				const c = sessionCitations[matchedIdx]!;
				const inferred = !c.quote ? extractPrecedingQuote(btn) : undefined;
				applyPillPresentation(
					btn,
					rawLabel,
					{
						file: c.file,
						page: c.page,
						...(c.endPage ? { endPage: c.endPage } : {}),
						quote: c.quote ?? inferred,
						...(inferred ? { quoteInferred: true } : {}),
					},
					sessionId,
				);
				continue;
			}

			// 3. Optimistic label fallback while streaming / before backend fetch completes
			const fallback = parseLabelFallback(rawLabel);
			if (fallback) {
				unresolvedCount++;
				const inferred = extractPrecedingQuote(btn);
				applyPillPresentation(
					btn,
					rawLabel,
					{
						...fallback,
						...(inferred ? { quote: inferred, quoteInferred: true } : {}),
					},
					sessionId,
				);
			}
		}

		if (sessionId && unresolvedCount > 0) {
			const prev = lastRequestedUnquotedCountBySession.get(sessionId) ?? 0;
			if (unresolvedCount !== prev) {
				lastRequestedUnquotedCountBySession.set(sessionId, unresolvedCount);
				opts.requestSessionCitations(sessionId);
			}
		}
	};

	const enhancePdfChip = (chip: HTMLElement) => {
		if (chip.closest("[contenteditable='true']")) return;
		const title = chip.getAttribute("title") ?? "";
		if (!/\.pdf$/i.test(title.trim())) return;
		if (chip.dataset.lhpvFileChip === "1") return;
		chip.dataset.lhpvFileChip = "1";
		chip.classList.add("lhpv-pdf-file-chip");
		chip.setAttribute("tabindex", "0");
		chip.setAttribute("aria-label", `Open in PDF Viewer: ${filePathLabel(title)}`);
	};

	const enhanceComposerPdfCitationChip = (chip: HTMLElement) => {
		const btn = chip.querySelector<HTMLButtonElement>("button[title]");
		if (!btn) return;
		const entry = findCiteEntryForText(btn.title);
		if (!entry) return;
		if (chip.dataset.lhpvPdfCite === "1") return;
		chip.dataset.lhpvPdfCite = "1";
		const svg = btn.querySelector("svg");
		if (svg) {
			svg.style.color = "var(--lh-accent, #60a5fa)";
		}
	};

	const upgradePlainTextCitations = (sessionId: string | null) => {
		if (!sessionId || !opts.hasSessionPdfs(sessionId)) return;
		// Avoid mutating text nodes while the assistant is actively streaming a response
		if (document.querySelector('[data-testid="stop-button"], [aria-label="Stop generating"]')) return;

		const containers = document.querySelectorAll<HTMLElement>(
			'.lh-source-passage :is(p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th), [data-testid="side-helper-message"] :is(p, li, h1, h2, h3, h4, h5, h6, blockquote), .lh-prose :is(p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th)',
		);
		// Match:
		// 1. Raw unescaped `[label](#pdf-cite?...)`
		// 2. Parenthetical `(p. 13)`, `(page 72-73)`, `(S. 13)`, `(file.pdf, p. 13)`, `(vgl. S. 13 f.)`
		// 3. Square-bracketed `[page 72-73]`, `[p. 13]`, `[S. 13-14]`, `[file.pdf, page 72-73]` (not followed by `(`)
		// 4. Unbracketed inline page references: `p. 5`, `pp. 5–6`, `page 12`, `pages 12-14`, `S. 13`, `Seite 13`, `PDF-S. 12–14`, `Skriptseiten 13–15`
		const combinedRe =
			/\[([^\]]+)\]\((#pdf-cite\?[^)\r\n]+)\)|\((?:(?:vgl\.|siehe|see|cf\.)\s+)?([^()\r\n]*?\.pdf\s*,\s*)?(?:PDF-S\.|Skriptseiten?|pp?\.|pages?|S\.|Seiten?|pág(?:s)?\.)\s*(\d{1,5})(?:\s*[–-]\s*(\d{1,5}))?(?:\s*ff?\.)?\)|\[(?:(?:vgl\.|siehe|see|cf\.)\s+)?([^[\]\r\n]*?\.pdf\s*,\s*)?(?:PDF-S\.|Skriptseiten?|pp?\.|pages?|S\.|Seiten?|pág(?:s)?\.)\s*(\d{1,5})(?:\s*[–-]\s*(\d{1,5}))?(?:\s*ff?\.)?\](?!\()|(?<![A-Za-z0-9ÄÖÜäöüß])(?:(PDF-S\.|Skriptseiten?|Seiten?|pages?|pp?\.|S\.)\s*(\d{1,5})(?:\s*[–-]\s*(\d{1,5}))?(?:\s*ff?\.)?)(?![A-Za-z0-9ÄÖÜäöüß])/gi;
		const quickCheckRe =
			/(?:PDF-S\.|Skriptseiten?|Seiten?|pages?|pp?\.|S\.|pág(?:s)?\.)\s*\d/i;

		for (const container of containers) {
			if (container.closest(".is-user, [contenteditable='true']")) continue;
			if (container.dataset.lhpvTextScanned === container.textContent) continue;
			const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
			const textNodes: Text[] = [];
			for (let n = walker.nextNode(); n; n = walker.nextNode()) {
				const parent = n.parentElement;
				if (!parent) continue;
				if (parent.closest("code, pre, .katex, a, button, [data-testid='pdf-citation-pill']")) continue;
				if (n.nodeValue && (n.nodeValue.includes("#pdf-cite?") || quickCheckRe.test(n.nodeValue))) {
					textNodes.push(n as Text);
				}
			}

			for (const textNode of textNodes) {
				const raw = textNode.nodeValue ?? "";
				combinedRe.lastIndex = 0;
				let lastIndex = 0;
				let match: RegExpExecArray | null;
				const frag = document.createDocumentFragment();
				let replaced = false;

				while ((match = combinedRe.exec(raw)) !== null) {
					const fullMatch = match[0];
					const start = match.index;
					let label: string;
					let meta: PillMeta | null = null;

					if (match[1] && match[2]) {
						// Unescaped raw markdown `#pdf-cite?...` link
						const rawHref = match[2].trim();
						const qIdx = rawHref.indexOf("?");
						const parsed = parsePdfCitationHref(
							qIdx >= 0 ? `#pdf-cite?${rawHref.slice(qIdx + 1).replace(/\s+/g, "+")}` : rawHref,
						);
						if (!parsed) continue;
						label = match[1].trim();
						meta = {
							file: parsed.file,
							page: parsed.page,
							...(parsed.endPage ? { endPage: parsed.endPage } : {}),
							quote: parsed.quote,
						};
					} else if (match[4] || match[7]) {
						// Plain parenthetical `(p. 13)` or square-bracketed `[page 72-73]`
						const pageRaw = match[4] ?? match[7]!;
						const endRaw = match[5] ?? match[8];
						const fileMatch = match[3] ?? match[6];
						const page = Number.parseInt(pageRaw, 10);
						if (!Number.isFinite(page) || page < 1) continue;
						const endParsed = endRaw ? Number.parseInt(endRaw, 10) : undefined;
						const endPage = endParsed !== undefined && Number.isFinite(endParsed) && endParsed > page ? endParsed : undefined;
						const fileRaw = fileMatch?.replace(/,\s*$/, "").trim();
						label = fullMatch.slice(1, -1).trim();
						meta = { ...(fileRaw ? { file: fileRaw } : {}), page, ...(endPage ? { endPage } : {}) };
					} else if (match[10]) {
						// Unbracketed inline page reference (e.g. `page 12`, `S. 13`, `PDF-S. 12–14`, `Seite 13`)
						const prefixBefore = raw.slice(Math.max(0, start - 20), start);
						// Skip explicit printed-page parentheticals like `(gedruckte Seiten 6–8)` / `(printed p. 6)`
						if (/(?:gedruckt(?:e|en)?|printed|book)\s*$/i.test(prefixBefore)) continue;
						const marker = match[9] ?? "";
						// Require uppercase `S.` or lowercase `p.`/`pp.` (skip stray lowercase `s. 1` unless preceded by whitespace/start)
						if (marker === "s." && start > 0 && !/[\s([]/.test(raw[start - 1]!)) continue;
						const page = Number.parseInt(match[10], 10);
						if (!Number.isFinite(page) || page < 1) continue;
						const endParsed = match[11] ? Number.parseInt(match[11], 10) : undefined;
						const endPage = endParsed !== undefined && Number.isFinite(endParsed) && endParsed > page ? endParsed : undefined;
						label = fullMatch.trim();
						meta = { page, ...(endPage ? { endPage } : {}) };
					} else {
						continue;
					}

					if (start > lastIndex) {
						frag.appendChild(document.createTextNode(raw.slice(lastIndex, start)));
					}
					const btn = document.createElement("button");
					btn.type = "button";
					applyPillPresentation(btn, label, meta, sessionId);
					frag.appendChild(btn);
					lastIndex = start + fullMatch.length;
					replaced = true;
				}

				if (replaced) {
					if (lastIndex < raw.length) {
						frag.appendChild(document.createTextNode(raw.slice(lastIndex)));
					}
					textNode.replaceWith(frag);
				}
			}
			container.dataset.lhpvTextScanned = container.textContent ?? "";
		}
	};

	/** Recover `#pdf-cite?...` links that rehype-harden rendered as `<span class="text-gray-500">label [blocked]</span>`
	 *  when an LLM forgot to percent-encode a non-ASCII character (e.g. German umlaut) in the fragment. */
	const upgradeBlockedCitationSpans = (sessionId: string | null) => {
		if (!sessionId || !opts.hasSessionPdfs(sessionId)) return;
		const spans = document.querySelectorAll<HTMLSpanElement>(
			".lh-source-passage span.text-gray-500, [data-testid='side-helper-message'] span.text-gray-500",
		);
		if (spans.length === 0) return;
		const sessionCitations = opts.getSessionCitations(sessionId);
		for (const span of spans) {
			if (span.dataset.lhpvEnhanced === "1") continue;
			const raw = (span.textContent ?? "").trim();
			if (!raw.endsWith("[blocked]")) continue;
			const cleanLabel = raw.replace(/\s*\[blocked\]\s*$/, "").trim();
			if (!cleanLabel) continue;
			const normLabel = normalizePillLabel(cleanLabel);
			const msgId = span.closest<HTMLElement>("[data-source-message-id]")?.dataset.sourceMessageId ?? "";
			const matched = sessionCitations.find(
				(c) =>
					(!msgId || !c.messageId || c.messageId === msgId) &&
					(c.label === cleanLabel || normalizePillLabel(c.label) === normLabel),
			);
			const fallback = matched ? null : parseLabelFallback(cleanLabel);
			if (!matched && !fallback) continue;
			const meta: PillMeta = matched
				? {
						file: matched.file,
						page: matched.page,
						...(matched.endPage ? { endPage: matched.endPage } : {}),
						quote: matched.quote ?? extractPrecedingQuote(span),
						...(!matched.quote ? { quoteInferred: true } : {}),
					}
				: {
						...fallback!,
						...(extractPrecedingQuote(span) ? { quote: extractPrecedingQuote(span), quoteInferred: true } : {}),
					};
			span.dataset.lhpvRawLabel = cleanLabel;
			span.setAttribute("role", "button");
			span.setAttribute("tabindex", "0");
			applyPillPresentation(span, cleanLabel, meta, sessionId);
		}
	};

	const scan = () => {
		const sessionId = opts.getSessionId();
		const links = document.querySelectorAll<HTMLAnchorElement>('a[href^="#pdf-cite?"]');
		for (const a of links) enhanceLink(a, sessionId);

		enhanceStreamdownButtons(sessionId);
		upgradeBlockedCitationSpans(sessionId);
		upgradePlainTextCitations(sessionId);

		const pdfChips = document.querySelectorAll<HTMLElement>('[data-session-find-root] span[role="img"][title]');
		for (const chip of pdfChips) enhancePdfChip(chip);

		const citeChips = document.querySelectorAll<HTMLElement>('[data-testid="citation-chip"]');
		for (const chip of citeChips) enhanceComposerPdfCitationChip(chip);
	};

	const syncActivePills = () => {
		const sessionId = opts.getSessionId();
		const activeKey = opts.getActiveHighlightKey();
		const pills = document.querySelectorAll<HTMLElement>('[data-testid="pdf-citation-pill"]');
		for (const pill of pills) {
			const meta = metaByEl.get(pill);
			if (!meta || !sessionId) {
				pill.setAttribute("data-active", "false");
				continue;
			}
			const myKey = opts.resolveKey(sessionId, meta.file, meta.page, meta.quote);
			pill.setAttribute("data-active", activeKey && activeKey === myKey ? "true" : "false");
		}
	};

	// ── Anara-style Citation Hover Preview Card ──────────────────────────────
	let hoverCardEl: HTMLDivElement | null = null;
	let hoveredPill: HTMLElement | null = null;
	let hoverOpenTimer = 0;
	let hoverCloseTimer = 0;
	let hoverLoadSeq = 0;

	const hideHoverCard = () => {
		window.clearTimeout(hoverOpenTimer);
		window.clearTimeout(hoverCloseTimer);
		hoverOpenTimer = 0;
		hoverCloseTimer = 0;
		hoverLoadSeq++;
		hoveredPill = null;
		if (hoverCardEl) {
			hoverCardEl.remove();
			hoverCardEl = null;
		}
	};

	const scheduleHideHoverCard = () => {
		window.clearTimeout(hoverOpenTimer);
		hoverOpenTimer = 0;
		window.clearTimeout(hoverCloseTimer);
		hoverCloseTimer = window.setTimeout(hideHoverCard, 160);
	};

	const positionHoverCard = (card: HTMLDivElement, pill: HTMLElement) => {
		const rect = pill.getBoundingClientRect();
		const margin = 12;
		const cardWidth = Math.min(352, window.innerWidth - margin * 2);
		card.style.width = `${cardWidth}px`;
		const cardHeight = card.offsetHeight || 160;

		let left = rect.left + rect.width / 2 - cardWidth / 2;
		left = Math.max(margin, Math.min(window.innerWidth - margin - cardWidth, left));

		let top = rect.top - cardHeight - 8;
		if (top < margin) {
			top = Math.min(window.innerHeight - margin - cardHeight, rect.bottom + 8);
		}
		top = Math.max(margin, top);

		card.style.left = `${Math.round(left)}px`;
		card.style.top = `${Math.round(top)}px`;
	};

	const renderHoverCardContent = (
		card: HTMLDivElement,
		preview: CitationHoverPreview,
		onOpen: () => void,
	) => {
		card.replaceChildren();

		const titleEl = document.createElement("div");
		titleEl.className = "lhpv-cite-hover-title";
		titleEl.textContent = preview.title;

		const metaParts: string[] = [];
		if (preview.author) metaParts.push(preview.author);
		if (preview.year) metaParts.push(preview.year);
		if (!preview.titleIsFileName && (preview.multiplePdfs || (!preview.author && !preview.year))) {
			metaParts.push(preview.fileName);
		}
		const pageLabel =
			preview.endPage && preview.endPage > preview.page
				? `pp. ${preview.page}–${preview.endPage}`
				: `p. ${preview.page}`;
		metaParts.push(pageLabel);

		const metaEl = document.createElement("div");
		metaEl.className = "lhpv-cite-hover-meta";
		metaEl.textContent = metaParts.join(" · ");

		card.append(titleEl, metaEl);

		if (preview.paragraphs.length > 0) {
			const bodyEl = document.createElement("div");
			bodyEl.className = "lhpv-cite-hover-body";
			for (const para of preview.paragraphs.slice(0, 2)) {
				const p = document.createElement("p");
				p.className = "lhpv-cite-hover-para";
				p.textContent = para;
				bodyEl.appendChild(p);
			}
			card.appendChild(bodyEl);
		}

		const footerEl = document.createElement("div");
		footerEl.className = "lhpv-cite-hover-footer";

		const openBtn = document.createElement("button");
		openBtn.type = "button";
		openBtn.className = "lhpv-cite-hover-open";
		openBtn.textContent = `Open page ${preview.page}`;
		openBtn.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			hideHoverCard();
			onOpen();
		});

		footerEl.appendChild(openBtn);
		card.appendChild(footerEl);
	};

	const resolvePillMeta = (citePill: HTMLElement): PillMeta | null => {
		const parsedAnchor =
			citePill instanceof HTMLAnchorElement ? parsePdfCitationHref(citePill.getAttribute("href") ?? "") : null;
		let meta: PillMeta | null =
			metaByEl.get(citePill) ??
			(parsedAnchor
				? {
						file: parsedAnchor.file,
						page: parsedAnchor.page,
						...(parsedAnchor.endPage ? { endPage: parsedAnchor.endPage } : {}),
						quote: parsedAnchor.quote,
					}
				: null);
		if (meta && (!meta.quote || meta.quoteInferred)) {
			const fiberHref = extractStreamdownLinkHref(citePill);
			const parsed = fiberHref ? parsePdfCitationHref(fiberHref) : null;
			if (parsed?.quote) {
				meta = {
					file: parsed.file ?? meta.file,
					page: parsed.page,
					...(parsed.endPage ? { endPage: parsed.endPage } : meta.endPage ? { endPage: meta.endPage } : {}),
					quote: parsed.quote,
				};
				metaByEl.set(citePill, meta);
			} else {
				// Also check cached backend session citations by messageId + label + page
				const sid = opts.getSessionId();
				const rawLabel = (citePill.dataset.lhpvRawLabel ?? citePill.textContent ?? "").trim();
				const normLabel = normalizePillLabel(rawLabel);
				const msgId = citePill.closest<HTMLElement>("[data-source-message-id]")?.dataset.sourceMessageId ?? "";
				const backendMatch = sid
					? opts.getSessionCitations(sid).find(
							(c) =>
								Boolean(c.quote) &&
								c.page === meta!.page &&
								(!msgId || !c.messageId || c.messageId === msgId) &&
								(c.label === rawLabel || normalizePillLabel(c.label) === normLabel),
						)
					: undefined;
				if (backendMatch?.quote) {
					meta = {
						file: backendMatch.file ?? meta.file,
						page: backendMatch.page,
						...(backendMatch.endPage ? { endPage: backendMatch.endPage } : meta.endPage ? { endPage: meta.endPage } : {}),
						quote: backendMatch.quote,
					};
					metaByEl.set(citePill, meta);
				} else if (!meta.quote) {
					// For single-page citations without an explicit &quote=..., also infer from the preceding sentence/cell.
					// For page ranges (endPage > page), skip broad guessing so range jumps stay clean.
					const isSinglePage = !(meta.endPage && meta.endPage > meta.page);
					const inferred = extractPrecedingQuote(citePill, isSinglePage);
					if (inferred) {
						meta = { ...meta, quote: inferred, quoteInferred: true };
						metaByEl.set(citePill, meta);
					}
				}
			}
		}
		return meta;
	};

	const showHoverCardForPill = (pill: HTMLElement) => {
		const sessionId = opts.getSessionId();
		if (!sessionId) return;
		const meta = resolvePillMeta(pill);
		if (!meta) return;

		hoveredPill = pill;
		const seq = ++hoverLoadSeq;

		const openAction = () => {
			const contextHint = extractPrecedingQuote(pill, true);
			opts.onOpenCitation({
				sessionId,
				file: meta.file,
				page: meta.page,
				quote: meta.quote,
				...(meta.quoteInferred ? { quoteInferred: true } : {}),
				...(contextHint ? { contextHint } : {}),
			});
		};

		const quick: CitationHoverPreview = opts.getQuickCitationPreview?.({
			sessionId,
			file: meta.file,
			page: meta.page,
			endPage: meta.endPage,
			quote: meta.quote,
		}) ?? {
			fileName: meta.file ? filePathLabel(meta.file) : "PDF document",
			title: meta.file ? filePathLabel(meta.file) : "PDF document",
			titleIsFileName: true,
			page: meta.page,
			endPage: meta.endPage,
			paragraphs: meta.quote ? [meta.quote] : [],
		};

		if (!hoverCardEl) {
			hoverCardEl = document.createElement("div");
			hoverCardEl.className = "lhpv-cite-hover-card";
			hoverCardEl.setAttribute("role", "tooltip");
			hoverCardEl.setAttribute("data-testid", "pdf-citation-hover-card");
			hoverCardEl.addEventListener("mouseenter", () => {
				window.clearTimeout(hoverCloseTimer);
				hoverCloseTimer = 0;
			});
			hoverCardEl.addEventListener("mouseleave", scheduleHideHoverCard);
			document.body.appendChild(hoverCardEl);
		}

		renderHoverCardContent(hoverCardEl, quick, openAction);
		positionHoverCard(hoverCardEl, pill);

		if (opts.loadCitationPreview) {
			void opts
				.loadCitationPreview({
					sessionId,
					file: meta.file,
					page: meta.page,
					endPage: meta.endPage,
					quote: meta.quote,
				})
				.then((full) => {
					if (!full || seq !== hoverLoadSeq || hoveredPill !== pill || !hoverCardEl?.isConnected) return;
					renderHoverCardContent(hoverCardEl, full, openAction);
					positionHoverCard(hoverCardEl, pill);
				})
				.catch(() => {});
		}
	};

	const onMouseOver = (event: MouseEvent) => {
		if (!opts.getQuickCitationPreview && !opts.loadCitationPreview) return;
		const target = event.target instanceof Element ? event.target : null;
		const pill = target?.closest<HTMLElement>('[data-testid="pdf-citation-pill"]');
		if (!pill) return;
		window.clearTimeout(hoverCloseTimer);
		hoverCloseTimer = 0;
		if (hoveredPill === pill && hoverCardEl?.isConnected) return;
		window.clearTimeout(hoverOpenTimer);
		hoverOpenTimer = window.setTimeout(() => {
			hoverOpenTimer = 0;
			if (pill.isConnected) showHoverCardForPill(pill);
		}, 140);
	};

	const onMouseOut = (event: MouseEvent) => {
		const target = event.target instanceof Element ? event.target : null;
		const pill = target?.closest<HTMLElement>('[data-testid="pdf-citation-pill"]');
		if (!pill) return;
		const related = event.relatedTarget instanceof Element ? event.relatedTarget : null;
		if (related && (pill.contains(related) || hoverCardEl?.contains(related))) return;
		scheduleHideHoverCard();
	};

	const onWindowScroll = () => {
		if (hoverCardEl) hideHoverCard();
	};

	const onClick = (event: MouseEvent) => {
		const target = event.target instanceof Element ? event.target : null;
		if (!target) return;
		const sessionId = opts.getSessionId();
		if (!sessionId) return;

		// 1. Inline `#pdf-cite?...` pill (Streamdown <button data-streamdown="link"> or <a href="#pdf-cite?...">)
		const citePill = target.closest<HTMLElement>('[data-testid="pdf-citation-pill"], a[href^="#pdf-cite?"]');
		if (citePill) {
			hideHoverCard();
			const meta = resolvePillMeta(citePill);
			if (meta) {
				event.preventDefault();
				event.stopPropagation();
				event.stopImmediatePropagation();
				const contextHint = extractPrecedingQuote(citePill, true);
				opts.onOpenCitation({
					sessionId,
					file: meta.file,
					page: meta.page,
					quote: meta.quote,
					...(meta.quoteInferred ? { quoteInferred: true } : {}),
					...(contextHint ? { contextHint } : {}),
				});
				return;
			}
		}

		// 2. Attached `.pdf` FilePathChip in transcript
		const pdfChip = target.closest<HTMLElement>('[data-lhpv-file-chip="1"]');
		if (pdfChip && !pdfChip.closest("[contenteditable='true']")) {
			const title = pdfChip.getAttribute("title")?.trim();
			if (title && /\.pdf$/i.test(title)) {
				event.preventDefault();
				event.stopPropagation();
				opts.onOpenFile({ sessionId, path: title, page: 1 });
				return;
			}
		}

		// 3. Clicking a PDF-originated CitationChip in the composer (not its pencil edit button)
		const citeChip = target.closest<HTMLElement>('[data-testid="citation-chip"][data-lhpv-pdf-cite="1"]');
		if (citeChip && citeChip.closest("[contenteditable='true']")) {
			const clickedBtn = target.closest<HTMLButtonElement>("button");
			const labelBtn = citeChip.querySelector<HTMLButtonElement>("button[title]");
			if (clickedBtn && clickedBtn === labelBtn) {
				const entry = findCiteEntryForText(labelBtn.title);
				if (entry) {
					event.preventDefault();
					event.stopPropagation();
					opts.onOpenFile({ sessionId, path: entry.path, page: entry.page, quote: entry.text });
					return;
				}
			}
		}

		// 4. Clicking "Go to source" inside a sent transcript CitationQuoteCard for a PDF citation
		const quoteCard = target.closest<HTMLElement>('[data-testid="citation-quote-card"]');
		if (quoteCard) {
			const btn = target.closest<HTMLButtonElement>("button");
			if (btn && (btn.textContent ?? "").includes("Go to source")) {
				const quoteText = quoteCard.querySelector("blockquote")?.textContent ?? "";
				const entry = findCiteEntryForText(quoteText);
				if (entry) {
					event.preventDefault();
					event.stopPropagation();
					opts.onOpenFile({ sessionId, path: entry.path, page: entry.page, quote: entry.text });
					return;
				}
			}
		}
	};

	const onKeyDown = (event: KeyboardEvent) => {
		if (event.key === "Escape" && hoverCardEl) {
			hideHoverCard();
			return;
		}
		if (event.key !== "Enter" && event.key !== " ") return;
		const target = event.target instanceof HTMLElement ? event.target : null;
		if (!target || target.dataset.lhpvFileChip !== "1") return;
		const sessionId = opts.getSessionId();
		const title = target.getAttribute("title")?.trim();
		if (sessionId && title && /\.pdf$/i.test(title)) {
			event.preventDefault();
			opts.onOpenFile({ sessionId, path: title, page: 1 });
		}
	};

	let rafId = 0;
	const scheduleScan = () => {
		if (rafId) return;
		rafId = window.requestAnimationFrame(() => {
			rafId = 0;
			scan();
		});
	};

	const observer = new MutationObserver(scheduleScan);
	observer.observe(document.body, { childList: true, subtree: true });
	document.addEventListener("click", onClick, true);
	document.addEventListener("keydown", onKeyDown, true);
	document.addEventListener("mouseover", onMouseOver, true);
	document.addEventListener("mouseout", onMouseOut, true);
	window.addEventListener("scroll", onWindowScroll, true);
	scan();

	return {
		syncActivePills,
		scanNow: scan,
		dispose() {
			hideHoverCard();
			observer.disconnect();
			if (rafId) window.cancelAnimationFrame(rafId);
			document.removeEventListener("click", onClick, true);
			document.removeEventListener("keydown", onKeyDown, true);
			document.removeEventListener("mouseover", onMouseOver, true);
			document.removeEventListener("mouseout", onMouseOut, true);
			window.removeEventListener("scroll", onWindowScroll, true);
			// Restore enhanced file chips cleanly
			for (const chip of document.querySelectorAll<HTMLElement>('[data-lhpv-file-chip="1"]')) {
				chip.classList.remove("lhpv-pdf-file-chip");
				delete chip.dataset.lhpvFileChip;
				chip.removeAttribute("tabindex");
			}
		},
	};
}

/**
 * 4. Native `Add to chat` via LearnHarness's live `lh:insert-citation` DOM event
 *    on `[data-file-path-input]` — drops a real native CitationChip into the composer
 *    and opens LearnHarness's native comment editor popover!
 */
export function insertNativePdfCitation(opts: {
	sessionId: string;
	path: string;
	page: number;
	text: string;
}): boolean {
	const input =
		document.querySelector<HTMLElement>("[data-file-path-input][data-file-path-default]") ??
		document.querySelector<HTMLElement>("[data-file-path-input]");
	if (!input) return false;

	const cleanText = opts.text.replace(/\s+/g, " ").trim();
	if (!cleanText) return false;

	const label = filePathLabel(opts.path);
	const fullText = citeKeyFor(opts.path, opts.page, cleanText);

	const map = loadCiteMap();
	map[fullText] = { path: opts.path, page: opts.page, text: cleanText, label };
	saveCiteMap(map);

	// Use a deterministic valid messageId (`pdf_p<N>_<hash>`) accepted by main's strict citation codec
	const hash = Math.abs(
		Array.from(fullText).reduce((acc, ch) => ((acc << 5) - acc + ch.charCodeAt(0)) | 0, 0),
	).toString(36);
	const messageId = `pdf_p${Math.max(1, Math.floor(opts.page))}_${hash}`;

	const fields: Array<[string, string]> = [
		["text", fullText],
		["start", "0"],
		["end", String(fullText.length)],
		["prefix", ""],
		["suffix", ""],
	];
	const query = fields.map(([k, v]) => `${k}=${encodeCitationPart(v)}`).join("&");
	const link = `[Tutor quote](lh-citation://v1/${encodeCitationPart(opts.sessionId)}/${encodeCitationPart(messageId)}?${query})`;

	const beforeCount = input.querySelectorAll('[data-testid="citation-chip"]').length;
	input.dispatchEvent(new CustomEvent("lh:insert-citation", { detail: { link } }));

	// Open LearnHarness's native comment editor popover once React commits the newly inserted chip portal
	let tries = 0;
	const openCommentPopover = () => {
		const chips = Array.from(input.querySelectorAll<HTMLElement>('[data-testid="citation-chip"]'));
		const fresh = chips.length > beforeCount
			? chips[chips.length - 1]
			: chips.find((c) => c.querySelector(`button[title="${CSS.escape(fullText)}"]`));
		const editBtn = fresh?.querySelector<HTMLButtonElement>('button[aria-label*="comment"]');
		if (editBtn) {
			editBtn.click();
		} else if (++tries < 8) {
			window.requestAnimationFrame(openCommentPopover);
		}
	};
	window.requestAnimationFrame(openCommentPopover);

	return true;
}

/**
 * 5. Native `Ask` via LearnHarness's live SideThreadPopover + optional `quotes`
 *    support in `POST /api/chats/:id/side-chats` (zero server changes!).
 */
export function createNativeSideQuestionBridge(opts: {
	onJumpToPdf: (req: { sessionId: string; path: string; page: number; quote: string }) => void;
}) {
	let pending: PendingSideQuote | null = null;
	let quoteBannerEl: HTMLElement | null = null;
	const origFetch = window.fetch.bind(window);

	const clearBanner = () => {
		quoteBannerEl?.remove();
		quoteBannerEl = null;
	};

	let activeReleaseCleanup: (() => void) | null = null;

	const clearReleaseListener = () => {
		activeReleaseCleanup?.();
		activeReleaseCleanup = null;
	};

	const positionPopover = (popover: HTMLElement, anchorRect?: AnchorRect) => {
		clearReleaseListener();
		const panelEl = document.querySelector<HTMLElement>('[data-plugin-side-panel="pdf-viewer"]');
		const panelRect = panelEl?.getBoundingClientRect();
		const margin = 8;
		const topSafe = 68;

		// Prefer staying cleanly inside the PDF pane (never jumping leftward over the agent chat!)
		const minLeft = panelRect && panelRect.width >= 320 ? panelRect.left + margin : margin;
		const maxRight = panelRect && panelRect.width >= 320 ? panelRect.right - margin : window.innerWidth - margin;
		const availableWidth = Math.max(260, maxRight - minLeft);
		const width = Math.min(416, availableWidth);

		let left: number;
		let top: number;
		let maxHeight: number;

		if (anchorRect) {
			const selectionCenter = (anchorRect.left + anchorRect.right) / 2;
			left = Math.max(minLeft, Math.min(maxRight - width, selectionCenter - width / 2));
			const belowRoom = window.innerHeight - anchorRect.bottom - margin - 8;
			const aboveRoom = anchorRect.top - topSafe - 8;
			if (belowRoom >= 230 || belowRoom >= aboveRoom) {
				top = Math.max(topSafe, anchorRect.bottom + 8);
				maxHeight = Math.max(180, Math.min(window.innerHeight * 0.6, window.innerHeight - top - margin));
			} else {
				maxHeight = Math.max(180, Math.min(window.innerHeight * 0.6, aboveRoom));
				top = Math.max(topSafe, anchorRect.top - 8 - Math.min(280, maxHeight));
			}
		} else {
			left = Math.max(minLeft, maxRight - width);
			top = topSafe;
			maxHeight = Math.max(220, Math.min(window.innerHeight * 0.6, window.innerHeight - top - margin));
		}

		popover.style.setProperty("--lhpv-pop-left", `${Math.round(left)}px`);
		popover.style.setProperty("--lhpv-pop-top", `${Math.round(top)}px`);
		popover.style.setProperty("--lhpv-pop-width", `${Math.round(width)}px`);
		popover.style.setProperty("--lhpv-pop-max-h", `${Math.round(maxHeight)}px`);
		popover.setAttribute("data-lhpv-anchored", "true");
		popover.classList.add("lhpv-side-popover-enhanced");

		// Release our CSS anchor on window BUBBLE phase — AFTER React's startDrag/startResize
		// has already captured getBoundingClientRect() at the PDF-pane position!
		const release = (e: PointerEvent) => {
			const target = e.target instanceof Element ? e.target : null;
			if (!target || !popover.contains(target)) return;
			if (target.closest('[data-testid="side-thread-header"]') || target.closest("[data-side-resize]")) {
				const r = popover.getBoundingClientRect();
				popover.style.left = `${r.left}px`;
				popover.style.top = `${r.top}px`;
				popover.style.bottom = "";
				popover.style.width = `${r.width}px`;
				popover.style.height = `${r.height}px`;
				popover.removeAttribute("data-lhpv-anchored");
				clearReleaseListener();
			}
		};
		window.addEventListener("pointerdown", release, false);
		activeReleaseCleanup = () => window.removeEventListener("pointerdown", release, false);
	};

	const renderBanner = (popover: HTMLElement, quote: PendingSideQuote) => {
		clearBanner();
		const composerSurface = popover.querySelector<HTMLElement>('[data-testid="side-composer-surface"]');
		const composerRow = composerSurface?.parentElement;
		const footerCol = composerRow?.parentElement;
		if (!footerCol || !composerRow) return;

		const block = document.createElement("div");
		block.className = "lhpv-side-quote-block";
		block.setAttribute("data-testid", "side-passage-link");
		block.setAttribute("data-lhpv-side-quote", "true");

		const mainBtn = document.createElement("button");
		mainBtn.type = "button";
		mainBtn.className = "lhpv-side-quote-btn";
		mainBtn.title = `Show in ${filePathLabel(quote.path)}, p. ${quote.page}`;

		const header = document.createElement("span");
		header.className = "lhpv-side-quote-source";
		const icon = document.createElement("span");
		icon.className = "lhpv-cite-pill-icon";
		icon.setAttribute("aria-hidden", "true");
		icon.innerHTML = PDF_ICON_SVG;
		const label = document.createElement("span");
		label.textContent = `${filePathLabel(quote.path)}, p. ${quote.page}`;
		header.append(icon, label);

		const bq = document.createElement("blockquote");
		bq.className = "lhpv-side-quote-text";
		bq.textContent = quote.text;

		mainBtn.append(header, bq);
		mainBtn.addEventListener("click", () => {
			opts.onJumpToPdf({
				sessionId: quote.sessionId,
				path: quote.path,
				page: quote.page,
				quote: quote.text,
			});
		});

		const dismissBtn = document.createElement("button");
		dismissBtn.type = "button";
		dismissBtn.className = "lhpv-side-quote-dismiss";
		dismissBtn.setAttribute("aria-label", "Remove quoted passage");
		dismissBtn.textContent = "×";
		dismissBtn.addEventListener("click", () => {
			pending = null;
			clearBanner();
		});

		block.append(mainBtn, dismissBtn);
		footerCol.insertBefore(block, composerRow);
		quoteBannerEl = block;
	};

	// Pass-through fetch wrapper: appends `quotes` ONLY for user-submitted side-chat asks while a PDF passage is staged.
	const patchedFetch: typeof window.fetch = async (input, init) => {
		const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
		const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
		if (pending && method === "POST") {
			const match = /\/api\/chats\/([^/]+)\/side-chats(?:\?|$)/.exec(url);
			if (match && decodeURIComponent(match[1]!) === pending.sessionId && typeof init?.body === "string") {
				try {
					const parsed = JSON.parse(init.body) as Record<string, unknown>;
					if (!parsed.retry && (!Array.isArray(parsed.quotes) || parsed.quotes.length === 0)) {
						const staged = pending;
						parsed.quotes = [citeKeyFor(staged.path, staged.page, staged.text)];
						delete parsed.quoteCitations;
						const nextInit: RequestInit = { ...init, body: JSON.stringify(parsed) };
						const response = await origFetch(input, nextInit);
						if (response.ok && pending === staged) {
							pending = null;
							clearBanner();
						}
						return response;
					}
				} catch {
					// fall through to original fetch
				}
			}
		}
		return origFetch(input, init);
	};
	window.fetch = patchedFetch;

	let openFailSafeTimer = 0;

	const finishOpening = (popover: HTMLElement, quote: PendingSideQuote) => {
		positionPopover(popover, quote.anchorRect);
		renderBanner(popover, quote);
		document.documentElement.classList.remove("lhpv-side-opening");
		if (openFailSafeTimer) {
			window.clearTimeout(openFailSafeTimer);
			openFailSafeTimer = 0;
		}
		const textarea = popover.querySelector<HTMLTextAreaElement>('[data-testid="side-thread-input"]');
		textarea?.focus({ preventScroll: true });
	};

	// Immediately anchor & show SideThreadPopover on the exact mutation tick React mounts it (zero flash/jump!)
	const observer = new MutationObserver(() => {
		if (!pending) return;
		const popover = document.querySelector<HTMLElement>('[data-testid="side-thread-popover"]');
		if (!popover) {
			if (!document.documentElement.classList.contains("lhpv-side-opening")) {
				pending = null;
				clearBanner();
			}
			return;
		}
		if (document.documentElement.classList.contains("lhpv-side-opening") || popover.getAttribute("data-lhpv-anchored") !== "true") {
			finishOpening(popover, pending);
		} else if (!quoteBannerEl?.isConnected) {
			renderBanner(popover, pending);
		}
	});
	observer.observe(document.body, { childList: true, subtree: true });

	return {
		open(quote: PendingSideQuote): boolean {
			const existingPopover = document.querySelector<HTMLElement>('[data-testid="side-thread-popover"]');
			pending = quote;
			if (existingPopover) {
				finishOpening(existingPopover, quote);
				return true;
			}
			const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="side-conversation-button"]'));
			const trigger = buttons[buttons.length - 1];
			if (!trigger) {
				pending = null;
				return false;
			}
			// Suppress any 1-frame flash at the chat's '?' button while React commits SideThreadPopover
			document.documentElement.classList.add("lhpv-side-opening");
			window.clearTimeout(openFailSafeTimer);
			openFailSafeTimer = window.setTimeout(() => {
				document.documentElement.classList.remove("lhpv-side-opening");
			}, 400);
			trigger.click();
			// Fallback check on next frame in case the popover was already in DOM
			window.requestAnimationFrame(() => {
				const popover = document.querySelector<HTMLElement>('[data-testid="side-thread-popover"]');
				if (popover && pending === quote) {
					finishOpening(popover, quote);
				}
			});
			return true;
		},
		dispose() {
			pending = null;
			clearBanner();
			clearReleaseListener();
			document.documentElement.classList.remove("lhpv-side-opening");
			window.clearTimeout(openFailSafeTimer);
			observer.disconnect();
			if (window.fetch === patchedFetch) {
				window.fetch = origFetch;
			}
		},
	};
}

export interface MentionablePdfItem {
	path: string;
	label: string;
	title?: string;
	author?: string;
	year?: string;
	source: "session" | "recent" | "folder";
}

interface ActiveMention {
	kind: "path-input" | "textarea";
	editor: HTMLElement;
	query: string;
	startOffset: number;
	endOffset: number;
	textNode?: Text;
	anchorRect: DOMRect;
	followedByWhitespace: boolean;
}

function normalizeSearchText(s: string): string {
	return s
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase();
}

function scoreMentionCandidate(item: MentionablePdfItem, query: string): number {
	const q = normalizeSearchText(query.trim());
	const sourceBonus = item.source === "session" ? 40 : item.source === "recent" ? 15 : 0;
	if (!q) return 100 + sourceBonus;

	const title = normalizeSearchText(item.title ?? "");
	const stem = normalizeSearchText(item.label.replace(/\.pdf$/i, ""));
	const label = normalizeSearchText(item.label);
	const author = normalizeSearchText(item.author ?? "");
	const year = normalizeSearchText(item.year ?? "");

	let matchScore = 0;
	if (title.startsWith(q) || stem.startsWith(q)) {
		matchScore = 100;
	} else if (
		title.includes(` ${q}`) ||
		title.includes(`-${q}`) ||
		stem.includes(` ${q}`) ||
		stem.includes(`-${q}`) ||
		stem.includes(`_${q}`)
	) {
		matchScore = 82;
	} else if (title.includes(q) || label.includes(q)) {
		matchScore = 64;
	} else if (author.startsWith(q)) {
		matchScore = 58;
	} else if (author.includes(q) || year.includes(q)) {
		matchScore = 44;
	} else {
		return -1;
	}
	return matchScore + sourceBonus;
}

/**
 * 6. `@pdfname` inline autocomplete popup for LearnHarness composers (`[data-file-path-input]`)
 *    and Side Question inputs (`[data-testid="side-thread-input"]`), inserting native
 *    LearnHarness FilePathChips via `lh:insert-file-paths` — zero core hooks.
 */
export function installPdfMentionAutocomplete(opts: {
	getSessionId: () => string | null;
	getMentionablePdfs: (sessionId: string | null) => Promise<readonly MentionablePdfItem[]>;
	getCachedMentionablePdfs: (sessionId: string | null) => readonly MentionablePdfItem[];
}): { invalidate: () => void; dispose: () => void } {
	let menuEl: HTMLDivElement | null = null;
	let activeMention: ActiveMention | null = null;
	let filteredItems: MentionablePdfItem[] = [];
	let activeIndex = 0;
	let dismissedKey: string | null = null;
	let loadSeq = 0;
	let lastFetchAt = 0;
	let lastFetchSessionId: string | null | undefined = undefined;

	const closeMenu = () => {
		activeMention = null;
		filteredItems = [];
		activeIndex = 0;
		if (menuEl) {
			menuEl.remove();
			menuEl = null;
		}
	};

	const readActiveMention = (): ActiveMention | null => {
		const el = document.activeElement;
		if (!(el instanceof HTMLElement)) return null;

		const mentionRe = /(^|[\s([{"'„])@([^\s@]{0,60})$/;

		// 1. Native LearnHarness PathInput (`[data-file-path-input]`)
		const pathInput = el.matches("[data-file-path-input]") ? el : el.closest<HTMLElement>("[data-file-path-input]");
		if (pathInput && pathInput.isContentEditable) {
			const sel = window.getSelection();
			if (!sel || !sel.isCollapsed || !sel.focusNode) return null;
			let textNode: Text | null = null;
			let offset = 0;
			if (sel.focusNode.nodeType === Node.TEXT_NODE) {
				textNode = sel.focusNode as Text;
				offset = sel.focusOffset;
			} else if (sel.focusNode.nodeType === Node.ELEMENT_NODE) {
				// Chromium often places the caret on the contentEditable container element after DOM updates
				const container = sel.focusNode as Element;
				const idx = sel.focusOffset;
				const prevChild = idx > 0 ? container.childNodes[idx - 1] : null;
				if (prevChild?.nodeType === Node.TEXT_NODE) {
					textNode = prevChild as Text;
					offset = textNode.data.length;
				} else {
					const curChild = container.childNodes[idx] ?? null;
					if (curChild?.nodeType === Node.TEXT_NODE) {
						textNode = curChild as Text;
						offset = 0;
					}
				}
			}
			if (!textNode) return null;
			if (!pathInput.contains(textNode)) return null;
			if (textNode.parentElement?.closest("[data-file-path-source]")) return null;

			const before = textNode.data.slice(0, offset);
			const m = mentionRe.exec(before);
			if (!m) return null;
			const query = m[2] ?? "";
			const startOffset = offset - (1 + query.length);
			if (startOffset < 0) return null;

			let anchorRect = pathInput.getBoundingClientRect();
			try {
				const range = document.createRange();
				range.setStart(textNode, startOffset);
				range.setEnd(textNode, Math.min(textNode.data.length, Math.max(startOffset + 1, offset)));
				const r = range.getBoundingClientRect();
				if (r.width > 0 || r.height > 0) anchorRect = r;
			} catch {
				// fall back to editor rect
			}

			const nextChar = textNode.data[offset] ?? "";
			const followedByWhitespace = /\s/.test(nextChar);
			return {
				kind: "path-input",
				editor: pathInput,
				query,
				startOffset,
				endOffset: offset,
				textNode,
				anchorRect,
				followedByWhitespace,
			};
		}

		// 2. Side Question textarea (`[data-testid="side-thread-input"]`)
		if (el instanceof HTMLTextAreaElement && el.matches('[data-testid="side-thread-input"]')) {
			if (el.selectionStart !== el.selectionEnd) return null;
			const offset = el.selectionStart ?? 0;
			const before = el.value.slice(0, offset);
			const m = mentionRe.exec(before);
			if (!m) return null;
			const query = m[2] ?? "";
			const startOffset = offset - (1 + query.length);
			if (startOffset < 0) return null;
			const nextChar = el.value[offset] ?? "";
			return {
				kind: "textarea",
				editor: el,
				query,
				startOffset,
				endOffset: offset,
				anchorRect: el.getBoundingClientRect(),
				followedByWhitespace: /\s/.test(nextChar),
			};
		}

		return null;
	};

	const positionMenu = (menu: HTMLDivElement, rect: DOMRect) => {
		const margin = 12;
		const maxWidth = Math.min(420, window.innerWidth - margin * 2);
		menu.style.maxWidth = `${maxWidth}px`;
		const width = Math.max(280, Math.min(maxWidth, menu.offsetWidth || 360));
		const height = menu.offsetHeight || 96;

		let left = rect.left;
		left = Math.max(margin, Math.min(window.innerWidth - margin - width, left));

		let top = rect.top - height - 8;
		if (top < margin) {
			top = Math.min(window.innerHeight - margin - height, rect.bottom + 8);
		}
		top = Math.max(margin, top);

		menu.style.left = `${Math.round(left)}px`;
		menu.style.top = `${Math.round(top)}px`;
	};

	const selectItem = (item: MentionablePdfItem) => {
		const mention = activeMention;
		if (!mention) return;
		closeMenu();
		dismissedKey = null;

		if (mention.kind === "path-input" && mention.textNode?.isConnected) {
			const editor = mention.editor;
			editor.focus({ preventScroll: true });
			const sel = window.getSelection();
			if (sel) {
				const maxLen = mention.textNode.data.length;
				const start = Math.max(0, Math.min(maxLen, mention.startOffset));
				const end = Math.max(start, Math.min(maxLen, mention.endOffset));
				sel.setBaseAndExtent(mention.textNode, start, mention.textNode, end);
			}
			// Dispatch LearnHarness's own native file-path chip insertion event
			editor.dispatchEvent(new CustomEvent("lh:insert-file-paths", { detail: [item.path], bubbles: false }));

			// Add a clean trailing space if not already followed by whitespace so typing continues seamlessly
			if (!mention.followedByWhitespace) {
				try {
					const dt = new DataTransfer();
					dt.setData("text/plain", " ");
					editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
				} catch {
					// ignore if ClipboardEvent constructor unavailable
				}
			}
			return;
		}

		if (mention.kind === "textarea" && mention.editor instanceof HTMLTextAreaElement) {
			const ta = mention.editor;
			const insertText = mention.followedByWhitespace ? `\`${item.label}\`` : `\`${item.label}\` `;
			const nextVal = ta.value.slice(0, mention.startOffset) + insertText + ta.value.slice(mention.endOffset);
			const nextCaret = mention.startOffset + insertText.length;
			const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
			if (setter) setter.call(ta, nextVal);
			else ta.value = nextVal;
			ta.focus({ preventScroll: true });
			ta.setSelectionRange(nextCaret, nextCaret);
			ta.dispatchEvent(new Event("input", { bubbles: true }));
		}
	};

	const renderMenu = () => {
		if (!activeMention || filteredItems.length === 0) {
			if (menuEl) {
				menuEl.remove();
				menuEl = null;
			}
			return;
		}
		if (!menuEl) {
			menuEl = document.createElement("div");
			menuEl.className = "lhpv-mention-menu";
			menuEl.setAttribute("role", "listbox");
			menuEl.setAttribute("aria-label", "Mention PDF file");
			menuEl.setAttribute("data-testid", "pdf-mention-menu");
			menuEl.addEventListener("mousedown", (e) => {
				// Prevent editor blur so selection remains intact for insertion
				e.preventDefault();
			});
			document.body.appendChild(menuEl);
		}

		menuEl.replaceChildren();
		const list = filteredItems.slice(0, 8);
		activeIndex = Math.max(0, Math.min(list.length - 1, activeIndex));

		list.forEach((item, idx) => {
			const row = document.createElement("button");
			row.type = "button";
			row.role = "option";
			row.className = "lhpv-mention-row";
			row.setAttribute("data-active", idx === activeIndex ? "true" : "false");
			row.setAttribute("aria-selected", idx === activeIndex ? "true" : "false");

			const icon = document.createElement("span");
			icon.className = "lhpv-mention-icon";
			icon.setAttribute("aria-hidden", "true");
			icon.innerHTML = PDF_ICON_SVG;

			const primary = document.createElement("span");
			primary.className = "lhpv-mention-title";
			primary.textContent = item.title ?? item.label.replace(/\.pdf$/i, "");

			const rightParts: string[] = [];
			if (item.author) rightParts.push(item.author);
			if (item.year) rightParts.push(item.year);
			let metaText = rightParts.join(" ");
			if (!metaText) {
				metaText = item.title ? item.label : "PDF";
			}

			const metaEl = document.createElement("span");
			metaEl.className = "lhpv-mention-meta";
			metaEl.textContent = metaText;

			row.append(icon, primary, metaEl);
			row.addEventListener("mouseenter", () => {
				if (activeIndex === idx) return;
				activeIndex = idx;
				if (!menuEl) return;
				const rows = menuEl.querySelectorAll<HTMLElement>(".lhpv-mention-row");
				rows.forEach((r, rIdx) => {
					r.setAttribute("data-active", rIdx === idx ? "true" : "false");
					r.setAttribute("aria-selected", rIdx === idx ? "true" : "false");
				});
			});
			row.addEventListener("click", (e) => {
				e.preventDefault();
				e.stopPropagation();
				selectItem(item);
			});

			menuEl!.appendChild(row);
		});

		positionMenu(menuEl, activeMention.anchorRect);
		const activeRow = menuEl.querySelector<HTMLElement>('.lhpv-mention-row[data-active="true"]');
		activeRow?.scrollIntoView({ block: "nearest" });
	};

	const applyItemsAndRender = (mention: ActiveMention, allItems: readonly MentionablePdfItem[]) => {
		const scored = allItems
			.map((item) => ({ item, score: scoreMentionCandidate(item, mention.query) }))
			.filter((entry) => entry.score >= 0)
			.sort((a, b) => b.score - a.score || a.item.label.localeCompare(b.item.label));

		activeMention = mention;
		filteredItems = scored.map((s) => s.item);
		if (activeIndex >= filteredItems.length) activeIndex = 0;
		renderMenu();
	};

	const refreshForCaret = () => {
		const mention = readActiveMention();
		if (!mention) {
			dismissedKey = null;
			closeMenu();
			return;
		}
		const mentionKey = `${mention.startOffset}:${mention.query}`;
		if (dismissedKey === mentionKey) {
			closeMenu();
			return;
		}
		dismissedKey = null;

		const sessionId = opts.getSessionId();
		const cached = opts.getCachedMentionablePdfs(sessionId);
		if (cached.length > 0) {
			applyItemsAndRender(mention, cached);
		} else {
			activeMention = mention;
		}

		const now = Date.now();
		const needsFetch = cached.length === 0 || sessionId !== lastFetchSessionId || now - lastFetchAt > 4000;
		if (needsFetch) {
			lastFetchAt = now;
			lastFetchSessionId = sessionId;
			const seq = ++loadSeq;
			void opts
				.getMentionablePdfs(sessionId)
				.then((fresh) => {
					if (seq !== loadSeq) return;
					const latest = readActiveMention();
					if (!latest || dismissedKey === `${latest.startOffset}:${latest.query}`) return;
					applyItemsAndRender(latest, fresh);
				})
				.catch(() => {});
		}
	};

	let rafId = 0;
	const scheduleRefresh = () => {
		if (rafId) return;
		rafId = window.requestAnimationFrame(() => {
			rafId = 0;
			refreshForCaret();
		});
	};

	const onKeyDown = (event: KeyboardEvent) => {
		if (!menuEl || !activeMention || filteredItems.length === 0) return;
		const visibleCount = Math.min(8, filteredItems.length);

		if (event.key === "ArrowDown") {
			event.preventDefault();
			event.stopPropagation();
			event.stopImmediatePropagation();
			activeIndex = (activeIndex + 1) % visibleCount;
			renderMenu();
			return;
		}
		if (event.key === "ArrowUp") {
			event.preventDefault();
			event.stopPropagation();
			event.stopImmediatePropagation();
			activeIndex = (activeIndex - 1 + visibleCount) % visibleCount;
			renderMenu();
			return;
		}
		if (event.key === "Enter" || event.key === "Tab") {
			if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
			const chosen = filteredItems[activeIndex];
			if (chosen) {
				event.preventDefault();
				event.stopPropagation();
				event.stopImmediatePropagation();
				selectItem(chosen);
			}
			return;
		}
		if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			event.stopImmediatePropagation();
			dismissedKey = `${activeMention.startOffset}:${activeMention.query}`;
			closeMenu();
		}
	};

	const onPointerDown = (event: PointerEvent) => {
		if (!menuEl) return;
		const target = event.target instanceof Node ? event.target : null;
		if (target && (menuEl.contains(target) || activeMention?.editor.contains(target))) return;
		closeMenu();
	};

	const onFocusOut = (event: FocusEvent) => {
		if (!menuEl) return;
		const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
		if (next && menuEl.contains(next)) return;
		window.setTimeout(() => {
			if (!activeMention?.editor.contains(document.activeElement)) {
				closeMenu();
			}
		}, 120);
	};

	document.addEventListener("input", scheduleRefresh, true);
	document.addEventListener("keyup", scheduleRefresh, true);
	document.addEventListener("selectionchange", scheduleRefresh);
	document.addEventListener("keydown", onKeyDown, true);
	document.addEventListener("pointerdown", onPointerDown, true);
	document.addEventListener("focusout", onFocusOut, true);

	return {
		invalidate() {
			lastFetchAt = 0;
		},
		dispose() {
			closeMenu();
			if (rafId) window.cancelAnimationFrame(rafId);
			document.removeEventListener("input", scheduleRefresh, true);
			document.removeEventListener("keyup", scheduleRefresh, true);
			document.removeEventListener("selectionchange", scheduleRefresh);
			document.removeEventListener("keydown", onKeyDown, true);
			document.removeEventListener("pointerdown", onPointerDown, true);
			document.removeEventListener("focusout", onFocusOut, true);
		},
	};
}
