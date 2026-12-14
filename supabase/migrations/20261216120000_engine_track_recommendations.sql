-- The Engine track the AI Coach recommended to a member, with its date and
-- reason: one row per member, replaced when the coach changes its
-- recommendation (engine-track-advice.ts).
--
-- Why (2026-12-14): a new member asked which track to follow and was given
-- five different recommendations in one afternoon. The coach had no record
-- of what it had said. This is that record; every chat is given it.
--
-- Written and read only by the chat function (service role). Members do not
-- read it directly, so row level security is on with no policy.
CREATE TABLE IF NOT EXISTS engine_track_recommendations (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  track_id text NOT NULL,
  reason text NOT NULL,
  recommended_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE engine_track_recommendations ENABLE ROW LEVEL SECURITY;
