'use strict';
const { parentPort, workerData } = require('node:worker_threads');

try {
  const wrapper = require('solc/wrapper');
  const solc = wrapper(require(workerData.soljson));
  parentPort.postMessage({ output: solc.compile(workerData.input) });
} catch (e) {
  parentPort.postMessage({ error: e && e.message ? e.message : String(e) });
}
