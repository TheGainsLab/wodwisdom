/**
 * hidden-blocks-save.ts — the two writes behind the coach's hide_blocks tool
 * (hidden-blocks.ts has the rules and the pure working).
 *
 * Nothing here deletes a block. A block's `hidden` mark is set or cleared,
 * and the member's standing list is replaced.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

/** Set or clear the hidden mark on these written blocks. */
export async function markBlocksHidden(supa: SupabaseClient, blockIds: string[], hidden: boolean): Promise<void> {
  if (blockIds.length === 0) return;
  const { error } = await supa.from("program_blocks_v2").update({ hidden }).in("id", blockIds);
  if (error) throw new Error(`program_blocks_v2 hidden update failed: ${error.message}`);
}

/** Replace the member's standing list of kinds hidden in weeks to come. */
export async function saveHiddenBlockTypes(supa: SupabaseClient, userId: string, blockTypes: string[]): Promise<void> {
  const { error } = await supa.from("member_hidden_block_types")
    .upsert({ user_id: userId, block_types: blockTypes, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (error) throw new Error(`member_hidden_block_types save failed: ${error.message}`);
}
