/** Pure-JS UTF-8 byte counting for the Desktop GUI sandbox (no Node Buffer or TextEncoder needed). */

/** Count UTF-8 bytes exactly like Node's Buffer byteLength(value, "utf8"), including 4-byte surrogate pairs. */
export function utf8ByteLength(value: string): number {
  let bytes = 0
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x7f) {
      bytes += 1
    } else if (code <= 0x7ff) {
      bytes += 2
    } else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        index += 1
      } else {
        // An unpaired high surrogate is encoded as U+FFFD (3 bytes).
        bytes += 3
      }
    } else {
      // BMP characters, unpaired low surrogates (U+FFFD), and all other code units take 3 bytes.
      bytes += 3
    }
  }
  return bytes
}
