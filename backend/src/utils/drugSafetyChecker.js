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

// Precompute catalog lookup records sorted by longest phrase first.
// Multi-ingredient entries only index their full drug/combo name and brand names,
// NOT individual component ingredients (so "Clavulanic acid" does not resolve to Augmentin).
const CATALOG_PHRASES = [];
const COMBO_COMPONENT_INGREDIENTS = new Set();

for (const entry of drugDatabase) {
  const exactPhrases = new Set();
  const ingredients =
    Array.isArray(entry.activeIngredients) && entry.activeIngredients.length > 0
      ? entry.activeIngredients
      : [entry.activeIngredient];

  const candidates = [
    entry.name,
    entry.activeIngredient,
    ...(ingredients.length === 1 ? ingredients : []),
    ...(Array.isArray(entry.brandNames) ? entry.brandNames : []),
  ];

  for (const candidate of candidates) {
    const norm = normalizeClinicalText(candidate);
    if (norm && norm.length >= 2) {
      exactPhrases.add(norm);
    }
  }

  if (ingredients.length > 1) {
    const normPrimaryName = normalizeClinicalText(entry.name);
    for (const ing of ingredients) {
      const normIng = normalizeClinicalText(ing);
      if (normIng && normIng.length >= 2 && normIng !== normPrimaryName) {
        COMBO_COMPONENT_INGREDIENTS.add(normIng);
      }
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

const PURE_DOSE_OR_FORM_TOKENS = new Set([
  'mg', 'mcg', 'ug', 'g', 'ml', 'iu', 'ui',
  'vien', 'tablet', 'tablets', 'capsule', 'capsules', 'goi', 'ong', 'chai', 'x',
]);

function isNumericToken(token) {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length > 2) return false;
  return parts.every((part) => part.length > 0 && /^\d+$/.test(part));
}

/**
 * Determine whether a combo segment contains actual drug letters (not pure dosage/ratio like "125mg").
 *
 * @param {string} segment
 * @returns {boolean}
 */
function hasDrugNameTokens(segment) {
  const norm = normalizeMedicineLookupText(segment);
  if (!norm) return false;
  return norm
    .split(' ')
    .filter(Boolean)
    .some((token) => !isNumericToken(token) && !PURE_DOSE_OR_FORM_TOKENS.has(token) && token.length >= 2);
}

/**
 * Match a single normalized medicine name against CATALOG_PHRASES (exact first, then longest whole-phrase).
 *
 * @param {string} raw
 * @returns {{ entry: object | null, exact: boolean }}
 */
function matchCatalogPhrase(raw) {
  const norm = normalizeMedicineLookupText(raw);
  if (!norm) return { entry: null, exact: false };

  for (const item of CATALOG_PHRASES) {
    if (item.phrase === norm) {
      return { entry: item.entry, exact: true };
    }
  }

  for (const item of CATALOG_PHRASES) {
    if (hasWholePhrase(norm, item.phrase)) {
      return { entry: item.entry, exact: false };
    }
  }

  return { entry: null, exact: false };
}

/**
 * Resolve a medicine item or free-text name to a single formulary drug entry.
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
    const { entry } = matchCatalogPhrase(raw);
    if (entry) return entry;
  }

  return null;
}

const COMBO_CONNECTOR_WORDS = new Set(['va', 'voi', 'and', 'with']);

/**
 * Split a medicine string into candidate drug segments across punctuation separators
 * (+, /, &, ;, ,) and Vietnamese/English conjunctions (và, với, and, with).
 * Drops pure dosage/ratio segments such as "125mg" in "Augmentin 875/125mg".
 *
 * @param {string} raw
 * @returns {string[]}
 */
function splitCombinationSegments(raw) {
  const chunks = String(raw ?? '').split(/[+/&;,]+/);
  const segments = [];

  for (const chunk of chunks) {
    const words = chunk.trim().split(/\s+/).filter(Boolean);
    let current = [];
    for (const word of words) {
      if (COMBO_CONNECTOR_WORDS.has(normalizeClinicalText(word))) {
        if (current.length > 0) {
          segments.push(current.join(' '));
          current = [];
        }
      } else {
        current.push(word);
      }
    }
    if (current.length > 0) {
      segments.push(current.join(' '));
    }
  }

  return segments.filter((seg) => hasDrugNameTokens(seg));
}

/**
 * Match all distinct catalog entries found as whole phrases inside rawText.
 * Deduplicates by ATC + normalized activeIngredient so brands sharing the same ingredient
 * (Paracetamol / Panadol / Efferalgan) are not misclassified as a combination drug.
 *
 * @param {string} rawText
 * @returns {Array<object>}
 */
function matchAllCatalogEntries(rawText) {
  const norm = normalizeMedicineLookupText(rawText);
  if (!norm) return [];
  const matchedEntries = [];
  const seenIngredientKeys = new Set();
  for (const item of CATALOG_PHRASES) {
    if (hasWholePhrase(norm, item.phrase)) {
      const ingredientKey = `${item.entry.atcCode || ''}:${normalizeClinicalText(item.entry.activeIngredient)}`;
      if (!seenIngredientKeys.has(ingredientKey)) {
        seenIngredientKeys.add(ingredientKey);
        matchedEntries.push(item.entry);
      }
    }
  }
  return matchedEntries;
}

/**
 * Resolve a medicine item into one or more formulary entries.
 * Handles explicit combination inputs ("Paracetamol + Ibuprofen", "Paracetamol và Ibuprofen",
 * "Paracetamol, Ibuprofen", "Paracetamol Ibuprofen", "Paracetamol Ibuprofen và Omeprazole")
 * while keeping known fixed-dose combos ("Augmentin 875/125mg", "Amoxicillin + Clavulanic acid") intact.
 *
 * @param {string | { medicineName?: string, activeIngredient?: string | null }} medicineOrName
 * @returns {{ entries: Array<object>, componentSpecs: Array<{ entry: object, segmentText: string }>, unresolvedParts: Array<string>, isCombination: boolean }}
 */
function resolveDrugEntries(medicineOrName) {
  const candidates =
    typeof medicineOrName === 'string'
      ? [medicineOrName]
      : [medicineOrName?.medicineName, medicineOrName?.activeIngredient];

  for (const rawCandidate of candidates) {
    const raw = String(rawCandidate ?? '').trim();
    if (!raw) continue;

    // 1. Exact catalog hit (including known combo activeIngredient/brand like "Amoxicillin + Clavulanic acid")
    const direct = matchCatalogPhrase(raw);
    if (direct.exact && direct.entry) {
      return {
        entries: [direct.entry],
        componentSpecs: [{ entry: direct.entry, segmentText: raw }],
        unresolvedParts: [],
        isCombination: false,
      };
    }

    // 2. Split on combination separators and conjunctions when >= 2 drug-name segments are present,
    //    and resolve ALL catalog entries inside each segment.
    const drugSegments = splitCombinationSegments(raw);
    if (drugSegments.length >= 2) {
      const componentSpecs = [];
      const entries = [];
      const unresolvedParts = [];
      const seenEntryKeys = new Set();

      for (const seg of drugSegments) {
        const matched = matchAllCatalogEntries(seg);
        if (matched.length === 0) {
          unresolvedParts.push(seg);
        } else {
          for (const entry of matched) {
            const key = `${entry.atcCode || ''}:${entry.name}`;
            if (!seenEntryKeys.has(key)) {
              seenEntryKeys.add(key);
              entries.push(entry);
            }
            componentSpecs.push({
              entry,
              segmentText: matched.length === 1 ? seg : '',
            });
          }
        }
      }

      return {
        entries,
        componentSpecs,
        unresolvedParts,
        isCombination: true,
      };
    }

    // 3. Unseparated multi-drug detection (e.g. "Paracetamol Ibuprofen") or single-drug containment.
    const matchedEntries = matchAllCatalogEntries(raw);

    if (matchedEntries.length >= 2) {
      return {
        entries: matchedEntries,
        componentSpecs: matchedEntries.map((entry) => ({ entry, segmentText: '' })),
        unresolvedParts: [],
        isCombination: true,
      };
    }

    if (direct.entry) {
      return {
        entries: [direct.entry],
        componentSpecs: [{ entry: direct.entry, segmentText: raw }],
        unresolvedParts: [],
        isCombination: false,
      };
    }
  }

  const fallbackName =
    typeof medicineOrName === 'string'
      ? medicineOrName.trim()
      : String(medicineOrName?.medicineName ?? '').trim();

  return {
    entries: [],
    componentSpecs: [],
    unresolvedParts: fallbackName ? [fallbackName] : [],
    isCombination: false,
  };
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
 * Split a free-text allergy string on delimiters and conjunctions for unlisted matching.
 *
 * @param {string} raw
 * @returns {Set<string>}
 */
function extractAllergyTerms(raw) {
  const terms = new Set();
  const norm = normalizeMedicineLookupText(raw);
  if (norm) terms.add(norm);

  const chunks = String(raw ?? '').split(/[,;\n+/&]+/);
  for (const chunk of chunks) {
    const chunkNorm = normalizeMedicineLookupText(chunk);
    if (!chunkNorm) continue;
    terms.add(chunkNorm);

    const tokens = chunkNorm.split(' ').filter(Boolean);
    let current = [];
    for (const token of tokens) {
      if (token === 'va' || token === 'and' || token === 'with' || token === 'voi') {
        if (current.length > 0) {
          terms.add(current.join(' '));
          current = [];
        }
      } else {
        current.push(token);
      }
    }
    if (current.length > 0) {
      terms.add(current.join(' '));
    }
  }

  return terms;
}

/**
 * Resolve patient allergy strings to canonical allergy groups and matched drugs.
 * Scans ALL catalog drugs and combo-component ingredients mentioned inside each string.
 *
 * @param {string[]} patientAllergies
 * @returns {Array<{ raw: string, normalized: string, groups: Set<string>, directDrugNames: Set<string>, unlistedTerms: Set<string> }>}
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
    const unlistedTerms = extractAllergyTerms(raw);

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

    // Match ALL catalog drugs referenced in the allergy string (e.g. "Aspirin và Ciprofloxacin")
    for (const item of CATALOG_PHRASES) {
      if (hasWholePhrase(norm, item.phrase)) {
        const matchedDrug = item.entry;
        if (matchedDrug.allergyGroup) {
          groups.add(matchedDrug.allergyGroup);
        }
        directDrugNames.add(normalizeClinicalText(matchedDrug.name));
        for (const ing of matchedDrug.activeIngredients || [matchedDrug.activeIngredient]) {
          const normIng = normalizeClinicalText(ing);
          if (normIng) directDrugNames.add(normIng);
        }
      }
    }

    // Standalone combo component ingredients (e.g. "Clavulanic acid") match directly ONLY,
    // without pulling in sibling ingredients (e.g. "Amoxicillin") or allergyGroup ("Penicillin").
    for (const compIng of COMBO_COMPONENT_INGREDIENTS) {
      if (hasWholePhrase(norm, compIng)) {
        directDrugNames.add(compIng);
      }
    }

    results.push({ raw, normalized: norm, groups, directDrugNames, unlistedTerms });
  }

  return results;
}

function getAllergyWarningRank(warning) {
  if (!warning) return 0;
  if (warning.code === 'ALLERGY_DIRECT' || warning.code === 'ALLERGY_DIRECT_UNLISTED') return 4;
  if (warning.code === 'ALLERGY_GROUP') return 3;
  if (warning.code === 'ALLERGY_CROSS_REACTIVITY' && warning.severity === 'HIGH') return 2;
  return 1;
}

/**
 * Deterministic allergy + allergyGroup + β-lactam cross-reactivity check.
 * Checks all resolved components of combination inputs and picks the highest-severity warning per component.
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
  const seenKeys = new Set();
  const crossMatrix = Array.isArray(safetyMatrix.crossReactivityMatrix)
    ? safetyMatrix.crossReactivityMatrix
    : [];

  for (const item of medicines) {
    const medicineName = String(item?.medicineName ?? '').trim();
    if (!medicineName) continue;

    const resolved = resolveDrugEntries(item);

    // Check every resolved formulary component; keep highest-priority warning across all allergies
    for (const entry of resolved.entries) {
      let bestWarning = null;
      let bestRank = 0;

      const medGroup = entry.allergyGroup;
      const medActiveNorms = (entry.activeIngredients || [entry.activeIngredient])
        .map((ing) => normalizeClinicalText(ing))
        .filter(Boolean);

      for (const allergy of resolvedAllergies) {
        let candidate = null;

        // 1. Direct active ingredient / drug name match
        const isDirect =
          allergy.directDrugNames.has(normalizeClinicalText(entry.name)) ||
          medActiveNorms.some((ing) => allergy.directDrugNames.has(ing));

        if (isDirect) {
          candidate = {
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
        } else if (medGroup && allergy.groups.has(medGroup)) {
          // 2. Same allergyGroup match (e.g. Aspirin allergy + Ibuprofen prescribed -> NSAID)
          candidate = {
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
        } else if (medGroup) {
          // 3. Cross-reactivity matrix match (pick highest severity across sourceGroups)
          for (const sourceGroup of allergy.groups) {
            const crossRule = crossMatrix.find(
              (rule) => rule.sourceGroup === sourceGroup && rule.targetGroup === medGroup,
            );
            if (crossRule) {
              const genNote = entry.betaLactamGeneration
                ? ` (thế hệ ${entry.betaLactamGeneration})`
                : '';
              const crossCandidate = {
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
              if (getAllergyWarningRank(crossCandidate) > getAllergyWarningRank(candidate)) {
                candidate = crossCandidate;
              }
            }
          }
        }

        const candidateRank = getAllergyWarningRank(candidate);
        if (candidate && candidateRank > bestRank) {
          bestWarning = candidate;
          bestRank = candidateRank;
        }
      }

      if (bestWarning) {
        const dedupeKey = `${bestWarning.medicineName}::${bestWarning.atcCode || ''}::${bestWarning.code}`;
        if (!seenKeys.has(dedupeKey)) {
          seenKeys.add(dedupeKey);
          warnings.push(bestWarning);
        }
      }
    }

    // Check unresolved/unlisted parts (and optional unlisted activeIngredient) using whole-phrase boundary match only
    const unlistedCandidates = [...resolved.unresolvedParts];
    const rawActiveIngredient = String(item?.activeIngredient ?? '').trim();
    if (
      rawActiveIngredient &&
      !unlistedCandidates.some((p) => p.toLowerCase() === rawActiveIngredient.toLowerCase())
    ) {
      unlistedCandidates.push(rawActiveIngredient);
    }

    for (const part of unlistedCandidates) {
      const normPart = normalizeMedicineLookupText(part);
      if (!normPart) continue;

      for (const allergy of resolvedAllergies) {
        const isUnlistedHit =
          hasWholePhrase(normPart, allergy.normalized) ||
          hasWholePhrase(allergy.normalized, normPart) ||
          Array.from(allergy.unlistedTerms).some(
            (term) =>
              term.length >= 2 &&
              (hasWholePhrase(normPart, term) || hasWholePhrase(term, normPart)),
          );
        if (isUnlistedHit) {
          const dedupeKey = `${medicineName}::UNLISTED::${part.toLowerCase()}`;
          if (!seenKeys.has(dedupeKey)) {
            seenKeys.add(dedupeKey);
            warnings.push({
              code: 'ALLERGY_DIRECT_UNLISTED',
              severity: 'HIGH',
              matchType: 'DIRECT_UNLISTED',
              medicineName,
              atcCode: null,
              matchedAllergy: allergy.raw,
              allergyGroup: allergy.raw,
              sourceAllergyGroup: null,
              message: `Thuốc '${medicineName}' (chưa có trong danh mục dược thư) trùng tên với tiền sử dị ứng '${allergy.raw}' của bệnh nhân.`,
            });
          }
          break;
        }
      }
    }
  }

  return warnings;
}

/**
 * Deterministic drug-drug interaction (DDI) and duplicate active ingredient check.
 * Checks expanded components across prescription rows and against patient currentMedications.
 *
 * @param {Array<{ medicineName: string, entry: object | null, rowIndex?: number }>} resolvedMedicines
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

    const isSameRow =
      !isCurrentMedication &&
      typeof medA.rowIndex === 'number' &&
      typeof medB.rowIndex === 'number' &&
      medA.rowIndex === medB.rowIndex;

    const isSameCanonical = entryA.name === entryB.name;

    // Duplicate active ingredient detection (includes two brands of same canonical drug,
    // e.g. Tylenol + Hapacol -> Paracetamol, and prescription vs currentMedications).
    if (!isSameRow) {
      const ingA = (entryA.activeIngredients || [entryA.activeIngredient])
        .map((v) => normalizeClinicalText(v))
        .filter(Boolean);
      const ingB = (entryB.activeIngredients || [entryB.activeIngredient])
        .map((v) => normalizeClinicalText(v))
        .filter(Boolean);
      const sharedIngredients = ingA.filter((ing) => ingB.includes(ing));
      if (sharedIngredients.length > 0) {
        const pairLabel = [medA.medicineName, medB.medicineName].sort().join('||');
        const dupKey = `DUP::${pairLabel}`;
        if (!seenKeys.has(dupKey)) {
          seenKeys.add(dupKey);
          const sharedName =
            (entryA.activeIngredients || [entryA.activeIngredient]).find(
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
    }

    // Skip DDI rule loop for identical canonical drug to avoid redundant self-class warnings
    if (isSameCanonical) return;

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

const SINGLE_TOKEN_NEGATIONS = new Set([
  'khong', 'ko', 'k', 'chua', 'het',
  'no', 'not', 'none', 'without', 'denies', 'denied', 'negative',
]);

const TWO_TOKEN_NEGATIONS = [
  ['phu', 'nhan'],
  ['am', 'tinh'],
  ['loai', 'tru'],
];

const CONTRAST_MARKERS = ['tuy nhien', 'nhung', 'tru', 'however', 'but'];

/**
 * Split a medicalHistory string into independent clauses (punctuation and contrast conjunctions).
 *
 * @param {string} raw
 * @returns {string[]}
 */
function splitMedicalHistoryClauses(raw) {
  const initial = String(raw ?? '')
    .split(/[,;.\n/]+/)
    .map((part) => normalizeClinicalText(part))
    .filter(Boolean);

  const clauses = [];
  for (const piece of initial) {
    let padded = ` ${piece} `;
    for (const marker of CONTRAST_MARKERS) {
      padded = padded.replaceAll(` ${marker} `, ' || ');
    }
    for (const sub of padded.split('||')) {
      const cleaned = sub.trim();
      if (cleaned) clauses.push(cleaned);
    }
  }
  return clauses;
}

/**
 * Return true if phraseTokens appears in clauseTokens without a negation cue in the preceding 4 tokens.
 *
 * @param {string[]} clauseTokens
 * @param {string[]} phraseTokens
 * @returns {boolean}
 */
function hasAffirmedWholePhrase(clauseTokens, phraseTokens) {
  if (phraseTokens.length === 0 || clauseTokens.length < phraseTokens.length) return false;

  for (let i = 0; i <= clauseTokens.length - phraseTokens.length; i += 1) {
    let matched = true;
    for (let k = 0; k < phraseTokens.length; k += 1) {
      if (clauseTokens[i + k] !== phraseTokens[k]) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;

    const start = Math.max(0, i - 4);
    let negated = false;
    for (let p = start; p < i; p += 1) {
      if (SINGLE_TOKEN_NEGATIONS.has(clauseTokens[p])) {
        negated = true;
        break;
      }
      if (p + 1 < i) {
        const isTwoTokenNeg = TWO_TOKEN_NEGATIONS.some(
          ([t1, t2]) => clauseTokens[p] === t1 && clauseTokens[p + 1] === t2,
        );
        if (isTwoTokenNeg) {
          negated = true;
          break;
        }
      }
    }

    if (!negated) return true;
  }

  return false;
}

/**
 * Check prescribed medicines against documented medicalHistory conditions (negation-aware).
 *
 * @param {Array<{ medicineName: string, entry: object | null }>} resolvedMedicines
 * @param {string[] | string} medicalHistory
 * @returns {Array<object>}
 */
function checkContraindications(resolvedMedicines = [], medicalHistory = []) {
  const historyList = Array.isArray(medicalHistory)
    ? medicalHistory
    : (medicalHistory ? [medicalHistory] : []);
  const parsedHistory = historyList
    .map((h) => ({
      raw: String(h ?? '').trim(),
      clauses: splitMedicalHistoryClauses(h).map((c) => c.split(' ').filter(Boolean)),
    }))
    .filter((h) => h.clauses.length > 0);
  if (parsedHistory.length === 0) return [];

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
      const matchedCondition = parsedHistory.find((cond) =>
        rule.conditionTerms.some((term) => {
          const phraseTokens = normalizeClinicalText(term).split(' ').filter(Boolean);
          return cond.clauses.some((clauseTokens) =>
            hasAffirmedWholePhrase(clauseTokens, phraseTokens),
          );
        }),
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

const COUNTABLE_UNITS = new Set([
  'vien', 'tablet', 'tablets', 'capsule', 'capsules', 'goi', 'ong',
]);

const PACKAGING_OR_DURATION_WORDS = new Set([
  'vien', 'vi', 'hop', 'goi', 'ong', 'chai', 'ngay', 'tuan', 'thang',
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
 * Parse countable dose units (e.g. "2 viên", "1 gói", "1 tablet").
 *
 * @param {unknown} raw
 * @returns {{ count: number, unit: string } | null}
 */
function parseCountableUnits(raw) {
  if (raw == null) return null;
  const cleaned = String(raw)
    .replaceAll('đ', 'd')
    .replaceAll('Đ', 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/,/g, '.')
    .replace(/[^a-z0-9.]+/g, ' ')
    .trim();
  if (!cleaned) return null;

  const tokens = cleaned.split(' ').filter(Boolean);
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const next = tokens[i + 1];
    if (isNumericToken(token) && next && COUNTABLE_UNITS.has(next)) {
      const count = Number(token);
      if (Number.isFinite(count) && count > 0) {
        return { count, unit: next };
      }
    }
    for (const suffix of COUNTABLE_UNITS) {
      if (token.endsWith(suffix) && token.length > suffix.length) {
        const numPart = token.slice(0, token.length - suffix.length);
        if (isNumericToken(numPart)) {
          const count = Number(numPart);
          if (Number.isFinite(count) && count > 0) {
            return { count, unit: suffix };
          }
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
 * Tokenize text for frequency parsing while preserving '/' as a distinct token.
 *
 * @param {unknown} raw
 * @returns {string[]}
 */
function tokenizeFrequencyText(raw) {
  const prepared = String(raw ?? '')
    .replaceAll('đ', 'd')
    .replaceAll('Đ', 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\//g, ' / ')
    .replace(/[^a-z0-9/]+/g, ' ')
    .trim();
  if (!prepared) return [];

  const rawTokens = prepared.split(' ').filter(Boolean);
  const tokens = [];
  for (const tok of rawTokens) {
    // Split attached "3x" -> "3", "x"
    if (tok.length >= 2 && tok.endsWith('x') && /^\d+$/.test(tok.slice(0, -1))) {
      tokens.push(tok.slice(0, -1), 'x');
    } else if (tok.length >= 3 && tok.startsWith('q') && tok.endsWith('h') && /^\d+$/.test(tok.slice(1, -1))) {
      tokens.push('q', tok.slice(1, -1), 'h');
    } else {
      tokens.push(tok);
    }
  }
  return tokens;
}

/**
 * Parse daily intake frequency strictly from explicit frequency expressions.
 * Does NOT misinterpret duration ("Uống trong 10 ngày") or packaging ("Hộp 3 vỉ x 10 viên").
 *
 * @param {Array<unknown>} texts
 * @returns {number | null}
 */
function parseDailyFrequency(texts) {
  for (const raw of texts) {
    if (!raw) continue;
    const tokens = tokenizeFrequencyText(raw);
    if (tokens.length === 0) continue;

    for (let i = 0; i < tokens.length; i += 1) {
      const count = parseBoundedInt(tokens[i]);
      if (count != null) {
        const next1 = tokens[i + 1];
        const next2 = tokens[i + 2];
        const next3 = tokens[i + 3];

        // 1. "N lan (/|moi)? ngay"
        if (next1 === 'lan') {
          if ((next2 === '/' || next2 === 'moi') && next3 === 'ngay') return count;
          if (next2 === 'ngay') return count;
        }
        // 2. "N (x)? / ngay" (e.g. "3/ngay", "3x/ngay")
        if (next1 === '/' && next2 === 'ngay') return count;
        if (next1 === 'x' && next2 === '/' && next3 === 'ngay') return count;
      }

      // 3. "ngay (uong|dung|chia)? N lan"
      if (tokens[i] === 'ngay') {
        let j = i + 1;
        if (tokens[j] === 'uong' || tokens[j] === 'dung' || tokens[j] === 'chia') j += 1;
        const vnCount = parseBoundedInt(tokens[j]);
        if (vnCount != null && tokens[j + 1] === 'lan') return vnCount;
      }

      // 4. "(moi|cach) N gio" or "q N h"
      if ((tokens[i] === 'moi' || tokens[i] === 'cach') && tokens[i + 2] === 'gio') {
        const hours = parseBoundedInt(tokens[i + 1]);
        if (hours != null) return Math.floor(24 / hours);
      }
      if (tokens[i] === 'q' && tokens[i + 2] === 'h') {
        const hours = parseBoundedInt(tokens[i + 1]);
        if (hours != null) return Math.floor(24 / hours);
      }

      // 5. "x N" ONLY when immediately preceded by a dose unit (e.g. "1000 mg x 5")
      //    and NOT followed by packaging/duration words (e.g. "vien", "ngay").
      if (tokens[i] === 'x') {
        const prev = tokens[i - 1];
        const isAfterDoseUnit =
          Boolean(prev) &&
          (DOSE_UNITS.has(prev) ||
            Array.from(DOSE_UNITS.keys()).some(
              (u) => prev.endsWith(u) && prev.length > u.length && isNumericToken(prev.slice(0, -u.length)),
            ));
        const xCount = parseBoundedInt(tokens[i + 1]);
        const after = tokens[i + 2];
        if (isAfterDoseUnit && xCount != null && !PACKAGING_OR_DURATION_WORDS.has(after)) {
          return xCount;
        }
      }
    }

    // 6. Standard Latin abbreviations
    const norm = tokens.join(' ');
    if (hasWholePhrase(norm, 'qid')) return 4;
    if (hasWholePhrase(norm, 'tid')) return 3;
    if (hasWholePhrase(norm, 'bid')) return 2;
    if (hasWholePhrase(norm, 'qd') || hasWholePhrase(norm, 'od')) return 1;
  }
  return null;
}

/**
 * Check single and daily maximum adult dose limits for resolved drugs.
 * Converts countable units ("2 viên") via strength / medicineName when available,
 * and emits non-blocking DOSE_UNVERIFIED (INFO) when dose cannot be verified automatically.
 *
 * @param {Array<{ item: object, medicineName: string, segmentText?: string, isCombination?: boolean, entry: object | null }>} resolvedMedicines
 * @returns {Array<object>}
 */
function checkDosageLimits(resolvedMedicines = []) {
  const warnings = [];
  const seenKeys = new Set();

  for (const med of resolvedMedicines) {
    const entry = med.entry;
    if (!entry) continue;
    const item = med.item || {};
    const rawDoseText = String(item.dose || item.dosage || '').trim();

    let singleDoseMg = null;
    if (rawDoseText) {
      singleDoseMg = parseDoseToMg(rawDoseText);

      if (singleDoseMg == null) {
        const countable = parseCountableUnits(rawDoseText);
        if (countable) {
          const strengthMg =
            parseDoseToMg(item.strength) ??
            parseDoseToMg(med.segmentText) ??
            (!med.isCombination ? parseDoseToMg(med.medicineName) : null);
          if (strengthMg != null) {
            singleDoseMg = countable.count * strengthMg;
          }
        }
      }

      if (singleDoseMg == null) {
        const dedupeKey = `DOSE_UNVERIFIED::${med.medicineName}::${entry.atcCode || ''}`;
        if (!seenKeys.has(dedupeKey)) {
          seenKeys.add(dedupeKey);
          warnings.push({
            code: 'DOSE_UNVERIFIED',
            severity: 'INFO',
            medicineName: med.medicineName,
            atcCode: entry.atcCode || null,
            dosage: rawDoseText,
            message: `Chưa kiểm tra được liều tự động cho '${med.medicineName}' ('${rawDoseText}'): cần ghi rõ hàm lượng (mg/g) trong tên thuốc hoặc dùng đơn vị mg/g.`,
          });
        }
        continue;
      }
    } else if (item.strength) {
      singleDoseMg = parseDoseToMg(item.strength);
    }

    if (singleDoseMg == null) continue;

    if (typeof entry.maxSingleDoseMg === 'number' && singleDoseMg > entry.maxSingleDoseMg) {
      const dedupeKey = `MAX_SINGLE::${med.medicineName}::${entry.atcCode || ''}`;
      if (!seenKeys.has(dedupeKey)) {
        seenKeys.add(dedupeKey);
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
    }

    const dailyFreq = parseDailyFrequency([item.frequency, item.dosage, item.instructions]);
    if (dailyFreq != null && typeof entry.maxDailyDoseMg === 'number') {
      const estimatedDailyMg = singleDoseMg * dailyFreq;
      if (estimatedDailyMg > entry.maxDailyDoseMg) {
        const dedupeKey = `MAX_DAILY::${med.medicineName}::${entry.atcCode || ''}`;
        if (!seenKeys.has(dedupeKey)) {
          seenKeys.add(dedupeKey);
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

  const expandedMedicines = [];
  const catalogMatches = [];
  const unlistedDrugs = [];
  let totalMedicines = 0;

  for (let rowIndex = 0; rowIndex < safeList.length; rowIndex += 1) {
    const item = safeList[rowIndex];
    const medicineName = String(item?.medicineName ?? '').trim();
    if (!medicineName) continue;
    totalMedicines += 1;

    const resolved = resolveDrugEntries(item);
    for (const spec of resolved.componentSpecs) {
      expandedMedicines.push({
        rowIndex,
        item,
        medicineName,
        segmentText: spec.segmentText,
        isCombination: resolved.isCombination,
        entry: spec.entry,
      });
    }

    const fullyMatched = resolved.entries.length > 0 && resolved.unresolvedParts.length === 0;
    if (fullyMatched) {
      const uniqueAtc = Array.from(new Set(resolved.entries.map((e) => e.atcCode).filter(Boolean)));
      const uniqueNames = Array.from(new Set(resolved.entries.map((e) => e.name)));
      const uniqueActiveLabel = Array.from(new Set(resolved.entries.map((e) => e.activeIngredient)));
      const uniqueActiveList = Array.from(
        new Set(
          resolved.entries.flatMap((e) =>
            Array.isArray(e.activeIngredients) && e.activeIngredients.length > 0
              ? e.activeIngredients
              : [e.activeIngredient],
          ),
        ),
      );
      const uniqueClasses = Array.from(new Set(resolved.entries.map((e) => e.drugClass).filter(Boolean)));
      const uniqueGroups = Array.from(new Set(resolved.entries.map((e) => e.allergyGroup).filter(Boolean)));
      const firstEntry = resolved.entries[0];

      catalogMatches.push({
        medicineName,
        found: true,
        atcCode: uniqueAtc.join(' + ') || null,
        canonicalName: uniqueNames.join(' + '),
        activeIngredient: uniqueActiveLabel.join(' + '),
        activeIngredients: uniqueActiveList,
        drugClass: uniqueClasses.join(' + ') || null,
        allergyGroup: uniqueGroups.join(' + ') || null,
        maxSingleDoseMg: resolved.entries.length === 1 ? (firstEntry.maxSingleDoseMg ?? null) : null,
        maxDailyDoseMg: resolved.entries.length === 1 ? (firstEntry.maxDailyDoseMg ?? null) : null,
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

      const isPartial = resolved.entries.length > 0 && resolved.unresolvedParts.length > 0;
      const missingText = resolved.unresolvedParts.join(', ');
      unlistedDrugs.push({
        medicineName,
        code: 'UNLISTED_DRUG',
        message: isPartial
          ? `Thuốc phối hợp '${medicineName}' có thành phần chưa có trong danh mục kiểm tra dược thư (ATC): ${missingText}. Bác sĩ cần tự đối chiếu dị ứng, tương tác thuốc và liều dùng.`
          : `Thuốc '${medicineName}' chưa có trong danh mục kiểm tra dược thư (ATC). Bác sĩ cần tự đối chiếu dị ứng, tương tác thuốc và liều dùng.`,
      });
    }
  }

  const allergyWarnings = checkAllergiesForMedicines(safeList, allergies);
  const interactionWarnings = checkDrugInteractions(expandedMedicines, currentMedications);
  const contraindicationWarnings = checkContraindications(expandedMedicines, medicalHistory);
  const doseWarnings = checkDosageLimits(expandedMedicines);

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
      totalMedicines,
      catalogMatchedCount: totalMedicines - unlistedDrugs.length,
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
  resolveDrugEntries,
  resolvePatientAllergies,
  checkAllergiesForMedicines,
  checkDrugInteractions,
  checkContraindications,
  checkDosageLimits,
  evaluatePrescriptionSafety,
};
