// Only host-owned descriptions appear as permission headings in Settings.
export const descriptions = Object.freeze({
  "ui.sidebar.project":"Show counts under expanded sidebar groups",
  "ui.sidebar.right":"Add a usage card to thread details",
  "ui.sidebar.thread":"Show status and pricing on thread rows",
  "ui.composer.placeholder":"Style the empty prompt without reading drafts",
  "usage.read":"Read token counts and public rates for loaded turns",
  "ui.message.footer":"Display a price beside response timestamps",
  "ui.composer":"Display a total beneath the model",
  "ui.thread.spacing":"Change the spacing between lines in assistant replies",
  "ui.thread.width":"Change the maximum width of assistant replies",
  "ui.sidebar.spacing":"Change the padding of thread rows",
  "native.execute":"Unrestricted local execution as your user. Can read credentials and chats, run commands, change files and access the network."
});

// Values and CSS selectors are both host-owned. Plugins supply only preset names.
export const layouts = {
  "ui.thread.spacing":['[data-message-role="assistant"] p',"line-height",{compact:"1.4",relaxed:"1.85"}],
  "ui.thread.width":['[data-message-role="assistant"]',"max-width",{compact:"min(100%,60ch)",relaxed:"min(100%,85ch)"}],
  "ui.sidebar.spacing":['[data-t3-status]',"padding-block",{compact:"1px",relaxed:"5px"}],
};

// Expand only named groups. Native execution is never inherited.
export function expandPermissions(requested) {
  const expanded = Object.create(null);
  const groups = ["sandbox.*","ui.thread.*","ui.sidebar.*"];
  for (const [key,reasons] of Object.entries(requested??{})) {
    const keys = groups.includes(key) ? Object.keys(descriptions).filter(scope=>
      scope !== "native.execute" && (key==="sandbox.*" || scope.startsWith(key.slice(0,-1)))) : [key];
    for (const scope of keys) {
      if (Object.hasOwn(expanded,scope)) throw Error("Overlapping permission requests.");
      expanded[scope] = reasons;
    }
  }
  return expanded;
}

export function layoutRules(config, permissions) {
  if (!config || typeof config !== "object" || Array.isArray(config)) throw Error("Invalid layout.");
  return Object.entries(config).map(([scope,preset])=>{
    if (!Object.hasOwn(layouts,scope) || !Object.hasOwn(permissions,scope)) throw Error("Missing layout permission.");
    const [selector,property,values] = layouts[scope];
    if (typeof preset !== "string" || !Object.hasOwn(values,preset)) throw Error("Invalid layout preset.");
    return selector+"{"+property+":"+values[preset]+"!important}";
  }).join("\n");
}
