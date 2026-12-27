// samples.js (v48, ER4): one sentence for the ▶ of a voice that brings no sample of its own (Edge, a few of Speechify), in the
// voice's language. A language not in the list says today's date, which the Mac itself writes in that language.
const SAY = {
  en: 'Hello. This is the voice that will read your book to you.',
  hr: 'Dobar dan. Ovo je glas koji će vam čitati knjigu.', bs: 'Dobar dan. Ovo je glas koji će vam čitati knjigu.',
  sl: 'Dober dan. To je glas, ki vam bo bral knjigo.', sr: 'Добар дан. Ово је глас који ће вам читати књигу.',
  de: 'Guten Tag. Das ist die Stimme, die Ihnen das Buch vorlesen wird.', fr: 'Bonjour. Voici la voix qui vous lira le livre.',
  it: 'Buongiorno. Questa è la voce che le leggerà il libro.', es: 'Buenos días. Esta es la voz que le leerá el libro.',
  pt: 'Bom dia. Esta é a voz que vai ler o livro para você.', nl: 'Goedendag. Dit is de stem die u het boek zal voorlezen.',
  sv: 'God dag. Det här är rösten som ska läsa boken för dig.', da: 'Goddag. Dette er stemmen, der vil læse bogen for dig.',
  nb: 'God dag. Dette er stemmen som skal lese boken for deg.', pl: 'Dzień dobry. To jest głos, który przeczyta panu książkę.',
  cs: 'Dobrý den. Toto je hlas, který vám bude číst knihu.', ru: 'Добрый день. Этот голос будет читать вам книгу.',
  uk: 'Добрий день. Цей голос читатиме вам книгу.', tr: 'İyi günler. Kitabı size bu ses okuyacak.',
  hi: 'नमस्ते। यह आवाज़ आपको किताब पढ़कर सुनाएगी।', ja: 'こんにちは。この声で本をお読みします。', zh: '你好，我会用这个声音为你读书。',
}
export function sampleText(lang) {
  const b = (lang || 'en').split('-')[0].toLowerCase()
  if (SAY[b]) return SAY[b]
  try { return new Intl.DateTimeFormat(lang, { dateStyle: 'full' }).format(new Date()) } catch { return SAY.en }
}
// the first sentence of a clone's own recording: its language is certain, whether the voice names one or not
export function firstSentence(text) {
  const t = (text || '').replace(/\s+/g, ' ').trim()
  const end = t.slice(20).search(/[.!?](\s|$)/)
  const s = end >= 0 ? t.slice(0, end + 21) : t
  return s.length <= 140 ? s : s.slice(0, s.lastIndexOf(' ', 140))
}
