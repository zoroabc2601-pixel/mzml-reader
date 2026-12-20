import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { parseMzML, resolveInstrumentConfiguration } from '../src/index.js';
import { mzmlXml, spectrumXml } from '../test-helpers/fixtures.js';

// Reduced excerpt of the real LTQ FT instrument file small.mzML
// (ProteoWizard msconvert output; see the fixture header comment for
// source, license, and exactly what was reduced).
const realBytes = readFileSync(
  new URL('./fixtures/small-real-excerpt.mzML', import.meta.url),
);
const realText = realBytes.toString('utf8');
const doc = parseMzML(realBytes);

test('real file: header metadata (cvs, fileDescription, source file)', () => {
  assert.deepEqual(doc.diagnostics, []);
  assert.equal(doc.id, 'small');
  assert.equal(doc.indexed, true);
  assert.deepEqual(
    doc.cvs.map((cv) => [cv.id, cv.version]),
    [
      ['MS', '3.79.0'],
      ['UO', '12:10:2011'],
    ],
  );
  assert.deepEqual(
    doc.fileDescription.fileContent.cvParams.map((param) => param.name),
    ['MS1 spectrum', 'MSn spectrum'],
  );
  assert.equal(doc.fileDescription.sourceFiles.length, 1);
  const [sourceFile] = doc.fileDescription.sourceFiles;
  assert.equal(sourceFile.id, 'RAW1');
  assert.equal(sourceFile.name, 'small.RAW');
  assert.equal(sourceFile.sha1, 'b43e9286b40e8b5dbc0dfa2e428495769ca96a96');
  assert.deepEqual(doc.fileDescription.contacts, []);
  assert.deepEqual(doc.samples, []);
  assert.equal(doc.referenceableParamGroups.length, 1);
  assert.equal(doc.referenceableParamGroups[0].id, 'CommonInstrumentParams');
});

test('real file: software and instrument configurations with components', () => {
  assert.deepEqual(
    doc.software.map((entry) => [entry.id, entry.version, entry.name]),
    [
      ['Xcalibur', '1.1 Beta 7', 'Xcalibur'],
      ['pwiz', '3.0.8981', 'ProteoWizard software'],
    ],
  );
  assert.equal(doc.instrumentConfigurations.length, 2);
  const [ft, trap] = doc.instrumentConfigurations;
  for (const configuration of [ft, trap]) {
    // Model + serial arrive via the resolved referenceableParamGroup.
    assert.equal(configuration.model, 'LTQ FT');
    assert.equal(configuration.serialNumber, 'SN06061F');
    assert.equal(configuration.softwareRef, 'Xcalibur');
    assert.deepEqual(
      configuration.components.map((component) => [component.type, component.order]),
      [
        ['source', 1],
        ['analyzer', 2],
        ['detector', 3],
      ],
    );
  }
  assert.equal(
    ft.components[1].cvParams[0].name,
    'fourier transform ion cyclotron resonance mass spectrometer',
  );
  assert.equal(trap.components[1].cvParams[0].name, 'radial ejection linear ion trap');
  assert.equal(trap.components[2].cvParams[0].name, 'electron multiplier');
});

test('real file: data processing, run defaults, and ref fallbacks', () => {
  assert.equal(doc.dataProcessing.length, 1);
  assert.equal(doc.dataProcessing[0].id, 'pwiz_Reader_Thermo_conversion');
  const [method] = doc.dataProcessing[0].processingMethods;
  assert.equal(method.order, 0);
  assert.equal(method.softwareRef, 'pwiz');
  assert.equal(method.cvParams[0].name, 'Conversion to mzML');

  assert.equal(doc.run.startTimeStamp, '2005-07-20T14:44:22Z');
  assert.equal(doc.run.defaultInstrumentConfigurationRef, 'IC1');
  assert.equal(doc.run.defaultSourceFileRef, 'RAW1');
  // No spectrum states dataProcessingRef; the spectrumList default applies.
  for (const spectrum of doc.spectra) {
    assert.equal(spectrum.dataProcessingRef, 'pwiz_Reader_Thermo_conversion');
  }
  assert.equal(doc.chromatograms[0].dataProcessingRef, 'pwiz_Reader_Thermo_conversion');
});

test('real file: scan fields and default instrument configuration', () => {
  const [scan1, scan2, scan3] = doc.spectra;
  // scan=1 omits instrumentConfigurationRef: it is a default-config
  // (FT analyzer) scan, resolved from the run default.
  assert.equal(scan1.scans[0].instrumentConfigurationRef, null);
  assert.equal(scan1.instrumentConfigurationRef, 'IC1');
  assert.equal(scan1.scanCombination, 'no combination');
  assert.equal(scan1.scans[0].filterString, 'FTMS + p ESI Full ms [200.00-2000.00]');
  assert.equal(scan1.scans[0].presetScanConfiguration, 1);
  assert.equal(scan1.scans[0].ionInjectionTimeMs, 68.227485656738);
  assert.equal(scan1.scans[0].ionInjectionTimeUnit, 'millisecond');
  assert.deepEqual(scan1.scanWindows, [{ lower: 200, upper: 2000 }]);

  assert.equal(scan2.instrumentConfigurationRef, 'IC2');
  assert.equal(scan2.scans[0].filterString, 'ITMS + p ESI Full ms [200.00-2000.00]');
  assert.equal(scan2.scans[0].presetScanConfiguration, 2);

  assert.equal(scan3.instrumentConfigurationRef, 'IC2');
  assert.equal(
    scan3.scans[0].filterString,
    'ITMS + c ESI d Full ms2 810.79@cid35.00 [210.00-1635.00]',
  );
  // Thermo trailer userParam, xsd type preserved.
  assert.deepEqual(scan3.scans[0].userParams, [
    {
      accession: null,
      name: '[Thermo Trailer Extra]Monoisotopic M/Z:',
      value: '0',
      unitAccession: null,
      unitName: null,
      type: 'xsd:float',
    },
  ]);

  assert.equal(resolveInstrumentConfiguration(doc, scan1).id, 'IC1');
  assert.equal(
    resolveInstrumentConfiguration(doc, scan3.id).components[1].cvParams[0].name,
    'radial ejection linear ion trap',
  );
  assert.equal(resolveInstrumentConfiguration(doc, 'scan=999'), null);
});

test('real file: spectra and TIC chromatogram values', () => {
  const [scan1, , scan3] = doc.spectra;
  assert.equal(scan1.msLevel, 1);
  assert.equal(scan1.spectrumType, 'profile');
  assert.equal(scan1.mzArray.length, 32); // excerpt-truncated, see fixture header
  assert.equal(scan1.mzArray[0], 200.00018816645022);

  // scan=3 is verbatim: full 485-peak centroid MS2 spectrum.
  assert.equal(scan3.msLevel, 2);
  assert.equal(scan3.spectrumType, 'centroid');
  assert.equal(scan3.mzArray.length, 485);
  assert.equal(scan3.mzArray[0], 231.3888397216797);
  assert.equal(scan3.basePeakMz, 736.637084960938);
  const [precursor] = scan3.precursors;
  assert.equal(precursor.spectrumRef, 'controllerType=0 controllerNumber=1 scan=2');
  assert.equal(precursor.isolationWindow.targetMz, 810.79);
  assert.equal(precursor.selectedIons[0].mz, 810.79);
  assert.equal(precursor.selectedIons[0].charge, null); // not stated in the file
  assert.deepEqual(precursor.activation.methods, [
    { accession: 'MS:1000133', name: 'collision-induced dissociation' },
  ]);
  assert.equal(precursor.activation.collisionEnergy, 35);

  const [tic] = doc.chromatograms;
  assert.equal(tic.id, 'TIC');
  assert.equal(tic.type, 'total-ion-current');
  assert.equal(tic.timeArray.length, 48);
  assert.equal(tic.timeUnit, 'minute');
  assert.equal(tic.timeArray[0], 0.004935);
  assert.equal(tic.intensityArray[0], 15245068);
});

test('real file: indexedmzML index is exposed and validates clean', () => {
  assert.equal(doc.index.spectra.length, 3);
  assert.deepEqual(doc.index.chromatograms, [{ idRef: 'TIC', offset: 23223 }]);
  assert.equal(doc.index.indexListOffset, 25233);
  assert.equal(doc.index.fileChecksum, '9e15d94df2ba32d756a2755f0208d96e0967a10c');
  // Offsets point at the actual element starts in the excerpt bytes.
  for (const { idRef, offset } of doc.index.spectra) {
    assert.ok(realText.startsWith('<spectrum ', offset), idRef);
    assert.ok(realText.slice(offset, offset + 200).includes(`id="${idRef}"`));
  }
  assert.deepEqual(doc.diagnostics, []);
});

test('stale index offsets and checksum become diagnostics, not crashes', () => {
  const tampered = realText
    .replace('<offset idRef="TIC">23223</offset>', '<offset idRef="TIC">23224</offset>')
    .replace('<indexListOffset>25233</indexListOffset>', '<indexListOffset>1</indexListOffset>')
    .replace(
      '<fileChecksum>9e15d94df2ba32d756a2755f0208d96e0967a10c</fileChecksum>',
      '<fileChecksum>0000000000000000000000000000000000000000</fileChecksum>',
    );
  const codes = parseMzML(tampered).diagnostics.map((d) => d.code);
  assert.ok(codes.includes('index-offset-mismatch'));
  assert.ok(codes.includes('index-list-offset-mismatch'));
  assert.ok(codes.includes('file-checksum-mismatch'));
  // Opting out of validation still exposes the index.
  const unchecked = parseMzML(tampered, { validateIndex: false });
  assert.deepEqual(unchecked.diagnostics, []);
  assert.equal(unchecked.index.chromatograms[0].offset, 23224);
});

test('unresolved references are diagnostics instead of silent drops', () => {
  const xml = mzmlXml({
    spectra: [
      spectrumXml({
        extraCvParams: '<referenceableParamGroupRef ref="NoSuchGroup"/>',
        precursor: `<precursorList count="1">
          <precursor spectrumRef="scan=missing"/></precursorList>`,
      }),
    ],
    extraMzmlChildren: `<softwareList count="5">
      <software id="only" version="1"/></softwareList>`,
  });
  const codes = parseMzML(xml).diagnostics.map((d) => d.code);
  assert.ok(codes.includes('unresolved-param-group-ref'));
  assert.ok(codes.includes('unresolved-spectrum-ref'));
  assert.ok(codes.includes('list-count-mismatch'));
});

test('ISO-8859-1 byte input is decoded per the XML declaration', () => {
  // Real converters declare ISO-8859-1; a µ (0xB5) in a userParam must
  // survive instead of becoming a UTF-8 replacement character.
  const xml = mzmlXml({
    spectra: [
      spectrumXml({
        extraCvParams: '<userParam name="flow" value="µL/min" type="xsd:string"/>',
      }),
    ],
  }).replace('encoding="utf-8"', 'encoding="ISO-8859-1"');
  const bytes = Buffer.from(xml, 'latin1');
  const [spectrum] = parseMzML(bytes).spectra;
  assert.equal(spectrum.userParams[0].value, 'µL/min');
  assert.equal(spectrum.userParams[0].type, 'xsd:string');
});

test('samples and contacts parse (in-spec; absent from the real excerpt)', () => {
  const xml = mzmlXml({
    extraMzmlChildren: `<fileDescription>
        <fileContent/>
        <contact>
          <cvParam accession="MS:1000586" name="contact name" value="A. Operator"/>
        </contact>
      </fileDescription>
      <sampleList count="1">
        <sample id="sample-1" name="HeLa digest">
          <cvParam accession="MS:1000001" name="sample number" value="1"/>
        </sample>
      </sampleList>`,
  });
  const parsed = parseMzML(xml);
  assert.equal(parsed.fileDescription.contacts.length, 1);
  assert.equal(parsed.fileDescription.contacts[0].cvParams[0].value, 'A. Operator');
  assert.equal(parsed.samples[0].id, 'sample-1');
  assert.equal(parsed.samples[0].name, 'HeLa digest');
  assert.equal(parsed.index, null); // plain mzML: no index trailer
});
