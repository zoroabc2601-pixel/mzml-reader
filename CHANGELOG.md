# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-12-17

Real-file validation against `small.mzML` (Thermo LTQ FT, ProteoWizard
msconvert 3.0.8981; 3,187,026 bytes, 48 spectra, 0 diagnostics — see the
README "Real-file validation" section). Semantic gaps the real file
exposed, now fixed:

### Added

- Header metadata: `cvs`, `fileDescription` (fileContent, sourceFiles
  with SHA-1, contacts), `referenceableParamGroups`, `samples`,
  `software`, `instrumentConfigurations` (model, serial number,
  source/analyzer/detector components, softwareRef), and
  `dataProcessing` with processing methods. Declared list counts are
  checked (`list-count-mismatch`).
- Run `startTimeStamp`, `defaultInstrumentConfigurationRef`,
  `defaultSourceFileRef`, and `sampleRef`.
- Per-scan data: `spectrum.scans` (filter string, preset scan
  configuration, ion injection time in ms, scan windows, raw params),
  `spectrum.scanCombination`, resolved
  `spectrum.instrumentConfigurationRef` (scan ref, else run default)
  and `dataProcessingRef` (element attr, else list default; also on
  chromatograms and binary data arrays).
- indexedmzML trailer exposed as `doc.index` and validated against the
  document bytes by default (offsets, `indexListOffset`, SHA-1
  `fileChecksum`); stale indexes produce `index-offset-mismatch`,
  `index-offset-unknown-id`, `index-list-offset-mismatch`, and
  `file-checksum-mismatch` diagnostics. Opt out with
  `parseMzML(input, { validateIndex: false })`.
- Unresolved-reference diagnostics instead of silent drops:
  `unresolved-param-group-ref`, `unresolved-spectrum-ref`,
  `unresolved-instrument-configuration-ref`, `unresolved-software-ref`,
  `unresolved-data-processing-ref`, `unresolved-source-file-ref`,
  `unresolved-sample-ref`.
- Byte input decoded per the XML declaration (UTF-8 / ISO-8859-1 exact;
  other encodings via `TextDecoder`, else `unsupported-encoding`).
- userParam xsd `type` and cvParam `unitCvRef` preserved.
- `resolveInstrumentConfiguration(doc, spectrum)` helper.
- Reduced real-file excerpt fixture
  (`test/fixtures/small-real-excerpt.mzML`) with source/license header;
  tests 48 -> 58.

## [0.1.0] - 2026-12-17

### Added

- Initial release: zero-dependency ESM parser for mzML 1.1 and the
  indexedmzML wrapper (Node >= 18).
- Namespace-tolerant XML parsing with an XXE guard (DOCTYPE entity
  declarations and external DTDs are rejected); malformed XML throws
  `MzMLParseError` with line/column.
- Spectra: ms level, centroid/profile, polarity, scan start time converted
  to seconds, scan windows, base peak / total ion current / observed m/z
  cvParams, and precursors with isolation window, selected ions, and
  activation (method + collision energy).
- Chromatograms: type, time array (as stored and converted to seconds),
  intensity array, and precursor/product isolation windows.
- Binary array decoding: base64, little-endian 32/64-bit float and 32/64-bit
  integer, no compression or zlib; array kinds identified by PSI-MS
  accession with name fallbacks; `referenceableParamGroupRef` resolution.
- Semantic problems (length mismatches, unknown/unsupported compression or
  precision, invalid base64, count mismatches, ...) reported as
  `diagnostics` instead of throwing.
- Helpers: `peaks`, `basePeak`, `totalIonCurrent`, `filterSpectra`,
  `getSpectrumById`, `getChromatogramById`, `chromatogramPoints`.
- Hand-written TypeScript declarations (`index.d.ts`).

### Known limits

- No msNumpress decoding, no mzXML, and no indexedmzML offset
  seeking/streaming (whole document is parsed in memory).
- Validated on constructed fixtures, not yet on a real instrument file.
