/**
 * Give every even-semester lab subject the whole active lab pool.
 *
 * The department has more lab sections than rooms, so a room cannot belong to
 * one subject. A `sectionId: null` mapping is a global mapping: the solver may
 * put any section of that subject in any of the listed rooms. This makes the
 * lab room a shared pool while keeping the existing section-specific choices.
 *
 * Usage:
 *   node scripts/pool_even_lab_rooms.mjs [path/to/scedular_local_db.json] [--dry-run]
 *
 * It writes a timestamped backup before changing the file.
 */
import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const fileArg = args.find(a => !a.startsWith('--'))
const file = path.resolve(fileArg ?? 'data/scedular_local_db.json')
const db = JSON.parse(fs.readFileSync(file, 'utf8'))
const EVEN = new Set(['II', 'IV', 'VI'])

const subjectsById = new Map((db.subjects ?? []).map(s => [s.id, s]))
const activeEvenSectionIds = new Set((db.sections ?? [])
  .filter(s => s.active !== false && EVEN.has(s.semester))
  .map(s => s.id))
const labSubjectIds = new Set((db.sectionSubjects ?? [])
  .filter(o => activeEvenSectionIds.has(o.sectionId))
  .map(o => o.subjectId)
  .filter(id => {
    const subject = subjectsById.get(id)
    return !!subject && EVEN.has(subject.semester) && Number(subject.labPeriods) > 0
  }))

const activeLabs = (db.labs ?? []).filter(l => l.active !== false)
if (activeLabs.length === 0) throw new Error('No active labs found.')

const has = new Set((db.labMappings ?? []).map(m => `${m.labId}\u0000${m.subjectId}\u0000${m.sectionId ?? ''}`))
let added = 0
const mappings = [...(db.labMappings ?? [])]
for (const subjectId of [...labSubjectIds].sort()) {
  for (const lab of activeLabs) {
    const key = `${lab.id}\u0000${subjectId}\u0000`
    if (has.has(key)) continue
    has.add(key)
    mappings.push({ labId: lab.id, sectionId: null, subjectId })
    added++
  }
}
db.labMappings = mappings

const summary = {
  file,
  dryRun,
  evenLabSubjects: labSubjectIds.size,
  activeLabs: activeLabs.length,
  mappingsAdded: added,
  mappingsBefore: mappings.length - added,
  mappingsAfter: mappings.length,
}
console.log(JSON.stringify(summary, null, 2))

if (!dryRun && added > 0) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backup = path.join(path.dirname(file), `scedular_local_db.backup-even-labs-${stamp}.json`)
  fs.copyFileSync(file, backup)
  fs.writeFileSync(file, JSON.stringify(db, null, 2))
  console.log(`Backup: ${backup}`)
}
