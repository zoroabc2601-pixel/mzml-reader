/**
 * Convenience helpers over the objects returned by `parseMzML`.
 * All of them tolerate missing arrays (returning empty results or null)
 * instead of throwing, matching the parser's diagnostics-not-crashes rule.
 */

function asSpectra(input) {
  if (Array.isArray(input)) return input;
  if (input && Array.isArray(input.spectra)) return input.spectra;
  throw new TypeError('Expected a parsed mzML document or an array of spectra');
}

/**
 * Zip a spectrum's m/z and intensity arrays into peak objects.
 * Uses the shorter of the two arrays when their lengths differ (the parser
 * already reported that as a diagnostic).
 *
 * @param {object} spectrum
 * @param {{ minIntensity?: number, sortByMz?: boolean }} [options]
 * @returns {Array<{ mz: number, intensity: number }>}
 */
export function peaks(spectrum, options = {}) {
  const mz = spectrum?.mzArray;
  const intensity = spectrum?.intensityArray;
  if (!mz || !intensity) return [];
  const count = Math.min(mz.length, intensity.length);
  const minIntensity = options.minIntensity ?? null;
  const out = [];
  for (let i = 0; i < count; i++) {
    if (minIntensity !== null && intensity[i] < minIntensity) continue;
    out.push({ mz: mz[i], intensity: intensity[i] });
  }
  if (options.sortByMz) out.sort((a, b) => a.mz - b.mz);
  return out;
}

/**
 * The most intense peak of a spectrum: `{ mz, intensity, index }`.
 * Computed from the arrays when present; falls back to the base-peak
 * cvParams (`index: -1`) when the arrays are missing or empty.
 * Returns null when neither source has data.
 */
export function basePeak(spectrum) {
  const mz = spectrum?.mzArray;
  const intensity = spectrum?.intensityArray;
  if (mz && intensity) {
    const count = Math.min(mz.length, intensity.length);
    if (count > 0) {
      let best = 0;
      for (let i = 1; i < count; i++) {
        if (intensity[i] > intensity[best]) best = i;
      }
      return { mz: mz[best], intensity: intensity[best], index: best };
    }
  }
  if (spectrum?.basePeakMz !== null && spectrum?.basePeakMz !== undefined) {
    return {
      mz: spectrum.basePeakMz,
      intensity: spectrum.basePeakIntensity ?? null,
      index: -1,
    };
  }
  return null;
}

/**
 * Total ion current of a spectrum: the `total ion current` cvParam when the
 * file provides one, otherwise the sum of the intensity array.
 * Returns null when neither is available.
 */
export function totalIonCurrent(spectrum) {
  if (spectrum?.totalIonCurrent !== null && spectrum?.totalIonCurrent !== undefined) {
    return spectrum.totalIonCurrent;
  }
  const intensity = spectrum?.intensityArray;
  if (!intensity) return null;
  let sum = 0;
  for (let i = 0; i < intensity.length; i++) sum += intensity[i];
  return sum;
}

/**
 * Filter spectra by ms level and, optionally, scan time / polarity / type.
 *
 * @param {object|object[]} input parsed document or array of spectra
 * @param {number|{ msLevel?: number, minScanTime?: number,
 *   maxScanTime?: number, polarity?: string, centroid?: boolean }} criteria
 *   A bare number is shorthand for `{ msLevel: number }`. Scan times are in
 *   seconds, matching `spectrum.scanStartTime`.
 * @returns {object[]} matching spectra, in document order
 */
export function filterSpectra(input, criteria = {}) {
  const spectra = asSpectra(input);
  const filter = typeof criteria === 'number' ? { msLevel: criteria } : criteria;
  return spectra.filter((spectrum) => {
    if (filter.msLevel !== undefined && spectrum.msLevel !== filter.msLevel) return false;
    if (
      filter.minScanTime !== undefined &&
      (spectrum.scanStartTime === null || spectrum.scanStartTime < filter.minScanTime)
    ) {
      return false;
    }
    if (
      filter.maxScanTime !== undefined &&
      (spectrum.scanStartTime === null || spectrum.scanStartTime > filter.maxScanTime)
    ) {
      return false;
    }
    if (filter.polarity !== undefined && spectrum.polarity !== filter.polarity) return false;
    if (filter.centroid !== undefined && spectrum.centroid !== filter.centroid) return false;
    return true;
  });
}

/** First spectrum with the given id, or null. */
export function getSpectrumById(document, id) {
  return asSpectra(document).find((spectrum) => spectrum.id === id) ?? null;
}

/** First chromatogram with the given id, or null. */
export function getChromatogramById(document, id) {
  const chromatograms = Array.isArray(document)
    ? document
    : (document?.chromatograms ?? []);
  return chromatograms.find((chromatogram) => chromatogram.id === id) ?? null;
}

/**
 * Zip a chromatogram into `{ time, intensity }` points, with `time` in
 * seconds (converted from the stored unit, usually minutes).
 */
export function chromatogramPoints(chromatogram) {
  const time = chromatogram?.timeArraySeconds ?? chromatogram?.timeArray;
  const intensity = chromatogram?.intensityArray;
  if (!time || !intensity) return [];
  const count = Math.min(time.length, intensity.length);
  const out = [];
  for (let i = 0; i < count; i++) out.push({ time: time[i], intensity: intensity[i] });
  return out;
}

/**
 * The instrument configuration that produced a spectrum (accepts a
 * spectrum object or a spectrum id). Uses the spectrum's resolved
 * `instrumentConfigurationRef` — the scan's own ref, or the run
 * default when the scan omits it, as real converters do for
 * default-analyzer scans. Returns null when the document has no
 * matching configuration.
 */
export function resolveInstrumentConfiguration(document, spectrum) {
  const spectra = asSpectra(document);
  const target =
    typeof spectrum === 'string'
      ? spectra.find((entry) => entry.id === spectrum)
      : spectrum;
  const ref = target?.instrumentConfigurationRef;
  if (!ref || !Array.isArray(document?.instrumentConfigurations)) return null;
  return (
    document.instrumentConfigurations.find((entry) => entry.id === ref) ?? null
  );
}
