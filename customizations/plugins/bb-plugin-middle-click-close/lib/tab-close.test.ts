import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
  findHideRightPanelButton,
  findPaneCloseButton,
  findTabCloseButton,
  findThreadInfoTab,
  handleMiddleClickOnTab,
} from "./tab-close.ts";

function setupDom() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://bb.local/",
  });
  const { window } = dom;
  Object.defineProperty(globalThis, "window", { value: window, configurable: true });
  Object.defineProperty(globalThis, "document", {
    value: window.document,
    configurable: true,
  });
  Object.defineProperty(globalThis, "Element", {
    value: window.Element,
    configurable: true,
  });
  Object.defineProperty(globalThis, "HTMLButtonElement", {
    value: window.HTMLButtonElement,
    configurable: true,
  });
  Object.defineProperty(globalThis, "MouseEvent", {
    value: window.MouseEvent,
    configurable: true,
  });
  return window.document;
}

function tabStrip(doc: Document, opts?: { pinned?: boolean; disabled?: boolean }) {
  const strip = doc.createElement("div");
  strip.setAttribute("data-testid", "secondary-panel-tab-strip");

  const paneClose = doc.createElement("button");
  paneClose.setAttribute("aria-label", "Close pane");
  strip.append(paneClose);

  const pill = doc.createElement("div");
  pill.className = "group/tab-pill relative inline-flex";
  const select = doc.createElement("button");
  select.type = "button";
  select.textContent = "zsh";
  pill.append(select);

  if (!opts?.pinned) {
    const close = doc.createElement("button");
    close.type = "button";
    close.setAttribute("data-tab-pill-close", "true");
    close.setAttribute("aria-label", "Close zsh");
    close.disabled = Boolean(opts?.disabled);
    pill.append(close);
  }

  strip.append(pill);
  doc.body.append(strip);
  return { strip, pill, select, paneClose };
}

const doc = setupDom();

{
  const { select, pill } = tabStrip(doc);
  const close = pill.querySelector("[data-tab-pill-close]");
  assert.equal(findTabCloseButton(select), close);
  assert.equal(findTabCloseButton(close), close);
}

{
  const { paneClose } = tabStrip(doc);
  assert.equal(findTabCloseButton(paneClose), null);
}

{
  const { select } = tabStrip(doc, { pinned: true });
  assert.equal(findTabCloseButton(select), null);
}

{
  const { select } = tabStrip(doc, { disabled: true });
  assert.equal(findTabCloseButton(select), null);
}

{
  const { select, pill } = tabStrip(doc);
  const close = pill.querySelector("[data-tab-pill-close]") as HTMLButtonElement;
  let clicked = 0;
  close.addEventListener("click", () => {
    clicked += 1;
  });
  const down = new MouseEvent("mousedown", { button: 1, bubbles: true, cancelable: true });
  Object.defineProperty(down, "target", { value: select });
  assert.equal(handleMiddleClickOnTab(down), true);
  assert.equal(down.defaultPrevented, true);
  assert.equal(clicked, 0);

  const aux = new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true });
  Object.defineProperty(aux, "target", { value: select });
  assert.equal(handleMiddleClickOnTab(aux), true);
  assert.equal(clicked, 1);
}

{
  const { select } = tabStrip(doc);
  const left = new MouseEvent("click", { button: 0, bubbles: true, cancelable: true });
  Object.defineProperty(left, "target", { value: select });
  assert.equal(handleMiddleClickOnTab(left), false);
}

function rightPanelChrome(doc: Document) {
  const chrome = doc.createElement("div");
  chrome.setAttribute("data-testid", "thread-secondary-panel-top-chrome");

  const infoWrap = doc.createElement("div");
  infoWrap.setAttribute("data-testid", "thread-info-tab");
  const info = doc.createElement("button");
  info.type = "button";
  info.setAttribute("aria-label", "Show thread info panel");
  info.title = "Thread info";
  info.textContent = "Info";
  infoWrap.append(info);

  const hide = doc.createElement("button");
  hide.type = "button";
  hide.setAttribute("aria-label", "Hide right panel (⌘.)");
  hide.textContent = "Hide";

  const paneClose = doc.createElement("button");
  paneClose.type = "button";
  paneClose.setAttribute("aria-label", "Close pane");

  chrome.append(infoWrap, hide, paneClose);
  doc.body.append(chrome);
  return { chrome, info, infoWrap, hide, paneClose };
}

{
  const { info, infoWrap, hide, paneClose } = rightPanelChrome(doc);
  assert.equal(findThreadInfoTab(info), infoWrap);
  assert.equal(findHideRightPanelButton(infoWrap), hide);
  assert.notEqual(findHideRightPanelButton(infoWrap), paneClose);
  assert.equal(findTabCloseButton(info), null);
}

{
  const { info, hide } = rightPanelChrome(doc);
  let clicked = 0;
  hide.addEventListener("click", () => {
    clicked += 1;
  });
  const down = new MouseEvent("mousedown", { button: 1, bubbles: true, cancelable: true });
  Object.defineProperty(down, "target", { value: info });
  assert.equal(handleMiddleClickOnTab(down), true);
  assert.equal(clicked, 0);

  const aux = new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true });
  Object.defineProperty(aux, "target", { value: info });
  assert.equal(handleMiddleClickOnTab(aux), true);
  assert.equal(clicked, 1);
}

{
  doc.body.replaceChildren();
  const { chrome, info, infoWrap, hide } = rightPanelChrome(doc);
  hide.remove();
  const toggle = doc.createElement("button");
  toggle.type = "button";
  toggle.setAttribute("data-testid", "window-right-panel-toggle");
  toggle.setAttribute("aria-label", "Hide right panel (⌘.)");
  doc.body.prepend(toggle);
  assert.equal(findHideRightPanelButton(infoWrap), toggle);

  let clicked = 0;
  toggle.addEventListener("click", () => {
    clicked += 1;
  });
  const aux = new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true });
  Object.defineProperty(aux, "target", { value: info });
  assert.equal(handleMiddleClickOnTab(aux), true);
  assert.equal(clicked, 1);

  toggle.setAttribute("aria-label", "Show right panel (⌘.)");
  assert.equal(findHideRightPanelButton(infoWrap), null);
  chrome.remove();
  toggle.remove();
}

function splitPane(doc: Document) {
  const pane = doc.createElement("div");
  pane.setAttribute("data-split-pane-id", "pane-1");

  const header = doc.createElement("div");
  const titleWrap = doc.createElement("div");
  const title = doc.createElement("p");
  title.textContent = "Collect Roon-machi related Items";
  titleWrap.append(title);

  const actions = doc.createElement("div");
  actions.setAttribute("data-thread-header-pane-actions", "");
  const close = doc.createElement("button");
  close.type = "button";
  close.setAttribute("aria-label", "Close pane");
  actions.append(close);
  header.append(titleWrap, actions);

  const body = doc.createElement("div");
  body.textContent = "chat body";

  pane.append(header, body);
  doc.body.append(pane);
  return { pane, title, close, body };
}

{
  const { title, close, body } = splitPane(doc);
  assert.equal(findPaneCloseButton(title), close);
  assert.equal(findPaneCloseButton(body), null);
  assert.equal(findPaneCloseButton(close), null);
}

{
  const { title, close } = splitPane(doc);
  let clicked = 0;
  close.addEventListener("click", () => {
    clicked += 1;
  });
  const down = new MouseEvent("mousedown", { button: 1, bubbles: true, cancelable: true });
  Object.defineProperty(down, "target", { value: title });
  assert.equal(handleMiddleClickOnTab(down), true);
  assert.equal(clicked, 0);

  const aux = new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true });
  Object.defineProperty(aux, "target", { value: title });
  assert.equal(handleMiddleClickOnTab(aux), true);
  assert.equal(clicked, 1);
}

{
  const { body } = splitPane(doc);
  const aux = new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true });
  Object.defineProperty(aux, "target", { value: body });
  assert.equal(handleMiddleClickOnTab(aux), false);
}

console.log("tab-close tests passed");
