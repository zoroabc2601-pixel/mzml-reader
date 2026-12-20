/**
 * mzml-reader — zero-dependency parser for mzML 1.1 (HUPO-PSI mass
 * spectrometry XML, including the indexedmzML wrapper).
 */

export interface CvParam {
  accession: string | null;
  name: string | null;
  /** Raw attribute value; numeric params are also exposed parsed on the
   *  containing object (e.g. `spectrum.msLevel`). */
  value: string;
  unitAccession: string | null;
  unitName: string | null;
  cvRef?: string;
  unitCvRef?: string;
  /** userParam xsd type, e.g. "xsd:float" (Thermo trailer extras). */
  type?: string;
}

export interface ParamSet {
  cvParams: CvParam[];
  userParams: CvParam[];
}

export type BinaryArrayKind =
  | 'mz'
  | 'intensity'
  | 'charge'
  | 'time'
  | 'wavelength'
  | 'flow-rate'
  | 'pressure'
  | 'temperature'
  | 'non-standard'
  | 'other';

export type BinaryPrecision = 'float32' | 'float64' | 'int32' | 'int64';

export type BinaryCompression =
  | 'none'
  | 'zlib'
  | 'msnumpress-linear'
  | 'msnumpress-pic'
  | 'msnumpress-slof'
  | 'msnumpress';

export type BinaryData = Float32Array | Float64Array | Int32Array | BigInt64Array;

export interface BinaryDataArray {
  kind: BinaryArrayKind;
  /** Name of the array-kind cvParam, e.g. "m/z array". */
  name: string | null;
  accession: string | null;
  /** Null when an unknown compression term was found (see diagnostics). */
  compression: BinaryCompression | null;
  /** Null when no recognised precision term was found (see diagnostics). */
  precision: BinaryPrecision | null;
  unitName: string | null;
  unitAccession: string | null;
  encodedLength: number | null;
  dataProcessingRef: string | null;
  /** Decoded little-endian data in its native precision, or null when the
   *  payload could not be decoded (see diagnostics). */
  data: BinaryData | null;
  cvParams: CvParam[];
  userParams: CvParam[];
}

export interface ScanWindow {
  lower: number | null;
  upper: number | null;
}

export interface IsolationWindow {
  targetMz: number | null;
  lowerOffset: number | null;
  upperOffset: number | null;
  /** targetMz - lowerOffset, when both are known. */
  lowerMz: number | null;
  /** targetMz + upperOffset, when both are known. */
  upperMz: number | null;
  cvParams: CvParam[];
}

export interface SelectedIon {
  mz: number | null;
  charge: number | null;
  intensity: number | null;
  cvParams: CvParam[];
  userParams: CvParam[];
}

export interface Activation {
  methods: Array<{ accession: string | null; name: string | null }>;
  collisionEnergy: number | null;
  collisionEnergyUnit: string | null;
  cvParams: CvParam[];
}

export interface Precursor {
  spectrumRef: string | null;
  isolationWindow: IsolationWindow | null;
  selectedIons: SelectedIon[];
  activation: Activation | null;
  cvParams: CvParam[];
  userParams: CvParam[];
}

export interface Scan {
  /** The scan's own instrumentConfigurationRef, or null when the file
   *  relies on the run default (see Spectrum.instrumentConfigurationRef). */
  instrumentConfigurationRef: string | null;
  scanStartTime: number | null;
  scanStartTimeUnit: string | null;
  /** e.g. "FTMS + p ESI Full ms [200.00-2000.00]" (MS:1000512). */
  filterString: string | null;
  presetScanConfiguration: number | null;
  ionInjectionTime: number | null;
  ionInjectionTimeUnit: string | null;
  ionInjectionTimeMs: number | null;
  scanWindows: ScanWindow[];
  /** Every <scan> in the scanList; the fields above mirror scans[0]. */
  scans: Scan[];
  /** scanList combination term, e.g. "no combination". */
  scanCombination: string | null;
  /** Resolved analyzer config: scan ref, else the run default. */
  instrumentConfigurationRef: string | null;
  /** Resolved data-processing ref: spectrum attr, else list default. */
  dataProcessingRef: string | null;
  cvParams: CvParam[];
  userParams: CvParam[];
}

export interface Spectrum {
  id: string | null;
  index: number | null;
  defaultArrayLength: number | null;
  msLevel: number | null;
  /** true = centroid, false = profile, null = not stated. */
  centroid: boolean | null;
  spectrumType: 'centroid' | 'profile' | null;
  polarity: 'positive' | 'negative' | null;
  /** Scan start time converted to seconds. */
  scanStartTime: number | null;
  /** Unit as stored in the file, e.g. "minute". */
  scanStartTimeUnit: string | null;
  scanWindows: ScanWindow[];
  basePeakMz: number | null;
  basePeakIntensity: number | null;
  /** The total-ion-current cvParam value, when present. Use the
   *  `totalIonCurrent()` helper to fall back to summing intensities. */
  totalIonCurrent: number | null;
  lowestObservedMz: number | null;
  highestObservedMz: number | null;
  precursors: Precursor[];
  /** m/z array widened to Float64Array, or null. */
  mzArray: Float64Array | null;
  /** Intensity array widened to Float64Array, or null. */
  intensityArray: Float64Array | null;
  /** Charge array in its stored precision (Int32Array / BigInt64Array). */
  chargeArray: BinaryData | null;
  binaryDataArrays: BinaryDataArray[];
  cvParams: CvParam[];
  userParams: CvParam[];
}

export interface Chromatogram {
  id: string | null;
  index: number | null;
  defaultArrayLength: number | null;
  dataProcessingRef: string | null;
  /** e.g. "total-ion-current", "base-peak", "selected-ion-current". */
  type: string | null;
  typeName: string | null;
  /** Time array as stored in the file. */
  timeArray: Float64Array | null;
  timeUnit: string | null;
  /** Time array converted to seconds. */
  timeArraySeconds: Float64Array | null;
  intensityArray: Float64Array | null;
  precursorIsolationWindow: {
    targetMz: number | null;
    lowerOffset: number | null;
    upperOffset: number | null;
    cvParams: CvParam[];
  } | null;
  productIsolationWindow: {
    targetMz: number | null;
    lowerOffset: number | null;
    upperOffset: number | null;
    cvParams: CvParam[];
  } | null;
  binaryDataArrays: BinaryDataArray[];
  cvParams: CvParam[];
  userParams: CvParam[];
}

export interface Diagnostic {
  severity: 'warning';
  code: string;
  message: string;
  spectrumId?: string | null;
  chromatogramId?: string | null;
}

export interface Cv {
  id: string | null;
  fullName: string | null;
  version: string | null;
  uri: string | null;
}

export interface SourceFile {
  id: string | null;
  name: string | null;
  location: string | null;
  /** SHA-1 of the original vendor file (MS:1000569), when stated. */
  sha1: string | null;
  cvParams: CvParam[];
  userParams: CvParam[];
}

export interface FileDescription {
  fileContent: ParamSet;
  sourceFiles: SourceFile[];
  contacts: ParamSet[];
}

export interface ReferenceableParamGroup extends ParamSet {
  id: string | null;
}

export interface Sample extends ParamSet {
  id: string | null;
  name: string | null;
}

export interface Software {
  id: string | null;
  version: string | null;
  /** First cvParam name, e.g. "ProteoWizard software". */
  name: string | null;
  cvParams: CvParam[];
  userParams: CvParam[];
}

export interface InstrumentComponent extends ParamSet {
  /** 'source' | 'analyzer' | 'detector' (or a vendor element name). */
  type: string;
  order: number | null;
}

export interface InstrumentConfiguration {
  id: string | null;
  /** e.g. "LTQ FT" — first resolved cvParam that is not the serial. */
  model: string | null;
  serialNumber: string | null;
  components: InstrumentComponent[];
  softwareRef: string | null;
  cvParams: CvParam[];
  userParams: CvParam[];
}

export interface ProcessingMethod extends ParamSet {
  order: number | null;
  softwareRef: string | null;
}

export interface DataProcessing {
  id: string | null;
  processingMethods: ProcessingMethod[];
}

export interface Run {
  id: string | null;
  startTimeStamp: string | null;
  defaultInstrumentConfigurationRef: string | null;
  defaultSourceFileRef: string | null;
  sampleRef: string | null;
  cvParams: CvParam[];
  userParams: CvParam[];
}

export interface IndexOffset {
  idRef: string | null;
  /** Declared byte offset of the element in the original document. */
  offset: number | null;
  spotId?: string;
}

export interface MzMLIndex {
  indexes: Array<{ name: string | null; offsets: IndexOffset[] }>;
  spectra: IndexOffset[];
  chromatograms: IndexOffset[];
  indexListOffset: number | null;
  fileChecksum: string | null;
}

export interface MzMLDocument {
  version: string | null;
  id: string | null;
  /** True when the document used the indexedmzML wrapper. */
  indexed: boolean;
  cvs: Cv[];
  fileDescription: FileDescription;
  referenceableParamGroups: ReferenceableParamGroup[];
  samples: Sample[];
  software: Software[];
  instrumentConfigurations: InstrumentConfiguration[];
  dataProcessing: DataProcessing[];
  run: Run;
  spectra: Spectrum[];
  chromatograms: Chromatogram[];
  /** indexedmzML trailer, or null for plain mzML. Validated against
   *  the document bytes unless `validateIndex: false` was passed. */
  index: MzMLIndex | null;
  /** Semantic problems found while parsing; empty for a clean file. */
  diagnostics: Diagnostic[];
}

export interface ParseOptions {
  /** Validate indexedmzML offsets/checksum (default true). */
  validateIndex?: boolean;
}

/**
 * Error thrown for malformed XML, a DOCTYPE with entities or an external
 * DTD (XXE guard), or a root element that is not mzML/indexedmzML.
 * Semantic problems do not throw; see `MzMLDocument.diagnostics`.
 */
export class MzMLParseError extends Error {
  position: number | null;
  line: number | null;
  column: number | null;
  constructor(
    message: string,
    location?: { position?: number; line?: number; column?: number },
  );
}

/**
 * Parse an mzML 1.1 document (plain or indexedmzML-wrapped). Byte
 * input is decoded per the XML declaration (UTF-8 / ISO-8859-1).
 */
export function parseMzML(
  input: string | Buffer | Uint8Array,
  options?: ParseOptions,
): MzMLDocument;

export interface Peak {
  mz: number;
  intensity: number;
}

/** Zip a spectrum's m/z and intensity arrays into peak objects. */
export function peaks(
  spectrum: Spectrum,
  options?: { minIntensity?: number; sortByMz?: boolean },
): Peak[];

/**
 * Most intense peak: computed from the arrays, falling back to the
 * base-peak cvParams (`index: -1`), or null when neither has data.
 */
export function basePeak(
  spectrum: Spectrum,
): { mz: number; intensity: number | null; index: number } | null;

/**
 * Total ion current: the cvParam value when present, otherwise the sum of
 * the intensity array, otherwise null.
 */
export function totalIonCurrent(spectrum: Spectrum): number | null;

export interface SpectrumFilter {
  msLevel?: number;
  /** Seconds, matching `spectrum.scanStartTime`. */
  minScanTime?: number;
  maxScanTime?: number;
  polarity?: 'positive' | 'negative';
  centroid?: boolean;
}

/** Filter spectra; a bare number is shorthand for `{ msLevel: number }`. */
export function filterSpectra(
  input: MzMLDocument | Spectrum[],
  criteria?: number | SpectrumFilter,
): Spectrum[];

export function getSpectrumById(document: MzMLDocument, id: string): Spectrum | null;

export function getChromatogramById(
  document: MzMLDocument,
  id: string,
): Chromatogram | null;

/** Zip a chromatogram into points with time in seconds. */
export function chromatogramPoints(
  chromatogram: Chromatogram,
): Array<{ time: number; intensity: number }>;

/**
 * The instrument configuration that produced a spectrum (object or id),
 * via its resolved instrumentConfigurationRef; null when unmatched.
 */
export function resolveInstrumentConfiguration(
  document: MzMLDocument,
  spectrum: Spectrum | string,
): InstrumentConfiguration | null;
