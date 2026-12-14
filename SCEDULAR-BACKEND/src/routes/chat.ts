import { Router } from 'express'
import { EventEmitter } from 'events'
import { z } from 'zod'
import { requireAuth } from '../auth/middleware.js'
import { getLocalDb, saveLocalDb } from '../db/localDb.js'
import { getFaculty, listFaculty, listPhotoTimes } from '../db/repo.js'
import { callLlm } from '../ai/llm.js'
import type {
  ChatConversation,
  ChatMember,
  ChatExtendedMessage,
  StoredChatAttachment,
  ChatAttachmentMeta,
} from '../types.js'

export const chatRouter = Router()

// Real-time chat event emitter for instant push
export const chatEmitter = new EventEmitter()
chatEmitter.setMaxListeners(300)

// In-memory presence map: facultyId -> lastActiveTimestamp (ms)
const presenceMap = new Map<string, number>()

export function touchPresence(facultyId: string) {
  if (facultyId) {
    presenceMap.set(facultyId, Date.now())
  }
}

export function isFacultyOnline(facultyId: string): boolean {
  const lastActive = presenceMap.get(facultyId)
  if (!lastActive) return false
  // Online if active within the last 70 seconds
  return Date.now() - lastActive < 70000
}

export function getFacultyPresence(facultyId: string): { isOnline: boolean; lastSeenAt: string | null } {
  const lastActive = presenceMap.get(facultyId)
  if (!lastActive) {
    return { isOnline: false, lastSeenAt: null }
  }
  const isOnline = Date.now() - lastActive < 70000
  return {
    isOnline,
    lastSeenAt: new Date(lastActive).toISOString(),
  }
}

// Automatically touch presence on any chat interaction and disable ALL caching for chat endpoints
chatRouter.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0')
  res.setHeader('Pragma', 'no-cache')
  res.setHeader('Expires', '0')
  if ((req as any).auth?.facultyId) {
    touchPresence((req as any).auth.facultyId)
  }
  next()
})

// In-memory ephemeral typing status: chatId -> Map<facultyId, { name: string; expiry: number }>
const typingMap = new Map<string, Map<string, { name: string; expiry: number }>>()

interface ChatDb {
  chatConversations: ChatConversation[]
  chatMembers: ChatMember[]
  chatMessages: ChatExtendedMessage[]
  chatAttachments: StoredChatAttachment[]
}

export function getChatDb(): ReturnType<typeof getLocalDb> & ChatDb {
  const db = getLocalDb()
  if (!db.chatConversations) db.chatConversations = []
  if (!db.chatMembers) db.chatMembers = []
  if (!db.chatMessages) db.chatMessages = []
  if (!db.chatAttachments) db.chatAttachments = []
  return db as ReturnType<typeof getLocalDb> & ChatDb
}

function cleanExpiredTyping(chatId: string) {
  const map = typingMap.get(chatId)
  if (!map) return []
  const now = Date.now()
  for (const [id, val] of map.entries()) {
    if (val.expiry <= now) map.delete(id)
  }
  return Array.from(map.entries()).map(([facultyId, val]) => ({ facultyId, name: val.name }))
}

/**
 * Automatically ensures the official AIDS DEPARTMENT group exists and contains EVERY faculty member.
 * Whenever any faculty member is added or imported, they are automatically enrolled here.
 */
export async function syncDepartmentGroup(db?: ReturnType<typeof getChatDb>): Promise<ChatConversation | null> {
  try {
    const chatDb = db || getChatDb()
    const allFaculty = await listFaculty()
    const allFacultyIds = allFaculty.map(f => f.id)
    if (allFacultyIds.length === 0) return null

    const now = new Date().toISOString()
    const hod = allFaculty.find(f => f.role === 'HOD') || allFaculty[0]
    const hodId = hod ? hod.id : 'FAC-001'
    const hodName = hod ? hod.name : 'HOD'

    // Match either the group Dr. S. MALATHI created or any group named AIDS DEPARTMENT
    let deptGroup = chatDb.chatConversations.find(
      c => c.type === 'GROUP' && (
        c.id === 'grp_aids_department' ||
        (c.name && c.name.trim().toUpperCase() === 'AIDS DEPARTMENT') ||
        (c.name && c.name.trim().toUpperCase().includes('AIDS DEPARTMENT'))
      )
    )

    let changed = false

    if (!deptGroup) {
      deptGroup = {
        id: 'grp_aids_department',
        type: 'GROUP',
        name: 'AIDS DEPARTMENT',
        description: 'Official department group for all faculty members and HOD.',
        photoUrl: null,
        creatorId: hodId,
        createdAt: now,
        updatedAt: now,
        memberIds: allFacultyIds,
        lastMessage: null,
      }
      chatDb.chatConversations.push(deptGroup)
      changed = true

      for (const fid of allFacultyIds) {
        chatDb.chatMembers.push({
          chatId: deptGroup.id,
          facultyId: fid,
          role: fid === hodId ? 'ADMIN' : 'MEMBER',
          joinedAt: now,
        })
      }

      const welcomeMsg: ChatExtendedMessage = {
        id: `msg_sys_${Date.now()}_dept_welcome`,
        chatId: deptGroup.id,
        senderId: 'SYSTEM',
        senderName: 'System',
        text: `Welcome to the AIDS DEPARTMENT group! All department faculty are automatically added here to coordinate and chat.`,
        sentAt: now,
        status: 'SENT',
        attachment: null,
        readBy: { [hodId]: now },
      }
      chatDb.chatMessages.push(welcomeMsg)
      deptGroup.lastMessage = {
        id: welcomeMsg.id,
        senderId: 'SYSTEM',
        senderName: 'System',
        text: welcomeMsg.text,
        sentAt: now,
      }
    } else {
      // Ensure description is present
      if (!deptGroup.description) {
        deptGroup.description = 'Official department group for all faculty members and HOD.'
        changed = true
      }

      // Check for any faculty who are missing from memberIds
      const currentMemberSet = new Set(deptGroup.memberIds || [])
      const missingFaculty = allFaculty.filter(f => !currentMemberSet.has(f.id))

      if (missingFaculty.length > 0) {
        const missingIds = missingFaculty.map(f => f.id)
        deptGroup.memberIds = Array.from(new Set([...(deptGroup.memberIds || []), ...missingIds]))
        deptGroup.updatedAt = now
        changed = true

        const existingChatMembers = new Set(
          chatDb.chatMembers.filter(m => m.chatId === deptGroup!.id).map(m => m.facultyId)
        )

        for (const f of missingFaculty) {
          if (!existingChatMembers.has(f.id)) {
            chatDb.chatMembers.push({
              chatId: deptGroup.id,
              facultyId: f.id,
              role: f.role === 'HOD' ? 'ADMIN' : 'MEMBER',
              joinedAt: now,
            })
          }
        }
      }
    }

    if (changed) {
      saveLocalDb()
    }

    return deptGroup
  } catch (err) {
    console.error('[Chat] Error syncing department group:', err)
    return null
  }
}

// GET /api/chat/teachers -> list of all teachers with profile info
chatRouter.get('/chat/teachers', requireAuth, async (req, res, next) => {
  try {
    const faculty = await listFaculty()
    const photos = await listPhotoTimes()
    const teachers = faculty.map(f => {
      const presence = getFacultyPresence(f.id)
      return {
        id: f.id,
        name: f.name,
        designation: f.designation || 'Faculty',
        department: 'Department of Artificial Intelligence & Data Science',
        school: 'Panimalar Engineering College',
        email: f.email ?? null,
        phone: f.phone ?? null,
        role: f.role,
        photoAt: photos[f.id] ?? null,
        isOnline: presence.isOnline,
        lastSeenAt: presence.lastSeenAt,
      }
    })
    res.json({ teachers })
  } catch (err) { next(err) }
})

// GET /api/chat/conversations -> all conversations for the authenticated user
chatRouter.get('/chat/conversations', requireAuth, async (req, res, next) => {
  try {
    const me = req.auth!.facultyId
    const db = getChatDb()
    const allFaculty = await listFaculty()
    // Auto-sync the AIDS DEPARTMENT group so every current and newly added faculty is always enrolled!
    await syncDepartmentGroup(db)

    const photos = await listPhotoTimes()
    const facultyMap = new Map(allFaculty.map(f => [f.id, f]))

    // Find conversations where user is a member
    const myConversations = db.chatConversations.filter(c =>
      c.memberIds.includes(me)
    )

    // Mark incoming messages across conversations as delivered to caller
    const now = new Date().toISOString()
    let deliveredChanged = false

    myConversations.forEach(c => {
      const incomingMsgs = db.chatMessages.filter(m => m.chatId === c.id && m.senderId !== me)
      incomingMsgs.forEach(m => {
        if (!m.deliveredTo) m.deliveredTo = { [m.senderId]: m.sentAt }
        if (!m.deliveredTo[me]) {
          m.deliveredTo[me] = now
          deliveredChanged = true
          const otherMembers = c.memberIds.filter(id => id !== m.senderId)
          const allDelivered = otherMembers.length > 0 && otherMembers.every(id => Boolean(m.deliveredTo?.[id]))
          if (allDelivered && m.status === 'SENT') {
            m.status = 'DELIVERED'
          }
        }
      })
    })

    if (deliveredChanged) {
      saveLocalDb()
    }

    const list = myConversations.map(c => {
      // Calculate unread count for this user
      const unreadCount = db.chatMessages.filter(
        m => m.chatId === c.id && m.senderId !== me && (!m.readBy || !m.readBy[me])
      ).length

      // For direct chat, find other teacher info
      let otherMember = null
      if (c.type === 'DIRECT') {
        const otherId = c.memberIds.find(id => id !== me) || me
        const f = facultyMap.get(otherId)
        const presence = getFacultyPresence(otherId)
        otherMember = {
          id: otherId,
          name: f?.name ?? otherId,
          designation: f?.designation ?? 'Faculty',
          department: 'Department of Artificial Intelligence & Data Science',
          school: 'Panimalar Engineering College',
          email: f?.email ?? null,
          phone: f?.phone ?? null,
          photoAt: photos[otherId] ?? null,
          role: f?.role ?? 'FACULTY',
          isOnline: presence.isOnline,
          lastSeenAt: presence.lastSeenAt,
        }
      }

      // Find real-time last non-deleted message
      const chatMsgs = db.chatMessages.filter(
        m => m.chatId === c.id && (!m.deletedFor || !m.deletedFor.includes(me))
      )
      const lastMsg = chatMsgs.length > 0 ? chatMsgs[chatMsgs.length - 1] : null
      const lastMessage = lastMsg
        ? {
            id: lastMsg.id,
            senderId: lastMsg.senderId,
            senderName: lastMsg.senderName,
            text: lastMsg.text,
            sentAt: lastMsg.sentAt,
            attachmentType: lastMsg.attachment?.type ?? null,
            status: lastMsg.status,
            deliveredTo: lastMsg.deliveredTo ?? {},
            readBy: lastMsg.readBy ?? {},
          }
        : (c.lastMessage ?? null)

      return {
        id: c.id,
        type: c.type,
        name: c.name,
        description: c.description ?? null,
        photoUrl: c.photoUrl ?? null,
        creatorId: c.creatorId,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        memberIds: c.memberIds,
        memberCount: c.memberIds.length,
        lastMessage,
        unreadCount,
        otherMember,
      }
    })

    // Sort by updatedAt descending
    list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

    res.json({ conversations: list })
  } catch (err) { next(err) }
})

// POST /api/chat/conversations/direct -> start or get 1-to-1 chat
chatRouter.post('/chat/conversations/direct', requireAuth, async (req, res, next) => {
  try {
    const me = req.auth!.facultyId
    const targetId = String(req.body.targetFacultyId || '').trim()
    if (!targetId || targetId === me) {
      return res.status(400).json({ error: 'INVALID_TARGET', message: 'Select another teacher to chat with.' })
    }

    const targetFaculty = await getFaculty(targetId)
    if (!targetFaculty) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Teacher not found.' })
    }

    const db = getChatDb()
    // Look for existing direct chat
    let conv = db.chatConversations.find(
      c => c.type === 'DIRECT' && c.memberIds.includes(me) && c.memberIds.includes(targetId)
    )

    if (!conv) {
      const now = new Date().toISOString()
      const sortedIds = [me, targetId].sort()
      const id = `direct_${sortedIds[0]}_${sortedIds[1]}`
      conv = {
        id,
        type: 'DIRECT',
        name: null,
        description: null,
        photoUrl: null,
        creatorId: me,
        createdAt: now,
        updatedAt: now,
        memberIds: [me, targetId],
        lastMessage: null,
      }
      db.chatConversations.push(conv)

      // Add members
      db.chatMembers.push(
        { chatId: id, facultyId: me, role: 'ADMIN', joinedAt: now },
        { chatId: id, facultyId: targetId, role: 'MEMBER', joinedAt: now }
      )
      saveLocalDb()
    }

    const photos = await listPhotoTimes()
    const targetPresence = getFacultyPresence(targetId)
    const otherMember = {
      id: targetId,
      name: targetFaculty?.name ?? targetId,
      designation: targetFaculty?.designation ?? 'Faculty',
      department: 'Department of Artificial Intelligence & Data Science',
      school: 'Panimalar Engineering College',
      email: targetFaculty?.email ?? null,
      phone: targetFaculty?.phone ?? null,
      photoAt: photos[targetId] ?? null,
      role: targetFaculty?.role ?? 'FACULTY',
      isOnline: targetPresence.isOnline,
      lastSeenAt: targetPresence.lastSeenAt,
    }

    res.status(200).json({ conversation: { ...conv, otherMember } })
  } catch (err) { next(err) }
})

// POST /api/chat/conversations/group -> create group chat
chatRouter.post('/chat/conversations/group', requireAuth, async (req, res, next) => {
  try {
    const me = req.auth!.facultyId
    const meFaculty = await getFaculty(me)
    const myName = meFaculty?.name || me
    const name = String(req.body.name || '').trim()
    const description = typeof req.body.description === 'string' ? req.body.description.trim() : null
    const photoUrl = typeof req.body.photoUrl === 'string' ? req.body.photoUrl.trim() : null
    const rawMembers: string[] = Array.isArray(req.body.memberIds) ? req.body.memberIds : []

    if (!name || name.length > 80) {
      return res.status(400).json({ error: 'INVALID_NAME', message: 'Enter a group name (up to 80 characters).' })
    }

    const memberSet = new Set(rawMembers)
    memberSet.add(me)
    const memberIds = Array.from(memberSet)

    if (memberIds.length < 2) {
      return res.status(400).json({ error: 'NOT_ENOUGH_MEMBERS', message: 'Select at least one other teacher for the group.' })
    }

    const db = getChatDb()
    const now = new Date().toISOString()
    const id = `grp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`

    const conv: ChatConversation = {
      id,
      type: 'GROUP',
      name,
      description,
      photoUrl,
      creatorId: me,
      createdAt: now,
      updatedAt: now,
      memberIds,
      lastMessage: {
        id: `sys_${Date.now()}`,
        senderId: 'SYSTEM',
        senderName: 'System',
        text: `${myName} created group "${name}"`,
        sentAt: now,
        attachmentType: null,
      },
    }
    db.chatConversations.push(conv)

    // Add members
    memberIds.forEach(fId => {
      db.chatMembers.push({
        chatId: id,
        facultyId: fId,
        role: fId === me ? 'ADMIN' : 'MEMBER',
        joinedAt: now,
      })
    })

    // System welcome message
    const welcomeMsg: ChatExtendedMessage = {
      id: `msg_sys_${Date.now()}`,
      chatId: id,
      senderId: 'SYSTEM',
      senderName: 'System',
      text: `${myName} created group "${name}"`,
      sentAt: now,
      status: 'SENT',
      attachment: null,
      readBy: { [me]: now },
    }
    db.chatMessages.push(welcomeMsg)

    saveLocalDb()
    res.status(201).json({ conversation: conv })
  } catch (err) { next(err) }
})

// GET /api/chat/conversations/:chatId -> get conversation detail & member profiles
chatRouter.get('/chat/conversations/:chatId', requireAuth, async (req, res, next) => {
  try {
    const me = req.auth!.facultyId
    const chatId = String(req.params.chatId)
    const db = getChatDb()
    const conv = db.chatConversations.find(c => c.id === chatId)
    if (!conv || !conv.memberIds.includes(me)) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Conversation not found or access denied.' })
    }

    const photos = await listPhotoTimes()
    const allFaculty = await listFaculty()
    const facultyMap = new Map(allFaculty.map(f => [f.id, f]))

    let otherMember = null
    if (conv.type === 'DIRECT') {
      const otherId = conv.memberIds.find(id => id !== me) || me
      const f = facultyMap.get(otherId)
      const otherPresence = getFacultyPresence(otherId)
      otherMember = {
        id: otherId,
        name: f?.name ?? otherId,
        designation: f?.designation ?? 'Faculty',
        department: 'Department of Artificial Intelligence & Data Science',
        school: 'Panimalar Engineering College',
        email: f?.email ?? null,
        phone: f?.phone ?? null,
        photoAt: photos[otherId] ?? null,
        role: f?.role ?? 'FACULTY',
        isOnline: otherPresence.isOnline,
        lastSeenAt: otherPresence.lastSeenAt,
      }
    }

    const members = conv.memberIds.map(fId => {
      const f = facultyMap.get(fId)
      const mRow = db.chatMembers.find(m => m.chatId === chatId && m.facultyId === fId)
      const mPresence = getFacultyPresence(fId)
      return {
        id: fId,
        name: f?.name ?? fId,
        designation: f?.designation ?? 'Faculty',
        department: 'Department of Artificial Intelligence & Data Science',
        school: 'Panimalar Engineering College',
        email: f?.email ?? null,
        phone: f?.phone ?? null,
        role: mRow?.role ?? (fId === conv.creatorId ? 'ADMIN' : 'MEMBER'),
        joinedAt: mRow?.joinedAt ?? conv.createdAt,
        photoAt: photos[fId] ?? null,
        isOnline: mPresence.isOnline,
        lastSeenAt: mPresence.lastSeenAt,
      }
    })

    res.json({ conversation: { ...conv, otherMember }, members })
  } catch (err) { next(err) }
})

// PATCH /api/chat/conversations/:chatId -> update group name/description/photo
chatRouter.patch('/chat/conversations/:chatId', requireAuth, async (req, res, next) => {
  try {
    const me = req.auth!.facultyId
    const chatId = String(req.params.chatId)
    const db = getChatDb()
    const conv = db.chatConversations.find(c => c.id === chatId)
    if (!conv || !conv.memberIds.includes(me)) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Conversation not found.' })
    }

    if (conv.type !== 'GROUP') {
      return res.status(400).json({ error: 'INVALID_TYPE', message: 'Only group chats can be updated.' })
    }

    const memberRow = db.chatMembers.find(m => m.chatId === chatId && m.facultyId === me)
    if (memberRow?.role !== 'ADMIN' && conv.creatorId !== me) {
      return res.status(403).json({ error: 'FORBIDDEN', message: 'Only group admins can update group info.' })
    }

    const { name, description, photoUrl } = req.body
    if (name !== undefined) {
      const trimmed = String(name).trim()
      if (!trimmed || trimmed.length > 80) return res.status(400).json({ error: 'INVALID_NAME', message: 'Group name must be between 1 and 80 characters.' })
      conv.name = trimmed
    }
    if (description !== undefined) conv.description = description ? String(description).trim() : null
    if (photoUrl !== undefined) conv.photoUrl = photoUrl ? String(photoUrl).trim() : null

    conv.updatedAt = new Date().toISOString()
    saveLocalDb()
    res.json({ conversation: conv })
  } catch (err) { next(err) }
})

// POST /api/chat/conversations/:chatId/members -> add members to group
chatRouter.post('/chat/conversations/:chatId/members', requireAuth, async (req, res, next) => {
  try {
    const me = req.auth!.facultyId
    const meFaculty = await getFaculty(me)
    const myName = meFaculty?.name || me
    const chatId = String(req.params.chatId)
    const db = getChatDb()
    const conv = db.chatConversations.find(c => c.id === chatId)
    if (!conv || !conv.memberIds.includes(me)) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Conversation not found.' })
    }

    if (conv.type !== 'GROUP') {
      return res.status(400).json({ error: 'INVALID_TYPE', message: 'Members can only be added to group chats.' })
    }

    const memberRow = db.chatMembers.find(m => m.chatId === chatId && m.facultyId === me)
    if (memberRow?.role !== 'ADMIN' && conv.creatorId !== me) {
      return res.status(403).json({ error: 'FORBIDDEN', message: 'Only group admins can add members.' })
    }

    const newIds: string[] = Array.isArray(req.body.memberIds) ? req.body.memberIds : []
    const now = new Date().toISOString()
    const addedNames: string[] = []

    for (const fId of newIds) {
      if (!conv.memberIds.includes(fId)) {
        conv.memberIds.push(fId)
        db.chatMembers.push({
          chatId,
          facultyId: fId,
          role: 'MEMBER',
          joinedAt: now,
        })
        const f = await getFaculty(fId)
        if (f) addedNames.push(f.name)
      }
    }

    if (addedNames.length > 0) {
      const sysMsg: ChatExtendedMessage = {
        id: `msg_sys_${Date.now()}`,
        chatId,
        senderId: 'SYSTEM',
        senderName: 'System',
        text: `${myName} added ${addedNames.join(', ')}`,
        sentAt: now,
        status: 'SENT',
        attachment: null,
        readBy: { [me]: now },
      }
      db.chatMessages.push(sysMsg)
      conv.lastMessage = {
        id: sysMsg.id,
        senderId: 'SYSTEM',
        senderName: 'System',
        text: sysMsg.text,
        sentAt: now,
      }
      conv.updatedAt = now
      saveLocalDb()
    }

    res.json({ conversation: conv })
  } catch (err) { next(err) }
})

// DELETE /api/chat/conversations/:chatId/members/:facultyId -> remove member or leave group
chatRouter.delete('/chat/conversations/:chatId/members/:facultyId', requireAuth, async (req, res, next) => {
  try {
    const me = req.auth!.facultyId
    const meFaculty = await getFaculty(me)
    const myName = meFaculty?.name || me
    const chatId = String(req.params.chatId)
    const targetId = String(req.params.facultyId)
    const db = getChatDb()
    const conv = db.chatConversations.find(c => c.id === chatId)
    if (!conv || !conv.memberIds.includes(me)) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Conversation not found.' })
    }

    const callerRow = db.chatMembers.find(m => m.chatId === chatId && m.facultyId === me)
    const isCallerAdmin = callerRow?.role === 'ADMIN' || conv.creatorId === me

    const isDeptGroup = conv.id === 'grp_aids_department' || (conv.name && conv.name.trim().toUpperCase() === 'AIDS DEPARTMENT')
    if (isDeptGroup) {
      return res.status(400).json({ error: 'CANNOT_LEAVE_DEPT_GROUP', message: 'AIDS DEPARTMENT is the official group for all faculty and members cannot be removed.' })
    }

    // Only self-leave or admin removing someone else is permitted
    if (targetId !== me && !isCallerAdmin) {
      return res.status(403).json({ error: 'FORBIDDEN', message: 'Only group admins can remove other members.' })
    }

    const targetFaculty = await getFaculty(targetId)
    const targetName = targetFaculty?.name ?? targetId

    conv.memberIds = conv.memberIds.filter(id => id !== targetId)
    db.chatMembers = db.chatMembers.filter(m => !(m.chatId === chatId && m.facultyId === targetId))

    // If admin left and there are remaining members, designate another admin
    if (targetId === me && isCallerAdmin && conv.memberIds.length > 0) {
      const remainingAdmins = db.chatMembers.filter(m => m.chatId === chatId && m.role === 'ADMIN')
      if (remainingAdmins.length === 0) {
        const nextAdmin = db.chatMembers.find(m => m.chatId === chatId)
        if (nextAdmin) nextAdmin.role = 'ADMIN'
      }
    }

    const now = new Date().toISOString()
    const sysMsgText = targetId === me ? `${myName} left the group` : `${myName} removed ${targetName}`
    const sysMsg: ChatExtendedMessage = {
      id: `msg_sys_${Date.now()}`,
      chatId,
      senderId: 'SYSTEM',
      senderName: 'System',
      text: sysMsgText,
      sentAt: now,
      status: 'SENT',
      attachment: null,
      readBy: { [me]: now },
    }
    db.chatMessages.push(sysMsg)
    conv.lastMessage = {
      id: sysMsg.id,
      senderId: 'SYSTEM',
      senderName: 'System',
      text: sysMsgText,
      sentAt: now,
    }
    conv.updatedAt = now
    saveLocalDb()

    res.json({ success: true, conversation: conv })
  } catch (err) { next(err) }
})

// DELETE /api/chat/conversations/:chatId -> delete or clear conversation
chatRouter.delete('/chat/conversations/:chatId', requireAuth, async (req, res, next) => {
  try {
    const me = req.auth!.facultyId
    const chatId = String(req.params.chatId)
    const db = getChatDb()
    const conv = db.chatConversations.find(c => c.id === chatId)
    if (!conv || !conv.memberIds.includes(me)) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Conversation not found.' })
    }

    const isDeptGroup = conv.id === 'grp_aids_department' || (conv.name && conv.name.trim().toUpperCase() === 'AIDS DEPARTMENT')
    if (isDeptGroup) {
      return res.status(400).json({ error: 'CANNOT_DELETE_DEPT_GROUP', message: 'AIDS DEPARTMENT is the official department group and cannot be deleted.' })
    }

    const callerRow = db.chatMembers.find(m => m.chatId === chatId && m.facultyId === me)
    const isCallerAdmin = callerRow?.role === 'ADMIN' || conv.creatorId === me

    if (conv.type === 'GROUP' && isCallerAdmin) {
      // Admin deletes the entire group
      db.chatConversations = db.chatConversations.filter(c => c.id !== chatId)
      db.chatMembers = db.chatMembers.filter(m => m.chatId !== chatId)
      db.chatMessages = db.chatMessages.filter(m => m.chatId !== chatId)
    } else {
      // Remove user from conversation
      conv.memberIds = conv.memberIds.filter(id => id !== me)
      db.chatMembers = db.chatMembers.filter(m => !(m.chatId === chatId && m.facultyId === me))
      if (conv.memberIds.length === 0) {
        db.chatConversations = db.chatConversations.filter(c => c.id !== chatId)
        db.chatMessages = db.chatMessages.filter(m => m.chatId !== chatId)
      }
    }

    saveLocalDb()
    res.json({ success: true })
  } catch (err) { next(err) }
})

// GET /api/chat/conversations/:chatId/messages -> list messages with auto-read
chatRouter.get('/chat/conversations/:chatId/messages', requireAuth, async (req, res, next) => {
  try {
    const me = req.auth!.facultyId
    const chatId = String(req.params.chatId)
    const since = req.query.since ? String(req.query.since) : null
    const limit = Math.min(200, Number(req.query.limit) || 150)

    const db = getChatDb()
    const conv = db.chatConversations.find(c => c.id === chatId)
    if (!conv || !conv.memberIds.includes(me)) {
      return res.status(403).json({ error: 'FORBIDDEN', message: 'You are not a member of this chat.' })
    }

    const now = new Date().toISOString()
    let rawMessages = db.chatMessages.filter(
      m => m.chatId === chatId && (!m.deletedFor || !m.deletedFor.includes(me))
    )

    // Mark messages as delivered and read by caller
    let changed = false
    rawMessages.forEach(m => {
      if (!m.deliveredTo) m.deliveredTo = { [m.senderId]: m.sentAt }
      if (m.senderId !== me) {
        if (!m.deliveredTo[me]) {
          m.deliveredTo[me] = now
          changed = true
        }
        if (!m.readBy) m.readBy = {}
        if (!m.readBy[me]) {
          m.readBy[me] = now
          changed = true
        }
      }
      // Calculate WhatsApp 3-tier status:
      // 'READ' only if all other recipients have read it
      // 'DELIVERED' only if all other recipients have received it on their device
      // Otherwise 'SENT' (single tick)
      const otherMembers = conv.memberIds.filter(id => id !== m.senderId)
      const allRead = otherMembers.length > 0 && otherMembers.every(id => Boolean(m.readBy?.[id]))
      const allDelivered = otherMembers.length > 0 && otherMembers.every(id => Boolean(m.deliveredTo?.[id]))
      const desiredStatus = allRead ? 'READ' : allDelivered ? 'DELIVERED' : 'SENT'
      if (m.status !== desiredStatus) {
        m.status = desiredStatus
        changed = true
      }
    })

    if (changed) {
      if (conv.lastMessage) {
        const lastMsg = rawMessages[rawMessages.length - 1]
        if (lastMsg && conv.lastMessage.id === lastMsg.id) {
          conv.lastMessage.deliveredTo = lastMsg.deliveredTo ? { ...lastMsg.deliveredTo } : {}
          conv.lastMessage.readBy = lastMsg.readBy ? { ...lastMsg.readBy } : {}
          conv.lastMessage.status = lastMsg.status
        }
      }
      saveLocalDb()
    }

    if (since) {
      rawMessages = rawMessages.filter(m => m.sentAt > since)
    }

    // Sort chronologically and limit
    rawMessages.sort((a, b) => a.sentAt.localeCompare(b.sentAt))
    if (rawMessages.length > limit) {
      rawMessages = rawMessages.slice(rawMessages.length - limit)
    }

    const messages = rawMessages.map(m => ({
      ...m,
      starred: Boolean(m.starredBy?.includes(me)),
      text: m.deletedForEveryone ? 'This message was deleted' : m.text,
      attachment: m.deletedForEveryone ? null : m.attachment,
    }))

    res.json({ messages })
  } catch (err) { next(err) }
})

// POST /api/chat/heartbeat -> heartbeat ping to keep user active/online (WhatsApp-style presence)
chatRouter.post('/chat/heartbeat', requireAuth, (req, res) => {
  const me = req.auth!.facultyId
  touchPresence(me)
  res.json({ ok: true, isOnline: true })
})

// POST /api/chat/conversations/:chatId/delivered -> mark incoming messages as delivered to recipient mobile/device
chatRouter.post('/chat/conversations/:chatId/delivered', requireAuth, (req, res) => {
  try {
    const me = req.auth!.facultyId
    const chatId = String(req.params.chatId)
    const db = getChatDb()
    const conv = db.chatConversations.find(c => c.id === chatId)
    if (!conv || !conv.memberIds.includes(me)) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Chat not found' })
    }

    const now = new Date().toISOString()
    let changed = false
    const msgs = db.chatMessages.filter(m => m.chatId === chatId && m.senderId !== me)
    msgs.forEach(m => {
      if (!m.deliveredTo) m.deliveredTo = { [m.senderId]: m.sentAt }
      if (!m.deliveredTo[me]) {
        m.deliveredTo[me] = now
        changed = true
        const otherMembers = conv.memberIds.filter(id => id !== m.senderId)
        const allDelivered = otherMembers.length > 0 && otherMembers.every(id => Boolean(m.deliveredTo?.[id]))
        if (allDelivered && m.status === 'SENT') {
          m.status = 'DELIVERED'
        }
      }
    })

    if (changed) {
      if (conv.lastMessage) {
        const lastMsg = msgs[msgs.length - 1]
        if (lastMsg) {
          conv.lastMessage.deliveredTo = lastMsg.deliveredTo ? { ...lastMsg.deliveredTo } : {}
          conv.lastMessage.status = lastMsg.status
        }
      }
      saveLocalDb()
      chatEmitter.emit('chat_update', { chatId })
    }
    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: 'DELIVERY_ERROR' })
  }
})

// GET /api/chat/presence/:facultyId -> check current online/last seen status
chatRouter.get('/chat/presence/:facultyId', requireAuth, (req, res) => {
  const fid = String(req.params.facultyId)
  res.json(getFacultyPresence(fid))
})

// GET /api/chat/stream -> Real-time instant server-sent event push stream
chatRouter.get('/chat/stream', requireAuth, (req, res) => {
  const me = req.auth!.facultyId
  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-cache, no-transform, no-store')
  res.setHeader('Connection', 'keep-alive')
  res.setHeader('X-Accel-Buffering', 'no')
  res.flushHeaders?.()

  res.write(`event: connected\ndata: ${JSON.stringify({ facultyId: me, time: Date.now() })}\n\n`)

  const pingTimer = setInterval(() => {
    try {
      res.write(': ping\n\n')
    } catch {
      clearInterval(pingTimer)
    }
  }, 15000)

  const handleMessage = (data: { chatId: string; message: any }) => {
    try {
      const db = getChatDb()
      const conv = db.chatConversations.find(c => c.id === data.chatId)
      if (conv && conv.memberIds.includes(me)) {
        res.write(`event: message\ndata: ${JSON.stringify(data)}\n\n`)
      }
    } catch {}
  }

  const handleChatUpdate = (data: { chatId: string }) => {
    try {
      const db = getChatDb()
      const conv = db.chatConversations.find(c => c.id === data.chatId)
      if (conv && conv.memberIds.includes(me)) {
        res.write(`event: chat_update\ndata: ${JSON.stringify(data)}\n\n`)
      }
    } catch {}
  }

  const handleTyping = (data: { chatId: string; facultyId: string; name: string }) => {
    try {
      const db = getChatDb()
      const conv = db.chatConversations.find(c => c.id === data.chatId)
      if (conv && conv.memberIds.includes(me) && data.facultyId !== me) {
        res.write(`event: typing\ndata: ${JSON.stringify(data)}\n\n`)
      }
    } catch {}
  }

  chatEmitter.on('message', handleMessage)
  chatEmitter.on('chat_update', handleChatUpdate)
  chatEmitter.on('typing', handleTyping)

  req.on('close', () => {
    clearInterval(pingTimer)
    chatEmitter.off('message', handleMessage)
    chatEmitter.off('chat_update', handleChatUpdate)
    chatEmitter.off('typing', handleTyping)
  })
})

// POST /api/chat/conversations/:chatId/messages -> send text or attachment message (with optional replyTo)
chatRouter.post('/chat/conversations/:chatId/messages', requireAuth, async (req, res, next) => {
  try {
    const me = req.auth!.facultyId
    const meFaculty = await getFaculty(me)
    const myName = meFaculty?.name || me
    const chatId = String(req.params.chatId)
    const text = typeof req.body.text === 'string' ? req.body.text.trim() : ''
    const attachment: ChatAttachmentMeta | null = req.body.attachment || null
    const replyTo = req.body.replyTo && typeof req.body.replyTo === 'object' ? {
      id: String(req.body.replyTo.id || ''),
      senderName: String(req.body.replyTo.senderName || ''),
      text: String(req.body.replyTo.text || ''),
    } : null

    if (!text && !attachment) {
      return res.status(400).json({ error: 'EMPTY_MESSAGE', message: 'Write a message or attach a file.' })
    }

    const db = getChatDb()
    const conv = db.chatConversations.find(c => c.id === chatId)
    if (!conv || !conv.memberIds.includes(me)) {
      return res.status(403).json({ error: 'FORBIDDEN', message: 'You are not a member of this chat.' })
    }

    const now = new Date().toISOString()
    const msgId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`

    const newMsg: ChatExtendedMessage = {
      id: msgId,
      chatId,
      senderId: me,
      senderName: myName,
      text,
      sentAt: now,
      status: 'SENT',
      replyTo: replyTo && replyTo.id ? replyTo : null,
      attachment: attachment ? {
        id: attachment.id,
        url: attachment.url,
        name: attachment.name,
        type: attachment.type,
        sizeBytes: attachment.sizeBytes,
        mimeType: attachment.mimeType,
      } : null,
      deliveredTo: { [me]: now },
      readBy: { [me]: now },
    }

    db.chatMessages.push(newMsg)

    // Update conversation last message preview
    conv.lastMessage = {
      id: msgId,
      senderId: me,
      senderName: myName,
      text: text || (attachment?.type === 'IMAGE' ? '📷 Photo' : '📎 Document'),
      sentAt: now,
      attachmentType: attachment?.type ?? null,
      status: 'SENT',
      deliveredTo: { [me]: now },
      readBy: { [me]: now },
    }
    conv.updatedAt = now

    // Clear sender's typing state
    const tMap = typingMap.get(chatId)
    if (tMap) tMap.delete(me)

    saveLocalDb()

    // Real-time instant push to all conversation members
    chatEmitter.emit('message', { chatId, message: newMsg })
    chatEmitter.emit('chat_update', { chatId })

    res.status(201).json({ message: newMsg })
  } catch (err) { next(err) }
})

// POST /api/chat/messages/forward -> forward message to one or more conversations (WhatsApp style)
chatRouter.post('/chat/messages/forward', requireAuth, async (req, res, next) => {
  try {
    const me = req.auth!.facultyId
    const meFaculty = await getFaculty(me)
    const myName = meFaculty?.name || me
    const { messageId, targetChatIds, optionalNote } = req.body as {
      messageId?: string
      targetChatIds?: string[]
      optionalNote?: string
    }

    if (!messageId || !Array.isArray(targetChatIds) || targetChatIds.length === 0) {
      return res.status(400).json({ error: 'INVALID_REQUEST', message: 'messageId and at least one targetChatId are required.' })
    }

    const db = getChatDb()
    const sourceMsg = db.chatMessages.find(m => m.id === messageId)
    if (!sourceMsg) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Original message not found.' })
    }

    // Check user has access to source chat
    const sourceConv = db.chatConversations.find(c => c.id === sourceMsg.chatId)
    if (!sourceConv || !sourceConv.memberIds.includes(me)) {
      return res.status(403).json({ error: 'FORBIDDEN', message: 'Access denied to source conversation.' })
    }

    const createdMessages: ChatExtendedMessage[] = []
    const now = new Date().toISOString()
    const note = typeof optionalNote === 'string' ? optionalNote.trim() : ''

    for (const targetChatId of targetChatIds) {
      const targetConv = db.chatConversations.find(c => c.id === targetChatId)
      if (!targetConv || !targetConv.memberIds.includes(me)) continue

      const fwdId = `msg_fwd_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
      const textToForward = note
        ? (sourceMsg.text ? `${note}\n\n${sourceMsg.text}` : note)
        : (sourceMsg.text || '')

      const fwdMsg: ChatExtendedMessage = {
        id: fwdId,
        chatId: targetChatId,
        senderId: me,
        senderName: myName,
        text: textToForward,
        sentAt: now,
        status: 'SENT',
        attachment: sourceMsg.attachment ? { ...sourceMsg.attachment } : null,
        isForwarded: true,
        forwardedFrom: {
          senderName: sourceMsg.senderName,
          originalChatName: sourceConv.name || undefined,
        },
        readBy: { [me]: now },
      }

      db.chatMessages.push(fwdMsg)
      createdMessages.push(fwdMsg)

      targetConv.lastMessage = {
        id: fwdId,
        senderId: me,
        senderName: myName,
        text: fwdMsg.text ? `↗ Forwarded: ${fwdMsg.text.slice(0, 60)}` : (fwdMsg.attachment?.type === 'IMAGE' ? '↗ Forwarded photo' : '↗ Forwarded document'),
        sentAt: now,
        attachmentType: fwdMsg.attachment?.type ?? null,
      }
      targetConv.updatedAt = now
    }

    saveLocalDb()

    createdMessages.forEach(m => {
      chatEmitter.emit('message', { chatId: m.chatId, message: m })
      chatEmitter.emit('chat_update', { chatId: m.chatId })
    })

    res.json({ success: true, count: createdMessages.length, messages: createdMessages })
  } catch (err) { next(err) }
})

// POST /api/chat/conversations/:chatId/messages/:messageId/react -> add or toggle emoji reaction
chatRouter.post('/chat/conversations/:chatId/messages/:messageId/react', requireAuth, async (req, res, next) => {
  try {
    const me = req.auth!.facultyId
    const chatId = String(req.params.chatId)
    const messageId = String(req.params.messageId)
    const emoji = String(req.body.emoji || '').trim()

    if (!emoji) {
      return res.status(400).json({ error: 'EMPTY_EMOJI', message: 'Emoji is required.' })
    }

    const db = getChatDb()
    const conv = db.chatConversations.find(c => c.id === chatId)
    if (!conv || !conv.memberIds.includes(me)) {
      return res.status(403).json({ error: 'FORBIDDEN', message: 'Access denied.' })
    }

    const msg = db.chatMessages.find(m => m.id === messageId && m.chatId === chatId)
    if (!msg) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Message not found.' })
    }

    if (!msg.reactions) msg.reactions = {}
    const list = msg.reactions[emoji] || []
    if (list.includes(me)) {
      msg.reactions[emoji] = list.filter(id => id !== me)
      if (msg.reactions[emoji].length === 0) {
        delete msg.reactions[emoji]
      }
    } else {
      msg.reactions[emoji] = [...list, me]
    }

    saveLocalDb()
    chatEmitter.emit('chat_update', { chatId })
    res.json({ success: true, reactions: msg.reactions })
  } catch (err) { next(err) }
})

// POST /api/chat/conversations/:chatId/messages/:messageId/star -> toggle star status
chatRouter.post('/chat/conversations/:chatId/messages/:messageId/star', requireAuth, async (req, res, next) => {
  try {
    const me = req.auth!.facultyId
    const chatId = String(req.params.chatId)
    const messageId = String(req.params.messageId)

    const db = getChatDb()
    const conv = db.chatConversations.find(c => c.id === chatId)
    if (!conv || !conv.memberIds.includes(me)) {
      return res.status(403).json({ error: 'FORBIDDEN', message: 'Access denied.' })
    }

    const msg = db.chatMessages.find(m => m.id === messageId && m.chatId === chatId)
    if (!msg) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Message not found.' })
    }

    if (!msg.starredBy) msg.starredBy = []
    const isStarred = msg.starredBy.includes(me)
    if (isStarred) {
      msg.starredBy = msg.starredBy.filter(id => id !== me)
    } else {
      msg.starredBy.push(me)
    }

    saveLocalDb()
    res.json({ success: true, starred: !isStarred })
  } catch (err) { next(err) }
})

// DELETE /api/chat/conversations/:chatId/messages/:messageId -> delete message (for me or everyone)
chatRouter.delete('/chat/conversations/:chatId/messages/:messageId', requireAuth, async (req, res, next) => {
  try {
    const me = req.auth!.facultyId
    const chatId = String(req.params.chatId)
    const messageId = String(req.params.messageId)
    const forEveryone = req.query.forEveryone === 'true' || req.body?.forEveryone === true

    const db = getChatDb()
    const conv = db.chatConversations.find(c => c.id === chatId)
    if (!conv || !conv.memberIds.includes(me)) {
      return res.status(403).json({ error: 'FORBIDDEN', message: 'Access denied.' })
    }

    const msg = db.chatMessages.find(m => m.id === messageId && m.chatId === chatId)
    if (!msg) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Message not found.' })
    }

    const callerFaculty = await getFaculty(me)
    const isSender = msg.senderId === me
    const isHod = callerFaculty?.role === 'HOD'

    if (forEveryone) {
      msg.deletedForEveryone = true
      msg.text = 'This message was deleted'
      msg.attachment = null
      msg.reactions = {}
    } else {
      if (!msg.deletedFor) msg.deletedFor = []
      if (!msg.deletedFor.includes(me)) {
        msg.deletedFor.push(me)
      }
    }

    saveLocalDb()
    chatEmitter.emit('chat_update', { chatId })
    res.json({ success: true, deletedForEveryone: Boolean(msg.deletedForEveryone) })
  } catch (err) { next(err) }
})

// POST /api/chat/attachments -> upload attachment
chatRouter.post('/chat/attachments', requireAuth, async (req, res, next) => {
  try {
    const me = req.auth!.facultyId
    const filename = String(req.body.filename || 'attachment').trim()
    const mimeType = String(req.body.mimeType || 'application/octet-stream')
    const data = String(req.body.data || '')

    if (!data) {
      return res.status(400).json({ error: 'NO_DATA', message: 'File data is required.' })
    }

    // Check size (base64 string length * 0.75 approx bytes)
    const approxBytes = Math.round((data.length * 3) / 4)
    if (approxBytes > 25 * 1024 * 1024) {
      return res.status(400).json({ error: 'FILE_TOO_LARGE', message: 'Attachments must be 25MB or smaller.' })
    }

    const db = getChatDb()
    const id = `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    const stored: StoredChatAttachment = {
      id,
      filename,
      mimeType,
      sizeBytes: approxBytes,
      data,
      uploadedBy: me,
      createdAt: new Date().toISOString(),
    }
    db.chatAttachments.push(stored)
    saveLocalDb()

    const type: 'IMAGE' | 'DOCUMENT' = mimeType.startsWith('image/') ? 'IMAGE' : 'DOCUMENT'
    const meta: ChatAttachmentMeta = {
      id,
      url: `/chat/attachments/${id}`,
      name: filename,
      type,
      sizeBytes: approxBytes,
      mimeType,
    }

    res.status(201).json({ attachment: meta })
  } catch (err) { next(err) }
})

// GET /api/chat/attachments/:id -> serve attachment file
chatRouter.get('/chat/attachments/:id', requireAuth, async (req, res, next) => {
  try {
    const id = String(req.params.id)
    const db = getChatDb()
    const att = db.chatAttachments.find(a => a.id === id)
    if (!att) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Attachment not found.' })
    }

    const base64Data = att.data.includes(',') ? att.data.split(',')[1] : att.data
    const buffer = Buffer.from(base64Data, 'base64')

    const isDownload = req.query.download === '1' || req.query.download === 'true'
    const disposition = isDownload ? 'attachment' : 'inline'

    res.setHeader('Content-Type', att.mimeType || 'application/octet-stream')
    res.setHeader('Content-Length', buffer.length)
    res.setHeader(
      'Content-Disposition',
      `${disposition}; filename="${encodeURIComponent(att.filename)}"; filename*=UTF-8''${encodeURIComponent(att.filename)}`
    )
    res.setHeader('Cache-Control', 'private, max-age=86400')
    res.send(buffer)
  } catch (err) { next(err) }
})


// POST /api/chat/conversations/:chatId/typing -> broadcast typing indicator
chatRouter.post('/chat/conversations/:chatId/typing', requireAuth, async (req, res) => {
  const me = req.auth!.facultyId
  const meFaculty = await getFaculty(me)
  const myName = meFaculty?.name || me
  const chatId = String(req.params.chatId)
  const isTyping = Boolean(req.body.isTyping)

  let map = typingMap.get(chatId)
  if (!map) {
    map = new Map()
    typingMap.set(chatId, map)
  }

  if (isTyping) {
    map.set(me, { name: myName, expiry: Date.now() + 4000 })
  } else {
    map.delete(me)
  }

  chatEmitter.emit('typing', { chatId, facultyId: me, name: myName, isTyping })
  res.json({ ok: true })
})

// GET /api/chat/conversations/:chatId/typing -> get who is currently typing
chatRouter.get('/chat/conversations/:chatId/typing', requireAuth, (req, res) => {
  const me = req.auth!.facultyId
  const chatId = String(req.params.chatId)
  const active = cleanExpiredTyping(chatId).filter(u => u.facultyId !== me)
  res.json({ typing: active })
})

const draftAiSchema = z.object({
  chatId: z.string().min(1),
  prompt: z.string().trim().max(1200).optional(),
  existingText: z.string().trim().max(3000).optional(),
  tone: z.enum(['formal', 'friendly', 'crisp', 'urgent']).default('formal'),
  intent: z.enum(['compose', 'polish', 'reply']).default('compose'),
})

function fallbackChatDraft(
  senderName: string,
  recipientName: string,
  isGroup: boolean,
  groupName: string,
  prompt: string,
  tone: string
): string {
  const cleanPrompt = prompt.replace(/\s+/g, ' ').trim()
  const capitalized = cleanPrompt.charAt(0).toUpperCase() + cleanPrompt.slice(1)
  const endsWithPunct = /[.!?]$/.test(capitalized)
  const p = endsWithPunct ? capitalized : `${capitalized}.`

  if (isGroup) {
    if (tone === 'urgent') {
      return `🚨 *Important Notice - ${groupName}*\n\n${p}\n\nPlease take action immediately.\n- ${senderName}`
    }
    if (tone === 'crisp') {
      return `Notice for ${groupName}:\n${p}\n- ${senderName}`
    }
    return `Dear Colleagues (${groupName}),\n\n${p}\n\nKindly note and take the needful action.\n\nRegards,\n${senderName}`
  }

  // Direct chat
  if (tone === 'crisp') {
    return `${recipientName}, ${p.toLowerCase()}`
  }
  if (tone === 'friendly') {
    return `Hi ${recipientName}! Hope you are having a good day. ${p} Let me know when you get a moment! 😊`
  }
  if (tone === 'urgent') {
    return `Hi ${recipientName}, urgent update: ${p} Please let me know as soon as possible.`
  }
  return `Hello ${recipientName}, ${p} Please let me know at your convenience. Thank you!`
}

// POST /api/chat/ai/draft -> AI-assisted chat drafting and message polishing
chatRouter.post('/chat/ai/draft', requireAuth, async (req, res, next) => {
  try {
    const parse = draftAiSchema.safeParse(req.body)
    if (!parse.success) {
      return res.status(400).json({ error: 'INVALID_INPUT', message: 'Please provide prompt or message text.' })
    }

    const { chatId, prompt = '', existingText = '', tone, intent } = parse.data
    const inputContent = prompt.trim() || existingText.trim()
    if (!inputContent) {
      return res.status(400).json({ error: 'EMPTY_INPUT', message: 'Tell the assistant what you want to write or polish.' })
    }

    const me = req.auth!.facultyId
    const meFaculty = await getFaculty(me)
    const myName = meFaculty?.name || me
    const myDesignation = meFaculty?.designation || (req.auth?.role === 'HOD' ? 'Head of Department' : 'Faculty Member')

    const db = getChatDb()
    const conv = db.chatConversations.find(c => c.id === chatId)
    if (!conv) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Conversation not found.' })
    }

    const isGroup = conv.type === 'GROUP'
    let recipientName = 'Colleague'
    let recipientDesignation = 'Faculty'
    let groupName = conv.name || 'Department Group'
    let groupDesc = conv.description || ''

    if (!isGroup) {
      const otherId = conv.memberIds.find(id => id !== me)
      if (otherId) {
        const otherFaculty = await getFaculty(otherId)
        if (otherFaculty) {
          recipientName = otherFaculty.name || otherId
          recipientDesignation = otherFaculty.designation || 'Faculty'
        }
      }
    }

    // Recent 4 messages for conversational context
    const recentMessages = db.chatMessages
      .filter(m => m.chatId === chatId && !m.deletedForEveryone && !m.deletedFor?.includes(me))
      .slice(-4)
      .map(m => `${m.senderName}: ${m.text || (m.attachment?.type ? `[${m.attachment.type}]` : '')}`)
      .filter(Boolean)
      .join('\n')

    const systemPrompt = `You are an AI chat assistant inside SCEDULAR, a faculty collaboration platform at Panimalar Engineering College (Department of Artificial Intelligence & Data Science).
You draft quick, natural, and professional WhatsApp/chat messages between teachers and the HOD.

Tone Guidelines:
- Tone: ${tone}
  * "formal": Polite, professional, respectful academic tone.
  * "friendly": Warm, collaborative, friendly colleague tone, natural emojis allowed.
  * "crisp": Extremely short, direct to the point (1-2 sentences), ideal for fast messaging.
  * "urgent": Highlight critical deadlines or urgent notices clearly, bold keywords.

Strict Formatting Rules:
1. Output ONLY the drafted message text ready to be sent. No introductory text (e.g. "Here is your draft:"), no surrounding quotation marks, no code fences.
2. Format as a chat message (like WhatsApp), NOT an email letter. Do NOT include email subject lines or email header blocks.
3. If writing to a group, write a clear message or notice appropriate for all group members.
4. If writing to a direct person (${recipientName}), address them naturally (e.g. "Hello ${recipientName}," or "Hi ${recipientName.split(' ')[0]},").
5. Keep message concise and readable on mobile devices.
6. Only state facts mentioned or implied by the user.`

    let userPrompt = ''
    if (intent === 'polish') {
      userPrompt = `Please polish, improve clarity, fix any grammar, and refine the following draft chat message to sound ${tone}:
"${existingText || prompt}"

Context:
Sender: ${myName} (${myDesignation})
Target: ${isGroup ? `Group: ${groupName}` : `${recipientName} (${recipientDesignation})`}`
    } else if (intent === 'reply' && recentMessages) {
      userPrompt = `Draft a reply to the recent chat messages in this conversation.
Sender: ${myName} (${myDesignation})
Target: ${isGroup ? `Group: ${groupName}` : `${recipientName} (${recipientDesignation})`}
What I want my reply to say: ${prompt}

Recent chat messages:
${recentMessages}`
    } else {
      userPrompt = `Draft a chat message.
Sender: ${myName} (${myDesignation})
Target: ${isGroup ? `Group: "${groupName}" (${groupDesc})` : `${recipientName} (${recipientDesignation})`}
What the message should say: ${prompt}${existingText ? ` (started as: "${existingText}")` : ''}${recentMessages ? `\n\nRecent messages in this chat:\n${recentMessages}` : ''}`
    }

    try {
      const llmReply = await callLlm([
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ])

      if (llmReply && llmReply.trim()) {
        const cleaned = llmReply
          .replace(/^["']|["']$/g, '')
          .replace(/^```[a-z]*\s*|\s*```$/g, '')
          .trim()
        if (cleaned) {
          return res.json({ text: cleaned, source: 'ai' })
        }
      }
    } catch (llmErr) {
      console.warn('[Chat AI] LLM error, using fallback template:', llmErr)
    }

    // Fallback template if LLM is unavailable or failed
    const fallbackText = fallbackChatDraft(
      myName,
      recipientName,
      isGroup,
      groupName,
      inputContent,
      tone
    )
    return res.json({ text: fallbackText, source: 'template' })
  } catch (err) {
    next(err)
  }
})

