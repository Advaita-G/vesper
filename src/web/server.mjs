#!/usr/bin/env node
/**
 * The local website. It listens on 127.0.0.1 only, serves the website and answers the API in api.mjs.
 * Another website must not be able to use it: Host, Origin and a session cookie are checked first.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, readdir, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ApiError, ROUTES, createContext, toReply } from './api.mjs';

const ADDRESS = '127.0.0.1';
const FIRST_PORT = 4310;
const PORTS_TO_TRY = 50;
const JSON_LIMIT = 128 * 1024;
const PUBLIC_DIR = fileURLToPath(new URL('../../prototypes/', import.meta.url));
// Only the shipped site is public. Prototypes and design notes stay private.
const SITE_FILES = new Set(['index.html', 'index.css', 'index.js', 'sea.js', 'sea.webp', 'sample.json', 'mona-sans.woff2', 'mona-sans.LICENSE.txt']);
// The browser draws the person's own résumé with the PDF reader Vesper already uses.
const PDF_READER = /^pdf\/(pdfjs[a-z0-9_-]*\.mjs)$/;
const PDF_READER_DIR = path.dirname(fileURLToPath(import.meta.resolve('unpdf/pdfjs')));
const LOGO = /^logos\/[a-z0-9-]+\.png$/;
const READS = ['GET', 'HEAD'];
const BODY_TYPES = { json: 'application/json', pdf: 'application/pdf' };

const FILE_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const SAFE_HEADERS = {
  'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
};

const notFound = () => new ApiError(404, 'not_found', 'There is nothing at this address.');
const wrongMethod = () => new ApiError(405, 'wrong_method', 'This address does not support this kind of request.');
const badAddress = () => new ApiError(400, 'bad_address', 'This address is not valid.');

// ---------- Who is asking ----------

const portOf = (req) => req.socket.localPort;
const cookieName = (req) => `vesper_${portOf(req)}`; // cookies are shared between ports, so each server has its own

function checkHost(req) {
  const allowed = [`${ADDRESS}:${portOf(req)}`, `localhost:${portOf(req)}`];
  if (!allowed.includes(req.headers.host)) throw new ApiError(403, 'wrong_host', 'Open Vesper at the address it printed in the terminal.');
}

/** Browsers name the page that asks. A write must come from Vesper's own page. */
function checkOrigin(req) {
  const { origin, host } = req.headers;
  const isMissing = origin === undefined && !READS.includes(req.method);
  const isForeign = origin !== undefined && origin !== `http://${host}`;
  const isOtherSite = ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']);
  if (isMissing || isForeign || isOtherSite) throw new ApiError(403, 'foreign_origin', 'Another website cannot use Vesper.');
}

function readCookie(req, name) {
  const pairs = (req.headers.cookie ?? '').split(';').map((pair) => pair.trim());
  return pairs.find((pair) => pair.startsWith(`${name}=`))?.slice(name.length + 1) ?? '';
}

function checkSession(req, token) {
  const given = Buffer.from(readCookie(req, cookieName(req)));
  const expected = Buffer.from(token);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw new ApiError(401, 'no_session', 'This page is out of date. Reload it and try again.');
  }
}

// ---------- Reading a request ----------

/** Decode one address or part of it. A null byte or a broken escape is refused. */
function decode(text) {
  let decoded;
  try {
    decoded = decodeURIComponent(text);
  } catch {
    throw badAddress();
  }
  if (decoded.includes('\0')) throw badAddress();
  return decoded;
}

function tooLarge(limit) {
  const size = limit >= 1024 * 1024 ? `${Math.floor(limit / 1024 / 1024)} MB` : `${Math.floor(limit / 1024)} KB`;
  return new ApiError(413, 'too_large', `This is too large. The limit is ${size}.`);
}

/** Read the whole body, and stop as soon as it passes the limit. */
async function readBody(req, limit) {
  if (Number(req.headers['content-length'] ?? 0) > limit) throw tooLarge(limit);
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw tooLarge(limit);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseJson(bytes) {
  let value;
  try {
    value = bytes.length === 0 ? {} : JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new ApiError(400, 'bad_json', 'The request is not valid JSON.');
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new ApiError(400, 'bad_json', 'The request must be one JSON object.');
  return value;
}

async function readInput(req, route) {
  if (READS.includes(route.method)) return null;
  const kind = route.body ?? 'json';
  const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type !== BODY_TYPES[kind]) throw new ApiError(415, 'wrong_type', `Send this as ${BODY_TYPES[kind]}.`);
  const bytes = await readBody(req, route.limit ?? JSON_LIMIT);
  return kind === 'json' ? parseJson(bytes) : bytes;
}

// ---------- The API ----------

/** The named parts of an address, or null when it does not fit the pattern. */
function matchPath(pattern, address) {
  const wanted = pattern.split('/');
  const given = address.split('/');
  if (wanted.length !== given.length) return null;
  const isMatch = wanted.every((part, at) => (part.startsWith(':') ? given[at] !== '' : part === given[at]));
  if (!isMatch) return null;
  return Object.fromEntries(wanted.flatMap((part, at) => (part.startsWith(':') ? [[part.slice(1), decode(given[at])]] : [])));
}

function findRoute(method, address) {
  const matches = ROUTES.map((route) => ({ route, params: matchPath(route.path, address) })).filter(({ params }) => params);
  if (matches.length === 0) throw notFound();
  const match = matches.find(({ route }) => route.method === method);
  if (!match) throw wrongMethod();
  return match;
}

function sendJson(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

async function answerApi({ ctx, token }, req, res, address) {
  checkOrigin(req);
  checkSession(req, token);
  const { route, params } = findRoute(req.method, address);
  const body = await readInput(req, route);
  const result = await route.run(ctx, { params, body, headers: req.headers, res });
  if (!route.stream) sendJson(res, route.status ?? 200, result);
}

// ---------- Files ----------

/** The entry of a folder with exactly this name. The path is built from the folder's own list, never from the request. */
async function listed(dir, name) {
  const entry = (await readdir(dir)).find((one) => one === name);
  if (entry === undefined) throw notFound();
  return path.join(dir, entry);
}

/** The real file behind an address. It must lie inside the public folder, also after links are followed. */
async function publicFile(publicDir, address) {
  const name = address === '/' ? 'index.html' : decode(address).slice(1);
  if (name.includes('\\') || name.split('/').some((part) => part === '' || part.startsWith('.'))) throw notFound();
  const reader = PDF_READER.exec(name);
  if (reader) return listed(PDF_READER_DIR, reader[1]);
  if (publicDir === PUBLIC_DIR && !SITE_FILES.has(name) && !LOGO.test(name)) throw notFound();
  const root = await realpath(publicDir);
  let found = root;
  for (const part of name.split('/')) found = await listed(found, part);
  const file = await realpath(found);
  if (!file.startsWith(`${root}${path.sep}`)) throw notFound();
  return file;
}

async function readPublic(publicDir, address) {
  try {
    const file = await publicFile(publicDir, address);
    return { file, content: await readFile(file) };
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR', 'ENAMETOOLONG'].includes(error.code)) throw notFound();
    throw error;
  }
}

async function answerFile({ publicDir, token }, req, res, address) {
  if (!READS.includes(req.method)) throw wrongMethod();
  if (address === '/') res.setHeader('set-cookie', `${cookieName(req)}=${token}; HttpOnly; SameSite=Strict; Path=/`);
  const { file, content } = await readPublic(publicDir, address);
  res.writeHead(200, { 'content-type': FILE_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'content-length': content.length });
  res.end(req.method === 'HEAD' ? undefined : content);
}

// ---------- The server ----------

function answerError({ ctx }, req, res, error) {
  const { status, code, message } = toReply(error);
  if (status >= 500) ctx.log(error);
  if (res.headersSent) {
    res.destroy();
    return;
  }
  if (!req.complete) {
    res.setHeader('connection', 'close'); // the rest of the body is not wanted
    req.resume();
  }
  sendJson(res, status, { error: { code, message } });
}

async function answer(site, req, res) {
  try {
    for (const [name, value] of Object.entries(SAFE_HEADERS)) res.setHeader(name, value);
    checkHost(req);
    const [address] = req.url.split('?');
    if (!address.startsWith('/')) throw badAddress();
    const isApi = address === '/api' || address.startsWith('/api/');
    await (isApi ? answerApi : answerFile)(site, req, res, address);
  } catch (error) {
    answerError(site, req, res, error);
  }
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port, host: ADDRESS, exclusive: true }, () => {
      server.off('error', reject);
      resolve(server.address().port);
    });
  });
}

/** Listen on the wanted port, or on the next free one. */
async function listenNear(server, first) {
  for (let port = first; port < first + PORTS_TO_TRY; port += 1) {
    try {
      return await listen(server, port);
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
    }
  }
  throw new Error(`No free port from ${first} to ${first + PORTS_TO_TRY - 1}. Close a program that uses one and try again.`);
}

/** Start the website. Returns { url, port, close }. Options other than port and publicDir go to createContext. */
export async function startServer({ port = FIRST_PORT, publicDir = PUBLIC_DIR, ...options } = {}) {
  const site = { ctx: createContext(options), token: randomBytes(32).toString('base64url'), publicDir };
  const server = createServer((req, res) => answer(site, req, res));
  const actual = await listenNear(server, port);
  const close = () => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections(); // live views stay open otherwise
  });
  return { url: `http://${ADDRESS}:${actual}/`, port: actual, close };
}

async function main() {
  process.umask(0o077); // everything written here, and by the shift it starts, is private to this person
  try {
    const { url } = await startServer();
    process.stdout.write(`Vesper is ready: ${url}\n`);
  } catch (error) {
    process.stderr.write(`Vesper could not start: ${error.message}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
