import { readFile, writeFile } from "node:fs/promises";
import ts from "typescript";

const path = new URL("./build-core/core.js", import.meta.url);
const source = await readFile(path, "utf8");
const output = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2016, downlevelIteration: true },
}).outputText;
// Qt's JavaScript engine lacks Array.prototype.flatMap. The production code
// uses it with arrays and dense mapped results, so standard one-level flattening applies.
const polyfill = `if (!Array.prototype.flatMap) Object.defineProperty(Array.prototype, "flatMap", {value: function(callback, thisArg) { var result = []; this.forEach(function(value, index, array) { var mapped = callback.call(thisArg, value, index, array); if (Array.isArray(mapped)) mapped.forEach(function(item) { result.push(item); }); else result.push(mapped); }); return result; }, configurable: true, writable: true});\n`;
// QV4 currently uses an unstable Array.sort; ES2019 and the browser engines
// guarantee stability. Preserve the original position when a comparator ties.
const stableSort = `;(function() { var probe = []; for (var i = 0; i < 100; i++) probe.push({k: i % 2, i: i}); probe.sort(function(a, b) { return a.k - b.k; }); var stable = true; for (var j = 1; j < probe.length; j++) if (probe[j - 1].k === probe[j].k && probe[j - 1].i > probe[j].i) stable = false; if (stable) return; var sort = Array.prototype.sort; Object.defineProperty(Array.prototype, "sort", {configurable: true, writable: true, value: function(compare) { var array = this, length = array.length, entries = []; for (var n = 0; n < length; n++) if (n in array) entries.push({value: array[n], index: n}); sort.call(entries, function(a, b) { if (a.value === undefined || b.value === undefined) return a.value === b.value ? a.index - b.index : a.value === undefined ? 1 : -1; var order = compare ? Number(compare(a.value, b.value)) : String(a.value) < String(b.value) ? -1 : String(a.value) > String(b.value) ? 1 : 0; return order || a.index - b.index; }); for (var k = 0; k < entries.length; k++) array[k] = entries[k].value; for (var m = entries.length; m < length; m++) delete array[m]; return array; }}); })();\n`;
await writeFile(path, polyfill + stableSort + output);
