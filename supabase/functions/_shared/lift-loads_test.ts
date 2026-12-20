// THEIR LOADS: the server works out every percentage of a lift on file.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { barbellLoad, liftLoadsText } from "./lift-loads.ts";

Deno.test("each lift on file gets 50% to 95%, rounded to the nearest 5 lb", () => {
  assertEquals(
    liftLoadsText({ lifts: { back_squat: 315, press: 0, snatch: null, clean: "200" }, units: "lbs" }),
    "back squat (1RM on file 315 lbs): 50% 160, 55% 175, 60% 190, 65% 205, 70% 220, 75% 235, 80% 250, 85% 270, 90% 285, 95% 300",
  );
});

Deno.test("kilograms round to the nearest 2.5", () => {
  assertEquals(barbellLoad(140 * 0.75, "kg"), 105);
  assertEquals(barbellLoad(101.3, "kg"), 102.5);
  assertEquals(liftLoadsText({ lifts: { deadlift: 180 }, units: "kg" }).startsWith("deadlift (1RM on file 180 kg): 50% 90, 55% 100, "), true);
});

Deno.test("no lift on file gives no section at all", () => {
  assertEquals([liftLoadsText(null), liftLoadsText({ lifts: {}, units: "lbs" }), liftLoadsText({ lifts: null })], ["", "", ""]);
});
