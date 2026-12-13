-- Privacy-first 1-on-1 Private Chat Rebuild Migration
-- Replaces legacy unisolated support_threads / support_messages tables

-- 1. Teardown legacy unisolated support tables
DROP TABLE IF EXISTS public.support_messages CASCADE;
DROP TABLE IF EXISTS public.support_threads CASCADE;

-- 2. Private schema for internal SECURITY DEFINER trigger functions
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;

-- 3. Canonical 1-on-1 private chat thread per authenticated user
CREATE TABLE IF NOT EXISTS public.chat_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  user_email text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  last_message_preview text,
  last_message_at timestamptz NOT NULL DEFAULT now(),
  last_sender text CHECK (last_sender IN ('user', 'admin')),
  unread_by_user integer NOT NULL DEFAULT 0,
  unread_by_admin integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 4. Private chat messages (owner_user_id enforced server-side via trigger)
CREATE TABLE IF NOT EXISTS public.chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id uuid NOT NULL REFERENCES public.chat_threads(id) ON DELETE CASCADE,
  client_msg_id uuid UNIQUE,
  owner_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  sender_id uuid DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE SET NULL,
  sender_role text NOT NULL CHECK (sender_role IN ('user', 'admin')),
  topic text,
  body text NOT NULL DEFAULT '',
  attachment_path text,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  CONSTRAINT chat_messages_non_empty CHECK (char_length(trim(body)) > 0 OR attachment_path IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_chat_threads_last_message_at ON public.chat_threads (last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_threads_status ON public.chat_threads (status, last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_messages_thread_created ON public.chat_messages (thread_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_chat_messages_owner ON public.chat_messages (owner_user_id);

-- 5. Triggers for immutable owner binding, inbox summaries, and unread counters
CREATE OR REPLACE FUNCTION private.set_chat_message_owner()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private
AS $$
DECLARE
  v_owner uuid;
BEGIN
  SELECT user_id INTO v_owner
  FROM public.chat_threads
  WHERE id = NEW.thread_id;

  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'Invalid chat thread_id';
  END IF;

  NEW.owner_user_id := v_owner;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_set_chat_message_owner ON public.chat_messages;
CREATE TRIGGER trg_set_chat_message_owner
  BEFORE INSERT ON public.chat_messages
  FOR EACH ROW
  EXECUTE FUNCTION private.set_chat_message_owner();

CREATE OR REPLACE FUNCTION private.sync_chat_thread_on_message()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private
AS $$
DECLARE
  v_preview text;
BEGIN
  v_preview := NULLIF(trim(NEW.body), '');
  IF v_preview IS NULL THEN
    v_preview := 'Attachment';
  ELSE
    v_preview := left(v_preview, 140);
  END IF;

  UPDATE public.chat_threads
  SET
    last_message_preview = v_preview,
    last_message_at = NEW.created_at,
    last_sender = NEW.sender_role,
    status = CASE WHEN NEW.sender_role = 'user' THEN 'open' ELSE status END,
    unread_by_admin = CASE WHEN NEW.sender_role = 'user' THEN unread_by_admin + 1 ELSE unread_by_admin END,
    unread_by_user = CASE WHEN NEW.sender_role = 'admin' THEN unread_by_user + 1 ELSE unread_by_user END,
    updated_at = now()
  WHERE id = NEW.thread_id;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_chat_thread_on_message ON public.chat_messages;
CREATE TRIGGER trg_sync_chat_thread_on_message
  AFTER INSERT ON public.chat_messages
  FOR EACH ROW
  EXECUTE FUNCTION private.sync_chat_thread_on_message();

CREATE OR REPLACE FUNCTION private.touch_chat_thread_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, private
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_touch_chat_thread_updated_at ON public.chat_threads;
CREATE TRIGGER trg_touch_chat_thread_updated_at
  BEFORE UPDATE ON public.chat_threads
  FOR EACH ROW
  EXECUTE FUNCTION private.touch_chat_thread_updated_at();

-- 6. RPC for authenticated users to mark their own thread as read
CREATE OR REPLACE FUNCTION public.mark_my_thread_read(p_thread_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  UPDATE public.chat_threads
  SET unread_by_user = 0, updated_at = now()
  WHERE id = p_thread_id AND user_id = auth.uid();

  UPDATE public.chat_messages
  SET read_at = now()
  WHERE thread_id = p_thread_id
    AND owner_user_id = auth.uid()
    AND sender_role = 'admin'
    AND read_at IS NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_my_thread_read(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mark_my_thread_read(uuid) TO authenticated;

-- 7. Strict Row Level Security & explicit Data API grants
-- Admin operations run server-side with SUPABASE_SERVICE_ROLE_KEY after admin session auth.
REVOKE ALL ON public.chat_threads FROM PUBLIC, anon;
REVOKE ALL ON public.chat_messages FROM PUBLIC, anon;
GRANT SELECT, INSERT ON public.chat_threads TO authenticated;
GRANT SELECT, INSERT ON public.chat_messages TO authenticated;

ALTER TABLE public.chat_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own chat thread" ON public.chat_threads;
CREATE POLICY "Users can view own chat thread"
  ON public.chat_threads FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can create own chat thread" ON public.chat_threads;
CREATE POLICY "Users can create own chat thread"
  ON public.chat_threads FOR INSERT
  TO authenticated
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can view own chat messages" ON public.chat_messages;
CREATE POLICY "Users can view own chat messages"
  ON public.chat_messages FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = owner_user_id);

DROP POLICY IF EXISTS "Users can insert own chat messages" ON public.chat_messages;
CREATE POLICY "Users can insert own chat messages"
  ON public.chat_messages FOR INSERT
  TO authenticated
  WITH CHECK (
    sender_role = 'user'
    AND sender_id = (select auth.uid())
    AND EXISTS (
      SELECT 1 FROM public.chat_threads t
      WHERE t.id = thread_id AND t.user_id = (select auth.uid())
    )
  );

-- 8. Private storage bucket for chat attachments
INSERT INTO storage.buckets (id, name, public)
VALUES ('chat-attachments', 'chat-attachments', false)
ON CONFLICT (id) DO UPDATE SET public = false;

DROP POLICY IF EXISTS "Users can upload own chat attachments" ON storage.objects;
CREATE POLICY "Users can upload own chat attachments"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'chat-attachments'
    AND (storage.foldername(name))[1] = (select auth.uid())::text
  );

DROP POLICY IF EXISTS "Users can read own chat attachments" ON storage.objects;
CREATE POLICY "Users can read own chat attachments"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'chat-attachments'
    AND (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- 9. Enable Realtime publication on chat tables
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.chat_threads;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN OTHERS THEN NULL;
END $$;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.chat_messages;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN OTHERS THEN NULL;
END $$;
