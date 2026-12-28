// Daily Practice uploads (FOR-417): what a file is, what a PDF and a picture
// read as, and that both go through the same drop-in pipeline. Runs the code
// on PDFs built here; no network, no model key.
const P = '../../src/lib/practice/'
const { sniffFile, readPdf, imageResult } = await import(P + 'read/file.ts')
const { dropIn, DropInError } = await import(P + 'ingest.ts')

let checks = 0, fails = 0
const ok = (label, cond) => { checks++; if (!cond) { fails++; console.log(`FAIL  ${label}`) } }
const bytes = s => Uint8Array.from(s, c => c.charCodeAt(0))

/** A small valid PDF, one page per entry, each entry a list of lines. */
function pdf(pages, info = '') {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  for (const [i, lines] of pages.entries()) {
    const s = `BT /F1 12 Tf 50 750 Td ${lines.map(l => `(${l}) Tj 0 -16 Td`).join(' ')} ET`
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`, `<< /Length ${s.length} >>\nstream\n${s}\nendstream`)
  }
  objs.push(`<< ${info} >>`)
  let out = '%PDF-1.4\n'
  const at = objs.map((o, i) => { const n = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return n })
  const x = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${objs.length} 0 R >>\nstartxref\n${x}\n%%EOF`
  return bytes(out)
}
const line = 'Write one idea from the day in plain words before bed'
const good = pdf([Array(4).fill(line), ['The last page says to start small']], '/Title (Plain Notes) /Author (A. Writer)')

// ── What a file is ─────────────────────────────────────────────────────────
ok('a PDF is known by its bytes', sniffFile(good)?.kind === 'pdf')
ok('PNG, JPEG, GIF and WebP are pictures', [[0x89, 0x50, 0x4e, 0x47], [0xff, 0xd8, 0xff, 0xe0], [...bytes('GIF89a')], [...bytes('RIFF1234WEBP')]].every(b => sniffFile(Uint8Array.from(b))?.kind === 'image'))
ok('a web page, a zip and an empty file are refused', [bytes('<html>%PDF-'), bytes('PK\x03\x04'), new Uint8Array()].every(b => sniffFile(b) === null))

// ── PDFs ───────────────────────────────────────────────────────────────────
const copy = good.slice()
const r = await readPdf(good, 'notes.pdf')
ok('a PDF reads in full, every page', r.readState === 'full' && r.text.includes('plain words before bed') && r.text.includes('start small'))
ok('its own title and author are used', r.title === 'Plain Notes' && r.creator === 'A. Writer')
ok('the dad is told how much was read', r.note === 'I read the PDF, 2 pages.')
ok('the bytes are left intact for the hash', good.length === copy.length && good.every((b, i) => b === copy[i]))
ok('with no title inside, the file name is the title', (await readPdf(pdf([Array(4).fill(line)]), 'Sleep guide.pdf')).title === 'Sleep guide')
const scan = await readPdf(pdf([[]]), 'scan.pdf')
ok('a scan with no text is unreadable, and says what to do', scan.readState === 'unreadable' && scan.text === '' && /screenshot/.test(scan.note))
const mixed = await readPdf(pdf([Array(4).fill(line), []]), 'half.pdf')
ok('a PDF with a scanned page reads partial and says how much', mixed.readState === 'partial' && mixed.note.startsWith('I read 1 of 2 pages.') && mixed.text.includes('plain words'))
// FOR-543: a short page is still a page; a scanner's stamp is not.
ok('a short PDF is read, not called a scan', (await readPdf(pdf([['Walk ten minutes after dinner every night']]), 'x.pdf')).readState === 'full')
ok('a scan with only a stamp on each page is unreadable', (await readPdf(pdf(Array(5).fill(['Scanned with CamScanner'])), 'x.pdf')).readState === 'unreadable')
ok('Chinese text counts by the letter, not by spaces', imageResult({ text: '\u6bcf\u5929\u665a\u996d\u540e\u6563\u6b65\u5341\u5206\u949f', creator: null, cut_off: false }).readState === 'full')
ok('a broken PDF is unreadable, not a crash', (await readPdf(bytes('%PDF-1.4 nothing here'), 'x.pdf')).readState === 'unreadable')

// ── Pictures ───────────────────────────────────────────────────────────────
const shot = { text: 'Read ten pages before you open your phone.\nThen write one line.', creator: '@coach', cut_off: false }
ok('a picture reads as the text in it', (() => { const i = imageResult(shot); return i.readState === 'full' && i.creator === '@coach' && i.title === 'Read ten pages before you open your phone.' })())
ok('a cut-off picture reads partial and says so', (() => { const i = imageResult({ ...shot, cut_off: true }); return i.readState === 'partial' && /cut off/.test(i.note) })())
ok('a picture with no text is unreadable', imageResult({ text: ' ', creator: null, cut_off: false }).readState === 'unreadable')

// ── The same pipeline as a link ────────────────────────────────────────────
let seq = 0
const state = {}
const db = { from(t) {
  const rows = state[t] ??= [], f = []; let op = 'select', p, one = false
  const run = () => {
    if (op === 'insert') { const n = [p].flat().map(r => ({ id: `${t}-${++seq}`, status: 'inbox', flags: [], date_added: '2026-12-28', ...r })); rows.push(...n); return { data: one ? n[0] : n, error: null } }
    if (op === 'upsert') { rows.push(p); return { data: null, error: null } }
    const hit = rows.filter(r => f.every(g => g(r)))
    if (op === 'update') hit.forEach(r => Object.assign(r, p))
    return { data: one ? hit[0] ?? null : hit, error: null }
  }
  const b = { then: (a, z) => Promise.resolve(run()).then(a, z), eq: (k, v) => (f.push(r => r[k] === v), b), single: () => (one = true, b), maybeSingle: () => (one = true, b) }
  for (const k of ['select', 'order', 'limit', 'not', 'is', 'gte', 'in', 'contains', 'or', 'neq', 'abortSignal']) b[k] = () => b
  for (const k of ['insert', 'upsert', 'update']) b[k] = v => (op = k, p = v, b)
  return b
} }
const prompts = []
const model = async o => { prompts.push(o.prompt); return o.step !== 'distill' ? null : { topic: 'learning', secondary_topics: [], core_ideas: ['Writing it down shows what you understood.'], practice: null, repeats_item_id: null, weak_evidence: null, hype_note: null, reply: 'Kept in your library.' } }
const deps = readFile => ({ db, admin: db, userId: 'dad-a', read: async () => { throw new Error('a file never fetches a link') }, readFile, model })
const file = { kind: 'pdf', mediaType: 'application/pdf', name: 'notes.pdf', bytes: good }

const failed = await dropIn({ file }, deps(async () => null)).then(() => null, e => e)
ok('a read that failed this time asks him to try again and saves no item', failed instanceof DropInError && !state.practice_items?.length)
const added = await dropIn({ file }, deps(f => readPdf(f.bytes, f.name)))
ok('sending the same file again finishes it, on the same source', added.status === 'added' && added.distilled && state.practice_sources.length === 1 && state.practice_items.length === 1)
ok('the source is stored as a PDF, by its contents, with no link', state.practice_sources[0].source_type === 'pdf' && !!state.practice_sources[0].content_hash && !state.practice_sources[0].canonical_url && state.practice_sources[0].read_state === 'full')
ok('the model gets the PDF text', prompts.some(p => p.includes('start small')))
const n = prompts.length
const dup = await dropIn({ file: { ...file, name: 'renamed.pdf' } }, deps(async () => { throw new Error('read twice') }))
ok('the same file under another name is a duplicate and costs nothing', dup.status === 'duplicate' && prompts.length === n && state.practice_items.length === 1)
await dropIn({ file: { kind: 'image', mediaType: 'image/png', name: 'a.png', bytes: bytes('blank') } }, deps(async () => imageResult({ text: '', creator: null, cut_off: false })))
ok('a picture with no text never reaches distill', prompts.length === n && state.practice_sources[1].source_type === 'image' && state.practice_sources[1].read_state === 'unreadable')

console.log(`practice-uploads: ${checks - fails}/${checks} passed`)
if (fails) process.exit(1)
