import dns from 'node:dns'
import { Agent, setGlobalDispatcher } from 'undici'
try {
  dns.setDefaultResultOrder('ipv4first')
  setGlobalDispatcher(
    new Agent({
      connect: {
        family: 4,
      } as any,
    })
  )
} catch (e) {
  console.warn('[SCEDULAR AI] Warning setting IPv4 dispatcher:', e)
}

export interface ToolDef { name: string; description: string; parameters: Record<string, unknown> }
type ChatMsg = { role: string; content?: string | null; tool_calls?: any[]; tool_call_id?: string; name?: string }

const clean = (t: string | null | undefined) => (t ? t.replace(/<think>[\s\S]*?<\/think>/g, '').trim() : null)

/* ── 1. Google Gemini Native API Implementation ── */
export const GEMINI_LITE_MODEL = process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite'
export const GEMINI_HEAVY_MODEL = process.env.GEMINI_HEAVY_MODEL || 'gemini-3.8-flash'

// Track recent request timestamps to throttle before hitting 429
const recentRequests: number[] = []
let lastHeavyModelCallAt = 0

function shouldEscalateToHeavyModel(messages: ChatMsg[]): boolean {
  const lastUserMsg = [...messages].reverse().find(m => m.role === 'user')?.content || ''
  const text = lastUserMsg.toLowerCase()
  const heavyKeywords = [
    'deep audit',
    'exhaustive proof',
    'multi-constraint',
    'combinatorial',
    'prove impossible',
    'optimal timetable schedule',
  ]
  const wantsHeavy = heavyKeywords.some(kw => text.includes(kw))
  if (!wantsHeavy) return false

  // Protect 5 RPM free-tier ceiling: if called in last 15s, keep on Flash-Lite
  if (Date.now() - lastHeavyModelCallAt < 15000) {
    console.log('[SCEDULAR AI] Heavy tier requested but throttled (5 RPM ceiling); falling back to Flash-Lite.')
    return false
  }
  return true
}

function getGeminiCandidateModels(messages: ChatMsg[]): string[] {
  if (shouldEscalateToHeavyModel(messages)) {
    lastHeavyModelCallAt = Date.now()
    return [GEMINI_HEAVY_MODEL, GEMINI_LITE_MODEL]
  }
  return [GEMINI_LITE_MODEL]
}

async function fetchGeminiWithQueueAndBackoff(
  url: string,
  payload: any,
  apiKey: string,
  maxRetries = 2
): Promise<Response> {
  let attempt = 0
  while (true) {
    attempt++
    const now = Date.now()
    while (recentRequests.length > 0 && now - recentRequests[0] > 60000) {
      recentRequests.shift()
    }

    // If approaching the 30 RPM ceiling (> 24 requests in last 60s), pace requests by 1500ms
    if (recentRequests.length >= 24) {
      console.warn(`[SCEDULAR AI] Burst pace limit active (${recentRequests.length} reqs in 60s). Pacing by 1500ms...`)
      await new Promise(r => setTimeout(r, 1500))
    }

    recentRequests.push(Date.now())

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(45000),
      })

      // Check 429 Rate Limit or 503 High Demand
      if (res.status === 429 || res.status === 503) {
        if (attempt <= maxRetries) {
          const delayMs = attempt === 1 ? 2000 : 4000
          console.warn(`[SCEDULAR AI] Gemini returned HTTP ${res.status}. Backing off for ${delayMs}ms (retry ${attempt}/${maxRetries})...`)
          await new Promise(r => setTimeout(r, delayMs))
          continue
        }
      }

      return res
    } catch (err: any) {
      if (attempt <= maxRetries) {
        const delayMs = attempt === 1 ? 1500 : 3000
        console.warn(`[SCEDULAR AI] Gemini network error: ${err?.message}. Retrying in ${delayMs}ms...`)
        await new Promise(r => setTimeout(r, delayMs))
        continue
      }
      throw err
    }
  }
}

function buildGeminiContents(messages: ChatMsg[]): { systemPrompt: string; contents: any[] } {
  let systemPrompt = ''
  const raw: Array<{ role: 'user' | 'model'; text: string }> = []

  for (const m of messages) {
    const text = (m.content || '').trim()
    if (!text) continue

    // Absorb system instructions AND any synthetic rolling-history summaries into systemPrompt
    // This guarantees synthetic summaries never collide with user/model turn alternation rules.
    if (
      m.role === 'system' ||
      text.startsWith('[Summary of earlier conversation') ||
      text.startsWith('[Conversation summary') ||
      text.startsWith('[Previous context') ||
      text.startsWith('Earlier in this chat') ||
      text.startsWith('Earlier in this session')
    ) {
      systemPrompt += (systemPrompt ? '\n\n' : '') + text
      continue
    }

    // Skip generic error bubbles from previous failed turns so they never poison history
    if (text.includes("I couldn't get an answer just now") || text.includes('temporarily unavailable')) {
      continue
    }

    const role = m.role === 'assistant' ? 'model' : 'user'
    raw.push({ role, text })
  }

  // Ensure conversation starts with a user turn
  while (raw.length > 0 && raw[0].role !== 'user') {
    raw.shift()
  }

  // Merge consecutive turns with the same role into one turn, separating with a clean paragraph break (\n\n)
  // to ensure neither message text is lost or run together.
  const contents: any[] = []
  for (const item of raw) {
    if (contents.length > 0 && contents[contents.length - 1].role === item.role) {
      contents[contents.length - 1].parts[0].text += '\n\n' + item.text
    } else {
      contents.push({ role: item.role, parts: [{ text: item.text }] })
    }
  }

  return { systemPrompt, contents }
}

async function callGemini(apiKey: string, messages: Array<{ role: string; content: string }>): Promise<string | null> {
  const { systemPrompt, contents } = buildGeminiContents(messages as ChatMsg[])
  if (!contents.length) return null

  const candidateModels = getGeminiCandidateModels(messages as ChatMsg[])
  for (const model of candidateModels) {
    try {
      const payload = {
        contents,
        ...(systemPrompt ? { systemInstruction: { parts: [{ text: systemPrompt }] } } : {}),
      }
      const res = await fetchGeminiWithQueueAndBackoff(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        payload,
        apiKey
      )
      if (!res.ok) {
        const err = await res.text().catch(() => '')
        console.warn(`[SCEDULAR AI] [Gemini] Model ${model} HTTP ${res.status}: ${err.slice(0, 150)}`)
        continue
      }
      const data: any = await res.json()
      const text = clean(data?.candidates?.[0]?.content?.parts?.[0]?.text)
      if (text) return text
    } catch (err: any) {
      console.warn(`[SCEDULAR AI] [Gemini] ${model} network error: ${err?.message ?? err}`)
    }
  }
  return null
}

async function callGeminiWithTools(
  apiKey: string,
  messages: ChatMsg[],
  tools: ToolDef[],
  runTool: (name: string, args: any) => Promise<unknown>,
  maxSteps = 6,
): Promise<string | null> {
  const { systemPrompt, contents: initialContents } = buildGeminiContents(messages)
  if (!initialContents.length) return null

  const geminiTools = [{
    functionDeclarations: tools.map(t => ({
      name: t.name,
      description: t.description,
      parameters: {
        type: 'OBJECT',
        properties: (t.parameters?.properties as any) || {},
        required: (t.parameters?.required as any) || [],
      },
    })),
  }]

  const candidateModels = getGeminiCandidateModels(messages)

  for (const model of candidateModels) {
    try {
      let activeContents = JSON.parse(JSON.stringify(initialContents))
      let success = false
      let finalAnswer: string | null = null

      for (let step = 0; step <= maxSteps; step++) {
        const payload: any = {
          contents: activeContents,
          ...(step < maxSteps ? { tools: geminiTools } : {}),
          ...(systemPrompt ? { systemInstruction: { parts: [{ text: systemPrompt }] } } : {}),
        }

        const res = await fetchGeminiWithQueueAndBackoff(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          payload,
          apiKey
        )

        if (!res.ok) {
          const errTxt = await res.text().catch(() => '')
          console.warn(`[SCEDULAR AI] [Gemini] HTTP ${res.status} on ${model}: ${errTxt.slice(0, 180)}`)
          break // break step loop to allow graceful fallback to Flash-Lite or Groq
        }

        const data: any = await res.json()
        const candidate = data.candidates?.[0]
        if (!candidate?.content) break

        const parts = candidate.content.parts || []
        const fnCallParts = parts.filter((p: any) => p.functionCall)
        if (!fnCallParts.length) {
          const textPart = parts.find((p: any) => p.text)
          finalAnswer = clean(textPart?.text)
          success = true
          break
        }

        // Parallelize all tool calls emitted in this turn
        const toolResponses = await Promise.all(
          fnCallParts.map(async (p: any) => {
            const fnCall = p.functionCall
            let toolResult: unknown
            try {
              toolResult = await runTool(fnCall.name, fnCall.args || {})
            } catch (e: any) {
              toolResult = { error: String(e?.message ?? e) }
            }
            const fnResponse: any = {
              name: fnCall.name,
              response: toolResult && typeof toolResult === 'object' && !Array.isArray(toolResult) ? toolResult : { result: toolResult },
            }
            if (fnCall.id) fnResponse.id = fnCall.id
            return { functionResponse: fnResponse }
          })
        )

        // Preserve model candidate content verbatim (including thoughtSignature for Gemini 3.5)
        activeContents.push(candidate.content)
        activeContents.push({
          role: 'user',
          parts: toolResponses,
        })
      }

      if (success && finalAnswer) {
        return finalAnswer
      }
    } catch (err: any) {
      console.warn(`[SCEDULAR AI] [Gemini] Error with model ${model}: ${err?.message ?? err}. Trying fallback...`)
    }
  }

  return null
}

/* ── 2. Groq Cloud Implementation ── */
async function callGroq(apiKey: string, messages: Array<{ role: string; content: string }>): Promise<string | null> {
  const model = process.env.GROQ_MODEL || 'qwen/qwen3.8-27b'
  const apiBase = process.env.GROQ_API_BASE || 'https://api.groq.com/openai/v1'

  try {
    const response = await fetch(`${apiBase}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.3,
      }),
    })

    if (!response.ok) {
      const errText = await response.text().catch(() => '')
      console.error(`[SCEDULAR AI] [Groq] HTTP ${response.status} | model: ${model} | ${errText.slice(0, 250)}`)
      return null
    }

    const data: any = await response.json()
    return clean(data?.choices?.[0]?.message?.content)
  } catch (err: any) {
    console.error(`[SCEDULAR AI] [Groq] Network error: ${err?.message ?? err}`)
    return null
  }
}

async function callGroqWithTools(
  apiKey: string,
  messages: ChatMsg[],
  tools: ToolDef[],
  runTool: (name: string, args: any) => Promise<unknown>,
  maxSteps = 6,
): Promise<string | null> {
  const apiBase = process.env.GROQ_API_BASE || 'https://api.groq.com/openai/v1'
  const model = process.env.GROQ_MODEL || 'qwen/qwen3.8-27b'
  const convo: ChatMsg[] = [...messages]

  for (let step = 0; step <= maxSteps; step++) {
    let data: any
    try {
      const send = () =>
        fetch(`${apiBase}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            model,
            messages: convo,
            temperature: 0.2,
            ...(step < maxSteps ? { tools: tools.map(t => ({ type: 'function', function: t })), tool_choice: 'auto' } : {}),
          }),
        })

      let r = await send()

      // Rate limit backoff for Groq free tier: at most 1 fast retry up to 3s to prevent 60s client timeout
      for (let tries = 0; r.status === 429 && tries < 1; tries++) {
        const txt = await r.text().catch(() => '')
        const wait = Math.min(3, Number(/try again in ([\d.]+)s/i.exec(txt)?.[1] ?? 2) + 1)
        console.warn(`[SCEDULAR AI] [Groq] Rate limited (429). Retrying in ${wait}s...`)
        await new Promise(res => setTimeout(res, wait * 1000))
        r = await send()
      }

      if (!r.ok) {
        console.error(`[SCEDULAR AI] [Groq] HTTP ${r.status} | model: ${model} | ${(await r.text().catch(() => '')).slice(0, 250)}`)
        return null
      }

      data = await r.json()
    } catch (err: any) {
      console.error(`[SCEDULAR AI] [Groq] Tools network error: ${err?.message ?? err}`)
      return null
    }

    const msg = data?.choices?.[0]?.message
    if (!msg) return null

    const calls: any[] = msg.tool_calls ?? []
    if (!calls.length) return clean(msg.content)

    convo.push({ role: 'assistant', content: msg.content ?? null, tool_calls: calls })
    // Parallelize all tool calls emitted in this turn to avoid cascading latency
    const toolOutputs = await Promise.all(
      calls.map(async c => {
        let out: unknown
        try {
          out = await runTool(c.function?.name, JSON.parse(c.function?.arguments || '{}'))
        } catch (e: any) {
          out = { error: String(e?.message ?? e) }
        }
        let s = JSON.stringify(out)
        if (s.length > 5000) s = s.slice(0, 5000) + '…(truncated)'
        return { id: c.id, name: c.function?.name, content: s }
      })
    )
    for (const item of toolOutputs) {
      convo.push({ role: 'tool', tool_call_id: item.id, name: item.name, content: item.content })
    }
  }

  return null
}

/* ── Public Entry Points: Multi-Provider with Gemini Priority & Groq Fallback ── */

export async function callLlm(messages: Array<{ role: string; content: string }>): Promise<string | null> {
  const geminiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY
  if (geminiKey && !geminiKey.includes('your_') && geminiKey.trim().length > 3) {
    const res = await callGemini(geminiKey.trim(), messages)
    if (res) return res
    console.warn('[SCEDULAR AI] Gemini failed; falling back to Groq...')
  }

  const groqKey = process.env.GROQ_API_KEY || process.env.LLM_API_KEY
  if (groqKey && !groqKey.includes('your_') && groqKey.trim().length > 3) {
    return await callGroq(groqKey.trim(), messages)
  }

  return null
}

export async function callLlmWithTools(
  messages: ChatMsg[],
  tools: ToolDef[],
  runTool: (name: string, args: any) => Promise<unknown>,
  maxSteps = 6,
): Promise<string | null> {
  const geminiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY
  if (geminiKey && !geminiKey.includes('your_') && geminiKey.trim().length > 3) {
    const res = await callGeminiWithTools(geminiKey.trim(), messages, tools, runTool, maxSteps)
    if (res) return res
    console.warn('[SCEDULAR AI] Gemini tool call failed; falling back to Groq...')
  }

  const groqKey = process.env.GROQ_API_KEY || process.env.LLM_API_KEY
  if (groqKey && !groqKey.includes('your_') && groqKey.trim().length > 3) {
    return await callGroqWithTools(groqKey.trim(), messages, tools, runTool, maxSteps)
  }

  return null
}
