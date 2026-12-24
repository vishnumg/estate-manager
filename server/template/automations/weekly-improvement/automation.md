---
displayName: Weekly improvement round
# Off until its owner turns it on, because a round costs money.
enabled: false
stage: improve
triggers:
  - provider: schedule
    event: cron_fired
    schedule:
      name: weekly
      cron: "30 4 * * 1"
---
Run this week's improvement round on this factory.
