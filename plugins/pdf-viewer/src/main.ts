import { createElement } from "react";
import { createRoot, type Root as ReactRoot } from "react-dom/client";
import type {
	PluginAction,
	PluginActionContext,
	PluginFrontendContext,
	PluginSettingsSchema,
	PluginWidgetHandle,
} from "learnharness-plugin-api";
import {
	collectSessionPdfs,
	filePathLabel,
	resolveSessionPdfPath,
	type SessionPdf,
} from "./citations.ts";
import {
	createNativeSideQuestionBridge,
	insertNativePdfCitation,
	installPdfMentionAutocomplete,
	installTranscriptObservers,
	mountDomSidePanel,
	sessionIdFromPathname,
	type DomSidePanelHandle,
	type MentionablePdfItem,
	type SessionCitationMeta,
} from "./dom-bridge.ts";
import {
	disposePreviewCache,
	getCachedPdfMetadata,
	loadCitationPreview,
} from "./pdf-preview.ts";
import { PdfViewerPanel, type PdfPanelState } from "./viewer-panel.tsx";

const PDF_ICON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/></svg>`;

interface ViewerSettings {
	defaultDarkMode: boolean;
	autoOpenOnCitation: boolean;
	revision: number;
}

interface SessionPanelOwner {
	sessionId: string;
	panel: DomSidePanelHandle;
	reactRoot: ReactRoot;
	state: PdfPanelState;
	closed: boolean;
}

function parseSettings(raw: unknown): ViewerSettings {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { defaultDarkMode: false, autoOpenOnCitation: true, revision: 0 };
	}
	const obj = raw as Record<string, unknown>;
	return {
		defaultDarkMode: typeof obj.defaultDarkMode === "boolean" ? obj.defaultDarkMode : false,
		autoOpenOnCitation: typeof obj.autoOpenOnCitation === "boolean" ? obj.autoOpenOnCitation : true,
		revision: typeof obj.revision === "number" ? obj.revision : 0,
	};
}

export async function activate(ctx: PluginFrontendContext): Promise<() => void> {
	let disposed = false;
	let settings: ViewerSettings = { defaultDarkMode: false, autoOpenOnCitation: true, revision: 0 };
	let settingsHandle: PluginWidgetHandle<PluginSettingsSchema> | undefined;
	const cleanups: (() => void)[] = [];

	const panels = new Map<string, SessionPanelOwner>();
	const knownPdfsBySession = new Map<string, SessionPdf[]>();
	const mentionablePdfsByKey = new Map<string, MentionablePdfItem[]>();
	const citationsBySession = new Map<string, SessionCitationMeta[]>();
	let activeHighlightKey = "";
	let requestSerial = 0;

	const currentSessionId = () => sessionIdFromPathname(ctx.app.pathname());

	const fetchSessionPdfs = async (sessionId: string): Promise<SessionPdf[]> => {
		try {
			const res = await ctx.call<{ pdfs: SessionPdf[] }>("get-session-pdfs", { sessionId });
			const pdfs = Array.isArray(res?.pdfs) ? res.pdfs : [];
			knownPdfsBySession.set(sessionId, pdfs);
			return pdfs;
		} catch {
			return knownPdfsBySession.get(sessionId) ?? [];
		}
	};

	const refreshSessionCitations = (sessionId: string) => {
		if (!knownPdfsBySession.has(sessionId)) {
			void fetchSessionPdfs(sessionId).then(() => {
				if (!disposed && !ctx.signal.aborted) transcriptObservers.scanNow();
			});
		}
		void ctx
			.call<{ citations: SessionCitationMeta[] }>("get-session-citations", { sessionId })
			.then((res) => {
				if (disposed || ctx.signal.aborted) return;
				citationsBySession.set(sessionId, Array.isArray(res?.citations) ? res.citations : []);
				transcriptObservers.scanNow();
			})
			.catch(() => {});
	};

	const sideQuestionBridge = createNativeSideQuestionBridge({
		onJumpToPdf: (req) => {
			void openOrUpdatePanel({
				sessionId: req.sessionId,
				fileHint: req.path,
				page: req.page,
				quote: req.quote,
			});
		},
	});
	cleanups.push(() => sideQuestionBridge.dispose());

	const probedPdfSessions = new Set<string>();

	const transcriptObservers = installTranscriptObservers({
		getSessionId: currentSessionId,
		hasSessionPdfs: (sid) => {
			if (!probedPdfSessions.has(sid)) {
				probedPdfSessions.add(sid);
				void fetchSessionPdfs(sid).then((pdfs) => {
					if (pdfs.length > 0 && !disposed && !ctx.signal.aborted) {
						transcriptObservers.scanNow();
					}
				});
			}
			return (
				(knownPdfsBySession.get(sid)?.length ?? 0) > 0 ||
				panels.has(sid) ||
				document.querySelector('[data-lhpv-file-chip="1"]') !== null
			);
		},
		getSessionCitations: (sid) => citationsBySession.get(sid) ?? [],
		requestSessionCitations: refreshSessionCitations,
		getActiveHighlightKey: () => activeHighlightKey,
		resolveKey: (sessionId, file, page, quote) =>
			`${sessionId}:${resolveSessionPdfPath(file, knownPdfsBySession.get(sessionId) ?? [], null) ?? ""}:${page ?? 1}:${quote ?? ""}`,
		getQuickCitationPreview: (req) => {
			const sessionPdfs = knownPdfsBySession.get(req.sessionId) ?? [];
			const resolved = resolveSessionPdfPath(
				req.file,
				sessionPdfs,
				panels.get(req.sessionId)?.state.activePdfPath,
			);
			const fileName = resolved ? filePathLabel(resolved) : req.file ? filePathLabel(req.file) : "PDF document";
			const cachedMeta = resolved ? getCachedPdfMetadata(resolved) : undefined;
			return {
				fileName,
				title: cachedMeta?.title ?? fileName,
				titleIsFileName: !cachedMeta?.title,
				author: cachedMeta?.author,
				year: cachedMeta?.year,
				multiplePdfs: sessionPdfs.length > 1,
				page: req.page,
				endPage: req.endPage,
				paragraphs: req.quote ? [req.quote] : [],
			};
		},
		loadCitationPreview: async (req) => {
			let sessionPdfs = knownPdfsBySession.get(req.sessionId) ?? [];
			if (sessionPdfs.length === 0) {
				sessionPdfs = await fetchSessionPdfs(req.sessionId);
			}
			const resolved = resolveSessionPdfPath(
				req.file,
				sessionPdfs,
				panels.get(req.sessionId)?.state.activePdfPath,
			);
			if (!resolved) return null;
			const preview = await loadCitationPreview(ctx, resolved, req.page, req.endPage, req.quote);
			return {
				...preview,
				multiplePdfs: sessionPdfs.length > 1,
			};
		},
		onOpenCitation: (req) => {
			if (!settings.autoOpenOnCitation && !panels.has(req.sessionId)) return;
			void openOrUpdatePanel({
				sessionId: req.sessionId,
				fileHint: req.file,
				page: req.page,
				quote: req.quote,
				quoteInferred: req.quoteInferred,
				contextHint: req.contextHint,
			});
		},
		onOpenFile: (req) => {
			void openOrUpdatePanel({
				sessionId: req.sessionId,
				fileHint: req.path,
				page: req.page ?? 1,
				quote: req.quote,
			});
		},
	});
	cleanups.push(() => transcriptObservers.dispose());
	cleanups.push(() => disposePreviewCache());

	const mergeCachedMeta = (items: readonly MentionablePdfItem[]): MentionablePdfItem[] =>
		items.map((item) => {
			const cached = getCachedPdfMetadata(item.path);
			if (!cached) return item;
			return {
				...item,
				title: item.title ?? cached.title,
				author: item.author ?? cached.author,
				year: item.year ?? cached.year,
			};
		});

	const pdfMentionAutocomplete = installPdfMentionAutocomplete({
		getSessionId: currentSessionId,
		getCachedMentionablePdfs: (sid) => {
			const key = sid ?? "__global__";
			const cached = mentionablePdfsByKey.get(key);
			if (cached && cached.length > 0) return mergeCachedMeta(cached);
			const sessionPdfs = sid ? knownPdfsBySession.get(sid) ?? [] : [];
			return mergeCachedMeta(
				sessionPdfs.map((p) => ({ path: p.path, label: p.label, source: "session" as const })),
			);
		},
		getMentionablePdfs: async (sid) => {
			const key = sid ?? "__global__";
			try {
				const res = await ctx.call<{ pdfs: MentionablePdfItem[] }>("list-mentionable-pdfs", {
					...(sid ? { sessionId: sid } : {}),
				});
				const list = Array.isArray(res?.pdfs) ? mergeCachedMeta(res.pdfs) : [];
				mentionablePdfsByKey.set(key, list);
				return list;
			} catch {
				return mentionablePdfsByKey.get(key) ?? [];
			}
		},
	});
	cleanups.push(() => pdfMentionAutocomplete.dispose());

	cleanups.push(
		ctx.onAppEvent((event) => {
			if (event.type === "record-changed" || event.type === "turn-settled") {
				pdfMentionAutocomplete.invalidate();
				const sid = currentSessionId();
				if (sid && (!("chatId" in event) || event.chatId === sid)) {
					refreshSessionCitations(sid);
				}
			}
		}),
	);

	const closePanel = (owner: SessionPanelOwner) => {
		if (owner.closed) return;
		owner.closed = true;
		if (panels.get(owner.sessionId) === owner) panels.delete(owner.sessionId);
		try {
			owner.reactRoot.unmount();
		} catch {
			// ignore unmount race
		}
		owner.panel.dispose();
		activeHighlightKey = "";
		transcriptObservers.syncActivePills();
		ctx.refreshActions();
	};

	const renderPanel = (owner: SessionPanelOwner) => {
		if (owner.closed) return;
		owner.reactRoot.render(
			createElement(PdfViewerPanel, {
				ctx,
				state: owner.state,
				callbacks: {
					onSelectPdf: (pdfPath) => {
						const tabs = owner.state.openTabs.includes(pdfPath)
							? owner.state.openTabs
							: [...owner.state.openTabs, pdfPath];
						owner.state = {
							...owner.state,
							openTabs: tabs,
							activePdfPath: pdfPath,
							targetPage: 1,
							highlightText: null,
						};
						activeHighlightKey = "";
						transcriptObservers.syncActivePills();
						renderPanel(owner);
					},
					onCloseTab: (pdfPath) => {
						const remaining = owner.state.openTabs.filter((p) => p !== pdfPath);
						if (remaining.length === 0) {
							closePanel(owner);
							return;
						}
						const nextActive = owner.state.activePdfPath === pdfPath ? remaining[remaining.length - 1]! : owner.state.activePdfPath;
						owner.state = {
							...owner.state,
							openTabs: remaining,
							activePdfPath: nextActive,
							targetPage: 1,
							highlightText: null,
						};
						activeHighlightKey = "";
						transcriptObservers.syncActivePills();
						renderPanel(owner);
					},
					onClearHighlight: () => {
						owner.state = { ...owner.state, highlightText: null };
						activeHighlightKey = "";
						transcriptObservers.syncActivePills();
						renderPanel(owner);
					},
					onClosePanel: () => closePanel(owner),
					onAddToChat: (payload) =>
						insertNativePdfCitation({
							sessionId: owner.sessionId,
							path: payload.path,
							page: payload.page,
							text: payload.text,
						}),
					onAskPassage: (payload) =>
						sideQuestionBridge.open({
							sessionId: owner.sessionId,
							path: payload.path,
							page: payload.page,
							text: payload.text,
							anchorRect: payload.anchorRect,
						}),
				},
			}),
		);
	};

	const openOrUpdatePanel = async (opts: {
		sessionId: string;
		fileHint?: string;
		page?: number;
		quote?: string;
		quoteInferred?: boolean;
		contextHint?: string;
		knownPdfs?: SessionPdf[];
	}) => {
		if (disposed || ctx.signal.aborted) return;
		const sessionPdfs = opts.knownPdfs?.length
			? opts.knownPdfs
			: await fetchSessionPdfs(opts.sessionId);
		if (disposed || ctx.signal.aborted) return;

		// Close panels belonging to any different session if user switched chats
		for (const [sid, existingOwner] of [...panels.entries()]) {
			if (sid !== opts.sessionId) closePanel(existingOwner);
		}

		const existing = panels.get(opts.sessionId);
		const resolvedPath = resolveSessionPdfPath(opts.fileHint, sessionPdfs, existing?.state.activePdfPath);
		const mergedPdfs = [...sessionPdfs];
		if (resolvedPath && !mergedPdfs.some((p) => p.path === resolvedPath)) {
			mergedPdfs.push({ path: resolvedPath, label: filePathLabel(resolvedPath) });
		}
		knownPdfsBySession.set(opts.sessionId, mergedPdfs);

		const nextRequestId = ++requestSerial;

		if (existing && !existing.closed && existing.panel.isConnected()) {
			const tabs = resolvedPath && !existing.state.openTabs.includes(resolvedPath)
				? [...existing.state.openTabs, resolvedPath]
				: existing.state.openTabs.length > 0
					? existing.state.openTabs
					: resolvedPath
						? [resolvedPath]
						: [];
			existing.state = {
				...existing.state,
				sessionPdfs: mergedPdfs,
				openTabs: tabs,
				activePdfPath: resolvedPath ?? existing.state.activePdfPath,
				targetPage: opts.page ?? existing.state.targetPage ?? 1,
				highlightText: opts.quote ?? null,
				highlightInferred: Boolean(opts.quoteInferred),
				highlightContextHint: opts.contextHint,
				highlightRequestId: nextRequestId,
				defaultDarkMode: settings.defaultDarkMode,
			};
			activeHighlightKey = opts.quote ? `${opts.sessionId}:${resolvedPath ?? ""}:${opts.page ?? 1}:${opts.quote}` : "";
			transcriptObservers.syncActivePills();
			renderPanel(existing);
			return;
		}

		if (existing) closePanel(existing);

		const initialTabs = resolvedPath
			? [resolvedPath]
			: mergedPdfs[0]
				? [mergedPdfs[0].path]
				: [];

		let ownerRef: SessionPanelOwner | null = null;
		const panel = mountDomSidePanel({
			title: "PDF Viewer",
			defaultWidthPercent: 48,
			onDetached: () => {
				if (ownerRef) closePanel(ownerRef);
			},
		});
		if (!panel) return;

		const reactRoot = createRoot(panel.container);
		const owner: SessionPanelOwner = {
			sessionId: opts.sessionId,
			panel,
			reactRoot,
			closed: false,
			state: {
				sessionId: opts.sessionId,
				sessionPdfs: mergedPdfs,
				openTabs: initialTabs,
				activePdfPath: initialTabs[0] ?? null,
				targetPage: opts.page ?? 1,
				highlightText: opts.quote ?? null,
				highlightInferred: Boolean(opts.quoteInferred),
				highlightContextHint: opts.contextHint,
				highlightRequestId: nextRequestId,
				defaultDarkMode: settings.defaultDarkMode,
			},
		};
		ownerRef = owner;
		panels.set(opts.sessionId, owner);
		activeHighlightKey = opts.quote ? `${opts.sessionId}:${initialTabs[0] ?? ""}:${opts.page ?? 1}:${opts.quote}` : "";
		transcriptObservers.syncActivePills();
		renderPanel(owner);
		ctx.refreshActions();
	};

	// 1. Top-bar action + Mod+Shift+P shortcut (existing Plugin API v1)
	const toggleAction: PluginAction = {
		id: "toggle-pdf-viewer",
		name: "PDF",
		icon: PDF_ICON_SVG,
		shortcut: { scope: { sessions: ["teaching", "practice"] }, defaultBinding: "mod+shift+p" },
		async run(context: PluginActionContext) {
			if (context.surface !== "session") return;
			const existing = panels.get(context.sessionId);
			if (existing && !existing.closed && existing.panel.isConnected()) {
				closePanel(existing);
				return;
			}
			const fromView = context.view ? collectSessionPdfs(context.view.messages) : [];
			await openOrUpdatePanel({
				sessionId: context.sessionId,
				knownPdfs: fromView,
			});
		},
	};
	cleanups.push(ctx.registerAction(toggleAction));
	cleanups.push(
		ctx.placeAction({
			id: "session-pdf-viewer",
			actionId: "toggle-pdf-viewer",
			location: "top-bar",
			sessions: ["teaching", "practice"],
		}),
	);

	// 2. Settings rows (existing Plugin API v1)
	const buildSettingsSchema = (s: ViewerSettings): PluginSettingsSchema => ({
		rows: [
			{
				key: "defaultDarkMode",
				type: "toggle",
				label: "Default dark PDF rendering",
				description: "Start newly opened PDFs in inverted dark colors (still toggleable per document via Show original colors).",
				value: s.defaultDarkMode,
				async onChange(value) {
					applySettings(await ctx.call("set-settings", { defaultDarkMode: value }));
				},
			},
			{
				key: "autoOpenOnCitation",
				type: "toggle",
				label: "Open viewer on citation click",
				description: "Automatically open the split-screen PDF viewer when clicking an inline [p. N] citation pill.",
				value: s.autoOpenOnCitation,
				async onChange(value) {
					applySettings(await ctx.call("set-settings", { autoOpenOnCitation: value }));
				},
			},
		],
	});

	const applySettings = (raw: unknown) => {
		if (disposed || ctx.signal.aborted) return;
		const next = parseSettings(raw);
		if (next.revision < settings.revision) return;
		settings = next;
		if (settingsHandle) settingsHandle.update(buildSettingsSchema(settings));
		else settingsHandle = ctx.registerSettings(buildSettingsSchema(settings));
	};

	cleanups.push(
		ctx.onNotification((event) => {
			if (event.topic === "settings-changed") applySettings(event.data);
		}),
	);

	try {
		applySettings(await ctx.call("get-settings"));
	} catch {
		applySettings(settings);
	}

	const dispose = () => {
		if (disposed) return;
		disposed = true;
		for (const owner of [...panels.values()]) closePanel(owner);
		panels.clear();
		knownPdfsBySession.clear();
		settingsHandle?.dispose();
		for (const fn of cleanups.splice(0).reverse()) {
			try {
				fn();
			} catch {
				// ignore individual cleanup error
			}
		}
	};
	ctx.cleanup(dispose);
	return dispose;
}
