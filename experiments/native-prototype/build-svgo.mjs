import { readFile, writeFile } from "node:fs/promises";
import ts from "typescript";
import { reduceSvgoAllocations } from "./svgo-memory.mjs";
const core = await readFile(new URL("./build-core/core.js", import.meta.url), "utf8");
const compatibility = core.split("\n").slice(0, 2).join("\n") + "\n";
if (!compatibility.includes("Array.prototype.flatMap") || !compatibility.includes("Array.prototype.sort")) throw new Error("Core compatibility shims are missing");
const path = new URL("./build-core/svgo/svgo.js", import.meta.url);
const source = await readFile(path, "utf8");
// Qt 6.12 can reuse a stale setter index when an existing data property is
// converted to an accessor. CSS Tree does this while building its lexers.
// Define lazy properties in their final shape and cache values in the getter.
const lexerDescriptor = /createDescriptor\(syntax, type, name, parent = null\) \{([\s\S]*?)\n[\t ]+return descriptor;\n[\t ]+\}/g;
let lexerCount = 0;
const safeSource = source.replace(lexerDescriptor, (method, body) => {
  const buildMatch = body.match(/descriptor\.match = (buildMatchGraph[\w$]*)\(syntax, ref\)/)?.[1];
  const parseSyntax = body.match(/value: (parse[\w$]*)\(syntax\)/)?.[1];
  const hasMatchRef = body.includes("syntaxHasTopLevelCommaMultiplier(syntax)");
  if (!buildMatch || !parseSyntax || !body.includes('Object.defineProperty(descriptor, "match"')) {
    throw new Error("Unexpected CSS Tree lexer descriptor implementation");
  }
  lexerCount++;
  return `createDescriptor(syntax, type, name, parent = null) {
    const ref = { type, name };
    const descriptor = {
      type, name, parent,
      serializable: typeof syntax === "string" || syntax && typeof syntax.type === "string"
    };
    const lazy = (key, compute) => {
      let ready = false;
      let value;
      Object.defineProperty(descriptor, key, {
        configurable: true,
        enumerable: true,
        get() {
          if (!ready) {
            value = compute();
            ready = true;
          }
          return value;
        }
      });
    };
    if (typeof syntax === "string") lazy("syntax", () => ${parseSyntax}(syntax));
    else descriptor.syntax = typeof syntax === "function" ? null : syntax;
    if (typeof syntax === "function") descriptor.match = ${buildMatch}(syntax, ref);
    else lazy("match", () => ${buildMatch}(descriptor.syntax, ref));
    ${hasMatchRef ? `if (typeof syntax !== "function" && type === "Property") {
      lazy("matchRef", () => {
        const parsed = descriptor.syntax;
        return syntaxHasTopLevelCommaMultiplier(parsed)
          ? ${buildMatch}(Object.assign({}, parsed, { terms: [parsed.terms[0].term] }), ref)
          : null;
      });
    } else descriptor.matchRef = null;` : ""}
    return descriptor;
  }`;
});
if (lexerCount !== 2) throw new Error(`Expected two CSS Tree lexers, found ${lexerCount}`);
const output = reduceSvgoAllocations(ts.transpileModule(safeSource, { compilerOptions: { target: ts.ScriptTarget.ES2016, downlevelIteration: true } }).outputText);
// QV4 exposes the __proto__: null object-literal marker as an enumerable
// property, unlike standard JS. SVGO's bundled CSS tables use this pattern.
const entries = `Object.entries=(function(original){return function(obj){return original(obj).filter(function(entry){return !(entry[0]==="__proto__" && entry[1]===null);});};})(Object.entries);\n`;
// SVGO uses matchAll only to iterate global URL-reference matches.
const matchAll = `if (!String.prototype.matchAll) Object.defineProperty(String.prototype, "matchAll", {configurable:true,writable:true,value:function(pattern){if (!(pattern instanceof RegExp) || !pattern.global) throw new TypeError("Expected global RegExp"); var flags="g"+(pattern.ignoreCase?"i":"")+(pattern.multiline?"m":"")+(pattern.unicode?"u":""); var re=new RegExp(pattern.source,flags), result=[], match; re.lastIndex=pattern.lastIndex; while ((match=re.exec(String(this)))!==null) {result.push(match); if (match[0].length===0) re.lastIndex++;} return result;}});\n`;
await writeFile(path, compatibility + entries + matchAll + output);
