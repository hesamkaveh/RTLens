import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { check } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { renderDoc, type Doc } from "./render";
import { CaptureHistory, MAX_HISTORY } from "./history";
import "./styles/hud.css";

type Settings = {
  fontSize: number;
  dismissOnBlur?: boolean;
};

type DocPayload = {
  doc: Doc;
  settings: Settings;
  sourceApp: string | null;
  canCapture: boolean;
};

const el = <T extends HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

const shell = el("shell");
const docEl = el("doc");
const empty = el("empty");
const emptyTitle = el("empty-title");
const emptyHint = el("empty-hint");
const emptyAction = el<HTMLButtonElement>("empty-action");
const close = el<HTMLButtonElement>("close");
const pinBtn = el<HTMLButtonElement>("pin-btn");
const hudHeader = el("hud-header");
const copyBtn = el<HTMLButtonElement>("copy-btn");
const copyLabel = el<HTMLSpanElement>("copy-label");
const historyDivider = el("history-divider");
const historyNav = el("history-nav");
const historyPrevBtn = el<HTMLButtonElement>("history-prev");
const historyNextBtn = el<HTMLButtonElement>("history-next");
const historyCounter = el<HTMLSpanElement>("history-counter");

const captureHistory = new CaptureHistory<DocPayload>(MAX_HISTORY, (payload) =>
  JSON.stringify(payload.doc.lines)
);

function updateHistoryControls(): void {
  const show = captureHistory.length > 1;
  historyDivider.hidden = !show;
  historyNav.hidden = !show;
  if (!show) return;
  historyCounter.textContent = captureHistory.position();
  historyPrevBtn.disabled = !captureHistory.canPrev();
  historyNextBtn.disabled = !captureHistory.canNext();
}

function navigateHistory(direction: "prev" | "next"): void {
  const entry = direction === "prev" ? captureHistory.prev() : captureHistory.next();
  if (!entry) return;
  showDocument(entry, false);
}

historyPrevBtn.addEventListener("click", () => navigateHistory("prev"));
historyNextBtn.addEventListener("click", () => navigateHistory("next"));

let copyTimeout: number | undefined;

async function copyDocumentText(): Promise<void> {
  const text = docEl.innerText.trim();
  if (!text) return;

  try {
    await navigator.clipboard.writeText(text);
    copyBtn.classList.add("copied");
    if (copyLabel) copyLabel.textContent = "Copied";
    if (copyTimeout) window.clearTimeout(copyTimeout);
    copyTimeout = window.setTimeout(() => {
      copyBtn.classList.remove("copied");
      if (copyLabel) copyLabel.textContent = "Copy";
    }, 1500);
  } catch (err) {
    console.error("Failed to copy text:", err);
  }
}

copyBtn.addEventListener("click", () => {
  void copyDocumentText();
});

let isPinned = false;

function updatePinState(pinned: boolean): void {
  isPinned = pinned;
  pinBtn.classList.toggle("pinned", pinned);
  pinBtn.setAttribute("aria-pressed", String(pinned));
  pinBtn.title = pinned ? "Unpin popup (close on outside click)" : "Pin popup (keep open)";
  pinBtn.setAttribute("aria-label", pinned ? "Unpin popup" : "Pin popup");
}

pinBtn.addEventListener("click", () => {
  const nextPinned = !isPinned;
  updatePinState(nextPinned);
  void invoke("set_dismiss_on_blur", { dismissOnBlur: !nextPinned });
});

emptyAction.addEventListener("click", () => {
  void invoke("open_accessibility_settings");
});

/**
 * Header height (34px) + #doc padding (4px top + 22px bottom) + #shell border (2px)
 * + 8px safety headroom so sizing never lands content into a scrollbar or clips descenders.
 */
const DOC_PADDING = 70;

/** Longest we will wait on webfonts before sizing the window anyway. */
const FONT_DEADLINE = 80;

function measureContentHeight(): number {
  if (!empty.hidden) {
    return Math.max(empty.offsetHeight, 120);
  }
  let content = 0;
  for (const child of Array.from(docEl.children)) {
    content += (child as HTMLElement).getBoundingClientRect().height;
  }
  return Math.ceil(content);
}

/**
 * Measure the rendered content and ask Rust to size and reveal the window.
 *
 * Waiting for `fonts.ready` matters: Persian and monospace faces have very different
 * metrics from the fallbacks, so measuring first would size the window to the wrong text.
 */
async function present(): Promise<void> {
  // `document.fonts.ready` can never settle here: the window is still hidden, and WKWebView
  // defers font loading for a window it is not painting. Awaiting it unguarded deadlocks
  // the measurement, so it is raced against a deadline and re-measured once it does settle.
  await Promise.race([
    document.fonts.ready.catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, FONT_DEADLINE)),
  ]);
  const height = measureContentHeight() + DOC_PADDING;
  void invoke("hud_ready", { height });
  remeasureWhenFontsLoad(height);
}

/**
 * Persian and monospace faces have very different metrics from the fallbacks, so once they
 * really are loaded the content may be a different height than what we sized the window to.
 */
function remeasureWhenFontsLoad(previous: number): void {
  void document.fonts.ready
    .then(() => {
      const height = measureContentHeight() + DOC_PADDING;
      if (Math.abs(height - previous) > 4) void invoke("hud_ready", { height });
    })
    .catch(() => undefined);
}

function showDocument(payload: DocPayload, recordHistory = true): void {
  shell.style.setProperty("--rtl-size", `${payload.settings.fontSize}px`);
  if (typeof payload.settings.dismissOnBlur === "boolean") {
    updatePinState(!payload.settings.dismissOnBlur);
  }

  const hasContent = payload.doc.lines.some((line) =>
    line.segments.some((segment) => segment.text.trim() !== "")
  );

  if (!payload.canCapture) {
    docEl.replaceChildren();
    empty.hidden = false;
    emptyAction.hidden = false;
    hudHeader.hidden = true;
    emptyTitle.textContent = "Accessibility access required";
    emptyHint.textContent =
      "RTLens needs Accessibility access to copy your selected text from terminals and apps (via ⌘C). No keystrokes are recorded or stored.";
    emptyAction.textContent = "Grant Permission…";
    void invoke("request_accessibility_permission");
  } else if (!hasContent) {
    docEl.replaceChildren();
    empty.hidden = false;
    emptyAction.hidden = true;
    hudHeader.hidden = true;
    emptyTitle.textContent = "No selection detected";
    emptyHint.textContent = "Select some text, then press the RTLens shortcut.";
  } else {
    if (recordHistory) captureHistory.push(payload);
    empty.hidden = true;
    emptyAction.hidden = true;
    hudHeader.hidden = false;
    renderDoc(docEl, payload.doc);
    updateHistoryControls();
  }

  void present();
}

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    void invoke("hide_hud");
  } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "c") {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.toString().trim() === "") {
      event.preventDefault();
      void copyDocumentText();
    }
  } else if (
    !empty.hidden
      ? false
      : (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.shiftKey
  ) {
    const selection = window.getSelection();
    if (!event.altKey && selection && !selection.isCollapsed) return;
    if (captureHistory.length <= 1) return;
    event.preventDefault();
    navigateHistory(event.key === "ArrowLeft" ? "prev" : "next");
  }
});

close.addEventListener("click", () => void invoke("hide_hud"));

function applySettings(next: Settings): void {
  shell.style.setProperty("--rtl-size", `${next.fontSize}px`);
  if (typeof next.dismissOnBlur === "boolean") {
    updatePinState(!next.dismissOnBlur);
  }
}

void listen<DocPayload>("rtlens://doc", (event) => {
  showDocument(event.payload);
  void runDailyUpdateCheck();
});
void listen<Settings>("rtlens://settings", (event) => applySettings(event.payload));
void invoke<Settings>("get_settings")
  .then(applySettings)
  .catch(() => undefined);

let checkingForUpdate = false;
let updateAvailable = false;

async function runDailyUpdateCheck() {
  if (checkingForUpdate || updateAvailable) return;
  const lastCheck = Number(localStorage.getItem("last_update_check"));
  const now = Date.now();
  const ONE_DAY = 24 * 60 * 60 * 1000;

  if (!lastCheck || now - lastCheck > ONE_DAY) {
    checkingForUpdate = true;
    try {
      const update = await check();
      if (update) {
        updateAvailable = true;
        const divider = document.getElementById("update-divider");
        const btn = document.getElementById("hud-update-btn");
        const label = document.getElementById("hud-update-label");
        
        if (divider && btn && label) {
          divider.hidden = false;
          btn.hidden = false;
          btn.onclick = async () => {
            (btn as HTMLButtonElement).disabled = true;
            label.textContent = "Downloading...";
            try {
              await update.downloadAndInstall();
              label.textContent = "Installed!";
              setTimeout(() => void relaunch(), 1000);
            } catch (e) {
              console.error(e);
              label.textContent = "Update failed. Retry";
              (btn as HTMLButtonElement).disabled = false;
            }
          };
        }
      } else {
        localStorage.setItem("last_update_check", Date.now().toString());
      }
    } catch (e) {
      console.error("Background update check failed", e);
    } finally {
      checkingForUpdate = false;
    }
  }
}
void runDailyUpdateCheck();
