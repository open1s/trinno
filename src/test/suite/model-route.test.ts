import { describe, it, afterEach, beforeEach } from 'mocha';
import { strict as assert } from 'assert';
import { getModelConfig, ModelConfig } from '../../bos/infrastructure/config/model-config.js';

/** Every env var the routing code reads; all are cleared before and after each test. */
const ENV_KEYS = [
  'TRINNO_MODEL_ROUTE_DEFAULT',
  'TRINNO_MODEL_ROUTE_REASONING',
  'TRINNO_MODEL_ROUTE_EXTRACT',
];

function setGlobalConfig(config: ModelConfig | undefined): void {
  if (config === undefined) {
    delete (globalThis as any).__TRP_MODEL_CONFIG;
  } else {
    (globalThis as any).__TRP_MODEL_CONFIG = config;
  }
}

function clearEnv(): void {
  for (const key of ENV_KEYS) delete process.env[key];
}

describe('model routing: opt-in per-role model config', () => {
  beforeEach(() => {
    clearEnv();
    setGlobalConfig(undefined);
  });

  afterEach(() => {
    setGlobalConfig(undefined);
    clearEnv();
  });

  it('returns the base config for no role and for the default role', () => {
    const base: ModelConfig = { model: 'global-model', baseUrl: 'https://api.example/v1', apiKey: 'key-1' };
    setGlobalConfig(base);

    // Identity, not a copy: callers that ignore routing see exactly what they saw before.
    assert.equal(getModelConfig(), base);
    assert.equal(getModelConfig('default'), base);

    setGlobalConfig(undefined);
    assert.deepEqual(getModelConfig(), {});
    assert.deepEqual(getModelConfig('default'), {});
  });

  it('merges a routes.<role> override over the base and leaves the base unmutated', () => {
    const base: ModelConfig = {
      model: 'big-model',
      baseUrl: 'https://api.example/v1',
      apiKey: 'key-1',
      routes: { extract: { model: 'small-model' } },
    };
    setGlobalConfig(base);
    const snapshot = JSON.parse(JSON.stringify(base));

    const resolved = getModelConfig('extract');

    assert.notEqual(resolved, base, 'an override must be a new object');
    assert.equal(resolved.model, 'small-model');
    assert.equal(resolved.apiKey, 'key-1', 'unset override fields inherit the base');
    assert.equal(resolved.baseUrl, 'https://api.example/v1');

    assert.equal(base.model, 'big-model', 'the base must not be mutated');
    assert.deepEqual(base, snapshot);
    assert.deepEqual(getModelConfig('extract'), resolved, 'resolution is stable across calls');
  });

  it('falls back to the base for an unknown role or a role without a route', () => {
    const base: ModelConfig = {
      model: 'big-model',
      apiKey: 'key-1',
      routes: { extract: { model: 'small-model' } },
    };
    setGlobalConfig(base);

    assert.equal(getModelConfig('reasoning'), base);
    assert.deepEqual(getModelConfig('unknown-role' as any), base);

    // An empty route object carries no fields, so nothing is overridden.
    setGlobalConfig({ ...base, routes: { extract: {} } });
    assert.equal(getModelConfig('extract').model, 'big-model');
  });

  it('honours a JSON env override and silently ignores malformed or non-object JSON', () => {
    const base: ModelConfig = { model: 'big-model', apiKey: 'key-1' };
    setGlobalConfig(base);

    process.env.TRINNO_MODEL_ROUTE_EXTRACT = JSON.stringify({
      model: 'tiny-model',
      baseUrl: 'https://small.example/v1',
    });
    let resolved: ModelConfig = {};
    assert.doesNotThrow(() => { resolved = getModelConfig('extract'); });
    assert.equal(resolved.model, 'tiny-model');
    assert.equal(resolved.baseUrl, 'https://small.example/v1');
    assert.equal(resolved.apiKey, 'key-1');

    for (const bad of ['{"model": "broken"', '"just a string"', '[1,2]', 'null']) {
      process.env.TRINNO_MODEL_ROUTE_EXTRACT = bad;
      assert.doesNotThrow(() => { resolved = getModelConfig('extract'); }, `threw on ${bad}`);
      assert.equal(resolved.model, 'big-model', `bad value ${bad} must not override`);
      assert.equal(resolved.apiKey, 'key-1');
    }
  });

  it('parses the compact model|baseUrl|apiKey env form and skips empty segments', () => {
    const base: ModelConfig = { model: 'big-model', baseUrl: 'https://api.example/v1', apiKey: 'key-1' };
    setGlobalConfig(base);

    process.env.TRINNO_MODEL_ROUTE_EXTRACT = 'small-model|https://small.example/v1|key-2';
    let resolved = getModelConfig('extract');
    assert.equal(resolved.model, 'small-model');
    assert.equal(resolved.baseUrl, 'https://small.example/v1');
    assert.equal(resolved.apiKey, 'key-2');

    // Trailing empty segments must not overwrite the base with undefined.
    process.env.TRINNO_MODEL_ROUTE_EXTRACT = 'small-model|||';
    resolved = getModelConfig('extract');
    assert.equal(resolved.model, 'small-model');
    assert.equal(resolved.baseUrl, 'https://api.example/v1');
    assert.equal(resolved.apiKey, 'key-1');
    assert.equal(resolved.apiMode, undefined);
    assert.equal(base.baseUrl, 'https://api.example/v1');
  });

  it('prefers routes.<role> over the env var', () => {
    setGlobalConfig({ model: 'big-model', routes: { reasoning: { model: 'route-model' } } });
    process.env.TRINNO_MODEL_ROUTE_REASONING = 'env-model';

    assert.equal(getModelConfig('reasoning').model, 'route-model');
  });
});
