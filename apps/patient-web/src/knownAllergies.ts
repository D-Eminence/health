/**
 * The names the front of the Health ID card knows: medicines, foods, latex, stings and what touches the skin or is breathed in.
 * The first allergy stands there only where it starts with one of them (firstAllergy.ts), as a list of the words that say
 * "none" can never have them all. Any other word leads to "See list", which costs a tap and hides nothing: so a name may be
 * missing here, and a word that could also say "no" in some language must be (PAS, a medicine, is "pas", French for "not").
 *
 * Medicines: the national list of essential medicines and the brands checked against the public register, as hid-system's
 * ocr-worker has them (drug-list.ts, brand-names.ts), the short names and classes of its allergy check, and others sold here.
 * In one word, as they are looked for: "sea food" and "sea-food" are "seafood". A plural is found by its singular.
 */
const MEDICINES = `
penicillin pcn betalactam cephalosporin cephalosporine carbapenem sulfonamide sulphonamide nonsteroidal antiinflammatory quinolone fluoroquinolone macrolide antibiotic antimalarial antifungal antihistamine antidepressant
anticonvulsant anaesthetic anesthetic anaesthesia anesthesia multivitamin halothane isoflurane sevoflurane ketamine propofol bupivacaine lidocaine lignocaine prilocaine procaine novocaine xylocaine atropine clonidine diazepam
midazolam morphine promethazine atracurium neostigmine pancuronium suxamethonium vecuronium dexamethasone epinephrine adrenaline hydrocortisone chlorpheniramine chlorphenamine loratadine cetirizine prednisolone prednisone
cinnarizine diphenhydramine carbamazepine clonazepam ethosuximide phenytoin pregabalin gabapentin valproate topiramate phenobarbital phenobarbitone paraldehyde acetylcysteine nacetylcysteine flumazenil methionine naloxone
phytomenadione desferrioxamine dimercaprol metronidazole tinidazole secnidazole diloxanide albendazole diethylcarbamazine ivermectin praziquantel mebendazole pyrantel levamisole ampicillin amoxicillin amoxycillin amoxicilin
clavulanic clavulanate benzathine benzylpenicillin cefixime ceftriaxone cefuroxime cefpodoxime cephalexin cefalexin chloramphenicol ciprofloxacin clarithromycin clindamycin lincomycin cloxacillin flucloxacillin doxycycline
erythromycin gentamicin gentamycin levofloxacin nitrofurantoin ofloxacin norfloxacin phenoxymethylpenicillin piperacillin tazobactam sulfamethoxazole sulphamethoxazole trimethoprim cotrimoxazole cotrim tetracycline
oxytetracycline ceftazidime meropenem imipenem vancomycin azithromycin chlortetracycline neomycin bacitracin amphotericin griseofulvin clotrimazole ketoconazole fluconazole miconazole nystatin terbinafine natamycin dapsone
clofazimine rifampicin rifampin nalidixic artemether lumefantrine artesunate amodiaquine pyronaridine dihydroartemisinin piperaquine quinine quinidine chloroquine atovaquone proguanil mefloquine halofantrine sulfadoxine
sulphadoxine pyrimethamine primaquine hydroxychloroquine pentamidine suramin ethambutol isoniazid pyrazinamide rifabutin streptomycin amikacin bedaquiline capreomycin cycloserine ethionamide linezolid moxifloxacin kanamycin
thioacetazone aciclovir acyclovir nevirapine efavirenz abacavir lamivudine zidovudine lopinavir ritonavir atazanavir darunavir dolutegravir tenofovir entecavir sofosbuvir ribavirin ergotamine ibuprofen paracetamol
acetaminophen sumatriptan propranolol azathioprine bleomycin carboplatin cisplatin cyclophosphamide docetaxel doxorubicin fluorouracil hydroxyurea hydroxycarbamide imatinib methotrexate oxaliplatin paclitaxel rituximab
tamoxifen trastuzumab vincristine tacrolimus erythropoietin heparin enoxaparin tranexamic warfarin dabigatran rivaroxaban bisoprolol diltiazem isosorbide amiodarone verapamil amiloride amlodipine atenolol bendrofluazide
captopril enalapril hydrochlorothiazide hydralazine indapamide labetalol lisinopril ramipril losartan valsartan methyldopa nifedipine nimodipine telmisartan carvedilol digoxin dobutamine dopamine furosemide frusemide
metoprolol spironolactone torasemide aspirin acetylsalicylic salicylate salicylic clopidogrel alteplase streptokinase atorvastatin simvastatin rosuvastatin mannitol acetazolamide triamcinolone tretinoin mupirocin betamethasone
clobetasol calamine permethrin metoclopramide ondansetron domperidone omeprazole esomeprazole rabeprazole pantoprazole lansoprazole ranitidine cimetidine famotidine bisacodyl lactulose loperamide diphenoxylate hyoscine
docusate cyclizine testosterone progesterone oestrogen estrogen levonorgestrel glibenclamide gliclazide glimepiride metformin vildagliptin sitagliptin pioglitazone carbimazole propylthiouracil levothyroxine thyroxine oxytocin
ergometrine misoprostol mifepristone budesonide ipratropium salbutamol salmeterol beclometasone beclomethasone fluticasone montelukast aminophylline theophylline xylometazoline ketotifen bicarbonate benzhexol amitriptyline
imipramine fluoxetine sertraline clomipramine chlorpromazine fluphenazine haloperidol risperidone olanzapine quetiapine levodopa buprenorphine methadone dihydrocodeine cocodamol fentanyl pethidine tramadol pentazocine
oxycodone allopurinol colchicine diclofenac aceclofenac febuxostat ketoprofen naproxen piroxicam meloxicam celecoxib etoricoxib indomethacin indometacin mefenamic ketorolac metamizole dipyrone phenylbutazone leflunomide
baclofen orphenadrine methocarbamol tizanidine tetracaine timolol pilocarpine sildenafil tadalafil tamsulosin finasteride riboflavin thiamine nicotinamide cyanocobalamin pyridoxine plasil flagyl augmentin rocephin zinnat
amoxil ampiclox septrin septrine bactrim panadol coartem fansidar daraprim lasix voltaren voltarol glucophage norvasc adalat buscopan valium phenergan piriton ventolin postinor lonart amatem lumartem palaxin alaxin camosunate
camoquin camoquine ciprotab tarivid tavanic zithromax meronem mixtard actrapid lantus novorapid humulin diamicron amaryl galvus aldomet zestril micardis lipitor plavix motilium zofran imodium dulcolax tegretol epilim lyrica
risperdal largactil cataflam celebrex fortwin clarityne seretide pulmicort diflucan canesten daktarin lamisil zentel cytotec depoprovera proviron diprivan concor ospamox loxagyl nurofen olfen orelox dalacin dermovate pariet
natrilix betaloc topamax lofnac clavulin amoksiklav amoxiclav coamoxiclav orbenin floxapen penbritin unasyn tazocin keflex brufen felvin feldene ponstan ponstel indocid toradol arcoxia naprosyn tramal maloxine amalar laridox
novalgin analgin alabukun sudrex paludrine nivaquine resochin malarone emzor benylin actifed aboniki gestid gaviscon amoxi amox ampi cipro diclo pcm genta doxy erythro azithro xpen crystapen procainepen penv peng artemisinin
ibuprophen flagil
`.trim().split(/\s+/)
/** The rest: groups of medicines, foods, and what touches the skin, stings or is breathed in. */
const KNOWN = new Set([...MEDICINES, ...`
antimalaria sulfa sulpha sulfur sulphur sulfate sulphate nsaid steroid opioid opiate statin painkiller analgesic contraceptive chemotherapy antiretroviral arv vaccine vaccination immunisation immunization injection infusion transfusion
tablet capsule syrup suppository ointment cream lotion eyedrop herb herbal herbs agbo agbojedi vitamin mineral supplement magnesium charcoal gluconate methylene protamine ferrous iron folic dextran nitrate benzoyl gentian zinc
aluminium paraffin senna glucose insulin iodine iodide potassium sodium calcium lithium codeine ascorbic retinol mobic boska procold vicks robb andrews hepatitisb tetanus antitetanus rabies antivenom antisnake serum contrast
gadolinium dye henna laali haemaccel gelatin gelatine plasma bloodtransfusion seafood fish crayfish stockfish catfish mackerel titus tilapia tuna sardine salmon croaker cod prawn shrimp crab lobster shellfish periwinkle oyster
squid octopus snail clam mussel calamari banda egg eggyolk eggwhite milk dairy lactose cheese wara yoghurt yogurt butter margarine icecream nono fura kunu whey casein soy soya soybean soyabean soymilk tofu awara peanut
groundnut nut treenut cashew cashewnut almond walnut hazelnut pistachio pecan macadamia coconut kolanut bitterkola tigernut tigernuts sesame beniseed wheat gluten flour semovita semolina bread biscuit cake noodle spaghetti
pasta macaroni indomie oat barley rye maize corn millet sorghum guineacorn ogi akamu pap rice beans bean cowpea akara kosai moimoi moinmoin ewa gbegiri lentil chickpea pea yam cocoyam cassava garri gari fufu eba amala tuwo
pounded plantain potato potatoes okra okro egusi melon ogbono banga afang edikaikong oha onugbu bitterleaf ugu waterleaf spinach efo ewedu vegetable lettuce cabbage carrot cucumber tomato tomatoes onion garlic ginger pepper
curry thyme nutmeg cinnamon maggi knorr seasoning msg monosodium ajinomoto spice salt sugar honey chocolate cocoa coffee caffeine tea zobo alcohol beer wine spirit gin malt maltina coke cola juice fruit orange lemon lime
citrus mango pineapple pawpaw papaya banana apple grape strawberry strawberries berry berries kiwi avocado pear guava soursop watermelon udara agbalumo peach plum cherry cherries mustard celery mushroom vinegar yeast colouring
coloring colour color colourant tartrazine preservative sulfite sulphite additive nutella custard suya meat beef goat goatmeat pork bacon ham chicken turkey duck mutton lamb liver kidney ponmo kpomo shaki nkwobi bushmeat
redmeat palmoil palmwine oil okpa kulikuli nectarine nettle okazi dundun alligatorpepper latex rubber glove condom plaster adhesive bandage elastoplast tape micropore nickel metal jewellery jewelry gold silver copper chrome
cobalt leather denim wool nylon polyester cotton perfume perfumes fragrance scent deodorant bodyspray cologne soap detergent bleach hypo jik omo disinfectant dettol izal chlorine ammonia chlorhexidine savlon povidone betadine
lanolin paraben shampoo relaxer hairdye haircream nailpolish hairspray spray nivea listerine makeup cosmetic cosmetics lipstick sunscreen talc powder toothpaste formalin formaldehyde paint varnish petrol kerosene diesel
solvent cement chemical insecticide pesticide sniper raid rambo mosquitocoil camphor mothball naphthalene incense smoke cigarette tobacco fume exhaust gas bee wasp hornet ant soldierant insect mosquito mosquitoes bedbug tick
flea spider scorpion snake caterpillar sting bite venom dust harmattan housedust dustmite mite pollen grass weed flower flowers tree plant hay hayfever mould mold fungus fungi mildew damp cold heat sun sunlight sunshine water
rain sweat weather cat dog cow horse rabbit rat mouse cockroach bird feather pigeon fowl animal pet fur dander hair gnut oralrehydration
`.trim().split(/\s+/)])

/** How the names of many medicines end: "-cillin", "-floxacin", "-prazole". None of them ends a word for "no". */
const MEDICINE_ENDING = new RegExp(`^\\p{L}{3,}(?:${['cill?ine?', 'm[iy]cine?', 'floxacine?', 'cyclines?', '(?:az|im|id)ole', 'oquine?', 'profen', '[ao]caine', 'olol', '[aio]pril', 'sartan', 'vastatin', 'dipine', 'asone', 'isone', 'olone',
  '(?:am|az|th|tad)azine', 'amide', '[aeo]vir', 'vudine', 'u?mab', 'oxicam', 'coxib', 'triptan', 'setron', 'gliptin', 'gliflozin', 'thiazide', 'barbit(?:al|one)', 'azepam', 'azolam', 'penem', 'parin', 'platin'].join('|')})s?$`, 'u')
/** The same for how they begin: "cef-", "sulfa-". */
const MEDICINE_START = /^(?:cef[adeioptu]|cephal(?:ex|or|oth|os)|cephra|sul(?:f|ph)a(?!t))\p{L}{3,}$/u

/** What may stand before the name and says neither yes nor no: "Severe reaction to penicillin", "Raw eggs", "1. Latex". */
const BEFORE_IT = new RegExp(`^(?:${[
  'al{1,2}er?g(?:y|ies|ic)', 'react(?:s|ed|ing|ions?)?', 'sensitiv(?:e|ity|ities)', 'intoleran(?:t|ces?)', 'avoid(?:s|ed|ing)?', 'drugs?', 'foods?', 'medicines?', 'medications?', 'medical', 'meds?', 'environment(?:al)?', 'history', 'patient', 'pt',
  'my', 'me', 'i', 'im', 'he', 'she', 'am', 'is', 'are', 'was', 'were', 'got', 'get', 'gets', 'have', 'has', 'had', 'gives?', 'dey', 'the', 'a', 'an', 'of', 'for', 'from', 'to', 'with', 'by', 'in', 'on', 'after', 'when', 'like', 'such', 'as', 'all', 'some', 'any', 'every', 'most', 'many',
  'severe(?:ly)?', 'serious(?:ly)?', 'bad(?:ly)?', 'strong(?:ly)?', 'mild(?:ly)?', 'slight(?:ly)?', 'moderate', 'very', 'extreme(?:ly)?', 'anaphyla(?:xis|ctic)', 'shock', 'rash(?:es)?', 'hives', 'itch(?:y|ing)?', 'swelling', 'swollen', 'fits?', 'asthma', 'stung', 'bitten',
  'tak(?:e|es|ing)', 'us(?:e|es|ing)', 'eat(?:s|ing)?', 'drink(?:s|ing)?', 'touch(?:es|ing)?', 'smell(?:s|ing)?', 'raw', 'fresh', 'cooked', 'fried', 'roasted', 'boiled', 'smoked', 'dried', 'dry', 'frozen', 'canned', 'tinned', 'spicy', 'hot', 'warm', 'sweet', 'sour', 'bitter',
  'red', 'white', 'black', 'green', 'yellow', 'brown', 'local', 'native', 'wild', 'soft', 'hard', 'sea', 'ground', 'tree', 'baby', 'body', 'shea', 'xray', 'dental', 'nail', 'clothing', 'bathing', 'products?', '[1-9]\\d?',
].join('|')})$`, 'u')

/** One slip of the finger in a longer name: a letter too many, too few or another, or two the wrong way round. Never in its first. */
function oneSlip(a: string, b: string): boolean {
  let start = 0, end = 0
  while (start < a.length && a[start] === b[start]) start += 1
  while (end < Math.min(a.length, b.length) - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1
  const left = a.slice(start, a.length - end), right = b.slice(start, b.length - end)
  return start > 0 && (left.length <= 1 && right.length <= 1 || left.length === 2 && left === [...right].reverse().join(''))
}
/** Only a longer medicine's name: an ordinary word is too near to another ("feather" and "father"). */
const LONG = 7
const longNames = MEDICINES.filter(name => name.length >= LONG)
function known(word: string): boolean {
  const one = word.length > 3 ? word.replace(/s$/, '') : word
  return KNOWN.has(word) || KNOWN.has(one) || MEDICINE_ENDING.test(word) || MEDICINE_START.test(word)
    || (one.length >= LONG - 1 && longNames.some(name => Math.abs(name.length - one.length) <= 1 && oneSlip(one, name)))
}

/** Whether a text names a known allergy at its start: nothing before the name but words that say neither yes nor no. */
export function startsWithKnownAllergy(text: string): boolean {
  const words = text.normalize('NFKD').replace(/[\p{M}\p{Cf}'’]/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at]!, next = words[at + 1]
    // "Ground nut", "P-Alaxin", "X-ray dye".
    if (known(word) || (next !== undefined && (KNOWN.has(word + next) || KNOWN.has((word + next).replace(/s$/, ''))))) return true
    if (next !== undefined && BEFORE_IT.test(word + next)) { at += 1; continue }
    if (!BEFORE_IT.test(word)) return false
  }
  return false
}
