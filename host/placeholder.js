// Style the placeholder without replacing text nodes owned by React.
function highlightPrompts() {
  const ask = new Highlight();
  const anything = new Highlight();
  for (const element of document.querySelectorAll("div.text-placeholder")) {
    const text = element.firstChild;
    if (text?.nodeType !== Node.TEXT_NODE || !text.data.startsWith("Ask anything.")) continue;
    ask.add(new StaticRange({startContainer: text, startOffset: 0, endContainer: text, endOffset: 4}));
    anything.add(new StaticRange({startContainer: text, startOffset: 4, endContainer: text, endOffset: 12}));
  }
  CSS.highlights.set("t3-ask", ask);
  CSS.highlights.set("t3-anything", anything);
}

// Ignore streaming messages unless a placeholder was added, removed or edited.
function onComposerChange(records) {
  const selector = "div.text-placeholder";
  for (const record of records) {
    if (record.target.parentElement?.matches(selector) || record.target.matches?.(selector)) {
      return highlightPrompts();
    }
    for (const node of [...record.addedNodes, ...record.removedNodes]) {
      if (node.matches?.(selector) || node.querySelector?.(selector)) return highlightPrompts();
    }
  }
}

const placeholderObserver = new MutationObserver(onComposerChange);
let previousStyle;
function applyPlaceholderIfChanged(config) {
  const signature = JSON.stringify(config);
  if (signature === previousStyle) return;
  previousStyle = signature;
  applyPlaceholder(config);
}
const placeholderStyle = document.createElement("style");
function applyPlaceholder(config) {
  placeholderObserver.disconnect();
  CSS.highlights.delete("t3-ask");
  CSS.highlights.delete("t3-anything");
  placeholderStyle.remove();
  if (!config) return;
  const decoration = config.underline ? "underline" : "none";
  const color = config.accent === "black" ? "black" : "inherit";
  placeholderStyle.textContent = `
    ::highlight(t3-ask) { text-decoration: ${decoration}; }
    ::highlight(t3-anything) { color: ${color}; text-decoration: ${decoration}; }
  `;
  document.head.append(placeholderStyle);
  placeholderObserver.observe(document.body, {childList:true,subtree:true,characterData:true});
  highlightPrompts();
}
