"""Observation scripts are fixed by the application. Never interpolate model input."""

SENSITIVE = 'input[type=password],input[autocomplete*=password],input[autocomplete=one-time-code],input[autocomplete^="cc-"],iframe'
MASK = "input,textarea,select,[contenteditable]"

SNAPSHOT = """() => {
const visible = e => e.getClientRects().length && getComputedStyle(e).visibility === "visible";
const items = sel => Array.from(document.querySelectorAll(sel)).filter(visible).slice(0,100);
const role = e => e.getAttribute('role') || ({A:"link",BUTTON:"button",INPUT:e.type==="submit"?"button":"textbox",TEXTAREA:"textbox",SELECT:"combobox"})[e.tagName] || e.tagName;
const name = e => (e.getAttribute('aria-label') || e.labels?.[0]?.innerText || e.placeholder || e.innerText || e.title || "").trim().slice(0,160);
return {
    headings:items("h1,h2,h3,[role=heading]").map(name),
    text:(document.body?.innerText || "").slice(0,12000),
    elements:items("a,button,input,textarea,select,[role]").map(e=>({role:role(e),name:name(e),id:e.id.slice(0,100)})),
    forms:items("form").map(e=>e.getAttribute("aria-label") || e.id || e.method),
    links:items("a[href]").filter(e=>e.href.startsWith("https://")).map(e=>({text:name(e),url:e.href.slice(0,2048)}))
};
}"""
