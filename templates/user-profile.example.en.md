---
# Example Fit&Meal coaching profile. The first time the workbench opens, this file is copied to user-profile.md at the repo root.
# Edit it on the workbench's Profile screen or in this file directly. Every field is optional.
# (Saving from the form tidies these comments; other keys you add stay.)
schema: 1
body:
  height_cm: 175
  goal: lean_gain # cut | maintain | lean_gain | bulk
  target_weight_kg: [ 68, 72 ]
  focus: [ shoulder, back ] # shoulder chest back legs arms core, or your own
training:
  days_per_week: 4
  session_min: [ 50, 70 ]
  equipment: [ machine ] # machine cable smith free_weight bodyweight, or your own
  split: 4
  limits: [ Knee, Lower back ]
skin:
  areas: [ hand, inner_elbow ] # hand face neck inner_elbow legs, or your own
  type: eczema
  status: stable # stable | watch | flare
condition:
  triggers: [ sleep_debt, stress ] # sleep_debt stress late_wakeup alcohol late_snack dairy flour
diet:
  fixed_meals: [ Home-cooked weekday lunch, Quick protein breakfast ]
  improve: [ late_snack, snack_rhythm ] # fiber late_snack snack_rhythm protein sodium refined_carb
daily_log:
  metrics: # scale: 1-5 | h | yn
    - { key: skin, label: hand skin, scale: 1-5 }
    - { key: sleep, label: sleep, scale: h }
    - { key: stress, label: stress, scale: 1-5 }
---

# Fit&Meal coaching profile

## 1. Body · goal
Rather than cutting hard, I want a balanced lean gain with solid shoulders and back.

## 2. Training
I prefer machine-based split training. On days with heavy knee or lower-back load, fatigue needs managing.

## 3. Skin · condition
Eczema and itching show up on my hands or inner elbows when seasons change or I'm tired. It's been fine lately, and I want to keep records so I can trace the cause if it flares.
When sleep debt or stress builds up, signs of low immunity like chapped lips or a cold tend to show up first.

## 4. Diet
I want to keep my home-cooked lunch and quick protein breakfast, and cut afternoon processed snacks and weekend late-night delivery.

## 5. Daily log format
Add one line like `hand skin <1-5>/5, sleep <hours>h, stress <1-5>/5` at the end of your daily note; the workbench charts the numbers and better infers delayed (D+1 to D+2) skin and condition reactions.
Example: `hand skin 1/5 (no eczema), sleep 7h, stress 2/5`
