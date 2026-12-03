// Read-only: why does /pipeline put a job where it does? Prints the job's
// stage, its engineering assignment, and every time entry by department.
// Run: npx tsx scripts/inspect-pipeline-job.mjs "Hunt"
import { createClient } from '@supabase/supabase-js'
import fs from 'fs'
import path from 'path'
for (const line of fs.readFileSync(path.join(process.cwd(), '.env.local'), 'utf8').split('\n')) {
  const k = line.slice(0, line.indexOf('=')).trim()
  if (k && !line.trim().startsWith('#') && !process.env[k]) process.env[k] = line.slice(line.indexOf('=') + 1).trim()
}
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
const q = process.argv[2] || 'Hunt'
const { data: projs } = await db.from('projects').select('id, org_id, name, stage, route, due_date').ilike('name', `%${q}%`)
for (const p of projs || []) {
  console.log(`\n== ${p.name}  stage=${p.stage} route=${p.route} due=${p.due_date}`)
  const { data: depts } = await db.from('departments').select('id, name').eq('org_id', p.org_id)
  const dn = Object.fromEntries((depts || []).map((d) => [d.id, d.name]))
  const { data: asg } = await db.from('eng_assignments').select('member_id, done_at, board_hours').eq('project_id', p.id)
  console.log('  eng assignments:', JSON.stringify(asg))
  const { data: es } = await db.from('time_entries').select('user_id, department_id, started_at, duration_minutes, ended_at, notes').eq('project_id', p.id).order('started_at')
  const byDept = {}
  for (const e of es || []) { const k = dn[e.department_id] || '(no dept)'; byDept[k] = (byDept[k] || 0) + (Number(e.duration_minutes) || 0) / 60 }
  console.log('  hours by dept:', JSON.stringify(Object.fromEntries(Object.entries(byDept).map(([k, v]) => [k, Math.round(v * 10) / 10]))))
  const { data: users } = await db.from('users').select('id, name, email')
  const un = Object.fromEntries((users || []).map((u) => [u.id, u.name || u.email]))
  for (const e of (es || []).filter((e) => !/eng/i.test(dn[e.department_id] || 'eng'))) {
    console.log(`   ${String(e.started_at).slice(0, 10)}  ${un[e.user_id] || e.user_id}  ${dn[e.department_id]}  ${Math.round((Number(e.duration_minutes) || 0) / 6) / 10}h ${e.ended_at ? '' : '(RUNNING)'} ${e.notes || ''}`)
  }
}
