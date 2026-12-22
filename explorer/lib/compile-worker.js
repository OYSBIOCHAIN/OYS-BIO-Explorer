'use strict';
// Compiles one input in a process of its own (21 December 2026; a thread before): what the compiler takes in memory is
// counted and ended here, not together with the explorer. It gets no environment, so no setting of the server either.
const fs = require('node:fs');

// when memory runs out the kernel ends this process first, never the explorer
try { fs.writeFileSync('/proc/self/oom_score_adj', '1000'); } catch { /* not Linux */ }

const MAX_ANSWER = 16 * 1024 * 1024;

process.once('message', ({ soljson, input }) => {
  let answer;
  try {
    const wrapper = require('solc/wrapper');
    const output = wrapper(require(soljson)).compile(input);
    // a bounded answer: the explorer parses it on its main thread (internal review of 22 December 2026, EB9)
    answer = output.length > MAX_ANSWER ? { error: `the compiler's answer is larger than ${MAX_ANSWER / 1048576} MB` } : { output };
  } catch (e) {
    answer = { error: e && e.message ? e.message : String(e) };
  }
  process.send(answer, () => process.exit(0));
});
process.once('disconnect', () => process.exit(0));
