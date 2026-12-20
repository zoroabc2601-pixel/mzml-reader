/**
 * Error thrown for malformed XML, a rejected DOCTYPE, or a document whose
 * root element is neither `mzML` nor `indexedmzML`.
 *
 * Semantic problems inside an otherwise well-formed document (array length
 * mismatches, unknown compression, ...) do not throw; they are collected in
 * the `diagnostics` array returned by `parseMzML`.
 */
export class MzMLParseError extends Error {
  /**
   * @param {string} message
   * @param {{ position?: number, line?: number, column?: number }} [location]
   */
  constructor(message, location = {}) {
    const { position = null, line = null, column = null } = location;
    const where =
      line !== null && column !== null ? ` (line ${line}, column ${column})` : '';
    super(`${message}${where}`);
    this.name = 'MzMLParseError';
    /** Zero-based character offset into the input, or null. */
    this.position = position;
    /** One-based line number, or null. */
    this.line = line;
    /** One-based column number, or null. */
    this.column = column;
  }
}
