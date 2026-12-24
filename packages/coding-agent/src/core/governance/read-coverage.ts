import type { JsonObject } from "@earendil-works/pi-ai";
import { resolveToCwd } from "../tools/path-utils.ts";

interface Page {
	path: string;
	start: number;
	lines: string[];
	repeats: number;
}

// Count delivered lines, not the requested limit. Both a user limit and the byte/line cap add a footer.
const continuation =
	/\n\n\[(?:\d+ more lines in file|Showing lines \d+-\d+ of \d+(?: \([^\n]+ limit\))?)\. Use offset=\d+ to continue\.\]$/;

/** A bounded window of direct text reads. Nested calls record arguments, not the lines the model saw. */
export class ReadCoverage {
	private pages: Page[] = [];

	forget(path: string): void {
		this.pages = this.pages.filter((page) => page.path !== path);
	}

	observe(args: JsonObject, text: string, cwd: string): boolean {
		if (typeof args.path !== "string" || args.limit === 0 || text.startsWith("Read image file [")) return false;
		const path = resolveToCwd(args.path, cwd);
		if (!text || /^\[Line \d+ is .+, exceeds /.test(text)) {
			this.forget(path);
			return false;
		}
		const start = typeof args.offset === "number" ? Math.max(1, Math.trunc(args.offset)) : 1;
		const lines = text.replace(continuation, "").split("\n");
		const pages = this.pages.filter((page) => page.path === path);
		let covered = pages.length > 0;
		// Adjacent pages can cover one reread. A changed line invalidates the other ranges too.
		for (let i = 0; i < lines.length && pages.length; i++) {
			const at = start + i;
			const previous = pages.find((page) => page.start <= at && at < page.start + page.lines.length);
			if (!previous) covered = false;
			else if (previous.lines[at - previous.start] !== lines[i]) {
				this.forget(path);
				covered = false;
				break;
			}
		}
		const repeats = covered ? (pages.at(-1)?.repeats ?? 0) + 1 : 0;
		this.pages.push({ path, start, lines, repeats });
		if (this.pages.length > 16) this.pages.shift();
		return repeats === 2;
	}
}
