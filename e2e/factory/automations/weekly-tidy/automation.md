---
displayName: Weekly tidy-up
enabled: true
stage: tidy
triggers:
  - provider: schedule
    event: cron_fired
    schedule:
      name: monday
      cron: "30 4 * * 1"
---
Tidy up.
