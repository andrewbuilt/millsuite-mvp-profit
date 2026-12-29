// ============================================================================
// scripts/verify-pto.mjs — the PTO/unpaid cleanup round (2026-12-29, mig 145)
// ============================================================================
//   npx tsx scripts/verify-pto.mjs
//
// 1. rowStatus: every kind × pay × status × sent combination gives exactly one
//    of the seven plain-word states, with nothing contradictory.
// 2. WFH: writes no capacity row, spends no PTO, never reaches the accountant.
// 3. Per-row Sent leaves the rest of the list queued.
// 4. A backfilled past day shows up in Reports (available-hours ring + the
//    call-out card) and the balance follows.
// 5. Wiring: every surface draws the one chip; the mailto is gone.
//
// The write paths (logTimeOff, markAccountantSent) are the REAL lib/pto code,
// run against an in-memory stand-in for the two tables. Nothing touches prod.
// ============================================================================
import fs from 'node:fs'

process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://localhost:54321'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= 'stub-key-for-verify-script'

const {
  rowStatus, timeOffWhat, spendsPto, takesCapacity, timeOffRow, logTimeOff, markAccountantSent,
  accountantList, accountantText, undecidedCallOuts, computeBalance, overlappingTimeOff,
} = await import('../lib/pto.ts')
const { availableHours, callOutStats } = await import('../lib/team-reports.ts')
const { isSkippedDay } = await import('../lib/morning-greeting.ts')

let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log(`  ✓ ${m}`) } else { fail++; console.log(`  ✗ ${m}`) } }

// ── An in-memory stand-in for the Supabase client (just what lib/pto calls) ──
function fakeDb() {
  const tables = { pto_requests: [], capacity_overrides: [] }
  let n = 0
  const q = (table) => {
    const st = { op: 'select', filters: [], payload: null }
    const match = (r) => st.filters.every((f) => (f.in ? f.in.includes(r[f.col]) : r[f.col] === f.val))
    const run = () => {
      const rows = tables[table]
      if (st.op === 'insert') {
        const added = (Array.isArray(st.payload) ? st.payload : [st.payload]).map((r) => ({ id: `id-${++n}`, ...r }))
        rows.push(...added)
        return { data: added, error: null }
      }
      if (st.op === 'update') { const hit = rows.filter(match); hit.forEach((r) => Object.assign(r, st.payload)); return { data: hit, error: null } }
      if (st.op === 'delete') { const hit = rows.filter(match); tables[table] = rows.filter((r) => !match(r)); return { data: hit, error: null } }
      return { data: rows.filter(match), error: null }
    }
    const api = {
      insert: (p) => { st.op = 'insert'; st.payload = p; return api },
      update: (p) => { st.op = 'update'; st.payload = p; return api },
      delete: () => { st.op = 'delete'; return api },
      select: () => api,
      eq: (col, val) => { st.filters.push({ col, val }); return api },
      in: (col, list) => { st.filters.push({ col, in: list }); return api },
      single: () => { const r = run(); return Promise.resolve({ data: r.data[0] ?? null, error: r.error }) },
      then: (res, rej) => Promise.resolve(run()).then(res, rej),
    }
    return api
  }
  return { from: q, tables }
}

// ── 1. rowStatus ────────────────────────────────────────────────────────────
console.log('\none status per row')
const LABELS = {
  waiting: 'Waiting for approval', denied: 'Denied', wfh: 'WFH', pto: 'PTO',
  unpaid_untold: 'Unpaid — accountant not told', unpaid_told: 'Unpaid — accountant told ✓',
  decide: 'Called out — decide PTO or unpaid',
}
const seen = new Set()
let combos = 0, contradictions = []
for (const status of ['pending', 'approved', 'denied'])
  for (const kind of ['request', 'call_out', 'wfh', undefined])
    for (const pay of [null, 'pto', 'unpaid', undefined])
      for (const accountant_sent_at of [null, '2026-12-20T10:00:00Z']) {
        combos++
        const r = { status, kind, pay, accountant_sent_at }
        const s = rowStatus(r)
        seen.add(s.key)
        const bad = (why) => contradictions.push(`${JSON.stringify(r)} → ${s.label}: ${why}`)
        if (LABELS[s.key] !== s.label) bad('label is not one of the seven')
        const approved = status === 'approved'
        // The chip never says Unpaid unless the row really is approved unpaid time off…
        if (/Unpaid/.test(s.label) !== (approved && kind !== 'wfh' && pay === 'unpaid')) bad('"Unpaid" out of step with pay')
        // …and never says PTO unless it spends PTO.
        if ((s.key === 'pto') !== (approved && spendsPto(r))) bad('"PTO" out of step with the balance rule')
        if (/told ✓/.test(s.label) !== (approved && kind !== 'wfh' && pay === 'unpaid' && !!accountant_sent_at)) bad('"told ✓" out of step with the stamp')
        if ((s.key === 'unpaid_untold') !== accountantList([{ ...r, start_date: '2026-12-01' }]).length > 0) bad('chip and accountant list disagree')
        if (s.settle !== (undecidedCallOuts([{ ...r, start_date: '2026-12-01' }]).length > 0)) bad('settle buttons and the "decide" queue disagree')
        if (s.settle !== (s.key === 'decide')) bad('settle buttons outside the decide state')
        if (kind === 'wfh' && approved && s.key !== 'wfh') bad('an approved WFH row is not WFH')
        if (status === 'pending' && s.key !== 'waiting') bad('a pending row is not Waiting')
        if (status === 'denied' && s.key !== 'denied') bad('a denied row is not Denied')
      }
ok(combos === 96 && contradictions.length === 0, `all ${combos} kind × pay × status × sent combinations: one state each, none contradictory${contradictions.length ? `\n      ${contradictions.slice(0, 5).join('\n      ')}` : ''}`)
ok(seen.size === 7, 'all seven states are reachable')
// Kaleigh's row (Dec 23–29, a request someone marked unpaid): one state, no settle buttons.
const kaleigh = rowStatus({ status: 'approved', kind: 'request', pay: 'unpaid', accountant_sent_at: null })
ok(kaleigh.label === 'Unpaid — accountant not told' && !kaleigh.settle, 'an approved request marked unpaid reads "Unpaid — accountant not told" and nothing else — no Use PTO button')
const paidReq = rowStatus({ status: 'approved', kind: 'request', pay: null, accountant_sent_at: null })
ok(paidReq.label === 'PTO' && !paidReq.settle, 'an approved PTO request reads "PTO" — never "Unpaid", no buttons')
ok(!/pto|unpaid/i.test(timeOffWhat({ kind: 'request', reason: 'PTO' })) && timeOffWhat({ kind: 'call_out', why: 'Sick' }) === 'Called out · sick' && timeOffWhat({ kind: 'wfh' }) === 'Worked from home', 'the words beside the chip never repeat a pay state')

// ── 2. WFH ──────────────────────────────────────────────────────────────────
console.log('\nworking from home')
const kay = { id: 'kay', name: 'Kaleigh', hours_per_week: 40, start_date: '2024-01-01' }
const base = { orgId: 'org', member: kay, loggedBy: 'u-evan', orgHrsPerWeek: 40 }
{
  const db = fakeDb()
  const row = await logTimeOff({ ...base, startDate: '2026-12-14', endDate: '2026-12-15', hours: null, kind: 'wfh', pay: 'unpaid', why: 'Sick', accountantTold: true }, db)
  ok(row.kind === 'wfh' && row.status === 'approved' && row.pay === null && row.accountant_sent_at === null && row.why === null, 'a WFH row is approved at once and can’t carry a pay value or an accountant stamp, whatever was passed')
  ok(db.tables.capacity_overrides.length === 0, 'WFH writes NO capacity row')
  ok(!spendsPto(row) && !takesCapacity(row), 'WFH spends no PTO and takes nothing off capacity')
  const policy = { rules: [{ min_years: 0, max_years: 100, days_per_year: 10 }] }
  ok(computeBalance(kay, policy, db.tables.pto_requests, '2026-12-29').used === 0, 'the balance doesn’t move')
  ok(accountantList(db.tables.pto_requests).length === 0 && undecidedCallOuts(db.tables.pto_requests).length === 0, 'WFH is never on the accountant list or the settle queue')
  ok(rowStatus(row).label === 'WFH', 'it reads "WFH"')
  ok(isSkippedDay('2026-12-14', 'kay', [], db.tables.pto_requests, 8) === false, 'the morning greeting treats a WFH day as a normal workday')
  const s = callOutStats(db.tables.pto_requests, new Set(), '2026-01-01', '2026-12-29', 'wfh')
  ok(JSON.stringify(s.byWeekday) === JSON.stringify([1, 1, 0, 0, 0]) && s.byPerson.get('kay').total === 1, 'Reports: WFH by weekday (Mon 14 + Tue 15) and by person')
  ok(callOutStats(db.tables.pto_requests, new Set(), '2026-01-01', '2026-12-29').total === 0, 'a WFH day is not counted as a call-out')
}
{
  // Deleting a WFH row must not clear a real call-out's capacity row on the same day.
  const src = fs.readFileSync('lib/pto.ts', 'utf8')
  const clear = src.slice(src.indexOf('async function clearOverridesFor'), src.indexOf('export async function approvePtoRequest'))
  ok(/if \(!takesCapacity\(req\)\) return/.test(clear), 'deleting a WFH row leaves other time off’s capacity rows alone')
}

// ── 3. per-row sent ─────────────────────────────────────────────────────────
console.log('\naccountant: copy + per-row sent')
{
  const db = fakeDb()
  const a = await logTimeOff({ ...base, startDate: '2026-12-03', endDate: '2026-12-03', hours: null, kind: 'call_out', pay: 'unpaid', why: 'Sick' }, db)
  const b = await logTimeOff({ ...base, startDate: '2026-12-07', endDate: '2026-12-07', hours: 4, kind: 'call_out', pay: 'unpaid', why: 'Family' }, db)
  const c = await logTimeOff({ ...base, startDate: '2026-12-23', endDate: '2026-12-29', hours: null, kind: 'request', pay: 'unpaid' }, db)
  ok(accountantList(db.tables.pto_requests).length === 3, 'three unpaid rows queued')
  await markAccountantSent([b.id], db)
  const left = accountantList(db.tables.pto_requests).map((r) => r.id)
  ok(left.length === 2 && left.includes(a.id) && left.includes(c.id), 'marking ONE row sent leaves the other two queued')
  ok(rowStatus(db.tables.pto_requests.find((r) => r.id === b.id)).key === 'unpaid_told' && rowStatus(db.tables.pto_requests.find((r) => r.id === a.id)).key === 'unpaid_untold', 'the sent row reads "told ✓", the others still "not told"')
  // A new unpaid item never clears an old one.
  const d = await logTimeOff({ ...base, startDate: '2026-12-16', endDate: '2026-12-16', hours: null, kind: 'call_out', pay: 'unpaid', why: 'Other' }, db)
  const after = accountantList(db.tables.pto_requests).map((r) => r.id)
  ok(after.length === 3 && [a.id, c.id, d.id].every((id) => after.includes(id)), 'a new unpaid item joins the list; the older unsent ones are still there')
  await markAccountantSent(after, db)
  ok(accountantList(db.tables.pto_requests).length === 0, '"Mark all sent" clears what was listed')

  const text = accountantText({
    orgName: 'Built', payPeriodAnchor: '2026-11-30', payPeriodDays: 14,
    rows: [
      { name: 'Kaleigh', start_date: '2026-12-23', end_date: '2026-12-29', hours: null, why: 'PTO', dailyHours: 8 },
      { name: 'Kaleigh', start_date: '2026-12-03', end_date: '2026-12-03', hours: null, why: 'Sick', dailyHours: 8 },
      { name: 'Austin', start_date: '2026-12-07', end_date: '2026-12-07', hours: 4, why: 'Family', dailyHours: 8 },
    ],
  })
  const lines = text.split('\n')
  ok(lines[0] === 'Built — unpaid time off to take out of hours', 'copy text: a title line')
  ok(lines.includes('Pay period Nov 30 – Dec 13') && lines.includes('Pay period Dec 14 – 27'), 'a header per pay period')
  ok(lines.includes('Kaleigh · Dec 3 · 8h · Sick') && lines.includes('Austin · Dec 7 · 4h · Family') && lines.includes('Kaleigh · Dec 23 – 29 · 40h · PTO'), 'one line each: person · date(s) · hours · reason (Dec 23–29 = 5 weekdays = 40h)')
  ok(lines.indexOf('Kaleigh · Dec 3 · 8h · Sick') < lines.indexOf('Pay period Dec 14 – 27') && !/mailto|%20|<|>/.test(text), 'rows sit under their own period; plain text, nothing encoded')
}

// ── 4. backfill ─────────────────────────────────────────────────────────────
console.log('\nadd past time off')
{
  const db = fakeDb()
  const policy = { rules: [{ min_years: 0, max_years: 100, days_per_year: 10 }] }
  // A missed call-out, Mon Nov 16 2026, all day, paid from PTO.
  const row = await logTimeOff({ ...base, startDate: '2026-11-16', endDate: '2026-11-16', hours: null, kind: 'call_out', pay: 'pto', why: 'Sick' }, db)
  ok(row.status === 'approved' && row.logged_by === 'u-evan', 'saved approved, stamped with who logged it')
  const cap = db.tables.capacity_overrides
  ok(cap.length === 1 && cap[0].override_date === '2026-11-16' && cap[0].hours_reduction === 8 && cap[0].team_member_id === 'kay', 'a capacity row is written for the PAST day')
  ok(availableHours(kay, '2026-11-16', '2026-11-20', cap, 40) === 32, 'Reports’ ring: that week’s available hours drop 40 → 32')
  const s = callOutStats(db.tables.pto_requests, new Set(), '2025-12-29', '2026-12-29')
  ok(s.total === 1 && s.byWeekday[0] === 1 && s.byPerson.get('kay').total === 1, 'Reports’ call-out card: counted, on Monday, under the person')
  ok(computeBalance(kay, policy, db.tables.pto_requests, '2026-12-29').used === 1, 'PTO-paid: the balance spends 1 day')
  ok(rowStatus(row).label === 'PTO', 'reads "PTO"')

  // Unpaid, accountant already told → never queued.
  const told = await logTimeOff({ ...base, startDate: '2026-11-18', endDate: '2026-11-18', hours: 4, kind: 'call_out', pay: 'unpaid', why: 'Family', accountantTold: true }, db)
  ok(rowStatus(told).key === 'unpaid_told' && accountantList(db.tables.pto_requests).length === 0, '"accountant already told" keeps it off the accountant list')
  ok(db.tables.capacity_overrides.find((r) => r.override_date === '2026-11-18').hours_reduction === 4, 'a part day takes its hours')
  ok(computeBalance(kay, policy, db.tables.pto_requests, '2026-12-29').used === 1, 'unpaid spends no PTO')

  // Undecided call-out → the settle queue.
  const later = await logTimeOff({ ...base, startDate: '2026-11-19', endDate: '2026-11-19', hours: null, kind: 'call_out', pay: null, why: 'Other' }, db)
  ok(rowStatus(later).settle && undecidedCallOuts(db.tables.pto_requests).length === 1, 'an undecided past call-out waits under "decide PTO or unpaid"')

  // A past REQUEST: PTO by default, 2 days.
  const req = await logTimeOff({ ...base, startDate: '2026-11-23', endDate: '2026-11-24', hours: null, kind: 'request', pay: 'pto', reason: 'Personal' }, db)
  ok(req.kind === 'request' && req.reason === 'Personal' && req.why === null && computeBalance(kay, policy, db.tables.pto_requests, '2026-12-29').used === 3, 'a past request spends its 2 days (3 used in all)')
  ok(timeOffRow({ ...base, startDate: '2026-11-25', endDate: '2026-11-25', hours: null, kind: 'call_out', pay: 'pto', accountantTold: true }, 'now').accountant_sent_at === null, 'the accountant stamp is only ever set on unpaid time')

  ok(overlappingTimeOff(db.tables.pto_requests, 'kay', '2026-11-16', '2026-11-16').length === 1 && overlappingTimeOff(db.tables.pto_requests, 'kay', '2026-11-17', '2026-11-17').length === 0 && overlappingTimeOff(db.tables.pto_requests, 'someone-else', '2026-11-16', '2026-11-16').length === 0, 'a day the person already has is caught (so it can’t be paid twice)')
}

// ── 5. wiring ───────────────────────────────────────────────────────────────
console.log('\nwiring')
const read = (p) => fs.readFileSync(p, 'utf8')
const pto = read('lib/pto.ts')
const today = read('components/team/TeamToday.tsx')
const person = read('components/team/PersonView.tsx')
const parts = read('components/team/team-parts.tsx')
const modal = read('components/team/CallOutModal.tsx')
const reports = read('components/team/TeamReports.tsx')
const chip = read('components/team/TimeOffChip.tsx')
ok(/rowStatus\(row\)/.test(chip), 'the chip takes its words from rowStatus')
for (const [name, src] of [['Today', today], ['person Time-off tab', person], ['Setup list', parts]]) {
  ok(/<TimeOffChip row=/.test(src), `${name} draws the one chip`)
  ok(!/accountant not told yet|Unpaid · accountant|'Not decided'|Paid \(PTO\)|PTO or unpaid\? Not decided|'Call-out' : 'PTO'/.test(src), `${name} composes no status wording of its own`)
}
const labelRe = /Waiting for approval|Unpaid — accountant|Called out — decide/
ok(labelRe.test(pto) && [today, person, parts, modal, reports].every((s) => !labelRe.test(s)), 'the seven labels are written in lib/pto and nowhere else')
ok(/\{st\.settle && <button onClick=\{\(\) => void pay\(r, 'pto'\)\}/.test(person) && /\{st\.settle && <button onClick=\{\(\) => void pay\(r, 'unpaid'\)\}/.test(person) && (person.match(/void pay\(r, /g) || []).length === 2 && !/r\.pay !== 'pto' &&/.test(person), 'person tab: Use PTO / Unpaid only when rowStatus says settle')
ok((pto.match(/\.from\('pto_requests'\)\s*\.insert\(/g) || []).length === 2 && /\.from\('pto_requests'\)\s*\.insert\(timeOffRow\(/.test(pto) && /supabase\.from\('pto_requests'\)\.insert\(\{/.test(pto), 'manager-logged time off has ONE insert (logTimeOff); the worker’s request keeps its own')
ok(/logTimeOff\(/.test(modal) && /logTimeOff\(/.test(person) && !/logCallOut/.test(modal + person + pto), 'the modal and "Add past time off" both go through logTimeOff')
ok(/Called out<\/button>/.test(modal) && /Working from home<\/button>/.test(modal) && /Log time off \/ WFH/.test(modal), 'the modal is "Log time off / WFH" with the two kinds')
ok(!/mailto:|accountantEmail|Email accountant|href=\{mailto\}/.test(today + pto) && /Copy for accountant/.test(today) && /navigator\.clipboard\.writeText\(acctText\)/.test(today), 'Today: "Copy for accountant" — the mailto is gone')
ok(/markAccountantSent\(\[r\.id\]\)/.test(today) && /Mark all sent/.test(today), 'each accountant row has its own Sent; "Mark all sent" stays')
ok(/Add past time off/.test(person) && /isManager && <AddPastTimeOff/.test(person) && /end > today/.test(person) && /overlappingTimeOff\(/.test(person), '"Add past time off": managers only, past days only, refuses a day already logged')
ok(/callOutStats\(ptoRequests, holidaySet\(yearOverrides\), yearFrom, today, 'wfh'\)/.test(reports) && (reports.match(/<WeekdayBars /g) || []).length === 2, 'Reports: a WFH section with the same weekday bars')
const mig = read('db/migrations/145_pto_wfh_kind.sql')
ok(/CHECK \(kind IN \('request', 'call_out', 'wfh'\)\)/.test(mig) && /position\('wfh' in def\) = 0/.test(mig) && /NOTIFY pgrst, 'reload schema';\s*$/.test(mig.trim()), '145: kind gains wfh, safe to re-run, reloads the schema')
ok(!/pay_check|ADD COLUMN|\bUPDATE\b/i.test(mig.replace(/--.*$/gm, '')), '145 touches nothing else (pay CHECK unchanged, no column, no row rewritten)')

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
