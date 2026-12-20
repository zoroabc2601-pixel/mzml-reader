import { inflateSync } from 'node:zlib';

/**
 * Decoding of mzML `<binaryDataArray>` payloads: base64 text holding a
 * little-endian array of 32/64-bit floats or 32/64-bit integers, optionally
 * zlib-compressed.
 *
 * CV terms recognised (PSI-MS ontology):
 *   compression: MS:1000576 no compression, MS:1000574 zlib compression,
 *     MS:1002312/13/14 ms-npdx / ms-npic / ms-npslof (msNumpress, unsupported)
 *   precision:   MS:1000521 32-bit float, MS:1000523 64-bit float,
 *     MS:1000519 32-bit integer, MS:1000522 64-bit integer
 *   array kind:  MS:1000514 m/z array, MS:1000515 intensity array,
 *     MS:1000516 charge array, MS:1000595 time array,
 *     MS:1000786 non-standard data array, plus a few named kinds
 *     (wavelength, flow rate, pressure, temperature).
 * Name-based fallbacks are used when an accession is missing or unknown,
 * because some writers emit names without (or with wrong) accessions.
 */

const COMPRESSION_BY_ACCESSION = new Map([
  ['MS:1000576', 'none'],
  ['MS:1000574', 'zlib'],
  ['MS:1002312', 'msnumpress-linear'],
  ['MS:1002313', 'msnumpress-pic'],
  ['MS:1002314', 'msnumpress-slof'],
]);

const PRECISION_BY_ACCESSION = new Map([
  ['MS:1000521', 'float32'],
  ['MS:1000523', 'float64'],
  ['MS:1000519', 'int32'],
  ['MS:1000522', 'int64'],
]);

const KIND_BY_ACCESSION = new Map([
  ['MS:1000514', 'mz'],
  ['MS:1000515', 'intensity'],
  ['MS:1000516', 'charge'],
  ['MS:1000595', 'time'],
  ['MS:1000617', 'wavelength'],
  ['MS:1000820', 'flow-rate'],
  ['MS:1000821', 'pressure'],
  ['MS:1000822', 'temperature'],
  ['MS:1000786', 'non-standard'],
]);

const BYTES_PER_ELEMENT = { float32: 4, float64: 8, int32: 4, int64: 8 };

function normaliseName(name) {
  return String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function compressionFromName(name) {
  const n = normaliseName(name);
  if (n === 'no compression' || n === 'none') return 'none';
  if (n === 'zlib compression' || n === 'zlib') return 'zlib';
  if (n.includes('numpress') || n.startsWith('ms-np')) return 'msnumpress';
  return null;
}

function precisionFromName(name) {
  const n = normaliseName(name);
  if (n === '32-bit float') return 'float32';
  if (n === '64-bit float') return 'float64';
  if (n === '32-bit integer') return 'int32';
  if (n === '64-bit integer') return 'int64';
  return null;
}

function kindFromName(name) {
  const n = normaliseName(name);
  if (n === 'm/z array') return 'mz';
  if (n === 'intensity array') return 'intensity';
  if (n === 'charge array') return 'charge';
  if (n === 'time array') return 'time';
  if (n === 'wavelength array') return 'wavelength';
  if (n === 'flow rate array') return 'flow-rate';
  if (n === 'pressure array') return 'pressure';
  if (n === 'temperature array') return 'temperature';
  if (n === 'non-standard data array') return 'non-standard';
  return null;
}

/**
 * Classify a binaryDataArray from its cvParams.
 * Returns `{ kind, kindName, accession, compression, precision, unitName,
 * unitAccession, problems }` where `problems` is a list of
 * `{ code, message }` diagnostics (possibly empty). `compression` /
 * `precision` are null when they could not be determined.
 */
export function classifyBinaryDataArray(cvParams) {
  let kind = null;
  let kindName = null;
  let accession = null;
  let compression = null;
  let precision = null;
  let unitName = null;
  let unitAccession = null;
  let sawCompressionParam = false;
  let sawPrecisionParam = false;
  const problems = [];

  for (const param of cvParams) {
    const acc = param.accession ? String(param.accession).trim() : null;
    const name = param.name ?? '';

    if (acc && COMPRESSION_BY_ACCESSION.has(acc)) {
      compression = COMPRESSION_BY_ACCESSION.get(acc);
      sawCompressionParam = true;
      continue;
    }
    if (acc && PRECISION_BY_ACCESSION.has(acc)) {
      precision = PRECISION_BY_ACCESSION.get(acc);
      sawPrecisionParam = true;
      continue;
    }
    if (acc && KIND_BY_ACCESSION.has(acc)) {
      kind = KIND_BY_ACCESSION.get(acc);
      kindName = name || null;
      accession = acc;
      unitName = param.unitName ?? null;
      unitAccession = param.unitAccession ?? null;
      continue;
    }
    // Name fallbacks / unknown-but-recognisable terms.
    const byNameCompression = compressionFromName(name);
    if (byNameCompression) {
      compression = byNameCompression;
      sawCompressionParam = true;
      continue;
    }
    const byNamePrecision = precisionFromName(name);
    if (byNamePrecision) {
      precision = byNamePrecision;
      sawPrecisionParam = true;
      continue;
    }
    const byNameKind = kindFromName(name);
    if (byNameKind) {
      kind = byNameKind;
      kindName = name || null;
      accession = acc;
      unitName = param.unitName ?? null;
      unitAccession = param.unitAccession ?? null;
      continue;
    }
    if (normaliseName(name).includes('compression')) {
      sawCompressionParam = true;
      problems.push({
        code: 'unknown-compression',
        message: `Unknown compression term "${name}"${acc ? ` (${acc})` : ''}; binary data was not decoded.`,
      });
    } else if (/-bit (float|integer)/.test(normaliseName(name))) {
      sawPrecisionParam = true;
      problems.push({
        code: 'unknown-precision',
        message: `Unknown precision term "${name}"${acc ? ` (${acc})` : ''}; binary data was not decoded.`,
      });
    }
  }

  if (!sawCompressionParam) {
    compression = 'none';
    problems.push({
      code: 'missing-compression',
      message:
        'binaryDataArray has no compression cvParam; assuming no compression.',
    });
  }
  if (!sawPrecisionParam || precision === null) {
    if (!problems.some((p) => p.code === 'unknown-precision')) {
      problems.push({
        code: 'unknown-precision',
        message:
          'binaryDataArray has no recognised precision cvParam (32/64-bit float or integer); binary data was not decoded.',
      });
    }
    precision = null;
  }
  if (compression !== null && compression.startsWith('msnumpress')) {
    problems.push({
      code: 'unsupported-compression',
      message:
        'msNumpress-compressed binary data is not supported by mzml-reader; binary data was not decoded.',
    });
  }
  if (kind === null) {
    kind = 'other';
    problems.push({
      code: 'unknown-array-kind',
      message:
        'binaryDataArray has no recognised array-kind cvParam (m/z, intensity, charge, time, ...); it is kept in binaryDataArrays but not exposed as a named array.',
    });
  }

  return { kind, kindName, accession, compression, precision, unitName, unitAccession, problems };
}

const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * Decode base64 text to a Buffer, or return null if it is not valid base64.
 * Whitespace (line wrapping) is ignored, as writers commonly wrap at 80 cols.
 */
export function decodeBase64(text) {
  const compact = String(text ?? '').replace(/\s+/g, '');
  if (compact === '') return Buffer.alloc(0);
  if (!BASE64_RE.test(compact) || compact.length % 4 === 1) return null;
  return Buffer.from(compact, 'base64');
}

/**
 * Decode a binary payload.
 *
 * @param {string} base64Text contents of the `<binary>` element
 * @param {{ compression: string|null, precision: string|null }} format
 * @returns {{ data: Float32Array|Float64Array|Int32Array|BigInt64Array|null,
 *             problems: Array<{code: string, message: string}> }}
 *   `data` is null (with a diagnostic) when the payload cannot be decoded;
 *   this function does not throw for bad payloads.
 */
export function decodeBinary(base64Text, { compression, precision }) {
  const problems = [];
  if (precision === null || !(precision in BYTES_PER_ELEMENT)) {
    return { data: null, problems }; // already diagnosed during classification
  }
  if (compression === null) {
    return { data: null, problems }; // unknown compression, already diagnosed
  }
  if (compression.startsWith('msnumpress')) {
    return { data: null, problems }; // already diagnosed as unsupported
  }

  let bytes = decodeBase64(base64Text);
  if (bytes === null) {
    problems.push({
      code: 'invalid-base64',
      message: 'binary element does not contain valid base64; binary data was not decoded.',
    });
    return { data: null, problems };
  }

  if (compression === 'zlib' && bytes.length > 0) {
    try {
      bytes = inflateSync(bytes);
    } catch (error) {
      problems.push({
        code: 'zlib-decode-failed',
        message: `zlib decompression of binary data failed: ${error.message}`,
      });
      return { data: null, problems };
    }
  }

  const elementSize = BYTES_PER_ELEMENT[precision];
  if (bytes.length % elementSize !== 0) {
    problems.push({
      code: 'binary-length-not-multiple',
      message: `Decoded binary length ${bytes.length} is not a multiple of the ${elementSize}-byte element size for ${precision}; trailing bytes were ignored.`,
    });
  }
  const count = Math.floor(bytes.length / elementSize);
  // Copy into a fresh, correctly aligned ArrayBuffer before viewing it:
  // Buffer slices from base64/zlib are not guaranteed to be aligned, and
  // mzML binary data is little-endian (all supported Node platforms that
  // matter here are little-endian; DataView would be needed for big-endian,
  // so fall back to it when the host is big-endian).
  const view = new DataView(bytes.buffer, bytes.byteOffset, count * elementSize);
  let data;
  if (precision === 'float64') {
    data = new Float64Array(count);
    for (let i = 0; i < count; i++) data[i] = view.getFloat64(i * 8, true);
  } else if (precision === 'float32') {
    data = new Float32Array(count);
    for (let i = 0; i < count; i++) data[i] = view.getFloat32(i * 4, true);
  } else if (precision === 'int32') {
    data = new Int32Array(count);
    for (let i = 0; i < count; i++) data[i] = view.getInt32(i * 4, true);
  } else {
    data = new BigInt64Array(count);
    for (let i = 0; i < count; i++) data[i] = view.getBigInt64(i * 8, true);
  }
  return { data, problems };
}

/** Widen any decoded numeric array to Float64Array (exact for float32/int32). */
export function toFloat64Array(data) {
  if (data === null || data === undefined) return null;
  if (data instanceof Float64Array) return data;
  const out = new Float64Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = Number(data[i]);
  return out;
}
