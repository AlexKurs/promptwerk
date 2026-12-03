import { taskSchema, type Task } from "@promptwerk/domain";
export type Case = { input: unknown; expected?: unknown; throws?: boolean; unchangedInput?: boolean; newArrayResult?: boolean };
type ExplicitMutation = { body: string; witness: Case; reason: string };
type Definition = {
  version?: number; slug: string; title: string; spec: string; signature: string;
  code: string; cases: Case[]; mutations: ([string,string,number] | ExplicitMutation)[];
  unchangedInput?: boolean; newArrayResult?: boolean; difficulty?: string; selectionReason?: string;
};
// JSON loses signed zero and non-finite numbers. Emit trusted fixture values as
// JavaScript literals without accepting executable source in the case data.
export function caseLiteral(value: unknown): string {
  if (typeof value === "number") {
    if (Object.is(value, -0)) return "-0";
    if (Number.isNaN(value)) return "Number.NaN";
    if (value === Infinity) return "Number.POSITIVE_INFINITY";
    if (value === -Infinity) return "Number.NEGATIVE_INFINITY";
  }
  if (Array.isArray(value)) return `[${value.map(caseLiteral).join(",")}]`;
  if (value !== null && typeof value === "object") {
    if (Object.getPrototypeOf(value) !== Object.prototype)
      throw new Error("Unsupported fixture object");
    return `{${Object.entries(value)
      .map(([key, item]) => `${JSON.stringify(key)}:${caseLiteral(item)}`)
      .join(",")}}`;
  }
  const literal = JSON.stringify(value);
  if (literal === undefined) throw new Error("Unsupported fixture value");
  return literal;
}
export function suite(cases: Case[], normalizeNumericZero = false) {
  let header = `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { solve } from './target.ts';\n`;
  if (normalizeNumericZero)
    header += `function normalizeZero(value: unknown): unknown { return typeof value === "number" && value === 0 ? 0 : Array.isArray(value) ? value.map(normalizeZero) : value; }\n`;
  return header + cases.map((c, i) => {
    const input = caseLiteral(c.input);
    const expected = c.throws ? "" : caseLiteral(c.expected);
    const keepInput = c.unchangedInput || c.newArrayResult;
    let body = keepInput ? `const input=${input};` : "";
    if (c.unchangedInput) body += "const before=structuredClone(input);";
    const argument = keepInput ? "input" : input;
    if (c.throws) body += `assert.throws(()=>solve(${argument}));`;
    else {
      const actual = keepInput ? "result" : `solve(${argument})`;
      if (keepInput) body += `const result=solve(${argument});`;
      body += `assert.deepEqual(${normalizeNumericZero ? `normalizeZero(${actual})` : actual},${expected});`;
      if (c.newArrayResult) body += "assert.notStrictEqual(result,input);";
    }
    if (c.unchangedInput) body += "assert.deepEqual(input,before);";
    return `test('case ${i+1}',()=>{${body}});`;
  }).join("\n");
}
function make(d: Definition, id: string, group: "code" | "test", origin: "synthetic" | "pilot" | "main"): Task {
  const reference = `export function ${d.signature} {\n${d.code}\n}\n`;
  const caseWithProperties = (c: Case): Case => ({...c,
    ...(d.unchangedInput ? {unchangedInput:true} : {}),
    ...(d.newArrayResult && !c.throws ? {newArrayResult:true} : {}),
  });
  return taskSchema.parse({ id, version:d.version??1, group, origin, status:"candidate",
    title:d.title, provenance:"self-developed", license:"MIT",
    selectionReason:d.selectionReason??"Abgegrenztes deterministisches Verhalten mit Randfällen; Vorschlag zur Prüfung.",
    difficulty:d.difficulty??"Kleine reine Funktion; Schwierigkeitsbalance noch menschlich prüfen.",
    specification:d.spec, signature:d.signature,
    allowedImports:group==="test"?["node:test","node:assert/strict","./target.ts"]:[],
    reference, referenceTests:suite(d.cases.map(caseWithProperties), origin==="main"),
    mutants:d.mutations.map((m,i)=>{
      if(Array.isArray(m)) {
        const [from,to,witness]=m;
        return {id:`m${i+1}`,code:reference.replace(from,to),witness:suite([caseWithProperties(d.cases[witness])],origin==="main"),
          reason:`Fixed substitution ${from} -> ${to}; self-authored witness, independent review pending.`};
      }
      return {id:`m${i+1}`,code:`export function ${d.signature} {\n${m.body}\n}\n`,
        witness:suite([caseWithProperties(m.witness)],origin==="main"),
        reason:`${m.reason}; synthetic fixture with a distinguishing witness.`};
    }), humanApproval:"pending",
  });
}

// Examples for the offline mock. Neither is drawn from an empirical dataset.
const codeDemo: Definition = {
  slug: "triple", title: "Demo: Zahl verdreifachen",
  spec: "Multipliziere eine endliche Zahl mit 3.",
  signature: "solve(input: number): number", code: "return input * 3;",
  cases: [{ input: 0, expected: 0 }, { input: 2, expected: 6 },
    { input: -4, expected: -12 }, { input: 0.5, expected: 1.5 }],
  mutations: [["* 3", "* 2", 1], ["* 3", "+ 3", 2]],
};
const testDemo: Definition = {
  slug: "distance", title: "Demo: Abstand zu zehn",
  spec: "Berechne den nicht-negativen Abstand einer endlichen Zahl zu 10.",
  signature: "solve(input: number): number", code: "return Math.abs(input - 10);",
  cases: [{ input: 4, expected: 6 }, { input: 10, expected: 0 },
    { input: 15, expected: 5 }, { input: 10.5, expected: 0.5 }],
  mutations: [["Math.abs(input - 10)", "input - 10", 0],
    ["Math.abs(input - 10)", "10 - input", 2],
    ["Math.abs(input - 10)", "Math.abs(input - 9)", 1]],
};
export const demoTasks = [
  make(codeDemo, "demo-triple", "code", "synthetic"),
  make(testDemo, "demo-distance", "test", "synthetic"),
];

// The distribution ships without any real run's datasets.
export const mainCandidates: Task[] = [];
export const pilotCandidates: Task[] = [];
