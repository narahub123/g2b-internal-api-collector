// 운영 파일이나 연결 정보를 출력하지 않고 이 워커 프로세스에서만 관측한다.
'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const { performance } = require('node:perf_hooks');
const { join } = require('node:path');
const root = process.cwd();
require(join(root, 'scripts/register-project-typescript.cjs'));

// 자동 실행은 공통 경계 두 개만 기록한다.
const detailed = process.env.ATTACHMENT_DIAGNOSTIC === 'true';
const output = process.stdout.write.bind(process.stdout);
const counts = { eventsRead: 0, eventsCommitted: 0, eventsFailed: 0, eventsWithoutFiles: 0,
  filesInserted: 0, claimed: 0, succeeded: 0, failed: 0, retryWait: 0, returnedToQueue: 0 };
const files = [];
const phases = {};
const scopes = new AsyncLocalStorage();
const registrations = new AsyncLocalStorage();
let first;
let lastClaimAt;
let lastFinishAt;
let lastFinishClock;
let eventStarted;
let current;
let claimMiss = false;
let exported = false;

/** 한 실행에서 필요한 정보만 고정 접두어의 단일 행으로 전달한다. */
function emit(type, fields = {}) {
  output(JSON.stringify({ attachmentDiagnostic: type, at: new Date().toISOString(), ...fields }) + '\n');
}

/** 반복 호출의 건수와 누적·최대 시간을 저장한다. */
function add(target, key, elapsed) {
  const item = target[key] ??= { count: 0, totalMs: 0, maxMs: 0 };
  item.count += 1;
  item.totalMs += elapsed;
  item.maxMs = Math.max(item.maxMs, elapsed);
}

/** 프로덕션 모듈의 파일은 그대로 두고 해당 프로세스가 읽을 내보내기만 교체한다. */
function extend(path, factory) {
  const id = require.resolve(join(root, path));
  const original = require(id);
  require.cache[id].exports = { ...original, ...factory(original) };
}

/** 콜백 기반과 Promise 기반 드라이버 호출의 완료를 모두 관측한다. */
function onResult(method, receiver, args, done) {
  const index = args.length - 1;
  if (typeof args[index] === 'function') {
    const callback = args[index];
    args[index] = function measuredCallback(error, value, ...rest) {
      done(error, value);
      return callback.call(this, error, value, ...rest);
    };
  }
  let result;
  try {
    result = method.apply(receiver, args);
  } catch (error) {
    done(error);
    throw error;
  }
  return result && typeof result.then === 'function' ? result.then(
    (value) => { done(null, value); return value; },
    (error) => { done(error); throw error; },
  ) : result;
}

if (detailed) {
  // 기존 애플리케이션의 상세 로그는 개인 식별 자료가 섞일 수 있어 진단 출력에서 제외한다.
  console.log = console.info = console.warn = console.error = () => {};
  const { Pool, Client } = require('pg');
  const connect = Pool.prototype.connect;
  const query = Client.prototype.query;

  /** 풀 내부 checkout과 트랜잭션 전용 checkout을 SQL 응답과 별도로 잰다. */
  Pool.prototype.connect = function measuredConnect(...args) {
    const start = performance.now();
    const phase = scopes.getStore()?.name ?? (current ? 'file' : 'worker');
    return onResult(connect, this, args, () => add(phases, phase + '.checkout', performance.now() - start));
  };

  /** DB 응답 시간과 실제 삽입·상태 변경 결과만 기록한다. */
  Client.prototype.query = function measuredQuery(...args) {
    const start = performance.now();
    const scope = scopes.getStore();
    const sql = typeof args[0] === 'string' ? args[0] : args[0]?.text ?? '';
    const phase = scope?.name ?? (current ? 'file' : 'worker');
    return onResult(query, this, args, (error, result) => {
      add(phases, phase + '.sql', performance.now() - start);
      if (error || !scope) return;
      if (scope.name === 'consume' && /^\s*INSERT INTO g2b_attachment_jobs\b/i.test(sql)) {
        scope.inserted += result?.rowCount ?? 0;
      }
      if (scope.name === 'finish' && /UPDATE g2b_attachment_jobs SET status\s*=/i.test(sql) && result?.rowCount === 1) {
        const values = Array.isArray(args[1]) ? args[1] : args[0]?.values;
        if (['succeeded', 'failed', 'retry_wait', 'pending'].includes(values?.[0])) scope.status = values[0];
      }
    });
  };

  // 이벤트 소비의 INSERT는 실제 바깥 트랜잭션이 커밋된 경우만 합계에 반영한다.
  const { G2bDatabase } = require(join(root, 'src/server/g2b/repository/database'));
  const transaction = G2bDatabase.prototype.transaction;
  /** 바깥 트랜잭션에 이벤트 소비 결과를 모아 롤백과 중복 삽입을 제외한다. */
  G2bDatabase.prototype.transaction = async function measuredTransaction(...args) {
    if (registrations.getStore()) return transaction.apply(this, args);
    const commits = [];
    const value = await registrations.run(commits, () => transaction.apply(this, args));
    for (const item of commits) {
      counts.eventsCommitted += 1;
      counts.filesInserted += item.inserted;
      if (!item.eligible) counts.eventsWithoutFiles += 1;
    }
    return value;
  };

  extend('src/features/download-g2b-attachment/server/attachment-catalog', (source) => ({
    /** 기존 카탈로그에서 받은 주소 확인 함수의 소요 시간만 기록한다. */
    async listAttachmentJobs(...args) {
      const result = await source.listAttachmentJobs(...args);
      for (const file of result) {
        const resolve = file.resolve;
        /** URL이나 메타데이터 응답을 저장하지 않는다. */
        file.resolve = async function measuredAddress(...input) {
          const observed = current;
          const start = performance.now();
          try {
            return await resolve.apply(this, input);
          } finally {
            if (observed) observed.addressMs = performance.now() - start;
          }
        };
      }
      return result;
    },
  }));

  const fetchFile = global.fetch;
  /** 기존 응답은 유지하고 실제 다운로드 본문의 소비 종료를 관측한다. */
  global.fetch = async function measuredFetch(url, options) {
    const file = current;
    if (!file || options?.method === 'POST') return fetchFile(url, options);
    const start = performance.now();
    const response = await fetchFile(url, options).catch((error) => {
      file.downloadMs = performance.now() - start;
      throw error;
    });
    file.downloadMs = performance.now() - start;
    if (!response.body) return response;
    const acquire = response.body.getReader.bind(response.body);
    /** 본문을 별도로 읽지 않고 앱의 기존 읽기 호출을 관측한다. */
    response.body.getReader = function reader(...args) {
      const result = acquire(...args);
      const read = result.read.bind(result);
      /** 본문이 끝나거나 실패할 때까지의 경과 시간을 기록한다. */
      result.read = async function measuredRead(...input) {
        try {
          return await read(...input);
        } finally {
          file.downloadMs = performance.now() - start;
        }
      };
      return result;
    };
    return response;
  };

  const childProcess = require('node:child_process');
  const fork = childProcess.fork;
  /** 실제 추출 자식의 수명을 재며 파일 경로나 IPC 본문은 보관하지 않는다. */
  childProcess.fork = function measuredFork(...args) {
    const file = current;
    const start = performance.now();
    const child = fork.apply(this, args);
    if (file && String(args[0]).endsWith('attachment-kordoc-extract.cjs')) {
      file.route = 'extract';
      child.once('close', () => { file.extractMs = performance.now() - start; });
    }
    return child;
  };
}

extend('src/server/g2b/repository/attachment-queue', (source) => ({
  /** 실제 워커 큐의 조회·선점·확정 경계에만 관측기를 붙인다. */
  openAttachmentQueue(...args) {
    const queue = source.openAttachmentQueue(...args);
    for (const name of detailed ? ['event', 'claim', 'consume', 'failEvent', 'hasExtraction', 'finish'] : ['event']) {
      const method = queue[name];
      /** 업무 결과를 그대로 반환하고 완료된 상태만 집계에 반영한다. */
      queue[name] = async function measuredQueue(...input) {
        const started = performance.now();
        if (name === 'event') {
          if (!first) {
            first = { clock: started, at: new Date().toISOString() };
            emit('first-queue', { detailed });
          }
          current = undefined;
          eventStarted = undefined;
        }
        const state = { name, inserted: 0 };
        const result = detailed ? await scopes.run(state, () => method.apply(this, input)) : await method.apply(this, input);
        if (!detailed) return result;
        const ended = performance.now();
        add(phases, name, ended - started);
        if (name === 'event' && result) {
          counts.eventsRead += 1;
          eventStarted = started;
        }
        if (name === 'consume' && result) registrations.getStore()?.push({ inserted: state.inserted, eligible: input[1].length });
        if (name === 'failEvent' && result) counts.eventsFailed += 1;
        if (name === 'claim') {
          if (eventStarted !== undefined) add(phases, 'event-to-claim', started - eventStarted);
          eventStarted = undefined;
          claimMiss = !result;
          if (result) {
            lastClaimAt = new Date().toISOString();
            counts.claimed += 1;
            const extension = /\.([a-z0-9]{1,8})$/i.exec(result.file.filename)?.[1]?.toLowerCase();
            const format = ['pdf','hwp','hwpx','doc','docx','xls','xlsx','ppt','pptx','png','jpeg','jpg','tif','tiff','gif','bmp','webp','zip','txt','rtf','csv','odt','ods','odp','svg'].includes(extension) ? extension : 'other';
            current = { n: counts.claimed, format, attempt: result.attempts, route: result.mode === 'hash_only' ? 'hash-only' : 'not-observed',
              started: ended, gapMs: lastFinishClock === undefined ? null : ended - lastFinishClock };
            files.push(current);
          }
        }
        if (name === 'hasExtraction' && current) {
          current.reuseLookupMs = ended - started;
          if (result) current.route = 'reuse';
        }
        if (name === 'finish' && result && current) {
          lastFinishAt = new Date().toISOString();
          lastFinishClock = ended;
          current.totalMs = ended - current.started;
          current.saveMs = ended - started;
          current.status = state.status ?? 'unobserved';
          const key = { succeeded: 'succeeded', failed: 'failed', retry_wait: 'retryWait', pending: 'returnedToQueue' }[state.status];
          if (key) counts[key] += 1;
        }
        return result;
      };
    }
    return queue;
  },
}));

/** 종료 시 읽기 전용으로 아직 소비되지 않은 이벤트와 대기 파일 숫자만 확보한다. */
async function remaining() {
  const { getG2bDatabase } = require(join(root, 'src/server/g2b/repository'));
  const db = getG2bDatabase();
  try {
    return await db.transaction(async () => {
      await db.prepare("SET LOCAL statement_timeout = '3000ms'").run();
      return db.prepare(`SELECT
        (SELECT count(*)::int FROM g2b_attachment_events WHERE failed_at IS NULL) AS events,
        (SELECT count(*)::int FROM g2b_attachment_jobs WHERE status IN ('pending','retry_wait')) AS files`).get();
    }, false);
  } catch {
    return null;
  }
}

extend('src/features/download-g2b-attachment/server/attachment-worker', (source) => ({
  /** 작업 루프와 실행권 반환까지 걸린 시간 및 실제 종료 상태를 기록한다. */
  async runAttachmentWorker(...args) {
    let ok = false;
    try {
      const result = await source.runAttachmentWorker(...args);
      ok = true;
      return result;
    } finally {
      const endedAt = new Date().toISOString();
      const queueMs = first ? performance.now() - first.clock : null;
      emit('worker-end', { detailed, endedAt, ok, queueMs, firstQueueAt: first?.at ?? null });
      exported = true;
      if (detailed) {
        const remainingCounts = await remaining();
        const likelyLimit = ok && queueMs >= 300000 && !claimMiss &&
          (remainingCounts?.events > 0 || remainingCounts?.files > 0);
        emit('summary', {
          counts, phases, lastClaimAt, lastFinishAt, remaining: remainingCounts,
          exit: !ok ? 'worker-error' : !first ? 'queue-not-entered' : likelyLimit ? 'likely-admission-limit' : claimMiss ? 'no-claim-observed' : 'unobserved',
        });
        for (const { started, ...file } of files) emit('file', file);
      }
    }
  },
}));

// 모델 준비 실패처럼 큐 함수에 진입하지 못한 종료도 구분한다.
process.once('exit', (code) => {
  if (!exported) emit('worker-end', { detailed, firstQueueAt: null, processCode: code, queueMs: null });
});
