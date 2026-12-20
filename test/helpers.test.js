import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  parseMzML,
  peaks,
  basePeak,
  totalIonCurrent,
  filterSpectra,
  getSpectrumById,
  getChromatogramById,
  chromatogramPoints,
} from '../src/index.js';
import {
  binaryDataArray,
  chromatogramXml,
  mzmlXml,
  spectrumXml,
  PRECURSOR_XML,
} from '../test-helpers/fixtures.js';

function twoLevelDoc() {
  return parseMzML(
    mzmlXml({
      spectra: [
        spectrumXml({
          index: 0,
          id: 'scan=1',
          msLevel: 1,
          scanTime: { value: '0.5', unitName: 'minute', unitAccession: 'UO:0000031' },
        }),
        spectrumXml({
          index: 1,
          id: 'scan=2',
          msLevel: 2,
          precursor: PRECURSOR_XML,
          scanTime: { value: '1', unitName: 'minute', unitAccession: 'UO:0000031' },
        }),
        spectrumXml({
          index: 2,
          id: 'scan=3',
          msLevel: 1,
          scanTime: { value: '2', unitName: 'minute', unitAccession: 'UO:0000031' },
        }),
      ],
      chromatograms: [chromatogramXml()],
    }),
  );
}

test('peaks zips m/z and intensity arrays', () => {
  const [spectrum] = parseMzML(mzmlXml()).spectra;
  assert.deepEqual(peaks(spectrum), [
    { mz: 100.0, intensity: 10 },
    { mz: 200.5, intensity: 50 },
    { mz: 300.25, intensity: 30 },
  ]);
});

test('peaks supports minIntensity and sortByMz', () => {
  const arrays = `
    ${binaryDataArray([300, 100, 200], { kind: 'mz' })}
    ${binaryDataArray([30, 5, 50], { kind: 'intensity' })}`;
  const xml = mzmlXml({ spectra: [spectrumXml({ arrays })] });
  const [spectrum] = parseMzML(xml).spectra;
  assert.deepEqual(peaks(spectrum, { minIntensity: 10 }), [
    { mz: 300, intensity: 30 },
    { mz: 200, intensity: 50 },
  ]);
  assert.deepEqual(
    peaks(spectrum, { sortByMz: true }).map((p) => p.mz),
    [100, 200, 300],
  );
});

test('peaks uses the shorter array and tolerates missing arrays', () => {
  const arrays = `
    ${binaryDataArray([100, 200, 300], { kind: 'mz' })}
    ${binaryDataArray([10, 20], { kind: 'intensity' })}`;
  const xml = mzmlXml({ spectra: [spectrumXml({ arrays })] });
  assert.equal(peaks(parseMzML(xml).spectra[0]).length, 2);
  assert.deepEqual(peaks({ mzArray: null, intensityArray: null }), []);
  assert.deepEqual(peaks(null), []);
});

test('basePeak finds the most intense peak in the arrays', () => {
  const [spectrum] = parseMzML(mzmlXml()).spectra;
  assert.deepEqual(basePeak(spectrum), { mz: 200.5, intensity: 50, index: 1 });
});

test('basePeak falls back to cvParams, then to null', () => {
  assert.deepEqual(
    basePeak({ mzArray: null, intensityArray: null, basePeakMz: 500, basePeakIntensity: 99 }),
    { mz: 500, intensity: 99, index: -1 },
  );
  assert.equal(basePeak({ mzArray: new Float64Array(0), intensityArray: new Float64Array(0) }), null);
  assert.equal(basePeak(null), null);
});

test('totalIonCurrent prefers the cvParam value', () => {
  const xml = mzmlXml({
    spectra: [
      spectrumXml({
        extraCvParams:
          '<cvParam accession="MS:1000285" name="total ion current" value="123456"/>',
      }),
    ],
  });
  assert.equal(totalIonCurrent(parseMzML(xml).spectra[0]), 123456);
});

test('totalIonCurrent sums intensities when no cvParam is present', () => {
  const [spectrum] = parseMzML(mzmlXml()).spectra;
  assert.equal(spectrum.totalIonCurrent, null);
  assert.equal(totalIonCurrent(spectrum), 90);
  assert.equal(totalIonCurrent({ totalIonCurrent: null, intensityArray: null }), null);
});

test('filterSpectra filters by ms level (number and object forms)', () => {
  const doc = twoLevelDoc();
  assert.deepEqual(
    filterSpectra(doc, 1).map((s) => s.id),
    ['scan=1', 'scan=3'],
  );
  assert.deepEqual(
    filterSpectra(doc.spectra, { msLevel: 2 }).map((s) => s.id),
    ['scan=2'],
  );
  assert.equal(filterSpectra(doc).length, 3);
});

test('filterSpectra filters by scan-time range in seconds', () => {
  const doc = twoLevelDoc();
  assert.deepEqual(
    filterSpectra(doc, { minScanTime: 45, maxScanTime: 90 }).map((s) => s.id),
    ['scan=2'],
  );
  assert.deepEqual(
    filterSpectra(doc, { msLevel: 1, minScanTime: 60 }).map((s) => s.id),
    ['scan=3'],
  );
});

test('getSpectrumById and getChromatogramById find or return null', () => {
  const doc = twoLevelDoc();
  assert.equal(getSpectrumById(doc, 'scan=2').msLevel, 2);
  assert.equal(getSpectrumById(doc, 'scan=999'), null);
  assert.equal(getChromatogramById(doc, 'TIC').type, 'total-ion-current');
  assert.equal(getChromatogramById(doc, 'BPC'), null);
});

test('chromatogramPoints returns times in seconds', () => {
  const doc = twoLevelDoc();
  assert.deepEqual(chromatogramPoints(doc.chromatograms[0]), [
    { time: 30, intensity: 1000 },
    { time: 60, intensity: 2000 },
    { time: 90, intensity: 1500 },
  ]);
  assert.deepEqual(chromatogramPoints(null), []);
});
