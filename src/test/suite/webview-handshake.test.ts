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

		test('replays the transcript only for a freshly loaded webview', () => {
			const branch = panel.slice(branchAt, branchAt + 400);
			assert.ok(
				branch.includes('replayHistory'),
				'a new webview needs its history; readiness is the one moment it is empty'
			);

			const welcomeAt = panel.indexOf('async sendWelcome()');
			assert.ok(welcomeAt > 0, 'panel must own sendWelcome');
			const sendWelcome = panel.slice(welcomeAt, panel.indexOf('replayHistory() {', welcomeAt));
			assert.ok(sendWelcome.length > 200, 'sendWelcome body must be found');
			assert.ok(
				!sendWelcome.includes("'history-message'"),
				'sendWelcome runs on every visibility change too — replaying history there doubles the transcript'
			);

			const visibilityAt = panel.indexOf('onDidChangeVisibility');
			assert.ok(visibilityAt > 0, 'the panel re-syncs state when the view comes back');
			const visibility = panel.slice(visibilityAt, visibilityAt + 400);
			assert.ok(
				!visibility.includes('replayHistory') && !visibility.includes("'history-message'"),
				're-showing the view must not re-post a transcript that is already on screen'
			);
		});

		test('replays through the burst that clears first', () => {
			const replayAt = panel.indexOf('replayHistory() {');
			assert.ok(replayAt > 0, 'panel must own the replay');
			const replay = panel.slice(replayAt, replayAt + 400);
			assert.ok(
				replay.includes('historyReplayBurst'),
				'the replay must carry its clearHistory with it, or it appends to the transcript it replaces'
			);
		});
	});

	suite('empty stopped turn removal', () => {
		const src = readDist(path.join('chat', 'webview', 'chat.js'));
		const panel = readDist(path.join('chat', 'panel.js'));

		test('the webview removes the bubble and resets streaming state', () => {
			const branchAt = src.indexOf("case 'message-remove':");
			assert.ok(branchAt > 0, "chat.js must handle the panel's message-remove");
			const branch = src.slice(branchAt, branchAt + 1200);
			assert.ok(branch.includes('removedEl.remove()'), 'the empty bubble must be removed');
			assert.ok(branch.includes('currentMessageEl = null'), 'the current message reference must be cleared');
			assert.ok(branch.includes('isGenerating = false'), 'the webview must leave the generating state');
			assert.ok(branch.includes("sendBtn.onclick = sendMessage"), 'the send button must return to send');
		});

		test('the panel drops an empty turn and tells the webview to remove it', () => {
			const finalizeAt = panel.indexOf('function finalizeCurrentMessage');
			assert.ok(finalizeAt > 0, 'panel must own finalizeCurrentMessage');
			const finalize = panel.slice(finalizeAt, finalizeAt + 900);
			assert.ok(
				finalize.includes('isEmptyAssistantMessage') && finalize.includes("type: 'message-remove'"),
				'an empty finalize must post message-remove'
			);
			assert.ok(
				finalize.includes('keepEmpty'),
				'callers that attach an error to the bubble must be able to keep it'
			);
		});

		test('rate-limit errors keep the bubble they are attached to', () => {
			assert.ok(
				panel.includes('finalizeCurrentMessage({ keepEmpty: true })'),
				'rate-limit error paths must not drop the bubble the error banner attaches to'
			);
		});
	});
});
