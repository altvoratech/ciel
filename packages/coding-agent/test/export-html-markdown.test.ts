import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

// Run the viewer with its real session decoder and branch traversal, before DOM setup.
function loadMarkdown(entries: unknown[]): (leafId: string) => string {
	const viewer = readFileSync(new URL("../src/core/export-html/template.js", import.meta.url), "utf8");
	const textContent = Buffer.from(JSON.stringify({ header: { id: "example" }, entries })).toString("base64");
	return runInNewContext(viewer.replace("let treeNodeMap = null;", "return branchMarkdown;"), {
		atob,
		TextDecoder,
		URLSearchParams,
		document: { getElementById: () => ({ textContent }), querySelector: () => null },
		window: { location: { search: "" } },
	});
}

describe("HTML export Markdown download", () => {
	it("uses only the selected branch and its latest edits, including deletions", () => {
		const markdown = loadMarkdown([
			{ type: "message", id: "u", parentId: null, message: { role: "user", content: "Original" } },
			{
				type: "message",
				id: "a",
				parentId: "u",
				message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Resposta A" }] },
			},
			{ type: "context_edit", id: "e", targetId: "u", parentId: "a", replacement: { content: "Antigo" } },
			{ type: "context_edit", id: "f", targetId: "u", parentId: "e", replacement: { content: "Corrigido" } },
			{ type: "context_edit", id: "g", targetId: "a", parentId: "f", replacement: null },
			{
				type: "message",
				id: "b",
				parentId: "u",
				message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Resposta B" }] },
			},
		]);
		expect(markdown("g")).toContain("> Corrigido");
		expect(markdown("g")).not.toMatch(/Original|Antigo|Resposta [AB]/);
		expect(markdown("b")).toMatch(/> Original[\s\S]*> Resposta B/);
		expect(markdown("b")).not.toContain("Corrigido");
	});

	it("keeps public text and filters injected context, credentials, tools and reasoning", () => {
		const markdown = loadMarkdown([
			{
				type: "message",
				id: "u",
				parentId: null,
				message: {
					role: "user",
					content:
						'Nota do projeto (contexto): privado\n\n<file name="a">privado</file>\n<skill name="s" location="x">\nprivado\n</skill>\n\nPedido\nAPI_KEY=privado',
				},
			},
			{
				type: "message",
				id: "m",
				parentId: "u",
				message: { role: "assistant", stopReason: "toolUse", content: [{ type: "text", text: "privado" }] },
			},
			{
				type: "message",
				id: "r",
				parentId: "m",
				message: { role: "toolResult", content: [{ type: "text", text: "privado" }] },
			},
			{
				type: "message",
				id: "a",
				parentId: "r",
				message: {
					role: "assistant",
					stopReason: "stop",
					content: [
						{ type: "thinking", thinking: "privado" },
						{ type: "text", text: "## Conclusão\n/home/privado/doc\nprivado@test.dev\n~~~ts\nprivado\n~~~" },
					],
				},
			},
			{ type: "message", id: "x", parentId: "a", message: { role: "assistant", stopReason: "error", content: [] } },
		]);
		const result = markdown("a");
		expect(result).toMatch(/> Pedido[\s\S]*> ## Conclusão\n> ~\/doc\n> \[email\]/);
		expect(result).not.toContain("privado");
		expect(markdown("x")).not.toContain("Conclusão");
	});
});
