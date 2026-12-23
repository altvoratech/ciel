// Advisory only. Keep a bounded suffix and recent prose fingerprints, never emit their contents.
const windowSize = 4096;
const stride = 128;

interface Segment {
	phrases: Set<string>;
	words: Set<string>;
	anchors: Set<string>;
}

function overlap(left: Set<string>, right: Set<string>): number {
	let common = 0;
	for (const word of left) if (right.has(word)) common++;
	return common;
}

export class ThinkingLoopDetector {
	private tail = "";
	private scanned = 0;
	private readonly prefix = new Uint16Array(windowSize);
	private pending = "";
	private readonly recent: Segment[] = [];
	private stale = 0;
	private fence = "";
	private detected = false;

	/** True once, at the first detection in this inference. */
	push(delta: string): boolean {
		if (this.detected) return false;
		for (let at = 0; at < delta.length; ) {
			const chunk = delta.slice(at, at + stride - this.scanned);
			at += chunk.length;
			this.tail = (this.tail + chunk).slice(-windowSize);
			this.scanned += chunk.length;
			if (this.scanned === stride) {
				this.scanned = 0;
				if (this.cycle()) {
					this.detected = true;
					return true;
				}
			}
			this.pending += chunk;
			while (this.pending.length) {
				const newline = this.pending.indexOf("\n");
				if (newline < 0 && this.pending.length < 700) break;
				const end = newline >= 0 && newline < 700 ? newline + 1 : 700;
				const line = this.pending.slice(0, end);
				this.pending = this.pending.slice(end);
				if (this.segment(line)) {
					this.detected = true;
					return true;
				}
			}
		}
		return false;
	}

	finish(): boolean {
		if (this.detected) return false;
		const last = this.pending;
		this.pending = "";
		this.detected = this.cycle() || this.segment(last);
		return this.detected;
	}

	// Prefix function on the reversed suffix: length minus its longest border is the period.
	private cycle(): boolean {
		const end = this.tail.length - 1;
		if (end < 179) return false;
		for (let i = 1; i <= end; i++) {
			const char = this.tail.charCodeAt(end - i);
			let matched = this.prefix[i - 1];
			while (matched && this.tail.charCodeAt(end - matched) !== char) matched = this.prefix[matched - 1];
			if (this.tail.charCodeAt(end - matched) === char) matched++;
			this.prefix[i] = matched;
			const length = i + 1;
			const period = length - matched;
			if (period > 1024 || length < 180 || length % period || length < period * 3) continue;
			const unit = this.tail.slice(-period);
			if (/^[\s\d]+$/.test(unit)) continue;
			if (length >= 1024 || (period <= 60 && length >= period * 4 && !unit.includes("\n") && /\p{L}/u.test(unit)))
				return true;
		}
		return false;
	}

	private segment(raw: string): boolean {
		const line = raw.trim();
		if (!line) return false;
		const marker = /^(?:```|~~~)/.exec(line)?.[0];
		if (marker) this.fence = this.fence === marker ? "" : this.fence || marker;
		if (this.fence || marker || line.length < 60 || /^\s{4}|[{};]|\|[^|]*\|/.test(raw)) return false;
		const anchors = new Set(line.match(/`[^`]+`|[\w.-]+(?:[./_][\w.-]+)+|[a-z]+[A-Z]\w*/g) ?? []);
		const tokens =
			line
				.toLowerCase()
				.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]|[\p{L}\p{M}]+/gu) ?? [];
		if (tokens.length < 10) return false;
		const words = new Set(tokens);
		const phrases = new Set<string>();
		for (let i = 2; i < tokens.length; i++) phrases.add(`${tokens[i - 2]} ${tokens[i - 1]} ${tokens[i]}`);
		const previous = this.recent.slice(-8);
		const newAnchor = [...anchors].some((anchor) => !previous.some((old) => old.anchors.has(anchor)));
		const novel = [...words].filter((word) => !previous.some((old) => old.words.has(word))).length;
		this.stale = !newAnchor && previous.length === 8 && novel <= words.size * 0.2 ? this.stale + 1 : 0;
		let similar = 0;
		if (!newAnchor && this.recent.length >= 7) {
			for (const old of this.recent) {
				const common = overlap(phrases, old.phrases);
				if (common >= (phrases.size + old.phrases.size - common) * 0.8) similar++;
			}
		}
		this.recent.push({ phrases, words, anchors });
		if (this.recent.length > 16) this.recent.shift();
		return similar >= 3 || this.stale >= 8;
	}
}
