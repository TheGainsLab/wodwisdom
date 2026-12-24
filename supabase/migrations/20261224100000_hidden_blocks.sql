-- A written block can be hidden from the member (owner, 2026-12-24).
--
-- The writer still writes every block, and no block is ever deleted. A hidden
-- block is not shown on the member's pages and does not count toward a day
-- being done. The AI coach still reads it. Only the server sets this column
-- (the coach's tool, in a later change); no page writes it.
--
-- Apply BEFORE the code that reads the column is released: the pages and the
-- functions ask for `hidden` by name.

alter table public.program_blocks_v2
  add column if not exists hidden boolean not null default false;

comment on column public.program_blocks_v2.hidden is
  'True when the member asked the coach to hide this block. Still written, never deleted; not shown to the member and not counted toward a finished day.';
