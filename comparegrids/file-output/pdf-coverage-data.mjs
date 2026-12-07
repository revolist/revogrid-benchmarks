export function ownValue(value, key) {
  return value && Object.getOwnPropertyDescriptor(value, key)?.value;
}

function plainData(value, array = false) {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  if (
    array
      ? prototype !== Array.prototype
      : prototype !== Object.prototype && prototype !== null
  ) {
    return false;
  }
  return Reflect.ownKeys(value).every(
    (key) => 'value' in Object.getOwnPropertyDescriptor(value, key),
  );
}

function belongsToTable(value, table) {
  const seen = new Set();
  for (let depth = 0; value && depth < 64; depth++) {
    if (value === table) {
      return true;
    }
    if (typeof value !== 'object' || seen.has(value)) {
      return false;
    }
    seen.add(value);
    value = ownValue(value, 'parent');
  }
  return false;
}

function uint16(value) {
  return Number.isInteger(value) && value >= 0 && value <= 65535;
}

function validArray(value, count) {
  if (
    !Array.isArray(value) ||
    !plainData(value, true) ||
    !uint16(count) ||
    value.length !== count
  ) {
    return false;
  }
  const keys = Reflect.ownKeys(value);
  if (keys.length !== count + 1 || keys[count] !== 'length') {
    return false;
  }
  for (let index = 0; index < count; index++) {
    if (keys[index] !== String(index)) {
      return false;
    }
  }
  return true;
}

function coverageFields(coverage) {
  const version = ownValue(coverage, 'version');
  if (version === 1) {
    const values = ownValue(coverage, 'glyphs');
    return validArray(values, ownValue(coverage, 'glyphCount')) &&
      validElements(values, uint16)
      ? { values, records: [] }
      : undefined;
  }
  if (version === 2) {
    const values = ownValue(coverage, 'rangeRecords');
    if (
      validArray(values, ownValue(coverage, 'rangeCount')) &&
      validElements(values, validRange)
    ) {
      return { values, records: values };
    }
  }
}

function validElements(values, validate) {
  for (let index = 0; index < values.length; index++) {
    if (!validate(values[index])) {
      return false;
    }
  }
  return true;
}

function validRange(range) {
  return (
    plainData(range) &&
    ['start', 'end', 'startCoverageIndex'].every((key) =>
      uint16(ownValue(range, key)),
    ) &&
    ownValue(range, 'start') <= ownValue(range, 'end')
  );
}

/** Closed owned-font contract: only this eager metadata becomes read-only. */
export function freezeOwnedCoverage(coverage, table) {
  if (!plainData(coverage) || !belongsToTable(coverage, table)) {
    return false;
  }
  const fields = coverageFields(coverage);
  if (!fields) {
    return false;
  }
  for (const record of fields.records) {
    Object.freeze(record);
  }
  Object.freeze(fields.values);
  Object.freeze(coverage);
  return true;
}
