import json, random, sys
out = sys.argv[1]; judge = sys.argv[2]
W = {
"fran": {"kind":"for time couplet, named", "v":{
 "shorthand": "21-15-9\nThrusters 95/65\nPull-ups\nFor time",
 "coach_post": "Today's a classic: \"Fran\".\n\nFor time:\n21 thrusters, 21 pull-ups\n15 thrusters, 15 pull-ups\n9 thrusters, 9 pull-ups\n\nRx barbell is 95 lb for the guys, 65 lb for the ladies. Kipping is fine on the pull-ups.\n\nScaling: drop the bar to 65/45 or lighter so the set of 21 can be done in two or three sets at most. Jumping pull-ups or ring rows if you don't have pull-ups yet. This one should be fast and it should hurt. Don't pace it, send it.",
 "kg_abbrev": "FT 21-15-9:\nBB thruster @ 43 kg\npullup (kip ok)",
 "name_only": "Fran"}},
"cindy": {"kind":"AMRAP bodyweight triplet, named", "v":{
 "shorthand": "AMRAP 20\n5 pull-ups\n10 push-ups\n15 squats",
 "coach_post": "Benchmark day! We're doing \"Cindy\".\n\nAs many rounds as possible in 20 minutes of:\n5 pull-ups\n10 push-ups\n15 air squats\n\nNo equipment beyond a pull-up bar. Chest to the floor on every push-up and hips below the knee on every squat or the rep doesn't count.\n\nScaling: banded or jumping pull-ups, push-ups from the knees or with hands on a box. Newer athletes can cut it to 12 minutes. Find a pace you can hold from the first minute. If you sprint the first five rounds you will pay for it.",
 "kg_abbrev": "20 min AMRAP, BW only:\n5 pullup\n10 pushup\n15 air sq",
 "name_only": "Cindy"}},
"amrap_triplet": {"kind":"AMRAP with barbell", "v":{
 "shorthand": "AMRAP 12:\n8 power cleans 135/95\n10 T2B\n12 box jumps 24/20\"",
 "coach_post": "Tuesday conditioning.\n\n12-minute AMRAP:\n8 power cleans\n10 toes-to-bar\n12 box jumps\n\nRx is 135 lb for men and 95 lb for women on the bar, with a 24-inch box for men and a 20-inch box for women.\n\nNotes: the bar should be a weight you could cycle for 8 when fresh, but singles are fine today. Step down from the box to save your Achilles. Scaled: 95/65 on the bar, hanging knee raises in place of toes-to-bar, step-ups if jumping is a problem.",
 "kg_abbrev": "12' AMRAP\n8 PC @ 61 kg\n10 TTB\n12 BJ (60 cm)",
 "odd_layout": "Box jumps x12 (24 inch box), toes to bar x10, power clean x8 at 135 lb. That is one round, done in this order: cleans first, then toes to bar, then the jumps. Keep going round after round with twelve minutes on the clock and count total rounds plus reps."}},
"rft_run_dl_hspu": {"kind":"rounds for time with cap", "v":{
 "shorthand": "4 RFT (20 min cap)\n400m run\n12 DL 225/155\n9 HSPU",
 "coach_post": "Here's Thursday's workout, team.\n\n4 rounds for time:\nRun 400 meters\n12 deadlifts\n9 handstand push-ups\n\nTime cap: 20 minutes.\n\nRx deadlift is 225 lb for men, 155 lb for women. Handstand push-ups are kipping, head to the floor, against the wall.\n\nScaling: pick a deadlift you could do for 15 unbroken when fresh. For the handstand push-ups use one ab-mat under the head, or pike push-ups off a box, or dumbbell presses. If the weather is bad we'll row 500 m in place of the run. Break the deadlifts early, the last two rounds get heavy.",
 "kg_abbrev": "4 rds FT, TC 20:00\nrun 400 m\nDL x12 @ 102 kg\nHSPU x9",
 "odd_layout": "run 400 / 12 deadlift (225#) / 9 handstand pushups >>> x4 total, on the clock, stop at 20:00 if you're not done"}},
"intervals": {"kind":"intervals with rest", "v":{
 "shorthand": "4 x 3:00 on / 2:00 off\n15 cal row\n12 DB snatch 50/35\nmax burpees over DB in time left\nScore = total burpees",
 "coach_post": "Interval day. Four rounds, and each round is 3 minutes of work followed by 2 minutes of rest.\n\nIn each 3-minute window:\n15 calorie row\n12 alternating dumbbell snatches\nthen as many burpees over the dumbbell as you can until the 3 minutes are up\n\nRest 2 minutes, then start again from the row. Your score is your total burpees across all four rounds.\n\nRx dumbbell is 50 lb for men and 35 lb for women.\n\nScaling: 12 calories on the rower and a lighter dumbbell (35/20) so you always get at least a minute of burpees. Step over the dumbbell if you need to. The rest is real rest: walk, breathe, be ready to go again.",
 "kg_abbrev": "4 rds: 3 min ON / 2 min OFF\nea rd: 15 cal row + 12 alt DB sn @ 22.5 kg + max burpee over DB to end of the 3 min\nscore: total burpees",
 "odd_layout": "Score is total burpees over the dumbbell. You get four 3-minute work windows with 2 minutes of rest after each one. Every window starts with a 15 calorie row, then 12 dumbbell snatches with a 50 lb dumbbell, and whatever time is left in the window is burpees over the dumbbell."}},
"emom": {"kind":"EMOM, four stations", "v":{
 "shorthand": "EMOM 16\n1) 15 wall balls 20/14\n2) 12 cal bike\n3) 10 C2B\n4) 8 burpee box jump-overs 24/20",
 "coach_post": "Friday EMOM. Every minute on the minute for 16 minutes, rotating through four stations, so you'll see each station four times:\n\nMinute 1: 15 wall balls\nMinute 2: 12 calories on the bike\nMinute 3: 10 chest-to-bar pull-ups\nMinute 4: 8 burpee box jump-overs\n\nRx: 20 lb ball to a 10 ft target for men, 14 lb ball to 9 ft for women. Box is 24 inches for men and 20 for women.\n\nWhatever is left of each minute is your rest. Scaling: pick numbers that leave you at least 15 seconds of rest every minute. Chin-over-bar pull-ups or ring rows for the chest-to-bar, burpee step-overs for the jump-overs, 9 calories on the bike.",
 "kg_abbrev": "E1MOM x 16 (4 rds of 4 stations)\nmin 1: 15 WB 9 kg to 3 m\nmin 2: 12 cal bike\nmin 3: 10 C2B\nmin 4: 8 BBJO 60 cm",
 "odd_layout": "16 minutes total. Every minute you start a new station and rest for whatever remains of that minute. The stations go in a loop of four: wall balls (15 reps, 20 lb ball, 10 ft target), then the bike for 12 calories, then 10 chest-to-bar pull-ups, then 8 burpee box jump-overs on a 24 inch box. Four loops and you're done."}},
"chipper": {"kind":"chipper for time", "v":{
 "shorthand": "For time (25 min cap):\n100 DU\n50 wall balls 20/14\n40 cal row\n30 T2B\n20 power snatch 95/65\n10 bar MU",
 "coach_post": "Saturday chipper! One time through, for time:\n\n100 double-unders\n50 wall balls\n40 calorie row\n30 toes-to-bar\n20 power snatches\n10 bar muscle-ups\n\n25-minute time cap.\n\nRx: wall ball is 20 lb to 10 ft for men and 14 lb to 9 ft for women. Snatch barbell is 95 lb for men, 65 lb for women.\n\nScaling: 200 single-unders or 2 minutes of double-under practice, hanging knee raises, and for the muscle-ups either 10 burpee pull-ups or 20 chest-to-bar. Lighter barbell (65/45) if 95 isn't something you can snatch in quick singles. Don't burn your grip on the toes-to-bar, you need it at the end.",
 "kg_abbrev": "FT, TC 25:00\n100 DU\n50 WB (9 kg / 3 m)\n40 cal row\n30 TTB\n20 P.snatch @ 43 kg\n10 BMU",
 "odd_layout": "25:00 cap, for time, straight through, no rounds. Counts go down by ten each station starting from fifty at the second one: double-unders (100 of these first), wall ball shots 50 with a 20 lb ball to 10 ft, rower 40 calories, toes-to-bar 30, power snatch 20 at 95 lb, bar muscle-up 10."}},
"ladder": {"kind":"ascending ladder on a clock", "v":{
 "shorthand": "10 min ladder\n2-4-6-8-... (add 2 each round)\nclean & jerk 155/105\nbar-facing burpees\nAs far as possible",
 "coach_post": "Ladder day. You have 10 minutes to get as far as you can:\n\n2 clean and jerks, 2 bar-facing burpees\n4 clean and jerks, 4 bar-facing burpees\n6 clean and jerks, 6 bar-facing burpees\n...and so on, adding 2 reps to each movement every round until the clock runs out.\n\nRx barbell is 155 lb for men and 105 lb for women. Score is total reps.\n\nScaling: choose a clean and jerk you could do 10 quick singles with when fresh, something like 115/80. Power or squat clean, push or split jerk, your choice. Step back and step up on the burpees if you need to. The early rounds feel easy. They are lying to you.",
 "kg_abbrev": "10' clock, ascending ladder +2/rd (2,4,6,8...)\nC&J @ 70 kg\nBFB\nscore total reps",
 "odd_layout": "Ten minutes. Clean and jerk at 155 lb paired with burpees facing the bar. First round is two of each. Every round after that is two more of each than the round before (so four, then six, then eight and upward). Get as many reps as you can before time is up."}},
"partner": {"kind":"partner chipper, one works at a time", "v":{
 "shorthand": "Teams of 2, for time, one works at a time, split any way\n100 cal row\n80 KB swings 53/35\n60 box jump-overs 24/20\n40 push jerks 135/95",
 "coach_post": "Partner Saturday! Grab a buddy.\n\nIn teams of two, for time:\n100 calorie row\n80 kettlebell swings\n60 box jump-overs\n40 push jerks\n\nOne partner works while the other rests. Split the reps however you like, but finish each movement before the team moves to the next one.\n\nRx: kettlebell is 53 lb for men and 35 lb for women, box is 24 inches for men and 20 inches for women, barbell is 135 lb for men and 95 lb for women.\n\nScaling: lighter kettlebell and barbell as needed (push press is fine), step-overs on the box. Short sets and fast switches win this one. If one of you is the better rower, let them take a bit more of the row.",
 "kg_abbrev": "Pairs, FT, 1 working / 1 resting, split as you like:\n100 cal row\n80 KBS @ 24 kg\n60 BJO 60 cm\n40 PJ @ 61 kg",
 "odd_layout": "You and one partner share all of this work, only one of you moving at any moment, dividing reps between you however you want, done for time: push jerks are last (40 reps, 135 lb), box jump-overs are third (60 reps, 24 inch box), kettlebell swings second (80 reps, 53 lb), and you open with 100 calories on the rower."}},
"rest_heavy": {"kind":"rounds with built-in rest, heavy barbell", "v":{
 "shorthand": "5 rounds for time, rest 1:00 after each round\n20 GHD sit-ups\n10 ring dips\n5 squat cleans 205/145",
 "coach_post": "Midweek grinder.\n\n5 rounds for time:\n20 GHD sit-ups\n10 ring dips\n5 squat cleans\nRest exactly 1 minute after each round.\n\nRx barbell is 205 lb for men and 145 lb for women. Your time includes the rest.\n\nScaling: the cleans should be heavy singles but never a miss, so think 70 to 75 percent of your best clean. Ab-mat sit-ups if you haven't done GHDs recently (seriously, don't be a hero), and box dips or banded ring dips. Use the minute of rest. Chalk up, breathe, get your head right for the next bar.",
 "kg_abbrev": "5 rds FT w/ 1:00 rest after ea rd (rest counts in time)\n20 GHD SU\n10 ring dip\n5 sq clean @ 93 kg",
 "odd_layout": "For time, rest included in the time. Squat clean 205 lb x5 comes last in each round; before it, ring dips x10; before those, GHD sit-ups x20. After the cleans you rest one minute, then start the next round. Five rounds in total."}},
}
json.dump(W, open(f"{out}/workouts.json","w"), indent=1)
rng = random.Random(20261221)
alpha = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
used=set(); key={}
def code():
    while True:
        c="".join(rng.choice(alpha) for _ in range(5))
        if c not in used: used.add(c); return c
names=list(W)
for d in (1,2,3):
    perms={w: rng.sample(list(W[w]["v"]),4) for w in names}
    for b in range(4):
        items=[]
        for w in names:
            v=perms[w][b]; c=code()
            key[c]={"workout":w,"version":v,"draft":d,"batch":b+1}
            items.append({"code":c,"workout_text":W[w]["v"][v]})
        rng.shuffle(items)
        json.dump(items, open(f"{judge}/in_d{d}_b{b+1}.json","w"), indent=1)
json.dump(key, open(f"{out}/key.json","w"), indent=1)
print(len(key), "items")
