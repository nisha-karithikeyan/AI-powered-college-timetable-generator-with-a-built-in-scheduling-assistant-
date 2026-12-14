import { Router } from 'express'
import { z } from 'zod'
import { requireAuth } from '../auth/middleware.js'
import { runAssistant } from '../ai/assistant.js'
import { getAllocationSettings } from '../db/repo.js'

export const assistantRouter = Router()

/** The HOD can switch the assistant off for teachers (Settings -> Policy & cycle); the HOD is never blocked. */
async function enabledFor(role: string): Promise<boolean> {
  if (role === 'HOD') return true
  return (await getAllocationSettings()).facultyAiEnabled !== false
}

// GET /api/assistant/status -> { enabled } so the UI can hide the button for teachers
assistantRouter.get('/assistant/status', requireAuth, async (req, res, next) => {
  try { res.json({ enabled: await enabledFor(req.auth!.role) }) } catch (err) { next(err) }
})

const body = z.object({
  messages: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().min(1).max(6000) })).min(1).max(40),
  sessionId: z.string().min(1).max(128).optional(),
})

// POST /api/assistant/chat { messages: [{role, content}], sessionId?: string } -> { reply, drafts, sessionId }
assistantRouter.post('/assistant/chat', requireAuth, async (req, res, next) => {
  try {
    const t0 = Date.now()
    console.log(`[assistantRouter] POST /assistant/chat from ${req.auth?.facultyId} (${req.auth?.role}) sessionId: ${req.body?.sessionId || 'new'}`)
    if (!(await enabledFor(req.auth!.role))) return res.status(403).json({ error: 'AI_DISABLED', message: 'SCEDULAR AI has been turned off for faculty by your HOD.' })
    const p = body.safeParse(req.body)
    if (!p.success || p.data.messages[p.data.messages.length - 1].role !== 'user') return res.status(400).json({ error: 'INVALID_INPUT', message: 'Send the conversation, ending with your question.' })
    console.log(`[assistantRouter] Input validated (${p.data.messages.length} messages). Running runAssistant...`)
    const out = await runAssistant({
      facultyId: req.auth!.facultyId,
      role: req.auth!.role,
      history: p.data.messages,
      sessionId: p.data.sessionId,
    })
    console.log(`[assistantRouter] runAssistant finished in ${Date.now() - t0}ms, out: ${!!out}`)
    if (!out) return res.status(503).json({ error: 'AI_UNAVAILABLE', message: 'The SCEDULAR AI Assistant is temporarily unavailable. Please try again in a moment.' })
    res.json(out)
  } catch (err) {
    console.error('[assistantRouter] Exception:', err)
    next(err)
  }
})
