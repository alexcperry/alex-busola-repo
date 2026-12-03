/** Deterministic evidence extraction, never a request-matched booking quote.
 * Search snippets are deliberately not an input. Full public page content only.
 */
import type { Category } from '@/lib/contract';
import type { PublicPage } from '@/lib/firecrawl-page';

export interface WebPriceEvidence {
  kind: 'web_observed'; sourceUrl: string; sourceTitle: string; observedAt: string;
  excerpt: string; amount: number; currency: string; basis: string;
  isFromPrice: boolean; matchesRequest: false; taxes: 'included' | 'excluded' | 'unknown';
}
export interface ObservedProduct { title: string; evidence: WebPriceEvidence }
const currencies = new Set(['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'NZD', 'SGD', 'HKD', 'CHF', 'JPY', 'CNY', 'INR', 'AED', 'SAR', 'TRY', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'BRL', 'MXN', 'ZAR', 'THB', 'IDR', 'MYR', 'KRW', 'TWD', 'PHP', 'VND', 'ILS', 'QAR', 'KWD', 'BHD', 'OMR']);
const currencySymbol: Record<string, string> = { '€': 'EUR', '£': 'GBP', 'US$': 'USD', 'C$': 'CAD', 'A$': 'AUD', 'NZ$': 'NZD', 'S$': 'SGD', 'HK$': 'HKD', '₹': 'INR' };
const categoryWords: Record<Category, RegExp> = {
  hotel: /\b(?:hotel|resort|inn|lodge|hostel|apartment|villa|guesthouse|accommodation|suite)\b/i,
  flight: /\b(?:flight|airfare|airline|airways|one.way|round.trip)\b/i,
  yacht: /\b(?:yacht|sailboat|catamaran|boat charter)\b/i,
  cruise: /\b(?:cruise|sailing|voyage)\b/i,
  private_jet: /\b(?:jet|private flight|air charter)\b/i,
  helicopter: /\b(?:helicopter|heli|rotor)\b/i,
  transfer: /\b(?:transfer|shuttle|chauffeur|airport taxi)\b/i,
  car_rental: /\b(?:car rental|rent.a.car|rental car|vehicle hire|car hire)\b/i,
  ground_transport: /\b(?:train|rail|bus|coach|taxi|shuttle|transfer)\b/i,
  activity: /\b(?:tour|ticket|admission|museum|experience|activity|cruise|excursion|workshop)\b/i,
};
const productTypes = new Set(['Product', 'Service', 'Hotel', 'HotelRoom', 'LodgingBusiness', 'Accommodation', 'TouristTrip', 'Trip', 'Flight', 'Event', 'TouristAttraction', 'RentalCarReservation']);
const badTitle = /\b(?:best \d+|top \d+|best hotels|cheapest hotels|travel guide|budget guide|how to|tips for|travel news|average cost|cost of living|review|blog|roundup|average price)\b/i;
const feesOnly = /\b(?:deposit|damage waiver|resort fee|cleaning fee|service fee|booking fee|parking|breakfast|insurance|cancellation fee|tax only|taxes only|discount|save|savings|was|previously|membership|gift card|donation|merchandise)\b/i;
const object = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const types = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === 'string').map(v => v.replace(/^https?:\/\/schema.org\//, ''));
const clean = (value: string) => value.replace(/\s+/g, ' ').trim();

/** Currency-labeled amounts only; no budget currency inference or rounding. */
export function explicitAmount(value: unknown, currency: string): number | null {
  if (!currencies.has(currency)) return null;
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 && value <= 1e9 ? value : null;
  if (typeof value !== 'string' || value.length > 35) return null;
  const raw = value.trim().replace(/[\u00a0\u202f]/g, ' ');
  let normalized: string;
  if (/^\d+(?:\.\d{1,2})?$/.test(raw)) normalized = raw;
  else if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(raw) && raw.includes('.')) normalized = raw.replace(/,/g, '');
  else if (/^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(raw)) normalized = raw.replace(/\./g, '').replace(',', '.');
  else if (/^\d+,\d{1,2}$/.test(raw)) normalized = raw.replace(',', '.');
  else if (/^\d{1,3}(?: \d{3})+(?:[.,]\d{1,2})?$/.test(raw)) normalized = raw.replace(/ /g, '').replace(',', '.');
  else if (['KWD', 'BHD', 'OMR'].includes(currency) && /^\d+\.\d{3}$/.test(raw)) normalized = raw;
  else return null; // ambiguous 1,234 or 1.234 is not guessed
  const amount = Number(normalized); return Number.isFinite(amount) && amount > 0 && amount <= 1e9 ? amount : null;
}
function basis(text: string): string {
  const units: string[] = [];
  for (const [pattern, label] of [[/\bper adult\b|\/adult\b/i, 'adult'], [/\bper child\b|\/child\b/i, 'child'], [/\bper person\b|\/person\b/i, 'person'], [/\bper room\b|\/room\b/i, 'room'], [/\bper night\b|\/night\b/i, 'night'], [/\bper day\b|\/day\b/i, 'day'], [/\bper hour\b|\/hour\b/i, 'hour'], [/\bper week\b|\/week\b/i, 'week']] as [RegExp, string][]) if (pattern.test(text)) units.push(label);
  if (units.length > 1) return units.map(unit => `per ${unit}`).join(' ');
  if (/\b(?:per|each|a|\/)(?:\s|-)*(?:night|room.night)\b|\/night\b/i.test(text)) return 'per night';
  if (/\bper adult\b/i.test(text)) return 'per adult';
  if (/\bper child\b/i.test(text)) return 'per child';
  if (/\bper person\b|\/person\b/i.test(text)) return 'per person';
  if (/\bper day\b|\/day\b/i.test(text)) return 'per day';
  if (/\bper hour\b|\/hour\b/i.test(text)) return 'per hour';
  if (/\bper week\b|\/week\b/i.test(text)) return 'per week';
  if (/\bone.way\b/i.test(text)) return 'one way';
  if (/\bround.trip\b|\breturn fare\b/i.test(text)) return 'round trip';
  if (/\bper (?:ticket|entry)\b/i.test(text)) return 'per ticket';
  return 'advertised price';
}
function taxStatus(text: string): WebPriceEvidence['taxes'] {
  if (/\b(?:excluding|excludes|before|plus) (?:(?:all|city|local|tourist) )?tax|(?:(?:city|local|tourist) )?tax(?:es)? (?:not included|excluded|extra)/i.test(text)) return 'excluded';
  if (/\b(?:including|includes|inclusive of) (?:all )?tax|tax(?:es)? included/i.test(text)) return 'included';
  return 'unknown';
}
function evidence(page: PublicPage, amount: number, currency: string, excerpt: string, unit: string, from: boolean, taxes: WebPriceEvidence['taxes']): WebPriceEvidence {
  return { kind: 'web_observed', sourceUrl: page.url, sourceTitle: page.title, observedAt: page.observedAt,
    excerpt: excerpt.slice(0, 900), amount, currency, basis: unit, isFromPrice: from, matchesRequest: false, taxes };
}
function parseStructured(page: PublicPage, category: Category): { products: ObservedProduct[]; ambiguous: boolean; article: boolean } {
  const products: ObservedProduct[] = []; let ambiguous = false; let article = false; let visited = 0;
  function offerFor(product: Record<string, unknown>, rawOffer: unknown) {
    const title = typeof product.name === 'string' ? clean(product.name).slice(0, 200) : '';
    const description = typeof product.description === 'string' ? product.description.slice(0, 500) : '';
    if (!title || badTitle.test(title) || feesOnly.test(title) || /\b(?:membership|gift shop|gift card|donation|merchandise|souvenir)\b/i.test(description) || !(categoryWords[category].test(`${title} ${description} ${types(product['@type']).join(' ')}`) || (category === 'hotel' && types(product['@type']).includes('HotelRoom')))) return;
    const offered = Array.isArray(rawOffer) ? rawOffer : [rawOffer];
    for (const raw of offered.slice(0, 20)) {
      const offer = object(raw); if (!offer) continue;
      if (types(offer['@type']).includes('AggregateOffer')) { ambiguous = true; continue; }
      if (!types(offer['@type']).includes('Offer')) continue;
      const spec = object(offer.priceSpecification);
      const validity = offer.priceValidUntil ?? spec?.validThrough ?? offer.validThrough;
      if (typeof validity === 'string' && (!Number.isFinite(Date.parse(validity)) || Date.parse(validity.length === 10 ? `${validity}T23:59:59.999Z` : validity) < Date.parse(page.observedAt))) { ambiguous = true; continue; }
      if (typeof offer.availability === 'string' && /(?:SoldOut|OutOfStock|Discontinued|InStoreOnly)$/i.test(offer.availability)) { ambiguous = true; continue; }
      const currency = typeof (offer.priceCurrency ?? spec?.priceCurrency) === 'string' ? String(offer.priceCurrency ?? spec?.priceCurrency).toUpperCase() : '';
      const rawPrice = offer.price ?? spec?.price;
      const amount = explicitAmount(rawPrice, currency); if (amount === null) continue;
      const offerText = [offer.name, offer.description, spec?.name, spec?.description, spec?.unitText].filter(v => typeof v === 'string').join(' ');
      if (feesOnly.test(offerText)) continue;
      const namedOffer = typeof offer.name === 'string' && offer.name.trim() ? clean(offer.name).slice(0, 100) : '';
      const productTitle = namedOffer && namedOffer !== title ? `${title} — ${namedOffer}` : title;
      const conditions = `${offerText} ${description}`;
      const excerpt = JSON.stringify({ name: product.name, ...(description ? { description } : {}), offer: { price: rawPrice, priceCurrency: currency,
        ...(validity ? { validThrough: validity } : {}), ...(offer.availability ? { availability: offer.availability } : {}),
        ...(offer.name ? { name: offer.name } : {}), ...(offer.description ? { description: offer.description } : {}),
        ...(spec ? { priceSpecification: spec } : {}) } });
      // VAT inclusion is not proof that city/local taxes or fees are included.
      const statedTax = taxStatus(conditions);
      const tax = statedTax === 'excluded' || spec?.valueAddedTaxIncluded === false ? 'excluded' : statedTax;
      products.push({ title: productTitle, evidence: evidence(page, amount, currency, excerpt, basis(conditions), /\b(?:from|starting (?:at|from))\b/i.test(conditions), tax) });
    }
  }
  function visit(value: unknown, depth = 0) {
    if (depth > 12 || ++visited > 600) { ambiguous = true; return; }
    if (Array.isArray(value)) { value.slice(0, 100).forEach(v => visit(v, depth + 1)); return; }
    const node = object(value); if (!node) return;
    const kind = types(node['@type']);
    if (kind.some(v => ['Article', 'BlogPosting', 'NewsArticle'].includes(v))) article = true;
    if (kind.some(v => productTypes.has(v)) && node.offers) offerFor(node, node.offers);
    if (kind.includes('Offer') && object(node.itemOffered)) offerFor(object(node.itemOffered)!, node);
    for (const key of ['@graph', 'mainEntity', 'itemListElement', 'item', 'hasPart', 'offers']) if (node[key]) visit(node[key], depth + 1);
  }
  const blocks = [...page.html.matchAll(/<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)].slice(0, 20);
  for (const match of blocks) { try { visit(JSON.parse(match[1])); } catch { /* Unsupported source markup remains discovery. */ } }
  return { products, ambiguous, article };
}
/** A bare dollar sign is usable only when a visible current-price control
 * identifies one selected currency. Arbitrary currency prose/scripts do not count.
 * This is a bounded HTML token walk, not execution or CSS visibility inference.
 */
export function selectedPriceCurrency(page: PublicPage): { code: string; label: string } | null {
  const html = page.html.slice(0, 600000).replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
  const stack: { tag: string; hidden: boolean }[] = [];
  const found = new Map<string, string>();
  const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
  const attribute = (tag: string, name: string) => {
    // Consume each complete quoted value before inspecting the next attribute;
    // aria-label-looking prose inside title/data attributes is not an attribute.
    const attributes = tag.replace(/^<\/?[\w:-]+/, '').replace(/\/?>$/, '');
    const tokens = /\s+([^\s=\/<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gy;
    let cursor = 0; let found = ''; let seen = false;
    while (cursor < attributes.length) {
      tokens.lastIndex = cursor;
      const match = tokens.exec(attributes);
      if (!match) return ''; // malformed attributes cannot establish currency
      if (match[1].toLowerCase() === name.toLowerCase()) {
        if (seen) return ''; // duplicate selected-label attributes are ambiguous
        seen = true;
        found = match[2] ?? match[3] ?? match[4] ?? '';
      }
      cursor = tokens.lastIndex;
      if (!attributes.slice(cursor).trim()) break;
    }
    return found;
  };
  const marksHidden = (markup: string) => /\s(?:hidden|inert)(?:\s|=|\/?>)/i.test(markup)
    || attribute(markup, 'aria-hidden').toLowerCase() === 'true' || /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(attribute(markup, 'style'));
  for (const token of html.matchAll(/<\/?([a-z][\w:-]*)\b[^>]*>/gi)) {
    const tag = token[1].toLowerCase(); const markup = token[0];
    if (markup.startsWith('</')) {
      const index = stack.map(item => item.tag).lastIndexOf(tag);
      if (index >= 0) stack.length = index;
      continue;
    }
    const hidden = !!stack.at(-1)?.hidden || marksHidden(markup);
    if (tag === 'button' && !hidden) {
      const label = clean(attribute(markup, 'aria-label'));
      const codes = [...label.matchAll(/\b[A-Z]{3}\b/g)].map(m => m[0]).filter(code => currencies.has(code));
      // The label must describe displayed prices, not a menu of possible currencies.
      if ((/^prices (?:shown )?in\s+/i.test(label)||/^currency:\s*(?:[$€£]\s*)?[A-Z]{3}$/i.test(label)) && codes.length === 1) {
        const tail = html.slice(token.index! + markup.length, token.index! + markup.length + 3000);
        const end = tail.search(/<\/button\s*>/i);
        const content = (end >= 0 ? tail.slice(0, end) : '').replace(/<svg\b[^>]*\baria-hidden=["']true["'][^>]*>[\s\S]*?<\/svg\s*>/gi,'');
        const hasHiddenChild = [...content.matchAll(/<[^>]+>/g)].some(token => marksHidden(token[0]));
        const visibleText = !hasHiddenChild ? clean(content.replace(/<[^>]+>/g, '')) : '';
        if (new RegExp(`\\b${codes[0]}\\b`).test(visibleText)) found.set(codes[0], label);
      }
    }
    if (!voidTags.has(tag) && !markup.endsWith('/>')) stack.push({ tag, hidden });
  }
  // A publisher's current user display context can also identify currency,
  // but only when real structured price data independently corroborates it.
  // Do not execute scripts or treat quoted examples as runtime state.
  const runtime=new Set<string>(),structured=new Set<string>();
  for(const match of page.html.slice(0,600000).matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)){
    const body=match[2];
    if(/type\s*=\s*["']application\/ld\+json["']/i.test(match[1])){
      try{const walk=(value:unknown,depth=0)=>{if(depth>18||!value||typeof value!=='object')return;if(Array.isArray(value)){value.forEach(item=>walk(item,depth+1));return;}const row=value as Record<string,unknown>;if(typeof row.priceCurrency==='string'&&currencies.has(row.priceCurrency)&&['price','minPrice','maxPrice','lowPrice','highPrice'].some(key=>typeof row[key]==='number'||typeof row[key]==='string'))structured.add(row.priceCurrency);Object.values(row).forEach(item=>walk(item,depth+1));};walk(JSON.parse(body));}catch{}
      continue;
    }
    const quoted=[...body.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g)].map(token=>({start:token.index!,end:token.index!+token[0].length}));
    const inside=(index:number)=>quoted.some(token=>token.start<=index&&index<token.end);
    for(const context of body.matchAll(/(?:^|[,;{])\s*([A-Za-z_$][\w$]*UserContext|userContext)\s*:\s*\{([^{}]{1,5000})\}/gi)){
      if(inside(context.index!))continue;
      const at=context.index!+context[0].indexOf('{',context[0].indexOf(context[1])+context[1].length)+1;
      for(const currency of context[2].matchAll(/(?:^|,)\s*currencyCode\s*:\s*["']([A-Z]{3})["']/g))if(!inside(at+currency.index!+currency[0].indexOf('currencyCode'))&&currencies.has(currency[1]))runtime.add(currency[1]);
    }
  }
  if(runtime.size){
    if(runtime.size!==1||structured.size!==1||[...runtime][0]!==[...structured][0]||found.size&&([...found.keys()].some(code=>!runtime.has(code))))return null;
    found.set([...runtime][0],'Publisher current user display currency, corroborated by structured prices');
  }
  return found.size === 1 ? { code: [...found.keys()][0], label: [...found.values()][0] } : null;
}
/** Named linked product cards use their own price label and nearby conditions.
 * A listing page title/SEO floor price never supplies a card's amount.
 */
function parseLinkedCards(page: PublicPage, category: Category): ObservedProduct[] {
  if (/\b(?:travel guide|budget guide|how to|tips for|travel news|average cost|cost of living|review|blog|roundup|average price)\b/i.test(page.title)) return [];
  const selected = selectedPriceCurrency(page);
  const dollarCodes = new Set(['USD', 'CAD', 'AUD', 'NZD', 'SGD', 'HKD', 'MXN']);
  const currency = '(?:USD|EUR|GBP|CAD|AUD|NZD|SGD|HKD|CHF|JPY|CNY|INR|AED|SAR|TRY|SEK|NOK|DKK|PLN|CZK|HUF|BRL|MXN|ZAR|THB|IDR|MYR|KRW|TWD|PHP|VND|ILS|QAR|KWD|BHD|OMR|US\\$|NZ\\$|HK\\$|C\\$|A\\$|S\\$|€|£|₹|\\$)';
  const amount = '[0-9]+(?:[., \u00a0\u202f][0-9]+)*';
  const exactMoney = new RegExp(`^(?:(${currency})\\s*(${amount})|(${amount})\\s*(${currency}))$`);
  const markdown = page.markdown.slice(0, 150000);
  const links = [...markdown.matchAll(/^\[\*\*([^\n*]{2,180})\*\*([^\]]{0,400})\]\((https?:\/\/[^\s)]+)(?:\s+"[^"\n]{0,500}")?\)[ \t]*$/gm)].slice(0, 60);
  const found: ObservedProduct[] = [];
  for (let i = 0; i < links.length; i++) {
    const link = links[i]; const title = clean(link[1]);
    if (badTitle.test(title) || feesOnly.test(title) || !categoryWords[category].test(`${title} ${link[2]}`)) continue;
    if (category === 'hotel' && /\b(?:restaurant|menu|spa treatment|massage|meal|dining|parking|breakfast|lunch|dinner|gift shop)\b/i.test(title)) continue;
    let url: URL; try { url = new URL(link[3]); } catch { continue; }
    if (url.username || url.password || !url.hostname.includes('.') || /\b(?:login|checkout|payment|cart)\b/i.test(url.pathname)) continue;
    const start = link.index! + link[0].length;
    let body = markdown.slice(start, Math.min(links[i + 1]?.index ?? markdown.length, start + 10000));
    // The next picture/heading is outside this card, even if its name is unbolded.
    const boundary = body.search(/^\[!\[|^#{1,6}\s|^\[\*\*|^\[[^\n\]]+\]\(/m);
    if (boundary >= 0) body = body.slice(0, boundary);
    const lines = body.split(/\r?\n/).map(clean).filter(Boolean);
    const labels = lines.map((line, index) => /^(?:price|rate|fare)(?: from)?\s*:?$|^(?:from|starting (?:at|from))\s*:?$/i.test(line) ? index : -1).filter(index => index >= 0 && exactMoney.test(lines[index + 1] ?? ''));
    if (labels.length !== 1) continue;
    const index = labels[0]; const money = lines[index + 1].match(exactMoney)!;
    const token = money[1] || money[4];
    const code = token === '$' ? (selected && dollarCodes.has(selected.code) ? selected.code : '') : currencySymbol[token] ?? token;
    const value = explicitAmount(money[2] || money[3], code); if (value === null) continue;
    const before = lines.slice(Math.max(0, index - 2), index).join(' ');
    if (/\b(?:was|previously|old price|sold out|unavailable|expired|average)\b|~~|<\/?(?:s|del|strike)\b/i.test(before)) continue;
    const after: string[] = [];
    for (const line of lines.slice(index + 2, index + 6)) {
      if (/^\[|^#|^price|^rate|^fare/i.test(line)) break;
      after.push(line);
    }
    const context = [lines[index], lines[index + 1], ...after].join('\n');
    if (feesOnly.test(context) || /\b(?:sold out|unavailable|expired|average)\b|~~|<\/?(?:s|del|strike)\b/i.test(context)) continue;
    const stay = after.find(line => /^\d+\s+nights?(?:\s*[,·;–-]\s*\d+\s+(?:adults?|children|guests?|rooms?))+$/i.test(line));
    const unit = stay ?? basis(context);
    const currencyProof = token === '$' && selected ? `\nSelected display currency: ${selected.label}` : '';
    found.push({ title, evidence: evidence(page, value, code, `${title}\n${context}${currencyProof}`, unit, /\b(?:from|starting)\b/i.test(lines[index]), taxStatus(context)) });
  }
  const grouped = new Map<string, ObservedProduct[]>();
  for (const row of found) grouped.set(row.title, [...(grouped.get(row.title) ?? []), row]);
  return [...grouped.values()].filter(rows => rows.length === 1).map(rows => rows[0]).slice(0, 6);
}
/** Emit independently named offers; never collapse rooms/tickets to a cheapest trip quote. */
export function extractWebPrices(page: PublicPage, category: Category): ObservedProduct[] {
  const structured = parseStructured(page, category);
  if (structured.article) return [];
  const unique = new Map(structured.products.map(p => [JSON.stringify([p.title, p.evidence.amount, p.evidence.currency, p.evidence.basis]), p]));
  const names = new Map<string, ObservedProduct[]>();
  for (const product of unique.values()) names.set(product.title, [...(names.get(product.title) ?? []), product]);
  // Same product with several unlabeled prices has unresolved conditions. Other
  // independently named room/ticket products on the page remain usable.
  const explicit = [...names.values()].filter(group => group.length === 1).map(group => group[0]);
  if (explicit.length) return badTitle.test(page.title) ? [] : explicit.slice(0, 6);
  if (structured.ambiguous || unique.size) return [];
  const cards = parseLinkedCards(page, category);
  if (cards.length) return cards;
  if (badTitle.test(page.title)) return [];

  const headings = [...page.markdown.matchAll(/^#\s+(.+)$/gm)].map(m => clean(m[1]));
  const genericHeading = /^(?:rooms?(?: and suites)?|our rooms?|accommodation|prices?|rates?|tickets?|booking|overview|details|facilities|amenities)$/i;
  const title = headings.length === 1 && !genericHeading.test(headings[0]) ? headings[0].slice(0, 200) : clean(page.title).slice(0, 200);
  if (!title || genericHeading.test(title) || badTitle.test(title) || /\b(?:best hotels|hotels in|search results|travel guide)\b/i.test(title)) return [];
  if (!categoryWords[category].test(`${title} ${page.markdown.slice(0, 4000)}`)) return [];

  const currency = '(?:USD|EUR|GBP|CAD|AUD|NZD|SGD|HKD|CHF|JPY|CNY|INR|AED|SAR|TRY|SEK|NOK|DKK|PLN|CZK|HUF|BRL|MXN|ZAR|THB|IDR|MYR|KRW|TWD|PHP|VND|ILS|QAR|KWD|BHD|OMR|US\\$|NZ\\$|HK\\$|C\\$|A\\$|S\\$|€|£|₹)';
  const amountPattern = '[0-9]+(?:[., \u00a0\u202f][0-9]+)*';
  const money = new RegExp(`(${currency})\\s*(${amountPattern})|(${amountPattern})\\s*(${currency})`, 'g');
  const sections: { heading: string; lines: string[] }[] = [{ heading: title, lines: [] }];
  for (const line of page.markdown.split(/\r?\n/).slice(0, 3500)) {
    const heading = line.match(/^#{1,6}\s+(.+)$/);
    if (heading) {
      const label = clean(heading[1]);
      sections.push({ heading: genericHeading.test(label) || label === title ? title : `${title} — ${label}`, lines: [] });
    } else sections[sections.length - 1].lines.push(line);
  }
  const found: ObservedProduct[] = [];
  for (const section of sections) {
    // Price must be in this named section, not in a different product/footer.
    const localHeading = section.heading === title ? '' : section.heading.slice(title.length + 3);
    if (/\b(?:restaurant|menu|spa|massage|treatment|bar|meal|dining|parking|breakfast|lunch|dinner)\b/i.test(localHeading)) continue;
    if (category === 'hotel' && localHeading && !/\b(?:room|suite|apartment|villa|studio|accommodation|bed|lodging|bungalow|chalet|cottage|cabana|dorm|double|single|twin|triple|quadruple|classic|deluxe|superior)\b/i.test(localHeading)) continue;
    const text = section.lines.join('\n');
    if (/(?<!US|NZ|HK|C|A|S)\$\s*\d|[¥₩]\s*\d/.test(text)) continue;
    const matches = [...text.matchAll(money)];
    if (matches.length !== 1 || !section.heading || badTitle.test(section.heading) || feesOnly.test(section.heading) || /\b(?:gift shop|souvenir)\b/i.test(section.heading)) continue;
    const m = matches[0]; const start = text.lastIndexOf('\n', m.index) + 1; const end = text.indexOf('\n', m.index);
    const line = text.slice(start, end < 0 ? undefined : end).trim();
    if (line.length > 500 || feesOnly.test(line) || /~~|<\/?(?:s|del|strike)\b/i.test(line)) continue;
    // Negative, range, crossed-out or promotional comparisons are not a single price.
    if (/[-−﹣－]\s*\d|[−﹣－]\s*(?:[A-Z]{3}|€|£)|\d\s*(?:to|through)\s*\d/i.test(line)) continue;
    if (new RegExp(`-\\s*${currency}\\s*\\d|${currency}\\s*-\\s*\\d|\\d\\s*[-–—]\\s*(?:${currency}\\s*)?\\d|[-–—]\\s*\\d`).test(line)) continue;
    if (!/\b(?:price|rate|fare|from|starting|per|night|day|hour|person|ticket|one.way|round.trip)\b|\/(?:night|day|hour|person)/i.test(line)) continue;
    const code = currencySymbol[m[1] || m[4]] ?? (m[1] || m[4]);
    const amount = explicitAmount(m[2] || m[3], code); if (amount === null) continue;
    if (/(?<!US|NZ|HK|C|A|S)\$\s*\d|[¥₩]\s*\d/.test(line)) continue;
    const lineIndex = section.lines.findIndex(value => value.trim() === line);
    const context = section.lines.slice(Math.max(0, lineIndex - 2), lineIndex + 4).join(' ').slice(0, 700);
    found.push({ title: section.heading.slice(0, 250), evidence: evidence(page, amount, code, `${section.heading}\n${context}`, basis(context), /\b(?:from|starting (?:at|from))\b/i.test(context), taxStatus(context)) });
  }
  const uniqueFound = new Map(found.map(p => [JSON.stringify([p.title, p.evidence.amount, p.evidence.currency, p.evidence.basis]), p]));
  const grouped = new Map<string, ObservedProduct[]>();
  for (const row of uniqueFound.values()) grouped.set(row.title, [...(grouped.get(row.title) ?? []), row]);
  return [...grouped.values()].filter(group => group.length === 1).map(group => group[0]).slice(0, 6);
}
/** Convenience for callers that need one row; product association still checked above. */
export function extractWebPrice(page: PublicPage, category: Category): ObservedProduct | null {
  return extractWebPrices(page, category)[0] ?? null;
}
