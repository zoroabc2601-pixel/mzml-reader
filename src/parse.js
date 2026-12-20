import { createHash } from 'node:crypto';

import { parseXml, childrenNamed, firstChildNamed } from './xml.js';
import { classifyBinaryDataArray, decodeBinary, toFloat64Array } from './binary.js';
import { MzMLParseError } from './errors.js';

/**
 * mzML 1.1 (HUPO-PSI) document parsing.
 *
 * Supported: plain `<mzML>` and the `<indexedmzML>` wrapper, the header
 * metadata sections real converters emit (cvList, fileDescription with
 * source files and contacts, referenceableParamGroupList, sampleList,
 * softwareList, instrumentConfigurationList, dataProcessingList),
 * spectrumList and chromatogramList, cvParams (including
 * referenceableParamGroup resolution, which real converters use heavily),
 * scanList/scanWindowList with filter string, preset scan configuration
 * and ion injection time, precursorList with isolation window, selected
 * ions and activation, and binaryDataArrayList decoding (see binary.js).
 * The indexedmzML index (offsets, indexListOffset, fileChecksum) is
 * exposed and, by default, validated against the actual document bytes.
 *
 * Not supported: msNumpress compression, mzXML, scanSettingsList, and
 * indexedmzML offset seeking / streaming — the whole document is parsed
 * in memory; the index is validated, not used for random access.
 */

// PSI-MS accessions used below.
const ACC = {
  msLevel: 'MS:1000511',
  centroid: 'MS:1000127',
  profile: 'MS:1000128',
  positiveScan: 'MS:1000130',
  negativeScan: 'MS:1000129',
  basePeakMz: 'MS:1000504',
  basePeakIntensity: 'MS:1000505',
  totalIonCurrent: 'MS:1000285',
  lowestObservedMz: 'MS:1000528',
  highestObservedMz: 'MS:1000527',
  scanStartTime: 'MS:1000016',
  scanWindowLower: 'MS:1000501',
  scanWindowUpper: 'MS:1000500',
  isolationTargetMz: 'MS:1000827',
  isolationLowerOffset: 'MS:1000828',
  isolationUpperOffset: 'MS:1000829',
  selectedIonMz: 'MS:1000744',
  chargeState: 'MS:1000041',
  peakIntensity: 'MS:1000042',
  collisionEnergy: 'MS:1000045',
  filterString: 'MS:1000512',
  presetScanConfiguration: 'MS:1000616',
  ionInjectionTime: 'MS:1000927',
  instrumentSerialNumber: 'MS:1000529',
  sha1: 'MS:1000569',
};

const CHROMATOGRAM_TYPES = new Map([
  ['MS:1000235', 'total-ion-current'],
  ['MS:1000628', 'base-peak'],
  ['MS:1000627', 'selected-ion-current'],
  ['MS:1001472', 'selected-reaction-monitoring'],
  ['MS:1001473', 'consecutive-reaction-monitoring'],
  ['MS:1000812', 'electromagnetic-radiation'],
  ['MS:1000813', 'absorption'],
  ['MS:1000814', 'emission'],
]);

// Activation method terms commonly found under <activation>.
const ACTIVATION_ACCESSIONS = new Set([
  'MS:1000133', // collision-induced dissociation
  'MS:1000422', // beam-type collision-induced dissociation (HCD)
  'MS:1000250', // electron capture dissociation
  'MS:1000598', // electron transfer dissociation
  'MS:1000599', // pulsed q dissociation
  'MS:1000136', // surface-induced dissociation
  'MS:1000262', // infrared multiphoton dissociation
  'MS:1000435', // photodissociation
  'MS:1001880', // in-source collision-induced dissociation
  'MS:1002677', // higher energy beam-type collision-induced dissociation
  'MS:1002678', // supplemental beam-type collision-induced dissociation
  'MS:1002679', // supplemental collision-induced dissociation
]);

function toNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function toInteger(value) {
  const number = toNumber(value);
  return number === null ? null : Math.trunc(number);
}

/** Convert a time value with a unit name/accession to seconds. */
export function timeToSeconds(value, unitName, unitAccession) {
  if (value === null || value === undefined) return null;
  const unit = String(unitName ?? '').trim().toLowerCase();
  const accession = String(unitAccession ?? '').trim();
  if (unit === 'minute' || unit === 'minutes' || unit === 'min' || accession === 'UO:0000031') {
    return value * 60;
  }
  if (unit === 'hour' || unit === 'hours' || accession === 'UO:0000032') {
    return value * 3600;
  }
  if (unit === 'millisecond' || unit === 'milliseconds' || accession === 'UO:0000028') {
    return value / 1000;
  }
  // 'second' / UO:0000010, and the mzML default when no unit is given.
  return value;
}

function readParam(node) {
  const attrs = node.attributes;
  return {
    accession: attrs.accession ?? null,
    name: attrs.name ?? null,
    value: attrs.value ?? '',
    unitAccession: attrs.unitAccession ?? null,
    unitName: attrs.unitName ?? null,
    ...(attrs.cvRef ? { cvRef: attrs.cvRef } : {}),
    ...(attrs.unitCvRef ? { unitCvRef: attrs.unitCvRef } : {}),
    // userParams carry an xsd type (e.g. type="xsd:float" on Thermo
    // trailer extras); keep it instead of dropping it.
    ...(attrs.type ? { type: attrs.type } : {}),
  };
}

/**
 * Collect cvParams + userParams of an element, resolving
 * referenceableParamGroupRef against the document-level groups.
 * Referenced params come first; local params follow.
 */
function collectParams(node, paramGroups, diagnostics, context) {
  const cvParams = [];
  const userParams = [];
  for (const child of node.children) {
    if (child.localName === 'referenceableParamGroupRef') {
      const group = paramGroups.get(child.attributes.ref);
      if (group) {
        cvParams.push(...group.cvParams);
        userParams.push(...group.userParams);
      } else if (diagnostics) {
        // Previously this silently dropped the referenced params.
        diagnostics.push({
          severity: 'warning',
          ...(context ?? {}),
          code: 'unresolved-param-group-ref',
          message: `referenceableParamGroupRef "${child.attributes.ref ?? ''}" does not match any referenceableParamGroup; its params were not applied.`,
        });
      }
    } else if (child.localName === 'cvParam') {
      cvParams.push(readParam(child));
    } else if (child.localName === 'userParam') {
      userParams.push(readParam(child));
    }
  }
  return { cvParams, userParams };
}

function findParam(cvParams, accession, name) {
  return (
    cvParams.find((p) => p.accession === accession) ??
    (name
      ? cvParams.find(
          (p) => String(p.name ?? '').trim().toLowerCase() === name.toLowerCase(),
        )
      : undefined) ??
    null
  );
}

function paramNumber(cvParams, accession, name) {
  const param = findParam(cvParams, accession, name);
  return param ? toNumber(param.value) : null;
}

function hasParam(cvParams, accession, name) {
  return findParam(cvParams, accession, name) !== null;
}

function parseBinaryDataArrays(container, paramGroups, diagnostics, context) {
  const listNode = firstChildNamed(container, 'binaryDataArrayList');
  const arrays = [];
  if (!listNode) return arrays;
  for (const arrayNode of childrenNamed(listNode, 'binaryDataArray')) {
    const { cvParams, userParams } = collectParams(arrayNode, paramGroups, diagnostics, context);
    const classified = classifyBinaryDataArray(cvParams);
    for (const problem of classified.problems) {
      diagnostics.push({ severity: 'warning', ...context, ...problem });
    }
    const binaryNode = firstChildNamed(arrayNode, 'binary');
    let data = null;
    if (!binaryNode) {
      diagnostics.push({
        severity: 'warning',
        ...context,
        code: 'missing-binary',
        message: 'binaryDataArray has no <binary> element; no data was decoded.',
      });
    } else {
      const decoded = decodeBinary(binaryNode.text, classified);
      data = decoded.data;
      for (const problem of decoded.problems) {
        diagnostics.push({ severity: 'warning', ...context, ...problem });
      }
    }
    arrays.push({
      kind: classified.kind,
      name: classified.kindName,
      accession: classified.accession,
      compression: classified.compression,
      precision: classified.precision,
      unitName: classified.unitName,
      unitAccession: classified.unitAccession,
      encodedLength: toInteger(arrayNode.attributes.encodedLength),
      dataProcessingRef: arrayNode.attributes.dataProcessingRef ?? null,
      data,
      cvParams,
      userParams,
    });
  }
  return arrays;
}

function pickArray(arrays, kind, diagnostics, context) {
  const matches = arrays.filter((array) => array.kind === kind);
  if (matches.length > 1) {
    diagnostics.push({
      severity: 'warning',
      ...context,
      code: 'duplicate-array',
      message: `More than one "${kind}" binaryDataArray; the first one is exposed as the named array.`,
    });
  }
  return matches[0] ?? null;
}

function checkArrayLengths({ arrays, named, defaultArrayLength, diagnostics, context, label }) {
  const lengths = new Map();
  for (const [name, array] of Object.entries(named)) {
    if (array && array.data) lengths.set(name, array.data.length);
  }
  const distinct = new Set(lengths.values());
  if (distinct.size > 1) {
    const detail = [...lengths.entries()].map(([n, l]) => `${n}=${l}`).join(', ');
    diagnostics.push({
      severity: 'warning',
      ...context,
      code: 'array-length-mismatch',
      message: `${label} binary arrays have different lengths (${detail}).`,
    });
  }
  if (defaultArrayLength !== null) {
    for (const array of arrays) {
      if (array.data && array.data.length !== defaultArrayLength) {
        diagnostics.push({
          severity: 'warning',
          ...context,
          code: 'default-array-length-mismatch',
          message: `${label} "${array.kind}" array has ${array.data.length} elements but defaultArrayLength is ${defaultArrayLength}.`,
        });
      }
    }
  }
}

/** Convert an ion injection time to milliseconds (null when unknown). */
function injectionTimeToMs(value, unitName, unitAccession) {
  if (value === null || value === undefined) return null;
  const unit = String(unitName ?? '').trim().toLowerCase();
  const accession = String(unitAccession ?? '').trim();
  if (unit === 'millisecond' || unit === 'milliseconds' || accession === 'UO:0000028') return value;
  if (unit === 'microsecond' || unit === 'microseconds' || accession === 'UO:0000029') return value / 1000;
  if (unit === 'second' || unit === 'seconds' || accession === 'UO:0000010') return value * 1000;
  if (unit === 'minute' || unit === 'minutes' || accession === 'UO:0000031') return value * 60000;
  return null;
}

/**
 * Parse a spectrum's <scanList>. Real converters emit one <scan> per
 * spectrum (combined spectra have several); every scan is kept, and the
 * spectrum-level scanStartTime/scanWindows mirror the first scan.
 * Scan-level cvParams a reader actually needs — filter string
 * (MS:1000512, e.g. "FTMS + p ESI Full ms [200.00-2000.00]"), preset
 * scan configuration, ion injection time, and the
 * instrumentConfigurationRef that says which analyzer produced the
 * scan — are named fields; the raw params are kept too.
 */
function parseScans(spectrumNode, paramGroups, diagnostics, context) {
  const scanList = firstChildNamed(spectrumNode, 'scanList');
  if (!scanList) return { scans: [], scanCombination: null };
  const listParams = collectParams(scanList, paramGroups, diagnostics, context);
  const combinationParam = listParams.cvParams.find((param) =>
    /combination|spectra$/i.test(String(param.name ?? '').trim()),
  );
  const scans = childrenNamed(scanList, 'scan').map((scan) => {
    const { cvParams, userParams } = collectParams(scan, paramGroups, diagnostics, context);
    const timeParam = findParam(cvParams, ACC.scanStartTime, 'scan start time');
    const rawTime = timeParam ? toNumber(timeParam.value) : null;
    const injectionParam = findParam(cvParams, ACC.ionInjectionTime, 'ion injection time');
    const injectionRaw = injectionParam ? toNumber(injectionParam.value) : null;
    const scanWindows = [];
    const windowList = firstChildNamed(scan, 'scanWindowList');
    if (windowList) {
      for (const windowNode of childrenNamed(windowList, 'scanWindow')) {
        const { cvParams: windowParams } = collectParams(
          windowNode,
          paramGroups,
          diagnostics,
          context,
        );
        scanWindows.push({
          lower: paramNumber(windowParams, ACC.scanWindowLower, 'scan window lower limit'),
          upper: paramNumber(windowParams, ACC.scanWindowUpper, 'scan window upper limit'),
        });
      }
    }
    return {
      instrumentConfigurationRef: scan.attributes.instrumentConfigurationRef ?? null,
      scanStartTime: timeParam
        ? timeToSeconds(rawTime, timeParam.unitName, timeParam.unitAccession)
        : null,
      scanStartTimeUnit: timeParam ? (timeParam.unitName ?? null) : null,
      filterString: findParam(cvParams, ACC.filterString, 'filter string')?.value ?? null,
      presetScanConfiguration: paramNumber(
        cvParams,
        ACC.presetScanConfiguration,
        'preset scan configuration',
      ),
      ionInjectionTime: injectionRaw,
      ionInjectionTimeUnit: injectionParam ? (injectionParam.unitName ?? null) : null,
      ionInjectionTimeMs: injectionParam
        ? injectionTimeToMs(injectionRaw, injectionParam.unitName, injectionParam.unitAccession)
        : null,
      scanWindows,
      cvParams,
      userParams,
    };
  });
  return { scans, scanCombination: combinationParam?.name ?? null };
}

function parsePrecursors(spectrumNode, paramGroups, diagnostics, context) {
  const listNode = firstChildNamed(spectrumNode, 'precursorList');
  if (!listNode) return [];
  return childrenNamed(listNode, 'precursor').map((precursorNode) => {
    const { cvParams, userParams } = collectParams(precursorNode, paramGroups, diagnostics, context);

    let isolationWindow = null;
    const isolationNode = firstChildNamed(precursorNode, 'isolationWindow');
    if (isolationNode) {
      const { cvParams: isoParams } = collectParams(isolationNode, paramGroups, diagnostics, context);
      const targetMz = paramNumber(isoParams, ACC.isolationTargetMz, 'isolation window target m/z');
      const lowerOffset = paramNumber(isoParams, ACC.isolationLowerOffset, 'isolation window lower offset');
      const upperOffset = paramNumber(isoParams, ACC.isolationUpperOffset, 'isolation window upper offset');
      isolationWindow = {
        targetMz,
        lowerOffset,
        upperOffset,
        lowerMz: targetMz !== null && lowerOffset !== null ? targetMz - lowerOffset : null,
        upperMz: targetMz !== null && upperOffset !== null ? targetMz + upperOffset : null,
        cvParams: isoParams,
      };
    }

    const selectedIons = [];
    const selectedIonList = firstChildNamed(precursorNode, 'selectedIonList');
    if (selectedIonList) {
      for (const ionNode of childrenNamed(selectedIonList, 'selectedIon')) {
        const { cvParams: ionParams, userParams: ionUserParams } = collectParams(
          ionNode,
          paramGroups,
          diagnostics,
          context,
        );
        selectedIons.push({
          mz: paramNumber(ionParams, ACC.selectedIonMz, 'selected ion m/z'),
          charge: paramNumber(ionParams, ACC.chargeState, 'charge state'),
          intensity:
            paramNumber(ionParams, ACC.peakIntensity, 'peak intensity') ??
            paramNumber(ionParams, null, 'intensity'),
          cvParams: ionParams,
          userParams: ionUserParams,
        });
      }
    }

    let activation = null;
    const activationNode = firstChildNamed(precursorNode, 'activation');
    if (activationNode) {
      const { cvParams: actParams } = collectParams(activationNode, paramGroups, diagnostics, context);
      const methods = actParams
        .filter(
          (p) =>
            ACTIVATION_ACCESSIONS.has(p.accession) ||
            /dissociation/i.test(String(p.name ?? '')),
        )
        .map((p) => ({ accession: p.accession, name: p.name }));
      const energyParam = findParam(actParams, ACC.collisionEnergy, 'collision energy');
      activation = {
        methods,
        collisionEnergy: energyParam ? toNumber(energyParam.value) : null,
        collisionEnergyUnit: energyParam ? (energyParam.unitName ?? null) : null,
        cvParams: actParams,
      };
    }

    return {
      spectrumRef: precursorNode.attributes.spectrumRef ?? null,
      isolationWindow,
      selectedIons,
      activation,
      cvParams,
      userParams,
    };
  });
}

function parseSpectrum(spectrumNode, paramGroups, diagnostics, defaults = {}) {
  const id = spectrumNode.attributes.id ?? null;
  const context = { spectrumId: id };
  const { cvParams, userParams } = collectParams(spectrumNode, paramGroups, diagnostics, context);
  const defaultArrayLength = toInteger(spectrumNode.attributes.defaultArrayLength);

  const centroid = hasParam(cvParams, ACC.centroid, 'centroid spectrum')
    ? true
    : hasParam(cvParams, ACC.profile, 'profile spectrum')
      ? false
      : null;
  const polarity = hasParam(cvParams, ACC.positiveScan, 'positive scan')
    ? 'positive'
    : hasParam(cvParams, ACC.negativeScan, 'negative scan')
      ? 'negative'
      : null;

  const { scans, scanCombination } = parseScans(
    spectrumNode,
    paramGroups,
    diagnostics,
    context,
  );
  const firstScan = scans[0] ?? null;
  const binaryDataArrays = parseBinaryDataArrays(
    spectrumNode,
    paramGroups,
    diagnostics,
    context,
  );
  const mz = pickArray(binaryDataArrays, 'mz', diagnostics, context);
  const intensity = pickArray(binaryDataArrays, 'intensity', diagnostics, context);
  const charge = pickArray(binaryDataArrays, 'charge', diagnostics, context);
  checkArrayLengths({
    arrays: binaryDataArrays,
    named: { mz, intensity, charge },
    defaultArrayLength,
    diagnostics,
    context,
    label: `Spectrum ${id ?? '(no id)'}`,
  });

  return {
    id,
    index: toInteger(spectrumNode.attributes.index),
    defaultArrayLength,
    msLevel: paramNumber(cvParams, ACC.msLevel, 'ms level'),
    centroid,
    spectrumType: centroid === null ? null : centroid ? 'centroid' : 'profile',
    polarity,
    // First scan's values, mirrored for convenience; see `scans` for all.
    scanStartTime: firstScan?.scanStartTime ?? null,
    scanStartTimeUnit: firstScan?.scanStartTimeUnit ?? null,
    scanWindows: firstScan?.scanWindows ?? [],
    scans,
    scanCombination,
    // Which analyzer produced this scan: the scan's own ref, else the
    // run default (real files omit the ref on default-config scans).
    instrumentConfigurationRef:
      firstScan?.instrumentConfigurationRef ??
      defaults.defaultInstrumentConfigurationRef ??
      null,
    dataProcessingRef:
      spectrumNode.attributes.dataProcessingRef ??
      defaults.defaultDataProcessingRef ??
      null,
    basePeakMz: paramNumber(cvParams, ACC.basePeakMz, 'base peak m/z'),
    basePeakIntensity: paramNumber(cvParams, ACC.basePeakIntensity, 'base peak intensity'),
    totalIonCurrent: paramNumber(cvParams, ACC.totalIonCurrent, 'total ion current'),
    lowestObservedMz: paramNumber(cvParams, ACC.lowestObservedMz, 'lowest observed m/z'),
    highestObservedMz: paramNumber(cvParams, ACC.highestObservedMz, 'highest observed m/z'),
    precursors: parsePrecursors(spectrumNode, paramGroups, diagnostics, context),
    mzArray: mz ? toFloat64Array(mz.data) : null,
    intensityArray: intensity ? toFloat64Array(intensity.data) : null,
    chargeArray: charge ? charge.data : null,
    binaryDataArrays,
    cvParams,
    userParams,
  };
}

function parseChromatogram(chromatogramNode, paramGroups, diagnostics, defaults = {}) {
  const id = chromatogramNode.attributes.id ?? null;
  const context = { chromatogramId: id };
  const { cvParams, userParams } = collectParams(chromatogramNode, paramGroups, diagnostics, context);
  const defaultArrayLength = toInteger(chromatogramNode.attributes.defaultArrayLength);

  let type = null;
  let typeName = null;
  for (const param of cvParams) {
    if (param.accession && CHROMATOGRAM_TYPES.has(param.accession)) {
      type = CHROMATOGRAM_TYPES.get(param.accession);
      typeName = param.name ?? null;
      break;
    }
    if (/chromatogram$/i.test(String(param.name ?? '').trim())) {
      typeName = param.name;
      type = String(param.name)
        .trim()
        .toLowerCase()
        .replace(/\s*chromatogram$/, '')
        .replace(/\s+/g, '-');
      break;
    }
  }

  const binaryDataArrays = parseBinaryDataArrays(
    chromatogramNode,
    paramGroups,
    diagnostics,
    context,
  );
  const time = pickArray(binaryDataArrays, 'time', diagnostics, context);
  const intensity = pickArray(binaryDataArrays, 'intensity', diagnostics, context);
  checkArrayLengths({
    arrays: binaryDataArrays,
    named: { time, intensity },
    defaultArrayLength,
    diagnostics,
    context,
    label: `Chromatogram ${id ?? '(no id)'}`,
  });

  const timeArray = time ? toFloat64Array(time.data) : null;
  const timeUnit = time ? (time.unitName ?? null) : null;
  let timeArraySeconds = null;
  if (timeArray) {
    timeArraySeconds = new Float64Array(timeArray.length);
    for (let i = 0; i < timeArray.length; i++) {
      timeArraySeconds[i] = timeToSeconds(timeArray[i], timeUnit, time.unitAccession);
    }
  }

  // SRM/MRM chromatograms carry precursor/product isolation info.
  const precursorNode = firstChildNamed(chromatogramNode, 'precursor');
  const productNode = firstChildNamed(chromatogramNode, 'product');
  const isolationOf = (node) => {
    if (!node) return null;
    const isolationNode = firstChildNamed(node, 'isolationWindow');
    if (!isolationNode) return null;
    const { cvParams: isoParams } = collectParams(isolationNode, paramGroups, diagnostics, context);
    return {
      targetMz: paramNumber(isoParams, ACC.isolationTargetMz, 'isolation window target m/z'),
      lowerOffset: paramNumber(isoParams, ACC.isolationLowerOffset, 'isolation window lower offset'),
      upperOffset: paramNumber(isoParams, ACC.isolationUpperOffset, 'isolation window upper offset'),
      cvParams: isoParams,
    };
  };

  return {
    id,
    index: toInteger(chromatogramNode.attributes.index),
    defaultArrayLength,
    dataProcessingRef:
      chromatogramNode.attributes.dataProcessingRef ??
      defaults.defaultDataProcessingRef ??
      null,
    type,
    typeName,
    timeArray,
    timeUnit,
    timeArraySeconds,
    intensityArray: intensity ? toFloat64Array(intensity.data) : null,
    precursorIsolationWindow: isolationOf(precursorNode),
    productIsolationWindow: isolationOf(productNode),
    binaryDataArrays,
    cvParams,
    userParams,
  };
}

/** Warn when a list's declared count disagrees with its children. */
function checkListCount(listNode, items, label, diagnostics) {
  if (!listNode) return;
  const declared = toInteger(listNode.attributes.count);
  if (declared !== null && declared !== items.length) {
    diagnostics.push({
      severity: 'warning',
      code: 'list-count-mismatch',
      message: `${label} count is ${declared} but ${items.length} element(s) were found.`,
    });
  }
}

function parseCvs(mzmlNode, diagnostics) {
  const listNode = firstChildNamed(mzmlNode, 'cvList');
  if (!listNode) return [];
  const cvs = childrenNamed(listNode, 'cv').map((node) => ({
    id: node.attributes.id ?? null,
    fullName: node.attributes.fullName ?? null,
    version: node.attributes.version ?? null,
    uri: node.attributes.URI ?? null,
  }));
  checkListCount(listNode, cvs, 'cvList', diagnostics);
  return cvs;
}

function parseFileDescription(mzmlNode, paramGroups, diagnostics) {
  const node = firstChildNamed(mzmlNode, 'fileDescription');
  const empty = {
    fileContent: { cvParams: [], userParams: [] },
    sourceFiles: [],
    contacts: [],
  };
  if (!node) return empty;
  const fileContentNode = firstChildNamed(node, 'fileContent');
  const fileContent = fileContentNode
    ? collectParams(fileContentNode, paramGroups, diagnostics)
    : empty.fileContent;
  const sourceFileList = firstChildNamed(node, 'sourceFileList');
  const sourceFiles = sourceFileList
    ? childrenNamed(sourceFileList, 'sourceFile').map((sourceFile) => {
        const { cvParams, userParams } = collectParams(
          sourceFile,
          paramGroups,
          diagnostics,
        );
        return {
          id: sourceFile.attributes.id ?? null,
          name: sourceFile.attributes.name ?? null,
          location: sourceFile.attributes.location ?? null,
          // SHA-1 of the original vendor file (MS:1000569), when stated.
          sha1: findParam(cvParams, ACC.sha1, 'SHA-1')?.value || null,
          cvParams,
          userParams,
        };
      })
    : [];
  checkListCount(sourceFileList, sourceFiles, 'sourceFileList', diagnostics);
  const contacts = childrenNamed(node, 'contact').map((contact) =>
    collectParams(contact, paramGroups, diagnostics),
  );
  return { fileContent, sourceFiles, contacts };
}

function parseSamples(mzmlNode, paramGroups, diagnostics) {
  const listNode = firstChildNamed(mzmlNode, 'sampleList');
  if (!listNode) return [];
  const samples = childrenNamed(listNode, 'sample').map((node) => ({
    id: node.attributes.id ?? null,
    name: node.attributes.name ?? null,
    ...collectParams(node, paramGroups, diagnostics),
  }));
  checkListCount(listNode, samples, 'sampleList', diagnostics);
  return samples;
}

function parseSoftware(mzmlNode, paramGroups, diagnostics) {
  const listNode = firstChildNamed(mzmlNode, 'softwareList');
  if (!listNode) return [];
  const software = childrenNamed(listNode, 'software').map((node) => {
    const { cvParams, userParams } = collectParams(node, paramGroups, diagnostics);
    return {
      id: node.attributes.id ?? null,
      version: node.attributes.version ?? null,
      // e.g. "Xcalibur", "ProteoWizard software" — first cvParam name.
      name: cvParams[0]?.name ?? null,
      cvParams,
      userParams,
    };
  });
  checkListCount(listNode, software, 'softwareList', diagnostics);
  return software;
}

function parseInstrumentConfigurations(mzmlNode, paramGroups, diagnostics) {
  const listNode = firstChildNamed(mzmlNode, 'instrumentConfigurationList');
  if (!listNode) return [];
  const configurations = childrenNamed(listNode, 'instrumentConfiguration').map(
    (node) => {
      // Resolved params include the referenceableParamGroup real files
      // use for the instrument model + serial number.
      const { cvParams, userParams } = collectParams(node, paramGroups, diagnostics);
      const componentList = firstChildNamed(node, 'componentList');
      const components = componentList
        ? componentList.children.map((component) => ({
            type: component.localName, // 'source' | 'analyzer' | 'detector'
            order: toInteger(component.attributes.order),
            ...collectParams(component, paramGroups, diagnostics),
          }))
        : [];
      checkListCount(componentList, components, 'componentList', diagnostics);
      const modelParam = cvParams.find(
        (param) => param.accession !== ACC.instrumentSerialNumber,
      );
      return {
        id: node.attributes.id ?? null,
        // e.g. "LTQ FT" — first resolved cvParam that is not the serial.
        model: modelParam?.name ?? null,
        serialNumber:
          findParam(cvParams, ACC.instrumentSerialNumber, 'instrument serial number')
            ?.value || null,
        components,
        softwareRef:
          firstChildNamed(node, 'softwareRef')?.attributes.ref ?? null,
        cvParams,
        userParams,
      };
    },
  );
  checkListCount(
    listNode,
    configurations,
    'instrumentConfigurationList',
    diagnostics,
  );
  return configurations;
}

function parseDataProcessing(mzmlNode, paramGroups, diagnostics) {
  const listNode = firstChildNamed(mzmlNode, 'dataProcessingList');
  if (!listNode) return [];
  const entries = childrenNamed(listNode, 'dataProcessing').map((node) => ({
    id: node.attributes.id ?? null,
    processingMethods: childrenNamed(node, 'processingMethod').map((method) => ({
      order: toInteger(method.attributes.order),
      softwareRef: method.attributes.softwareRef ?? null,
      ...collectParams(method, paramGroups, diagnostics),
    })),
  }));
  checkListCount(listNode, entries, 'dataProcessingList', diagnostics);
  return entries;
}

/**
 * Decode byte input honouring the XML declaration's encoding. Real
 * converters commonly declare ISO-8859-1 (and may put non-ASCII bytes
 * in filter strings / userParams); decoding those as UTF-8 corrupts
 * them. Returns `{ xml, encoding }` where encoding is the Node Buffer
 * encoding that re-encodes `xml` to the original bytes.
 */
function decodeInput(input, diagnostics) {
  if (typeof input === 'string') {
    const declared = /<\?xml[^>]*encoding\s*=\s*["']([^"']+)["']/i.exec(
      input.slice(0, 256),
    )?.[1];
    const encoding = /iso-8859|latin|windows-1252/i.test(declared ?? '')
      ? 'latin1'
      : 'utf8';
    return { xml: input, bytes: Buffer.from(input, encoding), encoding };
  }
  if (input instanceof Uint8Array) {
    const bytes = Buffer.from(input);
    const head = bytes.subarray(0, 256).toString('latin1');
    const declared = /<\?xml[^>]*encoding\s*=\s*["']([^"']+)["']/i.exec(head)?.[1];
    if (!declared || /^utf-?8$/i.test(declared) || /^us-ascii$/i.test(declared)) {
      return { xml: bytes.toString('utf8'), bytes, encoding: 'utf8' };
    }
    if (/iso-8859-1|latin1/i.test(declared)) {
      return { xml: bytes.toString('latin1'), bytes, encoding: 'latin1' };
    }
    try {
      const xml = new TextDecoder(declared).decode(bytes);
      return { xml, bytes, encoding: 'utf8' };
    } catch {
      diagnostics.push({
        severity: 'warning',
        code: 'unsupported-encoding',
        message: `XML declaration encoding "${declared}" is not supported; the document was decoded as UTF-8.`,
      });
      return { xml: bytes.toString('utf8'), bytes, encoding: 'utf8' };
    }
  }
  throw new TypeError('parseMzML expects a string, Buffer, or Uint8Array');
}

/**
 * Expose and (unless disabled) validate the indexedmzML trailer:
 * per-spectrum/chromatogram byte offsets, indexListOffset, and the
 * SHA-1 fileChecksum (computed over every byte up to and including
 * the `<fileChecksum>` opening tag, per the indexedmzML schema).
 * Broken indexes are common in the wild — a file that was edited or
 * re-serialized after indexing keeps stale offsets — so mismatches
 * are diagnostics, never crashes.
 */
function parseIndex(root, { xml, bytes, encoding }, elementNodes, diagnostics, validate) {
  const indexListNode = firstChildNamed(root, 'indexList');
  const indexes = indexListNode
    ? childrenNamed(indexListNode, 'index').map((indexNode) => ({
        name: indexNode.attributes.name ?? null,
        offsets: childrenNamed(indexNode, 'offset').map((offsetNode) => ({
          idRef: offsetNode.attributes.idRef ?? null,
          offset: toInteger(offsetNode.text.trim()),
          ...(offsetNode.attributes.spotID
            ? { spotId: offsetNode.attributes.spotID }
            : {}),
        })),
      }))
    : [];
  checkListCount(indexListNode, indexes, 'indexList', diagnostics);
  const indexListOffsetNode = firstChildNamed(root, 'indexListOffset');
  const fileChecksumNode = firstChildNamed(root, 'fileChecksum');
  const index = {
    indexes,
    spectra: indexes.find((entry) => entry.name === 'spectrum')?.offsets ?? [],
    chromatograms:
      indexes.find((entry) => entry.name === 'chromatogram')?.offsets ?? [],
    indexListOffset: indexListOffsetNode
      ? toInteger(indexListOffsetNode.text.trim())
      : null,
    fileChecksum: fileChecksumNode ? fileChecksumNode.text.trim() || null : null,
  };
  if (!validate) return index;

  // Byte offset of a character position, computed incrementally so
  // validation stays O(document) even with many spectra.
  const positions = new Set();
  if (indexListNode) positions.add(indexListNode.position);
  for (const nodes of Object.values(elementNodes)) {
    for (const node of nodes.values()) positions.add(node.position);
  }
  const byteOffsets = new Map();
  let charCursor = 0;
  let byteCursor = 0;
  for (const position of [...positions].sort((a, b) => a - b)) {
    byteCursor += Buffer.byteLength(xml.slice(charCursor, position), encoding);
    charCursor = position;
    byteOffsets.set(position, byteCursor);
  }

  if (
    indexListNode &&
    index.indexListOffset !== null &&
    index.indexListOffset !== byteOffsets.get(indexListNode.position)
  ) {
    diagnostics.push({
      severity: 'warning',
      code: 'index-list-offset-mismatch',
      message: `indexListOffset is ${index.indexListOffset} but <indexList> starts at byte ${byteOffsets.get(indexListNode.position)}; the index may be stale.`,
    });
  }
  for (const entry of indexes) {
    const nodes = elementNodes[entry.name];
    if (!nodes) continue;
    for (const { idRef, offset } of entry.offsets) {
      const node = idRef !== null ? nodes.get(idRef) : undefined;
      if (!node) {
        diagnostics.push({
          severity: 'warning',
          code: 'index-offset-unknown-id',
          message: `Index "${entry.name}" offset references unknown id "${idRef ?? ''}".`,
        });
      } else if (offset !== null && offset !== byteOffsets.get(node.position)) {
        diagnostics.push({
          severity: 'warning',
          code: 'index-offset-mismatch',
          message: `Index "${entry.name}" offset for "${idRef}" is ${offset} but the element starts at byte ${byteOffsets.get(node.position)}; the index may be stale.`,
        });
      }
    }
  }
  if (fileChecksumNode && index.fileChecksum) {
    const tagEnd = xml.indexOf('>', fileChecksumNode.position);
    if (tagEnd !== -1) {
      const prefixBytes = Buffer.byteLength(
        xml.slice(0, tagEnd + 1),
        encoding,
      );
      const actual = createHash('sha1')
        .update(bytes.subarray(0, prefixBytes))
        .digest('hex');
      if (actual !== index.fileChecksum.toLowerCase()) {
        diagnostics.push({
          severity: 'warning',
          code: 'file-checksum-mismatch',
          message: `fileChecksum is ${index.fileChecksum} but the SHA-1 of the preceding bytes is ${actual}; the file may have been modified after indexing.`,
        });
      }
    }
  }
  return index;
}

/** Warn about references that do not resolve inside the document. */
function validateReferences(document, diagnostics) {
  const check = (ref, knownIds, code, label, context) => {
    if (ref !== null && ref !== undefined && !knownIds.has(ref)) {
      diagnostics.push({
        severity: 'warning',
        ...(context ?? {}),
        code,
        message: `${label} "${ref}" does not match any element in this document.`,
      });
    }
  };
  const instrumentIds = new Set(
    document.instrumentConfigurations.map((entry) => entry.id),
  );
  const softwareIds = new Set(document.software.map((entry) => entry.id));
  const dataProcessingIds = new Set(
    document.dataProcessing.map((entry) => entry.id),
  );
  const sourceFileIds = new Set(
    document.fileDescription.sourceFiles.map((entry) => entry.id),
  );
  const sampleIds = new Set(document.samples.map((entry) => entry.id));
  const spectrumIds = new Set(document.spectra.map((entry) => entry.id));

  check(
    document.run.defaultInstrumentConfigurationRef,
    instrumentIds,
    'unresolved-instrument-configuration-ref',
    'run defaultInstrumentConfigurationRef',
  );
  check(
    document.run.defaultSourceFileRef,
    sourceFileIds,
    'unresolved-source-file-ref',
    'run defaultSourceFileRef',
  );
  check(document.run.sampleRef, sampleIds, 'unresolved-sample-ref', 'run sampleRef');
  for (const configuration of document.instrumentConfigurations) {
    check(
      configuration.softwareRef,
      softwareIds,
      'unresolved-software-ref',
      `instrumentConfiguration "${configuration.id}" softwareRef`,
    );
  }
  for (const entry of document.dataProcessing) {
    for (const method of entry.processingMethods) {
      check(
        method.softwareRef,
        softwareIds,
        'unresolved-software-ref',
        `dataProcessing "${entry.id}" processingMethod softwareRef`,
      );
    }
  }
  for (const spectrum of document.spectra) {
    const context = { spectrumId: spectrum.id };
    for (const scan of spectrum.scans) {
      check(
        scan.instrumentConfigurationRef,
        instrumentIds,
        'unresolved-instrument-configuration-ref',
        'scan instrumentConfigurationRef',
        context,
      );
    }
    check(
      spectrum.dataProcessingRef,
      dataProcessingIds,
      'unresolved-data-processing-ref',
      'spectrum dataProcessingRef',
      context,
    );
    for (const precursor of spectrum.precursors) {
      check(
        precursor.spectrumRef,
        spectrumIds,
        'unresolved-spectrum-ref',
        'precursor spectrumRef',
        context,
      );
    }
  }
  for (const chromatogram of document.chromatograms) {
    check(
      chromatogram.dataProcessingRef,
      dataProcessingIds,
      'unresolved-data-processing-ref',
      'chromatogram dataProcessingRef',
      { chromatogramId: chromatogram.id },
    );
  }
}

/**
 * Parse an mzML 1.1 document (plain or indexedmzML-wrapped).
 *
 * @param {string|Buffer|Uint8Array} input XML text, or bytes in the
 *   encoding named by the XML declaration (UTF-8 and ISO-8859-1, the
 *   two real converters emit, are decoded exactly).
 * @param {{ validateIndex?: boolean }} [options] Set
 *   `validateIndex: false` to expose the indexedmzML index without
 *   checking its offsets/checksum against the document bytes.
 * @returns {object} The parsed document: `version`, `id`, `indexed`,
 *   header metadata (`cvs`, `fileDescription`, `referenceableParamGroups`,
 *   `samples`, `software`, `instrumentConfigurations`, `dataProcessing`),
 *   `run`, `spectra`, `chromatograms`, `index` (null unless
 *   indexedmzML), and `diagnostics`.
 * @throws {MzMLParseError} on malformed XML, a DOCTYPE with entities or an
 *   external DTD (XXE guard), or a root element that is not mzML/indexedmzML.
 *   Semantic problems are reported in `diagnostics` instead of throwing.
 */
export function parseMzML(input, options = {}) {
  const diagnostics = [];
  const decoded = decodeInput(input, diagnostics);
  const root = parseXml(decoded.xml);
  let indexed = false;
  let mzmlNode = null;
  if (root.localName === 'mzML') {
    mzmlNode = root;
  } else if (root.localName === 'indexedmzML') {
    indexed = true;
    mzmlNode = firstChildNamed(root, 'mzML');
    if (!mzmlNode) {
      throw new MzMLParseError('indexedmzML document contains no <mzML> element');
    }
  } else {
    throw new MzMLParseError(
      `Expected an mzML or indexedmzML root element, found <${root.name}>`,
    );
  }

  const paramGroups = new Map();
  const referenceableParamGroups = [];
  const groupList = firstChildNamed(mzmlNode, 'referenceableParamGroupList');
  if (groupList) {
    for (const groupNode of childrenNamed(groupList, 'referenceableParamGroup')) {
      const group = {
        id: groupNode.attributes.id ?? null,
        ...collectParams(groupNode, new Map(), diagnostics),
      };
      referenceableParamGroups.push(group);
      if (group.id) paramGroups.set(group.id, group);
    }
    checkListCount(
      groupList,
      referenceableParamGroups,
      'referenceableParamGroupList',
      diagnostics,
    );
  }

  const document = {
    version: mzmlNode.attributes.version ?? null,
    id: mzmlNode.attributes.id ?? null,
    indexed,
    cvs: parseCvs(mzmlNode, diagnostics),
    fileDescription: parseFileDescription(mzmlNode, paramGroups, diagnostics),
    referenceableParamGroups,
    samples: parseSamples(mzmlNode, paramGroups, diagnostics),
    software: parseSoftware(mzmlNode, paramGroups, diagnostics),
    instrumentConfigurations: parseInstrumentConfigurations(
      mzmlNode,
      paramGroups,
      diagnostics,
    ),
    dataProcessing: parseDataProcessing(mzmlNode, paramGroups, diagnostics),
    run: {
      id: null,
      startTimeStamp: null,
      defaultInstrumentConfigurationRef: null,
      defaultSourceFileRef: null,
      sampleRef: null,
      cvParams: [],
      userParams: [],
    },
    spectra: [],
    chromatograms: [],
    index: null,
    diagnostics,
  };

  const spectrumNodes = new Map();
  const chromatogramNodes = new Map();
  const runNode = firstChildNamed(mzmlNode, 'run');
  if (!runNode) {
    diagnostics.push({
      severity: 'warning',
      code: 'missing-run',
      message: 'mzML document has no <run> element; no spectra or chromatograms were read.',
    });
  } else {
    const runParams = collectParams(runNode, paramGroups, diagnostics);
    document.run = {
      id: runNode.attributes.id ?? null,
      startTimeStamp: runNode.attributes.startTimeStamp ?? null,
      defaultInstrumentConfigurationRef:
        runNode.attributes.defaultInstrumentConfigurationRef ?? null,
      defaultSourceFileRef: runNode.attributes.defaultSourceFileRef ?? null,
      sampleRef: runNode.attributes.sampleRef ?? null,
      cvParams: runParams.cvParams,
      userParams: runParams.userParams,
    };

    const spectrumList = firstChildNamed(runNode, 'spectrumList');
    if (spectrumList) {
      const defaults = {
        defaultInstrumentConfigurationRef:
          document.run.defaultInstrumentConfigurationRef,
        defaultDataProcessingRef:
          spectrumList.attributes.defaultDataProcessingRef ?? null,
      };
      for (const spectrumNode of childrenNamed(spectrumList, 'spectrum')) {
        if (spectrumNode.attributes.id) {
          spectrumNodes.set(spectrumNode.attributes.id, spectrumNode);
        }
        document.spectra.push(
          parseSpectrum(spectrumNode, paramGroups, diagnostics, defaults),
        );
      }
      const declared = toInteger(spectrumList.attributes.count);
      if (declared !== null && declared !== document.spectra.length) {
        diagnostics.push({
          severity: 'warning',
          code: 'spectrum-count-mismatch',
          message: `spectrumList count is ${declared} but ${document.spectra.length} spectrum element(s) were found.`,
        });
      }
    }

    const chromatogramList = firstChildNamed(runNode, 'chromatogramList');
    if (chromatogramList) {
      const defaults = {
        defaultDataProcessingRef:
          chromatogramList.attributes.defaultDataProcessingRef ?? null,
      };
      for (const chromatogramNode of childrenNamed(chromatogramList, 'chromatogram')) {
        if (chromatogramNode.attributes.id) {
          chromatogramNodes.set(chromatogramNode.attributes.id, chromatogramNode);
        }
        document.chromatograms.push(
          parseChromatogram(chromatogramNode, paramGroups, diagnostics, defaults),
        );
      }
      const declared = toInteger(chromatogramList.attributes.count);
      if (declared !== null && declared !== document.chromatograms.length) {
        diagnostics.push({
          severity: 'warning',
          code: 'chromatogram-count-mismatch',
          message: `chromatogramList count is ${declared} but ${document.chromatograms.length} chromatogram element(s) were found.`,
        });
      }
    }
  }

  if (indexed) {
    document.index = parseIndex(
      root,
      decoded,
      { spectrum: spectrumNodes, chromatogram: chromatogramNodes },
      diagnostics,
      options.validateIndex !== false,
    );
  }
  validateReferences(document, diagnostics);
  return document;
}
