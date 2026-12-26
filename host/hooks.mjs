import fs from "node:fs";
import path from "node:path";
import {parse} from "acorn";
import {ancestor} from "acorn-walk";

const syntax = {ecmaVersion: "latest", sourceType: "module"};

/** Return a static property without evaluating code from the desktop bundle. */
function property(node, name) {
  return node.properties.find(p => p.type === "Property" && !p.computed &&
    (p.key.name ?? p.key.value) === name)?.value;
}

/** Locate the status binding and row literals within the same lexical block. */
function sidebar(tree) {
  const bindings = [];
  const rows = [];
  ancestor(tree, {
    VariableDeclarator({id, init}, _, parents) {
      if (id.type !== "ObjectPattern" || init?.type !== "CallExpression") return;
      const state = property(id, "status");
      const thread = init.arguments[0];
      if (state?.type !== "Identifier" || thread?.type !== "Identifier" ||
          !property(id, "isWoke") || !property(id, "topStatus")) return;
      const block = parents.findLast(n => n.type === "BlockStatement" || n.type === "Program");
      bindings.push({block, state: state.name, thread: thread.name, end: init.end});
    },
    ObjectExpression(node, _, parents) {
      const parent = property(node, "data-sidebar-parent");
      if (parent?.property?.name !== "navigationParent") return;
      const candidates = bindings.filter(b => b.end < node.start && parents.includes(b.block));
      if (candidates.length !== 1) throw Error("Unsupported sidebar scope");
      const {state, thread} = candidates[0];
      rows.push({start: node.start + 1, end: node.start + 1,
        text: `"data-t3-status":${state}??"idle","data-t3-agents":${thread}.runningSubagentCount??0,`});
    },
  });
  if (rows.length !== 2) throw Error("Unsupported sidebar build");
  return rows;
}

/** Match the decoded projection by its data shape regardless of variable names. */
function projection(tree, source) {
  const matches = [];
  ancestor(tree, {ObjectExpression(node) {
    if (node.properties.length !== 2) return;
    const env = property(node, "environmentId");
    const data = property(node, "projection");
    if (env?.type !== "Identifier" || data?.type !== "Identifier") return;
    const {start, end} = node;
    matches.push({start, end, text: `(globalThis.onT3Usage?.(${env.name},${data.name}),${source.slice(start, end)})`});
  }});
  return matches;
}

/** Discover chunks by content, validate every transformation, then write to staging only. */
export function attachHooks(assets) {
  const changes = new Map();
  let sidebars = 0;
  let selectors = 0;
  for (const name of fs.readdirSync(assets, {recursive: true})) {
    if (!name.endsWith(".js")) continue;
    const file = path.join(assets, name);
    let source = fs.readFileSync(file, "utf8");
    const rows = source.includes("data-sidebar-parent") && source.includes("runningSubagentCount");
    const usage = source.includes("environmentId") && source.includes("projection");
    if (!rows && !usage) continue;
    const tree = parse(source, syntax);
    const edits = usage ? projection(tree, source) : [];
    selectors += edits.length;
    if (rows) {
      sidebars++;
      edits.push(...sidebar(tree));
    }
    if (!edits.length) continue;
    for (const {start, end, text} of edits.sort((a, b) => b.start - a.start)) {
      source = source.slice(0, start) + text + source.slice(end);
    }
    parse(source, syntax);
    changes.set(file, source);
  }
  if (sidebars !== 1) throw Error("Expected exactly one sidebar bundle.");
  if (selectors !== 1) throw Error("Unsupported thread selector");
  for (const [file, source] of changes) fs.writeFileSync(file, source);
}
