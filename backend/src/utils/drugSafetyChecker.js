const drugDatabase = require('../data/drugIngredients.json');
const safetyMatrix = require('../data/drugSafetyMatrix.json');

/**
 * Normalize Vietnamese / clinical text for deterministic whole-phrase lookup.
 * Converts β/Β -> beta, đ/Đ -> d, strips combining diacritics, lowercases,
 * and collapses non-alphanumeric separators to single spaces.
 *
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeClinicalText(raw) {
  if (raw == null) return '';
  return String(raw)
    .replaceAll('β', 'beta ')
    .replaceAll('Β', 'beta ')
    .replaceAll('đ', 'd')
    .replaceAll('Đ', 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Separate trailing dosage units attached directly to digits/letters (e.g. "Amoxicillin500mg" -> "amoxicillin 500 mg").
 *
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeMedicineLookupText(raw) {
  const base = normalizeClinicalText(raw);
  if (!base) return '';
  return base
    .replace(/([a-z])([0-9]+(?:mg|mcg|g|ml|iu|ui)\b)/g, '$1 $2')
    .replace(/([0-9]+)(mg|mcg|g|ml|iu|ui)\b/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Whole-phrase boundary check using space padding (avoids dynamic RegExp and partial substring hits).
 *
 * @param {string} normalizedText
 * @param {string} normalizedPhrase
 * @returns {boolean}
 */
function hasWholePhrase(normalizedText, normalizedPhrase) {
  if (!normalizedText || !normalizedPhrase) return false;
  return ` ${normalizedText} `.includes(` ${normalizedPhrase} `);
}

// Precompute catalog lookup records sorted by longest phrase first
const CATALOG_PHRASES = [];
for (const entry of drugDatabase) {
  const exactPhrases = new Set();
  const candidates = [
    entry.name,
    entry.activeIngredient,
    ...(Array.isArray(entry.activeIngredients) ? entry.activeIngredients : []),
    ...(Array.isArray(entry.brandNames) ? entry.brandNames : []),
  ];
  for (const candidate of candidates) {
    const norm = normalizeClinicalText(candidate);
    if (norm && norm.length >= 2) {
      exactPhrases.add(norm);
    }
  }
  for (const phrase of exactPhrases) {
    CATALOG_PHRASES.push({
      phrase,
      entry,
      isPrimaryName: phrase === normalizeClinicalText(entry.name),
      length: phrase.length,
    });
  }
}
CATALOG_PHRASES.sort((a, b) => {
  if (b.length !== a.length) return b.length - a.length;
  return Number(b.isPrimaryName) - Number(a.isPrimaryName);
});

const NORMALIZED_ALIASES = Object.entries(safetyMatrix.allergyAliases || {}).map(([key, groups]) => ({
  phrase: normalizeClinicalText(key),
  groups: Array.isArray(groups) ? groups : [],
})).sort((a, b) => b.phrase.length - a.phrase.length);

const GROUP_NAME_MAP = new Map();
for (const entry of drugDatabase) {
  if (entry.allergyGroup) {
    GROUP_NAME_MAP.set(normalizeClinicalText(entry.allergyGroup), entry.allergyGroup);
  }
  if (entry.drugClass) {
    GROUP_NAME_MAP.set(normalizeClinicalText(entry.drugClass), entry.allergyGroup || entry.drugClass);
  }
}

/**
 * Resolve a medicine item or free-text name to a formulary drug entry.
 * Prefers exact normalized matches, then longest whole-phrase matches.
 *
 * @param {string | { medicineName?: string, activeIngredient?: string | null }} medicineOrName
 * @returns {object | null}
 */
function resolveDrugEntry(medicineOrName) {
  const candidates =
    typeof medicineOrName === 'string'
      ? [medicineOrName]
      : [medicineOrName?.medicineName, medicineOrName?.activeIngredient];

  for (const raw of candidates) {
    const norm = normalizeMedicineLookupText(raw);
    if (!norm) continue;

    // 1. Exact primary name / ingredient / brand match
    for (const item of CATALOG_PHRASES) {
      if (item.phrase === norm) {
        return item.entry;
      }
    }

    // 2. Whole-phrase containment (longest phrase wins, e.g. "Zinnat 250mg" -> Cefuroxime)
    for (const item of CATALOG_PHRASES) {
      if (hasWholePhrase(norm, item.phrase)) {
        return item.entry;
      }
    }
  }

  return null;
}

/**
 * Resolve all drug entries referenced inside a free-text currentMedications string/array.
 *
 * @param {string | string[] | null | undefined} currentMedications
 * @returns {Array<{ sourceText: string, entry: object }>}
 */
function extractDrugsFromCurrentMedications(currentMedications) {
  if (!currentMedications) return [];
  const rawList = Array.isArray(currentMedications) ? currentMedications : [currentMedications];
  const seenKeys = new Set();
  const resolved = [];

  for (const rawText of rawList) {
    const norm = normalizeMedicineLookupText(rawText);
    if (!norm) continue;
    for (const item of CATALOG_PHRASES) {
      if (hasWholePhrase(norm, item.phrase)) {
        const dedupeKey = `${item.entry.atcCode || ''}:${item.entry.name}`;
        if (!seenKeys.has(dedupeKey)) {
          seenKeys.add(dedupeKey);
          resolved.push({ sourceText: String(rawText).trim(), entry: item.entry });
        }
      }
    }
  }

  return resolved;
}

/**
 * Resolve patient allergy strings to canonical allergy groups and matched drugs.
 * Handles direct drug names (e.g., "Aspirin" -> NSAID group), brand names, and class aliases (e.g., "β-lactam").
 *
 * @param {string[]} patientAllergies
 * @returns {Array<{ raw: string, normalized: string, groups: Set<string>, directDrugNames: Set<string> }>}
 */
function resolvePatientAllergies(patientAllergies = []) {
  if (!Array.isArray(patientAllergies)) return [];
  const results = [];
  const seen = new Set();

  for (const rawValue of patientAllergies) {
    const raw = String(rawValue ?? '').trim();
    const norm = normalizeMedicineLookupText(raw);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);

    const groups = new Set();
    const directDrugNames = new Set();

    // Alias lookup (e.g. "beta-lactam", "nsaid", "sulfa", "acetaminophen")
    for (const alias of NORMALIZED_ALIASES) {
      if (hasWholePhrase(norm, alias.phrase)) {
        for (const group of alias.groups) {
          groups.add(group);
        }
      }
    }

    // Direct allergyGroup / drugClass name match
    for (const [normGroup, canonicalGroup] of GROUP_NAME_MAP.entries()) {
      if (hasWholePhrase(norm, normGroup)) {
        groups.add(canonicalGroup);
      }
    }

    // Drug catalog match (e.g. "Aspirin" -> allergyGroup: "NSAID")
    const matchedDrug = resolveDrugEntry(raw);
    if (matchedDrug) {
      if (matchedDrug.allergyGroup) {
        groups.add(matchedDrug.allergyGroup);
      }
      directDrugNames.add(normalizeClinicalText(matchedDrug.name));
      for (const ing of matchedDrug.activeIngredients || [matchedDrug.activeIngredient]) {
        const normIng = normalizeClinicalText(ing);
        if (normIng) directDrugNames.add(normIng);
      }
    }

    results.push({ raw, normalized: norm, groups, directDrugNames });
  }

  return results;
}

/**
 * Deterministic allergy + allergyGroup + β-lactam cross-reactivity check.
 *
 * @param {Array<{ medicineName: string, activeIngredient?: string | null }>} medicines
 * @param {string[]} patientAllergies
 * @returns {Array<object>}
 */
function checkAllergiesForMedicines(medicines = [], patientAllergies = []) {
  if (!Array.isArray(medicines) || medicines.length === 0) return [];
  const resolvedAllergies = resolvePatientAllergies(patientAllergies);
  if (resolvedAllergies.length === 0) return [];

  const warnings = [];
  const crossMatrix = Array.isArray(safetyMatrix.crossReactivityMatrix)
    ? safetyMatrix.crossReactivityMatrix
    : [];

  for (const item of medicines) {
    const medicineName = String(item?.medicineName ?? '').trim();
    if (!medicineName) continue;

    const normMed = normalizeMedicineLookupText(medicineName);
    const entry = resolveDrugEntry(item);
    let matchedWarning = null;

    for (const allergy of resolvedAllergies) {
      if (entry) {
        const medGroup = entry.allergyGroup;
        const medActiveNorms = (entry.activeIngredients || [entry.activeIngredient])
          .map((ing) => normalizeClinicalText(ing))
          .filter(Boolean);

        // 1. Direct active ingredient / drug name match
        const isDirect =
          allergy.directDrugNames.has(normalizeClinicalText(entry.name)) ||
          medActiveNorms.some((ing) => allergy.directDrugNames.has(ing));

        if (isDirect) {
          matchedWarning = {
            code: 'ALLERGY_DIRECT',
            severity: 'HIGH',
            matchType: 'DIRECT',
            medicineName,
            atcCode: entry.atcCode || null,
            matchedAllergy: allergy.raw,
            allergyGroup: medGroup || allergy.raw,
            sourceAllergyGroup: medGroup || null,
            message: `Thuốc '${medicineName}' (${entry.activeIngredient}) trùng trực tiếp với tiền sử dị ứng '${allergy.raw}' của bệnh nhân (nhóm ${medGroup || 'hoạt chất'}).`,
          };
          break;
        }

        // 2. Same allergyGroup match (e.g. Aspirin allergy + Ibuprofen prescribed -> NSAID)
        if (medGroup && allergy.groups.has(medGroup)) {
          matchedWarning = {
            code: 'ALLERGY_GROUP',
            severity: 'HIGH',
            matchType: 'GROUP_CLASS',
            medicineName,
            atcCode: entry.atcCode || null,
            matchedAllergy: allergy.raw,
            allergyGroup: medGroup,
            sourceAllergyGroup: medGroup,
            message: `Thuốc '${medicineName}' thuộc cùng nhóm dị ứng '${medGroup}' với tiền sử dị ứng '${allergy.raw}' của bệnh nhân.`,
          };
          break;
        }

        // 3. Cross-reactivity matrix match (e.g. Penicillin <-> Cephalosporin / Carbapenem)
        if (medGroup) {
          for (const sourceGroup of allergy.groups) {
            const crossRule = crossMatrix.find(
              (rule) => rule.sourceGroup === sourceGroup && rule.targetGroup === medGroup,
            );
            if (crossRule) {
              const genNote = entry.betaLactamGeneration
                ? ` (thế hệ ${entry.betaLactamGeneration})`
                : '';
              matchedWarning = {
                code: 'ALLERGY_CROSS_REACTIVITY',
                severity: crossRule.severity || 'MODERATE',
                matchType: 'CROSS_REACTIVITY',
                medicineName,
                atcCode: entry.atcCode || null,
                matchedAllergy: allergy.raw,
                allergyGroup: medGroup,
                sourceAllergyGroup: sourceGroup,
                message: `Cảnh báo dị ứng chéo: '${medicineName}'${genNote} thuộc nhóm '${medGroup}' có nguy cơ phản ứng chéo với tiền sử dị ứng '${allergy.raw}' (nhóm ${sourceGroup}). ${crossRule.clinicalNote}`,
              };
              break;
            }
          }
          if (matchedWarning) break;
        }
      } else {
        // Unlisted medicine fallback: whole-phrase match only (never partial substring!)
        if (hasWholePhrase(normMed, allergy.normalized) || hasWholePhrase(allergy.normalized, normMed)) {
          matchedWarning = {
            code: 'ALLERGY_DIRECT_UNLISTED',
            severity: 'HIGH',
            matchType: 'DIRECT_UNLISTED',
            medicineName,
            atcCode: null,
            matchedAllergy: allergy.raw,
            allergyGroup: allergy.raw,
            sourceAllergyGroup: null,
            message: `Thuốc '${medicineName}' (chưa có trong danh mục dược thư) trùng tên với tiền sử dị ứng '${allergy.raw}' của bệnh nhân.`,
          };
          break;
        }
      }
    }

    if (matchedWarning) {
      warnings.push(matchedWarning);
    }
  }

  return warnings;
}

/**
 * Deterministic drug-drug interaction (DDI) and duplicate active ingredient check.
 * Checks pairs among prescribed medicines and against patient currentMedications.
 *
 * @param {Array<{ medicineName: string, entry: object | null }>} resolvedMedicines
 * @param {string | string[] | null | undefined} currentMedications
 * @returns {Array<object>}
 */
function checkDrugInteractions(resolvedMedicines = [], currentMedications = null) {
  const warnings = [];
  const seenKeys = new Set();
  const rules = Array.isArray(safetyMatrix.drugInteractions) ? safetyMatrix.drugInteractions : [];
  const currentEntries = extractDrugsFromCurrentMedications(currentMedications);

  const checkPair = (medA, medB, isCurrentMedication = false) => {
    const entryA = medA.entry;
    const entryB = medB.entry;
    if (!entryA || !entryB) return;

    const sameDrug = entryA.name === entryB.name && !isCurrentMedication;
    if (sameDrug) return;

    // Duplicate active ingredient detection (e.g. Panadol + Efferalgan -> Paracetamol)
    const ingA = (entryA.activeIngredients || [entryA.activeIngredient])
      .map((v) => normalizeClinicalText(v))
      .filter(Boolean);
    const ingB = (entryB.activeIngredients || [entryB.activeIngredient])
      .map((v) => normalizeClinicalText(v))
      .filter(Boolean);
    const sharedIngredients = ingA.filter((ing) => ingB.includes(ing));
    if (sharedIngredients.length > 0 && !(isCurrentMedication && entryA.name === entryB.name)) {
      const pairLabel = [medA.medicineName, medB.medicineName].sort().join('||');
      const dupKey = `DUP::${pairLabel}`;
      if (!seenKeys.has(dupKey)) {
        seenKeys.add(dupKey);
        const sharedName = (entryA.activeIngredients || [entryA.activeIngredient]).find(
          (v) => normalizeClinicalText(v) === sharedIngredients[0],
        ) || sharedIngredients[0];
        warnings.push({
          code: 'DUPLICATE_ACTIVE_INGREDIENT',
          severity: 'MODERATE',
          title: 'Trùng hoạt chất',
          medicineA: medA.medicineName,
          medicineB: medB.medicineName,
          source: isCurrentMedication ? 'CURRENT_MEDICATION' : 'PRESCRIPTION_PAIR',
          activeIngredient: sharedName,
          message: isCurrentMedication
            ? `Trùng hoạt chất '${sharedName}': '${medA.medicineName}' trùng với thuốc bệnh nhân đang dùng '${medB.medicineName}'. Nguy cơ quá liều.`
            : `Trùng hoạt chất '${sharedName}' giữa '${medA.medicineName}' và '${medB.medicineName}'. Nguy cơ quá liều.`,
        });
      }
    }

    const tagsA = new Set(entryA.interactionTags || []);
    const tagsB = new Set(entryB.interactionTags || []);

    for (const rule of rules) {
      const forwardMatch =
        rule.tagsA.some((t) => tagsA.has(t)) && rule.tagsB.some((t) => tagsB.has(t));
      const reverseMatch =
        rule.tagsA.some((t) => tagsB.has(t)) && rule.tagsB.some((t) => tagsA.has(t));
      if (!forwardMatch && !reverseMatch) continue;

      const pairLabel = [medA.medicineName, medB.medicineName].sort().join('||');
      const dedupeKey = `${rule.id}::${pairLabel}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      warnings.push({
        code: rule.id,
        severity: rule.severity,
        title: rule.title,
        medicineA: medA.medicineName,
        medicineB: medB.medicineName,
        source: isCurrentMedication ? 'CURRENT_MEDICATION' : 'PRESCRIPTION_PAIR',
        message: isCurrentMedication
          ? `Tương tác thuốc (${rule.severity}) giữa '${medA.medicineName}' và thuốc đang dùng '${medB.medicineName}': ${rule.message}`
          : `Tương tác thuốc (${rule.severity}) giữa '${medA.medicineName}' và '${medB.medicineName}': ${rule.message}`,
      });
    }
  };

  for (let i = 0; i < resolvedMedicines.length; i += 1) {
    for (let j = i + 1; j < resolvedMedicines.length; j += 1) {
      checkPair(resolvedMedicines[i], resolvedMedicines[j], false);
    }
    for (const current of currentEntries) {
      checkPair(
        resolvedMedicines[i],
        { medicineName: `${current.entry.name} (đang dùng)`, entry: current.entry },
        true,
      );
    }
  }

  return warnings;
}

/**
 * Check prescribed medicines against documented medicalHistory conditions.
 *
 * @param {Array<{ medicineName: string, entry: object | null }>} resolvedMedicines
 * @param {string[] | string} medicalHistory
 * @returns {Array<object>}
 */
function checkContraindications(resolvedMedicines = [], medicalHistory = []) {
  const historyList = Array.isArray(medicalHistory)
    ? medicalHistory
    : (medicalHistory ? [medicalHistory] : []);
  const normHistory = historyList
    .map((h) => ({ raw: String(h ?? '').trim(), norm: normalizeClinicalText(h) }))
    .filter((h) => h.norm);
  if (normHistory.length === 0) return [];

  const rules = Array.isArray(safetyMatrix.contraindicationRules)
    ? safetyMatrix.contraindicationRules
    : [];
  const warnings = [];
  const seenKeys = new Set();

  for (const med of resolvedMedicines) {
    if (!med.entry) continue;
    const tags = new Set(med.entry.interactionTags || []);

    for (const rule of rules) {
      if (!tags.has(rule.tag)) continue;
      const matchedCondition = normHistory.find((cond) =>
        rule.conditionTerms.some((term) => hasWholePhrase(cond.norm, normalizeClinicalText(term))),
      );
      if (!matchedCondition) continue;

      const dedupeKey = `${rule.id}::${med.medicineName}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      warnings.push({
        code: rule.id,
        severity: rule.severity,
        medicineName: med.medicineName,
        atcCode: med.entry.atcCode || null,
        condition: matchedCondition.raw,
        message: `Chống chỉ định/Thận trọng (${rule.severity}) cho '${med.medicineName}' với tiền sử '${matchedCondition.raw}': ${rule.message}`,
      });
    }
  }

  return warnings;
}

const DOSE_UNITS = new Map([
  ['g', 1000],
  ['mg', 1],
  ['mcg', 0.001],
  ['ug', 0.001],
]);

/**
 * Parse a dose string (mg, mcg, g) into milligrams using linear token scanning.
 *
 * @param {unknown} raw
 * @returns {number | null}
 */
function parseDoseToMg(raw) {
  if (raw == null) return null;
  const cleaned = String(raw)
    .toLowerCase()
    .replaceAll('µg', ' mcg ')
    .replace(/,/g, '.')
    .replace(/[^a-z0-9.]+/g, ' ')
    .trim();
  if (!cleaned) return null;

  const tokens = cleaned.split(' ').filter(Boolean);
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const unit = tokens[i + 1];
    // Case 1: "<number> <unit>" e.g. "500 mg", "1.5 g"
    if (unit && DOSE_UNITS.has(unit)) {
      const value = Number(token);
      if (Number.isFinite(value) && value > 0) {
        return value * DOSE_UNITS.get(unit);
      }
    }
    // Case 2: attached "<number><unit>" e.g. "500mg", "1.5g"
    for (const [suffix, multiplier] of DOSE_UNITS.entries()) {
      if (token.endsWith(suffix) && token.length > suffix.length) {
        const numPart = token.slice(0, token.length - suffix.length);
        const value = Number(numPart);
        if (Number.isFinite(value) && value > 0) {
          return value * multiplier;
        }
      }
    }
  }
  return null;
}

/**
 * Parse an integer within [min, max] if token consists purely of ASCII digits.
 *
 * @param {string | undefined} token
 * @param {number} min
 * @param {number} max
 * @returns {number | null}
 */
function parseBoundedInt(token, min = 1, max = 24) {
  if (!token || !/^\d+$/.test(token)) return null;
  const value = Number(token);
  if (!Number.isInteger(value) || value < min || value > max) return null;
  return value;
}

/**
 * Parse daily intake frequency from frequency/dosage/instructions strings.
 *
 * @param {Array<unknown>} texts
 * @returns {number | null}
 */
function parseDailyFrequency(texts) {
  for (const raw of texts) {
    if (!raw) continue;
    const norm = normalizeClinicalText(raw);
    if (!norm) continue;
    const tokens = norm.split(' ').filter(Boolean);

    // Explicit "N (lan|vien)? (moi)? ngay"
    for (let i = 0; i < tokens.length; i += 1) {
      const count = parseBoundedInt(tokens[i]);
      if (count != null) {
        let j = i + 1;
        if (tokens[j] === 'lan' || tokens[j] === 'vien') j += 1;
        if (tokens[j] === 'moi') j += 1;
        if (tokens[j] === 'ngay') return count;
      }
      // "ngay (uong|dung)? N lan"
      if (tokens[i] === 'ngay') {
        let j = i + 1;
        if (tokens[j] === 'uong' || tokens[j] === 'dung') j += 1;
        const vnCount = parseBoundedInt(tokens[j]);
        if (vnCount != null && tokens[j + 1] === 'lan') return vnCount;
      }
      // "x N" multiplier (e.g. "1000 mg x 5")
      if (tokens[i] === 'x') {
        const xCount = parseBoundedInt(tokens[i + 1]);
        if (xCount != null) return xCount;
      }
      // "moi N gio"
      if (tokens[i] === 'moi' && tokens[i + 2] === 'gio') {
        const hours = parseBoundedInt(tokens[i + 1]);
        if (hours != null) return Math.floor(24 / hours);
      }
    }

    // "qNh" pattern e.g. "q4h", "q6h"
    const qMatch = norm.match(/\bq\s*(\d+)\s*h\b/);
    if (qMatch) {
      const hours = Number(qMatch[1]);
      if (Number.isInteger(hours) && hours >= 1 && hours <= 24) {
        return Math.floor(24 / hours);
      }
    }

    // Standard Latin abbreviations
    if (hasWholePhrase(norm, 'qid')) return 4;
    if (hasWholePhrase(norm, 'tid')) return 3;
    if (hasWholePhrase(norm, 'bid')) return 2;
    if (hasWholePhrase(norm, 'qd') || hasWholePhrase(norm, 'od')) return 1;
  }
  return null;
}

/**
 * Check single and daily maximum adult dose limits for resolved drugs.
 *
 * @param {Array<{ item: object, medicineName: string, entry: object | null }>} resolvedMedicines
 * @returns {Array<object>}
 */
function checkDosageLimits(resolvedMedicines = []) {
  const warnings = [];

  for (const med of resolvedMedicines) {
    const entry = med.entry;
    if (!entry) continue;
    const item = med.item || {};
    const singleDoseMg =
      parseDoseToMg(item.dose) ??
      parseDoseToMg(item.dosage) ??
      parseDoseToMg(item.strength);
    if (singleDoseMg == null) continue;

    if (typeof entry.maxSingleDoseMg === 'number' && singleDoseMg > entry.maxSingleDoseMg) {
      warnings.push({
        code: 'MAX_SINGLE_DOSE_EXCEEDED',
        severity: 'HIGH',
        medicineName: med.medicineName,
        atcCode: entry.atcCode || null,
        singleDoseMg,
        maxSingleDoseMg: entry.maxSingleDoseMg,
        message: `Liều dùng mỗi lần của '${med.medicineName}' (${singleDoseMg} mg) vượt quá liều đơn tối đa thông thường cho người lớn (${entry.maxSingleDoseMg} mg).`,
      });
    }

    const dailyFreq = parseDailyFrequency([item.frequency, item.dosage, item.instructions]);
    if (dailyFreq != null && typeof entry.maxDailyDoseMg === 'number') {
      const estimatedDailyMg = singleDoseMg * dailyFreq;
      if (estimatedDailyMg > entry.maxDailyDoseMg) {
        warnings.push({
          code: 'MAX_DAILY_DOSE_EXCEEDED',
          severity: 'HIGH',
          medicineName: med.medicineName,
          atcCode: entry.atcCode || null,
          estimatedDailyMg,
          dailyFrequency: dailyFreq,
          maxDailyDoseMg: entry.maxDailyDoseMg,
          message: `Tổng liều/ngày ước tính của '${med.medicineName}' (${singleDoseMg} mg × ${dailyFreq} lần = ${estimatedDailyMg} mg/ngày) vượt quá liều tối đa thông thường cho người lớn (${entry.maxDailyDoseMg} mg/ngày).`,
        });
      }
    }
  }

  return warnings;
}

/**
 * Full deterministic offline prescription safety evaluation.
 *
 * @param {Array<object>} medicines
 * @param {{ allergies?: string[], medicalHistory?: string[] | string, currentMedications?: string | string[] | null }} [context={}]
 */
function evaluatePrescriptionSafety(medicines = [], context = {}) {
  const safeList = Array.isArray(medicines) ? medicines : [];
  const allergies = Array.isArray(context.allergies) ? context.allergies : [];
  const medicalHistory = context.medicalHistory || [];
  const currentMedications = context.currentMedications || null;

  const resolvedMedicines = [];
  const catalogMatches = [];
  const unlistedDrugs = [];

  for (const item of safeList) {
    const medicineName = String(item?.medicineName ?? '').trim();
    if (!medicineName) continue;
    const entry = resolveDrugEntry(item);
    resolvedMedicines.push({ item, medicineName, entry });

    if (entry) {
      catalogMatches.push({
        medicineName,
        found: true,
        atcCode: entry.atcCode || null,
        canonicalName: entry.name,
        activeIngredient: entry.activeIngredient,
        activeIngredients: entry.activeIngredients || [entry.activeIngredient],
        drugClass: entry.drugClass,
        allergyGroup: entry.allergyGroup,
        maxSingleDoseMg: entry.maxSingleDoseMg ?? null,
        maxDailyDoseMg: entry.maxDailyDoseMg ?? null,
      });
    } else {
      catalogMatches.push({
        medicineName,
        found: false,
        atcCode: null,
        canonicalName: null,
        activeIngredient: null,
        activeIngredients: [],
        drugClass: null,
        allergyGroup: null,
        maxSingleDoseMg: null,
        maxDailyDoseMg: null,
      });
      unlistedDrugs.push({
        medicineName,
        code: 'UNLISTED_DRUG',
        message: `Thuốc '${medicineName}' chưa có trong danh mục kiểm tra dược thư (ATC). Bác sĩ cần tự đối chiếu dị ứng, tương tác thuốc và liều dùng.`,
      });
    }
  }

  const allergyWarnings = checkAllergiesForMedicines(
    resolvedMedicines.map((r) => r.item),
    allergies,
  );
  const interactionWarnings = checkDrugInteractions(resolvedMedicines, currentMedications);
  const contraindicationWarnings = checkContraindications(resolvedMedicines, medicalHistory);
  const doseWarnings = checkDosageLimits(resolvedMedicines);

  const blockingWarnings = [
    ...allergyWarnings,
    ...interactionWarnings.filter((w) => w.severity === 'CONTRAINDICATED' || w.severity === 'MAJOR'),
    ...contraindicationWarnings.filter((w) => w.severity === 'HIGH'),
    ...doseWarnings.filter((w) => w.severity === 'HIGH'),
  ];

  const hasWarnings =
    allergyWarnings.length > 0 ||
    interactionWarnings.length > 0 ||
    contraindicationWarnings.length > 0 ||
    doseWarnings.length > 0;

  return {
    allergyWarnings,
    interactionWarnings,
    contraindicationWarnings,
    doseWarnings,
    unlistedDrugs,
    catalogMatches,
    blockingWarnings,
    summary: {
      totalMedicines: resolvedMedicines.length,
      catalogMatchedCount: resolvedMedicines.length - unlistedDrugs.length,
      unlistedCount: unlistedDrugs.length,
      allergyWarningCount: allergyWarnings.length,
      interactionWarningCount: interactionWarnings.length,
      contraindicationWarningCount: contraindicationWarnings.length,
      doseWarningCount: doseWarnings.length,
      blockingCount: blockingWarnings.length,
      hasWarnings,
      hasBlockingWarnings: blockingWarnings.length > 0,
    },
  };
}

module.exports = {
  normalizeClinicalText,
  normalizeMedicineLookupText,
  hasWholePhrase,
  resolveDrugEntry,
  resolvePatientAllergies,
  checkAllergiesForMedicines,
  checkDrugInteractions,
  checkContraindications,
  checkDosageLimits,
  evaluatePrescriptionSafety,
};
