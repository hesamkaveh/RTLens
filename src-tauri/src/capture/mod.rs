//! Getting the user's current selection out of an application that will not tell us
//! what it is.
//!
//! GPU-accelerated terminals (Ghostty, Alacritty, WezTerm) render text themselves and do
//! not expose a selection through the platform accessibility APIs, so reading
//! `AXSelectedText` returns nothing useful for exactly the applications RTLens exists to
//! serve. The reliable path is to ask the app to copy, then put the clipboard back.
//!
//! Every platform implements [`Capturer`]; only the macOS one has been run on real
//! hardware.

use rtlens_core::CaptureSource;
use std::time::Duration;

#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(target_os = "windows")]
pub mod windows;
#[cfg(target_os = "linux")]
pub mod fallback;

/// A capture attempt's result.
#[derive(Debug, Clone)]
pub struct Captured {
    pub text: String,
    pub source: CaptureSource,
    /// Bundle id / process name of the app the selection came from, when known.
    pub app: Option<String>,
}

impl Captured {
    // Used only by the non-macOS capturers.
    #[allow(dead_code)]
    pub fn empty() -> Self {
        Self { text: String::new(), source: CaptureSource::Empty, app: None }
    }
}

/// How long to wait for the target application to answer a synthetic copy.
///
/// Terminals typically respond in 15-60 ms. The ceiling is generous because a busy
/// application is slow rather than broken, and the cost of giving up early is showing the
/// user stale clipboard content.
pub const DEFAULT_BUDGET: Duration = Duration::from_millis(350);

/// Platform selection capture.
pub trait Capturer: Send + Sync {
    /// Capture the current selection, restoring the clipboard before returning.
    fn capture(&self, budget: Duration, clipboard_fallback: bool) -> Captured;

    /// Whether the OS currently permits synthesising input. When false the caller should
    /// route the user to onboarding instead of silently degrading.
    fn can_synthesize(&self) -> bool;
}

/// Whether Windows capture should synthesise `Ctrl+Shift+C` instead of `Ctrl+C`.
///
/// Terminal emulators treat `Ctrl+C` without a selection as SIGINT, which would kill a
/// running command; non-terminal apps (browsers, Electron, editors) expect `Ctrl+C` and
/// often bind `Ctrl+Shift+C` to DevTools or nothing at all. Unknown foreground processes
/// (e.g. elevated terminals we cannot inspect) default safely to `Ctrl+Shift+C`.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn should_use_ctrl_shift_c(exe_name: Option<&str>) -> bool {
    let Some(name) = exe_name else {
        return true;
    };
    matches!(
        name.to_ascii_lowercase().as_str(),
        "windowsterminal.exe"
            | "wt.exe"
            | "openconsole.exe"
            | "conhost.exe"
            | "cmd.exe"
            | "powershell.exe"
            | "pwsh.exe"
            | "alacritty.exe"
            | "wezterm-gui.exe"
            | "wezterm.exe"
            | "mintty.exe"
            | "tabby.exe"
            | "hyper.exe"
            | "conemu.exe"
            | "conemu64.exe"
            | "conemuc.exe"
            | "cmder.exe"
            | "rio.exe"
            | "ghostty.exe"
            | "kitty.exe"
            | "putty.exe"
            | "mobaxterm.exe"
            | "terminus.exe"
            | "fluentterminal.app.exe"
            | "warp.exe"
            | "wave.exe"
    )
}

/// The capturer for the platform this build targets.
pub fn platform() -> Box<dyn Capturer> {
    #[cfg(target_os = "macos")]
    {
        Box::new(macos::MacCapturer)
    }
    #[cfg(target_os = "windows")]
    {
        Box::new(windows::WindowsCapturer)
    }
    #[cfg(target_os = "linux")]
    {
        Box::new(fallback::FallbackCapturer)
    }
}

#[cfg(test)]
mod tests {
    use super::should_use_ctrl_shift_c;

    #[test]
    fn terminals_and_unknown_processes_use_ctrl_shift_c() {
        assert!(should_use_ctrl_shift_c(Some("WindowsTerminal.exe")));
        assert!(should_use_ctrl_shift_c(Some("pwsh.exe")));
        assert!(should_use_ctrl_shift_c(Some("ALACRITTY.EXE")));
        assert!(should_use_ctrl_shift_c(Some("wezterm-gui.exe")));
        assert!(should_use_ctrl_shift_c(None));
    }

    #[test]
    fn non_terminal_apps_use_ctrl_c() {
        assert!(!should_use_ctrl_shift_c(Some("chrome.exe")));
        assert!(!should_use_ctrl_shift_c(Some("Antigravity.exe")));
        assert!(!should_use_ctrl_shift_c(Some("notepad.exe")));
        assert!(!should_use_ctrl_shift_c(Some("Code.exe")));
    }
}
