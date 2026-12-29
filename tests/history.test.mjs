import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CaptureHistory } from "../src/history.ts";

test("CaptureHistory navigates back and forth and caps at max length", () => {
  const history = new CaptureHistory(3, (item) => item.text);
  assert.equal(history.length, 0);
  assert.equal(history.current(), null);
  assert.equal(history.prev(), null);
  assert.equal(history.next(), null);

  history.push({ text: "first" });
  history.push({ text: "second" });
  history.push({ text: "third" });
  assert.equal(history.length, 3);
  assert.equal(history.position(), "3/3");
  assert.equal(history.canPrev(), true);
  assert.equal(history.canNext(), false);

  assert.deepEqual(history.prev(), { text: "second" });
  assert.equal(history.position(), "2/3");
  assert.equal(history.canNext(), true);

  assert.deepEqual(history.prev(), { text: "first" });
  assert.equal(history.position(), "1/3");
  assert.equal(history.canPrev(), false);
  assert.equal(history.prev(), null);

  assert.deepEqual(history.next(), { text: "second" });
  assert.equal(history.position(), "2/3");

  // Pushing a fourth item drops the oldest ("first") and jumps to the newest.
  history.push({ text: "fourth" });
  assert.equal(history.length, 3);
  assert.equal(history.position(), "3/3");
  assert.deepEqual(history.current(), { text: "fourth" });
  assert.deepEqual(history.prev(), { text: "third" });
  assert.deepEqual(history.prev(), { text: "second" });
  assert.equal(history.prev(), null);
});

test("CaptureHistory deduplicates consecutive identical captures", () => {
  const history = new CaptureHistory(5, (item) => item.text);
  history.push({ text: "سلام", v: 1 });
  history.push({ text: "سلام", v: 2 });
  assert.equal(history.length, 1);
  assert.deepEqual(history.current(), { text: "سلام", v: 2 });
});

test("HUD history controls are excluded from window dragging", () => {
  const index = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(index, /id="history-nav"[^>]*data-tauri-drag-region="false"/s);
  assert.match(index, /id="history-prev"[^>]*data-tauri-drag-region="false"/s);
  assert.match(index, /id="history-next"[^>]*data-tauri-drag-region="false"/s);
});
