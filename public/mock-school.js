// ===== Shared academic & credential validation constants =====
const LEVELS_POLY = ['ND1', 'ND2', 'HND'];
const RANKS = ['Professor', 'Reader', 'Senior Lecturer', 'Lecturer'];
const PW_MSG = 'Password must have at least 6 characters, one capital letter, one small letter, one number and one special character.';
function pwOk(p) {
  return typeof p === 'string' && p.length >= 6 && /[A-Z]/.test(p) && /[a-z]/.test(p) && /\d/.test(p) && /[^A-Za-z0-9]/.test(p);
}
