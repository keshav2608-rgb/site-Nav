import { hasSensitive } from "../shared/privacy.ts";
import type { ActionResult, SheetTargetsResult, SupportedKey } from "../shared/types.ts";

interface KeySpec {
  key: string;
  code: string;
  keyCode: number;
  text?: string;
}

const KEY_MAP: Record<SupportedKey, KeySpec> = {
  Enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  Escape: { key: "Escape", code: "Escape", keyCode: 27 },
  Tab: { key: "Tab", code: "Tab", keyCode: 9 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  Delete: { key: "Delete", code: "Delete", keyCode: 46 },
  Home: { key: "Home", code: "Home", keyCode: 36 },
  End: { key: "End", code: "End", keyCode: 35 },
  PageDown: { key: "PageDown", code: "PageDown", keyCode: 34 },
  PageUp: { key: "PageUp", code: "PageUp", keyCode: 33 },
};

type AllowedInputCommand =
  "Input.insertText" | "Input.dispatchKeyEvent" | "Input.dispatchMouseEvent";

let attachedTabId: number | null = null;
let listenerRegistered = false;

function ensureDetachListener(): void {
  if (listenerRegistered || typeof chrome === "undefined" || !chrome.debugger?.onDetach) return;
  listenerRegistered = true;
  chrome.debugger.onDetach.addListener((source) => {
    if (source.tabId !== undefined && source.tabId === attachedTabId) {
      attachedTabId = null;
    }
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sendInput(
  tabId: number,
  method: AllowedInputCommand,
  params: Record<string, unknown>,
): Promise<void> {
  await chrome.debugger.sendCommand({ tabId }, method, params);
}

async function ensureAttached(tabId: number): Promise<void> {
  ensureDetachListener();
  if (typeof chrome === "undefined" || !chrome.debugger) {
    throw new Error("Trusted input requires the Chrome debugger permission.");
  }
  if (attachedTabId === tabId) return;
  if (attachedTabId !== null) {
    await detachTab(attachedTabId);
  }
  try {
    await chrome.debugger.attach({ tabId }, "1.3");
    attachedTabId = tabId;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not attach trusted input.";
    throw new Error(
      `Could not control this tab (${message}). Close DevTools on this tab and retry.`,
    );
  }
}

export async function detachTab(tabId?: number | null): Promise<void> {
  const target = tabId ?? attachedTabId;
  if (target === null || target === undefined || attachedTabId !== target) return;
  attachedTabId = null;
  try {
    await chrome.debugger.detach({ tabId: target });
  } catch {
    // Tab may have closed or user may already have detached the debugger bar.
  }
}

export async function clickPointTrusted(tabId: number, x: number, y: number): Promise<void> {
  await ensureAttached(tabId);
  await sendInput(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await sendInput(tabId, "Input.dispatchMouseEvent", {
    type: "mousePressed",
    x,
    y,
    button: "left",
    clickCount: 1,
  });
  await sendInput(tabId, "Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x,
    y,
    button: "left",
    clickCount: 1,
  });
}

export async function pressKeyTrusted(tabId: number, key: SupportedKey): Promise<void> {
  await ensureAttached(tabId);
  const spec = KEY_MAP[key];
  await sendInput(tabId, "Input.dispatchKeyEvent", {
    type: spec.text ? "keyDown" : "rawKeyDown",
    key: spec.key,
    code: spec.code,
    windowsVirtualKeyCode: spec.keyCode,
    nativeVirtualKeyCode: spec.keyCode,
    ...(spec.text ? { text: spec.text, unmodifiedText: spec.text } : {}),
  });
  await sendInput(tabId, "Input.dispatchKeyEvent", {
    type: "keyUp",
    key: spec.key,
    code: spec.code,
    windowsVirtualKeyCode: spec.keyCode,
    nativeVirtualKeyCode: spec.keyCode,
  });
}

export async function insertTextTrusted(tabId: number, text: string): Promise<void> {
  if (hasSensitive(text)) {
    throw new Error("Sensitive credential-shaped text blocked.");
  }
  await ensureAttached(tabId);
  await sendInput(tabId, "Input.insertText", { text });
}

export async function replaceActiveTextTrusted(tabId: number, text: string): Promise<void> {
  if (hasSensitive(text)) {
    throw new Error("Sensitive credential-shaped text blocked.");
  }
  await ensureAttached(tabId);
  await sendInput(tabId, "Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "a",
    code: "KeyA",
    windowsVirtualKeyCode: 65,
    nativeVirtualKeyCode: 65,
    modifiers: 2,
    commands: ["selectAll"],
  });
  await sendInput(tabId, "Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "a",
    code: "KeyA",
    windowsVirtualKeyCode: 65,
    nativeVirtualKeyCode: 65,
    modifiers: 2,
  });
  await pressKeyTrusted(tabId, "Backspace");
  if (text.length > 0) {
    await sendInput(tabId, "Input.insertText", { text });
  }
}

export async function typeCharsTrusted(tabId: number, text: string): Promise<void> {
  if (hasSensitive(text)) {
    throw new Error("Sensitive credential-shaped text blocked.");
  }
  await ensureAttached(tabId);
  for (const ch of text) {
    await sendInput(tabId, "Input.dispatchKeyEvent", {
      type: "keyDown",
      key: ch,
      text: ch,
      unmodifiedText: ch,
    });
    await sendInput(tabId, "Input.dispatchKeyEvent", {
      type: "keyUp",
      key: ch,
    });
  }
}

function colToNumber(col: string): number {
  let num = 0;
  for (const ch of col.toUpperCase()) {
    num = num * 26 + (ch.charCodeAt(0) - 64);
  }
  return num;
}

function numberToCol(num: number): string {
  let n = num;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function parseStartCell(cell: string): { col: number; row: number } {
  const m = cell.match(/^([A-Z]{1,2})([1-9]\d{0,3})$/);
  if (!m) {
    throw new Error("Invalid starting cell reference.");
  }
  return { col: colToNumber(m[1] ?? "A"), row: Number(m[2] ?? "1") };
}

async function jumpToSheetCell(
  tabId: number,
  nameBox: { x: number; y: number },
  ref: string,
): Promise<void> {
  await clickPointTrusted(tabId, nameBox.x, nameBox.y);
  await delay(80);
  await replaceActiveTextTrusted(tabId, ref);
  await pressKeyTrusted(tabId, "Enter");
  await delay(120);
}

export async function fillSheetRowsTrusted(
  tabId: number,
  getTargets: () => Promise<SheetTargetsResult>,
  startCell: string,
  rows: string[][],
): Promise<ActionResult> {
  const initial = await getTargets();
  if (
    !initial.nameBox.found ||
    initial.nameBox.x === undefined ||
    initial.nameBox.y === undefined
  ) {
    return {
      ok: false,
      error: initial.nameBox.error || "Google Sheets Name Box was not found on this tab.",
    };
  }
  const nameBox = { x: initial.nameBox.x, y: initial.nameBox.y };
  const hasFormulaBar =
    initial.formulaBar.found &&
    initial.formulaBar.x !== undefined &&
    initial.formulaBar.y !== undefined;
  const formulaBar = hasFormulaBar
    ? { x: initial.formulaBar.x as number, y: initial.formulaBar.y as number }
    : null;

  const start = parseStartCell(startCell);
  let maxCols = 0;
  let written = 0;
  let useCharTyping = !formulaBar;
  let firstCellRef: string | null = null;
  let firstCellExpected = "";

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] ?? [];
    if (row.length > maxCols) maxCols = row.length;

    for (let c = 0; c < row.length; c++) {
      const clean = (row[c] ?? "").replace(/\r?\n/g, " ");
      if (clean.length === 0) continue;

      const cellRef = `${numberToCol(start.col + c)}${start.row + r}`;
      if (firstCellRef === null) {
        firstCellRef = cellRef;
        firstCellExpected = clean;
      }

      // Select the exact target cell via Name Box, then explicitly enter edit mode before typing.
      await jumpToSheetCell(tabId, nameBox, cellRef);
      if (formulaBar) {
        await clickPointTrusted(tabId, formulaBar.x, formulaBar.y);
        await delay(55);
      } else {
        await pressKeyTrusted(tabId, "Enter");
        await delay(65);
      }

      if (useCharTyping) {
        await typeCharsTrusted(tabId, clean);
      } else {
        await replaceActiveTextTrusted(tabId, clean);
      }

      // Probe the first written cell before committing to confirm Sheets actually accepted the input.
      if (cellRef === firstCellRef && formulaBar && !useCharTyping) {
        await delay(50);
        const probe = await getTargets();
        if (!(probe.formulaBar.text || "").includes(clean.slice(0, Math.min(clean.length, 6)))) {
          useCharTyping = true;
          await clickPointTrusted(tabId, formulaBar.x, formulaBar.y);
          await delay(40);
          await typeCharsTrusted(tabId, clean);
        }
      }

      await pressKeyTrusted(tabId, "Enter");
      await delay(75);
      written++;
    }
  }

  // Re-select the first written cell to verify persistence before claiming success.
  if (firstCellRef && formulaBar) {
    await jumpToSheetCell(tabId, nameBox, firstCellRef);
    await delay(100);
    const verify = await getTargets();
    const observed = (verify.formulaBar.text || "").trim();
    const needle = firstCellExpected.slice(0, Math.min(firstCellExpected.length, 6)).toLowerCase();
    if (!observed?.toLowerCase().includes(needle)) {
      return {
        ok: false,
        error: `Cells were selected, but Google Sheets did not persist text in ${firstCellRef}. Make sure the sheet is editable and the Formula Bar is visible.`,
      };
    }
  }

  const endCol = numberToCol(start.col + Math.max(0, maxCols - 1));
  const endRow = start.row + rows.length - 1;
  const range = `${startCell}:${endCol}${endRow}`;
  await jumpToSheetCell(tabId, nameBox, range);

  return {
    ok: true,
    detail: `Filled ${rows.length} rows (${written} cells) in ${range} and selected the range`,
  };
}
