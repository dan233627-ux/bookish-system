import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowUpRight,
  Check,
  CheckCheck,
  ImagePlus,
  Loader2,
  Lock,
  MessageCircleMore,
  RotateCcw,
  SendHorizonal,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { ChatMessage, ChatThread } from '../types';
import {
  fetchMyThreadMessages,
  getOrCreateMyChatThread,
  getUserSignedAttachmentUrl,
  markMyThreadRead,
  sendMyChatMessage,
  uploadChatAttachment,
  upsertChatMessage,
} from '../services/chatService';
import { supabase } from '../utils/supabase/client';

interface PrivateChatPageProps {
  onBack: () => void;
  onRequireAuth: () => void;
  username?: string;
}

const QUICK_TOPICS = [
  'Withdrawal support',
  'Deposit verification',
  'Account help',
  'Plan question',
];

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatDayLabel(iso: string): string {
  const date = new Date(iso);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const msgDay = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((today - msgDay) / 86400000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  return date.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

export default function PrivateChatPage({
  onBack,
  onRequireAuth,
  username = 'Valued Client',
}: PrivateChatPageProps) {
  const [userId, setUserId] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [thread, setThread] = useState<ChatThread | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [selectedTopic, setSelectedTopic] = useState<string>('Withdrawal support');
  const [draft, setDraft] = useState('');
  const [attachmentFile, setAttachmentFile] = useState<File | null>(null);
  const [attachmentPreviewUrl, setAttachmentPreviewUrl] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [authRequired, setAuthRequired] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const listRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesRef = useRef<ChatMessage[]>([]);
  messagesRef.current = messages;

  const scrollToBottom = useCallback((smooth = true) => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  }, []);

  const isNearBottom = useCallback(() => {
    const el = listRef.current;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  }, []);

  // Initialize authenticated user's single private 1-on-1 thread & load history
  useEffect(() => {
    let active = true;

    const init = async () => {
      setLoading(true);
      setLoadError(null);
      setAuthRequired(false);

      try {
        const { thread: myThread, userId: uid, userEmail: email } = await getOrCreateMyChatThread();
        if (!active) return;

        setUserId(uid);
        setUserEmail(email);
        setThread(myThread);

        const initialMsgs = await fetchMyThreadMessages(myThread.id);
        if (!active) return;

        setMessages(initialMsgs);
        void markMyThreadRead(myThread.id);
        requestAnimationFrame(() => scrollToBottom(false));
      } catch (err: any) {
        if (!active) return;
        const msg = err?.message || '';
        if (msg.toLowerCase().includes('sign in') || msg.toLowerCase().includes('auth')) {
          setAuthRequired(true);
        } else {
          setLoadError(msg || 'Unable to load private chat.');
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    void init();

    return () => {
      active = false;
    };
  }, [scrollToBottom]);

  // Scoped Realtime subscription + reconnect/focus delta sync
  useEffect(() => {
    if (!thread?.id || !userId) return;

    const threadId = thread.id;
    const channelName = `private_chat_${userId}_${threadId}_${Math.random().toString(36).slice(2, 8)}`;

    const syncMissedMessages = async () => {
      try {
        const current = messagesRef.current.filter((m) => m.delivery_status !== 'sending');
        const lastIso = current.length > 0 ? current[current.length - 1].created_at : undefined;
        const delta = await fetchMyThreadMessages(threadId, lastIso);
        if (delta.length > 0) {
          const stick = isNearBottom();
          setMessages((prev) => {
            let updated = prev;
            for (const msg of delta) {
              updated = upsertChatMessage(updated, msg);
            }
            return updated;
          });
          if (delta.some((m) => m.sender_role === 'admin')) {
            void markMyThreadRead(threadId);
          }
          if (stick) {
            requestAnimationFrame(() => scrollToBottom(true));
          }
        }
      } catch (err) {
        console.warn('[PrivateChat] Delta sync failed:', err);
      }
    };

    const channel = supabase
      .channel(channelName)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'chat_messages',
          filter: `thread_id=eq.${threadId}`,
        },
        async (payload: any) => {
          const raw = payload?.new as ChatMessage | undefined;
          if (!raw || raw.thread_id !== threadId) return;

          const incoming: ChatMessage = {
            ...raw,
            delivery_status: 'sent',
          };

          if (incoming.attachment_path) {
            incoming.attachment_url = await getUserSignedAttachmentUrl(incoming.attachment_path);
          }

          const stick = isNearBottom();
          setMessages((prev) => upsertChatMessage(prev, incoming));

          if (incoming.sender_role === 'admin') {
            void markMyThreadRead(threadId);
          }

          if (stick) {
            requestAnimationFrame(() => scrollToBottom(true));
          } else {
            setShowScrollBottom(true);
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'chat_messages',
          filter: `thread_id=eq.${threadId}`,
        },
        (payload: any) => {
          const updated = payload?.new as ChatMessage | undefined;
          if (!updated || updated.thread_id !== threadId) return;
          setMessages((prev) =>
            upsertChatMessage(prev, {
              ...updated,
              delivery_status: 'sent',
            })
          );
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'chat_threads',
          filter: `id=eq.${threadId}`,
        },
        (payload: any) => {
          const updatedThread = payload?.new as ChatThread | undefined;
          if (updatedThread && updatedThread.id === threadId) {
            setThread(updatedThread);
          }
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          void syncMissedMessages();
        }
      });

    const handleFocus = () => {
      void syncMissedMessages();
    };
    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleFocus);

    return () => {
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleFocus);
      try {
        void supabase.removeChannel(channel);
      } catch {
        // ignore cleanup error
      }
    };
  }, [thread?.id, userId, isNearBottom, scrollToBottom]);

  // Clean up local object URL preview when attachment changes
  useEffect(() => {
    return () => {
      if (attachmentPreviewUrl) {
        URL.revokeObjectURL(attachmentPreviewUrl);
      }
    };
  }, [attachmentPreviewUrl]);

  const handleSelectFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      alert('Attachment must be under 10MB.');
      return;
    }
    if (attachmentPreviewUrl) {
      URL.revokeObjectURL(attachmentPreviewUrl);
    }
    setAttachmentFile(file);
    setAttachmentPreviewUrl(URL.createObjectURL(file));
    e.target.value = '';
  };

  const clearAttachment = () => {
    if (attachmentPreviewUrl) {
      URL.revokeObjectURL(attachmentPreviewUrl);
    }
    setAttachmentFile(null);
    setAttachmentPreviewUrl(null);
  };

  const dispatchMessage = async (params: {
    clientMsgId: string;
    body: string;
    topic: string | null;
    attachmentPath: string | null;
  }) => {
    if (!thread || !userId) return;
    try {
      const saved = await sendMyChatMessage({
        threadId: thread.id,
        userId,
        body: params.body,
        topic: params.topic,
        clientMsgId: params.clientMsgId,
        attachmentPath: params.attachmentPath,
      });
      setMessages((prev) => upsertChatMessage(prev, saved));
    } catch (err) {
      console.error('[PrivateChat] Failed to send message:', err);
      setMessages((prev) =>
        prev.map((m) =>
          m.client_msg_id === params.clientMsgId ? { ...m, delivery_status: 'failed' } : m
        )
      );
    }
  };

  const handleSend = async () => {
    if (!thread || !userId || isUploading) return;
    const trimmed = draft.trim();
    if (!trimmed && !attachmentFile) return;

    const clientMsgId = crypto.randomUUID();
    const localPreview = attachmentPreviewUrl;
    const fileToUpload = attachmentFile;
    const topicToSend = selectedTopic || null;

    const optimistic: ChatMessage = {
      id: `local-${clientMsgId}`,
      thread_id: thread.id,
      client_msg_id: clientMsgId,
      owner_user_id: userId,
      sender_id: userId,
      sender_role: 'user',
      topic: topicToSend,
      body: trimmed,
      attachment_path: null,
      attachment_url: localPreview,
      created_at: new Date().toISOString(),
      delivery_status: 'sending',
    };

    setMessages((prev) => upsertChatMessage(prev, optimistic));
    setDraft('');
    setAttachmentFile(null);
    setAttachmentPreviewUrl(null);
    requestAnimationFrame(() => scrollToBottom(true));

    let uploadedPath: string | null = null;
    if (fileToUpload) {
      try {
        setIsUploading(true);
        uploadedPath = await uploadChatAttachment(userId, fileToUpload);
        setMessages((prev) =>
          prev.map((m) =>
            m.client_msg_id === clientMsgId ? { ...m, attachment_path: uploadedPath } : m
          )
        );
      } catch (uploadErr) {
        console.error('[PrivateChat] Attachment upload failed:', uploadErr);
        setMessages((prev) =>
          prev.map((m) =>
            m.client_msg_id === clientMsgId ? { ...m, delivery_status: 'failed' } : m
          )
        );
        setIsUploading(false);
        return;
      } finally {
        setIsUploading(false);
      }
    }

    await dispatchMessage({
      clientMsgId,
      body: trimmed,
      topic: topicToSend,
      attachmentPath: uploadedPath,
    });
  };

  const handleRetry = async (failedMsg: ChatMessage) => {
    if (!failedMsg.client_msg_id) return;
    setMessages((prev) =>
      prev.map((m) =>
        m.client_msg_id === failedMsg.client_msg_id ? { ...m, delivery_status: 'sending' } : m
      )
    );
    await dispatchMessage({
      clientMsgId: failedMsg.client_msg_id,
      body: failedMsg.body,
      topic: failedMsg.topic || null,
      attachmentPath: failedMsg.attachment_path || null,
    });
  };

  const handleDiscardFailed = (clientMsgId?: string | null) => {
    if (!clientMsgId) return;
    setMessages((prev) => prev.filter((m) => m.client_msg_id !== clientMsgId));
  };

  const handleScroll = () => {
    setShowScrollBottom(!isNearBottom());
  };

  const renderedItems = useMemo(() => {
    const items: Array<{ type: 'day'; key: string; label: string } | { type: 'msg'; key: string; message: ChatMessage }> = [];
    let lastDay = '';
    for (const msg of messages) {
      const dayLabel = formatDayLabel(msg.created_at);
      if (dayLabel !== lastDay) {
        items.push({ type: 'day', key: `day-${dayLabel}`, label: dayLabel });
        lastDay = dayLabel;
      }
      items.push({ type: 'msg', key: msg.client_msg_id || msg.id, message: msg });
    }
    return items;
  }, [messages]);

  if (authRequired) {
    return (
      <div className="min-h-screen bg-[#08080a] px-4 py-10 text-gray-100 flex items-center justify-center">
        <div className="w-full max-w-md rounded-3xl border border-amber-500/20 bg-[#0c0d12] p-7 text-center shadow-2xl">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/10 text-[#d4af37]">
            <Lock className="h-7 w-7" />
          </div>
          <h1 className="font-display text-xl font-black uppercase tracking-wide text-white">
            Private Support Channel
          </h1>
          <p className="mt-2 text-sm text-gray-400">
            Sign in to your account to open your private 1-on-1 conversation with Forex Royal Admin. Your messages are isolated to your account only.
          </p>
          <div className="mt-6 flex flex-col gap-3 sm:flex-row">
            <button
              onClick={onBack}
              className="flex-1 rounded-xl border border-white/10 bg-[#121318] px-4 py-3 text-xs font-bold uppercase tracking-wider text-gray-300 hover:bg-[#171821]"
            >
              Back
            </button>
            <button
              onClick={onRequireAuth}
              className="flex-1 rounded-xl bg-gradient-to-r from-amber-600 to-yellow-400 px-4 py-3 text-xs font-black uppercase tracking-wider text-[#08080a] hover:brightness-110"
            >
              Sign In / Register
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#08080a] px-3 py-4 text-gray-100 sm:px-6 sm:py-6 lg:px-8">
      <div className="mx-auto flex max-w-6xl flex-col gap-4 sm:gap-6">
        <button
          onClick={onBack}
          className="inline-flex w-fit items-center gap-2 rounded-full border border-amber-500/20 bg-amber-500/10 px-4 py-2 text-xs font-bold uppercase tracking-[0.25em] text-[#d4af37] transition-all hover:bg-amber-500/20"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to dashboard
        </button>

        <div className="overflow-hidden rounded-[28px] border border-amber-500/15 bg-[#0d0e12]/90 shadow-2xl shadow-amber-500/10 backdrop-blur-xl">
          <div className="border-b border-amber-500/10 bg-gradient-to-r from-[#16181f] to-[#101116] px-5 py-5 sm:px-7">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <div className="mb-2 inline-flex items-center gap-2 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-3 py-1 text-[10px] font-mono font-bold uppercase tracking-[0.3em] text-emerald-300">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Private 1-on-1 channel
                </div>
                <h1 className="font-display text-2xl font-black uppercase tracking-wide text-white">
                  Customer Support
                </h1>
                <p className="mt-2 max-w-2xl text-sm text-gray-400">
                  Direct encrypted-in-transit conversation between your account and the Forex Royal admin team. No other clients can view this thread.
                </p>
              </div>
              <div className="rounded-2xl border border-amber-500/10 bg-[#121318]/70 px-4 py-3 text-sm text-gray-300">
                <div className="flex items-center gap-2 text-[#d4af37]">
                  <Sparkles className="h-4 w-4" />
                  <span className="font-semibold">Live support available</span>
                </div>
                <p className="mt-1 text-xs text-gray-500">Reply times are usually within minutes.</p>
                <a
                  href="https://t.me/SIRLEONARD1"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-3 inline-flex items-center gap-2 rounded-full border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-500/20 transition-all"
                >
                  Contact on Telegram
                  <ArrowUpRight className="h-3.5 w-3.5 text-amber-200" />
                </a>
              </div>
            </div>
          </div>

          <div className="grid gap-0 lg:grid-cols-[260px_minmax(0,1fr)]">
            <aside className="border-b border-amber-500/10 bg-[#0f1117] p-4 lg:border-b-0 lg:border-r">
              <p className="mb-3 text-[10px] font-mono font-bold uppercase tracking-[0.3em] text-gray-500">
                Tag next message
              </p>
              <div className="flex flex-wrap gap-2 lg:flex-col">
                {QUICK_TOPICS.map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => setSelectedTopic(item)}
                    className={`rounded-xl border px-3 py-2 text-left text-xs sm:text-sm transition-all lg:w-full ${
                      selectedTopic === item
                        ? 'border-amber-400/40 bg-amber-500/10 text-amber-200'
                        : 'border-white/10 bg-[#121318]/60 text-gray-300 hover:border-amber-500/20'
                    }`}
                  >
                    {item}
                  </button>
                ))}
              </div>

              <div className="mt-4 hidden rounded-2xl border border-emerald-500/10 bg-emerald-500/10 p-3 text-xs text-emerald-200 lg:block">
                <p className="font-semibold">Account isolation active</p>
                <p className="mt-1 text-emerald-100/80 truncate">{userEmail || username}</p>
              </div>
            </aside>

            <section className="relative flex h-[600px] flex-col bg-[#0c0d12]">
              <div className="flex items-center justify-between border-b border-amber-500/10 px-4 py-3 sm:px-5">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-amber-500/10 text-amber-400">
                    <MessageCircleMore className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-white">Admin Support Desk</p>
                    <p className="truncate text-xs text-gray-500">{userEmail || username}</p>
                  </div>
                </div>
                <span
                  className={`rounded-full border px-3 py-1 text-[10px] font-mono font-bold uppercase tracking-[0.2em] ${
                    thread?.status === 'resolved'
                      ? 'border-emerald-500/20 bg-emerald-500/10 text-emerald-300'
                      : 'border-amber-500/20 bg-amber-500/10 text-amber-300'
                  }`}
                >
                  {thread?.status || 'open'}
                </span>
              </div>

              <div
                ref={listRef}
                onScroll={handleScroll}
                className="flex-1 space-y-3 overflow-y-auto bg-[radial-gradient(circle_at_top,_rgba(212,175,55,0.06),_transparent_60%)] p-4 sm:p-5"
              >
                {loading ? (
                  <div className="flex h-full items-center justify-center gap-2 text-sm text-gray-400">
                    <Loader2 className="h-4 w-4 animate-spin text-[#d4af37]" />
                    Loading your private conversation...
                  </div>
                ) : loadError ? (
                  <div className="rounded-2xl border border-red-500/20 bg-red-500/10 p-4 text-sm text-red-300">
                    {loadError}
                  </div>
                ) : renderedItems.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center text-center text-gray-500">
                    <ShieldCheck className="mb-3 h-8 w-8 text-amber-500/50" />
                    <p className="text-sm font-medium text-gray-300">Start a private conversation</p>
                    <p className="mt-1 max-w-xs text-xs text-gray-500">
                      Send a message below. Only you and the Forex Royal admin team can see this chat.
                    </p>
                  </div>
                ) : (
                  renderedItems.map((entry) => {
                    if (entry.type === 'day') {
                      return (
                        <div key={entry.key} className="flex justify-center py-2">
                          <span className="rounded-full border border-white/10 bg-[#121318] px-3 py-1 text-[10px] font-mono uppercase tracking-wider text-gray-400">
                            {entry.label}
                          </span>
                        </div>
                      );
                    }

                    const message = entry.message;
                    const isUser = message.sender_role === 'user';
                    const isFailed = message.delivery_status === 'failed';
                    const isSending = message.delivery_status === 'sending';

                    return (
                      <div
                        key={entry.key}
                        className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}
                      >
                        <div
                          className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm shadow-lg sm:max-w-[75%] ${
                            isUser
                              ? 'bg-gradient-to-r from-amber-500 to-yellow-400 text-[#071018]'
                              : 'border border-amber-500/15 bg-[#121318] text-gray-200'
                          }`}
                        >
                          {message.topic && isUser && (
                            <span className="mb-1 inline-block rounded-md bg-black/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#071018]/80">
                              {message.topic}
                            </span>
                          )}

                          {message.attachment_url && (
                            <a
                              href={message.attachment_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="mb-2 block overflow-hidden rounded-xl border border-black/10"
                            >
                              <img
                                src={message.attachment_url}
                                alt="Attachment"
                                className="max-h-56 w-auto object-cover"
                              />
                            </a>
                          )}

                          {message.body && (
                            <p className="whitespace-pre-wrap break-words leading-relaxed">
                              {message.body}
                            </p>
                          )}

                          <div
                            className={`mt-1.5 flex items-center justify-end gap-1.5 text-[10px] ${
                              isUser ? 'text-[#071018]/75' : 'text-gray-500'
                            }`}
                          >
                            <span>{formatTime(message.created_at)}</span>
                            {isUser && (
                              <>
                                {isSending && <Loader2 className="h-3 w-3 animate-spin" />}
                                {!isSending && !isFailed && message.read_at && (
                                  <CheckCheck className="h-3.5 w-3.5" />
                                )}
                                {!isSending && !isFailed && !message.read_at && (
                                  <Check className="h-3.5 w-3.5" />
                                )}
                                {isFailed && <AlertCircle className="h-3.5 w-3.5 text-red-700" />}
                              </>
                            )}
                          </div>

                          {isFailed && (
                            <div className="mt-2 flex items-center gap-2 border-t border-black/10 pt-1.5 text-[11px] font-semibold text-red-900">
                              <button
                                type="button"
                                onClick={() => void handleRetry(message)}
                                className="inline-flex items-center gap-1 underline"
                              >
                                <RotateCcw className="h-3 w-3" /> Retry
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDiscardFailed(message.client_msg_id)}
                                className="inline-flex items-center gap-1 opacity-80 hover:opacity-100"
                              >
                                <Trash2 className="h-3 w-3" /> Discard
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {showScrollBottom && (
                <button
                  type="button"
                  onClick={() => {
                    scrollToBottom(true);
                    setShowScrollBottom(false);
                  }}
                  className="absolute bottom-28 right-5 inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-[#121318] px-3 py-1.5 text-xs font-semibold text-amber-300 shadow-lg hover:bg-[#191b22]"
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                  Latest
                </button>
              )}

              <div className="border-t border-amber-500/10 bg-[#101116] p-3 sm:p-4">
                {attachmentPreviewUrl && (
                  <div className="mb-3 flex items-center gap-3 rounded-xl border border-amber-500/20 bg-[#121318] p-2">
                    <img
                      src={attachmentPreviewUrl}
                      alt="Selected preview"
                      className="h-12 w-12 rounded-lg object-cover"
                    />
                    <span className="flex-1 truncate text-xs text-gray-300">
                      {attachmentFile?.name}
                    </span>
                    <button
                      type="button"
                      onClick={clearAttachment}
                      className="rounded-lg p-1 text-gray-400 hover:bg-white/5 hover:text-white"
                      aria-label="Remove attachment"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                )}

                <div className="flex items-end gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handleSelectFile}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={!thread || isUploading}
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-amber-500/15 bg-[#0c0d12] text-gray-300 hover:border-amber-400/40 hover:text-amber-300 disabled:opacity-40"
                    title="Attach screenshot"
                  >
                    <ImagePlus className="h-5 w-5" />
                  </button>

                  <textarea
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void handleSend();
                      }
                    }}
                    rows={2}
                    disabled={!thread || loading}
                    placeholder="Type a private message (Enter to send, Shift+Enter for new line)..."
                    className="min-h-[44px] max-h-32 flex-1 resize-none rounded-2xl border border-amber-500/10 bg-[#0c0d12] px-3.5 py-2.5 text-sm text-white outline-none transition-all focus:border-amber-400 disabled:opacity-50"
                  />

                  <button
                    type="button"
                    onClick={() => void handleSend()}
                    disabled={!thread || isUploading || (!draft.trim() && !attachmentFile)}
                    className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-amber-600 to-yellow-400 px-4 text-sm font-black uppercase tracking-wider text-[#0a0b0e] transition-all hover:brightness-110 disabled:opacity-40"
                  >
                    {isUploading ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <SendHorizonal className="h-4 w-4" />
                    )}
                    <span className="hidden sm:inline">Send</span>
                  </button>
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
