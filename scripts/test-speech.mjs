import { test } from 'node:test';
import assert from 'node:assert/strict';
import { speechText, stripForSpeech, speakableReply, numberWords } from '../src/lib/spoken-text.ts';

test('numbers become words up to millions', () => {
  assert.equal(numberWords(0), 'zero');
  assert.equal(numberWords(8), 'eight');
  assert.equal(numberWords(21), 'twenty one');
  assert.equal(numberWords(240), 'two hundred forty');
  assert.equal(numberWords(1240), 'one thousand two hundred forty');
  assert.equal(numberWords(2500000), 'two million five hundred thousand');
});

test('currency symbols and codes are spoken with the right unit', () => {
  assert.match(speechText('$1,240'), /one thousand two hundred forty dollars/);
  assert.match(speechText('£980'), /nine hundred eighty pounds/);
  assert.match(speechText('€1,500'), /one thousand five hundred euros/);
  assert.match(speechText('GBP 1,240'), /one thousand two hundred forty pounds/);
  assert.match(speechText('EUR 42'), /forty two euros/);
});

test('a single currency unit is not pluralized', () => {
  assert.match(speechText('$1'), /one dollar\b/);
  assert.ok(!/one dollars/.test(speechText('$1')));
});

test('durations in flight and transfer copy are expanded', () => {
  assert.match(speechText('2h 35m'), /two hours thirty five minutes/);
  assert.match(speechText('11h'), /eleven hours/);
  assert.match(speechText('45 min'), /forty five minutes/);
});

test('twenty four hour times become spoken clock times', () => {
  assert.match(speechText('07:45'), /seven forty five in the morning/);
  assert.match(speechText('14:00'), /two o'clock in the afternoon/);
  assert.match(speechText('19:05'), /seven oh five in the evening/);
});

test('date ranges and single dates are spoken', () => {
  assert.match(speechText('10-14 Nov'), /ten to fourteen November/);
  assert.match(speechText('3 Aug'), /three August/);
  assert.match(speechText('10 to 14 November'), /ten to fourteen November/);
});

test('airport codes become place names and unknown triples are left alone', () => {
  assert.match(speechText('LHR to NCE'), /London Heathrow to Nice/);
  assert.match(speechText('IST'), /Istanbul Airport/);
  assert.match(speechText('ZZZ'), /ZZZ/);
});

test('ratings and review counts are spoken naturally', () => {
  assert.match(speechText('4.5/5'), /four point five out of five/);
  assert.match(speechText('5 stars'), /five out of five/);
  assert.match(speechText('1,280 reviews'), /one thousand two hundred eighty reviews/);
});

test('travel nouns are counted in words', () => {
  assert.match(speechText('4 nights'), /four nights/);
  assert.match(speechText('8 guests'), /eight guests/);
  assert.match(speechText('6 passengers'), /six passengers/);
});

test('markdown and layout characters are removed before speaking', () => {
  assert.equal(stripForSpeech('| **Hotel** | `price` |'), 'Hotel price');
  assert.equal(stripForSpeech('see [the hotel](http://127.0.0.1/x)'), 'see the hotel');
  assert.equal(stripForSpeech('a\n```\ncode\n```\nb'), 'a b');
});

test('the speakable path strips layout and expands numbers together', () => {
  const spoken = speakableReply('| Recommended | **$1,240** total | 2h 35m | 4.5/5 |');
  assert.ok(!spoken.includes('|'));
  assert.ok(!spoken.includes('*'));
  assert.match(spoken, /one thousand two hundred forty dollars/);
  assert.match(spoken, /two hours thirty five minutes/);
  assert.match(spoken, /four point five out of five/);
});

test('speech normalization is idempotent enough to run twice safely', () => {
  const once = speechText('Total $980 for 3 nights');
  assert.equal(speechText(once), once);
});

test('published decimal prices retain every digit without rounding or a dangling suffix', () => {
  assert.equal(speechText('From EUR 129.456 per night'), 'From one hundred twenty nine point four five six euros per night');
  assert.equal(speechText('KWD 12.345'), 'twelve point three four five Kuwaiti dinars');
  assert.equal(speechText('EUR 0.00000001'), 'zero point zero zero zero zero zero zero zero one euros');
  assert.equal(speechText('GBP 12.05'), 'twelve pounds and five');
  assert.equal(speechText('129.45 EUR'), 'one hundred twenty nine euros and forty five');
});

test('qualified dollar symbols and broad ISO codes preserve their actual currency', () => {
  for (const [input, expected] of [
    ['CA$129.45', 'one hundred twenty nine Canadian dollars and forty five'],
    ['A$129.45', 'one hundred twenty nine Australian dollars and forty five'],
    ['HK$129.45', 'one hundred twenty nine Hong Kong dollars and forty five'],
    ['NZ$12', 'twelve New Zealand dollars'],
    ['S$12', 'twelve Singapore dollars'],
    ['AED 120', 'one hundred twenty UAE dirhams'],
    ['JPY 12900', 'twelve thousand nine hundred Japanese yen'],
    ['CHF 98.75', 'ninety eight Swiss francs and seventy five'],
    ['INR 5000', 'five thousand Indian rupees'],
    ['TRY 99', 'ninety nine Turkish lira'],
  ]) assert.equal(speechText(input), expected);
});

test('currency normalization leaves ambiguous amounts, prose and unknown codes intact', () => {
  assert.equal(speechText('try 2 hotels'), 'try 2 hotels');
  assert.equal(speechText('EUR 1,24'), 'EUR 1,24');
  assert.equal(speechText('EUR 1.234,56'), 'EUR 1.234,56');
  assert.equal(speechText('ZZZ 12.345'), 'ZZZ 12.345');
  const text = 'From HK$129.456 per person; taxes extra.';
  assert.equal(speechText(speechText(text)), speechText(text));
});

test('Eleven v4 Turbo is allowlisted without speed or style; Flash stays the default', async () => {
  const { speechProfile } = await import('../src/lib/sandbox-speech-profile.mjs');
  assert.equal(speechProfile({}).model, 'eleven_flash_v2_5');
  assert.equal(speechProfile({}).settings.speed, 1);
  const v4 = speechProfile({ SANDBOX_TTS_MODEL: 'eleven_v4_turbo' });
  assert.equal(v4.model, 'eleven_v4_turbo');
  assert.equal(v4.format, 'pcm_16000');
  assert.equal('speed' in v4.settings, false);
  assert.equal('style' in v4.settings, false);
  assert.throws(() => speechProfile({ SANDBOX_TTS_MODEL: 'eleven_v4' }));
});

test('first short sentence is spoken on its own; text is preserved', async () => {
  const { splitSpeech } = await import('../src/lib/browser-voice-utils.mjs');
  assert.deepEqual(
    splitSpeech('Lisbon in April is a lovely choice. I found three hotels near Alfama that fit your budget.'),
    ['Lisbon in April is a lovely choice.', 'I found three hotels near Alfama that fit your budget.'],
  );
  assert.deepEqual(splitSpeech('Hello.'), ['Hello.']);
  assert.deepEqual(splitSpeech(''), []);
  const long = 'Here is the plan for your trip. ' + 'word '.repeat(400);
  const chunks = splitSpeech(long);
  assert.ok(chunks.every((c) => c.length <= 800));
  assert.equal(chunks.join(' '), long.trim());
});
