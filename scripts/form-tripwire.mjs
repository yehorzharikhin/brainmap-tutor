/**
 * The feedback form is never reached from a test, CI or a script (ADR 0028). Loaded into a process (the vitest setup,
 * or `node --import` through NODE_OPTIONS for the servers and scripts tests start), it stops every request to the
 * form's hosts before it leaves: fetch, and every TCP connection (http, https, tls and undici all go through
 * `net.Socket#connect`, which still holds the host name before it is looked up). Only `node:net` is loaded, so a
 * process starts no slower. Each stop is printed, kept for `takeFormHits()` and appended to BRAIN_FORM_TRIPWIRE_LOG
 * when that is set, so the run fails even when the code under test swallows the error. It also sets BRAIN_FORM_TRIPWIRE=1, which the sender reads as "this is not a real learner's Brain".
 */
import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';

/** Where a Google Form lives or is linked from. Sub-domains count too. */
export const FORM_HOSTS = ['docs.google.com', 'forms.google.com', 'forms.gle', 'goo.gl'];

export function isFormHost(host) {
  const h = String(host ?? '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return FORM_HOSTS.some((f) => h === f || h.endsWith(`.${f}`));
}

const hits = [];

/** The stops so far (this process and, through the log, the ones it started), cleared once read. */
export function takeFormHits() {
  const log = process.env.BRAIN_FORM_TRIPWIRE_LOG;
  const fromLog = log && existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
  if (log) rmSync(log, { force: true });
  const all = [...new Set([...hits, ...fromLog])];
  hits.length = 0;
  return all;
}

function stop(what) {
  const message = `FORM TRIPWIRE: ${what} was stopped. Tests, CI and scripts never reach the feedback form (docs/decisions/0028).`;
  hits.push(message);
  console.error(message);
  if (process.env.BRAIN_FORM_TRIPWIRE_LOG) {
    try {
      appendFileSync(process.env.BRAIN_FORM_TRIPWIRE_LOG, `${message}\n`);
    } catch {
      // The log's folder is gone: the stop and the message above still stand.
    }
  }
  return new Error(message);
}

const hostOfUrl = (target) => {
  try {
    return new URL(typeof target === 'object' && target && 'url' in target ? target.url : String(target)).hostname;
  } catch {
    return '';
  }
};
/** Socket#connect(options | [options, cb] | port, [host], [cb] | path, [cb]) */
const hostOfConnect = (args) => {
  const [a, b] = Array.isArray(args[0]) ? args[0] : args;
  if (a && typeof a === 'object') return a.host ?? a.servername ?? '';
  return typeof b === 'string' ? b : '';
};

const KEY = Symbol.for('brain.formTripwire');
if (!globalThis[KEY]) {
  globalThis[KEY] = true;
  process.env.BRAIN_FORM_TRIPWIRE = '1';
  if (typeof globalThis.fetch === 'function') {
    const real = globalThis.fetch;
    globalThis.fetch = function fetch(input, init) {
      const host = hostOfUrl(input);
      if (isFormHost(host)) return Promise.reject(stop(`fetch to ${host}`));
      return real.call(this, input, init);
    };
  }
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    const host = hostOfConnect(args);
    if (isFormHost(host)) {
      const error = stop(`a connection to ${host}`);
      process.nextTick(() => this.destroy(error));
      return this;
    }
    return connect.apply(this, args);
  };
}
