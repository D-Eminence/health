/**
 * Which texts of an old Health ID account only say that there is no allergy, or say nothing. This is hid-system's list and its
 * function, as they stand in services/ehr-api/src/ehr/allergies/allergy-match.ts (OLD_TEXTS_THAT_SAY_NONE and saysNoAllergy,
 * commit 2c7bf2ae). Both must stay the same: a patient's card and the clinicians' pages then agree on the same old text.
 * Change it there first, then here.
 */

/** What an old text's "Allergies:" is written as, and the answers to it that say "none", with a colon between or a space. */
const NONE_LABELS = ['allergies', 'allergy', 'drug allergies', 'drug allergy'];
const NONE_ANSWERS = ['none', 'none known', 'nil', 'no', 'nka', 'nkda'];

/**
 * Every text of an old Health ID that is taken for "there is no allergy" (saysNoAllergy), whole and in lower case. It is
 * a list to be read line by line, not a rule: a rule that puts "none", "food", "known" and "allergy" together also takes
 * "Food allergies - NKDA" for a none, which says that there is a food allergy and none to drugs. A text belongs here only
 * if nobody can read an allergy in it. Everything else, a rarer way to say none too, is shown as it was written.
 */
export const OLD_TEXTS_THAT_SAY_NONE: ReadonlySet<string> = new Set([
  // Nothing was written.
  '', '-', '--', '\u2013', '\u2014', '.', '..', '?', 'null', 'undefined',
  // One word.
  'none', 'nil', 'nill', 'no', 'nope', 'nothing', 'na', 'n/a', 'n / a', 'n.a', 'not applicable', 'nka', 'n.k.a', 'nkda',
  'n.k.d.a', 'none known', 'nil known', 'none reported', 'none that i know of', 'none that i am aware of', 'not that i know of',
  // No allergy at all.
  'no allergy', 'no allergies', 'no any allergy', 'no known allergy', 'no known allergies', 'no allergies known',
  'nil allergies', 'nil known allergies', 'no history of allergy', 'no history of allergies', 'no known allergies (nka)',
  'nka (no known allergies)',
  // None to drugs, which is what NKDA says too.
  'no drug allergy', 'no drug allergies', 'no known drug allergy', 'no known drug allergies', 'nil known drug allergies',
  'no known medicine allergies', 'no known medication allergies', 'no known drug allergies (nkda)',
  'nkda (no known drug allergies)', 'no drug or food allergies', 'no food or drug allergies', 'no known drug or food allergies',
  'no known food or drug allergies', 'no known drug and food allergies', 'no known food and drug allergies',
  'no known drug/food allergies', 'no known food/drug allergies',
  // In the patient's own voice.
  'not allergic', 'not allergic to anything', 'i am not allergic', 'i am not allergic to anything',
  'im not allergic to anything', 'i have no allergy', 'i have no allergies', 'i have no known allergies',
  'i dont have allergies', 'i dont have any allergy', 'i dont have any allergies', 'i do not have allergies',
  'i do not have any allergies',
  // With the form's own words before it: "Allergies: none", "Drug allergy nil".
  ...NONE_LABELS.flatMap((label) => NONE_ANSWERS.flatMap((answer) => [`${label}: ${answer}`, `${label} ${answer}`])),
  'allergies: na', 'allergies: n/a', 'allergies: no known allergies', 'allergies: no known drug allergies',
  'known allergies: none', 'known allergies: nil', 'known drug allergies: none', 'known drug allergies: nil',
  'known drug allergies: nkda',
]);

/**
 * Whether a text kept from an old Health ID only says that there is no allergy, or says nothing. It is asked of the old
 * text alone, and only the texts listed above are; capitals, extra spaces, an apostrophe and one full stop at the end make no
 * difference, and a dash between spaces is read as a colon. When in doubt the text is shown: a "none" shown as written
 * harms nobody, a hidden allergy can.
 */
export function saysNoAllergy(text: string): boolean {
  // Far longer than any listed text: not worth reading.
  if (text.length > 200 && /[^\s\p{Cf}]/u.test(text)) return false;
  // A line break stays one: "Drug allergy" on one line and "No" on the next may be two answers.
  const whole = text.toLowerCase().replace(/[\t\p{Zs}\p{Cf}]+/gu, ' ').trim();
  return OLD_TEXTS_THAT_SAY_NONE.has(whole.replace(/['\u2019]/g, '').replace(/ ?\.$/, '').replace(/ ?: ?| [-\u2013\u2014] /g, ': '));
}
