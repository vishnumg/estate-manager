Run one improvement round on this factory. Its files are in `{{folder}}` of its repository.

1. **Collect.** Read the last 30 days of tasks and the earlier rounds. Look for the
   owner's corrections, parts of requests that were left out, findings that repeat,
   failed work, and slow or costly stages.
2. **Decide whether to act.** You need a pattern seen in two tasks, or one plain
   correction from the owner. With neither, end the round and say so.
3. **Change.** Try one idea on a new branch, and write down what should get better before
   you measure it. The files must stay valid Open Factory Spec.
4. **Compare.** Run `factory-compare COMMIT`.
5. **Hand it to review.** Open a pull request with exactly the files that were compared,
   labelled `improvement-round`.

If `/factory/history` or `factory-compare` does not exist, or there is no comparison, end
the round and say why. Never replace a comparison with your own judgment.
