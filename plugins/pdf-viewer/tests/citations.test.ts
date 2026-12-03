import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import {
	buildPdfCitationHref,
	collectSessionPdfs,
	findTextMatchOnPage,
	parsePdfCitationHref,
	preprocessPdfCitations,
	resolveSessionPdfPath,
	splitSearchSnippet,
} from "../src/citations.ts";
import { readSafeLocalPdf } from "../src/pdf-file.ts";

describe("pdf-viewer citations & matching", () => {
	it("round-trips #pdf-cite hrefs and canonicalizes unescaped spaces/colons", () => {
		const href = buildPdfCitationHref({ file: "paper.pdf", page: 4, quote: "CARE: 95 datasets" });
		const parsed = parsePdfCitationHref(href);
		assert.deepEqual(parsed, { file: "paper.pdf", page: 4, endPage: undefined, quote: "CARE: 95 datasets" });

		const raw = "See ([paper.pdf, p. 4](#pdf-cite?file=paper.pdf&page=4&quote=CARE: 95 datasets from 36 turbines)).";
		const out = preprocessPdfCitations(raw);
		assert.match(out, /\(#pdf-cite\?file=paper\.pdf&page=4&quote=CARE%3A\+95\+datasets\+from\+36\+turbines\)/);
	});

	it("rewrites multilingual shorthand citations while protecting code and math", () => {
		const md = "Details `(p. 1)` and $x (p. 2)$ stay plain, while (S. 13, „Kernidee“) and (p. 7) become links.";
		const out = preprocessPdfCitations(md, { defaultFile: "skript.pdf", enableBarePageCitations: true });
		assert.ok(out.includes("`(p. 1)`"));
		assert.ok(out.includes("$x (p. 2)$"));
		assert.match(out, /\[S\. 13\]\(#pdf-cite\?file=skript\.pdf&page=13&quote=Kernidee\)/);
		assert.match(out, /\[p\. 7\]\(#pdf-cite\?file=skript\.pdf&page=7\)/);
	});

	it("matches across PDF.js line-break boundaries, hyphen wraps, and paraphrased quotes", () => {
		const lines = [
			"Two consequences make the rule auditable, because both are",
			"visible to an operator. Between the two",
			"thresholds the model does not dispatch automatically; trans-",
			"former models were not used here.",
		];
		const lineBreakOffsets = new Set<number>();
		let rawText = "";
		for (const line of lines) {
			rawText += line;
			lineBreakOffsets.add(rawText.length);
		}

		const wrapped = findTextMatchOnPage(rawText, "the two auditable thresholds", { lineBreakOffsets });
		assert.ok(wrapped);
		assert.equal(rawText.slice(wrapped.matchIndex, wrapped.matchIndex + wrapped.matchLength), "the twothresholds");

		const dehyph = findTextMatchOnPage(rawText, "transformer models were not used", { lineBreakOffsets });
		assert.ok(dehyph);
		assert.equal(dehyph.strategy, "normalized");

		assert.equal(findTextMatchOnPage(rawText, "quantum chromodynamics lattice gauge", { lineBreakOffsets }), null);
	});

	it("collects and resolves PDFs from native session messages", () => {
		const pdfs = collectSessionPdfs([
			{ role: "user", content: [{ type: "text", text: "Read `/study/paper.pdf` please." }] },
			{ role: "assistant", content: [{ type: "toolCall", arguments: { path: "/study/appendix.pdf" } }] },
		]);
		assert.equal(pdfs.length, 2);
		assert.equal(resolveSessionPdfPath("paper.pdf", pdfs), "/study/paper.pdf");
		assert.equal(resolveSessionPdfPath("appendix", pdfs), "/study/appendix.pdf");
	});
	it("splits pre-sliced search snippets by term rather than full-page matchIndex", () => {
		const parts = splitSearchSnippet("…acceptance Test for wind turbine condition monitoring…", "test");
		assert.deepEqual(parts, {
			before: "…acceptance ",
			match: "Test",
			after: " for wind turbine condition monitoring…",
		});
		assert.equal(splitSearchSnippet("no match here", "xyz"), null);
		assert.equal(splitSearchSnippet("some text", "   "), null);
	});
});

describe("pdf-viewer safe local PDF reader", () => {
	it("reads valid PDFs and rejects non-PDFs and sensitive paths", async () => {
		const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "lhpv-test-"));
		try {
			const validPdf = path.join(tmp, "sample.pdf");
			await fs.writeFile(validPdf, Buffer.from("%PDF-1.4\n%%EOF\n"));
			const fakePdf = path.join(tmp, "fake.pdf");
			await fs.writeFile(fakePdf, "not a pdf");
			const txt = path.join(tmp, "notes.txt");
			await fs.writeFile(txt, "%PDF-1.4");

			const ok = await readSafeLocalPdf(validPdf);
			assert.equal(ok.ok, true);
			if (ok.ok) assert.equal(ok.fileName, "sample.pdf");

			assert.equal((await readSafeLocalPdf(fakePdf)).ok, false);
			assert.equal((await readSafeLocalPdf(txt)).ok, false);
			assert.equal((await readSafeLocalPdf(path.join(os.homedir(), ".ssh", "id_rsa.pdf"))).ok, false);
		} finally {
			await fs.rm(tmp, { recursive: true, force: true });
		}
	});
});
