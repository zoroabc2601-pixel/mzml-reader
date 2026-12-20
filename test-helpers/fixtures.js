import { deflateSync } from 'node:zlib';

/** Encode numbers as an mzML binary payload (little-endian, base64). */
export function encodeBinary(values, precision = 'float64', compression = 'none') {
  let buffer;
  if (precision === 'float64') {
    buffer = Buffer.alloc(values.length * 8);
    values.forEach((v, i) => buffer.writeDoubleLE(v, i * 8));
  } else if (precision === 'float32') {
    buffer = Buffer.alloc(values.length * 4);
    values.forEach((v, i) => buffer.writeFloatLE(v, i * 4));
  } else if (precision === 'int32') {
    buffer = Buffer.alloc(values.length * 4);
    values.forEach((v, i) => buffer.writeInt32LE(v, i * 4));
  } else if (precision === 'int64') {
    buffer = Buffer.alloc(values.length * 8);
    values.forEach((v, i) => buffer.writeBigInt64LE(BigInt(v), i * 8));
  } else {
    throw new Error(`unknown fixture precision ${precision}`);
  }
  if (compression === 'zlib') buffer = deflateSync(buffer);
  return buffer.toString('base64');
}

const PRECISION_PARAM = {
  float64: '<cvParam accession="MS:1000523" name="64-bit float" value=""/>',
  float32: '<cvParam accession="MS:1000521" name="32-bit float" value=""/>',
  int32: '<cvParam accession="MS:1000519" name="32-bit integer" value=""/>',
  int64: '<cvParam accession="MS:1000522" name="64-bit integer" value=""/>',
};

const COMPRESSION_PARAM = {
  none: '<cvParam accession="MS:1000576" name="no compression" value=""/>',
  zlib: '<cvParam accession="MS:1000574" name="zlib compression" value=""/>',
};

const KIND_PARAM = {
  mz: '<cvParam accession="MS:1000514" name="m/z array" value="" unitAccession="MS:1000040" unitName="m/z"/>',
  intensity:
    '<cvParam accession="MS:1000515" name="intensity array" value="" unitAccession="MS:1000131" unitName="number of detector counts"/>',
  charge: '<cvParam accession="MS:1000516" name="charge array" value=""/>',
  'time-minute':
    '<cvParam accession="MS:1000595" name="time array" value="" unitAccession="UO:0000031" unitName="minute"/>',
  'time-second':
    '<cvParam accession="MS:1000595" name="time array" value="" unitAccession="UO:0000010" unitName="second"/>',
};

/** One <binaryDataArray> element for the given values. */
export function binaryDataArray(values, { kind = 'mz', precision = 'float64', compression = 'none', extraParams = '' } = {}) {
  const encoded = encodeBinary(values, precision, compression);
  return `<binaryDataArray encodedLength="${encoded.length}">
    ${COMPRESSION_PARAM[compression]}
    ${PRECISION_PARAM[precision]}
    ${KIND_PARAM[kind]}
    ${extraParams}
    <binary>${encoded}</binary>
  </binaryDataArray>`;
}

export function spectrumXml({
  index = 0,
  id = 'scan=1',
  msLevel = 1,
  centroid = true,
  polarity = 'positive',
  scanTime = null, // { value, unitName, unitAccession }
  scanWindow = null, // { lower, upper }
  extraCvParams = '',
  precursor = '',
  arrays = null, // string of binaryDataArray elements; default mz+intensity
  defaultArrayLength = null,
} = {}) {
  const binaryArrays =
    arrays ??
    `${binaryDataArray([100.0, 200.5, 300.25], { kind: 'mz' })}
     ${binaryDataArray([10, 50, 30], { kind: 'intensity' })}`;
  const length = defaultArrayLength ?? 3;
  const scan = scanTime
    ? `<scanList count="1"><scan>
         <cvParam accession="MS:1000016" name="scan start time" value="${scanTime.value}" unitAccession="${scanTime.unitAccession}" unitName="${scanTime.unitName}"/>
         ${
           scanWindow
             ? `<scanWindowList count="1"><scanWindow>
                  <cvParam accession="MS:1000501" name="scan window lower limit" value="${scanWindow.lower}" unitAccession="MS:1000040" unitName="m/z"/>
                  <cvParam accession="MS:1000500" name="scan window upper limit" value="${scanWindow.upper}" unitAccession="MS:1000040" unitName="m/z"/>
                </scanWindow></scanWindowList>`
             : ''
         }
       </scan></scanList>`
    : '';
  return `<spectrum index="${index}" id="${id}" defaultArrayLength="${length}">
    <cvParam accession="MS:1000511" name="ms level" value="${msLevel}"/>
    ${
      centroid
        ? '<cvParam accession="MS:1000127" name="centroid spectrum" value=""/>'
        : '<cvParam accession="MS:1000128" name="profile spectrum" value=""/>'
    }
    ${
      polarity === 'positive'
        ? '<cvParam accession="MS:1000130" name="positive scan" value=""/>'
        : polarity === 'negative'
          ? '<cvParam accession="MS:1000129" name="negative scan" value=""/>'
          : ''
    }
    ${extraCvParams}
    ${scan}
    ${precursor}
    <binaryDataArrayList count="2">${binaryArrays}</binaryDataArrayList>
  </spectrum>`;
}

export const PRECURSOR_XML = `<precursorList count="1">
  <precursor spectrumRef="scan=1">
    <isolationWindow>
      <cvParam accession="MS:1000827" name="isolation window target m/z" value="500.25" unitAccession="MS:1000040" unitName="m/z"/>
      <cvParam accession="MS:1000828" name="isolation window lower offset" value="1.5" unitAccession="MS:1000040" unitName="m/z"/>
      <cvParam accession="MS:1000829" name="isolation window upper offset" value="2.5" unitAccession="MS:1000040" unitName="m/z"/>
    </isolationWindow>
    <selectedIonList count="1">
      <selectedIon>
        <cvParam accession="MS:1000744" name="selected ion m/z" value="500.25" unitAccession="MS:1000040" unitName="m/z"/>
        <cvParam accession="MS:1000041" name="charge state" value="2"/>
        <cvParam accession="MS:1000042" name="peak intensity" value="12345"/>
      </selectedIon>
    </selectedIonList>
    <activation>
      <cvParam accession="MS:1000422" name="beam-type collision-induced dissociation" value=""/>
      <cvParam accession="MS:1000045" name="collision energy" value="30" unitAccession="UO:0000266" unitName="electronvolt"/>
    </activation>
  </precursor>
</precursorList>`;

export function chromatogramXml({
  index = 0,
  id = 'TIC',
  arrays = null,
  defaultArrayLength = 3,
} = {}) {
  const binaryArrays =
    arrays ??
    `${binaryDataArray([0.5, 1.0, 1.5], { kind: 'time-minute' })}
     ${binaryDataArray([1000, 2000, 1500], { kind: 'intensity' })}`;
  return `<chromatogram index="${index}" id="${id}" defaultArrayLength="${defaultArrayLength}">
    <cvParam accession="MS:1000235" name="total ion current chromatogram" value=""/>
    <binaryDataArrayList count="2">${binaryArrays}</binaryDataArrayList>
  </chromatogram>`;
}

export function mzmlXml({
  spectra = [spectrumXml()],
  chromatograms = [],
  runId = 'test-run',
  extraMzmlChildren = '',
} = {}) {
  return `<?xml version="1.0" encoding="utf-8"?>
<mzML xmlns="http://psi.hupo.org/ms/mzml" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="1.1.0">
  ${extraMzmlChildren}
  <run id="${runId}">
    <spectrumList count="${spectra.length}">${spectra.join('\n')}</spectrumList>
    <chromatogramList count="${chromatograms.length}">${chromatograms.join('\n')}</chromatogramList>
  </run>
</mzML>`;
}

export function indexedMzmlXml(inner = mzmlXml()) {
  const mzmlOnly = inner.replace(/^<\?xml[^>]*\?>\s*/, '');
  return `<?xml version="1.0" encoding="utf-8"?>
<indexedmzML xmlns="http://psi.hupo.org/ms/mzml">
  ${mzmlOnly}
  <indexList count="2">
    <index name="spectrum"><offset idRef="scan=1">1234</offset></index>
    <index name="chromatogram"><offset idRef="TIC">5678</offset></index>
  </indexList>
  <fileChecksum>0123456789abcdef</fileChecksum>
</indexedmzML>`;
}
