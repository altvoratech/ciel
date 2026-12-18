import { type Component, Container, type TuiMouseEvent, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

/** Columns the side rails and their inner spaces take: `│ ` and ` │`. */
const RAILS = 4;
/** Narrower frames draw their sections without borders. */
const MIN_FRAME_WIDTH = 8;

/** How a frame looks: the title in the top border, a label at its right, the border color and the fill. */
export interface FrameLook {
	title: string;
	right?: string;
	border: (text: string) => string;
	bg?: (text: string) => string;
}

function padTo(text: string, width: number): string {
	const shown = truncateToWidth(text, width, "…");
	return shown + " ".repeat(Math.max(0, width - visibleWidth(shown)));
}

/**
 * Draw `sections` inside a box `width` columns wide: the title and the right label in the top border, a rule between
 * non-empty sections and side rails on every content line. The fill covers each whole line, borders included.
 */
export function frameLines(sections: readonly (readonly string[])[], width: number, look: FrameLook): string[] {
	const { border, bg = (text: string) => text } = look;
	// A section that ends its own background (a nested box, a full reset) would clear the fill up to the right rail.
	const open = bg("\u0000").split("\u0000", 1)[0];
	const keepFill = open ? (line: string) => line.replace(/\x1b\[(?:0|49)?m/g, (reset) => reset + open) : undefined;
	const inner = width - RAILS;
	// `┌ title ─ right ┐` takes seven cells besides the labels, `┌ title ─┐` five. The title always comes first.
	let right = look.right ?? "";
	if (right && visibleWidth(look.title) + visibleWidth(right) + 7 > width) right = "";
	const titleRoom = right ? width - visibleWidth(right) - 7 : width - 5;
	const title = look.title ? truncateToWidth(look.title, Math.max(0, titleRoom), "…") : "";
	const head = title ? `${border("┌ ")}${title} ` : border("┌─");
	const tail = right ? ` ${right}${border(" ┐")}` : border("─┐");
	const fill = Math.max(0, width - visibleWidth(head) - visibleWidth(tail));
	const lines = [bg(head + border("─".repeat(fill)) + tail)];
	const rule = bg(border(`├${"─".repeat(width - 2)}┤`));
	let first = true;
	for (const section of sections) {
		if (section.length === 0) continue;
		if (!first) lines.push(rule);
		first = false;
		for (const line of section) {
			const content = padTo(line, inner);
			lines.push(bg(`${border("│")} ${keepFill ? keepFill(content) : content} ${border("│")}`));
		}
	}
	lines.push(bg(border(`└${"─".repeat(width - 2)}┘`)));
	return lines;
}

/**
 * A tool block: the call in `head`, the result in `body`, drawn inside a box with the status in its top border.
 * Unframed, the sections render one after the other without borders or fill, as rows inside a tool group do.
 */
export class ToolFrame implements Component {
	readonly head = new Container();
	readonly body = new Container();
	private look: FrameLook = { title: "", border: (text) => text };
	private framed = true;
	private pad = 0;
	private rendered: { pad: number; inner: number; head: number; body: number; framed: boolean } | undefined;
	private cache?: {
		width: number;
		look: FrameLook;
		framed: boolean;
		head: readonly string[];
		body: readonly string[];
		lines: readonly string[];
	};

	setLook(look: FrameLook): void {
		this.look = look;
	}

	setFramed(framed: boolean): void {
		this.framed = framed;
	}

	/** The blank margin outside the box, matching the transcript's side margin. */
	setPad(pad: number): void {
		this.pad = pad;
	}

	invalidate(): void {
		this.cache = undefined;
		this.head.invalidate();
		this.body.invalidate();
	}

	render(width: number): readonly string[] {
		const pad = Math.min(this.pad, Math.max(0, Math.floor((width - 1) / 2)));
		const framed = this.framed && width - pad * 2 >= MIN_FRAME_WIDTH;
		const inner = framed ? width - pad * 2 - RAILS : width - pad * 2;
		const head = this.head.render(inner);
		const body = this.body.render(inner);
		this.rendered = { pad, inner, head: head.length, body: body.length, framed };
		const cache = this.cache;
		if (
			cache?.width === width &&
			cache.look === this.look &&
			cache.framed === framed &&
			cache.head === head &&
			cache.body === body
		) {
			return cache.lines;
		}
		let lines: string[];
		if (head.length === 0 && body.length === 0) lines = [];
		else if (framed) lines = frameLines([head, body], width - pad * 2, this.look);
		else lines = [...head, ...body];
		if (pad > 0) {
			const margin = " ".repeat(pad);
			lines = lines.map((line) => margin + line + margin);
		}
		this.cache = { width, look: this.look, framed, head, body, lines };
		return lines;
	}

	handleMouse(event: TuiMouseEvent): ReturnType<Container["handleMouse"]> {
		const rendered = this.rendered;
		if (!rendered) return undefined;
		const { pad, inner, head, body, framed } = rendered;
		// Outside the margin, a click on a rail or its inner space counts as a click on the line's nearest cell.
		if (event.x < pad || event.x >= event.width - pad) return undefined;
		const x = Math.min(inner - 1, Math.max(0, event.x - pad - (framed ? RAILS / 2 : 0)));
		let y = event.y - (framed ? 1 : 0);
		if (y >= 0 && y < head) return this.head.handleMouse({ ...event, x, y, width: inner, height: head });
		y -= head + (framed && head > 0 && body > 0 ? 1 : 0);
		if (y >= 0 && y < body) return this.body.handleMouse({ ...event, x, y, width: inner, height: body });
		return undefined;
	}
}
