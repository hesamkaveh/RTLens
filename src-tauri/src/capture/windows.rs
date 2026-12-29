//! Windows selection capture: Win32 clipboard sequence polling, full-fidelity HGLOBAL
//! backup/restore, and foreground-aware synthetic copy.
//!
//! Two Windows-specific details make this reliable:
//!
//! * **Foreground-aware copy shortcut.** In terminal emulators (`WindowsTerminal.exe`,
//!   `alacritty.exe`, `wezterm-gui.exe`, `mintty.exe`, `conhost.exe`, etc.), `Ctrl+C` with
//!   no active selection sends SIGINT to the foreground process — so we synthesise
//!   `Ctrl+Shift+C` instead. In non-terminal apps (browsers, editors, Electron apps),
//!   `Ctrl+Shift+C` either does nothing or opens DevTools, so we synthesise `Ctrl+C`.
//! * **Release held trigger modifiers first.** When the user triggers RTLens with
//!   `Ctrl+Alt+R`, `Ctrl` and `Alt` are often still physically depressed. `SendInput` merges
//!   with the live keyboard state, so we release any held modifiers before sending the copy
//!   combo.

use super::{Captured, Capturer};
use rtlens_core::CaptureSource;
use std::path::Path;
use std::ptr;
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{CloseHandle, GlobalFree, HWND};
use windows_sys::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, EnumClipboardFormats, GetClipboardData, GetClipboardSequenceNumber,
    OpenClipboard, SetClipboardData,
};
use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE};
use windows_sys::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY,
    VK_C, VK_CONTROL, VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_LWIN, VK_RCONTROL, VK_RMENU, VK_RSHIFT, VK_RWIN,
    VK_SHIFT,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

/// Polling interval while waiting for the target app to write to the clipboard.
const POLL_INTERVAL: Duration = Duration::from_millis(5);

/// Grace period before restoring, so a slow app finishes writing every format it intends to.
const SETTLE: Duration = Duration::from_millis(30);

/// Maximum bytes to back up for any single clipboard format (64 MiB).
const MAX_FORMAT_BYTES: usize = 64 * 1024 * 1024;

/// Standard Win32 `CF_UNICODETEXT` format id.
const CF_UNICODETEXT: u32 = 13;

/// Formats whose clipboard handle is a GDI/metafile/owner handle rather than an `HGLOBAL`
/// memory block, and therefore cannot be safely copied via `GlobalLock`/`GlobalSize`.
fn is_hglobal_format(format: u32) -> bool {
    !matches!(
        format,
        2                  // CF_BITMAP
        | 3                // CF_METAFILEPICT
        | 9                // CF_PALETTE
        | 14               // CF_ENHMETAFILE
        | 0x0080..=0x008E  // CF_OWNERDISPLAY, CF_DSP*
        | 0x0200..=0x02FF  // CF_PRIVATEFIRST..CF_PRIVATELAST
        | 0x0300..=0x03FF  // CF_GDIOBJFIRST..CF_GDIOBJLAST
    )
}

/// Process image name (e.g. `WindowsTerminal.exe`) of the foreground window, when accessible.
pub fn frontmost_app() -> Option<String> {
    unsafe {
        let hwnd: HWND = GetForegroundWindow();
        if hwnd.is_null() {
            return None;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 {
            return None;
        }
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let mut buf = vec![0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(process, 0, buf.as_mut_ptr(), &mut len);
        CloseHandle(process);
        if ok == 0 || len == 0 {
            return None;
        }
        let full = String::from_utf16_lossy(&buf[..len as usize]);
        Path::new(&full).file_name().and_then(|n| n.to_str()).map(|s| s.to_owned())
    }
}

/// RAII guard for Win32 `OpenClipboard` / `CloseClipboard`, with a short retry loop because
/// another app (or clipboard manager) may momentarily hold the lock.
struct ClipboardGuard;

impl ClipboardGuard {
    fn open() -> Option<Self> {
        for attempt in 0..8 {
            if unsafe { OpenClipboard(ptr::null_mut()) } != 0 {
                return Some(Self);
            }
            if attempt < 7 {
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        None
    }
}

impl Drop for ClipboardGuard {
    fn drop(&mut self) {
        unsafe {
            CloseClipboard();
        }
    }
}

struct Snapshot {
    seq: u32,
    items: Vec<(u32, Vec<u8>)>,
}

fn clipboard_seq() -> u32 {
    unsafe { GetClipboardSequenceNumber() }
}

fn snapshot() -> Snapshot {
    let seq = clipboard_seq();
    let Some(_guard) = ClipboardGuard::open() else {
        return Snapshot { seq, items: Vec::new() };
    };
    let mut items = Vec::new();
    let mut fmt = 0u32;
    loop {
        fmt = unsafe { EnumClipboardFormats(fmt) };
        if fmt == 0 {
            break;
        }
        if !is_hglobal_format(fmt) {
            continue;
        }
        unsafe {
            let handle = GetClipboardData(fmt);
            if handle.is_null() {
                continue;
            }
            let size = GlobalSize(handle);
            if size == 0 || size > MAX_FORMAT_BYTES {
                continue;
            }
            let ptr = GlobalLock(handle);
            if ptr.is_null() {
                continue;
            }
            let bytes = std::slice::from_raw_parts(ptr as *const u8, size).to_vec();
            GlobalUnlock(handle);
            items.push((fmt, bytes));
        }
    }
    Snapshot { seq, items }
}

fn restore(snap: &Snapshot, expected_seq: u32) {
    if clipboard_seq() != expected_seq {
        tracing::debug!("clipboard changed after capture; skipping restore");
        return;
    }
    if snap.items.is_empty() {
        return;
    }
    let Some(_guard) = ClipboardGuard::open() else {
        tracing::warn!("could not open clipboard to restore snapshot");
        return;
    };
    unsafe {
        if EmptyClipboard() == 0 {
            tracing::warn!("EmptyClipboard failed during restore");
            return;
        }
        for (fmt, bytes) in &snap.items {
            let hmem = GlobalAlloc(GMEM_MOVEABLE, bytes.len());
            if hmem.is_null() {
                continue;
            }
            let dst = GlobalLock(hmem);
            if dst.is_null() {
                GlobalFree(hmem);
                continue;
            }
            ptr::copy_nonoverlapping(bytes.as_ptr(), dst as *mut u8, bytes.len());
            GlobalUnlock(hmem);
            if SetClipboardData(*fmt, hmem).is_null() {
                // Ownership transfers to the system only on success.
                GlobalFree(hmem);
                tracing::warn!("failed to restore clipboard format {fmt}");
            }
        }
    }
}

fn read_text() -> String {
    let Some(_guard) = ClipboardGuard::open() else {
        return String::new();
    };
    unsafe {
        let handle = GetClipboardData(CF_UNICODETEXT);
        if handle.is_null() {
            return String::new();
        }
        let size = GlobalSize(handle);
        if size < 2 {
            return String::new();
        }
        let ptr = GlobalLock(handle) as *const u16;
        if ptr.is_null() {
            return String::new();
        }
        let max_units = size / 2;
        let slice = std::slice::from_raw_parts(ptr, max_units);
        let len = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
        let text = String::from_utf16_lossy(&slice[..len]);
        GlobalUnlock(handle);
        text
    }
}

fn key_input(vk: VIRTUAL_KEY, key_up: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: 0,
                dwFlags: if key_up { KEYEVENTF_KEYUP } else { 0 },
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn send_inputs(inputs: &[INPUT]) -> bool {
    if inputs.is_empty() {
        return true;
    }
    let sent =
        unsafe { SendInput(inputs.len() as u32, inputs.as_ptr(), std::mem::size_of::<INPUT>() as i32) };
    sent == inputs.len() as u32
}

/// Synthesise `Ctrl+Shift+C` (for terminals) or `Ctrl+C` (for all other apps).
fn send_copy(use_shift: bool) -> bool {
    // Let the OS finish dispatching the global hotkey press before injecting synthetic input.
    std::thread::sleep(Duration::from_millis(25));

    // Release any modifier keys the user is still holding from the trigger shortcut (e.g.
    // Ctrl+Alt+R) so Windows does not merge Alt/Win into our copy shortcut.
    let modifiers = [VK_LMENU, VK_RMENU, VK_LWIN, VK_RWIN, VK_LCONTROL, VK_RCONTROL, VK_LSHIFT, VK_RSHIFT];
    let mut releases = Vec::new();
    for vk in modifiers {
        if unsafe { GetAsyncKeyState(vk as i32) } < 0 {
            releases.push(key_input(vk, true));
        }
    }
    if !releases.is_empty() {
        let _ = send_inputs(&releases);
        std::thread::sleep(Duration::from_millis(15));
    }

    let mut down = Vec::with_capacity(3);
    down.push(key_input(VK_CONTROL, false));
    if use_shift {
        down.push(key_input(VK_SHIFT, false));
    }
    down.push(key_input(VK_C, false));
    if !send_inputs(&down) {
        return false;
    }

    std::thread::sleep(Duration::from_millis(20));

    let mut up = Vec::with_capacity(3);
    up.push(key_input(VK_C, true));
    if use_shift {
        up.push(key_input(VK_SHIFT, true));
    }
    up.push(key_input(VK_CONTROL, true));
    send_inputs(&up)
}

pub struct WindowsCapturer;

impl Capturer for WindowsCapturer {
    fn capture(&self, budget: Duration, clipboard_fallback: bool) -> Captured {
        let app = frontmost_app();
        // When the foreground process cannot be queried (e.g. elevated terminal), default to
        // Ctrl+Shift+C so we never accidentally send SIGINT.
        let use_shift = super::should_use_ctrl_shift_c(app.as_deref());

        let before = snapshot();
        if !send_copy(use_shift) {
            let text = read_text();
            return Captured {
                source: if text.is_empty() || !clipboard_fallback {
                    CaptureSource::Empty
                } else {
                    CaptureSource::ClipboardFallback
                },
                text: if clipboard_fallback { text } else { String::new() },
                app,
            };
        }

        let deadline = Instant::now() + budget;
        let mut changed = false;
        while Instant::now() < deadline {
            if clipboard_seq() != before.seq {
                changed = true;
                break;
            }
            std::thread::sleep(POLL_INTERVAL);
        }

        if !changed {
            tracing::debug!("no clipboard change within budget; treating as no selection");
            let text = read_text();
            return Captured {
                source: if text.is_empty() || !clipboard_fallback {
                    CaptureSource::Empty
                } else {
                    CaptureSource::ClipboardFallback
                },
                text: if clipboard_fallback { text } else { String::new() },
                app,
            };
        }

        let text = read_text();
        let after_seq = clipboard_seq();

        std::thread::spawn(move || {
            std::thread::sleep(SETTLE);
            restore(&before, after_seq);
        });

        Captured { text, source: CaptureSource::Selection, app }
    }

    fn can_synthesize(&self) -> bool {
        true
    }
}
