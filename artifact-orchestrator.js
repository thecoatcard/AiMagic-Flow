'use strict';

const crypto = require('node:crypto');

const ALLOWED_KINDS = new Set(['synthesis', 'assemble']);
const PAUSE_CODES = new Set(['quota', 'auth', 'timeout', 'unknown_delivery']);
const SPLIT_CODES = new Set(['truncated', 'oversized', 'schema_invalid']);
const REPAIR_CODES = new Set(['missing_topic', 'word_floor']);
const LEGACY_MERGE_FIELDS = ['paragraphs', 'bullets', 'tables', 'diagrams'];

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function orchestratorError(code, message, extra = {}) {
  const err = new Error(message);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function cloneValue(value) {
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

function normHeading(heading) {
  return String(heading || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function validateTaskField(value, fieldName, taskId) {
  if (value === undefined || value === null) return;
  const t = typeof value;
  if (t === 'function' || t === 'symbol' || t === 'bigint') {
    throw orchestratorError('PLAN_INVALID', `Task "${taskId}" has invalid ${fieldName} field.`);
  }
}

function validatePlanGraph(plan, { maxTasks = 24, maxDepth = 2 } = {}) {
  if (!isPlainObject(plan) || !Array.isArray(plan.tasks) || plan.tasks.length === 0) {
    throw orchestratorError('PLAN_INVALID', 'Plan must be a plain object with a non-empty tasks array.');
  }
  if (!Number.isInteger(maxTasks) || maxTasks < 1) {
    throw orchestratorError('PLAN_INVALID', 'maxTasks must be a positive integer.');
  }
  if (!Number.isInteger(maxDepth) || maxDepth < 0) {
    throw orchestratorError('PLAN_INVALID', 'maxDepth must be a non-negative integer.');
  }
  if (plan.tasks.length > maxTasks) {
    throw orchestratorError('PLAN_INVALID', `Plan has ${plan.tasks.length} tasks, exceeding maxTasks (${maxTasks}).`);
  }

  const taskMap = new Map();
  const indexMap = new Map();

  for (let i = 0; i < plan.tasks.length; i++) {
    const task = plan.tasks[i];
    if (!isPlainObject(task)) {
      throw orchestratorError('PLAN_INVALID', `Task at index ${i} must be a plain object.`);
    }
    if (typeof task.id !== 'string' || !task.id.trim() || task.id.length > 128) {
      throw orchestratorError('PLAN_INVALID', `Task at index ${i} must have a valid non-empty string id.`);
    }
    if (taskMap.has(task.id)) {
      throw orchestratorError('PLAN_INVALID', `Duplicate task id "${task.id}".`);
    }
    if (typeof task.kind !== 'string' || !ALLOWED_KINDS.has(task.kind)) {
      throw orchestratorError('PLAN_INVALID', `Task "${task.id}" has disallowed kind "${String(task.kind)}".`);
    }
    const deps = task.dependsOn === undefined ? [] : task.dependsOn;
    if (!Array.isArray(deps) || deps.some(d => typeof d !== 'string' || !d.trim())) {
      throw orchestratorError('PLAN_INVALID', `Task "${task.id}" has invalid dependsOn list.`);
    }
    for (const field of ['scope', 'acceptance', 'immutableConstraints', 'provenance']) {
      validateTaskField(task[field], field, task.id);
    }
    taskMap.set(task.id, { ...task, dependsOn: [...deps] });
    indexMap.set(task.id, i);
  }

  const inDegree = new Map();
  const dependents = new Map();
  for (const [id] of taskMap) {
    inDegree.set(id, 0);
    dependents.set(id, []);
  }

  for (const [id, task] of taskMap) {
    const seenDeps = new Set();
    for (const dep of task.dependsOn) {
      if (dep === id) {
        throw orchestratorError('PLAN_INVALID', `Task "${id}" cannot depend on itself.`);
      }
      if (!taskMap.has(dep)) {
        throw orchestratorError('PLAN_INVALID', `Task "${id}" depends on missing task "${dep}".`);
      }
      if (seenDeps.has(dep)) continue;
      seenDeps.add(dep);
      inDegree.set(id, inDegree.get(id) + 1);
      dependents.get(dep).push(id);
    }
  }

  const queue = [];
  const depthMap = new Map();
  for (const [id] of taskMap) {
    if (inDegree.get(id) === 0) {
      queue.push(id);
      depthMap.set(id, 0);
    }
  }
  queue.sort((a, b) => indexMap.get(a) - indexMap.get(b));

  const order = [];
  const levels = [];
  while (queue.length > 0) {
    const id = queue.shift();
    const d = depthMap.get(id);
    if (d > maxDepth) {
      throw orchestratorError('PLAN_INVALID', `Task "${id}" depth (${d}) exceeds maxDepth (${maxDepth}).`);
    }
    order.push(id);
    if (!levels[d]) levels[d] = [];
    levels[d].push(id);

    for (const nextId of dependents.get(id)) {
      const nextDepth = Math.max(depthMap.get(nextId) ?? 0, d + 1);
      depthMap.set(nextId, nextDepth);
      const remaining = inDegree.get(nextId) - 1;
      inDegree.set(nextId, remaining);
      if (remaining === 0) {
        queue.push(nextId);
        queue.sort((a, b) => indexMap.get(a) - indexMap.get(b));
      }
    }
  }

  if (order.length !== taskMap.size) {
    throw orchestratorError('PLAN_INVALID', 'Cycle detected in plan dependency graph.');
  }

  return { ok: true, order, levels, depthMap, taskMap };
}

function createScopedCheckpointStore(
  adapter,
  { accountKey, promptHash, runId, version = 1, ttlMs = 30 * 60_000, now = Date.now, strictRead = false } = {}
) {
  if (typeof accountKey !== 'string' || !accountKey.trim()) {
    throw orchestratorError('CHECKPOINT_INVALID', 'accountKey is required.');
  }
  if (typeof promptHash !== 'string' || !promptHash.trim()) {
    throw orchestratorError('CHECKPOINT_INVALID', 'promptHash is required.');
  }
  if (typeof runId !== 'string' || !runId.trim()) {
    throw orchestratorError('CHECKPOINT_INVALID', 'runId is required.');
  }
  if (!Number.isSafeInteger(version) || version < 1) {
    throw orchestratorError('CHECKPOINT_INVALID', 'version must be a positive integer.');
  }
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1) {
    throw orchestratorError('CHECKPOINT_INVALID', 'ttlMs must be a positive integer.');
  }

  const key = crypto
    .createHash('sha256')
    .update(JSON.stringify(['artifact-orchestrator-v1', accountKey, promptHash, runId, version]))
    .digest('hex');

  const memory = new Map();
  const backing = adapter || {
    async get(k) { return memory.has(k) ? memory.get(k) : null; },
    async put(k, v) { memory.set(k, v); },
    async remove(k) { memory.delete(k); },
  };

  const getFn = backing.get.bind(backing);
  const putFn = backing.put.bind(backing);
  const removeFn = (backing.remove || backing.delete).bind(backing);

  async function read() {
    const record = await getFn(key);
    if (record == null) return null;
    if (isPlainObject(record) && Number.isSafeInteger(record.expiresAt) && record.expires===record.expiresAt && record.expiresAt<=now()) return null;
    if (
      !isPlainObject(record) ||
      record.version !== version ||
      record.accountKey !== accountKey ||
      record.promptHash !== promptHash ||
      record.runId !== runId ||
      !Number.isSafeInteger(record.expiresAt) ||
      record.expires !== record.expiresAt ||
      !isPlainObject(record.completed)
    ) {
      if (strictRead) throw orchestratorError('CHECKPOINT_INVALID','The saved artifact checkpoint could not be validated.');
      return null;
    }
    return cloneValue(record);
  }

  async function write(state) {
    if (!isPlainObject(state) || !isPlainObject(state.completed)) {
      throw orchestratorError('CHECKPOINT_INVALID', 'Checkpoint state must include a completed map.');
    }
    const ts = now();
    const envelope = {
      version,
      accountKey,
      promptHash,
      runId,
      createdAt: Number.isSafeInteger(state.createdAt) ? state.createdAt : ts,
      updatedAt: ts,
      expiresAt: ts + ttlMs,
      expires: ts + ttlMs, // flow-vault artifact-checkpoint contract
      tasks: Array.isArray(state.tasks) ? cloneValue(state.tasks) : null,
      completed: cloneValue(state.completed),
      paused: state.paused ? cloneValue(state.paused) : null,
      ...(Array.isArray(state.pauses)&&{pauses:cloneValue(state.pauses)}),
      ...(isPlainObject(state.budget)&&{budget:cloneValue(state.budget)}),
    };
    await putFn(key, envelope);
    return envelope;
  }

  async function saveTask(taskId, output, { tasks, completed, createdAt } = {}) {
    const nextCompleted = isPlainObject(completed) ? { ...completed, [taskId]: output } : { [taskId]: output };
    return write({ createdAt, tasks, completed: nextCompleted, paused: null });
  }

  async function savePaused(pausedInfo, { tasks, completed, createdAt } = {}) {
    return write({ createdAt, tasks, completed: isPlainObject(completed) ? completed : {}, paused: pausedInfo });
  }

  async function commitComplete() {
    await removeFn(key);
  }

  return { key, read, write, saveTask, savePaused, commitComplete, clear: commitComplete };
}

function appendUniqueBySig(target, items) {
  for (const item of items) {
    const sig = JSON.stringify(item);
    if (!target.some(existing => JSON.stringify(existing) === sig)) {
      target.push(cloneValue(item));
    }
  }
}

function mergeSectionOutputs(parts, { mergeRepeatedHeadings = true } = {}) {
  const sections = [];
  const byHeading = new Map();

  for (const part of Array.isArray(parts) ? parts : []) {
    if (!part) continue;
    const list = Array.isArray(part)
      ? part
      : Array.isArray(part.sections)
        ? part.sections
        : isPlainObject(part) && typeof part.heading === 'string'
          ? [part]
          : [];

    for (const sec of list) {
      if (!isPlainObject(sec)) continue;
      if (!mergeRepeatedHeadings) {
        sections.push(cloneValue(sec));
        continue;
      }
      const key = normHeading(sec.heading || '');
      const existing = key ? byHeading.get(key) : null;
      if (!existing) {
        const copy = cloneValue(sec);
        sections.push(copy);
        if (key) byHeading.set(key, copy);
        continue;
      }

      if (Array.isArray(existing.blocks) && Array.isArray(sec.blocks)) {
        appendUniqueBySig(existing.blocks, sec.blocks);
        continue;
      }

      for (const field of LEGACY_MERGE_FIELDS) {
        if (!Array.isArray(sec[field]) || sec[field].length === 0) continue;
        if (!Array.isArray(existing[field])) existing[field] = [];
        appendUniqueBySig(existing[field], sec[field]);
      }
    }
  }

  return { sections };
}

function classifyPauseError(error) {
  if (!error) return null;
  if (typeof error.code === 'string' && PAUSE_CODES.has(error.code)) return error.code;
  if (error.status === 429) return 'quota';
  if (error.status === 401 || error.status === 403) return 'auth';
  if (error.name === 'TimeoutError' || /TIMEOUT/i.test(String(error.code || ''))) return 'timeout';
  if (/OUTCOME_UNKNOWN|UNKNOWN_DELIVERY|UNRESOLVED/i.test(String(error.code || ''))) return 'unknown_delivery';
  return null;
}

function sleep(ms, signal) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(orchestratorError('CANCELLED', 'Artifact orchestration was cancelled.'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(orchestratorError('CANCELLED', 'Artifact orchestration was cancelled.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function computeP95(durations) {
  if (!durations.length) return 0;
  const sorted = [...durations].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
  return sorted[idx];
}

async function runArtifactPlan({
  plan,
  executeTask,
  validateTask,
  splitTask,
  repairTask,
  publish,
  checkpointStore,
  reconcilePaused,
  signal,
  isScopeCurrent,
  maxConcurrency = 2,
  maxTasks = 24,
  maxDepth = 2,
  assemble = mergeSectionOutputs,
  maxRetries = 2,
  maxSplits = 2,
  maxRepairs = 2,
  backoffMs = 10,
  now = Date.now,
} = {}) {
  if (typeof executeTask !== 'function') {
    throw orchestratorError('PLAN_INVALID', 'executeTask must be a function.');
  }
  if (typeof publish !== 'function') {
    throw orchestratorError('PLAN_INVALID', 'publish must be a function.');
  }

  const concurrency = Math.max(1, Math.min(2, Number.isInteger(maxConcurrency) ? maxConcurrency : 2));
  const retryCap = Number.isInteger(maxRetries) && maxRetries >= 0 ? maxRetries : 2;
  const splitCap = Number.isInteger(maxSplits) && maxSplits >= 0 ? maxSplits : 2;
  const repairCap = Number.isInteger(maxRepairs) && maxRepairs >= 0 ? maxRepairs : 2;

  const startTime = now();
  const metrics = {
    calls: 0,
    retries: 0,
    splits: 0,
    repairs: 0,
    resumedTasks: 0,
    totalMs: 0,
    p95TaskMs: 0,
    taskDurationsMs: [],
  };

  const finalizeMetrics = () => ({
    ...metrics,
    taskDurationsMs: [...metrics.taskDurationsMs],
    totalMs: Math.max(0, now() - startTime),
    p95TaskMs: computeP95(metrics.taskDurationsMs),
  });

  const assertActive = () => {
    if (signal?.aborted) {
      // Never clear durable checkpoints on cancellation; validated tasks stay
      // available for explicit Resume until TTL, Discard, or confirmed publish.
      throw orchestratorError('CANCELLED', 'Artifact orchestration was cancelled.', {
        metrics: finalizeMetrics(),
        ...(checkpointStore && { retainedCheckpoint: true }),
      });
    }
    if (typeof isScopeCurrent === 'function' && isScopeCurrent() === false) {
      throw orchestratorError('SCOPE_CHANGED', 'Artifact orchestration scope is no longer current.', {
        metrics: finalizeMetrics(),
      });
    }
  };

  if (!Number.isInteger(maxTasks) || maxTasks < 1 || maxTasks > 40 || !Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > 40 || typeof assemble !== "function") {
    throw orchestratorError("PLAN_INVALID", "Invalid orchestration bounds or assembler.");
  }
  const graphLimits = { maxTasks, maxDepth };
  validatePlanGraph(plan, graphLimits);
  let tasks = plan.tasks.map(t => ({ ...t, dependsOn: [...(t.dependsOn || [])] }));
  let completed = {};
  let createdAt = startTime;
  let savedBudget=null;
  const pauses=new Map();

  assertActive();

  if (checkpointStore) {
    const saved = await checkpointStore.read();
    if (saved) {
      createdAt = Number.isSafeInteger(saved.createdAt) ? saved.createdAt : startTime;
      if (Array.isArray(saved.tasks) && saved.tasks.length > 0) {
        validatePlanGraph({ ...plan, tasks: saved.tasks }, graphLimits);
        tasks = saved.tasks.map(t => ({ ...t, dependsOn: [...(t.dependsOn || [])] }));
      }
      // A saved pause means a previous dispatch or publication was not
      // confirmed. Never replay it just because a caller opened a new run.
      const savedPauses=Array.isArray(saved.pauses)?saved.pauses:saved.paused?[saved.paused]:[];
      if(saved.pauses!==undefined&&(!Array.isArray(saved.pauses)||saved.pauses.length>maxTasks+1||
        saved.pauses.some(p=>!isPlainObject(p)||!PAUSE_CODES.has(p.code)||(p.taskId!==null&&typeof p.taskId!=='string'))))
        throw orchestratorError('CHECKPOINT_INVALID','Saved per-task pauses are invalid.');
      for(const paused of savedPauses){
        assertActive();
        const safe=typeof reconcilePaused==='function'&&await reconcilePaused(cloneValue(paused),{signal});
        assertActive();
        if(safe!==true)throw orchestratorError(PAUSE_CODES.has(paused.code)?paused.code:'unknown_delivery',
          'The previous artifact outcome has not been safely reconciled.',{paused:true,metrics:finalizeMetrics()});
      }
      if(saved.budget!==undefined){
        const b=saved.budget;
        if(!isPlainObject(b)||!Number.isSafeInteger(b.calls)||b.calls<0||b.calls>160||
          !Number.isSafeInteger(b.repairs)||b.repairs<0||b.repairs>160||
          !Number.isSafeInteger(b.splits)||b.splits<0||b.splits>40||
          !Array.isArray(b.retries)||b.retries.length>40||b.retries.some(x=>!Array.isArray(x)||x.length!==2||typeof x[0]!=='string'||!Number.isSafeInteger(x[1])||x[1]<0||x[1]>160))
          throw orchestratorError('CHECKPOINT_INVALID','Saved orchestration budget is invalid.');
        savedBudget=b;
      }
      for (const t of tasks) {
        if (Object.prototype.hasOwnProperty.call(saved.completed, t.id)) {
          completed[t.id] = saved.completed[t.id];
          metrics.resumedTasks++;
        }
      }
    }
  }

  let splitCount = Math.max(savedBudget?.splits||0,tasks.length-plan.tasks.length);
  let repairCount = savedBudget?.repairs||0;
  let totalCalls=savedBudget?.calls||0;
  const retryCounts = new Map(savedBudget?.retries||[]);
  const splitDone = new Set();
  const inFlight = new Set();
  const runningPromises = new Map();
  let fatalError = null;

  let checkpointTail=Promise.resolve(),checkpointFailed=false;
  async function persistCheckpoint(paused=null,clearTask=null){
    if(!checkpointStore)return;
    assertActive();
    if(clearTask!==null)pauses.delete(clearTask);
    if(paused)pauses.set(paused.taskId??'@publish',cloneValue(paused));
    // Serialize snapshots so a successful sibling cannot erase another
    // task's paused/dispatching marker or roll back a spent retry budget.
    const next=checkpointTail.then(async()=>{
      assertActive();
      if(checkpointFailed)throw orchestratorError('CHECKPOINT_INVALID','Previous checkpoint commit failed.');
      const list=[...pauses.values()];
      try{await checkpointStore.write({createdAt,tasks:cloneValue(tasks),completed:cloneValue(completed),paused:list[0]||null,pauses:list,
        budget:{calls:totalCalls,repairs:repairCount,splits:splitCount,retries:[...retryCounts]}});}
      catch(err){checkpointFailed=true;throw err;}
    });
    checkpointTail=next.catch(()=>{});
    return next;
  }

  function applySplit(task, subtasks) {
    if (!Array.isArray(subtasks) || subtasks.length !== 2) {
      throw orchestratorError('SPLIT_INVALID', `splitTask for "${task.id}" must return exactly 2 subtasks.`);
    }
    const normalized = subtasks.map((st, idx) => ({
      ...st,
      id: typeof st.id === 'string' && st.id.trim() ? st.id : `${task.id}__part${idx + 1}`,
      kind: st.kind || task.kind,
      dependsOn: Array.isArray(st.dependsOn) ? [...st.dependsOn] : [...(task.dependsOn || [])],
    }));
    const idx = tasks.findIndex(t => t.id === task.id);
    if (idx < 0) {
      throw orchestratorError('SPLIT_INVALID', `Task "${task.id}" not found during split.`);
    }
    const replacementIds = normalized.map(st => st.id);
    const nextTasks = tasks.map((t, i) => {
      if (i === idx) return null;
      if (t.dependsOn && t.dependsOn.includes(task.id)) {
        const nextDeps = [];
        for (const d of t.dependsOn) {
          if (d === task.id) nextDeps.push(...replacementIds);
          else nextDeps.push(d);
        }
        return { ...t, dependsOn: [...new Set(nextDeps)] };
      }
      return t;
    }).filter(Boolean);
    nextTasks.splice(idx, 0, ...normalized);
    validatePlanGraph({ ...plan, tasks: nextTasks }, graphLimits);
    tasks = nextTasks;
  }

  async function executeSingleTask(task) {
    let currentTask = task;
    let repaired = false;

    while (true) {
      assertActive();
      const attempt = (retryCounts.get(task.id) || 0) + 1;
      const t0 = now();
      if(totalCalls>=160)throw orchestratorError('TASK_BUDGET','Durable artifact call budget exhausted.');
      metrics.calls++;totalCalls++;
      await persistCheckpoint({code:'unknown_delivery',phase:'dispatch',taskId:task.id,at:now()});
      assertActive();

      let output;
      try {
        output = await executeTask(currentTask, {
          signal,
          completed: cloneValue(completed),
          attempt,
          repaired,
        });
      } catch (err) {
        const dur = Math.max(0, now() - t0);
        metrics.taskDurationsMs.push(dur);

        assertActive();

        const pauseCode = classifyPauseError(err);
        if (pauseCode) {
          const paused = {
            code: pauseCode,
            taskId: task.id,
            message: `Paused on ${pauseCode}.`,
            at: now(),
          };
          await persistCheckpoint(paused);
          throw orchestratorError(pauseCode, err?.message || `Paused on ${pauseCode}.`, {
            completedCount: Object.keys(completed).length,
            paused: true,
            taskId: task.id,
            metrics: finalizeMetrics(),
            cause: err,
          });
        }

        const usedRetries = retryCounts.get(task.id) || 0;
        if (usedRetries < retryCap) {
          retryCounts.set(task.id, usedRetries + 1);
          metrics.retries++;
          await persistCheckpoint(null,task.id);
          await sleep(backoffMs, signal);
          continue;
        }

        await persistCheckpoint(null,task.id);
        throw orchestratorError(err?.code || 'TASK_FAILED', err?.message || `Task "${task.id}" failed.`, {
          completedCount: Object.keys(completed).length,
          paused: false,
          taskId: task.id,
          metrics: finalizeMetrics(),
          cause: err,
        });
      }

      const dur = Math.max(0, now() - t0);
      metrics.taskDurationsMs.push(dur);
      assertActive();

      let validation = { ok: true };
      if (typeof validateTask === 'function') {
        const rawVal = await validateTask(currentTask, output, { signal });
        if (rawVal === false) validation = { ok: false, code: 'schema_invalid' };
        else if (isPlainObject(rawVal) && rawVal.ok === false) validation = rawVal;
      }

      if (validation.ok) {
        assertActive();
        completed[task.id] = output;
        await persistCheckpoint(null,task.id);
        return;
      }

      const diagCode = validation.code || 'schema_invalid';
      if (PAUSE_CODES.has(diagCode)) {
        const paused = {
          code: diagCode,
          taskId: task.id,
          message: `Paused on ${diagCode}.`,
          at: now(),
        };
        await persistCheckpoint(paused);
        throw orchestratorError(diagCode, paused.message, {
          completedCount: Object.keys(completed).length,
          paused: true,
          taskId: task.id,
          metrics: finalizeMetrics(),
        });
      }

      if (
        SPLIT_CODES.has(diagCode) &&
        typeof splitTask === 'function' &&
        splitCount < splitCap &&
        !splitDone.has(task.id)
      ) {
        assertActive();
        const subtasks = await splitTask(currentTask, { code: diagCode, output, validation });
        applySplit(task, subtasks);
        splitDone.add(task.id);
        splitCount++;
        metrics.splits++;
        await persistCheckpoint(null,task.id);
        return;
      }

      if (REPAIR_CODES.has(diagCode) && typeof repairTask === 'function' && repairCount < repairCap) {
        assertActive();
        repairCount++;
        metrics.repairs++;
        await persistCheckpoint(null,task.id);
        const repairedSpec = await repairTask(currentTask, { code: diagCode, output, validation });
        currentTask = isPlainObject(repairedSpec) ? { ...currentTask, ...repairedSpec, id: task.id } : currentTask;
        repaired = true;
        continue;
      }

      await persistCheckpoint(null,task.id);
      throw orchestratorError(diagCode, validation.message || `Task "${task.id}" failed validation (${diagCode}).`, {
        completedCount: Object.keys(completed).length,
        paused: false,
        taskId: task.id,
        metrics: finalizeMetrics(),
      });
    }
  }

  while (true) {
    if (fatalError) {
      if (runningPromises.size > 0) {
        await Promise.allSettled([...runningPromises.values()]);
      }
      throw fatalError;
    }

    assertActive();

    const pending = tasks.filter(t => !Object.prototype.hasOwnProperty.call(completed, t.id));
    if (pending.length === 0 && runningPromises.size === 0) break;

    const ready = pending.filter(
      t =>
        !inFlight.has(t.id) &&
        (t.dependsOn || []).every(dep => Object.prototype.hasOwnProperty.call(completed, dep))
    );

    while (inFlight.size < concurrency && ready.length > 0 && !fatalError) {
      assertActive();
      const next = ready.shift();
      inFlight.add(next.id);
      const p = executeSingleTask(next)
        .catch(err => {
          if (!fatalError) fatalError = err;
        })
        .finally(() => {
          inFlight.delete(next.id);
          runningPromises.delete(next.id);
        });
      runningPromises.set(next.id, p);
    }

    if (runningPromises.size > 0) {
      await Promise.race([...runningPromises.values()]);
    } else if (pending.length > 0 && !fatalError) {
      throw orchestratorError('PLAN_INVALID', 'No runnable tasks remain before plan completion.', {
        completedCount: Object.keys(completed).length,
        metrics: finalizeMetrics(),
      });
    }
  }

  // Atomic check: never publish incomplete output.
  if (tasks.some(t => !Object.prototype.hasOwnProperty.call(completed, t.id))) {
    throw orchestratorError('INCOMPLETE_PLAN', 'Cannot publish an incomplete artifact plan.', {
      completedCount: Object.keys(completed).length,
      metrics: finalizeMetrics(),
    });
  }

  assertActive();
  const orderedParts = tasks.map(t => completed[t.id]);
  const assembled = await assemble(orderedParts, { tasks: cloneValue(tasks), signal });
  const finalMetrics = finalizeMetrics();

  assertActive();
  // Keep a durable pre-commit marker so a crash during publish cannot make
  // an already-written file appear to be safe to publish again.
  if (checkpointStore) {
    await persistCheckpoint({ code: 'unknown_delivery', phase: 'publish', taskId: null, message: 'Publication outcome unconfirmed.', at: now() });
  }
  assertActive();
  const published = await publish(assembled, {
    completed: cloneValue(completed),
    tasks: cloneValue(tasks),
    metrics: finalMetrics,
    signal,
  });

  if (checkpointStore) {
    await checkpointStore.commitComplete();
  }

  return {
    ok: true,
    assembled,
    published,
    completed,
    tasks,
    metrics: finalMetrics,
  };
}

module.exports = {
  ALLOWED_KINDS,
  PAUSE_CODES,
  SPLIT_CODES,
  REPAIR_CODES,
  validatePlanGraph,
  createScopedCheckpointStore,
  mergeSectionOutputs,
  runArtifactPlan,
};
