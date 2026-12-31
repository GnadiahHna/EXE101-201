const {
  checkAllergiesForMedicines,
  evaluatePrescriptionSafety,
  resolveDrugEntry,
  resolveDrugEntries,
  normalizeClinicalText,
} = require('./drugSafetyChecker');

/**
 * Check a list of prescribed medicines against a patient's documented allergies.
 * Deterministic offline lookup — strictly avoids LLMs for allergy/interaction checking.
 *
 * @param {Array<{ medicineName: string, activeIngredient?: string | null }>} medicines
 * @param {string[]} patientAllergies
 * @returns {Array<{ medicineName: string, matchedAllergy: string, allergyGroup: string, message: string, code: string, severity: string, matchType: string }>}
 */
function checkDrugAllergies(medicines = [], patientAllergies = []) {
  return checkAllergiesForMedicines(medicines, patientAllergies);
}

module.exports = {
  checkDrugAllergies,
  evaluatePrescriptionSafety,
  resolveDrugEntry,
  resolveDrugEntries,
  normalizeClinicalText,
};
