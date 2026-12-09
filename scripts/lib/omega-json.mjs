import {open} from "node:fs/promises";
import {constants} from "node:fs";

export async function readBoundedOmegaJson(filename, {maxBytes = 2048, trusted = false} = {}) {
  const handle = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) |
    (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || (trusted && ((info.mode & 0o022) || info.nlink !== 1)) || info.size < 2 || info.size > maxBytes)
      throw Error("INVALID_REQUEST_FILE");
    const bytes = Buffer.alloc(maxBytes + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const {bytesRead} = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size || offset > maxBytes) throw Error("INVALID_REQUEST_FILE");
    const text = new TextDecoder("utf-8", {fatal:true}).decode(bytes.subarray(0, offset));
    const parsed = JSON.parse(text);
    // JSON.parse accepts repeated keys. Check the original key tokens after
    // syntax validation so escaped key spellings cannot silently overwrite data.
    const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}\[\]:]/gs) ?? [];
    const scopes = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token === "{") scopes.push(new Set());
      else if (token === "[") scopes.push(null);
      else if (token === "}" || token === "]") scopes.pop();
      else if (token.startsWith('"') && tokens[i + 1] === ":") {
        const key = JSON.parse(token);
        const scope = scopes.at(-1);
        if (!scope || scope.has(key)) throw Error("DUPLICATE_JSON_KEY");
        scope.add(key);
      }
    }
    return parsed;
  } finally { await handle.close(); }
}
