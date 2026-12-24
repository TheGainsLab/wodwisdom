-- The kinds of block a member has asked to have hidden in every week still
-- to be written (owner, 2026-12-24; hidden-blocks.ts).
--
-- When a week is saved, each new block of a listed kind is saved with
-- program_blocks_v2.hidden = true. The block is still written; nothing is
-- deleted. Only the server reads and writes this table (the coach's
-- hide_blocks tool, and the save of a written week): row level security is
-- on and there is no policy, so no page can read or change it.

create table if not exists public.member_hidden_block_types (
  user_id uuid primary key references auth.users(id) on delete cascade,
  block_types text[] not null default '{}',
  updated_at timestamptz not null default now()
);

alter table public.member_hidden_block_types enable row level security;

comment on table public.member_hidden_block_types is
  'Block kinds the member asked the coach to hide in weeks not yet written. Server only.';
