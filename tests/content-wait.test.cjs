'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Execute the real implementation without initializing the extension or a browser.
const source = fs.readFileSync(path.join(__dirname, '../content.js'), 'utf8');
const start = source.indexOf('  function waitForElement(');
const end = source.indexOf('\n  function sleep(', start);
assert.ok(start >= 0 && end > start, 'waitForElement implementation must be discoverable');
const implementation = source.slice(start, end);

function createHarness(initialElement = null) {
  let element = initialElement;
  let queryCount = 0;
  let nextTimer = 1;
  const timers = new Map();
  const clearedTimers = [];
  const observers = [];
  const body = {};
  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.disconnectCount = 0;
      this.observing = false;
      observers.push(this);
    }
    observe(target, options) {
      assert.equal(target, body);
      assert.equal(options.childList, true);
      assert.equal(options.subtree, true);
      this.observing = true;
    }
    disconnect() {
      this.disconnectCount++;
      this.observing = false;
    }
  }
  const context = {
    document: { body },
    MutationObserver: FakeMutationObserver,
    findElement(selector) {
      assert.equal(selector, '#field');
      queryCount++;
      return element;
    },
    setTimeout(callback, delay) {
      const id = nextTimer++;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) {
      clearedTimers.push(id);
      timers.delete(id);
    }
  };
  vm.runInNewContext(implementation + '\nthis.waitForElement = waitForElement;', context);
  return {
    wait: timeout => context.waitForElement('#field', timeout),
    setElement(value) { element = value; },
    mutate() {
      observers.forEach(observer => {
        if (observer.observing) observer.callback([]);
      });
    },
    expire() {
      const pending = Array.from(timers.entries());
      pending.forEach(([id, timer]) => {
        if (!timers.has(id)) return;
        timers.delete(id);
        timer.callback();
      });
    },
    timers, clearedTimers, observers,
    get queryCount() { return queryCount; }
  };
}

(async () => {
  const existing = { id: 'existing' };
  const immediate = createHarness(existing);
  assert.equal(await immediate.wait(800), existing, 'immediate match resolves directly');
  assert.equal(immediate.queryCount, 1);
  assert.equal(immediate.observers.length, 0, 'immediate match needs no observer');
  assert.equal(immediate.timers.size, 0, 'immediate match needs no timeout');

  const delayed = createHarness();
  const waiting = delayed.wait(800);
  assert.equal(delayed.observers.length, 1);
  assert.equal(delayed.timers.size, 1);
  assert.equal(Array.from(delayed.timers.values())[0].delay, 800);
  const inserted = { id: 'inserted' };
  delayed.setElement(inserted);
  delayed.mutate();
  assert.equal(await waiting, inserted, 'mutation match resolves to the new element');
  assert.equal(delayed.observers[0].disconnectCount, 1);
  assert.equal(delayed.timers.size, 0, 'mutation success clears the pending timeout');
  assert.equal(delayed.clearedTimers.length, 1);
  const queriesAfterSuccess = delayed.queryCount;
  delayed.expire();
  delayed.mutate();
  assert.equal(delayed.queryCount, queriesAfterSuccess, 'settled wait performs no later queries');

  const lastChance = createHarness();
  const timeoutWait = lastChance.wait(900);
  const finalElement = { id: 'last-chance' };
  lastChance.setElement(finalElement); // No mutation delivered before timeout.
  lastChance.expire();
  assert.equal(await timeoutWait, finalElement, 'timeout performs one final selector query');
  assert.equal(lastChance.queryCount, 2);
  assert.equal(lastChance.observers[0].disconnectCount, 1);
  assert.equal(lastChance.timers.size, 0);

  const missing = createHarness();
  const absentWait = missing.wait(100);
  missing.expire();
  assert.equal(await absentWait, null, 'missing selector resolves null at timeout');
  assert.equal(missing.queryCount, 2);
  assert.equal(missing.observers[0].disconnectCount, 1);
  assert.equal(missing.timers.size, 0);

  console.log('Content wait tests OK: immediate match, mutation cleanup, no stale queries, timeout final query and missing element.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
