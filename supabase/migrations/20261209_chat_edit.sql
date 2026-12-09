-- Chat: edit your own messages, reply to a message.
--
-- Replies need nothing new: the message answered is kept in the reply's `reference` (replyTo).
-- Editing changes `content` and sets reference.editedAt. The app only offers it on your own
-- messages; this makes the database hold everyone to that too:
--   - only the writer of a message can change its text, reference or attachments
--   - nobody changes who wrote a message, in which chat, of which kind or when
--   - marking messages as read (read_by_coach_at / read_by_athlete_at) works as before
-- From the SQL editor (no signed-in user) everything stays possible.
--
-- Only adds a function and a trigger — no row or rule is changed. The app works before and after
-- (before it, editing works for your own messages as the existing rules allow).

create or replace function public.guard_chat_message_edit() returns trigger
language plpgsql set search_path = public as $$
begin
  if auth.uid() is null then return new; end if;
  new.connection_id       := old.connection_id;
  new.sender_role         := old.sender_role;
  new.sender_auth_user_id := old.sender_auth_user_id;
  new.message_type        := old.message_type;
  new.created_at          := old.created_at;
  if auth.uid() is distinct from old.sender_auth_user_id then
    new.content     := old.content;
    new.reference   := old.reference;
    new.attachments := old.attachments;
  end if;
  return new;
end $$;

drop trigger if exists guard_chat_message_edit_trg on public.chat_messages;
create trigger guard_chat_message_edit_trg before update on public.chat_messages
  for each row execute function public.guard_chat_message_edit();

-- Check: the trigger is there
select tgname from pg_trigger where tgname = 'guard_chat_message_edit_trg';
