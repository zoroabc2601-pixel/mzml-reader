# mzml-reader

Zero-dependency JavaScript (ESM, Node >= 18) parser for **mzML 1.1**, the
[HUPO-PSI](https://www.psidev.info/mzML) mass spectrometry XML format,
including the `indexedmzML` wrapper. It turns spectra and chromatograms into
typed objects with decoded binary arrays, precursor information, and scan
times — without pulling in an XML parser or any other package.

Python has pymzml and pyOpenMS, C++ has OpenMS, and R has Spectra; this fills
the same gap for Node.

## Install

```sh
npm install mzml-reader
```

## Usage

```js
import { readFileSync } from 'node:fs';
import {
  parseMzML,
  peaks,
  basePeak,
  filterSpectra,
  totalIonCurrent,
} from 'mzml-reader';

const doc = parseMzML(readFileSync('run.mzML')); // bytes: encoding honoured

console.log(doc.run.id, doc.run.startTimeStamp, doc.spectra.length);
console.log(doc.instrumentConfigurations[0]?.model); // e.g. "LTQ FT"
if (doc.diagnostics.length > 0) console.warn(doc.diagnostics);

for (const spectrum of filterSpectra(doc, { msLevel: 2 })) {
  const precursor = spectrum.precursors[0];
  const ion = precursor?.selectedIons[0];
  console.log(
    spectrum.id,
    'scan time (s):', spectrum.scanStartTime,
    'precursor m/z:', ion?.mz,
    'charge:', ion?.charge,
    'TIC:', totalIonCurrent(spectrum),
    'base peak:', basePeak(spectrum),
  );
  for (const peak of peaks(spectrum, { minIntensity: 1000 })) {
    // peak = { mz, intensity }
  }
}

const tic = doc.chromatograms.find((c) => c.type === 'total-ion-current');
console.log(tic?.timeArraySeconds, tic?.intensityArray);
```

## What you get

`parseMzML(input)` accepts a string, `Buffer`, or `Uint8Array` and returns:

```js
{
  version,          // mzML version attribute, e.g. "1.1.0"
  id,
  indexed,          // true when the indexedmzML wrapper was used
  cvs,              // [{ id, fullName, version, uri }]
  fileDescription,  // { fileContent, sourceFiles (with sha1), contacts }
  referenceableParamGroups,
  samples,
  software,         // [{ id, version, name, cvParams, userParams }]
  instrumentConfigurations, // [{ id, model, serialNumber, components, ... }]
  dataProcessing,   // [{ id, processingMethods }]
  run: { id, startTimeStamp, defaultInstrumentConfigurationRef,
         defaultSourceFileRef, sampleRef, cvParams, userParams },
  spectra: [ /* Spectrum */ ],
  chromatograms: [ /* Chromatogram */ ],
  index,            // indexedmzML trailer, or null for plain mzML
  diagnostics: [ /* { severity, code, message, spectrumId? } */ ],
}
```

Each **spectrum** has: `id`, `index`, `defaultArrayLength`, `msLevel`,
`centroid` / `spectrumType` (`'centroid' | 'profile'`), `polarity`,
`scanStartTime` (**converted to seconds**, with the stored unit in
`scanStartTimeUnit`), `scanWindows`, `scans` (every `<scan>` with
`filterString`, `presetScanConfiguration`, `ionInjectionTimeMs`, and raw
params), `scanCombination`, `instrumentConfigurationRef` (the scan's ref,
or the run default real files rely on for default-analyzer scans),
`dataProcessingRef`, `basePeakMz`, `basePeakIntensity`,
`totalIonCurrent` (cvParam value), `lowestObservedMz`, `highestObservedMz`,
`precursors`, `mzArray` / `intensityArray` (`Float64Array`), `chargeArray`,
`binaryDataArrays` (every array, decoded, in its stored precision), and the
raw `cvParams` / `userParams` (userParam xsd `type` preserved).

Each **precursor** has `spectrumRef`, `isolationWindow` (target m/z, lower /
upper offsets, and computed `lowerMz` / `upperMz`), `selectedIons`
(`mz`, `charge`, `intensity`), and `activation` (methods such as HCD/CID and
collision energy).

Each **chromatogram** has `id`, `index`, `type` (e.g.
`'total-ion-current'`), `timeArray` (as stored) with `timeUnit`,
`timeArraySeconds`, `intensityArray`, and precursor/product isolation
windows for SRM/MRM traces.

Helpers: `peaks(spectrum, { minIntensity, sortByMz })`,
`basePeak(spectrum)`, `totalIonCurrent(spectrum)` (cvParam, else sum of
intensities), `filterSpectra(doc, msLevel | { msLevel, minScanTime,
maxScanTime, polarity, centroid })`, `getSpectrumById`, `getChromatogramById`,
`chromatogramPoints(chromatogram)` (times in seconds), and
`resolveInstrumentConfiguration(doc, spectrum)` (which analyzer produced a
scan — e.g. FT vs ion trap in a hybrid instrument).

Byte input is decoded per the XML declaration: UTF-8 and ISO-8859-1 (the
two encodings real converters emit) are exact, so non-ASCII filter strings
and userParams survive.

## Binary data

`binaryDataArray` payloads are decoded from base64 as little-endian
32/64-bit floats or 32/64-bit integers, with no compression or zlib
compression (via the built-in `node:zlib`). Arrays are identified by their
PSI-MS cvParam accession (m/z `MS:1000514`, intensity `MS:1000515`, charge
`MS:1000516`, time `MS:1000595`, …) with name-based fallbacks, and
`referenceableParamGroupRef` is resolved, as real converters use it heavily.
m/z and intensity are widened to `Float64Array`; the native-precision data
(e.g. `Float32Array`, `BigInt64Array` for 64-bit integer charge arrays) is
kept on `binaryDataArrays[i].data`.

## Errors vs. diagnostics

Malformed XML, a DOCTYPE that defines entities or references an external
DTD (XXE guard), and a non-mzML root element throw `MzMLParseError` with
line/column information.

Semantic problems do **not** throw. They are collected in
`doc.diagnostics` with a stable `code`, and parsing continues with whatever
could be decoded: `array-length-mismatch`, `default-array-length-mismatch`,
`unknown-compression`, `unsupported-compression`, `unknown-precision`,
`missing-compression`, `unknown-array-kind`, `duplicate-array`,
`invalid-base64`, `zlib-decode-failed`, `binary-length-not-multiple`,
`missing-binary`, `spectrum-count-mismatch`, `chromatogram-count-mismatch`,
`list-count-mismatch`, `missing-run`, `unsupported-encoding`,
`unresolved-param-group-ref`, `unresolved-spectrum-ref`,
`unresolved-instrument-configuration-ref`, `unresolved-software-ref`,
`unresolved-data-processing-ref`, `unresolved-source-file-ref`,
`unresolved-sample-ref`, and the indexedmzML trailer checks
`index-offset-mismatch`, `index-offset-unknown-id`,
`index-list-offset-mismatch`, `file-checksum-mismatch` (a stale index —
offsets/checksum left over after a file was edited or re-serialized — is
flagged, never trusted silently; pass `{ validateIndex: false }` to skip
the checks while still exposing `doc.index`).

## Real-file validation

Validated against `small.mzML`, a real Thermo LTQ FT run (`small.RAW`,
run started 2005-07-20) converted to mzML 1.1 by ProteoWizard msconvert
3.0.8981, as mirrored in the MIT-licensed
[galaxyproteomics/tools-galaxyp](https://github.com/galaxyproteomics/tools-galaxyp)
repository (`tools/msconvert/test-data/small.mzML`): 3,187,026 bytes,
sha256 `07c3971e767192e56342dab9d90e0c7ad822d771ca85b79addfa0f1a1b076520`.
The full file is not vendored; `test/fixtures/small-real-excerpt.mzML` is a
reduced excerpt (verbatim header, one verbatim MS2 spectrum and TIC
chromatogram, two MS1 spectra with binary arrays truncated to 32 peaks,
index recomputed — see the fixture header comment).

Strict parse of the full real file: **48 spectra (14 MS1 profile + 34 MS2
centroid), 305,214 peaks, 34 precursors, 1 TIC chromatogram (48 points),
98 zlib binary arrays (49 float64 + 49 float32), 2 instrument
configurations (FT and ion-trap analyzers), 0 diagnostics**, ~0.1 s.
All 49 index offsets, the `indexListOffset`, and the SHA-1 `fileChecksum`
validate exactly against the document bytes; the TIC chromatogram matches
every spectrum's total-ion-current cvParam and scan time exactly.
(Base-peak cvParams differ slightly from the decoded profile arrays —
vendor-computed before conversion — so they are reported as stored, not
cross-checked.) A second real file (a Q Exactive demo mzML from pymzML's
test data) correctly earns `index-offset-mismatch` +
`file-checksum-mismatch` diagnostics: its index trailer is stale.

Gaps the real file exposed, fixed in 0.2.0: header metadata sections
(cvList, fileDescription/sourceFiles, software, instrument
configurations with components, data processing, samples) were skipped;
run `startTimeStamp` and default refs were dropped; scan filter string /
preset scan configuration / ion injection time / per-scan
`instrumentConfigurationRef` were invisible (7 of 48 scans rely on the run
default); the indexedmzML index was ignored instead of exposed and
validated; unresolved `referenceableParamGroupRef`s silently dropped
params; userParam xsd `type` and cvParam `unitCvRef` were dropped; byte
input was always decoded as UTF-8 regardless of the declared encoding.

## Limits (honest list)

- **No msNumpress.** Numpress-compressed arrays (`MS:1002312/13/14`) are
  reported as `unsupported-compression` diagnostics with `data: null`
  instead of being decoded. Convert with ProteoWizard using zlib to read
  such files.
- **No mzXML** (or mzData, or vendor raw formats). mzML / indexedmzML only.
- **No indexedmzML offset seeking or streaming.** The index is exposed and
  validated, but the whole document is still parsed in memory. Very large
  files (multiple GB) will use correspondingly large memory.
- `scanSettingsList` (acquisition settings / target lists) is not
  modelled; other header sections are. `fileDescription` contacts and
  `sampleList` are parsed but were absent from the validation file
  (covered by constructed in-spec tests only).
- Validated on one real instrument file (Thermo LTQ FT via ProteoWizard,
  above) plus constructed fixtures. Other vendors/converters (Bruker,
  Agilent, SCIEX, ThermoRawFileParser, OpenMS), ion-mobility/DIA terms,
  and msNumpress files are not yet real-file validated. Reports (and
  small sample files) from real converters are very welcome.

## Development

```sh
npm test   # node --test, no dependencies to install
```

## License

MIT © Zoro
