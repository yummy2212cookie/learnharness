import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

const MAX_PDF_BYTES = 50 * 1024 * 1024; // 50 MiB ceiling for JSON-bridged PDF transfer
const PDF_MAGIC = Buffer.from("%PDF-");

const BLOCKED_SEGMENTS = new Set([
	".ssh",
	".gnupg",
	".aws",
	".azure",
	".kube",
	".docker",
	".npmrc",
	".pypirc",
	".netrc",
	".git-credentials",
]);

const BLOCKED_BASENAMES = new Set([
	"auth.json",
	".env",
	".env.local",
	".env.production",
	"chatgpt-credentials.json",
	"github-copilot-credentials.json",
	"xai-credentials.json",
]);

export interface LocalPdfReadSuccess {
	ok: true;
	bytes: Uint8Array;
	resolvedPath: string;
	fileName: string;
	size: number;
}

export interface LocalPdfReadFailure {
	ok: false;
	error: string;
}

export type LocalPdfReadResult = LocalPdfReadSuccess | LocalPdfReadFailure;

function expandLocalPath(raw: string): string {
	const trimmed = raw.trim();
	if (trimmed === "~") return os.homedir();
	if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
		return path.join(os.homedir(), trimmed.slice(2));
	}
	if (path.isAbsolute(trimmed)) return path.resolve(trimmed);
	return path.resolve(os.homedir(), trimmed);
}

function isProtectedPath(resolved: string): boolean {
	const parts = resolved.split(/[\\/]+/).filter(Boolean).map((p) => p.toLowerCase());
	for (const part of parts) {
		if (BLOCKED_SEGMENTS.has(part)) return true;
	}
	const base = path.basename(resolved).toLowerCase();
	if (BLOCKED_BASENAMES.has(base) || base.startsWith(".env.")) return true;
	return false;
}

/**
 * Safely read a local `.pdf` file on the learner's machine:
 * - Expands `~/` and resolves relative paths against `os.homedir()`
 * - Refuses protected/sensitive directories and credential files
 * - Enforces `.pdf` extension, regular file, size cap, and `%PDF-` header magic
 */
export async function readSafeLocalPdf(rawPath: string): Promise<LocalPdfReadResult> {
	if (typeof rawPath !== "string" || !rawPath.trim()) {
		return { ok: false, error: "PDF path is required." };
	}
	const expanded = expandLocalPath(rawPath);
	if (isProtectedPath(expanded)) {
		return { ok: false, error: "Access denied: protected path." };
	}

	let resolvedPath: string;
	try {
		resolvedPath = await fs.realpath(expanded);
	} catch {
		return { ok: false, error: "PDF file not found." };
	}

	if (isProtectedPath(resolvedPath)) {
		return { ok: false, error: "Access denied: protected path." };
	}
	if (path.extname(resolvedPath).toLowerCase() !== ".pdf") {
		return { ok: false, error: "Only .pdf files can be opened in PDF Viewer." };
	}

	let stat;
	try {
		stat = await fs.stat(resolvedPath);
	} catch {
		return { ok: false, error: "Unable to read PDF file metadata." };
	}
	if (!stat.isFile()) return { ok: false, error: "Path is not a regular file." };
	if (stat.size === 0) return { ok: false, error: "PDF file is empty." };
	if (stat.size > MAX_PDF_BYTES) {
		return { ok: false, error: "PDF exceeds the 50 MB viewer limit." };
	}

	let handle: fs.FileHandle | undefined;
	try {
		handle = await fs.open(resolvedPath, "r");
		const header = Buffer.alloc(PDF_MAGIC.length);
		const { bytesRead } = await handle.read(header, 0, PDF_MAGIC.length, 0);
		if (bytesRead < PDF_MAGIC.length || !header.equals(PDF_MAGIC)) {
			return { ok: false, error: "File does not have a valid %PDF- header." };
		}
		const buf = await handle.readFile();
		return {
			ok: true,
			bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
			resolvedPath,
			fileName: path.basename(resolvedPath),
			size: buf.byteLength,
		};
	} catch {
		return { ok: false, error: "Failed to read PDF file." };
	} finally {
		await handle?.close().catch(() => {});
	}
}
