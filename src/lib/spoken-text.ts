/**
 * Speech normalization for the Busola voice path.
 *
 * The renderer speaks whatever it is given, so money, durations, times, dates
 * and airport codes are expanded to words here. Travel copy is dense with
 * exactly the tokens a speech model reads badly: "GBP 1,240", "2h 35m",
 * "LHR", "10-14 Nov", "07:45".
 */

const small = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const tens = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

const MONTHS: Record<string, string> = {
  jan: 'January', feb: 'February', mar: 'March', apr: 'April', may: 'May', jun: 'June',
  jul: 'July', aug: 'August', sep: 'September', sept: 'September', oct: 'October', nov: 'November', dec: 'December',
};

const CURRENCY: Record<string, { one: string; many: string }> = {
  USD: { one: 'dollar', many: 'dollars' }, GBP: { one: 'pound', many: 'pounds' }, EUR: { one: 'euro', many: 'euros' },
  CAD: { one: 'Canadian dollar', many: 'Canadian dollars' }, AUD: { one: 'Australian dollar', many: 'Australian dollars' },
  NZD: { one: 'New Zealand dollar', many: 'New Zealand dollars' }, SGD: { one: 'Singapore dollar', many: 'Singapore dollars' },
  HKD: { one: 'Hong Kong dollar', many: 'Hong Kong dollars' }, CHF: { one: 'Swiss franc', many: 'Swiss francs' },
  JPY: { one: 'Japanese yen', many: 'Japanese yen' }, CNY: { one: 'Chinese yuan', many: 'Chinese yuan' },
  INR: { one: 'Indian rupee', many: 'Indian rupees' }, AED: { one: 'UAE dirham', many: 'UAE dirhams' },
  SAR: { one: 'Saudi riyal', many: 'Saudi riyals' }, TRY: { one: 'Turkish lira', many: 'Turkish lira' },
  SEK: { one: 'Swedish krona', many: 'Swedish kronor' }, NOK: { one: 'Norwegian krone', many: 'Norwegian kroner' },
  DKK: { one: 'Danish krone', many: 'Danish kroner' }, PLN: { one: 'Polish zloty', many: 'Polish zlotys' },
  CZK: { one: 'Czech koruna', many: 'Czech korunas' }, HUF: { one: 'Hungarian forint', many: 'Hungarian forints' },
  BRL: { one: 'Brazilian real', many: 'Brazilian reais' }, MXN: { one: 'Mexican peso', many: 'Mexican pesos' },
  ZAR: { one: 'South African rand', many: 'South African rand' }, THB: { one: 'Thai baht', many: 'Thai baht' },
  IDR: { one: 'Indonesian rupiah', many: 'Indonesian rupiah' }, MYR: { one: 'Malaysian ringgit', many: 'Malaysian ringgit' },
  KRW: { one: 'South Korean won', many: 'South Korean won' }, TWD: { one: 'Taiwan dollar', many: 'Taiwan dollars' },
  PHP: { one: 'Philippine peso', many: 'Philippine pesos' }, VND: { one: 'Vietnamese dong', many: 'Vietnamese dong' },
  ILS: { one: 'Israeli shekel', many: 'Israeli shekels' }, QAR: { one: 'Qatari riyal', many: 'Qatari riyals' },
  KWD: { one: 'Kuwaiti dinar', many: 'Kuwaiti dinars' }, BHD: { one: 'Bahraini dinar', many: 'Bahraini dinars' },
  OMR: { one: 'Omani rial', many: 'Omani rials' },
};
const CURRENCY_ALIAS: Record<string, string> = {
  '$': 'USD', 'US$': 'USD', '£': 'GBP', '€': 'EUR', '₹': 'INR',
  'CA$': 'CAD', 'C$': 'CAD', 'A$': 'AUD', 'AU$': 'AUD', 'NZ$': 'NZD',
  'S$': 'SGD', 'SG$': 'SGD', 'HK$': 'HKD', 'NT$': 'TWD',
};
const currencyTokens = [...Object.keys(CURRENCY_ALIAS), ...Object.keys(CURRENCY)].sort((a, b) => b.length - a.length)
  .map(token => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
const moneyAmount = '(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?';

/** Airport and station codes the demo itineraries actually use. */
const CODES: Record<string, string> = {
  LHR: 'London Heathrow', LGW: 'London Gatwick', JFK: 'New York Kennedy', EWR: 'Newark',
  CDG: 'Paris Charles de Gaulle', ORY: 'Paris Orly', NCE: 'Nice', IST: 'Istanbul Airport',
  SAW: 'Istanbul Sabiha Gokcen', ATH: 'Athens', JTR: 'Santorini', JMK: 'Mykonos',
  DXB: 'Dubai', MXP: 'Milan Malpensa', LIN: 'Milan Linate', BJV: 'Bodrum', MCM: 'Monaco',
};

export function numberWords(n: number): string {
  if (!Number.isFinite(n) || n < 0) return String(n);
  const value = Math.floor(n);
  if (value < 20) return small[value];
  if (value < 100) return tens[Math.floor(value / 10)] + (value % 10 ? ` ${small[value % 10]}` : '');
  if (value < 1000) return `${small[Math.floor(value / 100)]} hundred` + (value % 100 ? ` ${numberWords(value % 100)}` : '');
  if (value < 1000000) return `${numberWords(Math.floor(value / 1000))} thousand` + (value % 1000 ? ` ${numberWords(value % 1000)}` : '');
  if (value < 1000000000) return `${numberWords(Math.floor(value / 1000000))} million` + (value % 1000000 ? ` ${numberWords(value % 1000000)}` : '');
  return String(value);
}

function exactSpokenMoney(raw: string, unit: { one: string; many: string }): string {
  const [wholeText, fraction = ''] = raw.replace(/,/g, '').split('.');
  const whole = Number(wholeText);
  if (!Number.isSafeInteger(whole)) return `${raw} ${unit.many}`;
  const name = whole === 1 && !/[1-9]/.test(fraction) ? unit.one : unit.many;
  // Longer decimal amounts (including three-decimal currencies) retain every digit.
  if (fraction.length > 2) return `${numberWords(whole)} point ${[...fraction].map(digit => numberWords(Number(digit))).join(' ')} ${name}`;
  const remainder = Number(fraction.padEnd(2, '0'));
  const head = `${numberWords(whole)} ${whole === 1 ? unit.one : unit.many}`;
  return remainder ? `${head} and ${numberWords(remainder)}` : head;
}

export function spokenMoney(value: number, unit: { one: string; many: string }): string {
  if (!Number.isFinite(value) || value < 0) return String(value);
  return exactSpokenMoney(value.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 20 }), unit);
}

/** "2h 35m" and "2 h 35 min" become spoken durations. */
function spokenDuration(hours: number, minutes: number): string {
  const parts: string[] = [];
  if (hours) parts.push(`${numberWords(hours)} ${hours === 1 ? 'hour' : 'hours'}`);
  if (minutes) parts.push(`${numberWords(minutes)} ${minutes === 1 ? 'minute' : 'minutes'}`);
  return parts.length ? parts.join(' ') : 'zero minutes';
}

function spokenClock(hour: number, minute: number): string {
  const h = hour % 24;
  const suffix = h < 12 ? 'in the morning' : h < 18 ? 'in the afternoon' : 'in the evening';
  const twelve = h % 12 === 0 ? 12 : h % 12;
  const body = minute === 0 ? `${numberWords(twelve)} o'clock` : minute < 10 ? `${numberWords(twelve)} oh ${numberWords(minute)}` : `${numberWords(twelve)} ${numberWords(minute)}`;
  return `${body} ${suffix}`;
}

export function speechText(text: string): string {
  let out = text;

  // Consume the full currency token and full decimal amount before other expansions.
  // ISO codes are uppercase so ordinary prose such as "try 2 hotels" stays prose.
  const renderMoney = (match: string, currency: string, amount: string) => {
    if (/^[A-Za-z]{3}$/.test(currency) && currency !== currency.toUpperCase() && !/^(?:usd|gbp|eur)$/i.test(currency)) return match;
    const code = CURRENCY_ALIAS[currency.toUpperCase()] ?? currency.toUpperCase();
    const unit = CURRENCY[code];
    return unit ? exactSpokenMoney(amount, unit) : match;
  };
  out = out.replace(new RegExp(`(?<![A-Za-z0-9])(${currencyTokens})\\s*(${moneyAmount})(?!\\d|[.,]\\d)`, 'gi'), renderMoney);
  out = out.replace(new RegExp(`(?<![A-Za-z0-9.,])(${moneyAmount})\\s+(${currencyTokens})(?![A-Za-z0-9])`, 'gi'),
    (match, amount: string, currency: string) => renderMoney(match, currency, amount));

  // Durations.
  out = out.replace(/\b(\d{1,2})\s*h(?:ours?|rs?)?\s*(\d{1,2})\s*m(?:in(?:utes?)?)?\b/gi, (_m, h: string, m: string) => spokenDuration(Number(h), Number(m)));
  out = out.replace(/\b(\d{1,2})\s*h(?:ours?|rs?)?\b(?!\w)/gi, (_m, h: string) => spokenDuration(Number(h), 0));
  out = out.replace(/\b(\d{1,3})\s*m(?:in(?:utes?)?)\b/gi, (_m, m: string) => spokenDuration(0, Number(m)));

  // 24 hour clock times.
  out = out.replace(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g, (_m, h: string, m: string) => spokenClock(Number(h), Number(m)));

  // Date ranges and single dates with a short month name.
  out = out.replace(/\b(\d{1,2})\s*(?:-|to|–)\s*(\d{1,2})\s+([A-Za-z]{3,9})\b/g, (match, a: string, b: string, month: string) => {
    const full = MONTHS[month.slice(0, 4).toLowerCase()] ?? MONTHS[month.slice(0, 3).toLowerCase()];
    return full ? `${numberWords(Number(a))} to ${numberWords(Number(b))} ${full}` : match;
  });
  out = out.replace(/\b(\d{1,2})\s+([A-Za-z]{3,9})\b/g, (match, day: string, month: string) => {
    const full = MONTHS[month.slice(0, 4).toLowerCase()] ?? MONTHS[month.slice(0, 3).toLowerCase()];
    return full ? `${numberWords(Number(day))} ${full}` : match;
  });

  // Airport and station codes.
  out = out.replace(/\b([A-Z]{3})\b/g, (match, code: string) => CODES[code] ?? match);

  // Star ratings and review counts.
  out = out.replace(/\b(\d)(?:\.(\d))?\s*(?:\/\s*5|stars?)\b/gi, (_m, whole: string, fraction: string | undefined) => {
    const head = numberWords(Number(whole));
    return `${fraction ? `${head} point ${numberWords(Number(fraction))}` : head} out of five`;
  });
  out = out.replace(/\b(\d[\d,]*)\s+reviews\b/gi, (_m, count: string) => `${numberWords(Number(count.replace(/,/g, '')))} reviews`);

  // Nights, passengers, guests.
  out = out.replace(/\b(\d{1,3})\s+(nights?|guests?|passengers?|travellers?|travelers?|cabins?|seats?)\b/gi, (_m, n: string, noun: string) => `${numberWords(Number(n))} ${noun}`);

  return out;
}

/** Markdown and layout characters a speech model should never read aloud. */
export function stripForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[|*_#>`]/g, ' ')
    .replace(/\[(.+?)\]\(.*?\)/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function speakableReply(text: string): string {
  return speechText(stripForSpeech(text));
}
