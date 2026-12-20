import { pullLinkedCompetition, pullProfileRow, pullScoredMetconBlocks } from "../_shared/member-record.ts";
import { cohortGridSource, gridAnswer, trainingGridSource } from "../_shared/competition-summary.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  function json(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { ...cors, "Content-Type": "application/json" },
    });
  }

  try {
    // Authenticate caller
    const authHeader = req.headers.get("Authorization");
    const supa = createClient(SUPABASE_URL!, SUPABASE_SERVICE_KEY!);
    const token = authHeader!.replace("Bearer ", "");
    const {
      data: { user },
      error: authErr,
    } = await supa.auth.getUser(token);

    if (authErr || !user) {
      return json({ error: "Unauthorized" }, 401);
    }

    // Verify admin role
    const { data: profile } = await supa
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .single();

    if (!profile || profile.role !== "admin") {
      return json({ error: "Forbidden" }, 403);
    }

    // Dispatch by action
    const { action, ...params } = await req.json();

    switch (action) {
      case "get_overview": {
        const { data: stats } = await supa.rpc("admin_usage_stats");
        const { data: trend } = await supa.rpc("admin_daily_trend", {
          days_back: 30,
        });
        const { data: topUsers } = await supa.rpc("admin_top_users", {
          limit_count: 10,
        });

        const { count: journalCount } = await supa
          .from("chunks")
          .select("id", { count: "exact", head: true })
          .eq("category", "journal");
        const { count: scienceCount } = await supa
          .from("chunks")
          .select("id", { count: "exact", head: true })
          .eq("category", "science");

        return json({
          stats,
          trend,
          topUsers,
          chunks: { journal: journalCount, science: scienceCount },
        });
      }

      // One member's performance grids, worked out here (build 20): their
      // logged program metcons, and their official results by cohort
      // percentile. The admin page shows the answer; it works nothing out.
      case "get_performance_grids": {
        const targetId = typeof params.user_id === "string" ? params.user_id : "";
        if (!targetId) return json({ error: "user_id required" }, 400);
        const training = gridAnswer(trainingGridSource(await pullScoredMetconBlocks(supa, targetId)));
        const profileRow = await pullProfileRow(supa, targetId);
        let competition: ReturnType<typeof gridAnswer> | null = null;
        // "unlinked", "ready", or "error" when the competition service did not answer.
        let competition_state = "unlinked";
        if (profileRow?.competition_athlete_id) {
          try {
            const bundle = await pullLinkedCompetition(profileRow.competition_athlete_id);
            competition = gridAnswer(cohortGridSource(bundle?.all_results ?? []));
            competition_state = "ready";
          } catch (_e) {
            competition_state = "error";
          }
        }
        return json({ training, competition, competition_state });
      }

      case "get_users": {
        const { data: users } = await supa.rpc("admin_user_list");
        return json({ users });
      }

      case "update_user": {
        const { user_id, field, value } = params;
        if (!user_id || !field) {
          return json({ error: "Missing user_id or field" }, 400);
        }
        // Only the role can be changed here. The old grants (AI suite, Engine,
        // Engine months) were switched off in the app and are removed
        // (2026-12-11): the AI suite one wrote features nothing checks.
        if (field !== "role") {
          return json({ error: "Invalid field" }, 400);
        }

        if (field === "role") {
          if (!["user", "admin"].includes(value)) {
            return json({ error: "Invalid role" }, 400);
          }
          if (user_id === user.id && value !== "admin") {
            return json({ error: "Cannot remove your own admin role" }, 400);
          }
          const { error: updateErr } = await supa
            .from("profiles")
            .update({ role: value })
            .eq("id", user_id);
          if (updateErr) return json({ error: updateErr.message }, 500);
        }

        return json({ ok: true });
      }

      case "get_knowledge_base": {
        const { count: journalCount } = await supa
          .from("chunks")
          .select("id", { count: "exact", head: true })
          .eq("category", "journal");
        const { count: scienceCount } = await supa
          .from("chunks")
          .select("id", { count: "exact", head: true })
          .eq("category", "science");

        const { data: sources } = await supa
          .from("chunks")
          .select("title, category");

        // Aggregate by title in JS
        const sourceMap: Record<
          string,
          { title: string; category: string; chunks: number }
        > = {};
        for (const s of sources || []) {
          const key = s.title;
          if (!sourceMap[key])
            sourceMap[key] = { title: s.title, category: s.category, chunks: 0 };
          sourceMap[key].chunks++;
        }
        const sourceList = Object.values(sourceMap).sort(
          (a, b) => b.chunks - a.chunks
        );

        return json({
          journal_chunks: journalCount,
          science_chunks: scienceCount,
          sources: sourceList,
        });
      }

      case "get_gyms": {
        const { data: gyms } = await supa
          .from("gyms")
          .select("id, name, max_seats, created_at, owner_id")
          .order("created_at", { ascending: false });

        const enriched = await Promise.all(
          (gyms || []).map(async (g: any) => {
            const { data: ownerProfile } = await supa
              .from("profiles")
              .select("full_name, email")
              .eq("id", g.owner_id)
              .single();
            const { count } = await supa
              .from("gym_members")
              .select("id", { count: "exact", head: true })
              .eq("gym_id", g.id)
              .in("status", ["active", "invited"]);
            return {
              ...g,
              owner_name: ownerProfile?.full_name || ownerProfile?.email || "Unknown",
              owner_email: ownerProfile?.email || "",
              member_count: count || 0,
            };
          })
        );

        return json({ gyms: enriched });
      }

      case "get_gym_members": {
        const { gym_id } = params;
        if (!gym_id) return json({ error: "Missing gym_id" }, 400);

        const { data: members } = await supa
          .from("gym_members")
          .select("id, invited_email, user_id, status, created_at")
          .eq("gym_id", gym_id)
          .order("created_at");

        const enriched = await Promise.all(
          (members || []).map(async (m: any) => {
            if (m.user_id) {
              const { data: p } = await supa
                .from("profiles")
                .select("full_name")
                .eq("id", m.user_id)
                .single();
              return { ...m, full_name: p?.full_name || m.invited_email };
            }
            return { ...m, full_name: m.invited_email };
          })
        );

        return json({ members: enriched });
      }

      default:
        return json({ error: "Unknown action" }, 400);
    }
  } catch (e) {
    return new Response(JSON.stringify({ error: (e as Error).message }), {
      status: 500,
      headers: { ...cors, "Content-Type": "application/json" },
    });
  }
});
