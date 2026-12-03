// Targets the SVGO browser bundle used by Qt. Fail the build on upstream
// changes to these call sites so the patches can be reviewed with a new pin.
function replaceOnce(source, original, replacement) {
  const index = source.indexOf(original);
  if (index < 0 || source.indexOf(original, index + original.length) >= 0) {
    throw new Error(`Unexpected SVGO implementation near ${original.trim().split("\n")[0]}`);
  }
  return source.replace(original, () => replacement);
}

function patchFunction(source, name, patch) {
  const start = source.indexOf(`    var ${name} =`);
  const end = source.indexOf("\n    };", start);
  if (start < 0 || end < 0) throw new Error(`Missing SVGO function: ${name}`);
  return source.slice(0, start) + patch(source.slice(start, end)) + source.slice(end);
}

const readNumber = `    var readNumber = (string, cursor, token) => {
        const initial = 0, sign = 1, whole = 2, decimalPoint = 3, decimal = 4;
        const exponent = 5, exponentSign = 6, exponentDigits = 7;
        let state = initial;
        let i = cursor;
        for (; i < string.length; i++) {
            const code = string.charCodeAt(i);
            if (code === 43 || code === 45) {
                if (state === initial) { state = sign; continue; }
                if (state === exponent) { state = exponentSign; continue; }
            } else if (code >= 48 && code <= 57) {
                if (state <= whole) { state = whole; continue; }
                if (state === decimalPoint || state === decimal) { state = decimal; continue; }
                if (state >= exponent) { state = exponentDigits; continue; }
            } else if (code === 46 && state <= whole) {
                state = decimalPoint;
                continue;
            } else if ((code === 69 || code === 101) && (state === whole || state === decimal)) {
                state = exponent;
                continue;
            }
            break;
        }
        const value = Number.parseFloat(string.slice(cursor, i));
        const invalid = Number.isNaN(value);
        token[0] = invalid ? cursor : i - 1;
        token[1] = invalid ? null : value;`;

export function reduceSvgoAllocations(source) {
  // A compound path can occupy most of the XML. Copy spans between quotes,
  // entities and line breaks instead of building a character-at-a-time rope.
  let script = replaceOnce(
    source,
    '                                    c === "&" ? parser.state = S.ATTRIB_VALUE_ENTITY_Q : parser.attribValue += c;',
    `                                    if (c === "&") {
                                        parser.state = S.ATTRIB_VALUE_ENTITY_Q;
                                    } else {
                                        var delimiter = parser.q === '"' ? /["&\\n]/g : /['&\\n]/g;
                                        delimiter.lastIndex = i;
                                        var next = delimiter.exec(chunk);
                                        var endIndex = next === null ? chunk.length : next.index;
                                        parser.attribValue += chunk.substring(i - 1, endIndex);
                                        if (parser.trackPosition) {
                                            parser.position += endIndex - i;
                                            parser.column += endIndex - i;
                                        }
                                        i = endIndex;
                                    }`,
  );

  // Read each number from the original attribute and reuse one token tuple.
  script = patchFunction(script, "readNumber", (body) => {
    if (!body.includes("Number.parseFloat(value)")) throw new Error("Unexpected SVGO number reader");
    return readNumber;
  });
  script = patchFunction(script, "parsePathData", (body) => {
    let updated = replaceOnce(
      body,
      '(string) => {\n        const pathData = [];',
      '(string, limit = Infinity) => {\n        const pathData = [];\n        const token = [0, null];',
    );
    updated = replaceOnce(
      updated,
      '                continue;\n            }\n            if (command == null)',
      '                if (pathData.length >= limit) return pathData;\n                continue;\n            }\n            if (command == null)',
    );
    updated = replaceOnce(
      updated,
      '                command === "M" &&',
      '                if (pathData.length >= limit) return pathData;\n                command === "M" &&',
    );
    updated = replaceOnce(
      updated,
      '                position !== 0 && position !== 1 && position !== 2 && position !== 5 && position !== 6 || ([newCursor, number] = readNumber(string, i));',
      `                if (position <= 2 || position >= 5) {
                    readNumber(string, i, token);
                    newCursor = token[0];
                    number = token[1];
                }`,
    );
    return replaceOnce(
      updated,
      '            else\n                [newCursor, number] = readNumber(string, i);',
      `            else {
                readNumber(string, i, token);
                newCursor = token[0];
                number = token[1];
            }`,
    );
  });

  // removeHiddenElems only distinguishes zero, one, and multiple commands.
  script = replaceOnce(
    script,
    'const pathData = parsePathData(node.attributes.d);\n                        if (pathData.length === 0)',
    'const pathData = parsePathData(node.attributes.d, 2);\n                        if (pathData.length === 0)',
  );
  script = patchFunction(script, "path2js", (body) =>
    replaceOnce(
      body,
      `        const pathData = [];
        const newPathData = parsePathData(path.attributes.d);
        for (const { command, args } of newPathData)
            pathData.push({
                command,
                args
            });`,
      '        const pathData = parsePathData(path.attributes.d);',
    ),
  );

  // Reuse one growing list for repeated command arguments. Copy it on its
  // first write to keep the original command data available to later passes.
  script = patchFunction(script, "stringifyPathData", (body) => {
    let updated = replaceOnce(body, '        let result = "";', '        const chunks = [];\n        let mergedArgs = null;');
    updated = replaceOnce(updated, '                prev.args = [...prev.args, ...args];',
      `                if (mergedArgs === null) {
                    mergedArgs = prev.args.slice();
                    prev.args = mergedArgs;
                }
                for (let j = 0; j < args.length; j++) mergedArgs.push(args[j]);`);
    updated = replaceOnce(updated,
      '(result += prev.command + stringifyArgs(prev.command, prev.args, precision, disableSpaceAfterFlags))',
      'chunks.push(prev.command + stringifyArgs(prev.command, prev.args, precision, disableSpaceAfterFlags))');
    updated = replaceOnce(updated,
      '                result += prev.command + stringifyArgs(prev.command, prev.args, precision, disableSpaceAfterFlags);',
      '                chunks.push(prev.command + stringifyArgs(prev.command, prev.args, precision, disableSpaceAfterFlags));\n                mergedArgs = null;');
    updated = replaceOnce(updated,
      '? result += command + stringifyArgs(command, args, precision, disableSpaceAfterFlags)',
      '? chunks.push(command + stringifyArgs(command, args, precision, disableSpaceAfterFlags))');
    return replaceOnce(updated, '        return result;', '        return chunks.join("");');
  });

  // Large paths create separate temporary parsing and curve-fitting objects.
  // Reclaim each pass's dead objects before the next pass needs room.
  for (const marker of [
    'let data = path2js(node);',
    'utilizeAbsolute && (data = convertToMixed(data, newParams));',
  ]) {
    script = replaceOnce(script, marker, `${marker}\n                            if (node.attributes.d.length >= 262144) gc();`);
  }
  return script;
}
