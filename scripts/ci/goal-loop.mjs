import {closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import process from 'node:process';

// Manual /goal loop helper. Only explicit terminal calls touch local state.
// No network, no git, no timers, no watchers, no background processes.

const VERSION = 1;
const TEXT_LIMIT = 2000;
const MAX_PROBLEMS = 50;
const STATES = ['completed', 'queued', 'in_progress', 'missing'];
const CONCLUSIONS = ['success', 'failure', 'cancelled', 'timed_out', 'skipped', 'neutral', 'action_required', 'startup_failure', 'stale'];
const VERDICTS = ['PASS', 'WARNING', 'FAIL'];
const OUTCOMES = ['passed', 'failed', 'timedOut', 'timeout', 'assertion failed', 'test error', 'browser test error'];
// (?![\s\S]) anchors at the real end of the string; "$" would also match before a trailing newline.
const HASH = /^[0-9a-f]{40}(?![\s\S])/;
const PATH_CHARS = '[\\p{L}\\p{N}._/-]';
const NAME_CHARS = '[\\p{L}\\p{N} ._/-]';
const LABEL = new RegExp('^(?:(?:desktop|mobile) )?' + PATH_CHARS + '+:\\d+ ' + NAME_CHARS + '{1,160}(?![\\s\\S])', 'u');
const OUTCOME_LINE = OUTCOMES.map(escapeRegExp).join('|');
const OUTCOME_LINES = [
  new RegExp('^1: (?:' + OUTCOME_LINE + ')(?![\\s\\S])'),
  new RegExp('^2: (?:' + OUTCOME_LINE + ')(?![\\s\\S])'),
];
const SUITE_KEYS = ['state', 'conclusion', 'verdict', 'results', 'failed', 'failureKind', 'problems'];
const FAILURE_KINDS = ['none', 'tests', 'runner', 'unknown'];
const FAILED_FINAL_OUTCOMES = ['failed', 'timedOut', 'timeout', 'assertion failed', 'test error', 'browser test error'];
const OBSERVATION_KEYS = ['revision', 'node', 'playwright'];
const APP_DIRS = ['src/', 'server/', 'api/', 'supabase/migrations/'];
const APP_STATUSES = ['A', 'M', 'D', 'R', 'C'];
const GIT_STATUSES = ['A', 'C', 'D', 'M', 'R', 'T', 'U', 'X', 'B'];
const TEST_FILE = /\.(?:test|spec)\.(?:mjs|js)$/;
const FORBIDDEN_PREFIXES = [
  '.github/', '.planning/', 'docs/', 'scripts/', 'node_modules/',
  'tests/bombadil/', 'tests/fixtures/',
];
const NEW_TEST_STATUSES = ['A', 'C', 'R'];
const WEAKENING_STATUSES = ['D', 'T'];
const STOP_REASONS = {
  success: 'оба обязательных статуса Node.js и Playwright зелёные на одной ревизии',
  exhausted: 'исчерпан лимит трёх учтённых попыток на весь красный PR; нужен владелец',
  untrusted: 'проверка не дала достоверного результата; попытка не засчитана',
  'new-test': 'нужен новый тест или новая проверка; без отдельного решения владельца тест не пишется',
  weakening: 'предложенная правка ослабляет проверки и не применяется',
  'outside-authority': 'исправление требует запрещённых файлов или решения владельца',
  'owner-cancelled': 'запуск отменён владельцем',
};
const STOP_COMMAND_REASONS = ['new-test', 'weakening', 'outside-authority', 'owner-cancelled'];
const SUITE_TITLES = {node: 'Node.js', playwright: 'Playwright'};
const PENDING_STATES = ['queued', 'in_progress'];
const MAX_ATTEMPTS = 3;
const RUN_ID = /^pr[1-9]\d*-\d{8}T\d{6}Z(?![\s\S])/;
const BRANCH_HEAD_MARKER = '@@GOAL_BRANCH_HEAD@@';

const HELP = [
  'Usage: node scripts/ci/goal-loop.mjs <command> [flags]',
  '',
  'Commands:',
  '  start   --pr N --head SHA --base SHA --failure "text" [--json]',
  '  gate    --changes manifest [--patch file] [--strictness "text"] [--json]',
  '  check   --revision SHA --diagnosis "text" --summary "text" --changes manifest --obs obsFile [--patch file] [--strictness "text"] [--json]',
  '  stop    --reason new-test|weakening|outside-authority|owner-cancelled [--scenario "text" --expected "text"] [--proposal "text"] [--detail "text"] [--json]',
  '  report  --out path [--description path --report-path relativePath] [--json]',
  '  status  [--json]',
  '  --help  show this list',
  '',
  'State directory: GOAL_LOOP_HOME or .artifacts/goal (current.json, runs/<runId>.json).',
  'Branch: codex/team/goal-{runId in lowercase}-candidate.',
  'Draft description: commit only the report as H, replace exactly one ' + BRANCH_HEAD_MARKER
    + ' marker in the description file outside the repository with the 40-hex SHA H, verify no marker remains,',
  'then invoke the authorized publisher. Do not edit other description text or reuse a replaced description.',
  'Observation suites: state, conclusion, verdict, results, failed, failureKind (none|tests|runner|unknown|null), problems.',
  'The helper never calls the network, git, timers or background processes.',
].join('\n');

class SafeError extends Error {}

class LoopError extends SafeError {
  constructor(message, exitCode = 1, payload) {
    super(message);
    this.exitCode = exitCode;
    this.payload = payload;
  }
}

function check(value, message) {
  if (!value) throw new SafeError(message);
}

function goalBranch(runId) {
  check(typeof runId === 'string' && RUN_ID.test(runId), 'Состояние запуска повреждено');
  return 'codex/team/goal-' + runId.toLowerCase() + '-candidate';
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(value, keys) {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(value, key));
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const CREDENTIAL_WORDS = new Set([
  'key', 'token', 'secret', 'password', 'passwd', 'pwd',
  'credential', 'cookie', 'authorization', 'auth',
]);
const EMAIL_LIKE = /[^\s@]+@[^\s@]+/u;
const HIDDEN_PATH = 'путь скрыт: недопустимый формат';
const HIDDEN_LABEL = 'метка скрыта: недопустимый формат';

function isCredentialName(name) {
  const words = String(name)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([A-Za-z])(\d)/g, '$1 $2')
    .replace(/(\d)([A-Za-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map(word => word.toLowerCase());
  return words.some(word => CREDENTIAL_WORDS.has(word));
}

// Match only the key here; the value is consumed by the callback after the
// key has been classified. This keeps a harmless "note: token=..." prefix
// from hiding the credential assignment that follows it.
function redactNamedCredentials(text) {
  const identifier = /[A-Za-z_][A-Za-z0-9_-]*/g;
  const parts = [];
  let copied = 0;
  let match;
  while ((match = identifier.exec(text)) !== null) {
    const name = match[0];
    if (!isCredentialName(name)) continue;
    const end = match.index + name.length;
    const assignment = /^(\s*[=:]\s*)("[^"\r\n]*"|'[^'\r\n]*'|`[^`\r\n]*`|(?:Bearer|Basic)\s+[^\s,;&]+|[^\s,;&]+)/.exec(text.slice(end));
    if (!assignment) continue;
    parts.push(text.slice(copied, end), assignment[1], 'redacted');
    copied = end + assignment[0].length;
    identifier.lastIndex = copied;
  }
  parts.push(text.slice(copied));
  return parts.join('');
}

function sanitizeText(value) {
  let text = String(value)
    .replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)?/g, '')
    .replace(/\u001B[@-_]/g, '')
    // Keep line endings until named headers have been consumed to end of line.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\p{Cf}\p{Zl}\p{Zp}]/gu, '');
  text = text.replace(/\b(Proxy-Authorization|Authorization|Set-Cookie|Cookie)\s*:\s*[^\r\n]*/gi, '$1: redacted');
  text = redactNamedCredentials(text);
  text = text.replace(/\s+/gu, ' ').trim();
  text = text.replace(/\b(Bearer|Basic)\s+[^\s,;]+/gi, '$1 redacted');
  text = text.replace(/([^\s?#]+)\?[^\s#]*=[^\s#]*/gu, '$1?redacted');
  text = text.replace(/\S+/gu, token => {
    if (EMAIL_LIKE.test(token)) return 'redacted';
    // Keep the safe name produced by a named rule; only the value was replaced.
    const named = /^([A-Za-z_][A-Za-z0-9_-]*)([=:])(redacted)?$/u.exec(token);
    if (named && isCredentialName(named[1])) return token;
    const length = token.length;
    if (length >= 30) return 'redacted';
    if (length >= 12 && /\p{L}/u.test(token) && /\p{Nd}/u.test(token)) return 'redacted';
    if (length >= 16 && /[_\-=@/:]/.test(token)) return 'redacted';
    return token;
  });
  return text.slice(0, TEXT_LIMIT).trim();
}

function escapeMarkdown(value) {
  let text = String(value)
    .replace(/\\/g, '\\\\')
    .replace(/([`*_~\[\]<>!|#])/g, '\\$1');
  text = text.replace(/@/gu, '@\u200B');
  text = text.replace(/^(\s*)([-+])/, '$1\\$2');
  text = text.replace(/^(\s*\d+)([.)])(?=\s)/u, '$1\\$2');
  return text;
}

function renderText(value) {
  return escapeMarkdown(sanitizeText(value));
}

function statePaths() {
  const home = resolve(process.env.GOAL_LOOP_HOME || join('.artifacts', 'goal'));
  return {home, current: join(home, 'current.json'), lock: join(home, 'current.lock'), runs: join(home, 'runs')};
}

function parseFlags(tokens) {
  const flags = {};
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    check(typeof token === 'string' && token.startsWith('--') && token.length > 2, 'Некорректный аргумент командной строки');
    let name = token.slice(2);
    let value;
    const equals = name.indexOf('=');
    if (equals !== -1) {
      value = name.slice(equals + 1);
      name = name.slice(0, equals);
    }
    check(/^[a-z][a-z-]*(?![\s\S])/.test(name), 'Некорректный флаг командной строки');
    check(!Object.prototype.hasOwnProperty.call(flags, name), 'Флаг указан повторно');
    if (name === 'json' || name === 'help') {
      check(value === undefined, 'Флаг не принимает значение');
      flags[name] = true;
      continue;
    }
    if (value === undefined) {
      check(index + 1 < tokens.length, 'Флаг требует значение');
      value = tokens[++index];
    }
    flags[name] = value;
  }
  return flags;
}

function ensureFlags(flags, allowed) {
  for (const name of Object.keys(flags)) {
    check(name === 'json' || name === 'help' || allowed.includes(name), 'Неизвестный флаг для этой подкоманды');
  }
}

function flagValue(flags, name) {
  check(Object.prototype.hasOwnProperty.call(flags, name), 'Не указан обязательный флаг --' + name);
  const value = flags[name];
  check(typeof value === 'string' && value.length > 0, 'Флаг --' + name + ' требует непустое значение');
  return value;
}

function optionalValue(flags, name) {
  if (!Object.prototype.hasOwnProperty.call(flags, name)) return undefined;
  const value = flags[name];
  check(typeof value === 'string' && value.trim().length > 0, 'Флаг --' + name + ' требует непустую строку');
  return value;
}

function readHash(value, name) {
  check(HASH.test(value), 'Флаг --' + name + ' требует 40 шестнадцатеричных символов в нижнем регистре');
  return value;
}

function readPr(value) {
  check(/^[1-9]\d*(?![\s\S])/.test(value), 'Флаг --pr требует положительное целое число');
  const pr = Number(value);
  check(Number.isSafeInteger(pr) && pr > 0, 'Флаг --pr требует положительное целое число');
  return pr;
}

function readRequiredText(value, name) {
  const text = sanitizeText(value);
  check(text.length > 0, 'Флаг --' + name + ' требует непустой текст');
  return text;
}

function readInput(path, what) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new SafeError(what + ' не читается или отсутствует');
  }
  return text;
}

function loadCurrent(paths) {
  let raw;
  try {
    raw = readFileSync(paths.current, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') throw new SafeError('Активного запуска нет');
    throw error;
  }
  let state;
  try {
    state = JSON.parse(raw);
  } catch {
    throw new SafeError('Состояние запуска не читается');
  }
  check(isObject(state) && typeof state.runId === 'string' && Array.isArray(state.cycles), 'Состояние запуска повреждено');
  check(state.status === 'active' || state.status === 'stopped', 'Состояние запуска повреждено');
  return state;
}

function stateBusyError() {
  return new LoopError('Состояние занято другим процессом; повторите команду позже', 1,
    {ok: false, error: 'state_busy', retryable: true});
}

// One exclusive lock covers the whole load-validate-mutate-save transition.
// A held lock is never waited on, stolen or cleaned up based on its age or PID.
function withStateLock(paths, fn) {
  mkdirSync(paths.home, {recursive: true});
  let fd;
  try {
    fd = openSync(paths.lock, 'wx');
  } catch (error) {
    if (error && error.code === 'EEXIST') throw stateBusyError();
    throw error;
  }
  try {
    writeFileSync(fd, JSON.stringify({pid: process.pid, at: new Date().toISOString()}) + '\n');
    return fn();
  } finally {
    try {
      closeSync(fd);
    } catch {}
    try {
      rmSync(paths.lock, {force: true});
    } catch {}
  }
}

let tempFileCounter = 0;

function writeNewFile(path, text) {
  let fd;
  let created = false;
  try {
    fd = openSync(path, 'wx');
    created = true;
    writeFileSync(fd, text);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {}
    }
    if (created) {
      try {
        rmSync(path, {force: true});
      } catch {}
    }
    throw error;
  }
}

// Atomic replacement: serialize in memory, write a unique sibling temp file
// exclusively, fsync it, then rename over current.json. The previous state is
// untouched until the rename succeeds.
function saveState(paths, state) {
  const text = JSON.stringify(state, null, 2) + '\n';
  const temp = join(paths.home, '.current-' + process.pid + '-' + Date.now() + '-' + (tempFileCounter++) + '.tmp');
  let fd;
  try {
    fd = openSync(temp, 'wx');
    writeFileSync(fd, text);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(temp, paths.current);
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {}
    }
    try {
      rmSync(temp, {force: true});
    } catch {}
    throw error;
  }
}

function countAttempts(state) {
  return Array.isArray(state.cycles) ? state.cycles.filter(cycle => cycle && cycle.counted === true).length : 0;
}

function commandStart(flags) {
  ensureFlags(flags, ['pr', 'head', 'base', 'failure']);
  const pr = readPr(flagValue(flags, 'pr'));
  const head = readHash(flagValue(flags, 'head'), 'head');
  const base = readHash(flagValue(flags, 'base'), 'base');
  const failure = readRequiredText(flagValue(flags, 'failure'), 'failure');
  const paths = statePaths();
  const now = new Date();
  // runId has second precision; a new start right after report in the same
  // second must not reuse a finalized run file, so step the stamp forward.
  let runId;
  for (let offset = 0; ; offset++) {
    const stamp = new Date(now.getTime() + offset * 1000).toISOString().slice(0, 19).replace(/[-:]/g, '') + 'Z';
    runId = 'pr' + pr + '-' + stamp;
    if (!existsSync(join(paths.runs, runId + '.json'))) break;
  }
  const branch = goalBranch(runId);
  mkdirSync(paths.home, {recursive: true});
  const state = {
    version: VERSION,
    runId,
    pr,
    sourceHead: head,
    base,
    branch,
    createdAt: now.toISOString(),
    status: 'active',
    failure,
    cycles: [],
    attemptsUsed: 0,
    stop: null,
    reportUrl: null,
  };
  try {
    writeFileSync(paths.current, JSON.stringify(state, null, 2) + '\n', {flag: 'wx'});
  } catch (error) {
    if (error && error.code === 'EEXIST') {
      throw new SafeError('Уже есть активная или незавершённая петля; сначала завершите её через report');
    }
    throw error;
  }
  return {
    code: 0,
    json: {ok: true, runId, branch, status: 'active', attemptsUsed: 0},
    line: 'start: запуск ' + runId + ' активен, ветка ' + branch,
  };
}

function isValidManifestPath(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 240) return false;
  // Keep the email-shaped rejection independent from the character allowlist.
  if (EMAIL_LIKE.test(raw)) return false;
  if (!/^[\p{L}\p{N}._/-]+$/u.test(raw)) return false;
  if (raw.startsWith('/') || raw.endsWith('/')) return false;
  const segments = raw.split('/');
  if (!segments.every(segment => segment.length > 0 && segment !== '.' && segment !== '..')) return false;
  return !isAbsolute(raw);
}

function checkManifestPath(raw) {
  check(typeof raw === 'string' && raw.length > 0, 'Пустой путь в manifest');
  check(isValidManifestPath(raw), 'Недопустимый путь в manifest');
  return raw;
}

function renderPath(raw) {
  return isValidManifestPath(raw) ? '`' + raw + '`' : HIDDEN_PATH;
}

function renderPathList(values) {
  if (!Array.isArray(values) || values.length === 0) return null;
  return values.map(renderPath).join(', ');
}

function parseManifest(text) {
  const normalized = text.replace(/\r\n/g, '\n');
  const trimmed = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
  if (trimmed.length === 0) throw new SafeError('Manifest пуст');
  const rows = [];
  for (const line of trimmed.split('\n')) {
    check(line.length > 0, 'Некорректная строка manifest');
    const parts = line.split('\t');
    check(parts.length >= 2, 'Некорректная строка manifest');
    const parsed = /^([ACDMRTUXB])(\d{1,3})?(?![\s\S])/.exec(parts[0]);
    check(parsed, 'Неизвестный статус в manifest');
    const status = parsed[1];
    check(GIT_STATUSES.includes(status), 'Неизвестный статус в manifest');
    if (parsed[2] !== undefined) {
      check((status === 'R' || status === 'C') && Number(parsed[2]) <= 100, 'Некорректный статус в manifest');
    }
    const paths = parts.slice(1);
    check(paths.length === (status === 'R' || status === 'C' ? 2 : 1), 'Некорректное число путей в строке manifest');
    for (const path of paths) checkManifestPath(path);
    rows.push({status, paths});
  }
  return rows;
}

function isForbiddenPath(path) {
  return FORBIDDEN_PREFIXES.some(prefix => path.startsWith(prefix));
}

function isTestPath(path) {
  return TEST_FILE.test(path);
}

function pathKind(path, status) {
  if (isForbiddenPath(path)) return 'forbidden';
  if (isTestPath(path)) {
    return status === 'M' || NEW_TEST_STATUSES.includes(status)
      || WEAKENING_STATUSES.includes(status) ? 'test' : 'forbidden';
  }
  if (APP_STATUSES.includes(status) && APP_DIRS.some(dir => path.startsWith(dir) && path.length > dir.length)) {
    return 'app';
  }
  return 'forbidden';
}

function evaluateManifest(rows) {
  const files = [];
  const testFiles = [];
  let forbidden = false;
  let addedTest = false;
  let removedTest = false;
  for (const {status, paths} of rows) {
    for (const path of paths) {
      const kind = pathKind(path, status);
      if (kind === 'forbidden') forbidden = true;
      if (kind === 'test' && status === 'M') testFiles.push(path);
    }
    if (status === 'R' || status === 'C') files.push(paths[1]);
    else files.push(paths[0]);
    if (paths.some(path => pathKind(path, status) === 'test')) {
      if (NEW_TEST_STATUSES.includes(status)) addedTest = true;
      if (WEAKENING_STATUSES.includes(status)) removedTest = true;
    }
  }
  const uniqueTests = [...new Set(testFiles)];
  if (forbidden) return {verdict: 'forbidden-path', files, testFiles: uniqueTests};
  if (addedTest) return {verdict: 'new-test', files, testFiles: uniqueTests};
  if (removedTest) return {verdict: 'weakening', files, testFiles: uniqueTests};
  return {verdict: 'allowed', files, testFiles: uniqueTests};
}

function gateError(code, message = code) {
  return new LoopError(message, 1, {ok: false, error: code});
}

function requiredGateText(flags, name) {
  try {
    return readRequiredText(flagValue(flags, name), name);
  } catch {
    throw gateError(name + '_required');
  }
}

function normalizePatchPath(raw) {
  let value = String(raw).split('\t')[0];
  if (value === '/dev/null') return null;
  if (value.startsWith('a/') || value.startsWith('b/')) value = value.slice(2);
  return value;
}

function parseUnifiedPatch(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const files = [];
  let current = null;
  let hunk = null;
  let oldLeft = 0;
  let newLeft = 0;
  const startFile = () => {
    current = {oldPath: null, newPath: null, hunks: []};
    files.push(current);
    hunk = null;
  };
  for (const line of lines) {
    if (hunk && (oldLeft > 0 || newLeft > 0)) {
      if (line.startsWith('\\')) continue;
      if (line.startsWith('+')) {
        if (newLeft <= 0) return null;
        hunk.added.push(line.slice(1));
        newLeft--;
        continue;
      }
      if (line.startsWith('-')) {
        if (oldLeft <= 0) return null;
        hunk.removed.push(line.slice(1));
        oldLeft--;
        continue;
      }
      if (line.startsWith(' ') || line === '') {
        if (oldLeft <= 0 || newLeft <= 0) return null;
        oldLeft--;
        newLeft--;
        continue;
      }
      return null;
    }
    if (line.startsWith('diff --git ')) {
      startFile();
      const match = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
      if (match) {
        current.oldPath = normalizePatchPath(match[1]);
        current.newPath = normalizePatchPath(match[2]);
      }
      continue;
    }
    if (line.startsWith('--- ')) {
      if (!current || current.hunks.length > 0) startFile();
      current.oldPath = normalizePatchPath(line.slice(4));
      continue;
    }
    if (line.startsWith('+++ ')) {
      if (!current) startFile();
      current.newPath = normalizePatchPath(line.slice(4));
      continue;
    }
    if (line.startsWith('@@ ')) {
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!match || !current) return null;
      oldLeft = match[2] === undefined ? 1 : Number(match[2]);
      newLeft = match[4] === undefined ? 1 : Number(match[4]);
      hunk = {removed: [], added: []};
      current.hunks.push(hunk);
    }
  }
  if (oldLeft > 0 || newLeft > 0) return null;
  return files;
}

// Existing tests cannot be proven safe by lexical inspection: mocks, fixtures,
// aliases and custom throws are indistinguishable from harmless text. Every
// change to an existing test is therefore only a proposal (new-test/weakening).
function analyzeTestPatch(patchText, testFiles) {
  const files = parseUnifiedPatch(patchText);
  if (!files) throw gateError('patch_required', 'Флаг --patch требует корректный unified diff');
  const byPath = new Map();
  for (const file of files) {
    if (file.oldPath !== null && file.newPath !== null && file.oldPath !== file.newPath) {
      throw gateError('patch_required', 'Флаг --patch содержит неоднозначный oldPath/newPath');
    }
    const path = file.newPath ?? file.oldPath;
    if (typeof path !== 'string' || path.length === 0) {
      throw gateError('patch_required', 'Флаг --patch требует путь файла');
    }
    try {
      checkManifestPath(path);
    } catch {
      throw gateError('patch_required', 'Флаг --patch содержит недопустимый путь файла');
    }
    if (!testFiles.includes(path)) {
      throw gateError('patch_required', 'Флаг --patch содержит путь вне изменённых существующих тестов');
    }
    if (file.hunks.length === 0) {
      throw gateError('patch_required', 'Флаг --patch содержит пустые hunks');
    }
    if (!byPath.has(path)) byPath.set(path, []);
    byPath.get(path).push(...file.hunks);
  }
  if (byPath.size !== testFiles.length || testFiles.some(path => !byPath.has(path))) {
    throw gateError('patch_required', 'Флаг --patch требует unified diff для каждого изменённого теста');
  }
  let weakening = false;
  let newTest = false;
  for (const path of testFiles) {
    for (const hunk of byPath.get(path)) {
      if (hunk.removed.length > 0) weakening = true;
      else if (hunk.added.length > 0) newTest = true;
      else throw gateError('patch_required', 'Флаг --patch требует фактические изменения для каждого изменённого теста');
    }
  }
  if (weakening) return {verdict: 'weakening'};
  if (newTest) return {verdict: 'new-test'};
  return {verdict: 'allowed'};
}

// Shared by gate and check so both apply the same default-deny allowlist:
// app code is allowed; any modification of an existing test is a proposal that
// stops as new-test or weakening and never changes state.
function gateOptions(flags) {
  const rows = parseManifest(readInput(flagValue(flags, 'changes'), 'Файл manifest'));
  const evaluated = evaluateManifest(rows);
  const result = {
    ...evaluated,
    allowed: evaluated.verdict === 'allowed',
    reviewRequired: false,
    correctionFiles: [],
    strictness: null,
  };
  if (evaluated.verdict !== 'allowed') return result;
  const hasPatch = Object.prototype.hasOwnProperty.call(flags, 'patch');
  if (evaluated.testFiles.length === 0) {
    if (!hasPatch) return result;
    let patchText;
    try {
      patchText = readInput(flagValue(flags, 'patch'), 'Файл patch');
    } catch {
      throw gateError('patch_required');
    }
    const analysis = analyzeTestPatch(patchText, []);
    result.verdict = analysis.verdict;
    result.allowed = analysis.verdict === 'allowed';
    return result;
  }
  const strictness = requiredGateText(flags, 'strictness');
  let patchText;
  try {
    patchText = readInput(flagValue(flags, 'patch'), 'Файл patch');
  } catch {
    throw gateError('patch_required');
  }
  const analysis = analyzeTestPatch(patchText, evaluated.testFiles);
  result.verdict = analysis.verdict;
  result.allowed = analysis.verdict === 'allowed';
  result.strictness = strictness;
  return result;
}

function gatePublic(result) {
  if (result.allowed) return {ok: true, verdict: 'allowed'};
  return {ok: false, verdict: result.verdict};
}

function commandGate(flags) {
  ensureFlags(flags, ['changes', 'patch', 'strictness']);
  const gate = gateOptions(flags);
  if (!gate.allowed) {
    return {code: 2, json: gatePublic(gate), line: 'gate: ' + gate.verdict};
  }
  return {code: 0, json: gatePublic(gate), line: 'gate: ' + gate.verdict};
}

function validateSuite(value, name) {
  check(isObject(value), 'Наблюдение: ' + name + ' должен быть объектом');
  check(exactKeys(value, SUITE_KEYS), 'Наблюдение: недопустимый состав полей ' + name);
  check(STATES.includes(value.state), 'Наблюдение: недопустимый state у ' + name);
  check(value.conclusion === null || CONCLUSIONS.includes(value.conclusion), 'Наблюдение: недопустимый conclusion у ' + name);
  check(value.verdict === null || VERDICTS.includes(value.verdict), 'Наблюдение: недопустимый verdict у ' + name);
  check(Number.isInteger(value.results) && value.results >= 0, 'Наблюдение: недопустимый results у ' + name);
  check(Number.isInteger(value.failed) && value.failed >= 0 && value.failed <= value.results, 'Наблюдение: недопустимый failed у ' + name);
  check(value.failureKind === null || FAILURE_KINDS.includes(value.failureKind), 'Наблюдение: недопустимый failureKind у ' + name);
  check(Array.isArray(value.problems) && value.problems.length <= MAX_PROBLEMS, 'Наблюдение: недопустимый problems у ' + name);
  for (const problem of value.problems) {
    check(isObject(problem) && exactKeys(problem, ['label', 'outcomes']), 'Наблюдение: недопустимый problem у ' + name);
    check(typeof problem.label === 'string' && LABEL.test(problem.label), 'Наблюдение: недопустимая метка проблемы у ' + name);
    check(Array.isArray(problem.outcomes) && problem.outcomes.length >= 1 && problem.outcomes.length <= 2, 'Наблюдение: недопустимые outcomes у ' + name);
    problem.outcomes.forEach((line, index) => {
      check(typeof line === 'string' && OUTCOME_LINES[index].test(line), 'Наблюдение: недопустимый исход у ' + name);
    });
  }
  return value;
}

function validateObservation(observation, revision) {
  check(isObject(observation), 'Наблюдение должно быть JSON-объектом');
  check(exactKeys(observation, OBSERVATION_KEYS), 'Наблюдение: недопустимый состав полей верхнего уровня');
  check(typeof observation.revision === 'string' && HASH.test(observation.revision), 'Наблюдение: недопустимый revision');
  check(observation.revision === revision, 'Наблюдение: revision не совпадает с проверяемой ревизией');
  validateSuite(observation.node, 'node');
  validateSuite(observation.playwright, 'playwright');
  return observation;
}

// Green requires failureKind none, failed 0 and only successfully retried
// problems (WARNING). Red requires failureKind tests backed by actual residual
// failed problems whose count matches failed. Everything else is untrusted.
function outcomeNames(problem) {
  if (!problem || !Array.isArray(problem.outcomes) || problem.outcomes.length < 1 || problem.outcomes.length > 2) return null;
  const names = [];
  for (let index = 0; index < problem.outcomes.length; index++) {
    const line = problem.outcomes[index];
    const prefix = (index + 1) + ': ';
    if (typeof line !== 'string' || !line.startsWith(prefix)) return null;
    const name = line.slice(prefix.length);
    if (!OUTCOMES.includes(name)) return null;
    names.push(name);
  }
  return names;
}

function suiteOutcomes(suite) {
  if (!Array.isArray(suite.problems)) return null;
  const names = suite.problems.map(outcomeNames);
  if (names.some(list => list === null)) return null;
  return names;
}

function residualProblems(names) {
  return names.filter(list => list[list.length - 1] !== 'passed');
}

function classifySuite(suite) {
  if (!isObject(suite)) return 'untrusted';
  const names = suiteOutcomes(suite);
  if (names === null) return 'untrusted';
  if (!Number.isInteger(suite.results) || !Number.isInteger(suite.failed)) return 'untrusted';
  if (suite.results < 0 || suite.failed < 0 || suite.failed > suite.results || names.length > suite.results) return 'untrusted';
  // A problem is a test that failed an attempt first; a passed first attempt is never retried or reported.
  if (!names.every(list => list[0] !== 'passed')) return 'untrusted';
  const residual = residualProblems(names);
  if (suite.state === 'completed' && suite.conclusion === 'success'
    && (suite.verdict === 'PASS' || suite.verdict === 'WARNING')
    && suite.failureKind === 'none' && suite.failed === 0) {
    if (residual.length !== 0) return 'untrusted';
    if (suite.verdict === 'PASS') return names.length === 0 ? 'green' : 'untrusted';
    if (suite.verdict === 'WARNING' && names.length > 0
      && names.every(list => list.length === 2 && list[1] === 'passed')) return 'green';
    return 'untrusted';
  }
  if (suite.state === 'completed' && suite.conclusion === 'failure' && suite.verdict === 'FAIL'
    && suite.failureKind === 'tests' && suite.failed > 0) {
    if (residual.length !== suite.failed) return 'untrusted';
    if (!residual.every(list => FAILED_FINAL_OUTCOMES.includes(list[list.length - 1]))) return 'untrusted';
    return 'red';
  }
  return 'untrusted';
}

function classifyObservation(observation) {
  if (PENDING_STATES.includes(observation.node.state) || PENDING_STATES.includes(observation.playwright.state)) {
    return {kind: 'pending'};
  }
  const node = classifySuite(observation.node);
  const playwright = classifySuite(observation.playwright);
  if (node === 'untrusted' || playwright === 'untrusted') return {kind: 'untrusted'};
  if (node === 'green' && playwright === 'green') return {kind: 'success'};
  return {kind: 'fail'};
}

function displayValue(value) {
  return value === null || value === undefined ? 'null' : String(value);
}

function failureKindLabel(value) {
  return typeof value === 'string' && value.length > 0 ? value : value === null ? 'null' : 'отсутствует';
}

function missingDataForSuite(suite) {
  const missing = [];
  if (suite.state === 'missing') missing.push('результат workflow отсутствует (state missing)');
  else if (suite.state !== 'completed') missing.push('нет завершённого результата (state ' + suite.state + ')');
  if (suite.conclusion === null) missing.push('conclusion отсутствует');
  else if (suite.conclusion !== 'success' && suite.conclusion !== 'failure') {
    missing.push('нет достоверного conclusion (conclusion ' + suite.conclusion + ')');
  }
  if (suite.verdict === null) missing.push('verdict отсутствует');
  if (suite.state === 'completed' && suite.conclusion === 'success' && suite.verdict === 'FAIL') {
    missing.push('conclusion success не согласован с verdict FAIL');
  }
  if (suite.state === 'completed' && suite.conclusion === 'failure' && suite.verdict === 'PASS') {
    missing.push('conclusion failure не согласован с verdict PASS');
  }
  if (suite.state === 'completed' && suite.conclusion === 'failure' && suite.verdict === 'WARNING') {
    missing.push('conclusion failure не согласован с verdict WARNING');
  }
  if (suite.state === 'completed' && suite.conclusion === 'success' && suite.verdict === null) {
    missing.push('нет verdict PASS или WARNING для успешного conclusion');
  }
  if (suite.state === 'completed' && suite.conclusion === 'failure' && suite.verdict === null) {
    missing.push('нет verdict FAIL для сбоя');
  }
  const kind = suite.failureKind;
  const names = suiteOutcomes(suite);
  if (kind === null || kind === undefined) missing.push('failureKind отсутствует');
  else if (!FAILURE_KINDS.includes(kind)) missing.push('недопустимый failureKind ' + displayValue(kind));
  if (names === null) {
    missing.push('problems недосказаны: нет корректных outcomes');
  } else {
    if (!Number.isInteger(suite.results) || !Number.isInteger(suite.failed)) {
      missing.push('results/failed отсутствуют');
    } else if (names.length > suite.results) {
      missing.push('число problems (' + names.length + ') больше results (' + suite.results + ')');
    }
    const firstPassed = names.some(list => list[0] === 'passed');
    if (suite.state === 'completed' && suite.conclusion === 'success'
      && (suite.verdict === 'PASS' || suite.verdict === 'WARNING')) {
      if (kind !== 'none') missing.push('failureKind ' + failureKindLabel(kind) + ' не согласован с успешным conclusion');
      if (suite.failed !== 0) missing.push('failed ' + displayValue(suite.failed) + ' не согласован с успешным conclusion');
      if (firstPassed) missing.push('problem с первым исходом passed не является падением или повтором');
      const residual = residualProblems(names).length;
      if (residual !== 0) missing.push('окончательно упавших problems: ' + residual + ' при failed ' + displayValue(suite.failed));
      if (suite.verdict === 'PASS' && names.length > 0) missing.push('PASS с problems не согласован');
      if (suite.verdict === 'WARNING'
        && (names.length === 0 || !names.every(list => list.length === 2 && list[1] === 'passed'))) {
        missing.push('WARNING не подтверждён успешным повтором (1: <сбой> | 2: passed)');
      }
    }
    if (suite.state === 'completed' && suite.conclusion === 'failure' && suite.verdict === 'FAIL') {
      if (kind !== 'tests') missing.push('failureKind ' + failureKindLabel(kind) + ' не подтверждает падение тестов (нужен tests)');
      if (!(Number.isInteger(suite.failed) && suite.failed > 0)) {
        missing.push('failed ' + displayValue(suite.failed) + ': нет фактического падения теста');
      } else if (names !== null) {
        const residual = residualProblems(names);
        if (residual.length !== suite.failed) {
          missing.push('окончательно упавших problems (' + residual.length + ') не столько же, сколько failed (' + suite.failed + ')');
        }
        if (firstPassed) missing.push('problem с первым исходом passed не является падением или повтором');
        if (residual.some(list => !FAILED_FINAL_OUTCOMES.includes(list[list.length - 1]))) {
          missing.push('окончательный исход problem не подтверждает падение');
        }
      }
    }
  }
  if (missing.length === 0) {
    missing.push('нет достоверного результата: state ' + suite.state + ', conclusion '
      + displayValue(suite.conclusion) + ', verdict ' + displayValue(suite.verdict)
      + ', failureKind ' + failureKindLabel(kind) + ', results ' + displayValue(suite.results)
      + ', failed ' + displayValue(suite.failed));
  }
  return missing;
}

function untrustedDetails(observation) {
  const details = [];
  for (const name of ['node', 'playwright']) {
    const suite = observation[name];
    if (classifySuite(suite) !== 'untrusted') continue;
    details.push({
      suite: name,
      title: SUITE_TITLES[name],
      state: suite.state,
      conclusion: suite.conclusion,
      verdict: suite.verdict,
      failureKind: suite.failureKind ?? null,
      missing: missingDataForSuite(suite),
    });
  }
  return details;
}

function describeUntrusted(detail) {
  return detail.title + ': state ' + detail.state + ', conclusion ' + displayValue(detail.conclusion)
    + ', verdict ' + displayValue(detail.verdict) + ', failureKind ' + failureKindLabel(detail.failureKind)
    + '; отсутствуют или несогласованы данные: ' + detail.missing.join('; ');
}

function redResidualFailures(observation) {
  const entries = [];
  for (const name of ['node', 'playwright']) {
    const suite = observation[name];
    if (classifySuite(suite) !== 'red') continue;
    entries.push({
      suite: name,
      title: SUITE_TITLES[name],
      state: suite.state,
      conclusion: suite.conclusion,
      verdict: suite.verdict,
      failureKind: suite.failureKind,
      problems: suite.problems,
    });
  }
  return entries;
}

function gateRecord(gate) {
  return {
    verdict: gate.verdict,
    reviewRequired: gate.reviewRequired === true,
    testFiles: [...gate.testFiles],
    correctionFiles: [...gate.correctionFiles],
    strictness: gate.strictness,
  };
}

function commandCheck(flags) {
  ensureFlags(flags, ['revision', 'diagnosis', 'summary', 'changes', 'patch', 'strictness', 'obs']);
  const paths = statePaths();
  return withStateLock(paths, () => {
    const state = loadCurrent(paths);
    check(state.status === 'active', 'Проверка доступна только для активной петли');
    const revision = readHash(flagValue(flags, 'revision'), 'revision');
    const diagnosis = readRequiredText(flagValue(flags, 'diagnosis'), 'diagnosis');
    const summary = readRequiredText(flagValue(flags, 'summary'), 'summary');
    const gate = gateOptions(flags);
    if (!gate.allowed) {
      const message = 'Изменения не разрешены: ' + gate.verdict;
      throw new LoopError(message, 2, {...gatePublic(gate), error: message});
    }
    const rawObservation = readInput(flagValue(flags, 'obs'), 'Файл наблюдения');
    let observation;
    try {
      observation = JSON.parse(rawObservation);
    } catch {
      throw new SafeError('Файл наблюдения не является корректным JSON');
    }
    validateObservation(observation, revision);
    const classification = classifyObservation(observation);
    if (classification.kind === 'pending') {
      // queued/in_progress is not a check result: no cycle and no state change.
      return {
        code: 1,
        json: {ok: false, outcome: 'pending'},
        line: 'check: pending — проверка ещё не завершена, состояние не изменено',
      };
    }
    const observedCheck = {node: observation.node, playwright: observation.playwright};
    const at = new Date().toISOString();
    if (classification.kind === 'untrusted') {
      const details = untrustedDetails(observation);
      const reason = details.map(describeUntrusted).join(' | ');
      state.cycles.push({
        counted: false,
        outcome: 'untrusted',
        diagnosis,
        summary,
        files: gate.files,
        revision,
        check: observedCheck,
        gate: gateRecord(gate),
        reason,
      });
      state.attemptsUsed = countAttempts(state);
      state.status = 'stopped';
      state.stop = {reason: 'untrusted', at, missingData: details};
      saveState(paths, state);
      return {
        code: 0,
        json: {ok: true, outcome: 'untrusted', attemptsUsed: state.attemptsUsed, status: state.status, stopReason: 'untrusted'},
        line: 'check: untrusted, попыток ' + state.attemptsUsed + ', статус stopped',
      };
    }
    const outcome = classification.kind;
    state.cycles.push({
      counted: true,
      outcome,
      diagnosis,
      summary,
      files: gate.files,
      revision,
      check: observedCheck,
      gate: gateRecord(gate),
    });
    state.attemptsUsed = countAttempts(state);
    if (outcome === 'success') {
      state.status = 'stopped';
      state.stop = {reason: 'success', at};
    } else if (state.attemptsUsed >= MAX_ATTEMPTS) {
      state.status = 'stopped';
      state.stop = {reason: 'exhausted', at, residualFailures: redResidualFailures(observation)};
    } else {
      state.status = 'active';
      state.stop = null;
    }
    saveState(paths, state);
    const stopReason = state.stop ? state.stop.reason : null;
    return {
      code: 0,
      json: {ok: true, outcome, attemptsUsed: state.attemptsUsed, status: state.status, stopReason},
      line: 'check: ' + outcome + ', попыток ' + state.attemptsUsed + ', статус ' + state.status,
    };
  });
}

function optionalCleanFlag(flags, name) {
  if (!Object.prototype.hasOwnProperty.call(flags, name)) return undefined;
  return readRequiredText(flags[name], name);
}

function commandStop(flags) {
  ensureFlags(flags, ['reason', 'scenario', 'expected', 'proposal', 'detail']);
  const paths = statePaths();
  return withStateLock(paths, () => {
    const state = loadCurrent(paths);
    check(state.status === 'active', 'Остановка доступна только для активной петли');
    const reason = flagValue(flags, 'reason');
    check(STOP_COMMAND_REASONS.includes(reason), 'Недопустимая причина остановки');
    const scenario = optionalCleanFlag(flags, 'scenario');
    const expected = optionalCleanFlag(flags, 'expected');
    const proposal = optionalCleanFlag(flags, 'proposal');
    const detail = optionalCleanFlag(flags, 'detail');
    if (reason === 'new-test') {
      check(scenario && expected, 'Для остановки new-test нужны --scenario и --expected');
    }
    if (reason === 'weakening') check(proposal, 'Для остановки weakening нужен --proposal');
    if (reason === 'outside-authority') check(detail, 'Для остановки outside-authority нужен --detail');
    const stop = {reason, at: new Date().toISOString()};
    for (const [name, value] of Object.entries({scenario, expected, proposal, detail})) {
      if (value !== undefined) stop[name] = value;
    }
    state.status = 'stopped';
    state.stop = stop;
    saveState(paths, state);
    return {
      code: 0,
      json: {ok: true, status: 'stopped', stopReason: reason},
      line: 'stop: ' + reason + ', статус stopped',
    };
  });
}

function residualFailures(state) {
  const cycles = Array.isArray(state.cycles) ? state.cycles : [];
  const rows = [];
  const stop = state.stop;
  if (stop && stop.reason === 'exhausted' && Array.isArray(stop.residualFailures)) {
    for (const entry of stop.residualFailures) {
      if (!isObject(entry)) continue;
      const title = SUITE_TITLES[entry.suite] || 'Набор';
      const problems = Array.isArray(entry.problems) ? entry.problems : [];
      for (const problem of problems) {
        const outcomes = outcomeNames(problem);
        if (!outcomes || outcomes[outcomes.length - 1] === 'passed') continue;
        rows.push(title + ': ' + renderProblem(problem));
      }
    }
    return rows;
  }
  const last = cycles.length ? cycles[cycles.length - 1] : null;
  if (!last || last.outcome === 'success' || last.outcome === 'untrusted') return rows;
  for (const [name, title] of [['node', 'Node.js'], ['playwright', 'Playwright']]) {
    const suite = last.check && last.check[name];
    if (!suite || !Array.isArray(suite.problems)) continue;
    for (const problem of suite.problems) {
      const outcomes = outcomeNames(problem);
      if (!outcomes || outcomes[outcomes.length - 1] === 'passed') continue;
      rows.push(title + ': ' + renderProblem(problem));
    }
  }
  return rows;
}

function renderProblem(problem) {
  if (!isObject(problem)) return HIDDEN_LABEL;
  const label = typeof problem.label === 'string' && LABEL.test(problem.label) ? problem.label : HIDDEN_LABEL;
  const outcomes = Array.isArray(problem.outcomes) && problem.outcomes.length > 0
    ? problem.outcomes.map((line, index) => typeof line === 'string' && OUTCOME_LINES[index]?.test(line) ? line : 'скрыто')
    : ['скрыто'];
  return label + ': ' + outcomes.join(' | ');
}

function renderUntrustedDetail(detail) {
  if (typeof detail === 'string') return renderText(detail);
  if (!isObject(detail)) return 'недостоверный результат';
  const title = typeof detail.title === 'string' ? detail.title : 'Набор';
  const state = typeof detail.state === 'string' ? detail.state : 'неизвестно';
  const missing = Array.isArray(detail.missing) ? detail.missing.filter(item => typeof item === 'string').join('; ') : 'не указаны';
  return renderText(title + ': state ' + state + ', conclusion ' + displayValue(detail.conclusion)
    + ', verdict ' + displayValue(detail.verdict) + ', failureKind ' + failureKindLabel(detail.failureKind)
    + '; отсутствуют или несогласованы данные: ' + missing);
}

function renderReport(state) {
  const lines = [];
  const cycles = Array.isArray(state.cycles) ? state.cycles : [];
  const stop = state.stop && typeof state.stop === 'object' ? state.stop : {};
  const rawReason = typeof stop.reason === 'string' ? stop.reason : 'unknown';
  const reason = Object.prototype.hasOwnProperty.call(STOP_REASONS, rawReason) ? rawReason : 'unknown';
  lines.push('# Итоговый отчёт петли /goal');
  lines.push('');
  lines.push('## Метаданные');
  lines.push('');
  lines.push('- runId: ' + state.runId);
  lines.push('- Исходный PR: #' + state.pr);
  lines.push('- sourceHead: ' + state.sourceHead);
  lines.push('- base: ' + state.base);
  lines.push('- branch: ' + state.branch);
  lines.push('- Начало: ' + (typeof state.createdAt === 'string' ? state.createdAt : 'не указано'));
  lines.push('- Остановка: ' + (typeof stop.at === 'string' ? stop.at : 'не указана'));
  lines.push('- Статус: finalized');
  lines.push('');
  lines.push('## Исходная причина падения');
  lines.push('');
  lines.push(renderText(state.failure));
  lines.push('');
  lines.push('## Попытки');
  lines.push('');
  if (cycles.length === 0) lines.push('Попыток нет.');
  cycles.forEach((cycle, index) => {
    if (!cycle || typeof cycle !== 'object') return;
    lines.push('### Попытка ' + (index + 1));
    lines.push('');
    lines.push('- Признак: ' + (cycle.counted === true ? 'учтена' : 'не засчитана'));
    lines.push('- Диагноз: ' + renderText(cycle.diagnosis));
    lines.push('- Изменения: ' + renderText(cycle.summary));
    lines.push('- Файлы: ' + (renderPathList(cycle.files) ?? 'нет'));
    lines.push('- Ревизия: ' + cycle.revision);
    lines.push('- Итог проверки: ' + cycle.outcome);
    const gate = cycle.gate && typeof cycle.gate === 'object' ? cycle.gate : null;
    const testFiles = gate ? renderPathList(gate.testFiles) : null;
    const correctionFiles = gate ? renderPathList(gate.correctionFiles) : null;
    if (gate) {
      if (testFiles) lines.push('- Изменённые существующие тесты: ' + testFiles);
      if (correctionFiles) lines.push('- Предложенные исправления существующих тестов: ' + correctionFiles);
      lines.push('- Вердикт проверки полномочий: ' + renderText(gate.verdict));
      if (gate.reviewRequired === true || gate.verdict === 'test-correction') {
        lines.push('- Статус ревью: отклонённая правка существующего теста требует решения владельца (reviewRequired: true)');
      }
      if (testFiles || correctionFiles || gate.strictness !== null && gate.strictness !== undefined) {
        lines.push('- Оценка строгости (--strictness): ' + renderText(gate.strictness || 'не указана'));
      }
    }
    if (cycle.outcome === 'untrusted') {
      lines.push('- Причина недостоверного результата: ' + renderText(typeof cycle.reason === 'string' ? cycle.reason : 'недостоверный результат'));
    }
    for (const [name, title] of [['node', 'Node.js'], ['playwright', 'Playwright']]) {
      const suite = cycle.check && cycle.check[name];
      if (!suite || typeof suite !== 'object') continue;
      const problems = Array.isArray(suite.problems) ? suite.problems : [];
      lines.push('- ' + title + ': state ' + suite.state + ', conclusion ' + suite.conclusion
        + ', verdict ' + suite.verdict + ', failureKind ' + failureKindLabel(suite.failureKind)
        + ', results ' + suite.results + ', failed ' + suite.failed + ', problems ' + problems.length);
      for (const problem of problems) {
        lines.push('  - ' + renderProblem(problem));
      }
    }
    lines.push('');
  });
  lines.push('## Причина остановки');
  lines.push('');
  lines.push(reason + ' — ' + (STOP_REASONS[reason] || 'петля остановлена'));
  if (reason === 'untrusted') {
    lines.push('');
    const missing = Array.isArray(stop.missingData) ? stop.missingData : [];
    if (missing.length === 0) {
      lines.push('Отсутствующие данные: не указаны.');
    } else {
      lines.push('Отсутствующие данные:');
      lines.push('');
      for (const detail of missing) {
        lines.push('- ' + renderUntrustedDetail(detail));
      }
    }
  }
  lines.push('');
  if (reason === 'untrusted') {
    const missing = Array.isArray(stop.missingData) ? stop.missingData : [];
    const lastUntrusted = [...cycles].reverse().find(cycle => cycle && cycle.outcome === 'untrusted');
    const reasonParts = missing.map(detail => renderUntrustedDetail(detail));
    if (reasonParts.length === 0 && lastUntrusted && typeof lastUntrusted.reason === 'string') {
      reasonParts.push(renderText(lastUntrusted.reason));
    }
    lines.push('## Недостоверный результат');
    lines.push('');
    lines.push('Причина: ' + (reasonParts.length ? reasonParts.join(' | ') : 'проверка не дала достоверного результата'));
    lines.push('');
    lines.push('Данные наблюдения:');
    if (lastUntrusted && lastUntrusted.check) {
      for (const [name, title] of [['node', 'Node.js'], ['playwright', 'Playwright']]) {
        const suite = lastUntrusted.check[name];
        if (!suite || typeof suite !== 'object') continue;
        const missingHere = classifySuite(suite) === 'untrusted'
          ? missingDataForSuite(suite) : ['нет — набор достоверен'];
        lines.push('- ' + title + ': state ' + suite.state + ', conclusion ' + displayValue(suite.conclusion)
          + ', verdict ' + displayValue(suite.verdict) + ', failureKind ' + failureKindLabel(suite.failureKind)
          + '; отсутствуют или несогласованы данные: ' + missingHere.join('; '));
      }
    } else {
      for (const detail of missing) {
        lines.push('- ' + renderUntrustedDetail(detail));
      }
    }
    lines.push('');
  }
  const reviewCycles = [];
  cycles.forEach((cycle, index) => {
    if (cycle && cycle.gate && cycle.gate.verdict === 'test-correction') reviewCycles.push({cycle, index});
  });
  if (reviewCycles.length > 0) {
    lines.push('## Требует ревью владельца');
    lines.push('');
    for (const {cycle, index} of reviewCycles) {
      lines.push('- Попытка ' + (index + 1) + ': требует ревью владельца');
      const reviewPaths = renderPathList(cycle.gate.testFiles);
      const correctionPaths = renderPathList(cycle.gate.correctionFiles);
      if (reviewPaths) lines.push('  - Файлы изменённых существующих тестов: ' + reviewPaths);
      if (correctionPaths) lines.push('  - Предложенные исправления существующих тестов: ' + correctionPaths);
      lines.push('  - Код проверки полномочий: test-correction');
      lines.push('  - Оценка строгости (--strictness): ' + renderText(cycle.gate.strictness || 'не указана'));
    }
    lines.push('');
  }
  if (reason === 'new-test') {
    lines.push('## Предложение нового теста');
    lines.push('');
    lines.push('Сценарий: ' + renderText(typeof stop.scenario === 'string' ? stop.scenario : 'не указан'));
    lines.push('Ожидаемый результат: ' + renderText(typeof stop.expected === 'string' ? stop.expected : 'не указан'));
    lines.push('');
    lines.push('Код причины остановки: new-test');
    lines.push('');
  }
  if (reason === 'weakening') {
    lines.push('## Предложение ослабить проверку');
    lines.push('');
    lines.push('Предложение: ' + renderText(typeof stop.proposal === 'string' ? stop.proposal : 'не указано'));
    lines.push('');
    lines.push('Код причины остановки: weakening');
    lines.push('');
  }
  lines.push('## Остаточные падения');
  lines.push('');
  if (reason === 'untrusted') {
    lines.push('Остаточные падения не определены: проверка не дала достоверного результата.');
  } else {
    const residual = residualFailures(state);
    if (residual.length === 0) lines.push('Остаточных падений нет.');
    for (const row of residual) lines.push('- ' + row);
  }
  lines.push('');
  lines.push('## Открытые вопросы');
  lines.push('');
  const detail = typeof stop.detail === 'string' ? renderText(stop.detail) : '';
  if (detail) lines.push('- ' + detail);
  else lines.push('Открытых вопросов нет.');
  lines.push('');
  return lines.join('\n');
}

function renderDescription(state, reportPath) {
  const cycles = Array.isArray(state.cycles) ? state.cycles : [];
  const stop = state.stop && typeof state.stop === 'object' ? state.stop : {};
  const rawReason = typeof stop.reason === 'string' ? stop.reason : 'unknown';
  const reason = Object.prototype.hasOwnProperty.call(STOP_REASONS, rawReason) ? rawReason : 'unknown';
  const branch = goalBranch(state.runId);
  const lines = [];
  lines.push('# Draft PR /goal: исходный PR #' + state.pr + ' — ' + reason);
  lines.push('');
  lines.push('- Использовано попыток: ' + countAttempts(state) + ' из ' + MAX_ATTEMPTS);
  lines.push('- Причина остановки: ' + reason);
  lines.push('- Голова ветки (SHA): ' + BRANCH_HEAD_MARKER);
  lines.push('- Итоговые статусы на последней проверке:');
  const last = cycles.length ? cycles[cycles.length - 1] : null;
  for (const [name, title] of [['node', 'Node.js'], ['playwright', 'Playwright']]) {
    const suite = last && last.check ? last.check[name] : null;
    if (suite) {
      lines.push('  - ' + title + ': state ' + suite.state + ', conclusion ' + displayValue(suite.conclusion)
        + ', verdict ' + displayValue(suite.verdict) + ', failureKind ' + failureKindLabel(suite.failureKind));
    } else {
      lines.push('  - ' + title + ': проверка не выполнялась, state и verdict отсутствуют');
    }
  }
  const reviewCycles = cycles.filter(cycle => cycle && cycle.gate && cycle.gate.reviewRequired === true);
  if (reviewCycles.length > 0) {
    const files = reviewCycles.flatMap(cycle => Array.isArray(cycle.gate.testFiles) ? cycle.gate.testFiles : []);
    const corrections = reviewCycles.flatMap(cycle => Array.isArray(cycle.gate.correctionFiles) ? cycle.gate.correctionFiles : []);
    const strictness = [...new Set(reviewCycles.map(cycle => renderText(cycle.gate.strictness || 'не указана')))];
    lines.push('- Статус: требует ревью владельца — test-correction (reviewRequired: true)');
    if (files.length > 0) lines.push('  - Файлы изменённых существующих тестов: ' + renderPathList(files));
    if (corrections.length > 0) lines.push('  - Предложенные исправления существующих тестов: ' + renderPathList(corrections));
    lines.push('  - Оценка строгости (--strictness): ' + strictness.join('; '));
  }
  const url = 'https://github.com/Avner919/PingSpace/blob/' + branch + '/' + reportPath;
  lines.push('');
  lines.push('Это краткая сводка; она не заменяет полный отчёт.');
  lines.push('');
  lines.push('[Полный отчёт](' + url + ')');
  lines.push('');
  lines.push('Это черновик: владелец лично проверяет diff, одобряет и вручную сливает. Петля не сливает и не одобряет изменения и не пишет комментарии в исходный PR. Финальный коммит отчёта не является новой попыткой.');
  lines.push('');
  const description = lines.join('\n');
  check(description.split(BRANCH_HEAD_MARKER).length === 2,
    'Шаблон описания повреждён: маркер головы ветки должен встречаться ровно один раз');
  return description;
}

function commandReport(flags) {
  ensureFlags(flags, ['out', 'description', 'report-path']);
  const out = resolve(flagValue(flags, 'out'));
  const paths = statePaths();
  return withStateLock(paths, () => {
    const state = loadCurrent(paths);
    check(state.status === 'stopped', 'Отчёт доступен только после остановки петли');
    const expectedBranch = goalBranch(state.runId);
    check(state.branch === expectedBranch, 'Состояние запуска повреждено');
    const runFile = join(paths.runs, state.runId + '.json');
    check(out !== paths.current && out !== runFile, 'Файл отчёта не должен совпадать с файлом состояния');
    const hasDescription = Object.prototype.hasOwnProperty.call(flags, 'description');
    const hasReportPath = Object.prototype.hasOwnProperty.call(flags, 'report-path');
    let reportPath = null;
    if (hasReportPath) {
      reportPath = flagValue(flags, 'report-path');
      check(reportPath === 'docs/handoffs/goal/' + state.runId + '/review.md',
        '--report-path обязан совпадать с docs/handoffs/goal/' + state.runId + '/review.md');
    }
    if (hasDescription) {
      check(hasReportPath, 'Для --description обязателен --report-path');
    }
    const descriptionPath = hasDescription ? resolve(flagValue(flags, 'description')) : null;
    if (descriptionPath !== null) {
      check(descriptionPath !== paths.current && descriptionPath !== runFile && descriptionPath !== out,
        'Файл описания не должен совпадать с файлом отчёта или состояния');
    }
    check(!existsSync(runFile), 'Состояние запуска уже финализировано');
    check(!existsSync(out), 'Файл отчёта уже существует');
    if (descriptionPath !== null) check(!existsSync(descriptionPath), 'Файл описания уже существует');
    const text = renderReport(state);
    const description = descriptionPath !== null ? renderDescription(state, reportPath) : null;
    const reportUrl = reportPath === null ? null : 'https://github.com/Avner919/PingSpace/blob/' + expectedBranch + '/' + reportPath;
    const finalized = {
      ...state,
      status: 'finalized',
      reportPath,
      reportUrl,
      descriptionPath,
    };
    const created = [];
    try {
      mkdirSync(dirname(out), {recursive: true});
      try {
        writeNewFile(out, text);
      } catch (error) {
        if (error && error.code === 'EEXIST') throw new SafeError('Файл отчёта уже существует');
        throw error;
      }
      created.push(out);
      if (descriptionPath !== null) {
        try {
          mkdirSync(dirname(descriptionPath), {recursive: true});
          writeNewFile(descriptionPath, description);
        } catch (error) {
          if (error && error.code === 'EEXIST') throw new SafeError('Файл описания уже существует');
          throw error;
        }
        created.push(descriptionPath);
      }
      mkdirSync(paths.runs, {recursive: true});
      try {
        writeNewFile(runFile, JSON.stringify(finalized, null, 2) + '\n');
      } catch (error) {
        if (error && error.code === 'EEXIST') throw new SafeError('Состояние запуска уже финализировано');
        throw error;
      }
      created.push(runFile);
    } catch (error) {
      for (const file of created.reverse()) {
        try {
          rmSync(file, {force: true});
        } catch {}
      }
      throw error;
    }
    rmSync(paths.current, {force: true});
    return {
      code: 0,
      json: {ok: true, reportPath: out, status: 'finalized'},
      line: 'report: отчёт записан в ' + out + ', запуск финализирован',
    };
  });
}

function commandStatus(flags) {
  ensureFlags(flags, []);
  const paths = statePaths();
  return withStateLock(paths, () => {
    const state = loadCurrent(paths);
    const attemptsUsed = countAttempts(state);
    const stopReason = state.stop && typeof state.stop.reason === 'string' ? state.stop.reason : null;
    return {
      code: 0,
      json: {ok: true, runId: state.runId, status: state.status, attemptsUsed, stopReason},
      line: 'status: ' + state.runId + ' ' + state.status + ', попыток ' + attemptsUsed
        + ', причина остановки ' + (stopReason || 'нет'),
    };
  });
}

const COMMANDS = {
  start: commandStart,
  gate: commandGate,
  check: commandCheck,
  stop: commandStop,
  report: commandReport,
  status: commandStatus,
};

function execute(argv) {
  let jsonMode = argv.includes('--json');
  try {
    if (argv.length === 1 && ['--help', '-h', 'help'].includes(argv[0])) return {code: 0, text: HELP};
    check(argv.length > 0, 'Укажите подкоманду; --help покажет список');
    const command = argv[0];
    check(Object.prototype.hasOwnProperty.call(COMMANDS, command), 'Неизвестная подкоманда; --help покажет список');
    const flags = parseFlags(argv.slice(1));
    jsonMode = flags.json === true;
    if (flags.help === true) return {code: 0, text: HELP};
    const result = COMMANDS[command](flags);
    return {code: result.code ?? 0, text: jsonMode ? JSON.stringify(result.json) : result.line};
  } catch (error) {
    if (error instanceof SafeError) {
      const code = error instanceof LoopError ? error.exitCode : 1;
      const payload = error instanceof LoopError && error.payload ? error.payload : {ok: false, error: error.message};
      return {code, text: jsonMode ? JSON.stringify(payload) : error.message};
    }
    const detail = error && typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? ' (' + error.code + ')' : '';
    const message = 'Внутренняя ошибка помощника' + detail;
    return {code: 1, text: jsonMode ? JSON.stringify({ok: false, error: message}) : message};
  }
}

const result = execute(process.argv.slice(2));
console.log(result.text);
process.exitCode = result.code;
