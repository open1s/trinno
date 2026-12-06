import { describe, it } from 'mocha';
import { strict as assert } from 'assert';
import {
  HOST_NAME,
  SETTING_KEY,
  SettingsParseError,
  mergeAgentHostEntry,
  parseSettings,
  readEntries,
} from '../../bos/infrastructure/ahp/settings-entry';

const ENTRY = { address: '127.0.0.1:8737', name: HOST_NAME, connectionToken: 'token-abc' };

function hostsOf(text: string): unknown {
  return parseSettings(text)[SETTING_KEY];
}

describe('ahp: user settings entry', () => {
  it('adds the property to an empty settings object', () => {
    const text = mergeAgentHostEntry('{}\n', ENTRY);
    assert.equal(text, `{\n  "${SETTING_KEY}": [\n    {\n      "address": "127.0.0.1:8737",\n      "name": "Trinno",\n      "connectionToken": "token-abc"\n    }\n  ]\n}\n`);
    assert.deepEqual(readEntries(hostsOf(text)), [ENTRY]);
  });

  it('adds the property to an empty or comment-only file', () => {
    for (const blank of ['', '   \n', '// nothing here yet\n']) {
      const text = mergeAgentHostEntry(blank, ENTRY);
      assert.deepEqual(readEntries(hostsOf(text)), [ENTRY], `blank input ${JSON.stringify(blank)}`);
    }
  });

  it('keeps every other setting, comment and blank line', () => {
    const original = [
      '{',
      '  // editor bits',
      '  "editor.fontSize": 15,',
      '',
      '  "files.exclude": {',
      '    "**/.git": true',
      '  }',
      '}',
      '',
    ].join('\n');
    const text = mergeAgentHostEntry(original, ENTRY);
    assert.ok(text.includes('  // editor bits'), 'comment survives');
    assert.ok(text.includes('  "editor.fontSize": 15,'), 'neighbour untouched');
    assert.ok(text.includes('\n\n'), 'blank line survives');
    const parsed = parseSettings(text);
    assert.equal(parsed['editor.fontSize'], 15);
    assert.deepEqual(parsed['files.exclude'], { '**/.git': true });
    assert.deepEqual(readEntries(parsed[SETTING_KEY]), [ENTRY]);
  });

  it('replaces an existing Trinno entry and leaves other hosts alone', () => {
    const original = [
      '{',
      `  "${SETTING_KEY}": [`,
      '    {',
      '      "address": "127.0.0.1:9000",',
      '      "name": "Someone Else"',
      '    },',
      '    {',
      '      "address": "127.0.0.1:8737",',
      '      "name": "Trinno",',
      '      "connectionToken": "old-token"',
      '    }',
      '  ]',
      '}',
      '',
    ].join('\n');
    const text = mergeAgentHostEntry(original, ENTRY);
    const hosts = readEntries(hostsOf(text));
    assert.equal(hosts.length, 2);
    // Trinno goes first, so a comment above the next host cannot be orphaned.
    assert.deepEqual(hosts[0], ENTRY);
    assert.deepEqual(hosts[1], { address: '127.0.0.1:9000', name: 'Someone Else' });
    assert.ok(!text.includes('old-token'), 'the stale token is gone');
  });

  it('is a no-op when the entry is already correct', () => {
    const once = mergeAgentHostEntry('{}\n', ENTRY);
    assert.equal(mergeAgentHostEntry(once, ENTRY), once);
  });

  it('drops the property again when the host is removed and it was the only entry', () => {
    const withEntry = mergeAgentHostEntry('{\n  "editor.fontSize": 15\n}\n', ENTRY);
    const text = mergeAgentHostEntry(withEntry, null);
    assert.equal(text, '{\n  "editor.fontSize": 15\n}\n');
    assert.equal(hostsOf(text), undefined);
  });

  it('keeps the property when other hosts remain', () => {
    const original = [
      '{',
      `  "${SETTING_KEY}": [`,
      '    {',
      '      "address": "127.0.0.1:9000",',
      '      "name": "Someone Else"',
      '    },',
      '    {',
      '      "address": "127.0.0.1:8737",',
      '      "name": "Trinno"',
      '    }',
      '  ],',
      '  "editor.fontSize": 15',
      '}',
      '',
    ].join('\n');
    const text = mergeAgentHostEntry(original, null);
    assert.deepEqual(readEntries(hostsOf(text)), [{ address: '127.0.0.1:9000', name: 'Someone Else' }]);
    assert.equal(parseSettings(text)['editor.fontSize'], 15);
  });

  it('tolerates trailing commas and comments inside the array', () => {
    const original = [
      '{',
      `  "${SETTING_KEY}": [`,
      '    // another host',
      '    {',
      '      "address": "127.0.0.1:9000",',
      '      "name": "Someone Else",',
      '    },',
      '  ],',
      '}',
      '',
    ].join('\n');
    const text = mergeAgentHostEntry(original, ENTRY);
    const hosts = readEntries(hostsOf(text));
    assert.deepEqual(hosts.map((host) => host.name), ['Trinno', 'Someone Else']);
    assert.ok(text.includes('// another host'));
  });

  it('refuses to touch a file it cannot parse', () => {
    assert.throws(() => mergeAgentHostEntry('{ "editor.fontSize": 15, oops }\n', ENTRY), SettingsParseError);
    assert.throws(() => mergeAgentHostEntry('[]\n', ENTRY), SettingsParseError);
  });

  it('ignores array items that are not host entries', () => {
    assert.deepEqual(readEntries([null, 'x', { address: 'a' }, { name: 'b' }]), []);
  });
});
