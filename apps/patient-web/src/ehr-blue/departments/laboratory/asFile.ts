import type { SlipLine } from './labPrint'

/*
 * Whether a walk-in's released result may leave as a file (GiveResult.tsx). A file can be read by anyone who has it, so only what
 * is known to be an everyday test, with a result in everyday words, may: everything else goes on paper, handed over in private.
 * Both lists are the page's own until the laboratory's server says it for each result.
 */

/** The tests, by each name a laboratory writes. */
const TESTS = new Set(['full blood count', 'fbc', 'cbc', 'complete blood count', 'packed cell volume', 'pcv', 'haematocrit', 'hematocrit', 'hct',
  'haemoglobin', 'hemoglobin', 'hb', 'white cell count', 'white blood cell count', 'wbc', 'platelet count', 'platelets', 'esr', 'erythrocyte sedimentation rate',
  'malaria parasite test', 'malaria parasite', 'malaria parasites', 'malaria test', 'malaria rapid test', 'malaria rapid diagnostic test', 'malaria rdt', 'mrdt', 'mp',
  'fasting blood sugar', 'fbs', 'fasting blood glucose', 'fbg', 'fasting plasma glucose', 'random blood sugar', 'rbs', 'random blood glucose', 'rbg', 'blood sugar', 'blood glucose',
  '2 hour postprandial blood sugar', '2hpp', 'hba1c', 'glycated haemoglobin', 'urinalysis', 'urine dipstick', 'electrolytes', 'serum electrolytes', 'urea', 'serum urea',
  'creatinine', 'serum creatinine', 'eucr', 'e/u/cr', 'liver function test', 'liver function tests', 'lft', 'lipid profile', 'fasting lipid profile', 'uric acid', 'serum uric acid',
  'widal test', 'widal'])

/** What a typed result can say that keeps it on paper, whatever the test is called (the clinical reader's list). */
const PRIVATE_WORDS = /\b(?:hiv\w*|h\.i\.v|aids|rv[sdt]\w*|retro(?:[- ]?vir\w*|[- ]screen\w*)|cd ?4\w*|viral load|arvs?|haart|sero[- ]?(?:positiv|negativ|reactiv|conver)\w*|hep(?:atitis)?[- ]?[abcde]?|hb[sec](?:[- ]?a[gb]\w*)?|hbv|hcv|syphil\w*|vdrl|rpr|tpha|treponem\w*|gonorr\w*|gonococ\w*|chlamyd\w*|trichomon\w*|vaginalis|herpes|hsv\w*|hpv|st[di]s?|preg\w*|gravid\w*|cyesis|gestation\w*|(?:fo?etal|fo?etus)|hcg|upt|genotyp\w*|electrophor\w*|sickl\w*|(?:hb|haemoglobin|hemoglobin)[- ]?(?:a[- /]?a|a[- /]?s|a[- /]?c|s[- /]?s|s[- /]?c|c[- /]?c|[sfc])|psa|cea|afp|ca[- ]?(?:125|15-?3|19-?9)|cancer\w*|carcinom\w*|tumou?rs?|neoplas\w*|lymphom\w*|myelom\w*|metasta\w*|\w*blasts?|malignan\w*|leuk(?:a?e|o)mi\w*|tb|mtb\w*|genexpert|tubercul\w*|afb|spermato\w*|sperms?|semen|paternity|dna)\b/i
/** A genotype typed alone, under "Hb" or a blood count. */
const GENOTYPE_ALONE = /^\s*(?:hb[- ]?)?(?:a[- /]?a|a[- /]?s|a[- /]?c|s[- /]?s|s[- /]?c|c[- /]?c)\s*$/i
/** The words of everyday results, units and ranges. A word that isn't here keeps the result on paper too: no list has every spelling. */
const WORDS = new Set([...TESTS, `
  above absent absolute and at below between both by few for found from high in is less level low many moderate more neg negative nil no none normal not numerous occasional of
  only or per pos positive present range reference result results scanty seen detected than the to total trace up was with within
  rbc red white cells mcv mch mchc rdw sd cv mpv pdw pct plt hgb neutrophil neutrophils lymphocyte lymphocytes monocyte monocytes eosinophil eosinophils basophil basophils
  granulocyte granulocytes neut lymph mono eos baso gran mid differential
  plasmodium falciparum pf trophozoite trophozoites ring rings gametocyte gametocytes stage thick thin film smear plus field fields power hpf lpf density
  hypersegmented target hypochromic microcytic macrocytic normocytic normochromic anisocytosis poikilocytosis polychromasia
  colour color appearance clear cloudy turbid hazy slightly yellow amber pale straw deep ph specific gravity sg protein ketone ketones bilirubin urobilinogen nitrite nitrites
  leucocyte leucocytes leukocyte leukocytes erythrocytes pus epithelial cast casts crystal crystals
  sodium potassium chloride bicarbonate na k cl hco3 bun egfr ast alt alp sgot sgpt ggt direct indirect conjugated unconjugated albumin globulin
  cholesterol tc tg triglyceride triglycerides hdl ldl vldl ratio
  g dl l ml ul \u03bcl mmol umol \u03bcmol mol mg ug \u03bcg ng iu u fl pg mm mm3 cumm million cells x109 x1012 hr hrs hour hours h x x10 meq mosm min m2`]
  .flatMap(names => names.split(/[\s/]+/)).map(word => word.replace(/^\d+/, '')).filter(Boolean))

/** "Full blood count (FBC)", "FBC and malaria parasite test": each name in it has to be on the list. */
export function everydayTest(test: string): boolean {
  const whole = test.trim().toLowerCase().replace(/\s+/g, ' ')
  if (TESTS.has(whole)) return true
  const names = whole.split(/[()[\],+&/]|\band\b/).map(name => name.trim()).filter(Boolean)
  return names.length > 0 && names.every(name => TESTS.has(name))
}
/** "Salmonella typhi O 1:80". An O or an A elsewhere may be a blood group. */
const SALMONELLA = /\b(?:salmonella |s\. ?)?(?:para)?typhi(?: [abc])?(?:[ -][oh])?\b/g
const FALCIPARUM = /\bp\. ?falciparum\b/g
/** A yes or a no to a test that isn't named, or only as "HB" or "PG": hepatitis B and pregnancy are written that way too. */
const NAMED = /\b(?:malaria(?: parasites?)?(?: rapid)?(?: diagnostic)?|widal) tests?\b/g
const UNNAMED = /\b(?:hb|pg|tests?)\b[^a-z]*(?:and\b[^a-z]*)?(?:pos|neg|not|nil|no|none|present|absent|detected|seen)/
/** "7.1g/dL", "No malaria parasites seen": nothing private in it, and every word on the list. A number alone has none. */
function everydayWords({ value, unit, range }: SlipLine): boolean {
  const text = [value, unit, range].filter(Boolean).join(' ; ').normalize('NFKC').toLowerCase()
  if (PRIVATE_WORDS.test(text) || GENOTYPE_ALONE.test(value.normalize('NFKC'))) return false
  if (UNNAMED.test(text.replace(NAMED, ' '))) return false
  const words = text.replace(SALMONELLA, ' ').replace(FALCIPARUM, ' ').match(/[\p{L}\p{M}\p{N}]*[\p{L}\p{M}][\p{L}\p{M}\p{N}]*/gu) ?? []
  return words.every(word => WORDS.has(word.replace(/^\p{N}+/u, '')))
}

export const CRITICAL_ON_PAPER = 'Needs a doctor now: on paper, and call the patient.'
export const CHILD_ON_PAPER = 'Under 18: on paper only. Hand it to their parent or guardian, in private.'
export const PRIVATE_ON_PAPER = 'On paper only. Hand it to the patient, in private.'

const isCritical = (lines: readonly SlipLine[], critical: boolean) => critical || lines.some(line => line.flag === 'critical_candidate')
/**
 * Whether these results are for the patient alone, or for the adult with a child: nobody else collects the paper. So is everything
 * that isn't known to be an everyday result, that of somebody whose age nobody knows, and a child's that needs a doctor now. An
 * adult's may be collected, and the patient is called all the same.
 */
export const forThemAlone = (ageYears: number | null, lines: readonly SlipLine[], critical = false): boolean =>
  !(ageYears !== null && (ageYears >= 18 || !isCritical(lines, critical))) || !lines.every(line => everydayTest(line.test) && everydayWords(line))

/** Why these results don't leave as a file, in the words the page says it with; null where they may. An age nobody knows may be a child's. `critical`: there is a call to make about it. */
export function onPaperOnly(ageYears: number | null, lines: readonly SlipLine[], critical = false): string | null {
  if (isCritical(lines, critical)) return CRITICAL_ON_PAPER
  if (ageYears === null) return PRIVATE_ON_PAPER
  if (!(ageYears >= 18)) return CHILD_ON_PAPER
  return lines.every(line => everydayTest(line.test) && everydayWords(line)) ? null : PRIVATE_ON_PAPER
}
