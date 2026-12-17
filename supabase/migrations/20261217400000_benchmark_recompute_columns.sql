-- Stage 4d-4: correcting benchmarks that were worked out on kilos read as
-- pounds. The recompute is previewed before anything is replaced.
--
-- expected_benchmark_proposed: what the recompute produced for this block
--   ({ bench, reason, units, computed_at, applied_at }). Written by the
--   preview; expected_benchmark is not touched by it.
-- expected_benchmark_before: the benchmark that was replaced when the
--   proposal was applied, kept so it can be put back.
ALTER TABLE program_blocks_v2
  ADD COLUMN IF NOT EXISTS expected_benchmark_proposed jsonb,
  ADD COLUMN IF NOT EXISTS expected_benchmark_before jsonb;
