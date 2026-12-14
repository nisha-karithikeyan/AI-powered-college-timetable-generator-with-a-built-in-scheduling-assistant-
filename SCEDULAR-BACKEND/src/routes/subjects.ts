import { Router } from 'express'
import { z } from 'zod'
import { deleteSubject, getSubject, listSubjectPairs, listSubjects, upsertSubject } from '../db/repo.js'
import { normalizeSubjectCategory } from './setup.js'

export const subjectsRouter = Router()

const subjectSchema = z.object({
  id: z.string().min(1),
  code: z.string().min(1),
  name: z.string().min(1),
  deliveryType: z.enum(['THEORY', 'INTEGRATED', 'LAB', 'PROJECT']),
  category: z.preprocess(normalizeSubjectCategory, z.enum([
    'CORE', 'BASIC_SCIENCE', 'ENGINEERING_SCIENCE', 'HUMANITIES',
    'INTEGRATED', 'THEORY', 'LAB_ONLY', 'MANDATORY', 'ADDITIONAL',
    'PROFESSIONAL_ELECTIVE', 'OPEN_ELECTIVE', 'PROJECT', 'TRAINING',
    'VALUE_ADDED', 'OTHER',
  ])),
})

subjectsRouter.get('/', async (_req, res, next) => { try { res.json(await listSubjects()) } catch (err) { next(err) } })
subjectsRouter.get('/:id', async (req, res, next) => { try { const s = await getSubject(req.params.id); if (!s) return res.status(404).json({ error: 'Subject not found' }); res.json(s) } catch (err) { next(err) } })
subjectsRouter.post('/', async (req, res, next) => { try { const p = subjectSchema.safeParse(req.body); if (!p.success) return res.status(400).json({ error: p.error.flatten() }); await upsertSubject(p.data); res.status(201).json(p.data) } catch (err) { next(err) } })
subjectsRouter.put('/:id', async (req, res, next) => {
  try {
    const p = subjectSchema.safeParse({ ...req.body, id: req.params.id }); if (!p.success) return res.status(400).json({ error: p.error.flatten() })
    // a paired subject keeps its semester (this older route does not carry one, so it would clear it): unpair it first
    const cur = await getSubject(req.params.id)
    if (cur && (p.data as { semester?: string }).semester !== cur.semester && (await listSubjectPairs()).some(x => x.subjectIds.includes(cur.id))) {
      return res.status(409).json({ error: 'SUBJECT_PAIRED', message: `${cur.code} is paired with another subject, so its semester cannot change. Unpair it in Settings → Syllabus first.` })
    }
    await upsertSubject(p.data); res.json(p.data)
  } catch (err) { next(err) }
})
subjectsRouter.delete('/:id', async (req, res, next) => { try { await deleteSubject(req.params.id); res.status(204).end() } catch (err) { next(err) } })
