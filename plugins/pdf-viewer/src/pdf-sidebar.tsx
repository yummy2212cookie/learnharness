import { useCallback, useEffect, useRef, useState } from "react";
import {
	Search,
	calculateHighlightRects,
	usePdf,
	usePdfJump,
	useSearch,
	type SearchResult,
} from "@anaralabs/lector";
import { ChevronDownIcon, ChevronRightIcon, Loader2Icon, SearchIcon, XIcon } from "lucide-react";
import { splitSearchSnippet } from "./citations.ts";

export type PdfSidebarTab = "outline" | "pages";

interface ResolvedOutlineItem {
	id: string;
	title: string;
	pageNumber: number | null;
	items: ResolvedOutlineItem[];
}

interface PdfJsOutlineNode {
	title?: string;
	dest?: string | unknown[] | null;
	items?: PdfJsOutlineNode[];
}

interface PdfJsDocOutlineApi {
	getOutline?: () => Promise<PdfJsOutlineNode[] | null>;
	getDestination?: (name: string) => Promise<unknown[] | null>;
	getPageIndex?: (ref: unknown) => Promise<number>;
}

async function resolveOutlineDestPage(doc: PdfJsDocOutlineApi, dest: unknown): Promise<number | null> {
	try {
		let resolvedDest = dest;
		if (typeof resolvedDest === "string" && doc.getDestination) {
			resolvedDest = await doc.getDestination(resolvedDest);
		}
		if (!Array.isArray(resolvedDest) || resolvedDest.length === 0) return null;
		const target = resolvedDest[0];
		if (typeof target === "number" && Number.isFinite(target)) return target + 1;
		if (target && typeof target === "object" && doc.getPageIndex) {
			const idx = await doc.getPageIndex(target);
			return Number.isFinite(idx) && idx >= 0 ? idx + 1 : null;
		}
	} catch {
		return null;
	}
	return null;
}

async function resolveOutlineTree(
	doc: PdfJsDocOutlineApi,
	nodes: readonly PdfJsOutlineNode[],
	prefix = "o",
): Promise<ResolvedOutlineItem[]> {
	const out: ResolvedOutlineItem[] = [];
	for (let i = 0; i < nodes.length; i++) {
		const node = nodes[i]!;
		const id = `${prefix}-${i}`;
		const title = (node.title ?? "").trim() || "Untitled section";
		const pageNumber = node.dest ? await resolveOutlineDestPage(doc, node.dest) : null;
		const items = Array.isArray(node.items) && node.items.length > 0
			? await resolveOutlineTree(doc, node.items, id)
			: [];
		out.push({ id, title, pageNumber, items });
	}
	return out;
}

function OutlineNodeRow({
	item,
	depth,
	onJump,
}: {
	item: ResolvedOutlineItem;
	depth: number;
	onJump: (page: number) => void;
}) {
	const [expanded, setExpanded] = useState(depth < 1);
	const hasChildren = item.items.length > 0;
	return (
		<div>
			<div style={{ display: "flex", alignItems: "center", paddingLeft: `${depth * 10}px` }}>
				{hasChildren ? (
					<button
						type="button"
						className="lhpv-icon-btn"
						style={{ width: 20, height: 20 }}
						aria-label={expanded ? "Collapse section" : "Expand section"}
						onClick={() => setExpanded((v) => !v)}
					>
						{expanded ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
					</button>
				) : (
					<span style={{ width: 20, flexShrink: 0 }} />
				)}
				<button
					type="button"
					className="lhpv-outline-btn"
					disabled={item.pageNumber === null}
					onClick={() => {
						if (item.pageNumber !== null) onJump(item.pageNumber);
					}}
				>
					<span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
						{item.title}
					</span>
					{item.pageNumber !== null && (
						<span style={{ fontSize: 10, color: "var(--muted-foreground)", flexShrink: 0 }}>
							{item.pageNumber}
						</span>
					)}
				</button>
			</div>
			{hasChildren && expanded && item.items.map((child) => (
				<OutlineNodeRow key={child.id} item={child} depth={depth + 1} onJump={onJump} />
			))}
		</div>
	);
}

function SmoothPageThumbnail({
	pageNumber,
	active,
	colorScheme,
	onClick,
}: {
	pageNumber: number;
	active: boolean;
	colorScheme: "light" | "dark";
	onClick: () => void;
}) {
	const loadPdfPageProxy = usePdf((s) => s.loadPdfPageProxy);
	const canvasRef = useRef<HTMLCanvasElement>(null);

	useEffect(() => {
		let cancelled = false;
		let renderTask: { cancel?: () => void; promise: Promise<void> } | null = null;
		void (async () => {
			try {
				const pageProxy = await loadPdfPageProxy(pageNumber);
				if (cancelled || !canvasRef.current) return;
				const base = pageProxy.getViewport({ scale: 1 });
				const targetWidth = 196;
				const dpr = Math.min(2, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
				const scale = (targetWidth * dpr * 1.4) / Math.max(1, base.width);
				const viewport = pageProxy.getViewport({ scale });
				const canvas = canvasRef.current;
				canvas.width = Math.max(1, Math.round(viewport.width));
				canvas.height = Math.max(1, Math.round(viewport.height));
				const ctx = canvas.getContext("2d");
				if (!ctx) return;
				ctx.imageSmoothingEnabled = true;
				ctx.imageSmoothingQuality = "high";
				ctx.fillStyle = "#ffffff";
				ctx.fillRect(0, 0, canvas.width, canvas.height);
				renderTask = pageProxy.render({
					canvasContext: ctx,
					viewport,
				} as unknown as Parameters<typeof pageProxy.render>[0]);
				await renderTask.promise;
			} catch {
				// Ignore cancellation or render race on fast scroll
			}
		})();
		return () => {
			cancelled = true;
			try {
				renderTask?.cancel?.();
			} catch {
				// ignore
			}
		};
	}, [loadPdfPageProxy, pageNumber]);

	return (
		<button
			type="button"
			data-testid={`pdf-thumbnail-${pageNumber}`}
			data-active={active ? "true" : "false"}
			className="lhpv-thumb-btn"
			onClick={onClick}
		>
			<canvas
				ref={canvasRef}
				className="lhpv-thumb-canvas"
				style={colorScheme === "dark" ? { filter: "invert(0.88) hue-rotate(180deg)" } : undefined}
			/>
			<span style={{ fontSize: 10.5, color: active ? "var(--foreground)" : "var(--muted-foreground)" }}>
				{pageNumber}
			</span>
		</button>
	);
}

function renderHighlightedSnippet(result: SearchResult, fallbackQuery: string) {
	// Lector's result.text is already a pre-sliced context snippet around the match
	// (while result.matchIndex is the character offset into the full page text).
	const snippet = result.text;
	const term = (result.searchText ?? fallbackQuery).trim();
	const parts = splitSearchSnippet(snippet, term);
	if (!parts) {
		return <span className="lhpv-search-snippet">{snippet}</span>;
	}
	return (
		<span className="lhpv-search-snippet">
			{parts.before}
			<mark className="lhpv-search-mark">{parts.match}</mark>
			{parts.after}
		</span>
	);
}

function SidebarSearchBody({
	query,
	onQueryChange,
	onSelectResult,
}: {
	query: string;
	onQueryChange: (q: string) => void;
	onSelectResult: (result: SearchResult) => void;
}) {
	const { search, searchResults, isSearching } = useSearch();

	useEffect(() => {
		const trimmed = query.trim();
		if (!trimmed) {
			search("");
			return;
		}
		const id = window.setTimeout(() => search(trimmed, { limit: 60 }), 120);
		return () => window.clearTimeout(id);
	}, [query, search]);

	const matches = searchResults.exactMatches.length > 0
		? searchResults.exactMatches
		: searchResults.fuzzyMatches;

	return (
		<>
			<div className="lhpv-sidebar-search">
				<div className="lhpv-search-box">
					<SearchIcon size={13} style={{ color: "var(--muted-foreground)", flexShrink: 0 }} />
					<input
						type="text"
						value={query}
						onChange={(e) => onQueryChange(e.target.value)}
						placeholder="Search document…"
						aria-label="Search PDF document"
						className="lhpv-search-input"
					/>
					{query && (
						<button
							type="button"
							className="lhpv-icon-btn"
							style={{ width: 18, height: 18 }}
							aria-label="Clear search"
							onClick={() => onQueryChange("")}
						>
							<XIcon size={12} />
						</button>
					)}
				</div>
			</div>

			{query.trim() && (
				<div className="lhpv-sidebar-content">
					{isSearching ? (
						<div style={{ display: "flex", alignItems: "center", gap: 6, color: "var(--muted-foreground)", padding: 8 }}>
							<Loader2Icon size={13} />
							<span>Searching…</span>
						</div>
					) : matches.length === 0 ? (
						<p style={{ color: "var(--muted-foreground)", padding: 8, margin: 0 }}>
							No matches found.
						</p>
					) : (
						<div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
							<div style={{ fontSize: 10.5, color: "var(--muted-foreground)", padding: "0 4px" }}>
								{matches.length} {matches.length === 1 ? "match" : "matches"}
							</div>
							{matches.slice(0, 80).map((result, idx) => (
								<button
									key={`${result.pageNumber}-${result.matchIndex}-${idx}`}
									type="button"
									className="lhpv-outline-btn"
									style={{
										flexDirection: "column",
										alignItems: "flex-start",
										border: "1px solid color-mix(in oklab, var(--border) 60%, transparent)",
										padding: "6px 8px",
									}}
									onClick={() => onSelectResult(result)}
								>
									<span style={{ fontSize: 10, color: "var(--muted-foreground)" }}>
										p. {result.pageNumber}
									</span>
									{renderHighlightedSnippet(result, query.trim())}
								</button>
							))}
						</div>
					)}
				</div>
			)}
		</>
	);
}

export function PdfSidebar({
	colorScheme,
	onPulse,
}: {
	colorScheme: "light" | "dark";
	onPulse: () => void;
}) {
	const [tab, setTab] = useState<PdfSidebarTab>("pages");
	const [query, setQuery] = useState("");
	const [outline, setOutline] = useState<ResolvedOutlineItem[]>([]);
	const [outlineLoaded, setOutlineLoaded] = useState(false);

	const pdfDocumentProxy = usePdf((s) => s.pdfDocumentProxy);
	const currentPage = usePdf((s) => s.currentPage);
	const loadPdfPageProxy = usePdf((s) => s.loadPdfPageProxy);
	const { jumpToPage, jumpToHighlightRects } = usePdfJump();

	useEffect(() => {
		let cancelled = false;
		setOutlineLoaded(false);
		void (async () => {
			const api = pdfDocumentProxy as unknown as PdfJsDocOutlineApi;
			const raw = (await api?.getOutline?.()) ?? [];
			const resolved = await resolveOutlineTree(api, raw);
			if (!cancelled) {
				setOutline(resolved);
				setOutlineLoaded(true);
				if (resolved.length > 0) setTab("outline");
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [pdfDocumentProxy]);

	const handleSelectSearchResult = useCallback(
		async (result: SearchResult) => {
			try {
				const pageProxy = await loadPdfPageProxy(result.pageNumber);
				const rects = await calculateHighlightRects(pageProxy, result);
				if (rects.length > 0) {
					jumpToHighlightRects(rects, "pixels", "center");
					onPulse();
					return;
				}
			} catch {
				// fall back to page jump
			}
			jumpToPage(result.pageNumber, { align: "start", behavior: "smooth" });
		},
		[loadPdfPageProxy, jumpToHighlightRects, jumpToPage, onPulse],
	);

	return (
		<aside className="lhpv-sidebar" data-testid="pdf-sidebar" aria-label="PDF navigation sidebar">
			<Search>
				<SidebarSearchBody
					query={query}
					onQueryChange={setQuery}
					onSelectResult={(r) => void handleSelectSearchResult(r)}
				/>
			</Search>

			{!query.trim() && (
				<>
					<div className="lhpv-sidebar-tabs" role="tablist">
						<button
							type="button"
							role="tab"
							aria-selected={tab === "outline"}
							data-active={tab === "outline" ? "true" : "false"}
							className="lhpv-sidebar-tab"
							onClick={() => setTab("outline")}
						>
							Outline
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={tab === "pages"}
							data-active={tab === "pages" ? "true" : "false"}
							className="lhpv-sidebar-tab"
							onClick={() => setTab("pages")}
						>
							Pages
						</button>
					</div>

					<div className="lhpv-sidebar-content">
						{tab === "outline" ? (
							!outlineLoaded ? (
								<p style={{ color: "var(--muted-foreground)", padding: 8, margin: 0 }}>Loading outline…</p>
							) : outline.length === 0 ? (
								<p style={{ color: "var(--muted-foreground)", padding: 8, margin: 0 }}>
									This PDF has no document outline.
								</p>
							) : (
								outline.map((item) => (
									<OutlineNodeRow
										key={item.id}
										item={item}
										depth={0}
										onJump={(p) => jumpToPage(p, { align: "start", behavior: "smooth" })}
									/>
								))
							)
						) : (
							Array.from({ length: pdfDocumentProxy?.numPages ?? 0 }, (_, idx) => idx + 1).map((pageNumber) => (
								<SmoothPageThumbnail
									key={pageNumber}
									pageNumber={pageNumber}
									active={currentPage === pageNumber}
									colorScheme={colorScheme}
									onClick={() => jumpToPage(pageNumber, { align: "start", behavior: "smooth" })}
								/>
							))
						)}
					</div>
				</>
			)}
		</aside>
	);
}
