-- The 21 "Day Type: …" search articles are a second copy of
-- engine_day_types.coaching_intent (checked 2026-12-14: all 21 match the
-- table word for word; the table has one more, Rocket Races B). From this
-- release every chat is given the table's text directly (engine-tracks.ts),
-- and the chat's search no longer reads the 'engine' category. Nothing else
-- reads these rows.
--
-- RUN THIS AFTER the chat function is deployed. Before that, the live chat
-- still finds day-type descriptions only through these rows.
DELETE FROM chunks
WHERE category = 'engine';
