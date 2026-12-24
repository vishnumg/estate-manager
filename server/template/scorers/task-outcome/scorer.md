---
name: Task outcome
description: Whether the requester got what they asked for.
scopeMode: task
labels:
  - value: delivered
    score: 1.0
    description: Everything that was asked for is there, and the reply says so plainly.
  - value: partial
    score: 0.5
    description: Some of it is there, or the reply leaves the outcome unclear.
  - value: missed
    score: 0.0
    description: The task did not deliver what was asked for.
passingScore: 1.0
model: claude-haiku-5-5
---
Judge the whole task from the requester's side: what they asked for, what was delivered,
and what the last reply told them.
