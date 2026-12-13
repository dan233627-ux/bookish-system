import { ChatMessage, ChatThread, ChatThreadStatus } from '../types';
import { supabase } from '../utils/supabase/client';

const CHAT_ATTACHMENTS_BUCKET = 'chat-attachments';

export function sortChatMessages(messages: ChatMessage[]): ChatMessage[] {
  return [...messages].sort((a, b) => {
    const timeDiff = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
    if (timeDiff !== 0) return timeDiff;
    return a.id.localeCompare(b.id);
  });
}

export function upsertChatMessage(existing: ChatMessage[], incoming: ChatMessage): ChatMessage[] {
  const matchIdx = existing.findIndex(
    (m) =>
      m.id === incoming.id ||
      (Boolean(incoming.client_msg_id) && m.client_msg_id === incoming.client_msg_id)
  );

  if (matchIdx === -1) {
    return sortChatMessages([...existing, incoming]);
  }

  const next = [...existing];
  next[matchIdx] = {
    ...next[matchIdx],
    ...incoming,
    attachment_url: incoming.attachment_url ?? next[matchIdx].attachment_url ?? null,
    delivery_status: incoming.delivery_status ?? 'sent',
  };
  return sortChatMessages(next);
}

export async function getUserSignedAttachmentUrl(path: string): Promise<string | null> {
  if (!path) return null;
  const { data, error } = await supabase.storage
    .from(CHAT_ATTACHMENTS_BUCKET)
    .createSignedUrl(path, 3600);
  if (error) return null;
  return data?.signedUrl || null;
}

export async function enrichUserAttachments(messages: ChatMessage[]): Promise<ChatMessage[]> {
  const paths = Array.from(
    new Set(
      messages
        .map((m) => m.attachment_path)
        .filter((p): p is string => typeof p === 'string' && p.length > 0)
    )
  );

  if (paths.length === 0) return messages;

  const { data } = await supabase.storage
    .from(CHAT_ATTACHMENTS_BUCKET)
    .createSignedUrls(paths, 3600);

  const urlMap = new Map<string, string>();
  if (Array.isArray(data)) {
    for (const item of data) {
      if (item?.path && item?.signedUrl) {
        urlMap.set(item.path, item.signedUrl);
      }
    }
  }

  return messages.map((m) => ({
    ...m,
    attachment_url: m.attachment_path ? urlMap.get(m.attachment_path) || m.attachment_url || null : null,
  }));
}

export async function getOrCreateMyChatThread(): Promise<{ userId: string; userEmail: string | null; thread: ChatThread }> {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData?.user) {
    throw new Error('Please sign in to access private support.');
  }

  const user = authData.user;
  const { data: existing, error: selectError } = await supabase
    .from('chat_threads')
    .select('*')
    .eq('user_id', user.id)
    .maybeSingle();

  if (selectError) throw selectError;
  if (existing) {
    return { userId: user.id, userEmail: user.email || null, thread: existing as ChatThread };
  }

  const { data: created, error: insertError } = await supabase
    .from('chat_threads')
    .insert({
      user_id: user.id,
      user_email: user.email || null,
      status: 'open',
    })
    .select('*')
    .single();

  if (!insertError && created) {
    return { userId: user.id, userEmail: user.email || null, thread: created as ChatThread };
  }

  // Handle race where thread was inserted concurrently by unique constraint
  const { data: retry, error: retryError } = await supabase
    .from('chat_threads')
    .select('*')
    .eq('user_id', user.id)
    .single();

  if (retryError || !retry) {
    throw insertError || retryError || new Error('Failed to initialize private chat thread.');
  }

  return { userId: user.id, userEmail: user.email || null, thread: retry as ChatThread };
}

export async function fetchMyThreadMessages(threadId: string, sinceIso?: string): Promise<ChatMessage[]> {
  let query = supabase
    .from('chat_messages')
    .select('*')
    .eq('thread_id', threadId)
    .order('created_at', { ascending: true });

  if (sinceIso) {
    query = query.gt('created_at', sinceIso);
  }

  const { data, error } = await query;
  if (error) throw error;

  const raw = ((data || []) as ChatMessage[]).map((m) => ({
    ...m,
    delivery_status: 'sent' as const,
  }));

  return enrichUserAttachments(raw);
}

export async function markMyThreadRead(threadId: string): Promise<void> {
  const { error } = await supabase.rpc('mark_my_thread_read', { p_thread_id: threadId });
  if (error) {
    console.warn('[Chat] Failed to mark thread read:', error.message);
  }
}

export async function uploadChatAttachment(userId: string, file: File): Promise<string> {
  const ext = (file.name.split('.').pop() || 'png').replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'png';
  const filePath = `${userId}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${ext}`;

  const { error } = await supabase.storage
    .from(CHAT_ATTACHMENTS_BUCKET)
    .upload(filePath, file, {
      contentType: file.type || 'image/png',
      upsert: false,
    });

  if (error) throw error;
  return filePath;
}

export async function sendMyChatMessage(params: {
  threadId: string;
  userId: string;
  body: string;
  topic?: string | null;
  clientMsgId: string;
  attachmentPath?: string | null;
}): Promise<ChatMessage> {
  const { data: inserted, error } = await supabase
    .from('chat_messages')
    .insert({
      thread_id: params.threadId,
      client_msg_id: params.clientMsgId,
      owner_user_id: params.userId,
      sender_id: params.userId,
      sender_role: 'user',
      topic: params.topic || null,
      body: params.body,
      attachment_path: params.attachmentPath || null,
    })
    .select('*')
    .single();

  if (error) throw error;

  const msg: ChatMessage = {
    ...(inserted as ChatMessage),
    delivery_status: 'sent',
  };

  if (msg.attachment_path) {
    msg.attachment_url = await getUserSignedAttachmentUrl(msg.attachment_path);
  }

  // Fire-and-forget authenticated Telegram notification
  void (async () => {
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData?.session?.access_token;
      if (!token) return;

      await fetch('/api/chat/notify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          threadId: params.threadId,
          topic: params.topic || null,
          message: params.body,
          attachmentPath: params.attachmentPath || null,
        }),
      });
    } catch (notifyErr) {
      console.warn('[Chat] Telegram notify failed:', notifyErr);
    }
  })();

  return msg;
}

export async function fetchMyUnreadCount(): Promise<number> {
  const { data: authData } = await supabase.auth.getUser();
  if (!authData?.user) return 0;

  const { data, error } = await supabase
    .from('chat_threads')
    .select('unread_by_user')
    .eq('user_id', authData.user.id)
    .maybeSingle();

  if (error || !data) return 0;
  return Number((data as any).unread_by_user || 0);
}

/* ─── Admin Session & Inbox API (cookie-authenticated) ─────────────────────── */

async function parseJsonOrThrow(res: Response) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data;
}

export async function adminLogin(password: string): Promise<void> {
  const res = await fetch('/api/admin/login', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  await parseJsonOrThrow(res);
}

export async function adminLogout(): Promise<void> {
  await fetch('/api/admin/logout', {
    method: 'POST',
    credentials: 'include',
  }).catch(() => undefined);
}

export async function adminCheckSession(): Promise<{ authenticated: boolean; configured: boolean }> {
  const res = await fetch('/api/admin/session', {
    method: 'GET',
    credentials: 'include',
  });
  return parseJsonOrThrow(res);
}

export async function adminListThreads(status: 'all' | ChatThreadStatus = 'all', q = ''): Promise<ChatThread[]> {
  const params = new URLSearchParams();
  if (status !== 'all') params.set('status', status);
  if (q.trim()) params.set('q', q.trim());
  const res = await fetch(`/api/admin/chat/threads?${params.toString()}`, {
    method: 'GET',
    credentials: 'include',
  });
  const data = await parseJsonOrThrow(res);
  return (data.threads || []) as ChatThread[];
}

export async function adminGetMessages(threadId: string): Promise<ChatMessage[]> {
  const params = new URLSearchParams({ threadId });
  const res = await fetch(`/api/admin/chat/messages?${params.toString()}`, {
    method: 'GET',
    credentials: 'include',
  });
  const data = await parseJsonOrThrow(res);
  return ((data.messages || []) as ChatMessage[]).map((m) => ({
    ...m,
    delivery_status: 'sent' as const,
  }));
}

export async function adminSendReply(threadId: string, body: string, clientMsgId: string): Promise<ChatMessage> {
  const res = await fetch('/api/admin/chat/reply', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ threadId, body, clientMsgId }),
  });
  const data = await parseJsonOrThrow(res);
  return {
    ...(data.message as ChatMessage),
    delivery_status: 'sent' as const,
  };
}

export async function adminUpdateThreadStatus(threadId: string, status: ChatThreadStatus): Promise<ChatThread> {
  const res = await fetch('/api/admin/chat/thread', {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ threadId, status }),
  });
  const data = await parseJsonOrThrow(res);
  return data.thread as ChatThread;
}

export async function adminGetUserContext(userId: string): Promise<{
  profile: any;
  email: string | null;
  investments: any[];
}> {
  const params = new URLSearchParams({ userId });
  const res = await fetch(`/api/admin/chat/user-context?${params.toString()}`, {
    method: 'GET',
    credentials: 'include',
  });
  return parseJsonOrThrow(res);
}
