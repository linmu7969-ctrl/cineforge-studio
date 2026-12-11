import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const browser = readFileSync(new URL('../server/workbench-aside-browser.js', import.meta.url), 'utf8');
const referenceUpload = browser.slice(0, browser.lastIndexOf('\ntry {')) +
  '\ntab = mockTab; uploadReferenceFiles("gemini-web", files);';
const controls = [
  'button "Upload & tools" [ref=e1]',
  'menuitem "Upload files. Documents, data, code files" [ref=e2]',
  'button "Send message" [ref=e3]',
].join('\n');

function response(origin, phase, status = 200) {
  return {
    url: () => origin + '/upload/',
    headers: () => phase ? { 'x-goog-upload-status': phase } : {},
    status: () => status,
    ok: () => status >= 200 && status < 300,
  };
}

function runUpload(files, phases) {
  const picked = [];
  const confirmations = [];
  let onPicked;
  const mockTab = {
    locator: () => ({ click: async () => {} }),
    waitForEvent: async () => ({
      async setFiles(selected) {
        picked.push(...selected);
        await onPicked?.();
      },
    }),
    waitForResponse(predicate) {
      return new Promise((resolve, reject) => {
        onPicked = async () => {
          const terminal = phases.shift();
          for (const candidate of [
            response('https://example.com', 'final'),
            response('https://push.clients6.google.com', 'active'),
            ...(terminal ? [response('https://push.clients6.google.com', terminal[0], terminal[1])] : []),
          ]) {
            if (await predicate(candidate)) {
              confirmations.push(candidate.status());
              resolve(candidate);
              return;
            }
          }
          reject(new Error('upload timed out'));
        };
      });
    },
  };
  let clock = 0;
  const task = runInNewContext(referenceUpload, {
    mockTab, files, URL,
    Date: { now: () => clock },
    snapshot: async () => ({ tree: controls }),
    sleep: async ms => { clock += ms; },
    path: { basename: value => value.split('/').at(-1) },
  });
  return { task, picked, confirmations };
}

test('Gemini confirms each picked reference even when the composer hides filenames', async () => {
  const files = ['./artifacts/ref-one.png', './artifacts/ref-two.jpg'];
  const { task, picked, confirmations } = runUpload(files, [['final', 200], ['final', 200]]);
  await task;
  assert.deepEqual(picked, files);
  assert.deepEqual(confirmations, [200, 200]);
});

test('Gemini stops when a reference lacks a successful final upload receipt', async () => {
  const files = ['./artifacts/ref-one.png', './artifacts/ref-two.jpg', './artifacts/ref-three.png'];
  for (const second of [null, ['final', 403]]) {
    const { task, picked } = runUpload(files, [['final', 200], second]);
    await assert.rejects(task, /第 2 张参考图.*生成尚未提交/);
    assert.deepEqual(picked, files.slice(0, 2));
  }
});
