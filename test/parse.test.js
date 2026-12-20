import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseMzML, MzMLParseError } from '../src/index.js';
import {
  binaryDataArray,
  chromatogramXml,
  encodeBinary,
  indexedMzmlXml,
  mzmlXml,
  spectrumXml,
  PRECURSOR_XML,
} from '../test-helpers/fixtures.js';

test('parses a plain mzML document: version, run id, spectrum basics', () => {
  const doc = parseMzML(mzmlXml({ runId: 'run-42' }));
  assert.equal(doc.version, '1.1.0');
  assert.equal(doc.indexed, false);
  assert.equal(doc.run.id, 'run-42');
  assert.equal(doc.spectra.length, 1);
  assert.equal(doc.chromatograms.length, 0);
  assert.deepEqual(doc.diagnostics, []);

  const [spectrum] = doc.spectra;
  assert.equal(spectrum.id, 'scan=1');
  assert.equal(spectrum.index, 0);
  assert.equal(spectrum.defaultArrayLength, 3);
  assert.equal(spectrum.msLevel, 1);
});

test('decodes m/z and intensity arrays as Float64Array with exact values', () => {
  const [spectrum] = parseMzML(mzmlXml()).spectra;
  assert.ok(spectrum.mzArray instanceof Float64Array);
  assert.ok(spectrum.intensityArray instanceof Float64Array);
  assert.deepEqual([...spectrum.mzArray], [100.0, 200.5, 300.25]);
  assert.deepEqual([...spectrum.intensityArray], [10, 50, 30]);
  assert.equal(spectrum.chargeArray, null);
  assert.equal(spectrum.binaryDataArrays.length, 2);
  assert.equal(spectrum.binaryDataArrays[0].kind, 'mz');
  assert.equal(spectrum.binaryDataArrays[0].precision, 'float64');
  assert.equal(spectrum.binaryDataArrays[0].compression, 'none');
});

test('reads centroid, polarity, base peak, TIC and observed m/z cvParams', () => {
  const xml = mzmlXml({
    spectra: [
      spectrumXml({
        extraCvParams: `
          <cvParam accession="MS:1000528" name="lowest observed m/z" value="100.0"/>
          <cvParam accession="MS:1000527" name="highest observed m/z" value="300.25"/>
          <cvParam accession="MS:1000504" name="base peak m/z" value="200.5"/>
          <cvParam accession="MS:1000505" name="base peak intensity" value="50"/>
          <cvParam accession="MS:1000285" name="total ion current" value="90"/>`,
      }),
    ],
  });
  const [spectrum] = parseMzML(xml).spectra;
  assert.equal(spectrum.centroid, true);
  assert.equal(spectrum.spectrumType, 'centroid');
  assert.equal(spectrum.polarity, 'positive');
  assert.equal(spectrum.basePeakMz, 200.5);
  assert.equal(spectrum.basePeakIntensity, 50);
  assert.equal(spectrum.totalIonCurrent, 90);
  assert.equal(spectrum.lowestObservedMz, 100.0);
  assert.equal(spectrum.highestObservedMz, 300.25);
});

test('reads profile spectra and negative polarity', () => {
  const xml = mzmlXml({
    spectra: [spectrumXml({ centroid: false, polarity: 'negative' })],
  });
  const [spectrum] = parseMzML(xml).spectra;
  assert.equal(spectrum.centroid, false);
  assert.equal(spectrum.spectrumType, 'profile');
  assert.equal(spectrum.polarity, 'negative');
});

test('converts scan start time from minutes to seconds', () => {
  const xml = mzmlXml({
    spectra: [
      spectrumXml({
        scanTime: { value: '0.5', unitName: 'minute', unitAccession: 'UO:0000031' },
      }),
    ],
  });
  const [spectrum] = parseMzML(xml).spectra;
  assert.equal(spectrum.scanStartTime, 30);
  assert.equal(spectrum.scanStartTimeUnit, 'minute');
});

test('keeps scan start time in seconds unchanged', () => {
  const xml = mzmlXml({
    spectra: [
      spectrumXml({
        scanTime: { value: '42.5', unitName: 'second', unitAccession: 'UO:0000010' },
      }),
    ],
  });
  assert.equal(parseMzML(xml).spectra[0].scanStartTime, 42.5);
});

test('reads the scan window limits', () => {
  const xml = mzmlXml({
    spectra: [
      spectrumXml({
        scanTime: { value: '1', unitName: 'minute', unitAccession: 'UO:0000031' },
        scanWindow: { lower: 100, upper: 1000 },
      }),
    ],
  });
  assert.deepEqual(parseMzML(xml).spectra[0].scanWindows, [{ lower: 100, upper: 1000 }]);
});

test('parses an MS2 precursor: selected ion m/z, charge and intensity', () => {
  const xml = mzmlXml({
    spectra: [
      spectrumXml({ index: 0, id: 'scan=1', msLevel: 1 }),
      spectrumXml({ index: 1, id: 'scan=2', msLevel: 2, precursor: PRECURSOR_XML }),
    ],
  });
  const doc = parseMzML(xml);
  assert.equal(doc.spectra[1].msLevel, 2);
  assert.deepEqual(doc.spectra[0].precursors, []);
  const [precursor] = doc.spectra[1].precursors;
  assert.equal(precursor.spectrumRef, 'scan=1');
  assert.equal(precursor.selectedIons.length, 1);
  assert.equal(precursor.selectedIons[0].mz, 500.25);
  assert.equal(precursor.selectedIons[0].charge, 2);
  assert.equal(precursor.selectedIons[0].intensity, 12345);
});

test('parses the isolation window and computes its m/z bounds', () => {
  const xml = mzmlXml({
    spectra: [spectrumXml({ msLevel: 2, precursor: PRECURSOR_XML })],
  });
  const { isolationWindow } = parseMzML(xml).spectra[0].precursors[0];
  assert.equal(isolationWindow.targetMz, 500.25);
  assert.equal(isolationWindow.lowerOffset, 1.5);
  assert.equal(isolationWindow.upperOffset, 2.5);
  assert.equal(isolationWindow.lowerMz, 498.75);
  assert.equal(isolationWindow.upperMz, 502.75);
});

test('parses activation method and collision energy', () => {
  const xml = mzmlXml({
    spectra: [spectrumXml({ msLevel: 2, precursor: PRECURSOR_XML })],
  });
  const { activation } = parseMzML(xml).spectra[0].precursors[0];
  assert.deepEqual(activation.methods, [
    { accession: 'MS:1000422', name: 'beam-type collision-induced dissociation' },
  ]);
  assert.equal(activation.collisionEnergy, 30);
  assert.equal(activation.collisionEnergyUnit, 'electronvolt');
});

test('decodes zlib-compressed binary arrays', () => {
  const arrays = `
    ${binaryDataArray([111.5, 222.5], { kind: 'mz', compression: 'zlib' })}
    ${binaryDataArray([7, 8], { kind: 'intensity', compression: 'zlib' })}`;
  const xml = mzmlXml({ spectra: [spectrumXml({ arrays, defaultArrayLength: 2 })] });
  const [spectrum] = parseMzML(xml).spectra;
  assert.deepEqual([...spectrum.mzArray], [111.5, 222.5]);
  assert.deepEqual([...spectrum.intensityArray], [7, 8]);
  assert.equal(spectrum.binaryDataArrays[0].compression, 'zlib');
});

test('decodes 32-bit float arrays, widened to Float64Array', () => {
  const arrays = `
    ${binaryDataArray([100.5, 200.25], { kind: 'mz', precision: 'float32' })}
    ${binaryDataArray([1.5, 2.5], { kind: 'intensity', precision: 'float32' })}`;
  const xml = mzmlXml({ spectra: [spectrumXml({ arrays, defaultArrayLength: 2 })] });
  const [spectrum] = parseMzML(xml).spectra;
  assert.ok(spectrum.mzArray instanceof Float64Array);
  assert.deepEqual([...spectrum.mzArray], [100.5, 200.25]);
  assert.ok(spectrum.binaryDataArrays[0].data instanceof Float32Array);
});

test('decodes a 32-bit integer charge array as Int32Array', () => {
  const arrays = `
    ${binaryDataArray([100, 200], { kind: 'mz' })}
    ${binaryDataArray([10, 20], { kind: 'intensity' })}
    ${binaryDataArray([2, 3], { kind: 'charge', precision: 'int32' })}`;
  const xml = mzmlXml({ spectra: [spectrumXml({ arrays, defaultArrayLength: 2 })] });
  const [spectrum] = parseMzML(xml).spectra;
  assert.ok(spectrum.chargeArray instanceof Int32Array);
  assert.deepEqual([...spectrum.chargeArray], [2, 3]);
});

test('decodes a 64-bit integer charge array as BigInt64Array', () => {
  const arrays = `
    ${binaryDataArray([100, 200], { kind: 'mz' })}
    ${binaryDataArray([10, 20], { kind: 'intensity' })}
    ${binaryDataArray([2, 9007199254740993n], { kind: 'charge', precision: 'int64' })}`;
  const xml = mzmlXml({ spectra: [spectrumXml({ arrays, defaultArrayLength: 2 })] });
  const [spectrum] = parseMzML(xml).spectra;
  assert.ok(spectrum.chargeArray instanceof BigInt64Array);
  assert.deepEqual([...spectrum.chargeArray], [2n, 9007199254740993n]);
});

test('parses a TIC chromatogram with time in minutes and seconds', () => {
  const doc = parseMzML(mzmlXml({ chromatograms: [chromatogramXml()] }));
  assert.equal(doc.chromatograms.length, 1);
  const [chromatogram] = doc.chromatograms;
  assert.equal(chromatogram.id, 'TIC');
  assert.equal(chromatogram.type, 'total-ion-current');
  assert.equal(chromatogram.typeName, 'total ion current chromatogram');
  assert.deepEqual([...chromatogram.timeArray], [0.5, 1.0, 1.5]);
  assert.equal(chromatogram.timeUnit, 'minute');
  assert.deepEqual([...chromatogram.timeArraySeconds], [30, 60, 90]);
  assert.deepEqual([...chromatogram.intensityArray], [1000, 2000, 1500]);
});

test('parses the indexedmzML wrapper and exposes the index', () => {
  const doc = parseMzML(indexedMzmlXml(mzmlXml({ chromatograms: [chromatogramXml()] })));
  assert.equal(doc.indexed, true);
  assert.equal(doc.version, '1.1.0');
  assert.equal(doc.spectra.length, 1);
  assert.equal(doc.chromatograms.length, 1);
  assert.deepEqual([...doc.spectra[0].mzArray], [100.0, 200.5, 300.25]);
  // The fixture's offsets/checksum are fabricated, so validation flags
  // them as stale instead of silently ignoring the index.
  assert.deepEqual(doc.index.spectra, [{ idRef: 'scan=1', offset: 1234 }]);
  assert.equal(doc.index.fileChecksum, '0123456789abcdef');
  const codes = doc.diagnostics.map((d) => d.code);
  assert.ok(codes.includes('index-offset-mismatch'));
  assert.ok(codes.includes('file-checksum-mismatch'));
});

test('is namespace-tolerant: prefixed element names parse the same', () => {
  const mz = encodeBinary([100, 200], 'float64');
  const intensity = encodeBinary([5, 6], 'float64');
  const xml = `<?xml version="1.0"?>
  <mz:mzML xmlns:mz="http://psi.hupo.org/ms/mzml" version="1.1.0">
    <mz:run id="prefixed-run">
      <mz:spectrumList count="1">
        <mz:spectrum index="0" id="scan=1" defaultArrayLength="2">
          <mz:cvParam accession="MS:1000511" name="ms level" value="1"/>
          <mz:binaryDataArrayList count="2">
            <mz:binaryDataArray>
              <mz:cvParam accession="MS:1000576" name="no compression" value=""/>
              <mz:cvParam accession="MS:1000523" name="64-bit float" value=""/>
              <mz:cvParam accession="MS:1000514" name="m/z array" value=""/>
              <mz:binary>${mz}</mz:binary>
            </mz:binaryDataArray>
            <mz:binaryDataArray>
              <mz:cvParam accession="MS:1000576" name="no compression" value=""/>
              <mz:cvParam accession="MS:1000523" name="64-bit float" value=""/>
              <mz:cvParam accession="MS:1000515" name="intensity array" value=""/>
              <mz:binary>${intensity}</mz:binary>
            </mz:binaryDataArray>
          </mz:binaryDataArrayList>
        </mz:spectrum>
      </mz:spectrumList>
    </mz:run>
  </mz:mzML>`;
  const doc = parseMzML(xml);
  assert.equal(doc.run.id, 'prefixed-run');
  assert.deepEqual([...doc.spectra[0].mzArray], [100, 200]);
  assert.deepEqual([...doc.spectra[0].intensityArray], [5, 6]);
});

test('resolves referenceableParamGroupRef for binary arrays', () => {
  const groups = `<referenceableParamGroupList count="1">
    <referenceableParamGroup id="mzArrayParams">
      <cvParam accession="MS:1000574" name="zlib compression" value=""/>
      <cvParam accession="MS:1000523" name="64-bit float" value=""/>
      <cvParam accession="MS:1000514" name="m/z array" value="" unitAccession="MS:1000040" unitName="m/z"/>
    </referenceableParamGroup>
  </referenceableParamGroupList>`;
  const arrays = `
    <binaryDataArray>
      <referenceableParamGroupRef ref="mzArrayParams"/>
      <binary>${encodeBinary([100, 200], 'float64', 'zlib')}</binary>
    </binaryDataArray>
    ${binaryDataArray([5, 6], { kind: 'intensity' })}`;
  const xml = mzmlXml({
    spectra: [spectrumXml({ arrays, defaultArrayLength: 2 })],
    extraMzmlChildren: groups,
  });
  const doc = parseMzML(xml);
  assert.deepEqual([...doc.spectra[0].mzArray], [100, 200]);
  assert.equal(doc.spectra[0].binaryDataArrays[0].compression, 'zlib');
  assert.deepEqual(doc.diagnostics, []);
});

test('decodes line-wrapped base64 and CDATA binary content', () => {
  const wrapped = encodeBinary([100, 200, 300]).replace(/(.{8})/g, '$1\n');
  const arrays = `
    <binaryDataArray>
      <cvParam accession="MS:1000576" name="no compression" value=""/>
      <cvParam accession="MS:1000523" name="64-bit float" value=""/>
      <cvParam accession="MS:1000514" name="m/z array" value=""/>
      <binary>\n${wrapped}\n</binary>
    </binaryDataArray>
    <binaryDataArray>
      <cvParam accession="MS:1000576" name="no compression" value=""/>
      <cvParam accession="MS:1000523" name="64-bit float" value=""/>
      <cvParam accession="MS:1000515" name="intensity array" value=""/>
      <binary><![CDATA[${encodeBinary([5, 6, 7])}]]></binary>
    </binaryDataArray>`;
  const xml = mzmlXml({ spectra: [spectrumXml({ arrays })] });
  const [spectrum] = parseMzML(xml).spectra;
  assert.deepEqual([...spectrum.mzArray], [100, 200, 300]);
  assert.deepEqual([...spectrum.intensityArray], [5, 6, 7]);
});

test('accepts Buffer and Uint8Array input', () => {
  const xml = mzmlXml();
  assert.equal(parseMzML(Buffer.from(xml, 'utf8')).spectra.length, 1);
  assert.equal(parseMzML(new Uint8Array(Buffer.from(xml, 'utf8'))).spectra.length, 1);
  assert.throws(() => parseMzML(42), TypeError);
});

test('decodes entities in attributes and collects userParams', () => {
  const xml = mzmlXml({
    spectra: [
      spectrumXml({
        id: 'scan=1 &amp; &quot;quoted&quot;',
        extraCvParams: '<userParam name="operator note" value="a &lt; b"/>',
      }),
    ],
  });
  const [spectrum] = parseMzML(xml).spectra;
  assert.equal(spectrum.id, 'scan=1 & "quoted"');
  assert.equal(spectrum.userParams.length, 1);
  assert.equal(spectrum.userParams[0].name, 'operator note');
  assert.equal(spectrum.userParams[0].value, 'a < b');
});

test('handles an empty spectrum (defaultArrayLength 0)', () => {
  const arrays = `
    ${binaryDataArray([], { kind: 'mz' })}
    ${binaryDataArray([], { kind: 'intensity' })}`;
  const xml = mzmlXml({ spectra: [spectrumXml({ arrays, defaultArrayLength: 0 })] });
  const doc = parseMzML(xml);
  assert.equal(doc.spectra[0].mzArray.length, 0);
  assert.equal(doc.spectra[0].intensityArray.length, 0);
  assert.deepEqual(doc.diagnostics, []);
});

test('reports mz/intensity length mismatch as a diagnostic, not a crash', () => {
  const arrays = `
    ${binaryDataArray([100, 200, 300], { kind: 'mz' })}
    ${binaryDataArray([10, 20], { kind: 'intensity' })}`;
  const xml = mzmlXml({ spectra: [spectrumXml({ arrays, defaultArrayLength: 3 })] });
  const doc = parseMzML(xml);
  const codes = doc.diagnostics.map((d) => d.code);
  assert.ok(codes.includes('array-length-mismatch'));
  assert.equal(doc.diagnostics[0].spectrumId, 'scan=1');
  assert.deepEqual([...doc.spectra[0].mzArray], [100, 200, 300]);
});

test('reports defaultArrayLength mismatch as a diagnostic', () => {
  const xml = mzmlXml({ spectra: [spectrumXml({ defaultArrayLength: 99 })] });
  const doc = parseMzML(xml);
  assert.ok(doc.diagnostics.some((d) => d.code === 'default-array-length-mismatch'));
  assert.equal(doc.spectra[0].mzArray.length, 3);
});

test('reports unknown compression and leaves data null', () => {
  const arrays = `
    <binaryDataArray>
      <cvParam accession="MS:9999999" name="brotli compression" value=""/>
      <cvParam accession="MS:1000523" name="64-bit float" value=""/>
      <cvParam accession="MS:1000514" name="m/z array" value=""/>
      <binary>${encodeBinary([100, 200])}</binary>
    </binaryDataArray>
    ${binaryDataArray([5, 6], { kind: 'intensity' })}`;
  const xml = mzmlXml({ spectra: [spectrumXml({ arrays, defaultArrayLength: 2 })] });
  const doc = parseMzML(xml);
  assert.ok(doc.diagnostics.some((d) => d.code === 'unknown-compression'));
  assert.equal(doc.spectra[0].mzArray, null);
  assert.deepEqual([...doc.spectra[0].intensityArray], [5, 6]);
});

test('reports msNumpress as unsupported compression', () => {
  const arrays = `
    <binaryDataArray>
      <cvParam accession="MS:1002312" name="ms-npdx compression" value=""/>
      <cvParam accession="MS:1000523" name="64-bit float" value=""/>
      <cvParam accession="MS:1000514" name="m/z array" value=""/>
      <binary>${encodeBinary([100, 200])}</binary>
    </binaryDataArray>
    ${binaryDataArray([5, 6], { kind: 'intensity' })}`;
  const xml = mzmlXml({ spectra: [spectrumXml({ arrays, defaultArrayLength: 2 })] });
  const doc = parseMzML(xml);
  assert.ok(doc.diagnostics.some((d) => d.code === 'unsupported-compression'));
  assert.equal(doc.spectra[0].mzArray, null);
});

test('reports missing/unknown precision and leaves data null', () => {
  const arrays = `
    <binaryDataArray>
      <cvParam accession="MS:1000576" name="no compression" value=""/>
      <cvParam accession="MS:1000514" name="m/z array" value=""/>
      <binary>${encodeBinary([100, 200])}</binary>
    </binaryDataArray>
    ${binaryDataArray([5, 6], { kind: 'intensity' })}`;
  const xml = mzmlXml({ spectra: [spectrumXml({ arrays, defaultArrayLength: 2 })] });
  const doc = parseMzML(xml);
  assert.ok(doc.diagnostics.some((d) => d.code === 'unknown-precision'));
  assert.equal(doc.spectra[0].mzArray, null);
});

test('assumes no compression (with a diagnostic) when the term is missing', () => {
  const arrays = `
    <binaryDataArray>
      <cvParam accession="MS:1000523" name="64-bit float" value=""/>
      <cvParam accession="MS:1000514" name="m/z array" value=""/>
      <binary>${encodeBinary([100, 200])}</binary>
    </binaryDataArray>
    ${binaryDataArray([5, 6], { kind: 'intensity' })}`;
  const xml = mzmlXml({ spectra: [spectrumXml({ arrays, defaultArrayLength: 2 })] });
  const doc = parseMzML(xml);
  assert.ok(doc.diagnostics.some((d) => d.code === 'missing-compression'));
  assert.deepEqual([...doc.spectra[0].mzArray], [100, 200]);
});

test('reports invalid base64 as a diagnostic', () => {
  const arrays = `
    <binaryDataArray>
      <cvParam accession="MS:1000576" name="no compression" value=""/>
      <cvParam accession="MS:1000523" name="64-bit float" value=""/>
      <cvParam accession="MS:1000514" name="m/z array" value=""/>
      <binary>not!!base64</binary>
    </binaryDataArray>
    ${binaryDataArray([5, 6], { kind: 'intensity' })}`;
  const xml = mzmlXml({ spectra: [spectrumXml({ arrays, defaultArrayLength: 2 })] });
  const doc = parseMzML(xml);
  assert.ok(doc.diagnostics.some((d) => d.code === 'invalid-base64'));
  assert.equal(doc.spectra[0].mzArray, null);
});

test('reports a spectrumList count mismatch as a diagnostic', () => {
  const xml = mzmlXml().replace('count="1"', 'count="7"');
  const doc = parseMzML(xml);
  assert.ok(doc.diagnostics.some((d) => d.code === 'spectrum-count-mismatch'));
  assert.equal(doc.spectra.length, 1);
});

test('keeps unrecognised arrays in binaryDataArrays with a diagnostic', () => {
  const arrays = `
    ${binaryDataArray([100, 200], { kind: 'mz' })}
    ${binaryDataArray([5, 6], { kind: 'intensity' })}
    <binaryDataArray>
      <cvParam accession="MS:1000576" name="no compression" value=""/>
      <cvParam accession="MS:1000523" name="64-bit float" value=""/>
      <cvParam accession="MS:9999998" name="mystery array" value=""/>
      <binary>${encodeBinary([1, 2])}</binary>
    </binaryDataArray>`;
  const xml = mzmlXml({ spectra: [spectrumXml({ arrays, defaultArrayLength: 2 })] });
  const doc = parseMzML(xml);
  assert.ok(doc.diagnostics.some((d) => d.code === 'unknown-array-kind'));
  assert.equal(doc.spectra[0].binaryDataArrays.length, 3);
  assert.equal(doc.spectra[0].binaryDataArrays[2].kind, 'other');
  assert.deepEqual([...doc.spectra[0].binaryDataArrays[2].data], [1, 2]);
});

test('rejects DOCTYPE entity declarations (XXE guard)', () => {
  const xml = `<?xml version="1.0"?>
<!DOCTYPE mzML [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>
<mzML version="1.1.0"><run id="&xxe;"/></mzML>`;
  assert.throws(
    () => parseMzML(xml),
    (error) => error instanceof MzMLParseError && /XXE/.test(error.message),
  );
});

test('rejects a DOCTYPE referencing an external DTD', () => {
  const xml = `<?xml version="1.0"?>
<!DOCTYPE mzML SYSTEM "https://example.invalid/mzml.dtd">
<mzML version="1.1.0"><run id="r"/></mzML>`;
  assert.throws(() => parseMzML(xml), /XXE/);
});

test('rejects unknown entity references instead of resolving them', () => {
  const xml = mzmlXml({ runId: '&undefined;' });
  assert.throws(() => parseMzML(xml), MzMLParseError);
});

test('throws with line and column on mismatched tags', () => {
  const xml = '<mzML version="1.1.0">\n  <run id="r">\n  </spectrum>\n</mzML>';
  assert.throws(
    () => parseMzML(xml),
    (error) => {
      assert.ok(error instanceof MzMLParseError);
      assert.equal(error.line, 3);
      assert.ok(error.column >= 1);
      assert.ok(typeof error.position === 'number');
      assert.match(error.message, /Mismatched closing tag/);
      return true;
    },
  );
});

test('throws on truncated XML', () => {
  assert.throws(() => parseMzML('<mzML version="1.1.0"><run id="r">'), MzMLParseError);
  assert.throws(() => parseMzML(''), MzMLParseError);
  assert.throws(() => parseMzML('not xml at all'), MzMLParseError);
});

test('throws on a non-mzML root element', () => {
  assert.throws(
    () => parseMzML('<mzXML><run/></mzXML>'),
    (error) =>
      error instanceof MzMLParseError && /mzML or indexedmzML/.test(error.message),
  );
});
