import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { classifyText, RTL_CSS, RTL_RATIO } = require('../integrations/antigravity/client.cjs');
const { getClientScript } = require('../scripts/inject-antigravity.cjs');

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

test('RTL_CSS covers inputs and prompt editors with Persian font stack', () => {
    assert.match(RTL_CSS, /contenteditable/);
    assert.match(RTL_CSS, /data-lexical-editor/);
    assert.match(RTL_CSS, /Vazirmatn/);
    for (const match of RTL_CSS.matchAll(/font-family:\s*([^;]+);/g)) {
        assert.match(match[1], /^"Vazirmatn"/);
    }
});
