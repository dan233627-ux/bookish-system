import { requireAdmin } from './adminAuth';
import { readJsonBody } from './httpUtils';
import { getSupabaseAdmin, verifySupabaseUserWithClient } from './supabaseAdmin';
import { sendChatTelegramNotification } from './telegram';

const CHAT_ATTACHMENTS_BUCKET = 'chat-attachments';

function getQueryParam(req: any, key: string): string | null {
  if (req.query && typeof req.query[key] === 'string') {
    return req.query[key];
  }
  try {
    const url = new URL(req.url || '', 'http://localhost');
    return url.searchParams.get(key);
  } catch {
    return null;
  }
}

function handleServerError(res: any, err: any, fallbackMessage: string) {
  console.error(`[Chat API] ${fallbackMessage}:`, err);
  const status = typeof err?.statusCode === 'number' ? err.statusCode : 500;
  return res.status(status).json({ error: err?.message || fallbackMessage });
}

/**
 * POST /api/chat/notify
 * Requires Supabase user Bearer JWT and verifies the thread belongs to that user.
 */
export async function handleNotifyChat(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const authCtx = await verifySupabaseUserWithClient(req);
    if (!authCtx) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const { user, client } = authCtx;

    const body = await readJsonBody(req);
    const threadId = typeof body?.threadId === 'string' ? body.threadId.trim() : '';
    const topic = typeof body?.topic === 'string' ? body.topic.trim() : null;
    const messageText = typeof body?.message === 'string' ? body.message.trim() : '';
    const attachmentPath =
      typeof body?.attachmentPath === 'string' ? body.attachmentPath.trim() : null;

    if (!threadId || (!messageText && !attachmentPath)) {
      return res.status(400).json({ error: 'threadId and message or attachmentPath are required.' });
    }

    const { data: thread, error: threadError } = await client
      .from('chat_threads')
      .select('id, user_id, user_email')
      .eq('id', threadId)
      .maybeSingle();

    if (threadError) throw threadError;
    if (!thread || thread.user_id !== user.id) {
      return res.status(403).json({ error: 'Forbidden: thread does not belong to authenticated user.' });
    }

    let signedAttachmentUrl: string | null = null;
    if (attachmentPath && attachmentPath.startsWith(`${user.id}/`)) {
      const { data: signed } = await client.storage
        .from(CHAT_ATTACHMENTS_BUCKET)
        .createSignedUrl(attachmentPath, 600);
      signedAttachmentUrl = signed?.signedUrl || null;
    }

    const result = await sendChatTelegramNotification({
      userEmail: user.email || thread.user_email || user.id,
      userId: user.id,
      threadId,
      topic,
      body: messageText,
      signedAttachmentUrl,
    });

    if (result.configured && !result.sent && result.error) {
      console.error('[Chat Notify] Telegram send failed:', result.error);
    }

    return res.status(200).json({
      success: true,
      telegramConfigured: result.configured,
      sent: result.sent,
    });
  } catch (err: any) {
    return handleServerError(res, err, 'Failed to process chat notification');
  }
}

/**
 * GET /api/admin/chat/threads?status=all|open|resolved&q=search
 */
export async function handleAdminListThreads(req: any, res: any) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  if (!requireAdmin(req, res)) return;

  try {
    const admin = getSupabaseAdmin();
    const statusFilter = getQueryParam(req, 'status');
    const search = (getQueryParam(req, 'q') || '').trim().toLowerCase();

    let query = admin
      .from('chat_threads')
      .select('*')
      .order('last_message_at', { ascending: false });

    if (statusFilter === 'open' || statusFilter === 'resolved') {
      query = query.eq('status', statusFilter);
    }

    const { data, error } = await query;
    if (error) throw error;

    const threads = (data || []).filter((t: any) => {
      if (!search) return true;
      const emailMatch = (t.user_email || '').toLowerCase().includes(search);
      const previewMatch = (t.last_message_preview || '').toLowerCase().includes(search);
      const idMatch = (t.user_id || '').toLowerCase().includes(search);
      return emailMatch || previewMatch || idMatch;
    });

    return res.status(200).json({ threads });
  } catch (err: any) {
    return handleServerError(res, err, 'Failed to load chat threads');
  }
}

/**
 * GET /api/admin/chat/messages?threadId=<uuid>
 * Returns messages with signed attachment URLs and marks user messages as read by admin.
 */
export async function handleAdminGetMessages(req: any, res: any) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  if (!requireAdmin(req, res)) return;

  try {
    const threadId = getQueryParam(req, 'threadId');
    if (!threadId) {
      return res.status(400).json({ error: 'threadId is required.' });
    }

    const admin = getSupabaseAdmin();
    const { data: messages, error } = await admin
      .from('chat_messages')
      .select('*')
      .eq('thread_id', threadId)
      .order('created_at', { ascending: true });

    if (error) throw error;

    // Reset admin unread counter & stamp read_at on unread user messages
    const nowIso = new Date().toISOString();
    await Promise.all([
      admin
        .from('chat_threads')
        .update({ unread_by_admin: 0, updated_at: nowIso })
        .eq('id', threadId)
        .gt('unread_by_admin', 0),
      admin
        .from('chat_messages')
        .update({ read_at: nowIso })
        .eq('thread_id', threadId)
        .eq('sender_role', 'user')
        .is('read_at', null),
    ]);

    const attachmentPaths = Array.from(
      new Set(
        (messages || [])
          .map((m: any) => m.attachment_path)
          .filter((p: any): p is string => typeof p === 'string' && p.length > 0)
      )
    );

    const signedUrlMap = new Map<string, string>();
    if (attachmentPaths.length > 0) {
      const { data: signedList } = await admin.storage
        .from(CHAT_ATTACHMENTS_BUCKET)
        .createSignedUrls(attachmentPaths, 3600);
      if (Array.isArray(signedList)) {
        for (const item of signedList) {
          if (item?.path && item?.signedUrl) {
            signedUrlMap.set(item.path, item.signedUrl);
          }
        }
      }
    }

    const enriched = (messages || []).map((m: any) => ({
      ...m,
      attachment_url: m.attachment_path ? signedUrlMap.get(m.attachment_path) || null : null,
    }));

    return res.status(200).json({ messages: enriched });
  } catch (err: any) {
    return handleServerError(res, err, 'Failed to load thread messages');
  }
}

/**
 * POST /api/admin/chat/reply
 * Body: { threadId: string, body: string, clientMsgId?: string }
 */
export async function handleAdminReply(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  if (!requireAdmin(req, res)) return;

  try {
    const payload = await readJsonBody(req);
    const threadId = typeof payload?.threadId === 'string' ? payload.threadId.trim() : '';
    const messageBody = typeof payload?.body === 'string' ? payload.body.trim() : '';
    const clientMsgId =
      typeof payload?.clientMsgId === 'string' && payload.clientMsgId.trim()
        ? payload.clientMsgId.trim()
        : null;

    if (!threadId || !messageBody) {
      return res.status(400).json({ error: 'threadId and body are required.' });
    }

    const admin = getSupabaseAdmin();

    // Idempotent retry if clientMsgId already exists
    if (clientMsgId) {
      const { data: existing } = await admin
        .from('chat_messages')
        .select('*')
        .eq('client_msg_id', clientMsgId)
        .maybeSingle();
      if (existing) {
        return res.status(200).json({ message: existing });
      }
    }

    const { data: thread, error: threadError } = await admin
      .from('chat_threads')
      .select('id, user_id')
      .eq('id', threadId)
      .maybeSingle();

    if (threadError) throw threadError;
    if (!thread) {
      return res.status(404).json({ error: 'Thread not found.' });
    }

    const { data: inserted, error: insertError } = await admin
      .from('chat_messages')
      .insert({
        thread_id: threadId,
        client_msg_id: clientMsgId,
        owner_user_id: thread.user_id,
        sender_id: null,
        sender_role: 'admin',
        body: messageBody,
      })
      .select()
      .single();

    if (insertError) throw insertError;

    // Clear unread_by_admin when admin replies
    await admin
      .from('chat_threads')
      .update({ unread_by_admin: 0 })
      .eq('id', threadId)
      .gt('unread_by_admin', 0);

    return res.status(201).json({ message: inserted });
  } catch (err: any) {
    return handleServerError(res, err, 'Failed to send admin reply');
  }
}

/**
 * PATCH /api/admin/chat/thread
 * Body: { threadId: string, status: 'open' | 'resolved' }
 */
export async function handleAdminUpdateThread(req: any, res: any) {
  if (req.method !== 'PATCH') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  if (!requireAdmin(req, res)) return;

  try {
    const payload = await readJsonBody(req);
    const threadId = typeof payload?.threadId === 'string' ? payload.threadId.trim() : '';
    const status = payload?.status;

    if (!threadId || (status !== 'open' && status !== 'resolved')) {
      return res.status(400).json({ error: 'Valid threadId and status (open|resolved) are required.' });
    }

    const admin = getSupabaseAdmin();
    const { data: thread, error } = await admin
      .from('chat_threads')
      .update({ status, updated_at: new Date().toISOString() })
      .eq('id', threadId)
      .select()
      .single();

    if (error) throw error;
    return res.status(200).json({ thread });
  } catch (err: any) {
    return handleServerError(res, err, 'Failed to update thread status');
  }
}

/**
 * GET /api/admin/chat/user-context?userId=<uuid>
 */
export async function handleAdminUserContext(req: any, res: any) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  if (!requireAdmin(req, res)) return;

  try {
    const userId = getQueryParam(req, 'userId');
    if (!userId) {
      return res.status(400).json({ error: 'userId is required.' });
    }

    const admin = getSupabaseAdmin();
    const [{ data: profile }, { data: investments }, { data: authUser }] = await Promise.all([
      admin.from('profiles').select('*').eq('id', userId).maybeSingle(),
      admin
        .from('investments')
        .select('id, plan_label, category, capital, roi, status, start_date, end_date')
        .eq('user_id', userId)
        .order('start_date', { ascending: false })
        .limit(10),
      admin.auth.admin.getUserById(userId),
    ]);

    return res.status(200).json({
      profile: profile || null,
      email: authUser?.user?.email || null,
      investments: investments || [],
    });
  } catch (err: any) {
    return handleServerError(res, err, 'Failed to load client context');
  }
}
