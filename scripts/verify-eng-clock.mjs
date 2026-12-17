// ============================================================================
// verify-eng-clock.mjs — the department clock on /engineering (2026-12-17)
// Run: npx tsx scripts/verify-eng-clock.mjs     (pure + static)
// ============================================================================
import fs from 'fs'
import { clockDeptsFor, tapDept } from '../lib/eng-clock.ts'
let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m) } else { fail++; console.log('  ✗', m) } }
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const read = (f) => fs.readFileSync(f, 'utf8')

console.log('Who gets the bar')
const D = [
  { id: 'cnc', name: 'CNC' }, { id: 'eng', name: 'Engineering' }, { id: 'asm', name: 'Assembly' },
  { id: 'mg', name: 'MGMT', counts_in_capacity: false }, { id: 'pm', name: 'Management' }, { id: 'old', name: 'Old', active: false },
]
const who = (ids) => clockDeptsFor(ids, D, ['eng']).map((d) => d.id)
ok(eq(who(['mg', 'eng', 'cnc', 'asm']), ['eng', 'cnc', 'asm']), 'eng + CNC + assembly (+ MGMT) → the three, engineering first')
ok(eq(who(['eng']), []), 'engineering only → no bar')
ok(eq(who(['eng', 'mg', 'pm', 'old']), []), 'engineering + management / inactive dept → no bar')
ok(eq(who(['cnc', 'asm']), []), 'no engineering → no bar')

console.log('Tapping a department')
const [E, C, A] = clockDeptsFor(['eng', 'cnc', 'asm'], D, ['eng'])
const two = [{ id: 's1' }, { id: 's2' }]
const on = (d, s = null, p = 'p') => ({ project_id: p, subproject_id: s, department_id: d })
const tap = (dept, subs, running) => tapDept({ dept, projectId: 'p', subs, running })
ok(eq(tap(C, two, on('eng')), { kind: 'ask' }), 'eng → CNC on a 2-part job asks which part')
ok(eq(tap(C, [{ id: 's1' }], null), { kind: 'start', subprojectId: 's1' }), 'one part → tagged, no question')
ok(eq(tap(C, [], null), { kind: 'start', subprojectId: null }), 'no parts → starts')
ok(eq(tap(A, two, on('cnc', 's2')), { kind: 'start', subprojectId: 's2' }), 'CNC → Assembly keeps the part')
ok(eq(tap(A, two, on('cnc', 's2', 'other')), { kind: 'ask' }), 'a part from another job is never carried over')
ok(eq(tap(E, two, on('cnc', 's2')), { kind: 'start', subprojectId: null }), 'back to engineering = whole job, like a row Start')
ok(eq(tap(C, two, on('cnc', 's1')), { kind: 'none' }), 'tapping the running department does nothing')

console.log('Wiring')
const board = read('components/engineering/EngBoard.tsx'), lib = read('lib/eng-board.ts'), page = read('app/(app)/engineering/page.tsx')
ok(/clockDepts\.length > 0 && \(\s*<ClockBar/.test(board), 'the bar renders only for people in clockDepts')
ok(/running\.project_id === a\.project_id && isEngEntry\(running\)/.test(board) && /running\.project_id === pid && isEngEntry\(running\)/.test(board), 'a CNC clock never reads (or stops) as the engineering row')
ok(/clockEntries: \(clockRes\.data/.test(lib) && /\.in\('user_id', userIds\)\.in\('department_id', engDeptIds\)/.test(lib), 'shop time is loaded apart from the engineering entries the plan uses')
ok(/isStillRunning\(entry\.id\)/.test(page), 'Stop leaves an entry alone if it was already stopped elsewhere')
ok(!/trent/i.test((read('lib/eng-clock.ts') + read('components/engineering/ClockBar.tsx')).replace(/^\/\/.*$/gm, '')), 'nobody is hard-coded')

console.log(`\n${fail ? '❌ FAIL' : 'PASS'} — ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
