import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { access, mkdtemp } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const appUrl = process.env.DASHBOARD_TEST_URL ?? "http://127.0.0.1:3002/dashboard";
const chromeCandidates = [
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
].filter(Boolean);
let browserPath;
for (const candidate of chromeCandidates) {
  try {
    await access(candidate);
    browserPath = candidate;
    break;
  } catch {
    // Try the next locally installed browser.
  }
}
assert.ok(browserPath, "Chrome or Edge is required for this browser test");

const profileDir = await mkdtemp(join(tmpdir(), "add-repository-dialog-browser-"));
const portServer = createServer();
await new Promise((resolve, reject) => {
  portServer.once("error", reject);
  portServer.listen(0, "127.0.0.1", resolve);
});
const debugPort = portServer.address().port;
await new Promise((resolve) => portServer.close(resolve));
const browser = spawn(browserPath, [
  "--headless=new",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-gpu",
  `--remote-debugging-port=${debugPort}`,
  `--user-data-dir=${profileDir}`,
  "about:blank",
], { stdio: "ignore", windowsHide: true });

let socket;
try {
  let versionResponse;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      versionResponse = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
      if (versionResponse.ok) break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  assert.ok(versionResponse?.ok, "Chrome did not expose a DevTools port");

  const newTargetResponse = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, {
    method: "PUT",
  });
  assert.equal(newTargetResponse.ok, true, "Could not create a browser tab");
  const target = await newTargetResponse.json();
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  let pausedImportResolve;
  let pausedIngestionResolve;
  const pausedImport = new Promise((resolve) => { pausedImportResolve = resolve; });
  const pausedIngestion = new Promise((resolve) => { pausedIngestionResolve = resolve; });
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
      return;
    }
    if (message.method === "Fetch.requestPaused" &&
      message.params.request.url.endsWith("/api/repositories/import")) {
      pausedImportResolve(message.params.requestId);
    } else if (message.method === "Fetch.requestPaused" &&
      message.params.request.url.endsWith("/ingest")) {
      pausedIngestionResolve(message.params.requestId);
    }
  });

  function cdp(method, params = {}) {
    const id = ++nextId;
    const result = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    socket.send(JSON.stringify({ id, method, params }));
    return result;
  }

  async function evaluate(expression) {
    const result = await cdp("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.text ?? "Browser evaluation failed");
    }
    return result.result.value;
  }

  async function waitFor(expression, expected = true) {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (await evaluate(expression) === expected) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(await evaluate(expression), expected, `Timed out waiting for ${expression}`);
  }

  async function clickElement(elementExpression, description) {
    const point = await evaluate(`(() => {
      const element = ${elementExpression};
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, disabled: element.disabled === true };
    })()`);
    assert.ok(point, `Could not find ${description}`);
    assert.equal(point.disabled, false, `${description} is disabled`);
    await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 1 });
    await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 1 });
  }

  await cdp("Page.enable");
  await cdp("Runtime.enable");
  await cdp("Page.navigate", { url: appUrl });
  await waitFor("document.readyState === 'complete'");

  const dialogOpen = "document.querySelector('dialog[aria-labelledby=add-repository-title]').open";
  const openButton = "[...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Add Repository')";
  await waitFor(`${openButton} !== undefined`);
  await waitFor(`Object.keys(${openButton}).some((key) => key.startsWith('__reactProps'))`);
  const initiallyHidden = await evaluate(`(() => {
    const dialog = document.querySelector('dialog[aria-labelledby=add-repository-title]');
    return !dialog.open && getComputedStyle(dialog).display === 'none';
  })()`);
  assert.equal(initiallyHidden, true, "A closed dialog must not render or intercept the Add Repository button");
  await clickElement(openButton, "Add Repository button");
  await waitFor(dialogOpen);
  const dialogIdentity = await evaluate("document.querySelector('dialog[aria-labelledby=add-repository-title]') === document.querySelector('[aria-label=\\\"Close add repository dialog\\\"]').closest('dialog')");
  assert.equal(dialogIdentity, true, "The close button and dialog ref target must share the rendered dialog");

  await clickElement("document.querySelector('[aria-label=\\\"Close add repository dialog\\\"]')", "X close button");
  await waitFor(dialogOpen, false);
  console.log("PASS: X closes the native dialog");

  await clickElement(openButton, "Add Repository button");
  await waitFor(dialogOpen);
  await clickElement("[...document.querySelectorAll('dialog[aria-labelledby=add-repository-title] button')].find((button) => button.textContent.trim() === 'Cancel')", "Cancel button");
  await waitFor(dialogOpen, false);
  console.log("PASS: Cancel closes the native dialog");

  await clickElement(openButton, "Add Repository button");
  await waitFor(dialogOpen);
  await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await waitFor(dialogOpen, false);
  console.log("PASS: Escape closes the native dialog");

  await clickElement(openButton, "Add Repository button");
  await waitFor(dialogOpen);
  const backdropPoint = await evaluate(`(() => { const dialog = document.querySelector('dialog[aria-labelledby=add-repository-title]'); return { x: 4, y: 4, isDialog: document.elementFromPoint(4, 4) === dialog }; })()`);
  assert.equal(backdropPoint.isDialog, true, "The chosen point must be on the dialog overlay, outside its panel");
  await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: 4, y: 4, button: "left", clickCount: 1 });
  await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: 4, y: 4, button: "left", clickCount: 1 });
  await waitFor(dialogOpen, false);
  console.log("PASS: Clicking outside the panel closes the dialog");

  await clickElement(openButton, "Add Repository button");
  await waitFor(dialogOpen);
  await cdp("Fetch.enable", { patterns: [
    { urlPattern: "*/api/repositories/import", requestStage: "Request" },
    { urlPattern: "*/api/repositories/*/ingest", requestStage: "Request" },
  ] });
  await evaluate(`(() => {
    const input = document.querySelector('#github-repository-url');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'https://github.com/example/dialog-test');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('dialog[aria-labelledby=add-repository-title] button[type=submit]').click();
  })()`);
  const registrationRequestId = await pausedImport;
  await waitFor("document.querySelector('[aria-label=\\\"Close add repository dialog\\\"]').disabled");
  await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  assert.equal(await evaluate(dialogOpen), true, "Escape must not close during submission");
  await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: 4, y: 4, button: "left", clickCount: 1 });
  await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: 4, y: 4, button: "left", clickCount: 1 });
  assert.equal(await evaluate(dialogOpen), true, "Backdrop must not close during submission");
  assert.equal(await evaluate("document.querySelector('dialog[aria-labelledby=add-repository-title] button').disabled"), true);
  assert.equal(await evaluate("[...document.querySelectorAll('dialog[aria-labelledby=add-repository-title] button')].find((button) => button.textContent.trim() === 'Cancel').disabled"), true);

  await cdp("Fetch.fulfillRequest", {
    requestId: registrationRequestId,
    responseCode: 200,
    responseHeaders: [{ name: "content-type", value: "application/json" }],
    body: Buffer.from(JSON.stringify({ repository: { id: "test-repository-id" } })).toString("base64"),
  });
  const ingestionRequestId = await Promise.race([
    pausedIngestion,
    new Promise((_, reject) => setTimeout(() => reject(new Error("Ingestion request was not intercepted")), 5_000)),
  ]);
  await cdp("Fetch.fulfillRequest", {
    requestId: ingestionRequestId,
    responseCode: 200,
    responseHeaders: [{ name: "content-type", value: "application/json" }],
    body: Buffer.from(JSON.stringify({ status: "completed" })).toString("base64"),
  });
  await waitFor(dialogOpen, false);
  await clickElement(openButton, "Add Repository button");
  await waitFor(dialogOpen);
  console.log("PASS: Dismissal is blocked while busy and the dialog reopens after completion");

  await cdp("Fetch.disable").catch(() => {});
  console.log("Browser dialog lifecycle checks passed.");
} finally {
  socket?.close();
  browser.kill();
}
