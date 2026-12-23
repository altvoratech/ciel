// Shared by the full session export and the offline digest. Only persist the pane width.
function setupSidebar() {
	const sidebar = document.getElementById("sidebar");
	const overlay = document.getElementById("sidebar-overlay");
	const hamburger = document.getElementById("hamburger");
	const resizer = document.getElementById("sidebar-resizer");
	const storageKey = "pi-share:v1:sidebar-width";
	const mobile = window.matchMedia("(max-width: 900px)");

	function resize(width) {
		const root = document.documentElement;
		const styles = getComputedStyle(root);
		const min = parseFloat(styles.getPropertyValue("--sidebar-min-width"));
		const max = Math.min(parseFloat(styles.getPropertyValue("--sidebar-max-width")), mobile.matches ? Infinity : window.innerWidth - 320);
		const clamped = Math.max(min, Math.min(max, width));
		root.style.setProperty("--sidebar-width", `${Math.round(clamped)}px`);
	}

	function saveWidth() {
		try {
			localStorage.setItem(storageKey, String(Math.round(sidebar.getBoundingClientRect().width)));
		} catch {
			// Local files may have no storage access.
		}
	}

	try {
		const saved = localStorage.getItem(storageKey);
		if (saved !== null && Number.isFinite(Number(saved))) resize(Number(saved));
	} catch {
		// Use the stylesheet default.
	}

	resizer.addEventListener("pointerdown", (event) => {
		if (mobile.matches) return;
		event.preventDefault();
		const start = sidebar.getBoundingClientRect().width - event.clientX;
		document.body.classList.add("sidebar-resizing");
		resizer.setPointerCapture(event.pointerId);
		const move = (e) => resize(start + e.clientX);
		resizer.addEventListener("pointermove", move);
		resizer.addEventListener("lostpointercapture", () => {
			resizer.removeEventListener("pointermove", move);
			document.body.classList.remove("sidebar-resizing");
			saveWidth();
		}, { once: true });
	});
	resizer.addEventListener("dblclick", () => {
		if (mobile.matches) return;
		resize(400);
		saveWidth();
	});
	window.addEventListener("resize", () => {
		if (!mobile.matches) resize(sidebar.getBoundingClientRect().width);
	});

	function toggle(open) {
		sidebar.classList.toggle("open", open);
		overlay.classList.toggle("open", open);
		hamburger.style.display = open ? "none" : "";
		hamburger.setAttribute("aria-expanded", String(open));
	}

	hamburger.addEventListener("click", () => toggle(true));
	overlay.addEventListener("click", () => toggle(false));
	document.getElementById("sidebar-close").addEventListener("click", () => toggle(false));
}
