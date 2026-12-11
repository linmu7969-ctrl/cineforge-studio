import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store } from '../server/store';
import { Configuration } from '../server/config';
import { supportsBailianModel } from '../server/bailian';

test('Configuration inherits Wan 3.0 workbench settings until explicitly overridden', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cineforge-wan3-inherit-'));
  const wan3ConfigPath = path.join(dir, 'wan3-config.json');
  writeFileSync(
    wan3ConfigPath,
    JSON.stringify({
      region: 'beijing',
      workspaceId: 'llm-test-workspace',
      apiKey: 'sk-test-wan3-key',
      model: 'wan3.0-video',
    }),
  );
  const store = new Store(dir);
  try {
    const config = new Configuration(store, {
      ...process.env,
      VIDEO_PROVIDER: '',
      VIDEO_BASE_URL: '',
      VIDEO_API_KEY: '',
      VIDEO_MODEL: '',
      WORKBENCH_WAN3_CONFIG: wan3ConfigPath,
    });

    const inherited = config.settings();
    assert.equal(inherited.videoProvider, 'bailian');
    assert.equal(inherited.videoBaseUrl, 'https://llm-test-workspace.cn-beijing.maas.aliyuncs.com');
    assert.equal(inherited.videoKey, 'sk-test-wan3-key');
    assert.equal(inherited.videoModel, 'wan3.0-video');

    const inheritedStatus = config.status(true, false);
    assert.equal(inheritedStatus.services.video.configured, true);
    assert.equal(inheritedStatus.services.video.model, 'wan3.0-video');
    assert.equal(inheritedStatus.settings?.inherited?.video, true);

    config.update({
      videoProvider: 'ark',
      videoBaseUrl: 'https://ark.example/api/v3',
      videoKey: 'sk-explicit-override',
      videoModel: 'ark-custom-video',
    });

    const overridden = config.settings();
    assert.equal(overridden.videoProvider, 'ark');
    assert.equal(overridden.videoBaseUrl, 'https://ark.example/api/v3');
    assert.equal(overridden.videoKey, 'sk-explicit-override');
    assert.equal(overridden.videoModel, 'ark-custom-video');

    const overriddenStatus = config.status(true, false);
    assert.equal(overriddenStatus.services.video.configured, true);
    assert.equal(overriddenStatus.services.video.model, 'ark-custom-video');
    assert.equal(overriddenStatus.settings?.inherited?.video, undefined);

    assert.equal(supportsBailianModel('video', 'wan3.0-video'), true);
    assert.equal(supportsBailianModel('video', 'wan3.0-video-prime'), true);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
