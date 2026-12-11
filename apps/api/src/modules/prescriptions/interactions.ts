/**
 * Basic drug-interaction screening shown to the pharmacist during review.
 *
 * IMPORTANT: this is a small, hand-curated rule set covering common high-risk pairs. It is a
 * reminder, not a clinical decision-support system, and never replaces the pharmacist's
 * professional judgment. For production, plug in a maintained interaction database (e.g. a
 * licensed drug-knowledge API) behind `checkInteractions()`.
 */

interface Rule {
  a: string[];
  b: string[];
  severity: 'major' | 'moderate';
  message: string;
}

const NSAIDS = ['ibuprofen', 'diclofenac', 'naproxen', 'aspirin', 'acetylsalicylic acid', 'meloxicam', 'indomethacin', 'piroxicam', 'ketoprofen'];
const SSRIS = ['fluoxetine', 'sertraline', 'paroxetine', 'citalopram', 'escitalopram'];
const NITRATES = ['nitroglycerin', 'glyceryl trinitrate', 'isosorbide dinitrate', 'isosorbide mononitrate'];
const ACEI_ARB = ['lisinopril', 'enalapril', 'captopril', 'ramipril', 'losartan', 'valsartan', 'telmisartan'];
const STATINS_CYP3A4 = ['simvastatin', 'atorvastatin', 'lovastatin'];
const MACROLIDES = ['clarithromycin', 'erythromycin'];

const RULES: Rule[] = [
  { a: ['warfarin', 'acenocoumarol'], b: NSAIDS, severity: 'major', message: 'Anticoagulant + NSAID/aspirin: increased bleeding risk.' },
  { a: ['sildenafil', 'tadalafil', 'vardenafil'], b: NITRATES, severity: 'major', message: 'PDE-5 inhibitor + nitrate: risk of severe hypotension. Contraindicated.' },
  { a: STATINS_CYP3A4, b: MACROLIDES, severity: 'major', message: 'Statin + macrolide (CYP3A4 inhibition): risk of myopathy / rhabdomyolysis.' },
  { a: ['methotrexate'], b: ['trimethoprim', 'sulfamethoxazole', 'co-trimoxazole', 'sulfamethoxazole/trimethoprim'], severity: 'major', message: 'Methotrexate + trimethoprim: risk of bone-marrow toxicity.' },
  { a: ['tramadol'], b: SSRIS, severity: 'major', message: 'Tramadol + SSRI: risk of serotonin syndrome and seizures.' },
  { a: ACEI_ARB, b: ['spironolactone', 'potassium chloride', 'amiloride', 'eplerenone'], severity: 'moderate', message: 'ACE inhibitor/ARB + potassium-sparing agent: risk of hyperkalaemia.' },
  { a: ['ciprofloxacin', 'levofloxacin', 'doxycycline', 'tetracycline'], b: ['ferrous sulfate', 'calcium carbonate', 'magnesium hydroxide', 'aluminium hydroxide', 'zinc sulfate'], severity: 'moderate', message: 'Antibiotic absorption reduced by iron/calcium/antacids: separate doses by at least 2 hours.' },
  { a: ['metronidazole', 'tinidazole'], b: ['warfarin'], severity: 'major', message: 'Metronidazole increases warfarin effect: bleeding risk; monitor INR.' },
  { a: ['rifampicin', 'rifampin'], b: ['ethinylestradiol', 'levonorgestrel', 'norethisterone'], severity: 'major', message: 'Rifampicin reduces hormonal contraceptive efficacy.' },
  { a: ['artemether', 'artemether/lumefantrine', 'artemether-lumefantrine'], b: ['erythromycin', 'clarithromycin', 'ketoconazole', 'amiodarone'], severity: 'moderate', message: 'Artemether-lumefantrine + QT-prolonging / CYP3A4 inhibitor: QT prolongation risk.' },
];

export interface InteractionWarning {
  severity: 'major' | 'moderate';
  drugs: [string, string];
  message: string;
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

function matches(name: string, list: string[]) {
  const n = norm(name);
  return list.some((x) => n === x || n.includes(x));
}

/**
 * Check every pair in `current` (this order) and between `current` and `history` (the
 * customer's other recent purchases). Inputs are generic names.
 */
export function checkInteractions(current: string[], history: string[] = []): InteractionWarning[] {
  const out: InteractionWarning[] = [];
  const seen = new Set<string>();
  const pairs: Array<[string, string]> = [];
  for (let i = 0; i < current.length; i++) {
    for (let j = i + 1; j < current.length; j++) pairs.push([current[i], current[j]]);
    for (const h of history) pairs.push([current[i], h]);
  }
  for (const [x, y] of pairs) {
    for (const r of RULES) {
      const hit = (matches(x, r.a) && matches(y, r.b)) || (matches(y, r.a) && matches(x, r.b));
      if (!hit) continue;
      const key = [norm(x), norm(y)].sort().join('|') + r.message;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ severity: r.severity, drugs: [x, y], message: r.message });
    }
  }
  // Therapeutic duplication: two NSAIDs, two SSRIs, or the same generic twice.
  const dupGroups: Array<[string, string[]]> = [['NSAID', NSAIDS], ['SSRI', SSRIS]];
  for (const [label, group] of dupGroups) {
    const found = [...new Set(current.filter((d) => matches(d, group)).map(norm))];
    if (found.length > 1) out.push({ severity: 'moderate', drugs: [found[0], found[1]], message: `Therapeutic duplication: more than one ${label}.` });
  }
  const counts = new Map<string, number>();
  for (const d of current.map(norm)) counts.set(d, (counts.get(d) ?? 0) + 1);
  for (const [d, n] of counts) if (n > 1) out.push({ severity: 'moderate', drugs: [d, d], message: 'Same active ingredient appears more than once.' });
  return out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'major' ? -1 : 1));
}
