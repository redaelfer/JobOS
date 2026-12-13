import { foldRole, advertisedWork } from './role-families.js';
import { isInternshipOffer } from './job-exclusions.js';
import { isMoroccoLocation } from './indeed-policy.js';

export const studentDefaults = {
  searchDomains: 'Réseaux, Systèmes et infrastructure, Télécommunications, Cybersécurité, Cloud, DevOps',
  searchLevel: 'Internship', searchLocation: 'Morocco', searchMaxAgeDays: 30, searchIncludeReview: true,
  searchExclude: 'senior, lead, manager, responsable, confirmé, expert',
  indeedOpportunityScope: 'preferences', indeedSearchMode: 'browser'
};

const fields = [
  { domain: /\b(?:reseaux?|networks?|networking)\b/, fr: 'réseaux', en: 'network engineering',
    signal: /\b(?:reseaux?|networks?|networking|routage|routing|switching|commutation|vlan|bgp|ospf|tcp\/ip|lan|wan|sd-wan|ccna|cisco|fortinet|firewalls?|pare-feu|wi-fi|vpn|noc)\b/ },
  { domain: /\b(?:systemes?|systems?|infrastructures?|sysadmin)\b/, fr: 'systèmes et réseaux', en: 'IT infrastructure',
    signal: /\b(?:systemes? (?:et reseaux|informatiques?|linux|windows)|(?:administrateur|ingenieur) (?:de )?systemes?|(?:stage|stagiaire|pfe) (?:en )?systemes?\s*$|systems? (?:administrat\w*|engineer\w*)|administration (?:des? )?systemes?|sysadmin|infrastructure (?:it|informatique)|it infrastructure|serveurs?|windows server|active directory|vmware|virtualisation|virtualization|proxmox|hyper-v)\b/ },
  { domain: /\b(?:telecom\w*|radio)\b/, fr: 'télécom', en: 'telecommunications',
    signal: /\b(?:telecom\w*|fibre optique|fiber optics?|ftth|lte|[45]g|radiofrequence|reseau radio|ran radio)\b/ },
  { domain: /\b(?:cyber\w*|soc|securite|security)\b/, fr: 'cybersécurité', en: 'cybersecurity',
    signal: /\b(?:cyber\b|cyber[ -]?(?:security|securite|defen[cs]e)|securite (?:des? )?(?:reseaux?|systemes?|informatique|si|cloud)|(?:information|network|cloud|it) security|soc|siem|edr|soar|pentest\w*|penetration testing|iam|threat detection|analyse de vulnerabilites|iso 27001)\b/ },
  { domain: /\b(?:cloud|aws|azure|gcp)\b/, fr: 'cloud', en: 'cloud infrastructure',
    signal: /\b(?:cloud|aws|azure|gcp|openstack|terraform|infrastructure as code)\b/ },
  { domain: /\b(?:devops|sre|automatisation|automation)\b/, fr: 'DevOps', en: 'DevOps',
    signal: /\b(?:devops|devsecops|sre|ansible|kubernetes|terraform|jenkins|ci[ /-]?cd|gitlab ci|automatisation (?:des? )?(?:infrastructures?|reseaux?))\b/ }
];
export function studentQueries(domain) {
  const field = fields.find(f => f.domain.test(foldRole(domain)));
  const fr = field?.fr || domain, en = field?.en || domain;
  return ['PFE ' + fr, 'stage ' + fr, en + ' internship', 'stage de fin d’études ' + fr, 'final year ' + en + ' intern',
    ...(fr === 'cybersécurité' ? ['stage PFE SOC', 'stage sécurité informatique'] : [])];
}

// A PFE in the applicant's history is not an offer for a PFE.
const finalYear = /\bp[. -]?f[. -]?e\b|\b(?:stage|projet)s? (?:de )?fin (?:d['’ ]?|des? )etudes?\b|\b(?:final[ -]year|graduation|end[ -]of[ -]studies)\b.{0,45}\b(?:interns?(?:ship)?|project|placement)\b|\binternship (?:for )?final[ -]year\b/;
export function internshipKind(job) {
  // Contract labels often precede “Vos missions”. Only the technical evidence
  // is scoped to the duties section, so the contract itself stays visible.
  const title = foldRole(job.title), work = foldRole(job.description);
  if (/\b(?:cdi|cdd|permanent position|permanent contract)\b/.test(title) && !/\b(?:stage|stagiaire|internship)\b/.test(title)) return '';
  if (finalYear.test(title)) return 'pfe';
  const promotion = work.replace(/\bp\.f\.e\.?/g, 'pfe').split(/[\n;!?]|[.]\s+/).filter(line =>
    !/\b(?:precedent\w*|anterieur\w*|lors de (?:votre|ton|mon) (?:stage|pfe)|stage (?:de fin d['’]etudes |pfe )?(?:apprecie|souhaite|exige|effectue|realise)|pfe (?:apprecie|souhaite|exige|effectue|realise)|(?:internship|pfe) experience|experience (?:acquise |realisee )?(?:lors|pendant)|deja effectue|avoir effectue|experience (?:en |de )?stage|previous|prior|past|completed|during your|apres (?:un |votre )?(?:pfe|stage))\b/.test(line));
  if (promotion.some(line => finalYear.test(line) && /^(?:\s*(?:pfe|stage|projet|final.year|graduation|contrat|type de (?:stage|contrat)|contract type|job type|employment type))\b|\b(?:propos\w*|offr\w*|recrut\w*|recherch\w*|rejoignez|votre stage|ce stage|offre de stage|en stage|stagiaires?|interns?(?:ship)?|hiring|seeking|looking for|sujet de stage)\b/.test(line.trim()))) return 'pfe';
  if (promotion.some(line => /\b(?:proposons|propose|offrons|offre|recrutons|recrute) (?:un |des |en )?stages?\b/.test(line))) return 'other';
  if (isInternshipOffer({ title, description: promotion.join('\n') })) return 'other';
  return '';
}
const invalidTitle = /\b(?:marketing|community manager|reseaux? sociaux|social media|communication|commerciale?|sales|vendeur|recrutement rh|talent acquisition|human resources|finance|electri\w*|genie civil|travaux publics|plomberie|distribution d'eau)\b/;
const technicalAction = /\b(?:configur\w*|administr\w*|securis\w*|deploy\w*|deploi\w*|maint\w*|install\w*|supervis\w*|monitor\w*|design\w*|implement\w*|conception|concevoir|gerer|automati\w*|analys\w*|analyz\w*|support|troubleshoot\w*|migr\w*|audit\w*|detect\w*|investig\w*|integr\w*|mettre en place|mise en place|optimis\w*|optimiz\w*)\b/;
const stripNoise = s => s.replace(/\b(?:reseaux? (?:sociaux|social|de distribution|de vente|de partenaires|electriques?|d'eau|de magasins)|social networks?|professional network|neural networks?|network of|networking events?|cloud marketing)\b/g, '');
export function studentDomainMatch(job, domains) {
  const title = foldRole(job.title);
  if (invalidTitle.test(title)) return false;
  const chosen = fields.filter(f => domains.some(domain => f.domain.test(foldRole(domain))));
  const work = stripNoise(advertisedWork(job.description));
  return chosen.some(f => f.signal.test(stripNoise(title)) ||
    work.split(/[\n.!?;]/).some(line => technicalAction.test(line) && f.signal.test(line)));
}
export const customDomains = domains => domains.filter(domain => !fields.some(f => f.domain.test(foldRole(domain))));
export function studentLocation(job, preferences) {
  if (!/^(?:maroc|morocco)$/i.test(preferences.location?.trim())) return true;
  const location = (job.location || '').trim();
  if (isMoroccoLocation(location)) return true;
  if (!location && preferences.indeedLocalSearch) {
    const warning = 'Morocco search only. Posting location unconfirmed.';
    if (!job.evidence?.includes(warning)) job.evidence = [job.evidence, warning].filter(Boolean).join(' ');
    return true;
  }
  return false;
}
