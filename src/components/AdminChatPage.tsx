import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCheck,
  CheckCircle2,
  Loader2,
  MessageCircleMore,
  RefreshCw,
  RotateCcw,
  Search,
  SendHorizonal,
  ShieldCheck,
  User as UserIcon,
  X,
} from 'lucide-react';
import { ChatMessage, ChatThread, ChatThreadStatus } from '../types';
import {
  adminGetMessages,
  adminGetUserContext,
  adminListThreads,
  adminSendReply,
  adminUpdateThreadStatus,
  upsertChatMessage,
} from '../services/chatService';

interface AdminChatPageProps {
  onBack: () => void;
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatRelative(iso: string): string {
  const date = new Date(iso);
  const diffMs = Date.now() - date.getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'Now';
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export default function AdminChatPage({ onBack }: AdminChatPageProps) {
  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [statusFilter, setStatusFilter] = useState<'all' | ChatThreadStatus>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [reply, setReply] = useState('');
  const [loadingThreads, setLoadingThreads] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);
  const [mobileView, setMobileView] = useState<'inbox' | 'chat'>('inbox');
  const [showProfileDrawer, setShowProfileDrawer] = useState(false);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileData, setProfileData] = useState<{
    profile: any;
    email: string | null;
    investments: any[];
  } | null>(null);

  const listRef = useRef<HTMLDivElement | null>(null);

  const selectedThread = useMemo(
    () => threads.find((t) => t.id === selectedThreadId) || null,
    [threads, selectedThreadId]
  );

  const scrollToBottom = useCallback((smooth = true) => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  }, []);

  const loadThreads = useCallback(
    async (silent = false) => {
      if (!silent) setLoadingThreads(true);
      try {
        const list = await adminListThreads(statusFilter, searchQuery);
        setThreads(list);
        setErrorNotice(null);
        setSelectedThreadId((prev) => {
          if (prev && list.some((t) => t.id === prev)) return prev;
          return list.length > 0 ? list[0].id : null;
        });
      } catch (err: any) {
        if (!silent) {
          setErrorNotice(err?.message || 'Failed to load conversations.');
        }
      } finally {
        if (!silent) setLoadingThreads(false);
      }
    },
    [statusFilter, searchQuery]
  );

  const loadMessagesForThread = useCallback(
    async (threadId: string, silent = false) => {
      if (!silent) setLoadingMessages(true);
      try {
        const msgs = await adminGetMessages(threadId);
        setMessages((prev) => {
          const pendingFailed = prev.filter(
            (m) =>
              m.thread_id === threadId &&
              (m.delivery_status === 'sending' || m.delivery_status === 'failed')
          );
          let merged = msgs;
          for (const localMsg of pendingFailed) {
            merged = upsertChatMessage(merged, localMsg);
          }
          return merged;
        });
        setThreads((prev) =>
          prev.map((t) => (t.id === threadId ? { ...t, unread_by_admin: 0 } : t))
        );
        if (!silent) {
          requestAnimationFrame(() => scrollToBottom(false));
        }
      } catch (err: any) {
        if (!silent) {
          setErrorNotice(err?.message || 'Failed to load thread messages.');
        }
      } finally {
        if (!silent) setLoadingMessages(false);
      }
    },
    [scrollToBottom]
  );

  // Load inbox threads whenever filter/search changes
  useEffect(() => {
    void loadThreads(false);
  }, [loadThreads]);

  // Load messages whenever selectedThreadId changes (fixes stale thread-switch bug)
  useEffect(() => {
    if (!selectedThreadId) {
      setMessages([]);
      return;
    }
    void loadMessagesForThread(selectedThreadId, false);
  }, [selectedThreadId, loadMessagesForThread]);

  // Light polling while visible so admin sees new client messages near-realtime
  useEffect(() => {
    const interval = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void loadThreads(true);
      if (selectedThreadId) {
        void loadMessagesForThread(selectedThreadId, true);
      }
    }, 4500);

    return () => clearInterval(interval);
  }, [loadThreads, loadMessagesForThread, selectedThreadId]);

  const dispatchReply = async (threadId: string, body: string, clientMsgId: string) => {
    try {
      const saved = await adminSendReply(threadId, body, clientMsgId);
      setMessages((prev) => upsertChatMessage(prev, saved));
      setThreads((prev) =>
        prev.map((t) =>
          t.id === threadId
            ? {
                ...t,
                last_message_preview: body.slice(0, 140),
                last_message_at: saved.created_at,
                last_sender: 'admin',
                unread_by_admin: 0,
              }
            : t
        )
      );
    } catch (err: any) {
      console.error('[AdminChat] Reply failed:', err);
      setMessages((prev) =>
        prev.map((m) =>
          m.client_msg_id === clientMsgId ? { ...m, delivery_status: 'failed' } : m
        )
      );
      setErrorNotice(err?.message || 'Failed to send reply.');
    }
  };

  const handleSendReply = async () => {
    const trimmed = reply.trim();
    if (!trimmed || !selectedThreadId) return;

    const clientMsgId = crypto.randomUUID();
    const optimistic: ChatMessage = {
      id: `admin-local-${clientMsgId}`,
      thread_id: selectedThreadId,
      client_msg_id: clientMsgId,
      owner_user_id: selectedThread?.user_id || '',
      sender_role: 'admin',
      body: trimmed,
      created_at: new Date().toISOString(),
      delivery_status: 'sending',
    };

    setMessages((prev) => upsertChatMessage(prev, optimistic));
    setReply('');
    requestAnimationFrame(() => scrollToBottom(true));

    await dispatchReply(selectedThreadId, trimmed, clientMsgId);
  };

  const handleToggleStatus = async () => {
    if (!selectedThread) return;
    const nextStatus: ChatThreadStatus = selectedThread.status === 'resolved' ? 'open' : 'resolved';
    try {
      const updated = await adminUpdateThreadStatus(selectedThread.id, nextStatus);
      setThreads((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
    } catch (err: any) {
      setErrorNotice(err?.message || 'Failed to update thread status.');
    }
  };

  const handleViewProfile = async () => {
    if (!selectedThread?.user_id) return;
    setShowProfileDrawer(true);
    setProfileLoading(true);
    try {
      const ctx = await adminGetUserContext(selectedThread.user_id);
      setProfileData(ctx);
    } catch (err: any) {
      setProfileData({
        profile: null,
        email: selectedThread.user_email,
        investments: [],
      });
    } finally {
      setProfileLoading(false);
    }
  };

  const totalUnread = useMemo(
    () => threads.reduce((acc, t) => acc + (t.unread_by_admin || 0), 0),
    [threads]
  );

  return (
    <div className="min-h-screen bg-[#08080a] px-3 py-4 text-gray-100 sm:px-6 sm:py-6 lg:px-8">
      <div className="mx-auto flex max-w-7xl flex-col gap-4 sm:gap-6">
        <div className="flex items-center justify-between gap-3">
          <button
            onClick={onBack}
            className="inline-flex w-fit items-center gap-2 rounded-full border border-amber-500/20 bg-amber-500/10 px-4 py-2 text-xs font-bold uppercase tracking-[0.25em] text-[#d4af37] transition-all hover:bg-amber-500/20"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to admin portal
          </button>

          <button
            type="button"
            onClick={() => {
              void loadThreads(false);
              if (selectedThreadId) void loadMessagesForThread(selectedThreadId, false);
            }}
            className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-[#121318] px-3.5 py-2 text-xs font-semibold text-gray-300 hover:border-amber-500/30 hover:text-amber-200"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>

        {errorNotice && (
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-300">
            <span>{errorNotice}</span>
            <button onClick={() => setErrorNotice(null)} className="text-xs underline">
              Dismiss
            </button>
          </div>
        )}

        <div className="overflow-hidden rounded-[28px] border border-amber-500/15 bg-[#0d0e12]/90 shadow-2xl shadow-amber-500/10 backdrop-blur-xl">
          <div className="border-b border-amber-500/10 bg-gradient-to-r from-[#16181f] to-[#101116] px-5 py-5 sm:px-7">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
              <div>
                <div className="mb-2 inline-flex items-center gap-2 rounded-full border border-amber-500/20 bg-amber-500/10 px-3 py-1 text-[10px] font-mono font-bold uppercase tracking-[0.3em] text-[#d4af37]">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Admin private inbox
                </div>
                <h1 className="font-display text-2xl font-black uppercase tracking-wide text-white">
                  Client Support Inbox
                </h1>
                <p className="mt-1 text-sm text-gray-400">
                  Each client has a strictly isolated 1-on-1 thread. Only you and that client can read their messages.
                </p>
              </div>
              <div className="flex items-center gap-3">
                <div className="rounded-2xl border border-amber-500/10 bg-[#121318]/70 px-4 py-2.5 text-sm text-gray-300">
                  <span className="block text-[9px] font-mono font-bold uppercase tracking-[0.3em] text-gray-500">
                    Threads
                  </span>
                  <span className="text-xl font-black text-[#d4af37]">{threads.length}</span>
                </div>
                <div className="rounded-2xl border border-amber-500/10 bg-[#121318]/70 px-4 py-2.5 text-sm text-gray-300">
                  <span className="block text-[9px] font-mono font-bold uppercase tracking-[0.3em] text-gray-500">
                    Unread
                  </span>
                  <span className="text-xl font-black text-emerald-400">{totalUnread}</span>
                </div>
              </div>
            </div>
          </div>

          <div className="grid h-[650px] gap-0 xl:grid-cols-[340px_minmax(0,1fr)]">
            {/* Inbox Sidebar */}
            <aside
              className={`flex flex-col border-b border-amber-500/10 bg-[#0f1117] p-4 xl:border-b-0 xl:border-r ${
                mobileView === 'chat' ? 'hidden xl:flex' : 'flex'
              }`}
            >
              <div className="relative mb-3">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search client email or message..."
                  className="w-full rounded-xl border border-white/10 bg-[#121318] py-2 pl-9 pr-3 text-xs text-white outline-none focus:border-amber-400/50"
                />
              </div>

              <div className="mb-3 grid grid-cols-3 gap-1.5 rounded-xl bg-[#121318] p-1">
                {(['all', 'open', 'resolved'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setStatusFilter(tab)}
                    className={`rounded-lg py-1.5 text-[11px] font-bold uppercase tracking-wider transition-all ${
                      statusFilter === tab
                        ? 'bg-amber-500/15 text-[#d4af37]'
                        : 'text-gray-400 hover:text-white'
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>

              <div className="flex-1 space-y-2 overflow-y-auto pr-1">
                {loadingThreads ? (
                  <div className="flex items-center justify-center py-12 text-xs text-gray-400">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#d4af37]" />
                    Loading inbox...
                  </div>
                ) : threads.length === 0 ? (
                  <p className="py-12 text-center text-xs text-gray-500">
                    No client conversations found.
                  </p>
                ) : (
                  threads.map((thread) => (
                    <button
                      key={thread.id}
                      type="button"
                      onClick={() => {
                        setSelectedThreadId(thread.id);
                        setMobileView('chat');
                      }}
                      className={`w-full rounded-2xl border px-3.5 py-3 text-left transition-all ${
                        selectedThreadId === thread.id
                          ? 'border-amber-400/40 bg-amber-500/10'
                          : 'border-white/10 bg-[#121318]/60 hover:border-amber-500/20'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="truncate text-sm font-semibold text-white">
                          {thread.user_email || thread.user_id.slice(0, 8)}
                        </p>
                        <span className="shrink-0 text-[10px] text-gray-500">
                          {formatRelative(thread.last_message_at)}
                        </span>
                      </div>
                      <div className="mt-1.5 flex items-center justify-between gap-2">
                        <p className="truncate text-xs text-gray-400">
                          {thread.last_sender === 'admin' ? 'You: ' : ''}
                          {thread.last_message_preview || 'No messages yet'}
                        </p>
                        {thread.unread_by_admin > 0 && (
                          <span className="inline-flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-amber-400 px-1.5 text-[10px] font-black text-[#08080a]">
                            {thread.unread_by_admin}
                          </span>
                        )}
                      </div>
                      <div className="mt-2 flex items-center justify-between">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
                            thread.status === 'resolved'
                              ? 'bg-emerald-500/10 text-emerald-300'
                              : 'bg-amber-500/10 text-amber-300'
                          }`}
                        >
                          {thread.status}
                        </span>
                      </div>
                    </button>
                  ))
                )}
              </div>
            </aside>

            {/* Conversation Pane */}
            <section
              className={`relative flex flex-col bg-[#0c0d12] ${
                mobileView === 'inbox' ? 'hidden xl:flex' : 'flex'
              }`}
            >
              <div className="flex items-center justify-between gap-3 border-b border-amber-500/10 px-4 py-3.5 sm:px-5">
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => setMobileView('inbox')}
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-[#121318] text-gray-300 xl:hidden"
                    aria-label="Back to inbox"
                  >
                    <ArrowLeft className="h-4 w-4" />
                  </button>
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-amber-500/10 text-amber-400">
                    <MessageCircleMore className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-white">
                      {selectedThread?.user_email || selectedThread?.user_id || 'Select a thread'}
                    </p>
                    <p className="text-xs text-gray-500">Private 1-on-1 client channel</p>
                  </div>
                </div>

                {selectedThread && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleViewProfile()}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#121318] px-3 py-1.5 text-xs font-semibold text-gray-300 hover:bg-[#171821]"
                    >
                      <UserIcon className="h-3.5 w-3.5 text-[#d4af37]" />
                      <span className="hidden sm:inline">Client Info</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleStatus()}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[10px] font-mono font-bold uppercase tracking-[0.2em] ${
                        selectedThread.status === 'resolved'
                          ? 'border-emerald-500/20 bg-emerald-500/10 text-emerald-300'
                          : 'border-amber-500/20 bg-amber-500/10 text-amber-300'
                      }`}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {selectedThread.status === 'resolved' ? 'Resolved' : 'Mark Resolved'}
                    </button>
                  </div>
                )}
              </div>

              <div
                ref={listRef}
                className="flex-1 space-y-3 overflow-y-auto bg-[radial-gradient(circle_at_top,_rgba(212,175,55,0.06),_transparent_60%)] p-4 sm:p-5"
              >
                {!selectedThread ? (
                  <div className="flex h-full items-center justify-center text-sm text-gray-500">
                    Select a client thread from the inbox to view messages.
                  </div>
                ) : loadingMessages ? (
                  <div className="flex h-full items-center justify-center gap-2 text-sm text-gray-400">
                    <Loader2 className="h-4 w-4 animate-spin text-[#d4af37]" />
                    Loading conversation...
                  </div>
                ) : messages.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-sm text-gray-500">
                    No messages in this thread yet.
                  </div>
                ) : (
                  messages.map((message) => {
                    const isAdmin = message.sender_role === 'admin';
                    const isSending = message.delivery_status === 'sending';
                    const isFailed = message.delivery_status === 'failed';

                    return (
                      <div
                        key={message.client_msg_id || message.id}
                        className={`flex ${isAdmin ? 'justify-end' : 'justify-start'}`}
                      >
                        <div
                          className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm shadow-lg sm:max-w-[75%] ${
                            isAdmin
                              ? 'bg-gradient-to-r from-amber-500 to-yellow-400 text-[#071018]'
                              : 'border border-amber-500/15 bg-[#121318] text-gray-200'
                          }`}
                        >
                          {message.topic && !isAdmin && (
                            <span className="mb-1 inline-block rounded-md border border-amber-500/20 bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-300">
                              {message.topic}
                            </span>
                          )}

                          {message.attachment_url && (
                            <a
                              href={message.attachment_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="mb-2 block overflow-hidden rounded-xl border border-white/10"
                            >
                              <img
                                src={message.attachment_url}
                                alt="Client attachment"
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
                              isAdmin ? 'text-[#071018]/75' : 'text-gray-500'
                            }`}
                          >
                            <span>{formatTime(message.created_at)}</span>
                            {isAdmin && (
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

                          {isFailed && message.client_msg_id && (
                            <button
                              type="button"
                              onClick={() =>
                                void dispatchReply(
                                  message.thread_id,
                                  message.body,
                                  message.client_msg_id!
                                )
                              }
                              className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-semibold text-red-900 underline"
                            >
                              <RotateCcw className="h-3 w-3" /> Retry
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Client Context Drawer */}
              {showProfileDrawer && (
                <div className="absolute inset-y-0 right-0 z-20 w-80 max-w-full overflow-y-auto border-l border-amber-500/15 bg-[#0e1017] p-5 shadow-2xl">
                  <div className="flex items-center justify-between border-b border-white/10 pb-3">
                    <h3 className="text-sm font-bold uppercase tracking-wider text-white">
                      Client Details
                    </h3>
                    <button
                      type="button"
                      onClick={() => setShowProfileDrawer(false)}
                      className="rounded-lg p-1 text-gray-400 hover:bg-white/5 hover:text-white"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  {profileLoading ? (
                    <div className="flex items-center gap-2 py-8 text-xs text-gray-400">
                      <Loader2 className="h-4 w-4 animate-spin text-[#d4af37]" />
                      Loading client record...
                    </div>
                  ) : (
                    <div className="mt-4 space-y-4 text-xs text-gray-300">
                      <div>
                        <p className="text-[10px] font-mono uppercase tracking-wider text-gray-500">
                          Email
                        </p>
                        <p className="mt-0.5 break-all font-semibold text-white">
                          {profileData?.email || selectedThread?.user_email || '—'}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] font-mono uppercase tracking-wider text-gray-500">
                          User ID
                        </p>
                        <p className="mt-0.5 break-all font-mono text-[11px] text-gray-400">
                          {selectedThread?.user_id}
                        </p>
                      </div>
                      {profileData?.profile && (
                        <div className="grid grid-cols-2 gap-2 rounded-xl border border-white/10 bg-[#121318] p-3">
                          <div>
                            <p className="text-[10px] text-gray-500">Rank</p>
                            <p className="font-semibold text-[#d4af37]">
                              {profileData.profile.user_rank || 'Standard'}
                            </p>
                          </div>
                          <div>
                            <p className="text-[10px] text-gray-500">Trust Score</p>
                            <p className="font-semibold text-white">
                              {profileData.profile.trust_score ?? 0}
                            </p>
                          </div>
                        </div>
                      )}
                      <div>
                        <p className="mb-2 text-[10px] font-mono uppercase tracking-wider text-gray-500">
                          Recent Investments
                        </p>
                        {profileData?.investments && profileData.investments.length > 0 ? (
                          <ul className="space-y-2">
                            {profileData.investments.map((inv: any) => (
                              <li
                                key={inv.id}
                                className="rounded-xl border border-white/10 bg-[#121318] p-2.5"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-semibold text-white">
                                    {inv.plan_label || inv.category}
                                  </span>
                                  <span className="text-[10px] uppercase text-amber-300">
                                    {inv.status}
                                  </span>
                                </div>
                                <p className="mt-1 text-gray-400">
                                  £{Number(inv.capital || 0).toLocaleString()} → £
                                  {Number(inv.roi || 0).toLocaleString()}
                                </p>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-gray-500">No investments found.</p>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="border-t border-amber-500/10 bg-[#101116] p-3 sm:p-4">
                <div className="flex items-end gap-2">
                  <textarea
                    value={reply}
                    onChange={(e) => setReply(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void handleSendReply();
                      }
                    }}
                    rows={2}
                    disabled={!selectedThread}
                    placeholder="Write a private reply to this client (Enter to send)..."
                    className="min-h-[44px] max-h-32 flex-1 resize-none rounded-2xl border border-amber-500/10 bg-[#0c0d12] px-3.5 py-2.5 text-sm text-white outline-none transition-all focus:border-amber-400 disabled:opacity-50"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSendReply()}
                    disabled={!selectedThread || !reply.trim()}
                    className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-amber-600 to-yellow-400 px-4 text-sm font-black uppercase tracking-wider text-[#0a0b0e] transition-all hover:brightness-110 disabled:opacity-40"
                  >
                    <SendHorizonal className="h-4 w-4" />
                    <span className="hidden sm:inline">Reply</span>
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
