// Dedicated child process per sandboxed plugin with an isolated QuickJS WASM module.
import {createInterface} from "node:readline";
import {getQuickJS} from "quickjs-emscripten";
import {
  layouts,
  layoutRules,
  placeholderScope,
  slots,
  validateAmounts,
  validatePlaceholder,
  validateView,
} from "./permissions.mjs";

const MAX_CONFIG_BYTES = 4096;
const MAX_PRICING_BYTES = 131072;
const BUDGET_MS = 40;

const engine = await getQuickJS();
let runtime = null;
let vm = null;
let deadline = Infinity;

function dispose() {
  if (vm) { vm.dispose(); vm = null; }
  if (runtime) { runtime.dispose(); runtime = null; }
}

function execute(code, maxBytes) {
  deadline = performance.now() + BUDGET_MS;
  const result = vm.evalCode(code);
  deadline = Infinity;
  if (result.error) {
    result.error.dispose();
    throw Error("Plugin failed or exceeded its execution budget.");
  }
  try {
    if (vm.typeof(result.value) !== "string") throw Error("Expected string result.");
    const text = vm.getString(result.value);
    if (Buffer.byteLength(text, "utf8") > maxBytes) throw Error("Plugin output too large.");
    return text;
  } finally {
    result.value.dispose();
  }
}

function init({source, permissions}) {
  if (runtime) throw Error("Already initialized.");
  runtime = engine.newRuntime();
  runtime.setMemoryLimit(4 * 1024 * 1024);
  runtime.setMaxStackSize(128 * 1024);
  runtime.setInterruptHandler(() => performance.now() >= deadline);
  vm = runtime.newContext();
  const perms = Object.assign(Object.create(null), permissions);
  const features = {views: []};
  try {
    execute(source + '\n;"ready"', MAX_CONFIG_BYTES);
    if (Object.keys(layouts).some(scope => Object.hasOwn(perms, scope))) {
      const layout = JSON.parse(execute("JSON.stringify(layout())", MAX_CONFIG_BYTES));
      layoutRules(layout, perms);
      features.layout = layout;
    }
    if (Object.hasOwn(perms, placeholderScope)) {
      features.placeholder = validatePlaceholder(JSON.parse(execute("JSON.stringify(placeholder())", MAX_CONFIG_BYTES)));
    }
    for (const slot of Object.keys(slots)) {
      if (!Object.hasOwn(perms, slot)) continue;
      features.views.push(validateView(slot, JSON.parse(execute("JSON.stringify(view(" + JSON.stringify(slot) + "))", MAX_CONFIG_BYTES))));
    }
    const keepAlive = Object.hasOwn(perms, "usage.read");
    if (keepAlive) execute('if(typeof price!=="function")throw Error(); "ready"', MAX_CONFIG_BYTES);
    else dispose();
    return {features, keepAlive};
  } catch (error) {
    dispose();
    throw error;
  }
}

function calculate({rows}) {
  if (!vm) throw Error("Plugin not initialized.");
  const raw = execute("JSON.stringify(" + JSON.stringify(rows) + ".map(entry=>price(entry)))", MAX_PRICING_BYTES);
  return validateAmounts(JSON.parse(raw), rows.length);
}

const lines = createInterface({input: process.stdin, crlfDelay: Infinity});
function send(message, exitCode = null) {
  const payload = JSON.stringify(message) + "\n";
  if (exitCode === null) process.stdout.write(payload);
  else process.stdout.end(payload, () => process.exit(exitCode));
}

lines.on("line", line => {
  try {
    const request = JSON.parse(line);
    if (request.type === "init") {
      const {features, keepAlive} = init(request);
      if (keepAlive) send({ok: true, features});
      else {
        lines.close();
        send({ok: true, features}, 0);
      }
    } else if (request.type === "calculate") {
      send({ok: true, amounts: calculate(request)});
    } else {
      throw Error("Unknown request.");
    }
  } catch (error) {
    const fatal = !vm;
    if (fatal) {
      dispose();
      lines.close();
    }
    send({ok: false, error: error.message || "Plugin error."}, fatal ? 1 : null);
  }
});

lines.on("close", () => {
  dispose();
});
