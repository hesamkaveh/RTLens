// RTLens RTL support for the Antigravity chat UI.
//
// Injected into Antigravity's window over the Chrome DevTools Protocol, both by
// the RTLens app (src-tauri/src/antigravity.rs, via include_str!) and by the dev
// CLI (scripts/inject-antigravity.cjs). Evaluating it again replaces the previous
// copy; `window.__rtlens.teardown()` removes it. Required from Node (no `window`)
// it only exports the pure helpers for tests.
(function () {
    'use strict';

    // Fraction of strong letters that must be RTL for a block to be laid out RTL.
    // First-strong-character detection gets "RTLens یک ابزار است" wrong; a ratio
    // doesn't, and a single Persian word in an English sentence stays LTR.
    const RTL_RATIO = 0.35;

    // Technical tokens (ALL_CAPS acronyms like CDN/UDP/SNI, slash/dot/underscore
    // paths like fragment/ECH, and alphanumeric IDs like Decoy222/AS31549) are
    // not English prose and shouldn't pull a Persian sentence or table cell LTR.
    const TECH_TOKEN_RE = /\b(?:[A-Z]{2,}|[A-Za-z]+\d+[A-Za-z0-9]*|[A-Za-z0-9]+(?:[\/._-][A-Za-z0-9]+)+)\b/g;

    // Returns 'rtl', 'ltr' (mixed text that should be forced LTR), or null (no RTL
    // letters at all — leave it to the browser). Pure, so it can be unit-tested.
    function classifyText(text, ratio) {
        if (!text) return null;
        const rtl = (text.match(/[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/g) || []).length;
        if (rtl === 0) return null;
        const prose = text.replace(TECH_TOKEN_RE, ' ');
        const ltr = (prose.match(/[A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF]/g) || []).length;
        return rtl / (rtl + ltr) >= ratio ? 'rtl' : 'ltr';
    }

    // Replaced at injection time with a data: URI for the bundled Vazirmatn.woff2
    // so Persian text renders in Vazirmatn even when the font is not installed
    // on the user's system. Falls back to local("Vazirmatn") first when present.
    const VAZIRMATN_DATA_URI = '__RTLENS_VAZIRMATN_DATA_URI__';

    const FONT_FACE_CSS = VAZIRMATN_DATA_URI.startsWith('data:')
        ? `@font-face {
        font-family: "Vazirmatn";
        src: local("Vazirmatn"), url("${VAZIRMATN_DATA_URI}") format("woff2");
        font-weight: 100 900;
        font-display: swap;
    }\n`
        : '';

    const RTL_CSS = `
    /* Baseline: every text block and editor picks its direction from its own
       content, per paragraph/line, before any script runs. Wrapped in :where()
       so its specificity is (0,0,0) and [data-rtlens-dir="rtl"/"ltr"] always wins. */
    :where(:is(p, li, blockquote, h1, h2, h3, h4, h5, h6, td, th, textarea, [contenteditable="true"], [data-quotable="true"]):not(.monaco-editor *)) {
        unicode-bidi: plaintext !important;
        text-align: start !important;
    }

    /* Script-refined direction (ratio based) wins over first-strong detection. */
    [data-rtlens-dir="rtl"] {
        direction: rtl !important;
        unicode-bidi: isolate !important;
        text-align: right !important;
    }
    [data-rtlens-dir="ltr"] {
        direction: ltr !important;
        unicode-bidi: isolate !important;
        text-align: left !important;
    }
    /* Antigravity often wraps cell/block text in an inner <div dir="auto">; without
       overriding it, dir="auto" falls back to first-strong detection (LTR for "CDN عادی"). */
    [data-rtlens-dir="rtl"] [dir="auto"]:not(pre, code, pre *, code *, .monaco-editor *) {
        direction: rtl !important;
        unicode-bidi: isolate !important;
    }
    [data-rtlens-dir="ltr"] [dir="auto"]:not(pre, code, pre *, code *, .monaco-editor *) {
        direction: ltr !important;
        unicode-bidi: isolate !important;
    }

    :is(ul, ol)[data-rtlens-dir="rtl"] {
        padding-right: 1.75rem !important;
        padding-left: 0 !important;
        text-align: right !important;
    }

    :is(p, li, blockquote, td, th, h1, h2, h3, h4, h5, h6)[data-rtlens-dir="rtl"] {
        line-height: var(--rtlens-ag-line-height, 1.75) !important;
    }

    :root[data-rtlens-font-scale="custom"] [data-rtlens-base-fs] {
        font-size: calc(var(--rtlens-base-fs) * var(--rtlens-ag-font-scale, 1)) !important;
    }

    table[data-rtlens-dir="rtl"] {
        direction: rtl !important;
    }

    [data-rtlens-dir="rtl"]:not(ul, ol) {
        font-family: "Vazirmatn", "Shabnam", "Sahel", -apple-system, BlinkMacSystemFont, "SF Arabic", "Geeza Pro", "Segoe UI", Roboto, sans-serif !important;
    }

    /* Text inputs, textareas, and prompt editors (e.g. Lexical in Antigravity)
       always use the Persian font stack so typed Persian characters render in
       Vazirmatn instead of falling back to system Arabic (Arial / SF Arabic). */
    :is(input:not([type="checkbox"]):not([type="radio"]):not([type="password"]), textarea, [contenteditable="true"], [data-lexical-editor], [data-lexical-editor] *):not(.monaco-editor *) {
        font-family: "Vazirmatn", "Shabnam", "Sahel", -apple-system, BlinkMacSystemFont, "SF Arabic", "Geeza Pro", "Segoe UI", Roboto, sans-serif !important;
    }

    [data-testid="user-input-step"] [data-quotable="true"][data-rtlens-dir="rtl"],
    .artifact-card [data-rtlens-dir="rtl"] {
        display: block !important;
        width: 100% !important;
    }
    .artifact-card[data-rtlens-card="true"] {
        align-items: stretch !important;
    }

    /* Code stays LTR, including inline code inside RTL prose. */
    :is(pre, .monaco-editor) {
        direction: ltr !important;
        unicode-bidi: isolate !important;
        text-align: left !important;
    }
    [data-rtlens-dir="rtl"] code {
        direction: ltr !important;
        unicode-bidi: isolate !important;
    }
    `;

    // Pure scroll-compensation helper so it can be unit-tested in Node.
    // Returns the new scrollTop, or null if no adjustment is needed.
    function computeScrollAdjustment(snap, after) {
        if (snap.mode === 'bottom') {
            if (after.scrollHeight === snap.scrollHeight) return null;
            const target = Math.max(0, after.scrollHeight - after.clientHeight - snap.distFromBottom);
            return Math.abs(target - after.scrollTop) >= 1 ? target : null;
        }
        if (snap.mode === 'anchor' && typeof after.anchorTop === 'number') {
            const delta = after.anchorTop - snap.anchorTop;
            return Math.abs(delta) >= 1 ? Math.max(0, after.scrollTop + delta) : null;
        }
        return null;
    }

    if (typeof window === 'undefined') {
        if (typeof module !== 'undefined') {
            module.exports = { classifyText, computeScrollAdjustment, FONT_FACE_CSS, RTL_CSS, RTL_RATIO };
        }
        return;
    }

    if (window.__rtlens && window.__rtlens.teardown) window.__rtlens.teardown();

    const BLOCKS = [
        'p', 'li', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'td', 'th',
        '[data-testid="user-input-step"] [data-quotable="true"]',
        '[aria-label="User message"] [data-quotable="true"]',
        '.artifact-card span',
        '[data-testid="conversation-row-sidebar"] .truncate',
        '[data-testid="conversation-list-item"] .truncate',
    ].join(', ');
    // Sidebar rows are usually buttons, so they're matched explicitly above and
    // only generic controls are skipped here. Lexical prompt editors are allowed
    // so mixed Persian/English prompts get ratio-based RTL as you type.
    const SKIP = 'pre, code, .monaco-editor, script, style, svg, textarea, [contenteditable="true"]:not([data-lexical-editor]), [data-testid="worked-for-collapsible"]';
    const SIDEBAR = '[data-testid="conversation-row-sidebar"], [data-testid="conversation-list-item"]';

    // Text of a block without its code, so identifiers don't skew the ratio.
    function proseText(el) {
        let out = '';
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            if (!n.parentElement.closest('pre, code')) out += n.data;
        }
        return out;
    }

    function setDir(el, dir) {
        if (dir) {
            if (el.getAttribute('data-rtlens-dir') !== dir) el.setAttribute('data-rtlens-dir', dir);
        } else if (el.hasAttribute('data-rtlens-dir')) {
            el.removeAttribute('data-rtlens-dir');
        }
    }

    function processList(list) {
        const items = Array.from(list.children).filter((c) => c.tagName === 'LI');
        const rtl = items.filter((li) => li.getAttribute('data-rtlens-dir') === 'rtl').length;
        setDir(list, items.length > 0 && rtl * 2 >= items.length ? 'rtl' : null);
    }

    function processTable(table) {
        const cells = Array.from(table.querySelectorAll('td, th'));
        const rtl = cells.filter((c) => c.getAttribute('data-rtlens-dir') === 'rtl').length;
        setDir(table, cells.length > 0 && rtl * 2 >= cells.length ? 'rtl' : null);
    }

    function captureBaseFontSize(el, precomputedFs) {
        if (el.hasAttribute('data-rtlens-base-fs')) return;
        if (el.parentElement && el.parentElement.closest('[data-rtlens-base-fs]')) return;
        const fs = precomputedFs !== undefined ? precomputedFs : getComputedStyle(el).fontSize;
        if (fs) {
            el.style.setProperty('--rtlens-base-fs', fs);
            el.setAttribute('data-rtlens-base-fs', '');
        }
    }

    function clearBaseFontSize(el) {
        if (!el.hasAttribute('data-rtlens-base-fs')) return;
        el.style.removeProperty('--rtlens-base-fs');
        el.removeAttribute('data-rtlens-base-fs');
    }

    function findScroller(el) {
        let cur = el.parentElement;
        while (cur && cur !== document.documentElement) {
            if (cur.scrollHeight > cur.clientHeight + 1) {
                const oy = getComputedStyle(cur).overflowY;
                if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') return cur;
            }
            cur = cur.parentElement;
        }
        return null;
    }

    function snapshotScrollers(elements) {
        const scrollers = new Set();
        for (const el of elements) {
            if (!el.isConnected) continue;
            const scroller = findScroller(el);
            if (scroller) scrollers.add(scroller);
        }
        const snaps = [];
        for (const scroller of scrollers) {
            const scrollTop = scroller.scrollTop;
            const scrollHeight = scroller.scrollHeight;
            const clientHeight = scroller.clientHeight;
            const distFromBottom = scrollHeight - scrollTop - clientHeight;
            if (scrollTop > 0 && distFromBottom <= 40) {
                snaps.push({ scroller, mode: 'bottom', scrollHeight, distFromBottom });
            } else if (scrollTop > 0) {
                const sRect = scroller.getBoundingClientRect();
                let anchor = null;
                let anchorTop = null;
                for (const el of elements) {
                    if (!el.isConnected || !scroller.contains(el)) continue;
                    const r = el.getBoundingClientRect();
                    if (r.height > 0 && r.bottom > sRect.top && r.top < sRect.bottom) {
                        anchor = el;
                        anchorTop = r.top;
                        break;
                    }
                }
                if (anchor) {
                    snaps.push({ scroller, mode: 'anchor', scrollHeight, anchor, anchorTop });
                }
            }
        }
        return snaps;
    }

    function restoreScrollers(snaps) {
        for (const snap of snaps) {
            const { scroller } = snap;
            if (!scroller.isConnected) continue;
            const after = {
                scrollTop: scroller.scrollTop,
                scrollHeight: scroller.scrollHeight,
                clientHeight: scroller.clientHeight,
                anchorTop:
                    snap.mode === 'anchor' && snap.anchor && snap.anchor.isConnected
                        ? snap.anchor.getBoundingClientRect().top
                        : undefined,
            };
            const nextTop = computeScrollAdjustment(snap, after);
            if (nextTop !== null) scroller.scrollTop = nextTop;
        }
    }

    function processBatch(elements) {
        // Phase 1 (reads): snapshot scroll positions, classify text, and read base font
        // sizes BEFORE any DOM mutation so we avoid interleaved layout thrashing.
        const active = [];
        for (const el of elements) {
            if (!el.isConnected || el.closest(SKIP)) continue;
            if (el.closest('button, [role="button"]') && !el.closest(SIDEBAR)) continue;
            const dir = classifyText(proseText(el), RTL_RATIO);
            const needsBaseFs =
                dir === 'rtl' &&
                !/^(UL|OL|TABLE)$/.test(el.tagName) &&
                !el.closest(SIDEBAR) &&
                !el.hasAttribute('data-rtlens-base-fs') &&
                !(el.parentElement && el.parentElement.closest('[data-rtlens-base-fs]'));
            const baseFs = needsBaseFs ? getComputedStyle(el).fontSize : undefined;
            active.push({ el, dir, needsBaseFs, baseFs });
        }
        if (active.length === 0) return;

        const scrollSnaps = snapshotScrollers(active.map((item) => item.el));

        // Phase 2 (writes): apply direction attributes, base font sizes, lists, tables, cards.
        const lists = new Set();
        const tables = new Set();
        const cards = new Set();
        for (const { el, dir, needsBaseFs, baseFs } of active) {
            setDir(el, dir);
            if (dir === 'rtl' && !/^(UL|OL|TABLE)$/.test(el.tagName) && !el.closest(SIDEBAR)) {
                if (needsBaseFs) captureBaseFontSize(el, baseFs);
            } else {
                clearBaseFontSize(el);
            }
            if (el.tagName === 'LI' && el.parentElement && /^(UL|OL)$/.test(el.parentElement.tagName)) {
                lists.add(el.parentElement);
            }
            if (el.tagName === 'TD' || el.tagName === 'TH') {
                const table = el.closest('table');
                if (table) tables.add(table);
            }
            const card = el.closest('.artifact-card');
            if (card) cards.add(card);
        }
        lists.forEach(processList);
        tables.forEach(processTable);
        for (const card of cards) {
            if (card.querySelector('[data-rtlens-dir="rtl"]')) card.setAttribute('data-rtlens-card', 'true');
            else card.removeAttribute('data-rtlens-card');
        }

        // Phase 3: keep scroll containers anchored if Persian typography/line-height changed height.
        if (scrollSnaps.length > 0) restoreScrollers(scrollSnaps);
    }

    let dirty = new Set();
    let flushTimer = null;

    function markClosest(node) {
        const el = node.nodeType === 1 ? node : node.parentElement;
        const own = el && el.closest(BLOCKS);
        if (own) dirty.add(own);
    }

    function markSubtree(node) {
        markClosest(node);
        if (node.nodeType === 1) node.querySelectorAll(BLOCKS).forEach((b) => dirty.add(b));
    }

    function flush() {
        if (flushTimer) {
            clearTimeout(flushTimer);
            flushTimer = null;
        }
        if (dirty.size === 0) return;
        const batch = dirty;
        dirty = new Set();
        processBatch(batch);
    }

    function schedule() {
        if (!flushTimer && dirty.size) flushTimer = setTimeout(flush, 50);
    }

    let style = null;
    let observer = null;

    function start() {
        style = document.createElement('style');
        style.id = 'rtlens-smart-rtl-style';
        style.textContent = FONT_FACE_CSS + RTL_CSS;
        (document.head || document.documentElement).appendChild(style);

        observer = new MutationObserver((mutations) => {
            let hasAddedBlocks = false;
            for (const m of mutations) {
                // The target only needs its own enclosing block re-checked; only
                // newly added nodes are searched for blocks inside them.
                markClosest(m.target);
                if (m.type === 'childList' && m.addedNodes.length > 0) {
                    const before = dirty.size;
                    m.addedNodes.forEach(markSubtree);
                    if (dirty.size > before) hasAddedBlocks = true;
                }
            }
            // Flush newly mounted blocks (e.g. session switches) immediately in the
            // microtask before paint so Antigravity's scroll-to-bottom sees final heights
            // instead of jumping 50ms later. Streaming text edits stay debounced.
            if (hasAddedBlocks) flush();
            else schedule();
        });
        observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });

        markSubtree(document.documentElement);
        flush();
    }

    function onReady() {
        document.removeEventListener('DOMContentLoaded', onReady);
        start();
    }

    function configure(opts) {
        if (!opts || typeof opts !== 'object') return;
        const root = document.documentElement;
        if (typeof opts.fontScale === 'number' && opts.fontScale > 0 && opts.fontScale !== 100) {
            root.style.setProperty('--rtlens-ag-font-scale', String(opts.fontScale / 100));
            root.setAttribute('data-rtlens-font-scale', 'custom');
            document.querySelectorAll('[data-lexical-editor]').forEach(captureBaseFontSize);
        } else {
            root.style.removeProperty('--rtlens-ag-font-scale');
            root.removeAttribute('data-rtlens-font-scale');
        }
        if (typeof opts.lineHeight === 'number' && opts.lineHeight > 0) {
            root.style.setProperty('--rtlens-ag-line-height', String(opts.lineHeight));
        } else {
            root.style.removeProperty('--rtlens-ag-line-height');
        }
    }

    window.__rtlens = {
        configure,
        teardown() {
            document.removeEventListener('DOMContentLoaded', onReady);
            if (observer) observer.disconnect();
            if (flushTimer) clearTimeout(flushTimer);
            if (style) style.remove();
            const root = document.documentElement;
            root.style.removeProperty('--rtlens-ag-font-scale');
            root.style.removeProperty('--rtlens-ag-line-height');
            root.removeAttribute('data-rtlens-font-scale');
            document.querySelectorAll('[data-rtlens-base-fs]').forEach(clearBaseFontSize);
            document.querySelectorAll('[data-rtlens-dir], [data-rtlens-card]').forEach((el) => {
                el.removeAttribute('data-rtlens-dir');
                el.removeAttribute('data-rtlens-card');
            });
            delete window.__rtlens;
        },
    };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', onReady);
    else start();
})();
