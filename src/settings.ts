import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { check } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import "./styles/settings.css";

type EngineOptions = {
  normalizePersian: boolean;
  softUnwrap: boolean;
  stripBackticks: boolean;
  tabWidth: number;
};

type Settings = {
  shortcut: string;
  engine: EngineOptions;
  dismissOnBlur: boolean;
  clipboardFallback: boolean;
  fontSize: number;
  antigravityRtl: boolean;
  antigravityFontScale: number;
  antigravityLineHeight: number;
};

type AntigravityStatus = {
  enabled: boolean;
  attached: number;
  error: string | null;
};

type PlatformInfo = {
  os: string;
  antigravityLaunchCmd: string;
};

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const shortcutButton = el<HTMLButtonElement>("shortcut");
const status = el("status");
const permissionsSection = el("permissions-section");
const axStatus = el("ax-status");
const antigravityStatus = el("antigravity-status");
const antigravityTypography = el("antigravity-typography");
const antigravityActions = el("antigravity-actions");
const antigravityLaunchBtn = el<HTMLButtonElement>("antigravity-launch");
const antigravityCopyCmdBtn = el<HTMLButtonElement>("antigravity-copy-cmd");

let platformOs = "macos";
let antigravityLaunchCmd = "open -a Antigravity --args --remote-debugging-port=9222";

let settings: Settings;
let recording = false;

function say(message: string, error = false): void {
  status.textContent = message;
  status.classList.toggle("error", error);
  if (!error) setTimeout(() => (status.textContent = ""), 2200);
}

async function persist(next: Settings): Promise<void> {
  try {
    settings = await invoke<Settings>("save_settings", { settings: next });
    say("Saved");
  } catch (error) {
    // A rejected shortcut leaves the old one registered, so reflect that rather than
    // showing a binding that is not actually active.
    say(String(error), true);
    render();
  }
}

/** Translate a keyboard event into the shortcut syntax the global-shortcut plugin parses. */
function toShortcut(event: KeyboardEvent): string | null {
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("Control");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (event.metaKey) parts.push(platformOs === "macos" ? "Command" : "Super");

  const code = event.code;
  let key: string | null = null;
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
  else if (/^Digit[0-9]$/.test(code)) key = code.slice(5);
  else if (/^F\d{1,2}$/.test(code)) key = code;
  else if (code === "Space") key = "Space";

  // A modifier-only combination cannot be a trigger.
  if (!key || parts.length === 0) return null;
  parts.push(key);
  return parts.join("+");
}

shortcutButton.addEventListener("click", () => {
  recording = true;
  shortcutButton.classList.add("recording");
  shortcutButton.textContent = "Press keys…";
});

window.addEventListener("keydown", (event) => {
  if (!recording) return;
  event.preventDefault();
  if (event.key === "Escape") {
    recording = false;
    shortcutButton.classList.remove("recording");
    render();
    return;
  }
  const shortcut = toShortcut(event);
  if (!shortcut) return;
  recording = false;
  shortcutButton.classList.remove("recording");
  void persist({ ...settings, shortcut });
});

function bindCheck(id: keyof Settings | keyof EngineOptions, engine: boolean): void {
  const input = el<HTMLInputElement>(id as string);
  input.addEventListener("change", () => {
    const next = engine
      ? { ...settings, engine: { ...settings.engine, [id]: input.checked } }
      : { ...settings, [id]: input.checked };
    void persist(next as Settings);
  });
}

bindCheck("softUnwrap", true);
bindCheck("normalizePersian", true);
bindCheck("stripBackticks", true);
bindCheck("dismissOnBlur", false);
bindCheck("clipboardFallback", false);
bindCheck("antigravityRtl", false);

el<HTMLInputElement>("fontSize").addEventListener("change", (event) => {
  const value = Number((event.target as HTMLInputElement).value);
  if (Number.isFinite(value)) void persist({ ...settings, fontSize: value });
});

el<HTMLInputElement>("antigravityFontScale").addEventListener("change", (event) => {
  const value = Math.max(70, Math.min(180, Math.round(Number((event.target as HTMLInputElement).value))));
  if (Number.isFinite(value)) void persist({ ...settings, antigravityFontScale: value });
});

el<HTMLInputElement>("antigravityLineHeight").addEventListener("change", (event) => {
  const raw = Number((event.target as HTMLInputElement).value);
  const value = Math.round(Math.max(1.1, Math.min(2.8, raw)) * 100) / 100;
  if (Number.isFinite(value)) void persist({ ...settings, antigravityLineHeight: value });
});

el("ax-open").addEventListener("click", () => void invoke("open_accessibility_settings"));

antigravityLaunchBtn.addEventListener("click", async () => {
  antigravityLaunchBtn.disabled = true;
  antigravityLaunchBtn.textContent = "Launching…";
  try {
    await invoke("launch_antigravity");
    say("Antigravity launched with RTL support");
    setTimeout(() => void refreshAntigravity(), 1500);
  } catch (error) {
    say(String(error), true);
  } finally {
    antigravityLaunchBtn.disabled = false;
    antigravityLaunchBtn.textContent = "Launch Antigravity with RTL";
  }
});

antigravityCopyCmdBtn.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(antigravityLaunchCmd);
    say("Launch command copied");
  } catch (error) {
    say(String(error), true);
  }
});

function render(): void {
  shortcutButton.textContent = settings.shortcut;
  el<HTMLInputElement>("softUnwrap").checked = settings.engine.softUnwrap;
  el<HTMLInputElement>("normalizePersian").checked = settings.engine.normalizePersian;
  el<HTMLInputElement>("stripBackticks").checked = settings.engine.stripBackticks;
  el<HTMLInputElement>("dismissOnBlur").checked = settings.dismissOnBlur;
  el<HTMLInputElement>("clipboardFallback").checked = settings.clipboardFallback;
  el<HTMLInputElement>("fontSize").value = String(settings.fontSize);
  el<HTMLInputElement>("antigravityRtl").checked = settings.antigravityRtl;
  el<HTMLInputElement>("antigravityFontScale").value = String(settings.antigravityFontScale ?? 100);
  el<HTMLInputElement>("antigravityLineHeight").value = String(settings.antigravityLineHeight ?? 1.75);
  antigravityTypography.hidden = !settings.antigravityRtl;
  void refreshAntigravity();
}

/// Permission can be granted while this window is open, so re-check whenever the user
/// comes back to it rather than showing a stale "required" forever.
async function refreshAccessibility(): Promise<void> {
  const trusted = await invoke<boolean>("accessibility_status");
  axStatus.textContent = trusted
    ? "Accessibility access granted"
    : "Accessibility access is required to capture a selection";
  axStatus.classList.toggle("warn", !trusted);
}

/// The watcher runs in Rust; this only mirrors what it is doing so a missing debug port
/// is visible instead of the toggle silently doing nothing.
async function refreshAntigravity(): Promise<void> {
  const state = await invoke<AntigravityStatus>("antigravity_status");
  antigravityStatus.hidden = !state.enabled;
  antigravityActions.hidden = !state.enabled || !state.error;
  if (!state.enabled) return;
  if (state.error) {
    antigravityStatus.textContent = state.error;
  } else if (state.attached > 0) {
    const windows = state.attached === 1 ? "window" : "windows";
    antigravityStatus.textContent = `Active in ${state.attached} Antigravity ${windows}`;
  } else {
    antigravityStatus.textContent = "Waiting for Antigravity…";
  }
  antigravityStatus.classList.toggle("warn", Boolean(state.error));
}

async function init(): Promise<void> {
  try {
    const info = await invoke<PlatformInfo>("platform_info");
    platformOs = info.os;
    antigravityLaunchCmd = info.antigravityLaunchCmd;
  } catch {
    // Keep defaults if unavailable.
  }
  permissionsSection.hidden = platformOs !== "macos";

  settings = await invoke<Settings>("get_settings");
  render();
  if (platformOs === "macos") {
    await refreshAccessibility();
  }

  // Reflect changes made by another settings window immediately.
  void listen<Settings>("rtlens://settings", (event) => {
    settings = event.payload;
    if (!recording) render();
  });
  if (platformOs === "macos") {
    window.addEventListener("focus", () => void refreshAccessibility());
  }
  setInterval(() => {
    if (document.visibilityState === "visible") void refreshAntigravity();
  }, 2000);

  void checkUpdateManual();
}

const updateStatus = el("update-status");
const updateBtn = el<HTMLButtonElement>("update-btn");
const checkUpdateBtn = el<HTMLButtonElement>("check-update-btn");

checkUpdateBtn.addEventListener("click", () => void checkUpdateManual());

async function checkUpdateManual() {
  checkUpdateBtn.disabled = true;
  updateStatus.textContent = "Checking for updates…";
  try {
    const update = await check();
    if (update) {
      updateStatus.textContent = `New version available: v${update.version}`;
      updateBtn.hidden = false;
      updateBtn.onclick = async () => {
        updateBtn.disabled = true;
        updateStatus.textContent = "Downloading...";
        try {
          await update.downloadAndInstall((event) => {
            if (event.event === "Finished") {
              updateStatus.textContent = "Installing...";
            }
          });
          updateStatus.textContent = "Installed! Restarting...";
          await relaunch();
        } catch (err) {
          updateStatus.textContent = "Update failed. Try again.";
          updateBtn.disabled = false;
          console.error("Failed to install update:", err);
        }
      };
    } else {
      updateBtn.hidden = true;
      updateStatus.textContent = "You are on the latest version.";
    }
  } catch (err) {
    updateBtn.hidden = true;
    updateStatus.textContent = "Check failed.";
    console.error("Failed to check for updates:", err);
  } finally {
    checkUpdateBtn.disabled = false;
  }
}

void init();
