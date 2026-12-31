const draftKeys = ['appt', 'appointment_step3_manual_form', 'appointment_intake_draft'] as const;
type DraftKey = typeof draftKeys[number];

export function clearPatientDrafts() {
  for (const key of draftKeys) sessionStorage.removeItem(key);
}

export function draftOwner() {
  try {
    const id = JSON.parse(sessionStorage.getItem('user_meta') || 'null')?.id;
    return id == null ? 'guest' : String(id);
  } catch {
    return 'guest';
  }
}

export function readDraft(key: DraftKey, ownerId: string): string | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (saved?.ownerId === ownerId && typeof saved.value === 'string') return saved.value;
  } catch {
    // Discard malformed or old unscoped drafts.
  }
  sessionStorage.removeItem(key);
  return null;
}

export function writeDraft(key: DraftKey, ownerId: string, value: string) {
  if (draftOwner() === ownerId) sessionStorage.setItem(key, JSON.stringify({ ownerId, value }));
}
