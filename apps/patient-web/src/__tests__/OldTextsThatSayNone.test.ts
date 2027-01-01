import { describe, expect, it } from 'vitest'
import { OLD_TEXTS_THAT_SAY_NONE, saysNoAllergy } from '../oldTextsThatSayNone'

/**
 * hid-system's list, every text of it spelled out: one can't join it, or leave it, without somebody reading it here. The same
 * list decides what clinicians are told of an old text, so the two must stay the same.
 */
const SPELLED_OUT = [
  '', '-', '--', '\u2013', '\u2014', '.', '..', '?', 'null', 'undefined', 'none', 'nil', 'nill', 'no', 'nope', 'nothing', 'na', 'n/a',
  'n / a', 'n.a', 'not applicable', 'nka', 'n.k.a', 'nkda', 'n.k.d.a', 'none known', 'nil known', 'none reported', 'none that i know of',
  'none that i am aware of', 'not that i know of', 'no allergy', 'no allergies', 'no any allergy', 'no known allergy',
  'no known allergies', 'no allergies known', 'nil allergies', 'nil known allergies', 'no history of allergy', 'no history of allergies',
  'no known allergies (nka)', 'nka (no known allergies)', 'no drug allergy', 'no drug allergies', 'no known drug allergy',
  'no known drug allergies', 'nil known drug allergies', 'no known medicine allergies', 'no known medication allergies',
  'no known drug allergies (nkda)', 'nkda (no known drug allergies)', 'no drug or food allergies', 'no food or drug allergies',
  'no known drug or food allergies', 'no known food or drug allergies', 'no known drug and food allergies',
  'no known food and drug allergies', 'no known drug/food allergies', 'no known food/drug allergies', 'not allergic',
  'not allergic to anything', 'i am not allergic', 'i am not allergic to anything', 'im not allergic to anything', 'i have no allergy',
  'i have no allergies', 'i have no known allergies', 'i dont have allergies', 'i dont have any allergy', 'i dont have any allergies',
  'i do not have allergies', 'i do not have any allergies', 'allergies: none', 'allergies none', 'allergies: none known',
  'allergies none known', 'allergies: nil', 'allergies nil', 'allergies: no', 'allergies no', 'allergies: nka', 'allergies nka',
  'allergies: nkda', 'allergies nkda', 'allergy: none', 'allergy none', 'allergy: none known', 'allergy none known', 'allergy: nil',
  'allergy nil', 'allergy: no', 'allergy no', 'allergy: nka', 'allergy nka', 'allergy: nkda', 'allergy nkda', 'drug allergies: none',
  'drug allergies none', 'drug allergies: none known', 'drug allergies none known', 'drug allergies: nil', 'drug allergies nil',
  'drug allergies: no', 'drug allergies no', 'drug allergies: nka', 'drug allergies nka', 'drug allergies: nkda', 'drug allergies nkda',
  'drug allergy: none', 'drug allergy none', 'drug allergy: none known', 'drug allergy none known', 'drug allergy: nil',
  'drug allergy nil', 'drug allergy: no', 'drug allergy no', 'drug allergy: nka', 'drug allergy nka', 'drug allergy: nkda',
  'drug allergy nkda', 'allergies: na', 'allergies: n/a', 'allergies: no known allergies', 'allergies: no known drug allergies',
  'known allergies: none', 'known allergies: nil', 'known drug allergies: none', 'known drug allergies: nil', 'known drug allergies: nkda',
]

describe('the old texts that say that there is no allergy', () => {
  it('are these, and no other', () => {
    expect([...OLD_TEXTS_THAT_SAY_NONE]).toEqual(SPELLED_OUT)
    expect(SPELLED_OUT).toHaveLength(130)
  })

  it.each(SPELLED_OUT)('take %j for a none', text => { expect(saysNoAllergy(text)).toBe(true) })

  it.each([' \n ', '\u200b', '...', 'None', 'none.', ' None \n', 'N.K.D.A.', 'No  known allergies', 'No\u00a0known allergies', 'I don\'t have any allergies', 'I don\u2019t have any allergies',
    'Allergies : None', 'ALLERGIES:NIL', 'Allergy - nil', 'Allergy \u2013 nil'])('take %j too, however it is typed', text => { expect(saysNoAllergy(text)).toBe(true) })

  it.each(['Penicillin', 'No penicillin', 'none except penicillin', 'No known allergies but reacts to latex', 'No known drug allergies. Allergic to peanuts', 'Not allergic to penicillin but to septrin',
    'Drug: none. Food: fish', 'Drug allergy', 'Drug allergy\nNo', 'No\nFood allergy', 'Unknown', 'Not known', 'I don\'t know', 'Not sure', '102', '????', '{}', 'None, none', 'No allergies, thank God',
    'Food allergies - NKDA', 'Drug and food allergies: none', 'No food allergies'])('leave %j as the patient\u2019s own words', text => { expect(saysNoAllergy(text)).toBe(false) })

  it('is a none only as a whole: with one more word before it or after it, it is shown', () => {
    for (const text of SPELLED_OUT.filter(one => one !== '')) for (const word of ['penicillin', 'food allergy', 'but', 'unknown', '+', '\ud83e\udd5c'])
      for (const joined of [`${text} ${word}`, `${word} ${text}`, `${text}, ${word}`, `${text}\n${word}`, `${word}\n${text}`, `${word}: ${text}`]) expect([joined, saysNoAllergy(joined)]).toEqual([joined, false])
  })
})
