---
# Fit&Meal 개인 코칭 프로필 예시입니다. 워크벤치를 처음 열면 이 파일이 루트의 user-profile.md로 복사됩니다.
# 워크벤치 '프로필' 화면에서 편집하거나 이 파일을 직접 고쳐도 됩니다. 모든 항목은 선택 입력입니다.
# (폼으로 저장하면 이 주석은 정리되고, 직접 추가한 다른 키는 그대로 남습니다.)
schema: 1
body:
  height_cm: 175
  goal: lean_gain # cut | maintain | lean_gain | bulk
  target_weight_kg: [ 68, 72 ]
  focus: [ shoulder, back ] # shoulder chest back legs arms core, 또는 직접 입력
training:
  days_per_week: 4
  session_min: [ 50, 70 ]
  equipment: [ machine ] # machine cable smith free_weight bodyweight, 또는 직접 입력
  split: 4
  limits: [ 무릎, 허리 ]
skin:
  areas: [ hand, inner_elbow ] # hand face neck inner_elbow legs, 또는 직접 입력
  type: 습진
  status: stable # stable | watch | flare
condition:
  triggers: [ sleep_debt, stress ] # sleep_debt stress late_wakeup alcohol late_snack dairy flour
diet:
  fixed_meals: [ 평일 점심 집밥, 아침 간편 단백질 ]
  improve: [ late_snack, snack_rhythm ] # fiber late_snack snack_rhythm protein sodium refined_carb
daily_log:
  metrics: # scale: 1-5 | h | yn
    - { key: skin, label: 손피부, scale: 1-5 }
    - { key: sleep, label: 수면, scale: h }
    - { key: stress, label: 스트레스, scale: 1-5 }
---

# Fit&Meal 개인 코칭 프로필

## 1. 신체 · 목표
체지방을 과하게 빼기보다, 어깨·등 프레임이 탄탄해 보이는 균형 잡힌 린매스업 체형을 원합니다.

## 2. 운동 환경
머신 위주 분할 훈련을 선호합니다. 무릎·허리 부하가 큰 날은 피로도 관리가 필요합니다.

## 3. 피부 · 컨디션
환절기나 피곤할 때 손 또는 팔접힘 부위에 습진·가려움이 생깁니다. 최근 양호하며, 재발 시 원인을 추적할 수 있게 기록을 유지하고 싶습니다.
수면 부족이나 스트레스가 쌓이면 입술 부르틈·감기 같은 면역 저하 신호가 먼저 나타나는 편입니다.

## 4. 식단
점심 일반식(집밥)과 아침 간편 단백질 루틴은 유지하고, 오후 가공 간식과 주말 야식·배달 빈도를 줄이고 싶습니다.

## 5. 일일 기록 형식
일일피드백 마지막에 `손피부 <1-5>/5, 수면 <시간>h, 스트레스 <1-5>/5` 한 줄을 덧붙이면 워크벤치가 수치 추세를 그리고, 피부·컨디션의 D+1~D+2 지연 반응 추론도 정확해집니다.
예: `손피부 1/5 (손 습진 없음), 수면 7h, 스트레스 2/5`
