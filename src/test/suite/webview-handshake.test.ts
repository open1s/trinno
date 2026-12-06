import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

/**
 * The chat webview shows exactly one model option ("Auto") and "No session" in
 * the footer when the panel's first-state burst (welcome / agents-loaded /
 * models-loaded) is posted before the iframe can receive it — VS Code drops
 * those messages instead of buffering them. The panel and the webview
 * therefore shake hands: the webview announces `webview-ready` once its
 * listener is live and the panel re-sends state on it. These tests lock that
 * contract, which is invisible to the TypeScript compiler.
 */
suite('Webview state handshake', () => {
	const distRoot = path.join(__dirname, '..', '..');
	const readDist = (rel: string): string => fs.readFileSync(path.join(distRoot, rel), 'utf-8');

	suite('webview announces readiness', () => {
		const src = readDist(path.join('chat', 'webview', 'chat.js'));
		const listenerAt = src.indexOf("window.addEventListener('message', handleExtensionMessage)");
		const readyAt = src.indexOf("type: 'webview-ready'");

		test('registers the extension-message listener', () => {
			assert.ok(listenerAt > 0, 'chat.js must listen for extension messages');
		});

		test('posts webview-ready only after that listener exists', () => {
			assert.ok(readyAt > 0, 'chat.js must post webview-ready');
			assert.ok(
				readyAt > listenerAt,
				'webview-ready must be posted after the listener registration, otherwise the reply is dropped too'
			);
		});

		test('restores the selected model carried by welcome', () => {
			assert.match(
				src,
				/if \(msg\.model\) \{\s*selectedModel = msg\.model;/,
				'welcome must re-apply the model so the picker label matches the panel after a reload'
			);
		});
	});

	suite('panel re-sends state on readiness', () => {
		const panel = readDist(path.join('chat', 'panel.js'));
		const branchAt = panel.indexOf("'webview-ready'");

		test('handles webview-ready', () => {
			assert.ok(branchAt > 0, 'panel must branch on webview-ready');
		});

		test('answers webview-ready with sendWelcome', () => {
			const branch = panel.slice(branchAt, branchAt + 400);
			assert.ok(
				branch.includes('sendWelcome'),
				'webview-ready must trigger sendWelcome so welcome / agents / models are re-posted'
			);
		});
	});
});
