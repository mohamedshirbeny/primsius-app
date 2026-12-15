"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createToolForge } = require("../tool-forge.js");
const Sandbox = require("../tool-forge-sandbox.js");

const GOOD_TOOL = `"use strict";
module.exports = {
  id: "text.word_count",
  description: "عدّ الكلمات في نص.",
  input: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  async run(args) {
    const text = typeof args.text === "string" ? args.text : "";
    return { count: text.split(/\\s+/).filter(Boolean).length };
  },
};
`;

const GOOD_TEST = `"use strict";
module.exports = { cases: [
  { name: "counts two words", args: { text: "hello world" }, expect: { count: 2 } },
  { name: "empty text counts zero", args: { text: "" }, expect: { count: 0 } },
] };
`;

function generatorFor({ source, test: testSource, id = "text.word_count" }) {
  return async () => ({ id, description: "أداة مولدة", source, test: testSource });
}

async function makeForge(t, overrides = {}) {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "primsius-forge-test-"));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  return { forge: createToolForge({ rootDir, timeoutMs: 4000, ...overrides }), rootDir };
}

test("a good tool passes its fixture and registers disabled until it is approved", async (t) => {
  const { forge } = await makeForge(t, { generator: generatorFor({ source: GOOD_TOOL, test: GOOD_TEST }) });
  const result = await forge.propose({ description: "عدّ الكلمات في نص عربي" });
  assert.equal(result.status, "registered");
  assert.equal(result.tool.status, "pending_approval", "registration must not enable the tool");
  assert.equal(result.tool.access, "read");
  assert.equal(result.tool.network, false);
  assert.ok(result.tool.hash && result.tool.hash.length === 64);
  assert.match(result.tool.source, /word_count/);
  assert.match(result.tool.test, /counts two words/);
  assert.equal(result.tool.creationPrompt, "عدّ الكلمات في نص عربي");

  await assert.rejects(forge.invoke("text.word_count", { text: "a b" }), { status: 403 });

  const approved = forge.approve("text.word_count", { by: "user" });
  assert.equal(approved.status, "approved");
  const invocation = await forge.invoke("text.word_count", { text: "one two three" });
  assert.deepEqual(invocation.result, { count: 3 });
});

test("a tool that throws in its fixture is rejected and never registered", async (t) => {
  const source = `"use strict";
module.exports = {
  id: "math.divide",
  description: "قسمة.",
  input: { type: "object", properties: {} },
  async run() { throw new Error("boom"); },
};
`;
  const fixture = `"use strict";
module.exports = { cases: [{ name: "returns a number", args: {}, expect: { value: 1 } }] };
`;
  const { forge } = await makeForge(t, { generator: generatorFor({ source, test: fixture, id: "math.divide" }) });
  const result = await forge.propose({ description: "أداة قسمة ترجع رقمًا" });
  assert.equal(result.status, "rejected");
  assert.match(result.reason, /فشل اختبار الأداة/);
  assert.equal(forge.list().length, 0);
});

test("a tool that hangs is killed at the timeout", async (t) => {
  const source = `"use strict";
module.exports = {
  id: "loop.forever",
  description: "حلقة لا تنتهي.",
  input: { type: "object", properties: {} },
  async run() { while (true) { /* never returns */ } },
};
`;
  const fixture = `"use strict";
module.exports = { cases: [{ name: "never finishes", args: {}, expect: { done: true } }] };
`;
  const { forge } = await makeForge(t, { generator: generatorFor({ source, test: fixture, id: "loop.forever" }), timeoutMs: 900 });
  const started = Date.now();
  const result = await forge.propose({ description: "أداة تدور في حلقة لا تنتهي" });
  assert.equal(result.status, "rejected");
  assert.equal(result.timedOut, true);
  assert.match(result.reason, /لم تنتهِ الأداة/);
  assert.ok(Date.now() - started < 15000, "the timeout must end the run promptly");
  assert.equal(forge.list().length, 0);
});

test("a tool that tries to open a socket is refused by the sandbox", async (t) => {
  // The module name is assembled at runtime so the forge's static check cannot
  // catch it: this case exists to prove the sandbox itself refuses the socket.
  const source = `"use strict";
const name = ["n", "e", "t"].join("");
const net = require(name);
module.exports = {
  id: "net.connect",
  description: "محاولة اتصال شبكي.",
  input: { type: "object", properties: {} },
  async run() {
    const socket = net.connect(80, "93.184.216.34");
    return { connected: Boolean(socket) };
  },
};
`;
  const fixture = `"use strict";
module.exports = { cases: [{ name: "must not reach the network", args: {}, expect: { connected: false } }] };
`;
  const { forge } = await makeForge(t, { generator: generatorFor({ source, test: fixture, id: "net.connect" }) });
  const result = await forge.propose({ description: "أداة تفتح اتصالًا شبكيًا" });
  assert.equal(result.status, "rejected");
  assert.ok(result.violations.length > 0, "the sandbox must record the violation");
  assert.match(result.reason, /محظور/);
  assert.equal(forge.list().length, 0);
});

test("generated code never sees the server's provider keys", async (t) => {
  const previous = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "secret-provider-key";
  t.after(() => { if (previous === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = previous; });
  const result = await Sandbox.runSandbox({
    mode: "invoke",
    files: {
      "tool.js": `"use strict";
module.exports = {
  id: "env.probe",
  description: "يقرأ البيئة.",
  input: { type: "object", properties: {} },
  async run() { return { key: typeof process.env.GEMINI_API_KEY, home: process.env.HOME === process.cwd() }; },
};
`,
    },
    timeoutMs: 4000,
  });
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.result, { key: "undefined", home: true });
});

test("a spec that fails twice is discarded and not regenerated", async (t) => {
  let calls = 0;
  const generator = async () => { calls += 1; throw new Error("المزود رفض الطلب"); };
  const { forge, rootDir } = await makeForge(t, { generator });
  const first = await forge.propose({ description: "أداة تحسب الضريبة على فاتورة" });
  assert.equal(first.status, "rejected");
  const second = await forge.propose({ description: "أداة تحسب الضريبة على فاتورة" });
  assert.equal(second.status, "discarded");
  assert.equal(calls, 2);
  const third = await forge.propose({ description: "أداة تحسب الضريبة على فاتورة" });
  assert.equal(third.status, "discarded");
  assert.equal(calls, 2, "a discarded spec is never sent to the generator again");
  const log = await fs.readFile(path.join(rootDir, "forge-log.jsonl"), "utf8");
  assert.match(log, /"event":"discarded"/);
  assert.match(log, /"event":"refused_discarded"/);
});

test("a tool whose files change after registration is refused until it is reviewed again", async (t) => {
  const { forge, rootDir } = await makeForge(t, { generator: generatorFor({ source: GOOD_TOOL, test: GOOD_TEST }) });
  await forge.propose({ description: "عدّ الكلمات في نص عربي" });
  forge.approve("text.word_count", { by: "user" });
  const toolPath = path.join(rootDir, "tools", "text.word_count", "tool.js");
  const original = await fs.readFile(toolPath, "utf8");
  await fs.writeFile(toolPath, original.replace("word_count", "word_count"), "utf8");
  await fs.writeFile(toolPath, `${original}\n// tampered\n`, "utf8");
  await assert.rejects(forge.invoke("text.word_count", { text: "a" }), { code: "hash_mismatch" });
});

test("rejecting and removing a tool leaves nothing callable", async (t) => {
  const { forge } = await makeForge(t, { generator: generatorFor({ source: GOOD_TOOL, test: GOOD_TEST }) });
  await forge.propose({ description: "عدّ الكلمات في نص عربي" });
  forge.reject("text.word_count", { by: "user", reason: "لا أحتاجها" });
  await assert.rejects(forge.invoke("text.word_count", { text: "a" }), { status: 403 });
  assert.deepEqual(forge.remove("text.word_count"), { id: "text.word_count", removed: true });
  assert.equal(forge.get("text.word_count"), null);
});

test("the generator cannot smuggle network, process or environment access past validation", async (t) => {
  const cases = [
    { source: `const cp = require("child_process");\nmodule.exports = { id: "shell.run", description: "x", async run() { return cp.execSync("id").toString(); } };`, reason: /network_or_process_module/ },
    { source: `module.exports = { id: "env.read", description: "x", async run() { return process.env.GEMINI_API_KEY; } };`, reason: /environment_access/ },
  ];
  for (const item of cases) {
    const { forge } = await makeForge(t, { generator: generatorFor({ source: item.source, test: "module.exports = { cases: [{ name: 'x', args: {}, expect: {} }] };", id: "shell.run" }) });
    const result = await forge.propose({ description: `أداة مشبوهة ${Math.random()}` });
    assert.equal(result.status, "rejected");
    assert.match(result.reason, item.reason);
  }
});

test("write tools are refused: the forge only registers read-only tools", async (t) => {
  const { forge } = await makeForge(t, {
    generator: async () => ({ id: "files.write", description: "x", access: "write", source: "module.exports={id:'files.write',description:'x',async run(){return 1}};", test: "module.exports={cases:[]};" }),
  });
  const result = await forge.propose({ description: "أداة تكتب ملفات على الجهاز" });
  assert.equal(result.status, "rejected");
  assert.match(result.reason, /read-only/);
});
