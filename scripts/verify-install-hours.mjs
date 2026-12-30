// ============================================================================
// verify-install-hours.mjs — PROVE install prefill hours reach the hours rollup
// ============================================================================
//   npx tsx scripts/verify-install-hours.mjs            # pure + static
//
// Bug (2026-11-30): lib/project-hours.ts rolled up estimate_lines ONLY, so the
// subproject INSTALL PREFILL (guys × days × 8) never reached capacity /
// schedule / team / reports (the Installation sub has 0 lines). Fix: both
// loaders fold subInstallHours(sub) into totalHours + the install dept bucket,
// UNSCALED by quantity (097: install is a per-JOB figure), gated the same way
// the bid cost is (install_included ?? false). Line-carried install stays.
// ============================================================================
import fs from 'fs'
process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://localhost:54321'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= 'stub'

const { computeInstallHours, subCardHours } = await import('../lib/install-prefill.ts')
const { subInstallHours } = await import('../lib/project-hours.ts')

let bad = 0,
  n = 0
const ok = (c, m) => {
  n++
  if (!c) {
    bad++
    console.log('  ✗ ' + m)
  }
}
const near = (a, b) => Math.abs(a - b) < 0.001

console.log('PURE — computeInstallHours (install-prefill)')
ok(near(computeInstallHours({ guys: 2, days: 3, included: true }), 48), '2 guys × 3 days × 8 = 48h')
ok(
  near(computeInstallHours({ guys: 2, days: 3, complexityPct: 25, ratePerHour: 99, included: true }), 48),
  'complexity % and rate do NOT change hours (they are cost-only)',
)
ok(near(computeInstallHours({ guys: 2, days: 3, included: false }), 0), 'install_included = false → 0h')
ok(near(computeInstallHours({ guys: 0, days: 3, included: true }), 0), '0 guys → 0h')
ok(near(computeInstallHours({ guys: 2, days: 0, included: true }), 0), '0 days → 0h')

console.log('PURE — subInstallHours (the shared loader helper)')
const sub = { id: 's1', consumable_markup_pct: null, install_guys: 2, install_days: 3, install_included: true }
ok(near(subInstallHours(sub), 48), 'a prefilled sub = 48h')
ok(near(subInstallHours({ ...sub, quantity: 3 }), 48), '⛔ quantity ×3 still 48h — install is per-JOB, not per-copy')
ok(near(subInstallHours({ ...sub, quantity: 99 }), 48), '⛔ any quantity → still 48h')
ok(near(subInstallHours({ ...sub, install_included: false }), 0), 'install_included = false → 0h')
ok(near(subInstallHours({ ...sub, install_included: null }), 0), 'null included (never opted in) → 0h (matches the bid cost gate)')
ok(near(subInstallHours({ id: 's', consumable_markup_pct: null }), 0), 'unconfigured sub → 0h')
ok(near(subInstallHours({ ...sub, install_days: '3' }), 48), 'string days (numeric column) coerces → 48h')

console.log('STATIC — both loaders wire it in, unscaled, line rollup untouched')
const src = fs.readFileSync('lib/project-hours.ts', 'utf8')
ok((src.match(/subInstallHours\(sub\)/g) || []).length >= 2, 'both loaders call subInstallHours(sub)')
ok(/totalHours \+= installHrs/.test(src), 'loadProjectDeptHours adds install to totalHours')
ok(
  /deptHours\[installDeptId\] = \(deptHours\[installDeptId\] \|\| 0\) \+ installHrs/.test(src),
  'loadProjectDeptHours adds install to the install dept bucket',
)
ok(
  /cur\.total \+= installHrs/.test(src) && /cur\.byDept\.install \+= installHrs/.test(src),
  'loadProjectsLaborHours adds install to total + byDept.install',
)
ok(
  !/installHrs\s*\*/.test(src) && !/subInstallHours\([^)]*\)\s*\*/.test(src),
  '⛔ install hours are never multiplied (unscaled by quantity)',
)
ok(
  (src.match(/install_guys, install_days, install_complexity_pct, install_rate_per_hour, install_included/g) || [])
    .length >= 2,
  'both loaders SELECT the install prefill columns',
)
ok(/cur\.byDept\[key\] \+= rollup\.hoursByDept\[key\]/.test(src), 'line-carried install (rollup) still adds — not removed')
ok(
  /deptHours\[deptId\] = \(deptHours\[deptId\] \|\| 0\) \+ hrs/.test(src),
  'line rollup dept bucket still adds in loadProjectDeptHours',
)

console.log('SUB CARD — chips + est include the sub\'s install prefill (12-30)')
{
  const zero = { eng: 0, cnc: 0, assembly: 0, finish: 0, install: 0 }
  const sum = (d) => d.eng + d.cnc + d.assembly + d.finish + d.install
  // Installation sub: 0 lines, prefill 2 guys × 10 days = 160h
  const pre = computeInstallHours({ guys: 2, days: 10, complexityPct: null, included: true })
  const inst = subCardHours({ totalHours: 0, hoursByDept: zero }, pre)
  ok(near(pre, 160) && near(inst.byDept.install, 160), 'prefill 2×10d → Ins chip 160h')
  ok(near(inst.est, 160), 'est includes the prefill (160h, not 0)')
  ok(near(sum(inst.byDept), inst.est), 'Installation card chips foot to est')
  // pantry-style, lines only: unchanged
  const pantry = { totalHours: 41.5, hoursByDept: { eng: 4, cnc: 6.5, assembly: 20, finish: 11, install: 0 } }
  const p = subCardHours(pantry, 0)
  ok(near(p.est, 41.5) && JSON.stringify(p.byDept) === JSON.stringify(pantry.hoursByDept), 'line-only sub unchanged')
  ok(near(sum(p.byDept), p.est) && p.byDept.install === 0, 'line-only chips still foot, no Ins chip')
  // cabinet sub with lines + line-carried install + prefill
  const mix = subCardHours({ totalHours: 50, hoursByDept: { eng: 5, cnc: 5, assembly: 20, finish: 12, install: 8 } }, 16)
  ok(near(mix.byDept.install, 24) && near(mix.est, 66) && near(sum(mix.byDept), mix.est), 'lines + line install + prefill: Ins 24h, est 66h, foots')
  // "includes install" off → no hours
  const off = computeInstallHours({ guys: 2, days: 10, complexityPct: null, included: false })
  ok(near(subCardHours({ totalHours: 0, hoursByDept: zero }, off).est, 0), 'install not included → card stays 0')
  ok(pantry.hoursByDept.install === 0 && zero.install === 0, 'inputs not mutated')
  const page = fs.readFileSync('app/(app)/projects/[id]/page.tsx', 'utf8')
  ok(/const cardHours = subCardHours\(rollup, installPrefillHours\)/.test(page), 'project page builds cardHours per sub')
  ok(/hoursFmt\(cardHours\.est\)/.test(page) && /cardHours\.byDept\[key\]/.test(page), 'card est + chips read cardHours')
  ok(!/hoursFmt\(rollup\.totalHours\)/.test(page) && !/rollup\.hoursByDept\[key\]/.test(page), 'no card figure left on the line-only rollup')
}

console.log(`\n${bad ? '✗ ' + bad + ' FAILED' : '✓ all'} ${n} checks`)
process.exit(bad ? 1 : 0)
