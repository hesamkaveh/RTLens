import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { classifyText, computeScrollAdjustment, RTL_CSS, RTL_RATIO } = require('../integrations/antigravity/client.cjs');
const { getClientScript, defaultPortFile } = require('../scripts/inject-antigravity.cjs');

test('text without RTL letters is left to the browser', () => {
    assert.equal(classifyText('Hello world', RTL_RATIO), null);
    assert.equal(classifyText('', RTL_RATIO), null);
});

test('Persian prose is RTL even when it starts with a Latin word', () => {
    assert.equal(classifyText('RTLens یک ابزار برای نمایش متن است', RTL_RATIO), 'rtl');
});

test('a single Persian word in English prose stays LTR', () => {
    assert.equal(classifyText('The Persian word سلام means hello in this sentence', RTL_RATIO), 'ltr');
});

test('Persian cell with technical acronyms, IDs, and slash tokens stays RTL', () => {
    assert.equal(classifyText('CDN عادی ۰٪؛ Node123 ۱۰۰٪ (۴۰/۴۰)؛ path/API ۰٪', RTL_RATIO), 'rtl');
    assert.equal(classifyText('وضعیت CDN / Proxy', RTL_RATIO), 'rtl');
    assert.equal(classifyText('وضعیت UDP (Protocol / MTU / QUIC)', RTL_RATIO), 'rtl');
});

test('RTL_CSS overrides nested dir="auto" wrappers inside classified blocks', () => {
    assert.match(RTL_CSS, /\[data-rtlens-dir="rtl"\]\s+\[dir="auto"\]/);
});

test('client script classifies blocks inside Lexical prompt editors', () => {
    assert.equal(classifyText('in متن هم moshkel داره', RTL_RATIO), 'rtl');
    assert.match(getClientScript(), /\[contenteditable="true"\]:not\(\[data-lexical-editor\]\)/);
});

test('client script is valid JavaScript and embeds Vazirmatn font', () => {
    const script = getClientScript();
    assert.doesNotThrow(() => new Function(script));
    assert.match(script, /data:font\/woff2;base64,/);
    assert.doesNotMatch(script, /__RTLENS_VAZIRMATN_DATA_URI__/);
});

test('client script includes table cells in BLOCKS', () => {
    const script = getClientScript();
    assert.match(script, /'td',\s*'th'/);
});

test('baseline plaintext rule uses :where() so [data-rtlens-dir] always wins', () => {
    assert.match(RTL_CSS, /:where\(:is\([^)]+\):not\(\.monaco-editor \*\)\)\s*\{\s*unicode-bidi:\s*plaintext\s*!important;/);
});

test('RTL_CSS scales font sizes proportionally using each element base size', () => {
    assert.match(RTL_CSS, /calc\(var\(--rtlens-base-fs\)\s*\*\s*var\(--rtlens-ag-font-scale,\s*1\)\)/);
    assert.match(getClientScript(), /!el\.closest\(SIDEBAR\)/);
});

test('RTL_CSS covers inputs and prompt editors with Persian font stack', () => {
    assert.match(RTL_CSS, /contenteditable/);
    assert.match(RTL_CSS, /data-lexical-editor/);
    assert.match(RTL_CSS, /Vazirmatn/);
    for (const match of RTL_CSS.matchAll(/font-family:\s*([^;]+);/g)) {
        assert.match(match[1], /^"Vazirmatn"/);
    }
});

test('defaultPortFile resolves platform-specific Antigravity DevToolsActivePort paths', () => {
    assert.equal(
        defaultPortFile('win32', { APPDATA: 'C:\\Users\\dev\\AppData\\Roaming' }),
        'C:\\Users\\dev\\AppData\\Roaming\\Antigravity\\DevToolsActivePort'
    );
    assert.equal(
        defaultPortFile('darwin', { HOME: '/Users/dev' }),
        '/Users/dev/Library/Application Support/Antigravity/DevToolsActivePort'
    );
    assert.equal(
        defaultPortFile('linux', { HOME: '/home/dev' }),
        '/home/dev/.config/Antigravity/DevToolsActivePort'
    );
    assert.equal(
        defaultPortFile('win32', { RTLENS_DEVTOOLS_PORT_FILE: 'D:\\custom\\port' }),
        'D:\\custom\\port'
    );
});

test('computeScrollAdjustment keeps bottom-pinned chat pinned when Persian line-height grows', () => {
    const next = computeScrollAdjustment(
        { mode: 'bottom', scrollHeight: 2000, distFromBottom: 0 },
        { scrollTop: 1400, scrollHeight: 2350, clientHeight: 600 }
    );
    assert.equal(next, 1750);
    assert.equal(
        computeScrollAdjustment(
            { mode: 'bottom', scrollHeight: 2000, distFromBottom: 0 },
            { scrollTop: 1400, scrollHeight: 2000, clientHeight: 600 }
        ),
        null
    );
});

test('computeScrollAdjustment compensates anchor shift when scrolled mid-session', () => {
    const next = computeScrollAdjustment(
        { mode: 'anchor', scrollHeight: 2000, anchorTop: 120 },
        { scrollTop: 500, scrollHeight: 2240, clientHeight: 600, anchorTop: 210 }
    );
    assert.equal(next, 590);
});
